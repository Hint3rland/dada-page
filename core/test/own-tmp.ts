import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** One temporary folder for the whole run, deleted at the end. The tests, and the code they run, create hundreds in it. */
export default function ownTmp() {
  const dir = mkdtempSync(join(tmpdir(), "dada-tests-"));
  process.env.TMPDIR = dir;
  return () => rmSync(dir, { recursive: true, force: true });
}
