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

#include "private_set_intersection/cpp/packed/match.h"

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <map>
#include <memory>
#include <random>
#include <string>
#include <utility>
#include <vector>

#include "absl/status/status.h"
#include "absl/strings/str_cat.h"
#include "absl/types/span.h"
#include "gmock/gmock.h"
#include "gtest/gtest.h"
#include "openssl/bn.h"
#include "openssl/ec.h"
#include "private_set_intersection/cpp/packed/key.h"
#include "private_set_intersection/cpp/packed/masking.h"
#include "private_set_intersection/cpp/packed/test_util.h"
#include "private_set_intersection/cpp/util/status_matchers.h"

namespace private_set_intersection::packed {
namespace {

using test_util::MaskAll;
using test_util::P384;
using test_util::ReMaskAll;
using ::testing::ElementsAre;
using ::testing::HasSubstr;
using ::testing::IsEmpty;

constexpr std::size_t kPointBytes = 49;
// The points the match stores per setup block: 2^14, as in match.cpp.
constexpr std::size_t kSetupBlockPoints = 16384;

// One exchange: the partner masks and sorts its setup values, this party
// masks its request values, and the partner re-masks the request into the
// response.
struct Exchange {
  std::unique_ptr<MaskingKey> request_key;
  std::vector<uint8_t> setup;
  std::vector<uint8_t> response;
  // The reference intersection: each request index whose value is in the
  // setup, with the sorted setup index holding that value, in request order.
  std::vector<uint32_t> response_indices;
  std::vector<uint32_t> setup_indices;
};

Exchange MakeExchange(const std::vector<std::string>& setup_values,
                      const std::vector<std::string>& request_values) {
  Exchange exchange;
  absl::StatusOr<MaskingKey> setup_key = MaskingKey::Generate(P384());
  absl::StatusOr<MaskingKey> request_key = MaskingKey::Generate(P384());
  EXPECT_TRUE(setup_key.ok() && request_key.ok());
  exchange.request_key = std::make_unique<MaskingKey>(*std::move(request_key));

  absl::StatusOr<std::vector<uint8_t>> setup =
      MaskAll(*setup_key, setup_values);
  EXPECT_TRUE(setup.ok()) << setup.status();
  exchange.setup = *std::move(setup);
  std::vector<uint32_t> permutation(setup_values.size());
  EXPECT_THAT(SortPoints(P384(), absl::MakeSpan(exchange.setup),
                         absl::MakeSpan(permutation)),
              IsOk());

  absl::StatusOr<std::vector<uint8_t>> request =
      MaskAll(*exchange.request_key, request_values);
  EXPECT_TRUE(request.ok()) << request.status();
  absl::StatusOr<std::vector<uint8_t>> response =
      ReMaskAll(*setup_key, *request);
  EXPECT_TRUE(response.ok()) << response.status();
  exchange.response = *std::move(response);

  std::map<std::string, uint32_t> sorted_index_of;
  for (uint32_t j = 0; j < permutation.size(); ++j) {
    sorted_index_of[setup_values[permutation[j]]] = j;
  }
  for (uint32_t i = 0; i < request_values.size(); ++i) {
    const auto found = sorted_index_of.find(request_values[i]);
    if (found == sorted_index_of.end()) continue;
    exchange.response_indices.push_back(i);
    exchange.setup_indices.push_back(found->second);
  }
  return exchange;
}

// `bytes` in pieces whose lengths cycle through `cuts`, the last piece
// whatever remains; no cuts is one piece.
std::vector<absl::Span<const uint8_t>> Pieces(
    absl::Span<const uint8_t> bytes, const std::vector<std::size_t>& cuts) {
  std::vector<absl::Span<const uint8_t>> pieces;
  std::size_t at = 0;
  for (std::size_t k = 0; !cuts.empty() && at < bytes.size(); ++k) {
    const std::size_t length =
        std::min(cuts[k % cuts.size()], bytes.size() - at);
    pieces.push_back(bytes.subspan(at, length));
    at += length;
  }
  if (at < bytes.size() || pieces.empty()) {
    pieces.push_back(bytes.subspan(at));
  }
  return pieces;
}

absl::StatusOr<MatchResult> RunMatch(const MaskingKey& key,
                                     absl::Span<const uint8_t> setup,
                                     absl::Span<const uint8_t> response,
                                     const std::vector<std::size_t>& cuts,
                                     std::size_t max_threads = 0,
                                     int32_t* progress = nullptr) {
  absl::StatusOr<std::unique_ptr<StreamedMatch>> match =
      StreamedMatch::Create(key, max_threads);
  if (!match.ok()) return match.status();
  for (absl::Span<const uint8_t> piece : Pieces(setup, cuts)) {
    absl::Status status = (*match)->AddSetupPiece(piece);
    if (!status.ok()) return status;
  }
  absl::Status status = (*match)->SealSetup();
  if (!status.ok()) return status;
  for (absl::Span<const uint8_t> piece : Pieces(response, cuts)) {
    status = (*match)->MatchResponsePiece(piece, progress);
    if (!status.ok()) return status;
  }
  return (*match)->Finish(progress);
}

// The response points a match created with `max_threads` holds before it
// unmasks them, as match.h states.
std::size_t HeldPoints(std::size_t max_threads) {
#if defined(__EMSCRIPTEN__)
  return 1;
#else
  return max_threads == 1 ? 1 : kUnmaskChunkPoints;
#endif
}

std::vector<std::string> Numbered(std::size_t first, std::size_t count) {
  std::vector<std::string> values;
  for (std::size_t i = first; i < first + count; ++i) {
    values.push_back(absl::StrCat("value-", i));
  }
  return values;
}

// The setup's points as separate byte strings, in order.
std::vector<std::vector<uint8_t>> PointsOf(const std::vector<uint8_t>& bytes) {
  std::vector<std::vector<uint8_t>> points;
  for (std::size_t at = 0; at < bytes.size(); at += kPointBytes) {
    points.emplace_back(bytes.begin() + at, bytes.begin() + at + kPointBytes);
  }
  return points;
}

std::vector<uint8_t> Concatenated(
    const std::vector<std::vector<uint8_t>>& points) {
  std::vector<uint8_t> bytes;
  for (const auto& point : points) {
    bytes.insert(bytes.end(), point.begin(), point.end());
  }
  return bytes;
}

// `point` plus `delta` as a big-endian integer, `delta` negative to subtract.
// The caller keeps the result from carrying out of the point.
std::vector<uint8_t> OffsetPoint(std::vector<uint8_t> point,
                                 std::int64_t delta) {
  const bool subtract = delta < 0;
  std::uint64_t rest = subtract ? -static_cast<std::uint64_t>(delta)
                                : static_cast<std::uint64_t>(delta);
  int carry = 0;
  for (std::size_t i = point.size(); i-- > 0 && (rest != 0 || carry != 0);) {
    const int step = static_cast<int>(rest & 0xff);
    rest >>= 8;
    const int value =
        subtract ? point[i] - step - carry : point[i] + step + carry;
    carry = value < 0 || value > 0xff ? 1 : 0;
    point[i] = static_cast<uint8_t>(value & 0xff);
  }
  return point;
}

// A setup of `total` points that holds `real` (ascending) at the indexes
// `at`, the rest synthetic points ascending between them. The match checks
// setup points only for order, so the filler need not lie on the curve.
std::vector<std::vector<uint8_t>> PaddedSetup(
    const std::vector<std::vector<uint8_t>>& real,
    const std::vector<std::size_t>& at, std::size_t total) {
  std::vector<std::vector<uint8_t>> points(total);
  std::size_t next_real = 0;
  for (std::size_t i = 0; i < total; ++i) {
    if (next_real < at.size() && i == at[next_real]) {
      points[i] = real[next_real++];
    } else if (next_real == 0) {
      points[i] = OffsetPoint(real[0], -static_cast<std::int64_t>(at[0] - i));
    } else {
      points[i] = OffsetPoint(real[next_real - 1],
                              static_cast<std::int64_t>(i - at[next_real - 1]));
    }
  }
  return points;
}

TEST(MatchTest, SuiteIsThePointWidthTheTestsCut) {
  ASSERT_EQ(P384().point_bytes, kPointBytes);
}

TEST(MaskingKeyInverse, UnmasksWhatTheKeyMasked) {
  PSI_ASSERT_OK_AND_ASSIGN(MaskingKey key, MaskingKey::Generate(P384()));
  PSI_ASSERT_OK_AND_ASSIGN(MaskingKey other, MaskingKey::Generate(P384()));
  PSI_ASSERT_OK_AND_ASSIGN(MaskingKey inverse, key.Inverse());
  PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> points,
                           MaskAll(other, Numbered(0, 40)));
  PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> masked, ReMaskAll(key, points));
  PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> unmasked,
                           ReMaskAll(inverse, masked));
  EXPECT_EQ(unmasked, points);

  PSI_ASSERT_OK_AND_ASSIGN(MaskingKey twice, inverse.Inverse());
  std::vector<uint8_t> key_bytes(P384().key_bytes);
  std::vector<uint8_t> twice_bytes(P384().key_bytes);
  ASSERT_THAT(key.ExportBytes(absl::MakeSpan(key_bytes)), IsOk());
  ASSERT_THAT(twice.ExportBytes(absl::MakeSpan(twice_bytes)), IsOk());
  EXPECT_EQ(twice_bytes, key_bytes);
}

