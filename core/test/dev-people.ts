/**
 * A team to look at the Team and Members pages: `npx tsx test/dev-people.ts`, then http://localhost:4779.
 * A pretend hosted site answers for the plan. /tmp/devpeople/info.json holds the owner's cookie, for captures.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import express from "express";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store, type Role } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { LogMailer } from "../src/mail.ts";
import { Browser, fakeBridge, signInWithCode } from "./helpers.ts";

const PORT = 4779;
const HUB = 4790;
const base = `http://localhost:${PORT}`;

const store = new Store(":memory:");
const mailer = new LogMailer();
const ws = store.createWorkspace("Studio Nord", "pro");
const add = (email: string, name: string, role: Role) => {
  const user = store.createUser(email, name);
  store.addMember(ws.id, user.id, role);
  return user;
};
const camille = add("camille@studio-nord.test", "Camille Martin", "owner");
add("nora@studio-nord.test", "Nora Lefèvre", "admin");
add("sam@studio-nord.test", "Sam Diallo", "member");
const lea = add("lea@maison-aube.test", "Léa Fontaine", "guest");
const hugo = add("hugo@son-et-cie.test", "Hugo Petit", "guest");

const hub = express();
hub.get("/id/cells/plan", (_req, res) => {
  const seats = store.seatCount(ws.id);
  res.json({ paid: true, status: "active", period: "month", seats, seat_amount: 1000, options: [], total: seats * 1000, currency: "usd", trial_end: null, manage_url: "https://app.example.com/plan" });
});
hub.get("/id/cells/orgs", (_req, res) => void res.json({ orgs: [{ name: "Studio Nord", url: base, current: true }] }));
hub.listen(HUB);

const config = loadConfig({ DADA_PUBLIC_URL: base, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
const { app } = await createApp(config, store, {
  mailer,
  bridge: fakeBridge() as unknown as ArtifactServerBridge,
  social: [],
  hub: { url: `http://localhost:${HUB}`, cellId: "c1", cellToken: "t" },
});
app.listen(PORT);

const lib = new Library(store.db);
const owner = { userId: camille.id, workspaceId: ws.id, role: "owner" as const };
const film = lib.ensurePath(owner, "Film Nord");
const windows = lib.ensurePath(owner, "Vitrines d'hiver");
for (const name of ["Dossier de presse", "Laboratoire", "Site web"]) lib.ensurePath(owner, name);
lib.access.setMember(film.id, lea.id, "client", camille.id);
lib.access.setMember(windows.id, lea.id, "client", camille.id);
lib.access.setMember(film.id, hugo.id, "editor", camille.id);
store.createInvite(ws.id, "paul@maison-aube.test", "guest", camille.id, { id: film.id, role: "client" });
lib.upsertItem(owner, { kind: "write", ref: "doc_devis", title: "Devis du film", url: "/id/write/d/doc_devis", folderId: film.id });

for (const name of ["Film Nord/Découpage", "Film Nord/Repérages"]) {
  const f = lib.ensurePath(owner, name);
  for (let i = 1; i < 4; i++) lib.upsertItem(owner, { kind: "write", ref: `doc_${f.id}_${i}`, title: `${f.name} ${i}`, url: `/id/write/d/doc_${f.id}_${i}`, folderId: f.id });
}
// Two favourites, so that the side menu has a project to select.
for (const f of [film, windows]) lib.setFavorite(owner, f.id, true);
const browser = new Browser(() => base);
await signInWithCode(browser, mailer, camille.email);
// A guest and a member, to see the same screens as they do.
const [guest, member] = [new Browser(() => base), new Browser(() => base)];
await signInWithCode(guest, mailer, lea.email);
await signInWithCode(member, mailer, "sam@studio-nord.test");
await fetch(`${base}/id/api/share/write/doc_devis`, {
  method: "PUT",
  headers: { cookie: browser.cookie, "content-type": "application/json", origin: base },
  body: JSON.stringify({ active: true, lock: "email", allowed: ["compta@maison-aube.test", "direction@maison-aube.test"], levels: { "compta@maison-aube.test": "comment" } }),
});
store.db.prepare("UPDATE share_guests SET opened_at = ? WHERE email LIKE 'compta@%'").run(new Date().toISOString());
mkdirSync("/tmp/devpeople", { recursive: true });
writeFileSync("/tmp/devpeople/info.json", JSON.stringify({ port: PORT, cookie: browser.cookie, guest: guest.cookie, member: member.cookie, project: film.id, lea: lea.id }));
console.log("ready");
