import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import express, { type Express, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import type { User } from "./db.ts";
import type { Viewer } from "./library.ts";
import { type MediaAccess, splitKey } from "./media-access.ts";
import { Media, MediaError, PART_BYTES, attachment, cleanName, mediaType } from "./media.ts";
import { createReadStream } from "node:fs";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { distinctNames, zipSize, zipStream } from "./zip-stream.ts";
import { DOWNLOAD_FAILED, DownloadError, publicFetch, saveTo, TooBig } from "./public-fetch.ts";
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
 *                                                    (?download=1 saves it)
 *   GET  /id/media/zip/<name>?f=<id>,<id>            several files in one .zip
 *
 * In a project whose files are private (see media-access.ts), a file needs the person's
 * session or a key: /id/media/<id>~<key>/<name>. A .zip takes one key for
 * many files (see openedByJoined in media-access.ts). Keys come from
 *   POST /id/api/media/keys       {ids}        for the person (the page view adds them before showing a page)
 *   POST /id/internal/media/keys  {page, ids}  for a page shown on the pages' domain (artifact-server)
 */

/** The most files in one .zip. */
const ZIP_FILES = 500;

export interface MediaDeps {
  media: Media;
  currentUser: (req: Request) => User | null;
  currentWorkspace: (user: User, req: Request) => { workspace: { id: string; name: string }; role: Viewer["role"] } | null;
  bearerUser: (req: Request) => Promise<User | null>;
  /** Projects whose files are private. Left out (tests): every file opens by its address. */
  access?: MediaAccess;
  /** The app's address, where people sign in. */
  publicUrl?: string;
  /** A call from another Dada service, with the internal secret. */
  internalOk?: (req: Request) => boolean;
  /** Refuses a new file when the organisation's storage is full (hosted only). */
  checkRoom?: (bytes: number) => void;
  /** Lets tests fetch from addresses a real server would refuse. */
  allowPrivateFetch?: boolean;
}

/** Refused media requests from one address, per minute, before it has to wait. */
export const REFUSED_PER_MINUTE = 1000;

export function mountMedia(app: Express, deps: MediaDeps): void {
  const { media, access } = deps;

  // ---------- serving ----------
  // Only refusals (and downloads cut short) count: a page may load hundreds of pictures at once.
  // No rate headers: these answers are kept by caches.
  const refused = rateLimit({ windowMs: 60_000, limit: REFUSED_PER_MINUTE, skipSuccessfulRequests: true, standardHeaders: false, legacyHeaders: false, validate: { trustProxy: false } });
  // Someone who opens a private address may sign in; a picture in a page just stays empty.
  const signIn = (req: Request, res: Response, here: string) =>
    req.get("sec-fetch-dest") === "document" ? res.redirect(`${deps.publicUrl ?? ""}/id/login?next=${encodeURIComponent(here)}`) : res.status(401).send("Sign in first.");

  // Several files in one .zip: ?f=<id>,<id>… Ids go without their "med_", to keep the address short: a gallery
  // can hold 300 files. A private file is written <id>~<n>: it is opened by the key number n of k (see openedByJoined in media-access.ts).
  // Else it takes the person's session. One file that may not be opened refuses the whole .zip: never a part of it in silence.
  app.get("/id/media/zip/:name", refused, async (req, res) => {
    const asked = new Map<string, number | null>();
    for (const part of String(req.query.f ?? "").split(",").slice(0, ZIP_FILES)) {
      const [id, n] = part.split("~");
      asked.set(`med_${id}`, n ? Number(n) : null);
    }
    const found = [...asked.keys()].flatMap((id) => media.fileById(id) ?? []);
    if (!found.length) return res.status(404).send("Not found");
    const closed = access ? [...asked.keys()].filter((id) => access.isPrivate(id)) : [];
    if (closed.length) {
      const opened = access!.openedByJoined(asked, String(req.query.k ?? "").split(","));
      const left = closed.filter((id) => !opened.has(id));
      if (left.length) {
        res.set("Cache-Control", "private, no-store");
        const user = deps.currentUser(req);
        if (!user) return signIn(req, res, req.originalUrl);
        if (!left.every((id) => access!.personMayOpen(user.id, id))) return res.status(404).send("Not found");
      }
    }
    const files = distinctNames(found);
    res.set({
      "Content-Type": "application/zip",
      "Content-Length": String(zipSize(files)),
      "Content-Disposition": attachment(String(req.params.name)),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    });
    // The person may stop the download: pipeline then closes the file being read.
    await pipeline(Readable.from(zipStream(files), { objectMode: false }), res).catch(() => res.destroy());
  });

  // ?download=1 saves the file instead of showing it. Pages live on another domain, where the browser ignores a link's "download".
  app.get("/id/media/:id/:name", refused, (req, res) => {
    const { id, key } = splitKey(String(req.params.id));
    const file = media.file(id, String(req.params.name));
    if (!file) {
      if (media.uploading(id)) return res.status(404).set("Retry-After", "30").send("This file is still being uploaded.");
      return res.status(404).send("Not found");
    }
    const closed = access?.isPrivate(id) ?? false;
    const keyed = closed && access!.validKey(id, key);
    if (closed && !keyed) {
      res.set("Cache-Control", "private, no-store");
      const user = deps.currentUser(req);
      if (!user) return signIn(req, res, `/id/media/${id}/${encodeURIComponent(file.name)}${req.query.download === "1" ? "?download=1" : ""}`);
      if (!access!.personMayOpen(user.id, id)) return res.status(404).send("Not found");
    }
    // Opened with the person's session: for the app only, checked again each time.
    const session = closed && !keyed;
    res.set({
      ...(session ? {} : { "Access-Control-Allow-Origin": "*" }),
      "Cross-Origin-Resource-Policy": session ? "same-origin" : "cross-origin",
      "Cache-Control": session ? "private, no-cache" : keyed ? "private, max-age=21600" : "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "Content-Type": file.mime,
      ...(req.query.download === "1" ? { "Content-Disposition": attachment(file.name) } : {}),
    });
    // sendFile answers Range requests (video seeking) and conditional requests itself.
    res.sendFile(file.path, { headers: { "Content-Type": file.mime }, etag: true, lastModified: true, cacheControl: false, dotfiles: "allow" }, (error) => {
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
      const agent = !!user;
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
      res.locals.agent = agent;
      next();
    } catch (error) {
      next(error);
    }
  });
  const v = (res: Response) => res.locals.viewer as Viewer;
  const handle = (fn: (req: Request, res: Response) => unknown) => async (req: Request, res: Response) => {
    try {
      const out = await fn(req, res);
      // An agent has no session: the addresses it gets carry their key.
      if (!res.headersSent) res.json(res.locals.agent && access ? access.sealJson(v(res), out) : out);
    } catch (error) {
      reply(res, error);
    }
  };

  const idsOf = (req: Request) => (Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).map(String) : []);
  api.post("/keys", handle((req, res) => ({ keys: access?.keysFor(v(res), idsOf(req)) ?? {} })));
  app.post("/id/internal/media/keys", express.json({ limit: "1mb" }), (req, res) => {
    if (!deps.internalOk?.(req)) return res.status(401).json({ error: "unauthorized" });
    res.json({ keys: access?.keysForPage(String(req.body?.page ?? ""), idsOf(req)) ?? {} });
  });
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
  void sweepSpools();
  const sweep = setInterval(() => {
    media.sweep();
    void sweepSpools();
  }, 3600_000);
  sweep.unref();
}

function reply(res: Response, error: unknown) {
  if (error instanceof MediaError) return res.status(error.status).json({ error: error.message });
  console.error(error);
  res.status(500).json({ error: "Something went wrong." });
}

/** How many redirects a download may follow (signed links of render farms and storage often redirect once). */
const MAX_REDIRECTS = 5;
/** A file whose size the server does not say is kept on disk first: at most this much. */
export const UNSIZED_MAX = 2 * 1024 ** 3;
/** The longest a download may take, start to end. */
const DOWNLOAD_HOURS = 2;
const SPOOL_PREFIX = "dada-download-";

/**
 * Opens a download from a public https address: a file an agent points to, often the result of another
 * service (a render, a transcript, a video). Only public addresses are reached, at each redirect too
 * (see public-fetch.ts). When the server does not say the size, the file is first saved to a
 * temporary file (up to UNSIZED_MAX), then handed over with its real size.
 */
export async function openDownload(raw: string, max: number, allowPrivate = false, check?: (found: { name: string; mime?: string; size: number }) => void) {
  const res = await publicFetch(raw, { allowPrivate, timeoutMs: 60_000, maxRedirects: MAX_REDIRECTS }).catch((e: unknown) => {
    throw e instanceof DownloadError && e.kind === "address" ? new MediaError(400, e.message) : new MediaError(502, DOWNLOAD_FAILED);
  });
  const body = res.body as unknown as ReadableStream<Uint8Array> & AsyncIterable<Uint8Array>;
  const name = nameFrom(res.headers.get("content-disposition")) ?? (safeDecode(res.finalUrl.pathname.split("/").pop() ?? "") || "file");
  const mime = res.headers.get("content-type") ?? undefined;
  const said = Number(res.headers.get("content-length") ?? 0);
  try {
    if (said > max) throw new MediaError(413, "The file is too big.");
    // Checked before the bytes come: a wrong type or a full storage costs no download.
    check?.({ name, mime, size: said });
  } catch (error) {
    await body.cancel().catch(() => {});
    throw error;
  }
  if (said) return { body: body as AsyncIterable<Uint8Array>, mime, size: said, name, discard: () => body.cancel().catch(() => {}) };
  const spooled = await spool(body, Math.min(max, UNSIZED_MAX), (bytes) => check?.({ name, mime, size: bytes }));
  return { ...spooled, mime, name };
}

/** The file name a server gives in Content-Disposition, if any. */
export function nameFrom(header: string | null): string | null {
  if (!header) return null;
  const star = /filename\*\s*=\s*(?:[\w-]+)?'[^']*'([^;]+)/i.exec(header);
  if (star) {
    const decoded = safeDecode(star[1]!.trim().replace(/^"|"$/g, ""));
    if (decoded) return decoded;
  }
  const plain = /filename\s*=\s*("([^"]*)"|[^;]+)/i.exec(header);
  const value = (plain?.[2] ?? plain?.[1] ?? "").trim();
  return value || null;
}

