import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import nodeResolve from "@rollup/plugin-node-resolve";
import { rollup } from "rollup";
import { afterAll, describe, expect, it } from "vitest";

import {
  cliBundlePackages,
  isImportOf,
  refuseUninstalledImports,
} from "./cliBundle.mjs";
import { packageClosure } from "./checkInputs.mjs";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

const roots = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A folder holding `files`, by path, an object written as JSON. */
function tree(files) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cli-bundle-")));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(
      join(root, path),
      typeof content === "string" ? content : JSON.stringify(content),
    );
  }
  return root;
}

describe("cliBundlePackages", () => {
  it("inlines each workspace reached through dependencies and leaves out every other package they name", () => {
    const root = tree({
      "apps/cli/package.json": {
        name: "cli",
        dependencies: {
          "@x/contract": "file:../../packages/contract",
          engine: "file:../../lib/engine-1.0.0.tgz",
          yaml: "^2.0.0",
        },
        devDependencies: {
          "@x/testkit": "file:../../packages/testkit",
          vitest: "^5.0.0",
        },
      },
      "packages/contract/package.json": {
        name: "@x/contract",
        dependencies: { "@x/exchange": "file:../exchange", yaml: "^2.0.0" },
      },
      "packages/exchange/package.json": {
        name: "@x/exchange",
        dependencies: { zod: "^4.0.0" },
      },
    });
    expect(cliBundlePackages(root)).toEqual({
      cli: { name: "cli", dir: "apps/cli" },
      workspaces: [
        { name: "@x/contract", dir: "packages/contract" },
        { name: "@x/exchange", dir: "packages/exchange" },
      ],
      external: ["engine", "yaml", "zod"],
    });
  });

  it("fails on a workspace dependency whose folder is missing", () => {
    const root = tree({
      "apps/cli/package.json": {
        name: "cli",
        dependencies: { "@x/exchange": "file:../../packages/exchange" },
      },
    });
    expect(() => cliBundlePackages(root)).toThrow(/packages\/exchange/);
  });

  it("inlines this repository's packages and keeps the PSI engine external", () => {
    const { workspaces, external } = cliBundlePackages(repoRoot);
    expect(workspaces.map(({ dir }) => dir).sort()).toEqual(
      packageClosure("apps/cli")
        .filter((dir) => dir !== "apps/cli")
        .sort(),
    );
    expect(workspaces.map(({ dir }) => dir)).toContain("packages/exchange");
    expect(external).toContain("@openmined/psi.js");
    expect(external.filter((name) => name.startsWith("@alcove/"))).toEqual([]);
  });
});

describe("refuseUninstalledImports", () => {
  const external = ["declared"];
  const build = async (source) => {
    const root = tree({
      "index.js": source,
      "node_modules/bundled/package.json": {
        name: "bundled",
        version: "1.0.0",
        main: "index.js",
        type: "module",
      },
      "node_modules/bundled/index.js": "export const bundled = 1;",
    });
    const bundle = await rollup({
      input: join(root, "index.js"),
      external: (id) => isImportOf(external, id),
      plugins: [nodeResolve(), refuseUninstalledImports(external)],
      onwarn: () => {},
    });
    try {
      const { output } = await bundle.generate({ format: "cjs" });
      return output[0].code;
    } finally {
      await bundle.close();
    }
  };

  it("passes a Node module, a declared package, its subpath, and a package it inlines", async () => {
    const code = await build(
      [
        'import fs from "fs";',
        'import path from "node:path";',
        'import declared from "declared";',
        'import sub from "declared/sub";',
        'import { bundled } from "bundled";',
        "console.log(fs, path, declared, sub, bundled);",
      ].join("\n"),
    );
    expect(code).toContain("const bundled = 1");
  });

  it.each([
    ["a static import", 'import a from "absent"; console.log(a);'],
    ["a dynamic import", 'import("absent").then(console.log);'],
    [
      "a package whose name begins with a declared one's",
      'import a from "declared-absent"; console.log(a);',
    ],
  ])(
    "fails the build on %s that is neither declared nor resolved",
    async (_name, source) => {
      await expect(build(source)).rejects.toThrow(
        /the CLI bundle imports (declared-)?absent, which it neither holds nor finds installed/,
      );
    },
  );
});
