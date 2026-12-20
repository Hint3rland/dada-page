import { describe, expect, it } from "vitest";
import { pageIssues } from "../src/page-checks.js";
import type { LibraryClient } from "../src/library.js";
import { checkRules } from "../src/rule-checks.js";

const themed = `<html><head><style id="dada-theme" data-theme="clair">:root{--theme-bg:#fff;--theme-text:#191919;--theme-accent:#2e6fd8}</style><style>body{background:var(--theme-bg);color:var(--theme-text);font-family:var(--theme-font-body)} .chart{fill:#e4422b}</style></head><body><h1>Note</h1><p>Texte.</p></body></html>`;

describe("presentation checks on a Web page", () => {
  it("lets a page that uses the theme and has no menu go", () => {
    expect(pageIssues(themed)).toEqual([]);
    expect(pageIssues("<html><body><h1>Note</h1><p>Texte simple.</p></body></html>")).toEqual([]);
  });

  it("finds a menu of tabs coded in the page", () => {
    const html = `<html><body><nav class="tabs"><button class="on">Lecteur</button><button>Découpage complet</button><button>Plans de caméra</button><button>Références</button></nav><main></main></body></html>`;
    const [i] = pageIssues(html);
    expect(i?.rule).toBe("tabs");
    expect(i?.note).toContain("Lecteur, Découpage complet, Plans de caméra");
    expect(i?.text).toContain("make_set");
  });

  it("does not count a player's buttons or two links as tabs", () => {
    expect(pageIssues(`<html><body><div class="ctrl"><button>⏮</button><button>Lecture</button><button>⏭</button></div><nav><a href="#a">Haut</a><a href="#b">Bas</a></nav></body></html>`)).toEqual([]);
  });

  it("finds a page that sets its own fonts and colours instead of the theme", () => {
    const html = `<html><head><style>:root{--g:#23533C;--a:#3f9a6a;--b:#c9973e}h1{font-family:'EB Garamond',Georgia,serif}body{font-family:'Inter',sans-serif}</style></head><body><h1>Since 1785</h1></body></html>`;
    const [i] = pageIssues(html);
    expect(i?.rule).toBe("theme");
    expect(i?.note).toContain("EB Garamond");
    expect(i?.note).toContain("3 couleurs");
    expect(i?.text).toContain("var(--theme-accent)");
  });
});

describe("what Dada Page found goes to the rule check", () => {
  const fake = (status: number, data: unknown, sent: unknown[] = []) =>
    ({
      link: (p: string) => `https://dada.example${p}`,
      coreWithStatus: async (_m: string, _p: string, body: unknown) => {
        sent.push(body);
        return { status, data };
      },
    }) as unknown as LibraryClient;
  const found = [{ rule: "d-theme", note: "Polices propres.", fix: "Use the --theme-* variables." }];

  it("sends the problems found, and tells the agent to fix or ask an admin", async () => {
    const sent: unknown[] = [];
    const held = checkRules(fake(409, { result: "held", question: { id: "rq_9", status: "open", link: "/id/rules/questions/rq_9" } }, sent), { moment: "publish", title: "x", found });
    await expect(held).rejects.toThrow(/Use the --theme-\* variables[\s\S]*fix the page and publish again[\s\S]*update the project's theme/);
    expect(sent[0]).toMatchObject({ found: [{ rule: "d-theme", note: "Polices propres." }] });
    expect(JSON.stringify(sent[0])).not.toContain("fix");
  });

  it("asks for a theme made from the page when the admin wants the theme updated", async () => {
    await expect(
      checkRules(fake(409, { result: "stop", question: { id: "rq_9", status: "rule", decided_by: "Camille", decided_note: "", link: "" } }), { moment: "publish", title: "x", found }),
    ).rejects.toThrow(/save_theme[\s\S]*Réglages > Thèmes/);
  });
});

describe("links given to people", () => {
  it("use the public address, not core's internal one", async () => {
    const { LibraryClient } = await import("../src/library.js");
    const c = new LibraryClient("http://core:4000/id", { personToken: "t" }, "https://dada.example/id");
    expect(c.link("/id/proposals/prp_1")).toBe("https://dada.example/id/proposals/prp_1");
    expect(new LibraryClient("https://dada.example/id", { personToken: "t" }).link("/id/x")).toBe("https://dada.example/id/x");
  });
});
