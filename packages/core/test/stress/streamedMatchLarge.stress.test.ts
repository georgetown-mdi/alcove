import { streamedMatchLargeTest } from "./streamedMatchLarge.case.ts";

// The joiner's streamed match on the WebAssembly engine at the per-set
// maximum; streamedMatchLarge.case.ts has the round and its variables. The
// hosted-runner measurement and the limits derived from it are at this
// file's WEEKLY_MINUTES entry in scripts/list-stress-jobs.mjs.

streamedMatchLargeTest({
  backend: "wasm",
  generateTimeoutMs: 50 * 60_000,
  matchTimeoutMs: 220 * 60_000,
});
