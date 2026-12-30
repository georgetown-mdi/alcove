# Pinned build inputs and their update routes

Every toolchain, module, action and downloaded file the engine's builds pin,
with where each is pinned and the route that offers it for upgrade. The
workflows are at the repository root, under `.github/workflows/`.
`psi_engine_build.yaml`, called by the `PSI Engine Release` workflow
(`psi_engine_release.yaml`), builds the `@openmined/psi.js` tarball that
georgetown-mdi/alcove vendors, so a row on that path changes what ships.
`psi_engine_rebuild.yaml` calls the same build to check a vendored tarball
against its source. The engine's CI is the `PSI Engine` workflow,
`psi_engine.yaml`.

- **automatic**: a block in the repository root's `.github/dependabot.yml`
  reaches the pin and opens a pull request.
- **manual**: nothing offers an upgrade; the pin moves when someone checks
  upstream and edits it, by the check the row names.

The tarball is built with Bazel, and `PSI Engine` builds and tests the engine
with CMake, so until the tarball is built with CMake too, these pins are each
in two places, and a move changes both in one pull request:

| Pin | For Bazel | For CMake |
| --- | --- | --- |
| BoringSSL, abseil | `MODULE.bazel` | `CMakeLists.txt` |
| googletest, benchmark | `MODULE.bazel` | `tools/tests.cmake` |
| `node-api-headers`, `node-addon-api` | `MODULE.bazel` | `tools/addon.cmake` |
| `node.lib` | `psi_engine_build.yaml` | `tools/addon.cmake` |
| Emscripten | `MODULE.bazel` | `tools/fetch-toolchain.sh` |
| zig | `hermetic_cc_toolchain` in `MODULE.bazel` | `tools/fetch-toolchain.sh` |
| The engine's own version | `tools/package.bzl` | `package.json` |

The CMake files record a URL and its sha256, and a download that does not match
stops the build. After a move, configure a new build folder: a folder that
already exists holds the sources it has patched, and `cmake --build` there
stops when it tries to apply a changed patch to them. Restoring the patch does
not mend that folder.

A route says how an upgrade is offered, not how it is reviewed. The weekly
scheduled runs of `PSI Engine` and `PSI Engine Release` show when a floating
input has broken a build, not when a pin has fallen behind.

