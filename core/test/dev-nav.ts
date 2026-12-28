// Local core for checking the project sidebar and the floating tab bar of sets.
// Run: node --import tsx test/dev-nav.ts  → writes /tmp/devnav/info.json (cookie, ids, port).
import { mkdirSync, writeFileSync } from "node:fs";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { LogMailer } from "../src/mail.ts";
import { Library } from "../src/library.ts";
import { Inbox } from "../src/inbox.ts";
import { Browser, fakeBridge, signInWithCode } from "./helpers.ts";

const PORT = Number(process.env.PORT ?? 4779);
const base = `http://localhost:${PORT}`;
// Renaming or erasing a page: the check that drives this screen answers here (web: tests/browser/dada-favorites.ts).
const BRICKS = "http://localhost:4781";
const config = loadConfig({ DADA_PUBLIC_URL: base, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret", ARTIFACT_SERVER_INTERNAL_URL: BRICKS, DADA_CONNECTOR_INTERNAL_URL: BRICKS });
const store = new Store(":memory:");
const mailer = new LogMailer();
const { app } = await createApp(config, store, { mailer, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
app.listen(PORT);

const ws = store.createWorkspace("Studio Nord", "selfhost");
const a = store.createUser("camille@studio.test", "Camille");
store.addMember(ws.id, a.id, "owner");
const lib = new Library(store.db);
const viewer = { userId: a.id, workspaceId: ws.id, role: "owner" as const };
const bix = lib.ensurePath(viewer, "Film Nord");
lib.updateFolder(viewer, bix.id, { icon: "dp:heart:violet" });
for (const name of ["1 · Script et voix off", "2 · Direction artistique", "3 · Scènes", "4 · Son", "5 · Montage et livraison", "Laboratoire"]) lib.ensurePath(viewer, `Film Nord/${name}`);
const set = lib.ensurePath(viewer, "Film Nord/3 · Scènes/Découpage du film");
for (const name of ["Dada Brand", "Dada Studio", "Dadaland", "Dadaland Vidéo Concept", "Prestige", "Test"]) lib.ensurePath(viewer, name);

const owner = new Browser(() => base);
await signInWithCode(owner, mailer, "camille@studio.test");
const post = (path: string, body: unknown) =>
  fetch(`${base}${path}`, { method: "POST", headers: { cookie: owner.cookie, origin: base, "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
const sheet = (await post("/id/api/sheet", { title: "Suivi des plans", folder_id: set.id })) as { sheet?: { id: string } };
const canvas = (await post("/id/api/canvas", { title: "Plans de caméra", folder_id: set.id, page_name: "Plans" })) as { canvas?: { id: string } };
lib.upsertItem(viewer, { kind: "write", ref: "doc_parti_pris", title: "Film Nord — Le parti pris", url: "/id/write/d/doc_parti_pris", folderId: set.id });

// A few inbox lines: two proposals waiting, one decided, one mention.
const inbox = new Inbox(store.db);
const bot = { id: "agt_dev", name: "Agent Nord", role: "agent" as const };
const line = (reason: "confirm" | "mention" | "decided", kind: "proposal" | "thread", id: string, title: string, summary: string, excerpt?: string) =>
  inbox.notify({ workspaceId: ws.id, recipient: a.id, reason, subject: { kind, id }, title, summary, excerpt, link: kind === "proposal" ? `/id/proposals/${id}` : "/review", place: "Film Nord", actor: bot });
line("confirm", "proposal", "prp_dev1", "Découpage complet", "Agent Nord propose un changement");
line("confirm", "proposal", "prp_dev2", "Le parti pris", "Agent Nord propose un changement");
const old = line("decided", "proposal", "prp_dev0", "Références client", "Proposition confirmée");
if (old) inbox.setDone(old.id, true);
line("mention", "thread", "thr_dev1", "Lecteur du film", "Agent Nord t'a cité", "@Camille la voix off est prête pour le plan 12.");

mkdirSync("/tmp/devnav", { recursive: true });
writeFileSync("/tmp/devnav/info.json", JSON.stringify({ port: PORT, cookie: owner.cookie, project: bix.id, set: set.id, sheet: sheet.sheet?.id, canvas: canvas.canvas?.id }));
console.log("ready", base);
