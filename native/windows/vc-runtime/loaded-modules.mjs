// Loads the PSI engine's addon from a Windows tree or install, and checks that
// Windows took the Visual C++ runtime from the addon's own folder there. Run
// with that install's node.exe:
//
//   <install>\node\node.exe native\windows\vc-runtime\loaded-modules.mjs <install>
//
// A machine that has the runtime in System32 loads the addon either way, so the
// check reads the running process's own list of loaded modules, and fails when
// a file files.json names did not come from the addon's folder, or when any
// other Visual C++ runtime file came from elsewhere. It prints every module.
//
// Exit 0 on success, 1 on any failure.

import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join, win32 } from "node:path";
import { fileURLToPath } from "node:url";

/** The file name of the engine's Windows addon. */
export const ADDON_FILE = "node.napi.node";

const VC_RUNTIME_FILE =
  /^(?:concrt|msvcp|msvcr|vcamp|vccorlib|vcomp|vcruntime)\d+.*\.dll$/i;

/** The Visual C++ runtime files the tree ships beside the addon. */
export function vcRuntimeFiles() {
  return JSON.parse(
    readFileSync(new URL("files.json", import.meta.url), "utf8"),
  ).files;
}

const fileName = (path) => win32.basename(path).toLowerCase();

/** Whether `path` names a file of the Visual C++ runtime. */
export const isVcRuntimeFile = (path) => VC_RUNTIME_FILE.test(fileName(path));

/**
 * What is wrong with where a process's modules came from, one line each, given
 * the full paths of the modules it has loaded, the install folder, and the
 * runtime files that must come from the addon's folder.
 */
export function vcRuntimeProblems(modules, install, files) {
  const addon = modules.find((path) => fileName(path) === ADDON_FILE);
  if (addon === undefined) return [`${ADDON_FILE} is not loaded.`];
  const fromInstall = win32.relative(install, addon);
  if (win32.isAbsolute(fromInstall) || fromInstall.startsWith("..")) {
    return [`${addon} is loaded, which is not in ${install}.`];
  }
  const folder = win32.dirname(addon);
  const loaded = modules.filter(isVcRuntimeFile);
  const missing = files.filter(
    (name) => !loaded.some((path) => fileName(path) === name.toLowerCase()),
  );
  const elsewhere = loaded.filter(
    (path) => win32.relative(folder, win32.dirname(path)) !== "",
  );
  return [
    ...missing.map((name) => `${name} is not loaded.`),
    ...elsewhere.map((path) => `${path} is loaded, which is not in ${folder}.`),
  ];
}

async function main(folder) {
  const install = realpathSync.native(folder);
  const require = createRequire(join(install, "app", "package.json"));
  let loadError;
  try {
    await require("@openmined/psi.js/psi_native_node.js")();
  } catch (error) {
    loadError = error;
  }
  // The report otherwise looks up the name of each network peer.
  process.report.excludeNetwork = true;
  const modules = process.report.getReport().sharedObjects;
  console.log(`Modules loaded in ${process.execPath}:`);
  for (const path of modules) console.log(`  ${path}`);
  if (loadError !== undefined) {
    throw new Error(
      `the PSI engine addon did not load from ${install}: ${loadError.code ?? loadError.name}, ${loadError.message}`,
    );
  }
  // A path can hold an 8.3 short name, which the native call expands.
  const compared = modules
    .filter((path) => isVcRuntimeFile(path) || fileName(path) === ADDON_FILE)
    .map((path) => realpathSync.native(path));
  const problems = vcRuntimeProblems(compared, install, vcRuntimeFiles());
  if (problems.length > 0) {
    throw new Error(
      `the Visual C++ runtime did not come from the install:\n  ${problems.join("\n  ")}`,
    );
  }
  console.log(
    `The PSI engine addon loaded with the Visual C++ runtime of ${install}.`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [folder] = process.argv.slice(2);
    if (folder === undefined) {
      throw new Error("usage: node.exe loaded-modules.mjs <install-folder>");
    }
    await main(folder);
  } catch (error) {
    console.error(
      `loaded-modules: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
}
