import type { LibraryClient } from "./library.js";

/**
 * Tells Dada Page that this agent is working on a page or deck right now, so people who have it
 * open see "<agent> travaille ici". Fire and forget: never slows down or breaks a tool.
 */
export function workingOn(library: LibraryClient | undefined, ref: string | undefined, doing: "reading" | "writing"): void {
  if (!library || !ref) return;
  library.core("POST", "/presence", { ref, doing }).catch(() => undefined);
}
