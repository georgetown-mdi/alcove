#!/usr/bin/env node
// The CLI and console runtime, defined once for every platform that ships it:
// the builder stages of Dockerfile and Dockerfile.fips run this into the folder
// their runtime stage copies to /app, and assemble-native-windows-tree.mjs runs
// it on a Windows runner into the native tree's app folder.
//
//   node scripts/stage-runtime.mjs <checkout> <out-dir>
//
// <checkout> holds the builds RUNTIME_FILES names. The production install runs
// in a scratch folder holding only INSTALL_INPUTS, copied from <checkout>,
// under the root .npmrc's install-script policy. It runs the `npm` on PATH, or,
// where the caller names a Node.js release folder, that release's own node.exe
// and npm.
// Its node_modules and RUNTIME_FILES land in <out-dir> at the paths they have
// in <checkout>, less the links to the CLI's workspace and to those its bundle
// inlines, which nothing in the runtime loads by name. A package the bundle
// leaves external (scripts/lib/cliBundle.mjs) that the staged node_modules
// lacks fails the run.
//
// A link the install leaves in node_modules is kept as written where links are
// relative symlinks, and its target must lie inside <out-dir>. On Windows, where
// npm links a workspace by a junction to an absolute path, each link becomes a
// copy of its target's files instead. A link inside a copied RUNTIME_FILES
// folder is checked the same way where links are kept, and refused where they
// are copied.
//
// Refuses an <out-dir> that already exists. Exit 0 on success, 1 on any
// failure, which can leave <out-dir> partly written.

import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import {
  delimiter,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath } from "node:url";

import { cliBundlePackages } from "./lib/cliBundle.mjs";

/**
 * The paths the production install reads, relative to the checkout: what the
 * builder stages copy into /build before their first `npm ci`, which
 * dockerfile-freeze.test.mjs holds equal to this list. The workspace manifests
 * present decide which workspace links npm writes.
 */
export const INSTALL_INPUTS = [
  ".npmrc",
  "package.json",
  "package-lock.json",
  "packages/crypto-primitives/package.json",
  "packages/errors/package.json",
  "packages/large-collections/package.json",
  "packages/untrusted-text/package.json",
  "packages/relay-protocol/package.json",
  "packages/document-schema/package.json",
  "packages/linkage-terms/package.json",
  "packages/csv/package.json",
  "packages/connection-settings/package.json",
  "packages/failure-causes/package.json",
  "packages/standardization/package.json",
  "packages/connection/package.json",
  "packages/file-sync/package.json",
  "packages/relay/package.json",
  "packages/webrtc/package.json",
  "packages/session/package.json",
  "packages/psi/package.json",
  "packages/signing/package.json",
  "packages/records/package.json",
  "packages/exchange-file/package.json",
  "packages/consent/package.json",
  "packages/exchange/package.json",
  "packages/peerjs-broker/package.json",
  "packages/websocket-service/package.json",
  "packages/cli-contract/package.json",
  "packages/party-files/package.json",
  "packages/console-job-api/package.json",
  "packages/printed-run-commands/package.json",
  "packages/page-serving/package.json",
  "packages/sample-data/package.json",
  "apps/cli/package.json",
  "apps/web/package.json",
  "apps/console/package.json",
  "lib",
];

/**
 * The production install's npm arguments, run into an empty folder. Without
 * --omit=optional npm keeps a package the lockfile flags `devOptional`, and
 * optional peer edges make apps/web's vite one; the only optional edges inside
 * this scope are ssh2's `cpu-features` and `nan`. The measurements:
 * docs/spec/CONTAINER_IMAGES.md, The Docker image's dependency freeze.
 */
export const PRODUCTION_INSTALL = [
  "ci",
  "--omit=dev",
  "--omit=optional",
  "-w",
  "apps/cli",
];

/**
 * The built files the runtime runs beside the install's node_modules, relative
 * to the checkout. The CLI reads its version from its manifest. The PSI worker
 * sits beside the CLI entry, where psiWorkerHost.ts resolves it; without it the
 * engine runs in-process. Both hold the workspace packages they use. The
 * console server bundles every dependency it runs, so apps/console needs no
 * install, and serves the client from the folder beside its own.
 */
export const RUNTIME_FILES = [
  "apps/cli/package.json",
  "apps/cli/dist/index.js",
  "apps/cli/dist/psiWorker.worker.js",
  "apps/console/dist/console",
  "apps/console/dist/console-server",
];

/** How a link under node_modules reaches the output: kept as written, or replaced by a copy of its target. */
export const DEFAULT_LINK_HANDLING =
  process.platform === "win32" ? "copy" : "keep";

function isWithin(root, path) {
  const fromRoot = relative(root, path);
  return (
    fromRoot !== ".." &&
    !fromRoot.startsWith(`..${sep}`) &&
    !isAbsolute(fromRoot)
  );
}

