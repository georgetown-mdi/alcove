// What the encrypted envelope of each version adds to a frame, and the largest
// frame version 1 holds.

import {
  AEAD_CHUNK_PLAINTEXT_BYTES,
  CHUNKED_ENVELOPE_VERSION,
  chunkedEnvelopeBytes,
} from "./chunkedAead.ts";

/** The envelope version that encrypts a frame in one AES-GCM call. */
export const SINGLE_CALL_ENVELOPE_VERSION = 1;

// Bytes the envelope adds to a payload under version 1: the version byte, the
// 12-byte IV, the type tag inside the ciphertext, and the 16-byte GCM tag.
export const AEAD_ENVELOPE_OVERHEAD_BYTES = 1 + 12 + 1 + 16;

/**
 * The bytes the envelope of `version` adds to a binary frame of `frameBytes`:
 * a fixed figure under version 1, and under version 2 one that grows with the
 * frame, never smaller for a larger frame.
 */
export function aeadEnvelopeOverheadBytes(
  version: number,
  frameBytes: number,
): number {
  return version === CHUNKED_ENVELOPE_VERSION
    ? chunkedEnvelopeBytes(1 + frameBytes, AEAD_CHUNK_PLAINTEXT_BYTES) -
        frameBytes
    : AEAD_ENVELOPE_OVERHEAD_BYTES;
}

/**
 * The largest plaintext `crypto.subtle` AES-GCM encrypts: 2^31 - 18 bytes,
 * measured on Node 26.13; one byte more fails with an `OperationError`
 * (docs/spec/TRANSPORT_BOUNDS.md, Inbound frame-size bound).
 */
export const MAX_AEAD_PLAINTEXT_BYTES = 2_147_483_630;

/**
 * The largest frame envelope version 1 sends or opens: the largest plaintext
 * less its type tag. Version 2 encrypts in chunks and has no such limit.
 */
export const MAX_AEAD_FRAME_BYTES = MAX_AEAD_PLAINTEXT_BYTES - 1;
