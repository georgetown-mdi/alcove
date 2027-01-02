import * as fs from 'fs'
import * as path from 'path'
import { Worker } from 'worker_threads'

// The native addon's `Packed` export (napi/packed_napi.cpp), called raw: its
// output against the P-384 known answers, its refusals, and its load and
// teardown on the main thread and on worker threads. The addon is
// PSI_NATIVE_ADDON, else the one CMake builds in engine/build-native; without
// one the suite is skipped, unless PSI_REQUIRE_NATIVE is set, when it fails.
const nativeAddonPath =
  process.env.PSI_NATIVE_ADDON ??
  path.resolve(__dirname, '../../../../build-native/psi_native.node')
const enabled =
  fs.existsSync(nativeAddonPath) || !!process.env.PSI_REQUIRE_NATIVE
const run = enabled ? test : test.skip

type Status = { StatusCode: number; Message: string }
type Result<T> = { Value: T | null; Status: Status | null }
type Progress = Int32Array | undefined

type PackedKey = {
  ExportBytes(): Result<Uint8Array>
  MaskValues(
    values: Uint8Array,
    offsets: Uint32Array,
    out: Uint8Array,
    progress?: Progress,
    maxThreads?: number
  ): Result<null>
  ReMaskPoints(
    points: Uint8Array,
    out: Uint8Array,
    progress?: Progress,
    maxThreads?: number
  ): Result<null>
  CreateMatch(maxThreads?: number): Result<PackedMatch>
  delete(): void
}

type PackedMatch = {
  AddSetupPiece(bytes: Uint8Array): Result<null>
  SealSetup(): Result<null>
  MatchResponsePiece(bytes: Uint8Array, progress?: Progress): Result<null>
  Finish(progress?: Progress): Result<{
    SetupCount: number
    ResponseCount: number
    MatchCount: number
  }>
  CopyMatches(
    responseIndices: Uint32Array,
    setupIndices: Uint32Array
  ): Result<null>
  delete(): void
}

type Packed = {
  Suite: { P384: number }
  GenerateKey(suite: unknown): Result<PackedKey>
  KeyFromBytes(suite: unknown, key: unknown): Result<PackedKey>
  SortPoints(
    suite: unknown,
    points: unknown,
    permutation: unknown
  ): Result<null>
}

const INVALID_ARGUMENT = 3
const FAILED_PRECONDITION = 9
const POINT_BYTES = 49

const loadPacked = (): Packed => {
  const addon = { exports: {} as { Packed: Packed } }
  process.dlopen(addon, nativeAddonPath)
  return addon.exports.Packed
}

const ok = <T>(result: Result<T>): T => {
  expect(result.Status).toBeNull()
  return result.Value as T
}

const refused = <T>(result: Result<T>, code: number): string => {
  expect(result.Value).toBeNull()
  expect(result.Status).not.toBeNull()
  expect(result.Status!.StatusCode).toBe(code)
  return result.Status!.Message
}

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex')
const fromHex = (text: string): Uint8Array =>
  new Uint8Array(Buffer.from(text, 'hex'))

// The values as one buffer of UTF-8 bytes plus N + 1 offsets.
const pack = (values: Uint8Array[]): [Uint8Array, Uint32Array] => {
  const offsets = new Uint32Array(values.length + 1)
  values.forEach((value, i) => (offsets[i + 1] = offsets[i] + value.length))
  const bytes = new Uint8Array(offsets[values.length])
  values.forEach((value, i) => bytes.set(value, offsets[i]))
  return [bytes, offsets]
}

const numbered = (count: number): [Uint8Array, Uint32Array] =>
  pack(
    Array.from({ length: count }, (_, i) =>
      new TextEncoder().encode(`value-${i}`)
    )
  )

const mask = (
  key: PackedKey,
  [values, offsets]: [Uint8Array, Uint32Array],
  progress?: Progress,
  maxThreads?: number
): Uint8Array => {
  const out = new Uint8Array((offsets.length - 1) * POINT_BYTES)
  ok(key.MaskValues(values, offsets, out, progress, maxThreads))
  return out
}

