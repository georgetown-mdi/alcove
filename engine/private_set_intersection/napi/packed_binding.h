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

// The packed core as the native addon calls it, free of Node-API so its
// tests are C++ (docs/notes/psi-p384-data-path.md, Engine API). No exception
// leaves a function here: one from the core or from this layer is returned
// as RESOURCE_EXHAUSTED for std::bad_alloc and INTERNAL for any other, with
// the code alone, since such a status takes no heap memory.

#ifndef PRIVATE_SET_INTERSECTION_NAPI_PACKED_BINDING_H_
#define PRIVATE_SET_INTERSECTION_NAPI_PACKED_BINDING_H_

#include <cstddef>
#include <cstdint>
#include <memory>
#include <vector>

#include "absl/status/status.h"
#include "absl/status/statusor.h"
#include "absl/types/span.h"
#include "private_set_intersection/cpp/packed/key.h"
#include "private_set_intersection/cpp/packed/masking.h"
#include "private_set_intersection/cpp/packed/match.h"
#include "private_set_intersection/cpp/packed/suite.h"

namespace private_set_intersection::napi {

absl::StatusOr<const packed::Suite*> SuiteById(uint32_t id) noexcept;

absl::StatusOr<std::unique_ptr<packed::MaskingKey>> GenerateKey(
    const packed::Suite& suite) noexcept;

absl::StatusOr<std::unique_ptr<packed::MaskingKey>> KeyFromBytes(
    const packed::Suite& suite, absl::Span<const uint8_t> bytes) noexcept;

absl::Status ExportKey(const packed::MaskingKey& key,
                       absl::Span<uint8_t> out) noexcept;

absl::Status MaskValues(const packed::MaskingKey& key,
                        absl::Span<const uint8_t> values,
                        absl::Span<const uint32_t> offsets,
                        absl::Span<uint8_t> out,
                        const packed::MaskingOptions& options) noexcept;

absl::Status ReMaskPoints(const packed::MaskingKey& key,
                          absl::Span<const uint8_t> points,
                          absl::Span<uint8_t> out,
                          const packed::MaskingOptions& options) noexcept;

absl::Status SortPoints(const packed::Suite& suite, absl::Span<uint8_t> points,
                        absl::Span<uint32_t> permutation) noexcept;

// The streamed match, with the response gathered into pieces of
// packed::kUnmaskChunkPoints points: the core unmasks a piece's whole points
// on one thread a batch, so a smaller piece runs on fewer threads. A piece's
// whole chunks are read in place and the rest is copied into a fixed buffer
// of one chunk. A refused response point is reported by the call that
// completes its chunk, or by Finish. After any refusal every later call but
// CopyMatches returns the same status.
class BufferedMatch {
 public:
  // A match unmasking with the inverse of `key`; `max_threads` is as in
  // packed::MaskingOptions.
  static absl::StatusOr<std::unique_ptr<BufferedMatch>> Create(
      const packed::MaskingKey& key, std::size_t max_threads) noexcept;

  BufferedMatch(const BufferedMatch&) = delete;
  BufferedMatch& operator=(const BufferedMatch&) = delete;

  absl::Status AddSetupPiece(absl::Span<const uint8_t> bytes) noexcept;
  absl::Status SealSetup() noexcept;
  // `progress`, when non-null, has each unmasked batch's count added to it.
  absl::Status MatchResponsePiece(absl::Span<const uint8_t> bytes,
                                  int32_t* progress) noexcept;
  // Matches the buffered rest of the response, then frees the setup.
  absl::Status Finish(int32_t* progress) noexcept;

  // After a successful Finish: the counts, and the matched pairs, copied
  // into two arrays of exactly match_count() entries each.
  std::size_t setup_count() const { return result_.setup_count; }
  std::size_t response_count() const { return result_.response_count; }
  std::size_t match_count() const { return result_.response_indices.size(); }
  absl::Status CopyMatches(absl::Span<uint32_t> response_indices,
                           absl::Span<uint32_t> setup_indices) const noexcept;

 private:
  BufferedMatch(std::unique_ptr<packed::StreamedMatch> match,
                std::size_t chunk_bytes);

  template <typename Step>
  absl::Status Run(Step step) noexcept;
  absl::Status MatchResponsePieceImpl(absl::Span<const uint8_t> bytes,
                                      int32_t* progress);
  absl::Status FinishImpl(int32_t* progress);

  std::unique_ptr<packed::StreamedMatch> match_;
  const std::size_t chunk_bytes_;
  // Never above chunk_bytes_, its capacity from Create, so appending to it
  // does not allocate.
  std::vector<uint8_t> pending_;
  absl::Status failure_;
  bool finished_ = false;
  packed::MatchResult result_;
};

}  // namespace private_set_intersection::napi

#endif  // PRIVATE_SET_INTERSECTION_NAPI_PACKED_BINDING_H_
