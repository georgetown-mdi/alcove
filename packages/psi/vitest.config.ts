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
          exclude: [
            ...configDefaults.exclude,
            "test/stress/**",
            "test/corpus/**",
          ],
          environment: "node",
          // `--expose-gc` for test/wordListGrowth.test.ts, which measures held
          // memory and skips that without a collector.
          execArgv: ["--expose-gc"],
          testTimeout: 15_000,
        },
      },
      {
        // Slow, exhaustive sweeps, run in CI and not by a default local run.
        test: {
          name: "corpus",
          include: ["test/corpus/**/*.test.ts"],
          execArgv: ["--expose-gc"],
          environment: "node",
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
