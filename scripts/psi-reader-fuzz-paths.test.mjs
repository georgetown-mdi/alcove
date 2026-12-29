import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { TARGETS } from "../packages/core/test/fuzz/targets.ts";
import { importClosure, packageSources } from "./check-changed.mjs";
import { WORKFLOW_DIR, workflowDocument } from "./lib/workflows.mjs";

// The fuzz workflow runs only on a pull request its path filter matches, so a
// reader, a part of the fuzz test or the workflow itself left out of the filter
// would change without a fuzz run.
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FUZZ_WORKFLOW = `${WORKFLOW_DIR}/psi_reader_fuzz.yaml`;
const ENGINE_PATHS = ["engine/**", "lib/openmined-psi.js-*"];
const CORE_TEST = "packages/core/test/";
const FUZZ_DIR = `${CORE_TEST}fuzz/`;
const TESTKIT = "packages/testkit/";
const PSI_TESTING = "packages/psi/src/testing/";

const read = (file) => readFileSync(resolve(repoRoot, file), "utf8");
const isFile = (file) =>
  statSync(resolve(repoRoot, file), { throwIfNoEntry: false })?.isFile() ??
  false;

const testkitSource = packageSources([`${TESTKIT}package.json`], read);
const PSI_HELPER = /^@alcove\/psi\/testing\/(.+)$/;
/** The file of a testkit module or of a test helper of the psi package. */
const helperSource = (specifier) => {
  const [, helper] = PSI_HELPER.exec(specifier) ?? [];
  return helper ? `${PSI_TESTING}${helper}.ts` : testkitSource(specifier);
};

describe("the PSI reader fuzz workflow's path filter", () => {
  const triggers = workflowDocument(repoRoot, FUZZ_WORKFLOW).on;
  const sources = [...new Set(TARGETS.flatMap(({ sources: files }) => files))];
  // The test helpers the fuzz test imports at any depth: core's own, the psi
  // package's and the testkit's. What it imports from the rest of a src/ is
  // left to the targets' `sources`.
  const helpers = importClosure(
    `${FUZZ_DIR}psiReaders.ts`,
    read,
    isFile,
    helperSource,
  ).filter(
    (file) =>
      (file.startsWith(CORE_TEST) && !file.startsWith(FUZZ_DIR)) ||
      file.startsWith(PSI_TESTING) ||
      file.startsWith(TESTKIT),
  );

  it("runs on pull requests alone", () => {
    expect(Object.keys(triggers)).toEqual(["pull_request"]);
  });

  it("names the engine, itself, the fuzz test and every file the targets drive, and no other", () => {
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

  it.each(sources)("names a file that exists: %s", (file) => {
    expect(existsSync(resolve(repoRoot, file))).toBe(true);
  });
});
