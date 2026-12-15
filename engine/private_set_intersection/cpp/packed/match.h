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

// The streamed match over packed points: the partner's setup and then its
// response arrive in pieces cut at any byte. Design and targets:
// docs/notes/psi-p384-data-path.md, Engine API.

#ifndef PRIVATE_SET_INTERSECTION_CPP_PACKED_MATCH_H_
#define PRIVATE_SET_INTERSECTION_CPP_PACKED_MATCH_H_

#include <cstddef>
#include <cstdint>
#include <memory>
#include <vector>

#include "absl/status/status.h"
#include "absl/status/statusor.h"
#include "absl/strings/string_view.h"
#include "absl/types/span.h"
#include "private_set_intersection/cpp/packed/key.h"
#include "private_set_intersection/cpp/packed/masking.h"

namespace private_set_intersection::packed {

// Response points unmasked by one call into the masking core: up to 16
// batches. Only a piece's whole points are unmasked, so a piece of fewer
// points gets one thread per batch it holds; the output scratch stays fixed.
inline constexpr std::size_t kUnmaskChunkPoints = 16 * kBatchSize;

struct MatchResult {
  std::size_t setup_count = 0;
  std::size_t response_count = 0;
  // One entry a matched response point, in response order: response point
  // response_indices[i] unmasks to setup point setup_indices[i].
  std::vector<uint32_t> response_indices;
  std::vector<uint32_t> setup_indices;
};

// The requesting party's last step. The setup is the partner's masked set,
// sorted; the response is the partner's re-mask of this party's request, in
// the request's order. Each is whole points of suite.point_bytes, and either
// may be empty. Use, in order:
//
//   AddSetupPiece       any number of times, the setup's bytes in order;
//   SealSetup           once, after the last setup byte;
//   MatchResponsePiece  any number of times, the response's bytes in order;
//   Finish              once.
//
// Refused with INVALID_ARGUMENT: a setup point not strictly above the one
// before it by unsigned bytes, refused by the piece that completes it; a
// response point that is not a canonical compressed point on the curve; a
// setup or response of more than kMaxElements points; and a setup or
// response that ends inside a point. Calls out of order are refused with
// FAILED_PRECONDITION. After any refusal every later call returns the same
// status. A failed allocation is refused with RESOURCE_EXHAUSTED the same way
// on a native build, even when every later allocation fails too, and any
// other exception with INTERNAL; no exception leaves a method. When the
// message cannot be built the status has the code alone. A WebAssembly build
// aborts the module. Not thread-safe; one caller drives an instance.
class StreamedMatch {
 public:
  // A match unmasking with the inverse of `key`, the key that masked the
  // request. `max_threads` is as in MaskingOptions.
  static absl::StatusOr<std::unique_ptr<StreamedMatch>> Create(
      const MaskingKey& key, std::size_t max_threads = 0);

  StreamedMatch(const StreamedMatch&) = delete;
  StreamedMatch& operator=(const StreamedMatch&) = delete;

  absl::Status AddSetupPiece(absl::Span<const uint8_t> bytes);

  absl::Status SealSetup();

  // Unmasks each response point this piece completes, once, and looks it up
  // in the setup by binary search. A point cut by the piece's end is
  // completed by the next piece. `progress`, when non-null, has each
  // unmasked batch's count added to it (progress.h).
  absl::Status MatchResponsePiece(absl::Span<const uint8_t> bytes,
                                  int32_t* progress = nullptr);

  // Frees the setup and returns the result.
  absl::StatusOr<MatchResult> Finish();

  std::size_t setup_count() const { return setup_count_; }

 private:
  enum class Phase { kSetup, kMatching, kFinished };

  StreamedMatch(MaskingKey unmasking_key, std::size_t max_threads);

  absl::Status Fail(absl::Status status);
  // Fails the instance with `code`, then attaches `message` if it can be
  // built; `code` alone is recorded and returned when it cannot.
  absl::Status FailAfterException(absl::StatusCode code,
                                  absl::string_view message);
  // Runs `step`. An exception fails the instance first: RESOURCE_EXHAUSTED
  // for bad_alloc and INTERNAL for any other, so none leaves a public method.
  template <typename Step>
  auto Guarded(Step step) -> decltype(step());
  absl::Status AddSetupPieceImpl(absl::Span<const uint8_t> bytes);
  absl::Status SealSetupImpl();
  absl::Status MatchResponsePieceImpl(absl::Span<const uint8_t> bytes,
                                      int32_t* progress);
  absl::StatusOr<MatchResult> FinishImpl();
  absl::Status AddSetupPoint();
  absl::Status Unmask(absl::Span<const uint8_t> points, int32_t* progress);
  // Appends one matched pair. Both arrays grow before either is written, so
  // they never differ in length.
  void AppendMatch(uint32_t response_index, uint32_t setup_index);
  uint8_t* SetupPoint(std::size_t index) const;
  // The setup index of `point`, or setup_count_ if it is not in the setup.
  std::size_t FindInSetup(const uint8_t* point) const;

  const MaskingKey unmasking_key_;
  const std::size_t point_bytes_;
  const std::size_t max_threads_;
  Phase phase_ = Phase::kSetup;
  absl::Status failure_;

  // The setup in blocks of fixed size, so a large setup is never copied to
  // grow. Point setup_count_ fills as pieces arrive, setup_partial_ bytes so
  // far.
  std::vector<std::unique_ptr<uint8_t[]>> setup_blocks_;
  std::size_t setup_count_ = 0;
  std::size_t setup_partial_ = 0;

  // A response point cut by a piece's end, response_partial_ bytes of it.
  std::vector<uint8_t> response_point_;
  std::size_t response_partial_ = 0;
  std::vector<uint8_t> unmasked_;
  std::size_t response_count_ = 0;
  std::vector<uint32_t> response_indices_;
  std::vector<uint32_t> setup_indices_;
};

}  // namespace private_set_intersection::packed

#endif  // PRIVATE_SET_INTERSECTION_CPP_PACKED_MATCH_H_
