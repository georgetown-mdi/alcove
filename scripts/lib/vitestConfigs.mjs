// A vitest config found and loaded the way a run started in its directory
// finds and loads it, shared by scripts/check-config-integrity.mjs and
// scripts/check-changed.mjs.

import { existsSync } from "node:fs";
import { posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { configDefaults } from "vitest/config";

const STEMS = ["vitest.config", "vite.config"];
const EXTENSIONS = [".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"];

/**
 * The config file a vitest run started in `dir` loads, relative to `root`, or
 * undefined when there is none.
 */
export function vitestConfigFile(root, dir) {
  return STEMS.flatMap((stem) =>
    EXTENSIONS.map((extension) => posix.join(dir, `${stem}${extension}`)),
  ).find((path) => existsSync(resolve(root, path)));
}

/**
 * The config the file at `path`, relative to `root`, exports. A config
 * function is called as vitest calls it for a test run.
 */
export async function loadVitestConfig(root, path) {
  const exported = (await import(pathToFileURL(resolve(root, path)).href))
    .default;
  return typeof exported === "function"
    ? await exported({ command: "serve", mode: "test" })
    : exported;
}

/**
 * The reporter files `config`, the config of the directory `dir`, names by a
 * relative path, relative to the repository root. Vitest loads them itself, so
 * no import of the config reaches them.
 */
export function reporterFiles(config, dir) {
  return namedFiles(config?.test?.reporters, dir);
}

/** The run-level `globalSetup` files `config` names, as {@link reporterFiles}
 * gives its reporters. */
export function globalSetupFiles(config, dir) {
  return namedFiles(config?.test?.globalSetup, dir);
}

const namedFiles = (entries, dir) =>
  [entries ?? []]
    .flat()
    .filter((entry) => typeof entry === "string" && entry.startsWith("."))
    .map((entry) => posix.join(dir, entry));

/**
 * The `include` and `exclude` globs of the inline project named `name` in
 * `config`, relative to the config's directory, with vitest's defaults where
 * the project sets none; undefined when there is no such project.
 */
export function projectGlobs(config, name) {
  const project = (config?.test?.projects ?? []).find(
    (entry) => typeof entry === "object" && entry.test?.name === name,
  );
  if (!project) return undefined;
  return {
    include: project.test.include ?? configDefaults.include,
    exclude: project.test.exclude ?? configDefaults.exclude,
  };
}
