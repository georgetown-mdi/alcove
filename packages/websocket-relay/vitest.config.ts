import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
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
          // `--expose-gc` for test/queuedMessageOverhead.test.ts, which
          // measures memory across collections. It exposes `globalThis.gc`
          // and changes no collection behavior.
          execArgv: ["--expose-gc"],
        },
      },
    ],
  },
});
