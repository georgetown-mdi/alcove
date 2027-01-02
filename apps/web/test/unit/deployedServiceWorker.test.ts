import {
  cpSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { build } from "vite";

import {
  BUILD_FILE_ID,
  EMERGENCY_WORKER_FILES,
  buildFileNames,
  emergencyServiceWorkerSource,
  emergencyWorkerFiles,
} from "../../hosted/deployedServiceWorker";
import {
  serviceWorkerPath,
  serviceWorkerSource,
} from "../../hosted/serviceWorkerSource";
import { hostedBuildConfig } from "../../vite.hosted.config";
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

// That no two builds of an incident share a file name is held on real builds,
// in test/integration/emergencyServiceWorker.test.ts.
describe("the script and style file names of a hosted build", () => {
  afterEach(() => void vi.unstubAllEnvs());

  const configure = (workerFiles: ReadonlyArray<string>, buildFileId: string) =>
    hostedBuildConfig(
      workerFiles,
      buildFileId,
    )({ command: "build", mode: "production" });
  beforeEach(
    () => void vi.stubEnv("VITE_SIGNALING_SERVER_URL", "ws://127.0.0.1/api/"),
  );

  test("are left to Vite with no id, which fails the build while an emergency worker is listed", () => {
    expect(buildFileNames([], "")).toEqual({});
    expect(configure([], "").worker?.rollupOptions?.output).toEqual({});
    expect(() => configure(["saved/w.js"], "")).toThrow(
      /BUILD_FILE_ID is empty/,
    );
  });

  test.each([
    { deployed: "an emergency worker", workerFiles: ["saved/w.js"] },
    { deployed: "the normal worker alone", workerFiles: [] },
  ])("hold the id with $deployed listed", ({ workerFiles }) => {
    const names = {
      entryFileNames: "assets/[name]-0123456789abcdef-[hash].js",
      chunkFileNames: "assets/[name]-0123456789abcdef-[hash].js",
      assetFileNames: "assets/[name]-0123456789abcdef-[hash][extname]",
    };
    const { build: page, worker } = configure(workerFiles, "0123456789abcdef");
    expect(page?.rollupOptions?.output).toMatchObject(names);
    expect(worker?.rollupOptions?.output).toEqual(names);
  });

  test.skipIf(!hostedBuildAvailable())(
    "hold the id in the built site whenever there is one",
    () => {
      const codeFiles = readdirSync(join(hostedOutput, "assets")).filter(
        (name) => /\.(?:js|css)$/.test(name),
      );
      expect(codeFiles.length).toBeGreaterThan(0);
      const buildFileId: string = BUILD_FILE_ID;
      const withoutId = codeFiles.filter(
        (name) => buildFileId === "" || !name.includes(`-${buildFileId}-`),
      );
      expect(withoutId).toEqual(buildFileId === "" ? codeFiles : []);
    },
  );
});
