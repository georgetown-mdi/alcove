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

// The addon's calls into the packed core: the buffered match against the
// core's own, and every call with a heap allocation failed, under the failing
// allocator (failing_allocator.h), returning a status rather than raising.

#include "private_set_intersection/napi/packed_binding.h"

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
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
using packed::kUnmaskChunkPoints;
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

std::unique_ptr<BufferedMatch> SealedMatch(const Exchange& exchange,
                                           std::size_t max_threads = 0) {
  absl::StatusOr<std::unique_ptr<BufferedMatch>> match =
      BufferedMatch::Create(*exchange.request_key, max_threads);
  EXPECT_TRUE(match.ok()) << match.status();
  EXPECT_TRUE((*match)->AddSetupPiece(exchange.setup).ok());
  EXPECT_TRUE((*match)->SealSetup().ok());
  return *std::move(match);
}

void ExpectSameResult(const BufferedMatch& match, const MatchResult& expected) {
  EXPECT_EQ(match.setup_count(), expected.setup_count);
  EXPECT_EQ(match.response_count(), expected.response_count);
  ASSERT_EQ(match.match_count(), expected.response_indices.size());
  std::vector<uint32_t> response_indices(match.match_count());
  std::vector<uint32_t> setup_indices(match.match_count());
  ASSERT_TRUE(match
                  .CopyMatches(absl::MakeSpan(response_indices),
                               absl::MakeSpan(setup_indices))
                  .ok());
  EXPECT_EQ(response_indices, expected.response_indices);
  EXPECT_EQ(setup_indices, expected.setup_indices);
}

// A response of two chunks and part of a third, fed in pieces that cut
// points: the core sees only whole chunks until Finish, so the progress slot
// moves a chunk at a time.
TEST(BufferedMatchTest, UnmasksTheResponseAChunkAtATime) {
  const std::size_t count = 2 * kUnmaskChunkPoints + 300;
  const Exchange exchange = MakeExchange(1000, count, 500);
  const MatchResult expected = CoreMatch(exchange);
  ASSERT_EQ(expected.response_indices.size(), 500u);
  const std::size_t chunk_bytes = kUnmaskChunkPoints * P384().point_bytes;

  for (const std::size_t piece_bytes :
       {std::size_t{1000 * 49 + 7}, chunk_bytes, 3 * chunk_bytes}) {
    SCOPED_TRACE(piece_bytes);
    std::unique_ptr<BufferedMatch> match = SealedMatch(exchange);
    int32_t progress = 0;
    const absl::Span<const uint8_t> response(exchange.response);
    for (std::size_t at = 0; at < response.size(); at += piece_bytes) {
      ASSERT_TRUE(
          match
              ->MatchResponsePiece(response.subspan(at, piece_bytes), &progress)
              .ok());
      const std::size_t fed = std::min(at + piece_bytes, response.size());
      EXPECT_EQ(static_cast<std::size_t>(progress),
                fed / chunk_bytes * kUnmaskChunkPoints);
    }
    ASSERT_TRUE(match->Finish(&progress).ok());
    EXPECT_EQ(static_cast<std::size_t>(progress), count);
    ExpectSameResult(*match, expected);
  }
}

TEST(BufferedMatchTest, EmptyAndShortResponses) {
  const Exchange exchange = MakeExchange(4, 2, 1);
  for (const bool empty : {true, false}) {
    std::unique_ptr<BufferedMatch> match = SealedMatch(exchange);
    if (!empty) {
      ASSERT_TRUE(match->MatchResponsePiece(exchange.response, nullptr).ok());
    }
    ASSERT_TRUE(match->Finish(nullptr).ok());
    EXPECT_EQ(match->response_count(), empty ? 0u : 2u);
    EXPECT_EQ(match->match_count(), empty ? 0u : 1u);
  }
}

