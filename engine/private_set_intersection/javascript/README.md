# PSI - JavaScript

Private Set Intersection protocol based on ECDH, over the P-384 curve. This
package is the JavaScript binding of the engine in this repository's `engine/`
directory: a WebAssembly build for Node.js, the browser and web workers, and
a native N-API addon for Node.js.

The client learns the intersection, which of its elements are in the server's
set, and the size of the server's set. The server learns the size of the
client's set. Both set sizes are public.
[SECURITY.md](https://github.com/georgetown-mdi/alcove/blob/main/engine/SECURITY.md)
states what else follows, including what a repeated client key and a small
domain give away.

## Installation

The package is not published to the npm registry. It is built from `engine/` by
the `PSI Engine Release` workflow and published as the GitHub Release
`engine-v<version>` of
[georgetown-mdi/alcove](https://github.com/georgetown-mdi/alcove/releases),
which holds the tarball `openmined-psi.js-<version>.tgz` and its `.sha256`.
Alcove vendors the tarball as `lib/openmined-psi.js-<version>.tgz` and depends
on it as a `file:` dependency.

To install it, download the tarball from the Release, check it against its
`.sha256`, and run:

```bash
npm install ./openmined-psi.js-<version>.tgz
```

The Release's build provenance is attested; read it back with `gh attestation
verify`, as the repository's
[PREBUILD_REVENDOR.md](https://github.com/georgetown-mdi/alcove/blob/main/docs/PREBUILD_REVENDOR.md)
sets out.

## Usage

Import or require the package:

```javascript
import PSI from '@openmined/psi.js'
// or
const PSI = require('@openmined/psi.js')
```

By **default**, the package uses the WebAssembly build for Node.js. Each
build is a deep import, `<package name> / psi_<target>_<environment>.js`:

```javascript
import PSI from '@openmined/psi.js/psi_wasm_node.js'
import PSI from '@openmined/psi.js/psi_wasm_web.js'
import PSI from '@openmined/psi.js/psi_wasm_worker.js'
import PSI from '@openmined/psi.js/psi_native_node.js'
```

The `wasm` targets run in `node`, the browser (`web`) and web workers
(`worker`). The `native` target is the N-API addon for Node.js. Its prebuilds
are in the tarball's `prebuilds/<platform>-<arch>/` directories: Linux x64 and
arm64 for both glibc (2.28 or later) and musl, macOS arm64 (11.0 or later) and
x64 (10.15 or later), and Windows x64. `psi_native_node.js` resolves the
prebuild for the running platform and, when there is none, its promise rejects,
so a caller falls back to the WebAssembly build.

## React-Native

This section is upstream's and has not been exercised in this repository.

The bundle needs a bit of extra work. Specifically, it expects the browser
`crypto.getRandomValues` which it will not find by default as react-native
doesn't support the crypto builtin. It can be fixed by `npm install
react-native-get-random-values` which provides access to this global while
supporting a CSPRNG. The library also needs to have the browser `document` which
is an artifact from the build system. Simply provide `global.document = {}`.
Finally, it requires the following deep import structure:

```javascript
// Provide a CSPRNG mapping to crypto.getRandomValues()
import 'react-native-get-random-values'
import PSI from '@openmined/psi.js/psi_wasm_web'
;(async () => {
  // Spoof the browser document
  global.document = {}
  // Wait for the engine to initialize
  const engine = await PSI()

  const key = engine.generateKey(0) // 0 is the P-384 suite
  //...
})()
```

## Example

We show an example following the steps:

1. The server masks its values under its key and sorts them into the `setup`
2. The client masks its values under its key into a `request` for the server
3. The server re-masks the `request` under its key into a `response`, and
   sends both the `setup` and the `response` to the client
4. The client matches the `response` against the `setup`

Values, points and indices travel as buffers the engine allocates, filled and
read through `view()`. Each masked value is one 49-byte point, so a set of N
values is N x 49 bytes.

```javascript
const PSI = require('@openmined/psi.js')

const SUITE = 0 // P-384
const POINT_BYTES = 49

;(async () => {
  const engine = await PSI()

  // N values as their UTF-8 bytes and N + 1 offsets into them
  const pack = strings => {
    const encoded = strings.map(s => new TextEncoder().encode(s))
    const values = engine.allocateBytes(
      encoded.reduce((sum, bytes) => sum + bytes.length, 0)
    )
    const offsets = engine.allocateIndices(strings.length + 1)
    let at = 0
    encoded.forEach((bytes, i) => {
      values.view().set(bytes, at)
      offsets.view()[i] = at
      at += bytes.length
    })
    offsets.view()[strings.length] = at
    return { values, offsets, count: strings.length }
  }

  /******************
   *** 1. Server ****
   ******************/
  const serverKey = engine.generateKey(SUITE)
  const server = pack(Array.from({ length: 100 }, (_, i) => `Element ${i * 2}`))
  const setup = engine.allocateBytes(server.count * POINT_BYTES)
  serverKey.maskValues(server.values, server.offsets, setup)
  // Sorted setup point j is server value permutation[j]
  const permutation = engine.allocateIndices(server.count)
  engine.sortPoints(SUITE, setup, permutation)

  /******************
   *** 2. Client ****
   ******************/
  const clientKey = engine.generateKey(SUITE)
  const client = pack(Array.from({ length: 10 }, (_, i) => `Element ${i}`))
  const request = engine.allocateBytes(client.count * POINT_BYTES)
  clientKey.maskValues(client.values, client.offsets, request)
  // ... send request.view() from client -> server

  /******************
   *** 3. Server ****
   ******************/
  const response = engine.allocateBytes(client.count * POINT_BYTES)
  serverKey.reMaskPoints(request, response)
  // ... send setup.view() and response.view() from server -> client

  /******************
   *** 4. Client ****
   ******************/
  const match = clientKey.createMatch()
  match.addSetupPiece(setup)
  match.sealSetup()
  match.matchResponsePiece(response)
  const { matchCount } = match.finish()
  console.log('intersectionSize', matchCount)
  // intersectionSize 5

  // Client value responseIndices[i] matched sorted setup point setupIndices[i]
  const responseIndices = engine.allocateIndices(matchCount)
  const setupIndices = engine.allocateIndices(matchCount)
  match.copyMatches(responseIndices, setupIndices)
  console.log('intersection', Array.from(responseIndices.view()))
  // intersection [ 0, 2, 4, 6, 8 ]
})()
```

## Contributors

See
[CONTRIBUTORS.md](https://github.com/georgetown-mdi/alcove/blob/main/engine/CONTRIBUTORS.md).

## Contributing

Pull requests are welcome. For major changes, please open an issue first to
discuss what you would like to change.

Please make sure to update tests as appropriate.

### Requirements

Ensure your environment has the following global dependencies:

- [CMake](https://cmake.org) 3.25 or later, a C++ compiler and `patch`
- Python 3 and, on Linux arm64, Java, for the WebAssembly build
- [NodeJS](https://nodejs.org/en/)

Now, install the rest of the dev dependencies

```bash
npm install
```

To compile the engine for WebAssembly, with its C++ tests. The first run
downloads the pinned Emscripten to `engine/.tools`, or to the folder
`ENGINE_TOOLS` names

```bash
npm run build
```

Compile TypeScript to JS (sanity checking)

```bash
npm run compile
```

Run the tests or generate coverage reports. The tests run the WebAssembly
engine on Node.js. When there is a native addon, `build-native/psi_native.node`
([Building](https://github.com/georgetown-mdi/alcove/blob/main/engine/README.md#building))
or the one `PSI_NATIVE_ADDON` names, they also run it and compare it with the
WebAssembly engine byte for byte; set `PSI_REQUIRE_NATIVE` to fail, rather than skip, when
there is none.

```bash
npm run test
npm run coverage
```

### Benchmarks

Build and run the benchmark for WebAssembly

```bash
bash private_set_intersection/javascript/scripts/build-psi-wasm.sh -DPSI_BENCHMARK=ON
node build-wasm/masking_benchmark.js
```

### Releasing

A release is built and published by the `PSI Engine Release` workflow
(`.github/workflows/psi_engine_release.yaml`), not by a command run here. It
builds the WebAssembly bundles and one native prebuild per platform and libc, packs the
tarball from `private_set_intersection/javascript/dist/`, attests its build
provenance and publishes it as the GitHub Release `engine-v<version>`.

To release, set the new version in `engine/package.json` as
`<upstream version>-alcove.<N>`, merge it to `staging`, then dispatch the
workflow on `staging` with `release` set:

```bash
gh workflow run psi_engine_release.yaml --ref staging -f release=true
```

A version is released once: an existing tag `engine-v<version>` fails the run.

## Changes

See [CHANGES.md](https://github.com/georgetown-mdi/alcove/blob/main/engine/CHANGES.md).

## License

[Apache License 2.0](https://choosealicense.com/licenses/apache-2.0/)
