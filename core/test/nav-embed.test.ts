import { describe, expect, it } from "vitest";
import { embedOrigins, navScript } from "../src/nav-script.ts";

describe("tab bar driven from around a frame", () => {
  it("hears no site unless DADA_EMBED is on", () => {
    expect(embedOrigins({ DADA_EMBED_ORIGINS: "https://portal.example.com" })).toEqual([]);
    expect(embedOrigins({ DADA_EMBED: "off", DADA_EMBED_ORIGINS: "https://portal.example.com" })).toEqual([]);
  });

  it("keeps only https addresses, as origins", () => {
    const env = { DADA_EMBED: "on", DADA_EMBED_ORIGINS: "https://portal.example.com/x  http://evil.test, nonsense https://b.example.com" };
    expect(embedOrigins(env)).toEqual(["https://portal.example.com", "https://b.example.com"]);
  });

  it("writes the list into a script that still parses", () => {
    const js = navScript({ DADA_EMBED: "on", DADA_EMBED_ORIGINS: "https://portal.example.com" });
    expect(js).toContain('const EMBED = ["https://portal.example.com"];');
    expect(js).not.toContain("__DADA_EMBED_ORIGINS__");
    expect(() => new Function(js)).not.toThrow();
    expect(() => new Function(navScript({}))).not.toThrow();
  });
});
