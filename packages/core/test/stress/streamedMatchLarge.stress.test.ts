import { streamedMatchLargeTest } from "./streamedMatchLarge.case.ts";

// The joiner's streamed match on the WebAssembly engine, against a setup at
// the per-set maximum; streamedMatchLarge.case.ts has the round and its
// variables. The response is a quarter of the maximum: at the maximum the
// match alone takes 6 to 9 hours on a hosted runner, whose jobs end at six.
// The time is the response's, one unmasking an element; the setup sets the
// memory, and the case adds what the pairs not made would take. The native
// file matches the response at the maximum. The limits' derivation is at this
// file's WEEKLY_MINUTES entry in scripts/list-stress-jobs.mjs.

streamedMatchLargeTest({
  backend: "wasm",
  responseElements: 2 ** 22,
  generateTimeoutMs: 145 * 60_000,
  matchTimeoutMs: 195 * 60_000,
});
