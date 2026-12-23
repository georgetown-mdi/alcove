import { dirname, join, relative, resolve, sep } from "node:path";

import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";

import { builtinModules } from "node:module";

import { tmpdir } from "node:os";

import { fileURLToPath } from "node:url";

import ts from "typescript";

import { afterAll, describe, expect, test } from "vitest";

/**
 * packages/console-job-api holds the job API's contract and
 * packages/printed-run-commands the command lines both sides show, and the
 * console server and the browser client both import them, so nothing any of
 * their modules reaches may be server-only. The walk refuses a Node builtin
 * (`node:`-prefixed or not), the environment-schema loader (`env-schema`, and
 * the `dotenv` behind it) and any module of apps/console.
 *
 * It parses each module's syntax tree for specifiers, and resolves the app's own
 * path aliases (apps/web/tsconfig.json) and relative paths with the TypeScript
 * resolver, and follows an import of either package into its source. Any other
 * bare package specifier is left alone: a dependency's own graph is not
 * asserted.
 *
 * Run it with `npx vitest run apps/web/test/unit/consoleJobApiBrowserSafe.test.ts`.
 */

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, "../..");

/**
 * `configPath`'s resolved compiler options -- `extends`, `baseUrl` and `paths`
 * merged the way `tsc` merges them -- read through the TypeScript API rather
 * than a hand re-parse of the JSON, so a specifier resolves under the options
 * the project actually compiles with. apps/web/tsconfig.json extends
 * tsconfig.base.json, which a plain read of its own `compilerOptions` misses.
 */
function resolvedCompilerOptions(configPath: string): ts.CompilerOptions {
  const read = ts.readConfigFile(configPath, (path) =>
    readFileSync(path, "utf8"),
  );
  if (read.error !== undefined) {
    throw new Error(
      `${configPath} is unreadable: ${ts.flattenDiagnosticMessageText(read.error.messageText, " ")}`,
    );
  }
  const options = ts.parseJsonConfigFileContent(
    read.config,
    ts.sys,
    dirname(configPath),
  ).options;
  if (Object.keys(options.paths ?? {}).length === 0) {
    throw new Error(
      `${configPath} declares no compilerOptions.paths, so this walk resolves nothing through an alias and every claim it makes covers less than it names`,
    );
  }
  return options;
}

const WEB_COMPILER_OPTIONS = resolvedCompilerOptions(
  join(webRoot, "tsconfig.json"),
);

/** The alias patterns apps/web/tsconfig.json declares, as the compiler holds
 * them. */
const ALIAS_PATTERNS = Object.keys(WEB_COMPILER_OPTIONS.paths ?? {});

/** What a walk resolves under: `src` is where it numbers its files from, and
 * `options` are the app's own compiler options re-rooted at the tree, so a
 * `paths` target lands inside it. */
type Tree = { readonly src: string; readonly options: ts.CompilerOptions };

/** The tree rooted at `base`, the directory a `paths` target is relative to. */
function treeAt(base: string): Tree {
  return {
    src: join(base, "src"),
    options: { ...WEB_COMPILER_OPTIONS, pathsBasePath: base },
  };
}

const appTree = treeAt(webRoot);

const NODE_BUILTINS = new Set(builtinModules);

/** The source directories of the packages the walk covers. */
const CONTRACT_SOURCES = ["console-job-api", "printed-run-commands"].map(
  (name) => resolve(webRoot, "../../packages", name, "src"),
);

/** Module `file` of package `name`, relative to the app's src as the walk names
 * every file. */
function contractFile(name: string, file: string): string {
  return relative(
    appTree.src,
    resolve(webRoot, "../../packages", name, "src", file),
  );
}

/** The packages that read the server's environment: the schema loader the
 * server configuration uses, and the dotenv reader it loads files through. */
const ENVIRONMENT_PACKAGES = ["env-schema", "dotenv"];

/** Whether bare specifier `specifier` loads one of ENVIRONMENT_PACKAGES or a
 * subpath of one. */
function isEnvironmentPackage(specifier: string): boolean {
  return ENVIRONMENT_PACKAGES.some(
    (name) => specifier === name || specifier.startsWith(`${name}/`),
  );
}

/** Where the console server's modules are, relative to the app's src as the
 * walk names every file. */
const CONSOLE_SOURCE = relative(
  appTree.src,
  resolve(webRoot, "../console/src"),
);

/** Whether `file`, relative to src, is a module of the console server. */
function isConsoleServerModule(file: string): boolean {
  return file.startsWith(CONSOLE_SOURCE + sep);
}

