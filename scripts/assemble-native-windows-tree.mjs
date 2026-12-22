#!/usr/bin/env node
// Assembles the native Windows install's tree, as native_package.yaml runs it
// on a Windows runner, from a checkout holding the CLI and console builds:
//
//   node scripts/assemble-native-windows-tree.mjs <out-dir> <alcove.exe>
//
// The tree is the layout native/windows/launcher/alcove.c expects:
//
//   <out-dir>\alcove.exe      the launcher, copied from <alcove.exe>
//   <out-dir>\node\node.exe   the Node.js runtime native/windows/node-runtime.json
//                             pins, downloaded from nodejs.org and checked
//                             against the SHA-256 there
//   <out-dir>\app\            the image's /app tree
//
// The app tree follows the Dockerfile, read at run time rather than restated.
// The builder stage's production `npm ci` runs in a scratch folder holding
// only the files that stage copies in before its first install, so it sees
// the workspaces the image's install sees. Every other path the runtime stage
// copies into /app comes from the checkout, which stands in for the builder's
// /build. A link the install leaves in node_modules, the workspace links among
// them, becomes a copy of the target's files in the tree. What the tree leaves
// out of the image, and why: docs/notes/native-install.md, The build split.
//
// Refuses an output directory that already exists. Exit 0 on success, 1 on
// any failure.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** The repository-relative path of the Node.js runtime pin. */
export const NODE_RUNTIME_PIN_PATH = "native/windows/node-runtime.json";

/**
 * Sources the image copies into /app that the native tree leaves out:
 * `docker-entrypoint.sh` does the dispatch alcove.exe does.
 */
export const REPLACED_IN_NATIVE_TREE = new Set(["docker-entrypoint.sh"]);

// The image's production install runs ssh2's install script, whose optional
// crypto binding does not compile in node:26-alpine, which has no compiler. A
// Windows runner has one, so the script is skipped to keep that binding out of
// the tree as it is out of the image.
const NATIVE_INSTALL_EXTRA_ARGS = ["--ignore-scripts"];

const APP_ROOT = "/app";
const BUILDER_ROOT = "/build";

const toPosix = (path) => path.split(sep).join("/");

