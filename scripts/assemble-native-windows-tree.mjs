#!/usr/bin/env node
// Assembles the native Windows install's tree, as native_package.yaml runs it
// on a Windows runner, from a checkout holding the CLI and console builds:
//
//   node scripts/assemble-native-windows-tree.mjs <out-dir> <alcove.exe>
//
// The tree is the layout native/windows/launcher/alcove.c expects:
//
//   <out-dir>\alcove.exe      the launcher, copied from <alcove.exe>
//   <out-dir>\node\           node.exe and its LICENSE, from the official zip of
//                             the release native/windows/node-runtime.json pins,
//                             checked against the SHA-256 there before anything
//                             is extracted
//   <out-dir>\app\            the runtime scripts/stage-runtime.mjs stages, as
//                             the image stages its /app, its production install
//                             run by the node.exe and npm of that same verified
//                             zip, and the NOTICE files the image copies beside
//                             it
//
// What the tree leaves out of the image, and why: docs/notes/native-install.md,
// How the Windows tree is assembled.
//
// Refuses an output directory that already exists. Exit 0 on success, 1 on
// any failure, which can leave the output directory partly written.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { stageRuntime } from "./stage-runtime.mjs";

/** The repository-relative path of the Node.js runtime pin. */
export const NODE_RUNTIME_PIN_PATH = "native/windows/node-runtime.json";

/**
 * The attribution files the images copy into /app beside the runtime, which
 * the tree ships in app\ the same way. The test holds this equal to the
 * Dockerfile's list.
 */
export const ATTRIBUTION_FILES = [
  "NOTICE",
  "NOTICE-os-packages.md",
  "NOTICE-os-packages-default.tsv",
  "NOTICE-os-packages-fips.tsv",
];

/** The files the tree takes from the Node.js release zip, into node\. */
export const NODE_RUNTIME_FILES = ["node.exe", "LICENSE"];

/** What the assembly extracts from the zip: the files the tree ships, and the npm that runs the production install. */
export const NODE_ZIP_MEMBERS = [...NODE_RUNTIME_FILES, "node_modules/npm"];

/** The pinned Node.js runtime: `{ version, zipSha256 }`. Throws unless the file holds a plain version and a lowercase SHA-256. */
export function readNodeRuntimePin(repoRoot) {
  const pin = JSON.parse(
    readFileSync(join(repoRoot, NODE_RUNTIME_PIN_PATH), "utf8"),
  );
  if (
    typeof pin?.version !== "string" ||
    !/^\d+\.\d+\.\d+$/.test(pin.version)
  ) {
    throw new Error(
      `${NODE_RUNTIME_PIN_PATH} has no version of the form MAJOR.MINOR.PATCH. Set "version" to a Node.js release such as 26.15.1.`,
    );
  }
  if (
    typeof pin.zipSha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(pin.zipSha256)
  ) {
    throw new Error(
      `${NODE_RUNTIME_PIN_PATH} has no zipSha256 of 64 lowercase hex characters. Copy it from the release's SHASUMS256.txt on nodejs.org.`,
    );
  }
  return pin;
}

/** The name of the pinned release's 64-bit Windows zip, and of the folder inside it. */
export function nodeZipFolder(version) {
  return `node-v${version}-win-x64`;
}

/** The official download URL of the pinned release's 64-bit Windows zip. */
export function nodeZipUrl(version) {
  return `https://nodejs.org/dist/v${version}/${nodeZipFolder(version)}.zip`;
}

/** Throws unless `bytes` have the SHA-256 `expected`, a hex string. */
export function verifySha256(bytes, expected, name) {
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== expected.toLowerCase()) {
    throw new Error(
      `${name} has SHA-256 ${actual}, but ${NODE_RUNTIME_PIN_PATH} expects ${expected}. Run the step again, and if the hash still differs, compare the pin with the release's SHASUMS256.txt on nodejs.org.`,
    );
  }
}

/**
 * Downloads the pinned release's zip and writes it to `destination` only once
 * its SHA-256 matches the pin, so a zip with any other hash is never on disk.
 */
export async function downloadNodeZip(pin, destination, fetchZip = fetch) {
  const url = nodeZipUrl(pin.version);
  const response = await fetchZip(url);
  if (!response.ok) {
    throw new Error(
      `downloading ${url} failed with HTTP ${response.status}. For a 404, check that the version in ${NODE_RUNTIME_PIN_PATH} names a release on nodejs.org. Otherwise run the step again.`,
    );
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  verifySha256(bytes, pin.zipSha256, url);
  writeFileSync(destination, bytes);
}

/**
 * Extracts NODE_ZIP_MEMBERS from the verified zip at `zipPath` into `scratch`,
 * with Windows' own tar.exe, which reads zip, and copies NODE_RUNTIME_FILES
 * into `nodeDir`. Returns the extracted release folder, laid out as the zip
 * is, which the production install runs from.
 */
export function extractNodeRuntime({ zipPath, version, scratch, nodeDir }) {
  const folder = nodeZipFolder(version);
  const members = NODE_ZIP_MEMBERS.map((name) => `${folder}/${name}`);
  const tar =
    process.platform === "win32"
      ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
      : "tar";
  const result = spawnSync(
    tar,
    ["-x", "-f", zipPath, "-C", scratch, ...members],
    {
      stdio: "inherit",
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `${tar} could not extract ${members.join(", ")} from ${zipPath} (exit ${result.status ?? result.signal}).`,
    );
  }
  mkdirSync(nodeDir);
  for (const name of NODE_RUNTIME_FILES) {
    copyFileSync(join(scratch, folder, name), join(nodeDir, name));
  }
  return join(scratch, folder);
}

async function main(outDir, launcher) {
  const repoRoot = realpathSync(
    join(dirname(fileURLToPath(import.meta.url)), ".."),
  );
  if (existsSync(outDir)) {
    throw new Error(
      `${outDir} already exists. Name a folder that does not exist.`,
    );
  }
  if (!existsSync(launcher)) {
    throw new Error(
      `${launcher} does not exist. Build the launcher first: native/windows/launcher/build.ps1`,
    );
  }
  const pin = readNodeRuntimePin(repoRoot);
  const scratch = mkdtempSync(join(tmpdir(), "alcove-node-runtime-"));
  try {
    const zipPath = join(scratch, `${nodeZipFolder(pin.version)}.zip`);
    await downloadNodeZip(pin, zipPath);
    console.log(
      `${nodeZipFolder(pin.version)}.zip matches SHA-256 ${pin.zipSha256}`,
    );
    mkdirSync(outDir, { recursive: true });
    const releaseDir = extractNodeRuntime({
      zipPath,
      version: pin.version,
      scratch,
      nodeDir: join(outDir, "node"),
    });
    const appDir = join(outDir, "app");
    stageRuntime({ checkout: repoRoot, outDir: appDir, nodeDir: releaseDir });
    for (const name of ATTRIBUTION_FILES) {
      copyFileSync(join(repoRoot, name), join(appDir, name));
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  copyFileSync(launcher, join(outDir, "alcove.exe"));
  console.log(`assembled ${outDir}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [outDir, launcher] = process.argv.slice(2);
  if (outDir === undefined || launcher === undefined) {
    console.error(
      "Usage: node scripts/assemble-native-windows-tree.mjs <out-dir> <alcove.exe>",
    );
    process.exit(1);
  }
  try {
    await main(outDir, launcher);
  } catch (error) {
    console.error(
      `assemble-native-windows-tree: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
}