/** Every TypeScript source of the two packages, relative to the app's src. */
function contractFiles(): Array<string> {
  return CONTRACT_SOURCES.flatMap((directory) =>
    readdirSync(directory, { recursive: true, encoding: "utf8" })
      .filter((entry) => /\.tsx?$/.test(entry))
      .map((entry) => relative(appTree.src, join(directory, entry))),
  ).sort();
}

/** Whether `path` is a source of one of the two packages, which the resolver
 * reports as an external library. */
function isContractSource(path: string): boolean {
  return CONTRACT_SOURCES.some((directory) => path.startsWith(directory + sep));
}

/** Whether `specifier` names a Node builtin, in either spelling: `node:fs` and
 * `fs` load the same module, and neither loads in a browser. */
function isNodeBuiltin(specifier: string): boolean {
  if (specifier.startsWith("node:")) return true;
  return NODE_BUILTINS.has(specifier.split("/")[0]);
}

/** What a specifier names: a file of the app or of the two packages, a bare
 * package left alone, or a path under the app that resolves to nothing. */
type Resolution =
  | { readonly kind: "source"; readonly file: string }
  | { readonly kind: "bare" }
  | { readonly kind: "unresolved" };

/** What `specifier`, written in `fromFile`, names under `tree`. */
function resolveSource(
  tree: Tree,
  fromFile: string,
  specifier: string,
): Resolution {
  if (isNodeBuiltin(specifier)) return { kind: "bare" };
  const { resolvedModule } = ts.resolveModuleName(
    specifier,
    join(tree.src, fromFile),
    tree.options,
    ts.sys,
  );
  if (resolvedModule === undefined) return { kind: "unresolved" };
  if (
    resolvedModule.isExternalLibraryImport === true &&
    !isContractSource(resolvedModule.resolvedFileName)
  )
    return { kind: "bare" };
  return {
    kind: "source",
    file: relative(tree.src, resolvedModule.resolvedFileName),
  };
}

/**
 * Every module specifier `file` names, in any form that loads a module at
 * runtime: a static import (default, named, namespace, type-only, or
 * side-effect), a re-export, and a dynamic `import()` given a string literal.
 * A dynamic import of a computed specifier names no module this walk can
 * follow and is not collected.
 */
