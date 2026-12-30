import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";
import repoConfig from "../eslint.config.mjs";
import { withoutTypeAwareLayer } from "./eslint-strip-type-aware-layer.mjs";

// Coverage of the relative-import extension rule (eslint.relative-imports.mjs),
// which the repo-root eslint.config.mjs switches on for the library packages and
// packages/cli-contract.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const eslint = new ESLint({
  cwd: repoRoot,
  overrideConfigFile: true,
  baseConfig: withoutTypeAwareLayer(repoConfig),
});

const RULE = "relative-import/file-extension";

async function hits(filePath, source) {
  const [result] = await eslint.lintText(source, {
    filePath: resolve(repoRoot, filePath),
  });
  const fatal = result.messages.filter((message) => message.fatal);
  if (fatal.length > 0) {
    throw new Error(`${filePath}: ${fatal.map((m) => m.message).join("; ")}`);
  }
  return result.messages.filter((message) => message.ruleId === RULE);
}

const FIXTURE = "packages/exchange/src/extensionFixture.ts";

const REFUSED = {
  "a static import": 'import { a } from "./a";\nexport { a };',
  "a .js name": 'import { a } from "./a.js";\nexport { a };',
  "a dotted file name": 'import { a } from "./a.probe";\nexport { a };',
  "a parent directory": 'import { a } from "..";\nexport { a };',
  "a type import": 'import type { A } from "../a";\nexport type B = A;',
  "a named re-export": 'export { a } from "./a";',
  "a blanket re-export": 'export * from "./a";',
  "a dynamic import": 'export const a = () => import("./a");',
  "an import type": 'export type A = import("./a").A;',
  "typeof an import": 'export type A = typeof import("./a");',
  "vi.mock": 'vi.mock("./a");',
  "vi.doMock": 'vi.doMock("./a", () => ({}));',
  "vi.unmock": 'vi.unmock("./a");',
  "vi.doUnmock": 'vi.doUnmock("./a");',
  "vi.importActual": 'export const a = () => vi.importActual("./a");',
  "vi.importMock": 'export const a = () => vi.importMock("./a");',
};

const TREES = [
  "packages/exchange/src",
  "packages/exchange/test",
  "packages/cli-contract/src",
  "packages/cli-contract/test",
];

const ACCEPTED = {
  "a .ts name": 'import { a } from "./a.ts";\nexport { a };',
  "a .mjs name": 'import { a } from "./a.mjs";\nexport { a };',
  "a .json name": 'import a from "./a.json";\nexport { a };',
  "a package name": 'import { z } from "zod";\nexport { z };',
  "a package subpath": 'export * from "yaml/util";',
  "a path that is not an import": 'export const a = resolve("./a", "..");',
};

describe("the relative import extension rule", () => {
  it.each(Object.entries(REFUSED))("refuses %s", async (_name, source) => {
    expect(await hits(FIXTURE, source)).toHaveLength(1);
  });

  it.each(TREES)(
    "refuses a missing and a .js extension under %s",
    async (tree) => {
      for (const source of [
        REFUSED["a static import"],
        REFUSED["a .js name"],
      ]) {
        expect(await hits(`${tree}/extensionFixture.ts`, source)).toHaveLength(
          1,
        );
      }
    },
  );

  it.each(Object.entries(ACCEPTED))("accepts %s", async (_name, source) => {
    expect(await hits(FIXTURE, source)).toEqual([]);
  });
});
