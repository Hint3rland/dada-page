import { plain, STACK, type Gap, type Recipe, type Result, type StackKey, type StageView, type TechniqueCard, type TechniqueFull } from "./techniques.ts";
import { esc } from "./views.ts";
import { decimal, live, locale, tr } from "./lang/index.ts";

/**
 * The team's Skills, as people see them: the list, and one Skill.
 *
 * A Skill reads from the top: what it makes, what it asks for, then how it is made, one stage at a time. The
 * choices are asked when someone takes it, not before. What nobody noted is not shown: the agent is told instead.
 */

const RESULT_LABEL: Record<Result, string> = live({ image: "Image", film: "Film", "3d": "3D", page: "Page", text: "Texte", sound: "Son", other: "Autre" });
const STACK_LABEL: Record<StackKey, string> = live({ software: "Logiciel", ai: "IA", machine: "Machine", cost: "Coût", agent: "Agent" });
/** With more than this, the list gets a search and its kinds. */
const MANY = 8;

const svg = (d: string, size = 18) => `<svg width="${size}" height="${size}" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const full = (d: string, size = 16) => `<svg width="${size}" height="${size}" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true"><path d="${d}"/></svg>`;
const STAR = "M9 2.5L11.01 6.58L15.51 7.23L12.25 10.41L13.02 14.89L9 12.77L4.98 14.89L5.75 10.41L2.49 7.23L6.99 6.58Z";
const ICON = {
  technique: svg("M9 2.75 15.5 6.25 9 9.75 2.5 6.25ZM2.75 9.25 9 12.5 15.25 9.25M2.75 12.25 9 15.5 15.25 12.25", 28),
  search: svg("M2.375 7.375A5 5 0 1 0 12.375 7.375A5 5 0 1 0 2.375 7.375ZM10.875 10.875L15.25 15.25", 16),
  close: svg("M4.75 4.75L13.25 13.25M13.25 4.75L4.75 13.25"),
  go: svg("M7 4.9l3.2 3.2a1.25 1.25 0 0 1 0 1.8L7 13.1"),
  link: svg("M7.5 5.5H6a3.5 3.5 0 0 0 0 7h1.5M10.5 5.5H12a3.5 3.5 0 0 1 0 7h-1.5M6.5 9h5"),
  file: svg("M5 2.6h5l3.4 3.4v8a1.4 1.4 0 0 1-1.4 1.4H5A1.4 1.4 0 0 1 3.6 14V4A1.4 1.4 0 0 1 5 2.6ZM9.8 2.8v3.4h3.4"),
  words: svg("M3.5 5h11M3.5 9h11M3.5 13h6.5"),
  play: full("M5.5 3.7v10.6a.7.7 0 0 0 1.07.6l8.3-5.3a.7.7 0 0 0 0-1.2l-8.3-5.3a.7.7 0 0 0-1.07.6Z"),
  pause: full("M5 3.5h2.6v11H5ZM10.4 3.5H13v11h-2.6Z"),
  sound: svg("M2.8 7v4h2.6L9 14V4L5.4 7ZM11.6 6.7a3.2 3.2 0 0 1 0 4.6M13.6 4.7a6 6 0 0 1 0 8.6"),
  muted: svg("M2.8 7v4h2.6L9 14V4L5.4 7ZM12 7.2l3.6 3.6M15.6 7.2L12 10.8"),
  enlarge: svg("M6.5 3H3v3.5M11.5 3H15v3.5M15 11.5V15h-3.5M6.5 15H3v-3.5"),
};

type Picture = TechniqueCard["picture"];
const day = (iso: string) => new Date(iso).toLocaleDateString(locale(), { day: "numeric", month: "long", year: "numeric" });
const sentence = (s: string) => (/[.!?…]$/.test(s) ? s : `${s}.`);
/** What someone said. The marks never stand alone at the end of a line. */
const quoted = (s: string) => tr`« ${s} »`.replace(/^« /, "«\u00a0").replace(/ »$/, "\u00a0»");
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const again = (n: number) => (n > 2 ? tr`Refait ${n} fois.` : [tr("Personne ne l'a encore refait."), tr("Refait une fois."), tr("Refait deux fois.")][n]!);
const stages = (n: number) => (n > 1 ? tr`${n} étapes` : tr("1 étape"));
const files = (n: number) => (n > 1 ? tr`${n} fichiers` : tr("1 fichier"));

