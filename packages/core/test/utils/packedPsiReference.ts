import type {
  PackedBytes,
  PackedEngine,
  PackedIndices,
  PackedKey,
} from "@openmined/psi.js/packed";

import { PSI_ELEMENT_BYTES } from "../../src/internal/connection/psiElementScan.ts";
import { PSI_ENGINE_SUITE } from "../../src/psi/psiEngine.ts";

// Each PSI operation as one engine call over a whole set under a known key:
// the reference a test compares Alcove's chunked, sharded or streamed engine
// with. Nothing here splits a set, so a difference is the engine path's.

function bytesOf(library: PackedEngine, source: Uint8Array): PackedBytes {
  const bytes = library.allocateBytes(source.byteLength);
  bytes.view().set(source);
  return bytes;
}

function withKey<T>(
  library: PackedEngine,
  key: Uint8Array,
  use: (handle: PackedKey) => T,
): T {
  const handle = library.keyFromBytes(PSI_ENGINE_SUITE, key);
  try {
    return use(handle);
  } finally {
    handle.delete();
  }
}

function freeing<T>(
  buffers: ReadonlyArray<PackedBytes | PackedIndices>,
  use: () => T,
): T {
  try {
    return use();
  } finally {
    for (const buffer of buffers) buffer.free();
  }
}

/** `values` masked under `key` in one call, as packed points in input order. */
export function maskedSet(
  library: PackedEngine,
  key: Uint8Array,
  values: ReadonlyArray<string>,
): Uint8Array {
  const encoded = values.map((value) => new TextEncoder().encode(value));
  const total = encoded.reduce((sum, value) => sum + value.byteLength, 0);
  const packed = library.allocateBytes(total);
  const offsets = library.allocateIndices(encoded.length + 1);
  const out = library.allocateBytes(encoded.length * PSI_ELEMENT_BYTES);
  return freeing([packed, offsets, out], () => {
    const packedView = packed.view();
    const offsetView = offsets.view();
    let at = 0;
    encoded.forEach((value, index) => {
      packedView.set(value, at);
      offsetView[index] = at;
      at += value.byteLength;
    });
    offsetView[encoded.length] = at;
    withKey(library, key, (handle) => handle.maskValues(packed, offsets, out));
    return out.view().slice();
  });
}

/**
 * A server setup over `values` under `key`: the masked points sorted, and the
 * permutation naming each sorted point's input index.
 */
export function referenceSetup(
  library: PackedEngine,
  key: Uint8Array,
  values: ReadonlyArray<string>,
): { setup: Uint8Array; permutation: Array<number> } {
  const points = bytesOf(library, maskedSet(library, key, values));
  const permutation = library.allocateIndices(values.length);
  return freeing([points, permutation], () => {
    library.sortPoints(PSI_ENGINE_SUITE, points, permutation);
    return {
      setup: points.view().slice(),
      permutation: Array.from(permutation.view()),
    };
  });
}

/** `points` re-masked under `key` in one call, in input order. */
export function reMaskedSet(
  library: PackedEngine,
  key: Uint8Array,
  points: Uint8Array,
): Uint8Array {
  const input = bytesOf(library, points);
  const out = library.allocateBytes(points.byteLength);
  return freeing([input, out], () => {
    withKey(library, key, (handle) => handle.reMaskPoints(input, out));
    return out.view().slice();
  });
}

/**
 * The (response index, setup index) pairs a match under `key` finds between
 * `setup` and `response`, each fed as one piece, in partner (setup) index
 * order, ties by response index: the order the engine's association table
 * takes.
 */
export function referenceAssociationTable(
  library: PackedEngine,
  key: Uint8Array,
  setup: Uint8Array,
  response: Uint8Array,
): [Array<number>, Array<number>] {
  return withKey(library, key, (handle) => {
    const match = handle.createMatch();
    try {
      const setupBytes = bytesOf(library, setup);
      freeing([setupBytes], () => match.addSetupPiece(setupBytes));
      match.sealSetup();
      const responseBytes = bytesOf(library, response);
      freeing([responseBytes], () => match.matchResponsePiece(responseBytes));
      const { matchCount } = match.finish();
      const local = library.allocateIndices(matchCount);
      const partner = library.allocateIndices(matchCount);
      const pairs = freeing([local, partner], () => {
        match.copyMatches(local, partner);
        const partnerView = partner.view();
        return Array.from(local.view(), (at, index) => [
          at,
          partnerView[index]!,
        ]);
      });
      pairs.sort((a, b) => a[1]! - b[1]! || a[0]! - b[0]!);
      return [pairs.map((pair) => pair[0]!), pairs.map((pair) => pair[1]!)];
    } finally {
      match.delete();
    }
  });
}
