import { makeTr } from "../../core/src/lang/tag.js";
import { EN } from "./en.js";

/**
 * The editor's language: English, unless the person picked French in Dada Page (Settings > Profile > Appearance).
 * The library keeps that choice in this browser. French is written in the code, English is in en.ts: see
 * core/src/lang/tag.js. Read once, when the page opens.
 */
function chosen(): "en" | "fr" {
  try {
    return localStorage.getItem("dada-lang") === "fr" ? "fr" : "en";
  } catch {
    return "en";
  }
}
export const LANG = chosen();
/** For dates and numbers. */
export const LOCALE = LANG === "fr" ? "fr-FR" : "en-GB";
export const tr = makeTr(LANG === "fr" ? null : EN);
