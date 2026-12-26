import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { distinctNames, zipSize, zipStream } from "../src/zip-stream.ts";

const dir = mkdtempSync(join(tmpdir(), "zip-"));
const file = (name: string, body: Buffer) => {
  const path = join(dir, `${Math.random()}`);
  writeFileSync(path, body);
  return { path, name, bytes: body.length };
};
const all = async (files: Parameters<typeof zipStream>[0]) => {
  const parts: Buffer[] = [];
  for await (const p of zipStream(files)) parts.push(p);
  return Buffer.concat(parts);
};

describe("several files in one .zip", () => {
  it("gives them back as they were, accents included, with the size announced", async () => {
    const files = distinctNames([file("Été.jpg", Buffer.alloc(700_000, 7)), file("vide.txt", Buffer.alloc(0)), file("été.jpg", Buffer.from("autre"))]);
    const zip = await all(files);
    expect(zip.length).toBe(zipSize(files));
    const out = unzipSync(new Uint8Array(zip));
    expect(Object.keys(out)).toEqual(["Été.jpg", "vide.txt", "été (2).jpg"]);
    expect(out["Été.jpg"]!.length).toBe(700_000);
    expect(Buffer.from(out["été (2).jpg"]!).toString()).toBe("autre");
  });

  it("stops when a file is not the one expected", async () => {
    await expect(all([{ ...file("a", Buffer.from("abc")), bytes: 4 }])).rejects.toThrow(/expected/);
  });

  it("announces the extra fields of a file over 4 GB", () => {
    const small = zipSize([{ path: "", name: "a", bytes: 10 }]) - 10;
    const big = zipSize([{ path: "", name: "a", bytes: 5e9 }]) - 5e9;
    // 20 in the header, 8 in the checksum block, 20 in the list, 76 at the end.
    expect(big - small).toBe(124);
  });
});
