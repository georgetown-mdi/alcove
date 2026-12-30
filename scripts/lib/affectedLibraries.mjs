// Which library packages' tests a pull request runs in CI: those of the
// packages it changes and of the packages consuming them, and besides them the
// tests that read files outside their package. How the two are told apart, and
// what runs everything: docs/TESTING.md, "What a pull request runs of the
// library".

import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

import { matchPaths, scopePathspecs } from "./changedPaths.mjs";
import { OUTSIDE_TEST_SUFFIX, libraryPackageDirs } from "./libraryPackages.mjs";
import { consumersOf, workspacePackages } from "./packageGraph.mjs";
import { WORKFLOW_DIR, pathScope, workflowDocument } from "./workflows.mjs";

/** The workflow whose legs run the library's tests. */
export const LIBRARY_WORKFLOW = `${WORKFLOW_DIR}/web_build_and_test.yaml`;

/**
 * The shared test material, whose change runs every library test: counted as
 * used by all of them, whether or not each manifest declares it.
 */
const TEST_MATERIAL = "packages/testkit";

const MARKDOWN = /\.md$/;

/**
 * The packages of `libraries` whose tests a change of `paths` runs, with why
 * when that is every one. `packages` is the graph {@link workspacePackages}
 * reads, and `runsEverything` tells the paths no package owns that any library
 * test can depend on.
 */
export function affectedLibraries(
  paths,
  { packages, libraries, runsEverything },
) {
  const consumers = consumersOf(packages);
  const parents = new Set(packages.map(({ dir }) => dir.split("/")[0]));
  const reached = new Set();
  for (const path of paths) {
    const owner = packages.find(({ dir }) => path.startsWith(`${dir}/`));
    if (owner?.dir === TEST_MATERIAL)
      return { dirs: libraries, everything: `${path} changed` };
    if (owner) {
      reached.add(owner.dir);
      for (const dir of consumers.get(owner.dir)) reached.add(dir);
    } else if (parents.has(path.split("/")[0]))
      return { dirs: libraries, everything: `no package owns ${path}` };
    else if (runsEverything(path))
      return { dirs: libraries, everything: `${path} changed` };
  }
  return { dirs: libraries.filter((dir) => reached.has(dir)) };
}

/**
 * Those of `paths` that run every library test when no package owns them: the
 * ones in the {@link LIBRARY_WORKFLOW}'s path scope, and the scripts and the
 * files at the root of the repository, markdown apart.
 */
export function pathsRunningEverything(root, paths) {
  const scope = pathScope(
    workflowDocument(root, LIBRARY_WORKFLOW),
    LIBRARY_WORKFLOW,
  );
  const inScope = new Set(matchPaths(root, paths, scopePathspecs(scope)));
  return paths.filter(
    (path) =>
      inScope.has(path) ||
      (/^(?:scripts\/|[^/]+$)/.test(path) && !MARKDOWN.test(path)),
  );
}

/**
 * {@link affectedLibraries} for the repository at `root`. `changed` returns the
 * changed paths; when it, or a manifest or the workflow, cannot be read, every
 * package is chosen.
 */
export function selectLibraries(root, changed) {
  const libraries = libraryPackageDirs(root);
  try {
    const paths = changed();
    const everything = new Set(pathsRunningEverything(root, paths));
    return affectedLibraries(paths, {
      packages: workspacePackages(root),
      libraries,
      runsEverything: (path) => everything.has(path),
    });
  } catch (error) {
    return {
      dirs: libraries,
      everything: `the change could not be read: ${error.message}`,
    };
  }
}

/** Whether the package at `dir` has a test that reads outside it. */
export function hasOutsideTests(root, dir) {
  const tests = resolve(root, dir, "test");
  return (
    existsSync(tests) &&
    readdirSync(tests).some((name) => name.endsWith(OUTSIDE_TEST_SUFFIX))
  );
}
