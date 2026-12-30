# PSI

Private Set Intersection protocol based on ECDH.

## Protocol

The Private Set Intersection (PSI) protocol involves two parties, a client and a
server, each holding a dataset. The goal of the protocol is for the client to
determine the intersection between their dataset and the server's dataset.

The client learns the intersection, which of its elements are in the server's
set, and the size of the server's set. The server learns the size of the
client's set. Both set sizes are public. [SECURITY.md](SECURITY.md) states what
else follows, including what a repeated client key and a small domain give
away.

The protocol proceeds as follows:

1. Setup (server)

The server encrypts all its elements `x` under a commutative encryption scheme,
computing `H(x)^s`, where `s` is its secret key and `H` is the RFC 9380 hash
to the P-384 curve. The encrypted elements are then sorted and sent to the
client as one buffer of 49-byte compressed points:

```
[ H(x_1)^(s), H(x_2)^(s), ... , H(x_n)^(s) ]
```

2. Request (client)

The client encrypts all their elements `x` using the commutative encryption
scheme, computing `H(x)^c`, where `c` is its secret key. The client sends its
encrypted elements to the server as one buffer of points, in its own order:

```
[ H(x_1)^(c), H(x_2)^(c), ... , H(x_n)^(c) ]
```

3. Response (server)

For each encrypted element `H(x)^c` received from the client, the server
encrypts it again under the commutative encryption scheme with its secret key
`s`, computing `(H(x)^c)^s = H(x)^(cs)`. The result is sent back to the client
as one buffer of points, in the request's order:

```
[ H(x_1)^(cs), H(x_2)^(cs), ... , H(x_n)^(cs) ]
```

4. Compute intersection (client)

The client decrypts each element received from the server's response using its
secret key `c`, computing `(H(x)^(cs))^(1/c) = H(x)^s`. It then looks up each
decrypted element in the setup received from the server, and reports the
matched pairs of response and setup positions and their count. The setup holds
every encrypted server element, so the result has no false positives.

## Security

See [SECURITY.md](SECURITY.md).

## Requirements

There are requirements for the entire project which each language shares. There
also could be requirements for each target language:

### Global Requirements

These are the common requirements across all target languages of this project.

- A compiler such as clang or gcc
- [CMake](https://cmake.org) 3.25 or later, and `patch`

The WebAssembly build also needs Python 3, Node.js and, on Linux arm64, Java.

## Building

From `engine/`:

```sh
# The native addon, build-native/psi_native.node, and the C++ tests
cmake -B build-native && cmake --build build-native -j 4
ctest --test-dir build-native --output-on-failure

# The WebAssembly modules and their C++ tests, with the pinned Emscripten,
# which the first run downloads
npm ci && npm run build
node build-wasm/packed_tests.js

# A Linux addon for another machine, with zig's folder on PATH
zig=$(bash tools/fetch-toolchain.sh zig) && export PATH="$zig:$PATH"
cmake -B build-zig --toolchain tools/zig.cmake -DZIG_TARGET=x86_64-linux-gnu.2.28 -DPSI_TESTS=OFF
cmake --build build-zig -j 4
```

Do not name a build folder `build`: where file names ignore case, as on macOS
and Windows, it is the file `BUILD`. After a pin or a patch moves, start with a
new build folder; [DEPENDENCY_PINS.md](DEPENDENCY_PINS.md) says why.

The tarball that is released is still built with Bazel, from the `BUILD` files
and `MODULE.bazel` ([Release](#release)).

## Installation

The repository uses a folder structure to isolate the supported targets from one
another:

```
private_set_intersection/<target language>/<sources>
```

### C++

See the [C++ README.md](private_set_intersection/cpp/README.md)

### JavaScript

See the [JavaScript README.md](private_set_intersection/javascript/README.md)

## Usage

The engine's operations -- make or load a key, mask values, sort a masked
set, re-mask points, and the streamed match -- are documented in
[key.h](private_set_intersection/cpp/packed/key.h),
[masking.h](private_set_intersection/cpp/packed/masking.h) and
[match.h](private_set_intersection/cpp/packed/match.h). An example of how to
interleave the phases of the protocol can be found in
[match_test.cpp](private_set_intersection/cpp/packed/match_test.cpp).

## Changes

See [CHANGES.md](CHANGES.md).

## Contributing

Pull requests are welcome. For major changes, please open an issue first to
discuss what you would like to change.

Please make sure to update tests as appropriate.

## Contributors

See [CONTRIBUTORS.md](CONTRIBUTORS.md).

## License

[Apache License 2.0](https://choosealicense.com/licenses/apache-2.0/)

# Fork info

This fork holds only the C++ engine and its JavaScript bindings (WebAssembly
and the native addon), over the P-384 curve alone. It no longer tracks upstream
OpenMined/PSI. It lives in the `engine/` directory of georgetown-mdi/alcove,
whose `PSI Engine` workflow (`.github/workflows/psi_engine.yaml`) builds and
tests it.

Report a vulnerability as [SECURITY.md](SECURITY.md) sets out.
[DEPENDENCY_PINS.md](DEPENDENCY_PINS.md) lists every pinned build input with
its update route, and how an upstream OpenMined/PSI fix is taken.

From `engine/`:

```sh
npm install
npm run clean
npm run build
npm run compile
npm run test
npm run coverage
npm run rollup
```

## Release

The engine is released from this repository. The fork
`georgetown-mdi/OpenMinedPSI` is no longer a build route, and the tarball is not
published to the npm registry. The `PSI Engine Release` workflow
(`.github/workflows/psi_engine_release.yaml`), dispatched on `staging`, builds
the `@openmined/psi.js` tarball, attests its build provenance and publishes it
as the GitHub Release `engine-v<version>`, for example
`engine-v2.0.6-alcove.5`. Alcove vendors the tarball as
`lib/openmined-psi.js-<version>.tgz`; the steps are in
[PREBUILD_REVENDOR.md](../docs/PREBUILD_REVENDOR.md).

To release, set the new version in `package.json` as
`<upstream version>-alcove.<N>`, merge it to `staging`, then dispatch the
workflow with `release` set. [CHANGES.md](CHANGES.md) lists each release.
