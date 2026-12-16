import {
  PackedBytes,
  PackedEngine,
  PackedEngineError,
  PackedIndices,
  PackedKey,
  PackedMaskingOptions,
  PackedMatch,
  PackedMatchCounts,
  PackedStatusCode,
  PackedSuites
} from './api'

/** @internal */
export type RawStatus = {
  readonly StatusCode: number
  readonly Message: string
}

/** @internal */
export type RawResult<T> = {
  readonly Value: T | null
  readonly Status: RawStatus | null
}

/** @internal */
export type RawCounts = {
  readonly SetupCount: number
  readonly ResponseCount: number
  readonly MatchCount: number
}

/**
 * @internal
 * One backend's raw calls, each returning the bindings' { Value, Status }.
 * The engine below checks every argument the two backends would check
 * differently, so both refuse the same calls with the same messages.
 */
export interface Backend<Bytes, Indices, Key, Match> {
  readonly kind: 'native' | 'wasm'
  readonly suiteP384: number
  /** Runs one raw call; the wasm backend reports a module abort here. */
  guard<T>(call: () => T): T
  allocateBytes(length: number): RawResult<Bytes>
  allocateIndices(length: number): RawResult<Indices>
  bytesView(bytes: Bytes): Uint8Array
  indicesView(indices: Indices): Uint32Array
  freeBytes(bytes: Bytes): void
  freeIndices(indices: Indices): void
  generateKey(suite: number): RawResult<Key>
  keyFromBytes(suite: number, key: Uint8Array): RawResult<Key>
  sortPoints(
    suite: number,
    points: Bytes,
    permutation: Indices
  ): RawResult<null>
  exportKey(key: Key): RawResult<Uint8Array>
  maskValues(
    key: Key,
    values: Bytes,
    offsets: Indices,
    out: Bytes,
    progress: Int32Array | undefined,
    maxThreads: number
  ): RawResult<null>
  reMaskPoints(
    key: Key,
    points: Bytes,
    out: Bytes,
    progress: Int32Array | undefined,
    maxThreads: number
  ): RawResult<null>
  deleteKey(key: Key): void
  createMatch(key: Key, maxThreads: number): RawResult<Match>
  addSetupPiece(match: Match, bytes: Bytes, length: number): RawResult<null>
  sealSetup(match: Match): RawResult<null>
  matchResponsePiece(
    match: Match,
    bytes: Bytes,
    length: number,
    progress: Int32Array | undefined
  ): RawResult<null>
  finish(match: Match, progress: Int32Array | undefined): RawResult<RawCounts>
  copyMatches(
    match: Match,
    responseIndices: Indices,
    setupIndices: Indices
  ): RawResult<null>
  deleteMatch(match: Match): void
}

const MAX_UINT32 = 4294967295

const refusal = (message: string): PackedEngineError =>
  new PackedEngineError(PackedStatusCode.INVALID_ARGUMENT, message)

const deleted = (what: string): PackedEngineError =>
  new PackedEngineError(
    PackedStatusCode.FAILED_PRECONDITION,
    `the ${what} has been deleted`
  )

const unwrap = <T>(result: RawResult<T>): T => {
  if (result.Status !== null)
    throw new PackedEngineError(result.Status.StatusCode, result.Status.Message)
  return result.Value as T
}

const uint32 = (value: unknown, what: string): number => {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > MAX_UINT32
  )
    throw refusal(`${what} must be an integer from 0 to ${MAX_UINT32}`)
  return value
}

const progressArg = (progress: unknown): Int32Array | undefined => {
  if (progress === undefined) return undefined
  if (!(progress instanceof Int32Array))
    throw refusal('the progress slot must be an Int32Array')
  if (progress.length === 0) throw refusal('the progress slot has no elements')
  return progress
}

const maxThreadsArg = (maxThreads: unknown): number =>
  maxThreads === undefined ? 0 : uint32(maxThreads, 'the thread limit')

/**
 * @internal
 * The typed API over `backend`.
 */
