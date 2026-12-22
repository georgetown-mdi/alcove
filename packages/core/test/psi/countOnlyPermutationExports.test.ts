import { describe, expect, test } from "vitest";

// A file of its own: importing the package entry points puts nearly every core
// module in this file's import graph, so `vitest related` selects it for almost
// any core change, and it must stay cheap to run.

describe("the count-only-permuted engine's package surface", () => {
  test("no package export reaches pi, sigma or the replay", async () => {
    const entryPoints = [
      await import("../../src/main"),
      await import("../../src/testing"),
    ];
    for (const entry of entryPoints)
      for (const name of [
        "HeldPermutation",
        "PermutedCountReplay",
        "drawUniformPermutation",
      ])
        expect(Object.keys(entry)).not.toContain(name);
  });
});
