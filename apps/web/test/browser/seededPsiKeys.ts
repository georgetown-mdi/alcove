import type { PackedEngine } from "@openmined/psi.js/packed";

// The key a test-only PSI worker generates in place of a fresh one, so a test
// can build one engine under the same key and compare its bytes with a
// pool's. Imported by ./seededKeyPsiCrypto.worker.ts and the test alone.

/** The key every seeded engine, starter or joiner, masks under. */
export const SEEDED_KEY = new Uint8Array(48).fill(0x37);
SEEDED_KEY[0] = 0x00;

/** `library` with each new key replaced by the seeded key. */
export function withSeededKey(library: PackedEngine): PackedEngine {
  return {
    backend: library.backend,
    allocateBytes: (length) => library.allocateBytes(length),
    allocateIndices: (length) => library.allocateIndices(length),
    generateKey: (suite) =>
      library.keyFromBytes(suite, Uint8Array.from(SEEDED_KEY)),
    keyFromBytes: (suite, bytes) => library.keyFromBytes(suite, bytes),
    sortPoints: (suite, points, permutation) =>
      library.sortPoints(suite, points, permutation),
  };
}
