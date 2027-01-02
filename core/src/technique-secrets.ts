import { TechniqueError } from "./technique-fields.ts";

/**
 * Keys and passwords in the texts of a technique: the whole team reads them, so they are never saved.
 *
 * This is a safety net: it cannot know every key. There is no way around it, so it must not stop ordinary work: a shape
 * key, a sort key, the key of a Figma file, a colour token or a path is no secret. In doubt, it lets through.
 * A file can be long, and anyone can send one: no pattern reads the same place many times.
 */

/** What a key looks like by itself. Capitals count. */
const KEYS = new RegExp(
  [
    /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----/,
    /\bsk-(?:ant|proj|svcacct|admin)-[\w-]{20,}/,
    /\b(?:sk|rk|pk)[-_](?:[a-z0-9]{1,20}[-_]){0,6}[A-Za-z0-9]{20,}/,
    /\bgh[pousr]_[A-Za-z0-9]{30,}/,
    /\bgithub_pat_\w{20,}/,
    /\bAKIA[0-9A-Z]{16}\b/,
    /\bxox[abpr]-[\w-]{10,}/,
    /\bAIza[\w-]{30,}/,
    /\bSG\.[\w-]{16,100}\.[\w-]{20,}/,
    // Three parts with dots, and the numbered keys of chat robots.
    /(?<![\w-])eyJ[\w-]{10,4000}\.eyJ[\w-]{10,4000}\./,
    /(?<!\d)\d{8,10}:[\w-]{35}(?![\w-])/,
    /\b[Bb]earer\s{1,20}(?=[\w.~+/-]{0,200}\d)[\w.~+/-]{20,}/,
    // In an address: https://name:password@…
    /:\/\/[^\s:/@]{1,200}:[^\s:/@<>{}$[\]]{6,200}@/,
  ]
    .map((k) => k.source)
    .join("|"),
);

/** The names that open something. Any other « key » is not looked at; a « token » is, more closely. */
const NAMES = [
  String.raw`(?:api|access|secret|private|auth|signing|service|master|openai|anthropic|claude|stripe|aws|google|gemini|replicate|fal|runway|mistral|hf)[ _-]?key`,
  String.raw`(?:api|access|secret|private|auth|refresh|session|bearer|bot)[ _-]?token`,
  String.raw`cl[eé] (?:d['’]|de l['’])?api`,
  String.raw`secret|password|passwd|mot[ _]de[ _]passe`,
].join("|");
/** A name, then its value: `API_KEY=…`, `"token": "…"`, or on a command line `--api-key …`, `--token=…`. In quotes, or a bare word. */
const GIVEN = new RegExp(
  String.raw`(?:(?<name>${NAMES}|token)["']?\s{0,20}[:=]\s{0,20}|(?<flag>(?<![\w-])--[\w-]{0,40}(?:${NAMES}|token))(?:\s{1,20}|=))(?:(?<q>["'])(?<quoted>[^"'\s<>{}$[\]]{12,})\k<q>|(?<bare>[\w+/=.:~-]{12,200})(?<call>[([])?)`,
  "gi",
);
/** A token by this name is surely one: in capitals, as the option itself, or with what it opens. Else it may be a colour or a size. */
const SURE = [/TOKEN$/, /^--token$/i, new RegExp(`(?:${NAMES})$`, "i")];

const WORD = /^(?:[A-Za-z]+(?:\d+[A-Za-z]{0,3})?|\d+[A-Za-z]{0,3}|)$/;
/** Letters and digits mixed as only a machine does it. `assets/3d/lighting`, `heading2xl` or `RENDER_2D_KEY` are words. */
const mixed = (value: string) => (value.match(/\d[A-Za-z]/g)?.length ?? 0) >= 2 && !value.split(/[^A-Za-z0-9]/).every((part) => WORD.test(part));
/** A value read from somewhere: `load_key_2()`, `config_2.token`, `process.env.RENDER_2D_KEY`. */
const isCode = (bare: string, call: boolean) => call || (bare.includes(".") && bare.split(".").every((part) => /^[A-Za-z_]\w*$/.test(part) && !mixed(part)));

/** Without the full stop or the colon of the sentence around it. */
function withoutStop(bare: string): string {
  let end = bare.length;
  while (end > 0 && ".:".includes(bare[end - 1]!)) end--;
  return bare.slice(0, end);
}
/** Where something is, not what it is: an address, `~/.ssh/id_2`, `/run/secrets/db1`. */
const isPlace = (value: string) => /^(?:\w+:\/\/|~\/|\.{1,2}\/)/.test(value) || (value.startsWith("/") && !mixed(value));

function isSecret(g: Record<string, string | undefined>): boolean {
  const value = g.quoted ?? withoutStop(g.bare!);
  if (value.length < 12 || isPlace(value) || (g.bare && isCode(value, Boolean(g.call)))) return false;
  if (!SURE.some((name) => name.test(g.name ?? g.flag!))) return value.length >= 16 && mixed(value);
  return Boolean(g.quoted) || (/\d/.test(value) && /[A-Za-z]/.test(value));
}

/** Where the first key is. */
function findSecret(body: string): number | null {
  const key = KEYS.exec(body);
  GIVEN.lastIndex = 0;
  for (let m = GIVEN.exec(body); m; m = GIVEN.exec(body)) {
    if (key && key.index <= m.index) break;
    if (isSecret(m.groups!)) return m.index;
    // A name may stand in the value of another one: read on from there.
    const { quoted, bare, call } = m.groups!;
    GIVEN.lastIndex -= quoted ? quoted.length + 1 : bare!.length + (call?.length ?? 0);
  }
  return key?.index ?? null;
}

/** The line of a text where something was found. */
export const lineOf = (body: string, found: number) => body.slice(0, found).split("\n").length;

/** A text of a technique, and where it is. */
export type Said = readonly [where: string, body: string | null];

/** Nothing is saved when one of these texts holds a key, whatever the agent says. `above`: the lines before these, in a file read piece by piece. */
export function refuseSecrets(said: Said[], above = 0): void {
  for (const [where, body] of said) {
    const found = body ? findSecret(body) : null;
    if (found !== null) throw new TechniqueError(422, `Nothing was saved. ${where}${above || body!.includes("\n") ? `, line ${above + lineOf(body!, found)},` : ""} holds what looks like a key or a password, and the whole team would read it. Take it out, and read it from the environment instead.`, "secret");
  }
}
