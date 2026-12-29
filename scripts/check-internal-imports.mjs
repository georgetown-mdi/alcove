#!/usr/bin/env node
// Internal import check.
//
// Another workspace imports a library package's modules directly
// (`@alcove/core/<module>`), so a module it may import can also export names
// only its own package or a test should use. `@internal` in the name's JSDoc
// marks one, and this check refuses shipped source of any other workspace that
// imports it. It also refuses shipped source that imports a library's
// `src/testing/`, the library's own included. A module under `src/internal/` needs no
// check here: the package's `exports` map refuses it.
//
// It reads syntax alone, with the TypeScript parser. A name is followed through
// the library's re-exports to its declaration. An import that takes a module
// whole (a namespace, `export *`, or an `import()` whose result is neither
// destructured nor read for one property where it is awaited) is refused when the
// module exports any tagged name, since which one it reads is not looked up.
//
// WHAT IT DOES NOT COVER:
//
//   - An export with no tag that only its own package's modules use. Nothing
//     looks for one, so only review stops another package importing it.
//   - A tagged member of an exported class, interface or object.
//   - An untagged name whose type or value holds a tagged one.
//   - Tests, scripts, build configs and packages/testkit, which may import
//     either.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import { LIBRARY_LISTING, filesIn } from "./lib/checkInputs.mjs";
import {
  libraryPackageDirs,
  libraryPackageNames,
} from "./lib/libraryPackages.mjs";
import {
  descendants,
  parseSource,
  sourceModules,
} from "./lib/typeScriptSources.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Workspaces that are test material whole. */
const TEST_WORKSPACES = ["packages/testkit"];

/** The `src` tree of every workspace that ships, relative to `root`. */
export function shippedTrees(root = repositoryRoot) {
  return ["apps", "packages"]
    .flatMap((parent) =>
      readdirSync(resolve(root, parent)).map((name) => `${parent}/${name}`),
    )
    .filter((dir) => !TEST_WORKSPACES.includes(dir))
    .map((dir) => `${dir}/src`)
    .filter((dir) => existsSync(resolve(root, dir)))
    .sort();
}

/** What this check reads, for `npm run check:changed`. */
export const internalImportsInputs = () => ({
  inputs: [...LIBRARY_LISTING.inputs, ...filesIn(shippedTrees())],
  addedOrDeletedInputs: [...LIBRARY_LISTING.addedOrDeletedInputs, "apps/**"],
});

/** What the modules of the libraries under `root` export, read as asked for. */
class Libraries {
  constructor(root) {
    this.root = root;
    this.dirs = libraryPackageDirs(root);
    const names = libraryPackageNames(root);
    this.byName = new Map(this.dirs.map((dir, i) => [names[i], dir]));
    this.modules = new Map();
  }

  /** The library `file` is in, if any. */
  dirOf(file) {
    return this.dirs.find((dir) => file.startsWith(`${dir}/`));
  }

  /** The library source file `specifier` names in `from`, if any. */
  sourceOf(from, specifier) {
    if (specifier.startsWith(".")) {
      const file = posix.join(posix.dirname(from), specifier);
      return this.dirOf(file) ? file : undefined;
    }
    const [, name, subpath] = /^(@[^/]+\/[^/]+)\/(.+)$/.exec(specifier) ?? [];
    const dir = this.byName.get(name);
    return dir && `${dir}/src/${subpath}.ts`;
  }

  /**
   * The exports of `file`: a name to whether its declaration is tagged, or to
   * the file and name it is re-exported from; and the files of `export *`.
   */
  module(file) {
    if (!this.modules.has(file)) this.modules.set(file, this.read(file));
    return this.modules.get(file);
  }

  read(file) {
    const names = new Map();
    const stars = [];
    const path = resolve(this.root, file);
    if (!existsSync(path)) return { names, stars };
    const source = parseSource(file, readFileSync(path, "utf8"));
    const locals = new Map();
    for (const statement of source.statements) {
      if (ts.isImportDeclaration(statement)) {
        const bindings = statement.importClause?.namedBindings;
        if (!bindings || !ts.isNamedImports(bindings)) continue;
        const from = this.sourceOf(file, statement.moduleSpecifier.text);
        for (const element of bindings.elements)
          locals.set(element.name.text, {
            from,
            name: (element.propertyName ?? element.name).text,
          });
        continue;
      }
      const exported = statement.modifiers?.some(
        ({ kind }) => kind === ts.SyntaxKind.ExportKeyword,
      );
      for (const { name, tagged } of declared(statement)) {
        // An overload's tag stands for the name.
        const entry = { tagged: tagged || locals.get(name)?.tagged === true };
        locals.set(name, entry);
        if (exported) names.set(name, entry);
      }
    }
    for (const statement of source.statements) {
      if (!ts.isExportDeclaration(statement)) continue;
      const { exportClause, moduleSpecifier } = statement;
      const from = moduleSpecifier && this.sourceOf(file, moduleSpecifier.text);
      if (!exportClause) stars.push(from);
      else if (ts.isNamespaceExport(exportClause))
        names.set(exportClause.name.text, { whole: from });
      else
        for (const element of exportClause.elements) {
          const name = (element.propertyName ?? element.name).text;
          names.set(
            element.name.text,
            moduleSpecifier ? { from, name } : (locals.get(name) ?? {}),
          );
        }
    }
    return { names, stars: stars.filter(Boolean) };
  }

  /** Whether `name`, exported by `file`, is declared `@internal`. */
  isTagged(file, name, seen = new Set()) {
    const key = `${file} ${name}`;
    if (file === undefined || seen.has(key)) return false;
    seen.add(key);
    const { names, stars } = this.module(file);
    const entry = names.get(name);
    if (!entry) return stars.some((star) => this.isTagged(star, name, seen));
    if (entry.whole) return this.taggedNames(entry.whole).length > 0;
    return entry.from
      ? this.isTagged(entry.from, entry.name, seen)
      : entry.tagged === true;
  }

