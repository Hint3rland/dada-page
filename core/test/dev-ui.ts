// Local preview of every core page with realistic content, for UI checks.
// Run: node --import tsx test/dev-ui.ts  → writes /tmp/devui/info.json (cookie, ids, port).
import { mkdirSync, writeFileSync } from "node:fs";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { LogMailer } from "../src/mail.ts";
import { Library } from "../src/library.ts";
import { Browser, connectAgent, fakeBridge, signInWithCode } from "./helpers.ts";

const PORT = Number(process.env.PORT ?? 4778);
const base = `http://localhost:${PORT}`;
const config = loadConfig({ DADA_PUBLIC_URL: base, DADA_DATA_DIR: ":memory:", DADA_INTERNAL_SECRET: "s3cret" });
const store = new Store(":memory:");
const mailer = new LogMailer();
const { app } = await createApp(config, store, { mailer, bridge: fakeBridge() as unknown as ArtifactServerBridge, social: [] });
app.listen(PORT);

const ws = store.createWorkspace("Studio Nord", "selfhost");
const a = store.createUser("camille@studio.test", "Camille");
const m = store.createUser("marie.de-la-fontaine@studio.test", "Marie-Hélène de La Fontaine");
store.addMember(ws.id, a.id, "owner");
store.addMember(ws.id, m.id, "member");
const lib = new Library(store.db);
const viewer = { userId: a.id, workspaceId: ws.id, role: "owner" as const };
const bix = lib.ensurePath(viewer, "Aube");
const rep = lib.ensurePath(viewer, "Aube/Repérages et essais de style pour la scène 2");
lib.ensurePath(viewer, "Nuit Blanche 2027");
lib.upsertItem(viewer, { kind: "page", ref: "art_accueil", title: "Aube's Animated Film", folderId: bix.id });
lib.upsertItem(viewer, { kind: "deck", ref: "art_deck", title: "Présentation client · pistes de style et calendrier de production", folderId: bix.id });
lib.upsertItem(viewer, { kind: "write", ref: "doc_notes", title: "Notes de réunion du 9 déc.", url: "/id/write/d/doc_notes", folderId: rep.id });
lib.upsertItem(viewer, { kind: "page", ref: "art_loose", title: "Page sans projet" });

const owner = new Browser(() => base);
const member = new Browser(() => base);
await signInWithCode(owner, mailer, "camille@studio.test");
await signInWithCode(member, mailer, "marie.de-la-fontaine@studio.test");
const token = await connectAgent(base, owner, config.connectorResource!, "Claude Chris");
const hermes = await connectAgent(base, member, config.connectorResource!, "Hermes de Marie", "Hermes");
const call = (path: string, body?: unknown, t = token, method = body ? "POST" : "GET") =>
  fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${t}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => {
    const txt = await r.text();
    if (r.status >= 400) console.error("FAIL", path, r.status, txt.slice(0, 200));
    try { return JSON.parse(txt); } catch { return txt; }
  });

const skill = `---
name: aube
description: Film d'animation de marque pour Aube's, fabriqué en code. Le parcours en 7 étapes, les tâches et les formats du projet.
---

# Aube · film d'animation

Film de marque pour Aube's, joaillier fondé en 1785 : 5 scènes et une clôture, voix off en anglais.

- Script et voix off de référence : [Aube's Animated Film](/id/library/go/itm_199dc120-12e5-4acf-8262-6509ade598ce)
- Pistes de style : [Pistes de style](/id/library/go/itm_2cc0bce4-ffb2-4200-bf00-2e3ad9969e8c)
- Un lien très long sans texte : https://pages.studio.example/id/library/go/itm_9b8ea9fe-451a-4b7f-a11e-c20213e8c562

## Parcours

1. Script et voix off. **Validé** par le client.
2. Pistes de style. Camille, puis le client, retiennent deux ou trois pistes.
3. Découpage. Nom des plans : \`SC02_PL01\`.

## Tâches

- Avant de travailler, regarde le tableau de Aube. Prends la tâche (take_task) et passe son task_id quand tu publies.
`;
await owner.post(`/id/skills/${bix.id}`, { content: skill });
await owner.post(`/id/skills/team`, { content: "---\nname: equipe\ndescription: Façon de travailler.\n---\n\n# Façon de travailler\n\n- Phrases courtes.\n" });
const skillProp = await call("/id/api/proposals", { kind: "skill", ref: bix.id, content: skill.replace("5 scènes", "6 scènes"), summary: "Ajouter une scène et préciser le format des noms de plans pour toute l'équipe d'animation" });

