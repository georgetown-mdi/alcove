import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

import type { Plugin } from "vite";

/**
 * The files the hosted build writes as the emergency worker
 * (`emergencyServiceWorker.js` beside this file), each a path from the site's
 * root with no leading slash, such as `saved/w.js`. Empty in a normal build;
 * `["serviceWorker.js"]` puts it in place of `public/serviceWorker.js`.
 * While it lists any file, `_headers` also has browsers clear their HTTP
 * cache (headersFile.ts).
 * When to change it, and what else to change on the way back:
 * docs/INCIDENT_RESPONSE.md, "Clear stored files from users' browsers".
 */
export const EMERGENCY_WORKER_FILES: ReadonlyArray<string> = [];

/** The emergency worker's source. */
export function emergencyServiceWorkerSource(): string {
  return readFileSync(
    fileURLToPath(new URL("./emergencyServiceWorker.js", import.meta.url)),
    "utf8",
  );
}

/** Writes the emergency worker as each of `fileNames` in the hosted build's
 * output, over a file of that name from `public/`. */
export function emergencyWorkerFiles(fileNames: ReadonlyArray<string>): Plugin {
  return {
    name: "alcove-emergency-worker-files",
    apply: "build",
    generateBundle() {
      for (const fileName of fileNames)
        this.emitFile({
          type: "asset",
          fileName,
          source: emergencyServiceWorkerSource(),
        });
    },
  };
}