function specifiersOf(tree: Tree, file: string): Array<string> {
  const source = readFileSync(join(tree.src, file), "utf8");
  const parsed = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.ESNext,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const specifiers: Array<string> = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      const first = node.arguments.at(0);
      if (first !== undefined && ts.isStringLiteral(first)) {
        specifiers.push(first.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return specifiers;
}

/** The transitive closure of `entry` under `tree`, the bare specifiers reached
 * along the way, and every path under `tree` that resolved to no file. */
function importGraph(
  tree: Tree,
  entry: string,
): {
  files: Array<string>;
  bare: Array<string>;
  unresolved: Array<string>;
} {
  const files = new Set<string>();
  const bare = new Set<string>();
  const unresolved = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (files.has(file)) continue;
    files.add(file);
    for (const specifier of specifiersOf(tree, file)) {
      const resolution = resolveSource(tree, file, specifier);
      if (resolution.kind === "source") queue.push(resolution.file);
      else if (resolution.kind === "bare") bare.add(specifier);
      else unresolved.add(`${file} -> ${specifier}`);
    }
  }
  return {
    files: [...files].sort(),
    bare: [...bare].sort(),
    unresolved: [...unresolved].sort(),
  };
}

const fixtureRoots: Array<string> = [];

/** Walks `entry` over a throwaway tree written from `files` (path -> source),
 * so a form the walk must follow is exercised without planting it in src. The
 * fixture mirrors the app's shape -- sources under `src/`, aliases resolved
 * against the tree root -- so a case can be written through a tsconfig alias and
 * land inside the fixture rather than in apps/web/src. */
function walkFixture(
  files: Record<string, string>,
  entry: string,
): ReturnType<typeof importGraph> {
  const base = mkdtempSync(join(tmpdir(), "alcove-browser-safe-"));
  fixtureRoots.push(base);
  const tree = treeAt(base);
  for (const [path, source] of Object.entries(files)) {
    const full = join(tree.src, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, source, "utf8");
  }
  return importGraph(tree, entry);
}

afterAll(() => {
  for (const root of fixtureRoots)
    rmSync(root, { recursive: true, force: true });
});

describe("the job API contract stays loadable in the browser", () => {
  const files = contractFiles();

  test("the packages hold the contract modules the walk is meant to cover", () => {
    expect(files).toEqual(
      expect.arrayContaining([
        contractFile("console-job-api", "disclosedConfiguration.ts"),
        contractFile("printed-run-commands", "handoffBindPaths.ts"),
        contractFile("console-job-api", "intentSchemas.ts"),
        contractFile("console-job-api", "jobCreateRefusal.ts"),
        contractFile("console-job-api", "jobFolderContents.ts"),
        contractFile("console-job-api", "jobHandoff.ts"),
        contractFile("console-job-api", "mountBrowsePurpose.ts"),
        contractFile("console-job-api", "recordUnavailableReason.ts"),
        contractFile("console-job-api", "relayCheckResponses.ts"),
        contractFile("console-job-api", "relayEvent.ts"),
        contractFile("console-job-api", "runArtifactNames.ts"),
        contractFile("console-job-api", "sftpConnection.ts"),
        contractFile("console-job-api", "workInputName.ts"),
        contractFile("console-job-api", "workInputResponses.ts"),
      ]),
    );
  });

  test.each(files)("nothing %s reaches is server-only", (file) => {
    const { files: reached, bare, unresolved } = importGraph(appTree, file);
    expect(
      unresolved,
      "a specifier under src resolved to no file, so its subtree went unwalked and this claim covers less than it names",
    ).toEqual([]);
    expect(
      bare.filter(isNodeBuiltin),
      `reached from ${reached.join(", ")}`,
    ).toEqual([]);
    expect(
      bare.filter(isEnvironmentPackage),
      `reached from ${reached.join(", ")}`,
    ).toEqual([]);
    expect(reached.filter(isConsoleServerModule)).toEqual([]);
  });

  test("the walk follows one package into the other", () => {
    const { files: reached } = importGraph(
      appTree,
      contractFile("console-job-api", "jobHandoff.ts"),
    );
    expect(reached).toContain(
      contractFile("printed-run-commands", "handoffBindPaths.ts"),
    );
    expect(reached).toContain(
      contractFile("printed-run-commands", "connectionPathFields.ts"),
    );
    expect(reached.length).toBeGreaterThan(2);
  });

  test("it reports a Node builtin where one is reachable, so the walk discriminates", () => {
    const { bare } = importGraph(
      appTree,
      join(CONSOLE_SOURCE, "jobs", "intentArgv.ts"),
    );
    expect(bare).toContain("node:url");
  });

  test("it reports the environment-schema loader where it is reachable", () => {
    const { bare } = importGraph(
      appTree,
      contractFile("page-serving", "serverConfig.ts"),
    );
    expect(bare.filter(isEnvironmentPackage)).toContain("env-schema");
  });

  test("it reports a module of the console server where one is reachable", () => {
    const { files: reached } = importGraph(
      appTree,
      join(CONSOLE_SOURCE, "jobs", "jobFolder.ts"),
    );
    expect(reached.filter(isConsoleServerModule)).toContain(
      join(CONSOLE_SOURCE, "jobs", "workdir.ts"),
    );
  });
});

describe("the walk resolves every alias apps/web/tsconfig.json declares", () => {
  test("it reads them from the config, catch-all included", () => {
    expect(
      ALIAS_PATTERNS,
      "the tsconfig `@*` -> ./src/* catch-all is not among the aliases read, so a specifier written through it counts as a bare package and its subtree goes unwalked",
    ).toContain("@*");
    expect(ALIAS_PATTERNS).toEqual(
      expect.arrayContaining(["@components/*", "@utils/*"]),
    );
  });

  test("the catch-all names an app source, not a bare package", () => {
    const { bare, files } = walkFixture(
      {
        "entry.ts": 'import "@/leaf";\n',
        "leaf.ts": 'import "node:fs";\n',
      },
      "entry.ts",
    );
    expect(
      bare,
      "a `@/`-routed specifier was counted a bare package, so its subtree went unwalked",
    ).not.toContain("@/leaf");
    expect(files).toContain("leaf.ts");
    expect(bare).toContain("node:fs");
  });

  test("an alias with no path separator resolves too", () => {
    const { bare, files } = walkFixture(
      {
        "entry.ts": 'import "@theme";\n',
        "theme.ts": 'import "node:fs";\n',
      },
      "entry.ts",
    );
    expect(files).toContain("theme.ts");
    expect(bare).toContain("node:fs");
  });

  test("a specific alias wins over the catch-all", () => {
    const { files } = walkFixture(
      {
        "entry.ts": 'import "@utils/leaf";\n',
        "utils/leaf.ts": "export const a = 1;\n",
      },
      "entry.ts",
    );
    expect(files).toContain(join("utils", "leaf.ts"));
  });

  test("an aliased path that resolves to nothing is named, not counted bare", () => {
    const { bare, unresolved } = walkFixture(
      { "entry.ts": 'import "@/missing";\n' },
      "entry.ts",
    );
    expect(unresolved).toEqual(["entry.ts -> @/missing"]);
    expect(
      bare,
      "an unresolved aliased path was counted as a bare package, which silently drops its subtree",
    ).toEqual([]);
  });

  test("a real package the catch-all also matches stays bare", () => {
    const { bare, unresolved } = importGraph(
      appTree,
      contractFile("console-job-api", "intentSchemas.ts"),
    );
    expect(unresolved).toEqual([]);
    expect(
      bare,
      "@alcove/core/file matches the `@*` catch-all and resolves to no app source, so the walk must fall back to node resolution and leave it alone",
    ).toContain("@alcove/core/file");
  });
});

describe("the walk counts a Node builtin in either spelling", () => {
  test("an unprefixed builtin is a builtin", () => {
    const { bare } = walkFixture(
      {
        "entry.ts": 'import "./leaf";\n',
        "leaf.ts": 'import "fs";\n',
      },
      "entry.ts",
    );
    expect(bare).toContain("fs");
    expect(
      bare.filter(isNodeBuiltin),
      "an unprefixed `fs` import passed as an ordinary package, and it is as unloadable in a browser as `node:fs`",
    ).toContain("fs");
  });

  test("a builtin's subpath counts too", () => {
    expect(isNodeBuiltin("fs/promises")).toBe(true);
    expect(isNodeBuiltin("node:fs/promises")).toBe(true);
  });

  test("an ordinary package does not", () => {
    expect(isNodeBuiltin("zod")).toBe(false);
    expect(isNodeBuiltin("@alcove/core/file")).toBe(false);
  });
});

describe("the walk follows every import form a module can load through", () => {
  test("a side-effect import, which names no binding", () => {
    const { bare } = walkFixture(
      {
        "entry.ts": 'import "./leaf";\n',
        "leaf.ts": 'import "node:fs";\n',
      },
      "entry.ts",
    );
    expect(bare).toContain("node:fs");
  });

  test("a dynamic import given a string literal", () => {
    const { bare } = walkFixture(
      {
        "entry.ts":
          "export const load = async (): Promise<unknown> =>\n" +
          '  await import("./leaf");\n',
        "leaf.ts": 'import "node:fs";\n',
      },
      "entry.ts",
    );
    expect(bare).toContain("node:fs");
  });

  test("a re-export, in both of its spellings", () => {
    const { bare } = walkFixture(
      {
        "entry.ts": 'export { a } from "./named";\nexport * from "./all";\n',
        "named.ts": 'import "node:fs";\nexport const a = 1;\n',
        "all.ts": 'import "node:net";\nexport const b = 2;\n',
      },
      "entry.ts",
    );
    expect(bare).toEqual(expect.arrayContaining(["node:fs", "node:net"]));
  });

  test("each static import form that does name a binding", () => {
    const { bare } = walkFixture(
      {
        "entry.ts":
          'import fallback from "./default";\n' +
          'import { named } from "./named";\n' +
          'import * as everything from "./namespace";\n' +
          'import type { Shape } from "./typeOnly";\n' +
          "export const used = [fallback, named, everything] as Array<unknown>;\n" +
          "export type Used = Shape;\n",
        "default.ts": 'import "node:fs";\nexport default 1;\n',
        "named.ts": 'import "node:net";\nexport const named = 2;\n',
        "namespace.ts": 'import "node:os";\nexport const c = 3;\n',
        "typeOnly.ts":
          'import "node:tls";\nexport type Shape = { a: number };\n',
      },
      "entry.ts",
    );
    expect(bare).toEqual(
      expect.arrayContaining(["node:fs", "node:net", "node:os", "node:tls"]),
    );
  });

  test("a directory specifier, through its index file", () => {
    const { bare, files } = walkFixture(
      {
        "entry.ts": 'import { a } from "./nested";\nexport const b = a;\n',
        "nested/index.ts": 'import "node:fs";\nexport const a = 1;\n',
      },
      "entry.ts",
    );
    expect(files).toContain(join("nested", "index.ts"));
    expect(bare).toContain("node:fs");
  });

  test("and it names a relative specifier that resolves to nothing", () => {
    const { bare, unresolved } = walkFixture(
      { "entry.ts": 'import "./missing";\n' },
      "entry.ts",
    );
    expect(unresolved).toEqual(["entry.ts -> ./missing"]);
    expect(
      bare,
      "an unresolved path under the app was counted as a bare package, which silently drops its subtree",
    ).toEqual([]);
  });
});
