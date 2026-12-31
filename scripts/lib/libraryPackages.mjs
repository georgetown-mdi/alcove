// The library packages: every package under packages/ except those
// NON_LIBRARY_PACKAGES names, so a new one is held to the library rules before
// anyone lists it. A check or lint rule over the libraries takes its folders
// from here. A workflow path filter cannot import this module, so it names
// packages/ by glob; libraryPackages.test.mjs holds each such filter to match a
// package nobody has listed.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

/**
 * How the name of a test file that reads outside its package ends. CI runs it
 * on every pull request, whatever changed (`npm run test:repository`). The lint rule in
 * eslint.outside-paths.mjs refuses an outside path in a test named otherwise.
 */
export const OUTSIDE_TEST_SUFFIX = ".repository.test.ts";

/** The directories under packages/ that are not libraries: the services, the CLI's machine interface, and the shared test material. */
export const NON_LIBRARY_PACKAGES = [
  "cli-contract",
  "peerjs-broker",
  "sftp-relay",
  "testkit",
  "websocket-relay",
  "websocket-service",
];

/**
 * The libraries linted under the web app's rules as well as the library ones,
 * their type-aware rules included: source the web app and the console server
 * both load.
 */
export const WEB_RULE_PACKAGES = [
  "packages/console-job-api",
  "packages/page-serving",
  "packages/printed-run-commands",
  "packages/sample-data",
];

/**
 * The library package directories under `root`, repository-relative and
 * sorted. A directory with neither a package.json nor a src/ holds only what a
 * build or an install left behind, and is not one.
 */
export function libraryPackageDirs(root = repositoryRoot) {
  return readdirSync(resolve(root, "packages"), { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        !NON_LIBRARY_PACKAGES.includes(entry.name) &&
        ["package.json", "src"].some((name) =>
          existsSync(resolve(root, "packages", entry.name, name)),
        ),
    )
    .map((entry) => `packages/${entry.name}`)
    .sort();
}

/** The `src` tree of each library package under `root`. */
export function librarySourceDirs(root = repositoryRoot) {
  return libraryPackageDirs(root).map((dir) => `${dir}/src`);
}

/** The manifest of the package at `dir` under `root`, empty when it has none. */
export function packageManifest(dir, root = repositoryRoot) {
  const path = resolve(root, dir, "package.json");
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
}

/** The package name of each library package under `root`, by directory name where no manifest states one. */
export function libraryPackageNames(root = repositoryRoot) {
  return libraryPackageDirs(root).map(
    (dir) =>
      packageManifest(dir, root).name ??
      `@alcove/${dir.slice("packages/".length)}`,
  );
}
