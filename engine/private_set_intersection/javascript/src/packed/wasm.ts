import { PackedEngine, PackedEngineError, PackedStatusCode } from './api'
import { RawCounts, RawResult, createPackedEngine } from './engine'

/** @internal The WebAssembly module's PackedBytes (javascript/cpp/packed.cpp). */
export type WasmPackedBytes = {
  View(): Uint8Array
  delete(): void
}

/** @internal The WebAssembly module's PackedIndices. */
export type WasmPackedIndices = {
  View(): Uint32Array
  delete(): void
}

type Slot = WasmPackedIndices | null

/** @internal The WebAssembly module's PackedKey. */
export type WasmPackedKey = {
  ExportBytes(): RawResult<Uint8Array>
  MaskValues(
    values: WasmPackedBytes,
    offsets: WasmPackedIndices,
    out: WasmPackedBytes,
    progress: Slot
  ): RawResult<null>
  ReMaskPoints(
    points: WasmPackedBytes,
    out: WasmPackedBytes,
    progress: Slot
  ): RawResult<null>
  CreateMatch(): RawResult<WasmPackedMatch>
  delete(): void
}

/** @internal The WebAssembly module's PackedMatch. */
export type WasmPackedMatch = {
  AddSetupPiece(bytes: WasmPackedBytes, length: number): RawResult<null>
  SealSetup(): RawResult<null>
  MatchResponsePiece(
    bytes: WasmPackedBytes,
    length: number,
    progress: Slot
  ): RawResult<null>
  Finish(progress: Slot): RawResult<RawCounts>
  CopyMatches(
    responseIndices: WasmPackedIndices,
    setupIndices: WasmPackedIndices
  ): RawResult<null>
  delete(): void
}

/** @internal The packed members of the WebAssembly module. */
export type WasmPackedModule = {
  readonly PackedSuiteP384: number
  PackedAllocateBytes(length: number): RawResult<WasmPackedBytes>
  PackedAllocateIndices(length: number): RawResult<WasmPackedIndices>
  PackedGenerateKey(suite: number): RawResult<WasmPackedKey>
  PackedKeyFromBytes(suite: number, key: Uint8Array): RawResult<WasmPackedKey>
  PackedSortPoints(
    suite: number,
    points: WasmPackedBytes,
    permutation: WasmPackedIndices
  ): RawResult<null>
}

const STOPPED_MESSAGE =
  'the PSI engine stopped, most often because it ran out of memory, and takes no further calls; load a new engine'

/**
 * The typed API over a WebAssembly module instance. Buffers live in module
 * memory. The module links with exception catching disabled, so a failed C++
 * allocation that throws, inside an operation or in the fixed-size
 * bookkeeping beside a buffer, aborts it: the call that aborted and every
 * later call throw a PackedEngineError with engineStopped set. A failed
 * allocation inside the curve library is a RESOURCE_EXHAUSTED or INTERNAL
 * error (INVALID_ARGUMENT for a re-mask point), and a buffer whose data
 * cannot be allocated a RESOURCE_EXHAUSTED
 * refusal; both leave the module usable.
 */
