import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const readRepoFile = (name) => readFileSync(resolve(repoRoot, name), "utf8");

describe("the Windows node.exe pin", () => {
  it("is the Node release Dockerfile.fips pins", () => {
    const dockerfile = readRepoFile("Dockerfile.fips");
    const declared = /^ARG NODE_VERSION=v(\S+)$/m.exec(dockerfile);
    expect(
      declared,
      "Dockerfile.fips declares no `ARG NODE_VERSION=v<version>` line",
    ).not.toBeNull();
    const fipsVersion = declared[1];
    const { version } = JSON.parse(
      readRepoFile("native/windows/node-runtime.json"),
    );
    expect(
      version,
      `native/windows/node-runtime.json pins node.exe ${version}, but Dockerfile.fips pins NODE_VERSION v${fipsVersion}; move them together`,
    ).toBe(fipsVersion);
  });
});