| Pin | Where | Recorded as | Route | How it moves |
| --- | --- | --- | --- | --- |
| npm packages | `package.json`, `package-lock.json` | Ranges in the manifest, versions and `integrity` in the lockfile | automatic | The `npm` block for `/engine`, weekly, with a cooldown. The one runtime dependency (`node-gyp-build`) arrives in a pull request of its own; the development tree's minor and patch bumps arrive grouped. Rollup, its plugins and TypeScript build the shipped bundle. |
| `glob` and `minimatch`, every copy in the development tree | The `overrides` entry in `package.json` | The ranges `^14.0.6` and `^11.0.8`, the first releases without the published `glob` and `minimatch` advisories | manual | `@jest/reporters`, `jest-config`, `jest-runtime` and `test-exclude` (through `babel-plugin-istanbul`) declare `glob` at `^13.0.6` or `^10.4.1`, which no patched release satisfies; `test-exclude` also declares `minimatch` at `^10.2.2`, which no patched release satisfies either. Drop an entry when the locked parents declare a patched range themselves, checked when `jest` or `babel-plugin-istanbul` moves; a Dependabot pull request does not remove it. |
| CMake | `cmake_minimum_required` in `CMakeLists.txt` | A minimum, `3.25`; the version is the runner image's | manual | Not pinned on purpose: every runner image has it. Raise the minimum when the files need a newer feature. |
| zig | `tools/fetch-toolchain.sh`, `ZIG` and two sha256 values | The version `0.12.0`, the one `hermetic_cc_toolchain` 3.1.1 selects | manual | Move it with `hermetic_cc_toolchain`, taking the version and both sha256 values from that release's `toolchain/private/zig_sdk.bzl`. It sets the libc floor of a Linux addon built with `tools/zig.cmake`. |
| Bazel | `.bazelversion` (the release build, through bazelisk) | The exact version `8.2.1` | manual | Compare with the latest Bazel release and move `.bazelversion`. |
| bazelisk | `bazelisk-version` on each setup-bazel step in `psi_engine_build.yaml`; `@bazel/bazelisk` in `package.json` | `1.28.1` in that workflow; an npm range | manual for the workflow input, automatic for the npm range | Compare with the latest bazelisk release when setup-bazel moves. |
| Bazel modules | `MODULE.bazel` `bazel_dep` lines, the `single_version_override` entries for the patched `boringssl` and `rules_swift`, and `MODULE.bazel.lock` | Exact versions; the lockfile's registry file hashes | manual | Compare each `bazel_dep` with the Bazel Central Registry. A patched override moves with its patch under `patches/`, and a `boringssl` move also takes the steps in [Moving the patched BoringSSL](#moving-the-patched-boringssl). `hermetic_cc_toolchain` sets the zig SDK and so the shipped Linux addons' libc floor. |
| Archives fetched by `http_archive` | `MODULE.bazel`: `node_api_headers` 1.9.0, `node_addon_api` 8.9.0 | An exact version in the URL, and a `sha256` | manual | Compare with the npm registry; move the URL and `sha256` together. |
| emsdk | `MODULE.bazel` `git_override` and `emsdk_version` | The commit `62a853cd` that tag `4.0.10` names, and the version `4.0.10` | manual | Compare with the latest emsdk tag; resolve the new tag with `git ls-remote https://github.com/emscripten-core/emsdk.git refs/tags/<version>` and move the commit and `emsdk_version` together. The emscripten binaries it downloads are checksummed in `MODULE.bazel.lock`. In `tools/fetch-toolchain.sh`, the hash and the sha256 values are that version's entry in `bazel/revisions.bzl` at that commit; `scripts/emsdk-pin.test.mjs`, at the repository root, holds the Linux ones to the development container's. |
| Node import library (`node.lib`) | `psi_engine_build.yaml`, `win32-x64` leg, `NODE_LIB_VERSION` and `NODE_LIB_SHA256` | The Node release `22.23.3` and the sha256 of its `win-x64/node.lib` | manual | Move both together, taking the sha256 from the new release's `SHASUMS256.txt`. It is the only file of the Node release the addon link uses, fetched directly rather than through node-gyp. |
| Node runtime in workflows | `actions/setup-node` `node-version` in `psi_engine_build.yaml`, `psi_engine.yaml` and `psi_engine_rebuild.yaml`; the container images of the `validate-linux` job in `psi_engine_build.yaml` | The major `26`; the tags `node:26-bookworm-slim` and `node:26-alpine` | manual | Float within the major on purpose: they run the build tools and the load tests, and the shipped addon's ABI is fixed by the N-API level, not by them. Move the major by hand. |
| Swift toolchain (Windows) | `psi_engine_build.yaml`, `win32-x64` leg, `SWIFT_VERSION`, `SWIFT_BUILD` and `SWIFT_INSTALLER_SHA256` | The release names `swift-6.3.3-release` and `6.3.3-RELEASE`; the sha256 of that release's Windows installer | manual | Compare with the latest Swift release and move the three together. swift.org publishes no checksum or signature for the Windows installer, so take the sha256 by downloading the new installer and hashing it. The step downloads the installer from download.swift.org on every run, checks it against the pinned sha256, runs it elevated, and carries the machine and user variables it changed (`Path`, `SDKROOT` and the rest) into `GITHUB_PATH` and `GITHUB_ENV`, which the `win32-x64` `Build addon` step inherits. The addon compiles no Swift; the install satisfies the `rules_swift` toolchain probe, and the `win32-x64` prebuild it enables ships in the tarball Alcove vendors. |
| Actions | Every remote `uses:` in `psi_engine.yaml`, `psi_engine_build.yaml`, `psi_engine_release.yaml` and `psi_engine_rebuild.yaml`: `actions/checkout`, `actions/setup-node`, `bazel-contrib/setup-bazel`, `actions/upload-artifact`, `actions/download-artifact`, `docker/login-action` and `actions/attest-build-provenance` | A commit with the release tag in a trailing comment | automatic | The `github-actions` block, weekly, with a cooldown. Minor and patch bumps arrive grouped in one pull request; a major bump arrives alone. |

## Moving the patched BoringSSL

`boringssl` takes two patches under `patches/`, applied in the order its
`single_version_override` in `MODULE.bazel` and its `PATCH_COMMAND` in
`CMakeLists.txt` list them. A move of its version takes these steps, in one pull
request:

1. Move the version in the `bazel_dep` line and the override together, and
   commit the refreshed `MODULE.bazel.lock`. Move the URL and `URL_HASH` in
   `CMakeLists.txt`, and configure a new build folder. A patch that does not
   apply stops the configure step.
2. `boringssl_openssl_thread_stop.patch` moves with the version: re-make it
   against the new source if it no longer applies.
3. `boringssl_point2oct_batch.patch` applies unchanged, or the upgrade stops.
   It exposes the library's internal batched Jacobian-to-affine conversion,
   which a release may change or remove, and its security review read the
   code it calls at the pinned version
   ([psi-p384-data-path.md](../docs/notes/psi-p384-data-path.md#what-boringssl-states-about-constant-time)).
4. The batched encode matches the one-at-a-time encode, byte for byte, on
   both backends, or the upgrade stops. From `engine/`:

   ```sh
   rm -rf build-native build-wasm
   cmake -B build-native && cmake --build build-native -j 4
   ctest --test-dir build-native --output-on-failure
   npm run build
   node build-wasm/packed_tests.js
   ```

   `psi_engine.yaml` runs these on the upgrade's pull request. For the build
   that ships:

   ```sh
   bazel test //private_set_intersection/cpp/packed/...
   bazel build --config=wasm -c opt //private_set_intersection/javascript/cpp:packed_tests_wasm
   node bazel-bin/private_set_intersection/javascript/cpp/packed_tests_wasm/packed_tests.js
   ```

A stopped upgrade keeps the pin where it is, and the stop goes to the
maintainer.

## Upstream OpenMined/PSI

The engine does not track `OpenMined/PSI`: this directory holds only the engine and its
JavaScript bindings, and upstream is never merged. An upstream fix that
applies here is read and ported by hand, in a pull request that names the
upstream commit it ports.
