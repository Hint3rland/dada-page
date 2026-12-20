/** A document's page (tab), as stored in its "pages" array. */
export interface PageInfo {
  id: string;
  title: string;
}

/** The page shown, from the address (?p=<id>); the first page when absent. */
export function currentPageId(): string {
  return new URLSearchParams(location.search).get("p") ?? "main";
}
