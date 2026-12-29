import { InternalConsistencyError } from "@alcove/errors/errors";

// Splitting one PSI crypto operation into chunks. The engine (psiEngine.ts)
// uses it to report a processed count part-way through an operation the
// library would otherwise run as one blocking call; the sharded engine
// (shardedPsiEngine.ts) splits a request or a response across parallel
// engines built from one key the same way. A request holds its points in
// input order, and a response its points in the request's order, so the
// chunk results concatenate; a setup is sorted once over the whole set.
// test/psi/psiEngineChunkIdentity.test.ts pins the identity on every backend
// the platform has.

/** A contiguous slice of a value or element list, covered by one chunk. */
export interface PsiChunkRange {
  readonly start: number;
  readonly end: number;
}

/**
 * The smallest set a chunk may cover. The native addon parallelises one call
 * across threads only above a per-thread input floor of its own, below which
 * a chunk runs single-threaded and throws that parallelism away; this value
 * holds every chunk well clear of that floor. A set at or below it therefore
 * takes exactly one chunk and runs the single call it always ran.
 */
export const PSI_CHUNK_MIN_ELEMENTS = 8192;

/**
 * How many chunks an operation is split into, where neither
 * {@link PSI_CHUNK_MIN_ELEMENTS} nor {@link PSI_CHUNK_MAX_ELEMENTS} sets the
 * count.
 */
export const PSI_CHUNK_TARGET_COUNT = 5;

/**
 * The largest set a chunk may cover, whatever the set's size: an operation
 * reports its progress between chunks, and the WebAssembly engine masks this
 * many elements in about a minute. A masking call takes its whole chunk into
 * that engine's memory, so the cap also keeps each call under
 * {@link WASM_PSI_MEMORY_MAX_BYTES}
 * (docs/spec/SINGLE_PASS_CEILING.md, "The single-pass dataset ceiling:
 * receiver memory and masking compute").
 */
export const PSI_CHUNK_MAX_ELEMENTS = 51_200;

/** The WebAssembly PSI engine's fixed linear-memory maximum, in bytes. */
export const WASM_PSI_MEMORY_MAX_BYTES = 2_147_483_648;

/**
 * How many chunks a `total`-element operation is split into:
 * {@link PSI_CHUNK_TARGET_COUNT}, or fewer where a chunk would fall below
 * {@link PSI_CHUNK_MIN_ELEMENTS}, or more where one would pass
 * {@link PSI_CHUNK_MAX_ELEMENTS}. Always at least one, so an empty or small
 * set runs as a single call.
 */
export function psiChunkCount(total: number): number {
  return Math.max(
    1,
    Math.min(
      PSI_CHUNK_TARGET_COUNT,
      Math.floor(total / PSI_CHUNK_MIN_ELEMENTS),
    ),
    Math.ceil(total / PSI_CHUNK_MAX_ELEMENTS),
  );
}

/** The ranges {@link psiChunkCount} chunks a `total`-element operation into. */
export function psiChunkRanges(total: number): PsiChunkRange[] {
  return chunkRanges(total, psiChunkCount(total));
}

/**
 * Splits `total` items into `count` contiguous ranges whose sizes differ by at
 * most one. Contiguous rather than strided so a chunk's results land at its
 * offset in the whole set.
 */
export function chunkRanges(total: number, count: number): PsiChunkRange[] {
  const ranges: PsiChunkRange[] = [];
  let start = 0;
  for (let chunk = 0; chunk < count; chunk += 1) {
    const size = Math.floor((total - start) / (count - chunk));
    ranges.push({ start, end: start + size });
    start += size;
  }
  return ranges;
}

/**
 * The ranges splitting `total` items into chunks of at most `size`, for a
 * caller that sets the chunk size itself rather than taking the policy above.
 * Refuses a size that is not a positive integer: `Math.ceil` carries NaN and
 * a fraction through, and the split would cover none of the set or all of it
 * one item at a time.
 */
export function chunkRangesOfSize(
  total: number,
  size: number,
): PsiChunkRange[] {
  if (!Number.isInteger(size) || size < 1)
    throw new InternalConsistencyError(
      `the PSI engine's chunkElements option must be a positive integer, not ${String(size)}`,
    );
  return chunkRanges(total, Math.max(1, Math.ceil(total / size)));
}
