import { z } from "zod";
import type { ArtifactServerClient } from "./artifact-server.js";
import type { LibraryClient, LibraryEntry } from "./library.js";

/**
 * Agents tend to publish a new page each time instead of a new version of the one that exists.
 * Before a new page or deck, we look for one with the same name in the same place. If there is one,
 * the agent is sent back to it, unless the person asked for a separate copy (new_page: true).
 */

export const newPageField = z
  .boolean()
  .optional()
  .describe("true only when the person asked for a separate copy. Otherwise a page with the same name in the same folder is changed through its page_id, not published again.");

const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

/** True when `folder` (a path like "Projet/Sous-dossier", or a folder id) names the folder of `item`. */
function sameFolder(item: LibraryEntry, folder: string | undefined): boolean {
  if (!folder) return item.folder_id === null;
  if (item.folder_id === folder) return true;
  return norm(item.path.join("/")) === norm(folder.replace(/^\/+|\/+$/g, ""));
}

export interface Twin {
  page_id: string;
  title: string;
  path: string[];
  url: string;
}

/** A page or deck with the same name in the same folder, if any. Best effort: null on any error. */
export async function findTwin(
  input: { title: string; folder?: string; kind: "page" | "deck" },
  library: LibraryClient | undefined,
  client: ArtifactServerClient,
): Promise<Twin | null> {
  const wanted = norm(input.title);
  if (!wanted) return null;
  try {
    if (library) {
      const { items } = await library.tree();
      const twin = items.find((i) => (i.kind === "page" || i.kind === "deck") && i.ref && norm(i.title) === wanted && sameFolder(i, input.folder));
      return twin ? { page_id: twin.ref!, title: twin.title, path: twin.path, url: twin.url } : null;
    }
    // Without the library: the most recent pages, by name only.
    const pages = await client.listPages(100);
    const twin = pages.find((p) => norm(p.name) === wanted);
    return twin ? { page_id: twin.pageId, title: twin.name, path: [], url: "" } : null;
  } catch {
    return null;
  }
}

/** What the agent reads when it was about to make a duplicate. */
export function twinMessage(twin: Twin, kind: "page" | "deck"): string {
  const where = twin.path.length ? ` in ${twin.path.join(" / ")}` : "";
  const how =
    kind === "deck"
      ? `call read_deck with deck_id ${twin.page_id}, then edit_deck`
      : `call publish_page again with page_id ${twin.page_id}`;
  return (
    `Not published: "${twin.title}" already exists${where} (page_id ${twin.page_id}). ` +
    `To change it, ${how}: it becomes a new version behind the same link, and people see your draft live on the page. ` +
    `Only if the person asked for a separate copy, call again with new_page: true (better with another title).`
  );
}
