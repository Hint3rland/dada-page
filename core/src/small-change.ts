/**
 * Is this change small enough to go out without a question?
 *
 * A project may let agents publish the small changes their person asks for (see ProjectRules.agents):
 * a word, a price, a date, an image, one line, in one to three places. The rule is about what a person
 * would call "a small change", so it looks at the work itself and never at what the agent says about it.
 * Anything else is asked, and the reason is shown with the question.
 *
 * Every version stays in the history, so a wrong "yes" here costs one word: "annule".
 */

/** Why a change is asked instead of published at once. The words are shown to the person. */
export const WHY_ASK = {
  whole: "presque tout change",
  places: "plusieurs endroits changent",
  removed: "une partie disparaît",
  text: "beaucoup de texte change",
  look: "la mise en page change",
  code: "le code de la page change",
  theme: "le thème change",
  slide_removed: "une slide disparaît",
  slide_added: "une slide s'ajoute",
  slide_order: "l'ordre des slides change",
  public: "le lien est public",
  guests: "un client ou un invité y a accès",
  moved: "quelqu'un l'a changé entre-temps",
  waiting: "un autre changement attend déjà",
  everything: "ici, tout passe par une confirmation",
} as const;
export type WhyAsk = keyof typeof WHY_ASK;

/** At most this many places, and this much text in each. */
const PLACES = 3;
const TEXT = 300;
/** Text taken away with nothing in its place: about two lines. */
const GONE = 200;

/** Null when the change is small; otherwise the first reason to ask. */
export function whyNotSmall(kind: string, before: string, after: string): WhyAsk | null {
  if (before === after) return null;
  const r = kind === "deck" ? deckChange(before, after) : kind === "page" ? pageChange(before, after) : { places: 0, why: "whole" as const };
  return r.why ?? (r.places > PLACES ? "places" : null);
}

interface Measured {
  places: number;
  why: WhyAsk | null;
}

// ---------- pages ----------

type Kind = "text" | "tag" | "string" | "number" | "code";
interface Token {
  k: Kind;
  v: string;
}

const WORDS = /\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu;

/** The page cut in words, tags, and the pieces of its scripts. Reads forward only: a big page stays fast. */
function pageTokens(html: string): Token[] {
  const out: Token[] = [];
  const n = html.length;
  let i = 0;
  while (i < n) {
    if (html[i] !== "<") {
      const next = html.indexOf("<", i);
      const end = next < 0 ? n : next;
      for (const w of html.slice(i, end).match(WORDS) ?? []) out.push({ k: "text", v: w });
      i = end;
      continue;
    }
    if (html.startsWith("<!--", i)) {
      const close = html.indexOf("-->", i + 4);
      const end = close < 0 ? n : close + 3;
      out.push({ k: "code", v: html.slice(i, end) });
      i = end;
      continue;
    }
    if (!/[a-z/!]/i.test(html[i + 1] ?? "")) {
      out.push({ k: "text", v: "<" });
      i++;
      continue;
    }
    // The end of the tag, past any ">" inside a quoted attribute.
    let end = i + 1;
    let quote = "";
    while (end < n) {
      const c = html[end]!;
      if (quote) quote = c === quote ? "" : quote;
      else if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
      end++;
    }
    const tag = html.slice(i, end + 1);
    out.push({ k: "tag", v: tag });
    i = end + 1;
    const name = tagName(tag);
    if ((name === "script" || name === "style") && !tag.startsWith("</")) {
      const close = name === "script" ? /<\/script/gi : /<\/style/gi;
      close.lastIndex = i;
      const stop = close.exec(html)?.index ?? n;
      if (name === "script") out.push(...scriptTokens(html.slice(i, stop)));
      else if (stop > i) out.push({ k: "code", v: html.slice(i, stop) });
      i = stop;
    }
  }
  return out;
}