const tasks: string[] = [];
for (const [title, extra] of [
  ["Écrire le script et la voix off en anglais, version longue pour validation client", {}],
  ["Pistes de style", { assignee: m.id }],
  ["Découpage scène 2", {}],
  ["Essais SC02_PL01_extrêmement_long_nom_de_fichier_sans_espace_qui_déborde.mp4", {}],
] as const) {
  const r = await call(`/id/api/projects/${bix.id}/tasks`, { title, ...extra });
  if (r?.task?.id) tasks.push(r.task.id);
}
if (tasks[0]) await call(`/id/api/tasks/${tasks[0]}/claim`, {});
await call("/id/api/versions", { kind: "page", ref: "art_accueil", title: "Aube's Animated Film", content: "<h1>Aube</h1><p>Version 1</p>" });
const prop = await call("/id/api/proposals", { kind: "page", ref: "art_accueil", content: "<h1>Aube</h1><p>Version 2, plus claire et plus longue pour voir comment le diff se comporte quand le texte déborde de la colonne.</p>", summary: "Intro plus claire", task_id: tasks[0] });
await call("/id/api/inbox/requests", { items: [{ thread_id: "thr_1", author: "Camille", page_name: "Aube's Animated Film", comment: "@Claude peux-tu raccourcir la deuxième scène et revoir le titre ?", link: "/review?artifact=art_accueil" }] });
const canvas = await fetch(`${base}/id/api/canvas`, { method: "POST", headers: { cookie: owner.cookie, origin: base, "content-type": "application/json" }, body: JSON.stringify({ title: "Refonte de l'accueil", folder_id: bix.id, page_name: "Rounds" }) }).then((r) => r.json()) as { canvas?: { id: string } };

// Members of a project: a team member as reader, a client from outside (joined), a pending invitation.
lib.access.setMember(bix.id, m.id, "commenter", a.id);
const clientUser = store.createUser("chloe@aubes.test", "Chloé Martin");
store.addMember(ws.id, clientUser.id, "guest");
lib.access.setMember(bix.id, clientUser.id, "client", a.id);
const guest = new Browser(() => base);
await signInWithCode(guest, mailer, "chloe@aubes.test");
const pending = store.createInvite(ws.id, "agence.son@studio-son.test", "guest", a.id, { id: bix.id, role: "editor" });
const fresh = store.createInvite(ws.id, "paul@aubes.test", "guest", a.id, { id: bix.id, role: "client" });
// Roles as data: the project adds its own "Monteur" role; an agent proposes an "Étalonneur".
lib.access.saveRoleSet(ws.id, bix.id, { roles: [{ id: "monteur", label: "Monteur", description: "Monte les vidéos et prend les tâches de montage.", can: ["view", "comment", "propose", "edit", "tasks"] }] }, a.id);
const monteur = store.createUser("leo@studio.test", "Léo Garnier");
store.addMember(ws.id, monteur.id, "member");
lib.access.setMember(bix.id, monteur.id, "monteur", a.id);
const rolesNow = (await call(`/id/api/projects/${bix.id}/roles`)) as { roles: { id: string; label: string; description: string; can: string[] }[] };
const rolesProp = (await call(`/id/api/projects/${bix.id}/roles`, {
  roles: [...rolesNow.roles.map(({ id, label, description, can }) => ({ id, label, description, can })), { id: "etalonneur", label: "Étalonneur", description: "Règle la couleur des plans, propose ses versions.", can: ["view", "comment", "propose", "edit"] }],
  summary: "Ajouter un rôle Étalonneur pour l'agence couleur, sans droit de confirmer.",
})) as { proposal?: { id: string } };

