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
  "packages/exchange/package.json": '{ "name": "@alcove/exchange" }',
  "packages/session/package.json": '{ "name": "@alcove/session" }',
  "packages/session/src/kex.ts": `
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
  "packages/exchange/src/plain.ts": "export const plain = 1;\n",
  "packages/session/src/again.ts": `
import { LABEL } from "./kex.ts";
export { LABEL };
export { computeKexKeys as keys, runKex } from "./kex.ts";
export * as schedule from "./kex.ts";
`,
  "packages/session/src/star.ts": 'export * from "./again.ts";\n',
  "packages/exchange/src/testing/samples.ts": "export const sample = 1;\n",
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
    'import { runKex } from "@alcove/session/kex";',
    'import type { runKex } from "@alcove/session/kex";',
    'export { runKex } from "@alcove/session/again";',
    'import * as plain from "@alcove/exchange/plain";',
    'export * from "@alcove/exchange/plain";',
    'import "@alcove/session/kex";',
    'const { runKex } = await import("@alcove/session/kex");',
    'const run = (await import("@alcove/session/kex")).runKex;',
    'let run: import("@alcove/session/kex").runKex;',
    'import { computeKexKeys } from "./kex.ts";',
    'import { computeKexKeys } from "elsewhere/kex";',
    "// import { computeKexKeys } from '@alcove/session/kex';",
    "const text = \"import { LABEL } from '@alcove/session/kex'\";",
  ])("may write %s", (text) => {
    expect(fromCli(text)).toMatchObject({ ok: true });
  });

  it.each([
    ['import { computeKexKeys } from "@alcove/session/kex";', "computeKexKeys"],
    [
      'import { computeKexKeys as k } from "@alcove/session/kex";',
      "computeKexKeys",
    ],
    ['import { runKex, LABEL } from "@alcove/session/kex";', "LABEL"],
    ['import { OTHER_LABEL } from "@alcove/session/kex";', "OTHER_LABEL"],
    ['import { overloaded } from "@alcove/session/kex";', "overloaded"],
    ['import { listed } from "@alcove/session/kex";', "listed"],
    ['import type { Schedule } from "@alcove/session/kex";', "Schedule"],
    ['import { type Schedule } from "@alcove/session/kex";', "Schedule"],
    ['export { LABEL } from "@alcove/session/kex";', "LABEL"],
    ['import { LABEL } from "@alcove/session/again";', "LABEL"],
    ['import { keys } from "@alcove/session/again";', "keys"],
    ['import { schedule } from "@alcove/session/again";', "schedule"],
    ['import { keys } from "@alcove/session/star";', "keys"],
    ['import * as kex from "@alcove/session/kex";', "computeKexKeys"],
    ['import type * as kex from "@alcove/session/kex";', "computeKexKeys"],
    ['export * from "@alcove/session/star";', "keys"],
    ['const { LABEL: l } = await import("@alcove/session/kex");', "LABEL"],
    [
      'const { runKex, ...rest } = await import("@alcove/session/kex");',
      "LABEL",
    ],
    ['const l = (await import("@alcove/session/kex")).LABEL;', "LABEL"],
    ['const kex = import("@alcove/session/kex");', "LABEL"],
    ['let s: import("@alcove/session/kex").Schedule;', "Schedule"],
  ])("may not write %s", (text, name) => {
    const { ok, message } = fromCli(`\n${text}\n`);
    expect(ok).toBe(false);
    expect(message).toContain(`apps/cli/src/index.ts:2: ${name} of @alcove`);
  });
});

describe("a library's test material", () => {
  const SAMPLE = 'import { sample } from "@alcove/exchange/testing/samples";\n';

  it("is refused in every workspace that ships, the library included", () => {
    for (const [path, text] of [
      ["apps/web/src/a.tsx", SAMPLE],
      ["packages/relay/src/a.ts", SAMPLE],
      [
        "packages/relay/src/a.ts",
        "const s = import(`@alcove/exchange/testing/samples`);\n",
      ],
      [
        "packages/exchange/src/a.ts",
        'import { sample } from "./testing/samples.ts";\n',
      ],
      [
        "packages/exchange/src/psi/a.ts",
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
        "packages/exchange/test/a.test.ts": SAMPLE,
        "packages/exchange/src/testing/more.ts":
          'export * from "./samples.ts";\n',
      }),
    ).toMatchObject({ ok: true });
  });
});

it("admits a library's own use of its tagged names", () => {
  expect(
    check({
      "packages/session/src/auth.ts":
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
        "packages/exchange/src",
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
        "apps/cli/src/a.ts": 'export { LABEL } from "@alcove/session/kex";\n',
      }),
    );
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("LABEL of @alcove/session/kex");
    expect(run("--root").status).toBe(2);
  });
});
