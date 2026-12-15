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

// The packed masking core: mask, sort and re-mask over one buffer of
// fixed-width points, suite.point_bytes each, in input order. Design and
// targets: docs/notes/psi-p384-data-path.md, Engine API.

#ifndef PRIVATE_SET_INTERSECTION_CPP_PACKED_MASKING_H_
#define PRIVATE_SET_INTERSECTION_CPP_PACKED_MASKING_H_

#include <cstddef>
#include <cstdint>
#include <limits>

#include "absl/status/status.h"
#include "absl/strings/string_view.h"
#include "absl/types/span.h"
#include "private_set_intersection/cpp/packed/key.h"
#include "private_set_intersection/cpp/packed/suite.h"

namespace private_set_intersection::packed {

// Each thread works through its slice in batches of this many elements and
// adds each finished batch to the progress slot.
inline constexpr std::size_t kBatchSize = 256;

// The progress slot is a signed 32-bit count and the permutation holds 32-bit
// indices, so a call takes at most this many elements.
inline constexpr std::size_t kMaxElements =
    static_cast<std::size_t>(std::numeric_limits<int32_t>::max());

struct MaskingOptions {
  // A caller-owned 32-bit slot, reset to zero once the call's arguments are
  // accepted and raised by each finished batch; a call refused on its
  // arguments leaves it unchanged. Null for none (progress.h).
  int32_t* progress = nullptr;
  // The most threads one call uses, 0 for the machine's hardware threads. A
  // WebAssembly build uses one. The output does not depend on it.
  std::size_t max_threads = 0;
};

// Whether `bytes` is exactly `count` points of `point_bytes` each, without
// forming count x point_bytes, which can wrap a 32-bit size_t (WebAssembly).
// The width is a parameter so a 64-bit test can check the 32-bit arithmetic.
template <typename Size>
constexpr bool IsExactlyPoints(Size bytes, Size count, Size point_bytes) {
  return point_bytes != 0 && bytes % point_bytes == 0 &&
         bytes / point_bytes == count;
}

// The number of threads a call over `n` elements runs on: at most
// options.max_threads, and no more than its number of batches.
std::size_t ThreadCountFor(std::size_t n, std::size_t max_threads);

// Masks N values: point i of `out` is k x H(value i), where H is the suite's
// hash to the curve under its tag. Value i is the bytes of `values` from
// offsets[i] to offsets[i + 1], so `offsets` has N + 1 entries, none
// decreasing, the last at most values.size(). `out` is exactly N points and
// does not overlap `values`.
absl::Status MaskValues(const MaskingKey& key, absl::Span<const uint8_t> values,
                        absl::Span<const uint32_t> offsets,
                        absl::Span<uint8_t> out,
                        const MaskingOptions& options = {});

// Re-masks N points: point i of `out` is k x point i of `points`. Refuses the
// call if any input is not a canonical SEC 1 compressed point on the suite's
// curve; the status names the lowest such index, whatever the thread count.
// `out` is exactly points.size() bytes and does not overlap `points`; after a
// refusal its contents are unspecified.
absl::Status ReMaskPoints(const MaskingKey& key,
                          absl::Span<const uint8_t> points,
                          absl::Span<uint8_t> out,
                          const MaskingOptions& options = {});

// ReMaskPoints over the points of a longer input that start at its element
// `first_index`, for an input that arrives in parts. A refusal names the
// element by its index in that input, as "<input_name> element <index>", and
// options.progress is not reset: each finished batch adds to it.
absl::Status ReMaskPointsOfStream(const MaskingKey& key,
                                  absl::Span<const uint8_t> points,
                                  absl::Span<uint8_t> out,
                                  std::size_t first_index,
                                  absl::string_view input_name,
                                  const MaskingOptions& options = {});

// Sorts N points in place into ascending byte order and writes the
// permutation: sorted point j is input point permutation[j]. Equal points keep
// their input order. `permutation` has exactly N entries.
absl::Status SortPoints(const Suite& suite, absl::Span<uint8_t> points,
                        absl::Span<uint32_t> permutation);

}  // namespace private_set_intersection::packed

#endif  // PRIVATE_SET_INTERSECTION_CPP_PACKED_MASKING_H_
