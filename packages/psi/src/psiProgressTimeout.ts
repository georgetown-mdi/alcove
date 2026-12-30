import { PSI_CHUNK_MAX_ELEMENTS } from "./internal/psiChunks.ts";

/**
 * The longest gap measured between two progress reports of a PSI operation,
 * in milliseconds an element of the largest chunk, rounded up. It was measured
 * in a browser answering a request on four WebAssembly workers at once. Its
 * cause was not traced, so the whole gap is counted against one chunk
 * (docs/spec/SINGLE_PASS_CEILING.md, "How the timeout is sized").
 */
export const PSI_REPORT_GAP_MS_PER_ELEMENT = 2.68;

/**
 * How long a PSI worker may report no progress before the run fails as if it
 * had stopped: four times the longest measured gap, counted over the largest
 * chunk a worker masks between two reports, rounded up to a minute.
 */
export const PSI_PROGRESS_TIMEOUT_MS =
  Math.ceil(
    (4 * PSI_REPORT_GAP_MS_PER_ELEMENT * PSI_CHUNK_MAX_ELEMENTS) / 60_000,
  ) * 60_000;