export const createPackedEngine = <Bytes, Indices, Key, Match>(
  backend: Backend<Bytes, Indices, Key, Match>
): PackedEngine => {
  if (backend.suiteP384 !== PackedSuites.P384.id)
    throw new PackedEngineError(
      PackedStatusCode.INTERNAL,
      `the engine's P-384 suite id is ${backend.suiteP384}, not ${PackedSuites.P384.id}`
    )
  const { guard } = backend

  // The raw buffer behind each buffer this engine made, null once freed.
  const bytesOf = new WeakMap<PackedBytes, { raw: Bytes | null }>()
  const indicesOf = new WeakMap<PackedIndices, { raw: Indices | null }>()

  const rawBuffer = <Public extends object, Raw>(
    owners: WeakMap<Public, { raw: Raw | null }>,
    buffer: unknown,
    what: string
  ): Raw => {
    const slot =
      typeof buffer === 'object' && buffer !== null
        ? owners.get(buffer as Public)
        : undefined
    if (slot === undefined)
      throw refusal(`${what} is not a buffer this engine allocated`)
    if (slot.raw === null)
      throw new PackedEngineError(
        PackedStatusCode.FAILED_PRECONDITION,
        `${what} has been freed`
      )
    return slot.raw
  }
  const rawBytes = (buffer: unknown, what: string): Bytes =>
    rawBuffer(bytesOf, buffer, what)
  const rawIndices = (buffer: unknown, what: string): Indices =>
    rawBuffer(indicesOf, buffer, what)

  const pieceLength = (
    bytes: PackedBytes,
    length: number | undefined
  ): number => {
    if (length === undefined) return bytes.length
    uint32(length, 'the piece length')
    if (length > bytes.length)
      throw refusal(
        `the piece length, ${length}, is past the buffer's ${bytes.length} bytes`
      )
    return length
  }

  const wrapMatch = (match: Match): PackedMatch => {
    let live: Match | null = match
    const raw = (): Match => {
      if (live === null) throw deleted('match')
      return live
    }
    return {
      addSetupPiece(bytes, length) {
        const piece = rawBytes(bytes, 'the setup piece')
        const used = pieceLength(bytes, length)
        unwrap(guard(() => backend.addSetupPiece(raw(), piece, used)))
      },
      sealSetup() {
        unwrap(guard(() => backend.sealSetup(raw())))
      },
      matchResponsePiece(bytes, length, progress) {
        const piece = rawBytes(bytes, 'the response piece')
        const used = pieceLength(bytes, length)
        const slot = progressArg(progress)
        unwrap(
          guard(() => backend.matchResponsePiece(raw(), piece, used, slot))
        )
      },
      finish(progress): PackedMatchCounts {
        const slot = progressArg(progress)
        const counts = unwrap(guard(() => backend.finish(raw(), slot)))
        return {
          setupCount: counts.SetupCount,
          responseCount: counts.ResponseCount,
          matchCount: counts.MatchCount
        }
      },
      copyMatches(responseIndices, setupIndices) {
        const response = rawIndices(responseIndices, 'the response indices')
        const setup = rawIndices(setupIndices, 'the setup indices')
        unwrap(guard(() => backend.copyMatches(raw(), response, setup)))
      },
      delete() {
        if (live === null) return
        const freed = live
        live = null
        guard(() => backend.deleteMatch(freed))
      }
    }
  }

  const wrapKey = (key: Key): PackedKey => {
    let live: Key | null = key
    const raw = (): Key => {
      if (live === null) throw deleted('key')
      return live
    }
    return {
      exportBytes() {
        return unwrap(guard(() => backend.exportKey(raw())))
      },
      maskValues(values, offsets, out, options: PackedMaskingOptions = {}) {
        const input = rawBytes(values, 'the values')
        const ends = rawIndices(offsets, 'the value offsets')
        const output = rawBytes(out, 'the output')
        const progress = progressArg(options.progress)
        const maxThreads = maxThreadsArg(options.maxThreads)
        unwrap(
          guard(() =>
            backend.maskValues(raw(), input, ends, output, progress, maxThreads)
          )
        )
      },
      reMaskPoints(points, out, options: PackedMaskingOptions = {}) {
        const input = rawBytes(points, 'the points')
        const output = rawBytes(out, 'the output')
        const progress = progressArg(options.progress)
        const maxThreads = maxThreadsArg(options.maxThreads)
        unwrap(
          guard(() =>
            backend.reMaskPoints(raw(), input, output, progress, maxThreads)
          )
        )
      },
      createMatch(options = {}) {
        const maxThreads = maxThreadsArg(options.maxThreads)
        return wrapMatch(
          unwrap(guard(() => backend.createMatch(raw(), maxThreads)))
        )
      },
      delete() {
        if (live === null) return
        const freed = live
        live = null
        guard(() => backend.deleteKey(freed))
      }
    }
  }

  return {
    backend: backend.kind,
    allocateBytes(length) {
      const raw = unwrap(
        guard(() => backend.allocateBytes(uint32(length, 'the buffer length')))
      )
      const slot: { raw: Bytes | null } = { raw }
      const buffer: PackedBytes = {
        length,
        view: () =>
          guard(() => backend.bytesView(rawBytes(buffer, 'the buffer'))),
        free() {
          if (slot.raw === null) return
          const freed = slot.raw
          slot.raw = null
          guard(() => backend.freeBytes(freed))
        }
      }
      bytesOf.set(buffer, slot)
      return buffer
    },
    allocateIndices(length) {
      const raw = unwrap(
        guard(() =>
          backend.allocateIndices(uint32(length, 'the buffer length'))
        )
      )
      const slot: { raw: Indices | null } = { raw }
      const buffer: PackedIndices = {
        length,
        view: () =>
          guard(() => backend.indicesView(rawIndices(buffer, 'the buffer'))),
        free() {
          if (slot.raw === null) return
          const freed = slot.raw
          slot.raw = null
          guard(() => backend.freeIndices(freed))
        }
      }
      indicesOf.set(buffer, slot)
      return buffer
    },
    generateKey(suite) {
      return wrapKey(unwrap(guard(() => backend.generateKey(suite))))
    },
    keyFromBytes(suite, key) {
      if (!(key instanceof Uint8Array))
        throw refusal('the key must be a Uint8Array')
      return wrapKey(unwrap(guard(() => backend.keyFromBytes(suite, key))))
    },
    sortPoints(suite, points, permutation) {
      const input = rawBytes(points, 'the points')
      const order = rawIndices(permutation, 'the permutation')
      unwrap(guard(() => backend.sortPoints(suite, input, order)))
    }
  }
}