TEST(MaskingKeyInverse, OneAndMinusOneAreTheirOwnInverses) {
  bssl::UniquePtr<BIGNUM> minus_one(
      BN_dup(EC_GROUP_get0_order(P384().group())));
  ASSERT_TRUE(BN_sub_word(minus_one.get(), 1));
  std::vector<uint8_t> minus_one_bytes(P384().key_bytes);
  ASSERT_TRUE(BN_bn2bin_padded(minus_one_bytes.data(), minus_one_bytes.size(),
                               minus_one.get()));
  std::vector<uint8_t> one_bytes(P384().key_bytes, 0);
  one_bytes.back() = 1;
  for (const std::vector<uint8_t>& bytes : {one_bytes, minus_one_bytes}) {
    PSI_ASSERT_OK_AND_ASSIGN(MaskingKey key,
                             MaskingKey::FromBytes(P384(), bytes));
    PSI_ASSERT_OK_AND_ASSIGN(MaskingKey inverse, key.Inverse());
    std::vector<uint8_t> inverse_bytes(P384().key_bytes);
    ASSERT_THAT(inverse.ExportBytes(absl::MakeSpan(inverse_bytes)), IsOk());
    EXPECT_EQ(inverse_bytes, bytes);
  }
}

// Request values 7i mod 1000 against setup values 0 to 599, so about 60
// percent match, plus two repeats of one matching value, whose response
// points are equal and each match.
TEST(MatchTest, MatchesTheReferenceIntersection) {
  std::vector<std::string> request_values;
  for (std::size_t i = 0; i < 700; ++i) {
    request_values.push_back(absl::StrCat("value-", (7 * i) % 1000));
  }
  request_values.push_back("value-3");
  request_values.push_back("value-3");
  const Exchange exchange = MakeExchange(Numbered(0, 600), request_values);
  ASSERT_GT(exchange.response_indices.size(), 300u);

  const std::vector<std::vector<std::size_t>> cut_patterns = {
      {}, {1}, {48, 1, 50}, {kPointBytes}, {0, 97, 13}, {5000}};
  for (const auto& cuts : cut_patterns) {
    for (const std::size_t threads : {1, 3}) {
      SCOPED_TRACE(testing::Message() << "cuts " << testing::PrintToString(cuts)
                                      << ", " << threads << " threads");
      int32_t progress = 0;
      PSI_ASSERT_OK_AND_ASSIGN(
          MatchResult result,
          RunMatch(*exchange.request_key, exchange.setup, exchange.response,
                   cuts, threads, &progress));
      EXPECT_EQ(result.setup_count, 600u);
      EXPECT_EQ(result.response_count, request_values.size());
      EXPECT_EQ(result.response_indices, exchange.response_indices);
      EXPECT_EQ(result.setup_indices, exchange.setup_indices);
      EXPECT_EQ(progress, static_cast<int32_t>(request_values.size()));
    }
  }
}

