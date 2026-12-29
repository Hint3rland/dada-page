/** "aujourd'hui à 11:26", "hier à 14:02", "le 3 déc. à 09:10": shared by the server and the pages' scripts (see page-views-routes.ts). */
export function whenWords(iso, locale, timeZone, now = Date.now()) {
  const fr = locale.startsWith("fr");
  const day = (t) => new Date(t).toLocaleDateString("en-CA", { timeZone });
  const at = new Date(iso);
  const time = at.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", timeZone });
  const year = day(at).slice(0, 4) === day(now).slice(0, 4) ? undefined : "numeric";
  const date = at.toLocaleDateString(locale, { day: "numeric", month: "short", year, timeZone });
  const words = day(at) === day(now) ? (fr ? "aujourd'hui" : "today") : day(at) === day(now - 86400000) ? (fr ? "hier" : "yesterday") : fr ? `le ${date}` : `on ${date}`;
  return `${words} ${fr ? "à" : "at"} ${time}`;
}
