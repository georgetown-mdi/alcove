import { expect, test } from "vitest";

import {
  BROWSER_PSI_SET_MAX_ELEMENTS,
  MAX_PSI_DECODE_ELEMENTS,
} from "../../src/connection/frameSize.ts";
import { PSI_ELEMENT_BYTES } from "../../src/internal/connection/psiElementScan.ts";
import {
  PSI_CHUNK_MAX_ELEMENTS,
  PSI_CHUNK_MIN_ELEMENTS,
  PSI_CHUNK_TARGET_COUNT,
  WASM_PSI_MEMORY_MAX_BYTES,
  chunkRanges,
  chunkRangesOfSize,
  psiChunkCount,
  psiChunkRanges,
} from "../../src/psi/psiChunks.ts";

// The sizing policy the engine splits an operation on. The constants it
// derives from answer to costs outside this tree (psiChunks.ts states each),
// so what is pinned here is the shape they have to produce: a set small enough
// to finish quickly runs as one call, no chunk ever falls under the native
// addon's thread floor, and none covers more elements than one progress
// report may wait for.

const coversEveryItemOnce = (
  total: number,
  ranges: ReturnType<typeof chunkRanges>,
): void => {
  expect(ranges[0]!.start).toBe(0);
  expect(ranges.at(-1)!.end).toBe(total);
  for (let index = 1; index < ranges.length; index += 1)
    expect(ranges[index]!.start).toBe(ranges[index - 1]!.end);
};

test.each([0, 1, 1000, PSI_CHUNK_MIN_ELEMENTS - 1, PSI_CHUNK_MIN_ELEMENTS])(
  "a set of %i takes one chunk, so it runs the single call unchanged",
  (total) => {
    expect(psiChunkCount(total)).toBe(1);
    expect(psiChunkRanges(total)).toStrictEqual([{ start: 0, end: total }]);
  },
);

test("no chunk ever falls below the native addon's thread floor", () => {
  for (const total of [
    PSI_CHUNK_MIN_ELEMENTS + 1,
    2 * PSI_CHUNK_MIN_ELEMENTS,
    3 * PSI_CHUNK_MIN_ELEMENTS - 1,
    41_000,
    100_000,
    PSI_CHUNK_TARGET_COUNT * PSI_CHUNK_MAX_ELEMENTS,
  ]) {
    const ranges = psiChunkRanges(total);
    coversEveryItemOnce(total, ranges);
    expect(ranges.length).toBeLessThanOrEqual(PSI_CHUNK_TARGET_COUNT);
    for (const range of ranges)
      expect(range.end - range.start).toBeGreaterThanOrEqual(
        PSI_CHUNK_MIN_ELEMENTS,
      );
  }
});

test("a set large enough to split takes the target chunk count", () => {
  expect(psiChunkRanges(100_000)).toHaveLength(PSI_CHUNK_TARGET_COUNT);
  expect(psiChunkRanges(2 * PSI_CHUNK_MIN_ELEMENTS)).toHaveLength(2);
});

test("no chunk covers more than the size cap, and a set over it takes as few chunks as the cap allows", () => {
  const targetCovers = PSI_CHUNK_TARGET_COUNT * PSI_CHUNK_MAX_ELEMENTS;
  for (const [total, chunks] of [
    [targetCovers, PSI_CHUNK_TARGET_COUNT],
    [targetCovers + 1, PSI_CHUNK_TARGET_COUNT + 1],
    [2 ** 18, 6],
    [BROWSER_PSI_SET_MAX_ELEMENTS, 164],
    [MAX_PSI_DECODE_ELEMENTS, 328],
  ] as const) {
    const ranges = psiChunkRanges(total);
    expect(ranges).toHaveLength(chunks);
    coversEveryItemOnce(total, ranges);
    for (const range of ranges) {
      const size = range.end - range.start;
      expect(size).toBeLessThanOrEqual(PSI_CHUNK_MAX_ELEMENTS);
      expect(size).toBeGreaterThanOrEqual(PSI_CHUNK_MIN_ELEMENTS);
    }
  }
});

// Measured on the WebAssembly engine (docs/spec/PROTOCOL.md, "The
// single-pass dataset ceiling: receiver memory and masking compute"): one call
// creating a setup grew the memory 122.5 bytes an element, rounded up here.
const SETUP_CALL_BYTES_PER_ELEMENT = 123;
const ENGINE_START_BYTES = 17_000_000;
// The sort holds each point, a 4-byte index and one bit an element.
const SORT_BYTES_PER_ELEMENT = PSI_ELEMENT_BYTES + 4 + 1 / 8;

test("a WebAssembly setup at the per-set maximum fits the engine's memory maximum", () => {
  expect(
    ENGINE_START_BYTES +
      MAX_PSI_DECODE_ELEMENTS * PSI_ELEMENT_BYTES +
      PSI_CHUNK_MAX_ELEMENTS * SETUP_CALL_BYTES_PER_ELEMENT,
  ).toBeLessThanOrEqual(WASM_PSI_MEMORY_MAX_BYTES);
  expect(
    ENGINE_START_BYTES + MAX_PSI_DECODE_ELEMENTS * SORT_BYTES_PER_ELEMENT,
  ).toBeLessThanOrEqual(WASM_PSI_MEMORY_MAX_BYTES);
});

test("a split covers every item exactly once, in sizes differing by one at most", () => {
  for (const count of [1, 2, 3, 5]) {
    const ranges = chunkRanges(23, count);
    expect(ranges).toHaveLength(count);
    coversEveryItemOnce(23, ranges);
    const sizes = ranges.map((range) => range.end - range.start);
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
  }
});

test("a caller-set chunk size splits into chunks no larger than it", () => {
  const ranges = chunkRangesOfSize(200, 40);
  expect(ranges).toHaveLength(5);
  coversEveryItemOnce(200, ranges);
  for (const range of ranges)
    expect(range.end - range.start).toBeLessThanOrEqual(40);
  expect(chunkRangesOfSize(7, 40)).toStrictEqual([{ start: 0, end: 7 }]);
});

test.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
  "a chunk size of %p is refused by name rather than silently clamped",
  (size) => {
    // NaN survives Math.max and Math.ceil, so an unrefused one leaves the
    // split covering nothing and the engine serializing an empty message.
    expect(() => chunkRangesOfSize(200, size)).toThrow(/chunkElements/);
  },
);
