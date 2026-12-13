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

#ifndef PRIVATE_SET_INTERSECTION_CPP_PSI_SERVER_H_
#define PRIVATE_SET_INTERSECTION_CPP_PSI_SERVER_H_

#include <cstddef>  // std::size_t
#include <cstdint>  // int32_t
#include <memory>   // std::unique_ptr
#include <vector>   // std::vector

#include "absl/status/statusor.h"
#include "absl/types/span.h"
#include "private_join_and_compute/crypto/ec_commutative_cipher.h"
#include "private_set_intersection/cpp/datastructure/datastructure.h"
#include "private_set_intersection/proto/psi.pb.h"

namespace private_set_intersection {

using absl::StatusOr;

// The server side of a Private Set Intersection protocol. See the documentation
// in PsiClient for a full description of the protocol.
class PsiServer {
 public:
  PsiServer() = delete;

  // Creates and returns a new server instance with a fresh private key. If
  // `reveal_intersection` indicates whether the client should learn the
  // intersection or only its size.
  //
  // Returns INTERNAL if any OpenSSL crypto operations fail.
  static StatusOr<std::unique_ptr<PsiServer>> CreateWithNewKey(
      bool reveal_intersection);

  // Creates and returns a new server instance with the provided private key. If
  // `reveal_intersection` indicates whether the client should learn the
  // intersection or only its size.
  //
  // WARNING: This function is provided for use in deterministic testing and
  // should be used with caution, since reusing the client key for multiple
  // requests can reveal information about the input sets. If in doubt, use
  // `CreateWithNewKey`.
  //
  // Returns INTERNAL if any OpenSSL crypto operations fail.
  static StatusOr<std::unique_ptr<PsiServer>> CreateFromKey(
      const std::string& key_bytes, bool reveal_intersection);

  // Creates a setup message from the server's dataset to be sent to the client.
  // The setup message is a set containing `H(x)^s` for each element `x` in
  // `inputs`, where `s` is the server's secret key. The setup is sent to the
  // client as a serialized protobuf holding the encrypted values sorted, in its
  // `raw` field. `fpr` and `num_client_inputs` are ignored.
  //
  // Returns INVALID_ARGUMENT if `ds` is not DataStructure::Raw, and INTERNAL
  // if encryption fails.
  // `progress`, when non-null, is a caller-owned int32 slot into which the
  // running count of encrypted elements is published (a UI hint; see
  // progress.h). It never affects the returned message.
  StatusOr<psi_proto::ServerSetup> CreateSetupMessage(
      double fpr, int64_t num_client_inputs,
      absl::Span<const std::string> inputs,
      DataStructure ds = DataStructure::Raw,
      std::vector<std::size_t>* sorting_permutation = nullptr,
      int32_t* progress = nullptr) const;

  // Processes a client query and returns the corresponding server response to
  // be sent to the client. For each encrytped element `H(x)^c` in the decoded
  // `client_request`, computes `(H(x)^c)^s = H(X)^(cs)` and returns these as an
  // array inside a protobuf.
  //
  // If `reveal_intersection` == false, the resulting array is sorted, which
  // prevents the client from matching the individual response elements to the
  // ones in the request, ensuring that they can only learn the intersection
  // size but not individual elements in the intersection.
  //
  // Returns INVALID_ARGUMENT if the request is malformed or if
  // reveal_intersection != client_request["reveal_intersection"].
  // `progress`, when non-null, receives the running count of re-encrypted
  // elements (a UI hint; see progress.h).
  StatusOr<psi_proto::Response> ProcessRequest(
      const psi_proto::Request& client_request,
      int32_t* progress = nullptr) const;

  // Returns this instance's private key. This key should only be used to create
  // other server instances. DO NOT SEND THIS KEY TO ANY OTHER PARTY!
  std::string GetPrivateKeyBytes() const;

 private:
  explicit PsiServer(
      std::unique_ptr<::private_join_and_compute::ECCommutativeCipher>
          ec_cipher,
      bool reveal_intersection);

  std::unique_ptr<::private_join_and_compute::ECCommutativeCipher> ec_cipher_;
  bool reveal_intersection;
};

}  // namespace private_set_intersection

#endif  // PRIVATE_SET_INTERSECTION_CPP_PSI_SERVER_H_