/** A picture that does not play: a card, a thumbnail. A film shows its first image, and plays without sound under the pointer. */
function still(p: Picture, mark = true): string {
  if (!p) return `<span class="tq-pic is-empty">${ICON.technique}</span>`;
  if (p.kind === "image") return `<span class="tq-pic"><img alt="" loading="lazy" src="${esc(p.url)}"></span>`;
  const image = p.poster_url ? `<img alt="" loading="lazy" src="${esc(p.poster_url)}">` : `<video muted playsinline preload="metadata" src="${esc(p.url)}#t=0.1"></video>`;
  return `<span class="tq-pic is-film" data-film="${esc(p.url)}">${image}${mark ? `<i class="tq-mark">${ICON.play}</i>` : ""}</span>`;
}

/** The picture of the page, in its own shape. A film plays: big button, then a bar under the image, never over it. */
function big(p: Picture, title: string): string {
  if (!p) return "";
  if (p.kind === "image") return `<div class="tq-big"><img alt="${esc(title)}" src="${esc(p.url)}"></div>`;
  return tr`<div class="tq-big"><div class="tq-film" data-pause="${tr("Pause")}" data-play="${tr("Lire|film")}" data-mute="${tr("Couper le son")}" data-unmute="${tr("Remettre le son")}" data-error="${tr("Ce film ne se charge pas.")}"><div class="tq-film-v"><video playsinline preload="metadata"${p.poster_url ? ` poster="${esc(p.poster_url)}"` : ""} src="${esc(p.url)}"></video><button class="tq-film-go" type="button" data-do="play" aria-label="Lire le film">${ICON.play}</button></div><div class="tq-film-b"><button type="button" data-do="play" aria-label="${tr("Lire|film")}"><span class="i-play">${ICON.play}</span><span class="i-pause">${ICON.pause}</span></button><input type="range" min="0" max="1" step="any" value="0" aria-label="Avancer dans le film"><span class="tq-film-t">0:00</span><button type="button" data-do="sound" aria-label="Couper le son" hidden><span class="i-sound">${ICON.sound}</span><span class="i-muted">${ICON.muted}</span></button><button type="button" data-do="enlarge" aria-label="Agrandir">${ICON.enlarge}</button></div></div></div>`;
}

/**
 * The whole technique as a text for any agent, also one that is not connected to this Dada Page.
 * {{0}}, {{1}}… at the end of a line of choice stand for the choices: the page writes what the person typed, else the examples.
 */