const reMask = (key: PackedKey, points: Uint8Array): Uint8Array => {
  const out = new Uint8Array(points.length)
  ok(key.ReMaskPoints(points, out))
  return out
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

// A copy of packages/testkit/vectors/psi-p384-masking-vectors.json, kept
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

describe('Packed native addon', () => {
  let packed: Packed
  beforeAll(() => {
    if (enabled) packed = loadPacked()
  })

  run('loads with the P-384 suite as id 0', () => {
    expect(packed.Suite.P384).toBe(0)
    for (const name of ['GenerateKey', 'KeyFromBytes', 'SortPoints'] as const)
      expect(typeof packed[name]).toBe('function')
  })

  run('loads a second time in one process', () => {
    const again = loadPacked()
    const key = ok(again.GenerateKey(again.Suite.P384))
    expect(ok(key.ExportBytes())).toHaveLength(48)
    key.delete()
  })

  run("matches the P-384 vectors' masked, re-masked and matched points", () => {
    const groups = byKeys()
    expect(groups.length).toBeGreaterThan(0)
    for (const group of groups) {
      const masking = ok(
        packed.KeyFromBytes(packed.Suite.P384, fromHex(group[0].maskingKeyHex))
      )
      const reMasking = ok(
        packed.KeyFromBytes(
          packed.Suite.P384,
          fromHex(group[0].reMaskingKeyHex)
        )
      )
      expect(hex(ok(masking.ExportBytes()))).toBe(group[0].maskingKeyHex)

      const masked = mask(
        masking,
        pack(group.map(vector => fromHex(vector.inputUtf8Hex)))
      )
      expect(hex(masked)).toBe(group.map(v => v.maskedHex).join(''))
      const reMasked = reMask(reMasking, masked)
      expect(hex(reMasked)).toBe(group.map(v => v.reMaskedHex).join(''))

      // The partner's setup is its own mask of the same values, which is
      // what the masking key's inverse makes of the re-masked points.
      const setup = fromHex(group.map(v => v.unmaskedHex).join(''))
      const permutation = new Uint32Array(group.length)
      ok(packed.SortPoints(packed.Suite.P384, setup, permutation))
      for (let j = 0; j < group.length; j += 1)
        expect(hex(setup.subarray(j * 49, (j + 1) * 49))).toBe(
          group[permutation[j]].unmaskedHex
        )

      const match = ok(masking.CreateMatch())
      ok(match.AddSetupPiece(setup))
      ok(match.SealSetup())
      for (let at = 0; at < reMasked.length; at += 50)
        ok(match.MatchResponsePiece(reMasked.subarray(at, at + 50)))
      expect(ok(match.Finish())).toEqual({
        SetupCount: group.length,
        ResponseCount: group.length,
        MatchCount: group.length
      })
      const responseIndices = new Uint32Array(group.length)
      const setupIndices = new Uint32Array(group.length)
      ok(match.CopyMatches(responseIndices, setupIndices))
      group.forEach((_, i) => {
        expect(responseIndices[i]).toBe(i)
        expect(permutation[setupIndices[i]]).toBe(i)
      })
      for (const instance of [match, masking, reMasking]) instance.delete()
    }
  })

  run("refuses the vectors' malformed points", () => {
    const key = ok(packed.GenerateKey(packed.Suite.P384))
    expect(vectorsFile.refusals.length).toBeGreaterThan(0)
    for (const refusal of vectorsFile.refusals) {
      const points = fromHex(refusal.hex)
      refused(
        key.ReMaskPoints(points, new Uint8Array(points.length)),
        INVALID_ARGUMENT
      )
    }
    key.delete()
  })

  run('masks on several threads into the caller buffer with progress', () => {
    const key = ok(packed.GenerateKey(packed.Suite.P384))
    const values = numbered(1000)
    const progress = new Int32Array(new SharedArrayBuffer(4))
    const threaded = mask(key, values, progress, 3)
    expect(progress[0]).toBe(1000)
    expect(hex(threaded)).toBe(hex(mask(key, values, undefined, 1)))
    key.delete()
  })

  run('refuses malformed arguments with a status', () => {
    refused(packed.GenerateKey(1), INVALID_ARGUMENT)
    refused(packed.GenerateKey(-1), INVALID_ARGUMENT)
    refused(packed.GenerateKey(0.5), INVALID_ARGUMENT)
    refused(packed.KeyFromBytes(0, new Uint8Array(47)), INVALID_ARGUMENT)
    refused(packed.KeyFromBytes(0, [1, 2, 3]), INVALID_ARGUMENT)
    refused(
      packed.SortPoints(0, new Uint8Array(49), new Uint16Array(1)),
      INVALID_ARGUMENT
    )
    const key = ok(packed.GenerateKey(0))
    const [values, offsets] = numbered(2)
    expect(
      refused(
        key.MaskValues(
          values,
          offsets,
          new Uint8Array(2 * POINT_BYTES),
          new Int32Array(0)
        ),
        INVALID_ARGUMENT
      )
    ).toBe('the progress slot has no elements')
    refused(
      key.MaskValues(values, offsets, new Uint8Array(2 * POINT_BYTES - 1)),
      INVALID_ARGUMENT
    )
    refused(
      key.MaskValues(values, offsets, new Uint8Array(98), undefined, -1),
      INVALID_ARGUMENT
    )
    key.delete()
    expect(refused(key.ExportBytes(), FAILED_PRECONDITION)).toBe(
      'the key has been deleted'
    )
  })

  // Each call's arguments as views over one ArrayBuffer: overlapping views are
  // refused, adjacent ones accepted.
  run('refuses arguments that share memory', () => {
    const shared = (a: string, b: string): string =>
      `${a} and ${b} must not share memory`
    const key = ok(packed.GenerateKey(0))
    const [values, offsets] = numbered(4)
    const points = mask(key, [values, offsets])
    const reMasked = reMask(key, points)
    const sorted = points.slice()
    const permutation = new Uint32Array(4)
    ok(packed.SortPoints(0, sorted, permutation))

    // Four points are 196 bytes, a multiple of 4, so the views that follow
    // them are aligned for 32-bit arrays.
    const pointsBytes = points.length
    const buffer = new ArrayBuffer(4 * pointsBytes)
    const bytesAt = (offset: number, length: number): Uint8Array =>
      new Uint8Array(buffer, offset, length)

    const out = bytesAt(pointsBytes, pointsBytes)
    const valuesOver = bytesAt(pointsBytes + 4, values.length)
    valuesOver.set(values)
    expect(
      refused(key.MaskValues(valuesOver, offsets, out), INVALID_ARGUMENT)
    ).toBe(shared('the values', 'the output'))
    const offsetsOver = new Uint32Array(buffer, pointsBytes, offsets.length)
    offsetsOver.set(offsets)
    expect(
      refused(key.MaskValues(values, offsetsOver, out), INVALID_ARGUMENT)
    ).toBe(shared('the value offsets', 'the output'))
    const slotOver = new Int32Array(buffer, 2 * pointsBytes - 4, 1)
    expect(
      refused(key.MaskValues(values, offsets, out, slotOver), INVALID_ARGUMENT)
    ).toBe(shared('the output', 'the progress slot'))
    const valuesBefore = bytesAt(0, values.length)
    valuesBefore.set(values)
    const offsetsAfter = new Uint32Array(
      buffer,
      2 * pointsBytes,
      offsets.length
    )
    offsetsAfter.set(offsets)
    const slotAfter = new Int32Array(buffer, 3 * pointsBytes, 1)
    ok(key.MaskValues(valuesBefore, offsetsAfter, out, slotAfter))
    expect(hex(out)).toBe(hex(points))
    expect(slotAfter[0]).toBe(4)

    const input = bytesAt(0, pointsBytes)
    input.set(points)
    expect(
      refused(
        key.ReMaskPoints(input, bytesAt(pointsBytes - 1, pointsBytes)),
        INVALID_ARGUMENT
      )
    ).toBe(shared('the points', 'the output'))
    expect(
      refused(
        key.ReMaskPoints(input, out, new Int32Array(buffer, 0, 1)),
        INVALID_ARGUMENT
      )
    ).toBe(shared('the points', 'the progress slot'))
    ok(key.ReMaskPoints(input, out, slotAfter))
    expect(hex(out)).toBe(hex(reMasked))

    input.set(points)
    expect(
      refused(
        packed.SortPoints(
          0,
          input,
          new Uint32Array(buffer, pointsBytes - 4, 4)
        ),
        INVALID_ARGUMENT
      )
    ).toBe(shared('the points', 'the permutation'))
    const permutationAfter = new Uint32Array(buffer, pointsBytes, 4)
    ok(packed.SortPoints(0, input, permutationAfter))
    expect(hex(input)).toBe(hex(sorted))
    expect([...permutationAfter]).toEqual([...permutation])

    const match = ok(key.CreateMatch())
    ok(match.AddSetupPiece(sorted))
    ok(match.SealSetup())
    input.set(points)
    expect(
      refused(
        match.MatchResponsePiece(input, new Int32Array(buffer, 8, 1)),
        INVALID_ARGUMENT
      )
    ).toBe(shared('the response piece', 'the progress slot'))
    slotAfter[0] = 0
    ok(match.MatchResponsePiece(input, slotAfter))
    expect(ok(match.Finish(slotAfter)).MatchCount).toBe(0)
    expect(slotAfter[0]).toBe(4)
    match.delete()
    key.delete()
  })

  // A SharedArrayBuffer lets another thread change an entry the core reads as
  // an offset or an index, or the points it sorts, while the call runs.
  run(
    'refuses offsets, indices and sorted points a SharedArrayBuffer backs',
    () => {
      const key = ok(packed.GenerateKey(0))
      const [values, offsets] = numbered(4)
      const count = offsets.length - 1
      const sharedOffsets = new Uint32Array(
        new SharedArrayBuffer(offsets.byteLength)
      )
      sharedOffsets.set(offsets)
      const out = new Uint8Array(count * POINT_BYTES)
      expect(
        refused(key.MaskValues(values, sharedOffsets, out), INVALID_ARGUMENT)
      ).toBe('the value offsets must not be backed by a SharedArrayBuffer')

      const points = mask(key, [values, offsets])
      const sharedPermutation = new Uint32Array(
        new SharedArrayBuffer(4 * count)
      )
      expect(
        refused(
          packed.SortPoints(0, points.slice(), sharedPermutation),
          INVALID_ARGUMENT
        )
      ).toBe('the permutation must not be backed by a SharedArrayBuffer')

      const bytesOf = (bytes: Uint8Array): Uint8Array => {
        const shared = new Uint8Array(new SharedArrayBuffer(bytes.length))
        shared.set(bytes)
        return shared
      }
      expect(
        refused(
          packed.SortPoints(0, bytesOf(points), new Uint32Array(count)),
          INVALID_ARGUMENT
        )
      ).toBe('the points must not be backed by a SharedArrayBuffer')
      key.delete()
    }
  )

  // The core copies or hashes these bytes, or validates them as it reads them,
  // so none of its lengths, counts or indices come from them.
  run('accepts data arrays backed by a SharedArrayBuffer', () => {
    const bytesOf = (bytes: Uint8Array): Uint8Array => {
      const shared = new Uint8Array(new SharedArrayBuffer(bytes.length))
      shared.set(bytes)
      return shared
    }
    const key = ok(packed.GenerateKey(0))
    const [values, offsets] = numbered(4)
    const count = offsets.length - 1
    const points = mask(key, [values, offsets])
    const sharedOut = new Uint8Array(new SharedArrayBuffer(points.length))
    ok(key.MaskValues(bytesOf(values), offsets, sharedOut))
    expect(hex(sharedOut)).toBe(hex(points))

    const sharedKey = ok(packed.KeyFromBytes(0, bytesOf(ok(key.ExportBytes()))))
    expect(hex(ok(sharedKey.ExportBytes()))).toBe(hex(ok(key.ExportBytes())))
    sharedKey.delete()

    const reMasked = reMask(key, points)
    const sharedReMasked = new Uint8Array(new SharedArrayBuffer(points.length))
    ok(key.ReMaskPoints(bytesOf(points), sharedReMasked))
    expect(hex(sharedReMasked)).toBe(hex(reMasked))

    const setup = points.slice()
    ok(packed.SortPoints(0, setup, new Uint32Array(count)))
    const match = ok(key.CreateMatch())
    ok(match.AddSetupPiece(bytesOf(setup)))
    ok(match.SealSetup())
    ok(match.MatchResponsePiece(bytesOf(points)))
    expect(ok(match.Finish()).SetupCount).toBe(count)
    match.delete()
    key.delete()
  })

  run('refuses CopyMatches into arrays that share memory', () => {
    const setupKey = ok(packed.GenerateKey(0))
    const requestKey = ok(packed.GenerateKey(0))
    const setup = mask(setupKey, numbered(4))
    ok(packed.SortPoints(0, setup, new Uint32Array(4)))
    const response = reMask(setupKey, mask(requestKey, numbered(3)))
    const match = ok(requestKey.CreateMatch())
    ok(match.AddSetupPiece(setup))
    ok(match.SealSetup())
    ok(match.MatchResponsePiece(response))
    expect(ok(match.Finish()).MatchCount).toBe(3)
    const buffer = new ArrayBuffer(24)
    expect(
      refused(
        match.CopyMatches(
          new Uint32Array(buffer, 0, 3),
          new Uint32Array(buffer, 8, 3)
        ),
        INVALID_ARGUMENT
      )
    ).toBe('the response indices and the setup indices must not share memory')
    const responseIndices = new Uint32Array(buffer, 0, 3)
    ok(match.CopyMatches(responseIndices, new Uint32Array(buffer, 12, 3)))
    expect([...responseIndices]).toEqual([0, 1, 2])
    for (const instance of [match, setupKey, requestKey]) instance.delete()
  })

  run('reports a response refusal and keeps reporting it', () => {
    const setupKey = ok(packed.GenerateKey(0))
    const requestKey = ok(packed.GenerateKey(0))
    const setup = mask(setupKey, numbered(4))
    ok(packed.SortPoints(0, setup, new Uint32Array(4)))
    const response = reMask(setupKey, mask(requestKey, numbered(3)))
    response[POINT_BYTES] = 0x04
    const match = ok(requestKey.CreateMatch())
    refused(match.MatchResponsePiece(response), FAILED_PRECONDITION)
    match.delete()

    const sealed = ok(requestKey.CreateMatch())
    ok(sealed.AddSetupPiece(setup))
    ok(sealed.SealSetup())
    ok(sealed.MatchResponsePiece(response))
    const message = refused(sealed.Finish(), INVALID_ARGUMENT)
    expect(message).toContain('response element 1')
    expect(refused(sealed.Finish(), INVALID_ARGUMENT)).toBe(message)
    expect(
      refused(
        sealed.CopyMatches(new Uint32Array(0), new Uint32Array(0)),
        FAILED_PRECONDITION
      )
    ).toBe('CopyMatches called before Finish succeeded')
    for (const instance of [sealed, setupKey, requestKey]) instance.delete()
  })

  // Each worker loads the addon, runs every operation on three threads, and
  // is torn down by terminate(), by its own exit, or after delete(). This
  // process's main thread holds the addon too, so here and in the test below a
  // crash that needs the addon unloaded does not show:
  // worker-teardown-validation.mjs loads it in the worker alone.
  const workerScript = `
    const { parentPort, workerData } = require('worker_threads')
    const addon = { exports: {} }
    process.dlopen(addon, workerData.addon)
    const packed = addon.exports.Packed
    const check = result => {
      if (result.Status) throw new Error(result.Status.Message)
      return result.Value
    }
    if (workerData.mode !== 'load-only') {
      const count = 600
      const offsets = new Uint32Array(count + 1)
      const parts = []
      for (let i = 0; i < count; i += 1) {
        parts.push(Buffer.from('value-' + i))
        offsets[i + 1] = offsets[i] + parts[i].length
      }
      const values = new Uint8Array(Buffer.concat(parts))
      const setupKey = check(packed.GenerateKey(packed.Suite.P384))
      const loaded = check(packed.KeyFromBytes(0, check(setupKey.ExportBytes())))
      const requestKey = check(packed.GenerateKey(packed.Suite.P384))
      const setup = new Uint8Array(count * 49)
      check(setupKey.MaskValues(values, offsets, setup, undefined, 3))
      check(packed.SortPoints(0, setup, new Uint32Array(count)))
      const request = new Uint8Array(count * 49)
      check(requestKey.MaskValues(values, offsets, request, undefined, 3))
      const response = new Uint8Array(count * 49)
      check(loaded.ReMaskPoints(request, response, undefined, 3))
      const match = check(requestKey.CreateMatch(3))
      check(match.AddSetupPiece(setup))
      check(match.SealSetup())
      check(match.MatchResponsePiece(response))
      const counts = check(match.Finish())
      if (counts.MatchCount !== count) throw new Error('missed a match')
      if (workerData.mode === 'delete') {
        for (const instance of [match, setupKey, loaded, requestKey]) {
          instance.delete()
        }
      }
    }
    parentPort.postMessage('done')
    if (workerData.mode === 'exit') parentPort.close()
  `

  const runWorker = (mode: string): Promise<number> =>
    new Promise((resolve, reject) => {
      const worker = new Worker(workerScript, {
        eval: true,
        workerData: { addon: nativeAddonPath, mode }
      })
      let done = false
      worker.on('message', () => {
        done = true
        if (mode !== 'exit') void worker.terminate()
      })
      worker.on('error', reject)
      worker.on('exit', code =>
        done ? resolve(code) : reject(new Error(`worker exited ${code}`))
      )
    })

  run('tears down on worker threads after every operation', async () => {
    for (const mode of ['load-only', 'terminate', 'delete', 'exit'])
      expect([0, 1]).toContain(await runWorker(mode))
    const parallel = await Promise.all(
      Array.from({ length: 4 }, () => runWorker('terminate'))
    )
    for (const code of parallel) expect([0, 1]).toContain(code)
  }, 60000)

  // The worker reports just before a call large enough to still be running
  // when terminate() lands, on each of the three calls that run threads.
  const terminatingScript = `
    const { parentPort, workerData } = require('worker_threads')
    const addon = { exports: {} }
    process.dlopen(addon, workerData.addon)
    const packed = addon.exports.Packed
    const check = result => {
      if (result.Status) throw new Error(result.Status.Message)
      return result.Value
    }
    const count = 6000
    const offsets = new Uint32Array(count + 1)
    for (let i = 0; i < count; i += 1) offsets[i + 1] = i + 1
    const values = new Uint8Array(count)
    const key = check(packed.GenerateKey(packed.Suite.P384))
    const points = new Uint8Array(count * 49)
    check(key.MaskValues(values, offsets, points, undefined, 4))
    const match = check(key.CreateMatch(2))
    check(match.SealSetup())
    parentPort.postMessage('calling')
    if (workerData.call === 'mask') {
      key.MaskValues(values, offsets, new Uint8Array(count * 49), undefined, 2)
    } else if (workerData.call === 'remask') {
      key.ReMaskPoints(points, new Uint8Array(count * 49), undefined, 2)
    } else {
      match.MatchResponsePiece(points)
    }
  `

  const terminateDuring = (call: string): Promise<number> =>
    new Promise((resolve, reject) => {
      const worker = new Worker(terminatingScript, {
        eval: true,
        workerData: { addon: nativeAddonPath, call }
      })
      worker.on('message', () => {
        setTimeout(() => void worker.terminate(), 50)
      })
      worker.on('error', reject)
      worker.on('exit', resolve)
    })

  run(
    'survives a worker terminated inside a call',
    async () => {
      for (const call of ['mask', 'remask', 'match'])
        expect([0, 1]).toContain(await terminateDuring(call))
      const key = ok(packed.GenerateKey(packed.Suite.P384))
      expect(hex(mask(key, numbered(3)))).toHaveLength(3 * POINT_BYTES * 2)
      key.delete()
    },
    60000
  )
})
