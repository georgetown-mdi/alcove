// What the CLI's rollup bundle holds and what it leaves for node_modules, read
// from the package.json files: a dependency on a folder of this repository is
// a workspace the bundle inlines, and every other dependency, of the CLI or of
// a workspace it inlines, stays external and is installed beside the bundle,
// but for INLINED_PACKAGES.
// apps/cli/rollup.config.mjs builds with this and scripts/stage-runtime.mjs
// stages the runtime with it. Imports only Node's own modules: the image
// builders copy it alone.

import { readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join, posix } from "node:path";

/** The CLI's workspace folder, relative to the repository root. */
export const CLI_WORKSPACE = "apps/cli";

/**
 * The third-party packages the bundle carries. Node loads canonicalize, a
 * CommonJS package, for a `require` of it as a module namespace, which the
 * bundle's own import would call as a function and fail:
 * docs/spec/THIRD_PARTY_CODE.md, "Inlined dependencies and their remediation
 * path".
 */
export const INLINED_PACKAGES = ["canonicalize"];

// A `file:` dependency on a folder, not on a vendored tarball.
const FOLDER_SPEC = /^file:(?!.*\.tgz$)/;

const readManifest = (root, dir) =>
  JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8"));

/**
 * The packages the CLI's bundle is built from, in the checkout at `root`:
 * `cli`, its own workspace; `workspaces`, those it inlines; and `external`,
 * the third-party dependencies of all of those, sorted, which the install must
 * hold. {@link INLINED_PACKAGES} are not among them.
 */
export function cliBundlePackages(root) {
  const workspaces = new Map();
  const external = new Set();
  const visit = (dir) => {
    const manifest = readManifest(root, dir);
    for (const [name, spec] of Object.entries(manifest.dependencies ?? {})) {
      if (!FOLDER_SPEC.test(spec)) {
        if (!INLINED_PACKAGES.includes(name)) external.add(name);
      } else if (!workspaces.has(name)) {
        const target = posix.join(dir, spec.replace(FOLDER_SPEC, ""));
        workspaces.set(name, { name, dir: target });
        visit(target);
      }
    }
    return manifest.name;
  };
  const name = visit(CLI_WORKSPACE);
  return {
    cli: { name, dir: CLI_WORKSPACE },
    workspaces: [...workspaces.values()],
    external: [...external].sort(),
  };
}

/** Whether `id` names a package in `names` or a subpath of one. */
export const isImportOf = (names, id) =>
  names.some((name) => id === name || id.startsWith(`${name}/`));

/**
 * The Rollup plugin that fails the build on an import left in the output that
 * is neither a Node module nor a package in `external`. Rollup itself only
 * warns on an import it cannot resolve, and the bundle then fails at start.
 */
export function refuseUninstalledImports(external) {
  return {
    name: "refuse-uninstalled-imports",
    generateBundle(_options, bundle) {
      const refused = new Set(
        Object.values(bundle)
          .flatMap((file) =>
            file.type === "chunk"
              ? [...file.imports, ...file.dynamicImports]
              : [],
          )
          .filter(
            (id) =>
              !(id in bundle) && !isBuiltin(id) && !isImportOf(external, id),
          ),
      );
      if (refused.size === 0) return;
      this.error(
        `the CLI bundle imports ${[...refused].sort().join(", ")}, which it neither holds nor finds installed at run time. For a workspace package, import a path its package.json exports. For any other, add it to the dependencies of the package that imports it and run npm install.`,
      );
    },
  };
}
