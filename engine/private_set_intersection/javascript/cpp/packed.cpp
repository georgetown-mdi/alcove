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

// The packed core's five operations in the WebAssembly module
// (docs/notes/psi-p384-data-path.md, Engine API), over buffers in module
// memory that the caller fills and reads in place:
//
//   PackedSuiteP384                                     the suite id, 0
//   PackedAllocateBytes(length)                         -> PackedBytes
//   PackedAllocateIndices(length)                       -> PackedIndices
//   bytes.View(), indices.View()   a Uint8Array or Uint32Array over the buffer
//   PackedGenerateKey(suite)                            -> PackedKey
//   PackedKeyFromBytes(suite, key: Uint8Array)          -> PackedKey
//   PackedSortPoints(suite, points: PackedBytes, permutation: PackedIndices)
//   key.ExportBytes()                                   -> Uint8Array
//   key.MaskValues(values: PackedBytes, offsets: PackedIndices,
//                  out: PackedBytes, progress: PackedIndices | null)
//   key.ReMaskPoints(points: PackedBytes, out: PackedBytes, progress)
//   key.CreateMatch()                                   -> PackedMatch
//   match.AddSetupPiece(bytes: PackedBytes, length)
//   match.SealSetup()
//   match.MatchResponsePiece(bytes: PackedBytes, length, progress)
//   match.Finish(progress)        -> { SetupCount, ResponseCount, MatchCount }
//   match.CopyMatches(responseIndices: PackedIndices, setupIndices)
//
// Each call but View returns { Value, Status } as the native addon's
// `Packed` export does (napi/packed_napi.cpp), through the same
// packed_binding layer. A view is valid until the next call that can
// allocate, which may grow module memory and detach it, or until its buffer
// is deleted, which embind's finalizer does once the handle is collected.
// A piece is the first `length` bytes of its buffer. The progress slot is
// the first entry of an index buffer. A call given one buffer for two of its
// arguments of the same element type is refused. The module runs one thread.
//
// The module links with exception catching disabled, so a C++ allocation
// that throws aborts the module: every later call throws a
// WebAssembly.RuntimeError, which the package's wasm backend reports
// (src/packed/wasm.ts). An allocation the curve library fails is a status,
// RESOURCE_EXHAUSTED, INTERNAL or, for a re-mask point, INVALID_ARGUMENT, and
// leaves the module usable. A buffer's
// data is allocated without throwing and its failure is a RESOURCE_EXHAUSTED
// status. The fixed-size ModuleArray and shared_ptr control block beside it
// use throwing new, so a failure there aborts the module.

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <new>
#include <optional>
#include <string>
#include <utility>

#include "absl/status/status.h"
#include "absl/status/statusor.h"
#include "absl/strings/str_cat.h"
#include "absl/strings/string_view.h"
#include "absl/types/span.h"
#include "emscripten/bind.h"
#include "emscripten/val.h"
#include "openssl/mem.h"
#include "private_set_intersection/cpp/packed/key.h"
#include "private_set_intersection/cpp/packed/masking.h"
#include "private_set_intersection/cpp/packed/match.h"
#include "private_set_intersection/cpp/packed/suite.h"
#include "private_set_intersection/napi/packed_binding.h"

namespace {

namespace binding = private_set_intersection::napi;
using emscripten::val;
using private_set_intersection::packed::MaskingKey;
using private_set_intersection::packed::MaskingOptions;
using private_set_intersection::packed::MatchResult;
using private_set_intersection::packed::StreamedMatch;
using private_set_intersection::packed::Suite;
using private_set_intersection::packed::SuiteId;

// The largest key any suite has, so a key passes through a stack buffer.
constexpr std::size_t kMaxKeyBytes = 64;

// A zeroed buffer of `T` in module memory, as a JavaScript typed array
// starts, so no earlier call's bytes show through a new view. At least one
// element is allocated so the view of an empty buffer still has an address.
template <typename T>
class ModuleArray {
 public:
  static absl::StatusOr<std::shared_ptr<ModuleArray>> Allocate(
      std::size_t length) {
    std::unique_ptr<T[]> data(new (std::nothrow) T[length == 0 ? 1 : length]());
    if (data == nullptr) {
      return absl::Status(absl::StatusCode::kResourceExhausted,
                          absl::string_view());
    }
    return std::shared_ptr<ModuleArray>(
        new ModuleArray(std::move(data), length));
  }

  val View() const {
    return val(emscripten::typed_memory_view(length_, data_.get()));
  }
  std::size_t Length() const { return length_; }
  absl::Span<T> Span() const { return absl::Span<T>(data_.get(), length_); }

