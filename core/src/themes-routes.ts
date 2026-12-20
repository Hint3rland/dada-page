import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import type { User } from "./db.ts";
import type { Library, Viewer } from "./library.ts";
import { FILE_KINDS, MAX_FILE_BYTES, ThemeError, type FileKind, type Theme, type ThemeOffer, type Themes, themeCss } from "./themes.ts";
import { errorBox, esc, page } from "./views.ts";

/**
 * HTTP for team themes.
 *
 * JSON API under /id/api/themes, for the connector (the person's bearer token, or the internal secret)
 * and the web app (session cookie):
 *   GET    /                       every theme, the team's theme and each project's
 *   GET    /resolve?theme=&folder= the theme that applies (asked > folder > team > clair), whole
 *   GET    /:id?version=           one theme, whole, with its versions
 *   POST   /                       {name, description?, based_on?, spec?}  a new draft
 *   PATCH  /:id                    {name?, description?, spec?, expected_version?}  a new version
 *   POST   /files                  {kind, url} or {kind, data_base64, filename?}  stores a file, returns its address
 *   Admins, from the app only (an agent never approves or applies a theme):
 *   POST   /:id/approve, POST /:id/lock {locked}, PUT /assign {folder_id|null, theme_id|null}, DELETE /:id
 *
 * Files: GET /id/theme-files/<hash>.<ext>, public, never changes (the name is the content's hash).
 * Settings page: /id/settings/themes.
 */

export interface ThemesDeps {
  themes: Themes;
  library: Library;
  currentUser: (req: Request) => User | null;
  currentWorkspace: (user: User, req: Request) => { workspace: { id: string; name: string }; role: Viewer["role"] } | null;
  bearerUser: (req: Request) => Promise<User | null>;
  requireUser: (req: Request, res: Response) => User | null;
  sameOrigin: (req: Request, res: Response, next: NextFunction) => void;
  /** The app's address, e.g. https://pages.example.com, written in the text copied for an agent. */
  publicUrl?: string;
  /** Lets tests fetch from addresses a real server would refuse. */
  allowPrivateFetch?: boolean;
}

