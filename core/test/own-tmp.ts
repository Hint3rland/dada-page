import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** One temporary folder for the whole run, deleted at the end. The tests, and the code they run, create hundreds in it. */
export default function ownTmp() {
  const before = process.env.TMPDIR;
  const dir = mkdtempSync(join(tmpdir(), "dada-tests-"));
  process.env.TMPDIR = dir;
  return () => {
    // Watch mode can start again in the same process: it must not look for the deleted folder.
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
    rmSync(dir, { recursive: true, force: true });
  };
}
