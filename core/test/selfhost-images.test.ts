import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../../deploy/selfhost/move.sh", import.meta.url));

/** An install folder where `docker` only lists the given images, and says which one it is asked to run. */
function install(images: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "dada-images-"));
  copyFileSync(SCRIPT, join(dir, "move.sh"));
  writeFileSync(join(dir, ".env"), "COMPOSE_PROJECT_NAME=studio\nDADA_DOMAIN=pages.example.com\n");
  const list = images.map((i) => `echo ${i}`).join("; ");
  writeFileSync(join(dir, "docker"), `#!/bin/sh\ncase "$*" in *"config --images"*) ${list} ;; run*) echo "$@" ;; esac\n`);
  chmodSync(join(dir, "docker"), 0o755);
  return dir;
}

describe("move.sh finds the core image of this install", () => {
  let dir = "";
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const run = () =>
    execFileSync("sh", [join(dir, "move.sh"), "access", "nora@example.com"], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }, stdio: "pipe" }).toString();

  it.each(["ghcr.io/hint3rland/dada-pages-core:v1.1.0", "dada-pages/core:local"])("%s", (core) => {
    dir = install(["caddy:2", core, "dada-pages/write:local"]);
    expect(run()).toContain(`--entrypoint node ${core} `);
  });

  it("says so when there is none", () => {
    dir = install(["caddy:2"]);
    expect(run).toThrow(/No core image found/);
  });
});
