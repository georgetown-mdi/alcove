import { PackedEngine, PackedEngineError, PackedStatusCode } from './api'
import { RawCounts, RawResult, createPackedEngine } from './engine'

type Progress = Int32Array | undefined

/** @internal The native addon's PackedKey (napi/packed_napi.cpp). */
export type NativePackedKey = {
  ExportBytes(): RawResult<Uint8Array>
  MaskValues(
    values: Uint8Array,
    offsets: Uint32Array,
    out: Uint8Array,
    progress: Progress,
    maxThreads: number
  ): RawResult<null>
  ReMaskPoints(
    points: Uint8Array,
    out: Uint8Array,
    progress: Progress,
    maxThreads: number
  ): RawResult<null>
  CreateMatch(maxThreads: number): RawResult<NativePackedMatch>
  delete(): void
}

/** @internal The native addon's PackedMatch. */
export type NativePackedMatch = {
  AddSetupPiece(bytes: Uint8Array): RawResult<null>
  SealSetup(): RawResult<null>
  MatchResponsePiece(bytes: Uint8Array, progress: Progress): RawResult<null>
  Finish(progress: Progress): RawResult<RawCounts>
  CopyMatches(
    responseIndices: Uint32Array,
    setupIndices: Uint32Array
  ): RawResult<null>
  delete(): void
}

/** @internal The native addon's `Packed` export. */
export type NativePacked = {
  readonly Suite: { readonly P384: number }
  GenerateKey(suite: number): RawResult<NativePackedKey>
  KeyFromBytes(suite: number, key: Uint8Array): RawResult<NativePackedKey>
  SortPoints(
    suite: number,
    points: Uint8Array,
    permutation: Uint32Array
  ): RawResult<null>
}

// The array `make` allocates, or RESOURCE_EXHAUSTED when the runtime refuses
// it with a RangeError.
const allocate = <T>(make: () => T): RawResult<T> => {
  try {
    return { Value: make(), Status: null }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    return {
      Value: null,
      Status: {
        StatusCode: PackedStatusCode.RESOURCE_EXHAUSTED,
        Message: 'the PSI engine could not allocate memory'
      }
    }
  }
}

/**
 * The typed API over the native addon's `Packed` export. Buffers are
 * JavaScript arrays the addon reads and writes in place.
 */
export const createNativePackedEngine = (
  packed: NativePacked
): PackedEngine => {
  if (typeof packed?.GenerateKey !== 'function')
    throw new PackedEngineError(
      PackedStatusCode.INTERNAL,
      'the native addon has no packed engine'
    )
  return createPackedEngine<
    Uint8Array,
    Uint32Array,
    NativePackedKey,
    NativePackedMatch
  >({
    kind: 'native',
    suiteP384: packed.Suite.P384,
    guard: call => call(),
    allocateBytes: length => allocate(() => new Uint8Array(length)),
    allocateIndices: length => allocate(() => new Uint32Array(length)),
    bytesView: bytes => bytes,
    indicesView: indices => indices,
    freeBytes: () => undefined,
    freeIndices: () => undefined,
    generateKey: suite => packed.GenerateKey(suite),
    keyFromBytes: (suite, key) => packed.KeyFromBytes(suite, key),
    sortPoints: (suite, points, permutation) =>
      packed.SortPoints(suite, points, permutation),
    exportKey: key => key.ExportBytes(),
    maskValues: (key, values, offsets, out, progress, maxThreads) =>
      key.MaskValues(values, offsets, out, progress, maxThreads),
    reMaskPoints: (key, points, out, progress, maxThreads) =>
      key.ReMaskPoints(points, out, progress, maxThreads),
    deleteKey: key => key.delete(),
    createMatch: (key, maxThreads) => key.CreateMatch(maxThreads),
    addSetupPiece: (match, bytes, length) =>
      match.AddSetupPiece(bytes.subarray(0, length)),
    sealSetup: match => match.SealSetup(),
    matchResponsePiece: (match, bytes, length, progress) =>
      match.MatchResponsePiece(bytes.subarray(0, length), progress),
    finish: (match, progress) => match.Finish(progress),
    copyMatches: (match, responseIndices, setupIndices) =>
      match.CopyMatches(responseIndices, setupIndices),
    deleteMatch: match => match.delete()
  })
}
