import path from "node:path";

import { defineConfig } from "vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import viteReact from "@vitejs/plugin-react";

import { bundleNoticesFile } from "../../scripts/lib/bundleNotices.mjs";

import {
  EMERGENCY_BUILD_ID,
  EMERGENCY_WORKER_FILES,
  emergencyFileNames,
  emergencyWorkerFiles,
} from "./hosted/deployedServiceWorker.ts";
import {
  browserSshDedupe,
  browserSshDependencyAliases,
  pageChunkSizeWarningLimitKb,
  requireHostedSignalingServer,
  requireValidDefaultRelay,
  srcAliasEntries,
  zodJitlessChunkOutput,
} from "./vite.config.ts";
import {
  gitHeadCommit,
  hostedBuildIdentity,
  hostedBuildIdentityDefines,
} from "./hosted/buildIdentity.ts";
import { clientModuleGraphGuard } from "./hosted/moduleGraphGuard.ts";
import { deployGraphRecorderFromEnv } from "./hosted/deployGraphRecorder.ts";
import { hostedHeadersFile } from "./hosted/headersFile.ts";
import { hostedRouteDocuments } from "./hosted/routeDocuments.ts";
import { hostedSignalingDiscoveryFile } from "./hosted/signalingDiscoveryFile.ts";

const appRoot = import.meta.dirname;

// Written outside src/, so the checked-in src/routeTree.gen.ts the dev server
// and vitest generate is never rewritten; router.tsx's import of it resolves
// here.
const hostedRouteTree = path.join(appRoot, ".tanstack/hosted/routeTree.gen.ts");

const template = "hosted/index.html";

const notices = bundleNoticesFile();

const hostedConfig = (
  workerFiles: ReadonlyArray<string>,
  emergencyBuildId: string,
) => ({
  root: appRoot,
  plugins: [
    ...deployGraphRecorderFromEnv(),
    tanstackRouter({
      target: "react",
      routesDirectory: path.join(appRoot, "src/routes"),
      generatedRouteTree: hostedRouteTree,
      autoCodeSplitting: true,
      codeSplittingOptions: { deleteNodes: ["ssr", "server", "headers"] },
      plugin: { vite: { environmentName: "client" } },
    }),
    viteReact(),
    hostedRouteDocuments(template),
    hostedHeadersFile(workerFiles),
    hostedSignalingDiscoveryFile(),
    emergencyWorkerFiles(workerFiles),
    clientModuleGraphGuard(),
    notices.client,
  ],
  worker: {
    plugins: () => [
      ...deployGraphRecorderFromEnv(),
      clientModuleGraphGuard(),
      notices.worker,
    ],
    rollupOptions: {
      output: emergencyFileNames(workerFiles, emergencyBuildId),
    },
  },
  resolve: {
    alias: [
      { find: /^\.\/routeTree\.gen$/, replacement: hostedRouteTree },
      ...srcAliasEntries,
      ...browserSshDependencyAliases,
    ],
    dedupe: browserSshDedupe,
  },
  build: {
    outDir: "dist/hosted",
    emptyOutDir: true,
    manifest: true,
    chunkSizeWarningLimit: pageChunkSizeWarningLimitKb,
    rollupOptions: {
      input: path.join(appRoot, template),
      output: {
        ...zodJitlessChunkOutput,
        ...emergencyFileNames(workerFiles, emergencyBuildId),
      },
    },
  },
});

/** The hosted build with the emergency worker at each of `workerFiles` and
 * `emergencyBuildId` in its file names (hosted/deployedServiceWorker.ts). */
export const hostedBuildConfig = (
  workerFiles: ReadonlyArray<string>,
  emergencyBuildId: string,
) =>
  defineConfig((configEnv) => {
    requireHostedSignalingServer(configEnv);
    requireValidDefaultRelay(configEnv);
    return {
      ...hostedConfig(workerFiles, emergencyBuildId),
      define: hostedBuildIdentityDefines(
        hostedBuildIdentity(process.env, () => gitHeadCommit(appRoot)),
      ),
    };
  });

/**
 * The hosted app as a static site, and its only build: `npm run build`
 * writes a single-page client to `dist/hosted/`, with one document per route
 * the app-shell worker warms (hosted/routeDocuments.ts), the host's `_headers`
 * (hosted/headersFile.ts), the published coordination server
 * (hosted/signalingDiscoveryFile.ts), the license text of every package the
 * build inlines (`third-party-licenses.txt`, scripts/lib/bundleNotices.mjs)
 * and no server. The build fails if the page's or a worker's module graph
 * reaches a server-only module or `diffie-hellman`
 * (hosted/moduleGraphGuard.ts), and on a default relay variable the page
 * would refuse at load (vite.config.ts). The page names the release tag or
 * commit it was built from (hosted/buildIdentity.ts).
 */
export default hostedBuildConfig(EMERGENCY_WORKER_FILES, EMERGENCY_BUILD_ID);
