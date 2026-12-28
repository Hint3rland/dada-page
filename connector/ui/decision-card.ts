import { App, applyDocumentTheme, applyHostFonts, applyHostStyleVariables, type McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import "./decision-card.css";
import { WHY_ASK } from "../src/why-ask.js";
import { removalDetail, removalEffect, removalQuestion, type RemovalAsked } from "../src/removal-words.js";
import { say, setLang } from "./lang.js";

/**
 * One question, two answers. The page is drawn above only when there is something to see.
 * Several changes: one line each, ticked. Unticking one leaves it waiting, for a word in the chat.
 * The detail of a change is one quiet link away, never a step to go through.
 * Once answered, one line stays, whichever way the answer came: these buttons, a "yes" written in the chat,
 * or a click in Dada Page. The card asks the server when it opens, and again while it waits.
 * Deleting is asked here too: same card, "Keep" and "Delete" (see "Deleting" below).
 * It is the only card of the connector.
 */
interface Asked {
  question: string;
  /** `draft`: which draft the question is about. `why`: a key of WHY_ASK. */
  changes: { proposal_id: string; draft: string; name: string; summary?: string; why?: string; review_link: string }[];
  look_at?: string;
}
type State = "waiting" | "changed" | "confirmed" | "published" | "refused";
/** What only the card gets (the model does not). */
interface Now {
  changes: { proposal_id: string; state: State; ticket?: string; open_link?: string }[];
  preview_html?: string;
}
interface Result {
  proposal_id: string;
  status: "published" | "refused" | "failed";
  version_number?: number;
  review_link?: string;
  error?: string;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const card = $("card");
const questionEl = $("question");
const aboutEl = $("about");
const openEl = $<HTMLAnchorElement>("open");
const preview = $("preview");
const frame = $<HTMLIFrameElement>("frame");
const buttons = $("buttons");
const listEl = $("list");
const hintEl = $("hint");
const keepBtn = $<HTMLButtonElement>("keep");
const refuseBtn = $<HTMLButtonElement>("refuse");

let asked: Asked | null = null;
let changes: Asked["changes"] = [];
let tickets: { proposal_id: string; ticket: string }[] = [];
/** The changes the person unticked: they keep waiting. */
const aside = new Set<string>();
let about = "";
let link = "";
let busy = false;
/** Answered, or out of date: nothing more to ask the server. */
let closed = false;
/** The organisation, when the agent reaches several: what the card calls must say which one. */
let organisation: string | null = null;

const app = new App({ name: "Dada Page decision card", version: "0.1.0" });

const applyHost = (ctx: McpUiHostContext) => {
  setLang(ctx, { open: ["See the detail", "Voir le détail"], refuse: ["Refuse", "Refuser"], keep: ["Publish", "Publier"] });
  frame.title = say("Preview of the change", "Aperçu du changement");
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
};
app.onhostcontextchanged = applyHost;

const call = (name: string, args: Record<string, unknown>) => app.callServerTool({ name, arguments: { ...args, ...(organisation ? { organisation } : {}) } });
/** Why this one is asked, when they had asked for it: "le lien est public". */
const reason = ({ why }: Asked["changes"][number]) => (why && Object.hasOwn(WHY_ASK, why) ? say(...WHY_ASK[why]!) : "");
const words = (result: { content?: unknown[] }) => (result.content ?? []).map((c) => (c as { text?: string }).text ?? "").join(" ").trim();

function setLink(url: string | undefined, label: string) {
  if (!url) return;
  link = url;
  openEl.href = url;
  openEl.textContent = label;
  openEl.hidden = false;
}

/** The page drawn as on a computer, 1280 wide, then made smaller to fit. On a phone, as on a phone. */
function fit() {
  const width = preview.clientWidth;
  if (!width) return;
  const phone = width < 460;
  const page = phone ? width : 1280;
  const height = Math.round(width * (phone ? 1.1 : 0.5625));
  const scale = width / page;
  preview.style.height = `${height}px`;
  frame.style.width = `${page}px`;
  frame.style.height = `${Math.ceil(height / scale)}px`;
  frame.style.transform = `scale(${scale})`;
}
new ResizeObserver(fit).observe(preview);

/** ChatGPT keeps what the tool got and gave here, and does not always send it again to a card it reloads. */
const kept = (globalThis as { openai?: { toolInput?: Record<string, unknown>; toolOutput?: unknown } }).openai;

app.ontoolinput = ({ arguments: args }) => {
  if (typeof args?.organisation === "string") organisation = args.organisation;
};
app.ontoolresult = (result) => {
  const org = result._meta?.["dada/organisation"];
  if (typeof org === "string") organisation = org;
  // Nothing to ask: the agent has the reason and says it. No card for the person.
  if (!result.isError) start(result.structuredContent);
};

/** The question, at once. Its buttons wake up when the server says it still stands. */
function start(given: unknown) {
  if (asked || removal) return;
  if ((given as Partial<Removal> | null | undefined)?.request_id) return startRemoval(given as Removal);
  const data = given as Partial<Asked> | null | undefined;
  if (!data?.question || !data.changes?.length) return;
  asked = data as Asked;
  changes = asked.changes;
  if (!organisation && typeof kept?.toolInput?.organisation === "string") organisation = kept.toolInput.organisation;
  const several = changes.length > 1;
  questionEl.textContent = asked.question;
  about = changes.map((c) => c.name).join(", ");
  aboutEl.textContent = several ? "" : [about, reason(changes[0]!)].filter(Boolean).join(" · ");
  card.classList.toggle("several", several);
  if (several) drawList();
  else setLink(changes[0]!.review_link, say("See the detail", "Voir le détail"));
  refuseBtn.textContent = several ? say("Refuse all", "Tout refuser") : say("Refuse", "Refuser");
  keepBtn.disabled = refuseBtn.disabled = true;
  buttons.hidden = false;
  drawChoice();
  preview.hidden = !asked.look_at;
  card.hidden = false;
  fit();
  void open();
}

const where = (refresh: boolean) =>
  call("ask_to_publish_state", {
    changes: changes.map(({ proposal_id, draft }) => ({ proposal_id, draft })),
    ...(refresh ? { refresh } : asked?.look_at ? { look_at: asked.look_at } : {}),
  }).then((res) => {
    const now = res.structuredContent as unknown as Now | undefined;
    if (res.isError || !now?.changes) throw new Error(words(res));
    return now;
  });

async function open() {
  try {
    const now = await where(false);
    if (settle(now)) return;
    tickets = now.changes.flatMap((c) => (c.ticket ? [{ proposal_id: c.proposal_id, ticket: c.ticket }] : []));
    if (tickets.length < changes.length) throw new Error("not theirs to decide");
    if (now.preview_html) {
      frame.srcdoc = now.preview_html;
      if (changes.length === 1) openEl.textContent = say("See it larger", "Voir en grand");
    } else preview.hidden = true;
    keepBtn.disabled = refuseBtn.disabled = false;
    drawChoice();
    watch();
  } catch (error) {
    console.warn(error);
    inWords(say("Answer in the chat: yes, no, or what to change.", "Réponds dans le chat : oui, non, ou ce qu'il faut changer."));
  }
}

/** No buttons that would not work. A word in the chat always does. */
function inWords(line: string) {
  preview.hidden = buttons.hidden = listEl.hidden = true;
  hintEl.textContent = line;
  hintEl.hidden = false;
}

/** Answered some other way, or out of date: says so on one line. False while the question still stands. */
function settle(now: Now): boolean {
  const named = (...states: State[]) => now.changes.filter((c) => states.includes(c.state)).map((c) => changes.find((x) => x.proposal_id === c.proposal_id)?.name ?? "");
  const out = named("published", "confirmed");
  const refused = named("refused");
  const left = named("waiting", "changed");
  if (left.length === changes.length) {
    if (!named("changed").length) return false;
    fold(asked!.question, say("This question is out of date. Decide about the change in the chat.", "Cette question n'est plus à jour. Le changement se décide dans le chat."));
    return true;
  }
  const rest = [left.length ? waiting(left) : "", out.length && refused.length ? say(`Refused: ${refused.join(", ")}.`, `Refusé : ${refused.join(", ")}.`) : ""].filter(Boolean).join(" ");
  const said = out.length ? say("Published", "Publié") : say("Refused, nothing changed", "Refusé, rien n'a changé");
  const n = out.length || refused.length;
  fold(n < changes.length ? say(`${said}: ${n} of ${changes.length}`, `${said} : ${n} sur ${changes.length}`) : said, rest || about);
  if (changes.length === 1 && out.length) setLink(now.changes[0]!.open_link, say("Open", "Ouvrir"));
  return true;
}

/** While it waits: looks again when the person comes back to it, and a few times on its own, less and less often. */
let last = 0;
async function look() {
  if (closed || busy || document.hidden || Date.now() - last < 3000) return;
  last = Date.now();
  if (removal) return void (await lookRemoval(true).catch(() => null));
  const now = await where(true).catch(() => null);
  if (now && !busy && !closed) settle(now);
}
function watch() {
  last = Date.now();
  card.addEventListener("pointerenter", look);
  document.addEventListener("visibilitychange", look);
  const again = (seconds: number) => {
    if (closed || seconds > 400) return;
    setTimeout(() => look().finally(() => again(seconds * 2)), seconds * 1000);
  };
  again(6);
}

const SHOWN = 6;
/** One line per change: a tick, its name, what changes, and its detail for who wants it. */
function drawList(all = changes.length <= SHOWN) {
  listEl.replaceChildren(
    ...(all ? changes : changes.slice(0, SHOWN - 1)).map((c) => {
      const row = document.createElement("li");
      const label = document.createElement("label");
      const tick = Object.assign(document.createElement("input"), { type: "checkbox", checked: !aside.has(c.proposal_id) });
      const text = Object.assign(document.createElement("span"), { className: "text" });
      text.append(Object.assign(document.createElement("span"), { textContent: c.name }), Object.assign(document.createElement("span"), { className: "what", textContent: [c.summary, reason(c)].filter(Boolean).join(" · ") }));
      label.append(tick, text);
      const detail = Object.assign(document.createElement("a"), { href: c.review_link, textContent: say("Detail", "Détail") });
      detail.setAttribute("aria-label", say(`Detail: ${c.name}`, `Détail : ${c.name}`));
      detail.addEventListener("click", (event) => {
        event.preventDefault();
        app.openLink({ url: c.review_link });
      });
      row.classList.toggle("off", !tick.checked);
      tick.addEventListener("change", () => {
        if (tick.checked) aside.delete(c.proposal_id);
        else aside.add(c.proposal_id);
        row.classList.toggle("off", !tick.checked);
        drawChoice();
      });
      row.append(label, detail);
      return row;
    }),
  );
  if (!all) drawMore(say(`See all ${changes.length} changes`, `Voir les ${changes.length} changements`), () => drawList(true));
  listEl.hidden = false;
}
function drawMore(label: string, open: () => void) {
  const row = Object.assign(document.createElement("li"), { className: "more" });
  const more = Object.assign(document.createElement("button"), { className: "more", textContent: label });
  more.addEventListener("click", open);
  row.append(more);
  listEl.append(row);
}

const waiting = (names: string[]) =>
  say(
    `${names.join(", ")} still ${names.length > 1 ? "wait" : "waits"}. Say in the chat what to change.`,
    `${names.join(", ")} ${names.length > 1 ? "restent" : "reste"} en attente. Dis dans le chat ce qu'il faut changer.`,
  );

/** The buttons always say what a press will do. */
function drawChoice() {
  const total = changes.length;
  if (total < 2) return;
  const kept = total - aside.size;
  keepBtn.textContent = kept === total ? say("Publish all", "Tout publier") : kept ? say(`Publish ${kept} of ${total}`, `Publier ${kept} sur ${total}`) : say("Publish", "Publier");
  keepBtn.disabled = !tickets.length || kept === 0;
  // Part of them ticked: "refuse all" would no longer be what is on screen.
  refuseBtn.hidden = kept > 0 && kept < total;
  hintEl.textContent =
    kept === total ? say("Untick what is not ready, or answer in the chat.", "Décoche ce qui n'est pas prêt, ou réponds dans le chat.") : kept ? waiting(changes.filter((c) => aside.has(c.proposal_id)).map((c) => c.name)) : say("Say in the chat what to change.", "Dis dans le chat ce qu'il faut changer.");
  hintEl.hidden = false;
}

/** Answered: the preview, the list and the buttons go, one line stays. */
function fold(title: string, line: string) {
  closed = true;
  card.classList.remove("several");
  listEl.hidden = true;
  hintEl.hidden = true;
  preview.hidden = true;
  frame.srcdoc = "";
  buttons.hidden = true;
  openEl.hidden = true;
  questionEl.textContent = title;
  aboutEl.textContent = line;
}

async function answer(decision: "keep" | "refuse") {
  if (!tickets.length || busy || closed) return;
  busy = true;
  const pressed = decision === "keep" ? keepBtn : refuseBtn;
  const label = pressed.textContent;
  pressed.textContent = decision === "keep" ? say("Publishing…", "Publication…") : say("Refusing…", "Refus…");
  card.inert = true;
  try {
    // Refusing is for all of them; publishing, for the ones still ticked.
    const left = decision === "keep" ? changes.filter((c) => aside.has(c.proposal_id)) : [];
    const res = await call("answer_proposal_card", {
      proposals: tickets.filter((t) => !left.some((c) => c.proposal_id === t.proposal_id)),
      decision,
      ...(left.length ? { left_waiting: left.map((c) => c.proposal_id) } : {}),
    });
    const results = ((res.structuredContent as { results?: Result[] } | undefined)?.results ?? []) as Result[];
    const done = results.filter((r) => r.status !== "failed");
    if (!done.length) throw new Error(results.map((r) => r.error).join(" ") || words(res));
    const one = changes.length === 1 ? results[0]! : null;
    const failed = results.filter((r) => r.status === "failed").map((r) => changes.find((c) => c.proposal_id === r.proposal_id)?.name ?? "");
    const said = decision === "keep" ? (one ? say(`Published, version ${one.version_number}`, `Publié, version ${one.version_number}`) : say("Published", "Publié")) : say("Refused, nothing changed", "Refusé, rien n'a changé");
    const after = [left.length ? waiting(left.map((c) => c.name)) : "", failed.length ? say(`Could not do: ${failed.join(", ")}. The agent will tell you why.`, `Pas pu : ${failed.join(", ")}. L'agent te dira pourquoi.`) : ""].filter(Boolean).join(" ");
    fold(done.length < changes.length ? say(`${said}: ${done.length} of ${changes.length}`, `${said} : ${done.length} sur ${changes.length}`) : said, after || (decision === "refuse" ? say(`${about}. Say in the chat what to change.`, `${about}. Dis dans le chat ce qu'il faut changer.`) : about));
    if (one && decision === "keep") setLink(one.review_link, say("Open", "Ouvrir"));
    // The agent learns it at its next turn, without a new message from the person.
    app.updateModelContext({ content: [{ type: "text", text: words(res) }] }).catch(() => {});
  } catch (error) {
    console.warn(error);
    pressed.textContent = label;
    // A newer draft, or answered elsewhere meanwhile: say which. Otherwise, a word in the chat always works.
    const now = await where(true).catch(() => null);
    if (!now || !settle(now)) {
      const line = say("That did not work. A “yes” in the chat does the same.", "Cela n'a pas marché. Un « oui » dans le chat fait la même chose.");
      if (changes.length > 1) hintEl.textContent = line;
      else aboutEl.textContent = line;
    }
  } finally {
    busy = false;
    card.inert = false;
  }
}

// ---------- Deleting: pages and folders to the archives, or the archives emptied ----------

interface Removal extends RemovalAsked {
  request_id: string;
}
/** The question, when it is about deleting. */
let removal: Removal | null = null;
let removalTicket = "";
const removalVerb = (kind: Removal["kind"]) => (kind === "empty" ? say("Erase", "Effacer") : say("Delete", "Supprimer"));

function startRemoval(data: Removal) {
  if (!data.entries?.length) return;
  removal = data;
  if (!organisation && typeof kept?.toolInput?.organisation === "string") organisation = kept.toolInput.organisation;
  const several = data.entries.length > 1;
  questionEl.textContent = removalQuestion(data, say);
  aboutEl.textContent = several ? removalEffect(data, say) : [removalDetail(data.entries[0]!, say), removalEffect(data, say)].filter(Boolean).join(". ");
  card.classList.toggle("several", several);
  if (several) drawRemovals();
  refuseBtn.textContent = say("Keep", "Garder");
  keepBtn.textContent = removalVerb(data.kind);
  keepBtn.disabled = refuseBtn.disabled = true;
  buttons.hidden = false;
  card.hidden = false;
  lookRemoval(false)
    .then((settled) => settled || watch())
    .catch((error) => {
      console.warn(error);
      inWords(data.kind === "empty" ? say("Empty the archives in Dada Page, at the bottom of the home page.", "Vide les archives dans Dada Page, en bas de l'accueil.") : say("Answer in the chat: yes or no.", "Réponds dans le chat : oui ou non."));
    });
}

function drawRemovals(all = removal!.entries.length <= SHOWN) {
  const { entries } = removal!;
  listEl.replaceChildren(
    ...(all ? entries : entries.slice(0, SHOWN - 1)).map((e) => {
      const row = Object.assign(document.createElement("li"), { className: "plain" });
      const text = Object.assign(document.createElement("span"), { className: "text" });
      text.append(Object.assign(document.createElement("span"), { textContent: e.title }), Object.assign(document.createElement("span"), { className: "what", textContent: removalDetail(e, say) }));
      row.append(text);
      return row;
    }),
  );
  if (!all) drawMore(say(`See all ${entries.length}`, `Voir les ${entries.length}`), () => drawRemovals(true));
  listEl.hidden = false;
}

/** Asks where it stands. True once nothing waits any more: the card is folded. */
async function lookRemoval(refresh: boolean): Promise<boolean> {
  const res = await call("ask_to_delete_state", { request_id: removal!.request_id, ...(refresh ? { refresh } : {}) });
  const now = res.structuredContent as { state?: string; ticket?: string } | undefined;
  if (res.isError || !now?.state) throw new Error(words(res));
  if (busy || closed) return closed;
  if (now.state === "waiting") {
    if (!refresh) {
      if (!now.ticket) throw new Error("no ticket");
      removalTicket = now.ticket;
      keepBtn.disabled = refuseBtn.disabled = false;
    }
    return false;
  }
  if (now.state === "changed") fold(questionEl.textContent!, say("This question is out of date. Ask again in the chat.", "Cette question n'est plus à jour. Redemande dans le chat."));
  else foldRemoval(now.state === "done");
  return true;
}

function foldRemoval(done: boolean, failed: string[] = []) {
  const { kind, entries } = removal!;
  const names = entries.length > 3 ? say(`${entries.length} items`, `${entries.length} éléments`) : entries.map((e) => e.title).join(", ");
  if (!done) return fold(say("Kept, nothing changed", "Gardé, rien n'a changé"), names);
  const after = kind === "empty" ? "" : say("In the archives, at the bottom of the home page.", "Dans les archives, en bas de l'accueil.");
  const stays = kind === "empty" && entries.some((e) => e.media) ? say("Photos and videos stay in the archives, in their folder.", "Les photos et vidéos restent dans les archives, dans leur dossier.") : "";
  fold(kind === "empty" ? say("Erased", "Effacé") : say("Deleted", "Supprimé"), failed.length ? say(`Could not do: ${failed.join(", ")}.`, `Pas pu : ${failed.join(", ")}.`) : [names, after, stays].filter(Boolean).join(". "));
}

async function answerRemoval(yes: boolean) {
  if (!removal || !removalTicket || busy || closed) return;
  busy = true;
  const pressed = yes ? keepBtn : refuseBtn;
  const label = pressed.textContent;
  pressed.textContent = yes ? (removal.kind === "empty" ? say("Erasing…", "Effacement…") : say("Deleting…", "Suppression…")) : say("Keeping…", "Un instant…");
  card.inert = true;
  try {
    const res = await call("answer_deletion_card", { request_id: removal.request_id, ticket: removalTicket, answer: yes ? "yes" : "no" });
    const now = res.structuredContent as { state?: string; failed?: string[] } | undefined;
    if (res.isError || !now?.state) throw new Error(words(res));
    foldRemoval(now.state === "done", now.failed);
    app.updateModelContext({ content: [{ type: "text", text: words(res) }] }).catch(() => {});
  } catch (error) {
    console.warn(error);
    pressed.textContent = label;
    busy = false;
    if (!(await lookRemoval(true).catch(() => false))) aboutEl.textContent = say("That did not work. Try again.", "Cela n'a pas marché. Réessaie.");
  } finally {
    busy = false;
    card.inert = false;
  }
}

keepBtn.addEventListener("click", () => (removal ? answerRemoval(true) : answer("keep")));
refuseBtn.addEventListener("click", () => (removal ? answerRemoval(false) : answer("refuse")));
openEl.addEventListener("click", (event) => {
  event.preventDefault();
  if (link) app.openLink({ url: link });
});

// The host's theme and colours come with the first handshake, not only when they change.
app.connect().then(() => {
  const ctx = app.getHostContext();
  if (ctx) applyHost(ctx);
  // The result normally follows. A card opened again may not get it: take what the app kept.
  setTimeout(() => start(kept?.toolOutput), 400);
});