export function mountThemes(app: Express, deps: ThemesDeps): void {
  const { themes, library } = deps;

  // ---------- files ----------
  app.get("/id/theme-files/:name", (req, res) => {
    const file = themes.file(String(req.params.name));
    if (!file) return res.status(404).send("Not found");
    res
      .set("Access-Control-Allow-Origin", "*")
      .set("Cache-Control", "public, max-age=31536000, immutable")
      .set("X-Content-Type-Options", "nosniff")
      .set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
      .type(file.mime)
      .send(Buffer.from(file.data));
  });

  // ---------- API ----------
  const api = express.Router();
  api.use(express.json({ limit: "8mb" }));
  api.use(async (req, res, next) => {
    try {
      let user = await deps.bearerUser(req);
      let via: "agent" | "app" = "agent";
      if (!user) {
        user = deps.currentUser(req);
        via = "app";
        if (user && req.method !== "GET") {
          const origin = req.get("origin");
          const host = `${req.protocol}://${req.get("host")}`;
          if (origin && origin !== host) return res.status(403).json({ error: "Cross-site request refused." });
        }
      }
      const ws = user ? deps.currentWorkspace(user, req) : null;
      if (!user || !ws) return res.status(401).json({ error: "Sign in first." });
      res.locals.viewer = { userId: user.id, workspaceId: ws.workspace.id, role: ws.role } satisfies Viewer;
      res.locals.via = via;
      next();
    } catch (error) {
      next(error);
    }
  });
  const v = (res: Response) => res.locals.viewer as Viewer;
  const via = (res: Response) => res.locals.via as "agent" | "app";
  const appOnly = (res: Response) => {
    if (via(res) !== "app") throw new ThemeError(403, "Only a person in the app can approve a theme or choose the team's theme.");
  };
  const handle = (fn: (req: Request, res: Response) => unknown) => async (req: Request, res: Response) => {
    try {
      const out = await fn(req, res);
      if (!res.headersSent) res.json(out);
    } catch (error) {
      if (error instanceof ThemeError) return res.status(error.status).json({ error: error.message });
      console.error(error);
      res.status(500).json({ error: "Something went wrong." });
    }
  };
  const folderChain = (viewer: Viewer, folder: unknown): string[] => {
    if (!folder) return [];
    const f = library.findFolder(viewer, String(folder));
    if (!f) throw new ThemeError(404, `No folder "${folder}".`);
    return library.pathOf(f.id).map((x) => x.id).reverse();
  };
  /** The theme as a stylesheet (?format=css): --theme-* variables and the team's fonts. */
  // applied_from "default": nobody chose a theme (the team or project has none); a brick may then keep its own look.
  const cssReply = (res: Response, t: Theme & { applied_from?: string }) => {
    res
      .type("css")
      .set("Cache-Control", "private, no-cache")
      .set("x-dada-theme", JSON.stringify({ id: t.id, version: t.version, name: t.name, applied_from: t.applied_from ?? "asked" }))
      .send(themeCss(t));
    return null;
  };
  const withUse = (viewer: Viewer, t: Theme) => {
    const a = themes.assignments(viewer);
    return { ...t, used_by_team: a.team === t.id, used_by_folders: a.folders.filter((f) => f.theme_id === t.id).map((f) => f.folder_id) };
  };

  api.get(
    "/",
    handle((_req, res) => {
      const viewer = v(res);
      const a = themes.assignments(viewer);
      const folders = a.folders.map((f) => {
        const folder = library.findFolder(viewer, f.folder_id);
        return folder ? { ...f, path: [...library.pathOf(folder.id).map((x) => x.name)].join("/") } : null;
      });
      return { themes: themes.list(viewer), team: a.team, folders: folders.filter(Boolean) };
    }),
  );
  api.get(
    "/resolve",
    handle((req, res) => {
      const viewer = v(res);
      const t = themes.resolve(viewer, { theme: req.query.theme ? String(req.query.theme) : null, folderChain: folderChain(viewer, req.query.folder) });
      if (req.query.format === "css") return cssReply(res, t);
      return t;
    }),
  );
  api.post(
    "/files",
    handle(async (req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const kind = String(body.kind ?? "") as FileKind;
      if (!FILE_KINDS.includes(kind)) throw new ThemeError(400, `kind must be one of: ${FILE_KINDS.join(", ")}.`);
      let bytes: Uint8Array;
      let mime: string | undefined;
      if (typeof body.data_base64 === "string") {
        const b64 = body.data_base64.replace(/^data:[^,]*,/, "");
        bytes = new Uint8Array(Buffer.from(b64, "base64"));
      } else if (typeof body.url === "string") {
        ({ bytes, mime } = await download(body.url, deps.allowPrivateFetch));
      } else {
        throw new ThemeError(400, "Send url (https) or data_base64.");
      }
      return themes.addFile(v(res), { kind, bytes, mime, filename: body.filename ? String(body.filename) : undefined });
    }),
  );
  api.get(
    "/:id",
    handle((req, res) => {
      const viewer = v(res);
      const version = req.query.version ? Number(req.query.version) : undefined;
      const t = themes.get(viewer, String(req.params.id), version);
      if (req.query.format === "css") return cssReply(res, t);
      return { ...withUse(viewer, t), versions: themes.versions(viewer, t.id) };
    }),
  );
  api.post(
    "/",
    handle((req, res) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      const t = themes.create(v(res), { name: String(b.name ?? ""), description: b.description as string | undefined, based_on: b.based_on as string | undefined, spec: b.spec }, via(res));
      res.status(201);
      return t;
    }),
  );
  api.post(
    "/:id/duplicate",
    handle((req, res) => {
      const t = themes.duplicate(v(res), String(req.params.id), { name: req.body?.name ? String(req.body.name) : undefined }, via(res));
      res.status(201);
      return t;
    }),
  );
  api.patch(
    "/:id",
    handle((req, res) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      return themes.update(
        v(res),
        String(req.params.id),
        {
          name: b.name as string | undefined,
          description: b.description as string | undefined,
          spec: b.spec,
          expected_version: b.expected_version === undefined ? undefined : Number(b.expected_version),
        },
        via(res),
      );
    }),
  );
  api.post(
    "/:id/approve",
    handle((req, res) => {
      appOnly(res);
      return themes.approve(v(res), String(req.params.id));
    }),
  );
  api.post(
    "/:id/lock",
    handle((req, res) => {
      appOnly(res);
      return themes.setLocked(v(res), String(req.params.id), req.body?.locked !== false);
    }),
  );
  api.put(
    "/assign",
    handle((req, res) => {
      appOnly(res);
      const viewer = v(res);
      const folderId = req.body?.folder_id ? String(req.body.folder_id) : null;
      if (folderId && !library.canSeeFolder(viewer, folderId)) throw new ThemeError(404, "Folder not found.");
      themes.assign(viewer, folderId, req.body?.theme_id ? String(req.body.theme_id) : null);
      return themes.assignments(viewer);
    }),
  );
  api.delete(
    "/:id",
    handle((req, res) => {
      appOnly(res);
      themes.delete(v(res), String(req.params.id));
      return { deleted: true };
    }),
  );
  app.use("/id/api/themes", api);

  // ---------- settings page (simple; the full screen comes later) ----------
  const viewerOf = (req: Request, res: Response): { user: User; viewer: Viewer } | null => {
    const user = deps.requireUser(req, res);
    if (!user) return null;
    const ws = deps.currentWorkspace(user, req)!;
    return { user, viewer: { userId: user.id, workspaceId: ws.workspace.id, role: ws.role } };
  };
  app.get("/id/settings/themes", (req, res) => {
    const who = viewerOf(req, res);
    if (!who) return;
    res.send(settingsPage(themes, library, who.user, who.viewer, { publicUrl: deps.publicUrl, error: req.query.error ? String(req.query.error) : undefined }));
  });
  app.post("/id/settings/themes", express.urlencoded({ extended: false }), deps.sameOrigin, (req, res) => {
    const who = viewerOf(req, res);
    if (!who) return;
    const { viewer } = who;
    const b = req.body as Record<string, string>;
    try {
      switch (b.action) {
        case "approve":
          themes.approve(viewer, b.theme_id);
          break;
        case "lock":
          themes.setLocked(viewer, b.theme_id, true);
          break;
        case "unlock":
          themes.setLocked(viewer, b.theme_id, false);
          break;
        case "delete":
          themes.delete(viewer, b.theme_id);
          break;
        case "assign":
          themes.assign(viewer, b.folder_id || null, b.theme_id || null);
          break;
        case "restore_offer":
          themes.restoreOffer(viewer, b.artifact_id || null);
          break;
        default:
          throw new ThemeError(400, "Action inconnue.");
      }
      res.redirect(303, "/id/settings/themes");
    } catch (error) {
      const message = error instanceof ThemeError ? error.message : "Un problème est survenu.";
      res.status(error instanceof ThemeError ? error.status : 500).send(settingsPage(themes, library, who.user, viewer, { publicUrl: deps.publicUrl, error: message }));
    }
  });
}

