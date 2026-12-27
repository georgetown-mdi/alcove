import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { beforeAll, describe, expect, it, vi } from "vitest";

import {
  ALWAYS,
  CHECK_INPUTS,
  REPLACED_CHECKS,
  addedPackageImports,
  consumersOf,
  directImports,
  formatPlan,
  importClosure,
  packageSources,
  inUnitProject,
  isPackageSpecifier,
  isShippedSource,
  matchesProject,
  onlyReExports,
  parseArguments,
  planChecks,
  planCommands,
  readChange,
  relativeImports,
  repositoryFacts,
} from "./check-changed.mjs";
import { globPathspec, matchPaths } from "./lib/changedPaths.mjs";
import { moduleResolver, pathsFolders } from "./lib/moduleResolution.mjs";
import { CHECKS } from "./run-checks.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// A small repository, by path and text. `packages/lib` is the one built
// package; the web app consumes it and `packages/broker`, which consumes it too.
const TEXTS = {
  "package.json": "{}",
  "package-lock.json": "{}",
  ".prettierignore": "dist\n",
  "eslint.config.mjs": 'import rules from "./eslint.rules.mjs";\n',
  "eslint.rules.mjs": "export default [];\n",
  "vitest.config.mts":
    'export default { test: { reporters: ["./scripts/lib/reporter.mjs"] } };\n',
  NOTICE: "notices\n",
  "docs/CLI.md": "# CLI\n",
  "docs/UNNAMED.md": "# Nobody reads this\n",
  "packages/lib/package.json": "{}",
  "packages/lib/tsconfig.json": "{}",
  "packages/lib/vitest.config.ts": "export default {};\n",
  "packages/lib/src/a.ts": "export const a = 1;\n",
  "packages/lib/README.md": "# lib\n",
  "packages/lib/test/a.test.ts": 'import { a } from "../src/a";\n',
  "packages/broker/package.json": "{}",
  "packages/broker/tsconfig.json": "{}",
  "packages/broker/vitest.config.ts": "export default {};\n",
  "packages/broker/src/b.ts": "export const b = 2;\n",
  "packages/broker/test/b.test.ts": 'import { b } from "../src/b";\n',
  "apps/cli/package.json": "{}",
  "apps/cli/tsconfig.test.json": "{}",
  "apps/cli/vitest.config.mts":
    'export default { test: { setupFiles: ["./test/reporter.setup.ts"], globalSetup: ["../../scripts/lib/fresh.mjs"] } };\n',
  "apps/cli/src/main.ts": "export {};\n",
  "apps/cli/test/reporter.setup.ts": "export {};\n",
  "apps/cli/test/unit/exitCodes.test.ts":
    'const table = readFileSync("../../../docs/CLI.md", "utf8");\n',
  "apps/web/package.json": "{}",
  "apps/web/tsconfig.json": "{}",
  "apps/web/vite.config.ts": "export default {};\n",
  "apps/web/src/page.tsx": "export {};\n",
  "apps/web/test/unit/page.test.ts": 'import "../../src/page";\n',
  "apps/web/test/unit/sourceWalk.test.ts":
    'const SOURCE_ROOT = new URL("../src/", import.meta.url);\nreaddirSync(SOURCE_ROOT);\n',
  "apps/web/test/unit/otherWalk.test.ts":
    'readdirSync(new URL("./fixtures/", import.meta.url));\n',
  "scripts/check-filtered.mjs": 'import { x } from "./lib/filtered.mjs";\n',
  "scripts/lib/filtered.mjs": "export const x = 1;\n",
  "scripts/lib/reporter.mjs": "export default class {}\n",
  "scripts/lib/fresh.mjs": "export default () => {};\n",
  "scripts/check-filtered.test.mjs": 'import "./check-filtered.mjs";\n',
  ".claude/hooks/lib/shell.mjs": "export const split = () => [];\n",
  ".claude/hooks/lib/shell.test.mjs": 'import { split } from "./shell.mjs";\n',
  ".claude/hooks/block-x.mjs": 'import { split } from "./lib/shell.mjs";\n',
  ".claude/hooks/block-x.test.mjs":
    'const HOOK = new URL("./block-x.mjs", import.meta.url);\nspawnSync("node", [HOOK]);\n',
  "apps/cli/README.md": "# cli\n",
  "apps/cli/test/unit/readme.test.ts":
    'readFileSync(new URL("../../README.md", import.meta.url));\n',
  "scripts/readme-index.test.mjs":
    'readFileSync(new URL("./README.md", import.meta.url));\n',
  "scripts/beside-readme.test.mjs": 'readFileSync(join(HERE, "README.md"));\n',
  "scripts/README.md": "# scripts\n",
  "scripts/lib/other-readme.test.mjs": 'readFileSync("README.md");\n',
  "apps/web/test/unit/readme.test.ts": 'readFileSync("../../README.md");\n',
  ".claude/hooks/block-y.mjs": "export {};\n",
  ".claude/hooks/registry.test.mjs":
    'const REGISTERED = ["block-x.mjs"];\nexpect(settings).toContain(REGISTERED);\n',
  ".claude/hooks/block-y.test.mjs":
    'const HOOK = new URL("./block-y.mjs", import.meta.url);\n',
};

const check = (script, fields = {}) => ({
  script,
  group: "independent",
  description: script,
  scriptFiles: [],
  ...fields,
});

// The fixture's imports, resolved by TypeScript over its texts.
const resolveFixture = (texts) =>
  moduleResolver(
    "/fixture",
    {
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      pathsBasePath: "/fixture",
      paths: {
        "@fixture/broker/b": ["./packages/broker/src/b.ts"],
        "@parts/*": ["./apps/web/src/parts/*"],
        "@*": ["./apps/web/src/*"],
      },
    },
    {
      fileExists: (path) => path.slice("/fixture/".length) in texts,
      readFile: () => undefined,
    },
  );