// A response longer than one unmask chunk, in one piece and in pieces cut
// inside points, counts each point once in the progress slot.
TEST(MatchTest, ResponseOfSeveralChunksUnmasksEachPointOnce) {
  const std::size_t count = kUnmaskChunkPoints + 300;
  const Exchange exchange =
      MakeExchange(Numbered(count - 500, 1000), Numbered(0, count));
  ASSERT_EQ(exchange.response_indices.size(), 500u);
  for (const auto& cuts :
       {std::vector<std::size_t>{},
        std::vector<std::size_t>{kUnmaskChunkPoints * kPointBytes - 20}}) {
    SCOPED_TRACE(testing::PrintToString(cuts));
    int32_t progress = 0;
    PSI_ASSERT_OK_AND_ASSIGN(MatchResult result,
                             RunMatch(*exchange.request_key, exchange.setup,
                                      exchange.response, cuts, 0, &progress));
    EXPECT_EQ(result.response_count, count);
    EXPECT_EQ(progress, static_cast<int32_t>(count));
    EXPECT_EQ(result.response_indices, exchange.response_indices);
    EXPECT_EQ(result.setup_indices, exchange.setup_indices);
  }
}

// However the response is cut, the result is the whole-buffer call's. After
// each piece the progress slot counts the whole groups of held points that
// have arrived, and Finish counts the rest.
TEST(MatchTest, AnySplitOfTheResponseGivesTheWholeBufferResult) {
  const std::size_t count = kUnmaskChunkPoints + 300;
  const Exchange exchange =
      MakeExchange(Numbered(count - 500, 1000), Numbered(0, count));
  PSI_ASSERT_OK_AND_ASSIGN(
      MatchResult whole,
      RunMatch(*exchange.request_key, exchange.setup, exchange.response, {}));
  ASSERT_EQ(whole.response_indices, exchange.response_indices);
  ASSERT_EQ(whole.setup_indices, exchange.setup_indices);

  const std::size_t chunk_bytes = kUnmaskChunkPoints * kPointBytes;
  std::mt19937 random(20261216);
  std::uniform_int_distribution<std::size_t> random_length(0, 12000);
  std::vector<std::size_t> random_cuts;
  for (int i = 0; i < 40; ++i) random_cuts.push_back(random_length(random));
  // One thread holds no whole point, which MatchesTheReferenceIntersection
  // also covers, so it runs on one pattern only.
  struct Case {
    std::vector<std::size_t> cuts;
    std::size_t threads;
  };
  const std::vector<Case> cases = {{{1}, 4},
                                   {{kPointBytes}, 4},
                                   {{1000 * kPointBytes + 7}, 4},
                                   {{chunk_bytes}, 4},
                                   {{chunk_bytes + kPointBytes + 3}, 4},
                                   {random_cuts, 4},
                                   {random_cuts, 1}};
  for (const auto& [cuts, threads] : cases) {
    SCOPED_TRACE(testing::Message() << "cuts " << testing::PrintToString(cuts)
                                    << ", " << threads << " threads");
    PSI_ASSERT_OK_AND_ASSIGN(
        std::unique_ptr<StreamedMatch> match,
        StreamedMatch::Create(*exchange.request_key, threads));
    ASSERT_THAT(match->AddSetupPiece(exchange.setup), IsOk());
    ASSERT_THAT(match->SealSetup(), IsOk());
    const std::size_t held = HeldPoints(threads);
    int32_t progress = 0;
    std::size_t fed = 0;
    for (absl::Span<const uint8_t> piece : Pieces(exchange.response, cuts)) {
      ASSERT_THAT(match->MatchResponsePiece(piece, &progress), IsOk());
      fed += piece.size();
      ASSERT_EQ(static_cast<std::size_t>(progress),
                fed / (held * kPointBytes) * held)
          << "after " << fed << " bytes";
    }
    PSI_ASSERT_OK_AND_ASSIGN(MatchResult result, match->Finish(&progress));
    EXPECT_EQ(progress, static_cast<int32_t>(count));
    EXPECT_EQ(result.setup_count, whole.setup_count);
    EXPECT_EQ(result.response_count, whole.response_count);
    EXPECT_EQ(result.response_indices, whole.response_indices);
    EXPECT_EQ(result.setup_indices, whole.setup_indices);
  }
}