lib.upsertItem(viewer, { kind: "page", ref: "art_note", title: "Note d'intention", folderId: bix.id });
lib.upsertItem(viewer, { kind: "deck", ref: "dck_point", title: "Point d'étape de décembre", folderId: bix.id });
// A long page and a deck, to see the review screen on big documents.
const sec = (t: string, ps: string[]) => `<h2>${t}</h2>` + ps.map((x) => `<p>${x}</p>`).join("");
const pageA = "<h1>Note d'intention</h1>" + sec("Le film", ["Aube est un court métrage d'animation de 7 minutes.", "Le ton est doux et un peu absurde."]) + sec("Calendrier", ["Animatique : fin janvier.", "Animation : février et mars.", "Mixage : avril."]) + sec("Équipe", ["Réalisation : Sam.", "Animation : 3 personnes.", "Son : à confirmer."]) + sec("Budget", ["Le budget couvre 4 mois de production.", "Les droits musicaux sont à part."]) + sec("Diffusion", ["Festivals d'animation en priorité.", "Puis une sortie en ligne."]);
const pageB = pageA.replace("7 minutes", "9 minutes").replace("<p>Mixage : avril.</p>", "").replace("Son : à confirmer.", "Son : Hugo Petit.").replace("<p>Animation : 3 personnes.</p>", "<p>Animation : 4 personnes, dont une en stage.</p>").replace("<p>Puis une sortie en ligne.</p>", "<p>Puis une sortie en ligne.</p><p>Un making-of court pour les réseaux.</p>");
await call("/id/api/versions", { kind: "page", ref: "art_note", title: "Note d'intention", content: pageA });
const bigProp = await call("/id/api/proposals", { kind: "page", ref: "art_note", content: pageB, summary: "J'ai mis à jour la durée, l'équipe et le son, retiré le mixage du calendrier et ajouté un making-of." });
const deckA = { title: "Aube, point d'étape", slides: [{ id: "intro", layout: "title", title: "Aube", subtitle: "Point d'étape de décembre" }, { id: "avance", layout: "bullets", title: "Ce qui avance", bullets: ["Animatique terminée", "3 scènes en animation", "Musique en recherche"] }, { id: "chiffre", layout: "stat", value: "2", label: "scènes restantes" }, { id: "fin", layout: "title", title: "Merci" }] };
const deckB = { ...deckA, slides: [deckA.slides[0], { id: "avance", layout: "bullets", title: "Ce qui avance", bullets: ["Animatique terminée", "4 scènes en animation", "Musique choisie : Hugo Petit"] }, { id: "chiffre", layout: "stat", value: "1", label: "scène restante" }, { id: "risques", layout: "bullets", title: "Risques", bullets: ["Stagiaire à former", "Droits musicaux à signer"] }, deckA.slides[3]] };
await call("/id/api/versions", { kind: "deck", ref: "dck_point", title: "Aube, point d'étape", content: JSON.stringify(deckA, null, 2) });
const deckProp = await call("/id/api/proposals", { kind: "deck", ref: "dck_point", content: JSON.stringify(deckB, null, 2), summary: "Chiffres mis à jour et une slide Risques ajoutée." });
// For the inbox's right panel: a published page, a refused one, a finished task and a comment.
const scene = (title: string, hue: number) => `<figure style="background:linear-gradient(160deg,hsl(${hue} 60% 28%),hsl(${hue + 50} 70% 62%))"><figcaption>${title}</figcaption></figure>`;
const layoutPage = (n: number) => `<!doctype html><style>body{margin:0;font:18px/1.5 Georgia,serif;background:#f6efe4;color:#2a1a12}header{padding:70px 80px 30px}h1{font-size:64px;margin:0;font-weight:400}main{display:grid;grid-template-columns:repeat(3,1fr);gap:20px;padding:20px 80px 80px}figure{margin:0;height:300px;border-radius:6px;display:flex;align-items:end}figcaption{color:#fff;padding:16px}</style><header><h1>Vitrines d'hiver</h1><p>Mise en page des ${n} vitrines, version ${n - 3}</p></header><main>${["La grande étoile", "L'atelier", "La neige d'or", "Le carrousel", "Le ruban", "La nuit"].slice(0, n).map((t, i) => scene(t, i * 47)).join("")}</main>`;
lib.upsertItem(viewer, { kind: "page", ref: "art_layout", title: "Vitrines d'hiver", folderId: bix.id, url: "/review/art_layout" });
await call("/id/api/versions", { kind: "page", ref: "art_layout", title: "Vitrines d'hiver", content: layoutPage(4) });
const layoutProp = await call("/id/api/proposals", { kind: "page", ref: "art_layout", content: layoutPage(6), summary: "Deux vitrines de plus." });
await owner.post(`/id/proposals/${layoutProp.proposal.id}/confirm`, {});
await call(`/id/api/proposals/${layoutProp.proposal.id}/pushed`, {});
const refused = await call("/id/api/proposals", { kind: "page", ref: "art_layout", content: layoutPage(5), summary: "Retirer la nuit." });
await owner.post(`/id/proposals/${refused.proposal.id}/refuse`, {});
const camillesTask = await fetch(`${base}/id/api/projects/${bix.id}/tasks`, { method: "POST", headers: { cookie: owner.cookie, "content-type": "application/json" }, body: JSON.stringify({ title: "Choisir les six vitrines", body: "Garder celles qui marchent aussi de nuit.", assignee: store.agentsOf(ws.id)[0]!.id }) }).then((r) => r.json()) as { task: { id: string } };
await call(`/id/api/tasks/${camillesTask.task.id}/status`, { status: "review" });
// A rule the agent cannot follow: a question for the owner.
await owner.post(`/id/skills/team`, { content: "---\nname: equipe\ndescription: Façon de travailler.\n---\n\n# Façon de travailler\n\n## Avant de publier\n- Une mise en ligne est ajoutée à l'Index.\n" });
const list = (await call(`/id/api/rule-checks?moment=publish&project=${bix.id}`)) as { rules: { id: string }[] };
await call("/id/api/rule-checks", { moment: "publish", folder: "Aube", title: "Plan du lancement, ordre et stratégie", checks: list.rules.map((r) => ({ rule: r.id, status: "blocked", note: "Le lien n'existe qu'après la création : je l'ajoute à l'Index juste après." })) });
await fetch(`${base}/id/api/mentions`, { method: "POST", headers: { cookie: member.cookie, "content-type": "application/json" }, body: JSON.stringify({ url: `${base}/review/art_layout`, page_title: "Vitrines d'hiver", page_id: "art_layout", thread_id: "thr_layout", excerpt: "@Camille on garde le ruban ?", people: [a.id] }) });
mkdirSync("/tmp/devui", { recursive: true });
writeFileSync("/tmp/devui/info.json", JSON.stringify({ port: PORT, owner: owner.cookie, member: member.cookie, project: bix.id, sub: rep.id, tasks, proposal: prop?.proposal?.id, canvas: canvas?.canvas?.id, hermes: !!hermes, guest: guest.cookie, pendingInvite: pending.token, freshInvite: fresh.token, rolesProposal: rolesProp?.proposal?.id, bigProposal: bigProp?.proposal?.id, deckProposal: deckProp?.proposal?.id, skillProposal: skillProp?.proposal?.id }));
console.log("ready", base);
