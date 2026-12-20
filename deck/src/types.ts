/**
 * Dada Deck: a slide deck is plain data. An agent writes this data,
 * the renderer turns it into one self-contained HTML page, and the
 * page carries its own data so the agent can read it back and edit it.
 */

export const LAYOUTS = [
  "title",
  "section",
  "bullets",
  "columns",
  "quote",
  "stat",
  "image",
  "image_text",
  "html",
] as const;
export type Layout = (typeof LAYOUTS)[number];

/** The themes that ship with the tool. A team can add its own (ids like "thm_…"), stored on its server. */
export const THEMES = ["clair", "dada", "nuit", "papier"] as const;
export type ThemeName = (typeof THEMES)[number];

/**
 * A team theme, as the server gives it (core, /id/api/themes). Same shape as core's ThemeSpec.
 * Logo, image and font addresses point at the server's theme files; the renderer embeds them.
 */
export interface ThemeSpec {
  /** The built-in theme whose small details (shapes on title slides, bullets) this one keeps. */
  base: ThemeName;
  colors: { background: string; text: string; muted: string; accent: string; on_accent: string; line: string; chart?: string[] };
  fonts: {
    titles: string;
    body: string;
    title_weight?: number;
    title_tracking?: string;
    files?: { family: string; url: string; weight?: string; style?: "normal" | "italic" }[];
  };
  logo?: { url?: string; url_dark?: string; mark_url?: string; place?: "bottom-right" | "bottom-left" | "top-right" | "top-left" | "none" };
  images?: { cover?: string; pattern?: string; others?: string[] };
  guidance?: string;
}

/** The theme a deck was made with, frozen: a newer version of the theme does not change the deck by itself. */
export interface DeckTheme {
  id: string;
  name: string;
  version: number;
  spec: ThemeSpec;
}

export const LANGS = ["fr", "en"] as const;
export type Lang = (typeof LANGS)[number];

export interface Column {
  heading?: string;
  body: string;
}

export interface Slide {
  /** Stable id. Edits and comments point at it. */
  id: string;
  layout: Layout;
  /** Small label above the title. */
  kicker?: string;
  title?: string;
  subtitle?: string;
  body?: string;
  bullets?: string[];
  columns?: Column[];
  quote?: string;
  author?: string;
  /** Big number or word, for the "stat" layout. */
  value?: string;
  label?: string;
  /** https or data:image URL. */
  image?: string;
  image_alt?: string;
  caption?: string;
  image_side?: "left" | "right";
  /** Free HTML for the "html" layout. Inline styles only. */
  html?: string;
  /** Speaker notes. Shown to the presenter and to reviewers, never on the slide. */
  notes?: string;
}

export interface Deck {
  title: string;
  /** A built-in theme name, or the id of a team theme (then theme_data holds it). */
  theme: string;
  theme_data?: DeckTheme;
  lang: Lang;
  author?: string;
  slides: Slide[];
}

/** A slide as an agent sends it: the id is optional on creation. */
export type SlideInput = Omit<Slide, "id"> & { id?: string };

export interface DeckInput {
  title: string;
  theme?: string;
  theme_data?: DeckTheme;
  lang?: Lang;
  author?: string;
  slides: SlideInput[];
}

/** Changes an agent can make to an existing deck, without resending all of it. */
export type DeckOp =
  | { op: "update_slide"; id: string; fields: Partial<SlideInput> }
  | { op: "insert_slide"; after?: string | null; slide: SlideInput }
  | { op: "delete_slide"; id: string }
  | { op: "move_slide"; id: string; after?: string | null }
  | { op: "set_deck"; title?: string; theme?: string; theme_data?: DeckTheme; lang?: Lang; author?: string };
