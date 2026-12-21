import { describe, expect, it } from "vitest";
import { navScript } from "../src/nav-script.ts";

describe("tab bar driven from around a frame", () => {
  it("writes the allowed sites into a script that still parses", () => {
    const js = navScript(["https://portal.example.com"]);
    expect(js).toContain('const EMBED = ["https://portal.example.com"];');
    expect(js).not.toContain("__DADA_EMBED_ORIGINS__");
    expect(() => new Function(js)).not.toThrow();
    expect(() => new Function(navScript([]))).not.toThrow();
  });
});
