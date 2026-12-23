import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

// A file of its own, so that importing every module another workspace can,
// which loads nearly all of core, stays out of the engine's own tests.

const sourceDirectory = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../src",
);

describe("the count-only-permuted engine's package surface", () => {
  test("no module outside internal/ exports pi, sigma or the replay", async () => {
    const importable = readdirSync(sourceDirectory, {
      recursive: true,
      encoding: "utf8",
    }).filter((name) => name.endsWith(".ts") && !name.startsWith("internal/"));
    expect(importable).toContain("psi/psiEngine.ts");
    for (const name of importable) {
      const module = await import(join(sourceDirectory, name));
      for (const secret of [
        "HeldPermutation",
        "PermutedCountReplay",
        "drawUniformPermutation",
      ])
        expect(Object.keys(module), name).not.toContain(secret);
    }
  });
});
