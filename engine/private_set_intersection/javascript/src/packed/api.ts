/**
 * The packed core's typed API, one interface over the native addon and the
 * WebAssembly module (docs/notes/psi-p384-data-path.md, Engine API). Inputs
 * and outputs are buffers the engine allocates, which the caller fills and
 * reads in place through a view: a JavaScript array on native, module memory
 * in WebAssembly. Every call is synchronous and throws a PackedEngineError on
 * a refusal or failure.
 */

/** The suites the engine knows, by the integer id the bindings take. */
export const PackedSuites = {
  /** P-384 with the RFC 9380 map P384_XMD:SHA-384_SSWU_RO_. */
  P384: { id: 0, keyBytes: 48, pointBytes: 49 }
} as const

/** The status codes the engine reports, as absl::StatusCode numbers. */
export const PackedStatusCode = {
  INVALID_ARGUMENT: 3,
  RESOURCE_EXHAUSTED: 8,
  FAILED_PRECONDITION: 9,
  INTERNAL: 13
} as const

/** A refusal or failure of an engine call. */
export class PackedEngineError extends Error {
  /** The absl::StatusCode number of the failure. */
  readonly code: number
  /**
   * True when the engine can take no further call and a new engine is
   * needed: a WebAssembly module that aborted, most often because one of its
   * C++ allocations failed. A failed allocation inside the curve library is a
   * RESOURCE_EXHAUSTED or INTERNAL error instead (INVALID_ARGUMENT for a
   * re-mask point), and leaves the engine usable.
   */
  readonly engineStopped: boolean

  /** @internal */
  constructor(code: number, message: string, engineStopped = false) {
    super(message)
    this.name = 'PackedEngineError'
    this.code = code
    this.engineStopped = engineStopped
  }
}

/** A byte buffer the engine allocated. */
export interface PackedBytes {
  readonly length: number
  /**
   * A writable view of the buffer. In WebAssembly it is valid until the next
   * engine call, which may grow module memory, until free(), or until this
   * buffer is no longer referenced and is collected; take a new one after a
   * call.
   */
  view(): Uint8Array
  /** Releases the buffer; later use of it is refused. */
  free(): void
}

/** A buffer of 32-bit indices the engine allocated. */
export interface PackedIndices {
  readonly length: number
  /** A writable view of the buffer, valid as PackedBytes.view states. */
  view(): Uint32Array
  /** Releases the buffer; later use of it is refused. */
  free(): void
}

/** The options of a masking call. */
export type PackedMaskingOptions = {
  /**
   * A slot whose first element is set to zero once the call's arguments are
   * accepted and raised by each finished batch. On native it is written as
   * the call runs; in WebAssembly once the call returns.
   */
  readonly progress?: Int32Array
  /** The most threads the call uses, 0 for the machine's hardware threads. WebAssembly uses one. */
  readonly maxThreads?: number
}

/** The counts of a finished match. */
export type PackedMatchCounts = {
  readonly setupCount: number
  readonly responseCount: number
  readonly matchCount: number
}

/** A masking key. */
export interface PackedKey {
  /** The key as the suite's keyBytes big-endian bytes. */
  exportBytes(): Uint8Array
  /**
   * Masks N values, given as their UTF-8 bytes and N + 1 offsets, into `out`,
   * N points of the suite's pointBytes each, in input order.
   */
  maskValues(
    values: PackedBytes,
    offsets: PackedIndices,
    out: PackedBytes,
    options?: PackedMaskingOptions
  ): void
  /** Re-masks the points in `points` into `out`, the same length, in input order. */
  reMaskPoints(
    points: PackedBytes,
    out: PackedBytes,
    options?: PackedMaskingOptions
  ): void
  /** A streamed match unmasking with this key's inverse. */
  createMatch(options?: { readonly maxThreads?: number }): PackedMatch
  /** Frees the key; later calls are refused. */
  delete(): void
}

/**
 * The streamed match: the partner's sorted setup in pieces cut at any byte,
 * sealed, then the response in pieces, then finish and copy out the pairs.
 * A piece is the first `length` bytes of its buffer, the whole buffer when
 * `length` is absent, so one buffer serves every piece.
 */
export interface PackedMatch {
  addSetupPiece(bytes: PackedBytes, length?: number): void
  sealSetup(): void
  /** `progress` has each unmasked batch's count added to it. */
  matchResponsePiece(
    bytes: PackedBytes,
    length?: number,
    progress?: Int32Array
  ): void
  finish(progress?: Int32Array): PackedMatchCounts
  /**
   * After finish, writes the matched pairs: response point
   * responseIndices[i] unmasks to setup point setupIndices[i]. Each buffer
   * holds exactly matchCount entries.
   */
  copyMatches(responseIndices: PackedIndices, setupIndices: PackedIndices): void
  /** Frees the match; later calls are refused. */
  delete(): void
}

/** The packed core on one backend. */
export interface PackedEngine {
  readonly backend: 'native' | 'wasm'
  /**
   * A zeroed buffer; RESOURCE_EXHAUSTED when its data cannot be allocated.
   * On WebAssembly, failing to allocate the small bookkeeping beside the data
   * stops the engine (engineStopped).
   */
  allocateBytes(length: number): PackedBytes
  /** As allocateBytes, for a buffer of 32-bit indices. */
  allocateIndices(length: number): PackedIndices
  generateKey(suite: number): PackedKey
  /** A key from the suite's keyBytes big-endian bytes; a key outside 1 to n-1 is refused. */
  keyFromBytes(suite: number, key: Uint8Array): PackedKey
  /**
   * Sorts the points in place in ascending byte order and writes the
   * permutation: sorted point j was input point permutation[j].
   */
  sortPoints(
    suite: number,
    points: PackedBytes,
    permutation: PackedIndices
  ): void
}
