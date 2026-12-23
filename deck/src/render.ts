import { INSTRUMENT_SERIF_FACE } from "./fonts.js";
import { block, escapeHtml, inline } from "./markup.js";
import { normalizeDeck } from "./model.js";
import { RUNTIME_JS } from "./runtime.js";
import { BASE_CSS, deckThemeCss } from "./style.js";
import type { Deck, DeckInput, Lang, Slide } from "./types.js";

/** Browser tab icon: the Deck format icon of the app (blue tile, white slides). */
const DECK_ICON = "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A//www.w3.org/2000/svg%22%20viewBox%3D%220%200%2032%2032%22%3E%3Crect%20width%3D%2232%22%20height%3D%2232%22%20rx%3D%227%22%20fill%3D%22%232f6fe0%22/%3E%3Cg%20transform%3D%22translate%284.5%204.5%29%20scale%281.278%29%22%20fill%3D%22none%22%20stroke%3D%22%23fff%22%20stroke-width%3D%221.6%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M%204.375%205.875%20H%2011.625%20A%202%202%200%200%201%2013.625%207.875%20V%2013.625%20A%202%202%200%200%201%2011.625%2015.625%20H%204.375%20A%202%202%200%200%201%202.375%2013.625%20V%207.875%20A%202%202%200%200%201%204.375%205.875%20Z%22/%3E%3Cpath%20d%3D%22M%205.375%205.875%20V%203.875%20A%201.5%201.5%200%200%201%206.875%202.375%20H%2014.125%20A%201.5%201.5%200%200%201%2015.625%203.875%20V%2011.125%20A%201.5%201.5%200%200%201%2014.125%2012.625%20H%2013.625%22/%3E%3C/g%3E%3C/svg%3E";

/** The id of the script tag that carries the deck's own data inside the page. */
export const SOURCE_ID = "dada-deck-source";
export const GENERATOR = "Dada Deck 0.3";

const WORDS: Record<Lang, Record<string, string>> = {
  fr: {
    slides: "slides",
    present: "Présenter",
    pdf: "PDF",
    export: "Exporter",
    notes: "Notes",
    speaker: "Notes de l'orateur",
    noNotes: "Pas de notes pour cette slide.",
    prev: "Précédente",
    next: "Suivante",
    exit: "Quitter",
    edit: "Modifier",
    comments: "Commentaires",
    editing: "Cliquez sur un texte pour le modifier",
    cancel: "Annuler",
    save: "Enregistrer",
    saving: "Enregistrement…",
    saved: "Enregistré : version",
    nothing: "Aucun changement à enregistrer.",
    failed: "Impossible d'enregistrer :",
    unsaved: "Des modifications ne sont pas enregistrées.",
    undo: "Annuler",
    allSaved: "Enregistré",
    bold: "Gras",
    italic: "Italique",
    link: "Lien",
    linkPh: "Coller un lien puis Entrée",
    clear: "Sans format",
    slideMenu: "Options de la slide",
    addSlide: "Ajouter une slide",
    addAfter: "Nouvelle slide après",
    duplicate: "Dupliquer",
    moveUp: "Déplacer avant",
    moveDown: "Déplacer après",
    remove: "Supprimer",
    lTitle: "Titre",
    lBullets: "Liste",
    lColumns: "Deux colonnes",
    lQuote: "Citation",
    lSection: "Section",
    lStat: "Chiffre clé",
    tTitle: "Titre de la slide",
    tSub: "Sous-titre",
    tPoint1: "Premier point",
    tPoint2: "Deuxième point",
    tLeft: "À gauche",
    tRight: "À droite",
    tText: "Votre texte",
    tQuote: "Une phrase qui compte.",
    tAuthor: "Quelqu'un",
    tSection: "Nouvelle partie",
    tValue: "42 %",
    tLabel: "Ce que ce chiffre veut dire",
    changing: "Mise à jour…",
    comment: "Commenter",
    commentPh: "Votre commentaire, puis Entrée",
    commented: "Commentaire ajouté",
  },
  en: {
    slides: "slides",
    present: "Present",
    pdf: "PDF",
    export: "Export",
    notes: "Notes",
    speaker: "Speaker notes",
    noNotes: "No notes for this slide.",
    prev: "Previous",
    next: "Next",
    exit: "Exit",
    edit: "Edit",
    comments: "Comments",
    editing: "Click any text to change it",
    cancel: "Cancel",
    save: "Save",
    saving: "Saving…",
    saved: "Saved: version",
    nothing: "Nothing to save.",
    failed: "Could not save:",
    unsaved: "Some changes are not saved.",
    undo: "Undo",
    allSaved: "Saved",
    bold: "Bold",
    italic: "Italic",
    link: "Link",
    linkPh: "Paste a link, then Enter",
    clear: "Clear format",
    slideMenu: "Slide options",
    addSlide: "Add a slide",
    addAfter: "New slide after",
    duplicate: "Duplicate",
    moveUp: "Move before",
    moveDown: "Move after",
    remove: "Delete",
    lTitle: "Title",
    lBullets: "List",
    lColumns: "Two columns",
    lQuote: "Quote",
    lSection: "Section",
    lStat: "Key number",
    tTitle: "Slide title",
    tSub: "Subtitle",
    tPoint1: "First point",
    tPoint2: "Second point",
    tLeft: "Left",
    tRight: "Right",
    tText: "Your text",
    tQuote: "A sentence that matters.",
    tAuthor: "Someone",
    tSection: "New part",
    tValue: "42%",
    tLabel: "What this number means",
    changing: "Updating…",
    comment: "Comment",
    commentPh: "Your comment, then Enter",
    commented: "Comment added",
  },
};

