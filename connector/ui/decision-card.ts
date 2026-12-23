import { App, applyDocumentTheme, applyHostFonts, applyHostStyleVariables, type McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import "./decision-card.css";

/**
 * One question, two answers. The page is drawn above only when there is something to see.
 * Several changes: one line each, ticked. Unticking one leaves it waiting, for a word in the chat.
 * The detail of a change is one quiet link away, never a step to go through.
 * Once answered, one line stays. It is the only card of the connector.
 */
interface Asked {
  question: string;
  changes: { proposal_id: string; name: string; summary?: string; review_link: string }[];
  look_at?: string;
}
/** What only the card sees (the model does not). */
interface CardMeta {
  tickets: { proposal_id: string; ticket: string }[];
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

let tickets: CardMeta["tickets"] = [];
let changes: Asked["changes"] = [];
/** The changes the person unticked: they keep waiting. */
const aside = new Set<string>();
let about = "";
let link = "";
let busy = false;
/** The organisation the door named, when the agent reaches several: the buttons must say which one. */
let organisation: string | null = null;

const app = new App({ name: "Dada Page decision card", version: "0.1.0" });

const applyHost = (ctx: McpUiHostContext) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
};
app.onhostcontextchanged = applyHost;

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

app.ontoolresult = (result) => {
  const asked = (result.structuredContent ?? {}) as unknown as Partial<Asked>;
  const meta = (result._meta?.["dada/decision"] ?? null) as CardMeta | null;
  // Nothing to ask: the agent has the reason and says it. No card for the person.
  if (result.isError || !asked.question || !meta?.tickets?.length) return;
  changes = asked.changes ?? [];
  const org = result._meta?.["dada/organisation"];
  organisation = typeof org === "string" ? org : null;
  tickets = meta.tickets;
  questionEl.textContent = asked.question;
  const several = changes.length > 1;
  about = several ? changes.map((c) => c.name).join(", ") : (changes[0]?.name ?? "");
  aboutEl.textContent = several ? "" : about;
  card.classList.toggle("several", several);
  if (several) drawList();
  else setLink(changes[0]?.review_link, "Voir le détail");
  refuseBtn.textContent = several ? "Tout refuser" : "Refuser";
  drawChoice();
  if (meta.preview_html) {
    frame.srcdoc = meta.preview_html;
    preview.hidden = false;
    if (!several) openEl.textContent = "Voir en grand";
  }
  buttons.hidden = false;
  card.hidden = false;
  fit();
};

const SHOWN = 6;
/** One line per change: a tick, its name, what changes, and its detail for who wants it. */
function drawList(all = changes.length <= SHOWN) {
  listEl.replaceChildren(
    ...(all ? changes : changes.slice(0, SHOWN - 1)).map((c) => {
      const row = document.createElement("li");
      const label = document.createElement("label");
      const tick = Object.assign(document.createElement("input"), { type: "checkbox", checked: !aside.has(c.proposal_id) });
      const text = Object.assign(document.createElement("span"), { className: "text" });
      text.append(Object.assign(document.createElement("span"), { textContent: c.name }), Object.assign(document.createElement("span"), { className: "what", textContent: c.summary ?? "" }));
      label.append(tick, text);
      const detail = Object.assign(document.createElement("a"), { href: c.review_link, textContent: "Détail" });
      detail.setAttribute("aria-label", `Détail : ${c.name}`);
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
  if (!all) {
    const row = Object.assign(document.createElement("li"), { className: "more" });
    const more = Object.assign(document.createElement("button"), { className: "more", textContent: `Voir les ${changes.length} changements` });
    more.addEventListener("click", () => drawList(true));
    row.append(more);
    listEl.append(row);
  }
  listEl.hidden = false;
}

const waiting = (names: string[]) => `${names.join(", ")} ${names.length > 1 ? "restent" : "reste"} en attente. Dis dans le chat ce qu'il faut changer.`;

/** The buttons always say what a press will do. */
function drawChoice() {
  const total = changes.length;
  if (total < 2) return;
  const kept = total - aside.size;
  keepBtn.textContent = kept === total ? "Tout publier" : kept ? `Publier ${kept} sur ${total}` : "Publier";
  keepBtn.disabled = kept === 0;
  // Part of them ticked: "refuse all" would no longer be what is on screen.
  refuseBtn.hidden = kept > 0 && kept < total;
  hintEl.textContent =
    kept === total ? "Décoche ce qui n'est pas prêt, ou réponds dans le chat." : kept ? waiting(changes.filter((c) => aside.has(c.proposal_id)).map((c) => c.name)) : "Dis dans le chat ce qu'il faut changer.";
  hintEl.hidden = false;
}

/** Answered: the preview, the list and the buttons go, one line stays. */
function fold(title: string, line: string) {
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
  if (!tickets.length || busy) return;
  busy = true;
  const pressed = decision === "keep" ? keepBtn : refuseBtn;
  pressed.setAttribute("aria-busy", "true");
  try {
    // Refusing is for all of them; publishing, for the ones still ticked.
    const left = decision === "keep" ? changes.filter((c) => aside.has(c.proposal_id)) : [];
    const proposals = tickets.filter((t) => !left.some((c) => c.proposal_id === t.proposal_id));
    const res = await app.callServerTool({
      name: "answer_proposal_card",
      arguments: { proposals, decision, ...(left.length ? { left_waiting: left.map((c) => c.proposal_id) } : {}), ...(organisation ? { organisation } : {}) },
    });
    const results = ((res.structuredContent as { results?: Result[] } | undefined)?.results ?? []) as Result[];
    const done = results.filter((r) => r.status !== "failed");
    if (!done.length) throw new Error(results.map((r) => r.error).join(" ") || words(res));
    const one = changes.length === 1 ? results[0]! : null;
    const failed = results.filter((r) => r.status === "failed").map((r) => changes.find((c) => c.proposal_id === r.proposal_id)?.name ?? "");
    const said = decision === "keep" ? (one ? `Publié, version ${one.version_number}` : "Publié") : "Refusé, rien n'a changé";
    const after = [left.length ? waiting(left.map((c) => c.name)) : "", failed.length ? `Pas pu : ${failed.join(", ")}. L'agent te dira pourquoi.` : ""].filter(Boolean).join(" ");
    fold(done.length < changes.length ? `${said} : ${done.length} sur ${changes.length}` : said, after || (decision === "refuse" ? `${about}. Dis dans le chat ce qu'il faut changer.` : about));
    if (one && decision === "keep") setLink(one.review_link, "Ouvrir");
    // The agent learns it at its next turn, without a new message from the person.
    app.updateModelContext({ content: [{ type: "text", text: words(res) }] }).catch(() => {});
  } catch (error) {
    console.warn(error);
    // A newer draft, or already decided: these buttons cannot work any more. A word in the chat always can.
    const old = /no longer valid|already/i.test(error instanceof Error ? error.message : "");
    if (old) fold(questionEl.textContent ?? "", "Cette question n'est plus à jour. Le changement se décide dans le chat.");
    else aboutEl.textContent = "Cela n'a pas marché. Un « oui » dans le chat fait la même chose.";
  } finally {
    busy = false;
    pressed.removeAttribute("aria-busy");
  }
}

keepBtn.addEventListener("click", () => answer("keep"));
refuseBtn.addEventListener("click", () => answer("refuse"));
openEl.addEventListener("click", (event) => {
  event.preventDefault();
  if (link) app.openLink({ url: link });
});

// The host's theme and colours come with the first handshake, not only when they change.
app.connect().then(() => {
  const ctx = app.getHostContext();
  if (ctx) applyHost(ctx);
});
