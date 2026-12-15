//
// Copyright 2026 the authors listed in CONTRIBUTORS.md
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
//

#ifndef PRIVATE_SET_INTERSECTION_CPP_PACKED_KEY_H_
#define PRIVATE_SET_INTERSECTION_CPP_PACKED_KEY_H_

#include <cstdint>
#include <memory>
#include <utility>

#include "absl/status/status.h"
#include "absl/status/statusor.h"
#include "absl/types/span.h"
#include "openssl/bn.h"
#include "private_set_intersection/cpp/packed/suite.h"

namespace private_set_intersection::packed {

// A masking key: a scalar k in 1 to n-1, where n is the suite's group order.
// Read-only once made, so the threads of one call share it.
class MaskingKey {
 public:
  static absl::StatusOr<MaskingKey> Generate(const Suite& suite);

  // `bytes` is the scalar as exactly suite.key_bytes big-endian bytes.
  static absl::StatusOr<MaskingKey> FromBytes(const Suite& suite,
                                              absl::Span<const uint8_t> bytes);

  MaskingKey(MaskingKey&&) = default;
  MaskingKey& operator=(MaskingKey&&) = default;
  MaskingKey(const MaskingKey&) = delete;
  MaskingKey& operator=(const MaskingKey&) = delete;

  // Writes the scalar as suite().key_bytes big-endian bytes into `out`, which
  // must be exactly that long.
  absl::Status ExportBytes(absl::Span<uint8_t> out) const;

  // The key for k^-1 mod n, which unmasks what this key masked.
  absl::StatusOr<MaskingKey> Inverse() const;

  const Suite& suite() const { return *suite_; }
  const BIGNUM* scalar() const { return scalar_.get(); }

 private:
  struct ClearFreeBignum {
    void operator()(BIGNUM* bn) const { BN_clear_free(bn); }
  };
  using ScalarPtr = std::unique_ptr<BIGNUM, ClearFreeBignum>;

  MaskingKey(const Suite& suite, ScalarPtr scalar)
      : suite_(&suite), scalar_(std::move(scalar)) {}

  const Suite* suite_;
  ScalarPtr scalar_;
};

}  // namespace private_set_intersection::packed

#endif  // PRIVATE_SET_INTERSECTION_CPP_PACKED_KEY_H_
