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

#include "private_set_intersection/cpp/packed/failing_allocator.h"

#include <atomic>
#include <cstddef>
#include <cstdlib>
#include <exception>
#include <new>

namespace private_set_intersection::packed::test_util {
namespace {

// The allocation to fail, counted from Arm(); 0 is unarmed.
std::atomic<long> g_fail_at{0};
std::atomic<long> g_seen{0};
std::atomic<bool> g_fired{false};
std::atomic<bool> g_fired_off_arming_thread{false};
std::atomic<bool> g_every_later{false};
std::atomic<Fault> g_fault{Fault::kRefuse};
thread_local bool t_arming_thread = false;

bool ShouldFail() {
  const long at = g_fail_at.load();
  if (at == 0) return false;
  const long seen = g_seen.fetch_add(1) + 1;
  if (g_every_later ? seen < at : seen != at) return false;
  g_fired = true;
  if (!t_arming_thread) g_fired_off_arming_thread = true;
  return true;
}

Fault CurrentFault() { return g_fault.load(); }

// Made with no allocation, so it can be raised with every allocation failing.
class InjectedFault : public std::exception {
 public:
  const char* what() const noexcept override { return "injected"; }
};

}  // namespace

void Arm(long at, bool every_later, Fault fault) {
  t_arming_thread = true;
  g_seen = 0;
  g_fired = false;
  g_fired_off_arming_thread = false;
  g_every_later = every_later;
  g_fault = fault;
  g_fail_at = at;
}

void Disarm() { g_fail_at = 0; }

bool AllocationFailed() { return g_fired.load(); }

bool AllocationFailedOffArmingThread() {
  return g_fired_off_arming_thread.load();
}

long AllocationsSeen() { return g_seen.load(); }

}  // namespace private_set_intersection::packed::test_util

using private_set_intersection::packed::test_util::CurrentFault;
using private_set_intersection::packed::test_util::Fault;
using private_set_intersection::packed::test_util::InjectedFault;
using private_set_intersection::packed::test_util::ShouldFail;

void* operator new(std::size_t size) {
  if (ShouldFail()) {
    if (CurrentFault() == Fault::kOtherException) throw InjectedFault();
    throw std::bad_alloc();
  }
  void* memory = std::malloc(size == 0 ? 1 : size);
  if (memory == nullptr) throw std::bad_alloc();
  return memory;
}

void* operator new[](std::size_t size) { return ::operator new(size); }

void* operator new(std::size_t size, const std::nothrow_t&) noexcept {
  if (CurrentFault() == Fault::kRefuse && ShouldFail()) return nullptr;
  return std::malloc(size == 0 ? 1 : size);
}

void* operator new[](std::size_t size, const std::nothrow_t& tag) noexcept {
  return ::operator new(size, tag);
}

void operator delete(void* memory) noexcept { std::free(memory); }
void operator delete[](void* memory) noexcept { std::free(memory); }
void operator delete(void* memory, std::size_t) noexcept { std::free(memory); }
void operator delete[](void* memory, std::size_t) noexcept {
  std::free(memory);
}
void operator delete(void* memory, const std::nothrow_t&) noexcept {
  std::free(memory);
}
void operator delete[](void* memory, const std::nothrow_t&) noexcept {
  std::free(memory);
}
