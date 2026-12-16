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

// The packed core's five operations as the addon's `Packed` export
// (docs/notes/psi-p384-data-path.md, Engine API):
//
//   Packed.Suite.P384                                  the suite id, 0
//   Packed.GenerateKey(suite)                          -> PackedKey
//   Packed.KeyFromBytes(suite, key: Uint8Array)        -> PackedKey
//   Packed.SortPoints(suite, points: Uint8Array, permutation: Uint32Array)
//   key.ExportBytes()                                  -> Uint8Array
//   key.MaskValues(values: Uint8Array, offsets: Uint32Array,
//                  out: Uint8Array, progress?, maxThreads?)
//   key.ReMaskPoints(points: Uint8Array, out: Uint8Array, progress?,
//                    maxThreads?)
//   key.CreateMatch(maxThreads?)                       -> PackedMatch
//   match.AddSetupPiece(bytes: Uint8Array)
//   match.SealSetup()
//   match.MatchResponsePiece(bytes: Uint8Array, progress?)
//   match.Finish(progress?)       -> { SetupCount, ResponseCount, MatchCount }
//   match.CopyMatches(responseIndices: Uint32Array, setupIndices: Uint32Array)
//   key.delete(), match.delete()
//
// Each call returns { Value, Status } as the rest of the addon does, Value
// null when the call has no result, and runs synchronously. The caller's
// arrays are read and written in place, and every output array is the
// caller's, sized as packed/masking.h and packed_binding.h state: the
// addon allocates no JavaScript memory that scales with the input. A call
// given two arrays that overlap in memory is refused, and so is an array that
// a SharedArrayBuffer backs where the core's memory safety depends on the
// bytes not changing during the call (MaskValues offsets, SortPoints
// permutation and points), since another thread could change an entry
// meanwhile. `progress` is an Int32Array whose
// first element counts finished points: mask and re-mask first reset it to
// zero, and the match adds to the value it has (packed/match.h).
// `maxThreads` is a thread limit, 0 or absent for the machine's hardware
// threads. Sort sorts `points` in place. An exception from the addon's code
// is a status (packed_binding.h); one from node-addon-api's own wrapper, such
// as a failed allocation, is a JavaScript error, as is any thrown while a
// worker is terminating (the BUILD defines).

#include "private_set_intersection/napi/packed_napi.h"

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <initializer_list>
#include <memory>
#include <new>
#include <optional>
#include <utility>

#include "absl/status/status.h"
#include "absl/status/statusor.h"
#include "absl/strings/str_cat.h"
#include "absl/strings/string_view.h"
#include "absl/types/span.h"
#include "private_set_intersection/cpp/packed/key.h"
#include "private_set_intersection/cpp/packed/masking.h"
#include "private_set_intersection/cpp/packed/match.h"
#include "private_set_intersection/cpp/packed/suite.h"
#include "private_set_intersection/napi/packed_binding.h"

