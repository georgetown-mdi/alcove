import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

import type { Plugin } from "vite";

/** The worker's name in the build's output, at the URL the app registers. */
const SERVICE_WORKER_FILE = "serviceWorker.js";

/** The declaration in `public/serviceWorker.js` the build fills in. */
const UNSET_DEPLOYMENT = 'const DEPLOYMENT = "not-deployed";';

/** Vite's list of the output's files, which it writes in an order that varies
 * between builds of the same source. The app never loads it, and the files it
 * lists are digested themselves. */
const BUILD_MANIFEST = ".vite/manifest.json";

/** How many hex digits of the output's digest name a deployment. */
const DEPLOYMENT_LENGTH = 16;

/** The worker `source` as the deployment named `deployment` serves it. Throws
 * where the source does not declare the value exactly once, since a worker
 * left without one would keep every deployment's files in the same caches. */
export function serviceWorkerForDeployment(
  source: string,
  deployment: string,
): string {
  const parts = source.split(UNSET_DEPLOYMENT);
  if (parts.length !== 2)
    throw new Error(
      `${SERVICE_WORKER_FILE} must declare \`${UNSET_DEPLOYMENT}\` exactly once for the hosted build to fill in; found ${parts.length - 1}`,
    );
  return parts.join(`const DEPLOYMENT = "${deployment}";`);
}

/** The name of the deployment whose files are those under `directory`: a digest
 * of every file's path and bytes, {@link BUILD_MANIFEST} aside, so two builds
 * writing the same files have the same name and any difference gives another. */
export function deploymentName(directory: string): string {
  const files = readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .map((file) => ({
      name: path.relative(directory, file).split(path.sep).join("/"),
      sha256: createHash("sha256").update(readFileSync(file)).digest("hex"),
    }))
    .filter(({ name }) => name !== BUILD_MANIFEST)
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  return createHash("sha256")
    .update(JSON.stringify(files))
    .digest("hex")
    .slice(0, DEPLOYMENT_LENGTH);
}

/**
 * Names the deployment in the hosted build's copy of the app-shell worker, once
 * every other file is written. The name is part of the worker's cache names, so
 * a new deployment's worker deletes the files an earlier one stored, and it
 * changes the worker's bytes, which is what makes a browser install it.
 */
export function hostedServiceWorkerDeployment(): Plugin {
  let outDir = "";
  return {
    name: "alcove-hosted-service-worker-deployment",
    apply: "build",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    writeBundle: {
      order: "post",
      sequential: true,
      handler() {
        const worker = path.join(outDir, SERVICE_WORKER_FILE);
        writeFileSync(
          worker,
          serviceWorkerForDeployment(
            readFileSync(worker, "utf8"),
            deploymentName(outDir),
          ),
        );
      },
    },
  };
}
