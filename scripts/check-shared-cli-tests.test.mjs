import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  checkSharedCliTests,
  sharedCliFiles,
} from "./check-shared-cli-tests.mjs";

const SCRIPT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "check-shared-cli-tests.mjs",
);

const COMMANDS = "apps/cli/src/commands";
const RULE = "apps/cli/src/rule.ts";
const TEST = "apps/cli/test/unit/rule.test.ts";

const trees = [];
afterEach(() => {
  for (const tree of trees.splice(0))
    rmSync(tree, { recursive: true, force: true });
});

/**
 * A repository holding `files`, by path, over a CLI whose `accept` and `invite`
 * commands both import the tested `base.ts`, so the check always finds one
 * shared file.
 */
function repository(files) {
  const root = mkdtempSync(join(tmpdir(), "shared-cli-tests-"));
  trees.push(root);
  const texts = {
    "apps/cli/package.json": '{ "name": "alcove" }',
    "apps/cli/tsconfig.json":
      '{ "compilerOptions": { "module": "ESNext", "moduleResolution": "bundler" } }',
    "apps/cli/src/base.ts": "export const base = 1;\n",
    [RULE]:
      "export const rule = 1;\nexport interface Rule {}\nexport interface Other {}\n",
    "apps/cli/test/unit/base.test.ts": 'import { base } from "../../src/base";',
    ...files,
  };
  for (const name of ["accept", "invite"]) {
    const path = `${COMMANDS}/${name}.ts`;
    texts[path] = `import { base } from "../base";\n${texts[path] ?? ""}`;
  }
  for (const [path, text] of Object.entries(texts)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  mkdirSync(join(root, "node_modules"));
  symlinkSync(
    join(root, "apps/cli"),
    join(root, "node_modules/alcove"),
    "junction",
  );
  return root;
}

/** Two commands holding `statement`, and the unit test `test` where given. */
const sharedBy = (statement, test) =>
  repository({
    [`${COMMANDS}/accept.ts`]: statement,
    [`${COMMANDS}/invite.ts`]: statement,
    ...(test !== undefined && { [TEST]: test }),
  });

const IMPORT = 'import { rule } from "../rule";';

/** What the check says of `rule.ts`, or undefined where no two command files share it. */
const ruleIn = (root) => sharedCliFiles(root).find(({ file }) => file === RULE);

describe("a shared file", () => {
  it("fails with no unit test, naming the file and the step", () => {
    const { ok, message } = checkSharedCliTests({ root: sharedBy(IMPORT) });
    expect(ok).toBe(false);
    expect(message).toBe(
      "two or more command files share each of these files, and no unit test imports it:\n" +
        `  ${RULE} (2 command files)\n` +
        "Add a unit test under apps/cli/test/unit that imports the file and tests its rules.",
    );
  });

  it("passes with a unit test that imports it", () => {
    const root = sharedBy(IMPORT, 'import { rule } from "../../src/rule";');
    expect(checkSharedCliTests({ root })).toEqual({
      ok: true,
      message:
        "a unit test imports each of the 2 files two or more command files share.",
    });
  });

  it("may itself be a command file", () => {
    const root = repository({
      [`${COMMANDS}/shared.ts`]: "export const shared = 1;",
      [`${COMMANDS}/accept.ts`]: 'import { shared } from "./shared";',
      [`${COMMANDS}/invite.ts`]: 'import { shared } from "./shared";',
    });
    expect(checkSharedCliTests({ root }).message).toContain(
      `${COMMANDS}/shared.ts (2 command files)`,
    );
  });
});

describe("a file is not shared", () => {
  it("where one command file alone imports it, however often", () => {
    const root = repository({
      [`${COMMANDS}/accept.ts`]: `${IMPORT}\nexport { rule } from "../rule";`,
    });
    expect(ruleIn(root)).toBe(undefined);
    expect(checkSharedCliTests({ root }).ok).toBe(true);
  });

  it("where files outside commands/ import it", () => {
    const root = repository({
      [`${COMMANDS}/accept.ts`]: IMPORT,
      "apps/cli/src/other.ts": 'import { rule } from "./rule";',
    });
    expect(ruleIn(root)).toBe(undefined);
  });

  it.each([
    ["import type", 'import type { Rule } from "../rule";'],
    [
      "inline type specifiers",
      'import { type Rule, type Other } from "../rule";',
    ],
    ["export type", 'export type { Rule } from "../rule";'],
    ["inline type re-exports", 'export { type Rule } from "../rule";'],
    ["export type *", 'export type * from "../rule";'],
    ["typeof import()", 'type Module = typeof import("../rule");'],
  ])("through a type-only import: %s", (_form, statement) => {
    expect(ruleIn(sharedBy(statement))).toBe(undefined);
  });
});

describe("an import counts, in a command and in a test", () => {
  it.each([
    [
      "a value beside an inline type",
      (path) => `import { rule, type Rule } from "${path}";`,
    ],
    ["a namespace", (path) => `import * as all from "${path}";`],
    [
      "a default beside inline types",
      (path) => `import all, { type Rule } from "${path}";`,
    ],
    ["its side effects", (path) => `import "${path}";`],
    ["a re-export", (path) => `export { rule } from "${path}";`],
    ["a whole re-export", (path) => `export * from "${path}";`],
    ["a dynamic import()", (path) => `const all = await import("${path}");`],
  ])("of %s", (_form, statement) => {
    const command = statement("../rule");
    expect(ruleIn(sharedBy(command))?.tested).toBe(false);
    expect(ruleIn(sharedBy(command, statement("../../src/rule")))?.tested).toBe(
      true,
    );
  });

  it.each([
    "../../src/rule",
    "../../src/rule.ts",
    "../../src/rule.js",
    "alcove/src/rule",
  ])("written as %s", (specifier) => {
    const root = sharedBy(IMPORT, `import { rule } from "${specifier}";`);
    expect(ruleIn(root)?.tested).toBe(true);
  });
});

describe("a shared file is not tested", () => {
  it.each([
    ["a type-only import", 'import type { Rule } from "../../src/rule";'],
    ["a mock", 'vi.mock("../../src/rule", () => ({}));'],
    ["an import of a file that imports it", 'import "../../src/through";'],
  ])("by %s", (_form, test) => {
    const root = repository({
      [`${COMMANDS}/accept.ts`]: IMPORT,
      [`${COMMANDS}/invite.ts`]: IMPORT,
      "apps/cli/src/through.ts": 'export * from "./rule";',
      [TEST]: test,
    });
    expect(ruleIn(root)?.tested).toBe(false);
  });

  it.each([
    "apps/cli/test/unit/ruleFake.ts",
    "apps/cli/test/integration/rule.test.ts",
  ])("by %s, which is no unit test", (path) => {
    const root = repository({
      [`${COMMANDS}/accept.ts`]: IMPORT,
      [`${COMMANDS}/invite.ts`]: IMPORT,
      [path]: 'import { rule } from "../../src/rule";',
    });
    expect(ruleIn(root)?.tested).toBe(false);
  });
});

describe("the command line", () => {
  const run = (...args) =>
    spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });

  it("exits 1 on an untested shared file and 0 without one", () => {
    const failing = run("--root", sharedBy(IMPORT));
    expect([failing.status, failing.stderr]).toEqual([
      1,
      expect.stringContaining(`shared CLI file test check failed: two or more`),
    ]);
    const passing = run("--root", repository({}));
    expect([passing.status, passing.stderr]).toEqual([0, ""]);
  });

  it("fails on a tree where no file is shared, which it cannot have read", () => {
    const root = repository({});
    writeFileSync(join(root, COMMANDS, "invite.ts"), "");
    expect(checkSharedCliTests({ root })).toEqual({
      ok: false,
      message: expect.stringContaining("read the wrong tree or no import"),
    });
  });

  it("refuses --root with no tree", () => {
    expect(run("--root").status).toBe(2);
  });
});
