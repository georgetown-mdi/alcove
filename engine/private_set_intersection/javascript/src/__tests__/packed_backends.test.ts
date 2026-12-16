import * as fs from 'fs'
import * as path from 'path'

import {
  NativePacked,
  PackedBytes,
  PackedEngine,
  PackedEngineError,
  PackedIndices,
  PackedKey,
  PackedStatusCode,
  PackedSuites,
  WasmPackedModule,
  createNativePackedEngine,
  createWasmPackedEngine
} from '../packed'
import loadWasmEngine from '../packed_wasm_node'
import psi from 'psi_wasm_node'

// The typed packed API on both backends: the WebAssembly module against the
// P-384 known answers, and the native addon against the module, byte for
// byte. The addon is PSI_NATIVE_ADDON, else the Bazel output of
// //private_set_intersection/napi:addon; without one the native half is
// skipped, unless PSI_REQUIRE_NATIVE is set, when it fails.
const nativeAddonPath =
  process.env.PSI_NATIVE_ADDON ??
  path.resolve(
    __dirname,
    '../../../../bazel-bin/private_set_intersection/napi/psi_native.node'
  )
const nativeEnabled =
  fs.existsSync(nativeAddonPath) || !!process.env.PSI_REQUIRE_NATIVE
const withNative = nativeEnabled ? test : test.skip

const loadNativeEngine = (): PackedEngine => {
  const addon = { exports: {} as { Packed: NativePacked } }
  process.dlopen(addon, nativeAddonPath)
  return createNativePackedEngine(addon.exports.Packed)
}

const P384 = PackedSuites.P384.id
const POINT_BYTES = PackedSuites.P384.pointBytes

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex')
const fromHex = (text: string): Uint8Array =>
  new Uint8Array(Buffer.from(text, 'hex'))

const bytesOf = (engine: PackedEngine, data: Uint8Array): PackedBytes => {
  const buffer = engine.allocateBytes(data.length)
  buffer.view().set(data)
  return buffer
}

// The values written straight into the engine's buffer, with N + 1 offsets.
const packValues = (
  engine: PackedEngine,
  values: Uint8Array[]
): [PackedBytes, PackedIndices] => {
  const offsets = engine.allocateIndices(values.length + 1)
  const ends = offsets.view()
  values.forEach((value, i) => (ends[i + 1] = ends[i] + value.length))
  const bytes = engine.allocateBytes(ends[values.length])
  const into = bytes.view()
  values.forEach((value, i) => into.set(value, offsets.view()[i]))
  return [bytes, offsets]
}

const numbered = (count: number): Uint8Array[] =>
  Array.from({ length: count }, (_, i) =>
    new TextEncoder().encode(`value-${i}`)
  )

const mask = (
  engine: PackedEngine,
  key: PackedKey,
  values: Uint8Array[],
  progress?: Int32Array
): PackedBytes => {
  const [bytes, offsets] = packValues(engine, values)
  const out = engine.allocateBytes(values.length * POINT_BYTES)
  key.maskValues(bytes, offsets, out, { progress })
  bytes.free()
  offsets.free()
  return out
}

const reMask = (
  engine: PackedEngine,
  key: PackedKey,
  points: PackedBytes
): PackedBytes => {
  const out = engine.allocateBytes(points.length)
  key.reMaskPoints(points, out)
  return out
}

