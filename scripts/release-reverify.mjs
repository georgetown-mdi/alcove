#!/usr/bin/env node
// The daily re-check of the published releases, run by verify-release.yaml on
// its schedule (docs/RELEASES.md, The post-release checks):
//
//   node scripts/release-reverify.mjs
//
// Registry tags can be moved and signatures removed after a release passed
// its own verification, so this reads every published release in the
// supported majors back again: a GitHub Release that is not a draft, on a
// release tag, in the current major or the previous one, where a 0.x release
// is not a previous major once a 1.x release is published (SECURITY.md,
// Supported Versions). Prereleases of those majors count. Each release runs
// through scripts/release-read-back.mjs --version, in version order, one after
// another, so the registry reads of one run come from one runner in sequence.
//
// The read-back writes its own log lines, annotations and summary. This writes
// the `failed` step output that verify-release.yaml's scheduled issue reads,
// one `vX.Y.Z <kind> <reference>` line per failed check, or one `vX.Y.Z <text>`
// line for a read-back that exited non-zero naming none, and exits 1 when any
// release failed or when no release was found to verify. Needs `gh` with a token that reads
// the repository's releases, GITHUB_REPOSITORY, and what the read-back needs.

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  isPrereleaseVersion,
  parseReleaseVersion,
  taggedVersion,
} from "./lib/releaseManifest.mjs";
import {
  comparePublishedVersions,
  readRepositoryReleases,
} from "./release-line.mjs";

const READ_BACK = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "release-read-back.mjs",
);

const majorOf = (version) => parseReleaseVersion(version)[0];

/**
 * The lowest major still supported, given the published `versions`: the
 * previous major of the newest final release, except that 0.x is not a
 * previous major, and 0 while no final release above 0.x is published.
 */
export function lowestSupportedMajor(versions) {
  const finals = versions.filter((version) => !isPrereleaseVersion(version));
  if (finals.length === 0) return 0;
  const current = Math.max(...finals.map(majorOf));
  return current <= 1 ? current : current - 1;
}

/**
 * The versions of `releases`, GitHub Releases as the REST API lists them, that
 * the re-check reads: each published release in a supported major, oldest
 * first.
 */
export function supportedReleases(releases) {
  const published = releases
    .filter((release) => release.draft === false)
    .map((release) => taggedVersion(release.tag_name))
    .filter((version) => version !== undefined);
  const lowest = lowestSupportedMajor(published);
  return [...new Set(published)]
    .filter((version) => majorOf(version) >= lowest)
    .sort(comparePublishedVersions);
}

/**
 * The lines of the multiline output `name` in `text`, a GITHUB_OUTPUT file's
 * contents, or an empty list when the file does not set it.
 */
export function outputLines(text, name) {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.startsWith(`${name}<<`));
  if (start === -1) return [];
  const delimiter = lines[start].slice(name.length + 2);
  const end = lines.indexOf(delimiter, start + 1);
  if (end === -1) return [];
  return lines.slice(start + 1, end).filter((line) => line !== "");
}

/**
 * The re-check of `versions`: `runReadBack(version)` returns the read-back's
 * `{status, failed}`, `failed` its failed checks as `<kind> <reference>`.
 * Returns `{exitCode, failed, errors}`, `failed` as `vX.Y.Z <kind>
 * <reference>` lines.
 */
export function reverify(versions, runReadBack) {
  if (versions.length === 0) {
    return {
      exitCode: 1,
      failed: [],
      errors: [
        "No published release in a supported major was found to verify. The list of the repository's GitHub Releases is read with gh; check that it lists the published releases.",
      ],
    };
  }
  const failed = [];
  const errors = [];
  for (const version of versions) {
    const { status, failed: checks } = runReadBack(version);
    failed.push(...checks.map((check) => `v${version} ${check}`));
    if (status !== 0 && checks.length === 0) {
      failed.push(
        `v${version} The verification stopped before it named a failed check; the run's log says where.`,
      );
      errors.push(
        `The verification of release ${version} exited ${status} and named no failed check. Its log above says where it stopped.`,
      );
    }
  }
  const failedReleases = new Set(failed.map((line) => line.split(" ")[0]));
  if (failedReleases.size > 0) {
    errors.push(
      `${failedReleases.size} of ${versions.length} releases failed their verification: ${[...failedReleases].join(", ")}. What to do: docs/RELEASES.md, The post-release checks.`,
    );
  }
  return { exitCode: errors.length > 0 ? 1 : 0, failed, errors };
}

/**
 * scripts/release-read-back.mjs run on `version`, its output to this
 * process's, with a GITHUB_OUTPUT of its own from which its `failed` output is
 * read. The token that listed the releases is not passed on.
 */
function runReadBack(version) {
  const directory = mkdtempSync(join(tmpdir(), "release-reverify-"));
  const outputFile = join(directory, "output");
  try {
    const env = { ...process.env, GITHUB_OUTPUT: outputFile };
    delete env.GH_TOKEN;
    delete env.GITHUB_TOKEN;
    const result = spawnSync(
      process.execPath,
      [READ_BACK, "--version", version],
      { env, stdio: "inherit" },
    );
    let text = "";
    try {
      text = readFileSync(outputFile, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    return { status: result.status ?? 1, failed: outputLines(text, "failed") };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

// CLI entry: only runs when invoked directly, so a test can import the
// functions without the process.exit.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const versions = supportedReleases(readRepositoryReleases());
  console.log(
    `Published releases in the supported majors: ${versions.join(", ") || "none"}`,
  );
  const outcome = reverify(versions, runReadBack);
  if (process.env.GITHUB_OUTPUT && outcome.failed.length > 0) {
    const delimiter = `FAILED_${randomUUID()}`;
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      [`failed<<${delimiter}`, ...outcome.failed, delimiter, ""].join("\n"),
    );
  }
  for (const line of outcome.errors) console.error(line);
  process.exit(outcome.exitCode);
}
