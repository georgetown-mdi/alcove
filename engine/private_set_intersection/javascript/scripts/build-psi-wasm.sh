#!/usr/bin/env bash
#
# Builds the WebAssembly engine, and its C++ tests, with the pinned Emscripten,
# and copies the three modules to bin/, where rollup and the tests read them.
# Run from engine/. Arguments go to CMake, for example -DPSI_TESTS=OFF.
set -euo pipefail

R=private_set_intersection/javascript
emscripten=$(bash tools/fetch-toolchain.sh emscripten)
export PATH="$emscripten/emscripten:$PATH"
emcmake cmake -B build-wasm "$@"
cmake --build build-wasm -j "${JOBS:-4}"
cp build-wasm/psi_wasm_node.js build-wasm/psi_wasm_web.js build-wasm/psi_wasm_worker.js "$R/bin/"
