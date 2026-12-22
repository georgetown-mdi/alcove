#
# Copyright 2026 the authors listed in CONTRIBUTORS.md
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.
#
load("@rules_cc//cc:cc_binary.bzl", "cc_binary")
load("@rules_cc//cc:cc_library.bzl", "cc_library")
load("@rules_cc//cc:cc_test.bzl", "cc_test")

package(default_visibility = ["//visibility:public"])

# The packed masking core (docs/notes/psi-p384-data-path.md, Engine API). It
# runs threads on every build but WebAssembly, whatever PSI_ENABLE_THREADS
# says, so these tests cover the threaded path.
cc_library(
    name = "masking",
    srcs = [
        "key.cpp",
        "masking.cpp",
        "suite.cpp",
    ],
    hdrs = [
        "key.h",
        "masking.h",
        "suite.h",
    ],
    deps = [
        "//private_set_intersection/cpp:progress",
        "@abseil-cpp//absl/status",
        "@abseil-cpp//absl/status:statusor",
        "@abseil-cpp//absl/strings",
        "@abseil-cpp//absl/types:span",
        "@boringssl//:crypto",
    ],
)

# The streamed match over the core (docs/notes/psi-p384-data-path.md, Engine
# API, Match).
cc_library(
    name = "match",
    srcs = ["match.cpp"],
    hdrs = ["match.h"],
    deps = [
        ":masking",
        "@abseil-cpp//absl/status",
        "@abseil-cpp//absl/status:statusor",
        "@abseil-cpp//absl/strings",
        "@abseil-cpp//absl/types:span",
    ],
)

cc_test(
    name = "match_test",
    srcs = [
        "match_test.cpp",
        "test_util.h",
    ],
    deps = [
        ":masking",
        ":match",
        "//private_set_intersection/cpp/util:status_matchers",
        "@abseil-cpp//absl/strings",
        "@boringssl//:crypto",
        "@googletest//:gtest",
        "@googletest//:gtest_main",
    ],
)

# A replacement global operator new that fails chosen allocations. A
# WebAssembly build aborts on a failed allocation, so no test linking it is
# part of that program.
cc_library(
    name = "failing_allocator",
    testonly = True,
    srcs = ["failing_allocator.cpp"],
    hdrs = ["failing_allocator.h"],
    alwayslink = True,
)

# The match with a heap allocation failed inside each public method.
cc_test(
    name = "match_allocation_test",
    srcs = [
        "match_allocation_test.cpp",
        "test_util.h",
    ],
    deps = [
        ":failing_allocator",
        ":masking",
        ":match",
        "//private_set_intersection/cpp/util:status_matchers",
        "@abseil-cpp//absl/status",
        "@abseil-cpp//absl/status:statusor",
        "@abseil-cpp//absl/strings",
        "@abseil-cpp//absl/types:span",
        "@boringssl//:crypto",
        "@googletest//:gtest",
        "@googletest//:gtest_main",
    ],
)

# Mask and re-mask on more than one thread with a heap allocation failed.
cc_test(
    name = "masking_allocation_test",
    srcs = [
        "masking_allocation_test.cpp",
        "test_util.h",
    ],
    deps = [
        ":failing_allocator",
        ":masking",
        "@abseil-cpp//absl/status",
        "@abseil-cpp//absl/status:statusor",
        "@abseil-cpp//absl/strings",
        "@abseil-cpp//absl/types:span",
        "@boringssl//:crypto",
        "@googletest//:gtest",
        "@googletest//:gtest_main",
    ],
)

cc_test(
    name = "masking_test",
    srcs = [
        "masking_test.cpp",
        "test_util.h",
    ],
    deps = [
        ":masking",
        "//private_set_intersection/cpp/util:status_matchers",
        "@abseil-cpp//absl/strings",
        "@boringssl//:crypto",
        "@googletest//:gtest",
        "@googletest//:gtest_main",
    ],
)

# testdata/psi-p384-masking-vectors.json is a copy of
# packages/core/test/vectors/psi-p384-masking-vectors.json, which
# scripts/engine-masking-vectors.test.mjs keeps identical.
cc_test(
    name = "vectors_test",
    srcs = [
        "test_util.h",
        "vectors_test.cpp",
    ],
    data = ["testdata/psi-p384-masking-vectors.json"],
    deps = [
        ":masking",
        "//private_set_intersection/cpp/util:status_matchers",
        "@abseil-cpp//absl/strings",
        "@boringssl//:crypto",
        "@googletest//:gtest",
        "@googletest//:gtest_main",
    ],
)

# The batched encode (patches/boringssl_point2oct_batch.patch) against the
# one-at-a-time encode. The steps for a BoringSSL upgrade are in
# engine/DEPENDENCY_PINS.md, Moving the patched BoringSSL.
cc_test(
    name = "batched_encode_test",
    srcs = [
        "batched_encode_test.cpp",
        "test_util.h",
    ],
    deps = [
        ":masking",
        "//private_set_intersection/cpp/util:status_matchers",
        "@abseil-cpp//absl/strings",
        "@boringssl//:crypto",
        "@googletest//:gtest",
        "@googletest//:gtest_main",
    ],
)

# The engine's batched floor, on one thread and on six: the library's
# primitives (hash, decode, multiply, and encode one at a time and batched)
# beside the core's mask and re-mask, per element. Its WebAssembly build, one
# thread only, is
# //private_set_intersection/javascript/cpp:packed_benchmark_wasm. Native, the
# one-thread runs and then the six-thread ones, whose minimum time is summed
# over the threads:
#   bazel run -c opt //private_set_intersection/cpp/packed:masking_benchmark -- \
#     --benchmark_filter=-'threads:6|SixThreads' \
#     --benchmark_repetitions=11 --benchmark_min_time=0.25s \
#     --benchmark_report_aggregates_only=true
#   bazel run -c opt //private_set_intersection/cpp/packed:masking_benchmark -- \
#     --benchmark_filter='threads:6|SixThreads' \
#     --benchmark_repetitions=11 --benchmark_min_time=1.5s \
#     --benchmark_report_aggregates_only=true
cc_binary(
    name = "masking_benchmark",
    srcs = ["masking_benchmark.cpp"],
    deps = [
        ":masking",
        "@abseil-cpp//absl/status",
        "@abseil-cpp//absl/strings",
        "@abseil-cpp//absl/types:span",
        "@boringssl//:crypto",
        "@google_benchmark//:benchmark_main",
    ],
)

# For the WebAssembly builds of the tests and the benchmark in
# //private_set_intersection/javascript/cpp, which hold every target built with
# emscripten.
exports_files(
    [
        "batched_encode_test.cpp",
        "masking_benchmark.cpp",
        "match_test.cpp",
        "test_util.h",
        "testdata/psi-p384-masking-vectors.json",
        "vectors_test.cpp",
    ],
    visibility = ["//private_set_intersection/javascript/cpp:__pkg__"],
)
