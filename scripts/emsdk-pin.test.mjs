import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// The dev container image bakes the one emsdk toolchain archive the engine's
// WebAssembly build fetches (.devcontainer/README.md, Building the engine). The
// archive's revision hash and sha256 values belong to one emsdk version, so a
// pull request that moves fetch-toolchain.sh's pin must move the Dockerfile's
// with it, and the container needs a rebuild.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DOCKERFILE = ".devcontainer/Dockerfile";
const FETCH_TOOLCHAIN = "engine/tools/fetch-toolchain.sh";

const readRepoFile = (path) => readFileSync(resolve(ROOT, path), "utf8");

const single = (source, pattern, description) => {
  const matches = [...source.matchAll(pattern)].map((match) => match[1]);
  expect(matches, description).toHaveLength(1);
  return matches[0];
};

const moveWith = (name) =>
  `${DOCKERFILE}'s ${name} differs from ${FETCH_TOOLCHAIN}'s value. Set the ` +
  `Dockerfile's to it, then rebuild the dev container.`;

describe("emsdk toolchain baked into the dev container image", () => {
  const dockerfileSource = readRepoFile(DOCKERFILE);

  const dockerfileArg = (name) =>
    single(
      dockerfileSource,
      new RegExp(`^ARG ${name}=(\\S+)$`, "gm"),
      `${DOCKERFILE} declares one ${name}`,
    );

  it("pins a revision hash and one sha256 per architecture", () => {
    expect(dockerfileArg("EMSDK_RELEASE_HASH")).toMatch(/^[0-9a-f]{40}$/);
    for (const name of ["EMSDK_SHA256_ARM64", "EMSDK_SHA256_AMD64"]) {
      expect(dockerfileArg(name)).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("bakes the archives fetch-toolchain.sh pins", () => {
    const script = readRepoFile(FETCH_TOOLCHAIN);
    expect(
      single(
        script,
        /^EMSCRIPTEN=(\S+)$/gm,
        `${FETCH_TOOLCHAIN} declares one EMSCRIPTEN`,
      ),
      moveWith("EMSDK_RELEASE_HASH"),
    ).toBe(dockerfileArg("EMSDK_RELEASE_HASH"));
    for (const [machine, name] of [
      ["x86_64", "EMSDK_SHA256_AMD64"],
      ["aarch64", "EMSDK_SHA256_ARM64"],
    ]) {
      expect(
        single(
          script,
          new RegExp(
            `"emscripten Linux ${machine}"\\)\\s+url=\\S+\\s+sha256=(\\S+)`,
            "g",
          ),
          `${FETCH_TOOLCHAIN} pins one Linux ${machine} archive`,
        ),
        moveWith(name),
      ).toBe(dockerfileArg(name));
    }
  });
});
