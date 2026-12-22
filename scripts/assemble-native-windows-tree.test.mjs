import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

import {
  NODE_RUNTIME_PIN_PATH,
  assembleAppTree,
  readImageLayout,
  readNodeRuntimePin,
  stageInstallInputs,
  verifySha256,
} from "./assemble-native-windows-tree.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");

const roots = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function scratch() {
  const root = mkdtempSync(join(tmpdir(), "native-windows-tree-"));
  roots.push(root);
  return root;
}

function writeFile(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** Every path under `root`, relative and sorted, with any link named as one. */
function listTree(root, prefix = "") {
  const found = [];
  for (const entry of readdirSync(join(root, prefix))) {
    const path = prefix === "" ? entry : `${prefix}/${entry}`;
    const stats = lstatSync(join(root, path));
    if (stats.isSymbolicLink()) found.push(`${path} (link)`);
    else if (stats.isDirectory()) found.push(...listTree(root, path));
    else found.push(path);
  }
  return found.sort();
}

const FIXTURE_DOCKERFILE = `
FROM node:26-alpine AS builder
WORKDIR /build
COPY .npmrc package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY apps/cli/package.json apps/cli/
COPY lib lib
RUN --mount=type=cache,target=/root/.npm \\
  npm ci -w packages/core -w apps/cli
COPY packages/core/src packages/core/src/
# A comment inside the build.
RUN --mount=type=cache,target=/root/.npm \\
  rm -rf node_modules \\
  && npm ci --omit=dev --omit=optional -w packages/core -w apps/cli

FROM node:26-alpine
WORKDIR /app
COPY --from=builder /build/node_modules node_modules
COPY --from=builder /build/packages/core/package.json packages/core/
COPY --from=builder /build/packages/core/dist packages/core/dist/
COPY --from=builder /build/apps/cli/dist/index.js apps/cli/dist/index.js
COPY NOTICE LICENSE.md /app/
COPY docker-entrypoint.sh /app/docker-entrypoint.sh
COPY --from=builder /build/apps/cli/package.json /tmp/elsewhere.json
WORKDIR /work
`;

describe("readImageLayout", () => {
  it("reads the install's inputs, the production install and the copies into /app", () => {
    expect(readImageLayout(FIXTURE_DOCKERFILE)).toEqual({
      installInputs: [
        { source: ".npmrc", target: "", intoDirectory: true },
        { source: "package.json", target: "", intoDirectory: true },
        { source: "package-lock.json", target: "", intoDirectory: true },
        {
          source: "packages/core/package.json",
          target: "packages/core",
          intoDirectory: true,
        },
        {
          source: "apps/cli/package.json",
          target: "apps/cli",
          intoDirectory: true,
        },
        { source: "lib", target: "lib", intoDirectory: false },
      ],
      productionInstallArgs: [
        "--omit=dev",
        "--omit=optional",
        "-w",
        "packages/core",
        "-w",
        "apps/cli",
      ],
      copies: [
        {
          source: "node_modules",
          target: "node_modules",
          intoDirectory: false,
        },
        {
          source: "packages/core/package.json",
          target: "packages/core",
          intoDirectory: true,
        },
        {
          source: "packages/core/dist",
          target: "packages/core/dist",
          intoDirectory: true,
        },
        {
          source: "apps/cli/dist/index.js",
          target: "apps/cli/dist/index.js",
          intoDirectory: false,
        },
        { source: "NOTICE", target: "", intoDirectory: true },
        { source: "LICENSE.md", target: "", intoDirectory: true },
        {
          source: "docker-entrypoint.sh",
          target: "docker-entrypoint.sh",
          intoDirectory: false,
        },
      ],
    });
  });

  it("reads the repository's Dockerfile", () => {
    const layout = readImageLayout(
      readFileSync(join(repoRoot, "Dockerfile"), "utf8"),
    );
    expect(layout.productionInstallArgs).toContain("--omit=dev");
    const inputs = layout.installInputs.map(({ source }) => source);
    expect(inputs).toContain("package-lock.json");
    expect(inputs).toContain("packages/core/package.json");
    expect(inputs).toContain("lib");
    const targets = layout.copies.map(({ target }) => target);
    expect(targets).toContain("node_modules");
    expect(targets).toContain("apps/cli/dist/index.js");
    expect(targets).toContain("apps/cli/dist/psiWorker.worker.js");
    expect(targets).toContain("apps/web/dist/console-server");
  });

  it("refuses a Dockerfile with no production install", () => {
    expect(() =>
      readImageLayout("FROM a AS builder\nFROM b\nCOPY x /app/x\n"),
    ).toThrow(/no production install/);
  });
});

describe("stageInstallInputs", () => {
  it("copies only what the builder stage copies in before its first install", () => {
    const repo = scratch();
    for (const path of [
      ".npmrc",
      "package.json",
      "package-lock.json",
      "packages/core/package.json",
      "packages/core/src/index.ts",
      "packages/testkit/package.json",
      "apps/cli/package.json",
      "lib/engine.tgz",
    ]) {
      writeFile(join(repo, path), path);
    }
    const installRoot = scratch();
    stageInstallInputs({
      repoRoot: repo,
      installRoot,
      layout: readImageLayout(FIXTURE_DOCKERFILE),
    });
    expect(listTree(installRoot)).toEqual([
      ".npmrc",
      "apps/cli/package.json",
      "lib/engine.tgz",
      "package-lock.json",
      "package.json",
      "packages/core/package.json",
    ]);
  });
});

describe("assembleAppTree", () => {
  /** A checkout holding the builds, and a production install beside it. */
  function fixture() {
    const repo = scratch();
    writeFile(join(repo, "NOTICE"), "notice");
    writeFile(join(repo, "LICENSE.md"), "license");
    writeFile(join(repo, "docker-entrypoint.sh"), "#!/bin/sh");
    writeFile(join(repo, "packages/core/package.json"), "{}");
    writeFile(join(repo, "packages/core/dist/index.js"), "core");
    writeFile(join(repo, "packages/core/src/index.ts"), "unshipped source");
    writeFile(join(repo, "apps/cli/package.json"), "{}");
    writeFile(join(repo, "apps/cli/dist/index.js"), "cli");
    writeFile(join(repo, "apps/cli/src/index.ts"), "unshipped source");

    const installRoot = scratch();
    writeFile(join(installRoot, "packages/core/package.json"), "{}");
    writeFile(join(installRoot, "apps/cli/package.json"), "{}");
    writeFile(join(installRoot, "node_modules/ssh2/lib/index.js"), "ssh2");
    mkdirSync(join(installRoot, "node_modules/@alcove"), { recursive: true });
    symlinkSync(
      "../../packages/core",
      join(installRoot, "node_modules/@alcove/core"),
    );
    symlinkSync("../apps/cli", join(installRoot, "node_modules/alcove"));
    mkdirSync(join(installRoot, "node_modules/.bin"), { recursive: true });
    symlinkSync(
      "../ssh2/lib/index.js",
      join(installRoot, "node_modules/.bin/ssh2"),
    );
    return {
      repoRoot: repo,
      installRoot,
      appDir: join(scratch(), "app"),
      layout: readImageLayout(FIXTURE_DOCKERFILE),
    };
  }

  it("copies what the image ships, with every link replaced by its target's files", () => {
    const paths = fixture();
    assembleAppTree(paths);
    expect(listTree(paths.appDir)).toEqual([
      "LICENSE.md",
      "NOTICE",
      "apps/cli/dist/index.js",
      "node_modules/.bin/ssh2",
      "node_modules/@alcove/core/dist/index.js",
      "node_modules/@alcove/core/package.json",
      "node_modules/alcove/dist/index.js",
      "node_modules/ssh2/lib/index.js",
      "packages/core/dist/index.js",
      "packages/core/package.json",
    ]);
    expect(
      readFileSync(join(paths.appDir, "node_modules/.bin/ssh2"), "utf8"),
    ).toBe("ssh2");
  });

  it("refuses a link to a workspace the image does not ship", () => {
    const paths = fixture();
    writeFile(
      join(paths.installRoot, "packages/cli-contract/package.json"),
      "{}",
    );
    symlinkSync(
      "../../packages/cli-contract",
      join(paths.installRoot, "node_modules/@alcove/cli-contract"),
    );
    expect(() => assembleAppTree(paths)).toThrow(
      /links to packages\/cli-contract, which the image does not copy/,
    );
  });

  it("names a build that is missing", () => {
    const paths = fixture();
    rmSync(join(paths.repoRoot, "apps/cli/dist"), { recursive: true });
    expect(() => assembleAppTree(paths)).toThrow(
      /apps\/cli\/dist\/index\.js is missing/,
    );
  });
});

describe("the node.exe hash check", () => {
  // The SHA-256 of the three bytes "abc" (FIPS 180-2, appendix B.1).
  const ABC_SHA256 =
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

  it("passes a file with the pinned hash", () => {
    const file = join(scratch(), "node.exe");
    writeFileSync(file, "abc");
    expect(() => verifySha256(file, ABC_SHA256)).not.toThrow();
    expect(() => verifySha256(file, ABC_SHA256.toUpperCase())).not.toThrow();
  });

  it("fails a file with any other hash", () => {
    const file = join(scratch(), "node.exe");
    writeFileSync(file, "abd");
    expect(() => verifySha256(file, ABC_SHA256)).toThrow(
      new RegExp(`expects ${ABC_SHA256}`),
    );
  });

  it("reads the repository's pin", () => {
    const pin = readNodeRuntimePin(repoRoot);
    expect(Object.keys(pin).sort(), NODE_RUNTIME_PIN_PATH).toEqual([
      "sha256",
      "version",
    ]);
    expect(pin.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(pin.version).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