// The match of `response` against the sorted `setup`, each fed through one
// reused piece buffer of `pieceBytes` bytes.
const match = (
  engine: PackedEngine,
  key: PackedKey,
  setup: Uint8Array,
  response: Uint8Array,
  pieceBytes: number
): { counts: unknown; responseIndices: number[]; setupIndices: number[] } => {
  const piece = engine.allocateBytes(pieceBytes)
  const streamed = key.createMatch()
  for (let at = 0; at < setup.length; at += pieceBytes) {
    const chunk = setup.subarray(at, at + pieceBytes)
    piece.view().set(chunk)
    streamed.addSetupPiece(piece, chunk.length)
  }
  streamed.sealSetup()
  for (let at = 0; at < response.length; at += pieceBytes) {
    const chunk = response.subarray(at, at + pieceBytes)
    piece.view().set(chunk)
    streamed.matchResponsePiece(piece, chunk.length)
  }
  const counts = streamed.finish()
  const responseIndices = engine.allocateIndices(counts.matchCount)
  const setupIndices = engine.allocateIndices(counts.matchCount)
  streamed.copyMatches(responseIndices, setupIndices)
  const result = {
    counts,
    responseIndices: [...responseIndices.view()],
    setupIndices: [...setupIndices.view()]
  }
  for (const buffer of [piece, responseIndices, setupIndices]) buffer.free()
  streamed.delete()
  return result
}

type Vector = {
  maskingKeyHex: string
  reMaskingKeyHex: string
  inputUtf8Hex: string
  maskedHex: string
  reMaskedHex: string
  unmaskedHex: string
}
type Vectors = {
  vectors: Vector[]
  refusals: Array<{ name: string; hex: string }>
}

// A copy of packages/core/test/vectors/psi-p384-masking-vectors.json, kept
// identical by scripts/engine-masking-vectors.test.mjs.
const vectorsFile: Vectors = JSON.parse(
  fs.readFileSync(
    path.resolve(
      __dirname,
      '../../../cpp/packed/testdata/psi-p384-masking-vectors.json'
    ),
    'utf8'
  )
)

const byKeys = (): Vector[][] => {
  const groups = new Map<string, Vector[]>()
  for (const vector of vectorsFile.vectors) {
    const id = vector.maskingKeyHex + vector.reMaskingKeyHex
    groups.set(id, [...(groups.get(id) ?? []), vector])
  }
  return [...groups.values()]
}

// Every output of the five operations on the vectors, as hex and indices.
const vectorOutputs = (engine: PackedEngine): unknown[] =>
  byKeys().map(group => {
    const masking = engine.keyFromBytes(P384, fromHex(group[0].maskingKeyHex))
    const reMasking = engine.keyFromBytes(
      P384,
      fromHex(group[0].reMaskingKeyHex)
    )
    const masked = mask(
      engine,
      masking,
      group.map(vector => fromHex(vector.inputUtf8Hex))
    )
    const reMasked = reMask(engine, reMasking, masked)
    const setup = bytesOf(
      engine,
      fromHex(group.map(v => v.unmaskedHex).join(''))
    )
    const permutation = engine.allocateIndices(group.length)
    engine.sortPoints(P384, setup, permutation)
    const outputs = {
      key: hex(masking.exportBytes()),
      masked: hex(masked.view()),
      reMasked: hex(reMasked.view()),
      sorted: hex(setup.view()),
      permutation: [...permutation.view()],
      match: match(
        engine,
        masking,
        setup.view().slice(),
        reMasked.view().slice(),
        50
      )
    }
    for (const buffer of [masked, reMasked, setup, permutation]) buffer.free()
    masking.delete()
    reMasking.delete()
    return outputs
  })

// The five operations over `count` values under fixed keys, with the
// response fed in pieces of 7 points and of whole chunks.
const largeOutputs = (engine: PackedEngine, count: number): unknown => {
  const setupKey = engine.keyFromBytes(P384, fromHex('01'.repeat(48)))
  const requestKey = engine.keyFromBytes(P384, fromHex('02'.repeat(48)))
  const values = numbered(count)
  const setup = mask(engine, setupKey, values.slice(0, count - 100))
  engine.sortPoints(
    P384,
    setup,
    engine.allocateIndices(setup.length / POINT_BYTES)
  )
  const request = mask(engine, requestKey, values.slice(100))
  const response = reMask(engine, setupKey, request)
  const outputs = {
    setup: hex(setup.view()),
    response: hex(response.view()),
    small: match(
      engine,
      requestKey,
      setup.view().slice(),
      response.view().slice(),
      7 * POINT_BYTES
    ),
    whole: match(
      engine,
      requestKey,
      setup.view().slice(),
      response.view().slice(),
      response.length
    )
  }
  setupKey.delete()
  requestKey.delete()
  return outputs
}

