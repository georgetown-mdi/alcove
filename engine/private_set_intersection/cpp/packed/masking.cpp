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

#include "private_set_intersection/cpp/packed/masking.h"

#include <algorithm>
#include <atomic>
#include <cstring>
#include <numeric>
#include <utility>
#include <vector>

#include "absl/strings/str_cat.h"
#include "openssl/bn.h"
#include "openssl/ec.h"
#include "openssl/err.h"
#include "private_set_intersection/cpp/progress.h"

#if !defined(__EMSCRIPTEN__)
#include <thread>
#endif

namespace private_set_intersection::packed {
namespace {

// One thread's scratch for a whole call: the library's context, an input
// point and one product point a batch slot, made once and reused for every
// batch of the thread's slice. EC_POINT_free clears each point it frees.
class Worker {
 public:
  static absl::StatusOr<Worker> Create(const MaskingKey& key,
                                       std::size_t batch_size) {
    const EC_GROUP* group = key.suite().group();
    Worker worker(key, group);
    worker.ctx_.reset(BN_CTX_new());
    worker.input_.reset(EC_POINT_new(group));
    bool allocated = worker.ctx_ != nullptr && worker.input_ != nullptr;
    for (std::size_t i = 0; allocated && i < batch_size; ++i) {
      worker.products_.emplace_back(EC_POINT_new(group));
      worker.batch_.push_back(worker.products_.back().get());
      allocated = worker.batch_.back() != nullptr;
    }
    if (!allocated) {
      return absl::ResourceExhaustedError(
          "could not allocate the masking scratch");
    }
    return worker;
  }

  // Sets batch slot `slot` to k x H(value).
  absl::Status Mask(const uint8_t* value, std::size_t length,
                    std::size_t slot) {
    static const uint8_t kEmpty[1] = {0};
    const Suite& suite = key_->suite();
    const auto* tag =
        reinterpret_cast<const uint8_t*>(suite.domain_separation_tag.data());
    if (!suite.hash_to_curve(group_, input_.get(), tag,
                             suite.domain_separation_tag.size(),
                             length == 0 ? kEmpty : value, length)) {
      return absl::InternalError("could not hash a value to the curve");
    }
    return Multiply(slot);
  }

  // Sets batch slot `slot` to k x the point, which is element `index` of the
  // input named `input_name`.
  absl::Status ReMask(const uint8_t* point, absl::string_view input_name,
                      std::size_t index, std::size_t slot) {
    const Suite& suite = key_->suite();
    // SEC 1 compressed form only: oct2point also takes the uncompressed form.
    if ((point[0] != 0x02 && point[0] != 0x03) ||
        !EC_POINT_oct2point(group_, input_.get(), point, suite.point_bytes,
                            ctx_.get())) {
      return absl::InvalidArgumentError(absl::StrCat(
          input_name, " element ", index, " is not a canonical compressed ",
          suite.curve_name, " point"));
    }
    return Multiply(slot);
  }

  // Writes slots 0 to count-1 to `out` as compressed points, with one field
  // inversion for them all (patches/boringssl_point2oct_batch.patch). The
  // library refuses the batch if any slot is the point at infinity.
  absl::Status EncodeBatch(std::size_t count, uint8_t* out) {
    const std::size_t point_bytes = key_->suite().point_bytes;
    if (!EC_POINT_point2oct_batch(group_, batch_.data(), count,
                                  POINT_CONVERSION_COMPRESSED, out,
                                  count * point_bytes)) {
      return absl::InternalError("could not encode a batch of points");
    }
    return absl::OkStatus();
  }

 private:
  Worker(const MaskingKey& key, const EC_GROUP* group)
      : key_(&key), group_(group) {}

  absl::Status Multiply(std::size_t slot) {
    if (!EC_POINT_mul(group_, products_[slot].get(), nullptr, input_.get(),
                      key_->scalar(), ctx_.get())) {
      return absl::InternalError("could not multiply a point");
    }
    return absl::OkStatus();
  }

