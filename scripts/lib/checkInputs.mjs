// What a `check:*` script builds the inputs it declares to
// scripts/check-changed.mjs from: paths and globs relative to the repository
// root, the globs as git's `:(glob)` pathspecs read them.
// scripts/check-inputs.test.mjs holds each declaration to what the check reads.

import { readFileSync } from "node:fs";
import { posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(
  fileURLToPath(new URL("../..", import.meta.url)),
);

const RELATIVE_EXTENDS = /"extends"\s*:\s*"(\.{1,2}\/[^"]+)"/;

/** The globs matching every file under each of `dirs`. */
export const filesIn = (dirs) => dirs.map((dir) => `${dir}/**`);

/**
 * What a check that takes the library packages from
 * scripts/lib/libraryPackages.mjs reads to find them: any file added or deleted
 * under packages/ can add or remove one.
 */
export const LIBRARY_LISTING = {
  inputs: ["packages/*/package.json"],
  addedOrDeletedInputs: ["packages/**"],
};

/**
 * The package at `dir`, relative to the root, and every package of this
 * repository its manifest reaches through `dependencies`.
 */
export function packageClosure(dir) {
  const closure = [];
  const pending = [dir];
  while (pending.length > 0) {
    const next = pending.pop();
    if (closure.includes(next)) continue;
    closure.push(next);
    const { dependencies = {} } = JSON.parse(
      readFileSync(resolve(repositoryRoot, next, "package.json"), "utf8"),
    );
    for (const range of Object.values(dependencies))
      if (range.startsWith("file:") && !range.endsWith(".tgz"))
        pending.push(posix.join(next, range.slice("file:".length)));
  }
  return closure;
}

/**
 * What a check that loads the package at `dir`, relative to the root, reads
 * besides what its import graph names. For that package and each one of its
 * closure: every source file, the manifest that says which file a name loads,
 * and the tsconfigs its sources are read under.
 */
export function packageSourceInputs(dir) {
  return [
    ...new Set(
      packageClosure(dir).flatMap((each) => [
        `${each}/src/**`,
        `${each}/package.json`,
        ...tsconfigChain(repositoryRoot, `${each}/tsconfig.json`),
      ]),
    ),
  ];
}

/** The files matching `name` at the root and in each workspace of `root`. */
export function workspaceFiles(root, name) {
  const { workspaces } = JSON.parse(
    readFileSync(resolve(root, "package.json"), "utf8"),
  );
  return [name, ...workspaces.map((glob) => `${glob}/${name}`)];
}

/** `tsconfig` and the tsconfigs it extends by a relative path, relative to `root`. */
export function tsconfigChain(root, tsconfig) {
  const chain = [];
  let path = tsconfig;
  while (path !== undefined && !chain.includes(path)) {
    chain.push(path);
    const extended = RELATIVE_EXTENDS.exec(
      readFileSync(resolve(root, path), "utf8"),
    )?.[1];
    path = extended && posix.join(posix.dirname(path), extended);
  }
  return chain;
}
