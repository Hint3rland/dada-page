import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import type { Request } from "express";
import { makeTr, type Tr } from "./tag.js";

/**
 * The language of core's pages, messages and e-mails: English, unless the person picked French in
 * Settings > Profile > Appearance. The library keeps that choice in the cookie dada-lang.
 * Agents and the server's own work (nightly jobs) have no cookie: they get English.
 */
export type Lang = "en" | "fr";
export const LANG_COOKIE = "dada-lang";

const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
export const EN = JSON.parse(read("./en.json")) as Record<string, string>;
/** Texts of the Sheet, Canvas, Médias and tab bar scripts. */
export const EN_APPS = JSON.parse(read("./en-apps.json")) as Record<string, string>;

/** For an extension of core (DADA_EXTENSIONS) that has its own screens: its French texts and their English. Core's own texts win. */
export function addEnglish(texts: Record<string, string>): void {
  for (const [fr, en] of Object.entries(texts)) EN[fr] ??= en;
}

const scope = new AsyncLocalStorage<Lang>();
let fallback: Lang = "en";
/** For the tests, which read the French texts. */
export const setDefaultLang = (lang: Lang) => void (fallback = lang);
export const withLang = <T>(lang: Lang, run: () => T): T => scope.run(lang, run);
export const lang = (): Lang => scope.getStore() ?? fallback;
/** For dates and numbers. */
export const locale = (): string => (lang() === "fr" ? "fr-FR" : "en-GB");

export function langOf(req: Pick<Request, "headers">): Lang {
  const found = /(?:^|;\s*)dada-lang=(fr|en)(?:;|$)/.exec(req.headers.cookie ?? "")?.[1];
  return (found as Lang | undefined) ?? fallback;
}

const say: Record<Lang, Tr> = { en: makeTr(EN), fr: makeTr(null) };
const sayApps: Record<Lang, Tr> = { en: makeTr(EN_APPS), fr: say.fr };

export const tr = ((text: string & TemplateStringsArray, ...values: unknown[]) => say[lang()](text, ...values)) as Tr;
/** A static page of one of the apps (sheet.html, board.html, mediatheque.html). */
export const trPage = (html: string): string => sayApps[lang()](html).replace('<html lang="fr">', `<html lang="${lang()}">`);

const TAG_SOURCE = read("./tag.js").replace("export function makeTr", "function makeTr");
/** `tr` and `LOCALE` for a browser script, in the language of the request. */
export function browserTr(): string {
  const l = lang();
  return `${TAG_SOURCE}\nconst tr = makeTr(${l === "fr" ? "null" : JSON.stringify(EN_APPS).replaceAll("<", "\\u003c")});\nconst LOCALE = "${locale()}";\n`;
}

/** For labels written once at the top of a file: each text is translated when it is read, in the language of that request. */
export function live<T extends object>(labels: T): T {
  for (const [key, value] of Object.entries(labels)) {
    if (value && typeof value === "object") live(value as object);
    else if (typeof value === "string") Object.defineProperty(labels, key, { get: () => tr(value), enumerable: true, configurable: true });
  }
  return labels;
}

/** The scripts written as one block (tab bar, avatars, export menu…): each French text of en-scripts.json, as it is in the script, and its English. */
export const EN_SCRIPTS = Object.entries(JSON.parse(read("./en-scripts.json")) as Record<string, string>).sort((a, b) => b[0].length - a[0].length);
const scripts = new Map<string, string>();
export function trScript(source: string): string {
  if (lang() === "fr") return source;
  let out = scripts.get(source);
  if (out === undefined) {
    out = EN_SCRIPTS.reduce((text, [fr, en]) => text.replaceAll(fr, () => en), source);
    scripts.set(source, out);
  }
  return out;
}
/** They depend on the person's language: a shared cache must not keep them, and a change of language asks for them again. */
export const SCRIPT_CACHE = { "Cache-Control": "private, max-age=300", Vary: "Cookie" };

/** "1.5" as people write it: a comma in French. */
export const decimal = (n: string): string => (lang() === "fr" ? n.replace(".", ",") : n);
/** An agent is stored as "Claude · pour Camille". This is how that name is shown. */
export const shownName = (stored: string): string => stored.replace(" · pour ", tr(" · pour "));
