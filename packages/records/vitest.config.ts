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
