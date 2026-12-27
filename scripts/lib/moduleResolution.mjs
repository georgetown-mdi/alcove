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
 * The compiler options of the tsconfig `name` in `dir`, relative to `root`,
 * merged as tsc merges them.
 */
export function compilerOptions(root, dir, name = "tsconfig.json") {
  const file = resolve(root, dir, name);
  const { config = {} } = ts.readConfigFile(file, ts.sys.readFile);
  // Only the options are read, so no `include` glob is expanded.
  const host = { ...ts.sys, readDirectory: () => [] };
  return ts.parseJsonConfigFileContent(config, host, dirname(file)).options;
}

/**
 * The folders the `paths` of the tsconfig at `tsconfig` point into, its own or
 * inherited by `extends`, each relative to `root`, which holds no symlink.
 */
export function pathsFolders(root, tsconfig) {
  const options = compilerOptions(
    root,
    posix.dirname(tsconfig),
    posix.basename(tsconfig),
  );
  const base = options.baseUrl ?? options.pathsBasePath;
  return Object.values(options.paths ?? {})
    .flat()
    .map((target) => {
      // The appended character keeps a folder ending in `/` as the dirname.
      const file = `${target.split("*")[0]}_`;
      const folder = posix.dirname(posix.join(slashed(base), file));
      return posix.relative(slashed(root), folder);
    });
}
