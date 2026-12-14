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

#ifndef PRIVATE_SET_INTERSECTION_CPP_PACKED_SUITE_H_
#define PRIVATE_SET_INTERSECTION_CPP_PACKED_SUITE_H_

#include <cstddef>
#include <cstdint>

#include "absl/status/statusor.h"
#include "absl/strings/string_view.h"
#include "openssl/ec.h"

namespace private_set_intersection::packed {

// A masking suite: a curve, an RFC 9380 hash to it under a domain separation
// tag, and the fixed widths of a key and of a SEC 1 compressed point.
struct Suite {
  // The RFC 9380 suite identifier.
  absl::string_view name;
  absl::string_view curve_name;
  absl::string_view domain_separation_tag;
  const EC_GROUP* (*group)();
  int (*hash_to_curve)(const EC_GROUP* group, EC_POINT* out, const uint8_t* dst,
                       size_t dst_len, const uint8_t* msg, size_t msg_len);
  std::size_t key_bytes;
  std::size_t point_bytes;
};

// The suite table's keys. A binding passes one as an integer, so GetSuite
// refuses a value the table does not have.
enum class SuiteId : uint32_t {
  kP384Sha384SswuRo = 0,
};

absl::StatusOr<const Suite*> GetSuite(SuiteId id);

}  // namespace private_set_intersection::packed

#endif  // PRIVATE_SET_INTERSECTION_CPP_PACKED_SUITE_H_
