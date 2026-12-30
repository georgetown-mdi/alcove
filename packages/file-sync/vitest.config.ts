import { defineConfig } from "vitest/config";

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
          environment: "node",
          testTimeout: 15_000,
        },
      },
    ],
  },
});
