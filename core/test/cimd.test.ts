import { describe, expect, it } from "vitest";
import { cimdFetchAllowed } from "../src/oidc.ts";

const config = { issuer: "https://studio.example/id", publicUrl: "https://studio.example", cimd: { enabled: true, hosts: [] as string[] } };

describe("which agent metadata documents core may fetch", () => {
  it("takes any public https address, never http or its own", () => {
    expect(cimdFetchAllowed(config, "https://claude.ai/oauth/mcp-client.json", 1)).toBe(true);
    expect(cimdFetchAllowed(config, "http://claude.ai/oauth/mcp-client.json", 2)).toBe(false);
    expect(cimdFetchAllowed(config, "https://studio.example/id/evil.json", 3)).toBe(false);
    expect(cimdFetchAllowed(config, "not a url", 4)).toBe(false);
  });

  it("keeps to the hosts the owner allows", () => {
    const only = { ...config, cimd: { enabled: true, hosts: ["claude.ai", "*.openai.com"] } };
    expect(cimdFetchAllowed(only, "https://claude.ai/oauth/mcp-client.json", 10)).toBe(true);
    expect(cimdFetchAllowed(only, "https://chatgpt.openai.com/client.json", 11)).toBe(true);
    expect(cimdFetchAllowed(only, "https://agent.example/client.json", 12)).toBe(false);
  });

  it("fetches at most 30 documents a minute", () => {
    const t = 10 * 60_000;
    const answers = Array.from({ length: 35 }, (_, i) => cimdFetchAllowed(config, `https://agent${i}.example/c.json`, t + i));
    expect(answers.filter(Boolean)).toHaveLength(30);
    expect(cimdFetchAllowed(config, "https://agent.example/c.json", t + 61_000)).toBe(true);
  });
});