function facts(texts = TEXTS) {
  return {
    root: ROOT,
    files: Object.keys(texts).sort(),
    read: (path) => texts[path] ?? "",
    resolveModule: resolveFixture(texts),
    packages: [
      { name: "@fixture/lib", dir: "packages/lib", depends: [] },
      {
        name: "@fixture/broker",
        dir: "packages/broker",
        depends: ["@fixture/lib"],
      },
      { name: "@fixture/cli", dir: "apps/cli", depends: [] },
      {
        name: "@fixture/web",
        dir: "apps/web",
        depends: ["@fixture/broker", "@fixture/lib"],
      },
    ],
    unitWorkspaces: [
      {
        dir: "packages/lib",
        config: "packages/lib/vitest.config.ts",
        unit: { include: ["test/**/*.test.ts"], exclude: [] },
      },
      {
        dir: "packages/broker",
        config: "packages/broker/vitest.config.ts",
        unit: { include: ["test/**/*.test.ts"], exclude: [] },
      },
      {
        dir: "apps/cli",
        config: "apps/cli/vitest.config.mts",
        unit: { include: ["test/unit/**/*.test.ts"], exclude: [] },
      },
      {
        dir: "apps/web",
        config: "apps/web/vite.config.ts",
        unit: {
          include: ["test/unit/**/*.test.ts", "test/**/*.unit.test.ts"],
          exclude: [],
        },
      },
    ],
    scriptProjects: {
      dirs: ["scripts", ".claude/hooks"],
      names: ["scripts", "hooks"],
      config: "vitest.config.mts",
    },
    typecheck: [
      "packages/lib/tsconfig.json",
      "packages/broker/tsconfig.json",
      "apps/cli/tsconfig.test.json",
      "apps/web/tsconfig.json",
    ].map((tsconfig) => ({
      name: tsconfig,
      dirs: [dirname(tsconfig)],
      command: ["tsc", "-p", tsconfig],
    })),
    indexFiles: ["packages/lib/src/main.ts"],
    eslintConfigs: ["eslint.config.mjs", "eslint.rules.mjs"],
    checks: [
      check("test:scripts"),
      check("check:plain"),
      check("check:filtered", {
        inputs: ["NOTICE", "**/package.json"],
        scriptFiles: ["scripts/check-filtered.mjs", "scripts/lib/filtered.mjs"],
      }),
      check("check:structure", {
        inputs: ["**/tsconfig*.json"],
        addedOrDeletedInputs: ["apps/*/src/**"],
      }),
      check("check:bundle", { inputs: ["NOTICE"], newPackageImports: true }),
    ],
  };
}

const plan = (paths, change = {}, texts = TEXTS) =>
  planChecks({ paths, ...change }, facts(texts));
const testRun = (result, project) =>
  result.tests.run.find((run) => run.project === project);
const testedProjects = (result) => result.tests.run.map((run) => run.project);
const checkNames = (result) =>
  result.checks.run.map(({ check: entry }) => entry.script);
const typechecked = (result) => result.typecheck.run.flatMap((run) => run.dirs);

describe("a diff that reaches nothing", () => {
  it("plans nothing for an empty diff", () => {
    const result = plan([]);
    expect(result.tests.run).toEqual([]);
    expect(result.checks.run).toEqual([]);
    expect(formatPlan(result, "no paths")).toMatch(/nothing runs/);
  });
});

describe("the format, lint and typecheck steps", () => {
  it("format and lint only the changed files, and typecheck only the projects owning them", () => {
    const result = plan(["apps/cli/src/main.ts", "docs/CLI.md"]);
    expect(result.format).toMatchObject({
      scope: "files",
      files: ["apps/cli/src/main.ts", "docs/CLI.md"],
    });
    expect(result.lint.scope).toBe("files");
    expect(typechecked(result)).toEqual(["apps/cli"]);
    expect(result.typecheck.skipped.map((entry) => entry.name)).toContain(
      "apps/web/tsconfig.json",
    );
  });

  it("leave a deleted file out of the files they are handed", () => {
    const result = plan(["apps/cli/src/gone.ts", "docs/CLI.md"]);
    expect(result.format.files).toEqual(["docs/CLI.md"]);
    expect(typechecked(result)).toEqual(["apps/cli"]);
  });

  it("run over the whole tree when a tool's config, a manifest or the lockfile changes", () => {
    expect(plan([".prettierignore"]).format.scope).toBe("all");
    expect(plan([".prettierignore"]).lint.scope).toBe("files");
    expect(plan(["eslint.rules.mjs"]).lint).toMatchObject({
      scope: "all",
      reason: "eslint.rules.mjs changed",
    });
    const tsconfig = plan(["packages/broker/tsconfig.json"]);
    expect(tsconfig.lint.scope).toBe("all");
    expect(typechecked(tsconfig)).toEqual([
      "packages/lib",
      "packages/broker",
      "apps/cli",
      "apps/web",
    ]);
    for (const path of ["package.json", "package-lock.json"]) {
      const result = plan([path]);
      expect(result.format.scope, path).toBe("all");
      expect(result.lint.scope, path).toBe("all");
      expect(typechecked(result), path).toHaveLength(4);
    }
  });

  it("typecheck every project consuming a changed package", () => {
    expect(typechecked(plan(["packages/broker/src/b.ts"]))).toEqual([
      "packages/broker",
      "apps/web",
    ]);
  });

  it("build the commands from the plan, each with its cache", () => {
    const caches = {
      prettier: () => "c/prettier",
      eslint: (part) => `c/${part}.json`,
      tsc: (name) => `c/${name}.tsbuildinfo`,
    };
    const commands = planCommands(
      plan(["apps/cli/src/main.ts", "apps/web/src/page.tsx"]),
      "/repo",
      caches,
    );
    const byScript = (script) =>
      commands.find((step) => step.script === script);
    expect(byScript("format").command).toEqual(
      expect.arrayContaining(["--write", "--cache", "apps/cli/src/main.ts"]),
    );
    expect(byScript("lint rest").command).toEqual(
      expect.arrayContaining(["c/rest.json", "apps/cli/src/main.ts"]),
    );
    expect(byScript("lint rest").command).not.toContain(
      "apps/web/src/page.tsx",
    );
    expect(byScript("lint web").command).toEqual(
      expect.arrayContaining(["c/web.json", "apps/web/src/page.tsx"]),
    );
    // Changed files alone do not make a cache worth sharing.
    expect(byScript("lint web").share).toBe(false);
    const typecheck = byScript("typecheck apps/cli/tsconfig.test.json");
    expect(typecheck.command).toEqual([
      "npx",
      "tsc",
      "-p",
      "apps/cli/tsconfig.test.json",
      "--incremental",
      "--tsBuildInfoFile",
      "c/apps/cli/tsconfig.test.json.tsbuildinfo",
    ]);
    expect(typecheck.share).toBe(true);
  });

  it("share the lint caches of a whole-tree lint", () => {
    const commands = planCommands(plan(["package.json"]), "/repo", {
      eslint: (part) => `c/${part}.json`,
    });
    expect(
      commands
        .filter((step) => step.script?.startsWith("lint"))
        .map((step) => [step.path, step.share]),
    ).toEqual([
      ["c/rest.json", true],
      ["c/web.json", true],
    ]);
  });
});

