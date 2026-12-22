import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

/**
 * Each card is one self-contained HTML file. The single-file plugin takes one entry per build,
 * so build:ui runs this twice: CARD=page (default) and CARD=work.
 */
const card = process.env.CARD === "work" ? "work-card" : "page-card";

export default defineConfig({
  root: "ui",
  plugins: [viteSingleFile()],
  build: { outDir: "../dist/ui", emptyOutDir: card === "page-card", rollupOptions: { input: `ui/${card}.html` } },
});
