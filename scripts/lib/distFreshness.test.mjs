import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { cliBundlePackages } from "./cliBundle.mjs";
import {
  ALLOW_STALE_ENV,
  CLI_BUNDLE,
  describeDistStaleness,
  requireFreshCliBundle,
} from "./distFreshness.mjs";

const BEFORE_BUILD = new Date("2026-01-01T00:00:00Z");
const BUILD = new Date("2026-01-01T01:00:00Z");
const AFTER_BUILD = new Date("2026-01-01T02:00:00Z");

let root;
let bundle;

function touch(path, when) {
  const file = join(bundle.dir, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, "");
  utimesSync(file, when, when);
}

// A tree of CLI_BUNDLE's own shape, built after every source it lists.
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "alcove-freshness-"));
  bundle = { ...CLI_BUNDLE, dir: join(root, "apps/cli") };
  for (const source of bundle.sources)
    touch(/\.\w+$/.test(source) ? source : `${source}/a.ts`, BEFORE_BUILD);
  for (const entry of bundle.entries) touch(entry, BUILD);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const check = (env = {}) => requireFreshCliBundle({ bundle, env });

describe("the CLI bundle's freshness", () => {
  test("its sources take in every workspace package it inlines", () => {
    const { workspaces } = cliBundlePackages(join(CLI_BUNDLE.dir, "../.."));
    expect(workspaces.map(({ dir }) => dir)).toContain("packages/exchange");
    for (const { dir } of workspaces)
      expect(CLI_BUNDLE.sources).toContain(`../../${dir}/src`);
  });

  test("a bundle newer than every source passes", () => {
    expect(describeDistStaleness(bundle)).toBeNull();
    expect(() => check()).not.toThrow();
  });

  test.each([
    ["the CLI's source", "src/deep/new.ts"],
    [
      "a library package's source",
      "../../packages/connection-settings/src/connection.ts",
    ],
    ["cli-contract's source", "../../packages/cli-contract/src/index.ts"],
    ["its build config", "rollup.config.mjs"],
    ["the transpile plugin", "../../scripts/lib/transpileTypeScript.mjs"],
  ])("a bundle older than %s is refused by name", (_what, path) => {
    touch(path, AFTER_BUILD);
    expect(() => check()).toThrow(path.replace("../../", ""));
    expect(() => check()).toThrow("npm run build -w apps/cli");
  });

  test("a bundle missing one of its files is refused, and an unbuilt one is not", () => {
    rmSync(join(bundle.dir, bundle.entries[1]));
    expect(() => check()).toThrow(/psiWorker\.worker\.js is missing/);
    rmSync(join(bundle.dir, bundle.entries[0]));
    expect(() => check()).not.toThrow();
  });

  test("the opt-out runs against a stale bundle", () => {
    touch("src/a.ts", AFTER_BUILD);
    expect(() => check({ [ALLOW_STALE_ENV]: "1" })).not.toThrow();
  });
});