  const MaskingKey* key_;
  const EC_GROUP* group_;
  bssl::UniquePtr<BN_CTX> ctx_;
  bssl::UniquePtr<EC_POINT> input_;
  std::vector<bssl::UniquePtr<EC_POINT>> products_;
  std::vector<const EC_POINT*> batch_;
};

// Applies `element` to indices 0 to n-1, splitting the range into one
// contiguous slice a thread, and encodes each finished batch into its points
// of `out`. A thread whose next batch starts past the lowest failure so far
// stops, and every thread before the one holding that failure runs its slice
// to the end, so the status returned is always the one for the lowest failing
// index; a batch the encode refuses fails at the batch's first index. Each
// finished batch adds to options.progress, which the caller resets.
template <typename ElementFn>
absl::Status RunInBatches(const MaskingKey& key, std::size_t n, uint8_t* out,
                          const MaskingOptions& options,
                          const ElementFn& element) {
  if (n == 0) return absl::OkStatus();

  const std::size_t threads = ThreadCountFor(n, options.max_threads);
  std::vector<std::pair<std::size_t, std::size_t>> slices(threads);
  const std::size_t base = n / threads;
  const std::size_t remainder = n % threads;
  std::size_t start = 0;
  for (std::size_t t = 0; t < threads; ++t) {
    const std::size_t length = base + (t < remainder ? 1 : 0);
    slices[t] = {start, start + length};
    start += length;
  }

  std::atomic<std::size_t> lowest_failure{n};
  std::vector<absl::Status> slice_status(threads);
  const auto fail = [&](std::size_t t, std::size_t index,
                        absl::Status status) noexcept {
    ERR_clear_error();
    slice_status[t] = std::move(status);
    std::size_t seen = lowest_failure.load(std::memory_order_relaxed);
    while (index < seen && !lowest_failure.compare_exchange_weak(
                               seen, index, std::memory_order_relaxed)) {
    }
  };

  const std::size_t point_bytes = key.suite().point_bytes;
  const auto work_slice = [&](std::size_t t, std::size_t& index) {
    absl::StatusOr<Worker> worker = Worker::Create(
        key, std::min(kBatchSize, slices[t].second - slices[t].first));
    if (!worker.ok()) {
      fail(t, index, worker.status());
      return;
    }
    for (std::size_t begin = slices[t].first; begin < slices[t].second;
         begin += kBatchSize) {
      if (lowest_failure.load(std::memory_order_relaxed) < begin) return;
      const std::size_t end = std::min(begin + kBatchSize, slices[t].second);
      for (index = begin; index < end; ++index) {
        absl::Status status = element(*worker, index, index - begin);
        if (!status.ok()) {
          fail(t, index, std::move(status));
          return;
        }
      }
      absl::Status status =
          worker->EncodeBatch(end - begin, out + begin * point_bytes);
      if (!status.ok()) {
        fail(t, begin, std::move(status));
        return;
      }
      AddProgress(options.progress, static_cast<int32_t>(end - begin));
    }
  };

#if defined(__EMSCRIPTEN__)
  std::size_t index = 0;
  work_slice(0, index);
#else
  // Made before any thread starts, so a slice's handler copies it, which
  // takes no heap memory: an exception leaving the handler would end the
  // process from a spawned thread, or unwind past the threads still running.
  const absl::Status thread_failed =
      absl::ResourceExhaustedError("a masking thread failed");
  const auto run_slice = [&](std::size_t t) noexcept {
    std::size_t index = slices[t].first;
    bool threw = false;
    try {
      work_slice(t, index);
    } catch (...) {
      threw = true;
    }
    if (threw) fail(t, index, thread_failed);
  };

  std::vector<std::thread> spawned;
  std::size_t next = 1;
  try {
    spawned.reserve(threads - 1);
    for (; next < threads; ++next) spawned.emplace_back(run_slice, next);
  } catch (...) {
    // Spawning can fail under thread pressure; the calling thread runs the
    // slices that did not start, and the output is the same.
  }
  run_slice(0);
  for (std::size_t t = next; t < threads; ++t) run_slice(t);
  for (std::thread& thread : spawned) thread.join();
#endif

  for (absl::Status& status : slice_status) {
    if (!status.ok()) return std::move(status);
  }
  return absl::OkStatus();
}

}  // namespace

std::size_t ThreadCountFor(std::size_t n, std::size_t max_threads) {
#if defined(__EMSCRIPTEN__)
  return 1;
#else
  std::size_t limit = max_threads;
  if (limit == 0) {
    const unsigned hardware = std::thread::hardware_concurrency();
    limit = hardware == 0 ? 1 : hardware;
  }
  const std::size_t batches = (n + kBatchSize - 1) / kBatchSize;
  return std::max<std::size_t>(1, std::min(limit, batches));
#endif
}

absl::Status MaskValues(const MaskingKey& key, absl::Span<const uint8_t> values,
                        absl::Span<const uint32_t> offsets,
                        absl::Span<uint8_t> out,
                        const MaskingOptions& options) {
  const std::size_t point_bytes = key.suite().point_bytes;
  if (offsets.empty()) {
    return absl::InvalidArgumentError(
        "masking N values takes N + 1 offsets, and none were given");
  }
  const std::size_t n = offsets.size() - 1;
  if (n > kMaxElements) {
    return absl::InvalidArgumentError(
        absl::StrCat("a mask call takes at most ", kMaxElements, " values"));
  }
  for (std::size_t i = 0; i < n; ++i) {
    if (offsets[i] > offsets[i + 1]) {
      return absl::InvalidArgumentError(
          absl::StrCat("value offset ", i + 1, " is below offset ", i));
    }
  }
  if (offsets[n] > values.size()) {
    return absl::InvalidArgumentError(
        absl::StrCat("the last value offset, ", offsets[n],
                     ", is past the values' ", values.size(), " bytes"));
  }
  if (!IsExactlyPoints<std::size_t>(out.size(), n, point_bytes)) {
    return absl::InvalidArgumentError(
        absl::StrCat("masking ", n, " values writes ", n, " points of ",
                     point_bytes, " bytes, not ", out.size(), " bytes"));
  }
  ResetProgress(options.progress);
  return RunInBatches(key, n, out.data(), options,
                      [&](Worker& worker, std::size_t i, std::size_t slot) {
                        return worker.Mask(values.data() + offsets[i],
                                           offsets[i + 1] - offsets[i], slot);
                      });
}

namespace {

absl::Status ReMaskRange(const MaskingKey& key,
                         absl::Span<const uint8_t> points,
                         absl::Span<uint8_t> out, std::size_t first_index,
                         absl::string_view input_name,
                         const MaskingOptions& options, bool reset_progress) {
  const Suite& suite = key.suite();
  const std::size_t point_bytes = suite.point_bytes;
  if (points.size() % point_bytes != 0) {
    return absl::InvalidArgumentError(absl::StrCat(
        "re-mask input is ", points.size(), " bytes, not a whole number of ",
        point_bytes, "-byte ", suite.curve_name, " points"));
  }
  const std::size_t n = points.size() / point_bytes;
  if (n > kMaxElements) {
    return absl::InvalidArgumentError(
        absl::StrCat("a re-mask call takes at most ", kMaxElements, " points"));
  }
  if (out.size() != points.size()) {
    return absl::InvalidArgumentError(
        absl::StrCat("re-masking ", n, " points writes ", points.size(),
                     " bytes, not ", out.size()));
  }
  if (reset_progress) ResetProgress(options.progress);
  return RunInBatches(key, n, out.data(), options,
                      [&](Worker& worker, std::size_t i, std::size_t slot) {
                        return worker.ReMask(points.data() + i * point_bytes,
                                             input_name, first_index + i, slot);
                      });
}

}  // namespace

absl::Status ReMaskPoints(const MaskingKey& key,
                          absl::Span<const uint8_t> points,
                          absl::Span<uint8_t> out,
                          const MaskingOptions& options) {
  return ReMaskRange(key, points, out, 0, "re-mask input", options,
                     /*reset_progress=*/true);
}

absl::Status ReMaskPointsOfStream(const MaskingKey& key,
                                  absl::Span<const uint8_t> points,
                                  absl::Span<uint8_t> out,
                                  std::size_t first_index,
                                  absl::string_view input_name,
                                  const MaskingOptions& options) {
  return ReMaskRange(key, points, out, first_index, input_name, options,
                     /*reset_progress=*/false);
}

absl::Status SortPoints(const Suite& suite, absl::Span<uint8_t> points,
                        absl::Span<uint32_t> permutation) {
  const std::size_t point_bytes = suite.point_bytes;
  if (points.size() % point_bytes != 0) {
    return absl::InvalidArgumentError(absl::StrCat(
        "sort input is ", points.size(), " bytes, not a whole number of ",
        point_bytes, "-byte ", suite.curve_name, " points"));
  }
  const std::size_t n = points.size() / point_bytes;
  if (n > kMaxElements) {
    return absl::InvalidArgumentError(
        absl::StrCat("a sort call takes at most ", kMaxElements, " points"));
  }
  if (permutation.size() != n) {
    return absl::InvalidArgumentError(
        absl::StrCat("sorting ", n, " points writes ", n,
                     " permutation entries, not ", permutation.size()));
  }

  uint8_t* const data = points.data();
  const auto point = [&](std::size_t i) { return data + i * point_bytes; };
  std::iota(permutation.begin(), permutation.end(), uint32_t{0});
  std::sort(permutation.begin(), permutation.end(),
            [&](uint32_t a, uint32_t b) {
              const int order = std::memcmp(point(a), point(b), point_bytes);
              return order != 0 ? order < 0 : a < b;
            });

  // Apply the permutation in place, one cycle at a time: position j takes
  // the point at permutation[j], and the cycle's first point waits in `held`.
  std::vector<bool> placed(n, false);
  std::vector<uint8_t> held(point_bytes);
  for (std::size_t first = 0; first < n; ++first) {
    if (placed[first]) continue;
    std::memcpy(held.data(), point(first), point_bytes);
    std::size_t position = first;
    for (;;) {
      placed[position] = true;
      const std::size_t source = permutation[position];
      if (source == first) {
        std::memcpy(point(position), held.data(), point_bytes);
        break;
      }
      std::memcpy(point(position), point(source), point_bytes);
      position = source;
    }
  }
  return absl::OkStatus();
}

}  // namespace private_set_intersection::packed
