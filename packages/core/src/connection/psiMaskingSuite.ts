import type { PackedSuites } from "@openmined/psi.js/packed";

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
 * The masking suite this build exchanges with, protocol version 2: P-384
 * under the RFC 9380 map, its sets packed (docs/spec/PROTOCOL.md, The
 * masking map). An element is a 49-byte compressed point, and a set is its
 * elements concatenated with nothing before, between or after them.
 */
export const PSI_MASKING_SUITE: PsiMaskingSuite = Object.freeze({
  curve: "P-384",
  elementBytes: 49,
  encodedElementBytes: 49,
  setMaxFramingBytes: 0,
  requestFramingBytes: 0,
});

/**
 * The vendored engine's identifier for {@link PSI_MASKING_SUITE}. The engine
 * bundles export its suite table as a type only, so the literal is held to
 * that type here.
 */
export const PSI_ENGINE_SUITE: (typeof PackedSuites)["P384"]["id"] = 0;
