#!/usr/bin/env node
// Checks the relay host's archive against the commit it was packed from, for
// broker_core_build.yaml's signing job to run before it signs:
//
//   node scripts/check-relay-host-archive.mjs <archive>
//
// Run it from a clean checkout of that commit, one the build never wrote to.
// The archive's members must be exactly the files git tracks under
// TRACKED_PATHS, the two service files and the manifest, each a regular file,
// and each tracked file must have the bytes and mode git records at HEAD.
// Exit 0 on success, 1 otherwise, with a line for each fault. Node's own
// modules, git and GNU tar only: the signing job installs no dependencies.
//
// NOT checked: the bytes and mode of the two service files, which are built, so
// they rest on the build and its locked dependencies; and those of the
// manifest, whose lines infra/host-pull/pull.sh checks on the host.

import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  MANIFEST_NAME,
  SERVICES,
  TRACKED_PATHS,
  git,
  trackedFiles,
} from "./lib/relayHostTree.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The permissions tar prints for a file, by the mode git records for it. */
const PERMISSIONS = new Map([
  ["100644", "-rw-r--r--"],
  ["100755", "-rwxr-xr-x"],
]);

const bytesOf = (command, args) =>
  execFileSync(command, args, { maxBuffer: 64 * 1024 * 1024 });

// Escaped names keep one member to a line, whatever a name holds.
const tar = (...args) =>
  bytesOf("tar", [
    "--force-local",
    "--quoting-style=escape",
    "--numeric-owner",
    ...args,
  ]);

const lines = (output) => output.toString("utf8").split("\n").filter(Boolean);

/** The mode and blob HEAD records for each file under the tracked paths. */
const recordedAtHead = () =>
  new Map(
    git(repoRoot, "ls-tree", "-r", "-z", "HEAD", "--", ...TRACKED_PATHS)
      .split("\0")
      .filter(Boolean)
      .map((entry) => {
        const [, mode, blob, path] = /^(\d+) \S+ (\S+)\t(.*)$/s.exec(entry);
        return [path, { mode, blob }];
      }),
  );

/** What is wrong with `archive`, one sentence each, none when it may be signed. */
function archiveFaults(archive) {
  const tracked = trackedFiles(repoRoot).map(({ path }) => path);
  const expected = new Set([
    ...tracked,
    ...Object.values(SERVICES),
    MANIFEST_NAME,
  ]);
  const names = lines(tar("-tzf", archive));
  const details = lines(tar("-tvzf", archive));
  if (details.length !== names.length) {
    return [`tar lists ${names.length} names and ${details.length} members.`];
  }

  const faults = [];
  const permissions = new Map();
  names.forEach((name, index) => {
    const [printed] = details[index].split(" ");
    if (!printed.startsWith("-")) {
      faults.push(`${name} is not a regular file.`);
    }
    if (!expected.has(name)) {
      faults.push(`${name} is not a file the archive may hold.`);
    } else if (permissions.has(name)) {
      faults.push(`${name} is in the archive twice.`);
    }
    permissions.set(name, printed);
  });
  for (const name of expected) {
    if (!permissions.has(name)) {
      faults.push(`${name} is missing from the archive.`);
    }
  }
  if (faults.length > 0) return faults;

  const recorded = recordedAtHead();
  for (const name of tracked) {
    const entry = recorded.get(name);
    if (entry === undefined) {
      faults.push(`${name} is not in the commit at HEAD.`);
      continue;
    }
    const wanted = PERMISSIONS.get(entry.mode);
    if (permissions.get(name) !== wanted) {
      faults.push(
        `${name} is ${permissions.get(name)}, and git records ${wanted} at HEAD.`,
      );
    }
    const blob = bytesOf("git", [
      "-C",
      repoRoot,
      "cat-file",
      "blob",
      entry.blob,
    ]);
    if (!tar("-xzOf", archive, "--", name).equals(blob)) {
      faults.push(`${name} does not hold what git records at HEAD.`);
    }
  }
  return faults;
}

const refuse = (message) => {
  console.error(`check-relay-host-archive: ${message}`);
  process.exitCode = 1;
};

// Run unconditionally: an is-this-the-entry-point test that answered no would
// exit 0 having checked nothing.
const [archive, ...rest] = process.argv.slice(2);
if (archive === undefined || rest.length > 0) {
  console.error("Usage: node scripts/check-relay-host-archive.mjs <archive>");
  process.exitCode = 1;
} else {
  try {
    const faults = archiveFaults(resolve(archive));
    faults.forEach(refuse);
    if (faults.length === 0) {
      console.log(
        `check-relay-host-archive: every file ${archive} takes from git is as HEAD records it.`,
      );
    }
  } catch (error) {
    refuse(error instanceof Error ? error.message : String(error));
  }
}