describe("the workspace packages", () => {
  it("have a changed one's consumers typechecked, and their tests left to CI", () => {
    const result = plan(["packages/lib/src/a.ts"]);
    expect(typechecked(result)).toEqual([
      "packages/lib",
      "packages/broker",
      "apps/web",
    ]);
    expect(testedProjects(result)).toEqual(["packages/lib"]);
  });

  it("reach no consumer for a change to a non-module or to a package's own tests", () => {
    expect(testedProjects(plan(["packages/lib/README.md"]))).toEqual([]);
    for (const path of [
      "packages/lib/test/a.test.ts",
      "packages/broker/test/b.test.ts",
    ]) {
      const result = plan([path]);
      expect(testedProjects(result), path).toEqual([dirname(dirname(path))]);
      expect(typechecked(result), path).toEqual([dirname(dirname(path))]);
    }
  });

  it("have a changed index file run its own package's tests that import it, and no other's", () => {
    const index = "packages/lib/src/main.ts";
    const change = (indexFiles) =>
      planChecks(
        { paths: [index] },
        {
          ...facts({
            [index]: "export const a = 1;",
            "packages/lib/test/a.test.ts":
              'import { a } from "../src/main.ts";',
            "packages/broker/test/b.test.ts":
              'import { a } from "../../lib/src/main.ts";',
          }),
          indexFiles,
        },
      );
    expect(testedProjects(change([index]))).toEqual(["packages/lib"]);
    expect(testedProjects(change([]))).toEqual([
      "packages/lib",
      "packages/broker",
    ]);
  });
});

describe("an index file", () => {
  it("does nothing but import and re-export", () => {
    for (const text of [
      'export * from "./a.ts";\n',
      'import type { A } from "./a.ts";\nimport "./b.ts";\nexport type { A };\nexport { c } from "./c.ts";\n',
    ])
      expect(onlyReExports("index.ts", text), text).toBe(true);
    for (const text of [
      'export * from "./a.ts";\nexport const b = 1;\n',
      "export function c() {}\n",
      "export interface D {}\n",
      'import { e } from "./e.ts";\nexport default e;\n',
      'import { f } from "./f.ts";\nf();\n',
    ])
      expect(onlyReExports("module.ts", text), text).toBe(false);
  });
});

describe("the tests importing a changed file", () => {
  const web = (test) => ({
    ...TEXTS,
    "apps/web/src/parts/index.ts": "export {};\n",
    "apps/web/src/parts/button.tsx": "export {};\n",
    "apps/web/src/inner.ts": 'import "./page";\n',
    "apps/web/test/helper.ts": "export {};\n",
    "apps/web/test/unit/new.test.ts": test,
  });
  const selected = (path, test) =>
    testRun(plan([path], {}, web(test)), "apps/web")?.files.includes(
      "apps/web/test/unit/new.test.ts",
    ) ?? false;

  it("are selected by relative path, alias, directory index, `.js` name, package name or lazy import", () => {
    for (const [path, test] of [
      ["apps/web/src/inner.ts", 'import { a } from "../../src/inner";\n'],
      ["apps/web/src/inner.ts", 'import { a } from "../../src/inner.js";\n'],
      ["apps/web/src/inner.ts", 'import { a } from "@/inner";\n'],
      ["apps/web/src/inner.ts", 'const a = await import("@/inner");\n'],
      ["apps/web/src/inner.ts", 'import a from "@/inner?worker";\n'],
      ["apps/web/src/parts/button.tsx", 'import { b } from "@parts/button";\n'],
      ["apps/web/src/parts/index.ts", 'import { b } from "../../src/parts";\n'],
      ["apps/web/test/helper.ts", 'import { h } from "../helper";\n'],
      ["packages/broker/src/b.ts", 'import { b } from "@fixture/broker/b";\n'],
    ])
      expect(selected(path, test), `${path}: ${test}`).toBe(true);
  });

  it("are not selected through another module or for a type, which the typecheck covers", () => {
    expect(
      selected("apps/web/src/page.tsx", 'import { a } from "@/inner";\n'),
    ).toBe(false);
    expect(
      selected("apps/web/src/inner.ts", 'import type { A } from "@/inner";\n'),
    ).toBe(false);
  });

  it("are selected in the script projects too, and those left to CI are counted", () => {
    const result = plan(
      ["apps/cli/src/main.ts"],
      {},
      {
        ...TEXTS,
        "scripts/reads-main.test.mjs": 'import "../apps/cli/src/main";\n',
        "apps/cli/test/integration/main.test.ts": 'import "../../src/main";\n',
      },
    );
    expect(testRun(result, "scripts").files).toEqual([
      "scripts/reads-main.test.mjs",
    ]);
    expect(testRun(result, "apps/cli")).toBe(undefined);
    const text = formatPlan(result, "one path");
    expect(text).toMatch(
      /tests {6}scripts: its other \d+ unit test file\(s\).*CI runs them/,
    );
    expect(text).toMatch(/tests {6}apps\/cli: .*CI runs all 2$/m);
  });

  it("are read with a changed test itself, which runs whatever it imports", () => {
    expect(
      testRun(plan(["apps/web/test/unit/page.test.ts"]), "apps/web"),
    ).toMatchObject({
      files: ["apps/web/test/unit/page.test.ts"],
      reasons: ["1 changed"],
    });
  });
});

