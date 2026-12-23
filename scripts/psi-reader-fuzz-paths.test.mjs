import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { TARGETS } from "../packages/core/test/fuzz/targets.ts";
import { WORKFLOW_DIR, workflowDocument } from "./lib/workflows.mjs";

// The fuzz workflow runs only on a pull request that changes the engine or a
// reader under fuzz, so a reader its filter leaves out would change unfuzzed.
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FUZZ_WORKFLOW = `${WORKFLOW_DIR}/psi_reader_fuzz.yaml`;
const CORE_SOURCE = "packages/core/src/";
const ENGINE_PATHS = ["engine/**", "lib/openmined-psi.js-*"];

describe("the PSI reader fuzz workflow's path filter", () => {
  const triggers = workflowDocument(repoRoot, FUZZ_WORKFLOW).on;
  const sources = [
    ...new Set(TARGETS.flatMap(({ sources: files }) => files)),
  ].map((file) => `${CORE_SOURCE}${file}`);

  it("runs on pull requests alone", () => {
    expect(Object.keys(triggers)).toEqual(["pull_request"]);
  });

  it("names the engine and every core file the targets drive, and no other", () => {
    expect([...triggers.pull_request.paths].sort()).toEqual(
      [...ENGINE_PATHS, ...sources].sort(),
    );
  });

  it.each(sources)("names a file that exists: %s", (file) => {
    expect(existsSync(resolve(repoRoot, file))).toBe(true);
  });
});
