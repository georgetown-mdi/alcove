/**
 * The properties of a PSI masking suite that fix the size of a PSI set on the
 * wire. Every PSI element size, set bound and set ceiling is derived from the
 * one suite in {@link PSI_MASKING_SUITE} (docs/spec/PROTOCOL.md, The masking
 * map).
 */
export interface PsiMaskingSuite {
  /** The curve the masking multiplies on. */
  readonly curve: string;
  /**
   * Bytes of one masked element: a SEC 1 compressed point on {@link curve}.
   * Every element a conforming request, response or setup holds has this
   * length, on both backends.
   */
  readonly elementBytes: number;
  /**
   * Bytes one element takes in a serialized set: the element plus whatever
   * header the set format puts before each element. A set of `n` elements
   * serializes to at least `n` times this.
   */
  readonly encodedElementBytes: number;
  /**
   * The most bytes a serialized set adds to its elements' encoded bytes,
   * whatever its element count.
   */
  readonly setMaxFramingBytes: number;
  /**
   * The bytes a serialized request adds to its elements' encoded bytes,
   * whatever its element count. A response adds none.
   */
  readonly requestFramingBytes: number;
}

/**
 * The masking suite this build exchanges with: P-256, its sets in the
 * vendored engine's protobuf messages. An element is 33 bytes, and a protobuf
 * tag and one length byte make it 35 in a set. A server setup's element list
 * adds its own tag and a length varint of at most 5 bytes under any set below
 * 2^35 bytes; measured on the vendored library, a setup of 10^6 values adds 5
 * and one of 7,669,585 or more adds 6, a request adds 2 (its
 * reveal-intersection field), and a response none.
 */
export const PSI_MASKING_SUITE: PsiMaskingSuite = Object.freeze({
  curve: "P-256",
  elementBytes: 33,
  encodedElementBytes: 35,
  setMaxFramingBytes: 6,
  requestFramingBytes: 2,
});
