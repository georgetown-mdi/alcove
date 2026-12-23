import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

import type { Plugin } from "vite";

/** Which service worker a hosted build can write at `/serviceWorker.js`. */
export type DeployedServiceWorker = "normal" | "emergency";

/**
 * The service worker the hosted build writes at `/serviceWorker.js`: `"normal"`
 * for `public/serviceWorker.js`, `"emergency"` for `emergencyServiceWorker.js`
 * beside this file. When to change it, and what else to change on the way back:
 * docs/INCIDENT_RESPONSE.md, "Clear stored files from users' browsers".
 */
export const DEPLOYED_SERVICE_WORKER: DeployedServiceWorker = "normal";

/** The emergency worker's source. */
export function emergencyServiceWorkerSource(): string {
  return readFileSync(
    fileURLToPath(new URL("./emergencyServiceWorker.js", import.meta.url)),
    "utf8",
  );
}

/** Writes the emergency worker over the normal one in the hosted build's
 * output when `deployed` names it, and adds nothing otherwise. */
export function deployedServiceWorkerFile(
  deployed: DeployedServiceWorker,
): Plugin {
  return {
    name: "alcove-deployed-service-worker",
    apply: "build",
    generateBundle() {
      if (deployed !== "emergency") return;
      this.emitFile({
        type: "asset",
        fileName: "serviceWorker.js",
        source: emergencyServiceWorkerSource(),
      });
    },
  };
}
