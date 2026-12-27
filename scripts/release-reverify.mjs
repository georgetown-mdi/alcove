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
// The digests each is compared with come from the notes of its GitHub Release,
// as listed here, handed to the read-back in a file (--record).
//
// The read-back writes its own log lines, annotations and summary. This writes
// the `failed` step output that verify-release.yaml's scheduled issue reads,
// and exits 1 when any release failed, when any run did not complete, or when
// no release was found to verify. A verification that ran and failed is one
// `vX.Y.Z <kind> <reference>` line per failed check. A run that could not
// complete is a `vX.Y.Z run <text>` line: one for each check that timed out or
// was refused under a request or pull limit, and one for a read-back that
// exited non-zero naming no failed check and no such check. Each names its
// release alone, so it goes to that release's issue, which reports it apart
// from the failed checks. Needs `gh` with a token that reads the repository's
// releases, GITHUB_REPOSITORY, and what the read-back needs.

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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
 * The notes of the published release of `version` among `releases`, GitHub
 * Releases as the REST API lists them, which hold its digest record. Empty
 * when the release has none, which the read-back reports as a missing record.
 */
export function publishedNotes(releases, version) {
  return (
    releases.find(
      (release) =>
        release.draft === false && taggedVersion(release.tag_name) === version,
    )?.body ?? ""
  );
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
 * `{status, failed, incomplete}`, `failed` its failed checks as `<kind>
 * <reference>` and `incomplete` its checks that did not complete as `<kind>
 * <reference> <reason>`. Returns `{exitCode, failed, errors}`, `failed` as
 * `vX.Y.Z <kind> <reference>` lines for the checks that failed, and `vX.Y.Z
 * run <text>` lines for the runs that did not complete, whose text says the
 * run's log link is above it in the issue.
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
  const failedReleases = new Set();
  const unfinishedReleases = new Set();
  for (const version of versions) {
    const {
      status,
      failed: checks,
      incomplete: unfinished,
    } = runReadBack(version);
    failed.push(...checks.map((check) => `v${version} ${check}`));
    if (checks.length > 0) failedReleases.add(`v${version}`);
    for (const line of unfinished) {
      const [kind, reference, ...reason] = line.split(" ");
      failed.push(
        `v${version} run The ${kind} check of ${reference} did not complete (${reason.join(" ")}), so it says nothing about the release. The run's log, linked above, has the detail.`,
      );
      unfinishedReleases.add(`v${version}`);
    }
    if (status !== 0 && checks.length === 0 && unfinished.length === 0) {
      failed.push(
        `v${version} run The run stopped before it finished the verification, so it did not show the release to pass or fail. The run's log, linked above, says where it stopped.`,
      );
      errors.push(
        `The verification of release ${version} exited ${status} and named no failed check. Its log above says where it stopped.`,
      );
    }
  }
  if (failedReleases.size > 0) {
    errors.push(
      `${failedReleases.size} of ${versions.length} releases failed their verification: ${[...failedReleases].join(", ")}. What to do: docs/RELEASES.md, The post-release checks.`,
    );
  }
  if (unfinishedReleases.size > 0) {
    errors.push(
      `The run did not complete the verification of ${unfinishedReleases.size} of ${versions.length} releases: ${[...unfinishedReleases].join(", ")}. A timeout or a pull-limit refusal says nothing about a release; run the verification again later. What to do: docs/RELEASES.md, The post-release checks.`,
    );
  }
  return { exitCode: errors.length > 0 ? 1 : 0, failed, errors };
}

/**
 * scripts/release-read-back.mjs run on `version` and `notes`, the text of its
 * GitHub Release, its output to this process's, with a GITHUB_OUTPUT of its own
 * from which its `failed` output is read. The token that listed the releases
 * is not passed on.
 */
export function runReadBack(version, notes, spawn = spawnSync) {
  const directory = mkdtempSync(join(tmpdir(), "release-reverify-"));
  const outputFile = join(directory, "output");
  const recordFile = join(directory, "record.md");
  try {
    writeFileSync(recordFile, notes);
    const env = { ...process.env, GITHUB_OUTPUT: outputFile };
    delete env.GH_TOKEN;
    delete env.GITHUB_TOKEN;
    const result = spawn(
      process.execPath,
      [READ_BACK, "--version", version, "--record", recordFile],
      { env, stdio: "inherit" },
    );
    let text = "";
    try {
      text = readFileSync(outputFile, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    return {
      status: result.status ?? 1,
      failed: outputLines(text, "failed"),
      incomplete: outputLines(text, "incomplete"),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

// CLI entry: only runs when invoked directly, so a test can import the
// functions without the process.exit.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const releases = readRepositoryReleases();
  const versions = supportedReleases(releases);
  console.log(
    `Published releases in the supported majors: ${versions.join(", ") || "none"}`,
  );
  const outcome = reverify(versions, (version) =>
    runReadBack(version, publishedNotes(releases, version)),
  );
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
