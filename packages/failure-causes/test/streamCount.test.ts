import { expect, test } from "vitest";

import { toStreamCount } from "../src/streamCount.ts";

test.each([
  [0, 0],
  [7, 7],
  [7.9, 7],
  [-1, 0],
  [Number.NaN, 0],
  [Number.POSITIVE_INFINITY, 0],
  [undefined as unknown as number, 0],
])("%s is stated as %i", (value, count) => {
  expect(toStreamCount(value)).toBe(count);
});
