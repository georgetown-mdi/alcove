import loadNativeLibrary from './native_raw'

import { NativePacked, PackedEngine, createNativePackedEngine } from './packed'

/**
 * The packed engine on the native addon. Resolves rejected when no prebuild
 * exists for the platform (see native_raw); the caller falls back to
 * WebAssembly.
 */
export default async (): Promise<PackedEngine> => {
  const addon = (await loadNativeLibrary()) as unknown as {
    readonly Packed: NativePacked
  }
  return createNativePackedEngine(addon.Packed)
}