function copyFromCheckout(checkout, outDir, path) {
  const from = join(checkout, path);
  if (!existsSync(from)) {
    throw new Error(
      `${path} is missing from ${checkout}. Build it first, or check out the file.`,
    );
  }
  const to = join(outDir, path);
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to, {
    recursive: true,
    errorOnExist: true,
    force: false,
    verbatimSymlinks: true,
  });
}

/** Copies INSTALL_INPUTS from `checkout` into `installRoot`. */
export function stageInstallInputs({ checkout, installRoot }) {
  for (const path of INSTALL_INPUTS) {
    copyFromCheckout(checkout, installRoot, path);
  }
}

/** A copy of `env` with `folder` first on its PATH, under every key Windows or POSIX spells it with. */
function withFolderFirstOnPath(env, folder) {
  const updated = { ...env };
  const pathKeys = Object.keys(env).filter((key) => /^path$/i.test(key));
  if (pathKeys.length === 0) {
    updated.PATH = folder;
    return updated;
  }
  for (const key of pathKeys) {
    updated[key] = env[key] ? `${folder}${delimiter}${env[key]}` : folder;
  }
  return updated;
}

/**
 * How the production install runs. With no `nodeDir`, the `npm` on PATH,
 * through a shell, because on Windows npm is npm.cmd, which Node runs only
 * through one. Given `nodeDir`, a folder laid out as the Node.js Windows zip
 * is, that folder's node.exe runs its own npm, with the folder first on PATH,
 * so every lifecycle script's `node` is that release too.
 */
export function productionInstallCommand(nodeDir, env = process.env) {
  if (nodeDir === undefined) {
    return {
      command: ["npm", ...PRODUCTION_INSTALL].join(" "),
      args: [],
      shell: true,
      env,
    };
  }
  return {
    command: join(nodeDir, "node.exe"),
    args: [
      join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"),
      ...PRODUCTION_INSTALL,
    ],
    shell: false,
    env: withFolderFirstOnPath(env, nodeDir),
  };
}

/**
 * Runs the production install in `installRoot`, which holds INSTALL_INPUTS,
 * as productionInstallCommand states for `nodeDir`.
 */
export function installProductionTree(installRoot, nodeDir) {
  const { command, args, shell, env } = productionInstallCommand(nodeDir);
  const shown = [command, ...args].join(" ");
  console.log(`> ${shown}`);
  const options = { cwd: installRoot, env, stdio: "inherit" };
  const result = shell
    ? spawnSync(command, { ...options, shell: true })
    : spawnSync(command, args, options);
  if (result.error !== undefined) {
    throw new Error(`${shown} could not start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `${shown} failed (exit ${result.status ?? result.signal}). Its output is above.`,
    );
  }
}

/**
 * Copies `from` to `to`, leaving out each path in `omitted` and a folder that
 * holds nothing else. Under "keep", a link is recreated as written and
 * recorded in `keptLinks`; under "copy", it becomes a copy of its target: a
 * target under `installRoot`'s node_modules from there, and a workspace from
 * its copy in `outDir`, which must already be staged.
 */
function copyInstalled(from, to, context) {
  const { installRoot, outDir, links, keptLinks, omitted } = context;
  const stats = lstatSync(from);
  if (stats.isSymbolicLink()) {
    if (links === "keep") {
      const written = readlinkSync(from);
      mkdirSync(dirname(to), { recursive: true });
      symlinkSync(written, to);
      keptLinks.push({ link: to, written });
      return;
    }
    const target = realpathSync.native(from);
    if (!isWithin(installRoot, target)) {
      throw new Error(
        `${from} links to ${target}, outside the install, which the runtime cannot include. Remove the dependency on it, or move the target inside the install.`,
      );
    }
    const targetPath = relative(installRoot, target);
    if (isWithin(join(installRoot, "node_modules"), target)) {
      copyInstalled(target, to, context);
      return;
    }
    const staged = join(outDir, targetPath);
    if (!existsSync(staged)) {
      throw new Error(
        `${from} links to ${targetPath}, which RUNTIME_FILES does not stage. Add it to RUNTIME_FILES in scripts/stage-runtime.mjs, or remove the dependency on it.`,
      );
    }
    copyInstalled(staged, to, context);
    return;
  }
  if (stats.isDirectory()) {
    const entries = readdirSync(from);
    const kept = entries.filter((entry) => !omitted.has(join(from, entry)));
    if (kept.length === 0 && entries.length > 0) return;
    mkdirSync(to, { recursive: true });
    for (const entry of kept) {
      copyInstalled(join(from, entry), join(to, entry), context);
    }
    return;
  }
  copyFileSync(from, to);
}

/** The real path of `path`, or undefined where it does not exist or cannot be resolved. */
function realPathOrUndefined(path) {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

/**
 * Throws unless every link kept as written is relative and resolves, through
 * any link on its way, to an existing path inside `outDir`. The kernel follows
 * an intermediate link before it applies a `..`, so the check resolves real
 * paths.
 */
function checkKeptLinks(outDir, keptLinks) {
  const realOutDir = realpathSync.native(outDir);
  for (const { link, written } of keptLinks) {
    if (isAbsolute(written)) {
      const shown = relative(outDir, link).split(sep).join("/");
      throw new Error(
        `${shown} links to the absolute path ${written}, which no longer resolves once the staged runtime is copied to its final place. Make the link relative, or remove the dependency on it.`,
      );
    }
    const target = realPathOrUndefined(link);
    if (target === undefined || !isWithin(realOutDir, target)) {
      const shown = relative(outDir, link).split(sep).join("/");
      throw new Error(
        `${shown} links to ${written}, which the staged runtime does not hold. Add its target to RUNTIME_FILES in scripts/stage-runtime.mjs, or remove the dependency on it.`,
      );
    }
  }
}

/**
 * Throws unless the staged node_modules holds every package the CLI's bundle
 * leaves external, and holds it for the workspaces it inlines too: npm installs
 * a version only one workspace takes under that workspace, which is not staged.
 */
function checkExternalPackages({ cli, workspaces, external }, install, outDir) {
  for (const name of external) {
    if (!existsSync(join(outDir, "node_modules", name, "package.json"))) {
      throw new Error(
        `the CLI's bundle loads ${name} from node_modules, which the production install does not hold. Add it to the dependencies of a package PRODUCTION_INSTALL in scripts/stage-runtime.mjs names.`,
      );
    }
    for (const { dir } of [cli, ...workspaces]) {
      const nested = `${dir}/node_modules/${name}`;
      if (existsSync(join(install, nested))) {
        throw new Error(
          `the production install holds ${nested}, a version of ${name} the CLI's bundle would not load. Declare the same version of ${name} in every package that depends on it.`,
        );
      }
    }
  }
}

