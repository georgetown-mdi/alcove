#!/usr/bin/env node
// Shared CLI file test check.
//
// A file under apps/cli/src that two or more files under apps/cli/src/commands/
// import has rules each of them relies on, so some unit test under
// apps/cli/test/unit must import it. This check fails and names each such file
// that no test there imports. One command can have several files there, so a
// file they share is held to this too.
//
// It reads imports with the TypeScript parser, and TypeScript places each at its
// file, so a relative path and a package name count alike. On both sides:
//
//   - a static import, a re-export (`export ... from`), and an `import()` of a
//     literal path count;
//   - an import or re-export that is type-only does not, whether `type` stands
//     on the statement or on every name in it, nor does `typeof import()`;
//   - only the file an import names counts, not the files that one imports or
//     re-exports from.
//
// WHAT IT DOES NOT DO:
//
//   - It cannot tell whether a test that imports a file covers it. A test that
//     replaces the file with `vi.mock` and imports the replacement passes.
//   - It cannot tell that one test repeats another.
//   - It cannot tell that a name imported without `type` is only a type. In a
//     command that counts as sharing, and in a test as a test of the file.
//   - It does not count a helper under apps/cli/test/unit that is not a test
//     file, nor `vi.importActual` or `vi.mock` as an import.

import { readFileSync, realpathSync } from "node:fs";
import { dirname, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";

import { importsIn } from "./check-internal-imports.mjs";
import { LIBRARY_LISTING, filesIn, tsconfigChain } from "./lib/checkInputs.mjs";
import { compilerOptions, moduleResolver } from "./lib/moduleResolution.mjs";
import { parseSource, sourceModules } from "./lib/typeScriptSources.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const WORKSPACE = "apps/cli";
const SOURCES = `${WORKSPACE}/src`;
const COMMANDS = `${SOURCES}/commands`;
const UNIT_TESTS = `${WORKSPACE}/test/unit`;
const TEST_FILE = /\.(?:test|spec)\.tsx?$/;

/** What this check reads, for `npm run check:changed`. */
export const sharedCliTestsInputs = (root = repositoryRoot) => ({
  // Placing a library's module reads its package's manifest and looks its files up.
  inputs: [
    ...LIBRARY_LISTING.inputs,
    ...filesIn([SOURCES, UNIT_TESTS]),
    `${WORKSPACE}/package.json`,
    ...tsconfigChain(root, `${WORKSPACE}/tsconfig.json`),
  ],
  addedOrDeletedInputs: [
    ...LIBRARY_LISTING.addedOrDeletedInputs,
    `${WORKSPACE}/**`,
  ],
});

/** Whether the import `node`, one {@link importsIn} finds, is erased on compiling. */
function isTypeOnly(node) {
  if (ts.isImportTypeNode(node)) return true;
  if (ts.isCallExpression(node)) return false;
  const everyNameIsType = (names) =>
    names.elements.length > 0 &&
    names.elements.every((element) => element.isTypeOnly);
  if (ts.isExportDeclaration(node))
    return (
      node.isTypeOnly ||
      (node.exportClause !== undefined &&
        ts.isNamedExports(node.exportClause) &&
        everyNameIsType(node.exportClause))
    );
  const clause = node.importClause;
  if (clause === undefined) return false;
  if (clause.isTypeOnly) return true;
  return (
    clause.name === undefined &&
    clause.namedBindings !== undefined &&
    ts.isNamedImports(clause.namedBindings) &&
    everyNameIsType(clause.namedBindings)
  );
}

/**
 * The files under apps/cli/src that two or more command files import, each with
 * those `commands` and whether a unit test imports it (`tested`).
 */
export function sharedCliFiles(root = repositoryRoot) {
  const base = realpathSync(root);
  const place = moduleResolver(base, compilerOptions(base, WORKSPACE));
  const importedBy = (tree, isRead = () => true) => {
    const importers = new Map();
    for (const path of sourceModules(resolve(base, tree))) {
      if (!isRead(path)) continue;
      const file = posix.relative(base, path);
      const source = parseSource(file, readFileSync(path, "utf8"));
      const loaded = importsIn(source).filter(({ node }) => !isTypeOnly(node));
      for (const specifier of new Set(loaded.map((each) => each.specifier))) {
        // A relative path out of the sources names none of them, and looking it
        // up would read files this check does not declare.
        if (
          specifier.startsWith(".") &&
          !posix.join(posix.dirname(file), specifier).startsWith(`${SOURCES}/`)
        )
          continue;
        const target = place(specifier, file);
        if (!target?.startsWith(`${SOURCES}/`)) continue;
        if (!importers.has(target)) importers.set(target, new Set());
        importers.get(target).add(file);
      }
    }
    return importers;
  };
  const tested = importedBy(UNIT_TESTS, (path) => TEST_FILE.test(path));
  return [...importedBy(COMMANDS)]
    .filter(([, commands]) => commands.size > 1)
    .map(([file, commands]) => ({
      file,
      commands: [...commands].sort(),
      tested: tested.has(file),
    }))
    .sort((a, b) => (a.file < b.file ? -1 : 1));
}

/** Checks the tree at `root` and reports `{ok, message}`. */
export function checkSharedCliTests({ root = repositoryRoot } = {}) {
  const shared = sharedCliFiles(root);
  // An empty reading would pass whatever the tree holds.
  if (shared.length === 0)
    return {
      ok: false,
      message: `found no file two files under ${COMMANDS} import, so it read the wrong tree or no import.`,
    };
  const untested = shared.filter(({ tested }) => !tested);
  if (untested.length === 0)
    return {
      ok: true,
      message: `a unit test imports each of the ${shared.length} files two or more command files share.`,
    };
  return {
    ok: false,
    message: [
      "two or more command files share each of these files, and no unit test imports it:",
      ...untested.map(
        ({ file, commands }) => `  ${file} (${commands.length} command files)`,
      ),
      `Add a unit test under ${UNIT_TESTS} that imports the file and tests its rules.`,
    ].join("\n"),
  };
}

// CLI entry: only runs when invoked directly, so the test can import the pure
// functions without the process.exit. `--root` points the run at another tree.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const rootFlag = args.indexOf("--root");
  if (rootFlag !== -1 && args[rootFlag + 1] === undefined) {
    console.error(
      "usage: node scripts/check-shared-cli-tests.mjs [--root <tree>]",
    );
    process.exit(2);
  }
  const { ok, message } = checkSharedCliTests(
    rootFlag === -1 ? {} : { root: resolve(args[rootFlag + 1]) },
  );
  (ok ? console.log : console.error)(
    `shared CLI file test check ${ok ? "passed" : "failed"}: ${message}`,
  );
  if (!ok) process.exit(1);
}
