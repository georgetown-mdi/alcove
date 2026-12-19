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
load("//tools:common.bzl", "template_rule")
load("//tools:package.bzl", "VERSION_LABEL")

package(default_visibility = ["//visibility:public"])

template_rule(
    name = "package_h",
    src = "package.h.templ",
    out = "package.h",
    substitutions = {
        "@VERSION_LABEL@": "%s" % VERSION_LABEL,
    },
)

cc_library(
    name = "package",
    srcs = ["package.cpp"],
    hdrs = [":package_h"],
)

# Header-only best-effort progress counter written into caller-owned memory by
# the masking and match loops (native addon: a JS SharedArrayBuffer slot; WASM:
# a linear-memory word). Never affects the masked points.
cc_library(
    name = "progress",
    hdrs = ["progress.h"],
)

cc_test(
    name = "package_test",
    srcs = ["package_test.cpp"],
    deps = [
        ":package",
        "@googletest//:gtest_main",
    ],
)
