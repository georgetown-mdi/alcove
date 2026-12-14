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
