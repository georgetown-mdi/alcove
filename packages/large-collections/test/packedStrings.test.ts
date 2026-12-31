import { expect, test } from "vitest";

import {
  characterBytes,
  MOST_BLOCK_BYTES,
  PackedStrings,
} from "../src/packedStrings.ts";

const values = [
  "",
  "a",
  "0012",
  "x".repeat(63),
  "x".repeat(64),
  "\u00e9\u00ff",
  "\u0100",
  "\ud83d\ude00",
  "\ud800",
  "\udc00\ud800",
  "a\u0000b",
  "\u0000",
  'one\ntwo\r\n"three"',
  "e\u0301",
  "\u4e2d".repeat(4000),
  "y".repeat(8191),
  "\u4e2d".repeat(8191),
  "z".repeat(8192),
  "\u4e2d".repeat(8192),
  "\u4e2d\ud800".repeat(100_000),
];

test("reads back the string set at each index, in any order set", () => {
  for (const order of [values.keys(), [...values.keys()].reverse()]) {
    const packed = new PackedStrings();
    for (const index of order) packed.set(index * 5000, values[index]);
    values.forEach((value, index) => {
      expect(packed.get(index * 5000) === value, `value ${index}`).toBe(true);
      expect(packed.get(index * 5000 + 1)).toBeUndefined();
    });
  }
});

test("holds every index of several blocks", () => {
  const packed = new PackedStrings();
  const count = 40_000;
  for (let i = 0; i < count; i++) packed.set(i, `value ${i}`);
  const wrong = Array.from({ length: count }, (_, i) => i).filter(
    (i) => packed.get(i) !== `value ${i}`,
  );
  expect(wrong).toStrictEqual([]);
  expect(packed.get(count)).toBeUndefined();
  expect(packed.get(10 * count)).toBeUndefined();
  expect(packed.get(-1)).toBeUndefined();
});

test("adds to a block after a later one was begun", () => {
  const packed = new PackedStrings();
  packed.set(1, "first");
  packed.set(20_000, "second block");
  packed.set(2, "back in the first");
  packed.set(20_001, "\u4e2d");
  expect([1, 2, 20_000, 20_001].map((i) => packed.get(i))).toStrictEqual([
    "first",
    "back in the first",
    "second block",
    "\u4e2d",
  ]);
});

test("counts the bytes the characters held take", () => {
  const packed = new PackedStrings();
  expect(packed.characterBytes).toBe(0);
  const held: Array<[string, number]> = [
    ["", 0],
    ["abc", 3],
    ["\u00e9", 1],
    ["ab\u4e2d", 6],
    ["l".repeat(9000), 9000],
    ["\u4e2d".repeat(9000), 18_000],
  ];
  held.forEach(([value], index) => packed.set(index, value));
  expect(held.map(([value]) => characterBytes(value))).toStrictEqual(
    held.map(([, bytes]) => bytes),
  );
  expect(packed.characterBytes).toBe(27_010);
});

test("refuses a second string at an index, and keeps the first", () => {
  const long = "l".repeat(9000);
  for (const first of ["", "short", long])
    for (const second of ["", "again", long]) {
      const packed = new PackedStrings();
      packed.set(3, first);
      expect(() => packed.set(3, second)).toThrow(
        "a string is already held at index 3",
      );
      expect(packed.get(3)).toBe(first);
    }
});

// A block's offsets are 32-bit and each block has offsets of its own, so a
// list whose text passes 4 GB is read back as a shorter one is.
test("no block can pass what its offsets can name", () => {
  expect(MOST_BLOCK_BYTES).toBeLessThan(2 ** 32);
  // The fullest entries a block holds take no more than the bound counts.
  const packed = new PackedStrings();
  const fullest = "\u4e2d".repeat(8191);
  for (let i = 0; i < 200; i++) packed.set(i, fullest);
  const [block] = (
    packed as unknown as {
      blocks: Array<{ used: number; starts: Uint32Array }>;
    }
  ).blocks;
  expect(block.used).toBe(1 + 200 * ((MOST_BLOCK_BYTES - 1) / 2 ** 14));
  packed.set(2 ** 14 - 1, fullest);
  expect(block.starts).toHaveLength(2 ** 14);
});
