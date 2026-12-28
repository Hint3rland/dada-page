import fs from "node:fs/promises";
import path from "node:path";
import * as Y from "yjs";
import { updateYFragment, yXmlFragmentToProseMirrorRootNode } from "y-prosemirror";
import type { Block } from "@blocknote/core";
import { fragmentName, getTitle, listPages, pmSchema, serverEditor, setTitle, type PageInfo } from "./doc-ops.js";
import { isValidId } from "./store.js";

/**
 * Versions of a document, like Google Docs' history.
 *
 * While people (or agents) write, their changes are grouped: one version at most every
 * 10 minutes, and one shortly after everyone has left. Each version keeps the whole
 * document (a Yjs state file) and the names of the people and agents who wrote in it.
 * Restoring an old version copies its text back into the live document: that makes a
 * new version, so nothing is ever lost.
 */
export interface VersionInfo {
  id: string;
  at: string;
  title: string;
  /** Who wrote since the version before. */
  authors: { name: string; agent: boolean }[];
  /** "start" for the first one kept, "restore" after a restore, "edit" otherwise. */
  reason: "start" | "edit" | "restore" | "before-restore";
  /** For a restore: the version it brought back. */
  restored?: string;
}

const GROUP_MS = Number(process.env.WRITE_HISTORY_GROUP_MS ?? 10 * 60_000);
const QUIET_MS = Number(process.env.WRITE_HISTORY_QUIET_MS ?? 30_000);
const KEEP = 500;

interface Pending {
  authors: Map<string, boolean>;
  first: number;
  timer?: NodeJS.Timeout;
}

export class History {
  private pending = new Map<string, Pending>();
  private writing = new Map<string, Promise<unknown>>();

  constructor(
    private readonly dir: string,
    /** Gives the live document (or its saved state) when a version is due. */
    private readonly current: (docId: string) => Promise<Y.Doc | null>,
  ) {}

  private folder(docId: string): string {
    if (!isValidId(docId)) throw new Error(`Invalid document id: ${docId}`);
    return path.join(this.dir, "history", docId);
  }

  async list(docId: string): Promise<VersionInfo[]> {
    try {
      return JSON.parse(await fs.readFile(path.join(this.folder(docId), "index.json"), "utf8"));
    } catch {
      return [];
    }
  }

  /** Forgets every version of a document that is erased. */
  async remove(docId: string): Promise<void> {
    clearTimeout(this.pending.get(docId)?.timer);
    this.pending.delete(docId);
    await this.writing.get(docId)?.catch(() => undefined);
    await fs.rm(this.folder(docId), { recursive: true, force: true });
  }