// A point refused inside a buffered piece is reported by Finish, and every
// later call returns the same status.
TEST(BufferedMatchTest, ABufferedRefusalIsReportedByFinish) {
  const Exchange exchange = MakeExchange(4, 4, 2);
  std::vector<uint8_t> response = exchange.response;
  response[2 * P384().point_bytes] = 0x04;
  std::unique_ptr<BufferedMatch> match = SealedMatch(exchange);
  ASSERT_TRUE(match->MatchResponsePiece(response, nullptr).ok());
  const absl::Status refused = match->Finish(nullptr);
  EXPECT_EQ(refused.code(), absl::StatusCode::kInvalidArgument) << refused;
  EXPECT_NE(refused.message().find("response element 2"),
            absl::string_view::npos)
      << refused;
  EXPECT_EQ(match->MatchResponsePiece(exchange.response, nullptr), refused);
  EXPECT_EQ(match->Finish(nullptr), refused);
  std::vector<uint32_t> none;
  EXPECT_EQ(
      match->CopyMatches(absl::MakeSpan(none), absl::MakeSpan(none)).code(),
      absl::StatusCode::kFailedPrecondition);
}

TEST(BufferedMatchTest, AResponseEndingInsideAPointIsRefusedByFinish) {
  const Exchange exchange = MakeExchange(4, 4, 2);
  std::unique_ptr<BufferedMatch> match = SealedMatch(exchange);
  ASSERT_TRUE(match
                  ->MatchResponsePiece(
                      absl::MakeConstSpan(exchange.response).first(60), nullptr)
                  .ok());
  EXPECT_EQ(match->Finish(nullptr).code(), absl::StatusCode::kInvalidArgument);
}

TEST(BufferedMatchTest, ResponseBeforeSealIsRefusedWithoutBuffering) {
  const Exchange exchange = MakeExchange(4, 4, 2);
  absl::StatusOr<std::unique_ptr<BufferedMatch>> match =
      BufferedMatch::Create(*exchange.request_key, 0);
  ASSERT_TRUE(match.ok());
  EXPECT_EQ((*match)->MatchResponsePiece(exchange.response, nullptr).code(),
            absl::StatusCode::kFailedPrecondition);
}

TEST(BufferedMatchTest, CopyMatchesTakesArraysOfTheMatchCount) {
  const Exchange exchange = MakeExchange(10, 10, 5);
  std::unique_ptr<BufferedMatch> match = SealedMatch(exchange);
  ASSERT_TRUE(match->MatchResponsePiece(exchange.response, nullptr).ok());
  ASSERT_TRUE(match->Finish(nullptr).ok());
  ASSERT_EQ(match->match_count(), 5u);
  std::vector<uint32_t> four(4);
  std::vector<uint32_t> five(5);
  EXPECT_EQ(
      match->CopyMatches(absl::MakeSpan(four), absl::MakeSpan(five)).code(),
      absl::StatusCode::kInvalidArgument);
  EXPECT_EQ(
      match->CopyMatches(absl::MakeSpan(five), absl::MakeSpan(four)).code(),
      absl::StatusCode::kInvalidArgument);
  ExpectSameResult(*match, CoreMatch(exchange));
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

TEST_F(PackedBindingAllocationTest, Match) {
  const Exchange exchange = MakeExchange(300, kBatchSize + 1, 150);
  const MatchResult expected = CoreMatch(exchange);
  std::unique_ptr<BufferedMatch> match;
  SweepAllocations(
      [&] {
        match.reset();
        absl::StatusOr<std::unique_ptr<BufferedMatch>> created =
            BufferedMatch::Create(*exchange.request_key, 2);
        if (!created.ok()) return created.status();
        match = *std::move(created);
        absl::Status status = match->AddSetupPiece(exchange.setup);
        if (status.ok()) status = match->SealSetup();
        if (status.ok()) {
          status = match->MatchResponsePiece(exchange.response, nullptr);
        }
        if (status.ok()) status = match->Finish(nullptr);
        if (!status.ok()) {
          EXPECT_EQ(match->Finish(nullptr), status);
        }
        return status;
      },
      [&] { ExpectSameResult(*match, expected); });
}

}  // namespace
}  // namespace private_set_intersection::napi
