import { defineConfig } from "vitest/config";

// Most tests read the French texts, as they are in the code. lang.test.ts checks the English.
export default defineConfig({ test: { setupFiles: ["./test/french.ts"] } });
