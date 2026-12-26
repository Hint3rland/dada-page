import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

/**
 * Each card is one self-contained HTML file. The single-file plugin takes one entry per build.
 * build:ui makes the decision card, the only one shown; CARD=work makes the one kept aside (src/cards.ts).
 */
const card = process.env.CARD === "work" ? "work-card" : "decision-card";

export default defineConfig({
  root: "ui",
  plugins: [viteSingleFile()],
  build: { outDir: "../dist/ui", emptyOutDir: card === "decision-card", rollupOptions: { input: `ui/${card}.html` } },
});
