//
// Copyright 2020 the authors listed in CONTRIBUTORS.md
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

// Node-API (N-API) binding for the PSI engine, the native counterpart of the
// WebAssembly binding in private_set_intersection/javascript/cpp/. It exports
// the packed P-384 core as `Packed`, defined in packed_napi.cpp, and the
// engine version as `Package.version()`.

#include <memory>
#include <string>

#include "napi.h"
#include "openssl/thread.h"
#include "private_set_intersection/cpp/package.h"
#include "private_set_intersection/napi/packed_napi.h"

namespace {

using ::private_set_intersection::Package;

// The class constructors are stored per environment (SetInstanceData) rather
// than in file-scope statics so the addon is context-aware: a Node
// worker_thread that loads the addon gets its own constructors and the addon
// can be safely unloaded.
struct AddonData {
  private_set_intersection::napi::PackedConstructors packed;
};

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  auto data = std::make_unique<AddonData>();
  Napi::Object packed =
      private_set_intersection::napi::InitPacked(env, data->packed);
  // Release only once SetInstanceData has taken ownership, so AddonData (and
  // its constructor references) is not leaked if that call itself throws.
  env.SetInstanceData<AddonData>(data.get());
  data.release();

  // Drain BoringSSL's per-thread crypto state at environment teardown, while
  // the addon's code is still mapped. On first crypto use BoringSSL lazily
  // registers a thread-exit destructor (a pthread-key / TLS-callback whose code
  // lives in this addon) to free that thread's state (error queue, RAND). At
  // worker_threads teardown Node dlcloses a worker-loaded addon BEFORE the
  // worker's OS thread exits, so that destructor would fire against unmapped
  // code -- SIGSEGV at worker.terminate() whenever a crypto op ran on the
  // worker (freeing the wrapper via .delete() does not help; the thread-local
  // is on a different axis). The main thread is unaffected: the addon is never
  // unloaded there. OPENSSL_thread_stop() -- added to BoringSSL by
  // patches/boringssl_openssl_thread_stop.patch, since upstream has no public
  // drain API -- frees the state now and clears the thread-exit registration;
  // this env cleanup hook runs it on the worker's own thread before the addon
  // is unloaded.
  //
  // The Linux addons are linked to stay in memory (tools/addon.cmake), which
  // also prevents this crash, so worker-teardown-validation.mjs cannot show a
  // lost drain in one. Measured 2027-01-02 on linux-arm64 glibc with the drain
  // removed: every case passes in an addon that stays loaded, and the first
  // crypto op crashes one that is unloaded. The drain stays: the macOS and
  // Windows addons have no such link option.
  //
  // Keep this in an env cleanup hook; do NOT relocate it into the
  // SetInstanceData finalizer to make it "run last". Node finalizes instance
  // data interleaved with the ObjectWrap finalizers, not strictly after them
  // (nodejs/node 08e09eca34), and no N-API hook is guaranteed to run after
  // those finalizers. This drain is therefore last-touch only because the
  // packed key and match destructors merely free BoringSSL objects and never
  // touch its per-thread state -- which would re-arm the thread-exit
  // destructor after the drain.
  //
  // Scope: this drains BoringSSL's per-thread state only. Two other thread-exit
  // routines would be called after an unload, and only the link option covers
  // them:
  // - The C++ runtime in the Linux prebuilds registers its own the first time
  //   anything in the addon throws, even when the addon catches it. On glibc
  //   an unloaded prebuild then crashes as the worker ends, drain or not.
  // - Abseil registers one for its per-thread identity, dormant in shipped
  //   builds: the path that arms it (a contended absl::Mutex under Abseil's
  //   DEBUG deadlock check) is compiled out under NDEBUG.
  //
  // Node aborts on a second hook with the same function and argument in one
  // environment, so the argument is this load's napi_env, distinct for each
  // load of the addon there. The drain is safe to run once per load.
  napi_add_env_cleanup_hook(
      env, [](void*) { ::OPENSSL_thread_stop(); }, static_cast<napi_env>(env));

  Napi::Object package = Napi::Object::New(env);
  package.Set(
      "version", Napi::Function::New(env, [](const Napi::CallbackInfo& info) {
        return Napi::String::New(info.Env(), std::string(Package::kVersion));
      }));
  exports.Set("Package", package);
  exports.Set("Packed", packed);

  return exports;
}

}  // namespace

namespace private_set_intersection::napi {

PackedConstructors& GetPackedConstructors(Napi::Env env) {
  return env.GetInstanceData<AddonData>()->packed;
}

}  // namespace private_set_intersection::napi

NODE_API_MODULE(psi_native, Init)
