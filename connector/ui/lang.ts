import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";

/**
 * The cards' language: English, or French when the agent app itself is in French. A card has no Dada Page session,
 * so it cannot see the choice made in the settings.
 */
let french = false;

export const say = (en: string, fr: string): string => (french ? fr : en);

/** The texts written in the card's HTML, by element id. */
export function setLang(ctx: McpUiHostContext, texts: Record<string, [en: string, fr: string]>): void {
  if (!ctx.locale) return;
  french = /^fr\b/i.test(ctx.locale);
  document.documentElement.lang = say("en", "fr");
  for (const [id, [en, fr]] of Object.entries(texts)) {
    const el = document.getElementById(id);
    // Only while the text is still the first one: a card already filled keeps what it shows.
    if (el && (el.textContent === en || el.textContent === fr)) el.textContent = say(en, fr);
  }
}
