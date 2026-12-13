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

#ifndef PRIVATE_SET_INTERSECTION_CPP_PSI_CLIENT_H_
#define PRIVATE_SET_INTERSECTION_CPP_PSI_CLIENT_H_

#include <cstdint>

#include "absl/status/statusor.h"
#include "absl/types/span.h"
#include "private_join_and_compute/crypto/ec_commutative_cipher.h"
#include "private_set_intersection/cpp/psi_match.h"
#include "private_set_intersection/proto/psi.pb.h"

namespace private_set_intersection {

using absl::StatusOr;

// Client side of a Private Set Intersection protocol. In PSI, two parties
// (client and server) each hold a dataset, and at the end of the protocol the
// client learns the size of the intersection of both datasets, while no party
// learns anything beyond that (cardinality mode).
//
// The protocol works as follows.
//
// 1. Setup phase
//
// The server encrypts all its elements x under a commutative encryption scheme,
// computing `H(x)^s` where `s` is its secret key. The encrypted elements are
// sorted and sent to the client in the `raw` field of a serialized protobuf:
//
//   {
//     "raw": { "encrypted_elements": [ H(x_1)^s, H(x_2)^s, ... ] }
//   }
//
// 2. Client request
//
// The client encrypts all their elements x using the commutative encryption
// scheme, computing H(x)^c, where c is the client's secret key. The encoded
// elements are sent to the server as an array together with a boolean
// reveal_intersection that indicates whether the client wants to learn the
// elements in the intersection or only its size. The payload is sent as a
// serialized protobuf to the client and holds the following form:
//
//
//   {
//     "reveal_intersection": <bool>,
//     "encrypted_elements": [ H(x_1)^c, H(x_2)^c, ... ]
//   }
//
//
// 3. Server response
//
// For each encrypted element `H(x)^c` received from the client, the server
// encrypts it again under the commutative encryption scheme with its secret key
// `s`, computing `(H(x)^c)^s = H(x)^(cs)`. The result is sent back to the
// client as a serialized protobuf holding the following form:
//
//   {
//     "encrypted_elements": [ H(x_1)^(cs), H(x_2)^(cs), ... ]
//   }
//
// If `reveal_intersection` is false, the array is sorted to hide the order of
// entries from the client.
//
// 4. Client computes intersection
//
// The client decrypts each element received from the server's response using
// its secret key `c`, computing `(H(x)^(cs))^(1/c) = H(x)^s`. It then checks if
// each element is present in the setup, and reports the number of matches as
// the intersection size.
class PsiClient {
 public:
  PsiClient() = delete;

  // Creates and returns a new client instance with a fresh private key. If
  // `reveal_intersection` is true, the client learns the elements in the
  // intersection of the two datasets. Otherwise, only the intersection size is
  // learned.
  //
  // Returns INTERNAL if any OpenSSL crypto operations fail.
  static StatusOr<std::unique_ptr<PsiClient>> CreateWithNewKey(
      bool reveal_intersection);

  // Creates and returns a new client instance with the provided private key. If
  // `reveal_intersection` is true, the client learns the elements in the
  // intersection of the two datasets. Otherwise, only the intersection size is
  // learned.
  //
  // WARNING: This function is provided for use in deterministic testing and
  // should be used with caution, since reusing the client key for multiple
  // requests can reveal information about the input sets. If in doubt, use
  // `CreateWithNewKey`.
  //
  // Returns INTERNAL if any OpenSSL crypto operations fail.
  static StatusOr<std::unique_ptr<PsiClient>> CreateFromKey(
      const std::string& key_bytes, bool reveal_intersection);

  // Creates a request protobuf to be serialized and sent to the server. For
  // each input element x, computes H(x)^c, where c is the secret key of
  // ec_cipher_.
  //
  // Returns INTERNAL if encryption fails.
  // `progress`, when non-null, receives the running count of encrypted elements
  // (a UI hint; see progress.h). It never affects the returned request.
  StatusOr<psi_proto::Request> CreateRequest(
      absl::Span<const std::string> inputs, int32_t* progress = nullptr) const;

  // Processes the server's response and returns the intersection of the client
  // and server inputs. Use this function if this instance was created with
  // `reveal_intersection = true`. The first argument, `server_setup`, holds
  // the encrypted server elements and is sent by the server in a setup phase.
  // The second argument, `server_response`, is the response received from the
  // server after sending the result of `CreateRequest`.
  //
  // Note that the intersections are returned in arbitrary order.
  //
  // Returns INVALID_ARGUMENT if any input messages are malformed or the setup
  // is not a Raw data structure, or INTERNAL if decryption fails.
  StatusOr<std::vector<int64_t>> GetIntersection(
      const psi_proto::ServerSetup& server_setup,
      const psi_proto::Response& server_response,
      int32_t* progress = nullptr) const;

  // As `GetIntersection`, but calculates the full mapping between client
  // and server elements.
  //
  // Returns INVALID_ARGUMENT if any input messages are malformed, or INTERNAL
  // if decryption fails.
  StatusOr<std::pair<std::vector<std::size_t>, std::vector<std::size_t>>>
  GetAssociationTable(const psi_proto::ServerSetup& server_setup,
                      const psi_proto::Response& server_response,
                      int32_t* progress = nullptr) const;

  // As `GetIntersection`, but only reveals the size of the intersection. Use
  // this function if this instance was created with `reveal_intersection =
  // false`.
  //
  // Returns INVALID_ARGUMENT if any input messages are malformed, or INTERNAL
  // if decryption fails.
  StatusOr<int64_t> GetIntersectionSize(
      const psi_proto::ServerSetup& server_setup,
      const psi_proto::Response& server_response,
      int32_t* progress = nullptr) const;

  // Starts a match of a Raw server setup against the server's response, both
  // fed as byte windows; see PsiMatch. It decrypts with this instance's key
  // and records the (response, setup) index pairs only if this instance was
  // created with `reveal_intersection = true`. It holds its own copy of the
  // key, so it may outlive this instance.
  //
  // Returns INTERNAL if the key cannot be loaded.
  StatusOr<std::unique_ptr<PsiMatch>> CreateMatch() const;

  // Returns this instance's private key. This key should only be used to create
  // other client instances. DO NOT SEND THIS KEY TO ANY OTHER PARTY!
  std::string GetPrivateKeyBytes() const;

 private:
  explicit PsiClient(
      std::unique_ptr<::private_join_and_compute::ECCommutativeCipher>
          ec_cipher,
      bool reveal_intersection);

  // Processes the `server_response` and returns the indices that are present in
  // `server_setup`. This method is called by
  // GetIntersection and GetIntersectionSize internally.
  StatusOr<std::vector<int64_t>> ProcessResponse(
      const psi_proto::ServerSetup& server_setup,
      const psi_proto::Response& server_response,
      int32_t* progress = nullptr) const;
  StatusOr<std::pair<std::vector<std::size_t>, std::vector<std::size_t>>>
  ProcessResponseForAssociationTable(const psi_proto::ServerSetup& server_setup,
                                     const psi_proto::Response& server_response,
                                     int32_t* progress = nullptr) const;

  std::unique_ptr<::private_join_and_compute::ECCommutativeCipher> ec_cipher_;
  bool reveal_intersection;
};

}  // namespace private_set_intersection

#endif  // PRIVATE_SET_INTERSECTION_CPP_PSI_CLIENT_H_