describe("the test files the rules add", () => {
  it("select the tests naming a changed non-module file", () => {
    const result = plan(["docs/CLI.md"]);
    expect(testedProjects(result)).toEqual(["apps/cli"]);
    expect(testRun(result, "apps/cli")).toMatchObject({
      scope: "files",
      files: ["apps/cli/test/unit/exitCodes.test.ts"],
    });
    expect(plan(["docs/UNNAMED.md"]).tests.run).toEqual([]);
  });

  it("read a name several files share only with its directory or by a relative path resolving to it", () => {
    const cli = plan(["apps/cli/README.md"]);
    expect(testedProjects(cli)).toEqual(["apps/cli"]);
    expect(testRun(cli, "apps/cli").files).toEqual([
      "apps/cli/test/unit/readme.test.ts",
    ]);
    const scripts = plan(["scripts/README.md"]);
    expect(testedProjects(scripts)).toEqual(["scripts"]);
    expect(testRun(scripts, "scripts").files).toEqual([
      "scripts/readme-index.test.mjs",
    ]);
  });

  it("read a name in a module a test imports directly only when that module imports vitest", () => {
    const texts = {
      ...TEXTS,
      "infra/table.py": "",
      "infra/other.py": "",
      "scripts/lib/tableFixture.mjs":
        'import { expect } from "vitest";\nexport const TABLE = "table.py";\n',
      "scripts/lib/names.mjs": 'export const OTHER = "other.py";\n',
      "scripts/table.test.mjs":
        'import { TABLE } from "./lib/tableFixture.mjs";\nimport { OTHER } from "./lib/names.mjs";\n',
      "apps/web/test/unit/table.test.ts": 'import "../utils/table";\n',
      "apps/web/test/utils/table.ts": 'import "vitest";\n"table.py";\n',
    };
    const result = plan(["infra/table.py"], {}, texts);
    expect(testRun(result, "scripts").files).toEqual([
      "scripts/table.test.mjs",
    ]);
    expect(testRun(result, "apps/web").files).toEqual([
      "apps/web/test/unit/table.test.ts",
    ]);
    expect(plan(["infra/other.py"], {}, texts).tests.run).toEqual([]);
  });

  it("run the scripts project whole when the root manifest changes, which its tests read", () => {
    const result = plan(["package.json"]);
    expect(testRun(result, "scripts")).toMatchObject({
      scope: "whole",
      reasons: ["package.json changed"],
    });
    expect(testedProjects(result)).toEqual(["scripts"]);
  });

  it("list a test the unit project does not run as skipped, and hand vitest only the others", () => {
    const named = plan(
      ["docs/CLI.md"],
      {},
      {
        ...TEXTS,
        "apps/cli/test/integration/run.test.ts": 'const docs = "CLI.md";\n',
      },
    );
    expect(testRun(named, "apps/cli").files).toEqual([
      "apps/cli/test/unit/exitCodes.test.ts",
    ]);
    expect(
      named.tests.skipped.find((entry) => entry.project === "apps/cli").reason,
    ).toMatch(/1 test file\(s\) the unit project does not run.*run\.test\.ts/);
    expect(formatPlan(named, "one path")).toMatch(
      /tests {6}apps\/cli: 1 test file\(s\) the unit project does not run/,
    );

    const only = plan(
      ["apps/web/test/integration/a.test.ts"],
      {},
      {
        ...TEXTS,
        "apps/web/test/integration/a.test.ts": "export {};\n",
      },
    );
    expect(only.tests.run).toEqual([]);
    expect(
      only.tests.skipped.some((entry) => /does not run/.test(entry.reason)),
    ).toBe(true);
  });

  it("tell a workspace's unit tests from its other projects' by the unit project's globs", () => {
    const unit = {
      include: ["test/**/*.{test,spec}.?(c|m)[jt]s?(x)"],
      exclude: ["test/stress/**"],
    };
    expect(inUnitProject("packages/x/test/a.test.ts", "packages/x", unit)).toBe(
      true,
    );
    expect(
      inUnitProject("packages/x/test/stress/a.test.ts", "packages/x", unit),
    ).toBe(false);
    expect(inUnitProject("packages/x/src/a.test.ts", "packages/x", unit)).toBe(
      false,
    );
    expect(inUnitProject("packages/x/src/a.test.ts", "packages/x")).toBe(true);
  });

  it("select the tests walking a workspace's source tree when a source file there changes", () => {
    const files = testRun(plan(["apps/web/src/page.tsx"]), "apps/web").files;
    expect(files).toContain("apps/web/test/unit/sourceWalk.test.ts");
    expect(files).not.toContain("apps/web/test/unit/otherWalk.test.ts");
    expect(
      testRun(plan(["apps/web/test/unit/page.test.ts"]), "apps/web").files,
    ).not.toContain("apps/web/test/unit/sourceWalk.test.ts");
  });

  it("select a script's sibling test, the tests naming it, and those naming a script importing it", () => {
    const result = plan([".claude/hooks/lib/shell.mjs"]);
    const scripts = testRun(result, "scripts");
    expect(scripts.files).toEqual(
      expect.arrayContaining([
        ".claude/hooks/lib/shell.test.mjs",
        ".claude/hooks/block-x.test.mjs",
        ".claude/hooks/registry.test.mjs",
      ]),
    );
    expect(scripts.files).not.toContain(".claude/hooks/block-y.test.mjs");
    expect(scripts.reasons).toEqual(
      expect.arrayContaining([
        ".claude/hooks/block-x.test.mjs: it tests .claude/hooks/block-x.mjs, which imports .claude/hooks/lib/shell.mjs",
        ".claude/hooks/registry.test.mjs: it names .claude/hooks/block-x.mjs, which imports .claude/hooks/lib/shell.mjs",
      ]),
    );
    expect(
      testRun(plan([".claude/hooks/block-y.mjs"]), "scripts").files,
    ).toEqual([".claude/hooks/block-y.test.mjs"]);
  });

  it("run a whole project when its vitest config or a file the config names changes", () => {
    for (const path of [
      "apps/cli/vitest.config.mts",
      "apps/cli/test/reporter.setup.ts",
      "scripts/lib/fresh.mjs",
      "apps/cli/package.json",
    ]) {
      expect(testRun(plan([path]), "apps/cli")?.scope, path).toBe("whole");
    }
    expect(testRun(plan(["scripts/lib/reporter.mjs"]), "scripts").scope).toBe(
      "whole",
    );
    expect(testRun(plan(["apps/cli/src/main.ts"]), "apps/cli")).toBe(undefined);
  });

  it("run every project whole when the lockfile changes", () => {
    const result = plan(["package-lock.json"]);
    expect(result.tests.run.map((run) => run.scope)).toEqual(
      Array(5).fill("whole"),
    );
  });

  it("run no test for a deleted module, and typecheck what could import it", () => {
    const result = plan(["packages/broker/src/gone.ts"]);
    expect(testedProjects(result)).toEqual([]);
    expect(typechecked(result)).toEqual(["packages/broker", "apps/web"]);
  });

  it("hand vitest the project flags and absolute paths", () => {
    const commands = planCommands(plan([".claude/hooks/block-y.mjs"]), "/repo");
    expect(commands.at(-1)).toMatchObject({
      script: "tests scripts",
      cwd: "/repo",
      command: [
        "npx",
        "vitest",
        "run",
        "--passWithNoTests",
        "--project",
        "scripts",
        "--project",
        "hooks",
        "/repo/.claude/hooks/block-y.test.mjs",
      ],
    });
    const whole = planCommands(plan(["apps/cli/vitest.config.mts"]), "/repo");
    expect(
      whole.find((step) => step.script === "tests apps/cli").command,
    ).toEqual(["npx", "vitest", "run", "--project", "unit"]);
  });
});

