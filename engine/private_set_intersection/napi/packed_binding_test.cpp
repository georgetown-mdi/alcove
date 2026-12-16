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

// The addon's calls into the packed core: CopyMatches, the shared-memory
// refusal, and every call with a heap allocation failed, under the failing
// allocator (failing_allocator.h), returning a status rather than raising.

#include "private_set_intersection/napi/packed_binding.h"

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "absl/status/status.h"
#include "absl/status/statusor.h"
#include "absl/strings/str_cat.h"
#include "absl/types/span.h"
#include "gtest/gtest.h"
#include "private_set_intersection/cpp/packed/failing_allocator.h"
#include "private_set_intersection/cpp/packed/key.h"
#include "private_set_intersection/cpp/packed/masking.h"
#include "private_set_intersection/cpp/packed/match.h"
#include "private_set_intersection/cpp/packed/suite.h"

namespace private_set_intersection::napi {
namespace {

using packed::kBatchSize;
using packed::MaskingKey;
using packed::MaskingOptions;
using packed::MatchResult;
using packed::StreamedMatch;
using packed::Suite;
using packed::test_util::AllocationFailed;
using packed::test_util::Arm;
using packed::test_util::Disarm;
using packed::test_util::Fault;

const Suite& P384() {
  absl::StatusOr<const Suite*> suite = SuiteById(0);
  EXPECT_TRUE(suite.ok()) << suite.status();
  return **suite;
}

std::unique_ptr<MaskingKey> NewKey() {
  absl::StatusOr<std::unique_ptr<MaskingKey>> key = GenerateKey(P384());
  EXPECT_TRUE(key.ok()) << key.status();
  return *std::move(key);
}

struct Values {
  std::vector<uint8_t> bytes;
  std::vector<uint32_t> offsets{0};
};

Values Numbered(std::size_t first, std::size_t count) {
  Values values;
  for (std::size_t i = first; i < first + count; ++i) {
    const std::string value = absl::StrCat("value-", i);
    values.bytes.insert(values.bytes.end(), value.begin(), value.end());
    values.offsets.push_back(static_cast<uint32_t>(values.bytes.size()));
  }
  return values;
}

std::vector<uint8_t> Mask(const MaskingKey& key, const Values& values) {
  std::vector<uint8_t> out((values.offsets.size() - 1) * P384().point_bytes);
  EXPECT_TRUE(napi::MaskValues(key, values.bytes, values.offsets,
                               absl::MakeSpan(out), {})
                  .ok());
  return out;
}

std::vector<uint8_t> ReMask(const MaskingKey& key,
                            const std::vector<uint8_t>& points) {
  std::vector<uint8_t> out(points.size());
  EXPECT_TRUE(napi::ReMaskPoints(key, points, absl::MakeSpan(out), {}).ok());
  return out;
}

// The partner's sorted setup of `setup_count` values and its re-mask of a
// request of `request_count` values, the first `matched` of them in the
// setup.
struct Exchange {
  std::unique_ptr<MaskingKey> request_key;
  std::vector<uint8_t> setup;
  std::vector<uint8_t> response;
};

Exchange MakeExchange(std::size_t setup_count, std::size_t request_count,
                      std::size_t matched) {
  Exchange exchange;
  std::unique_ptr<MaskingKey> setup_key = NewKey();
  exchange.request_key = NewKey();
  exchange.setup = Mask(*setup_key, Numbered(0, setup_count));
  std::vector<uint32_t> permutation(setup_count);
  EXPECT_TRUE(napi::SortPoints(P384(), absl::MakeSpan(exchange.setup),
                               absl::MakeSpan(permutation))
                  .ok());
  exchange.response =
      ReMask(*setup_key, Mask(*exchange.request_key,
                              Numbered(setup_count - matched, request_count)));
  return exchange;
}

MatchResult CoreMatch(const Exchange& exchange) {
  absl::StatusOr<std::unique_ptr<StreamedMatch>> match =
      StreamedMatch::Create(*exchange.request_key, 1);
  EXPECT_TRUE(match.ok()) << match.status();
  EXPECT_TRUE((*match)->AddSetupPiece(exchange.setup).ok());
  EXPECT_TRUE((*match)->SealSetup().ok());
  EXPECT_TRUE((*match)->MatchResponsePiece(exchange.response).ok());
  absl::StatusOr<MatchResult> result = (*match)->Finish();
  EXPECT_TRUE(result.ok()) << result.status();
  return *std::move(result);
}

// `result` has `expected`'s counts, and CopyMatches copies out its pairs.
void ExpectCopiedPairs(const MatchResult& result, const MatchResult& expected) {
  EXPECT_EQ(result.setup_count, expected.setup_count);
  EXPECT_EQ(result.response_count, expected.response_count);
  const std::size_t count = result.response_indices.size();
  ASSERT_EQ(count, expected.response_indices.size());
  std::vector<uint32_t> response_indices(count);
  std::vector<uint32_t> setup_indices(count);
  ASSERT_TRUE(CopyMatches(result, absl::MakeSpan(response_indices),
                          absl::MakeSpan(setup_indices))
                  .ok());
  EXPECT_EQ(response_indices, expected.response_indices);
  EXPECT_EQ(setup_indices, expected.setup_indices);
}

TEST(CopyMatchesTest, TakesArraysOfTheMatchCount) {
  const Exchange exchange = MakeExchange(10, 10, 5);
  const MatchResult result = CoreMatch(exchange);
  ASSERT_EQ(result.response_indices.size(), 5u);
  std::vector<uint32_t> four(4);
  std::vector<uint32_t> five(5);
  EXPECT_EQ(
      CopyMatches(result, absl::MakeSpan(four), absl::MakeSpan(five)).code(),
      absl::StatusCode::kInvalidArgument);
  EXPECT_EQ(
      CopyMatches(result, absl::MakeSpan(five), absl::MakeSpan(four)).code(),
      absl::StatusCode::kInvalidArgument);
  ExpectCopiedPairs(result, result);

  const MatchResult none;
  std::vector<uint32_t> empty;
  EXPECT_TRUE(
      CopyMatches(none, absl::MakeSpan(empty), absl::MakeSpan(empty)).ok());
}

TEST(RefuseSharedMemoryTest, NamesTheFirstOverlappingPair) {
  std::vector<uint32_t> words(8);
  const absl::Span<uint32_t> all = absl::MakeSpan(words);
  const auto bytes = absl::MakeSpan(reinterpret_cast<uint8_t*>(words.data()),
                                    words.size() * sizeof(uint32_t));
  EXPECT_TRUE(RefuseSharedMemory({RangeOf(all.subspan(0, 4), "a"),
                                  RangeOf(all.subspan(4), "b")})
                  .ok());
  EXPECT_TRUE(
      RefuseSharedMemory({RangeOf(all.subspan(0, 0), "a"),
                          RangeOf(all.subspan(0, 0), "b"), SlotRange(nullptr)})
          .ok());
  const absl::Status shared = RefuseSharedMemory(
      {RangeOf(all.subspan(0, 2), "a"), RangeOf(bytes.subspan(16), "b"),
       RangeOf(bytes.subspan(7, 2), "c"),
       SlotRange(reinterpret_cast<int32_t*>(words.data() + 5))});
  EXPECT_EQ(shared.code(), absl::StatusCode::kInvalidArgument);
  EXPECT_EQ(shared.message(), "a and c must not share memory");
  EXPECT_EQ(RefuseSharedMemory(
                {RangeOf(bytes.subspan(16), "b"),
                 SlotRange(reinterpret_cast<int32_t*>(words.data() + 5))})
                .message(),
            "b and the progress slot must not share memory");
}

TEST(SuiteByIdTest, RefusesAnIdWithNoSuite) {
  EXPECT_EQ(P384().point_bytes, 49u);
  EXPECT_EQ(SuiteById(1).status().code(), absl::StatusCode::kInvalidArgument);
}

// Runs `call` once for each allocation it makes, failing that allocation
// alone and then that one and every later one, with each kind of fault. No
// exception leaves it; a run that failed an allocation returns OK, when the
// call recovered and `check` holds, or RESOURCE_EXHAUSTED or INTERNAL.
void SweepAllocations(
    const std::function<absl::Status()>& call,
    const std::function<void()>& check = [] {}) {
  for (const Fault fault : {Fault::kRefuse, Fault::kOtherException}) {
    for (const bool every_later : {false, true}) {
      bool finished = false;
      int failed = 0;
      for (long at = 1; at < 2000 && !finished; ++at) {
        absl::Status status;
        bool threw = false;
        Arm(at, every_later, fault);
        try {
          status = call();
        } catch (...) {
          threw = true;
        }
        Disarm();
        const std::string where = absl::StrCat(
            "allocation ", at, ", every later failing: ", every_later,
            ", other exception: ", fault == Fault::kOtherException);
        EXPECT_FALSE(threw) << where;
        if (!AllocationFailed()) {
          finished = true;
          EXPECT_TRUE(status.ok()) << status;
          check();
          continue;
        }
        ++failed;
        if (status.ok()) {
          check();
        } else {
          EXPECT_TRUE(status.code() == absl::StatusCode::kResourceExhausted ||
                      status.code() == absl::StatusCode::kInternal)
              << where << ": " << status;
        }
      }
      EXPECT_TRUE(finished) << "the call kept allocating";
      EXPECT_GT(failed, 0);
    }
  }
}

class PackedBindingAllocationTest : public ::testing::Test {
 protected:
  void SetUp() override {
    key_ = NewKey();
    values_ = Numbered(0, kValues);
    points_ = Mask(*key_, values_);
    remasked_ = ReMask(*key_, points_);
    sorted_ = points_;
    permutation_.resize(kValues);
    ASSERT_TRUE(napi::SortPoints(P384(), absl::MakeSpan(sorted_),
                                 absl::MakeSpan(permutation_))
                    .ok());
  }

