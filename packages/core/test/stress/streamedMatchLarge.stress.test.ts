import { streamedMatchLargeTest } from "./streamedMatchLarge.case.ts";

// The WebAssembly match against a setup at the per-set maximum. The response
// is a quarter of the maximum: a full one takes 6 to 9 hours to match on a
// hosted runner, whose jobs end at six. The native file matches a full one.
// The limits' derivation is at this file's WEEKLY_MINUTES entry in
// scripts/list-stress-jobs.mjs.

streamedMatchLargeTest({
  backend: "wasm",
  responseElements: 2 ** 22,
  generateTimeoutMs: 145 * 60_000,
  matchTimeoutMs: 195 * 60_000,
});
