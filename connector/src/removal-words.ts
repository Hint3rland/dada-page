/**
 * The words of the question "delete this?", in both languages: on the card (ui/decision-card.ts), and in the
 * question an app without cards asks by itself. They come from what core found, never from the agent: the person
 * must read what really goes, and whether it can come back.
 */
export interface RemovalAsked {
  /** "delete": to the archives. "empty": out of the archives, for good. */
  kind: "delete" | "empty";
  /** `media`: the photos and videos a folder holds. They go to the archives with it; emptying never erases them. */
  entries: { title: string; kind: string; path: string[]; pages: number; media?: number }[];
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
  workflow: ["Workflow", "Workflow"],
};
const pagesOf = (n: number) => `${n} page${n > 1 ? "s" : ""}`;
const mediaOf = (n: number, say: Say) => (n > 1 ? say(`${n} photos and videos`, `${n} photos et vidéos`) : say("1 photo or video", "1 photo ou vidéo"));
const held = (pages: number, media: number, say: Say) => [pages ? pagesOf(pages) : "", media ? mediaOf(media, say) : ""].filter(Boolean).join(" · ") || say("empty", "vide");
const holds = (kind: string) => kind === "project" || kind === "folder";

export function removalQuestion({ kind, entries }: RemovalAsked, say: Say): string {
  const n = entries.length;
  const [first] = entries;
  if (kind === "empty" && n === 1 && first!.media) return say(`Erase the pages of “${first!.title}” for good?`, `Effacer les pages de « ${first!.title} » pour toujours ?`);
  if (kind === "empty") return n === 1 ? say(`Erase “${first!.title}” for good?`, `Effacer « ${first!.title} » pour toujours ?`) : say(`Erase these ${n} items for good?`, `Effacer ces ${n} éléments pour toujours ?`);
  if (n > 1) return say(`Delete these ${n} items?`, `Supprimer ces ${n} éléments ?`);
  return first!.kind === "project" ? say(`Delete the project “${first!.title}”?`, `Supprimer le projet « ${first!.title} » ?`) : say(`Delete “${first!.title}”?`, `Supprimer « ${first!.title} » ?`);
}

/** What kind of thing it is, how much it holds, where it is. */
export function removalDetail(e: RemovalAsked["entries"][number], say: Say): string {
  const kind = KINDS[e.kind];
  return [kind ? say(...kind) : "", holds(e.kind) ? held(e.pages, e.media ?? 0, say) : "", e.path.join(" / ")].filter(Boolean).join(" · ");
}

/** What a yes does, and whether it can be undone. */
export function removalEffect({ kind, entries, pages }: RemovalAsked, say: Say): string {
  const folders = entries.some((e) => holds(e.kind));
  const media = entries.reduce((sum, e) => sum + (e.media ?? 0), 0);
  const count = folders && entries.length > 1 && (pages || media) ? say(`${held(pages, media, say)} in all. `, `${held(pages, media, say)} en tout. `) : "";
  if (kind === "empty" && media) return count + say("Nobody can bring the pages back. Photos and videos stay in the archives, in their folder.", "Personne ne pourra récupérer les pages. Les photos et vidéos restent dans les archives, dans leur dossier.");
  return count + (kind === "empty" ? say("Nobody can bring it back.", "Personne ne pourra revenir en arrière.") : say("It goes to the archives. You can bring it back.", "Direction les archives. Tu pourras restaurer."));
}