// A bad response point is refused by the call that unmasks it: the piece
// that completes its group of held points, or Finish. Every later call
// returns the same status.
TEST(MatchTest, BadResponsePointRefusedByTheCallThatUnmasksIt) {
  const std::size_t count = kUnmaskChunkPoints + 10;
  const Exchange exchange = MakeExchange(Numbered(0, 10), Numbered(0, count));
  const std::size_t piece_bytes = 1000 * kPointBytes + 5;
  for (const std::size_t bad : {std::size_t{5}, kUnmaskChunkPoints + 3}) {
    for (const std::size_t threads : {1, 2}) {
      SCOPED_TRACE(testing::Message()
                   << "point " << bad << ", " << threads << " threads");
      std::vector<uint8_t> response = exchange.response;
      response[bad * kPointBytes] = 0x04;
      const std::size_t held = HeldPoints(threads);
      // Past the response's end when only Finish unmasks the bad point.
      const std::size_t unmasked_after = (bad / held + 1) * held * kPointBytes;
      PSI_ASSERT_OK_AND_ASSIGN(
          std::unique_ptr<StreamedMatch> match,
          StreamedMatch::Create(*exchange.request_key, threads));
      ASSERT_THAT(match->AddSetupPiece(exchange.setup), IsOk());
      ASSERT_THAT(match->SealSetup(), IsOk());
      absl::Status refused;
      std::size_t fed = 0;
      for (absl::Span<const uint8_t> piece : Pieces(response, {piece_bytes})) {
        const absl::Status status = match->MatchResponsePiece(piece);
        fed += piece.size();
        if (fed < unmasked_after) {
          ASSERT_THAT(status, IsOk()) << "after " << fed << " bytes";
        } else if (refused.ok()) {
          ASSERT_FALSE(status.ok()) << "after " << fed << " bytes";
          refused = status;
        } else {
          EXPECT_EQ(status, refused);
        }
      }
      if (refused.ok()) {
        ASSERT_GT(unmasked_after, response.size());
        refused = match->Finish().status();
      }
      EXPECT_THAT(refused,
                  StatusIs(absl::StatusCode::kInvalidArgument,
                           absl::StrCat("response element ", bad,
                                        " is not a canonical compressed "
                                        "P-384 point")));
      EXPECT_EQ(match->MatchResponsePiece(exchange.response), refused);
      EXPECT_EQ(match->Finish().status(), refused);
    }
  }
}

