// Local preview of Réglages du projet > Pour l'équipe with a project that is not ready yet.
// Run: node --import tsx test/dev-readiness.ts  → writes /tmp/devready/info.json (cookie, project id, port).
import { mkdirSync, writeFileSync } from "node:fs";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { LogMailer } from "../src/mail.ts";
import { Library } from "../src/library.ts";
import { Browser, connectAgent, fakeBridge, signInWithCode } from "./helpers.ts";

const PORT = Number(process.env.PORT ?? 4782);
const base = `http://localhost:${PORT}`;
const config = loadConfig({ DADA_PUBLIC_URL: base, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
const store = new Store(":memory:");
const mailer = new LogMailer();
const { app } = await createApp(config, store, { mailer, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
app.listen(PORT);

const ws = store.createWorkspace("Studio Nord", "selfhost");
const camille = store.createUser("camille@studio.test", "Camille");
const sam = store.createUser("sam@studio.test", "Sam");
store.addMember(ws.id, camille.id, "owner");
store.addMember(ws.id, sam.id, "member");
const lib = new Library(store.db);
const viewer = { userId: camille.id, workspaceId: ws.id, role: "owner" as const };
const sb = lib.ensurePath(viewer, "Aube/Storyboard V4");
const project = lib.pathOf(sb.id)[0]!;
lib.ensurePath(viewer, "Aube/Références");
const sbItems = ["Planches", "Notes de mise en scène"].map((t, i) => lib.upsertItem(viewer, { kind: i ? "write" : "page", ref: `art_sb${i}`, title: t, folderId: sb.id }));
lib.saveSet(viewer, sb.id, sbItems.map((i) => ({ item_id: i.id })));
for (const n of [1, 2, 3]) {
  const scene = lib.ensurePath(viewer, `Aube/Scène ${n}`);
  lib.upsertItem(viewer, { kind: "page", ref: `art_e${n}`, title: `Essai scène ${n}`, folderId: scene.id });
  lib.upsertItem(viewer, { kind: "write", ref: `doc_f${n}`, title: `Fiche d'hypothèses ${n}`, folderId: scene.id });
  lib.upsertItem(viewer, { kind: "sheet", ref: `sh_c${n}`, title: `Carnet ${n}`, folderId: scene.id });
}

const trials = lib.ensurePath(viewer, "Aube/Scène 2/Horlogerie");
for (let n = 1; n <= 14; n++) lib.upsertItem(viewer, { kind: "page", ref: `art_h${n}`, title: `Essai ${n}`, folderId: trials.id });

const owner = new Browser(() => base);
await signInWithCode(owner, mailer, "camille@studio.test");
const token = await connectAgent(base, owner, config.connectorResource!, "Claude Studio");
const call = (path: string, body?: unknown) =>
  fetch(`${base}${path}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json() as Promise<any>);

const skill = `---\nname: aube\ndescription: Règles du projet Aube.\n---\n\n# Aube\n\n## Couleurs\n- Noir, ocre et blanc cassé.\n`;
await call("/id/api/skills/" + project.id, undefined).catch(() => null);
await fetch(`${base}/id/api/skills/${project.id}`, { method: "PUT", headers: { cookie: owner.cookie, "content-type": "application/json", origin: base }, body: JSON.stringify({ content: skill }) });
const valid = (await call(`/id/api/projects/${project.id}/tasks`, { title: "Faire valider le script par le client", assignee: camille.id })).task;
const cut = (await call(`/id/api/projects/${project.id}/tasks`, { title: "Découper les scènes", depends_on: [valid.id] })).task;
const voice = (await call(`/id/api/projects/${project.id}/tasks`, { title: "Enregistrer la voix off", assignee: sam.id, depends_on: [valid.id] })).task;
const scenes = [];
for (const n of [1, 3, 4]) scenes.push((await call(`/id/api/projects/${project.id}/tasks`, { title: `Essais de la scène ${n}`, depends_on: [cut.id] })).task.id);
await call(`/id/api/projects/${project.id}/tasks`, { title: "Montage et livraison", assignee: sam.id, depends_on: [...scenes, voice.id] });
for (const n of [2, 3]) {
  const t = (await call(`/id/api/projects/${project.id}/tasks`, { title: `Essai de style, scène ${n}` })).task;
  await call(`/id/api/tasks/${t.id}/claim`, {});
  await call(`/id/api/tasks/${t.id}/status`, { status: "review" });
}
const old = new Date(Date.now() - 2 * 86_400_000).toISOString();
store.db.prepare("UPDATE tasks SET updated_at = ? WHERE status = 'review' AND title LIKE '%2'").run(old);
await call("/id/api/proposals", { kind: "skill", ref: project.id, content: skill + "\n## Ton de voix\n- Calme, précis.\n", summary: "Ton de voix" });
store.db.prepare("UPDATE proposals SET created_at = ?").run(old);

mkdirSync("/tmp/devready", { recursive: true });
writeFileSync("/tmp/devready/info.json", JSON.stringify({ base, cookie: owner.cookie, project: project.id }));
console.log("ready", base, project.id);