/** Downloads an image or font from a public https address. Refuses the private network. */
async function download(raw: string, allowPrivate = false): Promise<{ bytes: Uint8Array; mime?: string }> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ThemeError(400, "url is not a web address.");
  }
  if (url.protocol !== "https:" && !(allowPrivate && url.protocol === "http:")) throw new ThemeError(400, "url must start with https://.");
  if (!allowPrivate) {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const addresses = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
    if (!addresses.length) throw new ThemeError(400, `Could not find ${url.hostname}.`);
    if (addresses.some(isPrivateAddress)) throw new ThemeError(400, "That address is on a private network.");
  }
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15_000) }).catch((e: unknown) => {
    throw new ThemeError(502, `Could not download the file: ${e instanceof Error ? e.message : e}`);
  });
  if (!res.ok) throw new ThemeError(502, `Could not download the file (${res.status}).`);
  const length = Number(res.headers.get("content-length") ?? 0);
  if (length > MAX_FILE_BYTES) throw new ThemeError(413, "The file is bigger than 5 MB.");
  const bytes = new Uint8Array(await res.arrayBuffer());
  return { bytes, mime: res.headers.get("content-type")?.split(";")[0]?.trim() };
}

export function isPrivateAddress(ip: string): boolean {
  if (ip.includes(":")) {
    const v6 = ip.toLowerCase();
    if (v6.startsWith("::ffff:")) return isPrivateAddress(v6.slice(7));
    return v6 === "::1" || v6 === "::" || v6.startsWith("fc") || v6.startsWith("fd") || v6.startsWith("fe8") || v6.startsWith("fe9") || v6.startsWith("fea") || v6.startsWith("feb");
  }
  const [a, b] = ip.split(".").map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168) || (a === 100 && b! >= 64 && b! <= 127) || a! >= 224;
}

// ---------- the page ----------

