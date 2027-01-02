import { Worker } from 'worker_threads'

import { PackedSuites } from '../packed'

// The WebAssembly engine's randomness comes from the host's generator alone
// (docs/spec/PROTOCOL.md, PSI base function, step 1), checked on each module
// the build copies into bin/, which rollup wraps into the shipped bundle of
// the same name. Each load runs in a thread of its own, where Node imports
// the file unmodified: the web and worker modules are ES modules, which jest
// does not load, and need no browser global but `crypto`.
const bundles = [
  ['psi_wasm_node', 'randomFillSync'],
  ['psi_wasm_web', 'getRandomValues'],
  ['psi_wasm_worker', 'getRandomValues']
] as const

type FirstKey = { key: string; drawn: number }

// Wraps the host call before the module loads, then reports the first key and
// the bytes drawn while making it. With `fill` set, the wrapped call writes
// that byte throughout instead of calling the host.
const firstKeyScript = `
  const { parentPort, workerData } = require('worker_threads')
  const { pathToFileURL } = require('url')
  const { file, hostCall, fill, suite } = workerData
  const host =
    hostCall === 'randomFillSync' ? require('crypto') : globalThis.crypto
  const original = host[hostCall].bind(host)
  let drawn = 0
  host[hostCall] = bytes => {
    drawn += bytes.byteLength
    return fill === undefined ? original(bytes) : bytes.fill(fill)
  }
  const check = result => {
    if (result.Status) throw new Error(result.Status.Message)
    return result.Value
  }
  const run = async () => {
    const { default: load } = await import(pathToFileURL(file).href)
    const engine = await load()
    drawn = 0
    const key = check(engine.PackedGenerateKey(suite))
    const report = { drawn }
    report.key = Buffer.from(check(key.ExportBytes())).toString('hex')
    parentPort.postMessage(report)
  }
  run()
`

const firstKey = (
  bundle: string,
  hostCall: string,
  fill?: number
): Promise<FirstKey> =>
  new Promise((resolve, reject) => {
    const worker = new Worker(firstKeyScript, {
      eval: true,
      execArgv: ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON'],
      workerData: {
        file: require.resolve(bundle),
        hostCall,
        fill,
        suite: PackedSuites.P384.id
      }
    })
    worker.on('message', resolve)
    worker.on('error', reject)
    worker.on('exit', code =>
      reject(new Error(`the thread ended with code ${code} and no key`))
    )
  })

// Keys are compared across loads only: two keys of one load differ even with
// the host's randomness gone, because the module's own generator advances.
describe.each(bundles)(
  '%s takes its randomness from %s',
  (bundle, hostCall) => {
    test('the first key draws at least a key of host bytes', async () => {
      const { drawn } = await firstKey(bundle, hostCall)
      expect(drawn).toBeGreaterThanOrEqual(PackedSuites.P384.keyBytes)
    }, 60000)

    test('two loads under one fixed fill make the same key', async () => {
      const first = await firstKey(bundle, hostCall, 0x5a)
      const second = await firstKey(bundle, hostCall, 0x5a)
      expect(first.key).toHaveLength(2 * PackedSuites.P384.keyBytes)
      expect(second.key).toBe(first.key)
    }, 60000)

    test('two loads under the host generator make different keys', async () => {
      const first = await firstKey(bundle, hostCall)
      const second = await firstKey(bundle, hostCall)
      expect(second.key).not.toBe(first.key)
    }, 60000)
  }
)
