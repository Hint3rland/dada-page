import * as Y from "yjs";

/**
 * Sending a document to another organisation (see core/src/transfer.ts).
 *
 * The document travels whole, as its Yjs state: pages, fonts, comments and suggestions come with it.
 * Its links still point at the first organisation, so the new copy gets a list of "old → new"
 * strings (page ids, addresses) and every link, mention and attribute is rewritten in place.
 */

/** Replaces every key of `map` found in `s` by its value. Longest keys first, so an address wins over the id inside it. */
export function replaceAll(s: string, map: Map<string, string>): string {
  if (!s || map.size === 0) return s;
  let out = s;
  for (const [from, to] of [...map].sort((a, b) => b[0].length - a[0].length)) {
    if (from && out.includes(from)) out = out.split(from).join(to);
  }
  return out;
}

/**
 * After the ids were replaced: an address of the first organisation (`from`) that now names something which
 * travelled (one of its new ids is in it) moves to the new organisation (`to`). Same rule as core/src/transfer.ts.
 */
export function rehost(s: string, from: string, to: string, ids: Set<string>): string {
  if (!s || !from || from === to || ids.size === 0 || !s.includes(from)) return s;
  // A plain scan, no regular expression built from the address.
  let out = "";
  let at = 0;
  for (let i = s.indexOf(from); i !== -1; i = s.indexOf(from, at)) {
    let j = i + from.length;
    while (j < s.length && !/[\s"'<>()\\]/.test(s[j]!)) j++;
    const path = s.slice(i + from.length, j);
    out += s.slice(at, i);
    let moved = false;
    if (path.startsWith("/")) {
      let plain = path.replace(/&amp;/g, "&");
      try {
        plain = decodeURIComponent(plain);
      } catch {
        /* keep it */
      }
      moved = plain.split(/[^A-Za-z0-9_-]+/).some((t) => t.length >= 8 && ids.has(t));
    }
    out += (moved ? to : from) + path;
    at = j;
  }
  return out + s.slice(at);
}

/** The rewriting of one string: ids and addresses from the map, then the first organisation's host. */
export function linkRewriter(map: Map<string, string>, move?: { from: string; to: string; ids: string[] } | null): (s: string) => string {
  const ids = new Set(move?.ids ?? []);
  return (s: string) => {
    const out = replaceAll(s, map);
    return move ? rehost(out, move.from, move.to, ids) : out;
  };
}

/** Rewrites strings in attributes and marks of every page of the document. Returns how many values changed. */
export function rewriteDocLinks(doc: Y.Doc, map: Map<string, string> | ((s: string) => string)): number {
  if (map instanceof Map && map.size === 0) return 0;
  const rewrite = map instanceof Map ? (s: string) => replaceAll(s, map) : map;
  let changed = 0;
  const fix = (v: unknown): unknown => {
    if (typeof v === "string") {
      const next = rewrite(v);
      if (next !== v) changed++;
      return next;
    }
    if (Array.isArray(v)) return v.map(fix);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, fix(x)]));
    return v;
  };
  const walk = (node: Y.XmlElement | Y.XmlFragment | Y.XmlText) => {
    if (node instanceof Y.XmlText) {
      let index = 0;
      for (const op of node.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
        const len = typeof op.insert === "string" ? op.insert.length : 1;
        if (op.attributes) {
          const before = changed;
          const attrs = fix(op.attributes) as Record<string, unknown>;
          if (changed !== before) node.format(index, len, attrs);
        }
        index += len;
      }
      return;
    }
    if (node instanceof Y.XmlElement) {
      for (const [k, v] of Object.entries(node.getAttributes())) {
        const before = changed;
        const next = fix(v);
        if (changed !== before) node.setAttribute(k, next as never);
      }
    }
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlElement || child instanceof Y.XmlText || child instanceof Y.XmlFragment) walk(child);
    }
  };
  doc.transact(() => {
    for (const [name] of doc.share) {
      if (name === "document-store" || name.startsWith("page-")) walk(doc.getXmlFragment(name));
    }
  }, "transfer");
  return changed;
}

/** A new document from another one's state: links rewritten, and no longer tied to the old library folder. */
export function importedState(state: Uint8Array, map: Map<string, string> | ((s: string) => string)): { state: Uint8Array; changed: number } {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const changed = rewriteDocLinks(doc, map);
  const meta = doc.getMap("meta");
  doc.transact(() => {
    meta.delete("folder_id");
    meta.set("imported_at", new Date().toISOString());
  });
  return { state: Y.encodeStateAsUpdate(doc), changed };
}

export interface PackedMeta {
  /** The new document's id, chosen by the sender so other pages can link to it before it exists. */
  id?: string;
  title?: string;
  /** When the state could not be read: the text, as Markdown. */
  markdown?: string;
  replace?: Record<string, string>;
  /** Addresses of the first organisation that name something which travelled move to this one (see rehost). */
  rehost?: { from: string; to: string; ids: string[] };
}

/** One body for a document and its settings: 4 bytes (length of the JSON header), the header, the state. */
export function packDoc(meta: PackedMeta, state: Uint8Array): Buffer {
  const head = Buffer.from(JSON.stringify(meta), "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(head.length);
  return Buffer.concat([len, head, Buffer.from(state)]);
}

export function unpackDoc(body: Buffer): { meta: PackedMeta; state: Uint8Array } | null {
  if (body.length < 4) return null;
  const n = body.readUInt32BE(0);
  if (n > 4 * 1024 * 1024 || body.length < 4 + n) return null;
  try {
    const meta = JSON.parse(body.subarray(4, 4 + n).toString("utf8")) as PackedMeta;
    if (!meta || typeof meta !== "object") return null;
    return { meta, state: new Uint8Array(body.subarray(4 + n)) };
  } catch {
    return null;
  }
}
