import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { embedAnnotateScript } from "../src/embed-annotate.ts";
import { DECK_HERE_SCRIPT, HERE_SCRIPT } from "../src/here.ts";
import { addEnglish, browserTr, EN, EN_APPS, EN_SCRIPTS, langOf, live, locale, shownName, tr, trPage, trScript, withLang } from "../src/lang/index.ts";
import { EN as EN_WRITE } from "../../write/web/en.ts";
import { Store } from "../src/db.ts";
import { Themes } from "../src/themes.ts";
import { navScript } from "../src/nav-script.ts";
import { page } from "../src/views.ts";

const SRC = new URL("../src/", import.meta.url);
const read = (name: string) => readFileSync(new URL(name, SRC), "utf8");
const APPS = ["sheet-app/sheet", "canvas-app/board", "canvas-app/workflow", "mediatheque-app/mediatheque"];
const FRENCH = /[éèêàçùôîûœÉÀÊ«»]|\b(le|la|les|des|du|une|et|ou|pour|dans|sur|avec|ton|ta|tes|votre|aucune?|voir|tout|pas|est|sont|au|aux|jours?|heures?|seulement|jamais)\b/i;

/** The texts a source file gives to tr, as the dictionary writes them. */
function textsOf(file: string): string[] {
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, file.endsWith(".js") ? ts.ScriptKind.JS : file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: string[] = [];
  const visit = (n: ts.Node, labels = false): void => {
    if (ts.isTaggedTemplateExpression(n) && n.tag.getText() === "tr") {
      const t = n.template;
      out.push(ts.isTemplateExpression(t) ? t.head.text + t.templateSpans.map((s, i) => `\u0001${i}\u0002${s.literal.text}`).join("") : t.text);
    }
    if (ts.isCallExpression(n) && n.expression.getText() === "tr" && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0])) out.push(n.arguments[0].text);
    // Labels written once at the top of a file.
    if (labels && ts.isStringLiteralLike(n)) out.push(n.text);
    const inLabels = labels || (ts.isCallExpression(n) && n.expression.getText() === "live");
    ts.forEachChild(n, (child) => visit(child, inLabels));
  };
  visit(source);
  return out;
}

