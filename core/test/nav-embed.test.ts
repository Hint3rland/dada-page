import { describe, expect, it } from "vitest";
import { NAV_CSS, navScript } from "../src/nav-script.ts";

describe("tab bar driven from around a frame", () => {
  it("writes the allowed sites into a script that still parses", () => {
    const js = navScript(["https://portal.example.com"]);
    expect(js).toContain('const EMBED = ["https://portal.example.com"];');
    expect(js).not.toContain("__DADA_EMBED_ORIGINS__");
    expect(() => new Function(js)).not.toThrow();
    expect(() => new Function(navScript([]))).not.toThrow();
  });
});

describe("a brick in the app's pages column", () => {
  it("hides what the app shows on the same line and says how wide its own tools are", () => {
    expect(NAV_CSS).toContain("html[data-dada-column]");
    expect(NAV_CSS).toContain("[data-dada-nav-extra]");
    expect(navScript([])).toContain('type: "dada-column"');
  });
});
