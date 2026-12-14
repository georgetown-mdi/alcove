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

#include "private_set_intersection/cpp/packed/masking.h"

#include <algorithm>
#include <cstdint>
#include <cstring>
#include <limits>
#include <memory>
#include <string>
#include <utility>
#include <vector>

#include "absl/strings/str_cat.h"
#include "gmock/gmock.h"
#include "gtest/gtest.h"
#include "openssl/bn.h"
#include "openssl/ec.h"
#include "openssl/nid.h"
#include "private_set_intersection/cpp/packed/key.h"
#include "private_set_intersection/cpp/packed/suite.h"
#include "private_set_intersection/cpp/packed/test_util.h"
#include "private_set_intersection/cpp/util/status_matchers.h"

namespace private_set_intersection::packed {
namespace {

using test_util::FromHex;
using test_util::KeyFromHex;
using test_util::MaskAll;
using test_util::P384;
using test_util::Pack;
using test_util::PackedValues;
using test_util::ReMaskAll;
using test_util::ToHex;
using ::testing::HasSubstr;

std::vector<uint8_t> BignumBytes(const BIGNUM* bn, std::size_t length) {
  std::vector<uint8_t> bytes(length);
  EXPECT_TRUE(BN_bn2bin_padded(bytes.data(), bytes.size(), bn));
  return bytes;
}

// The group order n plus `delta`, as 48 bytes.
std::vector<uint8_t> OrderPlus(int delta) {
  bssl::UniquePtr<BIGNUM> value(BN_dup(EC_GROUP_get0_order(P384().group())));
  EXPECT_NE(value, nullptr);
  if (delta >= 0) {
    EXPECT_TRUE(BN_add_word(value.get(), delta));
  } else {
    EXPECT_TRUE(BN_sub_word(value.get(), -delta));
  }
  return BignumBytes(value.get(), P384().key_bytes);
}

std::vector<std::string> Values(std::size_t count) {
  std::vector<std::string> values;
  values.reserve(count);
  for (std::size_t i = 0; i < count; ++i) {
    // Lengths from 0 to 300 bytes, so values cross SHA-384 block boundaries.
    values.push_back(i % 97 == 0 ? std::string(i % 301, 'v')
                                 : absl::StrCat("value-", i));
  }
  return values;
}

TEST(SuiteTable, P384WidthsMatchTheGroup) {
  const Suite& suite = P384();
  EXPECT_EQ(suite.name, "P384_XMD:SHA-384_SSWU_RO_");
  EXPECT_EQ(suite.domain_separation_tag,
            "ALCOVE-PSI-V02-with-P384_XMD:SHA-384_SSWU_RO_");
  EXPECT_EQ(EC_GROUP_get_curve_name(suite.group()), NID_secp384r1);
  EXPECT_EQ(suite.key_bytes, BN_num_bytes(EC_GROUP_get0_order(suite.group())));
  EXPECT_EQ(suite.point_bytes,
            1 + (EC_GROUP_get_degree(suite.group()) + 7) / 8);
}

TEST(SuiteTable, UnknownIdRefused) {
  EXPECT_EQ(GetSuite(static_cast<SuiteId>(1)).status().code(),
            absl::StatusCode::kInvalidArgument);
}

TEST(Key, InRangeBoundsLoad) {
  std::vector<uint8_t> one(P384().key_bytes, 0);
  one.back() = 1;
  EXPECT_THAT(MaskingKey::FromBytes(P384(), one).status(), IsOk());
  EXPECT_THAT(MaskingKey::FromBytes(P384(), OrderPlus(-1)).status(), IsOk());
}

TEST(Key, OutOfRangeRefused) {
  const std::vector<std::vector<uint8_t>> refused = {
      std::vector<uint8_t>(P384().key_bytes, 0x00),
      OrderPlus(0),
      OrderPlus(1),
      std::vector<uint8_t>(P384().key_bytes, 0xff),
  };
  for (const std::vector<uint8_t>& bytes : refused) {
    absl::Status status = MaskingKey::FromBytes(P384(), bytes).status();
    EXPECT_EQ(status.code(), absl::StatusCode::kInvalidArgument)
        << ToHex(bytes);
    EXPECT_THAT(status.message(), HasSubstr("outside 1 to n-1"));
  }
}

TEST(Key, WrongLengthRefused) {
  for (std::size_t length : {0, 32, 47, 49}) {
    std::vector<uint8_t> bytes(length, 0);
    if (length > 0) bytes.back() = 1;
    EXPECT_EQ(MaskingKey::FromBytes(P384(), bytes).status().code(),
              absl::StatusCode::kInvalidArgument)
        << length;
  }
}

TEST(Key, GeneratedKeyExportsAndReloads) {
  PSI_ASSERT_OK_AND_ASSIGN(MaskingKey key, MaskingKey::Generate(P384()));
  PSI_ASSERT_OK_AND_ASSIGN(MaskingKey other, MaskingKey::Generate(P384()));
  std::vector<uint8_t> bytes(P384().key_bytes);
  std::vector<uint8_t> other_bytes(P384().key_bytes);
  ASSERT_THAT(key.ExportBytes(absl::MakeSpan(bytes)), IsOk());
  ASSERT_THAT(other.ExportBytes(absl::MakeSpan(other_bytes)), IsOk());
  EXPECT_NE(bytes, other_bytes);

  PSI_ASSERT_OK_AND_ASSIGN(MaskingKey reloaded,
                           MaskingKey::FromBytes(P384(), bytes));
  const std::vector<std::string> values = Values(20);
  PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> masked, MaskAll(key, values));
  PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> masked_again,
                           MaskAll(reloaded, values));
  EXPECT_EQ(masked, masked_again);
}

