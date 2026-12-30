import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    reporters: [
      "default",
      "../../scripts/lib/skippedLegReporter.mjs",
      "../../scripts/lib/jsonReportReporter.mjs",
    ],
    silent: "passed-only",
    coverage: {
      provider: "v8",
      reporter: ["text", "html", "lcov"],
      include: ["src/**"],
    },
    projects: [
      {
        test: {
          name: "unit",
          include: ["test/**/*.test.ts"],
          exclude: [...configDefaults.exclude, "test/stress/**"],
          environment: "node",
          // `--expose-gc` for test/refusedPatternRetention.test.ts and the
          // retention cases in test/sharedValueScreens.test.ts and
          // test/standardization.test.ts, which skip themselves without a
          // collector.
          execArgv: ["--expose-gc"],
          // Above vitest's 5 s default, so a heap measurement still finishes
          // when other suites share the machine.
          testTimeout: 15_000,
        },
      },
      {
        test: {
          name: "stress",
          include: ["test/stress/**/*.test.ts"],
          environment: "node",
          // One file at a time: a file claims up to several GB, and some report
          // their own peak RSS.
          fileParallelism: false,
          testTimeout: 300_000,
          hookTimeout: 300_000,
        },
      },
    ],
  },
});
