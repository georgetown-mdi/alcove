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

#include "private_set_intersection/napi/packed_binding.h"

#include <cstring>
#include <new>
#include <utility>

#include "absl/strings/str_cat.h"
#include "absl/strings/string_view.h"

namespace private_set_intersection::napi {
namespace {

using packed::MaskingKey;
using packed::MaskingOptions;
using packed::Suite;

// Runs `call`, which returns a status or a StatusOr. A status with a code and
// no message holds no heap memory, so the handlers allocate nothing.
template <typename Call>
auto CallCore(Call call) noexcept -> decltype(call()) {
#if defined(__EMSCRIPTEN__)
  // WebAssembly builds compile without exceptions (packed_binding.h).
  return call();
#else
  try {
    return call();
  } catch (const std::bad_alloc&) {
    return absl::Status(absl::StatusCode::kResourceExhausted,
                        absl::string_view());
  } catch (...) {
    return absl::Status(absl::StatusCode::kInternal, absl::string_view());
  }
#endif
}

absl::StatusOr<std::unique_ptr<MaskingKey>> OwnKey(
    absl::StatusOr<MaskingKey> key) {
  if (!key.ok()) return key.status();
  return std::make_unique<MaskingKey>(*std::move(key));
}

}  // namespace

absl::string_view StatusMessage(const absl::Status& status) noexcept {
  if (!status.message().empty()) return status.message();
  switch (status.code()) {
    case absl::StatusCode::kResourceExhausted:
      return "the PSI engine could not allocate memory";
    case absl::StatusCode::kInternal:
      return "the PSI engine failed unexpectedly";
    default:
      return "the PSI engine refused the call";
  }
}

ByteRange SlotRange(const int32_t* slot) noexcept {
  return {reinterpret_cast<std::uintptr_t>(slot),
          slot == nullptr ? 0 : sizeof(int32_t), "the progress slot"};
}

absl::Status RefuseSharedMemory(
    std::initializer_list<ByteRange> ranges) noexcept {
  return CallCore([&] {
    for (auto a = ranges.begin(); a != ranges.end(); ++a) {
      for (auto b = a + 1; b != ranges.end(); ++b) {
        if (a->size != 0 && b->size != 0 && a->start < b->start + b->size &&
            b->start < a->start + a->size) {
          return absl::InvalidArgumentError(absl::StrCat(
              a->name, " and ", b->name, " must not share memory"));
        }
      }
    }
    return absl::OkStatus();
  });
}

absl::StatusOr<const Suite*> SuiteById(uint32_t id) noexcept {
  return CallCore(
      [&] { return packed::GetSuite(static_cast<packed::SuiteId>(id)); });
}

absl::StatusOr<std::unique_ptr<MaskingKey>> GenerateKey(
    const Suite& suite) noexcept {
  return CallCore([&] { return OwnKey(MaskingKey::Generate(suite)); });
}

absl::StatusOr<std::unique_ptr<MaskingKey>> KeyFromBytes(
    const Suite& suite, absl::Span<const uint8_t> bytes) noexcept {
  return CallCore([&] { return OwnKey(MaskingKey::FromBytes(suite, bytes)); });
}

absl::Status ExportKey(const MaskingKey& key,
                       absl::Span<uint8_t> out) noexcept {
  return CallCore([&] { return key.ExportBytes(out); });
}

absl::Status MaskValues(const MaskingKey& key, absl::Span<const uint8_t> values,
                        absl::Span<const uint32_t> offsets,
                        absl::Span<uint8_t> out,
                        const MaskingOptions& options) noexcept {
  return CallCore(
      [&] { return packed::MaskValues(key, values, offsets, out, options); });
}

absl::Status ReMaskPoints(const MaskingKey& key,
                          absl::Span<const uint8_t> points,
                          absl::Span<uint8_t> out,
                          const MaskingOptions& options) noexcept {
  return CallCore(
      [&] { return packed::ReMaskPoints(key, points, out, options); });
}

absl::Status SortPoints(const Suite& suite, absl::Span<uint8_t> points,
                        absl::Span<uint32_t> permutation) noexcept {
  return CallCore(
      [&] { return packed::SortPoints(suite, points, permutation); });
}

absl::Status CopyMatches(const packed::MatchResult& result,
                         absl::Span<uint32_t> response_indices,
                         absl::Span<uint32_t> setup_indices) noexcept {
  return CallCore([&] {
    const std::size_t count = result.response_indices.size();
    if (response_indices.size() != count || setup_indices.size() != count) {
      return absl::InvalidArgumentError(absl::StrCat(
          "the match has ", count, " pairs; the arrays hold ",
          response_indices.size(), " and ", setup_indices.size(), " entries"));
    }
    if (count > 0) {
      std::memcpy(response_indices.data(), result.response_indices.data(),
                  count * sizeof(uint32_t));
      std::memcpy(setup_indices.data(), result.setup_indices.data(),
                  count * sizeof(uint32_t));
    }
    return absl::OkStatus();
  });
}

}  // namespace private_set_intersection::napi
