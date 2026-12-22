import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as Y from "yjs";
import { rewriteDocLinks } from "./transfer.js";

/**
 * A whole Dada Page that changes address: links in every document and every kept version.
 * Run by deploy/selfhost/restore.sh, nothing else running (see core/src/move-rebase.ts):
 *   tsx server/rebase.ts <old domain> <old content domain> <new domain> <new content domain>
 */
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The same rule as core's `linkRewriter`: whole host names only, page addresses keep their own name. */
export function linkRewriter(from: { domain: string; content: string }, to: { domain: string; content: string }): (s: string) => string {
  const end = "(?![A-Za-z0-9-]|\\.[A-Za-z0-9])";
  const app = new RegExp(`https?://${escapeRe(from.domain)}${end}`, "gi");
  const page = new RegExp(`https?://([0-9a-f]{32,64})\\.${escapeRe(from.content)}${end}`, "gi");
  return (s) => s.replace(page, (_m, token: string) => `https://${token}.${to.content}`).replace(app, () => `https://${to.domain}`);
}

function* docs(dir: string): Generator<string> {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* docs(p);
    else if (e.isFile() && e.name.endsWith(".ydoc")) yield p;
  }
}

/** Returns how many documents and versions changed, and those that could not be read (left as they were). */
export function rebaseDocs(dir: string, rewrite: (s: string) => string): { changed: number; unread: string[] } {
  const out = { changed: 0, unread: [] as string[] };
  for (const file of docs(dir)) {
    try {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, new Uint8Array(fs.readFileSync(file)));
      if (rewriteDocLinks(doc, rewrite) === 0) continue;
      fs.writeFileSync(`${file}.tmp`, Y.encodeStateAsUpdate(doc));
      fs.renameSync(`${file}.tmp`, file);
      out.changed++;
    } catch {
      out.unread.push(path.relative(dir, file));
    }
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [d1, c1, d2, c2] = process.argv.slice(2) as [string, string, string, string];
  const r = rebaseDocs(process.env.DATA_DIR ?? "/data", linkRewriter({ domain: d1, content: c1 }, { domain: d2, content: c2 }));
  console.log(`Documents changed: ${r.changed}.${r.unread.length ? ` Not readable, left as they were: ${r.unread.length}.` : ""}`);
}