export interface RenderOptions {
  /** Turns on editing in place. Only for a page served with the person's session (never a published page). */
  edit?: {
    /**
     * "parent": the page runs in a sandboxed frame and hands its edits to the page around it
     * (postMessage), which saves them with the person's session. Safest, since slides may hold free HTML.
     * Otherwise: a same-origin address the page POSTs {base_version, edits} to.
     */
    saveUrl: string | "parent";
    /** The version these edits apply to. */
    baseVersion: string;
    /** Shows "Commenter" in the format bar (the page around saves the comment). */
    comments?: boolean;
  };
  /**
   * Theme files (logo, fonts, images) as data: URLs, by their address. The connector fetches them
   * from the team's server, so the published page holds them and needs nothing from elsewhere.
   */
  assets?: Record<string, string>;
  /** Language of the buttons, when it is not the deck's own: the person's, in the editor. */
  ui?: Lang;
  /** Optional links shown in the top bar. */
  links?: {
    /** Opens the editable page (for published pages whose id is known). */
    edit?: string;
    /** Opens the page where people comment. */
    comments?: string;
  };
}

/** Turns a deck into one self-contained HTML page: no outside scripts, styles or fonts. */
export function renderDeck(input: Deck | DeckInput, options: RenderOptions = {}): string {
  const deck = normalizeDeck(input as DeckInput);
  const w = WORDS[options.ui ?? deck.lang];
  const asset = (url: string) => options.assets?.[url] ?? url;
  const total = deck.slides.length;
  const frames = deck.slides
    .map(
      (s, i) => `<div class="frame" id="slide-${s.id}" data-id="${s.id}" role="group" aria-roledescription="slide" aria-label="${i + 1} / ${total}">
${renderSlide(s, i, deck, asset)}
<div class="notes" data-f="notes">${s.notes ? block(s.notes) : ""}</div>
</div>`,
    )
    .join("\n");

  const link = (href: string | undefined, label: string, icon: string, cls = "btn view-only") =>
    href && /^(https?:\/\/|\/)/.test(href)
      ? `<a class="${cls}" href="${escapeHtml(href)}" target="_top">${icon}<span>${label}</span></a>`
      : "";
  // In the editor page there is no "edit" mode: the text is editable as soon as it opens.
  const edit = options.edit ? "" : link(options.links?.edit, w.edit, ICON_EDIT);
  const comments = options.links?.comments
    ? `<a class="btn view-only" href="${escapeHtml(options.links.comments)}" target="_blank" rel="noopener">${ICON_COMMENT}<span>${w.comments}</span></a>`
    : "";
  const editData = options.edit
    ? ` data-save-url="${escapeHtml(options.edit.saveUrl)}" data-base-version="${escapeHtml(options.edit.baseVersion)}"`
    : "";

  return `<!DOCTYPE html>
<html lang="${deck.lang}" data-theme="${escapeHtml(deck.theme_data?.spec.base ?? deck.theme)}"${editData}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="${GENERATOR}">
<title>${escapeHtml(deck.title)}</title>
<link rel="icon" type="image/svg+xml" href="${DECK_ICON}">
<style>${INSTRUMENT_SERIF_FACE}${deckThemeCss(deck, asset)}${BASE_CSS}</style>
</head>
<body>
<div class="app">
<header class="top">
<svg class="logo" viewBox="0 0 240 240" aria-hidden="true"><rect width="240" height="240" rx="54" fill="#17132B"/><g transform="translate(-55 -56) scale(1.45)"><path fill="#D9634C" d="M88.895 66.523L102.353 62.664A60 60 0 0 1 135.429 178.016L121.972 181.874L117.415 165.983A30 30 0 0 0 102.663 114.539Z"/><path fill="#F4F3EF" d="M102.663 114.539A30 30 0 1 0 117.415 165.983Z"/></g></svg>
<span class="name">${escapeHtml(deck.title)}</span>
<span class="count" aria-live="polite">1 / ${total}</span>
<span class="grow"></span>
${options.edit ? `<span class="status" aria-live="polite"></span><button type="button" class="btn" data-act="undo" disabled title="${w.undo} (⌘⇧Z)">${ICON_UNDO}<span>${w.undo}</span></button>` : ""}
${edit}${comments}
${
  options.edit
    ? `<button type="button" class="btn view-only" data-act="export" title="${w.export} (PowerPoint, PDF, Markdown)">${ICON_DOWNLOAD}<span>${w.export}</span></button>`
    : `<button type="button" class="btn view-only" data-act="print" title="${w.pdf}">${ICON_PRINT}<span>${w.pdf}</span></button>`
}
<button type="button" class="btn primary view-only" data-act="present" title="${w.present} (P)">${ICON_PLAY}<span>${w.present}</span></button>
</header>
<main class="stage">
<button type="button" class="nav prev" data-act="prev" aria-label="${w.prev}">${ICON_LEFT}</button>
<div class="track" tabindex="-1">
${frames}
</div>
<button type="button" class="nav next" data-act="next" aria-label="${w.next}">${ICON_RIGHT}</button>
</main>
<details class="notesbar"><summary>${w.speaker}</summary><div class="t"></div></details>
<nav class="strip" aria-label="${w.slides}"></nav>
</div>
<div class="progress"></div>
<div class="hud"><button type="button" data-act="prev" aria-label="${w.prev}">←</button><span class="count"></span><button type="button" data-act="next" aria-label="${w.next}">→</button><button type="button" data-act="notes">${w.notes}</button><button type="button" data-act="stop">${w.exit}</button></div>
<aside class="speaker"><div class="h">${w.speaker}</div><div class="t"></div></aside>
<div class="toast" role="status"></div>
${options.edit ? `<div class="fmt" role="toolbar" hidden><button type="button" data-fmt="bold" title="${w.bold} (⌘B)"><b>B</b></button><button type="button" data-fmt="italic" title="${w.italic} (⌘I)"><i>I</i></button><button type="button" data-fmt="link" title="${w.link} (⌘K)">${ICON_LINK}</button><button type="button" data-fmt="clear" title="${w.clear}">${ICON_CLEAR}</button>${options.edit.comments ? `<span class="sep"></span><button type="button" data-fmt="comment" title="${w.comment} (C)">${ICON_COMMENT}<span>${w.comment}</span></button>` : ""}<input type="url" class="l" placeholder="${w.linkPh}" hidden><input type="text" class="c" placeholder="${w.commentPh}" hidden></div><div class="menu" role="menu" hidden></div>` : ""}
<script type="application/json" id="${SOURCE_ID}">${jsonForScript(deck)}</script>
<script type="application/json" id="dada-deck-words">${jsonForScript(w)}</script>
<script>${RUNTIME_JS}</script>
</body>
</html>
`;
}

