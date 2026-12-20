import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Store } from "../src/db.ts";
import { StorageQuota } from "../src/storage-quota.ts";
import { CELL_BILLING } from "../src/usage.ts";

describe("storage limit of a hosted organisation", () => {
  it("has no limit when self-hosted", () => {
    const q = new StorageQuota(new Store(":memory:"), ":memory:", false);
    expect(q.limit()).toBeNull();
    expect(() => q.check(10e12)).not.toThrow();
  });

  it("gives a base, adds the storage option, and refuses a file that does not fit", () => {
    const dir = mkdtempSync(join(tmpdir(), "quota-"));
    writeFileSync(join(dir, "a.bin"), Buffer.alloc(3000));
    const store = new Store(":memory:");
    const q = new StorageQuota(store, dir, true, { DADA_BASE_STORAGE_GB: "0.000005" });
    expect(q.limit()).toBe(5000);
    expect(q.used()).toBe(3000);
    expect(() => q.check(1000)).not.toThrow();
    expect(() => q.check(5000)).toThrow(/stockage de l'organisation est plein/);
    store.setSetting(CELL_BILLING, JSON.stringify({ options: ["storage_500"], credits_cents: 0 }));
    expect(q.limit()).toBe(5000 + 500e9);
    expect(() => q.check(5000)).not.toThrow();
  });
});