// Every cut inside a point: the setup and the response each in two pieces,
// the first ending `offset` bytes into point 1.
TEST(MatchTest, PieceBoundaryInsideAPoint) {
  const Exchange exchange =
      MakeExchange(Numbered(0, 3), {"value-2", "other", "value-0"});
  for (std::size_t offset = 1; offset < kPointBytes; ++offset) {
    SCOPED_TRACE(offset);
    PSI_ASSERT_OK_AND_ASSIGN(
        MatchResult result,
        RunMatch(*exchange.request_key, exchange.setup, exchange.response,
                 {kPointBytes + offset}));
    EXPECT_EQ(result.setup_count, 3u);
    EXPECT_EQ(result.response_count, 3u);
    EXPECT_THAT(result.response_indices, ElementsAre(0u, 2u));
    EXPECT_EQ(result.setup_indices, exchange.setup_indices);
  }
}

TEST(MatchTest, EmptyPiecesBetweenThePiecesOfAPoint) {
  const Exchange exchange = MakeExchange(Numbered(0, 2), {"value-1"});
  PSI_ASSERT_OK_AND_ASSIGN(std::unique_ptr<StreamedMatch> match,
                           StreamedMatch::Create(*exchange.request_key));
  ASSERT_THAT(match->AddSetupPiece(exchange.setup), IsOk());
  ASSERT_THAT(match->SealSetup(), IsOk());
  const absl::Span<const uint8_t> response(exchange.response);
  ASSERT_THAT(match->MatchResponsePiece(response.first(10)), IsOk());
  // A span with a null data pointer, as a caller with no bytes may pass.
  ASSERT_THAT(match->MatchResponsePiece(absl::Span<const uint8_t>()), IsOk());
  ASSERT_THAT(match->MatchResponsePiece(response.subspan(10)), IsOk());
  PSI_ASSERT_OK_AND_ASSIGN(MatchResult result, match->Finish());
  EXPECT_THAT(result.response_indices, ElementsAre(0u));
  EXPECT_EQ(result.setup_indices, exchange.setup_indices);
}

