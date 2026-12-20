import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

export default defineConfig({
  root: "ui",
  plugins: [viteSingleFile()],
  build: { outDir: "../dist/ui", emptyOutDir: true, rollupOptions: { input: "ui/page-card.html" } },
});