/** Reads the deck back out of a page made by renderDeck. Returns null for any other page. */
export function extractDeck(html: string): Deck | null {
  const m = html.match(new RegExp(`<script type="application/json" id="${SOURCE_ID}">([\\s\\S]*?)</script>`));
  if (!m) return null;
  try {
    return normalizeDeck(JSON.parse(m[1]));
  } catch {
    return null;
  }
}

function renderSlide(s: Slide, i: number, deck: Deck, asset: (url: string) => string = (u) => u): string {
  const logo = deck.theme_data?.spec.logo;
  const place = logo?.url ? (logo.place ?? "bottom-right") : "none";
  const brand = place === "none" ? "" : `<img class="brand" data-place="${place}" src="${escapeHtml(asset(logo!.url!))}" alt="">`;
  const num = String(i + 1).padStart(2, "0");
  const foot = `<div class="foot"><span>${place === "bottom-left" ? brand : ""}${escapeHtml(deck.title)}</span><span>${num}${place === "bottom-right" ? brand : ""}</span></div>${
    place.startsWith("top-") ? brand : ""
  }`;
  const kicker = s.kicker ? `<div class="kicker" data-f="kicker">${inline(s.kicker)}</div>` : "";
  const title = (tag = "h2") => (s.title ? `<${tag} class="title" data-f="title">${inline(s.title)}</${tag}>` : "");
  const sub = s.subtitle ? `<div class="sub" data-f="subtitle">${inline(s.subtitle)}</div>` : "";
  const body = s.body ? `<div class="body" data-f="body">${block(s.body)}</div>` : "";
  const open = (extra = "") => `<section class="slide${extra}" data-layout="${s.layout}" aria-label="${i + 1}">`;

  switch (s.layout) {
    case "title":
      return `${open()}<div class="in">${kicker}${title("h1")}${sub}${
        deck.author ? `<div class="by">${inline(deck.author)}</div>` : ""
      }</div>${foot}</section>`;
    case "section":
      return `${open()}<div class="in">${kicker}${title()}${sub}</div>${foot}</section>`;
    case "bullets": {
      const items = (s.bullets ?? []).map((b, k) => `<li data-f="bullets.${k}">${inline(b)}</li>`).join("");
      return `${open()}<div class="in">${kicker}${title()}${items ? `<ul class="list">${items}</ul>` : ""}${body}</div>${foot}</section>`;
    }
    case "columns": {
      const cols = s.columns ?? [];
      const html = cols
        .map((c, k) => `<div class="col">${c.heading ? `<h3 data-f="columns.${k}.heading">${inline(c.heading)}</h3>` : ""}<div class="body" data-f="columns.${k}.body">${block(c.body)}</div></div>`)
        .join("");
      return `${open()}<div class="in">${kicker}${title()}<div class="cols" style="--n:${Math.max(1, cols.length)}">${html}</div></div>${foot}</section>`;
    }
    case "quote":
      return `${open()}<div class="in">${kicker}<blockquote data-f="${s.quote !== undefined ? "quote" : "title"}">${inline(s.quote ?? s.title ?? "")}</blockquote>${
        s.author ? `<div class="who">— <span data-f="author">${inline(s.author)}</span></div>` : ""
      }</div>${foot}</section>`;
    case "stat":
      return `${open()}<div class="in">${kicker}${s.title ? `<div class="kicker" data-f="title">${inline(s.title)}</div>` : ""}<div class="value" data-f="value">${inline(
        s.value ?? "",
      )}</div>${s.label ? `<div class="label" data-f="label">${inline(s.label)}</div>` : ""}${sub}</div>${foot}</section>`;
    case "image": {
      const text = kicker + title() + sub;
      return `${open(text ? "" : " plain")}${img(s, "bleed")}<div class="scrim"></div><div class="in">${text}${
        s.caption ? `<div class="caption" data-f="caption" style="color:inherit;opacity:.8">${inline(s.caption)}</div>` : ""
      }</div>${foot}</section>`;
    }
    case "image_text":
      return `${open()}<div class="split ${s.image_side === "left" ? "left" : "right"}"><div class="txt">${kicker}${title()}${body}${
        s.caption ? `<div class="caption" data-f="caption">${inline(s.caption)}</div>` : ""
      }</div><div class="pic">${img(s)}</div></div>${foot}</section>`;
    case "html":
      return `${open()}<div class="free">${s.html ?? ""}</div>${foot}</section>`;
  }
}

