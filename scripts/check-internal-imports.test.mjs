import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  checkInternalImports,
  shippedTrees,
} from "./check-internal-imports.mjs";

const SCRIPT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "check-internal-imports.mjs",
);

const LIBRARY = {
  "packages/core/package.json": '{ "name": "@alcove/core" }',
  "packages/core/src/kex.ts": `
/** Runs the handshake. */
export function runKex() {}
/** @internal */
export function computeKexKeys() {}
/**
 * The schedule's labels.
 * @internal
 */
export const LABEL = "a", OTHER_LABEL = "b";
/** @internal */
export interface Schedule {}
/** @internal */
export function overloaded(a: string): void;
export function overloaded(a: unknown): void {}
/** @internal */
const listed = 1;
export { listed };
`,
  "packages/core/src/plain.ts": "export const plain = 1;\n",
  "packages/core/src/again.ts": `
import { LABEL } from "./kex.ts";
export { LABEL };
export { computeKexKeys as keys, runKex } from "./kex.ts";
export * as schedule from "./kex.ts";
`,
  "packages/core/src/star.ts": 'export * from "./again.ts";\n',
  "packages/core/src/testing/samples.ts": "export const sample = 1;\n",
};

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

/** A tree holding the library above and `files`. */
function tree(files) {
  const root = mkdtempSync(join(tmpdir(), "alcove-internal-imports-"));
  roots.push(root);
  for (const [path, text] of Object.entries({
    "apps/cli/src/index.ts": "export {};\n",
    ...LIBRARY,
    ...files,
  })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const check = (files) => checkInternalImports({ root: tree(files) });
const fromCli = (text) => check({ "apps/cli/src/index.ts": text });

describe("shipped source importing a library's names", () => {
  it.each([
    'import { runKex } from "@alcove/core/kex";',
    'import type { runKex } from "@alcove/core/kex";',
    'export { runKex } from "@alcove/core/again";',
    'import * as plain from "@alcove/core/plain";',
    'export * from "@alcove/core/plain";',
    'import "@alcove/core/kex";',
    'const { runKex } = await import("@alcove/core/kex");',
    'const run = (await import("@alcove/core/kex")).runKex;',
    'let run: import("@alcove/core/kex").runKex;',
    'import { computeKexKeys } from "./kex.ts";',
    'import { computeKexKeys } from "elsewhere/kex";',
    "// import { computeKexKeys } from '@alcove/core/kex';",
    "const text = \"import { LABEL } from '@alcove/core/kex'\";",
  ])("may write %s", (text) => {
    expect(fromCli(text)).toMatchObject({ ok: true });
  });

  it.each([
    ['import { computeKexKeys } from "@alcove/core/kex";', "computeKexKeys"],
    [
      'import { computeKexKeys as k } from "@alcove/core/kex";',
      "computeKexKeys",
    ],
    ['import { runKex, LABEL } from "@alcove/core/kex";', "LABEL"],
    ['import { OTHER_LABEL } from "@alcove/core/kex";', "OTHER_LABEL"],
    ['import { overloaded } from "@alcove/core/kex";', "overloaded"],
    ['import { listed } from "@alcove/core/kex";', "listed"],
    ['import type { Schedule } from "@alcove/core/kex";', "Schedule"],
    ['import { type Schedule } from "@alcove/core/kex";', "Schedule"],
    ['export { LABEL } from "@alcove/core/kex";', "LABEL"],
    ['import { LABEL } from "@alcove/core/again";', "LABEL"],
    ['import { keys } from "@alcove/core/again";', "keys"],
    ['import { schedule } from "@alcove/core/again";', "schedule"],
    ['import { keys } from "@alcove/core/star";', "keys"],
    ['import * as kex from "@alcove/core/kex";', "computeKexKeys"],
    ['import type * as kex from "@alcove/core/kex";', "computeKexKeys"],
    ['export * from "@alcove/core/star";', "keys"],
    ['const { LABEL: l } = await import("@alcove/core/kex");', "LABEL"],
    ['const { runKex, ...rest } = await import("@alcove/core/kex");', "LABEL"],
    ['const l = (await import("@alcove/core/kex")).LABEL;', "LABEL"],
    ['const kex = import("@alcove/core/kex");', "LABEL"],
    ['let s: import("@alcove/core/kex").Schedule;', "Schedule"],
  ])("may not write %s", (text, name) => {
    const { ok, message } = fromCli(`\n${text}\n`);
    expect(ok).toBe(false);
    expect(message).toContain(`apps/cli/src/index.ts:2: ${name} of @alcove`);
  });
});

describe("a library's test material", () => {
  const SAMPLE = 'import { sample } from "@alcove/core/testing/samples";\n';

  it("is refused in every workspace that ships, the library included", () => {
    for (const [path, text] of [
      ["apps/web/src/a.tsx", SAMPLE],
      ["packages/relay/src/a.ts", SAMPLE],
      [
        "packages/core/src/a.ts",
        'import { sample } from "./testing/samples.ts";\n',
      ],
      [
        "packages/core/src/psi/a.ts",
        'export * from "../testing/samples.ts";\n',
      ],
    ]) {
      const { ok, message } = check({ [path]: text });
      expect(ok, path).toBe(false);
      expect(message).toContain(`${path}:1: test material`);
    }
  });

  it("is admitted in tests, in packages/testkit and in itself", () => {
    expect(
      check({
        "apps/web/test/a.test.ts": SAMPLE,
        "packages/testkit/src/a.ts": SAMPLE,
        "packages/core/test/a.test.ts": SAMPLE,
        "packages/core/src/testing/more.ts": 'export * from "./samples.ts";\n',
      }),
    ).toMatchObject({ ok: true });
  });
});

it("admits a library's own use of its tagged names", () => {
  expect(
    check({
      "packages/core/src/auth.ts":
        'import { computeKexKeys } from "./kex.ts";\n',
    }),
  ).toMatchObject({ ok: true });
});

describe("this repository", () => {
  it("has every shipped workspace read, and passes", () => {
    expect(shippedTrees()).toEqual(
      expect.arrayContaining([
        "apps/cli/src",
        "apps/console/src",
        "apps/web/src",
        "packages/cli-contract/src",
        "packages/core/src",
        "packages/websocket-relay/src",
      ]),
    );
    expect(checkInternalImports()).toMatchObject({ ok: true });
  });
});

describe("the command", () => {
  const run = (...args) =>
    spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });

  it("exits 0 on a clean tree, 1 on a refused import and 2 with no tree", () => {
    expect(run("--root", tree({})).status).toBe(0);
    const refused = run(
      "--root",
      tree({
        "apps/cli/src/a.ts": 'export { LABEL } from "@alcove/core/kex";\n',
      }),
    );
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("LABEL of @alcove/core/kex");
    expect(run("--root").status).toBe(2);
  });
});
