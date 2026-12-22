import express, { type Express, type Request, type Response } from "express";
import type { User } from "./db.ts";
import type { Viewer } from "./library.ts";
import { Media, MediaError, PART_BYTES, cleanName, mediaType } from "./media.ts";
import { isPrivateAddress } from "./themes-routes.ts";
import { lookup } from "node:dns/promises";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import type { IncomingMessage } from "node:http";
import { get as httpGet } from "node:http";
import { get as httpsGet } from "node:https";
import type { LookupFunction } from "node:net";
import { isIP } from "node:net";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
        const given = { name: b.name ? String(b.name) : undefined, mime: b.mime ? String(b.mime) : undefined };
        const got = await openDownload(b.url, media.maxBytes, deps.allowPrivateFetch, (found) => {
          mediaType(cleanName(given.name ?? found.name), given.mime ?? found.mime);
          if (found.size) deps.checkRoom?.(found.size);
        });
        try {
          const up = media.start(v(res), { name: given.name ?? got.name, size: got.size, mime: given.mime ?? got.mime });
          const token = new URL(up.upload_url).searchParams.get("t")!;
          res.status(201);
          return await media.receive(up.id, token, 0, got.body);
        } catch (error) {
          await got.discard();
          throw error;
        }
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

/** How many redirects a download may follow (signed links of render farms and storage often redirect once). */
const MAX_REDIRECTS = 5;

/**
 * Opens a download from a public https address: a file an agent points to, often the result of another
 * service (a render, a transcript, a video). Redirects are followed by hand, so every hop is checked
 * against private addresses. When the server does not say the size, the file is first saved to a
 * temporary file (up to `max` bytes), then handed over with its real size.
 */
export async function openDownload(raw: string, max: number, allowPrivate = false, check?: (found: { name: string; mime?: string; size: number }) => void) {
  let url = await checkAddress(raw, allowPrivate);
  let res: IncomingMessage;
  for (let hop = 0; ; hop++) {
    res = await request(url, allowPrivate);
    const status = res.statusCode ?? 0;
    const to = status >= 300 && status < 400 ? res.headers.location : undefined;
    if (!to) break;
    res.destroy();
    if (hop >= MAX_REDIRECTS) throw new MediaError(502, "Could not download the file: too many redirects.");
    url = await checkAddress(new URL(to, url).toString(), allowPrivate);
  }
  const status = res.statusCode ?? 0;
  if (status < 200 || status >= 300) {
    res.destroy();
    throw new MediaError(502, `Could not download the file (${status}).`);
  }
  const header = (key: string) => {
    const value = res.headers[key];
    return Array.isArray(value) ? value[0] : value;
  };
  const name = nameFrom(header("content-disposition") ?? null) ?? (decodeURIComponent(url.pathname.split("/").pop() || "") || "file");
  const mime = header("content-type");
  const said = Number(header("content-length") ?? 0);
  try {
    if (said > max) throw new MediaError(413, "The file is too big.");
    // Checked before the bytes come: a wrong type or a full storage costs no download.
    check?.({ name, mime, size: said });
  } catch (error) {
    res.destroy();
    throw error;
  }
  if (said) return { body: res as AsyncIterable<Uint8Array>, mime, size: said, name, discard: async () => void res.destroy() };
  const spooled = await spool(res, max);
  try {
    check?.({ name, mime, size: spooled.size });
  } catch (error) {
    await spooled.discard();
    throw error;
  }
  return { ...spooled, mime, name };
}

/**
 * One GET, without following redirects. The address is checked again when the connection is made
 * (custom DNS lookup), so a name that answers a public address first and a private one next cannot
 * reach the private network.
 */
function request(url: URL, allowPrivate: boolean): Promise<IncomingMessage> {
  const lookupPublic: LookupFunction = (host, options, done) => {
    dnsLookup(host, { ...options, all: true }, (error, addresses) => {
      if (error) return done(error, "", 0);
      const list = addresses as LookupAddress[];
      if (!allowPrivate && (!list.length || list.some((a) => isPrivateAddress(a.address)))) {
        return done(Object.assign(new Error("That address is on a private network."), { code: "EPRIVATE" }), "", 0);
      }
      if (options.all) return (done as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
      done(null, list[0]!.address, list[0]!.family);
    });
  };
  const get = url.protocol === "https:" ? httpsGet : httpGet;
  return new Promise((resolve, reject) => {
    const req = get(url, { lookup: lookupPublic, timeout: 10 * 60_000, headers: { "user-agent": "DadaPage" } }, resolve);
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", (e: Error & { code?: string }) =>
      reject(e.code === "EPRIVATE" ? new MediaError(400, e.message) : new MediaError(502, `Could not download the file: ${e.message}`)),
    );
  });
}

/** A web address an agent gave: https only, and not on a private network (unless allowed, for tests). */
async function checkAddress(raw: string, allowPrivate: boolean): Promise<URL> {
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
  return url;
}

/** The file name a server gives in Content-Disposition, if any. */
export function nameFrom(header: string | null): string | null {
  if (!header) return null;
  const star = /filename\*\s*=\s*(?:[\w-]+)?'[^']*'([^;]+)/i.exec(header);
  if (star) {
    try {
      return decodeURIComponent(star[1]!.trim().replace(/^"|"$/g, "")) || null;
    } catch {
      /* fall back to filename= */
    }
  }
  const plain = /filename\s*=\s*("([^"]*)"|[^;]+)/i.exec(header);
  const value = (plain?.[2] ?? plain?.[1] ?? "").trim();
  return value || null;
}

/** Saves a download of unknown size to a temporary file, then reads it back once its size is known. */
async function spool(body: AsyncIterable<Uint8Array>, max: number): Promise<{ body: AsyncIterable<Uint8Array>; size: number; discard: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "dada-download-"));
  const path = join(dir, "file");
  const out = createWriteStream(path);
  let size = 0;
  try {
    for await (const chunk of body) {
      size += chunk.length;
      if (size > max) throw new MediaError(413, "The file is too big.");
      if (!out.write(chunk)) await new Promise<void>((r) => out.once("drain", () => r()));
    }
    await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())));
  } catch (error) {
    out.destroy();
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
  if (!size) {
    await rm(dir, { recursive: true, force: true });
    throw new MediaError(400, "The file is empty.");
  }
  async function* read() {
    try {
      yield* createReadStream(path) as AsyncIterable<Uint8Array>;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  return { body: read(), size, discard: () => rm(dir, { recursive: true, force: true }) };
}

export { PART_BYTES };
