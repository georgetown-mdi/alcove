// No library package imports a PSI engine: each caller of loadPsiBackend supplies its own
// loaders, so a browser bundle of one reaches neither the node WASM
// entry nor the native addon through it. Each source file is read as it runs,
// with its types stripped: an `import type` is gone, an `import { type A }` is
// still a load.

import { stripTypeScriptTypes } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

import { expect, test } from "vitest";
import ts from "typescript";

import { librarySourceDirs } from "../../../scripts/lib/libraryPackages.mjs";

const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));

const importsWhenRun = (source: string) =>
  ts
    .preProcessFile(stripTypeScriptTypes(source), true, true)
    .importedFiles.map(({ fileName }) => fileName);

const specifiersByFile = new Map(
  librarySourceDirs()
    .flatMap((dir) =>
      readdirSync(join(repositoryRoot, dir), {
        recursive: true,
        encoding: "utf8",
      }).map((name) => join(dir, name)),
    )
    .filter((name) => name.endsWith(".ts"))
    .map((name) => [
      name,
      importsWhenRun(readFileSync(join(repositoryRoot, name), "utf8")),
    ]),
);

test("the scan reads what a source file loads, and no type import", () => {
  expect([...specifiersByFile.values()].flat()).toContain("zod");
  expect(
    importsWhenRun(
      [
        `import type { A } from "a";`,
        `import { type B } from "b";`,
        `export * from "c";`,
        `const d = await import("d");`,
        `const e = require("e");`,
      ].join("\n"),
    ),
  ).toEqual(["b", "c", "d", "e"]);
});

test("no source file imports a PSI engine or a native addon", () => {
  const engineImports = [...specifiersByFile].flatMap(([file, specifiers]) =>
    specifiers
      .filter(
        (specifier) =>
          specifier.startsWith("@openmined/psi.js") ||
          specifier.endsWith(".node"),
      )
      .map((specifier) => `${file}: ${specifier}`),
  );
  expect(engineImports).toEqual([]);
});
