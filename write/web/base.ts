/**
 * Where the editor lives. Alone it is at the site root; in a full install it
 * sits under a path such as /write/ (the server writes it in a <base> tag).
 */
export const BASE = new URL(document.baseURI).pathname.replace(/\/$/, "");

/** An address inside the editor, e.g. url("/d/abc") → "/write/d/abc". */
export function url(path: string): string {
  return `${BASE}${path}`;
}

/** The address without the editor's own prefix. */
export function localPath(): string {
  return location.pathname.startsWith(BASE) ? location.pathname.slice(BASE.length) || "/" : location.pathname;
}
