import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import "./page-card.css";

interface Published {
  page_id: string;
  version_number: number;
  name: string;
  access: string;
  review_link: string;
}

const titleEl = document.getElementById("title")!;
const metaEl = document.getElementById("meta")!;
const linkEl = document.getElementById("link")!;
const openBtn = document.getElementById("open") as HTMLButtonElement;
const copyBtn = document.getElementById("copy") as HTMLButtonElement;
const preview = document.getElementById("preview") as HTMLIFrameElement;

let reviewLink = "";

const app = new App({ name: "Dada Page page card", version: "0.0.1" });

app.onhostcontextchanged = (ctx: McpUiHostContext) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
};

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
  metaEl.textContent = "Writing…";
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
    titleEl.textContent = "Not published";
    metaEl.textContent = result.content?.map((c: any) => c.text).join(" ") ?? "";
    return;
  }
  const r = result.structuredContent as unknown as Published;
  reviewLink = r.review_link;
  titleEl.textContent = r.name;
  metaEl.textContent = `Version ${r.version_number} · ${
    r.access === "public_link" ? "Anyone with the link" : "Members only"
  }`;
  linkEl.textContent = reviewLink;
  openBtn.disabled = false;
  copyBtn.disabled = false;
};

openBtn.addEventListener("click", () => {
  if (reviewLink) app.openLink({ url: reviewLink });
});

copyBtn.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(reviewLink);
    copyBtn.textContent = "Copied";
  } catch {
    // Some hosts block the clipboard in a sandbox: select the link so people can copy it by hand.
    const range = document.createRange();
    range.selectNodeContents(linkEl);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    copyBtn.textContent = "Select and copy";
  }
});

app.connect();