/** A script cut so that a changed word or number inside its data can be told from changed code. */
function scriptTokens(js: string): Token[] {
  const out: Token[] = [];
  const n = js.length;
  const until = (re: RegExp, from: number) => {
    re.lastIndex = from;
    const m = re.exec(js);
    return m ? m.index + m[0].length : n;
  };
  let i = 0;
  while (i < n) {
    const c = js[i]!;
    let end = i + 1;
    let k: Kind = "code";
    if (c === "/" && js[i + 1] === "/") end = until(/\n/g, i);
    else if (c === "/" && js[i + 1] === "*") end = until(/\*\//g, i + 2);
    else if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < n && js[j] !== c && (c === "`" || js[j] !== "\n")) j += js[j] === "\\" ? 2 : 1;
      if (js[j] === c) {
        end = j + 1;
        // A template that computes something is code; a plain one is text.
        k = c === "`" && js.slice(i, end).includes("${") ? "code" : "string";
      }
    } else if (/\d/.test(c)) {
      while (end < n && /[\d._]/.test(js[end]!)) end++;
      k = "number";
    } else if (/[\p{L}_$]/u.test(c)) {
      while (end < n && /[\p{L}\p{N}_$]/u.test(js[end]!)) end++;
    } else if (/\s/.test(c)) {
      while (end < n && /\s/.test(js[end]!)) end++;
    }
    out.push({ k, v: js.slice(i, end) });
    i = end;
  }
  return out;
}

const tagName = (tag: string) => /^<\/?([a-z][\w:-]*)/i.exec(tag)?.[1]?.toLowerCase() ?? "";

