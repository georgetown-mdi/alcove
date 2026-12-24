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
  EMERGENCY_WORKER_FILES,
  emergencyServiceWorkerSource,
  emergencyWorkerFiles,
} from "../../hosted/deployedServiceWorker";
import {
  serviceWorkerPath,
  serviceWorkerSource,
} from "../../hosted/serviceWorkerSource";
import { hostedOutput } from "../integration/prodServer";

import { hostedBuildAvailable } from "./hostedBuildGate";

/** The service workers of a site built with `fileNames`, by path. */
const expectedWorkers = (fileNames: ReadonlyArray<string>) => ({
  "serviceWorker.js": serviceWorkerSource(),
  ...Object.fromEntries(
    fileNames.map((name) => [name, emergencyServiceWorkerSource()]),
  ),
});

/** The files of the site in `directory` that `listed` names, and its script
 * files outside `assets/`, where the build writes its own, by path. */
const workerScripts = (directory: string, listed: ReadonlyArray<string>) =>
  Object.fromEntries(
    readdirSync(directory, { recursive: true, encoding: "utf8" })
      .filter(
        (name) =>
          listed.includes(name) ||
          (name.endsWith(".js") && !name.startsWith("assets/")),
      )
      .map((name) => [name, readFileSync(join(directory, name), "utf8")]),
  );

describe("the service workers a hosted build writes", () => {
  let root: string | undefined;
  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true });
    root = undefined;
  });

  test.each([
    { fileNames: [] },
    { fileNames: ["serviceWorker.js"] },
    { fileNames: ["serviceWorker.js", "other.js", "saved/w.js"] },
    { fileNames: ["serviceWorker.js", "assets/w.js", "saved/w.mjs"] },
  ])(
    "are the emergency one under $fileNames, and the normal one otherwise",
    async ({ fileNames }) => {
      root = mkdtempSync(join(tmpdir(), "deployed-service-worker-"));
      cpSync(serviceWorkerPath, join(root, "public/serviceWorker.js"));
      await build({
        root,
        configFile: false,
        logLevel: "silent",
        plugins: [
          emergencyWorkerFiles(fileNames),
          {
            name: "empty-entry",
            resolveId: (id) => (id === "virtual:entry" ? id : null),
            load: (id) => (id === "virtual:entry" ? "export {};" : null),
          },
        ],
        build: { rollupOptions: { input: "virtual:entry" } },
      });

      expect(workerScripts(join(root, "dist"), fileNames)).toEqual(
        expectedWorkers(fileNames),
      );
    },
  );
});

test.skipIf(!hostedBuildAvailable())(
  "the built site serves the service workers the list names",
  () => {
    expect(workerScripts(hostedOutput, EMERGENCY_WORKER_FILES)).toEqual(
      expectedWorkers(EMERGENCY_WORKER_FILES),
    );
  },
);
