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
// batches, one thread each. With more than one masking thread the match holds
// response points until it has this many, so small pieces still use every
// thread.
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
// Response points are unmasked in groups of kUnmaskChunkPoints, counted from
// the response's start: points are held until their group is whole, and
// Finish unmasks the last group. With max_threads 1, and on a WebAssembly
// build, a group is one point.
//
// Refused with INVALID_ARGUMENT: a setup point not strictly above the one
// before it by unsigned bytes, refused by the piece that completes it; a
// response point that is not a canonical compressed point on the curve,
// refused by the call that unmasks it, a later piece or Finish; a setup or
// response of more than kMaxElements points; and a setup or response that
// ends inside a point. Calls out of order are refused with
// FAILED_PRECONDITION. After any refusal every later call returns the same
// status. On a native build a failed allocation in the match itself is
// refused with RESOURCE_EXHAUSTED the same way, even when every later
// allocation fails too, and any other exception it raises with INTERNAL; when
// the message cannot be built the status has the code alone. An exception
// inside masking, on any number of masking threads, is RESOURCE_EXHAUSTED.
// A WebAssembly build aborts the module. Not thread-safe; one caller drives
// an instance.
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

  // Unmasks each response point once, as above, and looks it up in the setup
  // by binary search. `progress`, when non-null, has each unmasked batch's
  // count added to it (progress.h), so a point is counted by the call that
  // unmasks it.
  absl::Status MatchResponsePiece(absl::Span<const uint8_t> bytes,
                                  int32_t* progress = nullptr);

  // Unmasks the response points still held, then frees the setup and returns
  // the result. `progress` is as in MatchResponsePiece.
  absl::StatusOr<MatchResult> Finish(int32_t* progress = nullptr);

  std::size_t setup_count() const { return setup_count_; }

 private:
  enum class Phase { kSetup, kMatching, kFinished };

  StreamedMatch(MaskingKey unmasking_key, std::size_t max_threads);

  absl::Status Fail(absl::Status status);
  // Runs `step`. An exception from it fails the instance with
  // RESOURCE_EXHAUSTED for bad_alloc and INTERNAL for any other.
  template <typename Step>
  auto Guarded(Step step) -> decltype(step());
  absl::Status AddSetupPieceImpl(absl::Span<const uint8_t> bytes);
  absl::Status SealSetupImpl();
  absl::Status MatchResponsePieceImpl(absl::Span<const uint8_t> bytes,
                                      int32_t* progress);
  absl::StatusOr<MatchResult> FinishImpl(int32_t* progress);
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

  // Response bytes not yet unmasked, the first response_held_bytes_ of a
  // buffer of held_points_ points sized by SealSetup, so a piece allocates
  // nothing to hold them.
  const std::size_t held_points_;
  std::vector<uint8_t> response_held_;
  std::size_t response_held_bytes_ = 0;
  std::vector<uint8_t> unmasked_;
  std::size_t response_count_ = 0;
  std::vector<uint32_t> response_indices_;
  std::vector<uint32_t> setup_indices_;
};

}  // namespace private_set_intersection::packed

#endif  // PRIVATE_SET_INTERSECTION_CPP_PACKED_MATCH_H_
