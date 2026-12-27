#!/usr/bin/env node
// Has any release tag's release workflow named a package? Run by
// published_images.yaml's weekly scan of the published SFTP relay image, from a
// checkout whose release tags are already fetched, as
//
//   node scripts/release-publishes-image.mjs <package> <image>
//
// A tag counts when it is a release tag -- the shape taggedVersion admits,
// the one the release workflow's version check and release-line.mjs read --
// and its `.github/workflows/release.yaml`, read at that tag's own commit,
// holds the package name. Writes `published=true` or `published=false` to
// $GITHUB_OUTPUT, and, when none does, says so on the job summary. The scan
// that follows is skipped on false, so a pattern that admitted no tag would
// skip it every week without an error: scripts/release-publishes-image.test.mjs
// holds the pattern to release.yaml's own tag filters.

import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { taggedVersion } from "./lib/releaseManifest.mjs";

export const RELEASE_WORKFLOW = ".github/workflows/release.yaml";

/** Whether `tag` is one the release workflow publishes under. */
export const isReleaseTag = (tag) => taggedVersion(tag) !== undefined;

const git = (args, cwd) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

/** The release tags in the repository at `cwd` whose release workflow names `pkg`. */
export function publishingTags(pkg, cwd = process.cwd()) {
  const tags = git(["tag", "--list", "v*"], cwd)
    .split("\n")
    .filter((tag) => tag !== "" && isReleaseTag(tag));
  return tags.filter((tag) => {
    try {
      git(["grep", "-q", "-F", "-e", pkg, tag, "--", RELEASE_WORKFLOW], cwd);
      return true;
    } catch (error) {
      // git grep exits 1 when nothing matches; any other status is a fault.
      if (error.status === 1) return false;
      throw error;
    }
  });
}

/** The summary a run with no publishing tag writes. */
export const unpublishedSummary = (pkg, image) =>
  [
    "## Published SFTP relay image vulnerability scan",
    "",
    `Not run: no release tag's release workflow publishes \`${pkg}\`, so no release has published it yet. This job scans \`${image}\` from the first release that does.`,
  ].join("\n") + "\n";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [pkg, image] = process.argv.slice(2);
  if (!pkg || !image) {
    console.error(
      "usage: node scripts/release-publishes-image.mjs <package> <image>",
    );
    process.exit(2);
  }
  const tags = publishingTags(pkg);
  for (const tag of tags) console.log(`Release tag ${tag} publishes ${pkg}.`);
  const published = tags.length > 0;
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `published=${published}\n`);
  }
  if (!published) {
    const summary = unpublishedSummary(pkg, image);
    process.stdout.write(summary);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
    }
  }
}
