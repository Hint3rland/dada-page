import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import type { ArtifactServerClient } from "../src/artifact-server.js";
import type { LibraryClient } from "../src/library.js";
import { pageAdvice, pageIssues } from "../src/page-checks.js";
import { createServer } from "../src/server.js";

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
    expect(i?.text).toContain("Lecteur, Découpage complet, Plans de caméra");
    expect(i?.text).toContain("make_set");
  });

  it("does not count a player's buttons or two links as tabs", () => {
    expect(pageIssues(`<html><body><div class="ctrl"><button>⏮</button><button>Lecture</button><button>⏭</button></div><nav><a href="#a">Haut</a><a href="#b">Bas</a></nav></body></html>`)).toEqual([]);
  });

  it("finds a page that sets its own fonts and colours instead of the theme", () => {
    const html = `<html><head><style>:root{--g:#23533C;--a:#3f9a6a;--b:#c9973e}h1{font-family:'EB Garamond',Georgia,serif}body{font-family:'Inter',sans-serif}</style></head><body><h1>Since 1785</h1></body></html>`;
    const [i] = pageIssues(html);
    expect(i?.rule).toBe("theme");
    expect(i?.text).toContain("EB Garamond");
    expect(i?.text).toContain("3 colours");
    expect(i?.text).toContain("var(--theme-accent)");
  });
});

describe("advice given with publish_page", () => {
  it("says nothing on a page that follows the theme", () => {
    expect(pageAdvice(themed)).toBe("");
  });

  it("publishes a page with its own menu and look, and only advises the agent", async () => {
    const own = `<html><head><style>:root{--g:#0b0b14;--a:#00f0ff;--b:#ff2a6d}body{font-family:'Orbitron',sans-serif}</style></head><body><nav class="tabs"><a href="#a">Lieux</a><a href="#b">Budget</a><a href="#c">Équipe</a></nav></body></html>`;
    const sent: { path: string; body: unknown }[] = [];
    const library = {
      link: (p: string) => p,
      core: async () => ({}),
      tree: async () => ({ folders: [], items: [] }),
      recordVersion: async () => ({}),
      fileItem: async () => ({ path: [] }),
      coreWithStatus: async (_m: string, path: string, body: unknown) => {
        sent.push({ path, body });
        return { status: 200, data: { result: "pass" } };
      },
    } as unknown as LibraryClient;
    const published: string[] = [];
    const artifacts = {
      listPages: async () => [],
      publishHtml: async ({ title, html }: { title: string; html: string }) => {
        published.push(html);
        return { pageId: "art_1", versionId: "v1", versionNumber: 1, name: title, access: "members", links: { review: "https://dada.example/review/art_1" } };
      },
    } as unknown as ArtifactServerClient;
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer({ client: artifacts, library }).connect(a);
    const agent = new Client({ name: "test", version: "0" });
    await agent.connect(b);

    const r = await agent.callTool({ name: "publish_page", arguments: { title: "Repérages", html: own } });
    const text = (r.content as { text: string }[])[0]!.text;
    expect(r.isError, text).toBeFalsy();
    expect(published).toEqual([own]);
    expect(text).toMatch(/^Published "Repérages"[\s\S]*nothing is held[\s\S]*Lieux, Budget, Équipe[\s\S]*Orbitron/);
    // The written rules of the team and the project are still checked; the look is not sent as a problem.
    const check = sent.find((x) => x.path === "/rule-checks")!;
    expect(check.body).toMatchObject({ moment: "publish", title: "Repérages" });
    expect(check.body).not.toHaveProperty("found");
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