function attributes(tag: string): Map<string, string> {
  const out = new Map<string, string>();
  const inner = tag.replace(/^<\/?[a-z][\w:-]*/i, "").replace(/\/?>$/, "");
  for (const m of inner.matchAll(/([^\s=/"'>]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g)) out.set(m[1]!.toLowerCase(), (m[2] ?? "").replace(/^["']|["']$/g, ""));
  return out;
}

/** What a person means by "change the image" or "change the link". Everything else about a tag is its look or its code. */
const PICTURE = new Set(["img", "source", "video", "audio"]);
const WORDS_IN_TAG = new Set(["alt", "title", "aria-label", "placeholder", "datetime", "value"]);
const SIZE = new Set(["width", "height"]);
const isCode = (attr: string) => attr.startsWith("on") || attr === "srcdoc" || attr === "action" || attr === "formaction";
/** An address that opens something, never one that runs something. */
const safeUrl = (url: string) => !/^[a-z][\w+.-]*:/i.test(url.trim()) || /^(https?:|mailto:|tel:|data:(image|video|audio)\/)/i.test(url.trim());

function tagChange(was: string, now: string): WhyAsk | null {
  const name = tagName(was);
  if (name !== tagName(now) || was.startsWith("</") !== now.startsWith("</")) return "look";
  const a = attributes(was);
  const b = attributes(now);
  for (const attr of new Set([...a.keys(), ...b.keys()])) {
    if (a.get(attr) === b.get(attr) && a.has(attr) === b.has(attr)) continue;
    const value = b.get(attr) ?? "";
    if (isCode(attr) || name === "script" || name === "meta" || name === "link" || name === "iframe") return "code";
    if (WORDS_IN_TAG.has(attr)) continue;
    if (PICTURE.has(name) && (SIZE.has(attr) || (["src", "srcset", "poster"].includes(attr) && safeUrl(value)))) continue;
    if (name === "a" && attr === "href" && safeUrl(value)) continue;
    return attr === "src" || attr === "href" ? "code" : "look";
  }
  return null;
}

/** The tags one line is made of. A line can come or go; a block of the page cannot. */
const LINE = new Set("p li br b strong em i u s span a small mark time sup sub div tr td th dt dd h1 h2 h3 h4 h5 h6".split(" "));

function pageChange(before: string, after: string): Measured {
  const a = pageTokens(before);
  const b = pageTokens(after);
  const spots = differences(a.map(keyOf), b.map(keyOf));
  if (!spots) return { places: 0, why: "whole" };
  const known = new Set(a.filter((t) => t.k === "tag").map((t) => t.v));
  let places = 0;
  let why: WhyAsk | null = null;
  for (let s = 0; s < spots.length; ) {
    // Several words changed in one run of text make one place.
    let e = s + 1;
    while (e < spots.length && a.slice(spots[e - 1]!.a[1], spots[e]!.a[0]).every((t) => t.k === "text")) e++;
    const was: Token[] = [];
    const now: Token[] = [];
    for (const spot of spots.slice(s, e)) {
      was.push(...a.slice(...spot.a));
      now.push(...b.slice(...spot.b));
    }
    s = e;
    // Spaces between two tags do not show.
    if ([...was, ...now].every((t) => t.k === "text" && !t.v.trim())) continue;
    places++;
    why ??= placeChange(was, now, known);
  }
  return { places, why };
}
const keyOf = (t: Token) => `${t.k}:${t.v}`;

function placeChange(was: Token[], now: Token[], known: Set<string>): WhyAsk | null {
  const all = [...was, ...now];
  if (all.some((t) => t.k === "code")) return "code";
  const data = all.some((t) => t.k === "string" || t.k === "number");
  if (data) {
    // Inside a script: one value for another, in the same place, and only words in it.
    if (was.length !== 1 || now.length !== 1 || was[0]!.k !== now[0]!.k) return "code";
    const [gone, added] = trimSame(was[0]!.v, now[0]!.v);
    if (/[<>`\\]|\$\{/.test(gone + added) || !safeUrl(now[0]!.v.slice(1))) return "code";
    return textChange(gone.length, added.length);
  }
  const tagsWas = was.filter((t) => t.k === "tag").map((t) => t.v);
  const tagsNow = now.filter((t) => t.k === "tag").map((t) => t.v);
  const text = (list: Token[]) => list.filter((t) => t.k === "text").reduce((n, t) => n + t.v.length, 0);
  const size = textChange(text(was), text(now));
  if (tagsWas.length && tagsWas.length === tagsNow.length) {
    for (let i = 0; i < tagsWas.length; i++) {
      const why = tagsWas[i] === tagsNow[i] ? null : tagChange(tagsWas[i]!, tagsNow[i]!);
      if (why) return why;
    }
    return size;
  }
  if (tagsWas.length || tagsNow.length) {
    if (tagsWas.some((t) => !LINE.has(tagName(t))) || tagsWas.length > 16) return "removed";
    // A box with no words in it is filled by the page's code: taking it away removes more than it seems.
    if (tagsWas.length > tagsNow.length && !text(was) && tagsWas.some((t) => tagName(t) === "div")) return "removed";
    if (tagsNow.length > 16) return "look";
    // A new line is made like the ones already there.
    for (const t of tagsNow) if (!known.has(t) && !(LINE.has(tagName(t)) && (attributes(t).size === 0 || (tagName(t) === "a" && !tagChange("<a>", t))))) return "look";
  }
  return size;
}

function textChange(gone: number, added: number): WhyAsk | null {
  if (gone > GONE && added < gone / 2) return "removed";
  return gone > TEXT || added > TEXT ? "text" : null;
}

/** What differs between two strings, without their common start and end. */
function trimSame(a: string, b: string): [string, string] {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  return [a.slice(s, a.length - e), b.slice(s, b.length - e)];
}

interface Spot {
  a: [number, number];
  b: [number, number];
}

/**
 * The few places where two long lists differ (Myers' algorithm), or null when they differ too much.
 * Its cost follows the size of the change, not the size of the page.
 */
function differences(a: string[], b: string[], max = 600): Spot[] | null {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const n = a.length - e - s;
  const m = b.length - e - s;
  if (Math.abs(n - m) > max) return null;
  const reach: Int32Array[] = [];
  let v: Int32Array = new Int32Array(2 * max + 3);
  const mid = max + 1;
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    reach.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[mid + k - 1]! < v[mid + k + 1]!) ? v[mid + k + 1]! : v[mid + k - 1]! + 1;
      while (x < n && x - k < m && a[s + x] === b[s + x - k]) x++;
      v[mid + k] = x;
      if (x >= n && x - k >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return null;
  // Walk back from the end, noting each token taken out or put in.
  const out: Spot[] = [];
  const note = (x: number, y: number, x2: number, y2: number) => {
    const last = out[0];
    if (last && last.a[0] === x2 && last.b[0] === y2) (last.a[0] = x), (last.b[0] = y);
    else out.unshift({ a: [x, x2], b: [y, y2] });
  };
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    v = reach[d]!;
    const k = x - y;
    const down = k === -d || (k !== d && v[mid + k - 1]! < v[mid + k + 1]!);
    const px = down ? v[mid + k + 1]! : v[mid + k - 1]!;
    const py = px - (down ? k + 1 : k - 1);
    note(s + px, s + py, s + (down ? px : px + 1), s + (down ? py + 1 : py));
    x = px;
    y = py;
  }
  return out;
}

// ---------- decks ----------

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
interface DeckJson {
  slides?: ({ id?: string; layout?: string } & { [key: string]: Json })[];
  [key: string]: unknown;
}

function deckChange(before: string, after: string): Measured {
  const read = (s: string): DeckJson | null => {
    try {
      const v = JSON.parse(s) as unknown;
      return v && typeof v === "object" && !Array.isArray(v) ? (v as DeckJson) : null;
    } catch {
      return null;
    }
  };
  const a = read(before);
  const b = read(after);
  if (!a || !b) return { places: 0, why: "whole" };
  const same = (x: unknown, y: unknown) => JSON.stringify(x ?? null) === JSON.stringify(y ?? null);
  if (!same(a.theme, b.theme) || !same(a.theme_data, b.theme_data)) return { places: 0, why: "theme" };
  const was = a.slides ?? [];
  const now = b.slides ?? [];
  const ids = (list: typeof was) => list.map((s) => String(s.id ?? ""));
  if (ids(was).some((id) => !ids(now).includes(id))) return { places: 0, why: "slide_removed" };
  if (ids(now).some((id) => !ids(was).includes(id))) return { places: 0, why: "slide_added" };
  if (ids(was).join("\n") !== ids(now).join("\n")) return { places: 0, why: "slide_order" };
  const total: Measured = { places: 0, why: null };
  const add = (r: Measured) => {
    total.places += r.places;
    total.why ??= r.why;
  };
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (key === "slides" || key === "theme" || key === "theme_data") continue;
    add(valueChange((a[key] ?? null) as Json, (b[key] ?? null) as Json, key));
  }
  was.forEach((s, i) => {
    if (!same(s.layout, now[i]!.layout)) add({ places: 1, why: "look" });
    else add(valueChange(s, now[i]!, ""));
  });
  return total;
}

/** Fields that decide how a slide looks, not what it says. */
const LOOK = new Set(["layout", "image_side"]);

function valueChange(was: Json, now: Json, key: string): Measured {
  if (JSON.stringify(was) === JSON.stringify(now)) return { places: 0, why: null };
  if (LOOK.has(key)) return { places: 1, why: "look" };
  const text = (v: Json) => (typeof v === "string" || typeof v === "number" ? String(v) : null);
  const [a, b] = [was === null ? "" : text(was), now === null ? "" : text(now)];
  if (a !== null && b !== null) {
    if (key === "html" || /<[a-z/!]/i.test(a + b)) return pageChange(a, b);
    if (!safeUrl(b)) return { places: 1, why: "code" };
    const [gone, added] = trimSame(a, b);
    // An address is one thing, however long it is.
    return { places: 1, why: /^(https?:|\/|data:)\S*$/.test(b) ? null : textChange(gone.length, added.length) };
  }
  if (Array.isArray(was) && Array.isArray(now)) {
    const total: Measured = { places: 0, why: null };
    const spots = differences(was.map((v) => JSON.stringify(v)), now.map((v) => JSON.stringify(v)));
    if (!spots) return { places: 0, why: "whole" };
    for (const { a: [a0, a1], b: [b0, b1] } of spots) {
      for (let i = 0; i < Math.max(a1 - a0, b1 - b0); i++) {
        const r = valueChange(a0 + i < a1 ? was[a0 + i]! : null, b0 + i < b1 ? now[b0 + i]! : null, key);
        total.places += r.places;
        total.why ??= r.why;
      }
    }
    return total;
  }
  const object = (v: Json): v is { [key: string]: Json } => typeof v === "object" && v !== null && !Array.isArray(v);
  if (object(was) && object(now)) {
    const total: Measured = { places: 0, why: null };
    for (const k of new Set([...Object.keys(was), ...Object.keys(now)])) {
      const r = valueChange(was[k] ?? null, now[k] ?? null, k);
      total.places += r.places;
      total.why ??= r.why;
    }
    return total;
  }
  // A whole block (a column, a table) comes or goes.
  return { places: 1, why: now === null ? "removed" : "look" };
}