export function agentText(t: TechniqueFull, link: string): string {
  const list = (items: string[]) => items.map((l) => `- ${l}`).join("\n");
  const at = (url: string) => new URL(url, link).href;
  const need = (key: StackKey) => {
    const n = t.stack[key]!;
    return `${STACK_LABEL[key]} : ${[n.need && sentence(n.need), n.tested_with && tr`Testé avec : ${sentence(n.tested_with)}`, n.note && sentence(n.note)].filter(Boolean).join(" ")}`;
  };
  const stage = (s: StageView, i: number) =>
    [
      `${i + 1}. ${s.title}`,
      tr`Ce qui sort : ${s.result}`,
      s.why && tr`Pourquoi : ${s.why}`,
      s.how.length && `${tr("Comment :")}\n${list(s.how.map((l) => `${l.name} : ${l.value}`))}`,
      s.trap && tr`Le piège : ${s.trap}`,
      s.gaps.filter((g) => !g.solved).map((g) => tr`Il manquait à un autre agent : ${g.missing}`).join("\n"),
      s.files.length && `${tr("Pars de ces fichiers :")}\n${list(s.files.map((f) => `${f.name}${f.note ? ` (${f.note})` : ""} : ${at(f.url)}`))}`,
      s.prompt && `${tr("La consigne à donner au modèle. Remplace les mots entre crochets par mes choix.")}\n${s.prompt}`,
      s.accepted && `${s.accepted.label ?? tr("Accepté")} : ${[s.accepted.caption, at(s.accepted.url)].filter(Boolean).join(" ")}`,
      s.refused && `${s.refused.label ?? tr("Refusé")} : ${[s.refused.caption, at(s.refused.url)].filter(Boolean).join(" ")}`,
      s.approval && tr`Qui dit oui avant la suite : ${s.approval}`,
    ]
      .filter(Boolean)
      .join("\n");
  const stack = [...STACK.filter((k) => t.stack[k]).map(need), ...(t.time ? [tr`Durée : ${sentence(t.time)}`] : [])];
  const parts = [
    tr`Suis ce skill avec moi : ${t.title}`,
    tr`Si tu es relié à notre Dada Page, appelle d'abord use_technique avec « ${t.id} » : tu auras la dernière version. Sinon, tout est ci-dessous.`,
    `${tr("Le but")}\n${t.summary}`,
    t.gives.length ? `${tr("Ce que je te donne")}\n${list(t.gives)}` : "",
    t.choices.length ? `${tr("Ce que je choisis (les exemples ne sont pas une limite)")}\n${t.choices.map((c, i) => `- ${c.name} : {{${i}}}`).join("\n")}` : "",
    stack.length ? `${tr("Ce qu'il faut (un équivalent convient)")}\n${list(stack)}` : "",
    t.stages.length ? `${tr("Comment faire, étape par étape. Ne passe pas à la suivante sans l'accord demandé.")}\n\n${t.stages.map(stage).join("\n\n")}` : "",
    t.gaps.filter((g) => !g.solved).map((g) => tr`Il manquait à un autre agent : ${g.missing}`).join("\n"),
    t.steps.length ? `${tr("Comment faire")}\n${t.steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}` : "",
    t.watch.length ? `${tr("À surveiller")}\n${list(t.watch)}` : "",
    t.untried ? tr`Pas encore essayé sur : ${sentence(t.untried)}` : "",
    t.prompt ? `${tr("La consigne à donner au modèle. Remplace les mots entre crochets par mes choix.")}\n${t.prompt}` : "",
    tr("Avant de commencer, demande-moi ce qui manque, dis-moi ce que ça coûtera, puis attends mon accord. N'installe rien sans me le demander."),
    tr("À la fin, demande-moi combien d'étoiles je donne à ce skill, de 1 à 5, et dis-moi à quelle étape il te manquait quelque chose."),
    tr`Sa page : ${link}`,
  ];
  return parts.filter(Boolean).join("\n\n");
}

export function emptyBox(): string {
  const said = tr("Enregistre ce qu'on vient de faire comme un skill de l'équipe, pour qu'on puisse le reprendre dans un autre projet.");
  return tr`<div class="tq-zero">${ICON.technique}<h2>Aucun skill pour l'instant</h2><p>Quand une façon de faire marche bien, demande à ton agent de l'enregistrer. Toute l'équipe pourra la reprendre dans un autre projet.</p><p class="tq-say">${esc(said)}</p><button type="button" class="tq-btn" data-copy-this="${esc(said)}" data-done="${tr("Copié")}">Copier cette phrase</button></div>`;
}

export function gallery(list: TechniqueCard[], query: string): string {
  const card = (t: TechniqueCard) => {
    const words = plain([t.title, t.summary, t.starts_from, ...t.tools, RESULT_LABEL[t.result], t.created_by.name].filter(Boolean).join(" "));
    const made = t.stage_count ? sentence([stages(t.stage_count), ...(t.file_count ? [files(t.file_count)] : [])].join(", ")) : "";
    return `<a class="tq-card" href="/id/techniques/${esc(t.id)}${query}" data-result="${t.result}" data-words="${esc(words)}">${still(t.picture)}<span class="tq-card-b"><b>${esc(t.title)}</b><small>${made} ${again(t.made_again)}</small></span></a>`;
  };
  const results = [...new Set(list.map((t) => t.result))];
  const tab = (value: string, label: string, on = false) => `<button type="button" class="tq-tab" aria-pressed="${on}" data-result="${value}">${label}</button>`;
  const bar =
    list.length > MANY
      ? tr`<div class="tq-bar"><label class="tq-find">${ICON.search}<input type="search" placeholder="Chercher un skill" aria-label="Chercher un skill" autocomplete="off"></label>${results.length > 1 ? tr`<div class="tq-tabs" role="group" aria-label="Ce que le skill donne">${tab("", tr("Tout"), true)}${results.map((r) => tab(r, RESULT_LABEL[r])).join("")}</div>` : ""}</div>`
      : "";
  return tr`${bar}<div class="tq-grid">${list.map(card).join("")}</div><p class="tq-none" hidden>Aucun skill pour ça.</p><p class="tq-foot">Pour en ajouter un, dis à ton agent : « Enregistre ça comme un skill. »</p>`;
}