const STATUS: Record<string, string> = { builtin: "Livré avec l'outil", draft: "Brouillon", approved: "Validé" };
const SERIF = /serif|iowan|georgia|times|garamond|charter|caslon|didot|bodoni/i;

const PAGE_CSS = `
.th h2{margin-top:40px}
.thead{display:flex;align-items:center;justify-content:space-between;gap:12px}
.thead h1{margin:0}
.th .btn{width:auto;flex:none}
.th select.in{width:auto;min-width:200px;flex:none}
.tgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:16px}
.tcard{border-radius:var(--d-radius-lg);box-shadow:0 0 0 1px var(--d-line);overflow:hidden;display:flex;flex-direction:column;background:var(--d-bg)}
.tcard.on{box-shadow:0 0 0 2px var(--d-ink)}
.prev{position:relative;aspect-ratio:16/9;background:var(--bg);color:var(--ink);padding:9% 9% 0;container-type:inline-size;overflow:hidden;background-size:cover;background-position:center;border-bottom:1px solid var(--d-line)}
.prev .pk{font:600 3.6cqw/1 var(--bf);color:var(--accent);margin-bottom:3cqw;letter-spacing:.02em;text-transform:uppercase}
.prev .pt{font-family:var(--tf);font-weight:var(--tw);letter-spacing:var(--tt);font-size:9cqw;line-height:1.02;margin:0 0 3.5cqw;max-width:85%}
.prev .pb{font:400 3.8cqw/1.4 var(--bf);color:var(--muted);max-width:75%}
.prev .pbar{position:absolute;left:9%;bottom:8%;display:flex;gap:1.6cqw}
.prev .pbar i{display:block;width:5cqw;height:5cqw;border-radius:50%}
.prev .plogo{position:absolute;max-height:7cqw;max-width:26cqw;object-fit:contain}
.prev .plogo[data-place=bottom-right]{right:7%;bottom:7%}.prev .plogo[data-place=bottom-left]{left:7%;bottom:7%}
.prev .plogo[data-place=top-right]{right:7%;top:7%}.prev .plogo[data-place=top-left]{left:7%;top:7%}
.prev.has-cover::before{content:"";position:absolute;inset:0;background:linear-gradient(90deg,var(--bg) 0,var(--bg) 40%,transparent 80%)}
.prev>*{position:relative}
.prev .plogo{position:absolute}
.meta{padding:14px 16px 16px;display:flex;flex-direction:column;gap:8px;flex:1}
.meta .nm{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.meta .nm b{font-weight:600}
.meta .ds{color:var(--d-ink-2);font-size:14px;margin:0}
.facts{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:2px 0 0;font-size:13.5px}
.facts dt{color:var(--d-ink-3)}
.facts dd{margin:0;color:var(--d-ink);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.facts .csw{display:inline-block;width:12px;height:12px;border-radius:50%;box-shadow:0 0 0 1px var(--d-line-strong);margin-right:4px;vertical-align:-1px}
.facts .lg{height:16px;max-width:90px;object-fit:contain;vertical-align:-3px;background:var(--lgbg);padding:2px 4px;border-radius:3px}
.meta .tags{display:flex;gap:6px;flex-wrap:wrap}
.meta .acts{display:flex;gap:6px;flex-wrap:wrap;margin-top:auto;padding-top:6px}
.prow{display:flex;align-items:center;gap:12px;padding:12px 0;border-top:1px solid var(--d-line)}
.prow:last-child{border-bottom:1px solid var(--d-line)}
.prow .pn{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.prow .pn b{font-weight:500;color:var(--d-ink)}
.prow .pn span{font-size:13px;color:var(--d-ink-2)}
.prow form{display:flex;gap:8px;align-items:center;flex:none}
.prow .dot{width:28px;height:28px;border-radius:7px;flex:none;box-shadow:0 0 0 1px var(--d-line-strong);display:grid;place-items:center;font:600 13px/1 var(--tf)}
@media (max-width:560px){.prow{flex-wrap:wrap}.prow form{width:100%}.th select.in{flex:1;min-width:0}}
`;