  static MaskingOptions TwoThreads() {
    MaskingOptions options;
    options.max_threads = 2;
    return options;
  }

  // Two batches, so mask, re-mask and unmask run on two threads.
  static constexpr std::size_t kValues = kBatchSize + 1;
  std::unique_ptr<MaskingKey> key_;
  Values values_;
  std::vector<uint8_t> points_;
  std::vector<uint8_t> remasked_;
  std::vector<uint8_t> sorted_;
  std::vector<uint32_t> permutation_;
};

TEST_F(PackedBindingAllocationTest, Keys) {
  std::vector<uint8_t> bytes(P384().key_bytes);
  ASSERT_TRUE(ExportKey(*key_, absl::MakeSpan(bytes)).ok());
  SweepAllocations([&] { return GenerateKey(P384()).status(); });
  SweepAllocations([&] { return KeyFromBytes(P384(), bytes).status(); });
}

TEST_F(PackedBindingAllocationTest, MaskValues) {
  std::vector<uint8_t> out(points_.size());
  SweepAllocations(
      [&] {
        std::fill(out.begin(), out.end(), 0);
        return napi::MaskValues(*key_, values_.bytes, values_.offsets,
                                absl::MakeSpan(out), TwoThreads());
      },
      [&] { EXPECT_EQ(out, points_); });
}

TEST_F(PackedBindingAllocationTest, ReMaskPoints) {
  std::vector<uint8_t> out(points_.size());
  SweepAllocations(
      [&] {
        std::fill(out.begin(), out.end(), 0);
        return napi::ReMaskPoints(*key_, points_, absl::MakeSpan(out),
                                  TwoThreads());
      },
      [&] { EXPECT_EQ(out, remasked_); });
}

TEST_F(PackedBindingAllocationTest, SortPoints) {
  std::vector<uint8_t> points(points_.size());
  std::vector<uint32_t> permutation(kValues);
  SweepAllocations(
      [&] {
        std::copy(points_.begin(), points_.end(), points.begin());
        return napi::SortPoints(P384(), absl::MakeSpan(points),
                                absl::MakeSpan(permutation));
      },
      [&] {
        EXPECT_EQ(points, sorted_);
        EXPECT_EQ(permutation, permutation_);
      });
}

// On two threads the match holds the response until Finish, which unmasks it
// on both.
TEST_F(PackedBindingAllocationTest, Match) {
  const Exchange exchange = MakeExchange(300, kBatchSize + 1, 150);
  const MatchResult expected = CoreMatch(exchange);
  std::optional<MatchResult> result;
  SweepAllocations(
      [&] {
        result.reset();
        absl::StatusOr<std::unique_ptr<StreamedMatch>> match =
            StreamedMatch::Create(*exchange.request_key, 2);
        if (!match.ok()) return match.status();
        absl::Status status = (*match)->AddSetupPiece(exchange.setup);
        if (status.ok()) status = (*match)->SealSetup();
        if (status.ok())
          status = (*match)->MatchResponsePiece(exchange.response);
        absl::StatusOr<MatchResult> finished = (*match)->Finish();
        if (status.ok()) status = finished.status();
        if (!status.ok()) {
          EXPECT_EQ((*match)->Finish().status(), status);
          return status;
        }
        result.emplace(*std::move(finished));
        return absl::OkStatus();
      },
      [&] { ExpectCopiedPairs(*result, expected); });
}

}  // namespace
}  // namespace private_set_intersection::napi
