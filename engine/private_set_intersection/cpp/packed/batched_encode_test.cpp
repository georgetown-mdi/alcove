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

// The batched encode against the one-at-a-time encode, byte for byte: the
// patched EC_POINT_point2oct_batch against EC_POINT_point2oct, and the core's
// mask and re-mask over random batches against test_util::OneAtATime. The RFC
// and vectors-file inputs make the same comparison in vectors_test.cpp. The
// steps for a BoringSSL upgrade are in engine/DEPENDENCY_PINS.md, Moving the
// patched BoringSSL.

#include <cstddef>
#include <cstdint>
#include <memory>
#include <random>
#include <string>
#include <utility>
#include <vector>

#include "absl/status/status.h"
#include "absl/types/span.h"
#include "gmock/gmock.h"
#include "gtest/gtest.h"
#include "openssl/bn.h"
#include "openssl/ec.h"
#include "openssl/err.h"
#include "private_set_intersection/cpp/packed/key.h"
#include "private_set_intersection/cpp/packed/masking.h"
#include "private_set_intersection/cpp/packed/suite.h"
#include "private_set_intersection/cpp/packed/test_util.h"
#include "private_set_intersection/cpp/util/status_matchers.h"

namespace private_set_intersection::packed {
namespace {

using test_util::MaskAll;
using test_util::MaskOneAtATime;
using test_util::P384;
using test_util::ReMaskAll;
using test_util::ReMaskOneAtATime;
using ::testing::HasSubstr;

// Batch counts around the batch size, so a call ends in a full batch, a short
// final batch, or a batch of one.
const std::size_t kCounts[] = {
    1, 2, kBatchSize - 1, kBatchSize, kBatchSize + 1, 2 * kBatchSize + 37};

// `count` random points of `group`, each a random multiple of the generator.
std::vector<bssl::UniquePtr<EC_POINT>> RandomPoints(const EC_GROUP* group,
                                                    std::size_t count) {
  bssl::UniquePtr<BN_CTX> ctx(BN_CTX_new());
  bssl::UniquePtr<BIGNUM> scalar(BN_new());
  std::vector<bssl::UniquePtr<EC_POINT>> points;
  for (std::size_t i = 0; i < count; ++i) {
    points.emplace_back(EC_POINT_new(group));
    EXPECT_TRUE(BN_rand_range_ex(scalar.get(), 1, EC_GROUP_get0_order(group)));
    EXPECT_TRUE(EC_POINT_mul(group, points.back().get(), scalar.get(), nullptr,
                             nullptr, ctx.get()));
  }
  return points;
}

std::vector<const EC_POINT*> Views(
    const std::vector<bssl::UniquePtr<EC_POINT>>& points) {
  std::vector<const EC_POINT*> views;
  for (const auto& point : points) views.push_back(point.get());
  return views;
}

std::vector<std::string> RandomValues(std::mt19937& random, std::size_t count) {
  std::uniform_int_distribution<int> length(0, 40);
  std::uniform_int_distribution<int> byte(0, 255);
  std::vector<std::string> values(count);
  for (std::string& value : values) {
    value.resize(length(random));
    for (char& c : value) c = static_cast<char>(byte(random));
  }
  return values;
}

TEST(Point2octBatch, MatchesOnePointAtATime) {
  const EC_GROUP* group = P384().group();
  for (const point_conversion_form_t form :
       {POINT_CONVERSION_COMPRESSED, POINT_CONVERSION_UNCOMPRESSED}) {
    const std::size_t width = EC_POINT_point2oct(
        group, EC_GROUP_get0_generator(group), form, nullptr, 0, nullptr);
    for (const std::size_t count : kCounts) {
      SCOPED_TRACE(count);
      const auto points = RandomPoints(group, count);
      std::vector<uint8_t> expected(count * width);
      for (std::size_t i = 0; i < count; ++i) {
        ASSERT_EQ(
            EC_POINT_point2oct(group, points[i].get(), form,
                               expected.data() + i * width, width, nullptr),
            width);
      }
      std::vector<uint8_t> batched(count * width);
      ASSERT_TRUE(EC_POINT_point2oct_batch(group, Views(points).data(), count,
                                           form, batched.data(),
                                           batched.size()));
      EXPECT_EQ(batched, expected);
    }
  }
}

TEST(Point2octBatch, EmptyBatchSucceeds) {
  EXPECT_TRUE(EC_POINT_point2oct_batch(
      P384().group(), nullptr, 0, POINT_CONVERSION_COMPRESSED, nullptr, 0));
}

TEST(Point2octBatch, PointAtInfinityRefused) {
  const EC_GROUP* group = P384().group();
  for (const std::size_t count :
       {std::size_t{2}, std::size_t{3}, kBatchSize, kBatchSize + 1}) {
    for (const std::size_t position : {std::size_t{0}, count / 2, count - 1}) {
      SCOPED_TRACE(testing::Message()
                   << "count " << count << " position " << position);
      auto points = RandomPoints(group, count);
      ASSERT_TRUE(EC_POINT_set_to_infinity(group, points[position].get()));
      std::vector<uint8_t> out(count * P384().point_bytes);
      ERR_clear_error();
      EXPECT_FALSE(EC_POINT_point2oct_batch(group, Views(points).data(), count,
                                            POINT_CONVERSION_COMPRESSED,
                                            out.data(), out.size()));
      EXPECT_EQ(ERR_GET_REASON(ERR_peek_last_error()), EC_R_POINT_AT_INFINITY);
    }
  }
  ERR_clear_error();
}

TEST(Point2octBatch, OutputOfTheWrongLengthRefused) {
  const EC_GROUP* group = P384().group();
  const auto points = RandomPoints(group, 2);
  std::vector<uint8_t> out(2 * P384().point_bytes + 1);
  for (const std::size_t length : {out.size(), out.size() - 2}) {
    EXPECT_FALSE(EC_POINT_point2oct_batch(group, Views(points).data(), 2,
                                          POINT_CONVERSION_COMPRESSED,
                                          out.data(), length));
  }
  ERR_clear_error();
}

TEST(Point2octBatch, PointOfAnotherGroupRefused) {
  bssl::UniquePtr<EC_POINT> p256(
      EC_POINT_dup(EC_GROUP_get0_generator(EC_group_p256()), EC_group_p256()));
  auto points = RandomPoints(P384().group(), 1);
  points.push_back(std::move(p256));
  std::vector<uint8_t> out(2 * P384().point_bytes);
  EXPECT_FALSE(EC_POINT_point2oct_batch(P384().group(), Views(points).data(), 2,
                                        POINT_CONVERSION_COMPRESSED, out.data(),
                                        out.size()));
  ERR_clear_error();
}

// The core's batches, on one thread and on several, so slices also end in
// short batches, against each element multiplied and encoded alone.
TEST(BatchedCore, MaskAndReMaskMatchOneAtATime) {
  std::mt19937 random(20261214);
  PSI_ASSERT_OK_AND_ASSIGN(MaskingKey key, MaskingKey::Generate(P384()));
  PSI_ASSERT_OK_AND_ASSIGN(MaskingKey re_key, MaskingKey::Generate(P384()));
  for (const std::size_t count : kCounts) {
    const std::vector<std::string> values = RandomValues(random, count);
    const std::vector<uint8_t> expected = MaskOneAtATime(key, values);
    const std::vector<uint8_t> expected_re = ReMaskOneAtATime(re_key, expected);
    for (const std::size_t threads : {1, 3}) {
      SCOPED_TRACE(testing::Message()
                   << count << " values, " << threads << " threads at most");
      MaskingOptions options;
      options.max_threads = threads;
      PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> masked,
                               MaskAll(key, values, options));
      EXPECT_EQ(masked, expected);
      PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> re_masked,
                               ReMaskAll(re_key, masked, options));
      EXPECT_EQ(re_masked, expected_re);
    }
  }
}

