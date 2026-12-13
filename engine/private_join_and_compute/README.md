# Vendored Private Join and Compute subset

The commutative cipher behind PSI, with the group, point and big-number code
it reaches, copied from Google's Private Join and Compute so the fork builds
it from its own tree instead of downloading it.

- Upstream: [google/private-join-and-compute](https://github.com/google/private-join-and-compute)
  at commit `4076b6494afb4f6d8857c12c97ebdf48c467f00d`.
- Taken through: [s0l0ist/private-join-and-compute](https://github.com/s0l0ist/private-join-and-compute)
  at commit `e81563e0e3caa0f6178e8668be8a4434d2cef352`, the archive this fork's
  `MODULE.bazel` fetched before. That fork changes only Bazel files; every file
  below is byte-identical at both commits.
- License: Apache 2.0, in `LICENSE`, copied from the upstream root.

Files, copied unchanged:

- `crypto/`: `big_num.cc`, `big_num.h`, `context.cc`, `context.h`,
  `ec_commutative_cipher.cc`, `ec_commutative_cipher.h`, `ec_group.cc`,
  `ec_group.h`, `ec_point.cc`, `ec_point.h`, `elgamal.cc`, `elgamal.h`,
  `openssl.inc`, `openssl_init.cc`, `openssl_init.h`
- `util/`: `status.inc`, `status_macros.h`

The directory keeps upstream's path, so every
`#include "private_join_and_compute/..."` and the `private_join_and_compute`
C++ namespace are unchanged.

Written for this fork: `crypto/BUILD` and `util/BUILD`, which keep only the
seven targets `private_set_intersection` reaches (`ec_commutative_cipher`,
`elgamal`, `ec_util`, `bn_util`, `openssl_includes`, `openssl_init`,
`status_includes`) with upstream's sources and dependencies, except that
`status_includes` drops `protobuf_lite`, which its headers do not include.
Each file's header states the change.

To update, see the `Vendored Private Join and Compute` row of
[DEPENDENCY_PINS.md](../DEPENDENCY_PINS.md).
