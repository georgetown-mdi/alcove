import { configDefaults, defineConfig } from "vitest/config";

import { unitTestTimeoutMs } from "./vitest.config.mts";

// Vitest configuration for mutation testing the CLI (apps/cli/stryker.config.mjs)
// only. Stryker roots vitest at the sandbox ROOT, so globs are
// repository-root-relative, and the `projects` array of vitest.config.mts is
// flattened to the unit tier, the one tier that needs no SFTP server or broker.

// Mirrors packages/core/vitest.stryker.config.ts, which says why nested tests
// kill nothing without it.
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
        pattern =
          value === undefined
            ? value
            : new RegExp(
                value.source.replaceAll(" ", "(?: > | )"),
                value.flags,
              );
      },
    });
  },
};

export default defineConfig({
  plugins: [widenStrykerTestNamePattern],
  test: {
    include: ["apps/cli/test/unit/**/*.{test,spec}.?(c|m)[jt]s?(x)"],
    // Carry every setup file the unit project runs: a reporter one test leaves
    // behind fails the next file's fd 3 assertion.
    setupFiles: [
      "apps/cli/test/terminalFailureReporter.setup.ts",
      "apps/cli/test/signingFolder.setup.ts",
    ],
    // Flattening `projects` drops the unit project's timeout, which would
    // leave this run at vitest's 5 s default.
    testTimeout: unitTestTimeoutMs,
    // Stryker's vitest runner forces the threads pool, where process.chdir
    // and process.umask throw and a worker's os.homedir() ignores a changed
    // process.env.HOME. Each file below calls chdir or umask, except
    // atSignRefs.test.ts, which points HOME at a temp dir for tilde
    // expansion; none imports src/commands/accept.ts. acceptLayout.test.ts
    // reaches accept.ts, so it stays and skips its one chdir test off the
    // main thread.
    exclude: [
      ...configDefaults.exclude,
      "apps/cli/test/unit/commands/fingerprint.test.ts",
      "apps/cli/test/unit/commands/logLevelImportTimeLoggers.test.ts",
      "apps/cli/test/unit/commands/stdoutPurity.test.ts",
      "apps/cli/test/unit/commands/termsUpdate.test.ts",
      "apps/cli/test/unit/fileUtils.test.ts",
      "apps/cli/test/unit/onlineBootstrap.test.ts",
      "apps/cli/test/unit/resultFile.test.ts",
      "apps/cli/test/unit/util/atSignRefs.test.ts",
      "apps/cli/test/unit/util/cli.test.ts",
    ],
  },
});