/** What is left in French once a text is in English, holes aside. */
function leftIn(raw: string, dict: Record<string, string>): string[] {
  const numbered = (s: string) => {
    let n = 0;
    return s.trim().replace(/\u0001\d+\u0002/g, () => `{${n++}}`);
  };
  if (Object.hasOwn(dict, numbered(raw))) return [];
  const html = raw.split(/<!--[\s\S]*?-->/).join("").replace(/<(script|style|svg)\b[\s\S]*?(<\/\1>|$)/gi, "<x>");
  const parts = html.split(/(<[^<>]*>)/).flatMap((p) => (/^<[^<>]*>$/.test(p) ? [...p.matchAll(/\s(?:title|aria-label|placeholder|alt|data-tip|data-label)="([^"]*)"/g)].map((m) => m[1]!) : [p]));
  return parts.map(numbered).filter((p) => FRENCH.test(p.replace(/\{\d+\}/g, "")) && !Object.hasOwn(dict, p));
}

describe("the interface's language", () => {
  it("is English, unless the person picked French", () => {
    const asked = (cookie?: string) => langOf({ headers: { cookie } });
    expect(asked("a=1; dada-lang=en")).toBe("en");
    expect(asked("dada-lang=fr; a=1")).toBe("fr");
    expect(asked("not-dada-lang=en")).toBe("fr"); // the tests' own default, see french.ts
    expect(withLang("en", () => page({ title: "x", body: "" })).slice(0, 40)).toContain('<html lang="en">');
    expect(withLang("fr", () => page({ title: "x", body: "" })).slice(0, 40)).toContain('<html lang="fr">');
    expect(withLang("en", locale)).toBe("en-GB");
  });

  it("translates what the code wrote, never what a person wrote", () => {
    withLang("en", () => {
      expect(tr("Annuler")).toBe("Cancel");
      expect(tr`<b title="Annuler">Annuler</b> <i>${"Annuler"}</i>`).toBe('<b title="Cancel">Cancel</b> <i>Annuler</i>');
      expect(tr("Modèle|role")).toBe("Template");
      expect(tr("Un texte sans anglais")).toBe("Un texte sans anglais");
      expect(shownName("Claude · pour Camille")).toBe("Claude · for Camille");
    });
    expect(tr("Modèle|role")).toBe("Modèle");
    expect(tr`<b>Annuler</b> ${1}`).toBe("<b>Annuler</b> 1");
  });

  it("takes the texts of an extension, without changing core's", () => {
    addEnglish({ "Un texte d'extension": "An extension text", Annuler: "No" });
    expect(withLang("en", () => tr("Un texte d'extension") + tr("Annuler"))).toBe("An extension textCancel");
  });

  it("keeps labels written once in step with each request", () => {
    const labels = live({ a: "Annuler", list: ["Fait"] });
    expect(withLang("en", () => ({ ...labels }).a)).toBe("Cancel");
    expect(labels.a).toBe("Annuler");
    expect(withLang("en", () => labels.list[0])).toBe("Done");
  });

  it("has English for every text of core", () => {
    const files = readdirSync(SRC).filter((f) => f.endsWith(".ts"));
    expect(files.flatMap((f) => textsOf(f).flatMap((t) => leftIn(t, EN)).map((t) => `${f}: ${t}`))).toEqual([]);
    const shipped = withLang("en", () => new Themes(new Store(":memory:").db, "").list({ userId: "", workspaceId: "", role: "owner" }));
    expect(shipped.filter((t) => FRENCH.test(t.description))).toEqual([]);
  });

  it("has English for every text of Sheet, Canvas and Médias", () => {
    const left = APPS.flatMap((a) => [...textsOf(`${a}.js`), read(`${a}.html`)].flatMap((t) => leftIn(t, EN_APPS)).map((t) => `${a}: ${t}`));
    expect(left).toEqual([]);
    expect(textsOf("assets/share-panel.js").flatMap((t) => leftIn(t, EN_APPS))).toEqual([]);
    expect(withLang("en", () => trPage(read("sheet-app/sheet.html")))).toContain('<html lang="en">');
    // What the browser gets is valid and finds its words.
    const cancel = withLang("en", () => new Function(`${browserTr()} return tr("Annuler") + LOCALE;`)() as string);
    expect(cancel).toBe("Cancelen-GB");
  });

  it("has English for every text of Docs", () => {
    const files = readdirSync(new URL("../../write/web/", SRC)).filter((f) => /\.tsx?$/.test(f));
    expect(files.flatMap((f) => textsOf(`../../write/web/${f}`).flatMap((t) => leftIn(t, EN_WRITE)).map((t) => `${f}: ${t}`))).toEqual([]);
  });

  it("has English for the scripts written as one block", () => {
    const all = [navScript(["https://a.example"]), embedAnnotateScript(["https://a.example"]), HERE_SCRIPT, DECK_HERE_SCRIPT, read("assets/export-menu.js"), read("views.ts"), read("connections-routes.ts")];
    expect(EN_SCRIPTS.map(([fr]) => fr).filter((fr) => !all.some((s) => s.includes(fr)))).toEqual([]);
    for (const script of all.slice(0, 5)) {
      const english = withLang("en", () => trScript(script));
      expect(() => new Function(english)).not.toThrow();
      expect(english.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$|\s\/\/ .*$/gm, "").match(/[^\n]{0,40}[éèêàçùœ«][^\n]{0,40}/g) ?? []).toEqual([]);
    }
  });

  it("writes English that is safe where it goes", () => {
    for (const [fr, en] of [...Object.entries(EN), ...Object.entries(EN_APPS), ...Object.entries(EN_WRITE)]) {
      // Same places for names and dates, no more; no tag or double quote that the French did not have.
      for (const hole of en.match(/\{\d+\}/g) ?? []) expect(fr).toContain(hole);
      if (!fr.includes("<")) expect(en, fr).not.toContain("<");
      if (!fr.includes('"')) expect(en, fr).not.toContain('"');
      if (fr.includes("\\'")) expect(en, fr).not.toMatch(/(^|[^\\])'/);
    }
  });
});
