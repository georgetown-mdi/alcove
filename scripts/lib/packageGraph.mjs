// The workspace packages and which of them a change to one reaches, read from
// their manifests. Shared by scripts/check-changed.mjs and
// scripts/lib/affectedLibraries.mjs.

import { globSync, readFileSync } from "node:fs";
import { posix, resolve, sep } from "node:path";

/**
 * The workspaces of the root package.json under `root`, sorted by directory:
 * each one's name, whether it declares a `test` script, and the packages its
 * shipped source (`depends`) and its tests alone (`developmentDepends`)
 * declare. Throws on a manifest that does not parse.
 */
export function workspacePackages(root) {
  const manifest = (path) =>
    JSON.parse(readFileSync(resolve(root, path), "utf8"));
  return manifest("package.json")
    .workspaces.flatMap((glob) =>
      globSync(`${glob}/package.json`, { cwd: root }),
    )
    .map((path) => path.split(sep).join(posix.sep))
    .sort()
    .map((path) => {
      const json = manifest(path);
      return {
        name: json.name,
        dir: posix.dirname(path),
        hasTests: json.scripts?.test !== undefined,
        depends: Object.keys({
          ...json.dependencies,
          ...json.optionalDependencies,
          ...json.peerDependencies,
        }),
        developmentDepends: Object.keys(json.devDependencies ?? {}),
      };
    });
}

/**
 * The workspaces consuming each workspace package, by directory: those whose
 * `depends` reach it, directly or through another, and those whose
 * `developmentDepends` name it or one of these. A development dependency is
 * followed no further, so a package reached only through another's
 * `src/testing` module, which can import one, is left out.
 * scripts/lib/affectedLibraries.test.mjs refuses such an import by a library
 * package's tests; no test covers the apps.
 */
export function consumersOf(packages) {
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg.dir]));
  const directBy = (list) => {
    const direct = new Map(packages.map((pkg) => [pkg.dir, []]));
    for (const pkg of packages)
      for (const name of pkg[list] ?? [])
        direct.get(byName.get(name))?.push(pkg.dir);
    return direct;
  };
  const shipping = directBy("depends");
  const testing = directBy("developmentDepends");
  return new Map(
    packages.map(({ dir }) => {
      const reached = new Set([dir]);
      for (const next of reached)
        for (const consumer of shipping.get(next)) reached.add(consumer);
      for (const next of [...reached])
        for (const consumer of testing.get(next)) reached.add(consumer);
      reached.delete(dir);
      return [dir, reached];
    }),
  );
}