function settingsPage(themes: Themes, library: Library, user: User, viewer: Viewer, opts: { error?: string; publicUrl?: string }): string {
  const list = themes.list(viewer);
  const full = new Map(list.map((t) => [t.id, themes.get(viewer, t.id)]));
  const a = themes.assignments(viewer);
  const admin = viewer.role === "owner" || viewer.role === "admin";
  const projects = library.tree(viewer).folders.filter((f) => !f.parent_id);
  const nameOf = (id: string) => full.get(id)?.name ?? id;
  const where = opts.publicUrl ? `Dada Page (${opts.publicUrl})` : "Dada Page";
  const usable = list.filter((t) => t.status !== "draft");
  const options = (selected: string | null, withNone: string | null) =>
    (withNone ? `<option value="">${esc(withNone)}</option>` : "") + usable.map((t) => `<option value="${esc(t.id)}"${t.id === selected ? " selected" : ""}>${esc(t.name)}</option>`).join("");
  const btn = (themeId: string, action: string, label: string) =>
    `<form method="post"><input type="hidden" name="action" value="${action}"><input type="hidden" name="theme_id" value="${esc(themeId)}"><button class="btn" type="submit">${esc(label)}</button></form>`;
  const stack = (family: string) => `"${family}", ${SERIF.test(family) ? "ui-serif, Georgia, serif" : "var(--d-font)"}`;
  const vars = (t: Theme) => {
    const s = t.spec;
    return [
      `--bg:${s.colors.background}`,
      `--ink:${s.colors.text}`,
      `--muted:${s.colors.muted}`,
      `--accent:${s.colors.accent}`,
      `--tf:${stack(s.fonts.titles)}`,
      `--bf:${stack(s.fonts.body)}`,
      `--tw:${s.fonts.title_weight ?? 600}`,
      `--tt:${s.fonts.title_tracking ?? "-0.02em"}`,
      ...(s.images?.cover ? [`background-image:url(${s.images.cover})`] : []),
    ].join(";");
  };
  // The team's own fonts, so previews show them.
  const faces = [...full.values()]
    .flatMap((t) => t.spec.fonts.files ?? [])
    .map((f) => `@font-face{font-family:"${f.family}";src:url("${f.url}") format("woff2");font-weight:${f.weight ?? "400"};font-style:${f.style ?? "normal"};font-display:swap}`)
    .join("");

  const card = (t: Theme) => {
    const s = t.spec;
    const files = s.fonts.files ?? [];
    const fontNote = (family: string) => (files.some((f) => f.family === family) ? `${family} <span style="color:var(--d-ink-3)">(fichier de l'équipe)</span>` : esc(family));
    const logo = s.logo?.url;
    const place = s.logo?.place ?? "bottom-right";
    const dark = isDark(s.colors.background);
    const usedBy = a.folders.filter((f) => f.theme_id === t.id).map((f) => projects.find((p) => p.id === f.folder_id)?.name).filter(Boolean);
    const tags = [
      STATUS[t.status],
      t.locked && t.status !== "builtin" ? "Verrouillé" : "",
      t.created_via === "agent" ? "Proposé par un agent" : "",
      a.team === t.id ? "Thème de l'équipe" : "",
      ...usedBy.map((n) => `Projet ${n}`),
    ]
      .filter(Boolean)
      .map((x) => `<span class="tag">${esc(x)}</span>`)
      .join("");
    const actions =
      !admin || t.status === "builtin"
        ? ""
        : [
            t.status === "draft" ? btn(t.id, "approve", "Valider") : "",
            t.status === "approved" ? btn(t.id, t.locked ? "unlock" : "lock", t.locked ? "Déverrouiller" : "Verrouiller") : "",
            !t.locked ? btn(t.id, "delete", "Supprimer") : "",
          ].join("");
    const copyId = `agent-${t.id}`;
    const copy = `<textarea hidden id="${esc(copyId)}">${esc(agentText(t, { where, usedBy: [a.team === t.id ? "toute l'équipe" : "", ...usedBy.map((n) => `le projet ${n}`)].filter(Boolean) as string[] }))}</textarea><button class="btn" type="button" data-copy="${esc(copyId)}" title="Copie le contexte de ce thème pour le coller dans la conversation avec votre agent, puis écrivez votre demande.">Copier pour l'agent</button>`;
    return `<article class="tcard${a.team === t.id ? " on" : ""}">
<div class="prev${s.images?.cover ? " has-cover" : ""}" style="${esc(vars(t))}">
<div class="pk">${esc(t.name)}</div>
<div class="pt">Une idée, une slide</div>
<div class="pb">Le texte courant, tel qu'il apparaîtra.</div>
<div class="pbar">${[s.colors.accent, s.colors.text, ...(s.colors.chart ?? []).slice(1, 3)].map((c) => `<i style="background:${esc(c)}"></i>`).join("")}</div>
${logo && place !== "none" ? `<img class="plogo" data-place="${esc(place)}" src="${esc(dark && s.logo?.url_dark ? s.logo.url_dark : logo)}" alt="">` : ""}
</div>
<div class="meta">
<div class="nm"><b>${esc(t.name)}</b><span class="tag">v${t.version}</span></div>
${t.description ? `<p class="ds">${esc(t.description)}</p>` : ""}
<dl class="facts">
<dt>Titres</dt><dd>${fontNote(s.fonts.titles)}</dd>
<dt>Texte</dt><dd>${fontNote(s.fonts.body)}</dd>
<dt>Couleurs</dt><dd>${[s.colors.background, s.colors.text, s.colors.accent].map((c) => `<span class="csw" style="background:${esc(c)}"></span>`).join("")}</dd>
<dt>Logo</dt><dd>${logo ? `<img class="lg" style="--lgbg:${esc(s.colors.background)}" src="${esc(logo)}" alt="Logo">` : `<span style="color:var(--d-ink-3)">Aucun</span>`}</dd>
</dl>
${tags ? `<div class="tags">${tags}</div>` : ""}
<div class="acts">${copy}${actions}</div>
</div>
</article>`;
  };

  const teamTheme = full.get(a.team) ?? full.get("clair")!;
  const teamForm = admin
    ? `<div class="prow"><span class="dot" style="background:${esc(teamTheme.spec.colors.background)};color:${esc(teamTheme.spec.colors.accent)};--tf:${esc(stack(teamTheme.spec.fonts.titles))}">Aa</span><div class="pn"><b>Toute l'équipe</b><span>S'applique partout où aucun projet n'a son propre thème.</span></div><form method="post"><input type="hidden" name="action" value="assign"><input type="hidden" name="folder_id" value=""><select class="in" name="theme_id" aria-label="Thème de l'équipe">${options(a.team, null)}</select><button class="btn" type="submit">Appliquer</button></form></div>`
    : `<p>${esc(nameOf(a.team))}</p>`;
  const projectRows = projects
    .map((p) => {
      const current = a.folders.find((f) => f.folder_id === p.id)?.theme_id ?? null;
      const shown = full.get(current ?? a.team) ?? teamTheme;
      const note = current ? `Son propre thème : ${esc(nameOf(current))}` : `Suit le thème de l'équipe (${esc(nameOf(a.team))})`;
      const dot = `<span class="dot" style="background:${esc(shown.spec.colors.background)};color:${esc(shown.spec.colors.accent)};--tf:${esc(stack(shown.spec.fonts.titles))}">Aa</span>`;
      return admin
        ? `<div class="prow">${dot}<div class="pn"><b>${esc(p.name)}</b><span>${note}</span></div><form method="post"><input type="hidden" name="action" value="assign"><input type="hidden" name="folder_id" value="${esc(p.id)}"><select class="in" name="theme_id" aria-label="Thème de ${esc(p.name)}">${options(current, "Thème de l'équipe")}</select><button class="btn" type="submit">Appliquer</button></form></div>`
        : `<div class="prow">${dot}<div class="pn"><b>${esc(p.name)}</b><span>${note}</span></div></div>`;
    })
    .join("");

  // Decks where this person chose "Ne plus me le proposer".
  const hidden = themes.dismissed(viewer).map((d) => {
    const deck = library.itemByRef(viewer.workspaceId, "deck", d.artifact_id);
    const item = deck ?? library.itemByRef(viewer.workspaceId, "page", d.artifact_id);
    return { ...d, item, kind: deck ? "Deck" : "Page Web", open: deck ? `/id/deck/${d.artifact_id}` : `/review?artifact=${d.artifact_id}` };
  });
  const hiddenOffers = hidden.length
    ? `<h2>Mises à jour masquées</h2><p class="lead">Les documents où vous avez choisi « Ne plus me le proposer ». Proposer à nouveau remet le bouton « Mettre à jour » sur le document.</p>${hidden
        .map(
          (d) =>
            `<div class="prow"><div class="pn"><b>${esc(d.item?.title ?? d.artifact_id)}</b><span>${d.kind} · masqué le ${esc(d.dismissed_at.slice(0, 10))}</span></div><a class="btn" href="${esc(d.open)}">Ouvrir</a><form method="post"><input type="hidden" name="action" value="restore_offer"><input type="hidden" name="artifact_id" value="${esc(d.artifact_id)}"><button class="btn" type="submit">Proposer à nouveau</button></form></div>`,
        )
        .join("")}`
    : "";
  const drafts = list.filter((t) => t.status === "draft").length;
  const overview = [
    `Contexte : ${where}, Réglages > Thèmes.`,
    `Thème de l'équipe : « ${nameOf(a.team)} » (id ${a.team}).`,
    ...projects.map((p) => {
      const own = a.folders.find((f) => f.folder_id === p.id)?.theme_id;
      return `Projet « ${p.name} » : ${own ? `son propre thème, « ${nameOf(own)} » (id ${own})` : "suit le thème de l'équipe"}.`;
    }),
    "Thèmes :",
    ...list.map((t) => `- « ${t.name} » (id ${t.id}), ${STATUS[t.status].toLowerCase()}, version ${t.version}`),
    "",
    AGENT_HOW,
    "",
    "Ma demande : ",
  ].join("\n");
  const body = `<style>${faces}${PAGE_CSS}</style><div class="th"><div class="thead"><h1>Thèmes</h1><textarea hidden id="agent-all">${esc(overview)}</textarea><button class="btn" type="button" data-copy="agent-all" title="Copie l'état des thèmes pour le coller dans la conversation avec votre agent, puis écrivez votre demande.">Copier pour l'agent</button></div>
<p class="lead">Les couleurs, typos et logos des pages, decks et documents de l'équipe. Les agents peuvent proposer des thèmes ; un admin les valide avant qu'ils servent à toute l'équipe.</p>
${errorBox(opts.error)}
<h2>Thème de l'équipe</h2>${teamForm}
${projects.length ? `<h2>Par projet</h2><p class="lead">Ce qu'un agent publie dans un projet prend son thème.</p>${projectRows}` : ""}
<h2>Tous les thèmes</h2>${drafts ? `<p class="lead">${drafts} brouillon${drafts > 1 ? "s" : ""} à valider.</p>` : ""}
<div class="tgrid">${list.map((t) => card(full.get(t.id)!)).join("")}</div>
${hiddenOffers}
<p class="lead" style="margin-top:24px;font-size:14px">Pour un nouveau thème, demandez à votre agent : « Fais un thème pour [client], voici son site et son logo. » Il apparaîtra ici en brouillon.</p></div>`;
  return page({ title: "Thèmes", body, user });
}

const AGENT_HOW =
  "Utilise le connecteur Dada Page : read_theme pour lire un thème en entier, add_theme_file pour ajouter un fichier (logo, police, image), save_theme pour enregistrer une nouvelle version. Un thème livré, validé ou verrouillé ne change pas : fais-en une copie (save_theme avec based_on), elle sera en brouillon jusqu'à ce qu'un admin la valide.";

/** The text "Copier pour l'agent" puts on the clipboard: enough for an agent to act without a screenshot. */
export function agentText(t: Theme, ctx: { where: string; usedBy: string[] }): string {
  const s = t.spec;
  const files = (s.fonts.files ?? []).map((f) => `${f.family} ${f.weight ?? "400"}${f.style === "italic" ? " italique" : ""}`);
  return [
    `Contexte : ${ctx.where}, Réglages > Thèmes.`,
    `Thème : « ${t.name} » (id ${t.id}), version ${t.version}, ${STATUS[t.status].toLowerCase()}${t.locked && t.status !== "builtin" ? ", verrouillé" : ""}${t.created_by_name ? `, proposé par ${t.created_by_name}` : ""}.`,
    ctx.usedBy.length ? `Utilisé par : ${ctx.usedBy.join(", ")}.` : "Utilisé par : personne pour l'instant.",
    `Polices : titres ${s.fonts.titles}, texte ${s.fonts.body}${files.length ? ` (fichiers de l'équipe : ${files.join(", ")})` : ""}.`,
    `Couleurs : fond ${s.colors.background}, texte ${s.colors.text}, secondaire ${s.colors.muted}, accent ${s.colors.accent}.`,
    s.logo?.url ? `Logo : ${s.logo.url}${s.logo.url_dark ? `, sur fond sombre ${s.logo.url_dark}` : ""}${s.logo.mark_url ? `, symbole ${s.logo.mark_url}` : ""}, placé ${s.logo.place ?? "bottom-right"}.` : "Logo : aucun.",
    s.images?.cover ? `Image de couverture : ${s.images.cover}.` : "",
    s.guidance ? `Consignes du thème : ${s.guidance}` : "",
    "",
    AGENT_HOW,
    "",
    "Ma demande : ",
  ]
    .filter((line, i, all) => line !== "" || (all[i - 1] ?? "") !== "")
    .join("\n");
}

// ---------- theme update offer on a deck ----------

/** The deck's frozen theme, as the connector sends it in x-dada-deck-theme. */
export function parseDeckTheme(header: string | null): { id: string; version: number; name?: string } | null {
  if (!header) return null;
  try {
    const v = JSON.parse(header) as { id?: unknown; version?: unknown; name?: unknown };
    if (typeof v.id !== "string" || !v.id) return null;
    return { id: v.id, version: Number(v.version) || 1, name: typeof v.name === "string" ? v.name : undefined };
  } catch {
    return null;
  }
}

/** What a deck stores: a built-in theme by name, a team theme frozen whole. */
export function themePayload(t: Theme): { theme: string; theme_data?: { id: string; name: string; version: number; spec: Theme["spec"] } } {
  return t.status === "builtin" ? { theme: t.id } : { theme: t.id, theme_data: { id: t.id, name: t.name, version: t.version, spec: t.spec } };
}

/** The one-line bar at the top of the deck editor. Nothing changes without a click. */
export function themeBanner(offer: ThemeOffer, fromId: string): string {
  const text =
    offer.kind === "newer"
      ? `Le thème « ${esc(offer.to.name)} » a changé (version ${offer.from.version} → ${offer.to.version}).`
      : offer.scope === "folder"
        ? `Ce projet utilise maintenant le thème « ${esc(offer.to.name)} ».`
        : `L'équipe utilise maintenant le thème « ${esc(offer.to.name)} ».`;
  return `<div id="dada-theme-offer" role="status" style="display:flex;align-items:center;gap:8px;padding:6px 8px 6px 14px;font:13px/1.3 Inter,system-ui,sans-serif;color:#37352f;background:#fff;border-bottom:1px solid rgba(55,53,47,.09)">
<span style="flex:1;min-width:0">${text}</span>
<button type="button" data-act="update" style="font:inherit;font-weight:500;padding:4px 10px;border-radius:6px;border:0;background:#37352f;color:#fff;cursor:pointer">Mettre à jour</button>
<button type="button" data-act="dismiss" title="Vous pourrez toujours le faire depuis Réglages > Thèmes." style="font:inherit;padding:4px 10px;border-radius:6px;border:0;background:transparent;color:rgba(55,53,47,.65);cursor:pointer">Ne plus me le proposer</button>
</div>
<script>
(function(){
  var bar=document.getElementById('dada-theme-offer'), base=location.pathname.replace(/\/$/,'')+'/theme';
  function post(url,body){ return fetch(url,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})}).then(function(r){ return r.json().catch(function(){return {};}).then(function(b){ if(!r.ok) throw new Error(b.error||r.status); return b; }); }); }
  bar.addEventListener('click',function(e){
    var b=e.target.closest('button'); if(!b) return;
    b.disabled=true;
    if(b.dataset.act==='update'){ b.textContent='Mise à jour…'; post(base,{from:${JSON.stringify(fromId)}}).then(function(){ location.reload(); },function(err){ b.disabled=false; b.textContent='Mettre à jour'; bar.firstElementChild.textContent=err.message; }); }
    else post(base+'/dismiss').then(function(){ bar.remove(); },function(){ b.disabled=false; });
  });
})();
</script>`;
}

/** A rough light/dark test, to pick the logo for dark backgrounds. */
function isDark(color: string): boolean {
  const hex = color.match(/^#([0-9a-f]{3,8})$/i)?.[1];
  let r = 255, g = 255, b = 255;
  if (hex) {
    const full = hex.length <= 4 ? hex.split("").map((c) => c + c).join("") : hex;
    [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number];
  } else {
    const m = color.match(/\d+/g);
    if (m) [r, g, b] = m.slice(0, 3).map(Number) as [number, number, number];
  }
  return 0.299 * r + 0.587 * g + 0.114 * b < 128;
}
