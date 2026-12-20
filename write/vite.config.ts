import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The editor. In development it talks to the server on port 3002 (npm run dev:server).
export default defineConfig({
  root: "web",
  // Relative assets: the server sets <base> so the editor also works under a path like /write/.
  base: "./",
  plugins: [react()],
  build: { outDir: "../dist/web", emptyOutDir: true },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:3002",
      "/collab": { target: "ws://localhost:3002", ws: true },
    },
  },
});
