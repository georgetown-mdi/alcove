![om-logo](https://github.com/OpenMined/design-assets/blob/master/logos/OM/horizontal-primary-trans.png)

[![CD](https://github.com/OpenMined/PSI/actions/workflows/CD.yml/badge.svg?event=release)](https://github.com/OpenMined/PSI/actions/workflows/CD.yml)
![License](https://img.shields.io/github/license/OpenMined/PSI)
![OpenCollective](https://img.shields.io/opencollective/all/openmined)

# PSI

Private Set Intersection protocol based on ECDH.

## Protocol

The Private Set Intersection (PSI) protocol involves two parties, a client and a
server, each holding a dataset. The goal of the protocol is for the client to
determine the intersection between their dataset and the server's dataset,
without revealing any information about their respective datasets to each other.

The protocol proceeds as follows:

1. Setup (server)

The server encrypts all its elements `x` under a commutative encryption scheme,
computing `H(x)^s` where `s` is its secret key. The encrypted elements are then
sorted and sent to the client in the form of a serialized protobuf that
resembles the following:

```
[ H(x_1)^(s), H(x_2)^(s), ... , H(x_n)^(s) ]
```

2. Request (client)

The client encrypts all their elements `x` using the commutative encryption
scheme, computing `H(x)^c`, where `c` is its secret key. The client sends its
encrypted elements to the server along with a boolean flag,
`reveal_intersection`, indicating whether the client wants to learn the elements
in the intersection or only its size (cardinality). The payload is sent as a
serialized protobuf and resembles* the following:

```
[ H(x_1)^(c), H(x_2)^(c), ... , H(x_n)^(c) ]
```

3. Response (server)

For each encrypted element `H(x)^c` received from the client, the server
encrypts it again under the commutative encryption scheme with its secret key
`s`, computing `(H(x)^c)^s = H(x)^(cs)`. The result is sent back to the client
in a serialized protobuf and resembles the following:

```
[ H(x_1)^(cs), H(x_2)^(cs), ... , H(x_n)^(cs) ]
```

4. Compute intersection (client)

The client decrypts each element received from the server's response using its
secret key `c`, computing `(H(x)^(cs))^(1/c) = H(x)^s`. It then checks whether
each decrypted element is present in the setup received from the server, and
reports the number of matches as the intersection size. The setup holds every
encrypted server element, so the result has no false positives.

## Security

See [SECURITY.md](SECURITY.md).

## Requirements

There are requirements for the entire project which each language shares. There
also could be requirements for each target language:

### Global Requirements

These are the common requirements across all target languages of this project.

- A compiler such as clang or gcc
- [Bazel](https://bazel.build)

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

A full description of the protocol can be found in the documentation of the
[PsiClient](private_set_intersection/cpp/psi_client.h) class. The corresponding
server class is [PsiServer](private_set_intersection/cpp/psi_server.h). An
example of how to interleave the different phases of the protocol can be found
in [psi_server_test.cpp](private_set_intersection/cpp/psi_server_test.cpp).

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
and the native addon), with the raw setup alone, and a Docker file with the
build environment. It no longer tracks upstream OpenMined/PSI.

Report a vulnerability as [SECURITY.md](SECURITY.md) sets out.
[DEPENDENCY_PINS.md](DEPENDENCY_PINS.md) lists every pinned build input with
its update route, and how an upstream OpenMined/PSI fix is taken.

```sh
docker build -t openminedpsi-build .
docker run -it --rm --mount type=bind,source=${PWD},target=/work openminedpsi-build /bin/bash

npm install
npm run clean
npm run build
npm run build:proto
npm run compile
npm run test
npm run coverage
npm run rollup
```
