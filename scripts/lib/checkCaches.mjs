// The format, lint and typecheck caches that `npm run lint`, `formatcheck`,
// `typecheck` and `check:changed` keep, and the shared copy of them in the
// primary checkout that a new worktree is seeded from. A cache file is named by
// a digest of what the tool's own cache key leaves out, so a change there starts
// an empty cache. Rules and measurements: docs/notes/repo-check-scripts.md,
// Check caches.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

import { WEB_RULE_PACKAGES, libraryPackageDirs } from "./libraryPackages.mjs";

/** Where a checkout keeps its caches. */
export const CACHE_DIR = "node_modules/.cache/check-changed";

/** Where, under the primary checkout, the copy new worktrees take is kept. */
export const SHARED_DIR = "node_modules/.cache/alcove-seed";

/**
 * The directories linted with rules that read types: a file's result there
 * depends on other files, which eslint's cache does not watch.
 */
export const TYPE_AWARE_DIRS = [
  "apps/web",
  "apps/console",
  ...WEB_RULE_PACKAGES,
];

/** The eslint configs and rules: every lint cache is named by their content. */
export const LINT_CONFIG_INPUTS = [
  "eslint.config.mjs",
  "eslint.boundaries.mjs",
  "eslint.declared-imports.mjs",
  "eslint.outside-paths.mjs",
  "eslint.relative-imports.mjs",
  "apps/web/eslint.config.js",
  "apps/web/eslint-rules",
  // eslint.declared-imports.mjs and eslint.outside-paths.mjs read the packages
  // these declare.
  "package.json",
  "apps/console/package.json",
  ...libraryPackageDirs().map((dir) => `${dir}/package.json`),
  "scripts/lib/libraryPackages.mjs",
];

/**
 * Where the sources of the type-aware directories' TypeScript programs live,
 * besides node_modules: the type-aware cache is
 * named by their content too.
 */
export const WEB_TYPE_INPUTS = [
  ...TYPE_AWARE_DIRS,
  ":(glob)packages/*/src/**",
  ":(glob)packages/*/package.json",
  "scripts/lib/bundleNotices.d.mts",
  "scripts/lib/distFreshness.d.mts",
  "tsconfig.base.json",
  "tsconfig.library.json",
  "tsconfig.json",
];

/** The tsconfig checking every library package as one program. */
export const ALL_LIBRARIES_TSCONFIG = "tsconfig.all-libraries.json";

// The projects holding files of more than the folder their tsconfig is in.
// The console's tests that load the page's source compile files of both apps.
const PROJECT_DIRS = {
  [ALL_LIBRARIES_TSCONFIG]: libraryPackageDirs(),
  "apps/console/test/serverAndPage/tsconfig.json": ["apps/console", "apps/web"],
};

/**
 * The TypeScript 7 compiler every type check runs. `npx tsc` is the 6 that the
 * lint, build and script tooling needs (CONTRIBUTING.md, Code Conventions).
 */
export const TYPECHECK_TSC = "node_modules/typescript-7/bin/tsc";

/**
 * The tsc projects `npm run typecheck` runs, in build order. `dirs` is the
 * workspaces whose files the project holds.
 */
export const TYPECHECK_PROJECTS = [
  [ALL_LIBRARIES_TSCONFIG, "--noEmit"],
  ["packages/peerjs-broker/tsconfig.json"],
  ["packages/websocket-service/tsconfig.json"],
  ["packages/websocket-relay/tsconfig.json"],
  ["packages/sftp-relay/tsconfig.json"],
  ["packages/cli-contract/tsconfig.json"],
  ["apps/cli/tsconfig.test.json"],
  ["apps/web/tsconfig.json"],
  ["apps/console/tsconfig.json", "--noEmit"],
  ["apps/console/test/serverAndPage/tsconfig.json", "--noEmit"],
].map(([tsconfig, ...flags]) => ({
  name: tsconfig,
  dirs: PROJECT_DIRS[tsconfig] ?? [dirname(tsconfig)],
  command: ["node", TYPECHECK_TSC, "-p", tsconfig, ...flags],
}));

/** The files naming the dependency tree the tools run from. */
export const INSTALL_INPUTS = [
  "package-lock.json",
  "node_modules/.package-lock.json",
];
const TYPE_INPUT = /\.(?:[cm]?[jt]sx?|json)$/;
// The shared and the stale local copies kept of each cache.
const KEPT = 3;

