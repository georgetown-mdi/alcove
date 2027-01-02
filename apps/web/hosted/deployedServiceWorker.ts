import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

import type { Plugin } from "vite";

/**
 * The files the hosted build writes as the emergency worker
 * (`emergencyServiceWorker.js` beside this file), each a path from the site's
 * root with no leading slash, such as `saved/w.js`. Empty in a normal build;
 * `["serviceWorker.js"]` puts it in place of `public/serviceWorker.js`.
 * While it lists any file, `_headers` also has browsers clear their HTTP
 * cache and cookies (headersFile.ts), and the build needs a
 * {@link BUILD_FILE_ID}.
 * When to change it, and what else to change on the way back:
 * docs/INCIDENT_RESPONSE.md, "Clear stored files from users' browsers".
 */
export const EMERGENCY_WORKER_FILES: ReadonlyArray<string> = [];

/**
 * Part of the name of every script and style file, or empty for Vite's own
 * names, as it is until a first incident. The emergency build takes a new one
 * that cannot be guessed, from `openssl rand -hex 8`, and the build that brings
 * the normal worker back takes another, which then stays: a browser's HTTP
 * cache can hold a harmful file under any earlier build's name for a year.
 */
export const BUILD_FILE_ID = "";

/** The output options that name a bundle's files with `buildFileId`; none when
 * it is empty. Throws when it is empty and `workerFiles` is not. */
export function buildFileNames(
  workerFiles: ReadonlyArray<string>,
  buildFileId: string,
): {
  entryFileNames?: string;
  chunkFileNames?: string;
  assetFileNames?: string;
} {
  if (buildFileId === "") {
    if (workerFiles.length === 0) return {};
    throw new Error(
      "EMERGENCY_WORKER_FILES lists a file and BUILD_FILE_ID is empty. " +
        "Set BUILD_FILE_ID in apps/web/hosted/deployedServiceWorker.ts " +
        "to the output of `openssl rand -hex 8`.",
    );
  }
  const script = `assets/[name]-${buildFileId}-[hash].js`;
  return {
    entryFileNames: script,
    chunkFileNames: script,
    assetFileNames: `assets/[name]-${buildFileId}-[hash][extname]`,
  };
}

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
