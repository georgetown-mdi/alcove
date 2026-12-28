import { MAX_PSI_DECODE_ELEMENTS } from "@alcove/connection/frameSize";

import { streamedMatchLargeTest } from "./streamedMatchLarge.case.ts";

// The joiner's streamed match on the native addon, setup and response both at
// the per-set maximum; streamedMatchLarge.case.ts has the round and its
// variables. The limits' derivation is at this file's WEEKLY_MINUTES entry in
// scripts/list-stress-jobs.mjs.

streamedMatchLargeTest({
  backend: "native",
  responseElements: MAX_PSI_DECODE_ELEMENTS,
  generateTimeoutMs: 225 * 60_000,
  matchTimeoutMs: 110 * 60_000,
});