/** Every file at or under `path`, relative to `root`; none when it is absent. */
export function filesUnder(root, path) {
  let stats;
  try {
    stats = statSync(join(root, path));
  } catch {
    return [];
  }
  if (!stats.isDirectory()) return [path];
  return readdirSync(join(root, path)).flatMap((name) =>
    name === "node_modules" ? [] : filesUnder(root, `${path}/${name}`),
  );
}

/** A digest of the Node version and of each file's name and content. */
export function digestOf(root, files) {
  const hash = createHash("sha256").update(process.version);
  for (const file of [...new Set(files)].sort()) {
    let content;
    try {
      content = readFileSync(join(root, file));
    } catch {
      continue;
    }
    hash.update(`\0${file}\0${content.length}\0`).update(content);
  }
  return hash.digest("hex").slice(0, 16);
}

const lintConfigFiles = (root) =>
  LINT_CONFIG_INPUTS.flatMap((path) => filesUnder(root, path));

/** The files whose content the type-aware lint results can depend on. */
export function webTypeFiles(root) {
  return execFileSync(
    "git",
    [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      ...WEB_TYPE_INPUTS,
    ],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter((file) => TYPE_INPUT.test(file));
}

const modified = (path) => {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
};

/**
 * Removes all but the newest entries of `dir` that `matches`, keeping `name`
 * whatever its age.
 */
export function prune(dir, matches, name) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  const others = entries
    .filter((entry) => matches.test(entry) && entry !== name)
    .sort((a, b) => modified(join(dir, b)) - modified(join(dir, a)));
  for (const entry of others.slice(KEPT - 1))
    rmSync(join(dir, entry), { recursive: true, force: true });
}

/**
 * The cache files the checkout at `root` uses now, relative to it. Each is
 * computed when asked for, since a format or build step before the tool runs
 * changes what a digest reads.
 */
export function cachePaths(root) {
  const current = (dir, prefix, digest, suffix = "") => {
    const name = `${prefix}-${digest}${suffix}`;
    prune(
      join(root, dir),
      new RegExp(`^${prefix}-[0-9a-f]+${suffix.replace(".", "\\.")}$`),
      name,
    );
    return `${dir}/${name}`;
  };
  const install = () => digestOf(root, INSTALL_INPUTS);
  return {
    prettier: () => current(CACHE_DIR, "prettier", install()),
    eslint: (part) =>
      current(
        `${CACHE_DIR}/eslint`,
        part,
        digestOf(root, [
          ...INSTALL_INPUTS,
          ...lintConfigFiles(root),
          ...(part === "web" ? webTypeFiles(root) : []),
        ]),
        ".json",
      ),
    tsc: (project) =>
      `${current(CACHE_DIR, "tsc", install())}/${project.replace(/[^\w.-]+/g, "-")}.tsbuildinfo`,
  };
}

export const prettierCommand = (cache, targets, flags) => [
  "npx",
  "prettier",
  ...flags,
  "--cache",
  "--cache-location",
  cache,
  ...targets,
];

/**
 * The eslint runs over `files`, or over the whole tree when `files` is null,
 * each `{part, targets}`: one for the type-aware directories, one for the rest.
 */
export function lintParts(files) {
  if (files === null)
    return [
      {
        part: "rest",
        targets: [
          ".",
          ...TYPE_AWARE_DIRS.flatMap((dir) => [
            "--ignore-pattern",
            `${dir}/**`,
          ]),
        ],
      },
      { part: "web", targets: TYPE_AWARE_DIRS },
    ];
  const inWeb = (file) =>
    TYPE_AWARE_DIRS.some((dir) => file.startsWith(`${dir}/`));
  return [
    { part: "rest", targets: files.filter((file) => !inWeb(file)) },
    { part: "web", targets: files.filter(inWeb) },
  ].filter(({ targets }) => targets.length > 0);
}

export const eslintCommand = (cache, { targets }, flags = []) => [
  "npx",
  "eslint",
  ...flags,
  "--cache",
  "--cache-strategy",
  "content",
  "--cache-location",
  cache,
  ...targets,
];

export const typecheckCommand = (cache, project) => [
  ...project.command,
  "--incremental",
  "--tsBuildInfoFile",
  cache,
];

/** The primary checkout of the clone `root` belongs to. */
export function primaryCheckout(root) {
  const common = execFileSync("git", ["rev-parse", "--git-common-dir"], {
    cwd: root,
    encoding: "utf8",
  }).trim();
  return dirname(resolve(root, common));
}

/** Writes `text` to `path` so a reader sees the old file or the new one. */
function writeWhole(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const partial = `${path}.${process.pid}.partial`;
  writeFileSync(partial, text);
  renameSync(partial, path);
}

