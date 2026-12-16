load("@emsdk//emscripten_toolchain:wasm_rules.bzl", "wasm_cc_binary")
load("@rules_cc//cc:cc_binary.bzl", "cc_binary")

package(default_visibility = ["//visibility:public"])

DEFAULT_EMSCRIPTEN_LINKOPTS = [
    "--bind",  # Compiles the source code using the Embind bindings to connect C/C++ and JavaScript
    "-flto",
    "--closure 1",  # Run the closure compiler
    "-s MALLOC=emmalloc",  # Switch to using the much smaller implementation
    "-s ALLOW_MEMORY_GROWTH=1",  # Allow both asm.js and wasm to increase memory dynamically
    "-s USE_PTHREADS=0",  # Ensure we disable pthreads
    "-s ASSERTIONS=0",  # Turn off runtime assertions
    "-s SINGLE_FILE=1",  # Pack all webassembly into base64
    "-s DISABLE_EXCEPTION_CATCHING=1",  # Disable all exception catching
    "-s NODEJS_CATCH_EXIT=0",  # We don't have a 'main' so disable exit() catching
    "-s WASM=1",  # Specify wasm ouptut
    "-s ERROR_ON_UNDEFINED_SYMBOLS=0",  # Ignore POSIX popen, __Unwind_GetIP
    "-s MODULARIZE=1",  # Allows us to manually invoke the initialization of wasm
    "-s DYNAMIC_EXECUTION=0",  # No eval or new Function, so a CSP needs no 'unsafe-eval'
]

NODE_LINKOPTS = [
    "-s EXPORT_ES6=0",
    "-s ENVIRONMENT=node",
]

WEB_LINKOPTS = [
    "-s EXPORT_ES6=1",  # Export as es6 module, used for rollup
    "-s ENVIRONMENT=web,webview",
]

WORKER_LINKOPTS = [
    "-s EXPORT_ES6=1",  # Export as es6 module, used for rollup
    "-s ENVIRONMENT=worker",
]

# packed.cpp, the packed core's binding, reuses the native addon's
# Node-API-free layer.
PACKED_DEPS = [
    "//private_set_intersection/cpp/packed:masking",
    "//private_set_intersection/cpp/packed:match",
    "//private_set_intersection/napi:packed_binding",
    "@abseil-cpp//absl/status",
    "@abseil-cpp//absl/status:statusor",
    "@abseil-cpp//absl/strings",
    "@abseil-cpp//absl/types:span",
    "@boringssl//:crypto",
]

# psi server + client build
cc_binary(
    name = "wasm_node.js",
    srcs = [
        "client.cpp",
        "data_structure.cpp",
        "package.cpp",
        "packed.cpp",
        "server.cpp",
        "utils.h",
    ],
    linkopts = DEFAULT_EMSCRIPTEN_LINKOPTS + NODE_LINKOPTS,
    visibility = ["//visibility:private"],
    deps = PACKED_DEPS + [
        "//private_set_intersection/cpp:package",
        "//private_set_intersection/cpp:psi_client",
        "//private_set_intersection/cpp:psi_match",
        "//private_set_intersection/cpp:psi_server",
    ],
)

cc_binary(
    name = "wasm_web.js",
    srcs = [
        "client.cpp",
        "data_structure.cpp",
        "package.cpp",
        "packed.cpp",
        "server.cpp",
        "utils.h",
    ],
    linkopts = DEFAULT_EMSCRIPTEN_LINKOPTS + WEB_LINKOPTS,
    visibility = ["//visibility:private"],
    deps = PACKED_DEPS + [
        "//private_set_intersection/cpp:package",
        "//private_set_intersection/cpp:psi_client",
        "//private_set_intersection/cpp:psi_match",
        "//private_set_intersection/cpp:psi_server",
    ],
)

cc_binary(
    name = "wasm_worker.js",
    srcs = [
        "client.cpp",
        "data_structure.cpp",
        "package.cpp",
        "packed.cpp",
        "server.cpp",
        "utils.h",
    ],
    linkopts = DEFAULT_EMSCRIPTEN_LINKOPTS + WORKER_LINKOPTS,
    visibility = ["//visibility:private"],
    deps = PACKED_DEPS + [
        "//private_set_intersection/cpp:package",
        "//private_set_intersection/cpp:psi_client",
        "//private_set_intersection/cpp:psi_match",
        "//private_set_intersection/cpp:psi_server",
    ],
)

wasm_cc_binary(
    name = "psi_wasm_node.js",
    cc_target = ":wasm_node.js",
)