TEST(Key, ExportToWrongLengthRefused) {
  PSI_ASSERT_OK_AND_ASSIGN(MaskingKey key, MaskingKey::Generate(P384()));
  std::vector<uint8_t> short_out(P384().key_bytes - 1);
  std::vector<uint8_t> long_out(P384().key_bytes + 1);
  EXPECT_EQ(key.ExportBytes(absl::MakeSpan(short_out)).code(),
            absl::StatusCode::kInvalidArgument);
  EXPECT_EQ(key.ExportBytes(absl::MakeSpan(long_out)).code(),
            absl::StatusCode::kInvalidArgument);
}

class MaskingTest : public ::testing::Test {
 protected:
  void SetUp() override {
    PSI_ASSERT_OK_AND_ASSIGN(MaskingKey key, MaskingKey::Generate(P384()));
    key_ = std::make_unique<MaskingKey>(std::move(key));
  }

  std::unique_ptr<MaskingKey> key_;
};

TEST_F(MaskingTest, EmptyCallsSucceedAndResetProgress) {
  int32_t progress = 12345;
  MaskingOptions options;
  options.progress = &progress;
  const std::vector<uint32_t> offsets = {0};
  EXPECT_THAT(MaskValues(*key_, {}, offsets, {}, options), IsOk());
  EXPECT_EQ(progress, 0);
  progress = 12345;
  EXPECT_THAT(ReMaskPoints(*key_, {}, {}, options), IsOk());
  EXPECT_EQ(progress, 0);
  EXPECT_THAT(SortPoints(P384(), {}, {}), IsOk());
}

TEST_F(MaskingTest, MaskArgumentsRefused) {
  const PackedValues packed = Pack({"a", "bc"});
  std::vector<uint8_t> out(2 * P384().point_bytes);

  EXPECT_EQ(MaskValues(*key_, packed.bytes, {}, absl::MakeSpan(out)).code(),
            absl::StatusCode::kInvalidArgument);

  const std::vector<uint32_t> decreasing = {0, 2, 1};
  EXPECT_EQ(
      MaskValues(*key_, packed.bytes, decreasing, absl::MakeSpan(out)).code(),
      absl::StatusCode::kInvalidArgument);

  const std::vector<uint32_t> past_end = {0, 1, 4};
  EXPECT_EQ(
      MaskValues(*key_, packed.bytes, past_end, absl::MakeSpan(out)).code(),
      absl::StatusCode::kInvalidArgument);

  std::vector<uint8_t> short_out(out.size() - 1);
  std::vector<uint8_t> long_out(out.size() + 1);
  EXPECT_EQ(
      MaskValues(*key_, packed.bytes, packed.offsets, absl::MakeSpan(short_out))
          .code(),
      absl::StatusCode::kInvalidArgument);
  EXPECT_EQ(
      MaskValues(*key_, packed.bytes, packed.offsets, absl::MakeSpan(long_out))
          .code(),
      absl::StatusCode::kInvalidArgument);
}

