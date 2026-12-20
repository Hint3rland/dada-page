// Local preview of a Sheet: core in memory, a small team with an agent, a sample planning.
// Run: node --import tsx test/dev-sheet.ts  (writes /tmp/devs/info.json with the session cookie)
import { mkdirSync, writeFileSync } from "node:fs";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { LogMailer } from "../src/mail.ts";
import { Browser, fakeBridge, signInWithCode } from "./helpers.ts";
const PORT = Number(process.env.PORT ?? 4778);
const base = `http://localhost:${PORT}`;
const config = loadConfig({ DADA_PUBLIC_URL: base, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
const store = new Store(":memory:");
const mailer = new LogMailer();
const { app } = await createApp(config, store, { mailer, bridge: fakeBridge() as never, social: [] });
app.listen(PORT);
const ws = store.createWorkspace("Studio", "selfhost");
const me = store.createUser("camille@studio.test", "Camille Martin");
store.addMember(ws.id, me.id, "owner");
for (const [mail, name] of [["lea@studio.test", "Léa Martin"], ["sam@studio.test", "Sam Okafor"], ["ines@studio.test", "Inès Roux"], ["marc@studio.test", "Marc Diallo"]] as const) {
  store.addMember(ws.id, store.createUser(mail, name).id, "member");
}
store.ensureAgent(ws.id, me.id, "client_claude", "Claude", "Claude");
const lib = new Library(store.db);
const viewer = { userId: me.id, workspaceId: ws.id, role: "owner" as const };
const f = lib.ensurePath(viewer, "Nuit Blanche 2027");
const doc = lib.upsertItem(viewer, { kind: "write", ref: "doc_note", title: "Note d'intention", url: "/id/write/d/doc_note", folderId: f.id });
lib.upsertItem(viewer, { kind: "board", ref: "cnv_reperages", title: "Repérages", url: "/id/canvas/cnv_reperages", folderId: f.id });
lib.upsertItem(viewer, { kind: "deck", ref: "art_deck", title: "Présentation client", folderId: f.id });
const b = new Browser(() => base);
await signInWithCode(b, mailer, "camille@studio.test");
const h = { cookie: b.cookie, origin: base, "content-type": "application/json" };
const post = async (path: string, body: unknown) => {
  const r = await fetch(`${base}${path}`, { method: "POST", headers: h, body: JSON.stringify(body) });
  const j = (await r.json()) as Record<string, unknown>;
  if (!r.ok) throw new Error(`${path}: ${JSON.stringify(j)}`);
  return j;
};
const made = (await post("/id/api/sheet", { title: "Planning tournage", folder_id: f.id })) as { sheet: { id: string } };
const id = made.sheet.id;
const d = (n: number) => { const x = new Date(); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
await post(`/id/api/sheet/${id}/edit`, {
  changes: [
    { action: "delete_row", row: "r1" }, { action: "delete_row", row: "r2" }, { action: "delete_row", row: "r3" },
    { action: "add_column", name: "Département", kind: "tags", options: ["Réalisation", "Image", "Régie", "Production", "Son"] },
    { action: "add_column", name: "Lieu", kind: "tags", list: "Lieux" },
    { action: "add_column", name: "Lien", kind: "link" },
    { action: "add_column", name: "Validé", kind: "check" },
    { action: "add_row", values: { Nom: "Écrire la note d'intention", Statut: "Fait", Qui: "Léa", Département: "Réalisation", Début: d(-10), Fin: d(-6), Lien: doc.id, Validé: true } },
    { action: "add_row", values: { Nom: "Repérages de nuit", Statut: "En cours", Qui: ["Inès", "Léa"], Département: "Régie", Lieu: ["Quai de Seine", "Toit Pigalle"], Début: d(-8), Fin: d(1), Lien: "Repérages" } },
    { action: "add_row", values: { Nom: "Autorisations de tournage", Statut: "En attente", Qui: "Marc", Département: "Production", Lieu: "Quai de Seine, Métro Arts et Métiers", Début: d(-3), Fin: d(8) } },
    { action: "add_row", values: { Nom: "Liste matériel lumière", Statut: "En cours", Qui: ["Sam", "Tom Berger"], Département: "Image", Lieu: "Toit Pigalle", Début: d(-2), Fin: d(5) } },
    { action: "add_row", values: { Nom: "Présentation client", Statut: "À faire", Qui: ["Léa", "Claude"], Département: "Réalisation", Début: d(4), Fin: d(7), Lien: "Présentation client" } },
    { action: "add_row", values: { Nom: "Essais caméra", Statut: "À faire", Qui: "Sam", Département: "Image", Lieu: "Studio B", Début: d(6), Fin: d(9) } },
    { action: "add_row", values: { Nom: "Prise de son ambiances", Statut: "À faire", Qui: "Tom Berger", Département: "Son", Lieu: "Métro Arts et Métiers", Début: d(11), Fin: d(15) } },
    { action: "add_row", values: { Nom: "Tournage nuit 1", Statut: "À faire", Qui: ["Léa", "Sam", "Inès"], Département: "Réalisation", Lieu: "Quai de Seine", Début: d(14), Fin: d(15) } },
    { action: "comment", row: "Repérages de nuit", column: "Lieu", text: "Le toit Pigalle n'est accessible qu'après 22 h, à confirmer avec le gardien." },
  ],
});
mkdirSync("/tmp/devs", { recursive: true });
writeFileSync("/tmp/devs/info.json", JSON.stringify({ cookie: b.cookie, id, port: PORT, folder: f.id }));
console.log("ready", `${base}/id/sheet/${id}`);
