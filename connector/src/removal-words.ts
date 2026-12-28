/**
 * The words of the question "delete this?", in both languages: on the card (ui/decision-card.ts), and in the
 * question an app without cards asks by itself. They come from what core found, never from the agent: the person
 * must read what really goes, and whether it can come back.
 */
export interface RemovalAsked {
  /** "delete": to the archives. "empty": out of the archives, for good. */
  kind: "delete" | "empty";
  entries: { title: string; kind: string; path: string[]; pages: number }[];
  /** All the pages that go, those of the folders included. */
  pages: number;
}
type Say = (en: string, fr: string) => string;

const KINDS: Record<string, [en: string, fr: string]> = {
  project: ["project", "projet"],
  folder: ["folder", "dossier"],
  page: ["Web page", "page Web"],
  deck: ["Deck", "Deck"],
  write: ["Doc", "Doc"],
  sheet: ["Sheet", "Sheet"],
  board: ["Canvas", "Canvas"],
};
const pagesOf = (n: number, say: Say) => (n ? say(`${n} page${n > 1 ? "s" : ""}`, `${n} page${n > 1 ? "s" : ""}`) : say("empty", "vide"));
const holds = (kind: string) => kind === "project" || kind === "folder";

export function removalQuestion({ kind, entries }: RemovalAsked, say: Say): string {
  const n = entries.length;
  const [first] = entries;
  if (kind === "empty") return n === 1 ? say(`Erase “${first!.title}” for good?`, `Effacer « ${first!.title} » pour toujours ?`) : say(`Erase these ${n} items for good?`, `Effacer ces ${n} éléments pour toujours ?`);
  if (n > 1) return say(`Delete these ${n} items?`, `Supprimer ces ${n} éléments ?`);
  return first!.kind === "project" ? say(`Delete the project “${first!.title}”?`, `Supprimer le projet « ${first!.title} » ?`) : say(`Delete “${first!.title}”?`, `Supprimer « ${first!.title} » ?`);
}

/** What kind of thing it is, how much it holds, where it is. */
export function removalDetail(e: RemovalAsked["entries"][number], say: Say): string {
  const kind = KINDS[e.kind];
  return [kind ? say(...kind) : "", holds(e.kind) ? pagesOf(e.pages, say) : "", e.path.join(" / ")].filter(Boolean).join(" · ");
}

/** What a yes does, and whether it can be undone. */
export function removalEffect({ kind, entries, pages }: RemovalAsked, say: Say): string {
  const folders = entries.some((e) => holds(e.kind));
  const count = folders && pages && entries.length > 1 ? say(`${pagesOf(pages, say)} in all. `, `${pagesOf(pages, say)} en tout. `) : "";
  return count + (kind === "empty" ? say("Nobody can bring it back.", "Personne ne pourra revenir en arrière.") : say("It goes to the archives. You can bring it back.", "Direction les archives. Tu pourras restaurer."));
}
