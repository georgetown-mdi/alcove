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

The CMake files record a URL and its sha256, and a download that does not match
stops the build. After a move, configure a new build folder: a folder that
already exists holds the sources it has patched, and `cmake --build` there
stops when it tries to apply a changed patch to them. Restoring the patch does
not mend that folder.

`psi_engine_build.yaml` also holds pins for commits that have
`engine/MODULE.bazel`, which it builds with Bazel: `psi_engine_rebuild.yaml`
rebuilds the vendored `2.0.6-alcove.8` that way. They are the `bazelisk-version`
(`1.28.1`), `node.lib` and the Swift installer. A build of this tree uses none of
them, and none of them moves: that rebuild must give the vendored bytes.

A route says how an upgrade is offered, not how it is reviewed. The weekly
scheduled runs of `PSI Engine` and `PSI Engine Release` show when a floating
input has broken a build, not when a pin has fallen behind.

| Pin | Where | Recorded as | Route | How it moves |
| --- | --- | --- | --- | --- |
| npm packages | `package.json`, `package-lock.json` | Ranges in the manifest, versions and `integrity` in the lockfile | automatic | The `npm` block for `/engine`, weekly, with a cooldown. The one runtime dependency (`node-gyp-build`) arrives in a pull request of its own; the development tree's minor and patch bumps arrive grouped. Rollup, its plugins and TypeScript build the shipped bundle. |
| `glob` and `minimatch`, every copy in the development tree | The `overrides` entry in `package.json` | The ranges `^14.0.6` and `^11.0.8`, the first releases without the published `glob` and `minimatch` advisories | manual | `@jest/reporters`, `jest-config`, `jest-runtime` and `test-exclude` (through `babel-plugin-istanbul`) declare `glob` at `^13.0.6` or `^10.4.1`, which no patched release satisfies; `test-exclude` also declares `minimatch` at `^10.2.2`, which no patched release satisfies either. Drop an entry when the locked parents declare a patched range themselves, checked when `jest` or `babel-plugin-istanbul` moves; a Dependabot pull request does not remove it. |
| CMake | `cmake_minimum_required` in `CMakeLists.txt` | A minimum, `3.25`; the version is the runner image's | manual | Not pinned on purpose: every runner image has it. Raise the minimum when the files need a newer feature. |
| zig | `tools/fetch-toolchain.sh`, `ZIG` and two sha256 values | The version `0.12.0` and the sha256 of its Linux x86_64 and aarch64 archives | manual | Compare with the releases on ziglang.org, and take both sha256 values from its `download/index.json`. zig compiles the four shipped Linux addons with its own C++ runtime, and the target `psi_engine_build.yaml` passes to `tools/zig.cmake` sets their libc floor. |
| BoringSSL, abseil | `CMakeLists.txt`, each `FetchContent_Declare` | A release archive's URL and sha256: BoringSSL `0.20250514.0`, abseil `20250512.0` | manual | Compare with the releases of `google/boringssl` and `abseil/abseil-cpp`; move the URL and `URL_HASH` together, taking the hash as [below](#taking-a-hash). A BoringSSL move also takes the steps in [Moving the patched BoringSSL](#moving-the-patched-boringssl). |
| googletest, benchmark | `tools/tests.cmake` | A release archive's URL and sha256: `1.17.0`, `1.9.2` | manual | As the row above. Neither is in the tarball. |
| `node-api-headers`, `node-addon-api` | `tools/addon.cmake` | An npm tarball's URL and sha256: `1.9.0`, `8.9.0` | manual | Compare with the npm registry; move the URL and `URL_HASH` together, checking the download against the `integrity` the registry shows for that version. |
| Emscripten | `tools/fetch-toolchain.sh`, `EMSCRIPTEN` and three sha256 values | The version `4.0.10`, as its release hash and the sha256 of each platform's archive | manual | Compare with the latest tag of `emscripten-core/emsdk`. Resolve the new tag with `git ls-remote https://github.com/emscripten-core/emsdk.git refs/tags/<version>`; the hash and the sha256 values are that version's entry in `bazel/revisions.bzl` at that commit, and the comment beside them names both. `scripts/emsdk-pin.test.mjs`, at the repository root, holds the Linux ones to the development container's. |
| Node import library (`node.lib`) | `tools/addon.cmake` | The Node release `22.23.3`, in the URL, and the sha256 of its `win-x64/node.lib` | manual | Move both together, taking the sha256 from the new release's `SHASUMS256.txt`. It is the only file of the Node release the Windows addon's link uses. |
| Node runtime in workflows | `actions/setup-node` `node-version` in `psi_engine_build.yaml`, `psi_engine.yaml` and `psi_engine_rebuild.yaml`; the container images of the `validate-linux` job in `psi_engine_build.yaml` | The major `26`; the tags `node:26-bookworm-slim` and `node:26-alpine` | manual | Float within the major on purpose: they run the build tools and the load tests, and the shipped addon's ABI is fixed by the N-API level, not by them. Move the major by hand. |
| Actions | Every remote `uses:` in `psi_engine.yaml`, `psi_engine_build.yaml`, `psi_engine_release.yaml` and `psi_engine_rebuild.yaml`: `actions/checkout`, `actions/setup-node`, `bazel-contrib/setup-bazel`, `actions/upload-artifact`, `actions/download-artifact`, `docker/login-action` and `actions/attest-build-provenance` | A commit with the release tag in a trailing comment | automatic | The `github-actions` block, weekly, with a cooldown. Minor and patch bumps arrive grouped in one pull request; a major bump arrives alone. |

## Taking a hash

A sha256 taken from one download records that download and nothing more. For
BoringSSL, abseil, googletest and benchmark, compare it with the `integrity` of
the same version in the Bazel Central Registry, a public list that others
maintain: `modules/<name>/<version>/source.json` in
`github.com/bazelbuild/bazel-central-registry` holds the same sha256 in base64.
If the registry has no such version, or names another URL, compare two downloads
made from different networks.

## Moving the patched BoringSSL

BoringSSL takes two patches under `patches/`, applied in the order its
`PATCH_COMMAND` in `CMakeLists.txt` lists them. A move of its version takes these
steps, in one pull request:

1. Move the URL and `URL_HASH` in `CMakeLists.txt`, and configure a new build
   folder. A patch that does not apply stops the configure step.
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

   `psi_engine.yaml` runs these on the upgrade's pull request.

A stopped upgrade keeps the pin where it is, and the stop goes to the
maintainer.

## Upstream OpenMined/PSI

The engine does not track `OpenMined/PSI`: this directory holds only the engine and its
JavaScript bindings, and upstream is never merged. An upstream fix that
applies here is read and ported by hand, in a pull request that names the
upstream commit it ports.
