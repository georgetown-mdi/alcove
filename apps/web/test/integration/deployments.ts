import { resolve } from "node:path";

import { startStaticHost } from "../staticHost/server.js";

import { hostedHeadersFileSource } from "../../hosted/headersFile.js";
import { serviceWorkerSource } from "../../hosted/serviceWorkerSource.js";

import { hasHostedBuild, hostedOutput } from "./prodServer.js";

import type { StaticHost, StaticHostOptions } from "../staticHost/server.js";

/** A running deployment: its origin and how to stop it. */
export interface Served {
  readonly base: string;
  readonly stop: () => Promise<void>;
}

/** A production build of the hosted app, as the suites that drive it serve
 * it. */
export interface Deployment {
  readonly name: string;
  /** Whether its build is present; the suite skips it otherwise. */
  readonly available: boolean;
  /** Where its `/assets/` files are on disk. */
  readonly assetsDirectory: string;
  readonly serve: () => Promise<Served>;
}

/** Serves the hosted static site with the normal service worker and
 * `_headers`, whichever the build wrote, so the suites that rely on them pass
 * while the emergency worker is the one deployed
 * (`hosted/deployedServiceWorker.ts`). */
export function startHostedSite(
  options: StaticHostOptions = {},
): Promise<StaticHost> {
  return startStaticHost(hostedOutput, {
    files: new Map([["/serviceWorker.js", serviceWorkerSource()]]),
    headersFile: () => hostedHeadersFileSource([]),
    ...options,
  });
}

/** The hosted static site (`dist/hosted`) behind the static-host harness. */
export const deployments: ReadonlyArray<Deployment> = [
  {
    name: "the hosted static build",
    available: hasHostedBuild,
    assetsDirectory: resolve(hostedOutput, "assets"),
    async serve() {
      const host = await startHostedSite();
      return { base: host.origin, stop: host.close };
    },
  },
];
