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

// The packed core's Node-API surface, the addon's `Packed` export. Its
// contract is in packed_napi.cpp's header comment.

#ifndef PRIVATE_SET_INTERSECTION_NAPI_PACKED_NAPI_H_
#define PRIVATE_SET_INTERSECTION_NAPI_PACKED_NAPI_H_

#include "napi.h"

namespace private_set_intersection::napi {

// The constructors of the packed classes, kept per environment in the addon's
// instance data, which psi_napi.cpp owns.
struct PackedConstructors {
  Napi::FunctionReference key;
  Napi::FunctionReference match;
};

// Defined by psi_napi.cpp.
PackedConstructors& GetPackedConstructors(Napi::Env env);

// Defines the packed classes into `constructors` and returns the `Packed`
// export.
Napi::Object InitPacked(Napi::Env env, PackedConstructors& constructors);

}  // namespace private_set_intersection::napi

#endif  // PRIVATE_SET_INTERSECTION_NAPI_PACKED_NAPI_H_
