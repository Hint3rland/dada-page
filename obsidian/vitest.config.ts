import { defineConfig } from "vitest/config";

export default defineConfig({ test: { globalSetup: "../core/test/own-tmp.ts" } });