describe("a corpus project", () => {
  const sweep = "packages/lib/test/corpus/sweep.test.ts";
  const corpusPlan = (paths) => {
    const fixture = facts({
      ...TEXTS,
      [sweep]: 'import { a } from "../../src/a";\n',
    });
    Object.assign(fixture.unitWorkspaces[0], {
      unit: { include: ["test/**/*.test.ts"], exclude: ["test/corpus/**"] },
      corpus: { include: ["test/corpus/**/*.test.ts"], exclude: [] },
    });
    return planChecks({ paths }, fixture);
  };
  const libRuns = (result) =>
    result.tests.run.filter((run) => run.project === "packages/lib");
  const corpusLine = /tests {6}packages\/lib: its corpus project, 1 test file/;

  it("is left to CI and says so when the diff reaches its workspace", () => {
    for (const path of [
      "packages/lib/src/a.ts",
      "packages/lib/vitest.config.ts",
    ]) {
      const result = corpusPlan([path]);
      expect(libRuns(result).map((run) => run.files)).not.toContainEqual(
        expect.arrayContaining([sweep]),
      );
      expect(libRuns(result).map((run) => run.projects)).toEqual([undefined]);
      expect(formatPlan(result, "one path")).toMatch(corpusLine);
    }
    expect(formatPlan(corpusPlan(["docs/CLI.md"]), "one path")).not.toMatch(
      /corpus/,
    );
  });

  it("runs a file of it the diff changes, and not the workspace's whole unit project for it", () => {
    const result = corpusPlan([sweep]);
    expect(libRuns(result)).toMatchObject([
      { projects: ["corpus"], scope: "files", files: [sweep] },
    ]);
    const text = formatPlan(result, "one path");
    expect(text).toContain("1 test file(s) of the corpus project, because");
    expect(text).not.toMatch(corpusLine);
    expect(text).not.toMatch(/the unit project does not run/);
    expect(
      planCommands(result, "/repo").find(
        (step) => step.script === "tests packages/lib (corpus)",
      ).command,
    ).toEqual([
      "npx",
      "vitest",
      "run",
      "--passWithNoTests",
      "--project",
      "corpus",
      `/repo/${sweep}`,
    ]);
  });
});

