import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import "./page-card.css";

/** A page or deck just published. */
interface Published {
  page_id: string;
  version_number?: number;
  name: string;
  access?: string;
  review_link: string;
}
/** A change to a published page or deck, waiting for a person. */
interface Proposed extends Published {
  proposal_id: string;
  status: string;
  summary?: string;
  kind?: "page" | "deck";
}
/** What only the card sees (the model does not): the ticket for the buttons, a deck's preview. */
interface ChatMeta {
  proposal_id: string;
  ticket: string;
  preview_html?: string;
}

const $ = (id: string) => document.getElementById(id)!;
const card = document.querySelector(".card") as HTMLElement;
const eyebrowEl = $("eyebrow");
const titleEl = $("title");
const metaEl = $("meta");
const summaryEl = $("summary");
const linkEl = $("link");
const openBtn = $("open") as HTMLButtonElement;
const copyBtn = $("copy") as HTMLButtonElement;
const preview = $("preview") as HTMLIFrameElement;
const decideEl = $("decide");
const keepBtn = $("keep") as HTMLButtonElement;
const refuseBtn = $("refuse") as HTMLButtonElement;
const lookBtn = $("look") as HTMLButtonElement;
const statusEl = $("status");

let reviewLink = "";
let chat: ChatMeta | null = null;
let title = "";

const app = new App({ name: "Dada Page page card", version: "0.1.0" });

const applyHost = (ctx: McpUiHostContext) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
};
app.onhostcontextchanged = applyHost;

// The page's HTML arrives with the tool input: show it at once, before the upload finishes.
app.ontoolinput = (params) => {
  const args = (params.arguments ?? {}) as { title?: string; html?: string };
  if (args.title) titleEl.textContent = args.title;
  if (args.html) preview.srcdoc = args.html;
};

app.ontoolresult = (result) => {
  if (result.isError) {
    titleEl.textContent = "Pas publié";
    metaEl.textContent = result.content?.map((c: any) => c.text).join(" ") ?? "";
    return;
  }
  const r = result.structuredContent as unknown as Proposed;
  reviewLink = r.review_link;
  title = r.name;
  titleEl.textContent = r.name;
  linkEl.textContent = reviewLink;
  openBtn.disabled = false;
  copyBtn.disabled = false;
  const meta = (result._meta?.["dada/chat"] ?? null) as ChatMeta | null;
  // Through the door to several organisations, the buttons must say which one.
  const org = result._meta?.["dada/organisation"];
  organisation = typeof org === "string" ? org : null;
  if (r.proposal_id && r.status === "open") return showProposal(r, meta);
  if (r.status === "published") return showDone(`Publié · version ${r.version_number}`);
  if (r.status === "refused") return showDone("Refusé");
  metaEl.textContent = `Version ${r.version_number} · ${r.access === "public_link" ? "Toute personne avec le lien" : "Membres seulement"}`;
};

/** A proposal: the draft, what it changes, and two buttons for the person. */
function showProposal(r: Proposed, meta: ChatMeta | null) {
  card.classList.add("proposal");
  eyebrowEl.textContent = r.kind === "deck" ? "Changement proposé · Deck" : "Changement proposé";
  metaEl.textContent = "Pas encore publié. Les personnes qui ont la page ouverte voient le brouillon.";
  if (r.summary) {
    summaryEl.textContent = r.summary;
    summaryEl.hidden = false;
  }
  if (meta?.preview_html) preview.srcdoc = meta.preview_html;
  decideEl.hidden = false;
  if (meta && meta.proposal_id === r.proposal_id) {
    chat = meta;
  } else {
    // No ticket (older server): only the link.
    keepBtn.hidden = true;
    refuseBtn.hidden = true;
    lookBtn.className = "";
    statusEl.textContent = "À confirmer dans Dada Page.";
  }
}

function showDone(text: string) {
  eyebrowEl.textContent = "Dada Page";
  lookBtn.textContent = "Ouvrir";
  decideEl.hidden = false;
  keepBtn.hidden = true;
  refuseBtn.hidden = true;
  statusEl.textContent = text;
  statusEl.className = "status done";
}

/** The organisation the door named, when the agent reaches several. */
let organisation: string | null = null;

async function answer(decision: "keep" | "refuse") {
  if (!chat) return;
  keepBtn.disabled = refuseBtn.disabled = true;
  statusEl.className = "status";
  statusEl.textContent = decision === "keep" ? "Publication…" : "Refus…";
  try {
    const res = await app.callServerTool({ name: "answer_proposal_card", arguments: { proposal_id: chat.proposal_id, ticket: chat.ticket, decision, ...(organisation ? { organisation } : {}) } });
    if (res.isError) throw new Error(res.content?.map((c: any) => c.text).join(" ") || "Erreur");
    const done = res.structuredContent as { status: string; version_number?: number; review_link?: string };
    if (done.review_link) {
      reviewLink = done.review_link;
      linkEl.textContent = reviewLink;
    }
    showDone(done.status === "published" ? `Publié · version ${done.version_number}` : "Refusé. Rien n'a été publié.");
    metaEl.textContent = done.status === "published" ? "Nouvelle version derrière le même lien." : "";
    chat = null;
    // The agent learns it at its next turn, without a new message from the person.
    const said = res.content?.map((c: any) => c.text).join(" ") ?? "";
    app.updateModelContext({ content: [{ type: "text", text: said || `"${title}": ${done.status}.` }] }).catch(() => {});
  } catch (error) {
    keepBtn.disabled = refuseBtn.disabled = false;
    statusEl.className = "status error";
    statusEl.textContent = error instanceof Error ? error.message : String(error);
  }
}

keepBtn.addEventListener("click", () => answer("keep"));
refuseBtn.addEventListener("click", () => answer("refuse"));
lookBtn.addEventListener("click", () => {
  if (reviewLink) app.openLink({ url: reviewLink });
});

openBtn.addEventListener("click", () => {
  if (reviewLink) app.openLink({ url: reviewLink });
});

copyBtn.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(reviewLink);
    copyBtn.textContent = "Copié";
  } catch {
    // Some hosts block the clipboard in a sandbox: select the link so people can copy it by hand.
    const range = document.createRange();
    range.selectNodeContents(linkEl);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    copyBtn.textContent = "Sélectionner et copier";
  }
});

// The host's theme and colours come with the first handshake, not only when they change.
app.connect().then(() => {
  const ctx = app.getHostContext();
  if (ctx) applyHost(ctx);
});