// A setup of two full blocks and 37 points, with the four real points at
// indexes 100, 16383, 16384 and the last, so matches sit in the first block,
// on each side of the first block boundary, and in the third block. The setup
// arrives in pieces cut inside the points on both sides of each boundary.
TEST(MatchTest, SetupOfSeveralBlocksMatchesTheReferenceIntersection) {
  const std::size_t total = 2 * kSetupBlockPoints + 37;
  const std::vector<std::size_t> at = {100, kSetupBlockPoints - 1,
                                       kSetupBlockPoints, total - 1};
  const std::vector<std::string> request_values = {
      "value-3", "other", "value-0", "value-1", "value-2", "value-0"};
  const Exchange exchange = MakeExchange(Numbered(0, 4), request_values);
  ASSERT_EQ(exchange.response_indices.size(), 5u);
  const std::vector<std::vector<uint8_t>> points =
      PaddedSetup(PointsOf(exchange.setup), at, total);
  for (std::size_t i = 1; i < points.size(); ++i) {
    ASSERT_LT(points[i - 1], points[i]) << "filler point " << i;
  }
  const std::vector<uint8_t> setup = Concatenated(points);
  std::vector<uint32_t> expected_setup_indices;
  for (const uint32_t index : exchange.setup_indices) {
    expected_setup_indices.push_back(static_cast<uint32_t>(at[index]));
  }

  const std::size_t block_bytes = kSetupBlockPoints * kPointBytes;
  const std::vector<std::vector<std::size_t>> cut_patterns = {
      {},
      {block_bytes - 20, 40, block_bytes - 40, 40, std::size_t{1} << 30},
      {kPointBytes + 7}};
  for (const auto& cuts : cut_patterns) {
    SCOPED_TRACE(testing::PrintToString(cuts));
    PSI_ASSERT_OK_AND_ASSIGN(
        MatchResult result,
        RunMatch(*exchange.request_key, setup, exchange.response, cuts));
    EXPECT_EQ(result.setup_count, total);
    EXPECT_EQ(result.response_count, request_values.size());
    EXPECT_EQ(result.response_indices, exchange.response_indices);
    EXPECT_EQ(result.setup_indices, expected_setup_indices);
  }
}

class RefusedSetupTest : public ::testing::Test {
 protected:
  void SetUp() override {
    exchange_ = MakeExchange(Numbered(0, 4), Numbered(0, 2));
    points_ = PointsOf(exchange_.setup);
  }

  // Feeds `setup` cut `cut` bytes in, and expects the second piece refused
  // naming `point`, then every later call refused the same way.
  void ExpectRefusedAt(const std::vector<uint8_t>& setup, std::size_t cut,
                       std::size_t point) {
    PSI_ASSERT_OK_AND_ASSIGN(std::unique_ptr<StreamedMatch> match,
                             StreamedMatch::Create(*exchange_.request_key));
    const absl::Span<const uint8_t> bytes(setup);
    ASSERT_THAT(match->AddSetupPiece(bytes.first(cut)), IsOk());
    const absl::Status refused = match->AddSetupPiece(bytes.subspan(cut));
    EXPECT_EQ(refused.code(), absl::StatusCode::kInvalidArgument);
    EXPECT_THAT(refused.message(),
                HasSubstr(absl::StrCat("setup point ", point,
                                       " is not above point ", point - 1)));
    EXPECT_EQ(match->AddSetupPiece(bytes.first(1)), refused);
    EXPECT_EQ(match->SealSetup(), refused);
    EXPECT_EQ(match->MatchResponsePiece(exchange_.response), refused);
    EXPECT_EQ(match->Finish().status(), refused);
  }

