import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { afterAll, describe, expect, it } from "vitest";

import { compileFilter } from "./check-deploy-trigger-graph.mjs";
import {
  INSTALL_INPUTS,
  PRODUCTION_INSTALL,
  installProductionTree,
  productionInstallCommand,
  stageInstallInputs,
  stageInstalledRuntime,
  stageRuntime,
} from "./stage-runtime.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const roots = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function scratch() {
  const root = mkdtempSync(join(tmpdir(), "stage-runtime-"));
  roots.push(root);
  return root;
}

function writeFile(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** Every path under `root`, relative and sorted, with a link shown with its target as written. */
function listTree(root, prefix = "") {
  const found = [];
  for (const entry of readdirSync(join(root, prefix))) {
    const path = prefix === "" ? entry : `${prefix}/${entry}`;
    const stats = lstatSync(join(root, path));
    if (stats.isSymbolicLink()) {
      found.push(`${path} -> ${readlinkSync(join(root, path))}`);
    } else if (stats.isDirectory()) found.push(...listTree(root, path));
    else found.push(path);
  }
  return found.sort();
}

/** A checkout holding the builds, and a production install beside it, with npm's relative links. */
function fixture() {
  const checkout = scratch();
  for (const path of [
    "packages/core/package.json",
    "packages/core/dist/index.js",
    "packages/core/src/index.ts",
    "packages/cli-contract/package.json",
    "packages/cli-contract/dist/index.js",
    "apps/cli/package.json",
    "apps/cli/dist/index.js",
    "apps/cli/dist/psiWorker.worker.js",
    "apps/cli/dist/unshipped.js.map",
    "apps/cli/src/index.ts",
    "apps/web/dist/console/index.html",
    "apps/web/dist/console-server/main.js",
    "apps/web/dist/unshipped/index.html",
  ]) {
    writeFile(join(checkout, path), path);
  }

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
  return { checkout, installRoot, outDir: join(scratch(), "runtime") };
}

const STAGED_BUILDS = [
  "apps/cli/dist/index.js",
  "apps/cli/dist/psiWorker.worker.js",
  "apps/cli/package.json",
  "apps/web/dist/console-server/main.js",
  "apps/web/dist/console/index.html",
];
const STAGED_WORKSPACES = [
  "packages/cli-contract/dist/index.js",
  "packages/cli-contract/package.json",
  "packages/core/dist/index.js",
  "packages/core/package.json",
];

describe("stageInstallInputs", () => {
  it("copies only what the production install reads", () => {
    const checkout = scratch();
    for (const path of [
      ...INSTALL_INPUTS.filter((path) => path !== "lib"),
      "lib/engine.tgz",
      "packages/core/src/index.ts",
      "packages/testkit/package.json",
    ]) {
      writeFile(join(checkout, path), path);
    }
    const installRoot = scratch();
    stageInstallInputs({ checkout, installRoot });
    expect(listTree(installRoot)).toEqual(
      [
        ...INSTALL_INPUTS.filter((path) => path !== "lib"),
        "lib/engine.tgz",
      ].sort(),
    );
  });
});

describe("the native_package workflow's path filter", () => {
  it("runs on a change to each install input", () => {
    const workflow = parse(
      readFileSync(
        join(repoRoot, ".github/workflows/native_package.yaml"),
        "utf8",
      ),
    );
    const paths = workflow.on.pull_request.paths;
    const filter = compileFilter(paths);
    for (const input of INSTALL_INPUTS) {
      if (lstatSync(join(repoRoot, input)).isDirectory()) {
        expect(paths, input).toContain(`${input}/**`);
      } else {
        expect(filter.matches(input), input).toBe(true);
      }
    }
  });
});

describe("the production install's command", () => {
  it("runs the npm on PATH through a shell when no Node.js folder is named", () => {
    const env = { PATH: "/usr/bin" };
    expect(productionInstallCommand(undefined, env)).toEqual({
      command: ["npm", ...PRODUCTION_INSTALL].join(" "),
      args: [],
      shell: true,
      env,
    });
  });

  it("runs the named folder's node.exe on its own npm, with the folder first on every PATH key", () => {
    const nodeDir = join("release", "node-v26.0.0-win-x64");
    const { command, args, shell, env } = productionInstallCommand(nodeDir, {
      Path: "a",
      PATH: "b",
      HOME: "home",
    });
    expect(command).toBe(join(nodeDir, "node.exe"));
    expect(args).toEqual([
      join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"),
      ...PRODUCTION_INSTALL,
    ]);
    expect(shell).toBe(false);
    expect(env).toEqual({
      Path: `${nodeDir}${delimiter}a`,
      PATH: `${nodeDir}${delimiter}b`,
      HOME: "home",
    });
  });

  it("sets PATH to the named folder alone where the environment has none", () => {
    expect(productionInstallCommand("release", {}).env).toEqual({
      PATH: "release",
    });
  });

  // node.exe is a shell script here, which only a POSIX system runs.
  it.skipIf(process.platform === "win32")(
    "runs the install with the named folder's node.exe and npm",
    () => {
      const nodeDir = realpathSync(scratch());
      writeFile(
        join(nodeDir, "node.exe"),
        `#!/bin/sh\nALCOVE_STAGE_TEST_NODE=release exec '${process.execPath}' "$@"\n`,
      );
      chmodSync(join(nodeDir, "node.exe"), 0o755);
      writeFile(
        join(nodeDir, "node_modules/npm/bin/npm-cli.js"),
        [
          'const { writeFileSync } = require("node:fs");',
          'writeFileSync("npm-ran.json", JSON.stringify({',
          "  node: process.env.ALCOVE_STAGE_TEST_NODE,",
          "  cli: __filename,",
          "  args: process.argv.slice(2),",
          "  path: process.env.PATH,",
          "}));",
        ].join("\n"),
      );
      const installRoot = scratch();
      installProductionTree(installRoot, nodeDir);
      const ran = JSON.parse(
        readFileSync(join(installRoot, "npm-ran.json"), "utf8"),
      );
      expect(ran.node).toBe("release");
      expect(ran.cli).toBe(join(nodeDir, "node_modules/npm/bin/npm-cli.js"));
      expect(ran.args).toEqual(PRODUCTION_INSTALL);
      expect(ran.path.split(delimiter)[0]).toBe(nodeDir);
    },
  );

  it("names a Node.js folder holding no node.exe", () => {
    expect(() => installProductionTree(scratch(), scratch())).toThrow(
      /node\.exe .* could not start/,
    );
  });
});

describe("stageInstalledRuntime", () => {
  it("keeps each link as written where links are symlinks", () => {
    const paths = fixture();
    stageInstalledRuntime({ ...paths, links: "keep" });
    expect(listTree(paths.outDir)).toEqual(
      [
        ...STAGED_BUILDS,
        ...STAGED_WORKSPACES,
        "node_modules/.bin/ssh2 -> ../ssh2/lib/index.js",
        "node_modules/@alcove/core -> ../../packages/core",
        "node_modules/alcove -> ../apps/cli",
        "node_modules/ssh2/lib/index.js",
      ].sort(),
    );
  });

  it("replaces each link with its target's files under copy", () => {
    const paths = fixture();
    stageInstalledRuntime({ ...paths, links: "copy" });
    expect(listTree(paths.outDir)).toEqual(
      [
        ...STAGED_BUILDS,
        ...STAGED_WORKSPACES,
        "node_modules/.bin/ssh2",
        "node_modules/@alcove/core/dist/index.js",
        "node_modules/@alcove/core/package.json",
        "node_modules/alcove/dist/index.js",
        "node_modules/alcove/dist/psiWorker.worker.js",
        "node_modules/alcove/package.json",
        "node_modules/ssh2/lib/index.js",
      ].sort(),
    );
    expect(
      readFileSync(join(paths.outDir, "node_modules/.bin/ssh2"), "utf8"),
    ).toBe("ssh2");
  });

  for (const [links, refusal] of [
    [
      "keep",
      /node_modules\/@alcove\/peerjs-broker links to \.\.\/\.\.\/packages\/peerjs-broker, which the staged runtime does not hold/,
    ],
    [
      "copy",
      /links to packages\/peerjs-broker, which RUNTIME_FILES does not stage/,
    ],
  ]) {
    it(`refuses a link to a workspace the runtime does not stage, under ${links}`, () => {
      const paths = fixture();
      writeFile(
        join(paths.installRoot, "packages/peerjs-broker/package.json"),
        "{}",
      );
      symlinkSync(
        "../../packages/peerjs-broker",
        join(paths.installRoot, "node_modules/@alcove/peerjs-broker"),
      );
      expect(() => stageInstalledRuntime({ ...paths, links })).toThrow(refusal);
    });
  }

  it("refuses a kept link whose target escapes through an intermediate link", () => {
    const paths = fixture();
    symlinkSync(
      "@alcove/core/../../..",
      join(paths.installRoot, "node_modules/escapes"),
    );
    expect(() => stageInstalledRuntime({ ...paths, links: "keep" })).toThrow(
      /node_modules\/escapes links to @alcove\/core\/\.\.\/\.\.\/\.\., which the staged runtime does not hold/,
    );
  });

  it("refuses a kept link to a target that does not exist", () => {
    const paths = fixture();
    symlinkSync("missing", join(paths.installRoot, "node_modules/dangling"));
    expect(() => stageInstalledRuntime({ ...paths, links: "keep" })).toThrow(
      /node_modules\/dangling links to missing/,
    );
  });

  it("refuses a kept link written as an absolute path inside the output", () => {
    const paths = fixture();
    symlinkSync(
      join(paths.outDir, "packages/core/dist/index.js"),
      join(paths.checkout, "packages/core/dist/absolute.js"),
    );
    expect(() => stageInstalledRuntime({ ...paths, links: "keep" })).toThrow(
      /packages\/core\/dist\/absolute\.js links to the absolute path/,
    );
  });

  it("keeps a build-folder link whose target is in the staged node_modules", () => {
    const paths = fixture();
    symlinkSync(
      "../../../node_modules",
      join(paths.checkout, "packages/core/dist/modules"),
    );
    stageInstalledRuntime({ ...paths, links: "keep" });
    expect(listTree(paths.outDir)).toContain(
      "packages/core/dist/modules -> ../../../node_modules",
    );
  });

  it("keeps a link inside a copied build folder whose target is staged", () => {
    const paths = fixture();
    symlinkSync(
      "index.js",
      join(paths.checkout, "packages/core/dist/alias.js"),
    );
    stageInstalledRuntime({ ...paths, links: "keep" });
    expect(listTree(paths.outDir)).toContain(
      "packages/core/dist/alias.js -> index.js",
    );
  });

  it("refuses a link in a copied build folder that points outside the output, under keep", () => {
    const paths = fixture();
    symlinkSync("../../../..", join(paths.checkout, "packages/core/dist/evil"));
    expect(() => stageInstalledRuntime({ ...paths, links: "keep" })).toThrow(
      /packages\/core\/dist\/evil links to .*, which the staged runtime does not hold/,
    );
  });

  it("refuses a link in a copied build folder, under copy", () => {
    const paths = fixture();
    symlinkSync(scratch(), join(paths.checkout, "packages/core/dist/evil"));
    expect(() => stageInstalledRuntime({ ...paths, links: "copy" })).toThrow(
      /packages\/core\/dist\/evil is a link in a build folder/,
    );
  });

  it("names a build that is missing", () => {
    const paths = fixture();
    rmSync(join(paths.checkout, "apps/cli/dist"), { recursive: true });
    expect(() => stageInstalledRuntime({ ...paths, links: "keep" })).toThrow(
      /apps\/cli\/dist\/index\.js is missing/,
    );
  });
});

describe("stageRuntime", () => {
  it("refuses an output folder that already exists", () => {
    const outDir = scratch();
    expect(() => stageRuntime({ checkout: scratch(), outDir })).toThrow(
      /already exists/,
    );
  });
});
