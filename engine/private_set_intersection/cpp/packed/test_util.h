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

#ifndef PRIVATE_SET_INTERSECTION_CPP_PACKED_TEST_UTIL_H_
#define PRIVATE_SET_INTERSECTION_CPP_PACKED_TEST_UTIL_H_

#include <cstdint>
#include <string>
#include <vector>

#include "absl/status/statusor.h"
#include "absl/strings/escaping.h"
#include "absl/strings/string_view.h"
#include "absl/types/span.h"
#include "gtest/gtest.h"
#include "private_set_intersection/cpp/packed/key.h"
#include "private_set_intersection/cpp/packed/masking.h"
#include "private_set_intersection/cpp/packed/suite.h"

namespace private_set_intersection::packed::test_util {

inline std::vector<uint8_t> FromHex(absl::string_view hex) {
  std::string bytes;
  EXPECT_TRUE(absl::HexStringToBytes(hex, &bytes)) << hex;
  return std::vector<uint8_t>(bytes.begin(), bytes.end());
}

inline std::string ToHex(absl::Span<const uint8_t> bytes) {
  return absl::BytesToHexString(absl::string_view(
      reinterpret_cast<const char*>(bytes.data()), bytes.size()));
}

inline const Suite& P384() {
  absl::StatusOr<const Suite*> suite = GetSuite(SuiteId::kP384Sha384SswuRo);
  EXPECT_TRUE(suite.ok()) << suite.status();
  return **suite;
}

inline absl::StatusOr<MaskingKey> KeyFromHex(const Suite& suite,
                                             absl::string_view hex) {
  return MaskingKey::FromBytes(suite, FromHex(hex));
}

// The values as one buffer of bytes plus N + 1 offsets.
struct PackedValues {
  std::vector<uint8_t> bytes;
  std::vector<uint32_t> offsets;
};

inline PackedValues Pack(const std::vector<std::string>& values) {
  PackedValues packed;
  packed.offsets.push_back(0);
  for (const std::string& value : values) {
    packed.bytes.insert(packed.bytes.end(), value.begin(), value.end());
    packed.offsets.push_back(static_cast<uint32_t>(packed.bytes.size()));
  }
  return packed;
}

inline absl::StatusOr<std::vector<uint8_t>> MaskAll(
    const MaskingKey& key, const std::vector<std::string>& values,
    const MaskingOptions& options = {}) {
  const PackedValues packed = Pack(values);
  std::vector<uint8_t> out(values.size() * key.suite().point_bytes);
  absl::Status status = MaskValues(key, packed.bytes, packed.offsets,
                                   absl::MakeSpan(out), options);
  if (!status.ok()) return status;
  return out;
}

inline absl::StatusOr<std::vector<uint8_t>> ReMaskAll(
    const MaskingKey& key, absl::Span<const uint8_t> points,
    const MaskingOptions& options = {}) {
  std::vector<uint8_t> out(points.size());
  absl::Status status = ReMaskPoints(key, points, absl::MakeSpan(out), options);
  if (!status.ok()) return status;
  return out;
}

}  // namespace private_set_intersection::packed::test_util

#endif  // PRIVATE_SET_INTERSECTION_CPP_PACKED_TEST_UTIL_H_
