import { defineConfig } from "vite";

import { bundleNotices } from "../../scripts/lib/bundleNotices.mjs";

/**
 * The console server's build: `vite build --ssr src/server/main.ts` writes the
 * server, every dependency bundled in, to `dist/console-server/main.mjs`, with
 * the license text of each package it inlines at its head. It serves the client
 * `npm run build:console -w apps/web` writes to `dist/console`, beside its own
 * directory.
 */
export default defineConfig({
  root: import.meta.dirname,
  resolve: { tsconfigPaths: true },
  ssr: { noExternal: true },
  publicDir: false,
  build: {
    outDir: "dist/console-server",
    emptyOutDir: true,
    rollupOptions: {
      output: { entryFileNames: "main.mjs" },
      plugins: [bundleNotices()],
    },
  },
});