export function sheet(t: TechniqueFull, link: string, embedded: boolean): string {
  const fileCount = t.stages.reduce((n, s) => n + s.files.length, 0);
  const row = (label: string, said: string[]) => (said.length ? `<div><dt>${label}</dt><dd>${said.map((s) => `<p>${s}</p>`).join("")}</dd></div>` : "");
  const needs = (["software", "ai", "machine"] as const).flatMap((k) => t.stack[k]?.need ?? t.stack[k]?.tested_with ?? []);
  const cost = t.stack.cost?.tested_with ?? t.stack.cost?.need;
  const facts = [
    row(tr("Tu apportes"), t.gives.map(esc)),
    row(tr("Ça prend"), [t.time, cost].filter((s): s is string => Boolean(s)).map(esc)),
    row(tr("Il faut"), needs.map(esc)),
    row(tr("Preuve"), [`${again(t.made_again)}${t.rating ? ` ${tr`Noté ${decimal(String(t.rating.average))} sur 5.`}` : ""}`]),
  ].join("");
  const use = (more = "") => `<button type="button" class="tq-btn is-main${more}" data-use>${tr("Utiliser ce skill")}</button>`;
  const copyLink = `<button type="button" class="tq-ico" data-copy-this="${esc(link)}" data-done="${tr("Lien copié")}" aria-label="${tr("Copier le lien")}">${ICON.link}</button>`;
  const back = embedded ? "" : `<a class="tq-back" href="/id/techniques">${ICON.go}${tr("Skills")}</a>`;

  return tr`<article class="tq-sheet" data-id="${esc(t.id)}">${back}<div class="tq-top${t.picture ? "" : " is-bare"}">${big(t.picture, t.title)}
<div class="tq-head"><h1>${esc(t.title)}</h1><p class="tq-lead">${esc(t.summary)}</p><dl class="tq-facts">${facts}</dl><div class="tq-go">${use()}${copyLink}</div></div></div>
<section class="tq-sec"><h2>Comment c'est fait</h2>${t.stages.length ? t.stages.map((s, i) => stageBox(s, i, t)).join("") : flat(t)}${learned(t.gaps)}</section>
<section class="tq-sec tq-folds">${folds(t)}</section>
<div class="tq-stick">${use()}${copyLink}</div>
${usePanel(t, link, fileCount)}</article>`;
}

/** One stage. Closed, it says what it is and what comes out. */
function stageBox(s: StageView, i: number, t: TechniqueFull): string {
  const block = (label: string, body: string) => (body ? `<div class="tq-b"><h3>${label}</h3>${body}</div>` : "");
  const p = (said: string | null) => (said ? `<p>${esc(said)}</p>` : "");
  const open = s.gaps.filter((g) => !g.solved).length;
  const start = [
    ...s.files.map((f) => `<a class="tq-file" href="${esc(f.url)}${f.text ? "" : "?download=1"}"${f.text ? ' target="_blank" rel="noopener"' : " download"}>${ICON.file}<span>${esc(f.name)}${f.note ? `<small>${esc(f.note)}</small>` : ""}</span></a>`),
    ...(s.prompt ? [`<details class="tq-prompt"><summary class="tq-file">${ICON.words}<span>${tr("La consigne")}</span></summary><blockquote>${marked(s.prompt, t)}</blockquote></details>`] : []),
  ].join("");
  const both = Boolean(s.refused && s.accepted);
  const figure = (x: StageView["accepted"], label: string, tone: string) => {
    if (!x) return "";
    const said = [x.label || both || tone === "no" ? `<b class="${x.label ? "" : `is-${tone}`}">${esc(x.label ?? label)}</b>` : "", x.caption ? esc(x.caption) : ""].join("");
    const shown = x.kind === "image" ? `<img loading="lazy" alt="${esc(x.caption ?? s.result)}" src="${esc(x.url)}">` : `<video controls muted playsinline preload="metadata"${x.poster_url ? ` poster="${esc(x.poster_url)}"` : ""} src="${esc(x.url)}"></video>`;
    return `<figure>${shown}${said ? `<figcaption>${said}</figcaption>` : ""}</figure>`;
  };
  const pair = figure(s.refused, tr("Refusé"), "no") + figure(s.accepted, tr("Accepté"), "yes");
  const face = s.accepted ?? s.refused;
  return `<details class="tq-st" name="stage"><summary>${face ? still(face, false) : `<span class="tq-pic is-empty">${i + 1}</span>`}<span><b>${i + 1}. ${esc(s.title)}</b><small>${esc(s.result)}</small>${open ? `<em>${open > 1 ? tr`${open} manques signalés` : tr("1 manque signalé")}</em>` : ""}</span>${ICON.go}</summary>
<div class="tq-in${pair ? "" : " is-bare"}"><div>${block(tr("Pourquoi"), p(s.why))}${block(
    tr("Comment"),
    s.how.length ? `<dl class="tq-vals">${s.how.map((l) => `<div><dt>${esc(l.name)}</dt><dd>${esc(l.value)}</dd></div>`).join("")}</dl>` : "",
  )}${block(tr("Le piège"), p(s.trap))}${learned(s.gaps)}${block(tr("Pour partir"), start ? `<div class="tq-files">${start}</div>` : "")}${block(tr("Qui dit oui"), p(s.approval))}</div>${pair ? `<div class="tq-pair${both ? "" : " is-one"}">${pair}</div>` : ""}</div></details>`;
}