/**
 * Copies the cache file `path` of the checkout at `root` to the shared copy,
 * recording the checkout its paths were written from. A cache a new worktree
 * cannot have is nothing lost, so a failure only says so.
 */
export function publishCache(root, path) {
  try {
    const content = readFileSync(join(root, path), "utf8");
    JSON.parse(content);
    const shared = join(primaryCheckout(root), SHARED_DIR);
    const target = join(shared, relative(CACHE_DIR, path));
    writeWhole(
      target,
      JSON.stringify({ from: realpathSync(root), path, content }),
    );
    const local = relative(CACHE_DIR, path);
    // One tsc cache is a directory of build infos; an eslint one is a file.
    const entry = local.startsWith("tsc-") ? dirname(local) : local;
    const prefix = basename(entry).replace(/-[0-9a-f]+(?:\.json)?$/, "");
    prune(
      join(shared, dirname(entry)),
      new RegExp(`^${prefix}-[0-9a-f]+(?:\\.json)?$`),
      basename(entry),
    );
  } catch (error) {
    console.warn(`check caches: ${path} was not shared: ${error.message}`);
  }
}

/**
 * A step whose cache `locate` names and whose command `command` builds around
 * that name, both when first read: a step before it can change the files the
 * name is a digest of. `share` marks a step covering a whole tree or tsc
 * project, whose cache new worktrees take.
 */
export function cachedStep(script, locate, command, share = false) {
  let path;
  let built;
  return {
    script,
    locate,
    share,
    get path() {
      return (path ??= locate());
    },
    get command() {
      return (built ??= command(this.path));
    },
  };
}

/**
 * Runs `step` with `execute` and returns its result, passing `report` what
 * `execute` holds back: why a tool did not start. Where a file changed during
 * the run, the cache written holds results the files its name is a digest of
 * did not give, so it is removed; otherwise it is shared if the step says so.
 */
export async function runStep(
  root,
  step,
  execute,
  report = (text) => process.stderr.write(text),
) {
  const result = await execute(step, step.cwd ?? root);
  if (result.output) report(result.output);
  if (step.locate) {
    if (step.locate() !== step.path)
      rmSync(join(root, step.path), { force: true });
    else if (step.share) publishCache(root, step.path);
  }
  return result;
}

// A tsc build info names each file relative to its own directory, and a
// worktree reaches node_modules through links into the primary, so each path is
// re-expressed as the file the destination tree would open.
function relocateBuildInfo(content, { from, to, path }) {
  const sourceDir = dirname(join(from, path));
  const targetDir = dirname(join(to, path));
  const move = (value) => {
    if (Array.isArray(value)) return value.map(move);
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [key, move(entry)]),
      );
    if (typeof value !== "string" || !value.startsWith("../")) return value;
    const file = resolve(sourceDir, value);
    let target = file.startsWith(from + sep)
      ? join(to, relative(from, file))
      : file;
    if (existsSync(target)) target = realpathSync(target);
    return relative(targetDir, target).split(sep).join("/");
  };
  return JSON.stringify(move(JSON.parse(content)));
}

/**
 * The text of a cache written from the checkout `from`, rewritten for the one
 * at `to`: eslint keys its entries by absolute path, tsc by relative path.
 */
export function relocateCache(content, { from, to, path }) {
  if (path.endsWith(".tsbuildinfo"))
    return relocateBuildInfo(content, { from, to, path });
  const quoted = (root) => JSON.stringify(`${root}${sep}`).slice(0, -1);
  return content.replaceAll(quoted(from), quoted(to));
}

/**
 * Gives the checkout at `root` the shared copy of each eslint and tsc cache it
 * would use and does not hold; returns the paths written. Prettier's cache is
 * left out: its entries are keyed by the file's absolute path inside a hash.
 */
export function seedCaches(root) {
  const to = realpathSync(root);
  const shared = join(primaryCheckout(to), SHARED_DIR);
  const caches = cachePaths(to);
  const wanted = [
    caches.eslint("rest"),
    caches.eslint("web"),
    ...TYPECHECK_PROJECTS.map((project) => caches.tsc(project.name)),
  ];
  return wanted.filter((path) => {
    if (existsSync(join(to, path))) return false;
    try {
      const { from, content } = JSON.parse(
        readFileSync(join(shared, relative(CACHE_DIR, path)), "utf8"),
      );
      writeWhole(join(to, path), relocateCache(content, { from, to, path }));
      return true;
    } catch {
      return false;
    }
  });
}
