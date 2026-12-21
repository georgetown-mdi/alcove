import type { PackedEngine } from "@openmined/psi.js/packed";

// An InProcessPsiEngine generates its own key, so a test cannot know it and
// cannot drive a reference computation under the same key to compare against.
// An engine built by role takes a known key through its `secretKey` option;
// one a participant builds over a library takes it from this wrapper, whose
// key generation answers with a fixed key. Test-only: nothing on the shipped
// path builds an engine from a caller-chosen key but a shard helper.

/** A 48-byte key, deterministic per `fill` and inside the curve's order. */
export function psiTestKey(fill: number): Uint8Array {
  const key = new Uint8Array(48).fill(fill);
  key[0] = 0x00;
  return key;
}

/**
 * `library` with key generation answering from `key`, so every engine built
 * over it, in either role, holds the key the caller already has.
 */
export function fixedKeyPsiLibrary(
  library: PackedEngine,
  key: Uint8Array,
): PackedEngine {
  return {
    backend: library.backend,
    allocateBytes: (length) => library.allocateBytes(length),
    allocateIndices: (length) => library.allocateIndices(length),
    generateKey: (suite) => library.keyFromBytes(suite, key),
    keyFromBytes: (suite, bytes) => library.keyFromBytes(suite, bytes),
    sortPoints: (suite, points, permutation) =>
      library.sortPoints(suite, points, permutation),
  };
}
