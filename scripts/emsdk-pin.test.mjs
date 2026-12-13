import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// The dev container image bakes the one emsdk toolchain archive the engine's
// Bazel build fetches (.devcontainer/README.md, Building the engine). The
// archive's revision hash and sha256 values belong to one emsdk version, so a
// pull request that moves the engine's emsdk must move the Dockerfile's pin
// with it, and the container needs a rebuild.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MODULE_FILE = "engine/MODULE.bazel";
const DOCKERFILE = ".devcontainer/Dockerfile";

const readRepoFile = (path) => readFileSync(resolve(ROOT, path), "utf8");

const single = (source, pattern, description) => {
  const matches = [...source.matchAll(pattern)].map((match) => match[1]);
  expect(matches, description).toHaveLength(1);
  return matches[0];
};

const moveWith = (what, moduleValue) =>
  `${DOCKERFILE} sets ${what} to a value that differs from ${MODULE_FILE}'s ` +
  `${moduleValue}. Set the Dockerfile's EMSDK_VERSION and EMSDK_COMMIT to the ` +
  `values ${MODULE_FILE} names, and EMSDK_RELEASE_HASH, EMSDK_SHA256_ARM64 and ` +
  `EMSDK_SHA256_AMD64 to that version's entry in bazel/revisions.bzl at that ` +
  `emsdk commit, then rebuild the dev container.`;

describe("emsdk toolchain baked into the dev container image", () => {
  const moduleSource = readRepoFile(MODULE_FILE);
  const dockerfileSource = readRepoFile(DOCKERFILE);

  it("pins the emsdk version engine/MODULE.bazel names", () => {
    const moduleVersion = single(
      moduleSource,
      /^emsdk_version = "([^"]+)"$/gm,
      `${MODULE_FILE} declares one emsdk_version`,
    );
    const dockerfileVersion = single(
      dockerfileSource,
      /^ARG EMSDK_VERSION=(\S+)$/gm,
      `${DOCKERFILE} declares one EMSDK_VERSION`,
    );
    expect(
      dockerfileVersion,
      moveWith(
        `EMSDK_VERSION (${dockerfileVersion})`,
        `emsdk_version (${moduleVersion})`,
      ),
    ).toBe(moduleVersion);
  });

  it("pins the emsdk commit engine/MODULE.bazel names", () => {
    const moduleCommit = single(
      moduleSource,
      /module_name = "emsdk",\s*commit = "([0-9a-f]{40})"/g,
      `${MODULE_FILE} has one git_override for emsdk, pinned by a 40-digit commit`,
    );
    const dockerfileCommit = single(
      dockerfileSource,
      /^ARG EMSDK_COMMIT=(\S+)$/gm,
      `${DOCKERFILE} declares one EMSDK_COMMIT`,
    );
    expect(
      dockerfileCommit,
      moveWith(
        `EMSDK_COMMIT (${dockerfileCommit})`,
        `emsdk git_override commit (${moduleCommit})`,
      ),
    ).toBe(moduleCommit);
  });

  it("pins a revision hash and one sha256 per architecture", () => {
    expect(
      single(
        dockerfileSource,
        /^ARG EMSDK_RELEASE_HASH=(\S+)$/gm,
        `${DOCKERFILE} declares one EMSDK_RELEASE_HASH`,
      ),
    ).toMatch(/^[0-9a-f]{40}$/);
    for (const name of ["EMSDK_SHA256_ARM64", "EMSDK_SHA256_AMD64"]) {
      expect(
        single(
          dockerfileSource,
          new RegExp(`^ARG ${name}=(\\S+)$`, "gm"),
          `${DOCKERFILE} declares one ${name}`,
        ),
      ).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});
