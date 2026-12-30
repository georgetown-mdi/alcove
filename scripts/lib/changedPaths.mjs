// The paths a diff touches, and git's own match of a path list against
// pathspecs, shared by scripts/required-suites.mjs and scripts/check-changed.mjs.

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The base a diff is taken from when no range or base is given. */
export const DEFAULT_BASE = "origin/staging";

const EMPTY_BLOB = "e69de29bb2d1d6434b8b29ae775a204c9d8ab391";

const git = (root, args, options = {}) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });

const nulSeparated = (text) => text.split("\0").filter((name) => name !== "");

/** The base ref is missing; the message says how to fix it. */
export class MissingBaseError extends Error {}

/**
 * The merge base of `base` and HEAD. Throws {@link MissingBaseError} when git
 * cannot resolve `base`.
 */
export function mergeBase(root, base = DEFAULT_BASE) {
  try {
    return git(root, ["merge-base", base, "HEAD"], {
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    throw new MissingBaseError(
      `Cannot find ${base} to diff against. Run \`git fetch origin\`, or pass an explicit range such as ${DEFAULT_BASE}...HEAD.`,
    );
  }
}

/** The untracked files git does not ignore. */
export function untrackedPaths(root) {
  return nulSeparated(
    git(root, ["ls-files", "--others", "--exclude-standard", "-z"]),
  );
}

/**
 * The paths a diff touches. With a `range`, exactly `git diff --name-only
 * <range>`; without one, the merge base with `base` against the working tree,
 * plus untracked files. Renames are not detected, so a moved file lists its old
 * and new path. `diffFilter`, when given, is passed to git's `--diff-filter`
 * and keeps the untracked files only when it admits added ones.
 */
export function changedPaths(
  root,
  range,
  { base = DEFAULT_BASE, diffFilter } = {},
) {
  const filter =
    diffFilter === undefined ? [] : [`--diff-filter=${diffFilter}`];
  if (range !== undefined) {
    return nulSeparated(
      git(root, [
        "diff",
        "--name-only",
        "--no-renames",
        ...filter,
        "-z",
        range,
        "--",
      ]),
    );
  }
  const from = mergeBase(root, base);
  const tracked = nulSeparated(
    git(root, [
      "diff",
      "--name-only",
      "--no-renames",
      ...filter,
      "-z",
      from,
      "--",
    ]),
  );
  const untracked =
    diffFilter === undefined || diffFilter.includes("A")
      ? untrackedPaths(root)
      : [];
  return [...new Set([...tracked, ...untracked])].sort();
}

/**
 * The subset of `paths` git matches against `pathspecs`. The names go into a
 * throwaway index so that git, not a reimplementation of its globbing, decides
 * each match, deleted and never-committed paths included.
 */
export function matchPaths(root, paths, pathspecs) {
  if (paths.length === 0 || pathspecs.length === 0) return [];
  const dir = mkdtempSync(join(tmpdir(), "changed-paths-"));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, "index") };
    git(root, ["update-index", "--index-info"], {
      env,
      input: paths.map((path) => `100644 ${EMPTY_BLOB}\t${path}\n`).join(""),
    });
    return nulSeparated(
      git(root, ["ls-files", "-z", "--", ...pathspecs], { env }),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A glob as a git pathspec, matched the way the path-scope action matches it. */
export const globPathspec = (glob) => `:(glob)${glob}`;

/**
 * The path-scope action's pathspecs for its `paths` input: each glob as a
 * `:(glob)` pathspec and each `!` line as an excluding one.
 */
export function scopePathspecs(globs) {
  return globs.map((glob) =>
    glob.startsWith("!") ? `:(exclude,glob)${glob.slice(1)}` : `:(glob)${glob}`,
  );
}
