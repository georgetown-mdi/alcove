// The Rollup plugin that turns TypeScript into JavaScript one module at a time,
// as Node, tsx and vitest do, wherever the module lies: the CLI's bundle
// (apps/cli/rollup.config.mjs) and the services' (serviceBundle.mjs) hold
// modules of several workspaces. An import used only as a type is dropped, since
// apps/cli does not mark each one. It checks no type; `npm run typecheck` does.

import ts from "typescript";

export const transpileTypeScript = {
  name: "transpile-typescript",
  transform(code, id) {
    if (!id.endsWith(".ts")) return null;
    const { outputText } = ts.transpileModule(code, {
      fileName: id,
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        allowImportingTsExtensions: true,
      },
    });
    return { code: outputText, map: null };
  },
};
