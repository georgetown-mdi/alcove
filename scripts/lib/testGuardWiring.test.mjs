import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, test } from "vitest";

// The two guards are only as loud as their registration: both are run-level
// options, so a config that drops its line goes quiet with nothing failing. This
// asserts the wiring by loading each config the way vitest does and resolving
// what it registered back to the guard module on disk -- a renamed or moved
// guard fails here rather than at the next run that needed it.
//
// Limit: it reads the configs' own exported values, not vitest's merge of them.
// That a run-level option registered in a workspace config reaches the run --
// and that `reporters` does NOT survive being reached through the root config's
// `projects`, which is why the root registers its own -- was established by
// driving vitest, and the guards' behavior is covered by their own suites.

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const DIST_GUARD = resolve(REPO_ROOT, "scripts/lib/distFreshness.mjs");
const CORE_DIST_GUARD = resolve(REPO_ROOT, "scripts/lib/coreDistFreshness.mjs");
const SKIPPED_LEG_REPORTER = resolve(
  REPO_ROOT,
  "scripts/lib/skippedLegReporter.mjs",
);
const JSON_REPORT_REPORTER = resolve(
  REPO_ROOT,
  "scripts/lib/jsonReportReporter.mjs",
);

async function loadTestConfig(configPath) {
  const absolute = resolve(REPO_ROOT, configPath);
  const module = await import(absolute);
  const config =
    typeof module.default === "function"
      ? await module.default({ command: "serve", mode: "test" })
      : module.default;
  const dir = dirname(absolute);
  // A path entry is resolved against the config's own directory; a built-in
  // reporter name ("default") is left as vitest reads it.
  const resolveAll = (entries) =>
    (entries ?? []).map((entry) =>
      typeof entry === "string" && entry.startsWith(".")
        ? resolve(dir, entry)
        : entry,
    );
  return {
    globalSetup: resolveAll(config.test?.globalSetup),
    reporters: resolveAll(config.test?.reporters),
  };
}

const WEB_CONFIG = "apps/web/vite.config.ts";

// Every config that owns a run. The apps import the built @alcove/core and
// @alcove/cli-contract, so they hold the dist guard; packages/cli-contract tests
// its own sources against core's built dist, so it holds the core-only guard,
// as packages/printed-run-commands does; packages/console-job-api imports both;
// packages/page-serving and packages/sample-data import neither;
// packages/core builds its own dist in `pretest` and tests its sources, and the
// root config runs no suite of its own.
const CONFIGS = [
  { path: "vitest.config.mts", distGuard: false },
  { path: "packages/core/vitest.config.ts", distGuard: false },
  {
    path: "packages/cli-contract/vitest.config.ts",
    distGuard: true,
    guardModule: CORE_DIST_GUARD,
  },
  {
    path: "packages/printed-run-commands/vitest.config.ts",
    distGuard: true,
    guardModule: CORE_DIST_GUARD,
  },
  { path: "packages/console-job-api/vitest.config.ts", distGuard: true },
  { path: "packages/page-serving/vitest.config.ts", distGuard: false },
  { path: "packages/sample-data/vitest.config.ts", distGuard: false },
  { path: "apps/cli/vitest.config.mts", distGuard: true },
  { path: WEB_CONFIG, distGuard: true },
  { path: "apps/console/vitest.config.ts", distGuard: true },
];

// The configs whose tests use the temporary folder.
const TEMP_FOLDER_CONFIGS = [
  "apps/cli/vitest.config.mts",
  WEB_CONFIG,
  "apps/console/vitest.config.ts",
  "scripts/vitest.config.mjs",
  ".claude/scripts/vitest.config.mjs",
  ".claude/hooks/vitest.config.mjs",
];

// The budget for loading every config, vitest's 5s default being the wrong
// scale for it: importing the web config pulls the app's server modules through
// vite's loader and is essentially the whole cost of this file -- 1.3s of the
// 1.4s an idle container spends, and 56s at worst with twenty-four competing
// workers on ten cores, where under the default the case that happened to import
// first reds with a bare timeout rather than a wiring verdict. Not a timing
// assertion: nothing waits for it to elapse on a healthy run.
const CONFIG_LOAD_TIMEOUT_MS = 120_000;

/** Each config's loaded value, keyed by its repo-relative path. */
const loadedConfigs = new Map();

// Loaded once, here, rather than per case: the import cost is the same whichever
// case pays it, and charging it to a hook with a bound of its own leaves each
// case asserting wiring at no cost, under the default the assertions deserve.
beforeAll(async () => {
  const paths = [...CONFIGS.map(({ path }) => path), ...TEMP_FOLDER_CONFIGS];
  for (const path of new Set(paths))
    loadedConfigs.set(path, await loadTestConfig(path));
}, CONFIG_LOAD_TIMEOUT_MS);

function loadedConfig(path) {
  const config = loadedConfigs.get(path);
  if (config === undefined)
    throw new Error(`config was not preloaded: ${path}`);
  return config;
}

describe.each(CONFIGS)("$path", ({ path, distGuard, guardModule }) => {
  test("registers the skipped-leg reporter alongside the default one", () => {
    const { reporters } = loadedConfig(path);
    expect(reporters).toContain("default");
    expect(reporters).toContain(SKIPPED_LEG_REPORTER);
  });

  test("registers the JSON report reporter CI keeps per-file timings from", () => {
    const { reporters } = loadedConfig(path);
    expect(reporters).toContain(JSON_REPORT_REPORTER);
  });

  test(`${distGuard ? "guards" : "does not need a guard for"} the built dists`, () => {
    const { globalSetup } = loadedConfig(path);
    const guards = globalSetup.filter(
      (entry) => entry === DIST_GUARD || entry === CORE_DIST_GUARD,
    );
    expect(guards).toEqual(distGuard ? [guardModule ?? DIST_GUARD] : []);
  });
});

test("the web config declares the environment prerequisites its suites skip on", () => {
  const { globalSetup } = loadedConfig(WEB_CONFIG);
  expect(globalSetup).toContain(
    resolve(REPO_ROOT, "apps/web/test/requireTestPrerequisites.ts"),
  );
});

test.each(TEMP_FOLDER_CONFIGS)(
  "%s resolves the temporary folder to its real path",
  (path) => {
    const { globalSetup } = loadedConfig(path);
    expect(globalSetup).toContain(
      resolve(REPO_ROOT, "scripts/lib/realTmpdir.mjs"),
    );
  },
);

// The CLI's mutation config runs from the repository root, so its entries are
// root-relative, which loadTestConfig does not resolve.
test("the CLI mutation config resolves the temporary folder to its real path", async () => {
  const module = await import(
    resolve(REPO_ROOT, "apps/cli/vitest.stryker.config.mts")
  );
  expect(
    module.default.test.globalSetup.map((entry) => resolve(REPO_ROOT, entry)),
  ).toContain(resolve(REPO_ROOT, "scripts/lib/realTmpdir.mjs"));
});
