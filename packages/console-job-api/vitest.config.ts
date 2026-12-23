import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The sources and tests import `@alcove/core` and `@alcove/cli-contract`,
    // which resolve to their built dists, and no `pretest` rebuilds them: the
    // guard fails the run before any test when either is missing or stale.
    globalSetup: ["../../scripts/lib/distFreshness.mjs"],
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
        },
      },
    ],
  },
});
