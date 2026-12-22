#!/usr/bin/env node
// The layout of an image's /app, one line per entry, sorted by path:
//
//   d <path>             a directory
//   f <path>             a file
//   l <path> -> <link>   a symbolic link, with the target as written
//
//   node scripts/list-app-layout.mjs <root>
//
// image_smoke.yaml runs this over the /app it copies out of the built image and
// compares the listing with .github/image-app-layout/<variant>.txt, so a change
// to what an image ships at /app is a change to that file in the same diff.
//
// Two kinds of folder are listed without their files, which change with every
// source or dependency change: under node_modules only links are listed, the
// workspace and .bin links, and each of COLLAPSED_BUILDS is listed as a
// directory alone. Which packages node_modules holds is the production-scope
// step's measurement, and that the CLI and console run from them is the smoke
// steps'.

import { lstatSync, readdirSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Build output folders listed as a directory alone, relative to the root. */
export const COLLAPSED_BUILDS = new Set([
  "packages/core/dist",
  "packages/cli-contract/dist",
  "apps/web/dist/console",
  "apps/web/dist/console-server",
]);

/** The layout lines of the tree at `root`, sorted by path. */
export function listAppLayout(root) {
  const entries = [];
  walk(root, "", false, entries);
  return entries
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map(({ line }) => line);
}

function walk(root, prefix, linksOnly, entries) {
  for (const name of readdirSync(join(root, prefix))) {
    const path = prefix === "" ? name : `${prefix}/${name}`;
    const stats = lstatSync(join(root, path));
    if (stats.isSymbolicLink()) {
      const written = readlinkSync(join(root, path));
      entries.push({ path, line: `l ${path} -> ${written}` });
      continue;
    }
    if (stats.isDirectory()) {
      if (!linksOnly) entries.push({ path, line: `d ${path}` });
      if (COLLAPSED_BUILDS.has(path)) continue;
      walk(root, path, linksOnly || path === "node_modules", entries);
      continue;
    }
    if (!linksOnly) entries.push({ path, line: `f ${path}` });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [root] = process.argv.slice(2);
  if (root === undefined) {
    console.error("Usage: node scripts/list-app-layout.mjs <root>");
    process.exit(1);
  }
  for (const line of listAppLayout(root)) console.log(line);
}
