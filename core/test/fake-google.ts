import { createHash, randomBytes } from "node:crypto";
import express from "express";
import { rateLimit } from "express-rate-limit";
import type { GoogleUrls } from "../src/drive.ts";
import { listen } from "./helpers.ts";

/**
 * A small Google for tests: sign-in (code, refresh, revoke, userinfo) and the parts of Drive that Dada uses
 * (folders, resumable uploads in pieces, listing, download with Range, export, delete).
 */
export interface FakeFile {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  bytes: Buffer;
  modifiedTime: string;
  trashed: boolean;
  /** Made by the app (drive.file) or picked by the person. */
  byApp: boolean;
  /** A folder this account may only read. */
  readOnly?: boolean;
}

export async function fakeGoogle() {
  const app = express();
  // A very high limit: it never slows the tests, and it keeps code scanning quiet.
  app.use(rateLimit({ windowMs: 1_000, limit: 100_000, standardHeaders: false, legacyHeaders: false, validate: false }));
  const files = new Map<string, FakeFile>();
  const codes = new Map<string, { email: string; scope: string }>();
  const access = new Map<string, string>(); // token → email
  const refresh = new Map<string, string>();
  const revoked: string[] = [];
  const uploads = new Map<string, { name: string; parents: string[]; mime: string; size: number; got: Buffer[] }>();
  const puts: { range: string | null; bytes: number }[] = [];
  /** Google's bad moments, one per upload request: a status to answer, "lost" (it kept the piece, the answer never came) or "damaged". */
  const trouble: (number | "ok" | "lost" | "damaged")[] = [];
  let seq = 0;
  const id = () => `f${++seq}xxxxxxxxxxxx`;
  const now = () => new Date(Date.UTC(2026, 11, 20, 12, 0, seq)).toISOString();
  let base = "";

  const auth = (req: express.Request, res: express.Response) => {
    const t = (req.get("authorization") ?? "").replace(/^Bearer /, "");
    if (!access.has(t)) {
      res.status(401).json({ error: { message: "bad token" } });
      return null;
    }
    return access.get(t)!;
  };
  const view = (f: FakeFile) => ({ id: f.id, name: f.name, mimeType: f.mimeType, size: String(f.bytes.length), modifiedTime: f.modifiedTime, parents: f.parents, trashed: f.trashed, ...(f.mimeType.startsWith("application/vnd.google-apps") ? {} : { md5Checksum: createHash("md5").update(f.bytes).digest("hex") }), capabilities: { canAddChildren: !f.readOnly }, webViewLink: `https://drive.example/${f.id}` });

  app.use(express.urlencoded({ extended: false }));
  app.post("/token", (req, res) => {
    if (req.body.grant_type === "authorization_code") {
      const c = codes.get(req.body.code);
      if (!c || !req.body.code_verifier) return res.status(400).json({ error: "invalid_grant" });
      const a = `at_${randomBytes(6).toString("hex")}`;
      const r = `rt_${randomBytes(6).toString("hex")}`;
      access.set(a, c.email);
      refresh.set(r, c.email);
      return res.json({ access_token: a, refresh_token: r, expires_in: 3600, scope: c.scope });
    }
    const email = refresh.get(req.body.refresh_token);
    if (!email) return res.status(400).json({ error: "invalid_grant" });
    const a = `at_${randomBytes(6).toString("hex")}`;
    access.set(a, email);
    res.json({ access_token: a, expires_in: 3600 });
  });
  app.post("/revoke", (req, res) => {
    revoked.push(req.body.token);
    refresh.delete(req.body.token);
    res.json({});
  });
  app.get("/userinfo", (req, res) => {
    const email = auth(req, res);
    if (email) res.json({ email });
  });

  app.get("/drive/v3/files", (req, res) => {
    if (!auth(req, res)) return;
    const qs = String(req.query.q ?? "");
    const parent = /'([^']+)' in parents/.exec(qs)?.[1];
    const onlyFolders = qs.includes("application/vnd.google-apps.folder");
    const list = [...files.values()].filter((f) => f.byApp && !f.trashed && (!parent || f.parents.includes(parent)) && (!onlyFolders || f.mimeType === "application/vnd.google-apps.folder"));
    res.json({ files: list.map(view) });
  });
  app.get("/drive/v3/files/:id", (req, res) => {
    if (!auth(req, res)) return;
    const f = files.get(req.params.id);
    if (!f) return res.status(404).json({ error: { message: "File not found" } });
    if (req.query.alt !== "media") return res.json(view(f));
    const range = req.get("range");
    if (range) {
      const [a, b] = range.replace("bytes=", "").split("-").map(Number);
      const end = Number.isFinite(b) ? b! : f.bytes.length - 1;
      res.status(206).set("content-range", `bytes ${a}-${end}/${f.bytes.length}`).set("accept-ranges", "bytes").send(f.bytes.subarray(a, end + 1));
      return;
    }
    res.set("content-type", f.mimeType).send(f.bytes);
  });
  app.get("/drive/v3/files/:id/export", (req, res) => {
    if (!auth(req, res)) return;
    const f = files.get(req.params.id);
    if (!f) return res.status(404).json({ error: { message: "File not found" } });
    res.type("text/plain").send(f.bytes.toString("utf8"));
  });
  app.delete("/drive/v3/files/:id", (req, res) => {
    if (!auth(req, res)) return;
    files.delete(req.params.id);
    res.status(204).end();
  });
  app.post("/drive/v3/files", express.json(), (req, res) => {
    if (!auth(req, res)) return;
    const f: FakeFile = { id: id(), name: req.body.name, mimeType: req.body.mimeType, parents: req.body.parents ?? ["root"], bytes: Buffer.alloc(0), modifiedTime: now(), trashed: false, byApp: true };
    files.set(f.id, f);
    res.json(view(f));
  });
  app.post("/upload/drive/v3/files", express.json(), (req, res) => {
    if (!auth(req, res)) return;
    const u = `up_${randomBytes(4).toString("hex")}`;
    uploads.set(u, { name: req.body.name, parents: req.body.parents, mime: req.get("x-upload-content-type") ?? "application/octet-stream", size: Number(req.get("x-upload-content-length")), got: [] });
    res.set("location", `${base}/upload-session/${u}`).json({});
  });
  app.put("/upload-session/:u", express.raw({ type: () => true, limit: "100mb" }), (req, res) => {
    const u = uploads.get(req.params.u);
    if (!u) return res.status(404).end();
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const asked = (req.get("content-range") ?? "").startsWith("bytes */");
    puts.push({ range: req.get("content-range") ?? null, bytes: body.length });
    const bad = asked ? undefined : trouble.shift();
    if (typeof bad === "number") return res.status(bad).json({ error: { errors: [{ reason: "userRateLimitExceeded" }] } });
    if (bad === "damaged") body[0]! ^= 1;
    if (!asked) u.got.push(body);
    const have = u.got.reduce((n, b) => n + b.length, 0);
    if (bad === "lost") return req.socket.destroy();
    if (!have && u.size) return res.status(308).end();
    if (have < u.size) return res.status(308).set("range", `bytes=0-${have - 1}`).end();
    const f: FakeFile = { id: id(), name: u.name, mimeType: u.mime, parents: u.parents, bytes: Buffer.concat(u.got), modifiedTime: now(), trashed: false, byApp: true };
    files.set(f.id, f);
    res.json(view(f));
  });

  const server = await listen(app);
  base = server.url;
  const urls: GoogleUrls = { auth: `${base}/auth`, token: `${base}/token`, revoke: `${base}/revoke`, userinfo: `${base}/userinfo`, api: base };
  return {
    urls,
    files,
    revoked,
    puts,
    trouble,
    close: server.close,
    /** Google's consent screen said yes: the code the callback receives. */
    code(email: string, scope = "openid email https://www.googleapis.com/auth/drive.file") {
      const c = `code_${randomBytes(6).toString("hex")}`;
      codes.set(c, { email, scope });
      return c;
    },
    /** A file the person has in their Drive and picks in the Picker. */
    picked(name: string, mimeType: string, text: string): FakeFile {
      const f: FakeFile = { id: id(), name, mimeType, parents: ["root"], bytes: Buffer.from(text), modifiedTime: now(), trashed: false, byApp: false };
      files.set(f.id, f);
      return f;
    },
    touch(fileId: string, text: string) {
      const f = files.get(fileId)!;
      f.bytes = Buffer.from(text);
      f.modifiedTime = new Date(Date.parse(f.modifiedTime) + 60_000).toISOString();
    },
    byName: (name: string) => [...files.values()].find((f) => f.name === name),
    expireAll: () => access.clear(),
  };
}