// A key whose scalar is zero sends every product to the point at infinity,
// which the library refuses to encode. MaskingKey has no way to make one, so
// the test zeroes the scalar the public accessor returns.
TEST(BatchedCore, BatchOfInfinityRefusedWritingNothing) {
  constexpr std::size_t kCount = 3 * kBatchSize + 13;
  const std::size_t width = P384().point_bytes;
  std::vector<std::string> many(kCount);
  for (std::size_t i = 0; i < kCount; ++i)
    many[i] = "value " + std::to_string(i);
  PSI_ASSERT_OK_AND_ASSIGN(MaskingKey other, MaskingKey::Generate(P384()));
  PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> points, MaskAll(other, many));
  PSI_ASSERT_OK_AND_ASSIGN(MaskingKey key, MaskingKey::Generate(P384()));
  BN_zero(const_cast<BIGNUM*>(key.scalar()));
  const test_util::PackedValues packed = test_util::Pack(many);

  for (const std::size_t threads : {1, 3}) {
    SCOPED_TRACE(testing::Message() << threads << " threads at most");
    MaskingOptions options;
    options.max_threads = threads;
    int32_t progress = -7;
    options.progress = &progress;

    std::vector<uint8_t> out(kCount * width, 0xAA);
    absl::Status status = MaskValues(key, packed.bytes, packed.offsets,
                                     absl::MakeSpan(out), options);
    EXPECT_EQ(status.code(), absl::StatusCode::kInternal);
    EXPECT_THAT(status.message(),
                HasSubstr("could not encode a batch of points"));
    EXPECT_EQ(out, std::vector<uint8_t>(out.size(), 0xAA));
    EXPECT_EQ(progress, 0);

    progress = -7;
    out.assign(kCount * width, 0xAA);
    status = ReMaskPoints(key, points, absl::MakeSpan(out), options);
    EXPECT_EQ(status.code(), absl::StatusCode::kInternal);
    EXPECT_THAT(status.message(),
                HasSubstr("could not encode a batch of points"));
    EXPECT_EQ(out, std::vector<uint8_t>(out.size(), 0xAA));
    EXPECT_EQ(progress, 0);
  }
  ERR_clear_error();
}

}  // namespace
}  // namespace private_set_intersection::packed
