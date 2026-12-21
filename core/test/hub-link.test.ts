import { describe, expect, it } from "vitest";
import type { ArtifactServerBridge } from "../src/artifact-server.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { LogMailer } from "../src/mail.ts";
import { fakeBridge, listen } from "./helpers.ts";

/** The hub asks an install where it may link before sending its owner there. */
describe("link info", () => {
  const start = async (linkHub: string | null) => {
    const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4000", DADA_DATA_DIR: ":memory:" });
    const { app } = await createApp(config, new Store(":memory:"), { mailer: new LogMailer(), social: [], bridge: fakeBridge() as unknown as ArtifactServerBridge, linkHub });
    return listen(app);
  };

  it("says which account this install may link to, without signing in", async () => {
    const s = await start("https://hub.example.com");
    const res = await fetch(`${s.url}/id/hub/link/info`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ hub: "https://hub.example.com" });
    s.close();
  });

  it("says null when linking is off", async () => {
    const s = await start(null);
    expect(await (await fetch(`${s.url}/id/hub/link/info`)).json()).toEqual({ hub: null });
    s.close();
  });
});