describe("the checks", () => {
  it("always run a check declaring no inputs, and never the script tests the selection replaces", () => {
    const result = plan(["docs/UNNAMED.md"]);
    expect(checkNames(result)).toEqual(["check:plain"]);
    expect(result.checks.run[0].reason).toBe(ALWAYS);
    expect(result.checks.skipped.map((entry) => entry.script)).toEqual([
      "test:scripts",
      "check:filtered",
      "check:structure",
      "check:bundle",
    ]);
    expect(formatPlan(result, "one path")).toMatch(
      /check:filtered: none of its inputs changed \(NOTICE, \*\*\/package\.json, scripts\/check-filtered\.mjs/,
    );
  });

  it("run a check with inputs when one of them, its script or a module its script imports changes", () => {
    expect(checkNames(plan(["apps/cli/package.json"]))).toContain(
      "check:filtered",
    );
    expect(checkNames(plan(["scripts/lib/filtered.mjs"]))).toContain(
      "check:filtered",
    );
    expect(checkNames(plan(["NOTICE"]))).toEqual([
      "check:plain",
      "check:filtered",
      "check:bundle",
    ]);
  });

  it("run a structural check on an added or deleted source file only", () => {
    expect(checkNames(plan(["apps/web/src/page.tsx"]))).not.toContain(
      "check:structure",
    );
    expect(
      checkNames(
        plan(["apps/web/src/new.tsx"], {
          addedOrDeleted: ["apps/web/src/new.tsx"],
        }),
      ),
    ).toContain("check:structure");
  });

  it("run the bundle check when the diff adds a package import to workspace source", () => {
    const result = plan(["apps/web/src/page.tsx"], {
      packageImports: [
        { path: "apps/web/src/page.tsx", specifier: "left-pad" },
      ],
    });
    expect(
      result.checks.run.find(
        ({ check: entry }) => entry.script === "check:bundle",
      ).reason,
    ).toBe("apps/web/src/page.tsx adds an import of left-pad");
  });
});

describe("reading the package imports a diff adds", () => {
  it("keeps only bare package specifiers on added lines of shipped source", () => {
    const diff = [
      "diff --git a/apps/web/src/a.ts b/apps/web/src/a.ts",
      "--- a/apps/web/src/a.ts",
      "+++ b/apps/web/src/a.ts",
      "@@ -1,0 +2,7 @@",
      '+import { x } from "left-pad";',
      '+import "./side-effect";',
      '+import { y } from "@alcove/core";',
      '+import { readFileSync } from "node:fs";',
      '+import { join } from "path";',
      '+const lazy = await import("@scope/pkg/sub");',
      '-import { old } from "removed-pkg";',
      "+++ b/apps/web/test/a.test.ts",
      '+import { test } from "vitest";',
      "+++ /dev/null",
      '+import { z } from "unreachable";',
    ].join("\n");
    expect(addedPackageImports(diff, isShippedSource)).toEqual([
      { path: "apps/web/src/a.ts", specifier: "left-pad" },
      { path: "apps/web/src/a.ts", specifier: "@scope/pkg/sub" },
    ]);
  });

  it("tells a package from a builtin, a workspace package and a path", () => {
    expect(isPackageSpecifier("react-dom/client")).toBe(true);
    for (const specifier of ["fs/promises", "node:os", "@alcove/core", "../x"])
      expect(isPackageSpecifier(specifier), specifier).toBe(false);
    expect(isShippedSource("packages/core/src/a.ts")).toBe(true);
    expect(isShippedSource("packages/core/test/utils/a.ts")).toBe(false);
    expect(isShippedSource("scripts/a.mjs")).toBe(false);
  });

  it("reads a checkout's added, deleted and imported paths, untracked files included", () => {
    const dir = mkdtempSync(resolve(tmpdir(), "check-changed-"));
    const git = (...args) =>
      execFileSync("git", args, { cwd: dir, encoding: "utf8" });
    const write = (path, text) => {
      mkdirSync(dirname(resolve(dir, path)), { recursive: true });
      writeFileSync(resolve(dir, path), text);
    };
    try {
      git("init", "-q", "-b", "main");
      git("config", "user.email", "check-changed-test@example.invalid");
      git("config", "user.name", "Check Changed Test");
      write("apps/web/src/kept.ts", 'import "./old";\n');
      write("apps/web/src/dropped.ts", "export {};\n");
      git("add", ".");
      git("commit", "-q", "-m", "base");
      git("checkout", "-q", "-b", "work");
      write("apps/web/src/kept.ts", 'import "./old";\nimport "left-pad";\n');
      git("rm", "-q", "apps/web/src/dropped.ts");
      write("apps/web/src/added.ts", 'import { z } from "zod";\n');

      expect(readChange(dir, "main")).toEqual({
        paths: [
          "apps/web/src/added.ts",
          "apps/web/src/dropped.ts",
          "apps/web/src/kept.ts",
        ],
        addedOrDeleted: ["apps/web/src/added.ts", "apps/web/src/dropped.ts"],
        packageImports: [
          { path: "apps/web/src/kept.ts", specifier: "left-pad" },
          { path: "apps/web/src/added.ts", specifier: "zod" },
        ],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the arguments", () => {
  it("default the base, take another, and refuse what they do not know", () => {
    expect(parseArguments([])).toEqual({
      base: "origin/staging",
      planOnly: false,
    });
    expect(parseArguments(["--base", "upstream/staging", "--plan"])).toEqual({
      base: "upstream/staging",
      planOnly: true,
    });
    expect(parseArguments(["--base=main"]).base).toBe("main");
    expect(parseArguments(["--fast"]).error).toMatch(/unknown argument/);
    expect(parseArguments(["--base"])).toEqual({ error: "--base needs a ref" });
  });
});

describe("the facts read from this repository", () => {
  // Reading them takes seconds, so the cases below that only plan share one read.
  let facts;
  const sharedFacts = () => (facts ??= repositoryFacts(ROOT));

  it("finds the workspaces, the script projects and the tsc projects", async () => {
    const real = await repositoryFacts(ROOT);
    expect(real.unitWorkspaces.map((workspace) => workspace.dir)).toEqual(
      expect.arrayContaining(["packages/core", "apps/cli", "apps/web"]),
    );
    expect(
      real.unitWorkspaces.every((workspace) => workspace.config !== undefined),
    ).toBe(true);
    expect(real.scriptProjects.names).toEqual(
      expect.arrayContaining(["scripts", "hooks"]),
    );
    expect(real.scriptProjects.dirs).toEqual(
      expect.arrayContaining(["scripts", ".claude/hooks"]),
    );
    expect(real.typecheck.flatMap((project) => project.dirs)).toEqual(
      expect.arrayContaining(["packages/core", "apps/cli", "apps/web"]),
    );
    expect(real.indexFiles).toContain("packages/cli-contract/src/index.ts");
    expect(real.files).toEqual(expect.arrayContaining(real.indexFiles));
    expect(real.eslintConfigs).toEqual(
      expect.arrayContaining(["eslint.config.mjs", "eslint.boundaries.mjs"]),
    );
    const consumers = consumersOf(real.packages);
    expect([...consumers.get("packages/core")]).toEqual(
      expect.arrayContaining(["apps/cli", "apps/web", "packages/cli-contract"]),
    );
    expect(
      real.checks.find((entry) => entry.script === "check:bundle-notices")
        .scriptFiles,
    ).toContain("scripts/lib/bundleNotices.mjs");
  });

  describe("typechecking a project whose tsconfig paths point outside it", () => {
    const PAGE_TESTS = "apps/console/test/serverAndPage/tsconfig.json";
    const pageTests = async (path) =>
      planChecks({ paths: [path] }, await sharedFacts()).typecheck.run.find(
        (project) => project.name === PAGE_TESTS,
      );

    it("runs it for a change in a folder its paths point into, naming the file", async () => {
      const path = "apps/web/src/console/mountedConfiguration.ts";
      expect((await pageTests(path))?.reason).toBe(
        `${path} changed, in a folder its tsconfig paths point into`,
      );
    });

    it("does not run it for a change outside those folders", async () => {
      expect(
        await pageTests("apps/web/test/unit/colorSchemeScript.test.ts"),
      ).toBeUndefined();
    });

    it("takes the folders from its tsconfig, its own left out", async () => {
      const real = await sharedFacts();
      const folders = (name) =>
        real.typecheck.find((project) => project.name === name).pathsDirs;
      expect(folders(PAGE_TESTS)).toContain("apps/web/src");
      expect(folders("apps/web/tsconfig.json")).toEqual([]);
    });

    it("places paths inherited by extends from the tsconfig stating them", () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "paths-folders-")));
      try {
        mkdirSync(join(root, "tests/deep"), { recursive: true });
        writeFileSync(
          join(root, "tests/tsconfig.json"),
          '{"compilerOptions": {"paths": {"@*": ["../page/src/*"]}}}',
        );
        writeFileSync(
          join(root, "tests/deep/tsconfig.json"),
          '{"extends": "../tsconfig.json"}',
        );
        expect(pathsFolders(root, "tests/deep/tsconfig.json")).toEqual([
          "page/src",
        ]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  });

  it("reads each workspace's unit test globs from its vitest config, and skips and names a test outside them", async () => {
    const real = await repositoryFacts(ROOT);
    const unitOf = (dir) =>
      real.unitWorkspaces.find((workspace) => workspace.dir === dir).unit;
    for (const workspace of real.unitWorkspaces)
      expect(workspace.unit?.include.length, workspace.dir).toBeGreaterThan(0);
    expect(unitOf("packages/core").exclude).toContain("test/stress/**");
    expect(
      inUnitProject(
        "apps/web/test/a.unit.test.ts",
        "apps/web",
        unitOf("apps/web"),
      ),
    ).toBe(true);
    expect(
      inUnitProject(
        "apps/web/test/interop/a.test.ts",
        "apps/web",
        unitOf("apps/web"),
      ),
    ).toBe(false);

    const integration = "apps/cli/test/integration/abortMarkerExchange.test.ts";
    const result = planChecks({ paths: [integration] }, real);
    expect(result.tests.run.map((run) => run.project)).not.toContain(
      "apps/cli",
    );
    expect(
      result.tests.skipped.find((entry) => entry.project === "apps/cli").reason,
    ).toContain(integration);
  });

  it("tells cli-contract's index file from the modules its exports name", async () => {
    const real = await repositoryFacts(ROOT);
    expect(real.indexFiles).toEqual(["packages/cli-contract/src/index.ts"]);

    const location = "packages/cli-contract/src/signingIdentityLocation.ts";
    expect(real.indexFiles).not.toContain(location);
    const cli = planChecks({ paths: [location] }, real).tests.run.find(
      (run) => run.project === "apps/cli",
    );
    expect(cli.files).toEqual(
      expect.arrayContaining([
        "apps/cli/test/unit/commands/check.test.ts",
        "apps/cli/test/unit/namedFolderJoins.test.ts",
      ]),
    );
  });

  it("leaves the app tests that import a changed core file to CI", async () => {
    const real = await repositoryFacts(ROOT);
    const importer = "apps/cli/test/unit/keyFile.test.ts";
    expect(real.read(importer)).toContain("@alcove/core/");
    for (const path of [
      "packages/core/src/config/keyFile.ts",
      "packages/core/src/testing/minimalExchange.ts",
    ]) {
      const { run } = planChecks({ paths: [path] }, real).tests;
      expect(
        run.map((entry) => entry.project),
        path,
      ).toEqual(["packages/core"]);
    }
  });

  it.each([
    [
      "packages/untrusted-text/src/internal/jsonStructureBound.ts",
      "packages/untrusted-text",
    ],
    ["packages/untrusted-text/src/logger.ts", "packages/untrusted-text"],
    ["packages/errors/src/errors.ts", "packages/errors"],
    [
      "packages/large-collections/src/distinctValues.ts",
      "packages/large-collections",
    ],
    ["packages/crypto-primitives/src/crypto.ts", "packages/crypto-primitives"],
    [
      "packages/relay-protocol/src/relayRegistrarProof.ts",
      "packages/relay-protocol",
    ],
    [
      "packages/connection-settings/src/peerIdTemplate.ts",
      "packages/connection-settings",
    ],
    ["packages/csv/src/file.ts", "packages/csv"],
    ["packages/document-schema/src/canonical.ts", "packages/document-schema"],
    ["packages/linkage-terms/src/metadata.ts", "packages/linkage-terms"],
    ["packages/failure-causes/src/failureCause.ts", "packages/failure-causes"],
    ["packages/standardization/src/date.ts", "packages/standardization"],
    ["packages/connection/src/frameSize.ts", "packages/connection"],
  ])(
    "runs for a change to %s the tests of its own package alone",
    async (path, own) => {
      const { run } = planChecks({ paths: [path] }, await sharedFacts()).tests;
      expect(run.map((entry) => entry.project)).toEqual([own]);
    },
  );

  it("resolves the web app's aliases, source extensions and the workspace packages' names", async () => {
    const real = await repositoryFacts(ROOT);
    const tracked = new Set(real.files);
    const resolved = (text) =>
      directImports("apps/web/test/unit/x.test.ts", text, {
        exists: (path) => tracked.has(path),
        resolveModule: (specifier, from) =>
          real.resolveModule(specifier, from, "apps/web"),
      });
    expect(resolved('import "@psi/managed/managedExchangeRecord";')).toEqual([
      "apps/web/src/psi/managed/managedExchangeRecord.ts",
    ]);
    expect(resolved('import "@theme";')).toEqual(["apps/web/src/theme.ts"]);
    expect(
      resolved('import "../../src/exchange/InviterExchangeSection.js";'),
    ).toEqual(["apps/web/src/exchange/InviterExchangeSection.tsx"]);
    // A `.d.mts` sits beside this module.
    expect(
      resolved('import "../../../../scripts/lib/bundleNotices.mjs";'),
    ).toEqual(["scripts/lib/bundleNotices.mjs"]);
    expect(resolved('import "@alcove/testkit/waitFor";')).toEqual([
      "packages/testkit/src/waitFor.ts",
    ]);
    expect(resolved('import "@alcove/csv/file"; import "react";')).toEqual([
      "packages/csv/src/file.ts",
    ]);
  });

  it("predicts the files vitest lists for each workspace's unit and corpus projects", async () => {
    const real = await repositoryFacts(ROOT);
    for (const workspace of real.unitWorkspaces) {
      for (const name of workspace.corpus ? ["unit", "corpus"] : ["unit"]) {
        const prefix = `[${name}] `;
        const listed = execFileSync(
          "npx",
          ["vitest", "list", "--project", name, "--filesOnly"],
          {
            cwd: resolve(ROOT, workspace.dir),
            encoding: "utf8",
            maxBuffer: 64 * 1024 * 1024,
          },
        )
          .split("\n")
          .filter((line) => line.startsWith(prefix))
          .map((line) => `${workspace.dir}/${line.slice(prefix.length)}`)
          .sort();
        const predicted = real.files
          .filter(
            (path) =>
              path.startsWith(`${workspace.dir}/`) &&
              matchesProject(path, workspace.dir, workspace[name]),
          )
          .sort();
        expect(listed.length, workspace.dir).toBeGreaterThan(0);
        expect(predicted, workspace.dir).toEqual(listed);
      }
    }
  }, 120_000);

  it("follows relative imports and workspace packages' source from a file to every module it reaches", () => {
    const read = (path) => TEXTS[path] ?? "";
    const exists = (path) => path in TEXTS;
    expect(importClosure("eslint.config.mjs", read, exists)).toEqual([
      "eslint.config.mjs",
      "eslint.rules.mjs",
    ]);
    const withPackage = {
      ...TEXTS,
      "packages/shared/package.json":
        '{ "name": "@alcove/shared", "exports": { "./*": "./src/*.ts" } }',
      "packages/shared/src/port.ts": 'import "./level.ts";\n',
      "packages/shared/src/level.ts": "export {};\n",
      "eslint.config.mjs":
        'import "@alcove/shared/port";\nimport "@alcove/absent";\nimport "yaml";\n',
    };
    const readPackage = (path) => withPackage[path] ?? "";
    expect(
      importClosure(
        "eslint.config.mjs",
        readPackage,
        (path) => path in withPackage,
        packageSources(Object.keys(withPackage), readPackage),
      ),
    ).toEqual([
      "eslint.config.mjs",
      "packages/shared/src/level.ts",
      "packages/shared/src/port.ts",
    ]);
    expect(
      relativeImports(
        "a/b.ts",
        'import type * as x from "./x.ts";\nimport { y } from "./y.ts";\nexport type { Z } from "./z.ts";\n',
      ),
    ).toEqual(["a/y.ts"]);
  });
});

describe("a check script that throws as it loads", () => {
  it("leaves the plan made, that check running and the others selected", async () => {
    const script = "check:webrtc-provider-options-unread";
    vi.doMock("./check-webrtc-provider-options-unread.mjs", () => {
      throw new Error("ENOENT: apps/web/src/psi/managed");
    });
    try {
      const real = await repositoryFacts(ROOT);
      const { checks } = planChecks({ paths: ["docs/CLI.md"] }, real);
      expect(
        checks.run.find((entry) => entry.check.script === script)?.reason,
      ).toBe(ALWAYS);
      expect(
        checks.run.find((entry) => entry.check.script === "check:guide-labels")
          ?.reason,
      ).toBe("docs/CLI.md is one of its inputs");
      expect(checks.skipped.map((entry) => entry.script)).toContain(
        "check:alert-roles",
      );
    } finally {
      vi.doUnmock("./check-webrtc-provider-options-unread.mjs");
    }
  });
});

describe("the inputs the skippable checks derive", () => {
  let real;
  beforeAll(async () => {
    real = await repositoryFacts(ROOT);
  });
  const ran = (paths, change = {}) =>
    checkNames(planChecks({ paths, ...change }, real));

  it("come from the checks' own scripts, not from the check list", () => {
    const scripts = CHECKS.map((entry) => entry.script);
    for (const script of Object.keys(CHECK_INPUTS))
      expect(scripts, script).toContain(script);
    for (const entry of CHECKS)
      for (const field of [
        "inputs",
        "addedOrDeletedInputs",
        "newPackageImports",
      ])
        expect(entry[field], `${entry.script}: ${field}`).toBeUndefined();
    expect(Object.keys(REPLACED_CHECKS)).toEqual(["test:scripts"]);
  });

  it("match a tracked file with every path and glob", () => {
    const tracked = execFileSync("git", ["ls-files", "-z"], {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    })
      .split("\0")
      .filter((path) => path !== "");
    // Each glob is asked of git once: most are shared between checks, and a
    // literal tracked path needs no asking.
    const literal = new Set(tracked);
    const globs = new Map(
      real.checks
        .filter((check) => CHECK_INPUTS[check.script])
        .flatMap((entry) =>
          [...entry.inputs, ...(entry.addedOrDeletedInputs ?? [])].map(
            (glob) => [glob, entry.script],
          ),
        )
        .filter(([glob]) => !literal.has(glob)),
    );
    for (const [glob, script] of globs)
      expect(
        matchPaths(ROOT, tracked, [globPathspec(glob)]),
        `${script}: ${glob} matches no tracked file`,
      ).not.toEqual([]);
  });

  it("reach config-integrity through the configs its tools load and the source trees it lists", () => {
    for (const path of [
      "tsconfig.base.json",
      "apps/web/vite.config.ts",
      "packages/page-serving/src/serverConfig.ts",
      ".claude/hooks/vitest.config.mjs",
    ])
      expect(ran([path]), path).toContain("check:config-integrity");
    for (const path of [
      "apps/cli/tsconfig.test.json",
      "apps/cli/vitest.stryker.config.mts",
      "apps/web/test/liveWebrtc/legCommands.ts",
    ])
      expect(ran([path]), path).not.toContain("check:config-integrity");
    const added = (path) => ran([path], { addedOrDeleted: [path] });
    expect(added("apps/web/src/new.ts")).toContain("check:config-integrity");
    expect(added("apps/console/src/new.ts")).toContain(
      "check:config-integrity",
    );
    expect(added("packages/testkit/src/new.ts")).not.toContain(
      "check:config-integrity",
    );
  });

  const declaring = (checks) =>
    checks.filter((script) => CHECK_INPUTS[script]).sort();
  const skipped = (path) =>
    declaring(
      planChecks({ paths: [path] }, real).checks.skipped.map(
        (entry) => entry.script,
      ),
    );

  it("leave a docs-only change to the check that reads the guides", () => {
    expect(declaring(ran(["docs/CLI.md"]))).toEqual(["check:guide-labels"]);
  });

  it("skip for a CLI source change what reads no CLI source", () => {
    expect(skipped("apps/cli/src/index.ts")).toEqual(
      declaring([
        "check:alert-roles",
        "check:bundle-notices",
        "check:config-integrity",
        "check:deploy-trigger-graph",
        "check:init-template-coverage",
        "check:routetree",
        "check:run-failure-sink",
        "check:vectors",
        "check:web-config-native-load",
        "check:webrtc-provider-options-unread",
      ]),
    );
  });

  it("skip for a core source change what neither scans core nor loads it", () => {
    expect(skipped("packages/csv/src/file.ts")).toEqual(
      declaring([
        "check:alert-roles",
        "check:bundle-notices",
        "check:config-integrity",
        "check:run-failure-sink",
        "check:shared-cli-tests",
        "check:webrtc-provider-options-unread",
      ]),
    );
  });

  it.each([
    ["check:alert-roles", "apps/web/src/theme.ts"],
    ["check:bundle-notices", "apps/web/src/utils/seo.ts"],
    ["check:bundle-notices", "tsconfig.base.json"],
    ["check:crypto-claims", "apps/cli/src/index.ts"],
    ["check:deploy-trigger-graph", ".github/workflows/pages_deploy.yaml"],
    ["check:egress-claims", "apps/cli/src/index.ts"],
    ["check:guide-labels", "docs/CLI.md"],
    ["check:init-template-coverage", "apps/cli/src/configTemplate.ts"],
    ["check:internal-fault-throws", "packages/errors/src/errors.ts"],
    ["check:internal-imports", "packages/sftp-relay/src/standalone.ts"],
    ["check:routetree", "apps/web/src/routes/index.tsx"],
    ["check:run-failure-sink", "apps/web/src/theme.ts"],
    ["check:shared-cli-tests", "apps/cli/src/refusedRuns.ts"],
    ["check:shared-cli-tests", "apps/cli/test/unit/refusedRuns.test.ts"],
    ["check:vectors", "packages/csv/src/file.ts"],
    ["check:web-config-image-load", "Dockerfile"],
    ["check:web-config-native-load", "apps/web/vite.config.ts"],
    [
      "check:webrtc-provider-options-unread",
      "packages/core/src/connection/peerjsWire.ts",
    ],
  ])("run %s for a change to %s", (script, path) => {
    expect(real.files, `${path} is gone: name another input`).toContain(path);
    expect(ran([path])).toContain(script);
  });

  it("reach bundle-notices through the bundles' configs and what they import, the manifests, the lockfile and NOTICE", () => {
    for (const path of [
      "apps/web/vite.hosted.config.ts",
      "apps/web/hosted/headersFile.ts",
      "scripts/lib/transpileTypeScript.mjs",
      "apps/cli/rollup.config.mjs",
      "scripts/lib/cliBundle.mjs",
      "apps/web/package.json",
      "package-lock.json",
      "NOTICE",
    ])
      expect(ran([path]), path).toContain("check:bundle-notices");
    for (const path of [
      "scripts/wrangler/package.json",
      "engine/package.json",
      "apps/cli/src/index.ts",
    ])
      expect(ran([path]), path).not.toContain("check:bundle-notices");
  });
});
