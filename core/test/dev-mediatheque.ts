// Local preview of the media library: core in memory, a project with scenes, people and places,
// sample pictures and two short clips made with ffmpeg.
// Run: node --import tsx test/dev-mediatheque.ts  (writes /tmp/devm/info.json with the session cookie)
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { LogMailer } from "../src/mail.ts";
import { VersionStore } from "../src/versions.ts";
import { Browser, fakeBridge, signInWithCode } from "./helpers.ts";
const PORT = Number(process.env.PORT ?? 4779);
const base = `http://localhost:${PORT}`;
const dir = "/tmp/devm";
mkdirSync(`${dir}/src`, { recursive: true });
const config = loadConfig({ DADA_PUBLIC_URL: base, DADA_DATA_DIR: dir + "/data", DADA_INTERNAL_SECRET: "s3cret" });
const store = new Store(":memory:");
const mailer = new LogMailer();
const versions = new VersionStore(":memory:");
const { app, mediaIndex } = await createApp(config, store, { mailer, bridge: fakeBridge() as never, social: [], versions });
app.listen(PORT);
const ws = store.createWorkspace("Studio", "selfhost");
const me = store.createUser("camille@studio.test", "Camille Martin");
store.addMember(ws.id, me.id, "owner");
store.ensureAgent(ws.id, me.id, "client_claude", "Claude", "Claude");
const lib = new Library(store.db);
const viewer = { userId: me.id, workspaceId: ws.id, role: "owner" as const };
const project = lib.ensurePath(viewer, "Le Lac");
const scenes = lib.ensurePath(viewer, "Le Lac/3 · Scènes");
const other = lib.ensurePath(viewer, "Film Nord");
const refs = lib.ensurePath(viewer, "Le Lac/2 · Direction artistique/Références");
const b = new Browser(() => base);
await signInWithCode(b, mailer, "camille@studio.test");
const h = { cookie: b.cookie, origin: base, "content-type": "application/json" };
const post = async (path: string, body: unknown) => {
  const r = await fetch(`${base}${path}`, { method: "POST", headers: h, body: JSON.stringify(body) });
  const j = (await r.json()) as Record<string, unknown>;
  if (!r.ok) throw new Error(`${path}: ${JSON.stringify(j)}`);
  return j;
};
const palette = [
  ["0x8a4b2e", "0xe8b07a"], ["0x2f4b63", "0x9fc1d6"], ["0xb8a77e", "0x5a4b33"], ["0xd98a6a", "0x7d3a2a"], ["0x6d8b5e", "0xc9d8b4"],
  ["0x4b3f7a", "0xb7a3e0"], ["0xc49a2c", "0xf2dca0"], ["0x334455", "0x8899aa"], ["0x7a2e35", "0xe0a0a6"], ["0x5e7d8b", "0xd0e2ea"],
];
const make = (name: string, i: number, video = false) => {
  const [a, c] = palette[i % palette.length]!;
  const out = `${dir}/src/${name}`;
  const src = `gradients=s=${video ? "1280x720" : "2400x1600"}:c0=${a}:c1=${c}:x0=0:y0=0:x1=${video ? 1280 : 2400}:y1=${video ? 720 : 1600}:speed=0.02${video ? ":d=3" : ""}`;
  execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", src, ...(video ? ["-c:v", "libx264", "-pix_fmt", "yuv420p"] : ["-frames:v", "1", "-q:v", "3"]), out]);
  return out;
};
const S = ["S1 · Ouverture", "S2 · La route", "S3 · La cabane", "S4 · Le lac", "S5 · L'atelier"];
const PEOPLE = ["Inès", "Marius", "Le père"];
const PLACES = ["Forêt", "Cabane", "Lac"];
const STAT = ["Brouillon", "Référence", "Sélection", "Validé", "Brouillon", "Sélection"];
let n = 0;
for (let i = 0; i < 34; i++) {
  const video = i % 9 === 4;
  const name = video ? `P${String(i).padStart(2, "0")}_rush_${i}.mp4` : `IMG_${4200 + i}.jpg`;
  const path = make(name, i * 7 + (i % 3), video);
  const file = (await post("/id/api/media/files", { name, data_base64: readFileSync(path).toString("base64") })) as { id: string };
  const tags: { list: string; name: string }[] = [];
  if (i % 6 !== 5) tags.push({ list: "Scènes", name: S[i % S.length]! });
  if (i % 2 === 0) tags.push({ list: "Personnes", name: PEOPLE[i % PEOPLE.length]! });
  if (i % 3 !== 2) tags.push({ list: "Lieux", name: PLACES[(i >> 1) % PLACES.length]! });
  const folder = i < 6 ? refs.id : i > 27 ? other.id : scenes.id;
  const disk = i % 4 === 1 ? { kind: "disk", label: "Disque Le Lac 4 To", path: `Le Lac/Rushes/${name}` } : undefined;
  await post("/id/api/mediatheque/items", { file_id: file.id, folder_id: folder, tags: i === 33 ? [] : tags, status: i % 5 === 3 ? null : STAT[i % STAT.length], ...(disk ? { origin: disk, keep_original: false } : {}) });
  n++;
}
// Pages that use images of their own: a storyboard with pasted frames, a deck, a canvas.
const person = { id: me.id, name: "Camille Martin", email: "camille@studio.test" };
const frames = Array.from({ length: 6 }, (_, i) => readFileSync(make(`frame_${i}.png`.replace(".png", ".jpg"), 40 + i * 3)).toString("base64"));
const board = `<h1>Découpage</h1>${frames.map((f, i) => `<section><h2>Plan ${i + 1}</h2><img src="data:image/jpeg;base64,${f}"></section>`).join("")}`;
lib.upsertItem(viewer, { kind: "page", ref: "art_decoupage", title: "Découpage du film", url: "/review?artifact=art_decoupage", folderId: scenes.id });
await versions.record({ workspaceId: ws.id, kind: "page", ref: "art_decoupage", title: "Découpage du film", content: board, file: "index.html", person });
const deckFrames = Array.from({ length: 3 }, (_, i) => readFileSync(make(`deck_${i}.jpg`, 60 + i * 5)).toString("base64"));
lib.upsertItem(viewer, { kind: "deck", ref: "dck_moodboard", title: "Moodboard lumière", url: "/id/deck/dck_moodboard", folderId: refs.id });
await versions.record({ workspaceId: ws.id, kind: "deck", ref: "dck_moodboard", title: "Moodboard lumière", content: JSON.stringify({ slides: deckFrames.map((f, i) => ({ id: `s${i}`, layout: "image", image: `data:image/jpeg;base64,${f}` })) }), file: "deck.json", person });
// The first sent photo is also shown in the storyboard: it is the same media, now "used in".
const first = (await (await fetch(`${base}/id/api/mediatheque/items?folder=${project.id}&sort=old&limit=1`, { headers: h })).json()) as { items: { original: { download_url: string } }[] };
await versions.record({ workspaceId: ws.id, kind: "page", ref: "art_decoupage", title: "Découpage du film", content: board + `<img src="${first.items[0]!.original.download_url}">`, file: "index.html", person });
await mediaIndex!.idle();
for (const [kind, ref] of [["page", "art_decoupage"], ["deck", "dck_moodboard"]] as const) await mediaIndex!.indexItem(ws.id, kind, ref, me.id);
mkdirSync(dir, { recursive: true });
writeFileSync(`${dir}/info.json`, JSON.stringify({ cookie: b.cookie, port: PORT, project: project.id, scenes: scenes.id }));
console.log("ready", n, `${base}/id/mediatheque?folder=${project.id}`);
