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

const MANIFESTS = {
  "apps/cli/package.json": {
    name: "alcove",
    dependencies: {
      "@alcove/exchange": "file:../../packages/exchange",
      ssh2: "^1.0.0",
    },
  },
  "packages/exchange/package.json": {
    name: "@alcove/exchange",
    dependencies: { zod: "^4.0.0" },
  },
};

/** A checkout holding the builds, and a production install beside it, with npm's relative links. */
function fixture() {
  const checkout = scratch();
  for (const [path, manifest] of Object.entries(MANIFESTS)) {
    writeFile(join(checkout, path), JSON.stringify(manifest));
  }
  for (const path of [
    "packages/csv/src/file.ts",
    "apps/cli/dist/index.js",
    "apps/cli/dist/psiWorker.worker.js",
    "apps/cli/dist/unshipped.js.map",
    "apps/cli/src/index.ts",
    "apps/console/dist/console/index.html",
    "apps/console/dist/console-server/main.js",
    "apps/console/dist/unshipped/index.html",
  ]) {
    writeFile(join(checkout, path), path);
  }

  const installRoot = scratch();
  writeFile(join(installRoot, "packages/exchange/package.json"), "{}");
  writeFile(join(installRoot, "apps/cli/package.json"), "{}");
  writeFile(join(installRoot, "node_modules/ssh2/package.json"), "{}");
  writeFile(join(installRoot, "node_modules/ssh2/lib/index.js"), "ssh2");
  writeFile(join(installRoot, "node_modules/zod/package.json"), "{}");
  mkdirSync(join(installRoot, "node_modules/@alcove"), { recursive: true });
  symlinkSync(
    "../../packages/exchange",
    join(installRoot, "node_modules/@alcove/exchange"),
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
  "apps/console/dist/console-server/main.js",
  "apps/console/dist/console/index.html",
];
const STAGED_PACKAGES = [
  "node_modules/ssh2/lib/index.js",
  "node_modules/ssh2/package.json",
  "node_modules/zod/package.json",
];

describe("stageInstallInputs", () => {
  it("copies only what the production install reads", () => {
    const checkout = scratch();
    for (const path of [
      ...INSTALL_INPUTS.filter((path) => path !== "lib"),
      "lib/engine.tgz",
      "packages/exchange/src/index.ts",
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
  it("keeps each link as written where links are symlinks, and leaves out the workspaces the CLI's bundle holds", () => {
    const paths = fixture();
    stageInstalledRuntime({ ...paths, links: "keep" });
    expect(listTree(paths.outDir)).toEqual(
      [
        ...STAGED_BUILDS,
        ...STAGED_PACKAGES,
        "node_modules/.bin/ssh2 -> ../ssh2/lib/index.js",
      ].sort(),
    );
    expect(readdirSync(join(paths.outDir, "node_modules"))).not.toContain(
      "@alcove",
    );
  });

  it("replaces each other link with its target's files under copy", () => {
    const paths = fixture();
    stageInstalledRuntime({ ...paths, links: "copy" });
    expect(listTree(paths.outDir)).toEqual(
      [...STAGED_BUILDS, ...STAGED_PACKAGES, "node_modules/.bin/ssh2"].sort(),
    );
    expect(
      readFileSync(join(paths.outDir, "node_modules/.bin/ssh2"), "utf8"),
    ).toBe("ssh2");
  });

  it.each(["ssh2", "zod"])(
    "refuses an install without %s, which the CLI's bundle leaves external",
    (name) => {
      const paths = fixture();
      rmSync(join(paths.installRoot, "node_modules/.bin"), { recursive: true });
      rmSync(join(paths.installRoot, "node_modules", name), {
        recursive: true,
      });
      expect(() => stageInstalledRuntime(paths)).toThrow(
        `the CLI's bundle loads ${name} from node_modules, which the production install does not hold`,
      );
    },
  );

  it("refuses a second version of an external package installed under a workspace the bundle inlines", () => {
    const paths = fixture();
    writeFile(
      join(
        paths.installRoot,
        "packages/exchange/node_modules/zod/package.json",
      ),
      "{}",
    );
    expect(() => stageInstalledRuntime(paths)).toThrow(
      "the production install holds packages/exchange/node_modules/zod, a version of zod the CLI's bundle would not load",
    );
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
    mkdirSync(join(paths.installRoot, "node_modules/@scope"));
    symlinkSync(
      "../../apps",
      join(paths.installRoot, "node_modules/@scope/pkg"),
    );
    symlinkSync(
      "@scope/pkg/../..",
      join(paths.installRoot, "node_modules/escapes"),
    );
    expect(() => stageInstalledRuntime({ ...paths, links: "keep" })).toThrow(
      /node_modules\/escapes links to @scope\/pkg\/\.\.\/\.\., which the staged runtime does not hold/,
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
      join(paths.outDir, "apps/console/dist/console/index.html"),
      join(paths.checkout, "apps/console/dist/console/absolute.js"),
    );
    expect(() => stageInstalledRuntime({ ...paths, links: "keep" })).toThrow(
      /apps\/console\/dist\/console\/absolute\.js links to the absolute path/,
    );
  });

  it("keeps a build-folder link whose target is in the staged node_modules", () => {
    const paths = fixture();
    symlinkSync(
      "../../../../node_modules",
      join(paths.checkout, "apps/console/dist/console/modules"),
    );
    stageInstalledRuntime({ ...paths, links: "keep" });
    expect(listTree(paths.outDir)).toContain(
      "apps/console/dist/console/modules -> ../../../../node_modules",
    );
  });

  it("keeps a link inside a copied build folder whose target is staged", () => {
    const paths = fixture();
    symlinkSync(
      "index.html",
      join(paths.checkout, "apps/console/dist/console/alias.html"),
    );
    stageInstalledRuntime({ ...paths, links: "keep" });
    expect(listTree(paths.outDir)).toContain(
      "apps/console/dist/console/alias.html -> index.html",
    );
  });

  it("refuses a link in a copied build folder that points outside the output, under keep", () => {
    const paths = fixture();
    symlinkSync(
      "../../../../..",
      join(paths.checkout, "apps/console/dist/console/evil"),
    );
    expect(() => stageInstalledRuntime({ ...paths, links: "keep" })).toThrow(
      /apps\/console\/dist\/console\/evil links to .*, which the staged runtime does not hold/,
    );
  });

  it("refuses a link in a copied build folder, under copy", () => {
    const paths = fixture();
    symlinkSync(
      scratch(),
      join(paths.checkout, "apps/console/dist/console/evil"),
    );
    expect(() => stageInstalledRuntime({ ...paths, links: "copy" })).toThrow(
      /apps\/console\/dist\/console\/evil is a link in a build folder/,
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