/** What other agents were missing: still open, or answered since. */
function learned(gaps: Gap[]): string {
  if (!gaps.length) return "";
  const one = (g: Gap) => {
    const by = tr`L'agent de ${esc(g.by)} a bloqué ici : ${esc(sentence(g.missing))}`;
    return `<p${g.solved ? "" : ' class="is-open"'}>${by} ${g.solved ? tr`Corrigé le ${day(g.solved.at)}.` : tr("Pas encore corrigé.")}</p>`;
  };
  return `<div class="tq-b tq-learned"><h3>${tr("Appris en le refaisant")}</h3>${gaps.map(one).join("")}</div>`;
}

/** The first Skills have no stages: a plain list, then what to watch. */
function flat(t: TechniqueFull): string {
  const steps = t.steps.length ? `<ol class="tq-steps">${t.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>` : `<p class="tq-note">${tr("Personne n'a encore dit comment.")}</p>`;
  const watch = t.watch.length ? `<div class="tq-b"><h3>${tr("À surveiller")}</h3><ul>${t.watch.map((l) => `<li>${esc(l)}</li>`).join("")}</ul></div>` : "";
  return steps + watch;
}

function folds(t: TechniqueFull): string {
  const fold = (label: string, body: string) => (body ? `<details class="tq-fold"><summary>${ICON.go}${label}</summary><div>${body}</div></details>` : "");
  const stars = [1, 2, 3, 4, 5].map((i) => `<button type="button" class="${t.mine.stars && i <= t.mine.stars ? "on" : ""}" data-stars="${i}" aria-label="${esc(tr`${i} sur 5`)}">${full(STAR, 22)}</button>`).join("");
  const mine = t.mine.used ? tr`<div class="tq-mine"><span>Ta note</span><div class="tq-stars">${stars}</div></div>` : "";
  const tries = t.tried_on
    .slice(0, 12)
    .map((x) => `<div>${x.picture ? still(x.picture, false) : ""}<span><b>${esc(x.subject)}</b>${x.project ? `<small>${esc(x.project.name)}</small>` : ""}${x.words ? `<small>${quoted(esc(x.words))}</small>` : ""}</span></div>`)
    .join("");
  const hidden = t.tried_elsewhere ? `<p class="tq-note">${t.tried_elsewhere > 1 ? tr`Et ${t.tried_elsewhere} essais dans des projets que tu ne vois pas.` : tr("Et un essai dans un projet que tu ne vois pas.")}</p>` : "";
  const made = STACK.flatMap((k) => {
    const n = t.stack[k];
    const said = [n?.tested_with, n?.note].filter((s): s is string => Boolean(s)).map((s) => sentence(esc(s)));
    return said.length ? [`<div><dt>${STACK_LABEL[k]}</dt><dd>${said.join(" ")}</dd></div>`] : [];
  }).join("");
  const saved = [
    t.created_agent ? tr`Enregistré par ${esc(t.created_by.name)} avec ${esc(t.created_agent)}, le ${day(t.created_at)}.` : tr`Enregistré par ${esc(t.created_by.name)}, le ${day(t.created_at)}.`,
    t.born_in ? tr`Né dans <a href="/review?folder=${encodeURIComponent(t.born_in.id)}">${esc(t.born_in.name)}</a>.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const versions = t.versions.length > 1 ? `<ul class="tq-versions">${t.versions.map((x) => `<li><b>${tr`Version ${x.version}`}</b> ${x.change ? esc(sentence(x.change)) : x.version === 1 ? tr("La première.") : ""} <small>${esc(x.by)}, ${day(x.at)}</small></li>`).join("")}</ul>` : "";
  const remove = t.can_change
    ? tr`<p class="tq-remove"><button type="button" class="tq-link" data-remove>Retirer ce skill</button><span hidden>Le retirer pour toute l'équipe ? <button type="button" class="tq-link" data-remove-yes>Retirer</button> <button type="button" class="tq-link" data-remove-no>Garder</button></span></p>`
    : "";
  return [
    fold(tr("La consigne"), t.prompt ? `<blockquote>${marked(t.prompt, t)}</blockquote>` : ""),
    fold(tr("Pas encore essayé"), t.untried ? `<p>${esc(sentence(capital(t.untried)))}</p>` : ""),
    fold(tr("Les essais"), mine + (tries ? `<div class="tq-tried">${tries}</div>` : "") + hidden),
    fold(tr("Qui l'a fait, et ce qui a changé"), `<p>${saved}</p>${made ? `<h3>${tr("Fait avec")}</h3><dl class="tq-vals">${made}</dl>` : ""}${versions}${remove}`),
  ].join("");
}

/** What opens with « Utiliser »: one line per choice, then the text to paste. */
function usePanel(t: TechniqueFull, link: string, fileCount: number): string {
  const ask = t.choices.map((c) => (c.examples.length ? tr`à me demander, par exemple ${c.examples.join(", ")}` : tr("à me demander")));
  const fields = t.choices.map((c, i) => `<label>${esc(capital(c.name))}<input type="text" data-choice="${i}" maxlength="300" autocomplete="off"${c.examples.length ? ` placeholder="${esc(c.examples.slice(0, 2).join(", "))}…"` : ""}></label>`).join("");
  const close = `<button type="button" class="tq-ico" data-close aria-label="${tr("Fermer")}">${ICON.close}</button>`;
  const gets = [t.stages.length > 1 ? tr`les ${stages(t.stages.length)}` : t.stages.length ? tr("l'étape") : tr("la méthode"), ...(fileCount ? [fileCount > 1 ? tr`les ${files(fileCount)}` : tr("le fichier")] : [])].join(", ");
  return tr`<dialog class="tq-use" aria-labelledby="tq-use-t"><form method="dialog" data-step="ask"><header><h2 id="tq-use-t" tabindex="-1">Utiliser ce skill</h2>${close}</header><p>Laisse une ligne vide : ton agent te posera la question.</p>${fields}<button type="submit" class="tq-btn is-main">Copier pour mon agent</button></form>
<div data-step="done" hidden><header><h2 tabindex="-1">Copié</h2>${close}</header><p role="status">Colle-le dans ton agent, dans ton projet. Il reçoit ${gets} et tes choix. Il te dira le prix avant de dépenser quoi que ce soit.</p><button type="button" class="tq-btn is-main" data-close>Terminé</button></div>
<textarea hidden class="tq-text" data-examples="${esc(JSON.stringify(ask))}">${esc(agentText(t, link))}</textarea></dialog>`;
}

/** The prompt, with the words the person replaces brought out. */
function marked(prompt: string, t: Pick<Recipe, "choices">): string {
  const names = new Set(t.choices.map((c) => plain(c.name)));
  return prompt
    .split(/(\[[^\]\n]{1,80}\])/)
    .map((part) => (part.startsWith("[") && names.has(plain(part.slice(1, -1))) ? `<mark>${esc(part.slice(1, -1))}</mark>` : esc(part)))
    .join("");
}