TEST(OutputSize, ExactlyNPointsAccepted) {
  ASSERT_EQ(P384().point_bytes, 49u);
  EXPECT_TRUE(IsExactlyPoints<std::size_t>(0, 0, 49));
  EXPECT_TRUE(IsExactlyPoints<std::size_t>(3 * 49, 3, 49));
  EXPECT_FALSE(IsExactlyPoints<std::size_t>(3 * 49 - 1, 3, 49));
  EXPECT_FALSE(IsExactlyPoints<std::size_t>(3 * 49 + 1, 3, 49));
  EXPECT_FALSE(IsExactlyPoints<std::size_t>(2 * 49, 3, 49));
  EXPECT_FALSE(IsExactlyPoints<std::size_t>(49, 0, 49));
  EXPECT_FALSE(IsExactlyPoints<std::size_t>(0, 0, 0));
}

// The 32-bit arithmetic of a WebAssembly build: a count within kMaxElements
// whose product with 49 wraps to a small number of bytes.
TEST(OutputSize, CountWhoseProductWraps32BitsRefused) {
  constexpr uint32_t kWrappingCount = 87652394;
  static_assert(kWrappingCount <= kMaxElements);
  static_assert(static_cast<uint32_t>(kWrappingCount * uint32_t{49}) == 10);
  EXPECT_FALSE(IsExactlyPoints<uint32_t>(10, kWrappingCount, 49));
  EXPECT_FALSE(IsExactlyPoints<uint32_t>(0, kWrappingCount, 49));
  EXPECT_FALSE(IsExactlyPoints<uint32_t>(
      std::numeric_limits<uint32_t>::max() / 49 * 49, kWrappingCount, 49));

  constexpr uint32_t kLargestCount = std::numeric_limits<uint32_t>::max() / 49;
  EXPECT_TRUE(IsExactlyPoints<uint32_t>(kLargestCount * uint32_t{49},
                                        kLargestCount, 49));
  for (uint32_t bytes : {uint32_t{0}, uint32_t{49},
                         std::numeric_limits<uint32_t>::max() / 49 * 49}) {
    EXPECT_FALSE(IsExactlyPoints<uint32_t>(
        bytes, static_cast<uint32_t>(kMaxElements), 49))
        << bytes;
  }
}

// Offsets may start past zero and leave bytes unused, so a caller can mask a
// slice of a larger buffer.
TEST_F(MaskingTest, OffsetsAddressASliceOfTheValues) {
  const std::string bytes = "xxabcdefyy";
  const std::vector<uint8_t> values(bytes.begin(), bytes.end());
  const std::vector<uint32_t> offsets = {2, 5, 8};
  std::vector<uint8_t> out(2 * P384().point_bytes);
  ASSERT_THAT(MaskValues(*key_, values, offsets, absl::MakeSpan(out)), IsOk());
  PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> expected,
                           MaskAll(*key_, {"abc", "def"}));
  EXPECT_EQ(out, expected);
}

TEST_F(MaskingTest, ReMaskLengthsRefused) {
  PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> masked,
                           MaskAll(*key_, {"a", "b"}));
  for (std::size_t length :
       {std::size_t{33}, std::size_t{48}, std::size_t{50}, masked.size() - 1}) {
    std::vector<uint8_t> out(length);
    absl::Status status = ReMaskPoints(
        *key_, absl::MakeConstSpan(masked).first(length), absl::MakeSpan(out));
    EXPECT_EQ(status.code(), absl::StatusCode::kInvalidArgument) << length;
    EXPECT_THAT(status.message(), HasSubstr("not a whole number"));
  }
  std::vector<uint8_t> short_out(masked.size() - 1);
  EXPECT_EQ(ReMaskPoints(*key_, masked, absl::MakeSpan(short_out)).code(),
            absl::StatusCode::kInvalidArgument);
}