type Outcome = { code: number; message: string } | 'ok'

const outcome = (call: () => unknown): Outcome => {
  try {
    call()
    return 'ok'
  } catch (error) {
    if (!(error instanceof PackedEngineError)) throw error
    return { code: error.code, message: error.message }
  }
}

// A progress slot over the first word of `buffer`.
const slotOver = (buffer: PackedBytes | PackedIndices): Int32Array => {
  const view = buffer.view()
  return new Int32Array(view.buffer, view.byteOffset, 1)
}

// The outcome of `call` given a progress slot over `buffer`, which a refused
// call leaves as it was.
const outcomeOver = (
  buffer: PackedBytes | PackedIndices,
  call: (progress: Int32Array) => unknown
): Outcome => {
  const view = buffer.view()
  const before = new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
  const kept = before.slice()
  const result = outcome(() => call(slotOver(buffer)))
  expect(result).not.toBe('ok')
  expect(before).toEqual(kept)
  return result
}

// A Uint8Array of `bytes` whose own `length` property says `length`.
const withLength = (bytes: Uint8Array, length: number): Uint8Array =>
  Object.defineProperty(new Uint8Array(bytes), 'length', { value: length })

class ClaimsKeyLength extends Uint8Array {
  get length(): number {
    return PackedSuites.P384.keyBytes
  }
}

const detached = (): Uint8Array => {
  const bytes = new Uint8Array(PackedSuites.P384.keyBytes)
  structuredClone(bytes.buffer, { transfer: [bytes.buffer] })
  return bytes
}

const throwingProxy = <T extends object>(target: T): T =>
  new Proxy(target, {
    get: () => {
      throw new Error('a trap ran')
    },
    getPrototypeOf: () => {
      throw new Error('a trap ran')
    }
  })

const keyLengthMessage = (length: number): string =>
  `a P-384 masking key is ${PackedSuites.P384.keyBytes} bytes, not ${length}`

// Keys whose properties disagree with their bytes, or that are no Uint8Array,
// each with the refusal a key import gives.
const malformedKeys = (): Array<[string, unknown, Outcome]> => [
  [
    'overstated length',
    withLength(new Uint8Array(10).fill(1), 64),
    { code: PackedStatusCode.INVALID_ARGUMENT, message: keyLengthMessage(10) }
  ],
  [
    'subclass length getter',
    new ClaimsKeyLength(10).fill(1),
    { code: PackedStatusCode.INVALID_ARGUMENT, message: keyLengthMessage(10) }
  ],
  [
    'detached',
    detached(),
    { code: PackedStatusCode.INVALID_ARGUMENT, message: keyLengthMessage(0) }
  ],
  [
    'Uint8Array prototype',
    Object.create(Uint8Array.prototype),
    {
      code: PackedStatusCode.INVALID_ARGUMENT,
      message: 'the key must be a Uint8Array'
    }
  ],
  [
    'proxy',
    throwingProxy(new Uint8Array(PackedSuites.P384.keyBytes).fill(1)),
    {
      code: PackedStatusCode.INVALID_ARGUMENT,
      message: 'the key must be a Uint8Array'
    }
  ]
]