/** The Dockerfile's instructions, each with its continuation lines joined. */
function dockerInstructions(dockerfileText) {
  const instructions = [];
  let pending = "";
  for (const line of dockerfileText.split(/\r?\n/)) {
    if (/^\s*(#|$)/.test(line)) continue;
    if (line.endsWith("\\")) {
      pending += `${line.slice(0, -1)} `;
      continue;
    }
    instructions.push((pending + line).trim());
    pending = "";
  }
  if (pending !== "") instructions.push(pending.trim());
  return instructions;
}

/**
 * The COPY instructions of one stage whose destination is under `root`, as
 * `{ source, target, intoDirectory, fromBuilder }`.
 */
function stageCopies(instructions, root) {
  const copies = [];
  let workdir = "/";
  for (const instruction of instructions) {
    const [keyword, ...tokens] = instruction.split(/\s+/);
    if (/^WORKDIR$/i.test(keyword)) {
      workdir = posix.resolve(workdir, tokens[0]);
      continue;
    }
    if (!/^COPY$/i.test(keyword)) continue;
    const flags = tokens.filter((token) => token.startsWith("--"));
    const paths = tokens.filter((token) => !token.startsWith("--"));
    const fromBuilder = flags.includes("--from=builder");
    if (!fromBuilder && flags.some((flag) => flag.startsWith("--from="))) {
      throw new Error(
        `the Dockerfile copies from a stage other than builder (${instruction}). Update readImageLayout to read it.`,
      );
    }
    const destination = paths.pop();
    const destinationPath = posix.resolve(workdir, destination);
    if (destinationPath !== root && !destinationPath.startsWith(`${root}/`)) {
      continue;
    }
    const intoDirectory = destination.endsWith("/") || paths.length > 1;
    for (const path of paths) {
      let source = path;
      if (fromBuilder) {
        if (!path.startsWith(`${BUILDER_ROOT}/`)) {
          throw new Error(
            `the Dockerfile copies ${path} from the builder stage, outside ${BUILDER_ROOT}. Update readImageLayout to read it.`,
          );
        }
        source = path.slice(BUILDER_ROOT.length + 1);
      }
      copies.push({
        source: posix.normalize(source).replace(/\/$/, ""),
        target: posix.relative(root, destinationPath),
        intoDirectory,
        fromBuilder,
      });
    }
  }
  return copies;
}

/**
 * Reads the image's layout from the Dockerfile:
 *
 * - `installInputs`, the paths the builder stage copies into /build before
 *   its first `npm ci`;
 * - `productionInstallArgs`, the arguments of its production `npm ci`;
 * - `copies`, the paths the runtime stage copies into /app.
 *
 * Each path is `{ source, target, intoDirectory }`: `source` relative to the
 * repository root, which stands in for both the build context and /build, and
 * `target` relative to /build or /app. Under `intoDirectory`, as with
 * Docker's COPY, a file lands in `target` under its own name and a
 * directory's contents in `target`.
 */
export function readImageLayout(dockerfileText) {
  const instructions = dockerInstructions(dockerfileText);
  const stageStarts = instructions
    .map((instruction, index) => (/^FROM\s/i.test(instruction) ? index : -1))
    .filter((index) => index >= 0);
  if (stageStarts.length !== 2) {
    throw new Error(
      `the Dockerfile has ${stageStarts.length} stages where readImageLayout reads two, a builder and a runtime stage. Update readImageLayout to read the Dockerfile's layout.`,
    );
  }
  const builder = instructions.slice(stageStarts[0] + 1, stageStarts[1]);
  const runtime = instructions.slice(stageStarts[1] + 1);

  const firstInstall = builder.findIndex((instruction) =>
    /\bnpm ci\b/.test(instruction),
  );
  let productionInstallArgs;
  for (const instruction of builder) {
    const match = /\bnpm ci (--omit=dev\b[^&;|]*)/.exec(instruction);
    if (match !== null) productionInstallArgs = match[1].trim().split(/\s+/);
  }
  if (firstInstall < 0 || productionInstallArgs === undefined) {
    throw new Error(
      "the Dockerfile's builder stage has no production install (npm ci --omit=dev ...). Update readImageLayout to read the Dockerfile's layout.",
    );
  }

  const withoutStage = ({ source, target, intoDirectory }) => ({
    source,
    target,
    intoDirectory,
  });
  return {
    installInputs: stageCopies(builder.slice(0, firstInstall), BUILDER_ROOT)
      .filter(({ fromBuilder }) => !fromBuilder)
      .map(withoutStage),
    productionInstallArgs,
    copies: stageCopies(runtime, APP_ROOT).map(withoutStage),
  };
}

/** Copies `source` under `fromRoot` to where `target` and `intoDirectory` put it under `toRoot`. */
function copyEntry(fromRoot, toRoot, { source, target, intoDirectory }) {
  const from = join(fromRoot, source);
  if (!existsSync(from)) {
    throw new Error(
      `${source} is missing. Build it first, as the Dockerfile's builder stage does.`,
    );
  }
  const to =
    intoDirectory && !lstatSync(from).isDirectory()
      ? join(toRoot, target, posix.basename(source))
      : join(toRoot, target);
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to, { recursive: true, errorOnExist: true, force: false });
}

/**
 * Copies `from` to `to`, replacing every link with a copy of its target: a
 * target under `installRoot`'s node_modules is copied from there, and any
 * other target under `installRoot`, a workspace package, from the same path
 * in `appDir`, the image's copy of it, which must already be assembled.
 */
export function copyResolvingLinks(from, to, { installRoot, appDir }) {
  const stats = lstatSync(from);
  if (stats.isSymbolicLink()) {
    const target = realpathSync.native(from);
    const targetPath = toPosix(relative(installRoot, target));
    if (targetPath.startsWith("..") || isAbsolute(targetPath)) {
      throw new Error(
        `${from} links to ${target}, outside the install, which the tree cannot include.`,
      );
    }
    if (
      targetPath === "node_modules" ||
      targetPath.startsWith("node_modules/")
    ) {
      copyResolvingLinks(target, to, { installRoot, appDir });
      return;
    }
    const shipped = join(appDir, targetPath);
    if (!existsSync(shipped)) {
      throw new Error(
        `${from} links to ${targetPath}, which the image does not copy into /app, so the link would point at nothing. Add ${targetPath} to the Dockerfile's runtime stage, or remove the dependency on it.`,
      );
    }
    copyResolvingLinks(shipped, to, { installRoot, appDir });
    return;
  }
  if (stats.isDirectory()) {
    mkdirSync(to, { recursive: true });
    for (const entry of readdirSync(from)) {
      copyResolvingLinks(join(from, entry), join(to, entry), {
        installRoot,
        appDir,
      });
    }
    return;
  }
  copyFileSync(from, to);
}

/**
 * Lays out the image's /app tree in `appDir`: node_modules from
 * `installRoot`, which holds the production install, with its links
 * resolved, and every other path from `repoRoot`, which holds the builds,
 * leaving out those the native tree replaces.
 */
export function assembleAppTree({ repoRoot, installRoot, appDir, layout }) {
  const copies = layout.copies.filter(
    ({ source }) => !REPLACED_IN_NATIVE_TREE.has(source),
  );
  const isNodeModules = ({ source }) => source === "node_modules";
  for (const copy of copies.filter((copy) => !isNodeModules(copy))) {
    copyEntry(repoRoot, appDir, copy);
  }
  const install = realpathSync.native(installRoot);
  for (const { source, target } of copies.filter(isNodeModules)) {
    copyResolvingLinks(join(install, source), join(appDir, target), {
      installRoot: install,
      appDir,
    });
  }
}

/** Copies the paths `layout.installInputs` names from `repoRoot` into `installRoot`. */
export function stageInstallInputs({ repoRoot, installRoot, layout }) {
  for (const input of layout.installInputs) {
    copyEntry(repoRoot, installRoot, input);
  }
}

/**
 * Runs the Dockerfile's production install in `installRoot`, a new folder
 * holding only the paths `layout.installInputs` names, copied from
 * `repoRoot`.
 */
export function installProductionTree({ repoRoot, installRoot, layout }) {
  stageInstallInputs({ repoRoot, installRoot, layout });
  const command = [
    "npm",
    "ci",
    ...layout.productionInstallArgs,
    ...NATIVE_INSTALL_EXTRA_ARGS,
  ].join(" ");
  console.log(`> ${command}`);
  const result = spawnSync(command, {
    cwd: installRoot,
    shell: true,
    stdio: "inherit",
  });
  if (result.status !== 0) {
    throw new Error(
      `${command} failed (exit ${result.status ?? result.signal}).`,
    );
  }
}

/** The pinned Node.js runtime: `{ version, sha256 }`. */
export function readNodeRuntimePin(repoRoot) {
  return JSON.parse(
    readFileSync(join(repoRoot, NODE_RUNTIME_PIN_PATH), "utf8"),
  );
}

/** The official download URL of the pinned version's 64-bit Windows node.exe. */
export function nodeExeUrl(version) {
  return `https://nodejs.org/dist/v${version}/win-x64/node.exe`;
}

/**
 * Throws unless the file at `path` has the SHA-256 `expected`, a hex string.
 */
export function verifySha256(path, expected) {
  const actual = createHash("sha256").update(readFileSync(path)).digest("hex");
  if (actual !== expected.toLowerCase()) {
    throw new Error(
      `${path} has SHA-256 ${actual}, but ${NODE_RUNTIME_PIN_PATH} expects ${expected}. Do not use this file. Run the step again, and if the hash still differs, compare the pin with the release's SHASUMS256.txt on nodejs.org.`,
    );
  }
}

/**
 * Downloads the pinned node.exe to `destination`, which it holds only once
 * its SHA-256 matches the pin.
 */
export async function downloadNodeExe(pin, destination) {
  const url = nodeExeUrl(pin.version);
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `downloading ${url} failed with HTTP ${response.status}. Run the step again.`,
    );
  }
  const download = `${destination}.download`;
  writeFileSync(download, Buffer.from(await response.arrayBuffer()));
  try {
    verifySha256(download, pin.sha256);
  } catch (error) {
    rmSync(download, { force: true });
    throw error;
  }
  renameSync(download, destination);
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
  const layout = readImageLayout(
    readFileSync(join(repoRoot, "Dockerfile"), "utf8"),
  );
  // The native call expands a Windows 8.3 short name, which a runner's TEMP
  // path can hold, so the install root and its links' targets compare.
  const installRoot = realpathSync.native(
    mkdtempSync(join(tmpdir(), "alcove-native-install-")),
  );
  try {
    installProductionTree({ repoRoot, installRoot, layout });
    mkdirSync(outDir, { recursive: true });
    assembleAppTree({
      repoRoot,
      installRoot,
      appDir: join(outDir, "app"),
      layout,
    });
  } finally {
    rmSync(installRoot, { recursive: true, force: true });
  }
  mkdirSync(join(outDir, "node"));
  const pin = readNodeRuntimePin(repoRoot);
  await downloadNodeExe(pin, join(outDir, "node", "node.exe"));
  console.log(`node.exe ${pin.version} matches SHA-256 ${pin.sha256}`);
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
