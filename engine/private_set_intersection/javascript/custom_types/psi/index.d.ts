// The raw engine modules: the emscripten module factories the build copies
// into bin/ (psi_wasm_node, psi_wasm_web, psi_wasm_worker), and the native
// addon's exports, which have the same Package. The packed surface of each is
// typed in src/packed/wasm.ts and src/packed/native.ts.
declare module 'psi_*' {
  export type Package = {
    readonly version: () => string
  }

  export type Library = {
    readonly Package: Package
  }

  export default function bin(): Promise<Library>
}
