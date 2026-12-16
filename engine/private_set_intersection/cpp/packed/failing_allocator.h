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

// A replacement for the global operator new that, once armed, fails a chosen
// allocation, or that one and every later one as a process out of memory
// does. A test binary linking it is native only: a WebAssembly build aborts on
// a failed allocation. BoringSSL allocates with malloc, which it leaves alone.

#ifndef PRIVATE_SET_INTERSECTION_CPP_PACKED_FAILING_ALLOCATOR_H_
#define PRIVATE_SET_INTERSECTION_CPP_PACKED_FAILING_ALLOCATOR_H_

namespace private_set_intersection::packed::test_util {

// What a failed allocation does: a refusal (bad_alloc, or nullptr from the
// nothrow form), or an exception that is no allocation failure, which the
// throwing form raises and the nothrow form never sees.
enum class Fault { kRefuse, kOtherException };

// Fails allocation `at`, counted from this call on every thread, or that one
// and every later one.
void Arm(long at, bool every_later = false, Fault fault = Fault::kRefuse);

void Disarm();

// Whether an allocation failed since the last Arm.
bool AllocationFailed();

// Whether an allocation failed since the last Arm on a thread other than the
// one that called it.
bool AllocationFailedOffArmingThread();

// The allocations counted since the last Arm.
long AllocationsSeen();

}  // namespace private_set_intersection::packed::test_util

#endif  // PRIVATE_SET_INTERSECTION_CPP_PACKED_FAILING_ALLOCATOR_H_
