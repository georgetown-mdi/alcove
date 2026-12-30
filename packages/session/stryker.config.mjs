// Stryker configuration for the mutation-testing leg over the
// security-bearing files of `@alcove/session`, `@alcove/file-sync` and
// `@alcove/connection`, run by scripts/stryker-security.mjs
// (`npm run test:mutation`) and nightly by
// .github/workflows/nightly_mutation.yaml.
//
// The runner reads BOTH exports: `scoreFloors` below is the corpus -- its keys
// are what gets mutated and each value is that file's committed floor -- and the
// default export is the Stryker configuration itself. Widening the corpus to
// another file is one line in scoreFloors, whose floor is the score that file
// measures when it is added.
//
// Every path here is repository-root-relative: Stryker runs from the repository
// root so its vitest runner resolves vitest through the root package.json.

// Per-file mutation-score floors, in whole percent, measured on the commit that
// set them and rounded down. A floor is RAISED when tests are added that raise
// the score; it is never lowered to make a red leg green -- a drop is the
// finding the leg exists to report. Chasing the number itself is not the goal:
// most survivors these floors sit above are error-message text and private
// bookkeeping flags with no external observer, which a test can only pin by
// asserting the text.
export const scoreFloors = {
  "packages/session/src/auth.ts": 92,
  "packages/file-sync/src/abortMarker.ts": 94,
  "packages/connection/src/chunkedAead.ts": 100,
  "packages/connection/src/envelopeSize.ts": 100,
  "packages/session/src/encryptedMessageConnection.ts": 99,
};

export default {
  packageManager: "npm",
  testRunner: "vitest",
  vitest: {
    configFile: "packages/session/vitest.stryker.config.ts",
    // Runs only the test files whose imports reach a mutated file. A file
    // that reaches none cannot tell a mutant from the original, and many of
    // the slow PSI masking tests are in such files.
    related: true,
  },
  mutate: Object.keys(scoreFloors),
  // Per-mutant test selection from the dry-run coverage, rather than every
  // related test per mutant.
  coverageAnalysis: "perTest",
  // A mutant's covering tests run in seconds; a mutant that reaches two
  // minutes is a hang, not a slow test.
  timeoutMS: 120000,
  timeoutFactor: 3,
  // The dry run is one serial pass of the related test files, five and a half
  // minutes on a busy 10-core machine on 2026-12-23. Stryker's default cap for
  // it is five.
  dryRunTimeoutMinutes: 15,
  reporters: ["clear-text", "progress", "html", "json"],
  // No `thresholds.break`: Stryker's thresholds are whole-run, and the gate
  // here is per file. scripts/stryker-security.mjs enforces scoreFloors against
  // the JSON report instead.
};
