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

#include "private_set_intersection/cpp/packed/key.h"

#include <utility>

#include "absl/strings/str_cat.h"
#include "openssl/ec.h"
#include "openssl/err.h"

namespace private_set_intersection::packed {

absl::StatusOr<MaskingKey> MaskingKey::Generate(const Suite& suite) {
  ScalarPtr scalar(BN_new());
  if (scalar == nullptr ||
      !BN_rand_range_ex(scalar.get(), 1, EC_GROUP_get0_order(suite.group()))) {
    ERR_clear_error();
    return absl::InternalError("could not generate a masking key");
  }
  return MaskingKey(suite, std::move(scalar));
}

absl::StatusOr<MaskingKey> MaskingKey::FromBytes(
    const Suite& suite, absl::Span<const uint8_t> bytes) {
  if (bytes.size() != suite.key_bytes) {
    return absl::InvalidArgumentError(
        absl::StrCat("a ", suite.curve_name, " masking key is ",
                     suite.key_bytes, " bytes, not ", bytes.size()));
  }
  ScalarPtr scalar(BN_bin2bn(bytes.data(), bytes.size(), nullptr));
  if (scalar == nullptr) {
    ERR_clear_error();
    return absl::ResourceExhaustedError("could not load the masking key");
  }
  if (BN_is_zero(scalar.get()) ||
      BN_ucmp(scalar.get(), EC_GROUP_get0_order(suite.group())) >= 0) {
    return absl::InvalidArgumentError(
        absl::StrCat("the masking key is outside 1 to n-1, where n is the ",
                     suite.curve_name, " group order"));
  }
  return MaskingKey(suite, std::move(scalar));
}

absl::Status MaskingKey::ExportBytes(absl::Span<uint8_t> out) const {
  if (out.size() != suite_->key_bytes ||
      !BN_bn2bin_padded(out.data(), out.size(), scalar_.get())) {
    ERR_clear_error();
    return absl::InvalidArgumentError(absl::StrCat(
        "a ", suite_->curve_name, " masking key exports to exactly ",
        suite_->key_bytes, " bytes, not ", out.size()));
  }
  return absl::OkStatus();
}

// k^(n-2) mod n, by Fermat's little theorem as n is prime: the way
// include/openssl/bn.h gives to invert a secret value, through the
// exponentiation that treats its base as secret.
absl::StatusOr<MaskingKey> MaskingKey::Inverse() const {
  const BIGNUM* order = EC_GROUP_get0_order(suite_->group());
  bssl::UniquePtr<BN_CTX> ctx(BN_CTX_new());
  bssl::UniquePtr<BIGNUM> exponent(BN_dup(order));
  ScalarPtr inverse(BN_new());
  if (ctx == nullptr || exponent == nullptr || inverse == nullptr ||
      !BN_sub_word(exponent.get(), 2)) {
    ERR_clear_error();
    return absl::ResourceExhaustedError("could not invert the masking key");
  }
  bssl::UniquePtr<BN_MONT_CTX> montgomery(
      BN_MONT_CTX_new_for_modulus(order, ctx.get()));
  if (montgomery == nullptr ||
      !BN_mod_exp_mont_consttime(inverse.get(), scalar_.get(), exponent.get(),
                                 order, ctx.get(), montgomery.get())) {
    ERR_clear_error();
    return absl::InternalError("could not invert the masking key");
  }
  return MaskingKey(*suite_, std::move(inverse));
}

}  // namespace private_set_intersection::packed