/** Every link under `path`, found without following any. */
function findLinks(path) {
  const stats = lstatSync(path);
  if (stats.isSymbolicLink()) {
    return [{ link: path, written: readlinkSync(path) }];
  }
  if (!stats.isDirectory()) return [];
  return readdirSync(path).flatMap((entry) => findLinks(join(path, entry)));
}

/**
 * Lays out the runtime in `outDir`, a new folder: RUNTIME_FILES from
 * `checkout`, then node_modules from `installRoot`, which holds the production
 * install, with its links handled as `links` says.
 */
export function stageInstalledRuntime({
  checkout,
  installRoot,
  outDir,
  links = DEFAULT_LINK_HANDLING,
}) {
  mkdirSync(outDir);
  const copiedLinks = [];
  for (const path of RUNTIME_FILES) {
    copyFromCheckout(checkout, outDir, path);
    copiedLinks.push(...findLinks(join(outDir, path)));
  }
  if (links === "copy" && copiedLinks.length > 0) {
    const [{ link }] = copiedLinks;
    const shown = relative(outDir, link).split(sep).join("/");
    throw new Error(
      `${shown} is a link in a build folder, which a runtime staged by copying links cannot hold. Replace it with a copy of its target in the build, or remove it.`,
    );
  }
  const keptLinks = [...copiedLinks];
  const install = realpathSync.native(installRoot);
  const packages = cliBundlePackages(checkout);
  copyInstalled(join(install, "node_modules"), join(outDir, "node_modules"), {
    installRoot: install,
    outDir,
    links,
    keptLinks,
    omitted: new Set(
      [packages.cli, ...packages.workspaces].map(({ name }) =>
        join(install, "node_modules", name),
      ),
    ),
  });
  checkKeptLinks(outDir, keptLinks);
  checkExternalPackages(packages, install, outDir);
}

/**
 * Installs the production tree from `checkout` in a scratch folder, with the
 * Node.js release in `nodeDir` where one is named, and stages the runtime in
 * `outDir`, a new folder.
 */
export function stageRuntime({ checkout, outDir, links, nodeDir }) {
  if (existsSync(outDir)) {
    throw new Error(
      `${outDir} already exists. Name a folder that does not exist.`,
    );
  }
  // The native call expands a Windows 8.3 short name, which a runner's TEMP
  // path can hold, so the install root and its links' targets compare.
  const installRoot = realpathSync.native(
    mkdtempSync(join(tmpdir(), "alcove-runtime-install-")),
  );
  try {
    stageInstallInputs({ checkout, installRoot });
    installProductionTree(installRoot, nodeDir);
    stageInstalledRuntime({ checkout, installRoot, outDir, links });
  } finally {
    rmSync(installRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [checkout, outDir] = process.argv.slice(2);
  if (checkout === undefined || outDir === undefined) {
    console.error("Usage: node scripts/stage-runtime.mjs <checkout> <out-dir>");
    process.exit(1);
  }
  try {
    stageRuntime({ checkout: resolve(checkout), outDir: resolve(outDir) });
    console.log(`staged the runtime in ${outDir}`);
  } catch (error) {
    console.error(
      `stage-runtime: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
}
