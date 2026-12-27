// Loads the PSI engine's addon from an assembled tree or an install, and prints
// every module the process has loaded. Run with that copy's own node.exe:
//
//   <install>\node\node.exe native\windows\installer\load-engine.mjs <install>
//
// An exchange falls back to WebAssembly when the addon does not load, so no
// exchange shows that it does. Alcove ships no Visual C++ runtime file, and a
// machine that has its own hides that node.exe or the addon needs one, so the
// load fails when such a file is among the modules.

import { createRequire } from "node:module";
import { join } from "node:path";

const VC_RUNTIME_FILE =
  /[\\/](?:concrt|msvcp|msvcr|vcamp|vccorlib|vcomp|vcruntime)\d[^\\/]*$/i;

const [install] = process.argv.slice(2);
if (install === undefined) {
  throw new Error("usage: node.exe load-engine.mjs <install-folder>");
}
const require = createRequire(join(install, "app", "package.json"));
await require("@openmined/psi.js/psi_native_node.js")();

// The report otherwise looks up the name of each network peer.
process.report.excludeNetwork = true;
const modules = process.report.getReport().sharedObjects;
console.log(modules.join("\n"));
const runtime = modules.filter((path) => VC_RUNTIME_FILE.test(path));
if (runtime.length > 0) {
  throw new Error(
    `node.exe or the PSI engine addon needs Visual C++ runtime files, which Alcove does not ship: ${runtime.join(", ")}`,
  );
}
