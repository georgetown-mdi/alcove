# Pinned build inputs and their update routes

Every toolchain, module, action and downloaded file the engine's builds pin,
with where each is pinned and the route that offers it for upgrade. The
`Native prebuilds` workflow of georgetown-mdi/OpenMinedPSI builds the
`@openmined/psi.js` tarball that georgetown-mdi/alcove vendors, so a row on
that path changes what ships. The engine's CI is the `PSI Engine` workflow,
`.github/workflows/psi_engine.yaml` at the repository root.

- **automatic**: a block in the repository root's `.github/dependabot.yml`
  reaches the pin and opens a pull request.
- **manual**: nothing offers an upgrade; the pin moves when someone checks
  upstream and edits it, by the check the row names.

A route says how an upgrade is offered, not how it is reviewed. The weekly
scheduled runs of `PSI Engine` and `Native prebuilds` show when a floating
input has broken a build, not when a pin has fallen behind.

| Pin | Where | Recorded as | Route | How it moves |
| --- | --- | --- | --- | --- |
| npm packages | `package.json`, `package-lock.json` | Ranges in the manifest, versions and `integrity` in the lockfile | automatic | The `npm` block for `/engine`, weekly, with a cooldown. The two runtime dependencies (`google-protobuf`, `node-gyp-build`) arrive one pull request each; the development tree's minor and patch bumps arrive grouped. Rollup, its plugins and TypeScript build the shipped bundle. The protoc plugins generate the committed protobuf bindings, which the `PSI Engine` workflow checks; a plugin bump that changes their output fails that check until the regenerated files are committed. |
| Bazel | `.bazelversion` (CI, through bazelisk) | The exact version `8.2.1` | manual | Compare with the latest Bazel release and move `.bazelversion`. |
| bazelisk | `bazelisk-version` on each setup-bazel step in `psi_engine.yaml`; `@bazel/bazelisk` in `package.json` | `1.28.1` in that workflow; an npm range | manual for the workflow input, automatic for the npm range | Compare with the latest bazelisk release when setup-bazel moves. |
| Bazel modules | `MODULE.bazel` `bazel_dep` lines, the `single_version_override` entries for the patched `boringssl` and `rules_swift`, and `MODULE.bazel.lock` | Exact versions; the lockfile's registry file hashes | manual | Compare each `bazel_dep` with the Bazel Central Registry. A patched override moves with its patch under `patches/`, and a `boringssl` move also takes the steps in [Moving the patched BoringSSL](#moving-the-patched-boringssl). `hermetic_cc_toolchain` sets the zig SDK and so the shipped Linux addons' libc floor. |
| Archives fetched by `http_archive` | `MODULE.bazel`: `node_api_headers` 1.9.0, `node_addon_api` 8.9.0 | An exact version in the URL, and a `sha256` | manual | Compare with the npm registry; move the URL and `sha256` together. |
| Vendored Private Join and Compute | `private_join_and_compute/`, its `README.md` naming the source | Copies of 17 files from `google/private-join-and-compute` at `4076b64`, taken through `s0l0ist/private-join-and-compute` at `e81563e` | manual | Compare the files with `google/private-join-and-compute` `master`. A newer upstream is a change to the cipher's code, not a move: take it in a pull request of its own that copies the changed files unchanged, updates the two `BUILD` files if a target's sources or dependencies moved, and updates the commit in the README and this row. The commutative cipher's output is the fork's PSI output, so Alcove's PSI known-answer test checks the re-vendored engine. |
| emsdk | `MODULE.bazel` `git_override` and `emsdk_version` | The commit `62a853cd` that tag `4.0.10` names, and the version `4.0.10` | manual | Compare with the latest emsdk tag; resolve the new tag with `git ls-remote https://github.com/emscripten-core/emsdk.git refs/tags/<version>` and move the commit and `emsdk_version` together. The emscripten binaries it downloads are checksummed in `MODULE.bazel.lock`. |
| Node import library (`node.lib`) | `native-prebuilds.yml`, Windows leg, `NODE_LIB_VERSION` and `NODE_LIB_SHA256` | The Node release `22.23.3` and the sha256 of its `win-x64/node.lib` | manual | Move both together, taking the sha256 from the new release's `SHASUMS256.txt`. It is the only file of the Node release the addon link uses, fetched directly rather than through node-gyp. |
| Node runtime in workflows | `actions/setup-node` `node-version` in `native-prebuilds.yml`; the `validate-linux` container images | The major `22`; the tags `node:22-bookworm-slim` and `node:22-alpine` | manual | Float within the major on purpose: they run the build tools and the load tests, and the shipped addon's ABI is fixed by the N-API level, not by them. Move the major by hand. |
| Swift toolchain (Windows) | `native-prebuilds.yml`, Windows leg, `SWIFT_VERSION`, `SWIFT_BUILD` and `SWIFT_INSTALLER_SHA256` | The release names `swift-6.3.3-release` and `6.3.3-RELEASE`; the sha256 of that release's Windows installer | manual | Compare with the latest Swift release and move the three together. swift.org publishes no checksum or signature for the Windows installer, so take the sha256 by downloading the new installer and hashing it. The step downloads the installer from download.swift.org on every run, checks it against the pinned sha256, runs it elevated, and carries the machine and user variables it changed (`Path`, `SDKROOT` and the rest) into `GITHUB_PATH` and `GITHUB_ENV`, which the `win32-x64` `Build addon` step inherits. The addon compiles no Swift; the install satisfies the `rules_swift` toolchain probe, and the `win32-x64` prebuild it enables ships in the tarball Alcove vendors. |
| Actions | Every `uses:` in `psi_engine.yaml` | A commit with the release tag in a trailing comment | automatic | The `github-actions` block, weekly, with a cooldown. Minor and patch bumps arrive grouped in one pull request; a major bump arrives alone. |

## Moving the patched BoringSSL

`boringssl` takes two patches under `patches/`, applied in the order its
`single_version_override` lists them. A move of its version takes these
steps, in one pull request:

1. Move the version in the `bazel_dep` line and the override together, and
   commit the refreshed `MODULE.bazel.lock`.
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
   bazel test //private_set_intersection/cpp/packed/...
   bazel build --config=wasm -c opt //private_set_intersection/javascript/cpp:packed_tests_wasm
   node bazel-bin/private_set_intersection/javascript/cpp/packed_tests_wasm/packed_tests.js
   ```

   `psi_engine.yaml` runs all three on the upgrade's pull request.

A stopped upgrade keeps the pin where it is, and the stop goes to the
maintainer.

## Upstream OpenMined/PSI

This fork no longer tracks `OpenMined/PSI`: it holds only the engine and its
JavaScript bindings, and upstream is never merged. An upstream fix that
applies here is read and ported by hand, in a pull request that names the
upstream commit it ports.