 private:
  ModuleArray(std::unique_ptr<T[]> data, std::size_t length)
      : data_(std::move(data)), length_(length) {}

  std::unique_ptr<T[]> data_;
  std::size_t length_;
};

using PackedBytes = ModuleArray<uint8_t>;
using PackedIndices = ModuleArray<uint32_t>;

// The streamed match and, once Finish succeeds, its result. The module runs
// one thread, so a response is unmasked a point at a time (packed/match.h).
struct PackedMatch {
  std::unique_ptr<StreamedMatch> match;
  std::optional<MatchResult> result;
};

val StatusObject(const absl::Status& status) {
  val wire_status = val::object();
  wire_status.set("StatusCode", static_cast<int>(status.raw_code()));
  wire_status.set("Message", std::string(binding::StatusMessage(status)));
  return wire_status;
}

// { Value: value, Status: null }, or { Value: null, Status } on a failure.
val Result(const absl::Status& status, const val& value) {
  val result = val::object();
  if (status.ok()) {
    result.set("Value", value);
    result.set("Status", val::null());
  } else {
    result.set("Value", val::null());
    result.set("Status", StatusObject(status));
  }
  return result;
}

val StatusResult(const absl::Status& status) {
  return Result(status, val::null());
}

template <typename T>
val SharedResult(absl::StatusOr<std::shared_ptr<T>> value) {
  if (!value.ok()) return StatusResult(value.status());
  return Result(absl::OkStatus(), val(*std::move(value)));
}

template <typename T>
val OwnedResult(absl::StatusOr<std::unique_ptr<T>> value) {
  if (!value.ok()) return StatusResult(value.status());
  return Result(absl::OkStatus(), val(std::shared_ptr<T>(*std::move(value))));
}

absl::StatusOr<uint32_t> Uint32Arg(const val& value, absl::string_view what) {
  if (value.isNumber()) {
    const double number = value.as<double>();
    if (number >= 0 && number <= 4294967295.0 && std::floor(number) == number) {
      return static_cast<uint32_t>(number);
    }
  }
  return absl::InvalidArgumentError(
      absl::StrCat(what, " must be an integer from 0 to 4294967295"));
}

absl::StatusOr<const Suite*> SuiteArg(const val& value) {
  absl::StatusOr<uint32_t> id = Uint32Arg(value, "the suite id");
  if (!id.ok()) return id.status();
  return binding::SuiteById(*id);
}

// The first `length` bytes of `bytes`.
absl::StatusOr<absl::Span<const uint8_t>> PieceArg(const PackedBytes& bytes,
                                                   const val& length) {
  absl::StatusOr<uint32_t> used = Uint32Arg(length, "the piece length");
  if (!used.ok()) return used.status();
  if (*used > bytes.Length()) {
    return absl::InvalidArgumentError(absl::StrCat("the piece length, ", *used,
                                                   ", is past the buffer's ",
                                                   bytes.Length(), " bytes"));
  }
  return absl::Span<const uint8_t>(bytes.Span().data(), *used);
}

absl::StatusOr<int32_t*> ProgressArg(const PackedIndices* progress) {
  if (progress == nullptr) return nullptr;
  if (progress->Length() == 0) {
    return absl::InvalidArgumentError("the progress slot has no elements");
  }
  return reinterpret_cast<int32_t*>(progress->Span().data());
}

val KeyResult(absl::StatusOr<std::unique_ptr<MaskingKey>> key) {
  return OwnedResult(std::move(key));
}

val GenerateKey(const val& suite_id) {
  absl::StatusOr<const Suite*> suite = SuiteArg(suite_id);
  if (!suite.ok()) return StatusResult(suite.status());
  return KeyResult(binding::GenerateKey(**suite));
}

// The getter `name` of %TypedArray%.prototype, called on `array`. It reads
// the array's internal slots, so no property or Proxy trap the caller defines
// runs: a JavaScript exception crossing a binding frame leaks module stack.
// The Symbol.toStringTag getter never throws, and the others do not on an
// array it names.
val TypedArrayGetter(const val& array, const val& name) {
  const val object = val::global("Object");
  const val prototype = object.call<val>(
      "getPrototypeOf", val::global("Uint8Array")["prototype"]);
  return object.call<val>("getOwnPropertyDescriptor", prototype, name)["get"]
      .call<val>("call", array);
}

bool IsUint8Array(const val& value) {
  const val type =
      TypedArrayGetter(value, val::global("Symbol")["toStringTag"]);
  return type.isString() && type.as<std::string>() == "Uint8Array";
}

val KeyFromBytes(const val& suite_id, const val& key) {
  absl::StatusOr<const Suite*> suite = SuiteArg(suite_id);
  if (!suite.ok()) return StatusResult(suite.status());
  if (!IsUint8Array(key)) {
    return StatusResult(
        absl::InvalidArgumentError("the key must be a Uint8Array"));
  }
  // Refused before the copy, which throws for a detached array.
  const std::size_t length =
      TypedArrayGetter(key, val("length")).as<std::size_t>();
  if (length != (*suite)->key_bytes) {
    return StatusResult(absl::InvalidArgumentError(
        absl::StrCat("a ", (*suite)->curve_name, " masking key is ",
                     (*suite)->key_bytes, " bytes, not ", length)));
  }
  if (length > kMaxKeyBytes) {
    return StatusResult(
        absl::Status(absl::StatusCode::kInternal, absl::string_view()));
  }
  uint8_t bytes[kMaxKeyBytes];
  val(emscripten::typed_memory_view(length, bytes)).call<void>("set", key);
  val result = KeyResult(
      binding::KeyFromBytes(**suite, absl::MakeConstSpan(bytes, length)));
  OPENSSL_cleanse(bytes, sizeof(bytes));
  return result;
}

val SortPoints(const val& suite_id, PackedBytes& points,
               PackedIndices& permutation) {
  absl::StatusOr<const Suite*> suite = SuiteArg(suite_id);
  if (!suite.ok()) return StatusResult(suite.status());
  return StatusResult(
      binding::SortPoints(**suite, points.Span(), permutation.Span()));
}

val ExportKey(const MaskingKey& key) {
  const std::size_t length = key.suite().key_bytes;
  if (length > kMaxKeyBytes) {
    return StatusResult(
        absl::Status(absl::StatusCode::kInternal, absl::string_view()));
  }
  uint8_t bytes[kMaxKeyBytes];
  const absl::Status status =
      binding::ExportKey(key, absl::MakeSpan(bytes, length));
  val result =
      status.ok()
          ? Result(status,
                   val::global("Uint8Array")
                       .new_(emscripten::typed_memory_view(length, bytes)))
          : StatusResult(status);
  OPENSSL_cleanse(bytes, sizeof(bytes));
  return result;
}

val MaskValues(const MaskingKey& key, PackedBytes& values,
               PackedIndices& offsets, PackedBytes& out,
               PackedIndices* progress) {
  absl::StatusOr<int32_t*> slot = ProgressArg(progress);
  if (!slot.ok()) return StatusResult(slot.status());
  const absl::Status shared = binding::RefuseSharedMemory(
      {binding::RangeOf(values.Span(), "the values"),
       binding::RangeOf(offsets.Span(), "the value offsets"),
       binding::RangeOf(out.Span(), "the output"), binding::SlotRange(*slot)});
  if (!shared.ok()) return StatusResult(shared);
  MaskingOptions options;
  options.progress = *slot;
  return StatusResult(binding::MaskValues(key, values.Span(), offsets.Span(),
                                          out.Span(), options));
}

val ReMaskPoints(const MaskingKey& key, PackedBytes& points, PackedBytes& out,
                 PackedIndices* progress) {
  absl::StatusOr<int32_t*> slot = ProgressArg(progress);
  if (!slot.ok()) return StatusResult(slot.status());
  const absl::Status shared = binding::RefuseSharedMemory(
      {binding::RangeOf(points.Span(), "the points"),
       binding::RangeOf(out.Span(), "the output"), binding::SlotRange(*slot)});
  if (!shared.ok()) return StatusResult(shared);
  MaskingOptions options;
  options.progress = *slot;
  return StatusResult(
      binding::ReMaskPoints(key, points.Span(), out.Span(), options));
}

val CreateMatch(const MaskingKey& key) {
  absl::StatusOr<std::unique_ptr<StreamedMatch>> match =
      StreamedMatch::Create(key, 1);
  if (!match.ok()) return StatusResult(match.status());
  return Result(
      absl::OkStatus(),
      val(std::make_shared<PackedMatch>(PackedMatch{*std::move(match)})));
}

val AddSetupPiece(PackedMatch& match, PackedBytes& bytes, const val& length) {
  absl::StatusOr<absl::Span<const uint8_t>> piece = PieceArg(bytes, length);
  if (!piece.ok()) return StatusResult(piece.status());
  return StatusResult(match.match->AddSetupPiece(*piece));
}

val SealSetup(PackedMatch& match) {
  return StatusResult(match.match->SealSetup());
}

val MatchResponsePiece(PackedMatch& match, PackedBytes& bytes,
                       const val& length, PackedIndices* progress) {
  absl::StatusOr<absl::Span<const uint8_t>> piece = PieceArg(bytes, length);
  if (!piece.ok()) return StatusResult(piece.status());
  absl::StatusOr<int32_t*> slot = ProgressArg(progress);
  if (!slot.ok()) return StatusResult(slot.status());
  const absl::Status shared = binding::RefuseSharedMemory(
      {binding::RangeOf(*piece, "the response piece"),
       binding::SlotRange(*slot)});
  if (!shared.ok()) return StatusResult(shared);
  return StatusResult(match.match->MatchResponsePiece(*piece, *slot));
}

val Finish(PackedMatch& match, PackedIndices* progress) {
  absl::StatusOr<int32_t*> slot = ProgressArg(progress);
  if (!slot.ok()) return StatusResult(slot.status());
  absl::StatusOr<MatchResult> result = match.match->Finish(*slot);
  if (!result.ok()) return StatusResult(result.status());
  match.result.emplace(*std::move(result));
  val counts = val::object();
  counts.set("SetupCount", static_cast<double>(match.result->setup_count));
  counts.set("ResponseCount",
             static_cast<double>(match.result->response_count));
  counts.set("MatchCount",
             static_cast<double>(match.result->response_indices.size()));
  return Result(absl::OkStatus(), counts);
}

val CopyMatches(const PackedMatch& match, PackedIndices& response_indices,
                PackedIndices& setup_indices) {
  if (!match.result.has_value()) {
    return StatusResult(absl::FailedPreconditionError(
        "CopyMatches called before Finish succeeded"));
  }
  const absl::Status shared = binding::RefuseSharedMemory(
      {binding::RangeOf(response_indices.Span(), "the response indices"),
       binding::RangeOf(setup_indices.Span(), "the setup indices")});
  if (!shared.ok()) return StatusResult(shared);
  return StatusResult(binding::CopyMatches(
      *match.result, response_indices.Span(), setup_indices.Span()));
}

}  // namespace

