#!/usr/bin/env node
// Builds the native Windows install's MSI from the tree
// assemble-native-windows-tree.mjs assembled, as native_package.yaml runs it on
// a Windows runner:
//
//   node scripts/build-native-windows-msi.mjs <tree> <out.msi>
//
// The definition is native/windows/installer/alcove.wxs. The builder is the WiX
// Toolset release native/windows/installer/wix-toolset.json pins: its
// command-line tools' installer is downloaded from GitHub, checked against the
// SHA-256 there, and unpacked into a scratch folder without being installed.
// The MSI's version is the CLI's, less any prerelease suffix.
//
// Exit 0 on success, 1 on any failure.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { downloadPinned } from "./lib/pinnedDownload.mjs";

/** The repository-relative path of the WiX Toolset pin. */
export const WIX_PIN_PATH = "native/windows/installer/wix-toolset.json";

/** The repository-relative path of the installer definition. */
export const INSTALLER_DEFINITION_PATH = "native/windows/installer/alcove.wxs";

/** The pinned WiX Toolset: `{ version, cliMsiSha256 }`. Throws unless the file holds a 5.x version and a lowercase SHA-256. */
export function readWixPin(repoRoot) {
  const pin = JSON.parse(readFileSync(join(repoRoot, WIX_PIN_PATH), "utf8"));
  if (typeof pin?.version !== "string" || !/^5\.\d+\.\d+$/.test(pin.version)) {
    throw new Error(
      `${WIX_PIN_PATH} has no version of the form 5.MINOR.PATCH. Set "version" to a WiX Toolset 5 release: docs/spec/DEPENDENCY_PINS.md states why a later major is not used.`,
    );
  }
  if (
    typeof pin.cliMsiSha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(pin.cliMsiSha256)
  ) {
    throw new Error(
      `${WIX_PIN_PATH} has no cliMsiSha256 of 64 lowercase hex characters. Copy it from wix-cli-x64.metadata.json in the release's assets, in lowercase.`,
    );
  }
  return pin;
}

/** The download URL of the pinned release's command-line tools installer. */
export function wixCliMsiUrl(version) {
  return `https://github.com/wixtoolset/wix/releases/download/v${version}/wix-cli-x64.msi`;
}

/** The product version an MSI takes from a semantic version: its three numbers. */
export function msiProductVersion(version) {
  const match = /^(\d+\.\d+\.\d+)(?:[-+].*)?$/.exec(version);
  if (match === null) {
    throw new Error(
      `the version ${version} in apps/cli/package.json is not of the form MAJOR.MINOR.PATCH, with or without a suffix. Correct it there.`,
    );
  }
  return match[1];
}

/** The `wix` arguments that build `definition` into `output`. */
export function wixBuildArguments({
  definition,
  tree,
  productVersion,
  output,
}) {
  return [
    "build",
    definition,
    "-arch",
    "x64",
    "-d",
    `ProductVersion=${productVersion}`,
    "-d",
    `TreeDir=${tree}`,
    "-pdbtype",
    "none",
    "-o",
    output,
  ];
}

function run(command, args, options) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed (${result.error?.message ?? `exit ${result.status ?? result.signal}`}).`,
    );
  }
}

/** Unpacks the WiX command-line tools' installer into `folder` and returns the path of its wix.exe. */
function unpackWix({ msiPath, version, folder }) {
  // msiexec takes quotes around a property's value, not around the whole
  // NAME=value argument, which is where Node.js would put them.
  run("msiexec.exe", ["/a", `"${msiPath}"`, "/qn", `TARGETDIR="${folder}"`], {
    windowsVerbatimArguments: true,
  });
  const [major, minor] = version.split(".");
  const wix = join(
    folder,
    "PFiles64",
    `WiX Toolset v${major}.${minor}`,
    "bin",
    "wix.exe",
  );
  if (!existsSync(wix)) {
    throw new Error(
      `${wix} does not exist after unpacking wix-cli-x64.msi. Find wix.exe under ${folder} and correct the path in scripts/build-native-windows-msi.mjs.`,
    );
  }
  return wix;
}

async function main(tree, output) {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
  if (!existsSync(join(tree, "alcove.exe"))) {
    throw new Error(
      `${tree} holds no alcove.exe. Assemble the tree first: scripts/assemble-native-windows-tree.mjs`,
    );
  }
  const pin = readWixPin(repoRoot);
  const { version } = JSON.parse(
    readFileSync(join(repoRoot, "apps/cli/package.json"), "utf8"),
  );
  const scratch = mkdtempSync(join(tmpdir(), "alcove-wix-"));
  try {
    const msiPath = join(scratch, "wix-cli-x64.msi");
    await downloadPinned({
      url: wixCliMsiUrl(pin.version),
      sha256: pin.cliMsiSha256,
      destination: msiPath,
      pinPath: WIX_PIN_PATH,
      hashSource: "wix-cli-x64.metadata.json in the release's assets",
      releaseSite: "github.com/wixtoolset/wix",
    });
    const wix = unpackWix({
      msiPath,
      version: pin.version,
      folder: join(scratch, "wix"),
    });
    run(
      wix,
      wixBuildArguments({
        definition: join(repoRoot, INSTALLER_DEFINITION_PATH),
        tree: resolve(tree),
        productVersion: msiProductVersion(version),
        output: resolve(output),
      }),
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
  }
  console.log(`built ${output}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [tree, output] = process.argv.slice(2);
  if (tree === undefined || output === undefined) {
    console.error(
      "Usage: node scripts/build-native-windows-msi.mjs <tree> <out.msi>",
    );
    process.exit(1);
  }
  try {
    await main(tree, output);
  } catch (error) {
    console.error(
      `build-native-windows-msi: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
}
