import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

import type { Plugin } from "vite";

/**
 * The files the hosted build writes as the emergency worker
 * (`emergencyServiceWorker.js` beside this file), each a path from the site's
 * root with no leading slash, such as `saved/w.js`. Empty in a normal build;
 * `["serviceWorker.js"]` puts it in place of `public/serviceWorker.js`.
 * While it lists any file, `_headers` also has browsers clear their HTTP
 * cache and cookies (headersFile.ts), and the build's script and style files
 * have names of their own ({@link EMERGENCY_BUILD_ID}).
 * When to change it, and what else to change on the way back:
 * docs/INCIDENT_RESPONSE.md, "Clear stored files from users' browsers".
 */
export const EMERGENCY_WORKER_FILES: ReadonlyArray<string> = [];

/**
 * Part of the name of every script and style file while
 * {@link EMERGENCY_WORKER_FILES} lists any file, and unused otherwise. Each
 * incident takes a new one that cannot be guessed, from `openssl rand -hex 8`.
 */
export const EMERGENCY_BUILD_ID = "";

/** The output options that name a bundle's files with `buildId`, which no
 * normal build does; none when `workerFiles` is empty. Throws when it is not
 * and `buildId` is. */
export function emergencyFileNames(
  workerFiles: ReadonlyArray<string>,
  buildId: string,
): {
  entryFileNames?: string;
  chunkFileNames?: string;
  assetFileNames?: string;
} {
  if (workerFiles.length === 0) return {};
  if (buildId === "")
    throw new Error(
      "EMERGENCY_WORKER_FILES lists a file and EMERGENCY_BUILD_ID is empty. " +
        "Set EMERGENCY_BUILD_ID in apps/web/hosted/deployedServiceWorker.ts " +
        "to the output of `openssl rand -hex 8`.",
    );
  const script = `assets/[name]-${buildId}-[hash].js`;
  return {
    entryFileNames: script,
    chunkFileNames: script,
    assetFileNames: `assets/[name]-${buildId}-[hash][extname]`,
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
