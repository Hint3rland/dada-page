import { existsSync } from "node:fs";
import { defineConfig } from "vitest/config";

// Published on its own, this folder has no core next to it: the tests left then write no files.
const ownTmp = "../core/test/own-tmp.ts";
export default defineConfig({ test: { globalSetup: existsSync(new URL(ownTmp, import.meta.url)) ? ownTmp : [] } });
