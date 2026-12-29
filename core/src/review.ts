/**
 * Reviewing a proposal: what changed, change by change, the way a person reads it.
 *
 * Instead of a line diff of the code, each brick is compared in its own terms: paragraphs of a
 * document (word by word), slides of a deck, visible text of a page. Each change gets a number,
 * a short label and a place in the rendered work, so a long document is reviewed one change at a
 * time (like suggestions in Google Docs, or a branch review in Figma). For documents, skills and
 * decks, a person can keep some changes and drop others: `merge` rebuilds the content with only
 * the kept ones.
 *
 * A person first sees the new work alone, as it will be (`clean`). When they ask to compare, the version
 * in place and the new one stand side by side (`body`), each with its own marks: what goes away in grey
 * on the left, what is new in blue on the right. Never red and green.
 */
import { esc } from "./views.ts";
import { live, tr } from "./lang/index.ts";

export type ChangeType = "add" | "del" | "mod";
export type Pick = "ok" | "fb" | "no";

export interface Change {
  /** Stable within one proposal version: "h3" (a block of text), "s:<slide id>", "deck". */
  key: string;
  /** 1, 2, 3… in reading order. */
  n: number;
  type: ChangeType;
  /** Section heading, when the brick has them. */
  group: string;
  label: string;
  detail: string;
  /** Where it sits in the work, from 0 (top) to 1 (bottom), for the marks along the side. */
  pos: number;
  /** A few words of the new text, to find the change in a rendered page. */
  find?: string;
  /** The change in its sentence, marked word by word (HTML), for the list beside the work. */
  html?: string;
  /** For text: the lines before and after, and the line that stays just above (to place removed text). */
  lines?: { was: string[]; now: string[]; anchor: string };
}

export interface Review {
  changes: Change[];
  /** True when a person may keep some changes and drop others. */
  partial: boolean;
  /** The new work alone, without a mark: what a proposal opens on. */
  clean: string;
  /** The version in place and the new one, side by side, every change marked: the "compare" view. */
  body: string;
  /** Above the two versions, when they do not say it all: which pictures changed, or that only the code did. */
  about?: string;
  /** The content with only the kept changes. */
  merge(keep: ReadonlySet<string>): string;
}

// ---------- a small longest-common-subsequence diff ----------

export type Op<T> = { t: "same" | "add" | "del"; v: T; w?: T };

/** Sequence diff. `eq` decides what counts as the same item; for "same" ops, `v` is the old item and `w` the new one. */
export function diffSeq<T>(a: readonly T[], b: readonly T[], eq: (x: T, y: T) => boolean = (x, y) => x === y, limit = 4_000_000): Op<T>[] | null {
  // Trim the common head and tail first: most proposals change a few places in a long text.
  let s = 0;
  while (s < a.length && s < b.length && eq(a[s]!, b[s]!)) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && eq(a[a.length - 1 - e]!, b[b.length - 1 - e]!)) e++;
  const A = a.slice(s, a.length - e);
  const B = b.slice(s, b.length - e);
  if (A.length * B.length > limit) return null;
  const n = A.length;
  const m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = eq(A[i]!, B[j]!) ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: Op<T>[] = [];
  for (let k = 0; k < s; k++) out.push({ t: "same", v: a[k]!, w: b[k]! });
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (eq(A[i]!, B[j]!)) out.push({ t: "same", v: A[i++]!, w: B[j++]! });
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) out.push({ t: "del", v: A[i++]! });
    else out.push({ t: "add", v: B[j++]! });
  }
  while (i < n) out.push({ t: "del", v: A[i++]! });
  while (j < m) out.push({ t: "add", v: B[j++]! });
  for (let k = e; k > 0; k--) out.push({ t: "same", v: a[a.length - k]!, w: b[b.length - k]! });
  return out;
}

// ---------- words ----------

