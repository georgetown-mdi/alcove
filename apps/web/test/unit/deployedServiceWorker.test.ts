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

/** What a site built with `fileNames` serves at its root, by file name. */
const expectedWorkers = (fileNames: ReadonlyArray<string>) => ({
  "serviceWorker.js": serviceWorkerSource(),
  ...Object.fromEntries(
    fileNames.map((name) => [name, emergencyServiceWorkerSource()]),
  ),
});

/** The script files at the root of the site in `directory`, by file name. */
const rootScripts = (directory: string) =>
  Object.fromEntries(
    readdirSync(directory)
      .filter((name) => name.endsWith(".js"))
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
    { fileNames: ["serviceWorker.js", "other.js"] },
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

      expect(rootScripts(join(root, "dist"))).toEqual(
        expectedWorkers(fileNames),
      );
    },
  );
});

test.skipIf(!hostedBuildAvailable())(
  "the built site serves the service workers the list names",
  () => {
    expect(rootScripts(hostedOutput)).toEqual(
      expectedWorkers(EMERGENCY_WORKER_FILES),
    );
  },
);