// Inputs of the right length that are not canonical compressed P-384 points.
std::vector<std::pair<std::string, std::vector<uint8_t>>> NonCanonicalPoints(
    const std::vector<uint8_t>& valid) {
  std::vector<std::pair<std::string, std::vector<uint8_t>>> points;
  for (uint8_t prefix : {0x00, 0x01, 0x04, 0x05, 0x06, 0x07, 0xff}) {
    std::vector<uint8_t> point = valid;
    point[0] = prefix;
    points.emplace_back(absl::StrCat("prefix ", static_cast<int>(prefix)),
                        point);
  }
  bssl::UniquePtr<BIGNUM> p(BN_new());
  EXPECT_TRUE(EC_GROUP_get_curve_GFp(P384().group(), p.get(), nullptr, nullptr,
                                     nullptr));
  std::vector<uint8_t> x_is_p = {0x02};
  const std::vector<uint8_t> p_bytes = BignumBytes(p.get(), 48);
  x_is_p.insert(x_is_p.end(), p_bytes.begin(), p_bytes.end());
  points.emplace_back("x = p", x_is_p);
  std::vector<uint8_t> x_all_ones(49, 0xff);
  x_all_ones[0] = 0x03;
  points.emplace_back("x = 2^384 - 1", x_all_ones);
  // x = 1 has no y on P-384 (the vectors file's xNotOnCurve).
  std::vector<uint8_t> x_is_one(49, 0x00);
  x_is_one[0] = 0x02;
  x_is_one[48] = 0x01;
  points.emplace_back("x = 1", x_is_one);
  return points;
}

TEST_F(MaskingTest, NonCanonicalPointRefused) {
  PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> valid, MaskAll(*key_, {"a"}));
  for (const auto& [name, point] : NonCanonicalPoints(valid)) {
    std::vector<uint8_t> out(point.size());
    absl::Status status = ReMaskPoints(*key_, point, absl::MakeSpan(out));
    EXPECT_EQ(status.code(), absl::StatusCode::kInvalidArgument) << name;
    EXPECT_THAT(status.message(),
                HasSubstr("element 0 is not a canonical compressed P-384"))
        << name;
  }
}

// Both y parities of a valid x are canonical encodings.
TEST_F(MaskingTest, EitherParityOfAValidXIsAccepted) {
  PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> point, MaskAll(*key_, {"a"}));
  point[0] ^= 0x01;
  std::vector<uint8_t> out(point.size());
  EXPECT_THAT(ReMaskPoints(*key_, point, absl::MakeSpan(out)), IsOk());
}

// One thread and many write the same bytes, and a refusal names the same
// element, the lowest bad one, whatever the thread count.
TEST_F(MaskingTest, OutputIsTheSameOnOneThreadAndMany) {
  // 11 batches, the last short: one thread runs all 11, and 2, 3 or 8 threads
  // each run full batches and a short one. 11 threads each run one short
  // batch of 236 or 237 elements.
  const std::vector<std::string> values = Values(10 * kBatchSize + 41);
  MaskingOptions one_thread;
  one_thread.max_threads = 1;
  PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> masked,
                           MaskAll(*key_, values, one_thread));
  PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> re_masked,
                           ReMaskAll(*key_, masked, one_thread));

  for (std::size_t threads : {2, 3, 8, 11, 0}) {
    SCOPED_TRACE(absl::StrCat(threads, " threads"));
#if !defined(__EMSCRIPTEN__)
    if (threads != 0) {
      EXPECT_EQ(ThreadCountFor(values.size(), threads), threads);
    }
#endif
    int32_t progress = -1;
    MaskingOptions options;
    options.max_threads = threads;
    options.progress = &progress;
    PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> threaded_masked,
                             MaskAll(*key_, values, options));
    EXPECT_EQ(threaded_masked, masked);
    EXPECT_EQ(progress, static_cast<int32_t>(values.size()));

    progress = -1;
    PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> threaded_re_masked,
                             ReMaskAll(*key_, masked, options));
    EXPECT_EQ(threaded_re_masked, re_masked);
    EXPECT_EQ(progress, static_cast<int32_t>(values.size()));
  }

  const std::size_t point_bytes = P384().point_bytes;
  std::vector<uint8_t> damaged = masked;
  for (std::size_t bad : {1700, 2600, 701}) {
    damaged[bad * point_bytes] = 0x04;
  }
  std::vector<uint8_t> out(damaged.size());
  for (std::size_t threads : {1, 2, 4, 11}) {
    MaskingOptions options;
    options.max_threads = threads;
    absl::Status status =
        ReMaskPoints(*key_, damaged, absl::MakeSpan(out), options);
    EXPECT_EQ(status.code(), absl::StatusCode::kInvalidArgument) << threads;
    EXPECT_THAT(status.message(), HasSubstr("element 701 is not")) << threads;
  }
}

