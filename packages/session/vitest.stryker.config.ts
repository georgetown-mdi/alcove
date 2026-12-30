import { join } from "node:path";

import { configDefaults, defineConfig } from "vitest/config";

import { unitTestTimeoutMs } from "../core/vitest.config.ts";

// Vitest configuration for the mutation-testing leg ONLY
// (scripts/stryker-security.mjs); no other run loads it. Two constraints force
// a second config rather than a reuse of vitest.config.ts:
//
//   1. Stryker copies the repository into a sandbox and points vitest's `root`
//      at the sandbox ROOT, not at packages/core, so every glob here is written
//      repository-root-relative rather than package-relative.
//   2. vitest.config.ts declares its suites through a `projects` array, which
//      Stryker's vitest runner does not handle; the tiers are flattened here
//      into one include/exclude pair.
//
// The stress tier and the corpus files are excluded for the same reason
// `npm test` excludes them: they are slow, and a mutant reached outside any
// test re-executes every included test until one fails.

/**
 * Widens a test-name filter written with space-joined names to also match
 * vitest's `>`-joined full names.
 *
 * Stryker's vitest runner selects the tests for each mutant by setting
 * `testNamePattern` to its recorded test names, a `describe` title and the
 * test title joined by a space. Vitest 5 matches the pattern against the
 * full name joined by " > ", so without this every `describe`-nested test is
 * filtered out of every mutant run and kills nothing. Every space is
 * widened, since the pattern does not mark which one joins two titles; a
 * space inside a title can then over-select, never under-select.
 * scripts/stryker-security.test.mjs drives the plugin below through vitest's
 * Node API the way Stryker's runner does.
 */
function widenTestNamePattern(pattern: RegExp): RegExp {
  return new RegExp(pattern.source.replaceAll(" ", "(?: > | )"), pattern.flags);
}

// Stryker assigns the pattern to the resolved config before each mutant run,
// so the widening happens on assignment rather than once at startup.
const widenStrykerTestNamePattern = {
  name: "alcove-stryker-test-name-pattern",
  configureVitest({
    vitest,
  }: {
    vitest: { config: { testNamePattern?: RegExp } };
  }) {
    let pattern = vitest.config.testNamePattern;
    Object.defineProperty(vitest.config, "testNamePattern", {
      configurable: true,
      enumerable: true,
      get: () => pattern,
      set: (value: RegExp | undefined) => {
        pattern = value === undefined ? value : widenTestNamePattern(value);
      },
    });
  },
};

/**
 * Resolves `@alcove/<package>/<module>` to that package's source under the
 * vitest root. Stryker links the repository's `node_modules` into its sandbox,
 * and the links there lead back to the repository's own `packages/`, so without
 * this a mutant in a package other than core is never the code a test loads.
 */
const resolvePackagesInSandbox = {
  name: "alcove-stryker-sandbox-packages",
  enforce: "pre" as const,
  root: "",
  configResolved(config: { root: string }) {
    resolvePackagesInSandbox.root = config.root;
  },
  resolveId(source: string): string | undefined {
    const [, name, module] = /^@alcove\/([^/]+)\/(.+)$/.exec(source) ?? [];
    return name === undefined || module === undefined
      ? undefined
      : join(
          resolvePackagesInSandbox.root,
          "packages",
          name,
          "src",
          `${module}.ts`,
        );
  },
};

export default defineConfig({
  plugins: [widenStrykerTestNamePattern, resolvePackagesInSandbox],
  test: {
    // The packages that hold a mutated file, and core, whose tests drive them
    // through a whole exchange.
    include: [
      "packages/{core,session,file-sync,connection}/test/**/*.{test,spec}.?(c|m)[jt]s?(x)",
    ],
    exclude: [
      ...configDefaults.exclude,
      "packages/core/test/stress/**",
      "packages/core/test/corpus/**",
    ],
    // Flattening `projects` drops the unit project's timeout, which would
    // leave this run at vitest's 5 s default.
    testTimeout: unitTestTimeoutMs,
  },
});
