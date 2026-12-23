import {
  cpSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { afterEach, describe, expect, test } from "vitest";
import { build } from "vite";

import {
  DEPLOYED_SERVICE_WORKER,
  deployedServiceWorkerFile,
  emergencyServiceWorkerSource,
} from "../../hosted/deployedServiceWorker";
import {
  serviceWorkerPath,
  serviceWorkerSource,
} from "../../hosted/serviceWorkerSource";
import { hostedOutput } from "../integration/prodServer";

import { hostedBuildAvailable } from "./hostedBuildGate";

import type { DeployedServiceWorker } from "../../hosted/deployedServiceWorker";

const sources: Record<DeployedServiceWorker, () => string> = {
  normal: serviceWorkerSource,
  emergency: emergencyServiceWorkerSource,
};

describe("the service worker a hosted build writes", () => {
  let root: string | undefined;
  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true });
    root = undefined;
  });

  test.each(["normal", "emergency"] as const)(
    "is the %s one alone when the switch names it",
    async (deployed) => {
      root = mkdtempSync(join(tmpdir(), "deployed-service-worker-"));
      cpSync(serviceWorkerPath, join(root, "public/serviceWorker.js"));
      await build({
        root,
        configFile: false,
        logLevel: "silent",
        plugins: [
          deployedServiceWorkerFile(deployed),
          {
            name: "empty-entry",
            resolveId: (id) => (id === "virtual:entry" ? id : null),
            load: (id) => (id === "virtual:entry" ? "export {};" : null),
          },
        ],
        build: { rollupOptions: { input: "virtual:entry" } },
      });

      const output = join(root, "dist");
      expect(readFileSync(join(output, "serviceWorker.js"), "utf8")).toBe(
        sources[deployed](),
      );
      expect(
        readdirSync(output).filter((name) => /service.?worker/i.test(name)),
      ).toEqual(["serviceWorker.js"]);
    },
  );
});

test.skipIf(!hostedBuildAvailable())(
  "the built site serves the service worker the switch names",
  () => {
    expect(readFileSync(join(hostedOutput, "serviceWorker.js"), "utf8")).toBe(
      sources[DEPLOYED_SERVICE_WORKER](),
    );
  },
);
