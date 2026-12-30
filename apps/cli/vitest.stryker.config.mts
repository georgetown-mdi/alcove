import { defineConfig } from "vitest/config";

import { unitTestTimeoutMs } from "./vitest.config.mts";

// Vitest configuration for mutation testing the CLI (apps/cli/stryker.config.mjs)
// only. Stryker roots vitest at the sandbox ROOT, so globs are
// repository-root-relative, and the `projects` array of vitest.config.mts is
// flattened to the unit tier, the one tier that needs no SFTP server or broker.

// Mirrors packages/session/vitest.stryker.config.ts, which says why nested tests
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

// Stryker's vitest runner forces the threads pool, where process.chdir and
// process.umask throw and a worker's os.homedir() ignores a changed
// process.env.HOME. The unit tier does all three, in accept.ts's own test files
// among others, so this run uses the forks pool the unit project uses.
const runInForksPool = {
  name: "alcove-stryker-forks-pool",
  configureVitest({ vitest }: { vitest: { config: { pool: string } } }) {
    vitest.config.pool = "forks";
  },
};

export default defineConfig({
  plugins: [widenStrykerTestNamePattern, runInForksPool],
  test: {
    include: ["apps/cli/test/unit/**/*.{test,spec}.?(c|m)[jt]s?(x)"],
    globalSetup: ["scripts/lib/realTmpdir.mjs"],
    // Carry every setup file the unit project runs: a reporter one test leaves
    // behind fails the next file's fd 3 assertion.
    setupFiles: [
      "apps/cli/test/stderrAsConsole.setup.ts",
      "apps/cli/test/terminalFailureReporter.setup.ts",
      "apps/cli/test/signingFolder.setup.ts",
    ],
    // Flattening `projects` drops the unit project's timeout, which would
    // leave this run at vitest's 5 s default.
    testTimeout: unitTestTimeoutMs,
  },
});
