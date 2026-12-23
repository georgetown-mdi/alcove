import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The certificate guard fails a CI run in which the HTTPS legs would skip.
    globalSetup: ["./test/requireLoopbackTlsCert.ts"],
    reporters: [
      "default",
      "../../scripts/lib/skippedLegReporter.mjs",
      "../../scripts/lib/jsonReportReporter.mjs",
    ],
    projects: [
      {
        test: {
          name: "unit",
          include: ["test/**/*.test.ts"],
          environment: "node",
          // Above the default so a CPU-bound case still finishes when other
          // suites share the machine.
          testTimeout: 10_000,
        },
      },
    ],
  },
});
