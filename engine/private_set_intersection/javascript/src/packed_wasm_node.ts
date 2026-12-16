import psi from 'psi_wasm_node'

import {
  PackedEngine,
  WasmPackedModule,
  createWasmPackedEngine
} from './packed'

/**
 * The packed engine on a new WebAssembly module instance, for Node.
 */
export default async (): Promise<PackedEngine> =>
  createWasmPackedEngine((await psi()) as unknown as WasmPackedModule)
