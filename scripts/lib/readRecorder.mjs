// Records what a Node process and the Node processes it starts read, for
// scripts/check-inputs.test.mjs. Preload it (`node --import`) with
// ALCOVE_READ_RECORD naming a directory: each process and worker thread writes
// one JSON file there as it exits, listing the paths it opened, loaded as a
// module, looked up and listed, and the git commands it ran. A native addon's
// own reads (the bundler's, a native resolver's) go unseen.
//
// ALCOVE_READ_RECORD_SKIP takes `parse`, which has the TypeScript parser return
// an empty file, so a check that parses each file it reads still reads it but
// does no more, and `writes`, which drops a write to a path under the working
// directory. A read that depends on what a file holds is missed under `parse`.

import childProcess from "node:child_process";
import fs from "node:fs";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const directory = process.env.ALCOVE_READ_RECORD;
const skipped = (process.env.ALCOVE_READ_RECORD_SKIP ?? "").split(",");
const startedIn = process.cwd();

const record = {
  opened: new Set(),
  loaded: new Set(),
  looked: new Set(),
  listed: new Set(),
};
const git = [];

const pathOf = (target) => {
  if (typeof target === "string") return resolve(target);
  if (Buffer.isBuffer(target)) return resolve(target.toString());
  if (target instanceof URL && target.protocol === "file:")
    return fileURLToPath(target);
  return null;
};
const note = (kind, target) => {
  const path = pathOf(target);
  if (path !== null) record[kind].add(path);
};

const replace = (object, names, make) => {
  for (const name of names) {
    const real = object[name];
    if (typeof real === "function")
      object[name] = Object.assign(make(real), real);
  }
};
const noting = (kind) => (real) =>
  function (target, ...rest) {
    note(kind, target);
    return real.call(this, target, ...rest);
  };

const { existsSync, readdirSync, statSync, writeFileSync } = fs;
const noteTree = (path) => {
  if (!statSync(path).isDirectory()) return note("opened", path);
  note("listed", path);
  for (const entry of readdirSync(path)) noteTree(join(path, entry));
};

replace(fs, ["cpSync"], (real) => (source, ...rest) => {
  if (existsSync(source)) noteTree(pathOf(source));
  return real(source, ...rest);
});
replace(fs, ["globSync"], (real) => (pattern, options) => {
  const found = real(pattern, options);
  if (!String(pattern).includes("*")) return found;
  for (const match of found)
    note("listed", dirname(resolve(options?.cwd ?? ".", String(match))));
  return found;
});
replace(
  fs,
  [
    "copyFile",
    "copyFileSync",
    "createReadStream",
    "open",
    "openSync",
    "readFile",
    "readFileSync",
  ],
  noting("opened"),
);
replace(fs.promises, ["copyFile", "open", "readFile"], noting("opened"));
replace(
  fs,
  ["opendir", "opendirSync", "readdir", "readdirSync"],
  noting("listed"),
);
replace(fs.promises, ["opendir", "readdir"], noting("listed"));
replace(
  fs,
  [
    "access",
    "accessSync",
    "existsSync",
    "lstat",
    "lstatSync",
    "stat",
    "statSync",
  ],
  noting("looked"),
);
replace(fs.promises, ["access", "lstat", "stat"], noting("looked"));

if (skipped.includes("writes")) {
  replace(fs, ["utimesSync", "writeFileSync"], (real) => (target, ...rest) => {
    if (!pathOf(target)?.startsWith(startedIn + sep))
      return real(target, ...rest);
  });
}

// A check that starts a child with NODE_OPTIONS removed still has it recorded.
const withRecorder = (options = {}) => {
  const env = { ...(options.env ?? process.env) };
  const preload = `--import=${import.meta.url}`;
  if (!env.NODE_OPTIONS?.includes(preload))
    env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ""} ${preload}`.trim();
  env.ALCOVE_READ_RECORD = directory;
  env.ALCOVE_READ_RECORD_SKIP = skipped.join(",");
  return { ...options, env };
};
replace(
  childProcess,
  ["execFile", "execFileSync", "fork", "spawn", "spawnSync"],
  (real) =>
    (file, ...rest) => {
      const args = Array.isArray(rest[0]) ? rest.shift() : [];
      const options =
        rest[0] !== null && typeof rest[0] === "object" ? rest.shift() : {};
      if (file === "git") git.push({ args, cwd: resolve(options.cwd ?? ".") });
      return real(file, args, withRecorder(options), ...rest);
    },
);
syncBuiltinESMExports();

const TYPESCRIPT = /\/node_modules\/typescript\/lib\/typescript\.js$/;
const EMPTY_PARSE = `
;{
  const { createSourceFile } = module.exports;
  module.exports = Object.create(module.exports, {
    createSourceFile: {
      value: (name, _text, ...rest) => createSourceFile(name, "", ...rest),
    },
  });
}`;

registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith("file:")) note("loaded", new URL(url));
    const loaded = nextLoad(url, context);
    if (!skipped.includes("parse") || !TYPESCRIPT.test(url)) return loaded;
    const source = loaded.source ?? fs.readFileSync(new URL(url));
    return { ...loaded, source: `${source}${EMPTY_PARSE}` };
  },
});

process.on("exit", () => {
  const lists = Object.entries(record).map(([kind, paths]) => [
    kind,
    [...paths],
  ]);
  writeFileSync(
    join(directory, `${process.pid}-${process.hrtime.bigint()}.json`),
    JSON.stringify({ ...Object.fromEntries(lists), git }),
  );
});