const tokens = (s: string) => s.match(/\s+|[\p{L}\p{N}_]+(?:['’][\p{L}\p{N}_]+)*|[^\s\p{L}\p{N}_]/gu) ?? [];

type Side = "was" | "now";

/**
 * Word-level marks between two lines, as HTML (`<del>` and `<ins>`). With a `side`, only that line: the old
 * one with what goes away marked, or the new one with what is new marked, both exactly as they read.
 */
export function wordDiff(before: string, after: string, side?: Side): string {
  const ops = diffSeq(tokens(before), tokens(after), undefined, 250_000);
  if (!ops) return `${before && side !== "now" ? `<del>${esc(before)}</del>` : ""}${before && after && !side ? " " : ""}${after && side !== "was" ? `<ins>${esc(after)}</ins>` : ""}`;
  // Glue runs of the same kind (and lone spaces caught between two changes) so marks read as phrases.
  const runs: { t: Op<string>["t"]; s: string }[] = [];
  for (let k = 0; k < ops.length; k++) {
    const o = ops[k]!;
    const space = o.t === "same" && /^\s+$/.test(o.v) && k > 0 && k < ops.length - 1 && ops[k - 1]!.t !== "same" && ops[k + 1]!.t !== "same";
    if (space) {
      // Belongs to both sides: keep it inside the removed and the added phrase.
      runs.push({ t: "del", s: o.v }, { t: "add", s: o.v });
      continue;
    }
    const last = runs[runs.length - 1];
    if (last && last.t === o.t) last.s += o.v;
    else runs.push({ t: o.t, s: o.v });
  }
  // Removed before added within one changed stretch.
  const out: string[] = [];
  for (let k = 0; k < runs.length; ) {
    if (runs[k]!.t === "same") {
      out.push(esc(runs[k++]!.s));
      continue;
    }
    let del = "";
    let add = "";
    while (k < runs.length && runs[k]!.t !== "same") {
      if (runs[k]!.t === "del") del += runs[k]!.s;
      else add += runs[k]!.s;
      k++;
    }
    if (side) {
      const [text, tag] = side === "was" ? [del, "del"] : [add, "ins"];
      out.push(text.replace(/^(\s*)([\s\S]*?)(\s*)$/, (_all, a: string, words: string, b: string) => (words ? `${a}<${tag}>${esc(words)}</${tag}>${b}` : a)));
      continue;
    }
    const lead = (del.match(/^\s+/) ?? add.match(/^\s+/) ?? [""])[0];
    if (lead) out.push(lead);
    if (del.trim()) out.push(`<del>${esc(del.trim())}</del>`);
    if (del.trim() && add.trim()) out.push(" ");
    if (add.trim()) out.push(`<ins>${esc(add.trim())}</ins>`);
    const tail = (add.match(/\s+$/) ?? del.match(/\s+$/) ?? [""])[0];
    if (tail) out.push(tail);
  }
  return out.join("");
}

/** One line of the comparison: the same place before and after. */
const pair = (was: string, now: string): string => {
  const cell = (side: string, label: string, html: string) => `<div class="${side}"${html ? ` data-side="${label}"` : ""}>${html}</div>`;
  return cell("rv-a", tr("Avant"), was) + cell("rv-b", tr("Après"), now);
};
const samePair = (html: string): string => `<div class="rv-rw same">${pair(html, html)}</div>`;
const gonePlace = (): string => `<p class="rv-nil">${tr("Retiré")}</p>`;
/** The comparison of a text or a deck: one row per place, so both sides stay level. */
const twoSides = (cls: string, rows: string[]): string =>
  tr`<div class="pane rv-pane"><div class="rv-cmp ${cls}"><div class="rv-cols"><span>Avant</span><span>Après</span></div>${rows.join("")}</div></div>`;

/** The changed words with a few words around them: "…d'animation de <del>7</del> <ins>9</ins> minutes." */
export function snippet(before: string, after: string, around = 10): string {
  const tb = tokens(before.trim());
  const ta = tokens(after.trim());
  let s = 0;
  while (s < tb.length && s < ta.length && tb[s] === ta[s]) s++;
  let e = 0;
  while (e < tb.length - s && e < ta.length - s && tb[tb.length - 1 - e] === ta[ta.length - 1 - e]) e++;
  const from = Math.max(0, s - around);
  const keep = Math.min(e, around);
  const B = tb.slice(from, tb.length - e + keep).join("");
  const A = ta.slice(from, ta.length - e + keep).join("");
  return `${from > 0 ? "…" : ""}${wordDiff(B, A)}${e > keep ? "…" : ""}`;
}

/** "« dans la cour » → « du parvis jusqu'à la cour »": only the words that change. */
function changedWords(before: string, after: string): string {
  const ops = diffSeq(tokens(before), tokens(after), undefined, 250_000);
  if (!ops) return `${quote(before)} → ${quote(after)}`;
  // A space the two versions share still separates the changed words ("à confirmer", not "àconfirmer").
  let del = "";
  let add = "";
  for (const o of ops) {
    if (o.t === "del") del += o.v;
    else if (o.t === "add") add += o.v;
    else if (/^\s+$/.test(o.v)) {
      del += " ";
      add += " ";
    }
  }
  del = del.replace(/\s+/g, " ").trim();
  add = add.replace(/\s+/g, " ").trim();
  if (del && add) return `${quote(del)} → ${quote(add)}`;
  if (add) return `+ ${quote(add)}`;
  if (del) return `− ${quote(del)}`;
  return tr("Mise en forme");
}

const cut = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const quote = (s: string) => tr`« ${cut(s.trim(), 48)} »`;
const plural = (n: number, one: string, many: string) => (n > 1 ? `${n} ${many}` : one);

// ---------- text: documents, skills, and any line-based content ----------

/** One Markdown line as the reader sees it: its kind of block, and its words. */
function lineShape(raw: string): { tag: "h" | "li" | "hr" | "quote" | "p" | "meta"; text: string; level: number } {
  const t = raw.trim();
  let m: RegExpMatchArray | null;
  if ((m = t.match(/^(#{1,6})\s+(.*)$/))) return { tag: "h", text: m[2]!, level: m[1]!.length };
  if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) return { tag: "hr", text: "", level: 0 };
  if ((m = t.match(/^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/))) return { tag: "li", text: m[1]!, level: 0 };
  if ((m = t.match(/^>\s?(.*)$/))) return { tag: "quote", text: m[1]!, level: 0 };
  if ((m = t.match(/^([a-z_][\w-]*):\s+(.*)$/)) && /^(name|description|title|lang|version)$/.test(m[1]!)) return { tag: "meta", text: t, level: 0 };
  return { tag: "p", text: t, level: 0 };
}

/** Light Markdown cleanup for display: **bold**, *italic*, `code`, [links](…) show as their words. */
const plain = (s: string) =>
  s
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<\/?[a-z][^>]*>/gi, "");

function block(shape: ReturnType<typeof lineShape>, inner: string): string {
  switch (shape.tag) {
    case "h":
      return `<h3 class="rv-h${shape.level <= 1 ? " h1" : ""}">${inner}</h3>`;
    case "hr":
      return `<hr>`;
    case "li":
      return `<p class="rv-li">${inner}</p>`;
    case "quote":
      return `<blockquote>${inner}</blockquote>`;
    case "meta":
      return `<p class="rv-meta">${inner}</p>`;
    default:
      return `<p>${inner}</p>`;
  }
}

const shown = (raw: string) => block(lineShape(raw), esc(plain(lineShape(raw).text)));

interface Line {
  text: string;
  /** Blank lines just before it: 0 inside a list, 1 between paragraphs. */
  gap: number;
}

function linesOf(text: string): { lines: Line[]; tail: number } {
  const raw = text.split("\n");
  const lines: Line[] = [];
  let gap = 0;
  for (const r of raw) {
    if (!r.trim()) gap++;
    else {
      lines.push({ text: r, gap });
      gap = 0;
    }
  }
  return { lines, tail: gap };
}

const wordsOf = (s: string) => new Set(tokens(plain(s).toLowerCase()).filter((t) => /[\p{L}\p{N}]/u.test(t)));
function likeness(a: string, b: string): number {
  const A = wordsOf(a);
  const B = wordsOf(b);
  if (!A.size || !B.size) return 0;
  let both = 0;
  for (const w of A) if (B.has(w)) both++;
  return both / Math.max(A.size, B.size);
}

/** One reviewable change in text: a changed paragraph, or a run of added or removed lines that belong together. */
interface Unit {
  key: string;
  type: ChangeType;
  dels: number[];
  adds: number[];
  at: number;
}

/** Reviews line-based text. `unit` names what one line is for the reader ("paragraphe", "ligne"). */
export function textReview(before: string, after: string, opts: { unit: string; units: string; partial: boolean }): Review {
  const A = linesOf(before);
  const B = linesOf(after);
  const ops: Op<Line>[] = diffSeq(A.lines, B.lines, (x, y) => x.text.trimEnd() === y.text.trimEnd()) ?? [...A.lines.map((v) => ({ t: "del" as const, v })), ...B.lines.map((v) => ({ t: "add" as const, v }))];
  // The section each line sits in, from the headings above it.
  const groupAt: string[] = [];
  let group = "";
  for (const o of ops) {
    if (o.t !== "del") {
      const sh = lineShape((o.w ?? o.v).text);
      if (sh.tag === "h") group = plain(sh.text);
    }
    groupAt.push(group);
  }
  // Changed stretches, split into units: a removed line and the added line that resembles it make one
  // change ("modifié"); other added (or removed) lines that follow each other in a list make one change.
  const units: Unit[] = [];
  const unitOf = new Map<number, Unit>();
  for (let k = 0; k < ops.length; ) {
    if (ops[k]!.t === "same") {
      k++;
      continue;
    }
    let e = k;
    while (e < ops.length && ops[e]!.t !== "same") e++;
    const dels: number[] = [];
    const adds: number[] = [];
    for (let i = k; i < e; i++) (ops[i]!.t === "del" ? dels : adds).push(i);
    const local: Unit[] = [];
    const paired = new Set<number>();
    for (const ai of adds) {
      let best = -1;
      let score = 0.25;
      for (const di of dels) {
        if (paired.has(di)) continue;
        const l = likeness(ops[di]!.v.text, ops[ai]!.v.text);
        if (l > score) (best = di), (score = l);
      }
      // Two lines alone in their stretch are one edit, even when few words match.
      if (best < 0 && dels.length === 1 && adds.length === 1) best = dels[0]!;
      if (best >= 0) {
        paired.add(best);
        local.push({ key: "", type: "mod", dels: [best], adds: [ai], at: Math.min(best, ai) });
      }
    }
    const pairedAdds = new Set(local.flatMap((u) => u.adds));
    const runs = (list: number[], type: ChangeType) => {
      let run: Unit | null = null;
      for (const i of list) {
        if ((type === "add" ? pairedAdds : paired).has(i)) {
          run = null;
          continue;
        }
        if (run && ops[i]!.v.gap === 0 && run[type === "add" ? "adds" : "dels"].at(-1) === i - 1) run[type === "add" ? "adds" : "dels"].push(i);
        else {
          run = { key: "", type, dels: type === "del" ? [i] : [], adds: type === "add" ? [i] : [], at: i };
          local.push(run);
        }
      }
    };
    runs(dels, "del");
    runs(adds, "add");
    local.sort((x, y) => x.at - y.at);
    for (const u of local) {
      u.key = `h${units.length + 1}`;
      units.push(u);
      for (const i of [...u.dels, ...u.adds]) unitOf.set(i, u);
    }
    k = e;
  }
  const [one, several] = [tr(opts.unit), tr(opts.units)];
  const Unit1 = `${one[0]!.toUpperCase()}${one.slice(1)}`;
  // "ligne" is feminine: "Ligne modifiée", "3 lignes ajoutées".
  const e = opts.unit === "ligne" ? "e" : "";
  const changes: Change[] = units.map((u, i) => {
    const first = ops[(u.type === "del" ? u.dels : u.adds)[0]!]!.v.text;
    const isHead = lineShape(first).tag === "h";
    const many = Math.max(u.dels.length, u.adds.length);
    const label =
      u.type === "mod"
        ? isHead ? tr("Titre modifié") : tr`${Unit1} modifié${e}`
        : u.type === "add"
          ? many > 1 ? tr`${many} ${several} ajouté${e}s` : isHead ? tr("Titre ajouté") : tr`${Unit1} ajouté${e}`
          : many > 1 ? tr`${many} ${several} retiré${e}s` : isHead ? tr("Titre retiré") : tr`${Unit1} retiré${e}`;
    const words = plain(lineShape(first).text);
    const detail = u.type === "mod" ? changedWords(plain(lineShape(ops[u.dels[0]!]!.v.text).text), words) : quote(words);
    const more = many > 1 ? ` <span class="rv-more">+${many - 1}</span>` : "";
    const html =
      u.type === "mod"
        ? snippet(plain(lineShape(ops[u.dels[0]!]!.v.text).text), words)
        : `${u.type === "add" ? `<ins>${esc(cut(words, 110))}</ins>` : `<del>${esc(cut(words, 110))}</del>`}${more}`;
    // Where removed text sat: the nearest line above it that stays, to show it again in a rendered page.
    let k = u.at - 1;
    while (k >= 0 && ops[k]!.t === "del") k--;
    const anchor = k >= 0 ? plain(lineShape((ops[k]!.w ?? ops[k]!.v).text).text) : "";
    return {
      key: u.key,
      n: i + 1,
      type: u.type,
      group: groupAt[u.at] ?? "",
      label,
      detail,
      html,
      pos: ops.length > 1 ? u.at / (ops.length - 1) : 0,
      find: u.type === "del" ? undefined : cut(words, 80),
      lines: {
        was: u.dels.map((d) => plain(lineShape(ops[d]!.v.text).text)),
        now: u.adds.map((d) => plain(lineShape(ops[d]!.v.text).text)),
        anchor,
      },
    };
  });

  // The work, with unchanged stretches folded.
  const parts: string[] = [];
  let sameRun: string[] = [];
  let firstRun = true;
  const flushSame = (last: boolean) => {
    const lines = sameRun;
    sameRun = [];
    const first = firstRun;
    firstRun = false;
    if (!lines.length) return;
    const ctxBefore = first ? 0 : 1;
    const ctxAfter = last ? 0 : 1;
    if (lines.length <= ctxBefore + ctxAfter + 2) {
      parts.push(samePair(lines.map(shown).join("")));
      return;
    }
    const mid = lines.slice(ctxBefore, lines.length - ctxAfter);
    const heads = mid.map((l) => lineShape(l)).filter((sh) => sh.tag === "h").map((sh) => plain(sh.text));
    const what = tr`${heads.length ? `${cut(heads.join(", "), 60)} · ` : ""}${mid.length} ${mid.length > 1 ? several : one} identique${mid.length > 1 ? "s" : ""}`;
    const edge = (some: string[]) => (some.length ? [samePair(some.map(shown).join(""))] : []);
    parts.push(...edge(lines.slice(0, ctxBefore)), `<details class="rv-fold"><summary>${esc(what)}</summary>${samePair(mid.map(shown).join(""))}</details>`, ...edge(lines.slice(lines.length - ctxAfter)));
  };
  const byKey = new Map(changes.map((c) => [c.key, c]));
  for (let k = 0; k < ops.length; ) {
    const o = ops[k]!;
    if (o.t === "same") {
      sameRun.push((o.w ?? o.v).text);
      k++;
      continue;
    }
    flushSame(false);
    let e = k;
    while (e < ops.length && ops[e]!.t !== "same") e++;
    const seen = new Set<Unit>();
    for (let i = k; i < e; i++) {
      const u = unitOf.get(i)!;
      if (seen.has(u)) continue;
      seen.add(u);
      const c = byKey.get(u.key)!;
      if (u.type === "mod") {
        const sa = lineShape(ops[u.dels[0]!]!.v.text);
        const sb = lineShape(ops[u.adds[0]!]!.v.text);
        const [was, now] = [plain(sa.text), plain(sb.text)];
        parts.push(changeBlock(c, block(sa, wordDiff(was, now, "was")), block(sb, wordDiff(was, now, "now"))));
      } else {
        const tag = u.type === "add" ? "ins" : "del";
        const lines = (u.type === "add" ? u.adds : u.dels).map((j) => {
          const sh = lineShape(ops[j]!.v.text);
          return block(sh, sh.tag === "hr" ? "" : `<${tag}>${esc(plain(sh.text))}</${tag}>`);
        }).join("");
        parts.push(u.type === "add" ? changeBlock(c, "", lines) : changeBlock(c, lines, gonePlace()));
      }
    }
    k = e;
  }
  flushSame(true);

  return {
    changes,
    partial: opts.partial && changes.length > 1,
    clean: `<div class="rv-doc">${B.lines.map((l) => shown(l.text)).join("")}</div>`,
    body: twoSides("rv-doc", parts),
    merge(keep) {
      const out: Line[] = [];
      ops.forEach((o, i) => {
        if (o.t === "same") return void out.push(o.w ?? o.v);
        const u = unitOf.get(i)!;
        const kept = keep.has(u.key);
        if (o.t === "add" && kept) out.push(o.v);
        if (o.t === "del" && !kept) out.push(o.v);
      });
      return out.map((l, i) => `${"\n".repeat(i ? l.gap + 1 : l.gap)}${l.text}`).join("") + "\n".repeat(B.tail);
    },
  };
}

/** One change in the comparison: before, after, and its three small buttons (keep, comment, drop). */
function changeBlock(c: Change, was: string, now: string): string {
  const pick = (v: Pick, label: string, icon: string) => `<label for="pk-${c.n}-${v}" class="${v}" title="${label}">${icon}<span>${label}</span></label>`;
  return `<div class="rv-ch rv-rw t-${c.type}" id="c-${c.n}" data-n="${c.n}" data-pick="ok">${pair(was, now)}<span class="rv-hc">${pick("ok", "Accepter", ICON.ok)}${pick("fb", tr("Commenter"), ICON.fb)}${pick("no", tr("Rejeter"), ICON.no)}</span></div>`;
}

export const ICON = {
  ok: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 8.5 3 3 7-7"/></svg>`,
  fb: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5h10v6H7l-3 2.5v-2.5H3z"/></svg>`,
  no: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>`,
  up: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 10 4-4 4 4"/></svg>`,
  down: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>`,
};

// ---------- decks: slide by slide ----------

interface SlideLike {
  id?: string;
  [k: string]: unknown;
}
interface DeckLike {
  slides?: SlideLike[];
  [k: string]: unknown;
}

const SLIDE_FIELDS: [string, string][] = live([
  ["kicker", "Surtitre"],
  ["title", "Titre"],
  ["subtitle", "Sous-titre"],
  ["value", "Chiffre"],
  ["label", "Légende"],
  ["quote", "Citation"],
  ["author", "Auteur"],
  ["body", "Texte"],
  ["bullets", "Puces"],
  ["columns", "Colonnes"],
  ["image", "Image"],
  ["caption", "Légende"],
  ["html", "Mise en page libre"],
  ["notes", "Notes de l'orateur"],
  ["layout", "Mise en page"],
]);
const DECK_FIELDS = ["title", "theme", "theme_data", "lang", "author"];

const same = (x: unknown, y: unknown) => JSON.stringify(x ?? null) === JSON.stringify(y ?? null);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const stripHtml = (s: string) => s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const slideName = (s: SlideLike, n: number) => cut(str(s.title) || str(s.kicker) || str(s.value) || str(s.quote) || stripHtml(str(s.html)) || `Slide ${n}`, 56);

function columnsText(v: unknown): string[] {
  return Array.isArray(v) ? v.map((c) => (c && typeof c === "object" ? [str((c as Record<string, unknown>).title), str((c as Record<string, unknown>).body), ...((Array.isArray((c as Record<string, unknown>).bullets) ? (c as Record<string, unknown>).bullets : []) as string[])].filter(Boolean).join(" · ") : String(c))) : [];
}

/** One slide as a small card, before or after: its words where they sit on the slide, what changes marked. */
function slideCard(before: SlideLike | null, after: SlideLike | null, side: Side): string {
  const show = (k: string, cls: string) => {
    const A = before ? (k === "html" ? stripHtml(str(before[k])) : str(before[k])) : "";
    const B = after ? (k === "html" ? stripHtml(str(after[k])) : str(after[k])) : "";
    if (!A && !B) return "";
    const inner = !before ? `<ins>${esc(B)}</ins>` : !after ? `<del>${esc(A)}</del>` : A === B ? esc(B) : wordDiff(A, B, side);
    return inner.trim() ? `<div class="${cls}">${inner}</div>` : "";
  };
  const list = (A: string[], B: string[], whole: "add" | "del" | null) => {
    if (!A.length && !B.length) return "";
    if (whole) return `<ul>${(whole === "add" ? B : A).map((x) => `<li>${whole === "add" ? `<ins>${esc(x)}</ins>` : `<del>${esc(x)}</del>`}</li>`).join("")}</ul>`;
    const ops = diffSeq(A, B) ?? [];
    const items: string[] = [];
    // A changed stretch pairs its removed and added items one by one, so "3 scènes" → "4 scènes" reads as one item.
    for (let k = 0; k < ops.length; ) {
      if (ops[k]!.t === "same") {
        items.push(`<li>${esc(ops[k++]!.v)}</li>`);
        continue;
      }
      const dels: string[] = [];
      const adds: string[] = [];
      while (k < ops.length && ops[k]!.t !== "same") (ops[k]!.t === "del" ? dels : adds).push(ops[k++]!.v);
      for (let i = 0; i < Math.max(dels.length, adds.length); i++) {
        const d = dels[i];
        const n = adds[i];
        if ((side === "was" ? d : n) === undefined) continue;
        items.push(`<li>${d !== undefined && n !== undefined ? wordDiff(d, n, side) : n !== undefined ? `<ins>${esc(n)}</ins>` : `<del>${esc(d!)}</del>`}</li>`);
      }
    }
    return items.length ? `<ul>${items.join("")}</ul>` : "";
  };
  const whole = !before ? "add" : !after ? "del" : null;
  const bullets = list(Array.isArray(before?.bullets) ? (before!.bullets as string[]).map(String) : [], Array.isArray(after?.bullets) ? (after!.bullets as string[]).map(String) : [], whole);
  const cols = list(columnsText(before?.columns), columnsText(after?.columns), whole);
  const img = str((side === "was" ? (before ?? after) : (after ?? before))!.image);
  const newImage = side === "now" && before && after && str(before.image) !== str(after.image);
  const picture = /^(https:|data:image\/)/.test(img) ? `<div class="im${newImage ? " chg" : ""}"><img src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer">${newImage ? tr`<span>Nouvelle image</span>` : ""}</div>` : "";
  const notesA = before ? str(before.notes) : "";
  const notesB = after ? str(after.notes) : "";
  const notesIn = notesA === notesB ? "" : !before ? `<ins>${esc(notesB)}</ins>` : !after ? `<del>${esc(notesA)}</del>` : wordDiff(notesA, notesB, side);
  const notes = notesIn.trim() ? tr`<div class="rv-notes"><b>Notes de l'orateur</b> ${notesIn}</div>` : "";
  return `<div class="rv-slide">${show("kicker", "k")}${show("title", "t")}${show("value", "v")}${show("label", "s")}${show("subtitle", "s")}${show("quote", "q")}${show("author", "s")}${show("body", "b")}${bullets}${cols}${show("html", "b")}${picture}${show("caption", "s")}</div>${notes}`;
}

const slideRow = (n: number | string, card: string, word = "", gone = false): string =>
  `<div class="rv-slidewrap${gone ? " gone" : ""}"><span class="rv-sn">${n}${word ? `<em>${word}</em>` : ""}</span><div class="rv-sl">${card}</div></div>`;

export function deckReview(before: string, after: string): Review {
  let A: DeckLike;
  let B: DeckLike;
  try {
    A = JSON.parse(before || "{}") as DeckLike;
    B = JSON.parse(after) as DeckLike;
  } catch {
    return textReview(before, after, { unit: "ligne", units: "lignes", partial: false });
  }
  const sa: SlideLike[] = (Array.isArray(A.slides) ? A.slides : []).map((s, i) => ({ ...s, id: str(s.id) || `#${i}` }));
  const sb: SlideLike[] = (Array.isArray(B.slides) ? B.slides : []).map((s, i) => ({ ...s, id: str(s.id) || `#${i}` }));
  const ops = diffSeq(sa, sb, (x, y) => x.id === y.id) ?? [];
  const changes: Change[] = [];
  const parts: string[] = [];
  const deckChanged = DECK_FIELDS.filter((f) => !same(A[f], B[f]));
  if (deckChanged.length && before) {
    changes.push({
      key: "deck",
      n: 1,
      type: "mod",
      group: "",
      label: deckChanged.includes("title") ? tr("Titre du deck") : tr("Thème du deck"),
      detail: deckChanged.includes("title") ? changedWords(str(A.title), str(B.title)) : tr("Couleurs et typos"),
      pos: 0,
    });
    const head = (side: Side) => `<div class="rv-deckhead">${deckChanged.includes("title") ? `<b>${wordDiff(str(A.title), str(B.title), side)}</b>` : ""}${side === "now" && deckChanged.some((f) => f !== "title") ? tr`<span>Thème changé</span>` : ""}</div>`;
    parts.push(changeBlock(changes[0]!, head("was"), head("now")));
  }
  let sameRun: { a: SlideLike; b: SlideLike; n: number }[] = [];
  const flush = () => {
    if (!sameRun.length) return;
    const run = sameRun;
    sameRun = [];
    const nums = run.length > 1 ? tr`${run[0]!.n} à ${run[run.length - 1]!.n}` : `${run[0]!.n}`;
    parts.push(`<details class="rv-fold"><summary>${esc(run.length > 1 ? tr`${run.length} slides identiques (${nums})` : tr`Slide ${nums} identique`)}</summary>${run.map((r) => samePair(slideRow(r.n, slideCard(r.b, r.b, "now")))).join("")}</details>`);
  };
  let na = 0;
  let nb = 0;
  ops.forEach((o, k) => {
    const pos = ops.length ? k / ops.length : 0;
    if (o.t !== "add") na++;
    if (o.t === "same") {
      nb++;
      const a = o.v;
      const b = o.w!;
      const { id: _a, ...ra } = a;
      const { id: _b, ...rb } = b;
      if (same(ra, rb)) {
        sameRun.push({ a, b, n: nb });
        return;
      }
      flush();
      const fields = SLIDE_FIELDS.filter(([f]) => !same(a[f], b[f])).map(([, l]) => l);
      const c: Change = { key: `s:${b.id}`, n: changes.length + 1, type: "mod", group: "", label: `Slide ${nb} · ${slideName(b, nb)}`, detail: [...new Set(fields)].join(", ") || tr("Modifiée"), pos, find: undefined };
      changes.push(c);
      parts.push(changeBlock(c, slideRow(na, slideCard(a, b, "was")), slideRow(nb, slideCard(a, b, "now"), tr("Modifiée"))));
      return;
    }
    flush();
    if (o.t === "add") nb++;
    const c: Change =
      o.t === "add"
        ? { key: `s:${o.v.id}`, n: changes.length + 1, type: "add", group: "", label: `Slide ${nb} · ${slideName(o.v, nb)}`, detail: tr("Nouvelle slide"), pos }
        : { key: `s:${o.v.id}`, n: changes.length + 1, type: "del", group: "", label: slideName(o.v, 0), detail: tr("Slide retirée"), pos };
    changes.push(c);
    parts.push(o.t === "add" ? changeBlock(c, "", slideRow(nb, slideCard(null, o.v, "now"), tr("Ajoutée"))) : changeBlock(c, slideRow(na, slideCard(o.v, null, "was"), "", true), `<p class="rv-nil">${tr("Retirée")}</p>`));
  });
  flush();
  const orig = new Map((Array.isArray(B.slides) ? B.slides : []).map((s, i) => [str(s.id) || `#${i}`, s]));
  const origA = new Map((Array.isArray(A.slides) ? A.slides : []).map((s, i) => [str(s.id) || `#${i}`, s]));
  return {
    changes,
    partial: changes.length > 1,
    clean: `<div class="rv-deck">${sb.map((s, i) => slideRow(i + 1, slideCard(s, s, "now"))).join("")}</div>`,
    body: twoSides("rv-deck", parts),
    merge(keep) {
      const out: DeckLike = { ...B };
      if (changes.some((c) => c.key === "deck") && !keep.has("deck"))
        for (const f of DECK_FIELDS) {
          if (f in A) out[f] = A[f];
          else delete out[f];
        }
      const slides: SlideLike[] = [];
      for (const o of ops) {
        const key = `s:${o.v.id!}`;
        if (o.t === "same") {
          const changed = changes.some((c) => c.key === `s:${o.w!.id!}`);
          slides.push(changed && !keep.has(`s:${o.w!.id!}`) ? origA.get(o.v.id!)! : orig.get(o.w!.id!)!);
        } else if (o.t === "add") {
          if (keep.has(key)) slides.push(orig.get(o.v.id!)!);
        } else if (!keep.has(key)) slides.push(origA.get(o.v.id!)!); // removal refused: the slide stays where it was
      }
      out.slides = slides;
      return JSON.stringify(out, null, 2);
    },
  };
}

// ---------- pages: the page itself, with changed places outlined ----------

/** The visible text of a page, one line per block. Headings keep a "#" so changes group under them. */
export function pageText(html: string): string[] {
  return html
    .replace(/<(script|style|head|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<h([1-6])\b[^>]*>/gi, (_m, n: string) => `\n${"#".repeat(Number(n))} `)
    .replace(/<(br|\/p|\/div|\/h\d|\/li|\/tr|\/section|\/article|\/header|\/footer|\/nav|\/blockquote|\/figcaption|\/td|\/th|\/button|\/a)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l && !/^#+$/.test(l));
}

/**
 * The text a page keeps inside its scripts: many pages (a player, a storyboard with tabs) hold their
 * words and image names as data and draw them in the browser. One line per string that reads as text
 * (a few words) or names a picture or a video. Code-like strings are left out.
 */
export function scriptText(html: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const m of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi)) {
    const code = m[1]!;
    for (const q of code.matchAll(/"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g)) {
      const raw = q[1] ?? q[2] ?? q[3] ?? "";
      let t = raw.replace(/\\u([0-9a-fA-F]{4})/g, (_x, h: string) => String.fromCharCode(parseInt(h, 16)))
        .replace(/\\n/g, " ")
        .replace(/\\(.)/g, "$1");
      t = pageText(t).join(" ").replace(/\s+/g, " ").trim();
      if (!t) continue;
      const media = /^[\w.-]+\.(jpe?g|png|webp|gif|avif|svg|mp4|webm|mov)$/i.test(t);
      const words = t.split(" ").length >= 3 && /\p{L}{2}/u.test(t) && !/[;{}]|=>|\bfunction\b|\bvar\b|\bconst\b|^[.#]?[\w-]+\s*[:=(]/.test(t);
      if (!media && !words) continue;
      const line = media ? `Image : ${t}` : t;
      if (seen.has(line)) continue;
      seen.add(line);
      out.push(line.replace(/^#+\s*/, ""));
    }
  }
  return out;
}

/** Words for a count: "1 phrase modifiée", "2 phrases retirées". */
function zoneDetail(items: Change[]): string {
  const n = (t: ChangeType) => items.filter((c) => c.type === t).reduce((k, c) => k + Math.max(1, c.lines ? Math.max(c.lines.was.length, c.lines.now.length) : 1), 0);
  const parts: string[] = [];
  if (n("mod")) parts.push(n("mod") > 1 ? tr`${n("mod")} textes modifiés` : tr("1 texte modifié"));
  if (n("add")) parts.push(n("add") > 1 ? tr`${n("add")} textes ajoutés` : tr("1 texte ajouté"));
  if (n("del")) parts.push(n("del") > 1 ? tr`${n("del")} textes retirés` : tr("1 texte retiré"));
  return parts.join(", ");
}

// Undoing one text change inside a page's HTML: only where the text sits alone in one element, found once.
const BLOCK = /<(p|h[1-6]|li|div|span|td|th|a|button|figcaption|blockquote|dt|dd|label|strong|em|b|i|small|caption|summary)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi;
type Spot = { start: number; end: number; inStart: number; inEnd: number };
function spotOf(html: string, text: string): Spot | null {
  const want = text.replace(/\s+/g, " ").trim();
  if (!want) return null;
  let found: Spot | null = null;
  let count = 0;
  for (const m of html.matchAll(BLOCK)) {
    const inner = m[2]!;
    if (new RegExp(`<${m[1]}\\b`, "i").test(inner)) continue;
    const t = pageText(inner).map((l) => plain(lineShape(l).text)).join(" ").replace(/\s+/g, " ").trim();
    if (t !== want) continue;
    const start = m.index!;
    const inStart = start + m[0].indexOf(">") + 1;
    const spot = { start, end: start + m[0].length, inStart, inEnd: inStart + inner.length };
    // Keep the innermost element when several nest around the same text.
    if (found && spot.start >= found.start && spot.end <= found.end) found = spot;
    else if (!found || spot.start >= found.end || spot.end <= found.start) (found = spot), count++;
  }
  return count === 1 ? found : null;
}
function revertItem(html: string, before: string, c: Change): string | null {
  const L = c.lines;
  if (!L) return null;
  if (c.type === "mod") {
    const now = spotOf(html, L.now[0] ?? "");
    const was = spotOf(before, L.was[0] ?? "");
    if (!now || !was) return null;
    return html.slice(0, now.inStart) + before.slice(was.inStart, was.inEnd) + html.slice(now.inEnd);
  }
  if (c.type === "add") {
    let out = html;
    for (const line of L.now) {
      const at = spotOf(out, line);
      if (!at) return null;
      out = out.slice(0, at.start).replace(/[ \t]*$/, "") + out.slice(at.end).replace(/^[ \t]*\n?/, "");
    }
    return out;
  }
  const at = spotOf(html, L.anchor);
  if (!at) return null;
  const gone: string[] = [];
  for (const line of L.was) {
    const w = spotOf(before, line);
    if (!w) return null;
    gone.push(before.slice(w.start, w.end));
  }
  return html.slice(0, at.end) + gone.join("") + html.slice(at.end);
}
function revertZone(html: string, before: string, items: Change[]): string | null {
  let out: string | null = html;
  for (const c of items) {
    out = out === null ? null : revertItem(out, before, c);
  }
  return out;
}

const MEDIA_EXT = /\.(jpe?g|png|webp|gif|avif|svg|mp4|webm|mov)$/i;
const VIDEO_EXT = /\.(mp4|webm|mov)$/i;
export type Media = { name: string; url: string };

/** Where a picture named in a page's script data lives: a full address in the page, or a Dada media id next to it. */
function mediaUrl(html: string, name: string): string {
  const safe = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const full = new RegExp(`(?:https?:)?//?[^"'\`\\s()<>]*/${safe}(?=["'\`\\s)])`).exec(html);
  if (full && /^(https:\/\/|\/)/.test(full[0])) return full[0];
  if (html.includes("/id/media/med_")) {
    const at = html.indexOf(`"${name}"`);
    const near = at > 0 ? /([0-9a-f]{32})[^0-9a-f]{0,12}$/.exec(html.slice(Math.max(0, at - 60), at)) : null;
    if (near) return `/id/media/med_${near[1]}/${encodeURIComponent(name)}`;
  }
  return "";
}

/** The pictures and videos of a page: those in its tags and those its scripts draw from their data. */
export function mediaOf(html: string): Media[] {
  const out = new Map<string, Media>();
  const add = (url: string, name: string) => {
    const key = url || name;
    if (!out.has(key)) out.set(key, { name, url });
  };
  // Addresses in tags only: those inside scripts are read below, from the script data.
  const scripts = [...html.matchAll(/<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/gi)].map((m) => [m.index!, m.index! + m[0].length] as const);
  for (const m of html.matchAll(/\b(?:src|poster|href)\s*=\s*["']([^"']+)["']/gi)) {
    if (scripts.some(([a, b]) => m.index! >= a && m.index! < b)) continue;
    const url = m[1]!.replace(/&amp;/g, "&");
    if (/^data:/i.test(url)) continue;
    const name = decodeURIComponent(url.split(/[?#]/)[0]!.split("/").pop() ?? "");
    if (MEDIA_EXT.test(name) && /^(https:\/\/|\/)/.test(url)) add(url, name);
  }
  for (const line of scriptText(html)) {
    if (!line.startsWith("Image : ")) continue;
    const name = line.slice(8);
    add(mediaUrl(html, name), name);
  }
  return [...out.values()];
}

/** The pictures and videos added and removed, as thumbnails. Empty when none changed. */
export function mediaStrip(before: string, after: string): { html: string; added: number; removed: number } {
  const A = mediaOf(before);
  const B = mediaOf(after);
  const key = (m: Media) => m.url || m.name;
  const had = new Set(A.map(key));
  const has = new Set(B.map(key));
  const added = B.filter((m) => !had.has(key(m)));
  const removed = A.filter((m) => !has.has(key(m)));
  if (!added.length && !removed.length) return { html: "", added: 0, removed: 0 };
  const thumb = (m: Media, cls: string) => {
    const pic = !m.url
      ? `<span class="rv-media-none">${esc(m.name)}</span>`
      : VIDEO_EXT.test(m.name)
        ? `<video src="${esc(m.url)}" muted playsinline preload="metadata" controls></video>`
        : `<a href="${esc(m.url)}" target="_blank" rel="noopener"><img src="${esc(m.url)}" alt="${esc(m.name)}" loading="lazy"></a>`;
    return `<figure class="rv-media-it ${cls}">${pic}<figcaption>${esc(m.name)}</figcaption></figure>`;
  };
  const row = (title: string, list: Media[], cls: string) =>
    list.length ? `<div class="rv-media-row"><h4>${title} <span>${list.length}</span></h4><div class="rv-media-grid">${list.map((m) => thumb(m, cls)).join("")}</div></div>` : "";
  return {
    html: `<section class="rv-media">${row(tr("Images et vidéos ajoutées"), added, "add")}${row(tr("Retirées"), removed, "del")}</section>`,
    added: added.length,
    removed: removed.length,
  };
}

function mediaChange(m: { added: number; removed: number }, n: number): Change {
  const parts = [m.added ? tr`${m.added} ajoutée${m.added > 1 ? "s" : ""}` : "", m.removed ? tr`${m.removed} retirée${m.removed > 1 ? "s" : ""}` : ""].filter(Boolean);
  return { key: "media", n, type: m.added && m.removed ? "mod" : m.added ? "add" : "del", group: "", label: tr("Images et vidéos"), detail: parts.join(", "), pos: 0 };
}

/** The page, live: its scripts run in a sandbox with no access to Dada. */
export function livePage(html: string, label: string, side: Side | "" = ""): string {
  return `<div class="paper rv-page${side ? ` rv-is-${side}` : ""}"><iframe sandbox="allow-scripts" title="${esc(label)}" srcdoc="${esc(html)}"></iframe></div>`;
}

/** A changed text of a page: its zone, its words before and after, and the text that stays just above. */
interface Mark {
  z: number;
  t: ChangeType;
  was: string[];
  now: string[];
  anchor: string;
}

/**
 * The small script added to each page of the comparison, inside the page's own sandbox (no same-origin:
 * it only reads and marks the page's text). It marks the changed words, tells the other page where it is
 * scrolled to, and, on the new page, shows the three buttons of the change under the pointer.
 */
function compareScript(side: Side, marks: Mark[], pick: boolean): string {
  const mine = marks.map((m) => ({ ...m, html: m.t === "mod" ? wordDiff(m.was[0] ?? "", m.now[0] ?? "", side) : "" }));
  return `<style>body{padding-bottom:130px!important}ins.dada-ins,[data-dada] ins{text-decoration:none;background:rgba(47,98,201,.13);box-shadow:inset 0 -1.5px 0 #2f62c9;border-radius:2px;color:inherit}
del.dada-del,[data-dada] del{text-decoration:none;background:rgba(139,137,132,.26);border-radius:2px;color:inherit}
.dada-all{background-color:${side === "now" ? "rgba(47,98,201,.13)" : "rgba(139,137,132,.26)"}!important}
.dada-gone{display:table;margin:8px 0;padding:3px 10px;border-radius:6px;border:1px dashed rgba(139,137,132,.7);color:#8b8984;background:rgba(139,137,132,.08);font:500 13px/1.5 system-ui,sans-serif}
.dada-act{position:absolute;z-index:2147483647;display:none;gap:2px;padding:2px;background:#fff;border:1px solid #e4e2dd;border-radius:8px;box-shadow:0 4px 14px rgba(0,0,0,.12);font:500 12px system-ui,sans-serif;transform-origin:0 0;white-space:nowrap}.dada-act.on{display:flex}
.dada-act button{all:unset;display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 8px;border-radius:5px;color:#5f5e5a;cursor:pointer}
.dada-act button:hover{background:#f1f0ec;color:#1f1e1c}.dada-act button.on.ok{background:#1f1e1c;color:#fff}.dada-act button.on.fb{background:#e9f0fd;color:#2f62c9}.dada-act button.on.no{background:#f1f0ec;color:#1f1e1c}
.dada-off{opacity:.4}</style>
<script>(function(){var NOW=${side === "now"},PICK=${pick},K=1,M=${JSON.stringify(mine).replace(/</g, "\\u003c")};function norm(s){return (s||"").replace(/\\s+/g," ").trim()}
var first={},pins={},els={},picked={},cur=0,quiet=0;
function find(text){var want=norm(text);if(!want)return null;var all=document.body.getElementsByTagName("*"),best=null,len=1e9,part=null,plen=1e9;
for(var i=0;i<all.length;i++){var el=all[i];if(/^(SCRIPT|STYLE)$/.test(el.tagName)||el.className==="dada-gone")continue;var t=norm(el.textContent);
if(t===want&&t.length<=len){best=el;len=t.length}else if(!best&&t.length<plen&&t.indexOf(want.slice(0,60))>=0){part=el;plen=t.length}}
return best?{el:best,whole:true}:part?{el:part}:null}
function mark(el,z){el.setAttribute("data-dada","");if(!first[z])first[z]=el;(els[z]=els[z]||[]).push(el);if(PICK){el.addEventListener("mouseenter",function(){open(z)});el.addEventListener("click",function(){open(z)})}}
function show(at,html,z){if(!at)return;if(!at.el.children.length)at.el.innerHTML=html||(NOW?'<ins class="dada-ins">'+at.el.innerHTML+'</ins>':'<del class="dada-del">'+at.el.innerHTML+'</del>');else if(at.whole)at.el.classList.add("dada-all");mark(at.el,z)}
function run(){if(!document.body)return;M.forEach(function(m){
if(m.t==="mod")show(find((NOW?m.now:m.was)[0]),m.html,m.z);
else if((m.t==="add")===NOW)(NOW?m.now:m.was).forEach(function(x){show(find(x),"",m.z)});
else if(NOW){var at=find(m.anchor),box=document.createElement("div");box.className="dada-gone";box.textContent="${tr("Retiré")}";
if(at&&at.el.parentNode&&at.el!==document.body)at.el.parentNode.insertBefore(box,at.el.nextSibling);else document.body.insertBefore(box,document.body.firstChild);mark(box,m.z)}});
if(!PICK)return;Object.keys(first).forEach(function(z){var p=document.createElement("span");p.className="dada-act";
[["ok","\\u2713 ${tr("Accepter")}"],["fb","${tr("Commenter")}"],["no","\\u2715 ${tr("Rejeter")}"]].forEach(function(b){var x=document.createElement("button");x.className=b[0]+(b[0]==="ok"?" on":"");x.textContent=b[1];x.onclick=function(){parent.postMessage({type:"dada-set",n:+z,pick:b[0]},"*")};p.appendChild(x)});
document.body.appendChild(p);pins[z]=p});open(cur)}
function open(z){cur=z;Object.keys(pins).forEach(function(k){pins[k].classList.toggle("on",+k===z||(picked[k]||"ok")!=="ok")});place()}
function place(){Object.keys(pins).forEach(function(z){if(!pins[z].classList.contains("on"))return;var el=first[z],rg=document.createRange();rg.selectNodeContents(el);var rs=rg.getClientRects(),r=rs.length?rs[rs.length-1]:el.getBoundingClientRect(),w=pins[z].offsetWidth/K,h=pins[z].offsetHeight/K;
var x=r.right+12,y=r.top+r.height/2-h/2;if(x+w>innerWidth-8){x=Math.max(4,Math.min(r.left,innerWidth-8-w));y=r.bottom+4}pins[z].style.transform="scale("+1/K+")";pins[z].style.left=(x+scrollX)+"px";pins[z].style.top=(y+scrollY)+"px"})}
function room(){return document.documentElement.scrollHeight-innerHeight}
addEventListener("resize",place);
addEventListener("scroll",function(){if(Date.now()>quiet&&room()>0)parent.postMessage({type:"dada-scroll",at:scrollY/room()},"*")},{passive:true});
if(document.readyState!=="loading")setTimeout(run,60);else addEventListener("DOMContentLoaded",function(){setTimeout(run,60)});
addEventListener("message",function(e){var d=e.data;if(!d||e.source!==parent)return;
if(d.type==="dada-scale"){K=d.k||1;place()}
else if(d.type==="dada-scroll"){quiet=Date.now()+150;scrollTo({top:d.at*room(),behavior:"instant"})}
else if(d.type==="dada-pick"){picked[d.n]=d.pick;(els[d.n]||[]).forEach(function(el){el.classList.toggle("dada-off",d.pick!=="ok")});if(pins[d.n]){[].forEach.call(pins[d.n].children,function(b){b.classList.toggle("on",b.classList.contains(d.pick))});open(cur)}}
else if(d.type==="dada-zone"&&first[d.n]){first[d.n].scrollIntoView({block:"center",behavior:"smooth"});open(d.n)}});})();<\/script>`;
}

/** The two pages side by side, each as it looks, with its own marks. */
function pagePair(before: string, after: string, show: (html: string) => string, marks: Mark[] = [], pick = false): string {
  const side = (html: string, s: Side, label: string) => {
    const script = compareScript(s, marks, pick && s === "now");
    const at = html.toLowerCase().lastIndexOf("</body>");
    const withMarks = at < 0 ? `${html}${script}` : `${html.slice(0, at)}${script}${html.slice(at)}`;
    return `<div class="pane rv-wide"><span>${label}</span>${livePage(show(withMarks), label, s)}</div>`;
  };
  return `${side(before, "was", tr("Avant"))}${side(after, "now", tr("Après"))}`;
}

/** What the two pages do not show well (changed pictures, words held by scripts), folded in one line. */
const detailOf = (...parts: string[]): string => {
  const inside = parts.join("");
  return inside ? tr`<details class="rv-about"><summary>Détail des changements</summary>${inside}</details>` : "";
};

/**
 * A page is reviewed as it looks: the proposed page alone, then, to compare, the page in place and the
 * proposed one side by side, with the changed words marked in place, grouped in zones under the page's headings.
 */
export function pageReview(before: string, after: string, buttons = true, show: (html: string) => string = (h) => h): Review {
  // The page's visible text is the same, but the page changed: its words may live in its scripts.
  if (before !== after && pageText(before).join("\n") === pageText(after).join("\n")) return codeReview(before, after, show);
  const t = textReview(pageText(before).join("\n"), pageText(after).join("\n"), { unit: "texte", units: "textes", partial: false });
  // Zones: the changes under one heading make one zone; without headings, each change is its own zone.
  const zones: Change[][] = [];
  for (const c of t.changes) {
    const last = zones.at(-1);
    if (last && c.group && last[0]!.group === c.group) last.push(c);
    else zones.push([c]);
  }
  const changes: Change[] = zones.map((items, i) => {
    const first = items[0]!;
    const types = new Set(items.map((c) => c.type));
    const shown = items.slice(0, 3).map((c) => `<span class="rv-line">${c.html ?? esc(c.detail)}</span>`).join("");
    return {
      key: `z${i + 1}`,
      n: i + 1,
      type: types.size === 1 ? first.type : "mod",
      group: "",
      label: first.group || (first.type === "mod" ? tr("Texte modifié") : first.type === "add" ? tr("Texte ajouté") : tr("Texte retiré")),
      detail: zoneDetail(items),
      html: `${shown}${items.length > 3 ? tr`<span class="rv-line rv-more">et ${items.length - 3} autre${items.length > 4 ? "s" : ""}</span>` : ""}`,
      pos: first.pos,
      find: first.find,
    };
  });
  // Zones can be kept or dropped one by one when each can be undone cleanly in the HTML.
  const revertible = zones.length > 1 && zones.every((items) => revertZone(after, before, items) !== null);
  const marks: Mark[] = zones.flatMap((items, i) =>
    items.map((c) => ({
      z: i + 1,
      t: c.type,
      was: c.lines?.was ?? [],
      now: c.lines?.now ?? [],
      anchor: c.lines?.anchor ?? "",
    })),
  );
  const media = mediaStrip(before, after);
  const partial = revertible && !media.html;
  return {
    changes: media.html ? [...changes, mediaChange(media, changes.length + 1)] : changes,
    partial,
    clean: livePage(show(after), tr("Après")),
    about: detailOf(media.html),
    body: pagePair(before, after, show, marks, partial && buttons),
    merge: (keep) => {
      if (!partial) return after;
      let out = after;
      zones.forEach((items, i) => {
        if (keep.has(`z${i + 1}`)) return;
        out = revertZone(out, before, items) ?? out;
      });
      return out;
    },
  };
}

/**
 * A page whose shown text does not change in its HTML: the changes are in its scripts (data drawn in the
 * browser) or only in its code and style. The two pages stand side by side; above them, one line says where
 * the changes are, with the texts and images held by the scripts compared one by one.
 */
function codeReview(before: string, after: string, show: (html: string) => string): Review {
  const words = (h: string) => scriptText(h).filter((l) => !l.startsWith("Image : ")).join("\n");
  const t = textReview(words(before), words(after), { unit: "texte", units: "textes", partial: false });
  const media = mediaStrip(before, after);
  const changes = media.html ? [...t.changes, mediaChange(media, t.changes.length + 1)] : t.changes;
  const onlyCode = tr("Le texte ne change pas : seuls le code ou la mise en forme changent.");
  return {
    changes: changes.length ? changes : [{ key: "code", n: 1, type: "mod", group: "", label: tr("Code de la page"), detail: onlyCode, pos: 0 }],
    partial: false,
    clean: livePage(show(after), tr("Après")),
    about: changes.length ? detailOf(media.html, t.changes.length ? t.body : "") : `<p class="rv-about">${onlyCode}</p>`,
    body: pagePair(before, after, show),
    merge: () => after,
  };
}

/**
 * The review of one proposal, by brick. Roles have their own table and are not reviewed here.
 * `show` prepares a page's HTML for its frame (its saved data); what is compared and kept stays as sent.
 */
export function reviewOf(kind: string, before: string, after: string, buttons = true, show?: (html: string) => string): Review {
  if (kind === "page") return pageReview(before, after, buttons, show);
  if (kind === "deck") return deckReview(before, after);
  if (kind === "write") return textReview(before, after, { unit: "paragraphe", units: "paragraphes", partial: true });
  if (kind === "skill") return textReview(before, after, { unit: "ligne", units: "lignes", partial: true });
  return textReview(before, after, { unit: "ligne", units: "lignes", partial: false });
}

/** "7 changements · 3 ajouts · 2 retraits · 2 modifiés", each word in the style of its mark. */
export function statsLine(changes: Change[], unit = "changement"): string {
  const n = (t: ChangeType) => changes.filter((c) => c.type === t).length;
  const parts = [`<b>${plural(changes.length, `1 ${unit}`, `${unit}s`)}</b>`];
  if (n("add")) parts.push(tr`<ins>${n("add")} ajout${n("add") > 1 ? "s" : ""}</ins>`);
  if (n("del")) parts.push(tr`<del>${n("del")} retrait${n("del") > 1 ? "s" : ""}</del>`);
  if (n("mod")) parts.push(tr`<span>${n("mod")} modifié${n("mod") > 1 ? "s" : ""}</span>`);
  return parts.join("");
}