export const createWasmPackedEngine = (
  module: WasmPackedModule
): PackedEngine => {
  if (typeof module?.PackedGenerateKey !== 'function')
    throw new PackedEngineError(
      PackedStatusCode.INTERNAL,
      'the WebAssembly module has no packed engine'
    )

  let stopped: PackedEngineError | null = null
  const guard = <T>(call: () => T): T => {
    if (stopped !== null) throw stopped
    try {
      return call()
    } catch (error) {
      if (!(error instanceof WebAssembly.RuntimeError)) throw error
      stopped = new PackedEngineError(
        PackedStatusCode.INTERNAL,
        STOPPED_MESSAGE,
        true
      )
      throw stopped
    }
  }

  // The caller's progress slot, in module memory for the call: it starts at
  // the caller's value and is copied back once the call returns. The module
  // sees only its own slot, so a slot overlapping one of the call's buffers
  // is refused here with the native backend's message and ranges, in its
  // order.
  let progressSlot: WasmPackedIndices | null = null
  const withProgress = <T>(
    progress: Int32Array | undefined,
    buffers: () => ReadonlyArray<readonly [string, Uint8Array | Uint32Array]>,
    call: (slot: Slot) => RawResult<T>
  ): RawResult<T> => {
    if (progress === undefined) return call(null)
    const ranges = [
      ...buffers().map(([name, view]) => ({
        name,
        buffer: view.buffer,
        start: view.byteOffset,
        size: view.byteLength
      })),
      {
        name: 'the progress slot',
        buffer: progress.buffer,
        start: progress.byteOffset,
        size: Int32Array.BYTES_PER_ELEMENT
      }
    ]
    for (const [i, a] of ranges.entries()) {
      for (const b of ranges.slice(i + 1)) {
        if (
          a.buffer === b.buffer &&
          a.size !== 0 &&
          b.size !== 0 &&
          a.start < b.start + b.size &&
          b.start < a.start + a.size
        )
          throw new PackedEngineError(
            PackedStatusCode.INVALID_ARGUMENT,
            `${a.name} and ${b.name} must not share memory`
          )
      }
    }
    if (progressSlot === null) {
      const allocated = module.PackedAllocateIndices(1)
      if (allocated.Status !== null)
        return { Value: null, Status: allocated.Status }
      progressSlot = allocated.Value as WasmPackedIndices
    }
    const slot = progressSlot
    const word = (): Int32Array => {
      const view = slot.View()
      return new Int32Array(view.buffer, view.byteOffset, 1)
    }
    word()[0] = progress[0]
    const result = call(slot)
    progress[0] = word()[0]
    return result
  }

  return createPackedEngine<
    WasmPackedBytes,
    WasmPackedIndices,
    WasmPackedKey,
    WasmPackedMatch
  >({
    kind: 'wasm',
    suiteP384: module.PackedSuiteP384,
    guard,
    allocateBytes: length => module.PackedAllocateBytes(length),
    allocateIndices: length => module.PackedAllocateIndices(length),
    bytesView: bytes => bytes.View(),
    indicesView: indices => indices.View(),
    freeBytes: bytes => bytes.delete(),
    freeIndices: indices => indices.delete(),
    generateKey: suite => module.PackedGenerateKey(suite),
    keyFromBytes: (suite, key) => module.PackedKeyFromBytes(suite, key),
    sortPoints: (suite, points, permutation) =>
      module.PackedSortPoints(suite, points, permutation),
    exportKey: key => key.ExportBytes(),
    maskValues: (key, values, offsets, out, progress) =>
      withProgress(
        progress,
        () => [
          ['the values', values.View()],
          ['the value offsets', offsets.View()],
          ['the output', out.View()]
        ],
        slot => key.MaskValues(values, offsets, out, slot)
      ),
    reMaskPoints: (key, points, out, progress) =>
      withProgress(
        progress,
        () => [
          ['the points', points.View()],
          ['the output', out.View()]
        ],
        slot => key.ReMaskPoints(points, out, slot)
      ),
    deleteKey: key => key.delete(),
    createMatch: key => key.CreateMatch(),
    addSetupPiece: (match, bytes, length) => match.AddSetupPiece(bytes, length),
    sealSetup: match => match.SealSetup(),
    matchResponsePiece: (match, bytes, length, progress) =>
      withProgress(
        progress,
        () => [['the response piece', bytes.View().subarray(0, length)]],
        slot => match.MatchResponsePiece(bytes, length, slot)
      ),
    finish: (match, progress) =>
      withProgress(
        progress,
        () => [],
        slot => match.Finish(slot)
      ),
    copyMatches: (match, responseIndices, setupIndices) =>
      match.CopyMatches(responseIndices, setupIndices),
    deleteMatch: match => match.delete()
  })
}