TEST(ThreadCount, AtMostOneThreadABatch) {
  EXPECT_EQ(ThreadCountFor(0, 8), 1u);
  EXPECT_EQ(ThreadCountFor(1, 8), 1u);
  EXPECT_EQ(ThreadCountFor(kBatchSize, 8), 1u);
#if !defined(__EMSCRIPTEN__)
  EXPECT_EQ(ThreadCountFor(kBatchSize + 1, 8), 2u);
  EXPECT_EQ(ThreadCountFor(100 * kBatchSize, 8), 8u);
  EXPECT_GE(ThreadCountFor(100 * kBatchSize, 0), 1u);
#endif
}

TEST_F(MaskingTest, SortOrdersPointsAndReturnsThePermutation) {
  // Duplicate values give equal points, which keep their input order.
  std::vector<std::string> values;
  for (int i = 0; i < 1000; ++i) values.push_back(absl::StrCat(i % 700));
  PSI_ASSERT_OK_AND_ASSIGN(const std::vector<uint8_t> masked,
                           MaskAll(*key_, values));
  const std::size_t point_bytes = P384().point_bytes;
  const std::size_t n = values.size();

  std::vector<uint8_t> sorted = masked;
  std::vector<uint32_t> permutation(n);
  ASSERT_THAT(
      SortPoints(P384(), absl::MakeSpan(sorted), absl::MakeSpan(permutation)),
      IsOk());

  std::vector<uint32_t> seen = permutation;
  std::sort(seen.begin(), seen.end());
  for (std::size_t j = 0; j < n; ++j) ASSERT_EQ(seen[j], j);

  for (std::size_t j = 0; j < n; ++j) {
    ASSERT_EQ(
        std::memcmp(sorted.data() + j * point_bytes,
                    masked.data() + permutation[j] * point_bytes, point_bytes),
        0)
        << j;
    if (j > 0) {
      const int order =
          std::memcmp(sorted.data() + (j - 1) * point_bytes,
                      sorted.data() + j * point_bytes, point_bytes);
      ASSERT_LE(order, 0) << j;
      if (order == 0) ASSERT_LT(permutation[j - 1], permutation[j]) << j;
    }
  }
}

TEST_F(MaskingTest, SortArgumentsRefused) {
  std::vector<uint8_t> points(2 * P384().point_bytes + 1);
  std::vector<uint32_t> permutation(2);
  EXPECT_EQ(
      SortPoints(P384(), absl::MakeSpan(points), absl::MakeSpan(permutation))
          .code(),
      absl::StatusCode::kInvalidArgument);
  points.resize(2 * P384().point_bytes);
  std::vector<uint32_t> short_permutation(1);
  EXPECT_EQ(SortPoints(P384(), absl::MakeSpan(points),
                       absl::MakeSpan(short_permutation))
                .code(),
            absl::StatusCode::kInvalidArgument);
}

}  // namespace
}  // namespace private_set_intersection::packed
