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

// Mask and re-mask on more than one thread when a heap allocation fails,
// under the failing allocator (failing_allocator.h). An exception in a
// masking thread becomes the call's RESOURCE_EXHAUSTED status, even when
// every later allocation fails too; it never ends the process.

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <new>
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
#include "private_set_intersection/cpp/packed/test_util.h"

namespace private_set_intersection::packed {
namespace {

using test_util::AllocationFailed;
using test_util::AllocationFailedOffArmingThread;
using test_util::Arm;
using test_util::Disarm;
using test_util::MaskAll;
using test_util::P384;
using test_util::Pack;
using test_util::PackedValues;
using test_util::ReMaskAll;

// Three batches, so a call runs on three threads.
constexpr std::size_t kThreads = 3;
constexpr std::size_t kValues = 2 * kBatchSize + 1;

class MaskingAllocationTest : public ::testing::Test {
 protected:
  void SetUp() override {
    ASSERT_EQ(ThreadCountFor(kValues, kThreads), kThreads);
    absl::StatusOr<MaskingKey> key = MaskingKey::Generate(P384());
    ASSERT_TRUE(key.ok()) << key.status();
    key_ = std::make_unique<MaskingKey>(*std::move(key));
    std::vector<std::string> values;
    for (std::size_t i = 0; i < kValues; ++i) {
      values.push_back(absl::StrCat("value-", i));
    }
    values_ = Pack(values);
    absl::StatusOr<std::vector<uint8_t>> points = MaskAll(*key_, values);
    ASSERT_TRUE(points.ok()) << points.status();
    points_ = *std::move(points);
    absl::StatusOr<std::vector<uint8_t>> remasked = ReMaskAll(*key_, points_);
    ASSERT_TRUE(remasked.ok()) << remasked.status();
    remasked_ = *std::move(remasked);
  }

  MaskingOptions Options() const {
    MaskingOptions options;
    options.max_threads = kThreads;
    return options;
  }

  // Runs `call` into `out` once for each allocation it makes, failing that
  // allocation alone and then that one and every later one. No exception
  // leaves a call that started a masking thread, and a failure in one
  // returns RESOURCE_EXHAUSTED. A failure on the calling thread before any
  // thread starts may raise bad_alloc, and one the call recovers from (a
  // thread that could not start) leaves `expected` in `out`. Returns how many
  // runs failed an allocation in a masking thread.
  int SweepAllocations(
      const std::function<absl::Status(absl::Span<uint8_t>)>& call,
      const std::vector<uint8_t>& expected) {
    std::vector<uint8_t> out(expected.size());
    int failed_in_thread = 0;
    for (const bool every_later : {false, true}) {
      bool finished = false;
      for (long at = 1; at < 1000 && !finished; ++at) {
        std::fill(out.begin(), out.end(), 0);
        absl::Status status;
        bool threw_bad_alloc = false;
        bool threw_other = false;
        Arm(at, every_later);
        try {
          status = call(absl::MakeSpan(out));
        } catch (const std::bad_alloc&) {
          threw_bad_alloc = true;
        } catch (...) {
          threw_other = true;
        }
        Disarm();
        const std::string where = absl::StrCat(
            "allocation ", at, ", every later failing: ", every_later);
        if (!AllocationFailed()) {
          finished = true;
          EXPECT_TRUE(status.ok()) << status;
          EXPECT_EQ(out, expected);
          continue;
        }
        EXPECT_FALSE(threw_other) << where;
        if (AllocationFailedOffArmingThread()) {
          EXPECT_FALSE(threw_bad_alloc) << where;
          if (status.code() == absl::StatusCode::kResourceExhausted) {
            ++failed_in_thread;
          }
        }
        if (threw_bad_alloc) continue;
        if (status.ok()) {
          EXPECT_EQ(out, expected) << where;
        } else {
          EXPECT_EQ(status.code(), absl::StatusCode::kResourceExhausted)
              << where << ": " << status;
        }
      }
      EXPECT_TRUE(finished) << "the call kept allocating";
    }
    return failed_in_thread;
  }

  std::unique_ptr<MaskingKey> key_;
  PackedValues values_;
  std::vector<uint8_t> points_;
  std::vector<uint8_t> remasked_;
};

TEST_F(MaskingAllocationTest, MaskValuesReturnsResourceExhausted) {
  EXPECT_GT(SweepAllocations(
                [&](absl::Span<uint8_t> out) {
                  return MaskValues(*key_, values_.bytes, values_.offsets, out,
                                    Options());
                },
                points_),
            0);
}

TEST_F(MaskingAllocationTest, ReMaskPointsReturnsResourceExhausted) {
  EXPECT_GT(SweepAllocations(
                [&](absl::Span<uint8_t> out) {
                  return ReMaskPoints(*key_, points_, out, Options());
                },
                remasked_),
            0);
}

}  // namespace
}  // namespace private_set_intersection::packed
