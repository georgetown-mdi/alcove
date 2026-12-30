import { expect, test } from "vitest";

import {
  PackedRoundValues,
  packValues,
  type PackedValues,
} from "../src/internal/packedValues.ts";

const values = [
  "",
  "123456789",
  "\u00e9\u4e2d",
  "\ud83d\ude00",
  "\ufeffafter a byte order mark",
  "a\nb\0c",
  "x".repeat(5000),
  "last",
];

const read = (packed: PackedValues) => [...new PackedRoundValues(packed)];

test("gives back the values packed, whole and by run", () => {
  const packed = new PackedRoundValues(packValues(values));
  expect(packed).toHaveLength(values.length);
  expect([...packed]).toStrictEqual(values);
  for (const [start, end] of [
    [2, 4],
    [5, 100],
    [3, 3],
    [4, 2],
    [100, 200],
  ] as const) {
    const run = packed.slice(start, end);
    expect(run).toHaveLength(values.slice(start, end).length);
    expect([...run]).toStrictEqual(values.slice(start, end));
  }
  expect([...packed.slice(2).slice(1, 3)]).toStrictEqual(values.slice(3, 5));
  expect(read(packValues([]))).toStrictEqual([]);
});

test("the bytes are the values' own, with no spare room to move beside them", () => {
  const { bytes, starts } = packValues(values);
  expect(bytes).toStrictEqual(new TextEncoder().encode(values.join("")));
  expect(bytes.buffer.byteLength).toBe(bytes.byteLength);
  expect(starts.buffer.byteLength).toBe(starts.byteLength);
});

test("a lone surrogate is encoded as TextEncoder encodes it", () => {
  const { bytes } = packValues(["a\ud800b", "\udc00"]);
  expect(bytes).toStrictEqual(new TextEncoder().encode("a\ud800b\udc00"));
});

test("a run packed again has buffers of its own, so moving them leaves the whole readable", () => {
  const whole = new PackedRoundValues(packValues(values));
  const run = packValues(whole.slice(2, 5));
  expect(run).toStrictEqual(packValues(values.slice(2, 5)));
  const moved = structuredClone(run, {
    transfer: [run.bytes.buffer, run.starts.buffer],
  });
  expect(run.bytes.buffer.byteLength).toBe(0);
  expect(read(moved)).toStrictEqual(values.slice(2, 5));
  expect([...whole]).toStrictEqual(values);
});
