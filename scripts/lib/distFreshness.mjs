// The suites that run the built CLI (apps/cli/dist) call requireFreshCliBundle:
// the bundle holds its own copy of the workspace packages it uses, so a run
// whose bundle predates a source of any of them tests yesterday's code and
// reports failures that belong to the build. It is called by each suite that
// runs the bundle and not registered run-wide: a run that uses no bundle needs
// none.
//
// Freshness is an mtime comparison, which reads the filesystem's clock rather
// than the build's inputs: it detects the ordinary staleness (an edited or
// checked-out source newer than the bundle) and cannot detect a bundle built
// from a source that was later reverted to identical bytes.

import { readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";

import { cliBundlePackages } from "./cliBundle.mjs";

/** Opt-out to run against the bundle as it stands. */
export const ALLOW_STALE_ENV = "ALCOVE_ALLOW_STALE_DIST";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

/**
 * `apps/cli`: the two files rollup writes, the \`entries\`, and the \`sources\` its
 * build reads, relative to \`dir\`: its own, and those of every workspace package
 * the bundle inlines. No package.json: npm rewrites it during some install
 * flows, which would report staleness the build cannot resolve.
 */
export const CLI_BUNDLE = {
  name: "alcove",
  dir: join(repoRoot, "apps/cli"),
  entries: ["dist/index.js", "dist/psiWorker.worker.js"],
  sources: [
    "src",
    "rollup.config.mjs",
    "../../scripts/lib/bundleNotices.mjs",
    "../../scripts/lib/cliBundle.mjs",
    "../../scripts/lib/transpileTypeScript.mjs",
    ...cliBundlePackages(repoRoot).workspaces.map(
      ({ dir }) => `../../${dir}/src`,
    ),
  ],
  buildCommand: "npm run build -w apps/cli",
};

// The newest file in a tree, or null where the path does not exist. Returns the
// path alongside the time so the error can name the file that outran the build.
function newestUnder(root, path) {
  let newest = null;
  const visit = (relPath) => {
    let stats;
    try {
      stats = statSync(join(root, relPath));
    } catch {
      return;
    }
    if (stats.isDirectory()) {
      for (const child of readdirSync(join(root, relPath))) {
        visit(join(relPath, child));
      }
      return;
    }
    if (newest === null || stats.mtimeMs > newest.mtimeMs) {
      newest = { path: relPath, mtimeMs: stats.mtimeMs };
    }
  };
  visit(path);
  return newest;
}

/**
 * `null` when the bundle's built files are at least as new as every source it is
 * built from, otherwise what is wrong: `{ kind: "missing", missing }` for an
 * absent artifact, or `{ kind: "stale", source, dist }` naming the newest
 * source and the artifact it outran.
 */
export function describeDistStaleness(pkg) {
  const missing = [];
  let oldestDist = null;
  for (const entry of pkg.entries) {
    let stats;
    try {
      stats = statSync(join(pkg.dir, entry));
    } catch {
      missing.push(entry);
      continue;
    }
    if (oldestDist === null || stats.mtimeMs < oldestDist.mtimeMs) {
      oldestDist = { path: entry, mtimeMs: stats.mtimeMs };
    }
  }
  if (missing.length > 0) return { kind: "missing", missing };

  let newestSource = null;
  for (const path of pkg.sources) {
    const candidate = newestUnder(pkg.dir, path);
    if (candidate === null) continue;
    if (newestSource === null || candidate.mtimeMs > newestSource.mtimeMs) {
      newestSource = candidate;
    }
  }
  if (newestSource === null || newestSource.mtimeMs <= oldestDist.mtimeMs) {
    return null;
  }
  return { kind: "stale", source: newestSource, dist: oldestDist };
}

const stamp = (mtimeMs) => new Date(mtimeMs).toISOString();

/** One package's line of the error, locating each file from `cwd`. */
function describeCause(staleness, pkg, cwd) {
  const where = relative(cwd, pkg.dir) || pkg.dir;
  const at = (path) => join(where, path);
  return staleness.kind === "missing"
    ? `${pkg.name} has no built dist: ` +
        `${staleness.missing.map(at).join(", ")} ` +
        `${staleness.missing.length === 1 ? "is" : "are"} missing.`
    : `${pkg.name}'s built dist is older than its sources: ` +
        `${at(staleness.source.path)} (${stamp(staleness.source.mtimeMs)}) is newer ` +
        `than ${at(staleness.dist.path)} (${stamp(staleness.dist.mtimeMs)}).`;
}

/** The error text for a bundle whose `staleness` is as {@link describeDistStaleness} gives it. */
export function formatDistStaleness(pkg, staleness, cwd = process.cwd()) {
  return (
    `${describeCause(staleness, pkg, cwd)}\nThe suites run the built CLI, so ` +
    `this run would report failures that belong to the build rather than to ` +
    `the code under test. Rebuild first:\n\n    ${pkg.buildCommand}\n\n` +
    `Set ${ALLOW_STALE_ENV}=1 to run against the dist as it stands.`
  );
}

/**
 * Throws when part of the built CLI is missing or older than its sources. A CLI
 * that was never built passes: the caller decides whether that skips or fails.
 */
export function requireFreshCliBundle({
  bundle = CLI_BUNDLE,
  env = process.env,
} = {}) {
  if (env[ALLOW_STALE_ENV] === "1") return;
  const staleness = describeDistStaleness(bundle);
  if (staleness === null) return;
  if (
    staleness.kind === "missing" &&
    staleness.missing.length === bundle.entries.length
  )
    return;
  throw new Error(formatDistStaleness(bundle, staleness));
}
