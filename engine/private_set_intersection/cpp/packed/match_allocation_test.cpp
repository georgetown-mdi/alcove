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

// The streamed match when a heap allocation fails inside each public method,
// under the failing allocator (failing_allocator.h).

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
#include "gmock/gmock.h"
#include "gtest/gtest.h"
#include "private_set_intersection/cpp/packed/failing_allocator.h"
#include "private_set_intersection/cpp/packed/key.h"
#include "private_set_intersection/cpp/packed/masking.h"
#include "private_set_intersection/cpp/packed/match.h"
#include "private_set_intersection/cpp/packed/test_util.h"
#include "private_set_intersection/cpp/util/status_matchers.h"

namespace private_set_intersection::packed {
namespace {

using test_util::AllocationFailed;
using test_util::AllocationsSeen;
using test_util::Arm;
using test_util::Disarm;
using test_util::Fault;
using test_util::MaskAll;
using test_util::P384;
using test_util::ReMaskAll;

// Enough response points to cross the first growth of the two result arrays.
constexpr std::size_t kPoints = 20;

class MatchAllocationTest : public ::testing::Test {
 protected:
  void SetUp() override {
    absl::StatusOr<MaskingKey> setup_key = MaskingKey::Generate(P384());
    absl::StatusOr<MaskingKey> request_key = MaskingKey::Generate(P384());
    ASSERT_TRUE(setup_key.ok() && request_key.ok());
    request_key_ = std::make_unique<MaskingKey>(*std::move(request_key));
    std::vector<std::string> values;
    for (std::size_t i = 0; i < kPoints; ++i) {
      values.push_back(absl::StrCat("value-", i));
    }
    absl::StatusOr<std::vector<uint8_t>> setup = MaskAll(*setup_key, values);
    ASSERT_TRUE(setup.ok()) << setup.status();
    setup_ = *std::move(setup);
    std::vector<uint32_t> permutation(kPoints);
    ASSERT_THAT(
        SortPoints(P384(), absl::MakeSpan(setup_), absl::MakeSpan(permutation)),
        IsOk());
    absl::StatusOr<std::vector<uint8_t>> request =
        MaskAll(*request_key_, values);
    ASSERT_TRUE(request.ok()) << request.status();
    absl::StatusOr<std::vector<uint8_t>> response =
        ReMaskAll(*setup_key, *request);
    ASSERT_TRUE(response.ok()) << response.status();
    response_ = *std::move(response);
  }

  // A match cut after `stage` steps of: set up, seal. On one thread it
  // unmasks each piece's whole points as the piece arrives; on two it holds
  // them, here until Finish (match.h).
  std::unique_ptr<StreamedMatch> MatchAfter(int stage,
                                            std::size_t max_threads = 1) {
    absl::StatusOr<std::unique_ptr<StreamedMatch>> match =
        StreamedMatch::Create(*request_key_, max_threads);
    EXPECT_TRUE(match.ok()) << match.status();
    if (stage >= 1) EXPECT_THAT((*match)->AddSetupPiece(setup_), IsOk());
    if (stage >= 2) EXPECT_THAT((*match)->SealSetup(), IsOk());
    return *std::move(match);
  }

  // Runs `call` once for each allocation it makes, failing that allocation
  // alone and then that one and every later one: no exception leaves it, and
  // it returns RESOURCE_EXHAUSTED. Then `after` checks the instance. Returns
  // how many runs failed an allocation.
  int SweepAllocations(
      const std::function<std::unique_ptr<StreamedMatch>()>& make,
      const std::function<absl::Status(StreamedMatch&)>& call,
      const std::function<void(StreamedMatch&, const absl::Status&)>& after) {
    int failed = 0;
    for (const bool every_later : {false, true}) {
      bool finished = false;
      for (long at = 1; at < 1000 && !finished; ++at) {
        std::unique_ptr<StreamedMatch> match = make();
        absl::Status status;
        bool threw = false;
        Arm(at, every_later);
        try {
          status = call(*match);
        } catch (...) {
          threw = true;
        }
        Disarm();
        EXPECT_FALSE(threw) << "an exception left the call at allocation " << at
                            << ", every later failing: " << every_later;
        if (!AllocationFailed()) {
          finished = true;
          continue;
        }
        ++failed;
        EXPECT_EQ(status.code(), absl::StatusCode::kResourceExhausted)
            << "allocation " << at << ", every later failing: " << every_later
            << ": " << status;
        if (!threw) after(*match, status);
      }
      EXPECT_TRUE(finished) << "the call kept allocating";
    }
    return failed;
  }

