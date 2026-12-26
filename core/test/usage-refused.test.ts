import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { Usage } from "../src/usage.ts";

const config = loadConfig({ DADA_PUBLIC_URL: "http://localhost:4990", DADA_DATA_DIR: ":memory:" });

describe("guided refusals in the usage counts", () => {
  it("keeps refusals apart from errors, and never more than the calls", () => {
    const usage = new Usage(new Store(":memory:"), config, () => "test", {});
    usage.record([
      { tool: "create_document", client: "Claude", calls: 4, errors: 1, refused: 2, ms_total: 400 },
      { tool: "publish_page", client: "Claude", calls: 1, errors: 1, refused: 5, ms_total: 10 },
    ], "2026-12-22");
    const rows = usage.counts("2026-12-22");
    expect(rows.find((r) => r.tool === "create_document")).toMatchObject({ calls: 4, errors: 1, refused: 2 });
    // A refusal is not an error too: at most calls minus errors.
    expect(rows.find((r) => r.tool === "publish_page")).toMatchObject({ calls: 1, errors: 1, refused: 0 });
    expect(usage.payload().tools[0]).toHaveProperty("refused");
  });

  it("adds the column to an older install's table", () => {
    const store = new Store(":memory:");
    store.db.exec(
      "CREATE TABLE usage_daily (day TEXT NOT NULL, tool TEXT NOT NULL, client TEXT NOT NULL, calls INTEGER NOT NULL DEFAULT 0, errors INTEGER NOT NULL DEFAULT 0, ms_total INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, tool, client))",
    );
    store.db.exec("INSERT INTO usage_daily VALUES ('2026-12-21', 'list_pages', 'Claude', 3, 0, 30)");
    const usage = new Usage(store, config, () => "test", {});
    usage.record([{ tool: "list_pages", client: "Claude", calls: 1, refused: 1 }], "2026-12-21");
    expect(usage.counts("2026-12-21")[0]).toMatchObject({ calls: 4, errors: 0, refused: 1 });
  });
});
