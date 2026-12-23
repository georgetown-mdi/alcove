import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  deploymentName,
  hostedServiceWorkerDeployment,
  serviceWorkerForDeployment,
} from "../../hosted/serviceWorkerDeployment";
import {
  serviceWorkerSource,
  serviceWorkerString,
} from "../../hosted/serviceWorkerSource";
import { hostedOutput } from "../integration/prodServer";

import { hostedBuildAvailable } from "./hostedBuildGate";

import type { ResolvedConfig } from "vite";

describe("the deployment the hosted build names in the worker", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "alcove-worker-deployment-"));
  });
  afterEach(() => {
    rmSync(root, { recursive: true });
  });

  /** A build output under `root` holding the shipped worker and one asset,
   * after the plugin has run over it. */
  function builtWorker(name: string, asset: string, file = "app.js"): string {
    const outDir = path.join(root, name);
    mkdirSync(path.join(outDir, "assets"), { recursive: true });
    writeFileSync(path.join(outDir, "serviceWorker.js"), serviceWorkerSource());
    writeFileSync(path.join(outDir, "assets", file), asset);
    const plugin = hostedServiceWorkerDeployment();
    (
      plugin.configResolved as (
        config: Pick<ResolvedConfig, "root"> & { build: { outDir: string } },
      ) => void
    )({ root, build: { outDir: name } });
    (plugin.writeBundle as { handler: () => void }).handler();
    return readFileSync(path.join(outDir, "serviceWorker.js"), "utf8");
  }

  test("is the same for two builds that write the same files", () => {
    expect(builtWorker("first", "// one")).toBe(
      builtWorker("second", "// one"),
    );
  });

  test("differs, and so do the worker's bytes, when any file or its name does", () => {
    const workers = [
      builtWorker("first", "// one"),
      builtWorker("second", "// two"),
      builtWorker("third", "// one", "renamed.js"),
    ];

    expect(
      new Set(
        workers.map((worker) => serviceWorkerString("DEPLOYMENT", worker)),
      ).size,
    ).toBe(workers.length);
    expect(new Set(workers).size).toBe(workers.length);
  });

  test("does not depend on Vite's manifest, whose order varies between builds", () => {
    writeFileSync(path.join(root, "app.js"), "// one");
    const before = deploymentName(root);
    mkdirSync(path.join(root, ".vite"));
    writeFileSync(path.join(root, ".vite", "manifest.json"), "{}");

    expect(deploymentName(root)).toBe(before);
  });

  test("covers a changed worker", () => {
    writeFileSync(path.join(root, "serviceWorker.js"), "// one");
    const before = deploymentName(root);
    writeFileSync(path.join(root, "serviceWorker.js"), "// two");

    expect(deploymentName(root)).not.toBe(before);
  });

  test.each([
    ["no such declaration", "// nothing to fill in"],
    ["two of them", `${serviceWorkerSource()}\n${serviceWorkerSource()}`],
  ])("fails the build for a worker with %s", (_case, source) => {
    expect(() => serviceWorkerForDeployment(source, "abc")).toThrow(
      /must declare .* exactly once/,
    );
  });

  test.skipIf(!hostedBuildAvailable())(
    "is all that differs between the hosted build's worker and its source",
    () => {
      const built = readFileSync(
        path.join(hostedOutput, "serviceWorker.js"),
        "utf8",
      );
      const deployment = serviceWorkerString("DEPLOYMENT", built);

      expect(deployment).toMatch(/^[0-9a-f]{16}$/);
      expect(built).toBe(
        serviceWorkerForDeployment(serviceWorkerSource(), deployment),
      );
    },
  );
});
