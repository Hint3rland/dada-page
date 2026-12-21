import { createHash, randomBytes } from "node:crypto";
import { open, stat } from "node:fs/promises";
import { ConnectionError, type Connections, type DriveApp } from "./connections.ts";

/**
 * Google Drive, with the "drive.file" access only: Dada sees the files it made and the ones the person picks.
 * Plain fetch, no Google library. Addresses can be moved for tests (DADA_GOOGLE_*_URL).
 */

export const DRIVE_SCOPES = ["openid", "email", "https://www.googleapis.com/auth/drive.file"];
const FOLDER = "application/vnd.google-apps.folder";

export interface GoogleUrls {
  auth: string;
  token: string;
  revoke: string;
  userinfo: string;
  /** https://www.googleapis.com: Drive's API and its upload address live under it. */
  api: string;
}

export function googleUrls(env: NodeJS.ProcessEnv = process.env): GoogleUrls {
  return {
    auth: env.DADA_GOOGLE_AUTH_URL?.trim() || "https://accounts.google.com/o/oauth2/v2/auth",
    token: env.DADA_GOOGLE_TOKEN_URL?.trim() || "https://oauth2.googleapis.com/token",
    revoke: env.DADA_GOOGLE_REVOKE_URL?.trim() || "https://oauth2.googleapis.com/revoke",
    userinfo: env.DADA_GOOGLE_USERINFO_URL?.trim() || "https://openidconnect.googleapis.com/v1/userinfo",
    api: (env.DADA_GOOGLE_API_URL?.trim() || "https://www.googleapis.com").replace(/\/+$/, ""),
  };
}

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  webViewLink?: string;
  parents?: string[];
  trashed?: boolean;
}

const FIELDS = "id,name,mimeType,size,modifiedTime,webViewLink,parents,trashed";
/** Big files go up in pieces of this size (a multiple of 256 KiB, as Google asks). */
export const CHUNK = 16 * 1024 * 1024;

/** Bytes made on the fly (an encrypted backup), read piece by piece as Drive takes them. */
export interface UploadSource {
  size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

const b64url = (b: Buffer) => b.toString("base64url");

export class Drive {
  constructor(
    private readonly app: DriveApp,
    private readonly connections: Connections,
    readonly urls: GoogleUrls = googleUrls(),
  ) {}

  get pickerReady(): boolean {
    return !!(this.app.apiKey && this.app.appId);
  }

  picker(): { apiKey: string; appId: string; clientId: string } | null {
    return this.app.apiKey && this.app.appId ? { apiKey: this.app.apiKey, appId: this.app.appId, clientId: this.app.clientId } : null;
  }

  // ---------- linking ----------

  /** Where to send the person, and what to keep until they come back. */
  start(redirectUri: string, state: string, loginHint?: string): { url: string; verifier: string } {
    const verifier = b64url(randomBytes(32));
    const challenge = b64url(createHash("sha256").update(verifier).digest());
    const u = new URL(this.urls.auth);
    u.searchParams.set("client_id", this.app.clientId);
    u.searchParams.set("redirect_uri", redirectUri);
    u.searchParams.set("response_type", "code");
    u.searchParams.set("scope", DRIVE_SCOPES.join(" "));
    u.searchParams.set("access_type", "offline");
    u.searchParams.set("include_granted_scopes", "true");
    // Asking again each time is the only way Google gives a lasting access to an account linked before.
    u.searchParams.set("prompt", "consent");
    u.searchParams.set("state", state);
    u.searchParams.set("code_challenge", challenge);
    u.searchParams.set("code_challenge_method", "S256");
    if (loginHint) u.searchParams.set("login_hint", loginHint);
    return { url: u.toString(), verifier };
  }

