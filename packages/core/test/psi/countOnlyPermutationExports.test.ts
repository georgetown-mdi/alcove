import { describe, expect, test } from "vitest";

// A file of its own, so that importing the package entry points, which loads
// nearly every core module, stays out of the engine's own tests.

describe("the count-only-permuted engine's package surface", () => {
  test("no package export reaches pi, sigma or the replay", async () => {
    const entryPoints = [
      await import("../../src/main.ts"),
      await import("../../src/testing.ts"),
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
