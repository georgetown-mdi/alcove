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
load("@rules_cc//cc:cc_binary.bzl", "cc_binary")
load("@rules_cc//cc:cc_library.bzl", "cc_library")
load("@rules_cc//cc:cc_test.bzl", "cc_test")

package(default_visibility = ["//visibility:public"])

# The native Node-API addon. It reuses the same C++ PsiServer / PsiClient /
# BoringSSL dep graph as the emscripten (WASM) binding, so the two backends emit
# identical wire bytes by construction.
#
# The Node process provides the N-API symbols at load time, so the addon is
# linked leaving them undefined:
#   - Linux: `ld -shared` allows undefined symbols by default.
#   - macOS: `-undefined dynamic_lookup` defers them to the loader.
#   - Windows: they are satisfied by linking against the Node import library,
#     which the CI prebuild job supplies (see the prebuild workflow); it is not
#     wired here because this repo has no vendored node.lib.
#
# `linkshared` makes cc_binary emit a shared library, but under Bazel's
# `lib<name>.so` naming; the `addon` genrule below copies it to a plain
# `psi_native.node` that Node can dlopen and node-gyp-build can resolve.
cc_binary(
    name = "psi_native_shared",
    srcs = [
        "packed_napi.cpp",
        "packed_napi.h",
        "psi_napi.cpp",
    ],
    # Only the Linux/ELF link consumes the version script (see linkopts below);
    # keep it off the macOS/Windows link actions entirely.
    additional_linker_inputs = select({
        "@platforms//os:osx": [],
        "@platforms//os:windows": [],
        "//conditions:default": ["napi.lds"],
    }),
    linkshared = True,
    # EXCEPTIONS_ALL makes node-addon-api turn any C++ exception leaving a
    # callback, including a std::bad_alloc from its own wrapper code, into a
    # JavaScript error. SWALLOW makes it drop such an error, rather than abort
    # the process, when it cannot be thrown because the thread is being
    # terminated.
    local_defines = [
        "NODE_ADDON_API_CPP_EXCEPTIONS_ALL",
        "NODE_API_SWALLOW_UNTHROWABLE_EXCEPTIONS",
    ],
    linkopts = select({
        "@platforms//os:osx": ["-Wl,-undefined,dynamic_lookup"],
        "@platforms//os:windows": [],
        # Linux/ELF. -pthread: parallel_ec uses std::thread; older glibc /
        # non-glibc libc need it explicitly (recent glibc folds it into libc, a
        # harmless no-op there). The version script exports ONLY the Node entry
        # point and binds every other defined symbol locally (local: *), so the
        # symbols pulled from static archives (BoringSSL, protobuf, abseil) and
        # the addon's statically linked libc++ (zig cc) stay out of the dynamic
        # table and are never interposed by the host process's libstdc++ -- see
        # napi.lds. (zig cc's linker driver rejects --exclude-libs, but the
        # version script's local: * already achieves the same hiding.)
        #
        # The one export local: * cannot hide is the linker-SYNTHESIZED section
        # marker pair __start_<sec>/__stop_<sec>: ld creates them after version
        # assignment (protobuf 30's `pb_defaults` default-instance registry is
        # the only such section here). They cannot be hidden at link either --
        # zig's driver rejects `-z start-stop-visibility=hidden` the same way it
        # rejects --exclude-libs (error: unsupported linker extension flag). They
        # carry no crypto/libc++ meaning, so check-libc-floor.sh tolerates that
        # specific marker class rather than the link forcing it hidden -- see the
        # __start_/__stop_ handling there.
        "//conditions:default": [
            "-pthread",
            "-Wl,--version-script,$(location napi.lds)",
        ],
    }),
    deps = [
        ":packed_binding",
        "//private_set_intersection/cpp:package",
        "//private_set_intersection/cpp:psi_client",
        "//private_set_intersection/cpp:psi_match",
        "//private_set_intersection/cpp:psi_server",
        "//private_set_intersection/cpp/datastructure",
        "//private_set_intersection/proto:psi_cc_proto",
        "//private_set_intersection/cpp/packed:masking",
        "//private_set_intersection/cpp/packed:match",
        "@abseil-cpp//absl/status",
        "@abseil-cpp//absl/status:statusor",
        "@abseil-cpp//absl/strings",
        "@abseil-cpp//absl/types:span",
        # Direct: psi_napi.cpp includes openssl/thread.h for OPENSSL_thread_stop
        # (the worker-teardown drain). Otherwise reached only transitively via
        # psi_client / psi_server, like the cpp/ libraries that include openssl/*.h.
        "@boringssl//:crypto",
        "@node_addon_api",
    ],
)

# The addon's calls into the packed core, free of Node-API so the test below
# is C++.
cc_library(
    name = "packed_binding",
    srcs = ["packed_binding.cpp"],
    hdrs = ["packed_binding.h"],
    deps = [
        "//private_set_intersection/cpp/packed:masking",
        "//private_set_intersection/cpp/packed:match",
        "@abseil-cpp//absl/status",
        "@abseil-cpp//absl/status:statusor",
        "@abseil-cpp//absl/strings",
        "@abseil-cpp//absl/types:span",
    ],
)

# Run by .github/workflows/psi_engine.yaml beside the C++ core's tests.
cc_test(
    name = "packed_binding_test",
    srcs = ["packed_binding_test.cpp"],
    deps = [
        ":packed_binding",
        "//private_set_intersection/cpp/packed:failing_allocator",
        "//private_set_intersection/cpp/packed:masking",
        "//private_set_intersection/cpp/packed:match",
        "@abseil-cpp//absl/status",
        "@abseil-cpp//absl/status:statusor",
        "@abseil-cpp//absl/strings",
        "@abseil-cpp//absl/types:span",
        "@googletest//:gtest",
        "@googletest//:gtest_main",
    ],
)

genrule(
    name = "addon",
    srcs = [":psi_native_shared"],
    outs = ["psi_native.node"],
    cmd = "cp $(location :psi_native_shared) $@",
)
