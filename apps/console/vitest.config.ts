import { defineConfig } from "vitest/config";

// Each project resolves an import through the tsconfig.json nearest the file
// that writes it, so the page's aliases resolve in test/serverAndPage and in
// the page's own source, and nowhere else.
const resolve = { tsconfigPaths: true };

export default defineConfig({
  test: {
    // The dist guard fails the run when the built @alcove/core or
    // @alcove/cli-contract these suites import is older than its sources. The
    // reporter names every skipped test at the end of the run.
    globalSetup: [
      "../../scripts/lib/realTmpdir.mjs",
      "../../scripts/lib/distFreshness.mjs",
    ],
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
          include: ["test/unit/**/*.test.ts", "test/serverAndPage/*.test.ts"],
          environment: "node",
          // Above the default so a CPU-bound case still finishes when other
          // suites share the machine.
          testTimeout: 10_000,
        },
        resolve,
      },
      {
        test: {
          name: "interop",
          include: [
            "test/interop/**/*.test.ts",
            "test/serverAndPage/interop/**/*.test.ts",
          ],
          environment: "node",
          // A test here is a whole exchange with the built CLI: a rendezvous, a
          // key exchange, and a round per linkage key. The real deadlines are
          // the ones each file sets.
          testTimeout: 180_000,
          globalSetup: ["../../packages/testkit/src/requireCliBuild.ts"],
        },
        resolve,
      },
    ],
  },
});
