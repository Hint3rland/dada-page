import type { DataItem } from "./live.ts";

/**
 * A page's saved data, for its previews.
 *
 * A living page draws its content from its shared data (`dada.data`, see live.ts). Inside the app the viewer
 * answers those calls. A preview (a proposal, a draft, an older version) is a sandboxed frame with no viewer
 * around it, so such a page used to show empty. Here the preview gets a copy of the data: the page reads it
 * as usual, and what it writes stays in the preview. Nothing is saved, and no question reaches an agent.
 */
const CLIENT = String.raw`(function (items) {
  if (window.dada && window.dada.__dada) return;
  var me = { id: "preview", name: "" };
  function fail(code, message) {
    var e = new Error(message);
    e.name = "DadaError";
    e.code = code;
    return Promise.reject(e);
  }
  function opts(o) { return o || {}; }
  function copy(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }
  function find(key, o) {
    var scope = opts(o).scope, owner = opts(o).owner || (scope && scope !== "shared" ? me.id : null);
    return items.filter(function (it) {
      return it.key === key && (!scope || it.scope === scope) && (!owner || (it.owner && it.owner.id === owner));
    })[0] || null;
  }
  function remove(key, scope) {
    var before = items.length;
    items = items.filter(function (it) { return !(it.key === key && it.scope === scope && (scope === "shared" || (it.owner && it.owner.id === me.id))); });
    return items.length < before;
  }
  window.dada = {
    __dada: 1,
    available: true,
    preview: true,
    use: function (c) {
      var asked = Array.isArray(c) ? c : [c || "data"];
      return Promise.resolve({ available: true, granted: asked.filter(function (x) { return x === "data"; }), me: me, offers: { data: true, agent: false, ai: false } });
    },
    me: function () { return me; },
    data: {
      get: function (key, o) { var it = find(key, o); return Promise.resolve(it ? copy(it.value) : undefined); },
      item: function (key, o) { return Promise.resolve(copy(find(key, o))); },
      list: function (prefix, o) {
        var scope = opts(o).scope;
        return Promise.resolve(copy(items.filter(function (it) { return it.key.indexOf(prefix || "") === 0 && (!scope || it.scope === scope); })));
      },
      set: function (key, value, o) {
        var scope = opts(o).scope || "shared";
        remove(key, scope);
        var it = { key: key, scope: scope, value: copy(value === undefined ? null : value), owner: scope === "shared" ? null : me, updated_by: { id: me.id, name: "", agent: false }, updated_at: new Date().toISOString(), seq: 0 };
        items.push(it);
        return Promise.resolve(copy(it));
      },
      delete: function (key, o) { return Promise.resolve({ deleted: remove(key, opts(o).scope || "shared") }); },
      watch: function () { return function () {}; }
    },
    agent: {
      ask: function () { return fail("preview", "This is a preview."); },
      requests: function () { return Promise.resolve([]); },
      onAnswer: function () { return function () {}; }
    },
    ai: { complete: function () { return fail("not_configured", "This is a preview."); } }
  };
})`;

/** The page with a copy of its data, first in its head. Pages that never call `dada` stay as they are. */
export function withPageData(html: string, read: () => DataItem[]): string {
  if (!/\bdada\b/.test(html)) return html;
  // Private values stay out: a draft nobody has kept yet has no reason to read them.
  const items = read().filter((it) => it.scope !== "private");
  const data = JSON.stringify(items).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  const tag = `<script>${CLIENT}(${data});</script>`;
  const at = /<head(\s[^>]*)?>/i.exec(html) ?? /^\s*<!doctype[^>]*>/i.exec(html);
  if (!at) return tag + html;
  const end = at.index + at[0].length;
  return html.slice(0, end) + tag + html.slice(end);
}
