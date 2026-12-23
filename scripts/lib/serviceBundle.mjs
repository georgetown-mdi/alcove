// The Rollup build of a service that ships as one file: the relay host's
// signaling broker and WebSocket relay (scripts/pack-relay-host.mjs) and the
// SFTP relay's image (packages/sftp-relay/Dockerfile). The file holds the
// standalone runner with every module it reaches, the workspace sources and
// `ws` included, and imports Node's own modules alone, so it runs where there
// is no node_modules. Each service listens on the internet, so a package its
// file holds is one an advisory can force a redeploy over: the build refuses
// any but BUNDLED_PACKAGES. The license text of each package it holds is at
// its head.

import { isBuiltin } from "node:module";

import commonjs from "@rollup/plugin-commonjs";
import { nodeResolve } from "@rollup/plugin-node-resolve";
import ts from "typescript";

import { bundleNotices, chunkNotices } from "./bundleNotices.mjs";

/** The third-party packages a service's file may hold. */
export const BUNDLED_PACKAGES = ["ws"];

// Each TypeScript module is transpiled on its own, as tsx and vitest do; `npm
// run typecheck` is what checks the types.
const transpileTypeScript = {
  name: "transpile-typescript",
  transform(code, id) {
    if (!id.endsWith(".ts")) return null;
    const { outputText } = ts.transpileModule(code, {
      fileName: id,
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        verbatimModuleSyntax: true,
        allowImportingTsExtensions: true,
      },
    });
    return { code: outputText, map: null };
  },
};

// Rollup only warns on an import it cannot resolve, and the file then fails at
// start.
const refuseOtherPackages = {
  name: "refuse-other-packages",
  generateBundle(_options, bundle) {
    for (const file of Object.values(bundle)) {
      if (file.type !== "chunk") continue;
      const imported = [...file.imports, ...file.dynamicImports].filter(
        (id) => !(id in bundle) && !isBuiltin(id),
      );
      if (imported.length > 0) {
        this.error(
          `${file.fileName} imports ${imported.sort().join(", ")}, which is not one of Node's own modules and is not installed where the file runs.`,
        );
      }
      const held = chunkNotices(file.moduleIds)
        .map(({ name }) => name)
        .filter((name) => !BUNDLED_PACKAGES.includes(name));
      if (held.length > 0) {
        this.error(
          `${file.fileName} holds ${held.join(", ")}; a service's file may hold ${BUNDLED_PACKAGES.join(", ")} and this repository's own modules alone. Import from @alcove/core through the entry point the service's lint rule names.`,
        );
      }
    }
  },
};

/**
 * The Rollup config, for the `rollup.config.mjs` of a service's workspace,
 * that builds its `src/standalone.ts` into `dist/<fileName>`.
 */
export const serviceBundle = (fileName) => ({
  input: "src/standalone.ts",
  output: { file: `dist/${fileName}`, format: "es" },
  external: (id) => isBuiltin(id),
  plugins: [
    transpileTypeScript,
    nodeResolve({ preferBuiltins: true, exportConditions: ["node"] }),
    commonjs(),
    bundleNotices(),
    refuseOtherPackages,
  ],
});
