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

// The page's HTML arrives with the tool input: show it at once, before the upload finishes.
app.ontoolinput = (params) => {
  const args = (params.arguments ?? {}) as { title?: string; html?: string };
  if (args.title) titleEl.textContent = args.title;
  if (args.html) preview.srcdoc = args.html;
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
