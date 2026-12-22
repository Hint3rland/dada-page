import type { LibraryClient } from "./library.js";

/**
 * Tells Dada Page that this agent is working on a page or deck right now, so people who have it
 * open see "<agent> travaille ici". Fire and forget: never slows down or breaks a tool.
 */
export function workingOn(library: LibraryClient | undefined, ref: string | undefined, doing: "reading" | "writing"): void {
  if (!library || !ref) return;
  library.core("POST", "/presence", { ref, doing }).catch(() => undefined);
}

/**
 * The page as the agent writes it, sent by the chat card while the tool call is still being written.
 * Only for a page that exists (page_id): people who have it open see it grow.
 */
export async function streamDraft(library: LibraryClient, input: { page_id: string; html: string; done?: boolean }): Promise<number | null> {
  try {
    const r = await library.core<{ seq: number }>("POST", "/drafts/live", { ref: input.page_id, html: input.html, done: input.done === true });
    return r.seq;
  } catch {
    return null;
  }
}