/** decodeURIComponent that keeps the text as it is when a "%" is malformed. */
function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * Saves a download of unknown size to a temporary file, then reads it back once its size is known.
 * `check` sees the size as it grows (the storage quota), so a full storage stops the download early.
 */
async function spool(body: AsyncIterable<Uint8Array>, max: number, check: (bytesSoFar: number) => void): Promise<{ body: AsyncIterable<Uint8Array>; size: number; discard: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), SPOOL_PREFIX));
  const discard = () => rm(dir, { recursive: true, force: true });
  const path = join(dir, "file");
  const deadline = Date.now() + DOWNLOAD_HOURS * 3600_000;
  let size: number;
  let asked = 0;
  try {
    size = await saveTo(body, path, max, (bytes) => {
      if (Date.now() > deadline) throw new MediaError(504, DOWNLOAD_FAILED);
      // The quota is asked every 8 MB, not at every chunk.
      if (bytes - asked >= 8 * 1024 * 1024) {
        asked = bytes;
        check(bytes);
      }
    });
    check(size);
  } catch (error) {
    await discard();
    if (error instanceof TooBig) throw new MediaError(413, "The file is too big.");
    if (error instanceof MediaError) throw error;
    throw new MediaError(502, DOWNLOAD_FAILED);
  }
  if (!size) {
    await discard();
    throw new MediaError(400, "The file is empty.");
  }
  async function* read() {
    try {
      yield* createReadStream(path) as AsyncIterable<Uint8Array>;
    } finally {
      await discard();
    }
  }
  return { body: read(), size, discard };
}

/** Removes temporary downloads left by a stop in the middle (older than a day). */
export async function sweepSpools(now = Date.now()): Promise<number> {
  let removed = 0;
  for (const entry of await readdir(tmpdir()).catch(() => [] as string[])) {
    if (!entry.startsWith(SPOOL_PREFIX)) continue;
    const path = join(tmpdir(), entry);
    const info = await stat(path).catch(() => null);
    if (info && now - info.mtimeMs > 24 * 3600_000) {
      await rm(path, { recursive: true, force: true });
      removed++;
    }
  }
  return removed;
}

export { PART_BYTES };
