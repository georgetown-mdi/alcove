#!/usr/bin/env node
// `npm run check:changed [-- [--base <ref>] [--plan]]`: the local run
// over what a diff reaches. The diff is the merge base of <ref> (default
// origin/staging) and HEAD against the working tree, plus untracked files. In
// order it formats, lints and typechecks the
// changed files and the tsc projects owning them (with the caches in
// scripts/lib/checkCaches.mjs); runs the check:all checks the diff
// reaches; and runs the changed test files, those importing a changed file
// directly, and those the selection rules add. A test the change reaches only
// through another module is left to CI, as is another workspace's test that
// imports a changed file of core or of a package taken out of it, or a changed
// index file of cli-contract, and a workspace's `corpus` project, except the files of it the diff changes.
// It prints what it selected and what it skipped, each with its reason, runs
// past a failure, and exits 1 if anything failed, 2 on a usage error or a
// missing base. `--plan` prints the selection and runs nothing. CI runs every
// check and suite on the pull request whatever this selects; the rules, the
// measurements and what selection misses: docs/notes/repo-check-scripts.md,
// Local check selection.

import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { builtinModules } from "node:module";
import { availableParallelism } from "node:os";
import { dirname, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";

import {
  TYPECHECK_PROJECTS,
  cachePaths,
  cachedStep,
  eslintCommand,
  lintParts,
  prettierCommand,
  runStep,
  typecheckCommand,
} from "./lib/checkCaches.mjs";
import {
  DEFAULT_BASE,
  MissingBaseError,
  changedPaths,
  globPathspec,
  matchPaths,
  mergeBase,
  untrackedPaths,
} from "./lib/changedPaths.mjs";
import {
  WEB_RULE_PACKAGES,
  libraryPackageDirs,
} from "./lib/libraryPackages.mjs";
import { loadVitestConfig, projectGlobs } from "./lib/vitestConfigs.mjs";
import {
  CHECKS,
  poolSize,
  repositoryRoot,
  rootScripts,
  runAll,
  runCheck,
  summarize,
} from "./run-checks.mjs";

/**
 * Whether the `unit` project of the workspace at `dir`, whose vitest config
 * gives it the `include` and `exclude` globs `unit`, runs the test file
 * `path`; a test it does not run belongs to another project (integration,
 * interop, browser, stress) that CI runs. With no globs, as when the config
 * does not load, every test there counts as a unit test.
 */
export function inUnitProject(path, dir, unit) {
  return !unit || matchesProject(path, dir, unit);
}

/**
 * Whether the vitest project of the workspace at `dir` with the `include` and
 * `exclude` globs given runs the test file `path`.
 */
export function matchesProject(path, dir, { include, exclude }) {
  const relative = posix.relative(dir, path);
  return (
    include.some((glob) => posix.matchesGlob(relative, glob)) &&
    !exclude.some((glob) => posix.matchesGlob(relative, glob))
  );
}

/**
 * The checks that say what they read, by script, each to a call of the function
 * in its own script returning `inputs` (paths and globs; a path's relative
 * imports count too), `addedOrDeletedInputs` and `newPackageImports`. Each
 * imports its script when called: a check script may read the tree as it loads,
 * so a static import of one that throws would stop the whole run. Held to what
 * each check reads by scripts/check-inputs.test.mjs.
 */
export const CHECK_INPUTS = {
  "check:config-integrity": async (root) =>
    (await import("./check-config-integrity.mjs")).configIntegrityInputs(root),
  "check:bundle-notices": async (root) =>
    (await import("./check-bundle-notices.mjs")).bundleNoticesInputs(root),
  "check:routetree": async (root) =>
    (await import("./check-routetree-fresh.mjs")).routeTreeInputs(root),
  "check:deploy-trigger-graph": async (root) =>
    (await import("./check-deploy-trigger-graph.mjs")).deployTriggerInputs(
      root,
    ),
  "check:crypto-claims": async (root) =>
    (await import("./check-crypto-claims.mjs")).cryptoClaimsInputs(root),
  "check:vectors": async (root) =>
    (await import("./check-vectors-generators.mjs")).vectorsInputs(root),
  "check:guide-labels": async (root) =>
    (await import("./check-guide-labels.mjs")).guideLabelsInputs(root),
  "check:egress-claims": async (root) =>
    (await import("./check-egress-claims.mjs")).egressClaimsInputs(root),
  "check:run-failure-sink": async (root) =>
    (await import("./check-run-failure-sink.mjs")).runFailureSinkInputs(root),
  "check:internal-fault-throws": async (root) =>
    (
      await import("./check-internal-fault-throws.mjs")
    ).internalFaultThrowsInputs(root),
  "check:internal-imports": async (root) =>
    (await import("./check-internal-imports.mjs")).internalImportsInputs(root),
  "check:web-config-native-load": async (root) =>
    (
      await import("./check-web-config-native-load.mjs")
    ).webConfigNativeLoadInputs(root),
  "check:web-config-image-load": async (root) =>
    (
      await import("./check-web-config-image-load.mjs")
    ).webConfigImageLoadInputs(root),
  "check:alert-roles": async (root) =>
    (await import("./check-alert-roles.mjs")).alertRolesInputs(root),
  "check:webrtc-provider-options-unread": async (root) =>
    (
      await import("./check-webrtc-provider-options-unread.mjs")
    ).webrtcProviderOptionsInputs(root),
  "check:init-template-coverage": async (root) =>
    (await import("./check-init-template-coverage.mjs")).initTemplateInputs(
      root,
    ),
};

/** The check:all entries the test selection below replaces, with why. */
export const REPLACED_CHECKS = {
  "test:scripts":
    "the script projects' tests run below, selected like the workspaces'",
};

/**
 * Core and the packages taken out of it: every library but those of the web app
 * and the console server. Most app tests import a module of one, and CI runs
 * them, so a changed file of one selects no test of another workspace for
 * importing it.
 */
const CORE_PACKAGES = libraryPackageDirs().filter(
  (dir) => !WEB_RULE_PACKAGES.includes(dir),
);

/**
 * The package whose `exports` name index files among their modules: files doing
 * nothing but re-export. Nearly every CLI and console test imports one, and it
 * changes with most changes to its package, so a change to one selects no test
 * of another workspace. A change to any other exported module does.
 */
const INDEXED_PACKAGE = "packages/cli-contract";

/**
 * Whether the module `text` at `path` does nothing but re-export: every
 * top-level statement is an import, an `export ... from` or an `export { }`
 * list.
 */
export function onlyReExports(path, text) {
  return ts
    .createSourceFile(path, text, ts.ScriptTarget.Latest)
    .statements.every(
      (statement) =>
        ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement),
    );
}

