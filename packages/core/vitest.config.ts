import { configDefaults, defineConfig } from "vitest/config";

/**
 * The unit and corpus projects' per-test timeout, above vitest's 5 s default
 * so a WASM round or heap measurement still finishes when other suites share
 * the machine. vitest.stryker.config.ts applies it to the mutation leg's run
 * of the same tests.
 */
export const unitTestTimeoutMs = 15_000;

/**
 * The slow, exhaustive sweeps: the `corpus` project runs them and `unit`
 * leaves them out. A file here runs in CI, not in a default local run.
 */
export const corpusTestFiles = [
  "test/linkageQualityCorpus.test.ts",
  "test/psi/cascadeCandidateSetCorpus.test.ts",
  "test/psi/largestPairingDifferential.test.ts",
  "test/psi/largestPairingDifferentialSinglePass.test.ts",
  "test/psi/shardedPsiEngineDifferential.test.ts",
];

export default defineConfig({
  test: {
    // Run-level, not per-project: the reporter names every skipped test at the
    // end of the run, so a leg that quietly stopped running is visible rather
    // than folded into a count, for every project below and every one added
    // later. No dist guard beside it -- `pretest` rebuilds, these suites import
    // src rather than the built package, and the one that reads the built
    // package guards its own freshness.
    reporters: [
      "default",
      "../../scripts/lib/skippedLegReporter.mjs",
      "../../scripts/lib/jsonReportReporter.mjs",
    ],
    // Coverage is an informational REPORT, produced on demand by `npm run
    // coverage` (see package.json), never a gate: there is deliberately NO
    // `thresholds` line. A blanket "N% or the build fails" bar rewards vanity
    // tests that raise the number without raising confidence; any future gating
    // stays diff-scoped to this package (see CONTRIBUTING.md, Coverage).
    coverage: {
      provider: "v8",
      // text -> terminal summary; html + lcov -> browsable/tooling report
      // under coverage/.
      reporter: ["text", "html", "lcov"],
      // Confine the denominator to product source: the test/ suite, fixtures,
      // and this config are all siblings of src/, so scoping include here keeps
      // them out of the report without a per-file exclude list.
      include: ["src/**"],
    },
    projects: [
      {
        test: {
          name: "unit",
          include: ["test/**/*.{test,spec}.?(c|m)[jt]s?(x)"],
          // `--expose-gc` for the suites that measure a heap delta
          // (test/connection/binaryPackRetention.test.ts and
          // test/config/refusedPatternRetention.test.ts, which skip themselves
          // without a collector). It exposes `globalThis.gc` and changes no
          // collection behavior, so the rest of the project is unaffected.
          execArgv: ["--expose-gc"],
          // Keep the stress tier and the corpus files out of the default run:
          // `npm run test:stress` and `npm run test:corpus` run them. Extend
          // (not replace) vitest's defaults so node_modules/dist stay excluded.
          exclude: [
            ...configDefaults.exclude,
            "test/stress/**",
            ...corpusTestFiles,
          ],
          testTimeout: unitTestTimeoutMs,
        },
      },
      {
        test: {
          name: "corpus",
          include: corpusTestFiles,
          execArgv: ["--expose-gc"],
          testTimeout: unitTestTimeoutMs,
        },
      },
      {
        test: {
          name: "stress",
          include: ["test/stress/**/*.{test,spec}.?(c|m)[jt]s?(x)"],
          // One file at a time: each file claims several GB and reports its own peak RSS.
          fileParallelism: false,
          // Large PSI rounds run for tens of seconds at the default sizes; the
          // 5s default would flake. Headroom here also lets a tuned-up run
          // (raised PSI_STRESS_N / PSI_STRESS_E2E_N) finish without flaking.
          testTimeout: 300_000,
          hookTimeout: 300_000,
        },
      },
    ],
  },
});
