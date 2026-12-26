import * as z from "zod";

import {
  PSI_ENCODED_ELEMENT_BYTES,
  PSI_SET_MAX_FRAMING_BYTES,
} from "./webrtcOutboundBound.ts";

/**
 * Maximum size, in bytes, of a single inbound frame the transport reads into
 * memory, except a single-pass request or reply, which is held to the cap the
 * counts derive for it (docs/spec/TRANSPORT_BOUNDS.md, Inbound frame-size
 * bound). A literal rather than `buffer.constants`, so the AEAD decorator
 * importing it needs no Node `buffer`.
 */
export const MAX_FRAME_SIZE_BYTES = 536_870_888;

/**
 * The most a per-exchange cap raises the file-sync read gate to: the largest
 * exact integer, which is also Node's `buffer.constants.MAX_LENGTH` on a 64-bit
 * host. Nothing in the transport bounds a frame below it; memory is checked
 * before each read, and an encrypted connection holds a frame to the AEAD's
 * own limit.
 */
export const MAX_DERIVED_FRAME_BYTES = Number.MAX_SAFE_INTEGER;

/**
 * The most encrypted elements one PSI set may contain. A sender refuses its own
 * set over it before sending any part; a receiver checks an inbound set's declared
 * length and element scan against it before deserialization. Fixed, not configurable
 * (docs/spec/LINKAGE_MESSAGES.md, A PSI set is sent in parts).
 */
export const MAX_PSI_DECODE_ELEMENTS = 2 ** 24;

/**
 * The largest value of a uint32 field: the single-pass reply states its
 * setup's and its response's lengths and the sender's row count as uint32s.
 */
export const MAX_UINT32 = 0xffff_ffff;

/**
 * The most distinct values one single-pass set holds over file-sync, in place
 * of {@link MAX_PSI_DECODE_ELEMENTS}: the most whose setup, at
 * {@link PSI_ENCODED_ELEMENT_BYTES} an element plus
 * {@link PSI_SET_MAX_FRAMING_BYTES}, has a length a uint32 holds. A response
 * takes the same bytes an element with no framing, so the setup binds first.
 * A sender refuses a set over it before masking any value
 * (docs/spec/SINGLE_PASS_CEILING.md, The limits over file-sync).
 */
export const MAX_SINGLE_PASS_SET_ELEMENTS = Math.floor(
  (MAX_UINT32 - PSI_SET_MAX_FRAMING_BYTES) / PSI_ENCODED_ELEMENT_BYTES,
);

/**
 * The most elements a browser party accepts in a partner's PSI set: the
 * largest same-size round measured to complete in a browser tab in both PSI
 * roles. One round in each role at this size took 20,521 s at 6.31 GB peak
 * renderer memory as the starter and 14,514 s at 6.57 GB as the joiner. Stated
 * as its receive ceiling on the terms exchange. Raise it only from a fresh
 * measurement in both roles (docs/spec/LINKAGE_MEMORY.md, What a browser tab
 * can match).
 */
export const BROWSER_PSI_SET_MAX_ELEMENTS = 8_388_608;

/**
 * Upper bound on a decoded record count, enforced by `recordCountField`, so
 * the products in `singlePassDatasetExceedsCap` and `psiElementBounds`
 * (singlePassSize.ts, internal/psi/singlePassSizing.ts) are exact integers by
 * check (docs/spec/SINGLE_PASS_CEILING.md, The exact-integer precision of the
 * cell-count gate is a check).
 */
export const MAX_RECORD_COUNT = 1_000_000_000_000;

// Each party's declared record count, which rides the terms-exchange envelope
// and feeds the role decision and every derived single-pass bound
// (docs/spec/TERMS_EXCHANGE.md, "The counts ride the terms exchange"). The
// `.max(MAX_RECORD_COUNT)` bound is what keeps those bounds' products exact,
// not input hygiene, so it is not relaxed without re-deriving them.
/** Exported for the record-count decode-bound test. */
export const recordCountField = z
  .number()
  .int()
  .nonnegative()
  .max(MAX_RECORD_COUNT);

/**
 * The byte length of every abort token {@link deriveAbortToken} returns, which
 * fixes the byte count an abort marker's name states.
 */
export const ABORT_TOKEN_BYTES = 32;

/**
 * The most bytes a key-exchange message may hold as JSON. The largest is
 * message 2 with a hello at the hello's 1,024-byte limit: 1,683 bytes on
 * suite 3 and 3,774 on suite 4 (docs/spec/KEY_EXCHANGE.md, "Message sizes and
 * the message cap"). A file-sync run with a key exchange refuses a larger
 * JSON message before parsing it (docs/spec/PARSED_INPUT_BOUNDS.md,
 * "Per-message byte caps").
 */
export const KEX_MESSAGE_MAX_BYTES = 4096;
