import { PSI_CHUNK_MAX_ELEMENTS } from "./psiChunks.ts";

/**
 * The longest gap measured between two progress reports of a PSI operation,
 * in milliseconds an element of one worker's chunk, rounded up. It was
 * measured in a browser running four WebAssembly workers at once
 * (docs/spec/PROTOCOL.md, "The progress timeout").
 */
export const PSI_REPORT_GAP_MS_PER_ELEMENT = 1.98;

/**
 * How long a PSI worker may report no progress before the run fails as if it
 * had stopped: four times the longest measured gap over the largest chunk a
 * worker masks between two reports, rounded up to a minute.
 */
export const PSI_PROGRESS_TIMEOUT_MS =
  Math.ceil(
    (4 * PSI_REPORT_GAP_MS_PER_ELEMENT * PSI_CHUNK_MAX_ELEMENTS) / 60_000,
  ) * 60_000;
