import { defineConfig } from "vite";

export default defineConfig({
  // base relativo: funciona em GitHub Pages (/daqui/) e em qualquer outro caminho
  base: "./",
  // o MapLibre ocupa ~1 MB; não vale a pena o aviso
  build: { chunkSizeWarningLimit: 1500 },
});