namespace private_set_intersection::napi {
namespace {

using packed::MaskingKey;
using packed::MaskingOptions;
using packed::MatchResult;
using packed::StreamedMatch;
using packed::Suite;

// The message of `status`, or for a status with the code alone
// (packed_binding.h) a fixed one for the code.
absl::string_view MessageOf(const absl::Status& status) {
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

// { Value: value, Status: null }, or { Value: null, Status } on a failure.
// The message is passed by length, so no C++ string is made.
Napi::Value Result(Napi::Env env, const absl::Status& status,
                   Napi::Value value) {
  Napi::Object result = Napi::Object::New(env);
  if (status.ok()) {
    result.Set("Value", value);
    result.Set("Status", env.Null());
    return result;
  }
  result.Set("Value", env.Null());
  Napi::Object wire_status = Napi::Object::New(env);
  wire_status.Set("StatusCode",
                  Napi::Number::New(env, static_cast<int>(status.raw_code())));
  const absl::string_view message = MessageOf(status);
  wire_status.Set("Message",
                  Napi::String::New(env, message.data(), message.size()));
  result.Set("Status", wire_status);
  return result;
}

Napi::Value StatusResult(Napi::Env env, const absl::Status& status) {
  return Result(env, status, env.Null());
}

// Runs a call's body. An exception from the addon's own code becomes a
// status as in packed_binding.h; a Node-API error goes on to node-addon-api.
template <typename Body>
Napi::Value Guarded(Napi::Env env, Body body) {
  try {
    return body();
  } catch (const Napi::Error&) {
    throw;
  } catch (const std::bad_alloc&) {
    return StatusResult(env, absl::Status(absl::StatusCode::kResourceExhausted,
                                          absl::string_view()));
  } catch (...) {
    return StatusResult(
        env, absl::Status(absl::StatusCode::kInternal, absl::string_view()));
  }
}

// The elements of a typed array argument, read and written in place: the
// array stays alive and unmoved for the synchronous call.
template <typename T>
absl::StatusOr<absl::Span<T>> ArrayArg(const Napi::Value& value,
                                       napi_typedarray_type type,
                                       absl::string_view type_name,
                                       absl::string_view what) {
  if (!value.IsTypedArray() ||
      value.As<Napi::TypedArray>().TypedArrayType() != type) {
    return absl::InvalidArgumentError(
        absl::StrCat(what, " must be a ", type_name));
  }
  Napi::TypedArrayOf<T> array = value.As<Napi::TypedArrayOf<T>>();
  return absl::Span<T>(array.Data(), array.ElementLength());
}

absl::StatusOr<absl::Span<uint8_t>> BytesArg(const Napi::Value& value,
                                             absl::string_view what) {
  return ArrayArg<uint8_t>(value, napi_uint8_array, "Uint8Array", what);
}

absl::StatusOr<absl::Span<uint32_t>> IndicesArg(const Napi::Value& value,
                                                absl::string_view what) {
  return ArrayArg<uint32_t>(value, napi_uint32_array, "Uint32Array", what);
}

// Refuses a typed array that a SharedArrayBuffer backs, for an argument the
// core's memory safety depends on no other thread changing during the call.
absl::Status RefuseSharedBuffer(const Napi::Value& array,
                                absl::string_view what) {
  bool unshared = false;
  if (napi_is_arraybuffer(array.Env(),
                          array.As<Napi::TypedArray>().ArrayBuffer(),
                          &unshared) != napi_ok ||
      !unshared) {
    return absl::InvalidArgumentError(
        absl::StrCat(what, " must not be backed by a SharedArrayBuffer"));
  }
  return absl::OkStatus();
}

// An index array whose entries the core reads back as offsets or indices.
absl::StatusOr<absl::Span<uint32_t>> UnsharedIndicesArg(
    const Napi::Value& value, absl::string_view what) {
  absl::StatusOr<absl::Span<uint32_t>> indices = IndicesArg(value, what);
  if (!indices.ok()) return indices;
  const absl::Status unshared = RefuseSharedBuffer(value, what);
  if (!unshared.ok()) return unshared;
  return indices;
}

// A byte array the core orders by comparing its points.
absl::StatusOr<absl::Span<uint8_t>> UnsharedBytesArg(const Napi::Value& value,
                                                     absl::string_view what) {
  absl::StatusOr<absl::Span<uint8_t>> bytes = BytesArg(value, what);
  if (!bytes.ok()) return bytes;
  const absl::Status unshared = RefuseSharedBuffer(value, what);
  if (!unshared.ok()) return unshared;
  return bytes;
}

absl::StatusOr<uint32_t> Uint32Arg(const Napi::Value& value,
                                   absl::string_view what) {
  if (value.IsNumber()) {
    const double number = value.As<Napi::Number>().DoubleValue();
    if (number >= 0 && number <= 4294967295.0 && std::floor(number) == number) {
      return static_cast<uint32_t>(number);
    }
  }
  return absl::InvalidArgumentError(
      absl::StrCat(what, " must be an integer from 0 to 4294967295"));
}

absl::StatusOr<const Suite*> SuiteArg(const Napi::Value& value) {
  absl::StatusOr<uint32_t> id = Uint32Arg(value, "the suite id");
  if (!id.ok()) return id.status();
  return SuiteById(*id);
}

// The first element of an Int32Array, or null when the argument is absent.
absl::StatusOr<int32_t*> ProgressArg(const Napi::Value& value) {
  if (value.IsUndefined() || value.IsNull()) return nullptr;
  absl::StatusOr<absl::Span<int32_t>> slot = ArrayArg<int32_t>(
      value, napi_int32_array, "Int32Array", "the progress slot");
  if (!slot.ok()) return slot.status();
  if (slot->empty()) {
    return absl::InvalidArgumentError("the progress slot has no elements");
  }
  return slot->data();
}

absl::StatusOr<std::size_t> MaxThreadsArg(const Napi::Value& value) {
  if (value.IsUndefined() || value.IsNull()) return 0;
  absl::StatusOr<uint32_t> limit = Uint32Arg(value, "the thread limit");
  if (!limit.ok()) return limit.status();
  return *limit;
}

absl::StatusOr<MaskingOptions> OptionsArgs(const Napi::Value& progress,
                                           const Napi::Value& max_threads) {
  MaskingOptions options;
  absl::StatusOr<int32_t*> slot = ProgressArg(progress);
  if (!slot.ok()) return slot.status();
  options.progress = *slot;
  absl::StatusOr<std::size_t> limit = MaxThreadsArg(max_threads);
  if (!limit.ok()) return limit.status();
  options.max_threads = *limit;
  return options;
}

// An argument's bytes, named as in its refusals. The core reads an input
// while it writes an output, so no two arguments of a call may overlap.
struct ByteRange {
  std::uintptr_t start;
  std::size_t size;
  absl::string_view name;
};

template <typename T>
ByteRange RangeOf(absl::Span<T> array, absl::string_view name) {
  return {reinterpret_cast<std::uintptr_t>(array.data()),
          array.size() * sizeof(T), name};
}

// The one element of a progress slot the core writes, or nothing.
ByteRange SlotRange(const int32_t* slot) {
  return {reinterpret_cast<std::uintptr_t>(slot),
          slot == nullptr ? 0 : sizeof(int32_t), "the progress slot"};
}

absl::Status RefuseSharedMemory(std::initializer_list<ByteRange> ranges) {
  for (auto a = ranges.begin(); a != ranges.end(); ++a) {
    for (auto b = a + 1; b != ranges.end(); ++b) {
      if (a->size != 0 && b->size != 0 && a->start < b->start + b->size &&
          b->start < a->start + a->size) {
        return absl::InvalidArgumentError(
            absl::StrCat(a->name, " and ", b->name, " must not share memory"));
      }
    }
  }
  return absl::OkStatus();
}

absl::Status Deleted(absl::string_view what) {
  return absl::FailedPreconditionError(
      absl::StrCat("the ", what, " has been deleted"));
}

// A new instance of the class `constructor` makes, owning `instance`. The
// External's finalizer frees `instance` if the constructor never takes it.
template <typename T>
Napi::Value WrapInstance(Napi::Env env, Napi::FunctionReference& constructor,
                         std::unique_ptr<T> instance) {
  auto owned = std::make_unique<std::unique_ptr<T>>(std::move(instance));
  Napi::External<std::unique_ptr<T>> external =
      Napi::External<std::unique_ptr<T>>::New(
          env, owned.get(),
          [](Napi::Env, std::unique_ptr<T>* held) { delete held; });
  owned.release();
  return Result(env, absl::OkStatus(), constructor.New({external}));
}

template <typename T>
std::unique_ptr<T> TakeInstance(const Napi::CallbackInfo& info) {
  return std::move(*info[0].As<Napi::External<std::unique_ptr<T>>>().Data());
}

class PackedKeyWrap : public Napi::ObjectWrap<PackedKeyWrap> {
 public:
  static Napi::Function DefineConstructor(Napi::Env env) {
    return DefineClass(
        env, "PackedKey",
        {
            InstanceMethod("ExportBytes", &PackedKeyWrap::ExportBytes),
            InstanceMethod("MaskValues", &PackedKeyWrap::MaskValues),
            InstanceMethod("ReMaskPoints", &PackedKeyWrap::ReMaskPoints),
            InstanceMethod("CreateMatch", &PackedKeyWrap::CreateMatch),
            InstanceMethod("delete", &PackedKeyWrap::Delete),
        });
  }

  explicit PackedKeyWrap(const Napi::CallbackInfo& info)
      : Napi::ObjectWrap<PackedKeyWrap>(info),
        key_(TakeInstance<MaskingKey>(info)) {}

 private:
  Napi::Value ExportBytes(const Napi::CallbackInfo& info);
  Napi::Value MaskValues(const Napi::CallbackInfo& info);
  Napi::Value ReMaskPoints(const Napi::CallbackInfo& info);
  Napi::Value CreateMatch(const Napi::CallbackInfo& info);
  Napi::Value Delete(const Napi::CallbackInfo& info) {
    key_.reset();
    return info.Env().Undefined();
  }

  std::unique_ptr<MaskingKey> key_;
};

class PackedMatchWrap : public Napi::ObjectWrap<PackedMatchWrap> {
 public:
  static Napi::Function DefineConstructor(Napi::Env env) {
    return DefineClass(
        env, "PackedMatch",
        {
            InstanceMethod("AddSetupPiece", &PackedMatchWrap::AddSetupPiece),
            InstanceMethod("SealSetup", &PackedMatchWrap::SealSetup),
            InstanceMethod("MatchResponsePiece",
                           &PackedMatchWrap::MatchResponsePiece),
            InstanceMethod("Finish", &PackedMatchWrap::Finish),
            InstanceMethod("CopyMatches", &PackedMatchWrap::CopyMatches),
            InstanceMethod("delete", &PackedMatchWrap::Delete),
        });
  }

  explicit PackedMatchWrap(const Napi::CallbackInfo& info)
      : Napi::ObjectWrap<PackedMatchWrap>(info),
        match_(TakeInstance<StreamedMatch>(info)) {}

 private:
  Napi::Value AddSetupPiece(const Napi::CallbackInfo& info);
  Napi::Value SealSetup(const Napi::CallbackInfo& info);
  Napi::Value MatchResponsePiece(const Napi::CallbackInfo& info);
  Napi::Value Finish(const Napi::CallbackInfo& info);
  Napi::Value CopyMatches(const Napi::CallbackInfo& info);
  Napi::Value Delete(const Napi::CallbackInfo& info) {
    match_.reset();
    result_.reset();
    return info.Env().Undefined();
  }

  std::unique_ptr<StreamedMatch> match_;
  // Set by a successful Finish.
  std::optional<MatchResult> result_;
};

Napi::Value KeyResult(Napi::Env env,
                      absl::StatusOr<std::unique_ptr<MaskingKey>> key) {
  if (!key.ok()) return StatusResult(env, key.status());
  return WrapInstance(env, GetPackedConstructors(env).key, *std::move(key));
}

Napi::Value GenerateKeyCall(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  return Guarded(env, [&] {
    absl::StatusOr<const Suite*> suite = SuiteArg(info[0]);
    if (!suite.ok()) return StatusResult(env, suite.status());
    return KeyResult(env, GenerateKey(**suite));
  });
}

Napi::Value KeyFromBytesCall(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  return Guarded(env, [&] {
    absl::StatusOr<const Suite*> suite = SuiteArg(info[0]);
    if (!suite.ok()) return StatusResult(env, suite.status());
    absl::StatusOr<absl::Span<uint8_t>> bytes = BytesArg(info[1], "the key");
    if (!bytes.ok()) return StatusResult(env, bytes.status());
    return KeyResult(env, KeyFromBytes(**suite, *bytes));
  });
}

Napi::Value SortPointsCall(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  return Guarded(env, [&] {
    absl::StatusOr<const Suite*> suite = SuiteArg(info[0]);
    if (!suite.ok()) return StatusResult(env, suite.status());
    absl::StatusOr<absl::Span<uint8_t>> points =
        UnsharedBytesArg(info[1], "the points");
    if (!points.ok()) return StatusResult(env, points.status());
    absl::StatusOr<absl::Span<uint32_t>> permutation =
        UnsharedIndicesArg(info[2], "the permutation");
    if (!permutation.ok()) return StatusResult(env, permutation.status());
    const absl::Status shared =
        RefuseSharedMemory({RangeOf(*points, "the points"),
                            RangeOf(*permutation, "the permutation")});
    if (!shared.ok()) return StatusResult(env, shared);
    return StatusResult(env, napi::SortPoints(**suite, *points, *permutation));
  });
}

Napi::Value PackedKeyWrap::ExportBytes(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  return Guarded(env, [&] {
    if (key_ == nullptr) return StatusResult(env, Deleted("key"));
    Napi::Uint8Array out = Napi::Uint8Array::New(env, key_->suite().key_bytes);
    const absl::Status status =
        ExportKey(*key_, absl::MakeSpan(out.Data(), out.ElementLength()));
    return Result(env, status, out);
  });
}

Napi::Value PackedKeyWrap::MaskValues(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  return Guarded(env, [&] {
    if (key_ == nullptr) return StatusResult(env, Deleted("key"));
    absl::StatusOr<absl::Span<uint8_t>> values =
        BytesArg(info[0], "the values");
    if (!values.ok()) return StatusResult(env, values.status());
    absl::StatusOr<absl::Span<uint32_t>> offsets =
        UnsharedIndicesArg(info[1], "the value offsets");
    if (!offsets.ok()) return StatusResult(env, offsets.status());
    absl::StatusOr<absl::Span<uint8_t>> out = BytesArg(info[2], "the output");
    if (!out.ok()) return StatusResult(env, out.status());
    absl::StatusOr<MaskingOptions> options = OptionsArgs(info[3], info[4]);
    if (!options.ok()) return StatusResult(env, options.status());
    const absl::Status shared = RefuseSharedMemory(
        {RangeOf(*values, "the values"), RangeOf(*offsets, "the value offsets"),
         RangeOf(*out, "the output"), SlotRange(options->progress)});
    if (!shared.ok()) return StatusResult(env, shared);
    return StatusResult(
        env, napi::MaskValues(*key_, *values, *offsets, *out, *options));
  });
}

Napi::Value PackedKeyWrap::ReMaskPoints(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  return Guarded(env, [&] {
    if (key_ == nullptr) return StatusResult(env, Deleted("key"));
    absl::StatusOr<absl::Span<uint8_t>> points =
        BytesArg(info[0], "the points");
    if (!points.ok()) return StatusResult(env, points.status());
    absl::StatusOr<absl::Span<uint8_t>> out = BytesArg(info[1], "the output");
    if (!out.ok()) return StatusResult(env, out.status());
    absl::StatusOr<MaskingOptions> options = OptionsArgs(info[2], info[3]);
    if (!options.ok()) return StatusResult(env, options.status());
    const absl::Status shared = RefuseSharedMemory(
        {RangeOf(*points, "the points"), RangeOf(*out, "the output"),
         SlotRange(options->progress)});
    if (!shared.ok()) return StatusResult(env, shared);
    return StatusResult(env,
                        napi::ReMaskPoints(*key_, *points, *out, *options));
  });
}

Napi::Value PackedKeyWrap::CreateMatch(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  return Guarded(env, [&] {
    if (key_ == nullptr) return StatusResult(env, Deleted("key"));
    absl::StatusOr<std::size_t> max_threads = MaxThreadsArg(info[0]);
    if (!max_threads.ok()) return StatusResult(env, max_threads.status());
    absl::StatusOr<std::unique_ptr<StreamedMatch>> match =
        StreamedMatch::Create(*key_, *max_threads);
    if (!match.ok()) return StatusResult(env, match.status());
    return WrapInstance(env, GetPackedConstructors(env).match,
                        *std::move(match));
  });
}

Napi::Value PackedMatchWrap::AddSetupPiece(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  return Guarded(env, [&] {
    if (match_ == nullptr) return StatusResult(env, Deleted("match"));
    absl::StatusOr<absl::Span<uint8_t>> bytes =
        BytesArg(info[0], "the setup piece");
    if (!bytes.ok()) return StatusResult(env, bytes.status());
    return StatusResult(env, match_->AddSetupPiece(*bytes));
  });
}

Napi::Value PackedMatchWrap::SealSetup(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  return Guarded(env, [&] {
    if (match_ == nullptr) return StatusResult(env, Deleted("match"));
    return StatusResult(env, match_->SealSetup());
  });
}

Napi::Value PackedMatchWrap::MatchResponsePiece(
    const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  return Guarded(env, [&] {
    if (match_ == nullptr) return StatusResult(env, Deleted("match"));
    absl::StatusOr<absl::Span<uint8_t>> bytes =
        BytesArg(info[0], "the response piece");
    if (!bytes.ok()) return StatusResult(env, bytes.status());
    absl::StatusOr<int32_t*> progress = ProgressArg(info[1]);
    if (!progress.ok()) return StatusResult(env, progress.status());
    const absl::Status shared = RefuseSharedMemory(
        {RangeOf(*bytes, "the response piece"), SlotRange(*progress)});
    if (!shared.ok()) return StatusResult(env, shared);
    return StatusResult(env, match_->MatchResponsePiece(*bytes, *progress));
  });
}

Napi::Value PackedMatchWrap::Finish(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  return Guarded(env, [&] {
    if (match_ == nullptr) return StatusResult(env, Deleted("match"));
    absl::StatusOr<int32_t*> progress = ProgressArg(info[0]);
    if (!progress.ok()) return StatusResult(env, progress.status());
    absl::StatusOr<MatchResult> result = match_->Finish(*progress);
    if (!result.ok()) return StatusResult(env, result.status());
    result_.emplace(*std::move(result));
    Napi::Object counts = Napi::Object::New(env);
    counts.Set(
        "SetupCount",
        Napi::Number::New(env, static_cast<double>(result_->setup_count)));
    counts.Set(
        "ResponseCount",
        Napi::Number::New(env, static_cast<double>(result_->response_count)));
    counts.Set("MatchCount",
               Napi::Number::New(
                   env, static_cast<double>(result_->response_indices.size())));
    return Result(env, absl::OkStatus(), counts);
  });
}

Napi::Value PackedMatchWrap::CopyMatches(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  return Guarded(env, [&] {
    if (match_ == nullptr) return StatusResult(env, Deleted("match"));
    absl::StatusOr<absl::Span<uint32_t>> response_indices =
        IndicesArg(info[0], "the response indices");
    if (!response_indices.ok()) {
      return StatusResult(env, response_indices.status());
    }
    absl::StatusOr<absl::Span<uint32_t>> setup_indices =
        IndicesArg(info[1], "the setup indices");
    if (!setup_indices.ok()) return StatusResult(env, setup_indices.status());
    if (!result_.has_value()) {
      return StatusResult(env,
                          absl::FailedPreconditionError(
                              "CopyMatches called before Finish succeeded"));
    }
    const absl::Status shared =
        RefuseSharedMemory({RangeOf(*response_indices, "the response indices"),
                            RangeOf(*setup_indices, "the setup indices")});
    if (!shared.ok()) return StatusResult(env, shared);
    return StatusResult(
        env, napi::CopyMatches(*result_, *response_indices, *setup_indices));
  });
}

}  // namespace

Napi::Object InitPacked(Napi::Env env, PackedConstructors& constructors) {
  constructors.key = Napi::Persistent(PackedKeyWrap::DefineConstructor(env));
  constructors.match =
      Napi::Persistent(PackedMatchWrap::DefineConstructor(env));

  Napi::Object packed = Napi::Object::New(env);
  Napi::Object suite = Napi::Object::New(env);
  suite.Set("P384",
            Napi::Number::New(
                env, static_cast<double>(packed::SuiteId::kP384Sha384SswuRo)));
  packed.Set("Suite", suite);
  packed.Set("GenerateKey", Napi::Function::New(env, &GenerateKeyCall));
  packed.Set("KeyFromBytes", Napi::Function::New(env, &KeyFromBytesCall));
  packed.Set("SortPoints", Napi::Function::New(env, &SortPointsCall));
  return packed;
}

}  // namespace private_set_intersection::napi
