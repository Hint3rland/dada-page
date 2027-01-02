import { defineConfig } from "vitest/config";
export default defineConfig({ test: { include: ["test/**/*.test.ts"], globalSetup: "../core/test/own-tmp.ts", setupFiles: ["test/french.ts"] } });