  Exchange exchange_;
  std::vector<std::vector<uint8_t>> points_;
};

TEST_F(RefusedSetupTest, UnsortedSetupRefusedAsItsPiecesArrive) {
  std::vector<std::vector<uint8_t>> swapped = points_;
  std::swap(swapped[1], swapped[2]);
  // The cut is inside point 2, the first point below the one before it.
  ExpectRefusedAt(Concatenated(swapped), 2 * kPointBytes + 10, 2);
  // Point 3 is first refused here: points 0 to 2 are ascending.
  std::vector<std::vector<uint8_t>> last_low = points_;
  std::swap(last_low[0], last_low[3]);
  std::swap(last_low[0], last_low[2]);
  std::swap(last_low[0], last_low[1]);
  ExpectRefusedAt(Concatenated(last_low), 3 * kPointBytes + 48, 3);
}

TEST_F(RefusedSetupTest, DuplicatedSetupPointRefused) {
  std::vector<std::vector<uint8_t>> duplicated = points_;
  duplicated.insert(duplicated.begin() + 2, points_[1]);
  ExpectRefusedAt(Concatenated(duplicated), 2 * kPointBytes + 1, 2);
  duplicated = points_;
  duplicated.insert(duplicated.begin(), points_[0]);
  ExpectRefusedAt(Concatenated(duplicated), kPointBytes, 1);
}

// The first point of the second setup block equals the last of the first.
TEST_F(RefusedSetupTest, DuplicateAcrossASetupBlockBoundaryRefused) {
  std::vector<std::vector<uint8_t>> points =
      PaddedSetup({points_[0], points_[1]}, {100, kSetupBlockPoints - 1},
                  kSetupBlockPoints);
  points.push_back(points.back());
  const std::vector<uint8_t> setup = Concatenated(points);
  for (const std::size_t cut :
       {kSetupBlockPoints * kPointBytes - 20, kSetupBlockPoints * kPointBytes,
        kSetupBlockPoints * kPointBytes + 1}) {
    SCOPED_TRACE(cut);
    ExpectRefusedAt(setup, cut, kSetupBlockPoints);
  }
}

TEST(MatchTest, EmptySets) {
  const Exchange exchange = MakeExchange(Numbered(0, 5), Numbered(3, 4));
  const std::vector<uint8_t> none;
  struct Case {
    const char* name;
    absl::Span<const uint8_t> setup;
    absl::Span<const uint8_t> response;
    std::size_t setup_count;
    std::size_t response_count;
  };
  const Case cases[] = {
      {"both empty", none, none, 0, 0},
      {"empty setup", none, exchange.response, 0, 4},
      {"empty response", exchange.setup, none, 5, 0},
  };
  for (const Case& c : cases) {
    SCOPED_TRACE(c.name);
    for (const auto& cuts :
         {std::vector<std::size_t>{}, std::vector<std::size_t>{0, 30}}) {
      int32_t progress = 0;
      PSI_ASSERT_OK_AND_ASSIGN(MatchResult result,
                               RunMatch(*exchange.request_key, c.setup,
                                        c.response, cuts, 0, &progress));
      EXPECT_EQ(result.setup_count, c.setup_count);
      EXPECT_EQ(result.response_count, c.response_count);
      EXPECT_EQ(progress, static_cast<int32_t>(c.response_count));
      EXPECT_THAT(result.response_indices, IsEmpty());
      EXPECT_THAT(result.setup_indices, IsEmpty());
    }
  }
}

