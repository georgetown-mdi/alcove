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

// The packed core as the native addon and the WebAssembly module call it,
// free of Node-API so its tests are C++ (docs/notes/psi-p384-data-path.md,
// Engine API). No exception leaves a function here: one from the core or from
// this layer is returned as RESOURCE_EXHAUSTED for std::bad_alloc and INTERNAL
// for any other, with the code alone, since such a status takes no heap
// memory. The WebAssembly build links with exception catching disabled, so
// there an allocation failure aborts the module instead
// (javascript/cpp/packed.cpp).

#ifndef PRIVATE_SET_INTERSECTION_NAPI_PACKED_BINDING_H_
#define PRIVATE_SET_INTERSECTION_NAPI_PACKED_BINDING_H_

#include <cstddef>
#include <cstdint>
#include <initializer_list>
#include <memory>

#include "absl/status/status.h"
#include "absl/status/statusor.h"
#include "absl/strings/string_view.h"
#include "absl/types/span.h"
#include "private_set_intersection/cpp/packed/key.h"
#include "private_set_intersection/cpp/packed/masking.h"
#include "private_set_intersection/cpp/packed/match.h"
#include "private_set_intersection/cpp/packed/suite.h"

namespace private_set_intersection::napi {

// The message of `status`, or for a status with the code alone a fixed one
// for the code.
absl::string_view StatusMessage(const absl::Status& status) noexcept;

// An argument's bytes, named as in its refusals. The core reads an input
// while it writes an output, so no two arguments of a call may overlap.
struct ByteRange {
  std::uintptr_t start;
  std::size_t size;
  absl::string_view name;
};

template <typename T>
ByteRange RangeOf(absl::Span<T> array, absl::string_view name) noexcept {
  return {reinterpret_cast<std::uintptr_t>(array.data()),
          array.size() * sizeof(T), name};
}

// The one element of a progress slot the core writes, or nothing.
ByteRange SlotRange(const int32_t* slot) noexcept;

// INVALID_ARGUMENT "<a> and <b> must not share memory" for the first pair of
// non-empty `ranges`, in order, that overlap.
absl::Status RefuseSharedMemory(
    std::initializer_list<ByteRange> ranges) noexcept;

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

// The addon drives packed::StreamedMatch directly, which returns its own
// refusals and exceptions as a status. This copies a finished match's pairs
// into two caller arrays of exactly result.response_indices.size() entries
// each.
absl::Status CopyMatches(const packed::MatchResult& result,
                         absl::Span<uint32_t> response_indices,
                         absl::Span<uint32_t> setup_indices) noexcept;

}  // namespace private_set_intersection::napi

#endif  // PRIVATE_SET_INTERSECTION_NAPI_PACKED_BINDING_H_
