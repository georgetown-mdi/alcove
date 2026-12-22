import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { listAppLayout } from "./list-app-layout.mjs";

const roots = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function writeFile(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

describe("listAppLayout", () => {
  it("lists every entry, only links under node_modules, and build folders without their files", () => {
    const root = mkdtempSync(join(tmpdir(), "list-app-layout-"));
    roots.push(root);
    writeFile(join(root, "NOTICE"), "notice");
    writeFile(join(root, "apps/cli/dist/index.js"), "cli");
    writeFile(join(root, "packages/core/package.json"), "{}");
    writeFile(join(root, "packages/core/dist/index.js"), "core");
    writeFile(join(root, "node_modules/ssh2/package.json"), "{}");
    writeFile(join(root, "node_modules/ssh2/node_modules/x/index.js"), "x");
    mkdirSync(join(root, "node_modules/@alcove"));
    symlinkSync("../../packages/core", join(root, "node_modules/@alcove/core"));
    expect(listAppLayout(root)).toEqual([
      "f NOTICE",
      "d apps",
      "d apps/cli",
      "d apps/cli/dist",
      "f apps/cli/dist/index.js",
      "d node_modules",
      "l node_modules/@alcove/core -> ../../packages/core",
      "d packages",
      "d packages/core",
      "d packages/core/dist",
      "f packages/core/package.json",
    ]);
  });
});
