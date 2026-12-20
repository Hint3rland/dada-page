import express, { type Express, type Request, type Response } from "express";
import type { User } from "./db.ts";
import type { Viewer } from "./library.ts";
import { Media, MediaError, PART_BYTES } from "./media.ts";
import { isPrivateAddress } from "./themes-routes.ts";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * HTTP for media files (images, videos, sounds a page shows).
 *
 * JSON API under /id/api/media, for the connector (the person's bearer token, or the internal secret)
 * and the web app (session cookie):
 *   GET  /                 the team's files, newest first
 *   GET  /:id              one file and how far its upload is
 *   POST /uploads          {name, size, mime?}  opens an upload: the final address and where to send the bytes
 *   POST /files            {name, url} or {name, data_base64, mime?}  stores a whole file at once
 *
 * Without signing in:
 *   PUT  /id/media-upload/<id>?t=<token>&offset=<n>  one part of the bytes (raw body), parts in order
 *   GET  /id/media/<id>/<name>                       the file, with Range support for video
 */

export interface MediaDeps {
  media: Media;
  currentUser: (req: Request) => User | null;
  currentWorkspace: (user: User, req: Request) => { workspace: { id: string; name: string }; role: Viewer["role"] } | null;
  bearerUser: (req: Request) => Promise<User | null>;
  /** Refuses a new file when the organisation's storage is full (hosted only). */
  checkRoom?: (bytes: number) => void;
  /** Lets tests fetch from addresses a real server would refuse. */
  allowPrivateFetch?: boolean;
}

export function mountMedia(app: Express, deps: MediaDeps): void {
  const { media } = deps;

  // ---------- serving ----------
  app.get("/id/media/:id/:name", (req, res) => {
    const id = String(req.params.id);
    const file = media.file(id, String(req.params.name));
    if (!file) {
      if (media.uploading(id)) return res.status(404).set("Retry-After", "30").send("This file is still being uploaded.");
      return res.status(404).send("Not found");
    }
    res.set({
      "Access-Control-Allow-Origin": "*",
      "Cross-Origin-Resource-Policy": "cross-origin",
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "Content-Type": file.mime,
    });
    // sendFile answers Range requests (video seeking) and conditional requests itself.
    res.sendFile(file.path, { headers: { "Content-Type": file.mime }, etag: true, lastModified: true, dotfiles: "allow" }, (error) => {
      if (error && !res.headersSent) res.status(500).send("Could not read the file.");
    });
  });

  // ---------- receiving parts ----------
  app.put("/id/media-upload/:id", async (req, res) => {
    try {
      const out = await media.receive(String(req.params.id), String(req.query.t ?? ""), Number(req.query.offset ?? 0), req);
      res.json({ ...out, next_offset: out.state === "complete" ? null : out.received });
    } catch (error) {
      req.resume();
      reply(res, error);
    }
  });

  // ---------- API ----------
  const api = express.Router();
  api.use(express.json({ limit: "30mb" }));
  api.use(async (req, res, next) => {
    try {
      let user = await deps.bearerUser(req);
      if (!user) {
        user = deps.currentUser(req);
        if (user && req.method !== "GET") {
          const origin = req.get("origin");
          if (origin && origin !== `${req.protocol}://${req.get("host")}`) return res.status(403).json({ error: "Cross-site request refused." });
        }
      }
      const ws = user ? deps.currentWorkspace(user, req) : null;
      if (!user || !ws) return res.status(401).json({ error: "Sign in first." });
      res.locals.viewer = { userId: user.id, workspaceId: ws.workspace.id, role: ws.role } satisfies Viewer;
      next();
    } catch (error) {
      next(error);
    }
  });
  const v = (res: Response) => res.locals.viewer as Viewer;
  const handle = (fn: (req: Request, res: Response) => unknown) => async (req: Request, res: Response) => {
    try {
      const out = await fn(req, res);
      if (!res.headersSent) res.json(out);
    } catch (error) {
      reply(res, error);
    }
  };

  api.get("/", handle((req, res) => ({ files: media.list(v(res), Number(req.query.limit ?? 50)) })));
  api.get("/:id", handle((req, res) => media.get(v(res), String(req.params.id))));
  api.post(
    "/uploads",
    handle((req, res) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      deps.checkRoom?.(Number(b.size) || 0);
      res.status(201);
      return media.start(v(res), { name: String(b.name ?? ""), size: Number(b.size), mime: b.mime ? String(b.mime) : undefined });
    }),
  );
  api.post(
    "/files",
    handle(async (req, res) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      if (typeof b.data_base64 === "string") {
        const bytes = new Uint8Array(Buffer.from(b.data_base64.replace(/^data:[^,]*,/, ""), "base64"));
        deps.checkRoom?.(bytes.byteLength);
        res.status(201);
        return media.put(v(res), { name: String(b.name ?? ""), mime: b.mime ? String(b.mime) : undefined, bytes });
      }
      if (typeof b.url === "string") {
        const { body, mime, size, name } = await openDownload(b.url, media.maxBytes, deps.allowPrivateFetch);
        try {
          deps.checkRoom?.(size);
        } catch (error) {
          await (body as unknown as ReadableStream).cancel?.().catch(() => {});
          throw error;
        }
        const up = media.start(v(res), { name: b.name ? String(b.name) : name, size, mime: b.mime ? String(b.mime) : mime });
        const token = new URL(up.upload_url).searchParams.get("t")!;
        res.status(201);
        return media.receive(up.id, token, 0, body);
      }
      throw new MediaError(400, "Send url (https) or data_base64. For big files, open an upload (POST /uploads) and send the bytes in parts.");
    }),
  );
  app.use("/id/api/media", api);

  // Unfinished uploads go away once their address expired.
  const sweep = setInterval(() => media.sweep(), 3600_000);
  sweep.unref();
}

function reply(res: Response, error: unknown) {
  if (error instanceof MediaError) return res.status(error.status).json({ error: error.message });
  console.error(error);
  res.status(500).json({ error: "Something went wrong." });
}

/** Opens a download from a public https address, for a file whose size the server says. */
async function openDownload(raw: string, max: number, allowPrivate = false) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new MediaError(400, "url is not a web address.");
  }
  if (url.protocol !== "https:" && !(allowPrivate && url.protocol === "http:")) throw new MediaError(400, "url must start with https://.");
  if (!allowPrivate) {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const addresses = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
    if (!addresses.length) throw new MediaError(400, `Could not find ${url.hostname}.`);
    if (addresses.some(isPrivateAddress)) throw new MediaError(400, "That address is on a private network.");
  }
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10 * 60_000) }).catch((e: unknown) => {
    throw new MediaError(502, `Could not download the file: ${e instanceof Error ? e.message : e}`);
  });
  if (!res.ok || !res.body) throw new MediaError(502, `Could not download the file (${res.status}).`);
  const size = Number(res.headers.get("content-length") ?? 0);
  if (!size) throw new MediaError(400, "That server does not say the file's size. Download it and send it in parts instead.");
  if (size > max) throw new MediaError(413, "The file is too big.");
  const name = decodeURIComponent(url.pathname.split("/").pop() || "file");
  return { body: res.body as unknown as AsyncIterable<Uint8Array>, mime: res.headers.get("content-type") ?? undefined, size, name };
}

export { PART_BYTES };