  // Every later call returns `status`, and Finish returns no pairs.
  void ExpectFailed(StreamedMatch& match, const absl::Status& status) {
    EXPECT_EQ(match.AddSetupPiece(setup_), status);
    EXPECT_EQ(match.SealSetup(), status);
    EXPECT_EQ(match.MatchResponsePiece(response_), status);
    absl::StatusOr<MatchResult> result = match.Finish();
    EXPECT_EQ(result.status(), status);
  }

  std::unique_ptr<MaskingKey> request_key_;
  std::vector<uint8_t> setup_;
  std::vector<uint8_t> response_;
};

TEST_F(MatchAllocationTest, CreateReturnsResourceExhausted) {
  int failed = 0;
  for (const bool every_later : {false, true}) {
    bool finished = false;
    for (long at = 1; at < 1000 && !finished; ++at) {
      absl::StatusOr<std::unique_ptr<StreamedMatch>> match;
      bool threw = false;
      Arm(at, every_later);
      try {
        match = StreamedMatch::Create(*request_key_, 1);
      } catch (...) {
        threw = true;
      }
      Disarm();
      EXPECT_FALSE(threw) << "an exception left Create at allocation " << at
                          << ", every later failing: " << every_later;
      if (!AllocationFailed()) {
        finished = true;
        continue;
      }
      ++failed;
      EXPECT_EQ(match.status().code(), absl::StatusCode::kResourceExhausted)
          << "allocation " << at << ", every later failing: " << every_later
          << ": " << match.status();
    }
    EXPECT_TRUE(finished) << "Create kept allocating";
  }
  EXPECT_GT(failed, 0);
}

// The handler relies on a status with a code and no message needing no heap.
TEST_F(MatchAllocationTest, ACodeOnlyStatusAllocatesNothing) {
  const std::string no_message;
  Arm(1, true);
  absl::Status made(absl::StatusCode::kResourceExhausted, no_message);
  absl::Status copied = made;
  absl::Status assigned;
  assigned = copied;
  absl::StatusOr<MatchResult> converted = assigned;
  Disarm();
  EXPECT_FALSE(AllocationFailed());
  EXPECT_EQ(converted.status().code(), absl::StatusCode::kResourceExhausted);
}

TEST_F(MatchAllocationTest, AddSetupPieceFailsTheInstance) {
  EXPECT_GT(
      SweepAllocations(
          [&] { return MatchAfter(0); },
          [&](StreamedMatch& match) { return match.AddSetupPiece(setup_); },
          [&](StreamedMatch& match, const absl::Status& status) {
            ExpectFailed(match, status);
          }),
      0);
}

// On two threads SealSetup also sizes the buffer of held response points.
TEST_F(MatchAllocationTest, SealSetupFailsTheInstance) {
  for (const std::size_t threads : {1, 2}) {
    SCOPED_TRACE(threads);
    EXPECT_GT(SweepAllocations(
                  [&] { return MatchAfter(1, threads); },
                  [&](StreamedMatch& match) { return match.SealSetup(); },
                  [&](StreamedMatch& match, const absl::Status& status) {
                    ExpectFailed(match, status);
                  }),
              0);
  }
}

TEST_F(MatchAllocationTest, MatchResponsePieceFailsTheInstance) {
  EXPECT_GT(
      SweepAllocations([&] { return MatchAfter(2); },
                       [&](StreamedMatch& match) {
                         return match.MatchResponsePiece(response_);
                       },
                       [&](StreamedMatch& match, const absl::Status& status) {
                         ExpectFailed(match, status);
                       }),
      0);
}

// On one thread the response is unmasked before Finish, which then allocates
// nothing, so the sweep may fail no allocation and holds only that Finish
// returns the whole result. On two Finish unmasks the held points.
TEST_F(MatchAllocationTest, FinishFailsTheInstanceAndReturnsNoPairs) {
  for (const std::size_t threads : {1, 2}) {
    SCOPED_TRACE(threads);
    const auto matched = [&] {
      std::unique_ptr<StreamedMatch> match = MatchAfter(2, threads);
      EXPECT_THAT(match->MatchResponsePiece(response_), IsOk());
      return match;
    };
    const int failed = SweepAllocations(
        matched,
        [&](StreamedMatch& match) {
          absl::StatusOr<MatchResult> result = match.Finish();
          if (result.ok()) {
            EXPECT_EQ(result->response_indices.size(), kPoints);
            EXPECT_EQ(result->setup_indices.size(), kPoints);
          }
          return result.status();
        },
        [&](StreamedMatch& match, const absl::Status& status) {
          ExpectFailed(match, status);
        });
    if (threads > 1) EXPECT_GT(failed, 0);
    PSI_ASSERT_OK_AND_ASSIGN(MatchResult result, matched()->Finish());
    EXPECT_EQ(result.response_indices.size(), kPoints);
    EXPECT_EQ(result.setup_indices.size(), kPoints);
  }
}

// An allocation fails while the pair is written, the same piece is fed again,
// and Finish must not return a result.
TEST_F(MatchAllocationTest, ResultArraysNeverDifferInLength) {
  int failed = 0;
  for (const bool every_later : {false, true}) {
    bool finished = false;
    for (long at = 1; at < 1000 && !finished; ++at) {
      std::unique_ptr<StreamedMatch> match = MatchAfter(2);
      absl::Status first;
      Arm(at, every_later);
      try {
        first = match->MatchResponsePiece(response_);
      } catch (...) {
        Disarm();
        FAIL() << "an exception left MatchResponsePiece at allocation " << at
               << ", every later failing: " << every_later;
      }
      Disarm();
      if (!AllocationFailed()) {
        finished = true;
        continue;
      }
      ++failed;
      ASSERT_FALSE(first.ok());
      EXPECT_EQ(match->MatchResponsePiece(response_), first);
      absl::StatusOr<MatchResult> result = match->Finish();
      EXPECT_EQ(result.status(), first);
    }
    EXPECT_TRUE(finished) << "MatchResponsePiece kept allocating";
  }
  EXPECT_GT(failed, 0);
}

// An exception that is no allocation failure fails the instance with
// INTERNAL, and no pairs are returned.
TEST_F(MatchAllocationTest, ANonAllocationExceptionFailsTheInstance) {
  const auto call_throwing_at = [&](StreamedMatch& match, long at,
                                    const std::function<absl::Status()>& call) {
    absl::Status status;
    bool threw = false;
    Arm(at, false, Fault::kOtherException);
    try {
      status = call();
    } catch (...) {
      threw = true;
    }
    Disarm();
    EXPECT_TRUE(AllocationFailed())
        << "allocation " << at << " was not reached";
    EXPECT_FALSE(threw) << "an exception left the call";
    EXPECT_EQ(status.code(), absl::StatusCode::kInternal) << status;
    ExpectFailed(match, status);
  };

  std::unique_ptr<StreamedMatch> in_setup = MatchAfter(0);
  call_throwing_at(*in_setup, 1,
                   [&] { return in_setup->AddSetupPiece(setup_); });

  std::unique_ptr<StreamedMatch> counted = MatchAfter(2);
  Arm(1000000, false, Fault::kOtherException);
  const absl::Status counted_status = counted->MatchResponsePiece(response_);
  Disarm();
  const long total = AllocationsSeen();
  ASSERT_THAT(counted_status, IsOk());
  ASSERT_GT(total, 0);
  std::unique_ptr<StreamedMatch> in_result = MatchAfter(2);
  call_throwing_at(*in_result, total,
                   [&] { return in_result->MatchResponsePiece(response_); });
}

}  // namespace
}  // namespace private_set_intersection::packed
