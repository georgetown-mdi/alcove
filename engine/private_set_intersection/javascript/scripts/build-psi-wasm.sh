#!/usr/bin/env bash
set -euo pipefail

bazel build --config=wasm -c opt //private_set_intersection/javascript/cpp:psi_wasm_node.js
bazel build --config=wasm -c opt //private_set_intersection/javascript/cpp:psi_wasm_web.js
bazel build --config=wasm -c opt //private_set_intersection/javascript/cpp:psi_wasm_worker.js
