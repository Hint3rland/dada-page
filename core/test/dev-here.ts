// Local core for checking who is on a page (21 Dec 2026): two people (Camille, Nora), one agent,
// a Canvas and a Sheet. Run: node --import tsx test/dev-here.ts → writes /tmp/devhere/info.json.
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
const camille = store.createUser("camille@studio.test", "Camille Martin");
const nora = store.createUser("nora@studio.test", "Nora Lefèvre");
store.addMember(ws.id, camille.id, "owner");
store.addMember(ws.id, nora.id, "member");
const lib = new Library(store.db);
const folder = lib.ensurePath({ userId: camille.id, workspaceId: ws.id, role: "owner" }, "Film Nord");

const a = new Browser(() => base);
await signInWithCode(a, mailer, "camille@studio.test");
const b = new Browser(() => base);
await signInWithCode(b, mailer, "nora@studio.test");
const token = await connectAgent(base, a, config.connectorResource!, "Claude");
const post = async (path: string, body: unknown, cookie = a.cookie) => {
  const r = await fetch(`${base}${path}`, { method: "POST", headers: { cookie, origin: base, "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = (await r.json()) as Record<string, unknown>;
  if (!r.ok) throw new Error(`${path}: ${JSON.stringify(j)}`);
  return j;
};
const canvas = ((await post("/id/api/canvas", { title: "Affiche du film", folder_id: folder.id, page_name: "Pistes" })) as { canvas: { id: string } }).canvas.id;
const note = (id: string, x: number, y: number, text: string, color: string) => ({ op: "put", node: { id, type: "sticky", page: "p1", x, y, w: 220, h: 160, text, color } });
await post(`/id/api/canvas/${canvas}/ops`, { ops: [
  { op: "put", node: { id: "s1", type: "section", page: "p1", x: 0, y: 0, w: 820, h: 300, text: "Pistes d'affiche" } },
  note("n1", 30, 70, "Piste A : la ville la nuit, néons, un seul personnage de dos.", "yellow"),
  note("n2", 300, 70, "Piste B : portrait serré, lumière rasante, titre en bas.", "pink"),
  note("n3", 570, 70, "Piste C : plan large du fleuve, typographie géante.", "blue"),
] });
const sheet = ((await post("/id/api/sheet", { title: "Planning tournage", folder_id: folder.id })) as { sheet: { id: string } }).sheet.id;
await post(`/id/api/sheet/${sheet}/edit`, { changes: [
  { action: "delete_row", row: "r1" }, { action: "delete_row", row: "r2" }, { action: "delete_row", row: "r3" },
  { action: "add_row", values: { Nom: "Repérages de nuit", Statut: "En cours", Qui: "Léa" } },
  { action: "add_row", values: { Nom: "Autorisations de tournage", Statut: "En attente", Qui: "Sam" } },
  { action: "add_row", values: { Nom: "Essais caméra", Statut: "À faire", Qui: "Sam" } },
  { action: "add_row", values: { Nom: "Prise de son ambiances", Statut: "À faire", Qui: "Léa" } },
] });
lib.upsertItem({ userId: camille.id, workspaceId: ws.id, role: "owner" }, { kind: "deck", ref: "art_deck", title: "Présentation", folderId: folder.id });
mkdirSync("/tmp/devhere", { recursive: true });
writeFileSync("/tmp/devhere/info.json", JSON.stringify({ port: PORT, camille: a.cookie, nora: b.cookie, token, canvas, sheet, folder: folder.id }));
console.log(`core on ${base}`);