  /** The tagged names `file` exports. */
  taggedNames(file, seen = new Set()) {
    if (seen.has(file)) return [];
    seen.add(file);
    const { names, stars } = this.module(file);
    return [
      ...[...names.keys()].filter((name) => this.isTagged(file, name)),
      ...stars.flatMap((star) => this.taggedNames(star, seen)),
    ];
  }
}

/** The names `statement` declares, each with whether its JSDoc is `@internal`. */
function declared(statement) {
  const nodes = ts.isVariableStatement(statement)
    ? statement.declarationList.declarations.flatMap((declaration) =>
        ts.isIdentifier(declaration.name)
          ? [declaration]
          : declaration.name.elements.filter(ts.isBindingElement),
      )
    : statement.name && ts.isIdentifier(statement.name)
      ? [statement]
      : [];
  const tagged = ts
    .getJSDocTags(statement)
    .concat(
      ts.isVariableStatement(statement)
        ? ts.getJSDocTags(statement.declarationList.declarations[0])
        : [],
    )
    .some(({ tagName }) => tagName.text === "internal");
  return nodes.flatMap((node) =>
    ts.isIdentifier(node.name) ? [{ name: node.name.text, tagged }] : [],
  );
}

/** The names an awaited `import()` is read for, or undefined for the whole. */
function namesAwaited(call) {
  if (!ts.isAwaitExpression(call.parent)) return undefined;
  let holder = call.parent.parent;
  while (ts.isParenthesizedExpression(holder)) holder = holder.parent;
  if (ts.isPropertyAccessExpression(holder)) return [holder.name.text];
  if (!ts.isVariableDeclaration(holder)) return undefined;
  const { name } = holder;
  if (
    !ts.isObjectBindingPattern(name) ||
    name.elements.some((element) => element.dotDotDotToken)
  )
    return undefined;
  return name.elements.map(
    (element) => (element.propertyName ?? element.name).text,
  );
}

/**
 * Every import in `source`: its specifier, the names it takes (undefined for
 * the whole module, empty for its side effects), and its node.
 */
export function importsIn(source) {
  const found = [];
  const add = (literal, names, node) => {
    if (literal && ts.isStringLiteralLike(literal))
      found.push({ specifier: literal.text, names, node });
  };
  const nameOf = (element) => (element.propertyName ?? element.name).text;
  for (const node of descendants(source)) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const names =
        bindings && ts.isNamespaceImport(bindings)
          ? undefined
          : [
              ...(clause?.name ? ["default"] : []),
              ...(bindings?.elements.map(nameOf) ?? []),
            ];
      add(node.moduleSpecifier, names, node);
    } else if (ts.isExportDeclaration(node)) {
      const clause = node.exportClause;
      add(
        node.moduleSpecifier,
        clause && ts.isNamedExports(clause)
          ? clause.elements.map(nameOf)
          : undefined,
        node,
      );
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      add(node.arguments[0], namesAwaited(node), node);
    } else if (ts.isImportTypeNode(node)) {
      let [name] = node.qualifier ? [node.qualifier] : [];
      while (name && ts.isQualifiedName(name)) name = name.left;
      add(node.argument.literal, name && [name.text], node);
    }
  }
  return found;
}

/** Every refused import of the shipped source under `root`. */
export function refusedImports(root = repositoryRoot) {
  const libraries = new Libraries(root);
  const found = [];
  for (const tree of shippedTrees(root))
    for (const path of sourceModules(resolve(root, tree))) {
      const file = posix.relative(root, path);
      const own = libraries.dirOf(file);
      if (own && file.startsWith(`${own}/src/testing/`)) continue;
      const text = readFileSync(path, "utf8");
      if (!/["'`](?:@|\.)[^"'`\n]*["'`]/.test(text)) continue;
      const source = parseSource(file, text);
      for (const { specifier, names, node } of importsIn(source)) {
        const target = libraries.sourceOf(file, specifier);
        if (target === undefined) continue;
        const dir = libraries.dirOf(target);
        const report = (what) =>
          found.push({
            file,
            line:
              source.getLineAndCharacterOfPosition(node.getStart(source)).line +
              1,
            what,
          });
        if (target.startsWith(`${dir}/src/testing/`))
          report(`test material (${specifier})`);
        else if (dir !== own)
          for (const name of names ?? libraries.taggedNames(target))
            if (libraries.isTagged(target, name))
              report(
                `${name} of ${specifier}${names ? "" : ", which it takes whole"}`,
              );
      }
    }
  return found;
}

/** Checks the tree at `root` and reports `{ok, message}`. */
export function checkInternalImports({ root = repositoryRoot } = {}) {
  const found = refusedImports(root);
  if (found.length === 0)
    return {
      ok: true,
      message:
        "no shipped source imports another package's @internal name or a library's test material.",
    };
  return {
    ok: false,
    message: [
      "shipped source imports what its package keeps for itself and for tests:",
      ...found.map(({ file, line, what }) => `  ${file}:${line}: ${what}`),
      "Use a name the package means others to use. If this one should be, take " +
        "@internal off its declaration, or move it out of src/testing/.",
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
      "usage: node scripts/check-internal-imports.mjs [--root <tree>]",
    );
    process.exit(2);
  }
  const { ok, message } = checkInternalImports(
    rootFlag === -1 ? {} : { root: resolve(args[rootFlag + 1]) },
  );
  (ok ? console.log : console.error)(
    `internal import check ${ok ? "passed" : "failed"}: ${message}`,
  );
  if (!ok) process.exit(1);
}