TEST(MatchTest, SetEndingInsideAPointRefused) {
  const Exchange exchange = MakeExchange(Numbered(0, 2), Numbered(0, 2));
  const absl::Span<const uint8_t> setup(exchange.setup);
  const absl::Span<const uint8_t> response(exchange.response);

  PSI_ASSERT_OK_AND_ASSIGN(std::unique_ptr<StreamedMatch> match,
                           StreamedMatch::Create(*exchange.request_key));
  ASSERT_THAT(match->AddSetupPiece(setup.first(setup.size() - 1)), IsOk());
  const absl::Status setup_refused = match->SealSetup();
  EXPECT_THAT(setup_refused,
              StatusIs(absl::StatusCode::kInvalidArgument,
                       "the setup ends 48 bytes into a 49-byte point"));
  EXPECT_EQ(match->Finish().status(), setup_refused);

  PSI_ASSERT_OK_AND_ASSIGN(match, StreamedMatch::Create(*exchange.request_key));
  ASSERT_THAT(match->AddSetupPiece(setup), IsOk());
  ASSERT_THAT(match->SealSetup(), IsOk());
  ASSERT_THAT(match->MatchResponsePiece(response.first(kPointBytes + 7)),
              IsOk());
  EXPECT_THAT(match->Finish(),
              StatusIs(absl::StatusCode::kInvalidArgument,
                       "the response ends 7 bytes into a 49-byte point"));
}

// The refusal names the lowest bad point by its index in the whole response,
// whichever piece and thread count reach it.
TEST(MatchTest, NonCanonicalResponsePointRefusedByIndex) {
  const Exchange exchange = MakeExchange(Numbered(0, 10), Numbered(0, 700));
  std::vector<uint8_t> response = exchange.response;
  response[650 * kPointBytes] = 0x04;
  response[610 * kPointBytes] = 0x00;
  for (const auto& cuts :
       {std::vector<std::size_t>{}, std::vector<std::size_t>{1000},
        std::vector<std::size_t>{610 * kPointBytes + 3}}) {
    for (const std::size_t threads : {1, 3}) {
      SCOPED_TRACE(testing::Message() << testing::PrintToString(cuts) << ", "
                                      << threads << " threads");
      EXPECT_THAT(RunMatch(*exchange.request_key, exchange.setup, response,
                           cuts, threads),
                  StatusIs(absl::StatusCode::kInvalidArgument,
                           "response element 610 is not a canonical compressed "
                           "P-384 point"));
    }
  }
}

TEST(MatchTest, CallsOutOfOrderRefused) {
  const Exchange exchange = MakeExchange(Numbered(0, 1), Numbered(0, 1));
  const auto expect_refused = [](const absl::Status& status,
                                 absl::string_view message) {
    EXPECT_THAT(status,
                StatusIs(absl::StatusCode::kFailedPrecondition, message));
  };

  PSI_ASSERT_OK_AND_ASSIGN(std::unique_ptr<StreamedMatch> match,
                           StreamedMatch::Create(*exchange.request_key));
  expect_refused(match->MatchResponsePiece(exchange.response),
                 "MatchResponsePiece called before SealSetup");
  PSI_ASSERT_OK_AND_ASSIGN(match, StreamedMatch::Create(*exchange.request_key));
  expect_refused(match->Finish().status(), "Finish called before SealSetup");

  PSI_ASSERT_OK_AND_ASSIGN(match, StreamedMatch::Create(*exchange.request_key));
  ASSERT_THAT(match->AddSetupPiece(exchange.setup), IsOk());
  ASSERT_THAT(match->SealSetup(), IsOk());
  expect_refused(match->AddSetupPiece(exchange.setup),
                 "AddSetupPiece called after SealSetup");

  PSI_ASSERT_OK_AND_ASSIGN(match, StreamedMatch::Create(*exchange.request_key));
  ASSERT_THAT(match->SealSetup(), IsOk());
  expect_refused(match->SealSetup(), "SealSetup called more than once");

  PSI_ASSERT_OK_AND_ASSIGN(match, StreamedMatch::Create(*exchange.request_key));
  ASSERT_THAT(match->AddSetupPiece(exchange.setup), IsOk());
  ASSERT_THAT(match->SealSetup(), IsOk());
  ASSERT_THAT(match->MatchResponsePiece(exchange.response), IsOk());
  PSI_ASSERT_OK_AND_ASSIGN(MatchResult result, match->Finish());
  EXPECT_THAT(result.setup_indices, ElementsAre(0u));
  expect_refused(match->MatchResponsePiece(exchange.response),
                 "MatchResponsePiece called after Finish");
  EXPECT_EQ(match->Finish().status().code(),
            absl::StatusCode::kFailedPrecondition);
}

}  // namespace
}  // namespace private_set_intersection::packed
