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

#include "private_set_intersection/cpp/packed/suite.h"

#include <iterator>

#include "absl/status/status.h"
#include "absl/strings/str_cat.h"

namespace private_set_intersection::packed {
namespace {

// Indexed by SuiteId. Changing a suite's tag changes every masked value, so
// it is a new protocol version (docs/notes/psi-p384-data-path.md).
const Suite kSuites[] = {
    {
        /*name=*/"P384_XMD:SHA-384_SSWU_RO_",
        /*curve_name=*/"P-384",
        /*domain_separation_tag=*/
        "ALCOVE-PSI-V02-with-P384_XMD:SHA-384_SSWU_RO_",
        /*group=*/&EC_group_p384,
        /*hash_to_curve=*/&EC_hash_to_curve_p384_xmd_sha384_sswu,
        /*key_bytes=*/48,
        /*point_bytes=*/49,
    },
};

}  // namespace

absl::StatusOr<const Suite*> GetSuite(SuiteId id) {
  const auto index = static_cast<uint32_t>(id);
  if (index >= std::size(kSuites)) {
    return absl::InvalidArgumentError(
        absl::StrCat("no masking suite has the id ", index));
  }
  return &kSuites[index];
}

}  // namespace private_set_intersection::packed