// Calls each backend refuses, with the refusal each gives. The shared*
// calls pass one buffer for two arguments of one element type, the only way
// two arguments of different buffers share memory through this API; the
// progress* calls pass a progress slot laid over one of the call's buffers.
// The addon's refusals of the other pairs are in packed_native.test.ts.
const refusals = (
  engine: PackedEngine,
  other: PackedEngine
): Record<string, Outcome> => {
  const key = engine.generateKey(P384)
  const [values, offsets] = packValues(engine, numbered(2))
  const out = engine.allocateBytes(2 * POINT_BYTES)
  const reMaskOut = engine.allocateBytes(3 * POINT_BYTES)
  const freed = engine.allocateBytes(1)
  freed.free()
  const setupKey = engine.generateKey(P384)
  const setup = mask(engine, setupKey, numbered(4))
  engine.sortPoints(P384, setup, engine.allocateIndices(4))
  const matched = reMask(engine, setupKey, mask(engine, key, numbered(3)))
  const response = bytesOf(engine, matched.view())
  response.view()[POINT_BYTES] = 0x04
  const unsealed = key.createMatch()
  // One masking thread, so native refuses the bad point in the piece that
  // holds it, as WebAssembly does (packed/match.h).
  const sealed = key.createMatch({ maxThreads: 1 })
  sealed.addSetupPiece(setup)
  sealed.sealSetup()
  const finished = key.createMatch()
  finished.addSetupPiece(setup)
  finished.sealSetup()
  finished.matchResponsePiece(matched)
  const pairs = engine.allocateIndices(finished.finish().matchCount)
  const freedIndices = engine.allocateIndices(pairs.length)
  freedIndices.free()
  const deletedKey = engine.generateKey(P384)
  deletedKey.delete()
  const results: Record<string, Outcome> = {
    unknownSuite: outcome(() => engine.generateKey(1)),
    fractionalSuite: outcome(() => engine.generateKey(0.5)),
    shortKey: outcome(() => engine.keyFromBytes(P384, new Uint8Array(47))),
    zeroKey: outcome(() => engine.keyFromBytes(P384, new Uint8Array(48))),
    arrayKey: outcome(() =>
      engine.keyFromBytes(P384, [1, 2] as unknown as Uint8Array)
    ),
    negativeLength: outcome(() => engine.allocateBytes(-1)),
    shortOutput: outcome(() =>
      key.maskValues(values, offsets, engine.allocateBytes(2 * POINT_BYTES - 1))
    ),
    emptyProgress: outcome(() =>
      key.maskValues(values, offsets, out, { progress: new Int32Array(0) })
    ),
    negativeThreads: outcome(() =>
      key.maskValues(values, offsets, out, { maxThreads: -1 })
    ),
    shadowedProgress: outcome(() =>
      key.maskValues(values, offsets, out, {
        progress: Object.create(Int32Array.prototype)
      })
    ),
    freedBuffer: outcome(() => key.reMaskPoints(freed, out)),
    freedIndices: outcome(() => finished.copyMatches(freedIndices, pairs)),
    freedView: outcome(() => freed.view()),
    otherEngine: outcome(() =>
      key.reMaskPoints(other.allocateBytes(POINT_BYTES), out)
    ),
    ...Object.fromEntries(
      malformedKeys().map(([name, malformed]) => [
        `key: ${name}`,
        outcome(() => engine.keyFromBytes(P384, malformed as Uint8Array))
      ])
    ),
    longPiece: outcome(() => sealed.matchResponsePiece(response, 1000)),
    deletedKey: outcome(() => deletedKey.exportBytes()),
    unsealedResponse: outcome(() => unsealed.matchResponsePiece(response)),
    copyBeforeFinish: outcome(() =>
      unsealed.copyMatches(engine.allocateIndices(0), engine.allocateIndices(0))
    ),
    refusedResponse: outcome(() => sealed.matchResponsePiece(response)),
    refusedAgain: outcome(() => sealed.finish()),
    sharedMaskBuffer: outcome(() => key.maskValues(out, offsets, out)),
    sharedReMaskBuffer: outcome(() => key.reMaskPoints(out, out)),
    sharedCopyBuffer: outcome(() => finished.copyMatches(pairs, pairs)),
    progressOverValues: outcomeOver(values, progress =>
      key.maskValues(values, offsets, out, { progress })
    ),
    progressOverOffsets: outcomeOver(offsets, progress =>
      key.maskValues(values, offsets, out, { progress })
    ),
    progressOverMaskOutput: outcomeOver(out, progress =>
      key.maskValues(values, offsets, out, { progress })
    ),
    progressOverPoints: outcomeOver(matched, progress =>
      key.reMaskPoints(matched, reMaskOut, { progress })
    ),
    progressOverReMaskOutput: outcomeOver(reMaskOut, progress =>
      key.reMaskPoints(matched, reMaskOut, { progress })
    ),
    progressOverPiece: outcomeOver(response, progress =>
      sealed.matchResponsePiece(response, undefined, progress)
    ),
    ...Object.fromEntries(
      vectorsFile.refusals.map(refusal => [
        `malformed ${refusal.name}`,
        outcome(() => {
          const points = bytesOf(engine, fromHex(refusal.hex))
          key.reMaskPoints(points, engine.allocateBytes(points.length))
        })
      ])
    )
  }
  for (const instance of [unsealed, sealed, finished, key, setupKey])
    instance.delete()
  return results
}