  async finish(code: string, verifier: string, redirectUri: string): Promise<{ email: string; refresh_token?: string; access_token: string; expires_in?: number; scope: string }> {
    const r = await fetch(this.urls.token, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, code_verifier: verifier, client_id: this.app.clientId, client_secret: this.app.clientSecret, redirect_uri: redirectUri, grant_type: "authorization_code" }),
    });
    const t = (await r.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string };
    if (!r.ok || !t.access_token) throw new ConnectionError(502, `Google a refusé la connexion${t.error ? ` (${t.error})` : ""}.`);
    const scope = t.scope ?? "";
    if (!scope.includes("drive.file")) throw new ConnectionError(400, "L'accès aux fichiers Drive n'a pas été donné. Recommencez et laissez la case Drive cochée.");
    const u = await fetch(this.urls.userinfo, { headers: { authorization: `Bearer ${t.access_token}` } });
    const info = (await u.json().catch(() => ({}))) as { email?: string };
    if (!info.email) throw new ConnectionError(502, "Google n'a pas donné l'adresse du compte.");
    return { email: info.email.toLowerCase(), refresh_token: t.refresh_token, access_token: t.access_token, expires_in: t.expires_in, scope };
  }

  /** Tell Google to forget Dada's access. Best effort. */
  async revoke(connectionId: string): Promise<void> {
    const t = this.connections.googleTokens(connectionId);
    if (!t) return;
    await fetch(this.urls.revoke, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: t.refresh }) }).catch(() => undefined);
  }

  // ---------- access ----------

  /** A fresh access token, renewed when it is about to end. */
  async token(connectionId: string): Promise<string> {
    const t = this.connections.googleTokens(connectionId);
    if (!t) throw new ConnectionError(404, "Ce Google Drive n'est plus relié.");
    if (t.access && t.exp > Date.now() + 30_000) return t.access;
    const r = await fetch(this.urls.token, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ refresh_token: t.refresh, client_id: this.app.clientId, client_secret: this.app.clientSecret, grant_type: "refresh_token" }),
    });
    const body = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
    if (!r.ok || !body.access_token) {
      if (body.error === "invalid_grant") {
        this.connections.broken(connectionId, "Google a retiré l'accès. Reliez le Drive à nouveau.");
        throw new ConnectionError(401, "Google a retiré l'accès à ce Drive. Reliez-le à nouveau dans Réglages > Outils reliés.");
      }
      throw new ConnectionError(502, `Google ne répond pas (${r.status}). Nouvel essai plus tard.`);
    }
    this.connections.saveAccess(connectionId, body.access_token, body.expires_in ?? 3600);
    return body.access_token;
  }

  private async call(connectionId: string, path: string, init: RequestInit = {}): Promise<Response> {
    const access = await this.token(connectionId);
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${access}`);
    const r = await fetch(path.startsWith("http") ? path : `${this.urls.api}${path}`, { ...init, headers });
    if (r.status === 401) this.connections.broken(connectionId, "Google a refusé l'accès.");
    return r;
  }

  private async json<T>(connectionId: string, path: string, init: RequestInit = {}): Promise<T> {
    const r = await this.call(connectionId, path, init);
    const body = (await r.json().catch(() => ({}))) as T & { error?: { message?: string } };
    if (!r.ok) throw new ConnectionError(r.status === 404 ? 404 : 502, `Drive : ${body.error?.message ?? `erreur ${r.status}`}`);
    this.connections.touch(connectionId);
    return body;
  }

  // ---------- files ----------

  meta(connectionId: string, fileId: string): Promise<DriveFile> {
    return this.json(connectionId, `/drive/v3/files/${encodeURIComponent(fileId)}?fields=${FIELDS}&supportsAllDrives=true`);
  }

  async children(connectionId: string, parentId: string, onlyFolders = false): Promise<DriveFile[]> {
    const out: DriveFile[] = [];
    let pageToken = "";
    do {
      const q = `'${parentId.replace(/'/g, "")}' in parents and trashed = false${onlyFolders ? ` and mimeType = '${FOLDER}'` : ""}`;
      const r = await this.json<{ files: DriveFile[]; nextPageToken?: string }>(
        connectionId,
        `/drive/v3/files?q=${encodeURIComponent(q)}&fields=${encodeURIComponent(`nextPageToken,files(${FIELDS})`)}&pageSize=200&orderBy=createdTime${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`,
      );
      out.push(...r.files);
      pageToken = r.nextPageToken ?? "";
    } while (pageToken && out.length < 5000);
    return out;
  }

  createFolder(connectionId: string, name: string, parentId?: string | null): Promise<DriveFile> {
    return this.json(connectionId, `/drive/v3/files?fields=${FIELDS}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, mimeType: FOLDER, ...(parentId ? { parents: [parentId] } : {}) }),
    });
  }

  /** The folder named so under the parent, made if missing. A known id is checked first (it may be in the trash). */
  async folder(connectionId: string, name: string, parentId: string | null, known?: string | null): Promise<string> {
    if (known) {
      const f = await this.meta(connectionId, known).catch(() => null);
      if (f && !f.trashed) return f.id;
    }
    if (parentId) {
      const found = (await this.children(connectionId, parentId, true)).find((f) => f.name === name);
      if (found) return found.id;
    }
    return (await this.createFolder(connectionId, name, parentId)).id;
  }

  /** The "Dada Page" folder at the top of the person's Drive. */
  async root(connectionId: string): Promise<string> {
    const c = this.connections.get(connectionId);
    const id = await this.folder(connectionId, "Dada Page", null, c?.root_id);
    if (id !== c?.root_id) this.connections.setRoot(connectionId, id);
    return id;
  }

  /** Send a file: small ones at once, big ones in resumable pieces read from disk. */
  async upload(connectionId: string, input: { name: string; mime: string; parentId: string; path?: string; body?: Uint8Array; source?: UploadSource }): Promise<DriveFile> {
    const size = input.body ? input.body.byteLength : input.source ? input.source.size : (await stat(input.path!)).size;
    const start = await this.call(connectionId, `${this.urls.api}/upload/drive/v3/files?uploadType=resumable&fields=${FIELDS}`, {
      method: "POST",
      headers: { "content-type": "application/json; charset=UTF-8", "x-upload-content-type": input.mime, "x-upload-content-length": String(size) },
      body: JSON.stringify({ name: input.name, parents: [input.parentId] }),
    });
    const session = start.headers.get("location");
    if (!start.ok || !session) throw new ConnectionError(502, `Drive n'accepte pas l'envoi (${start.status}).`);
    if (size === 0 || input.body) {
      const r = await this.put(connectionId, session, input.body ?? new Uint8Array(0), 0, size, input.mime);
      if (!("id" in r)) throw new ConnectionError(502, "Drive n'a pas tout reçu.");
      return r;
    }
    if (input.source) {
      let offset = 0;
      for (;;) {
        const buf = await input.source.read(offset, Math.min(CHUNK, size - offset));
        const r = await this.put(connectionId, session, buf, offset, size, input.mime);
        if ("id" in r) return r;
        offset = r.next;
      }
    }
    const fh = await open(input.path!, "r");
    try {
      let offset = 0;
      for (;;) {
        const len = Math.min(CHUNK, size - offset);
        const buf = new Uint8Array(len);
        const { bytesRead } = await fh.read(buf, 0, len, offset);
        if (bytesRead !== len) throw new ConnectionError(500, "Lecture du fichier interrompue.");
        const r = await this.put(connectionId, session, buf, offset, size, input.mime);
        if ("id" in r) return r;
        offset = r.next;
      }
    } finally {
      await fh.close();
    }
  }

  private async put(connectionId: string, session: string, bytes: Uint8Array, offset: number, size: number, mime: string): Promise<DriveFile | { next: number }> {
    const access = await this.token(connectionId);
    const end = offset + bytes.byteLength;
    const headers: Record<string, string> = { authorization: `Bearer ${access}`, "content-type": mime };
    if (size > 0) headers["content-range"] = `bytes ${offset}-${end - 1}/${size}`;
    for (let attempt = 0; ; attempt++) {
      const r = await fetch(session, { method: "PUT", headers, body: bytes as unknown as BodyInit });
      if (r.status === 200 || r.status === 201) {
        this.connections.touch(connectionId);
        return (await r.json()) as DriveFile;
      }
      if (r.status === 308) {
        const range = r.headers.get("range");
        return { next: range ? Number(range.split("-")[1]) + 1 : end };
      }
      if ((r.status >= 500 || r.status === 429) && attempt < 3) {
        await new Promise((ok) => setTimeout(ok, 1000 * 2 ** attempt));
        continue;
      }
      throw new ConnectionError(502, `Drive a coupé l'envoi (${r.status}).`);
    }
  }

  async remove(connectionId: string, fileId: string): Promise<void> {
    const r = await this.call(connectionId, `/drive/v3/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`, { method: "DELETE" });
    if (!r.ok && r.status !== 404) throw new ConnectionError(502, `Drive refuse la suppression (${r.status}).`);
  }

  /** The file's bytes, as Google sends them (a stream). Range is passed on for videos. */
  download(connectionId: string, fileId: string, range?: string): Promise<Response> {
    return this.call(connectionId, `/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, range ? { headers: { range } } : {});
  }

  /**
   * The text of a file, for search and agents: Google Docs and Slides as text, Sheets as CSV,
   * Markdown and plain text as they are. Other files: no text (found by their name).
   */
  async text(connectionId: string, f: DriveFile, max: number): Promise<string> {
    const exportAs: Record<string, string> = {
      "application/vnd.google-apps.document": "text/plain",
      "application/vnd.google-apps.presentation": "text/plain",
      "application/vnd.google-apps.spreadsheet": "text/csv",
    };
    let r: Response;
    if (exportAs[f.mimeType]) r = await this.call(connectionId, `/drive/v3/files/${encodeURIComponent(f.id)}/export?mimeType=${encodeURIComponent(exportAs[f.mimeType]!)}`);
    else if (/^text\/|markdown|json|csv/.test(f.mimeType) || /\.(md|markdown|txt|csv)$/i.test(f.name)) {
      if (Number(f.size ?? 0) > max * 4) return "";
      r = await this.download(connectionId, f.id);
    } else return "";
    if (!r.ok) return "";
    return (await r.text()).slice(0, max);
  }
}
