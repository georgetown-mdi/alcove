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

// The engine's batched floor (docs/notes/psi-p384-data-path.md, Targets), on
// one thread and, on native, on six. Every benchmark reports `per_element`,
// the seconds an element:
//
// - The mask floor is Hash + Multiply + EncodeBatched, and the re-mask floor
//   is Decode + Multiply + EncodeBatched. Encode is the one-at-a-time encode,
//   so Encode - EncodeBatched is the batching gain.
// - Mask and ReMask are the core's calls; their time above the floor is the
//   engine's overhead the targets bound.
//
// Every benchmark runs over the same 256 inputs, derived from a counter.
//
// The six-thread runs. The primitives run as `<name>/real_time/threads:6`,
// each thread over all 256 inputs. BM_MaskSixThreads and BM_ReMaskSixThreads
// are one core call each, split by the engine's own max_threads.
//
// What `per_element` means there: Google Benchmark sums the counter, the
// iterations and the time over the T threads, then divides the summed time by
// counter x iterations. With 256 set by each thread that is
//   (T x t) / (T x 256 x T x i) = t / (256 x T x i)
// for i iterations a thread taking t: elapsed time over the elements all the
// threads finished, not one thread's time an element, which is T times it. So
// it compares directly with the six-thread core calls, whose elapsed time is
// over all their elements, and perfect scaling is a sixth of the one-thread
// figure. It rests on UseRealTime: without it the time is CPU time, and for a
// core call only the calling thread's.
//
// t is the mean over the threads, while a core call ends with its slowest
// thread, so uneven threads count as time above the floor.
// --benchmark_min_time applies to the summed time: 1.5s gives each of six
// threads the 0.25 seconds a one-thread run gets from 0.25s.

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

#include "absl/status/status.h"
#include "absl/strings/str_cat.h"
#include "absl/types/span.h"
#include "benchmark/benchmark.h"
#include "openssl/bn.h"
#include "openssl/ec.h"
#include "private_set_intersection/cpp/packed/key.h"
#include "private_set_intersection/cpp/packed/masking.h"
#include "private_set_intersection/cpp/packed/suite.h"