/** The reason given for a check that declares no inputs. */
export const ALWAYS = "declares no inputs, so always runs";

const LOCKFILE = "package-lock.json";
// Inputs of every check: the manifest naming its command, npm's settings for
// running it, and the lockfile pinning the packages it loads.
const SHARED_INPUTS = ["package.json", ".npmrc", LOCKFILE];
const MODULE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
];
const SCRIPT_EXTENSIONS = [".mjs", ".js", ".cjs"];
// Files a vitest module graph can hold besides modules.
const GRAPH_EXTENSIONS = [...MODULE_EXTENSIONS, ".json", ".css"];
const TYPECHECKED_EXTENSIONS = [...MODULE_EXTENSIONS, ".json"];
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
const TSCONFIG = /(^|\/)tsconfig[^/]*\.json$/;
const MANIFEST = /(^|\/)package\.json$/;
const PRETTIER_INPUT =
  /(^|\/)(\.prettierrc[^/]*|prettier\.config\.[^/]+|\.prettierignore|\.gitignore|\.editorconfig)$/;
const ESLINT_CONFIG = /^eslint\.config\.[cm]?js$/;
const VITEST_CONFIG = /(^|\/)vitest\.config\.[cm]?[jt]s$/;
// A test that lists a directory and names a `src` root: it reads every
// source file, so any source change can reach it.
const DIRECTORY_LISTING = /\b(?:readdirSync|readdir|opendirSync|globSync)\s*\(/;
const SOURCE_ROOT = /(?:["'`]|\/)src\/?["'`]/;
// A type-only import or export is erased before anything loads it.
const LOADED_IMPORT =
  /(?<!\b(?:import|export)\s+type\b[^;]*)(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/g;
const IMPORT_SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s*|\brequire\s*\(\s*)["']([^"']+)["']/g;
const TOKEN = /[\w.-]+/g;
const RELATIVE_PATH = /["'`]((?:\.{1,2}\/)+[^"'`\s]+)["'`]/g;

const extension = (path) => posix.extname(path);
const hasExtension = (path, list) => list.includes(extension(path));
const slashed = (path) => path.split("\\").join("/").replace(/\/$/, "");
const under = (path, dir) => dir === "." || path.startsWith(`${dir}/`);

/**
 * Whether `specifier` names a package a bundle could inline: not relative,
 * absolute, a Node builtin, a workspace package, or a bundler-virtual id.
 */
export function isPackageSpecifier(specifier) {
  if (/^(?:\.|\/|#|~|node:|virtual:|@alcove\/)/.test(specifier)) return false;
  if (/[?!]/.test(specifier)) return false;
  return !builtinModules.includes(specifier.split("/")[0]);
}

/**
 * The package imports `diff`, a `git diff` with no context lines, adds to the
 * files `inScope` admits, each `{path, specifier}`.
 */
export function addedPackageImports(diff, inScope) {
  const found = [];
  let path = null;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      path = line.startsWith("+++ b/") ? line.slice(6) : null;
      continue;
    }
    if (path === null || !inScope(path) || !line.startsWith("+")) continue;
    for (const [, specifier] of line.slice(1).matchAll(IMPORT_SPECIFIER)) {
      if (isPackageSpecifier(specifier)) found.push({ path, specifier });
    }
  }
  return found;
}

const isTestPath = (path) =>
  TEST_FILE.test(path) || /(?:^|\/)(?:test|tests|__tests__)\//.test(path);

/** Whether `path` is workspace source a shipped bundle can inline. */
export const isShippedSource = (path) =>
  /^(?:apps|packages)\/[^/]+\//.test(path) &&
  hasExtension(path, MODULE_EXTENSIONS) &&
  !isTestPath(path);

// By text: the closures of many checks' inputs each reach all of core's source.
const specifiersOf = new Map();
const loadedSpecifiers = (text) => {
  if (!specifiersOf.has(text))
    specifiersOf.set(
      text,
      [...text.matchAll(LOADED_IMPORT)].map(([, specifier]) => specifier),
    );
  return specifiersOf.get(text);
};
const isRelative = (specifier) => /^\.{1,2}(?:\/|$)/.test(specifier);
const fromDirectoryOf = (from, specifier) =>
  posix.normalize(posix.join(posix.dirname(from), specifier));

/**
 * A function placing a workspace package's specifier at the source file its
 * `exports` map names, relative to the root `read` and `files` answer for, or at
 * nothing for any other specifier. A specifier of {@link CORE_PACKAGES} or the
 * {@link INDEXED_PACKAGE} is such an other: most of their modules reach much of
 * the package, so a check that reads one says so in its `inputs`.
 */
export function packageSources(files, read) {
  const byName = new Map(
    files
      .filter((path) => /^packages\/[^/]+\/package\.json$/.test(path))
      .filter(
        (path) =>
          ![...CORE_PACKAGES, INDEXED_PACKAGE].includes(posix.dirname(path)),
      )
      .map((path) => {
        const { name, exports: map = {} } = JSON.parse(read(path));
        return [name, { dir: posix.dirname(path), map }];
      }),
  );
  return (specifier) => {
    const [, name, subpath] =
      /^(@alcove\/[^/]+)(?:\/(.+))?$/.exec(specifier) ?? [];
    const { dir, map } = byName.get(name) ?? {};
    if (dir === undefined) return undefined;
    const target =
      map[subpath === undefined ? "." : `./${subpath}`] ??
      (subpath && map["./*"]?.replace("*", subpath));
    return typeof target === "string" ? posix.join(dir, target) : undefined;
  };
}

/** The relative specifiers `text` imports, resolved against `from`. */
export function relativeImports(from, text) {
  return loadedSpecifiers(text)
    .filter(isRelative)
    .map((specifier) => fromDirectoryOf(from, specifier));
}

/**
 * A function placing a specifier written in `from`, a path relative to `root`,
 * where TypeScript resolves it under the compiler `options`: the file's path
 * relative to `root`, or undefined. `root` holds no symlink.
 */
export function moduleResolver(root, options, host = ts.sys) {
  const base = slashed(root);
  const cache = ts.createModuleResolutionCache(base, (name) => name, options);
  return (specifier, from) => {
    const { resolvedModule } = ts.resolveModuleName(
      specifier,
      posix.join(base, from),
      options,
      host,
      cache,
    );
    return (
      resolvedModule && posix.relative(base, resolvedModule.resolvedFileName)
    );
  };
}

// A file system host that looks each path up once: the tests' imports ask for
// the same directories over and over.
function lookUpOnce() {
  const once = (look) => {
    const seen = new Map();
    return (path) => {
      if (!seen.has(path)) seen.set(path, look(path));
      return seen.get(path);
    };
  };
  return {
    ...ts.sys,
    fileExists: once(ts.sys.fileExists),
    directoryExists: once(ts.sys.directoryExists),
  };
}

// The compiler options of `dir`'s tsconfig.json, merged as tsc merges them.
function compilerOptions(root, dir) {
  const file = resolve(root, dir, "tsconfig.json");
  const { config = {} } = ts.readConfigFile(file, ts.sys.readFile);
  // Only the options are read, so no `include` glob is expanded.
  const host = { ...ts.sys, readDirectory: () => [] };
  return ts.parseJsonConfigFileContent(config, host, dirname(file)).options;
}

/**
 * The files `text`, the content of `from`, imports directly, those `exists`
 * knows: the file a relative specifier names, and otherwise the one
 * `resolveModule`, a {@link moduleResolver}, places the specifier at.
 */
export function directImports(from, text, { exists, resolveModule }) {
  const files = new Set();
  for (const written of loadedSpecifiers(text)) {
    const specifier = written.replace(/[?#].*$/, "");
    // The named file comes first: TypeScript places a `.mjs` specifier on the
    // `.d.mts` beside it.
    const named = isRelative(specifier) && fromDirectoryOf(from, specifier);
    const file =
      named && exists(named) ? named : resolveModule(specifier, from);
    if (file && exists(file)) files.add(file);
  }
  return [...files];
}

/**
 * `start` and every file it reaches through relative imports, those naming no
 * extension or a directory included, and through the specifiers `packageSource`,
 * a {@link packageSources}, places at a file.
 */
export function importClosure(
  start,
  read,
  exists,
  packageSource = () => undefined,
) {
  const seen = new Set();
  const visit = (path) => {
    if (seen.has(path) || !exists(path)) return;
    seen.add(path);
    // Matching imports over a large file of another kind, the lockfile above
    // all, takes seconds.
    if (!hasExtension(path, MODULE_EXTENSIONS)) return;
    for (const next of relativeImports(path, read(path)))
      visit(
        [
          next,
          ...MODULE_EXTENSIONS.map((ext) => `${next}${ext}`),
          ...MODULE_EXTENSIONS.map((ext) => `${next}/index${ext}`),
        ].find(exists) ?? next,
      );
    for (const specifier of loadedSpecifiers(read(path))) {
      const source = packageSource(specifier);
      if (source !== undefined) visit(source);
    }
  };
  visit(start);
  return [...seen].sort();
}

// The tokens of a text a file name can be read out of, trailing dots dropped
// so a name ending a sentence still counts.
function nameTokens(text) {
  return new Set(
    [...text.matchAll(TOKEN)].map(([token]) => token.replace(/\.+$/, "")),
  );
}

/**
 * The entries of CHECKS, each with the scripts it runs (`scriptFiles`) and what
 * it declares in CHECK_INPUTS. `read` and `exists` answer for a path relative to
 * `root`.
 */
export async function checksWithInputs(root, { read, exists, packageSource }) {
  const scripts = rootScripts(root);
  const scriptFileOf = (script) =>
    /\bnode\b.*?\s(scripts\/\S+\.mjs)/.exec(scripts[script] ?? "")?.[1];
  const checks = [];
  for (const check of CHECKS) {
    const script = scriptFileOf(check.script);
    let declared = {};
    try {
      declared = (await CHECK_INPUTS[check.script]?.(root)) ?? {};
    } catch {
      // A check whose script does not load or whose inputs cannot be computed,
      // as when a folder it lists or a config it loads is gone or broken,
      // declares none and so runs.
    }
    checks.push({
      ...check,
      ...declared,
      ...(declared.inputs && {
        inputs: [
          ...new Set(
            [...SHARED_INPUTS, ...declared.inputs].flatMap((input) => [
              input,
              ...importClosure(input, read, exists, packageSource),
            ]),
          ),
        ],
      }),
      scriptFiles: script ? importClosure(script, read, exists) : [],
    });
  }
  return checks;
}

/**
 * The facts the selection reads, derived from the repository: its files, the
 * workspaces and what each consumes, the unit, corpus and script test
 * projects, the tsc projects `npm run typecheck` runs, the
 * eslint configs and the checks with the scripts each runs.
 */
export async function repositoryFacts(root = repositoryRoot()) {
  const git = (args) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    })
      .split("\0")
      .filter((name) => name !== "");
  const deleted = new Set(git(["ls-files", "--deleted", "-z"]));
  const files = [
    ...new Set([...git(["ls-files", "-z"]), ...untrackedPaths(root)]),
  ]
    .filter((path) => !deleted.has(path))
    .sort();
  const fileSet = new Set(files);
  const cache = new Map();
  const read = (path) => {
    if (!cache.has(path)) {
      let text = "";
      try {
        text = readFileSync(resolve(root, path), "utf8");
      } catch {
        // A path the diff names that is gone has no text.
      }
      cache.set(path, text);
    }
    return cache.get(path);
  };
  const exists = (path) => fileSet.has(path);
  const scripts = rootScripts(root);
  const { workspaces } = JSON.parse(read("package.json"));

  const packages = matchPaths(
    root,
    files,
    workspaces.map((glob) => globPathspec(`${glob}/package.json`)),
  )
    .sort()
    .map((path) => {
      const json = JSON.parse(read(path));
      return {
        name: json.name,
        dir: posix.dirname(path),
        hasTests: json.scripts?.test !== undefined,
        depends: Object.keys({
          ...json.dependencies,
          ...json.devDependencies,
          ...json.peerDependencies,
        }),
      };
    });
  const configOf = (dir) =>
    ["vitest.config", "vite.config"]
      .flatMap((stem) =>
        [".ts", ".mts", ".js", ".mjs"].map((ext) => `${dir}/${stem}${ext}`),
      )
      .find(exists);

  const rootConfig = await loadVitestConfig(root, "vitest.config.mts");
  const scriptDirs = rootConfig.test.projects.filter(
    (entry) => !entry.includes("*"),
  );
  const unitWorkspaces = [];
  // The workspaces the root `npm test` runs.
  for (const { dir } of packages.filter((pkg) => pkg.hasTests)) {
    const config = configOf(dir);
    let unit;
    let corpus;
    try {
      if (config) {
        const loaded = await loadVitestConfig(root, config);
        unit = projectGlobs(loaded, "unit");
        corpus = projectGlobs(loaded, "corpus");
      }
    } catch {
      // Left without globs; the project's own run reports the load failure.
    }
    unitWorkspaces.push({ dir, config, unit, corpus });
  }

  const indexFiles = Object.values(
    JSON.parse(read(`${INDEXED_PACKAGE}/package.json`)).exports,
  )
    .map((target) => posix.join(INDEXED_PACKAGE, target))
    .filter((file) => onlyReExports(file, read(file)));

  const realRoot = realpathSync(root);
  const resolvers = new Map();
  const host = lookUpOnce();
  const resolveModule = (specifier, from, dir) => {
    if (!resolvers.has(dir))
      resolvers.set(
        dir,
        moduleResolver(realRoot, compilerOptions(realRoot, dir), host),
      );
    return resolvers.get(dir)(specifier, from);
  };

  return {
    root,
    files,
    read,
    resolveModule,
    indexFiles,
    packages,
    unitWorkspaces,
    scriptProjects: {
      dirs: scriptDirs,
      names: [...scripts["test:scripts"].matchAll(/--project (\S+)/g)].map(
        ([, name]) => name,
      ),
      config: "vitest.config.mts",
    },
    typecheck: TYPECHECK_PROJECTS,
    eslintConfigs: files
      .filter((path) => ESLINT_CONFIG.test(path))
      .flatMap((path) => importClosure(path, read, exists)),
    checks: await checksWithInputs(root, {
      read,
      exists,
      packageSource: packageSources(files, read),
    }),
  };
}

/**
 * The workspaces consuming each workspace package, directly or through
 * another, by directory.
 */
export function consumersOf(packages) {
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg.dir]));
  const direct = new Map(packages.map((pkg) => [pkg.dir, new Set()]));
  for (const pkg of packages) {
    for (const name of pkg.depends) {
      if (byName.has(name)) direct.get(byName.get(name)).add(pkg.dir);
    }
  }
  const closure = new Map();
  for (const pkg of packages) {
    const seen = new Set();
    const queue = [...direct.get(pkg.dir)];
    while (queue.length > 0) {
      const next = queue.shift();
      if (seen.has(next) || next === pkg.dir) continue;
      seen.add(next);
      queue.push(...direct.get(next));
    }
    closure.set(pkg.dir, seen);
  }
  return closure;
}

// Whether `configText` names `path` as a string relative to `configDir`.
function configNames(configText, configDir, path) {
  let relativePath = posix.relative(configDir, path);
  if (!relativePath.startsWith("..")) relativePath = `./${relativePath}`;
  const forms = [relativePath, relativePath.replace(/^\.\//, "")];
  return forms.some((form) =>
    ["'", '"', "`"].some((quote) =>
      configText.includes(`${quote}${form}${quote}`),
    ),
  );
}

// Each set of facts' imports by test, read once however many plans use them.
const importsByFacts = new WeakMap();

function importsOf(test, owner, facts, tracked) {
  if (!importsByFacts.has(facts)) importsByFacts.set(facts, new Map());
  const imports = importsByFacts.get(facts);
  if (!imports.has(test)) {
    // The script projects' tests resolve under the root tsconfig.json.
    const dir = owner === "scripts" ? "." : owner;
    imports.set(
      test,
      directImports(test, facts.read(test), {
        exists: (path) => tracked.has(path),
        resolveModule: (specifier) => facts.resolveModule(specifier, test, dir),
      }),
    );
  }
  return imports.get(test);
}

/**
 * What a change reaches, as a plan: `format`, `lint`, `typecheck`,
 * `checks` and `tests`, each with what it selected and skipped and why.
 * `change` holds the changed `paths`, the `addedOrDeleted` among them, and the
 * package imports the diff adds (`packageImports`, from
 * {@link addedPackageImports}); `facts` is {@link repositoryFacts}' shape.
 */
export function planChecks(change, facts) {
  const { paths } = change;
  const fileSet = new Set(facts.files);
  const existing = paths.filter((path) => fileSet.has(path));
  const plan = {
    paths,
    format: null,
    lint: null,
    typecheck: { run: [], skipped: [] },
    checks: { run: [], skipped: [] },
    tests: { run: [], skipped: [] },
  };
  if (paths.length === 0) return plan;

  const lockfile = paths.includes(LOCKFILE);
  const manifests = paths.filter((path) => MANIFEST.test(path));
  const dependencyChange = lockfile ? LOCKFILE : manifests[0];

  // Workspace packages with a changed module, and who consumes each. A
  // deleted module counts: what imported it has to change too. A consumer
  // sees no package's tests.
  const consumers = consumersOf(facts.packages);
  const unitOf = new Map(
    facts.unitWorkspaces.map((workspace) => [workspace.dir, workspace.unit]),
  );
  const reachedBy = new Map();
  const reach = (dir, why) => {
    if (!reachedBy.has(dir)) reachedBy.set(dir, []);
    if (!reachedBy.get(dir).includes(why)) reachedBy.get(dir).push(why);
  };
  for (const pkg of facts.packages) {
    const inPackage = paths.filter(
      (path) =>
        under(path, pkg.dir) &&
        hasExtension(path, GRAPH_EXTENSIONS) &&
        !(
          TEST_FILE.test(path) &&
          !inUnitProject(path, pkg.dir, unitOf.get(pkg.dir))
        ),
    );
    if (inPackage.length === 0) continue;
    reach(pkg.dir, `${inPackage[0]} changed`);
    const exposed = inPackage.find((path) => !isTestPath(path));
    if (!exposed) continue;
    for (const dir of consumers.get(pkg.dir))
      reach(dir, `it consumes ${pkg.name}, where ${exposed} changed`);
  }

  // Format and lint.
  const wholeTree = (trigger) =>
    trigger ? { scope: "all", files: [], reason: `${trigger} changed` } : null;
  const fileScope = (tool) =>
    existing.length > 0
      ? {
          scope: "files",
          files: existing,
          reason: `the ${existing.length} changed file(s), those ${tool} is configured to read`,
        }
      : { scope: "none", files: [], reason: "no changed file exists" };
  plan.format =
    wholeTree(
      paths.find((path) => PRETTIER_INPUT.test(path)) ?? dependencyChange,
    ) ?? fileScope("prettier");
  plan.lint =
    wholeTree(
      paths.find(
        (path) => facts.eslintConfigs.includes(path) || TSCONFIG.test(path),
      ) ?? dependencyChange,
    ) ?? fileScope("eslint");

  // Typecheck.
  const everyProject =
    paths.find((path) => TSCONFIG.test(path)) ?? dependencyChange;
  for (const project of facts.typecheck) {
    const owned = paths.find(
      (path) =>
        project.dirs.some((dir) => under(path, dir)) &&
        hasExtension(path, TYPECHECKED_EXTENSIONS),
    );
    const consumed = project.dirs
      .flatMap((dir) => reachedBy.get(dir) ?? [])
      .find((why) => why.startsWith("it consumes"));
    const reason = everyProject
      ? `${everyProject} changed`
      : owned
        ? `${owned} changed`
        : consumed;
    if (reason) plan.typecheck.run.push({ ...project, reason });
    else
      plan.typecheck.skipped.push({
        name: project.name,
        reason: `no changed source under ${project.dirs.join(", ")} or a package consumed there`,
      });
  }

  // Checks.
  const added = change.addedOrDeleted ?? [];
  for (const check of facts.checks) {
    if (REPLACED_CHECKS[check.script]) {
      plan.checks.skipped.push({
        script: check.script,
        reason: REPLACED_CHECKS[check.script],
      });
      continue;
    }
    const filtered =
      check.inputs || check.addedOrDeletedInputs || check.newPackageImports;
    if (!filtered) {
      plan.checks.run.push({ check, reason: ALWAYS });
      continue;
    }
    const inputs = [...(check.inputs ?? []), ...check.scriptFiles];
    const hit = matchPaths(facts.root, paths, inputs.map(globPathspec))[0];
    const structural = matchPaths(
      facts.root,
      added,
      (check.addedOrDeletedInputs ?? []).map(globPathspec),
    )[0];
    const imported = check.newPackageImports
      ? (change.packageImports ?? [])[0]
      : undefined;
    const reason = hit
      ? `${hit} is one of its inputs`
      : structural
        ? `${structural} was added or deleted`
        : imported
          ? `${imported.path} adds an import of ${imported.specifier}`
          : null;
    if (reason) plan.checks.run.push({ check, reason });
    else
      plan.checks.skipped.push({
        script: check.script,
        reason: `none of its inputs changed (${inputs.join(", ")}${check.addedOrDeletedInputs ? `; added or deleted: ${check.addedOrDeletedInputs.join(", ")}` : ""}${check.newPackageImports ? "; a new package import in workspace source" : ""})`,
      });
  }

  // Tests: the projects and the test files each rule adds.
  const projects = [
    ...facts.unitWorkspaces.map((workspace) => ({
      key: workspace.dir,
      dir: workspace.dir,
      configTexts: workspace.config ? [facts.read(workspace.config)] : [],
      configDirs: [workspace.dir],
      configFiles: workspace.config ? [workspace.config] : [],
    })),
    {
      key: "scripts",
      dir: ".",
      scriptProjects: facts.scriptProjects.names,
      configTexts: [facts.read(facts.scriptProjects.config)],
      configDirs: ["."],
      configFiles: [
        facts.scriptProjects.config,
        ...facts.files.filter(
          (path) =>
            VITEST_CONFIG.test(path) &&
            facts.scriptProjects.dirs.includes(posix.dirname(path)),
        ),
      ],
    },
  ];
  const ownerOf = (path) => {
    const workspace = facts.unitWorkspaces.find((entry) =>
      under(path, entry.dir),
    );
    if (workspace) return workspace.dir;
    return facts.scriptProjects.dirs.some((dir) => under(path, dir))
      ? "scripts"
      : null;
  };
  const testFiles = facts.files.filter(
    (path) => TEST_FILE.test(path) && ownerOf(path) !== null,
  );
  const tokenCache = new Map();
  const tokensOf = (path) => {
    if (!tokenCache.has(path))
      tokenCache.set(path, nameTokens(facts.read(path)));
    return tokenCache.get(path);
  };
  const basenameCounts = new Map();
  for (const file of facts.files) {
    const name = posix.basename(file);
    basenameCounts.set(name, (basenameCounts.get(name) ?? 0) + 1);
  }
  // The files a test's relative specifiers can name, extensionless ones
  // included. Resolving as `importsOf` does costs seconds over every test.
  const importedCache = new Map();
  const importedBy = (test) => {
    if (!importedCache.has(test))
      importedCache.set(
        test,
        relativeImports(test, facts.read(test))
          .flatMap((imported) => [
            imported,
            ...MODULE_EXTENSIONS.map((ext) => `${imported}${ext}`),
          ])
          .filter((file) => fileSet.has(file)),
      );
    return importedCache.get(test);
  };
  // Importing vitest is what marks a module as test support.
  const isSupport = (file) =>
    loadedSpecifiers(facts.read(file)).includes("vitest");
  // A name several files share (README.md) counts only in a file naming its
  // directory too, or one holding a relative path that resolves to it.
  const naming = (path) => {
    const name = posix.basename(path);
    const shared = (basenameCounts.get(name) ?? 0) > 1;
    const qualified = `${posix.basename(posix.dirname(path))}/${name}`;
    const pointsAt = (file) =>
      [...facts.read(file).matchAll(RELATIVE_PATH)].some(
        ([, relativePath]) =>
          posix.join(posix.dirname(file), relativePath) === path,
      );
    // The substring test spares tokenizing every file the tests import.
    const names = (file) =>
      facts.read(file).includes(name) &&
      tokensOf(file).has(name) &&
      (!shared || facts.read(file).includes(qualified) || pointsAt(file));
    return testFiles.filter(
      (test) =>
        names(test) ||
        importedBy(test).some((file) => names(file) && isSupport(file)),
    );
  };

  // The `corpus` project files of each workspace, and those of them the diff
  // changes, which are the only ones run here.
  const corpusFiles = new Map(
    facts.unitWorkspaces
      .filter((workspace) => workspace.corpus)
      .map((workspace) => [
        workspace.dir,
        testFiles.filter(
          (test) =>
            ownerOf(test) === workspace.dir &&
            matchesProject(test, workspace.dir, workspace.corpus),
        ),
      ]),
  );
  const inCorpus = new Set([...corpusFiles.values()].flat());
  const changedCorpus = new Set(existing.filter((path) => inCorpus.has(path)));

  // A workspace test its `unit` project does not run is listed as skipped,
  // not handed to `vitest run --project unit`, which would drop it.
  const outsideUnit = (path) => {
    const owner = ownerOf(path);
    return (
      TEST_FILE.test(path) &&
      owner !== null &&
      owner !== "scripts" &&
      !inUnitProject(path, owner, unitOf.get(owner))
    );
  };
  const outside = new Map();
  const derived = new Map();
  const add = (test, why) => {
    if (changedCorpus.has(test)) return;
    if (outsideUnit(test)) {
      if (!outside.has(test)) outside.set(test, why);
    } else if (!derived.has(test)) derived.set(test, why);
  };
  for (const path of existing)
    if (outsideUnit(path) && !changedCorpus.has(path))
      outside.set(path, "it changed");
  const scriptModules = facts.files.filter(
    (file) => hasExtension(file, SCRIPT_EXTENSIONS) && !TEST_FILE.test(file),
  );
  for (const path of paths) {
    if (path === LOCKFILE || MANIFEST.test(path)) continue;
    if (TEST_FILE.test(path)) continue;
    if (!hasExtension(path, MODULE_EXTENSIONS)) {
      for (const test of naming(path)) add(test, `it names ${path}`);
      continue;
    }
    if (!hasExtension(path, SCRIPT_EXTENSIONS)) continue;
    const scriptsToName = [path];
    for (const importer of scriptModules) {
      if (relativeImports(importer, facts.read(importer)).includes(path))
        scriptsToName.push(importer);
    }
    for (const script of scriptsToName) {
      const via = script === path ? "" : `, which imports ${path}`;
      const sibling = script.replace(/(\.[cm]?js)$/, ".test$1");
      if (fileSet.has(sibling)) add(sibling, `it tests ${script}${via}`);
      for (const test of naming(script)) add(test, `it names ${script}${via}`);
    }
  }
  for (const workspace of facts.unitWorkspaces) {
    const source = existing.find((path) => under(path, `${workspace.dir}/src`));
    if (!source) continue;
    for (const test of testFiles) {
      if (ownerOf(test) !== workspace.dir) continue;
      const text = facts.read(test);
      if (DIRECTORY_LISTING.test(text) && SOURCE_ROOT.test(text))
        add(test, `it reads every file under ${workspace.dir}/src`);
    }
  }

  // The unit tests that changed or import a changed file directly, by project,
  // each with the changed file. A deleted file is in no test's reach: the
  // typecheck finds what imported it.
  const changedFiles = new Set(
    existing.filter((path) => hasExtension(path, GRAPH_EXTENSIONS)),
  );
  const leftToCi = (path, owner) =>
    !under(path, owner) &&
    (CORE_PACKAGES.some((dir) => under(path, dir)) ||
      facts.indexFiles.includes(path));
  const reachedTests = new Map(projects.map(({ key }) => [key, new Map()]));
  const unitTests = new Map(projects.map(({ key }) => [key, 0]));
  for (const test of testFiles) {
    if (outsideUnit(test)) continue;
    const owner = ownerOf(test);
    unitTests.set(owner, unitTests.get(owner) + 1);
    const changedFile = changedFiles.has(test)
      ? test
      : changedFiles.size > 0 &&
        importsOf(test, owner, facts, fileSet).find(
          (path) => changedFiles.has(path) && !leftToCi(path, owner),
        );
    if (changedFile) reachedTests.get(owner).set(test, changedFile);
  }
  for (const project of projects) {
    const outsideTests = [...outside.keys()].filter(
      (test) => ownerOf(test) === project.key,
    );
    if (outsideTests.length > 0)
      plan.tests.skipped.push({
        project: project.key,
        reason: `${outsideTests.length} test file(s) the unit project does not run, which CI runs: ${outsideTests.join(", ")}`,
      });
    const tests = [...derived.entries()].filter(
      ([test]) => ownerOf(test) === project.key,
    );
    const configChange = paths.find(
      (path) =>
        project.configFiles.includes(path) ||
        project.configTexts.some((text, index) =>
          configNames(text, project.configDirs[index], path),
        ),
    );
    const manifest =
      project.dir === "." ? "package.json" : `${project.dir}/package.json`;
    const whole =
      (lockfile && `${LOCKFILE} changed`) ||
      (paths.includes(manifest) && `${manifest} changed`) ||
      (configChange && `${configChange} is its vitest config or named there`);
    const base = {
      project: project.key,
      cwd: project.dir,
      scriptProjects: project.scriptProjects,
    };
    if (whole) {
      plan.tests.run.push({
        ...base,
        scope: "whole",
        files: [],
        reasons: [whole],
      });
      continue;
    }
    const reached = reachedTests.get(project.key);
    const files = [
      ...new Set([...reached.keys(), ...tests.map(([test]) => test)]),
    ];
    const left = unitTests.get(project.key) - files.length;
    if (files.length === 0) {
      const why = reachedBy.get(project.dir)?.[0];
      if (why || outsideTests.length === 0)
        plan.tests.skipped.push({
          project: project.key,
          reason: `${why ? `${why}, but ` : ""}no unit test here changed, imports a changed file directly, or is added by the rules; CI runs all ${left}`,
        });
      continue;
    }
    const importers = new Map();
    let changedTests = 0;
    for (const [test, path] of reached) {
      if (test === path) changedTests += 1;
      else importers.set(path, (importers.get(path) ?? 0) + 1);
    }
    plan.tests.run.push({
      ...base,
      scope: "files",
      files,
      reasons: [
        ...(changedTests > 0 ? [`${changedTests} changed`] : []),
        ...[...importers].map(([path, count]) => `${count} import ${path}`),
        ...tests
          .filter(([test]) => !reached.has(test))
          .map(([test, why]) => `${test}: ${why}`),
      ],
    });
    if (left > 0)
      plan.tests.skipped.push({
        project: project.key,
        reason: `its other ${left} unit test file(s), which neither changed nor import a changed file directly; CI runs them`,
      });
  }
  for (const [dir, files] of corpusFiles) {
    const changed = files.filter((test) => changedCorpus.has(test));
    const reached =
      reachedBy.has(dir) ||
      changed.length > 0 ||
      plan.tests.run.some((run) => run.project === dir);
    if (changed.length > 0)
      plan.tests.run.push({
        project: dir,
        cwd: dir,
        projects: ["corpus"],
        scope: "files",
        files: changed,
        reasons: [`${changed.length} changed`],
      });
    if (reached && files.length > changed.length)
      plan.tests.skipped.push({
        project: dir,
        reason: `its corpus project, ${files.length - changed.length} test file(s), which CI runs; a corpus file runs here only when the diff changes it`,
      });
  }
  return plan;
}

/** The plan as the lines printed before anything runs. */
export function formatPlan(plan, source) {
  const lines = [`check:changed: ${source}.`];
  if (plan.paths.length === 0) {
    lines.push("Nothing changed, so nothing runs.");
    return lines.join("\n");
  }
  const run = [];
  const skipped = [];
  for (const [tool, step] of [
    ["format", plan.format],
    ["lint", plan.lint],
  ]) {
    const label = tool.padEnd(10);
    if (step.scope === "all")
      run.push(`${label} the whole tree: ${step.reason}`);
    else if (step.scope === "files") run.push(`${label} ${step.reason}`);
    else skipped.push(`${label} ${step.reason}`);
  }
  for (const project of plan.typecheck.run)
    run.push(`typecheck  ${project.name}: ${project.reason}`);
  for (const project of plan.typecheck.skipped)
    skipped.push(`typecheck  ${project.name}: ${project.reason}`);
  const always = plan.checks.run.filter(({ reason }) => reason === ALWAYS);
  if (always.length > 0)
    run.push(
      `check      ${always.length} checks declaring no inputs, which always run: ${always.map(({ check }) => check.script).join(", ")}`,
    );
  for (const { check, reason } of plan.checks.run)
    if (reason !== ALWAYS) run.push(`check      ${check.script}: ${reason}`);
  for (const { script, reason } of plan.checks.skipped)
    skipped.push(`check      ${script}: ${reason}`);
  for (const tests of plan.tests.run) {
    const what =
      tests.scope === "whole"
        ? "the whole unit project"
        : `${tests.files.length} test file(s)`;
    const of = tests.projects
      ? ` of the ${tests.projects.join(", ")} project`
      : "";
    run.push(`tests      ${tests.project}: ${what}${of}, because`);
    for (const reason of tests.reasons) run.push(`             ${reason}`);
  }
  for (const tests of plan.tests.skipped)
    skipped.push(`tests      ${tests.project}: ${tests.reason}`);
  lines.push("", "Runs:", ...run.map((line) => `  ${line}`));
  lines.push("", "Skips:", ...skipped.map((line) => `  ${line}`));
  lines.push(
    "",
    "CI runs every check and suite on the pull request whatever is skipped here.",
  );
  return lines.join("\n");
}

/**
 * The plan as commands, each `{script, command, cwd}`, in run order, those of
 * a tool with a cache a {@link cachedStep}.
 */
export function planCommands(plan, root, caches = cachePaths(root)) {
  const steps = [];
  const at = (path) => resolve(root, path);
  if (plan.format.scope !== "none") {
    const targets = plan.format.scope === "all" ? ["."] : plan.format.files;
    steps.push(
      cachedStep(
        "format",
        () => caches.prettier(),
        (cache) =>
          prettierCommand(cache, targets, [
            "--write",
            "--list-different",
            "--ignore-unknown",
          ]),
      ),
    );
  }
  if (plan.lint.scope !== "none") {
    const whole = plan.lint.scope === "all";
    for (const part of lintParts(whole ? null : plan.lint.files)) {
      steps.push(
        cachedStep(
          `lint ${part.part}`,
          () => caches.eslint(part.part),
          (cache) => eslintCommand(cache, part, ["--no-warn-ignored"]),
          whole,
        ),
      );
    }
  }
  for (const project of plan.typecheck.run) {
    steps.push(
      cachedStep(
        `typecheck ${project.name}`,
        () => caches.tsc(project.name),
        (cache) => typecheckCommand(cache, project),
        true,
      ),
    );
  }
  steps.push({ checks: plan.checks.run.map(({ check }) => check) });
  for (const tests of plan.tests.run) {
    const names = tests.projects ?? tests.scriptProjects ?? ["unit"];
    const projectFlags = names.flatMap((name) => ["--project", name]);
    const label = tests.projects ? ` (${tests.projects.join(", ")})` : "";
    steps.push({
      script: `tests ${tests.project}${label}`,
      cwd: at(tests.cwd),
      command:
        tests.scope === "whole"
          ? ["npx", "vitest", "run", ...projectFlags]
          : [
              "npx",
              "vitest",
              "run",
              "--passWithNoTests",
              ...projectFlags,
              ...tests.files.map(at),
            ],
    });
  }
  return steps;
}

/**
 * The change `--base` names: the changed paths, the added or deleted ones, and
 * the package imports the diff adds to workspace source.
 */
export function readChange(root, base) {
  const paths = changedPaths(root, undefined, { base });
  const addedOrDeleted = changedPaths(root, undefined, {
    base,
    diffFilter: "AD",
  });
  const sources = paths.filter(isShippedSource);
  let diff = "";
  if (sources.length > 0) {
    diff = execFileSync(
      "git",
      ["diff", "-U0", "--no-renames", mergeBase(root, base), "--", ...sources],
      { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
    );
    const untracked = new Set(untrackedPaths(root));
    for (const path of sources.filter((source) => untracked.has(source))) {
      const text = readFileSync(resolve(root, path), "utf8");
      diff += `\n+++ b/${path}\n${text
        .split("\n")
        .map((line) => `+${line}`)
        .join("\n")}\n`;
    }
  }
  return {
    paths,
    addedOrDeleted,
    packageImports: addedPackageImports(diff, isShippedSource),
  };
}

const USAGE = `Usage: npm run check:changed [-- [--base <ref>] [--plan]]

Formats, lints and typechecks what changed since the merge base of <ref>
(default ${DEFAULT_BASE}) and HEAD, uncommitted and untracked work included,
then runs the repo checks and the unit tests the change reaches.

  --base <ref>  diff against the merge base with <ref>; a fix pass names the
                last head that passed, unless the branch was rebased since
  --plan        print what would run and why, and run nothing`;

/** Parses the arguments; returns `{base, planOnly}` or `{error}`. */
export function parseArguments(args) {
  let base = DEFAULT_BASE;
  let planOnly = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--plan") planOnly = true;
    else if (arg === "--base" && index + 1 < args.length) base = args[++index];
    else if (arg.startsWith("--base=")) base = arg.slice("--base=".length);
    else if (arg === "--base") return { error: "--base needs a ref" };
    else return { error: `unknown argument: ${arg}` };
  }
  return { base, planOnly };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(USAGE);
    process.exit(0);
  }
  const parsed = parseArguments(args);
  if (parsed.error) {
    console.error(`${parsed.error}\n\n${USAGE}`);
    process.exit(2);
  }
  const root = repositoryRoot();
  let change;
  try {
    change = readChange(root, parsed.base);
  } catch (error) {
    if (!(error instanceof MissingBaseError)) throw error;
    console.error(
      error.message.replace(
        / or pass an explicit range.*/,
        " or pass --base <ref>.",
      ),
    );
    process.exit(2);
  }
  const plan = planChecks(change, await repositoryFacts(root));
  console.log(
    formatPlan(
      plan,
      `${change.paths.length} path(s) changed since the merge base with ${parsed.base}, uncommitted and untracked included`,
    ),
  );
  if (parsed.planOnly || change.paths.length === 0) process.exit(0);

  const startedAt = Date.now();
  const results = [];
  for (const step of planCommands(plan, root)) {
    if (step.checks) {
      if (step.checks.length === 0) continue;
      results.push(
        ...(await runAll(root, console.log, step.checks, runCheck, poolSize(), {
          signals: process,
        })),
      );
      continue;
    }
    console.log(`\n[check:changed] ${step.script}: ${step.command.join(" ")}`);
    results.push(await runStep(root, step, runCheck));
  }
  const summary = summarize(
    results,
    availableParallelism(),
    (Date.now() - startedAt) / 1000,
  );
  const failed = results.some((result) => !result.ok);
  (failed ? console.error : console.log)(`\n${summary}`);
  if (failed) process.exit(1);
}
