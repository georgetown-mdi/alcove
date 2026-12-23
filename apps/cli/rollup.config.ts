import { fileURLToPath } from "node:url";
import { defineConfig } from "rollup";

import resolve from "@rollup/plugin-node-resolve";
import commonjs from "@rollup/plugin-commonjs";
import json from "@rollup/plugin-json";
import typescript from "@rollup/plugin-typescript";

import { bundleNotices } from "../../scripts/lib/bundleNotices.mjs";
import {
  cliBundlePackages,
  isImportOf,
  refuseUninstalledImports,
} from "../../scripts/lib/cliBundle.mjs";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

// The workspace packages the CLI depends on are bundled from their built dist/,
// with whatever core's build already inlined there. Every other third-party
// package stays external, any subpath of one included:
// the native PSI addon (@openmined/psi.js/psi_native_node.js) finds its
// prebuilds/ relative to the installed package, which bundling would break.
const { external: externalPackages } = cliBundlePackages(repoRoot);
const external = (id: string): boolean => isImportOf(externalPackages, id);

// Fresh plugin instances per output so the two builds do not share plugin state.
const plugins = () => [
  resolve({
    preferBuiltins: true, // let Node built-ins (fs, path, etc.) be external
  }),
  commonjs(),
  json(),
  // tsconfig.rollup.json: see docs/notes/core-dist-cache-buildinfo.md.
  typescript({ tsconfig: "./tsconfig.rollup.json" }),
  refuseUninstalledImports(externalPackages),
  bundleNotices(),
];

export default defineConfig([
  {
    input: "src/index.ts",
    output: {
      file: "dist/index.js",
      format: "cjs", // CLI = CommonJS for Node
      banner: "#!/usr/bin/env node", // shebang for execution
    },
    external,
    plugins: plugins(),
  },
  {
    // The PSI crypto worker: a separate CJS entry emitted beside dist/index.js so
    // worker_threads can spawn it at runtime, with its own copy of the workspace
    // code it uses, since a worker thread shares no module with its host. It
    // carries no shebang (it is spawned as a worker, never run directly).
    input: "src/psiWorker.worker.ts",
    output: {
      file: "dist/psiWorker.worker.js",
      format: "cjs",
    },
    external,
    plugins: plugins(),
  },
]);