EMSCRIPTEN_BINDINGS(Packed) {
  using emscripten::allow_raw_pointers;

  emscripten::constant("PackedSuiteP384",
                       static_cast<uint32_t>(SuiteId::kP384Sha384SswuRo));

  emscripten::class_<PackedBytes>("PackedBytes")
      .smart_ptr<std::shared_ptr<PackedBytes>>("std::shared_ptr<PackedBytes>")
      .function("View", &PackedBytes::View)
      .function("Length", &PackedBytes::Length);
  emscripten::class_<PackedIndices>("PackedIndices")
      .smart_ptr<std::shared_ptr<PackedIndices>>(
          "std::shared_ptr<PackedIndices>")
      .function("View", &PackedIndices::View)
      .function("Length", &PackedIndices::Length);

  emscripten::function(
      "PackedAllocateBytes", +[](const val& length) {
        absl::StatusOr<uint32_t> count = Uint32Arg(length, "the buffer length");
        if (!count.ok()) return StatusResult(count.status());
        return SharedResult(PackedBytes::Allocate(*count));
      });
  emscripten::function(
      "PackedAllocateIndices", +[](const val& length) {
        absl::StatusOr<uint32_t> count = Uint32Arg(length, "the buffer length");
        if (!count.ok()) return StatusResult(count.status());
        return SharedResult(PackedIndices::Allocate(*count));
      });
  emscripten::function("PackedGenerateKey", &GenerateKey);
  emscripten::function("PackedKeyFromBytes", &KeyFromBytes);
  emscripten::function("PackedSortPoints", &SortPoints);

  emscripten::class_<MaskingKey>("PackedKey")
      .smart_ptr<std::shared_ptr<MaskingKey>>("std::shared_ptr<PackedKey>")
      .function("ExportBytes", &ExportKey)
      .function("MaskValues", &MaskValues, allow_raw_pointers())
      .function("ReMaskPoints", &ReMaskPoints, allow_raw_pointers())
      .function("CreateMatch", &CreateMatch);

  emscripten::class_<PackedMatch>("PackedMatch")
      .smart_ptr<std::shared_ptr<PackedMatch>>("std::shared_ptr<PackedMatch>")
      .function("AddSetupPiece", &AddSetupPiece)
      .function("SealSetup", &SealSetup)
      .function("MatchResponsePiece", &MatchResponsePiece, allow_raw_pointers())
      .function("Finish", &Finish, allow_raw_pointers())
      .function("CopyMatches", &CopyMatches);
}