wasm_cc_binary(
    name = "psi_wasm_web.js",
    cc_target = ":wasm_web.js",
)

wasm_cc_binary(
    name = "psi_wasm_worker.js",
    cc_target = ":wasm_worker.js",
)

# Benchmark
cc_binary(
    name = "benchmark_wasm.js",
    srcs = ["//private_set_intersection/cpp:psi_benchmark.cpp"],
    linkopts = DEFAULT_EMSCRIPTEN_LINKOPTS + NODE_LINKOPTS,
    visibility = ["//visibility:private"],
    deps = [
        "//private_set_intersection/cpp:psi_client",
        "//private_set_intersection/cpp:psi_match",
        "//private_set_intersection/cpp:psi_server",
        "@google_benchmark//:benchmark_main",
    ],
)

wasm_cc_binary(
    name = "psi_benchmark_wasm.js",
    cc_target = ":benchmark_wasm.js",
)

# The packed core's C++ tests and benchmark as plain Node programs, each run
# with `node <output>.js` and exiting non-zero on a failure.
PACKED_NODE_LINKOPTS = [
    # The prebuilt system libraries in MODULE.bazel's emscripten_cache are
    # these variants: LTO, single-threaded, emmalloc, and no exception
    # catching.
    "-flto",
    "-s USE_PTHREADS=0",
    "-s MALLOC=emmalloc",
    "-s DISABLE_EXCEPTION_CATCHING=1",
    "-s ENVIRONMENT=node",
    "-s ALLOW_MEMORY_GROWTH=1",
    "-s EXIT_RUNTIME=1",
    # libc++'s regex, which vectors_test reads its file with, recurses per
    # character, past emscripten's default 64 KiB stack.
    "-s STACK_SIZE=8MB",
]

PACKED_VECTORS = "//private_set_intersection/cpp/packed:testdata/psi-p384-masking-vectors.json"

# batched_encode_test, match_test and vectors_test in one binary:
#   bazel build --config=wasm -c opt //private_set_intersection/javascript/cpp:packed_tests_wasm
#   node bazel-bin/private_set_intersection/javascript/cpp/packed_tests_wasm/packed_tests.js
cc_binary(
    name = "packed_tests.js",
    testonly = True,
    srcs = [
        "//private_set_intersection/cpp/packed:batched_encode_test.cpp",
        "//private_set_intersection/cpp/packed:match_test.cpp",
        "//private_set_intersection/cpp/packed:test_util.h",
        "//private_set_intersection/cpp/packed:vectors_test.cpp",
    ],
    additional_linker_inputs = [PACKED_VECTORS],
    linkopts = PACKED_NODE_LINKOPTS + [
        # vectors_test reads the file from this path in a WebAssembly build.
        "--embed-file $(location %s)@/testdata/psi-p384-masking-vectors.json" % PACKED_VECTORS,
    ],
    visibility = ["//visibility:private"],
    deps = [
        "//private_set_intersection/cpp/packed:masking",
        "//private_set_intersection/cpp/packed:match",
        "//private_set_intersection/cpp/util:status_matchers",
        "@abseil-cpp//absl/strings",
        "@boringssl//:crypto",
        "@googletest//:gtest",
        "@googletest//:gtest_main",
    ],
)

wasm_cc_binary(
    name = "packed_tests_wasm",
    testonly = True,
    cc_target = ":packed_tests.js",
)

# The engine's batched floor in WebAssembly, with the native benchmark's flags:
#   bazel build --config=wasm -c opt //private_set_intersection/javascript/cpp:packed_benchmark_wasm
#   node bazel-bin/private_set_intersection/javascript/cpp/packed_benchmark_wasm/packed_benchmark.js \
#     --benchmark_repetitions=11 --benchmark_min_time=0.25s \
#     --benchmark_report_aggregates_only=true
cc_binary(
    name = "packed_benchmark.js",
    srcs = ["//private_set_intersection/cpp/packed:masking_benchmark.cpp"],
    linkopts = PACKED_NODE_LINKOPTS,
    visibility = ["//visibility:private"],
    deps = [
        "//private_set_intersection/cpp/packed:masking",
        "@abseil-cpp//absl/status",
        "@abseil-cpp//absl/strings",
        "@abseil-cpp//absl/types:span",
        "@boringssl//:crypto",
        "@google_benchmark//:benchmark_main",
    ],
)

wasm_cc_binary(
    name = "packed_benchmark_wasm",
    cc_target = ":packed_benchmark.js",
)
