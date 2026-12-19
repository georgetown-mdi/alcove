import nodeGypBuild from 'node-gyp-build'
import type * as psi from 'psi_'

// __dirname resolves, in the bundled CommonJS output, to the package root where
// the prebuilt addons live under prebuilds/<platform>-<arch>/. It is provided
// by Node at runtime for the CJS bundle; declared here so the ESM source
// type-checks.
declare const __dirname: string

/**
 * Loads the native N-API addon for the running platform via node-gyp-build,
 * which resolves prebuilds/<platform>-<arch>/*.node. Throws when no prebuild
 * exists for this platform; callers treat that as "native unavailable" and
 * fall back to WASM.
 */
const loadNativeLibrary = (): psi.Library =>
  nodeGypBuild(__dirname) as unknown as psi.Library

// `async` so node-gyp-build's synchronous "no prebuild" throw surfaces as a
// rejected Promise rather than escaping the loader synchronously.
export default async (): Promise<psi.Library> => loadNativeLibrary()
