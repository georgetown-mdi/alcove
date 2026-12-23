#!/usr/bin/env node
// What .claude/scripts/worktree-init.sh takes from the shared copy in the primary
// checkout for a new worktree, once its node_modules is in place:
//
//   worktree-seed.mjs <worktree> dists    copy or build each built package
//   worktree-seed.mjs <worktree> caches   copy the eslint and tsc caches
//
// A dist is copied only where one built from byte-identical inputs was shared;
// every build made here is shared for the next worktree.

import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
} from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  INSTALL_INPUTS,
  SHARED_DIR,
  builtDeclarations,
  digestOf,
  filesUnder,
  primaryCheckout,
  prune,
  seedCaches,
} from "./lib/checkCaches.mjs";
import { BUILT_PACKAGES, describeDistStaleness } from "./lib/distFreshness.mjs";

const inPackage = (name, paths) =>
  paths.map((path) => `packages/${name}/${path}`);

/**
 * What each built package's build reads, by its directory under packages/,
 * besides the installed dependencies: every `sources` entry of
 * `BUILT_PACKAGES` and the files outside them.
 */
export const DIST_INPUTS = {
  core: {
    paths: [
      ...inPackage("core", [
        "src",
        "package.json",
        "rollup.config.ts",
        "tsconfig.json",
        "tsconfig.rollup.json",
      ]),
      "tsconfig.base.json",
      "scripts/lib/bundleNotices.mjs",
    ],
  },
  "cli-contract": {
    paths: [
      ...inPackage("cli-contract", [
        "src",
        "package.json",
        "tsconfig.json",
        "tsconfig.build.json",
      ]),
      "tsconfig.base.json",
    ],
    // Its build reads core's declarations.
    declarations: true,
  },
};

/** The digest of everything the build of package `name` reads at `root`. */
export function distDigest(root, name) {
  const { paths, declarations } = DIST_INPUTS[name];
  return digestOf(root, [
    ...INSTALL_INPUTS,
    ...paths.flatMap((path) => filesUnder(root, path)),
    // Core's alone: cli-contract's own change as it builds.
    ...(declarations
      ? builtDeclarations(root).filter((file) =>
          file.startsWith("packages/core/"),
        )
      : []),
  ]);
}

/**
 * Gives the checkout at `root` the dist of `pkg`, an entry of `BUILT_PACKAGES`:
 * the shared one built from the same inputs where there is one, and otherwise a
 * build of its own, which is then shared. Returns "copied" or "built".
 */
export function provisionDist(root, pkg, build) {
  const name = basename(pkg.dir);
  const dir = join(root, "packages", name);
  const dist = join(dir, "dist");
  const target = { ...pkg, dir };
  const store = join(primaryCheckout(root), SHARED_DIR, "dist");
  const digest = distDigest(root, name);
  const shared = join(store, `${name}-${digest}`);

  if (!existsSync(dist) && existsSync(shared)) {
    try {
      cpSync(shared, dist, { recursive: true });
      if (describeDistStaleness(target) === null) return "copied";
    } catch {
      // A copy another run pruned midway: build instead.
    }
    rmSync(dist, { recursive: true, force: true });
  }

  build(pkg);
  // Shared only if no source moved while it was being built.
  if (
    !existsSync(shared) &&
    existsSync(dist) &&
    distDigest(root, name) === digest
  ) {
    try {
      mkdirSync(store, { recursive: true });
      const partial = mkdtempSync(join(store, "partial-"));
      cpSync(dist, partial, { recursive: true });
      renameSync(partial, shared);
      prune(store, new RegExp(`^${name}-[0-9a-f]+$`), `${name}-${digest}`);
    } catch (error) {
      console.warn(
        `worktree-init: ${pkg.name}'s dist was not shared: ${error.message}`,
      );
    }
  }
  return "built";
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [worktree, what] = process.argv.slice(2);
  if (!worktree || !["dists", "caches"].includes(what)) {
    console.error("Usage: worktree-seed.mjs <worktree> dists|caches");
    process.exit(2);
  }
  const root = realpathSync(worktree);
  if (what === "dists") {
    for (const pkg of BUILT_PACKAGES) {
      const how = provisionDist(root, pkg, () => {
        console.log(`worktree-init: building ${pkg.name} ...`);
        execFileSync(
          "npm",
          ["run", "build", "-w", `packages/${basename(pkg.dir)}`],
          {
            cwd: root,
            stdio: ["ignore", "ignore", "inherit"],
          },
        );
      });
      if (how === "copied")
        console.log(
          `worktree-init: copied ${pkg.name}'s dist, built from the same inputs.`,
        );
    }
  } else {
    const seeded = seedCaches(root);
    console.log(
      `worktree-init: ${seeded.length} lint and typecheck cache(s) copied from ${join(primaryCheckout(root), SHARED_DIR)}.`,
    );
  }
}