  async load(docId: string, versionId: string): Promise<Y.Doc | null> {
    if (!/^v[0-9]{13}[a-z0-9]{0,4}$/.test(versionId)) return null;
    try {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, new Uint8Array(await fs.readFile(path.join(this.folder(docId), `${versionId}.ydoc`))));
      return doc;
    } catch {
      return null;
    }
  }

  /** Keeps a first version of a document that has none yet (documents made before history existed). */
  async ensureStart(docId: string, doc: Y.Doc): Promise<void> {
    if ((await this.list(docId)).length) return;
    // A brand-new empty document has nothing worth keeping yet.
    if (listPages(doc).every((p) => doc.getXmlFragment(fragmentName(p.id)).length === 0)) return;
    await this.save(docId, doc, { reason: "start", authors: [] });
  }

  /** Someone changed the document: a version will follow. */
  noteChange(docId: string, name: string | undefined, agent: boolean): void {
    let p = this.pending.get(docId);
    if (!p) {
      p = { authors: new Map(), first: Date.now() };
      this.pending.set(docId, p);
      this.schedule(docId, GROUP_MS);
    }
    if (name) p.authors.set(name, agent || p.authors.get(name) === true);
  }

  /** An agent is about to edit: if people wrote since the last version, keep their text now. */
  async beforeAgentEdit(docId: string): Promise<void> {
    const p = this.pending.get(docId);
    if (p && [...p.authors.values()].some((agent) => !agent)) await this.flush(docId);
  }

  /** Everyone left: write the version soon instead of waiting for the 10 minutes. */
  noteQuiet(docId: string): void {
    if (this.pending.has(docId)) this.schedule(docId, QUIET_MS);
  }

  private schedule(docId: string, ms: number): void {
    const p = this.pending.get(docId)!;
    const due = Math.min(p.first + GROUP_MS, Date.now() + ms);
    clearTimeout(p.timer);
    p.timer = setTimeout(() => void this.flush(docId).catch((e) => console.error("History:", e)), Math.max(0, due - Date.now()));
    p.timer.unref?.();
  }

  /** Writes the pending version now, if there is one. */
  async flush(docId: string): Promise<VersionInfo | null> {
    const p = this.pending.get(docId);
    if (!p) return null;
    this.pending.delete(docId);
    clearTimeout(p.timer);
    const doc = await this.current(docId);
    if (!doc) return null;
    const authors = [...p.authors].map(([name, agent]) => ({ name, agent }));
    return this.save(docId, doc, { reason: "edit", authors });
  }

  async flushAll(): Promise<void> {
    await Promise.all([...this.pending.keys()].map((id) => this.flush(id).catch(() => null)));
  }

  private async save(docId: string, doc: Y.Doc, info: Pick<VersionInfo, "reason" | "authors" | "restored">): Promise<VersionInfo> {
    const run = async () => {
      const folder = this.folder(docId);
      await fs.mkdir(folder, { recursive: true });
      const list = await this.list(docId);
      let id = `v${Date.now()}`;
      while (list.some((v) => v.id === id)) id += "a";
      const version: VersionInfo = { id, at: new Date().toISOString(), title: getTitle(doc), ...info };
      await fs.writeFile(path.join(folder, `${id}.ydoc`), Y.encodeStateAsUpdate(doc));
      list.push(version);
      // Keep the first version and the most recent ones.
      while (list.length > KEEP) {
        const [gone] = list.splice(1, 1);
        await fs.rm(path.join(folder, `${gone.id}.ydoc`), { force: true });
      }
      const tmp = path.join(folder, "index.json.tmp");
      await fs.writeFile(tmp, JSON.stringify(list, null, 1));
      await fs.rename(tmp, path.join(folder, "index.json"));
      return version;
    };
    const before = this.writing.get(docId) ?? Promise.resolve();
    const next = before.then(run, run);
    this.writing.set(docId, next);
    return next;
  }

  /** An old version, ready to show: its pages as HTML. */
  async preview(docId: string, versionId: string): Promise<{ title: string; pages: (PageInfo & { html: string })[] } | null> {
    const doc = await this.load(docId, versionId);
    if (!doc) return null;
    const editor = serverEditor();
    const pages = [];
    for (const page of listPages(doc)) {
      const blocks = editor.yDocToBlocks(doc, fragmentName(page.id)) as Block[];
      pages.push({ ...page, html: blocks.length ? await editor.blocksToFullHTML(blocks as never) : "" });
    }
    return { title: getTitle(doc), pages };
  }

  /**
   * Brings an old version back into the live document. The current text is kept as a
   * version first, then the restore itself becomes a version.
   */
  async restore(docId: string, versionId: string, live: Y.Doc, who: string): Promise<VersionInfo | null> {
    const old = await this.load(docId, versionId);
    if (!old) return null;
    await this.flush(docId);
    await this.save(docId, live, { reason: "before-restore", authors: [] });
    const schema = pmSchema();
    const oldPages = listPages(old);
    live.transact(() => {
      for (const page of listPages(live)) {
        if (!oldPages.some((p) => p.id === page.id)) {
          const f = live.getXmlFragment(fragmentName(page.id));
          f.delete(0, f.length);
        }
      }
      for (const page of oldPages) {
        const node = yXmlFragmentToProseMirrorRootNode(old.getXmlFragment(fragmentName(page.id)), schema);
        updateYFragment(live, live.getXmlFragment(fragmentName(page.id)), node, { mapping: new Map(), isOMark: new Map() } as never);
      }
      const arr = live.getArray<PageInfo>("pages");
      arr.delete(0, arr.length);
      arr.insert(0, oldPages);
      setTitle(live, getTitle(old));
    }, "restore");
    this.pending.delete(docId);
    return this.save(docId, live, { reason: "restore", authors: [{ name: who, agent: false }], restored: versionId });
  }
}
