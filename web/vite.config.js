import { defineConfig } from "vite";
import { resolve } from "node:path";

// Static multi-page site. base "./" so it works from any path (GitHub Pages serves it under /aevdoor/).
export default defineConfig({
  base: "./",
  build: {
    target: "es2022",
    rollupOptions: {
      input: {
        home: resolve(import.meta.dirname, "index.html"),
        pay: resolve(import.meta.dirname, "pay.html"),
      },
    },
  },
});
