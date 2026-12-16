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
#include <cstring>
#include <new>
#include <utility>

#include "absl/strings/str_cat.h"
#include "absl/strings/string_view.h"

namespace private_set_intersection::packed {
namespace {

constexpr std::size_t kSetupBlockPointsLog2 = 14;
constexpr std::size_t kSetupBlockPoints = std::size_t{1}
                                          << kSetupBlockPointsLog2;

// How many response points the match holds before it unmasks them: a whole
// chunk when unmasking can run on more than one thread, else one point.
std::size_t HeldPointsFor(std::size_t max_threads) {
#if defined(__EMSCRIPTEN__)
  return 1;
#else
  return max_threads == 1 ? 1 : kUnmaskChunkPoints;
#endif
}

#if !defined(__EMSCRIPTEN__)
// A status with `code` and no message holds no heap memory, so it is built
// and copied when an allocation has failed.
absl::Status StatusWithoutMessage(absl::StatusCode code) {
  return absl::Status(code, absl::string_view());
}

// `code` with `message`, or `code` alone when the message cannot be built.
absl::Status StatusWithMessage(absl::StatusCode code,
                               absl::string_view message) {
  try {
    return absl::Status(code, message);
  } catch (...) {
    return StatusWithoutMessage(code);
  }
}
#endif

}  // namespace

StreamedMatch::StreamedMatch(MaskingKey unmasking_key, std::size_t max_threads)
    : unmasking_key_(std::move(unmasking_key)),
      point_bytes_(unmasking_key_.suite().point_bytes),
      max_threads_(max_threads),
      held_points_(HeldPointsFor(max_threads)) {}

absl::StatusOr<std::unique_ptr<StreamedMatch>> StreamedMatch::Create(
    const MaskingKey& key, std::size_t max_threads) {
  const auto create = [&]() -> absl::StatusOr<std::unique_ptr<StreamedMatch>> {
    absl::StatusOr<MaskingKey> inverse = key.Inverse();
    if (!inverse.ok()) return inverse.status();
    return std::unique_ptr<StreamedMatch>(
        new StreamedMatch(*std::move(inverse), max_threads));
  };
#if defined(__EMSCRIPTEN__)
  return create();
#else
  try {
    return create();
  } catch (const std::bad_alloc&) {
    return StatusWithMessage(absl::StatusCode::kResourceExhausted,
                             "could not allocate the match");
  } catch (...) {
    return StatusWithMessage(absl::StatusCode::kInternal,
                             "the match failed unexpectedly");
  }
#endif
}

absl::Status StreamedMatch::Fail(absl::Status status) {
  failure_ = status;
  return status;
}

template <typename Step>
auto StreamedMatch::Guarded(Step step) -> decltype(step()) {
#if defined(__EMSCRIPTEN__)
  // WebAssembly builds do not catch exceptions: an allocation failure aborts
  // the module, as it does in the masking core.
  return step();
#else
  try {
    return step();
  } catch (const std::bad_alloc&) {
    return Fail(StatusWithMessage(absl::StatusCode::kResourceExhausted,
                                  "could not allocate the match"));
  } catch (...) {
    return Fail(StatusWithMessage(absl::StatusCode::kInternal,
                                  "the match failed unexpectedly"));
  }
#endif
}

uint8_t* StreamedMatch::SetupPoint(std::size_t index) const {
  return setup_blocks_[index >> kSetupBlockPointsLog2].get() +
         (index & (kSetupBlockPoints - 1)) * point_bytes_;
}

absl::Status StreamedMatch::AddSetupPiece(absl::Span<const uint8_t> bytes) {
  return Guarded([&] { return AddSetupPieceImpl(bytes); });
}

absl::Status StreamedMatch::SealSetup() {
  return Guarded([&] { return SealSetupImpl(); });
}

absl::Status StreamedMatch::MatchResponsePiece(absl::Span<const uint8_t> bytes,
                                               int32_t* progress) {
  return Guarded([&] { return MatchResponsePieceImpl(bytes, progress); });
}

absl::StatusOr<MatchResult> StreamedMatch::Finish(int32_t* progress) {
  return Guarded([&] { return FinishImpl(progress); });
}

absl::Status StreamedMatch::AddSetupPieceImpl(absl::Span<const uint8_t> bytes) {
  if (!failure_.ok()) return failure_;
  if (phase_ != Phase::kSetup) {
    return Fail(
        absl::FailedPreconditionError("AddSetupPiece called after SealSetup"));
  }
  std::size_t at = 0;
  while (at < bytes.size()) {
    if (setup_partial_ == 0) {
      if (setup_count_ >= kMaxElements) {
        return Fail(absl::InvalidArgumentError(
            absl::StrCat("the setup has more than ", kMaxElements, " points")));
      }
      if ((setup_count_ >> kSetupBlockPointsLog2) == setup_blocks_.size()) {
        std::unique_ptr<uint8_t[]> block(
            new (std::nothrow) uint8_t[kSetupBlockPoints * point_bytes_]);
        if (block == nullptr) {
          return Fail(
              absl::ResourceExhaustedError("could not allocate the setup"));
        }
        setup_blocks_.push_back(std::move(block));
      }
    }
    const std::size_t take =
        std::min(point_bytes_ - setup_partial_, bytes.size() - at);
    std::memcpy(SetupPoint(setup_count_) + setup_partial_, bytes.data() + at,
                take);
    setup_partial_ += take;
    at += take;
    if (setup_partial_ == point_bytes_) {
      absl::Status status = AddSetupPoint();
      if (!status.ok()) return Fail(std::move(status));
    }
  }
  return absl::OkStatus();
}

absl::Status StreamedMatch::AddSetupPoint() {
  if (setup_count_ > 0 &&
      std::memcmp(SetupPoint(setup_count_ - 1), SetupPoint(setup_count_),
                  point_bytes_) >= 0) {
    return absl::InvalidArgumentError(absl::StrCat(
        "setup point ", setup_count_, " is not above point ", setup_count_ - 1,
        ": the setup is not strictly ascending"));
  }
  ++setup_count_;
  setup_partial_ = 0;
  return absl::OkStatus();
}

absl::Status StreamedMatch::SealSetupImpl() {
  if (!failure_.ok()) return failure_;
  if (phase_ != Phase::kSetup) {
    return Fail(
        absl::FailedPreconditionError("SealSetup called more than once"));
  }
  if (setup_partial_ != 0) {
    return Fail(absl::InvalidArgumentError(
        absl::StrCat("the setup ends ", setup_partial_, " bytes into a ",
                     point_bytes_, "-byte point")));
  }
  response_held_.resize(held_points_ * point_bytes_);
  unmasked_.resize(kUnmaskChunkPoints * point_bytes_);
  phase_ = Phase::kMatching;
  return absl::OkStatus();
}

std::size_t StreamedMatch::FindInSetup(const uint8_t* point) const {
  std::size_t low = 0;
  std::size_t high = setup_count_;
  while (low < high) {
    const std::size_t middle = low + (high - low) / 2;
    const int order = std::memcmp(SetupPoint(middle), point, point_bytes_);
    if (order == 0) return middle;
    if (order < 0) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return setup_count_;
}

absl::Status StreamedMatch::Unmask(absl::Span<const uint8_t> points,
                                   int32_t* progress) {
  const std::size_t count = points.size() / point_bytes_;
  if (count > kMaxElements - response_count_) {
    return absl::InvalidArgumentError(
        absl::StrCat("the response has more than ", kMaxElements, " points"));
  }
  MaskingOptions options;
  options.progress = progress;
  options.max_threads = max_threads_;
  absl::Status status = ReMaskPointsOfStream(
      unmasking_key_, points, absl::MakeSpan(unmasked_.data(), points.size()),
      response_count_, "response", options);
  if (!status.ok()) return status;
  for (std::size_t i = 0; i < count; ++i) {
    const std::size_t index = FindInSetup(unmasked_.data() + i * point_bytes_);
    if (index == setup_count_) continue;
    AppendMatch(static_cast<uint32_t>(response_count_ + i),
                static_cast<uint32_t>(index));
  }
  response_count_ += count;
  return absl::OkStatus();
}

void StreamedMatch::AppendMatch(uint32_t response_index, uint32_t setup_index) {
  if (response_indices_.size() == response_indices_.capacity() ||
      setup_indices_.size() == setup_indices_.capacity()) {
    const std::size_t grown =
        std::max<std::size_t>(16, 2 * response_indices_.size());
    response_indices_.reserve(grown);
    setup_indices_.reserve(grown);
  }
  response_indices_.push_back(response_index);
  setup_indices_.push_back(setup_index);
}

absl::Status StreamedMatch::MatchResponsePieceImpl(
    absl::Span<const uint8_t> bytes, int32_t* progress) {
  if (!failure_.ok()) return failure_;
  if (phase_ == Phase::kSetup) {
    return Fail(absl::FailedPreconditionError(
        "MatchResponsePiece called before SealSetup"));
  }
  if (phase_ == Phase::kFinished) {
    return Fail(absl::FailedPreconditionError(
        "MatchResponsePiece called after Finish"));
  }
  const std::size_t held_capacity = response_held_.size();
  std::size_t at = 0;
  if (response_held_bytes_ > 0) {
    at = std::min(held_capacity - response_held_bytes_, bytes.size());
    if (at > 0) {
      std::memcpy(response_held_.data() + response_held_bytes_, bytes.data(),
                  at);
    }
    response_held_bytes_ += at;
    if (response_held_bytes_ < held_capacity) return absl::OkStatus();
    response_held_bytes_ = 0;
    absl::Status status = Unmask(response_held_, progress);
    if (!status.ok()) return Fail(std::move(status));
  }
  // Whole groups of held_points_ points are unmasked in place;
  // kUnmaskChunkPoints is a multiple of held_points_, so each call is whole
  // groups too.
  const std::size_t whole = (bytes.size() - at) / held_capacity * held_points_;
  for (std::size_t done = 0; done < whole;) {
    const std::size_t count = std::min(kUnmaskChunkPoints, whole - done);
    absl::Status status =
        Unmask(bytes.subspan(at + done * point_bytes_, count * point_bytes_),
               progress);
    if (!status.ok()) return Fail(std::move(status));
    done += count;
  }
  at += whole * point_bytes_;
  response_held_bytes_ = bytes.size() - at;
  if (response_held_bytes_ > 0) {
    std::memcpy(response_held_.data(), bytes.data() + at, response_held_bytes_);
  }
  return absl::OkStatus();
}

absl::StatusOr<MatchResult> StreamedMatch::FinishImpl(int32_t* progress) {
  if (!failure_.ok()) return failure_;
  if (phase_ == Phase::kSetup) {
    return Fail(
        absl::FailedPreconditionError("Finish called before SealSetup"));
  }
  if (phase_ == Phase::kFinished) {
    return Fail(absl::FailedPreconditionError("Finish called more than once"));
  }
  const std::size_t partial = response_held_bytes_ % point_bytes_;
  const std::size_t whole_bytes = response_held_bytes_ - partial;
  response_held_bytes_ = 0;
  if (whole_bytes > 0) {
    absl::Status status = Unmask(
        absl::MakeConstSpan(response_held_.data(), whole_bytes), progress);
    if (!status.ok()) return Fail(std::move(status));
  }
  if (partial != 0) {
    return Fail(absl::InvalidArgumentError(
        absl::StrCat("the response ends ", partial, " bytes into a ",
                     point_bytes_, "-byte point")));
  }
  MatchResult result;
  result.setup_count = setup_count_;
  result.response_count = response_count_;
  result.response_indices = std::move(response_indices_);
  result.setup_indices = std::move(setup_indices_);
  std::vector<std::unique_ptr<uint8_t[]>>().swap(setup_blocks_);
  std::vector<uint8_t>().swap(unmasked_);
  std::vector<uint8_t>().swap(response_held_);
  phase_ = Phase::kFinished;
  return result;
}

}  // namespace private_set_intersection::packed
