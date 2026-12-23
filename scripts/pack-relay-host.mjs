#!/usr/bin/env node
// Packs the tree the relay host runs, for broker_core_build.yaml to sign and
// publish: the signaling broker and the WebSocket relay, each built into one
// file under services/ (scripts/lib/serviceBundle.mjs), the tracked files of
// the infra/ folders the host installs from, the license texts, and a
// SHA256SUMS manifest of every other file. infra/host-pull/pull.sh takes the
// archive (infra/host-pull/README.md, The two archive forms).
//
//   node scripts/pack-relay-host.mjs <tree-dir> <archive>
//
// Reads core's dist, so build core first. Writes the tree to <tree-dir>, which
// must not exist, and its archive to <archive>, and prints each member, the
// manifest last. A file is 755 where git records it as executable and 644
// otherwise, whatever the umask or the checkout's own modes; owner, group and
// times are fixed, so a rebuild of one commit gives the same archive whenever
// the files are the same. Exit 0 on success, 1 on a refusal. GNU tar.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { rollup } from "rollup";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Each service's file in the tree, by the workspace it is built from. */
export const SERVICES = {
  "packages/peerjs-broker": "services/broker.mjs",
  "packages/websocket-relay": "services/websocket-relay.mjs",
};

/** What the tree takes from the repository as it is: folders and files. */
export const TRACKED_PATHS = [
  "LICENSE.md",
  "NOTICE",
  "infra/broker",
  "infra/host-pull",
  "infra/relay",
  "infra/tmpfiles.d",
  // The broker's file holds code under this license, and NOTICE names this path.
  "packages/peerjs-broker/src/contrib/LICENSE",
];

/** The manifest's file name, at the top of the tree. */
export const MANIFEST_NAME = "SHA256SUMS";

const git = (root, ...args) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });

const MODES = new Map([
  ["100644", 0o644],
  ["100755", 0o755],
]);

/**
 * The files git tracks under `paths` in the checkout at `root`, each with the
 * mode git records for it. Throws for a path that matches nothing and for a
 * link, which pull.sh refuses.
 */
export function trackedFiles(root, paths = TRACKED_PATHS) {
  return git(root, "ls-files", "--error-unmatch", "-s", "-z", "--", ...paths)
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const [, gitMode, path] = /^(\d+) \S+ \d\t(.*)$/s.exec(entry);
      const mode = MODES.get(gitMode);
      if (mode === undefined) {
        throw new Error(
          `${path} is not a regular file, and the relay host takes nothing else.`,
        );
      }
      return { path, mode };
    });
}

/** The one file the service in `workspace` is built into, as text. */
export async function buildService(workspace) {
  const dir = join(repoRoot, workspace);
  const { default: config } = await import(
    pathToFileURL(join(dir, "rollup.config.mjs")).href
  );
  const bundle = await rollup({ ...config, input: join(dir, config.input) });
  try {
    const { output } = await bundle.generate(config.output);
    if (output.length !== 1) {
      throw new Error(`${workspace} was built into ${output.length} files.`);
    }
    return output[0].code;
  } finally {
    await bundle.close();
  }
}

/**
 * Writes the relay host's tree to `treeDir`, which must not exist. Returns the
 * name of every file written, sorted, the manifest last.
 */
export async function writeHostTree(treeDir) {
  const tracked = trackedFiles(repoRoot);
  mkdirSync(treeDir);
  const names = [];
  const place = (name, mode, write) => {
    const path = join(treeDir, name);
    mkdirSync(dirname(path), { recursive: true });
    write(path);
    chmodSync(path, mode);
    names.push(name);
  };
  for (const [workspace, name] of Object.entries(SERVICES)) {
    const code = await buildService(workspace);
    place(name, 0o644, (path) => writeFileSync(path, code));
  }
  for (const { path: name, mode } of tracked) {
    place(name, mode, (path) => copyFileSync(join(repoRoot, name), path));
  }
  names.sort();
  const manifest = names
    .map((name) => {
      const content = readFileSync(join(treeDir, name));
      return `${createHash("sha256").update(content).digest("hex")}  ${name}\n`;
    })
    .join("");
  place(MANIFEST_NAME, 0o644, (path) => writeFileSync(path, manifest));
  return names;
}

/** Archives `names` of `treeDir`, with the modes they have there. */
export function archiveHostTree(treeDir, names, archive) {
  const commitTime = git(repoRoot, "log", "-1", "--format=%ct", "HEAD").trim();
  execFileSync("tar", [
    "--owner=0",
    "--group=0",
    "--numeric-owner",
    `--mtime=@${commitTime}`,
    "--use-compress-program=gzip -n -9",
    "-C",
    treeDir,
    "-cf",
    resolve(archive),
    "--",
    ...names,
  ]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [treeDir, archive, ...rest] = process.argv.slice(2);
  if (treeDir === undefined || archive === undefined || rest.length > 0) {
    console.error(
      "Usage: node scripts/pack-relay-host.mjs <tree-dir> <archive>",
    );
    process.exit(1);
  }
  try {
    const names = await writeHostTree(treeDir);
    archiveHostTree(treeDir, names, archive);
    for (const name of names) console.log(name);
  } catch (error) {
    console.error(
      `pack-relay-host: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
}
