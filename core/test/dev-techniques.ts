/**
 * A team's techniques to look at: `npx tsx test/dev-techniques.ts [folder of pictures]`, then http://localhost:4782/id/techniques?embed=1.
 * The pictures are taken by name from the folder (flacon.jpg, logo.mp4…); without them, the techniques have none.
 * /tmp/devtechniques/info.json holds the people's cookies and an agent's key, for captures and checks.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Library } from "../src/library.ts";
import { LogMailer } from "../src/mail.ts";
import { Browser, connectAgent, fakeBridge, signInWithCode } from "./helpers.ts";

const PORT = Number(process.env.PORT ?? 4782);
const base = `http://localhost:${PORT}`;
const folder = process.argv[2] ?? "";
const store = new Store(":memory:");
const mailer = new LogMailer();
const config = loadConfig({ DADA_PUBLIC_URL: base, DADA_DATA_DIR: mkdtempSync(join(tmpdir(), "devtechniques-")), DADA_INTERNAL_SECRET: "s3cret", CONNECTOR_RESOURCE_URL: `${base}/connect/mcp` });
const { app } = await createApp(config, store, { mailer, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
app.listen(PORT);

const ws = store.createWorkspace("Studio Nord", "selfhost");
const lib = new Library(store.db);
const people = [["camille", "Camille", "owner"], ["nora", "Nora", "member"], ["sam", "Sam", "member"], ["lea", "Léa", "guest"]] as const;
const ids: Record<string, string> = {};
for (const [key, name, role] of people) {
  const u = store.createUser(`${key}@studio.test`, name);
  store.addMember(ws.id, u.id, role);
  ids[key] = u.id;
}
const owner = { userId: ids.camille!, workspaceId: ws.id, role: "owner" as const };
const windows = lib.ensurePath(owner, "Vitrines d'hiver").id;
const film = lib.ensurePath(owner, "Film Nord").id;
lib.access.setMember(film, ids.lea!, "client", owner.userId);

const cookies: Record<string, string> = {};
const agents: Record<string, string> = {};
for (const [key] of people) {
  const b = new Browser(() => base);
  await signInWithCode(b, mailer, `${key}@studio.test`);
  if (key === "camille" || key === "nora") agents[key] = await connectAgent(base, b, `${base}/connect/mcp`, key === "camille" ? "Claude" : "ChatGPT");
  cookies[key] = b.cookie;
}
type Json = Record<string, any>;
const send = async (auth: Record<string, string>, path: string, body: unknown): Promise<Json> => {
  const r = await fetch(`${base}${path}`, { method: "POST", headers: { ...auth, origin: base, "content-type": "application/json" }, body: JSON.stringify(body) });
  const out = (await r.json()) as Json;
  if (!r.ok) throw new Error(`${path}: ${out.error}`);
  return out;
};
const agent = (key: string) => ({ authorization: `Bearer ${agents[key]}` });
const person = (key: string) => ({ cookie: cookies[key]! });

/** Sends a picture to a project the way the library does, and waits for its light version. */
const picture = async (name: string, project: string): Promise<string | undefined> => {
  const path = join(folder, name);
  if (!folder || !existsSync(path)) return undefined;
  const file = await send(person("camille"), "/id/api/media/files", { name, data_base64: readFileSync(path).toString("base64") });
  const item = await send(person("camille"), "/id/api/mediatheque/items", { file_id: file.id, folder_id: project });
  for (let i = 0; i < 120; i++) {
    const r = await fetch(`${base}/id/api/mediatheque/items/${item.id}`, { headers: person("camille") });
    if (!["pending", "working"].includes(((await r.json()) as Json).preview_state)) break;
    await new Promise((done) => setTimeout(done, 200));
  }
  return item.id;
};

