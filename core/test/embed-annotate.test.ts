import { describe, expect, it } from "vitest";
import { loadConfig, parseEmbedOrigins } from "../src/config.ts";
import { embedAnnotateScript } from "../src/embed-annotate.ts";
import { NAV_SCRIPT } from "../src/nav-script.ts";

describe("annotations for a site that shows Dada pages", () => {
  it("keeps only real origins from DADA_EMBED_ORIGINS", () => {
    expect(parseEmbedOrigins("https://portal.example.com  https://b.example/path,https://portal.example.com")).toEqual([
      "https://portal.example.com",
      "https://b.example",
    ]);
    expect(parseEmbedOrigins("http://evil.example javascript:alert(1) not-a-url")).toEqual([]);
    expect(parseEmbedOrigins(undefined)).toEqual([]);
    expect(loadConfig({ DADA_PUBLIC_URL: "http://localhost:4000" }).embedOrigins).toEqual([]);
  });

  it("puts the allowed sites in the script, and nothing else", () => {
    const js = embedAnnotateScript(["https://portal.example.com"]);
    expect(js).toContain('const ORIGINS = ["https://portal.example.com"]');
    expect(js).not.toContain("__ORIGINS__");
    expect(() => new Function(js)).not.toThrow();
    expect(() => new Function(embedAnnotateScript([]))).not.toThrow();
  });

  it("nav.js loads it only when the page sits in another site", () => {
    expect(NAV_SCRIPT).toContain("/id/embed-annotate.js");
    expect(() => new Function(NAV_SCRIPT)).not.toThrow();
  });
});
