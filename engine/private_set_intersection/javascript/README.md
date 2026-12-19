![om-logo](https://github.com/OpenMined/design-assets/blob/master/logos/OM/horizontal-primary-trans.png)

[![CD](https://github.com/OpenMined/PSI/actions/workflows/CD.yml/badge.svg?event=release)](https://github.com/OpenMined/PSI/actions/workflows/CD.yml)
![License](https://img.shields.io/github/license/OpenMined/PSI)
![OpenCollective](https://img.shields.io/opencollective/all/openmined)

# PSI - JavaScript

Private Set Intersection protocol based on ECDH. The goal of this library is to
allow a server to compute and return the intersection or intersection size
(cardinality) from a set on the server and a set from a client without the
server learning anything about the client's set.

- 💾 Low memory footprint
- 🚀 Fastest implementation using WebAssembly
- 🔥 Works in any client / server configuration, even [React
  Native](https://reactnative.dev/)!
- 😎 Privacy preserving

## Installation

To install, run:

```bash
npm install @openmined/psi.js
# or with yarn
yarn add @openmined/psi.js
```

## Usage

Then `import` or `require` the package:

```javascript
import PSI from '@openmined/psi.js'
// or
const PSI = require('@openmined/psi.js')
```

By **default**, the package will use the `psi` build with the `wasm` targeting
the `node` environment.

The deep import structure is as follows: `<package name> /
<psi>_<wasm>_<node|web|worker>`

Example:

```javascript
import PSI from '@openmined/psi.js/psi_wasm_node.js'
import PSI from '@openmined/psi.js/psi_wasm_web.js'
import PSI from '@openmined/psi.js/psi_wasm_worker.js'
```

## React-Native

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
[CONTRIBUTORS.md](https://github.com/OpenMined/PSI/blob/master/CONTRIBUTORS.md).

## Contributing

Pull requests are welcome. For major changes, please open an issue first to
discuss what you would like to change.

Please make sure to update tests as appropriate.

### Requirements

Ensure your environment has the following global dependencies:

- [Bazel](https://bazel.build)
- [NodeJS](https://nodejs.org/en/)

Now, install the rest of the dev dependencies

```bash
npm install
```

To compile the engine for WebAssembly

```bash
npm run build
```

Compile TypeScript to JS (sanity checking)

```bash
npm run compile
```

Run the tests or generate coverage reports. **Note** tests are run using the
WASM variant.

```bash
npm run test
npm run coverage
```

### Benchmarks

Build and run the benchmark for WebAssembly

```bash
bazel build --config=wasm -c opt //private_set_intersection/javascript/cpp:packed_benchmark_wasm
node bazel-bin/private_set_intersection/javascript/cpp/packed_benchmark_wasm/packed_benchmark.js
```

### Publishing

Ensure we start with a clean build

`npm run clean`

Build the engine

`npm run build`

Compile typescript (sanity check)

`npm run compile`

Test your changes and check code coverage

```bash
# Test TS
npm run test

# Generate coverage report
npm run coverage
```

Then, bundle all the files

`npm run rollup`

Now, we can test publish

`npm run publish:test`

Finally, publish the bundle

`npm run publish`

**Note**: The default `npm publish` has been disabled to prevent publishing of
the entire project files. Instead, we have a custom override which will publish
the npm package from a specific directory. This allows us to publish a single
package with shortened deep import links that specify the different targets
listed above.

## Changes

See `JS` [CHANGES.md](https://github.com/OpenMined/PSI/blob/master/CHANGES.md).

## License

[Apache License 2.0](https://choosealicense.com/licenses/apache-2.0/)