describe('Packed engine', () => {
  let wasm: PackedEngine
  let native: PackedEngine
  beforeAll(async () => {
    wasm = await loadWasmEngine()
    if (nativeEnabled) native = loadNativeEngine()
  })

  test('the WebAssembly buffers are views of module memory', () => {
    expect(wasm.backend).toBe('wasm')
    const a = wasm.allocateBytes(4)
    const b = wasm.allocateBytes(4)
    expect(a.view().buffer).toBe(b.view().buffer)
    a.view().set([1, 2, 3, 4])
    expect([...a.view()]).toEqual([1, 2, 3, 4])
    a.free()
    b.free()
  })

  test('a new WebAssembly buffer starts zeroed', () => {
    for (let i = 0; i < 4; i += 1) {
      const bytes = wasm.allocateBytes(64)
      const indices = wasm.allocateIndices(16)
      expect(bytes.view().every(byte => byte === 0)).toBe(true)
      expect(indices.view().every(index => index === 0)).toBe(true)
      bytes.view().fill(0xff)
      indices.view().fill(0xffffffff)
      bytes.free()
      indices.free()
    }
  })

  test("WebAssembly matches the P-384 vectors' points", () => {
    const outputs = vectorOutputs(wasm) as Array<{
      masked: string
      reMasked: string
      match: { counts: unknown }
    }>
    byKeys().forEach((group, i) => {
      expect(outputs[i].masked).toBe(group.map(v => v.maskedHex).join(''))
      expect(outputs[i].reMasked).toBe(group.map(v => v.reMaskedHex).join(''))
      expect(outputs[i].match.counts).toEqual({
        setupCount: group.length,
        responseCount: group.length,
        matchCount: group.length
      })
    })
  })

  withNative(
    'native output is byte-identical to WebAssembly on the vectors',
    () => {
      expect(native.backend).toBe('native')
      expect(vectorOutputs(native)).toEqual(vectorOutputs(wasm))
    }
  )

  withNative(
    'native output is byte-identical to WebAssembly past one unmask chunk',
    () => {
      const count = 4500
      const fromWasm = largeOutputs(wasm, count) as {
        small: { counts: unknown }
        whole: unknown
      }
      expect(fromWasm.small.counts).toEqual({
        setupCount: count - 100,
        responseCount: count - 100,
        matchCount: count - 200
      })
      expect(fromWasm.whole).toEqual(fromWasm.small)
      expect(largeOutputs(native, count)).toEqual(fromWasm)
    },
    120000
  )

  test('WebAssembly reports progress once the call returns', () => {
    const key = wasm.generateKey(P384)
    const progress = new Int32Array(1)
    progress[0] = 7
    mask(wasm, key, numbered(300), progress)
    expect(progress[0]).toBe(300)
    key.delete()
  })

  test('WebAssembly refuses one buffer passed as two arguments', () => {
    const key = wasm.generateKey(P384)
    const [values, offsets] = packValues(wasm, numbered(2))
    const points = mask(wasm, key, numbered(2))
    expect(outcome(() => key.reMaskPoints(points, points))).toEqual({
      code: PackedStatusCode.INVALID_ARGUMENT,
      message: 'the points and the output must not share memory'
    })
    const both = wasm.allocateBytes(2 * POINT_BYTES)
    both.view().set(values.view())
    expect(outcome(() => key.maskValues(both, offsets, both))).toEqual({
      code: PackedStatusCode.INVALID_ARGUMENT,
      message: 'the values and the output must not share memory'
    })
    const setupKey = wasm.generateKey(P384)
    const setup = mask(wasm, setupKey, numbered(2))
    wasm.sortPoints(P384, setup, wasm.allocateIndices(2))
    const streamed = key.createMatch()
    streamed.addSetupPiece(setup)
    streamed.sealSetup()
    streamed.matchResponsePiece(reMask(wasm, setupKey, points))
    expect(streamed.finish().matchCount).toBe(2)
    const indices = wasm.allocateIndices(2)
    expect(outcome(() => streamed.copyMatches(indices, indices))).toEqual({
      code: PackedStatusCode.INVALID_ARGUMENT,
      message:
        'the response indices and the setup indices must not share memory'
    })
    for (const instance of [streamed, key, setupKey]) instance.delete()
  })

  // Called raw, the module's key import reads the key through the typed
  // array's own slots, so no caller code runs inside it: a JavaScript
  // exception crossing the module's frame would leak its stack until it trapped.
  test('the WebAssembly key import reads only the bytes a key has', async () => {
    const module = (await psi()) as unknown as WasmPackedModule
    for (let i = 0; i < 300; i += 1) {
      for (const [name, malformed, expected] of malformedKeys()) {
        const result = module.PackedKeyFromBytes(P384, malformed as Uint8Array)
        const status = expected as { code: number; message: string }
        expect([name, result]).toEqual([
          name,
          {
            Value: null,
            Status: { StatusCode: status.code, Message: status.message }
          }
        ])
      }
    }
    const bytes = fromHex('01'.repeat(PackedSuites.P384.keyBytes))
    const understated = module.PackedKeyFromBytes(P384, withLength(bytes, 10))
    expect(understated.Status).toBeNull()
    const key = understated.Value as NonNullable<typeof understated.Value>
    expect(hex(key.ExportBytes().Value as Uint8Array)).toBe(hex(bytes))
    key.delete()
    expect(vectorOutputs(createWasmPackedEngine(module))).toEqual(
      vectorOutputs(wasm)
    )
  })

  test('malformed arguments leave the WebAssembly engine running', async () => {
    const engine = await loadWasmEngine()
    const key = engine.generateKey(P384)
    const [values, offsets] = packValues(engine, numbered(2))
    const out = engine.allocateBytes(2 * POINT_BYTES)
    const progressSlots = (): unknown[] => [
      Object.create(Int32Array.prototype),
      throwingProxy(new Int32Array(1)),
      new Uint32Array(1)
    ]
    for (let i = 0; i < 300; i += 1) {
      for (const [, malformed] of malformedKeys())
        expect(
          outcome(() => engine.keyFromBytes(P384, malformed as Uint8Array))
        ).not.toBe('ok')
      for (const progress of progressSlots())
        expect(
          outcome(() =>
            key.maskValues(values, offsets, out, {
              progress: progress as Int32Array
            })
          )
        ).toEqual({
          code: PackedStatusCode.INVALID_ARGUMENT,
          message: 'the progress slot must be an Int32Array'
        })
    }
    for (const buffer of [values, offsets, out]) buffer.free()
    key.delete()
    expect(vectorOutputs(engine)).toEqual(vectorOutputs(wasm))
  })

  // The key's own bytes, whatever its `length` property says, as the native
  // addon reads them.
  const understatedKey = (engine: PackedEngine): string => {
    const key = engine.keyFromBytes(
      P384,
      withLength(fromHex('01'.repeat(PackedSuites.P384.keyBytes)), 10)
    )
    const exported = hex(key.exportBytes())
    key.delete()
    return exported
  }

  test('WebAssembly imports a key from its bytes, not its length property', () => {
    expect(understatedKey(wasm)).toBe('01'.repeat(PackedSuites.P384.keyBytes))
  })

  withNative(
    'native imports a key from its bytes, not its length property',
    () => {
      expect(understatedKey(native)).toBe(
        '01'.repeat(PackedSuites.P384.keyBytes)
      )
    }
  )

  withNative('both backends refuse the same calls the same way', async () => {
    const fromWasm = refusals(wasm, native)
    expect(fromWasm.unknownSuite).toMatchObject({
      code: PackedStatusCode.INVALID_ARGUMENT
    })
    expect(fromWasm.deletedKey).toEqual({
      code: PackedStatusCode.FAILED_PRECONDITION,
      message: 'the key has been deleted'
    })
    expect({
      freedBuffer: fromWasm.freedBuffer,
      freedIndices: fromWasm.freedIndices,
      freedView: fromWasm.freedView,
      otherEngine: fromWasm.otherEngine,
      shadowedProgress: fromWasm.shadowedProgress
    }).toEqual({
      freedBuffer: {
        code: PackedStatusCode.FAILED_PRECONDITION,
        message: 'the buffer for the points has been freed'
      },
      freedIndices: {
        code: PackedStatusCode.FAILED_PRECONDITION,
        message: 'the buffer for the response indices has been freed'
      },
      freedView: {
        code: PackedStatusCode.FAILED_PRECONDITION,
        message: 'the buffer has been freed'
      },
      otherEngine: {
        code: PackedStatusCode.INVALID_ARGUMENT,
        message: 'the buffer for the points is not one this engine allocated'
      },
      shadowedProgress: {
        code: PackedStatusCode.INVALID_ARGUMENT,
        message: 'the progress slot must be an Int32Array'
      }
    })
    for (const [name, , expected] of malformedKeys())
      expect([name, fromWasm[`key: ${name}`]]).toEqual([name, expected])
    expect(fromWasm.refusedAgain).toEqual(fromWasm.refusedResponse)
    expect((fromWasm.refusedResponse as { message: string }).message).toContain(
      'response element 1'
    )
    const shared = (a: string, b: string): Outcome => ({
      code: PackedStatusCode.INVALID_ARGUMENT,
      message: `${a} and ${b} must not share memory`
    })
    expect(fromWasm.sharedMaskBuffer).toEqual(
      shared('the values', 'the output')
    )
    expect(fromWasm.sharedReMaskBuffer).toEqual(
      shared('the points', 'the output')
    )
    expect(fromWasm.sharedCopyBuffer).toEqual(
      shared('the response indices', 'the setup indices')
    )
    expect({
      values: fromWasm.progressOverValues,
      offsets: fromWasm.progressOverOffsets,
      maskOutput: fromWasm.progressOverMaskOutput,
      points: fromWasm.progressOverPoints,
      reMaskOutput: fromWasm.progressOverReMaskOutput,
      piece: fromWasm.progressOverPiece
    }).toEqual({
      values: shared('the values', 'the progress slot'),
      offsets: shared('the value offsets', 'the progress slot'),
      maskOutput: shared('the output', 'the progress slot'),
      points: shared('the points', 'the progress slot'),
      reMaskOutput: shared('the output', 'the progress slot'),
      piece: shared('the response piece', 'the progress slot')
    })
    for (const [name, result] of Object.entries(fromWasm))
      expect([name, result]).not.toEqual([name, 'ok'])
    expect(refusals(native, wasm)).toEqual(fromWasm)
  })

  // The module may grow its memory, which detaches every view of it, so the
  // call's buffers, the engine's own progress slot and spare room for the
  // call's scratch are allocated before the view is taken.
  const acceptsProgressOverOtherBuffer = (engine: PackedEngine): void => {
    const key = engine.generateKey(P384)
    const [values, offsets] = packValues(engine, numbered(3))
    const out = engine.allocateBytes(3 * POINT_BYTES)
    key.maskValues(values, offsets, out, { progress: new Int32Array(1) })
    engine.allocateBytes(4 << 20).free()
    const slot = engine.allocateIndices(1)
    const progress = slotOver(slot)
    key.maskValues(values, offsets, out, { progress })
    expect(progress.buffer).toBe(slot.view().buffer)
    expect(progress[0]).toBe(3)
    for (const buffer of [values, offsets, out, slot]) buffer.free()
    key.delete()
  }

  test('WebAssembly accepts a progress slot over a buffer the call does not use', () => {
    acceptsProgressOverOtherBuffer(wasm)
  })

  withNative(
    'native accepts a progress slot over a buffer the call does not use',
    () => acceptsProgressOverOtherBuffer(native)
  )

  // The call reads only the first `length` bytes of the piece, so a slot in
  // the rest of it is outside every range the call uses. A point the match
  // still holds is counted by the finish that unmasks it (packed/match.h), so
  // the count is read after both.
  const progressPastPiece = (engine: PackedEngine): unknown => {
    const setupKey = engine.keyFromBytes(P384, fromHex('01'.repeat(48)))
    const key = engine.keyFromBytes(P384, fromHex('02'.repeat(48)))
    const setup = mask(engine, setupKey, numbered(1))
    const request = mask(engine, key, numbered(1))
    const response = reMask(engine, setupKey, request)
    const streamed = key.createMatch()
    streamed.addSetupPiece(setup)
    streamed.sealSetup()
    const piece = engine.allocateBytes(POINT_BYTES + 7)
    piece.view().set(response.view())
    engine.allocateBytes(4 << 20).free()
    const view = piece.view()
    const progress = new Int32Array(view.buffer, view.byteOffset + 52, 1)
    const result = {
      outcome: outcome(() =>
        streamed.matchResponsePiece(piece, POINT_BYTES, progress)
      ),
      counts: streamed.finish(progress),
      progress: progress[0]
    }
    for (const buffer of [setup, request, response, piece]) buffer.free()
    for (const instance of [streamed, key, setupKey]) instance.delete()
    return result
  }

  withNative(
    'both backends accept a progress slot in the piece past its length',
    () => {
      const fromWasm = progressPastPiece(wasm)
      expect(fromWasm).toEqual({
        outcome: 'ok',
        progress: 1,
        counts: { setupCount: 1, responseCount: 1, matchCount: 1 }
      })
      expect(progressPastPiece(native)).toEqual(fromWasm)
    }
  )

  // A throwing allocation inside an operation aborts the module, while a
  // buffer the module cannot allocate is a refusal that leaves it usable.
  test('a WebAssembly allocation failure stops the engine and a new one works', async () => {
    const engine = await loadWasmEngine()
    const count = 1 << 22
    const points = engine.allocateBytes(count * POINT_BYTES)
    const permutation = engine.allocateIndices(count)
    const held: PackedBytes[] = []
    let refusal: Outcome = 'ok'
    for (let size = 64 << 20; size >= 256 << 10; size /= 2) {
      for (;;) {
        const result = outcome(() => held.push(engine.allocateBytes(size)))
        if (result === 'ok') continue
        refusal = result
        break
      }
    }
    expect(refusal).toEqual({
      code: PackedStatusCode.RESOURCE_EXHAUSTED,
      message: 'the PSI engine could not allocate memory'
    })

    // The sort's placement bits need count / 8 bytes, more than is left.
    let stopped: unknown
    try {
      engine.sortPoints(P384, points, permutation)
    } catch (error) {
      stopped = error
    }
    expect(stopped).toBeInstanceOf(PackedEngineError)
    expect((stopped as PackedEngineError).engineStopped).toBe(true)
    expect(() => engine.allocateBytes(1)).toThrow(stopped as Error)
    expect(() => held[0].view()).toThrow(stopped as Error)

    const fresh = await loadWasmEngine()
    const key = fresh.generateKey(P384)
    expect(mask(fresh, key, numbered(3)).length).toBe(3 * POINT_BYTES)
    key.delete()
  }, 120000)
})
