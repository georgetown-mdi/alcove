import { existsSync, readFileSync } from "node:fs";
import { dirname, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { TARGETS } from "../packages/core/test/fuzz/targets.ts";
import { WORKFLOW_DIR, workflowDocument } from "./lib/workflows.mjs";

// The fuzz workflow runs only on a pull request its path filter matches, so a
// reader, a part of the fuzz test or the workflow itself left out of the filter
// would change without a fuzz run.
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FUZZ_WORKFLOW = `${WORKFLOW_DIR}/psi_reader_fuzz.yaml`;
const CORE_SOURCE = "packages/core/src/";
const ENGINE_PATHS = ["engine/**", "lib/openmined-psi.js-*"];
const CORE_TEST = "packages/core/test/";
const FUZZ_DIR = `${CORE_TEST}fuzz/`;

const read = (file) => readFileSync(resolve(repoRoot, file), "utf8");

// The file and every file under core's test/ it imports, at any depth. What it
// imports from src/ is left to the targets' `sources`.
function testImports(file, found = new Set()) {
  found.add(file);
  for (const { fileName } of ts.preProcessFile(read(file)).importedFiles) {
    if (!fileName.startsWith(".")) continue;
    const imported = posix.join(posix.dirname(file), fileName);
    if (imported.startsWith(CORE_TEST) && !found.has(imported)) {
      testImports(imported, found);
    }
  }
  return found;
}

describe("the PSI reader fuzz workflow's path filter", () => {
  const triggers = workflowDocument(repoRoot, FUZZ_WORKFLOW).on;
  const sources = [
    ...new Set(TARGETS.flatMap(({ sources: files }) => files)),
  ].map((file) => `${CORE_SOURCE}${file}`);
  const script = JSON.parse(read("packages/core/package.json")).scripts[
    "fuzz:psi"
  ];
  const runner = `packages/core/${script.replace(/^node /, "")}`;
  const helpers = [...testImports(runner)].filter(
    (file) => !file.startsWith(FUZZ_DIR),
  );

  it("runs on pull requests alone", () => {
    expect(Object.keys(triggers)).toEqual(["pull_request"]);
  });

  it("names the engine, itself, the fuzz test and every core file the targets drive, and no other", () => {
    expect([...triggers.pull_request.paths].sort()).toEqual(
      [
        ...ENGINE_PATHS,
        FUZZ_WORKFLOW,
        `${FUZZ_DIR}**`,
        ...helpers,
        ...sources,
      ].sort(),
    );
  });

  it.each([...helpers, ...sources])("names a file that exists: %s", (file) => {
    expect(existsSync(resolve(repoRoot, file))).toBe(true);
  });
});
