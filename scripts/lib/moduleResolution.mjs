// Where TypeScript places an import specifier, for the checks here that follow an
// import to its file.

import { dirname, posix, resolve } from "node:path";

import ts from "typescript";

const slashed = (path) => path.split("\\").join("/").replace(/\/$/, "");

/**
 * A function placing a specifier written in `from`, a path relative to `root`,
 * where TypeScript resolves it under the compiler `options`: the file's path
 * relative to `root`, or undefined. `root` holds no symlink.
 */
export function moduleResolver(root, options, host = ts.sys) {
  const base = slashed(root);
  const cache = ts.createModuleResolutionCache(base, (name) => name, options);
  return (specifier, from) => {
    const { resolvedModule } = ts.resolveModuleName(
      specifier,
      posix.join(base, from),
      options,
      host,
      cache,
    );
    return (
      resolvedModule && posix.relative(base, resolvedModule.resolvedFileName)
    );
  };
}

/**
 * The compiler options of the tsconfig.json in `dir`, relative to `root`, merged
 * as tsc merges them.
 */
export function compilerOptions(root, dir) {
  const file = resolve(root, dir, "tsconfig.json");
  const { config = {} } = ts.readConfigFile(file, ts.sys.readFile);
  // Only the options are read, so no `include` glob is expanded.
  const host = { ...ts.sys, readDirectory: () => [] };
  return ts.parseJsonConfigFileContent(config, host, dirname(file)).options;
}
