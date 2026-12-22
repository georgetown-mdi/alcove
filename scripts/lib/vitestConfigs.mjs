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

const inlineProject = (config, name) =>
  (config?.test?.projects ?? []).find(
    (entry) => typeof entry === "object" && entry.test?.name === name,
  );

/**
 * The `resolve.alias` entries of the inline project named `name` in `config`
 * that stand for a path prefix, each `{find, replacement}`.
 */
export function projectAliases(config, name) {
  const alias = inlineProject(config, name)?.resolve?.alias ?? [];
  const entries = Array.isArray(alias)
    ? alias
    : Object.entries(alias).map(([find, replacement]) => ({
        find,
        replacement,
      }));
  return entries.filter(({ find }) => typeof find === "string");
}

/**
 * The `include` and `exclude` globs of the inline project named `name` in
 * `config`, relative to the config's directory, with vitest's defaults where
 * the project sets none; undefined when there is no such project.
 */
export function projectGlobs(config, name) {
  const project = inlineProject(config, name);
  if (!project) return undefined;
  return {
    include: project.test.include ?? configDefaults.include,
    exclude: project.test.exclude ?? configDefaults.exclude,
  };
}