const TECHNIQUES: { by: string; image: string; project: string; recipe: Json; tries: [who: string, subject: string, stars: number | null, words: string | null, image: string | null][]; uses: string[] }[] = [
  {
    by: "camille",
    image: "flacon.jpg",
    project: windows,
    recipe: {
      title: "Du rendu 3D à la vraie photo",
      summary: "Un rendu 3D simple devient une photo de studio, sans changer la forme ni le cadrage.",
      result: "image",
      starts_from: "3D",
      gives: ["Un rendu 3D de l'objet, déjà bien cadré", "Une ou deux photos dont tu aimes la lumière, si tu en as"],
      choices: [
        { name: "la matière", examples: ["verre épais", "terre cuite", "métal brossé"] },
        { name: "la lumière", examples: ["fin de journée", "studio doux", "contre-jour"] },
        { name: "le décor", examples: ["mur uni", "table en bois", "extérieur flou"] },
      ],
      time: "Une heure, dont vingt minutes de calcul",
      stages: [
        {
          title: "Rendre l'objet en gris",
          result: "Une image 3D sans décor, avec le cadrage final",
          why: "Le modèle d'images garde les contours qu'on lui donne. Un cadrage changé après coup fait bouger la forme.",
          how: [{ name: "Taille", value: "2048 × 2048 pixels, la même du début à la fin" }, { name: "Matière", value: "Gris mat, 50 %, sans reflet" }, { name: "Lumière", value: "Une lampe de 40 W, à 45°, à gauche" }],
          trap: "Un bord flou dans le rendu devient un bord faux dans la photo. Regarde les contours à 200 %.",
          approval: "La personne, sur le cadrage",
          files: [{ name: "rendu.py", note: "Pose la lampe et rend en gris", text: "import bpy\n\nSIZE = 2048\nscene = bpy.context.scene\nscene.render.resolution_x = scene.render.resolution_y = SIZE\n" }],
        },
        {
          title: "Passer en photo",
          result: "Trois essais à la même taille",
          why: "Un seul essai ne dit pas si le défaut vient de la consigne ou du hasard.",
          how: [{ name: "Essais", value: "3, avec la même consigne" }, { name: "Choix", value: "Celui dont les bords ont bougé de moins de 2 pixels" }, { name: "Retouche", value: "Ne redonner que la zone à refaire, avec 30 pixels de marge" }],
          trap: "Les textes sur l'objet se déforment. Ajoute-les à la fin.",
          approval: "La personne, sur un des trois essais",
          prompt: "Turn this 3D render into a real studio photograph.\nKeep the exact shape, camera and framing.\nMaterial: [la matière].\nLight: [la lumière].\nSetting: [le décor].\nNo text, no extra object.",
        },
      ],
      // Its pictures are left out: this is only to look at the page.
      checked: true,
      stack: { software: { need: "Un logiciel 3D", tested_with: "Blender 5.2, gratuit" }, ai: { need: "Un modèle qui retouche une image", tested_with: "Un modèle d'images en ligne" }, machine: { need: "Un ordinateur normal suffit" }, cost: { need: "Quelques essais payants par image", tested_with: "9 crédits par essai" } },
      tools: ["Blender"],
      ordinary_computer: true,
      untried: "les visages et les tissus",
    },
    tries: [["camille", "Un flacon en verre", 5, "Les reflets sont justes du premier coup.", "flacon.jpg"], ["nora", "Une théière", 4, "Le bec a bougé une fois sur trois.", "theiere.jpg"], ["sam", "Une lampe", 5, null, "lampe.jpg"]],
    uses: ["sam"],
  },
  {
    by: "nora",
    image: "logo.mp4",
    project: film,
    recipe: {
      title: "Animer un logo en trois secondes",
      summary: "Un logo plat arrive pièce par pièce, puis se pose net sur la dernière image.",
      result: "film",
      starts_from: "logo",
      gives: ["Le logo en formes séparées, pas une image aplatie"],
      choices: [{ name: "le rythme", examples: ["calme", "sec", "élastique"] }, { name: "le fond", examples: ["uni", "couleur de la marque"] }],
      steps: ["Séparer le logo en trois à six pièces.", "Faire entrer chaque pièce, avec un léger décalage entre elles.", "Garder le logo immobile la dernière seconde."],
      watch: ["Au-delà de six pièces, l'œil ne suit plus."],
      stack: { software: { need: "Un logiciel 3D ou d'animation", tested_with: "Blender 5.2, gratuit" }, machine: { need: "Un ordinateur normal suffit" }, cost: { need: "Rien à payer" } },
      tools: ["Blender", "Python"],
      ordinary_computer: true,
      prompt: "Anime ce logo en trois secondes, 24 images par seconde. Rythme : [le rythme]. Fond : [le fond]. La dernière seconde ne bouge plus.",
    },
    tries: [["nora", "Un signe en trois pièces", 5, null, null]],
    uses: ["camille", "sam"],
  },
  { by: "camille", image: "relief.jpg", project: windows, recipe: { title: "Une photo en relief de papier", summary: "Une photo devient un paysage de papier découpé, en couches.", result: "3d", starts_from: "photo", gives: ["Une photo avec un premier plan net"], choices: [{ name: "les couleurs", examples: ["trois tons", "tout blanc"] }], steps: ["Séparer la photo en cinq couches.", "Donner une épaisseur à chaque couche.", "Éclairer de côté."], stack: { software: { tested_with: "Blender 5.2, gratuit" } }, tools: ["Blender"] }, tries: [["sam", "Une montagne", 4, null, null]], uses: [] },
  { by: "nora", image: "peinture.mp4", project: film, recipe: { title: "Une image qui se peint toute seule", summary: "Un film court où l'image apparaît par coups de pinceau.", result: "film", starts_from: "image", gives: ["Une image finie, en grande taille"], choices: [{ name: "la durée", examples: ["3 secondes", "8 secondes"] }], steps: ["Découper l'image en coups de pinceau.", "Les faire apparaître du fond vers le sujet."], stack: { software: { tested_with: "Blender 5.2, gratuit" }, cost: { need: "Rien à payer" } }, tools: ["Blender", "Python"], ordinary_computer: true }, tries: [], uses: [] },
  { by: "camille", image: "fils.jpg", project: windows, recipe: { title: "Un objet dessiné en fils tendus", summary: "Une forme 3D devient un volume de fils de couleur.", result: "image", starts_from: "3D", gives: ["Une forme 3D simple"], choices: [{ name: "les couleurs", examples: ["deux tons chauds", "noir et blanc"] }], steps: ["Tracer des fils entre les points de la forme.", "Jouer sur leur nombre pour faire les ombres."], stack: { software: { tested_with: "Blender 5.2, gratuit" } }, tools: ["Blender"], ordinary_computer: true }, tries: [], uses: ["nora"] },
  { by: "nora", image: "vase.jpg", project: windows, recipe: { title: "Changer la matière d'un objet", summary: "Le même objet, dans la matière de ton choix, avec les mêmes ombres.", result: "image", starts_from: "photo", gives: ["Une photo de l'objet, seul"], choices: [{ name: "la matière", examples: ["marbre", "liège", "verre"] }], steps: ["Choisir la zone à changer.", "Décrire la matière en deux mots, puis comparer les ombres."], tools: [] }, tries: [["camille", "Un vase", 3, null, null]], uses: [] },
  { by: "sam", image: "", project: film, recipe: { title: "Une voix off qui tient en trente secondes", summary: "Un texte long devient une voix off courte, qui se lit à voix haute sans courir.", result: "text", starts_from: "texte", gives: ["Le texte de départ"], choices: [{ name: "le ton", examples: ["posé", "complice"] }], steps: ["Garder une idée par phrase.", "Lire à voix haute et couper ce qui dépasse 75 mots."], tools: [], ordinary_computer: true }, tries: [], uses: [] },
];

const made: Record<string, string> = {};
for (const t of TECHNIQUES) {
  const auth = agents[t.by] ? agent(t.by) : person(t.by);
  const media = t.image ? await picture(t.image, t.project) : undefined;
  const { technique } = await send(auth, "/id/api/techniques", { ...t.recipe, project_id: t.project, ...(media ? { picture: media } : {}) });
  made[t.recipe.title] = technique.id;
  for (const who of t.uses) await send(person(who), `/id/api/techniques/${technique.id}/use`, {});
  for (const [who, subject, stars, words, image] of t.tries)
    await send(person(who), `/id/api/techniques/${technique.id}/rate`, { subject, ...(stars ? { stars } : {}), ...(words ? { words } : {}), ...(image ? { picture: await picture(image, t.project) } : {}), project_id: t.project });
}

mkdirSync("/tmp/devtechniques", { recursive: true });
writeFileSync("/tmp/devtechniques/info.json", JSON.stringify({ port: PORT, cookie: cookies.camille, cookies, agents, techniques: made, projects: { windows, film } }));
console.log("ready", base);
