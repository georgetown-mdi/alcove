#!/usr/bin/env node
// Newest-release-line, prerelease and floating-tag decision, run by
// release.yaml's release-line job.
//
// A release tag on the newest line deploys the hosted app to production, moves
// the `latest`, `latest-fips` and `latest-fips-ubi9` image tags, and is marked
// the latest GitHub Release. A tag on an older line, such as a hotfix of the
// previous major,
// publishes everything else as any release does, and none of those three, so
// production and `latest` never move back to an older line. The one move down
// is a first final release on a lower version than a prerelease that already
// moved `latest`: once a final release exists, `latest` follows the newest final.
//
// The rule, read from the release tags the repository holds when the job runs:
// the pushed tag is on the newest line when no release tag names a higher
// version, by version order rather than tag date. Only a final `vX.Y.Z` tag is
// compared against; a prerelease tag or any other tag is not. The first
// release, with no other release tag, is on the newest line.
//
// A prerelease tag (`vX.Y.Z-beta.N`, `vX.Y.Z-rc.N`) is never on the newest
// line, so it is never marked the latest GitHub Release. It still redeploys
// production when main is promoted to it. The job reports it as a prerelease
// too, which keeps the floating `X.Y` tags where they are and marks its GitHub
// release as a prerelease.
//
// The third answer, `moves_latest`, is the one the `latest`, `latest-fips` and
// `latest-fips-ubi9` image tags read. For a final tag it is the newest answer.
// A prerelease moves
// them while the repository has no final release, read from its published
// GitHub Releases: a release that is neither a draft nor a prerelease, on a
// final `vX.Y.Z` tag. A pushed tag with no published release, such as
// `v0.1.0`, is not one. A prerelease also leaves them when a release tag of
// either form names a higher version, so a re-run of an older prerelease does
// not move them back.
//
// What this cannot see:
//   - A tag pushed after the job lists the tags: two release runs started at
//     once each decide from the list it read.
//   - Whether a release tag it compares against was ever published. A tag whose
//     run failed still counts as the newer line.
//   - A final release run whose GitHub Release is still a draft. Until it is
//     published, a prerelease of a higher version than that final moves
//     `latest` past it.

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  compareReleaseVersions,
  isPrereleaseVersion,
  taggedVersion,
} from "./lib/releaseManifest.mjs";

const PRERELEASE_RANK = { beta: 0, rc: 1 };
const FINAL_RANK = 2;

// Orders two versions taggedVersion admits, prerelease suffix included:
// X.Y.Z-beta.N < X.Y.Z-rc.N < X.Y.Z. compareReleaseVersions reads a
// prerelease as the release it qualifies, which cannot order two prereleases.
export function comparePublishedVersions(left, right) {
  const byRelease = compareReleaseVersions(left, right);
  if (byRelease !== 0) return byRelease;
  const suffix = (version) => {
    const match = /-(beta|rc)\.(\d+)$/.exec(version);
    return match === null
      ? [FINAL_RANK, 0]
      : [PRERELEASE_RANK[match[1]], Number(match[2])];
  };
  const [first, second] = [suffix(left), suffix(right)];
  for (let i = 0; i < first.length; i += 1) {
    if (first[i] !== second[i]) return first[i] > second[i] ? 1 : -1;
  }
  return 0;
}

/**
 * Whether `releases`, the repository's GitHub Releases as the REST API lists
 * them, include a final release: one neither a draft nor a prerelease whose
 * tag is a final `vX.Y.Z` tag.
 */
export function hasFinalRelease(releases) {
  return releases.some((release) => {
    const version = taggedVersion(release.tag_name);
    return (
      release.draft === false &&
      release.prerelease === false &&
      version !== undefined &&
      !isPrereleaseVersion(version)
    );
  });
}

/**
 * Whether `tag` is on the newest release line among `repositoryTags`, whether
 * it is a prerelease, and whether its run moves the `latest` image tags.
 * `readReleases` returns the repository's GitHub Releases and is called for a
 * prerelease alone. Throws when `tag` is not a release tag, since it then names
 * no version to order.
 */
export function releaseLine(tag, repositoryTags, readReleases) {
  const version = taggedVersion(tag);
  if (version === undefined) {
    throw new Error(
      `"${tag}" is not a release tag (vX.Y.Z, vX.Y.Z-beta.N or vX.Y.Z-rc.N), so it names no version to compare with the repository's release tags`,
    );
  }
  const otherVersions = repositoryTags
    .map(taggedVersion)
    .filter((other) => other !== undefined);
  if (isPrereleaseVersion(version)) {
    const belowAnotherTag = otherVersions.some(
      (other) => comparePublishedVersions(other, version) === 1,
    );
    const movesLatest = !belowAnotherTag && !hasFinalRelease(readReleases());
    return { newest: false, prerelease: true, movesLatest };
  }
  const newest = !otherVersions.some(
    (other) =>
      !isPrereleaseVersion(other) &&
      compareReleaseVersions(other, version) === 1,
  );
  return { newest, prerelease: false, movesLatest: newest };
}

/** The tag names in `git ls-remote --tags --refs` output. */
export function tagsFromLsRemote(output) {
  return output
    .split("\n")
    .map((line) => /^[0-9a-f]+\trefs\/tags\/(.+)$/.exec(line)?.[1])
    .filter((name) => name !== undefined);
}

/** The releases in `gh api --paginate --slurp` output of the releases list. */
export function releasesFromApi(output) {
  return JSON.parse(output).flat();
}

export function readRepositoryReleases() {
  const repository = process.env.GITHUB_REPOSITORY;
  if (repository === undefined || repository === "") {
    throw new Error(
      "GITHUB_REPOSITORY is not set, so the repository's releases cannot be listed",
    );
  }
  return releasesFromApi(
    execFileSync(
      "gh",
      [
        "api",
        "--paginate",
        "--slurp",
        `repos/${repository}/releases?per_page=100`,
      ],
      { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
    ),
  );
}

function reason(tag, { newest, prerelease, movesLatest }) {
  if (prerelease) {
    return movesLatest
      ? `${tag} is a prerelease, no final release is published, and no release tag names a higher version: it moves latest, latest-fips and latest-fips-ubi9 but not the X.Y tags; it deploys production if main has been promoted to it.`
      : `${tag} is a prerelease, and a final release is published or a release tag names a higher version: it does not move latest or the X.Y tags; it deploys production if main has been promoted to it.`;
  }
  return newest
    ? `${tag} is on the newest release line: no release tag names a higher version.`
    : `${tag} is on an older release line: a release tag names a higher version, so this release does not deploy production or move latest.`;
}

// CLI entry: prints `newest=`, `prerelease=` and `moves_latest=` lines, each
// `true` or `false`, on stdout for the job's GITHUB_OUTPUT, and the reason on
// stderr. The tag arrives in the environment, so the workflow hands it over
// without a `${{ }}` interpolation into the `run:` line.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const tag = process.env.ALCOVE_TAG;
  if (tag === undefined || tag === "") {
    console.error("usage: ALCOVE_TAG=vX.Y.Z node scripts/release-line.mjs");
    process.exit(2);
  }
  const tags = tagsFromLsRemote(
    execFileSync("git", ["ls-remote", "--tags", "--refs", "origin"], {
      encoding: "utf8",
    }),
  );
  const answer = releaseLine(tag, tags, readRepositoryReleases);
  console.error(reason(tag, answer));
  console.log(
    `newest=${answer.newest}\nprerelease=${answer.prerelease}\nmoves_latest=${answer.movesLatest}`,
  );
}
