import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import { say, setLang } from "./lang.js";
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

/** The texts of page-card.html. */
const TEXTS: Parameters<typeof setLang>[1] = {
  title: ["Publishing…", "Publication…"],
  open: ["Open", "Ouvrir"],
  copy: ["Copy link", "Copier le lien"],
  keep: ["Publish", "Publier"],
  refuse: ["Refuse", "Refuser"],
  look: ["See in Dada Page", "Voir dans Dada Page"],
};

const applyHost = (ctx: McpUiHostContext) => {
  setLang(ctx, TEXTS);
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
};
app.onhostcontextchanged = applyHost;

/*
 * The page as the agent writes it (20 Dec 2026). The host sends the tool's arguments while the model
 * is still writing them: the preview shows the page growing, and, for a page that exists, the card
 * passes it on to Dada Page so people who have it open see it grow too.
 */
const STREAMER = `<!doctype html><html><head><meta charset="utf-8"><style id="dada-s"></style><style>
@keyframes dada-in{from{background:rgba(217,99,76,.18)}to{background:transparent}}
.dada-new{animation:dada-in 1.6s ease-out}
.dada-caret{display:inline-block;width:.5em;height:1em;margin-left:2px;vertical-align:-.12em;background:#d9634c;border-radius:2px;animation:dada-blink 1s steps(2) infinite}
@keyframes dada-blink{50%{opacity:0}}
@media (prefers-reduced-motion:reduce){.dada-new,.dada-caret{animation:none}}
</style></head><body><script>
(function(){var seen=0;
addEventListener("message",function(e){var d=e.data;if(!d||d.type!=="dada-draft"||typeof d.html!=="string")return;
var doc=new DOMParser().parseFromString(d.html,"text/html");var css="";doc.querySelectorAll("style").forEach(function(s){css+=s.textContent+"\\n";});
document.getElementById("dada-s").textContent=css;doc.querySelectorAll("script,style").forEach(function(n){n.remove();});
document.body.innerHTML=doc.body.innerHTML;
var all=document.body.querySelectorAll("h1,h2,h3,h4,p,li,td,th,figure,img,section,article,blockquote,pre");
for(var j=seen;j<all.length;j++)all[j].classList.add("dada-new");
if(all.length){var end=all[all.length-1];var c=document.createElement("span");c.className="dada-caret";end.appendChild(c);end.scrollIntoView({block:"end"});}
seen=all.length;});
parent.postMessage({type:"dada-draft-ready"},"*");})();
</script></body></html>`;

let streaming = false;
let streamerReady = false;
let pending: string | null = null;
let lastSent = 0;
let sending = false;
let sentPageId = "";

window.addEventListener("message", (event) => {
  if (event.source !== preview.contentWindow || (event.data as { type?: string })?.type !== "dada-draft-ready") return;
  streamerReady = true;
  if (pending !== null) showPartial(pending);
});

function showPartial(html: string): void {
  if (!streaming) {
    streaming = true;
    streamerReady = false;
    preview.srcdoc = STREAMER;
  }
  pending = html;
  if (!streamerReady) return;
  preview.contentWindow?.postMessage({ type: "dada-draft", html }, "*");
}

/** Passes the page on to Dada Page, at most about once a second, never two calls at a time. */
function passOn(pageId: string, html: string, done: boolean): void {
  if (!done && (sending || Date.now() - lastSent < 900)) return;
  sending = true;
  lastSent = Date.now();
  sentPageId = pageId;
  app
    .callServerTool({ name: "stream_draft", arguments: { page_id: pageId, html, done } })
    .catch(() => undefined)
    .finally(() => { sending = false; });
}

app.ontoolinputpartial = (params) => {
  const args = (params.arguments ?? {}) as { title?: string; html?: string; page_id?: string };
  if (args.title) titleEl.textContent = args.title;
  if (typeof args.html !== "string" || args.html.length < 20) return;
  metaEl.textContent = say("Writing…", "Écriture…");
  showPartial(args.html);
  if (args.page_id) passOn(args.page_id, args.html, false);
};

// The whole input: show the finished page (its scripts run now), before the upload finishes.
app.ontoolinput = (params) => {
  const args = (params.arguments ?? {}) as { title?: string; html?: string; page_id?: string };
  if (args.title) titleEl.textContent = args.title;
  if (args.html) {
    streaming = false;
    pending = null;
    preview.srcdoc = args.html;
    metaEl.textContent = "";
    if (args.page_id && sentPageId === args.page_id) passOn(args.page_id, args.html, true);
  }
};

app.ontoolresult = (result) => {
  if (result.isError) {
    titleEl.textContent = say("Not published", "Pas publié");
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
  if (r.status === "published") return showDone(`${say("Published", "Publié")} · version ${r.version_number}`);
  if (r.status === "refused") return showDone(say("Refused", "Refusé"));
  metaEl.textContent = `Version ${r.version_number} · ${r.access === "public_link" ? say("Anyone with the link", "Toute personne avec le lien") : say("Members only", "Membres seulement")}`;
};

/** A proposal: the draft, what it changes, and two buttons for the person. */
function showProposal(r: Proposed, meta: ChatMeta | null) {
  card.classList.add("proposal");
  eyebrowEl.textContent = r.kind === "deck" ? say("Change suggested · Deck", "Changement proposé · Deck") : say("Change suggested", "Changement proposé");
  metaEl.textContent = say("Not published yet. People who have the page open see the draft.", "Pas encore publié. Les personnes qui ont la page ouverte voient le brouillon.");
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
    statusEl.textContent = say("To confirm in Dada Page.", "À confirmer dans Dada Page.");
  }
}

function showDone(text: string) {
  eyebrowEl.textContent = "Dada Page";
  lookBtn.textContent = say("Open", "Ouvrir");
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
  statusEl.textContent = decision === "keep" ? say("Publishing…", "Publication…") : say("Refusing…", "Refus…");
  try {
    const res = await app.callServerTool({ name: "answer_proposal_card", arguments: { proposal_id: chat.proposal_id, ticket: chat.ticket, decision, ...(organisation ? { organisation } : {}) } });
    if (res.isError) throw new Error(res.content?.map((c: any) => c.text).join(" ") || say("Error", "Erreur"));
    const done = res.structuredContent as { status: string; version_number?: number; review_link?: string };
    if (done.review_link) {
      reviewLink = done.review_link;
      linkEl.textContent = reviewLink;
    }
    showDone(done.status === "published" ? `${say("Published", "Publié")} · version ${done.version_number}` : say("Refused. Nothing was published.", "Refusé. Rien n'a été publié."));
    metaEl.textContent = done.status === "published" ? say("New version behind the same link.", "Nouvelle version derrière le même lien.") : "";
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
    copyBtn.textContent = say("Copied", "Copié");
  } catch {
    // Some hosts block the clipboard in a sandbox: select the link so people can copy it by hand.
    const range = document.createRange();
    range.selectNodeContents(linkEl);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    copyBtn.textContent = say("Select and copy", "Sélectionner et copier");
  }
});

// The host's theme and colours come with the first handshake, not only when they change.
app.connect().then(() => {
  const ctx = app.getHostContext();
  if (ctx) applyHost(ctx);
});