namespace private_set_intersection::packed {
namespace {

constexpr std::size_t kElements = kBatchSize;

#if !defined(__EMSCRIPTEN__)
constexpr int kThreads = 6;
// Four batches a thread, so starting the threads is a small share of a call.
constexpr std::size_t kThreadedRepeats = 4 * kThreads;
#endif

const Suite& P384() { return **GetSuite(SuiteId::kP384Sha384SswuRo); }

// A fixed key, so the runs on both backends multiply by the same scalar.
const MaskingKey& Key() {
  static const MaskingKey* key = [] {
    std::vector<uint8_t> bytes(P384().key_bytes, 0x5a);
    return new MaskingKey(*MaskingKey::FromBytes(P384(), bytes));
  }();
  return *key;
}

std::vector<std::string> Values() {
  std::vector<std::string> values;
  for (std::size_t i = 0; i < kElements; ++i) {
    values.push_back(absl::StrCat("value-", i));
  }
  return values;
}

void SetPerElement(benchmark::State& state, std::size_t elements = kElements) {
  state.counters["per_element"] =
      benchmark::Counter(static_cast<double>(elements),
                         benchmark::Counter::kIsIterationInvariantRate |
                             benchmark::Counter::kInvert);
}

// The hashed inputs, then the masked points, as EC_POINTs and encoded.
struct Points {
  std::vector<bssl::UniquePtr<EC_POINT>> hashed;
  std::vector<bssl::UniquePtr<EC_POINT>> masked;
  std::vector<const EC_POINT*> masked_views;
  std::vector<uint8_t> masked_bytes;
};

const Points& Fixture() {
  static const Points* points = [] {
    auto* p = new Points;
    const Suite& suite = P384();
    const EC_GROUP* group = suite.group();
    bssl::UniquePtr<BN_CTX> ctx(BN_CTX_new());
    p->masked_bytes.resize(kElements * suite.point_bytes);
    for (const std::string& value : Values()) {
      p->hashed.emplace_back(EC_POINT_new(group));
      p->masked.emplace_back(EC_POINT_new(group));
      suite.hash_to_curve(
          group, p->hashed.back().get(),
          reinterpret_cast<const uint8_t*>(suite.domain_separation_tag.data()),
          suite.domain_separation_tag.size(),
          reinterpret_cast<const uint8_t*>(value.data()), value.size());
      EC_POINT_mul(group, p->masked.back().get(), nullptr,
                   p->hashed.back().get(), Key().scalar(), ctx.get());
      p->masked_views.push_back(p->masked.back().get());
    }
    EC_POINT_point2oct_batch(group, p->masked_views.data(), kElements,
                             POINT_CONVERSION_COMPRESSED,
                             p->masked_bytes.data(), p->masked_bytes.size());
    return p;
  }();
  return *points;
}

void BM_Hash(benchmark::State& state) {
  const Suite& suite = P384();
  const std::vector<std::string> values = Values();
  bssl::UniquePtr<EC_POINT> out(EC_POINT_new(suite.group()));
  for (auto _ : state) {
    for (const std::string& value : values) {
      benchmark::DoNotOptimize(suite.hash_to_curve(
          suite.group(), out.get(),
          reinterpret_cast<const uint8_t*>(suite.domain_separation_tag.data()),
          suite.domain_separation_tag.size(),
          reinterpret_cast<const uint8_t*>(value.data()), value.size()));
    }
  }
  SetPerElement(state);
}
BENCHMARK(BM_Hash);

void BM_Decode(benchmark::State& state) {
  const Suite& suite = P384();
  const Points& points = Fixture();
  bssl::UniquePtr<BN_CTX> ctx(BN_CTX_new());
  bssl::UniquePtr<EC_POINT> out(EC_POINT_new(suite.group()));
  for (auto _ : state) {
    for (std::size_t i = 0; i < kElements; ++i) {
      benchmark::DoNotOptimize(
          EC_POINT_oct2point(suite.group(), out.get(),
                             points.masked_bytes.data() + i * suite.point_bytes,
                             suite.point_bytes, ctx.get()));
    }
  }
  SetPerElement(state);
}
BENCHMARK(BM_Decode);

void BM_Multiply(benchmark::State& state) {
  const Suite& suite = P384();
  const Points& points = Fixture();
  bssl::UniquePtr<BN_CTX> ctx(BN_CTX_new());
  bssl::UniquePtr<EC_POINT> out(EC_POINT_new(suite.group()));
  for (auto _ : state) {
    for (const auto& hashed : points.hashed) {
      benchmark::DoNotOptimize(EC_POINT_mul(suite.group(), out.get(), nullptr,
                                            hashed.get(), Key().scalar(),
                                            ctx.get()));
    }
  }
  SetPerElement(state);
}
BENCHMARK(BM_Multiply);

void BM_Encode(benchmark::State& state) {
  const Suite& suite = P384();
  const Points& points = Fixture();
  bssl::UniquePtr<BN_CTX> ctx(BN_CTX_new());
  std::vector<uint8_t> out(suite.point_bytes);
  for (auto _ : state) {
    for (const auto& masked : points.masked) {
      benchmark::DoNotOptimize(EC_POINT_point2oct(
          suite.group(), masked.get(), POINT_CONVERSION_COMPRESSED, out.data(),
          out.size(), ctx.get()));
    }
  }
  SetPerElement(state);
}
BENCHMARK(BM_Encode);

void BM_EncodeBatched(benchmark::State& state) {
  const Suite& suite = P384();
  const Points& points = Fixture();
  std::vector<uint8_t> out(kElements * suite.point_bytes);
  for (auto _ : state) {
    benchmark::DoNotOptimize(EC_POINT_point2oct_batch(
        suite.group(), points.masked_views.data(), kElements,
        POINT_CONVERSION_COMPRESSED, out.data(), out.size()));
  }
  SetPerElement(state);
}
BENCHMARK(BM_EncodeBatched);

// The core's mask over the inputs `repeats` times, on `threads` threads.
void RunMask(benchmark::State& state, std::size_t repeats,
             std::size_t threads) {
  const std::size_t elements = repeats * kElements;
  if (ThreadCountFor(elements, threads) != threads) {
    state.SkipWithError("the call does not run on the threads asked for");
    return;
  }
  const std::vector<std::string> values = Values();
  std::vector<uint8_t> bytes;
  std::vector<uint32_t> offsets = {0};
  for (std::size_t r = 0; r < repeats; ++r) {
    for (const std::string& value : values) {
      bytes.insert(bytes.end(), value.begin(), value.end());
      offsets.push_back(static_cast<uint32_t>(bytes.size()));
    }
  }
  std::vector<uint8_t> out(elements * P384().point_bytes);
  MaskingOptions options;
  options.max_threads = threads;
  for (auto _ : state) {
    absl::Status status =
        MaskValues(Key(), bytes, offsets, absl::MakeSpan(out), options);
    if (!status.ok()) state.SkipWithError(status.ToString());
  }
  SetPerElement(state, elements);
}

// The core's re-mask over the points `repeats` times, on `threads` threads.
void RunReMask(benchmark::State& state, std::size_t repeats,
               std::size_t threads) {
  const std::size_t elements = repeats * kElements;
  if (ThreadCountFor(elements, threads) != threads) {
    state.SkipWithError("the call does not run on the threads asked for");
    return;
  }
  const std::vector<uint8_t>& points = Fixture().masked_bytes;
  std::vector<uint8_t> input;
  for (std::size_t r = 0; r < repeats; ++r) {
    input.insert(input.end(), points.begin(), points.end());
  }
  std::vector<uint8_t> out(input.size());
  MaskingOptions options;
  options.max_threads = threads;
  for (auto _ : state) {
    absl::Status status =
        ReMaskPoints(Key(), input, absl::MakeSpan(out), options);
    if (!status.ok()) state.SkipWithError(status.ToString());
  }
  SetPerElement(state, elements);
}

void BM_Mask(benchmark::State& state) { RunMask(state, 1, 1); }
BENCHMARK(BM_Mask);

void BM_ReMask(benchmark::State& state) { RunReMask(state, 1, 1); }
BENCHMARK(BM_ReMask);

#if !defined(__EMSCRIPTEN__)
BENCHMARK(BM_Hash)->Threads(kThreads)->UseRealTime();
BENCHMARK(BM_Decode)->Threads(kThreads)->UseRealTime();
BENCHMARK(BM_Multiply)->Threads(kThreads)->UseRealTime();
BENCHMARK(BM_Encode)->Threads(kThreads)->UseRealTime();
BENCHMARK(BM_EncodeBatched)->Threads(kThreads)->UseRealTime();

void BM_MaskSixThreads(benchmark::State& state) {
  RunMask(state, kThreadedRepeats, kThreads);
}
BENCHMARK(BM_MaskSixThreads)->UseRealTime();

void BM_ReMaskSixThreads(benchmark::State& state) {
  RunReMask(state, kThreadedRepeats, kThreads);
}
BENCHMARK(BM_ReMaskSixThreads)->UseRealTime();
#endif

}  // namespace
}  // namespace private_set_intersection::packed
