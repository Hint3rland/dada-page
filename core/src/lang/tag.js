/**
 * Interface texts. French is written in the code; English comes from a dictionary keyed by the French text.
 * One small function, used by core and sent as is to the browser (/id/lang.js), so it stays plain JavaScript.
 *
 *   tr("Annuler")                              -> "Cancel"
 *   tr`<p>Expire le ${date}.</p>`              -> `<p>Expires on ${date}.</p>`
 *
 * With a template, only what is written in the code is translated, piece by piece between the tags (and the
 * attributes people read). What comes in ${…} is a name, a title or a date: it is put back untouched, so nothing a
 * person wrote is ever translated. In the dictionary those places are {0}, {1}… and the English may move or drop them.
 * The question of an onsubmit="return confirm('…')" is translated too: its English must have no straight quote.
 * A French word with two meanings says which one after a bar: tr("Modèle|role").
 */
export function makeTr(dict) {
  const ATTR = /(\s(?:title|aria-label|placeholder|alt|data-tip|data-label|data-title|data-confirm|label)=)(?:"([^"]*)"|'([^']*)')/g;
  const HOLE = /\u0001(\d+)\u0002/g;
  const ready = new WeakMap();
  const say = (raw) => {
    const text = raw.trim();
    if (!text) return raw;
    const holes = [];
    const key = text.replace(HOLE, (_, n) => `{${holes.push(n) - 1}}`);
    if (!Object.hasOwn(dict, key)) return raw;
    const start = raw.indexOf(text);
    const out = dict[key].replace(/\{(\d+)\}/g, (_, n) => `\u0001${holes[n]}\u0002`);
    return raw.slice(0, start) + out + raw.slice(start + text.length);
  };
  const sayHtml = (raw) =>
    raw
      .split(/(<(?:script|style|svg)\b[\s\S]*?<\/(?:script|style|svg)>|<[^<>]*>)/)
      .map((part, i) =>
        i % 2 === 0
          ? say(part)
          : /^<(script|style|svg)\b/.test(part)
            ? part
            : part
                .replace(ATTR, (_, name, a, b) => (a !== undefined ? `${name}"${say(a)}"` : `${name}'${say(b)}'`))
                .replace(/confirm\('((?:\\.|[^'\\])*)'\)/g, (_, question) => `confirm('${say(question)}')`),
      )
      .join("");
  const bare = (text) => text.replace(/^([^|<>]+)\|[a-z]+$/, "$1");
  return (text, ...values) => {
    if (typeof text === "string") {
      if (!dict) return bare(text);
      return Object.hasOwn(dict, text.trim()) ? say(text) : text.includes("<") ? sayHtml(text) : bare(text);
    }
    if (!dict) return text.reduce((out, piece, i) => out + String(values[i - 1]) + piece);
    let parts = ready.get(text);
    if (!parts) {
      const raw = text.reduce((out, piece, i) => `${out}\u0001${i - 1}\u0002${piece}`);
      const whole = say(raw);
      parts = (whole !== raw || !raw.includes("<") ? whole : sayHtml(raw)).split(HOLE);
      ready.set(text, parts);
    }
    return parts.map((part, i) => (i % 2 ? String(values[Number(part)]) : part)).join("");
  };
}