function img(s: Slide, cls = ""): string {
  if (!s.image) return "";
  return `<img${cls ? ` class="${cls}"` : ""} src="${escapeHtml(s.image)}" alt="${escapeHtml(s.image_alt ?? s.title ?? "")}">`;
}

const svg = (d: string) =>
  `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON_PLAY = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.5v9l7.5-4.5z" fill="currentColor"/></svg>`;
const ICON_DOWNLOAD = svg(`<path d="M8 2.5v7.5"/><path d="M5 7l3 3 3-3"/><path d="M2.5 13.5h11"/>`);
const ICON_PRINT = svg(`<path d="M4.5 6V2.5h7V6M4.5 11.5h-2v-5h11v5h-2"/><path d="M4.5 9.5h7v4h-7z"/>`);
const ICON_EDIT = svg(`<path d="M10.5 2.5l3 3-8 8H2.5v-3z"/><path d="M9 4l3 3"/>`);
const ICON_UNDO = svg(`<path d="M5.5 4L2.5 7l3 3"/><path d="M2.5 7h7a3.5 3.5 0 010 7H7"/>`);
const ICON_LINK = svg(`<path d="M6.5 9.5l3-3"/><path d="M7 4.5l1-1a2.8 2.8 0 014 4l-1 1"/><path d="M9 11.5l-1 1a2.8 2.8 0 01-4-4l1-1"/>`);
const ICON_CLEAR = svg(`<path d="M3 3l10 10"/><path d="M5 3.5h7M8.5 3.5L7.6 7"/><path d="M6.6 10.5l-.6 2.5"/>`);
const ICON_COMMENT = svg(`<path d="M2.5 3.5h11v7.5H8l-3 2.5V11H2.5z"/>`);
const ICON_LEFT = svg(`<path d="M10 3.5L5.5 8 10 12.5"/>`);
const ICON_RIGHT = svg(`<path d="M6 3.5L10.5 8 6 12.5"/>`);

/** JSON that is safe inside a <script> tag. */
function jsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}
