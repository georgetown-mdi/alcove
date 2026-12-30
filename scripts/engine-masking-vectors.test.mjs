import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// The engine's C++ known-answer test reads a copy of Alcove's P-384 masking
// vectors, because engine/ builds from its own files alone. This keeps the copy
// byte-identical to the file the TypeScript reference generates.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = "packages/testkit/vectors/psi-p384-masking-vectors.json";
const COPY =
  "engine/private_set_intersection/cpp/packed/testdata/psi-p384-masking-vectors.json";

describe("the engine's copy of the P-384 masking vectors", () => {
  it("is byte-identical to the vectors file", () => {
    const source = readFileSync(resolve(ROOT, SOURCE));
    const copy = readFileSync(resolve(ROOT, COPY));
    expect(
      copy.equals(source),
      `${COPY} differs from ${SOURCE}. Copy ${SOURCE} over it, then run ` +
        "the C++ tests (engine/README.md, Building).",
    ).toBe(true);
  });
});
