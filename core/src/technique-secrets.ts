import { TechniqueError } from "./technique-fields.ts";

/**
 * Keys and passwords in the texts of a technique: the whole team reads them, so they are never saved.
 *
 * This is a safety net: it cannot know every key. It must not stop ordinary work either, as there is no way around
 * it: a shape key, a sort key, the key of a Figma file or a colour token is no secret.
 * A file can be long, and anyone can send one: every pattern reads it once, never again from each place.
 */

/** What a key looks like by itself. Capitals count. */
const KEYS = [
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----/,
  /\bsk-(?:ant|proj|svcacct|admin)-[\w-]{20,}/,
  /\b(?:sk|rk|pk)[-_](?:[a-z0-9]{1,20}[-_]){0,6}[A-Za-z0-9]{20,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_\w{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abpr]-[\w-]{10,}/,
  /\bAIza[\w-]{30,}/,
  // Three parts with dots, and the numbered keys of chat robots.
  /(?<![\w-])eyJ[\w-]{10,4000}\.eyJ[\w-]{10,4000}\./,
  /(?<!\d)\d{8,10}:[\w-]{35}(?![\w-])/,
  /\b[Bb]earer\s{1,20}(?=[\w.~+/-]{0,200}\d)[\w.~+/-]{20,}/,
  // In an address: https://name:password@…
  /:\/\/[^\s:/@]{1,200}:[^\s:/@<>{}$[\]]{6,200}@/,
].map((k) => k.source);

/** The names that open something. Any other key or token is looked at more closely. */
const NAMES = [
  String.raw`(?:api|access|secret|private|auth|signing|service|master|openai|anthropic|claude|stripe|aws|google|gemini|replicate|fal|runway|mistral|hf)[ _-]?key`,
  String.raw`(?:api|access|secret|private|auth|refresh|session|bearer|bot)[ _-]?token`,
  String.raw`cl[eé] (?:d['’]|de l['’])?api`,
  String.raw`secret|password|passwd|mot[ _]de[ _]passe`,
].join("|");

/** What follows a bare word when it is code: `load_key_2()`, `config_2.token`. A full stop that ends a sentence does not count. */
const CODE = String.raw`[([]|\.[A-Za-z_]{1,40}(?![A-Za-z0-9])`;
/** Between quotes, or a bare word with letters and digits. */
const VALUE = String.raw`(?:["'][^"'\s<>{}$[\]]{12,}["']|(?=[\w+/=-]{0,200}\d)(?=[\w+/=-]{0,200}[A-Za-z])(?:[\w+/=-]{12,200}(?![\w+/=-]|${CODE})|[\w+/=-]{201}))`;
/** What a machine made: a UUID, or a long run where a digit comes before a letter. `colorPrimary500` and `color-primary-500` are not. */
const MADE = String.raw`["']?(?:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|(?:[A-Za-z0-9]{1,12}[-_:]){0,4}(?=[A-Za-z0-9+/]{0,200}\d[A-Za-z])(?:[A-Za-z0-9+/]{16,200}(?![A-Za-z0-9+/]|${CODE})|[A-Za-z0-9+/]{201}))`;
const IS = String.raw`["']?\s{0,20}[:=]\s{0,20}`;

/** `TOKEN=…` in capitals is a variable of the environment. */
const EXACT = new RegExp([...KEYS, `TOKEN${IS}${VALUE}`].join("|"));
const NAMED = new RegExp(
  [
    `(?:${NAMES})${IS}${VALUE}`,
    `token${IS}${MADE}`,
    // On a command line: --api-key 9f8a…, --token="9f8a…".
    String.raw`(?<![\w-])--(?:token|[\w-]{0,40}(?:${NAMES}))(?:\s{1,20}|=)${VALUE}`,
    String.raw`(?<![\w-])--[\w-]{0,40}token\s{1,20}${MADE}`,
  ].join("|"),
  "i",
);

/** The line of a text where something was found. */
export const lineOf = (body: string, found: number) => body.slice(0, found).split("\n").length;

/** A text of a technique, and where it is. */
export type Said = readonly [where: string, body: string | null];

/** Nothing is saved when one of these texts holds a key, whatever the agent says. `above`: the lines before these, in a file read piece by piece. */
export function refuseSecrets(said: Said[], above = 0): void {
  for (const [where, body] of said) {
    const found = body ? (EXACT.exec(body) ?? NAMED.exec(body)) : null;
    if (found) throw new TechniqueError(422, `Nothing was saved. ${where}${above || body!.includes("\n") ? `, line ${above + lineOf(body!, found.index)},` : ""} holds what looks like a key or a password, and the whole team would read it. Take it out, and read it from the environment instead.`, "secret");
  }
}
