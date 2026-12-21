// Local preview of Réglages > Outils reliés and a project's Drive: core in memory, a pretend Google
// (test/fake-google.ts), a linked Drive, sent originals, a nightly copy, picked files and Obsidian notes.
// Run: DADA_CLOUD_JOBS=off node --import tsx test/dev-connections.ts  (writes /tmp/devc/info.json)
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { fakeGoogle } from "./fake-google.ts";

process.env.DADA_CLOUD_JOBS = "off";
const PORT = Number(process.env.PORT ?? 4781);
const base = `http://localhost:${PORT}`;
const dir = "/tmp/devc";
mkdirSync(dir, { recursive: true });
const g = await fakeGoogle();
const config = loadConfig({ DADA_PUBLIC_URL: base, DADA_DATA_DIR: `${dir}/data`, DADA_INTERNAL_SECRET: "s3cret" });
const store = new Store(":memory:");
// backup.sh's folder, with last night's archive: the whole install's backup card shows.
const backups = `${process.env.TMPDIR ?? "/tmp"}/dada-dev-backups`;
mkdirSync(backups, { recursive: true });
writeFileSync(`${backups}/dada-20261221-0330.tar.gz`, Buffer.alloc(2_000_000, 1));
utimesSync(`${backups}/dada-20261221-0330.tar.gz`, new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000));
process.env.DADA_INSTALL_BACKUPS = backups;
const { app, cloudJobs } = await createApp(config, store, { ai: null, driveApp: { clientId: "cid", clientSecret: "cs", apiKey: "key", appId: "123" }, googleUrls: g.urls });
app.listen(PORT);
const ws = store.createWorkspace("Studio", "selfhost");
const me = store.createUser("camille@studio.test", "Camille Martin");
store.addMember(ws.id, me.id, "owner");
const cookie = `dada_session=${store.createSession(me.id)}`;
const lib = new Library(store.db);
const viewer = { userId: me.id, workspaceId: ws.id, role: "owner" as const };
const project = lib.ensurePath(viewer, "Le Lac");
const form = (path: string, body: Record<string, string>) =>
  fetch(`${base}${path}`, { method: "POST", redirect: "manual", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });
const json = async (method: string, path: string, body?: unknown, headers: Record<string, string> = { cookie }) => {
  const r = await fetch(`${base}${path}`, { method, headers: { ...headers, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return (await r.json()) as any;
};

// Link the Drive the way a person does.
const start = await form("/id/connections/google-drive/start", { back: "core" });
const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
await fetch(`${base}/id/connections/google-drive/callback?state=${state}&code=${g.code("camille.martin@gmail.com")}`, { headers: { cookie }, redirect: "manual" });
const cx = (await json("GET", "/id/api/connections")).connections[0].id as string;
await form(`/id/projects/${project.id}/cloud`, { do: "use", connection_id: cx, originals: "1", backup: "1" });

// Three photos filed in the project go to the Drive.
for (const [name, color] of [["Repérage ponton.jpg", "steelblue"], ["Brume 06h12.jpg", "lightslategray"], ["Plan large aube.jpg", "darkkhaki"]] as const) {
  const path = `${dir}/${name}`;
  execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", `color=c=${color}:s=1600x900`, "-frames:v", "1", path]);
  const bytes = readFileSync(path);
  const up = await json("POST", "/id/api/media/uploads", { name, size: bytes.length, mime: "image/jpeg" });
  const u = new URL(up.upload_url);
  await fetch(`${base}${u.pathname}${u.search}&offset=0`, { method: "PUT", body: bytes });
  await json("POST", "/id/api/mediatheque/items", { file_id: up.id, folder_id: project.id });
}
await new Promise((r) => setTimeout(r, 4000));
await cloudJobs!.tick();

// Files picked in the Drive, and an Obsidian vault.
const picked = [
  g.picked("Note d'intention", "application/vnd.google-apps.document", "Un film sur l'attente, au bord du lac, à l'aube."),
  g.picked("Budget V3", "application/vnd.google-apps.spreadsheet", "Poste,Montant\nLocation barque,400"),
  g.picked("Séquencier.md", "text/markdown", "# Séquencier\n1. Le ponton\n2. La brume"),
];
await json("POST", `/id/api/connections/${cx}/sources`, { ids: picked.map((f) => f.id) });
const made = await (await form("/id/connections/obsidian", { name: "Notes de Camille" })).text();
const key = /value="(dpo_[^"]+)"/.exec(made)![1]!;
await json("POST", "/id/api/obsidian/notes", { vault: "Coffre", notes: [{ path: "Le Lac/Repérages.md", content: "Ponton nord #lieu", mtime: Date.now() }, { path: "Le Lac/Casting.md", content: "Inès #casting", mtime: Date.now() }] }, { authorization: `Bearer ${key}` });

await form("/id/connections/install-backup", { connection_id: cx, enabled: "1", keep: "7" });
await cloudJobs!.tick();

writeFileSync(`${dir}/info.json`, JSON.stringify({ base, cookie, project: project.id, key }, null, 2));
console.log(`ready on ${base}`);
