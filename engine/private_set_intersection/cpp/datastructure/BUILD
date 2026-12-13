#
# Copyright 2020 the authors listed in CONTRIBUTORS.md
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

PSI_LINKOPTS = select({
    "@platforms//os:osx": [],
    "//conditions:default": [
        # Needed on some Linux systems. See also
        # https://github.com/google/cctz/issues/47
        # https://github.com/tensorflow/tensorflow/issues/15129
        "-lrt",
    ],
})

cc_library(
    name = "datastructure",
    hdrs = ["datastructure.h"],
)

cc_library(
    name = "raw",
    srcs = ["raw.cpp"],
    hdrs = ["raw.h"],
    deps = [
        "//private_set_intersection/proto:psi_cc_proto",
        "@abseil-cpp//absl/memory",
        "@abseil-cpp//absl/status:statusor",
        "@abseil-cpp//absl/strings",
        "@abseil-cpp//absl/types:span",
        "//private_join_and_compute/crypto:bn_util",
    ],
)

cc_test(
    name = "raw_test",
    srcs = ["raw_test.cpp"],
    linkopts = PSI_LINKOPTS,
    deps = [
        ":raw",
        "//private_set_intersection/cpp/util:status_matchers",
        "//private_set_intersection/proto:psi_cc_proto",
        "@abseil-cpp//absl/strings",
        "@googletest//:gtest",
        "@googletest//:gtest_main",
    ],
)
