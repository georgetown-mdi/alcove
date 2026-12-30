import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    reporters: [
      "default",
      "../../scripts/lib/skippedLegReporter.mjs",
      "../../scripts/lib/jsonReportReporter.mjs",
    ],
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
          environment: "node",
          // `--expose-gc` for test/refusedPatternRetention.test.ts and the
          // retention case in test/sharedValueScreens.test.ts, which skip
          // themselves without a collector.
          execArgv: ["--expose-gc"],
          // Above vitest's 5 s default, so a heap measurement still finishes
          // when other suites share the machine.
          testTimeout: 15_000,
        },
      },
    ],
  },
});
