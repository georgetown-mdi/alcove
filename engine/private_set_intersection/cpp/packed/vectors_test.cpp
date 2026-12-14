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

// Known answers for the core: RFC 9380 Appendix J.2.1, RFC 9497 Appendix
// A.4.1, and Alcove's own vectors file, computed by an independent
// TypeScript reference (packages/core/test/psi/p384MaskingReference.ts).

#include <cstdint>
#include <cstdlib>
#include <fstream>
#include <map>
#include <regex>
#include <sstream>
#include <string>
#include <vector>

#include "absl/strings/str_cat.h"
#include "gtest/gtest.h"
#include "openssl/bn.h"
#include "openssl/ec.h"
#include "private_set_intersection/cpp/packed/key.h"
#include "private_set_intersection/cpp/packed/masking.h"
#include "private_set_intersection/cpp/packed/suite.h"
#include "private_set_intersection/cpp/packed/test_util.h"
#include "private_set_intersection/cpp/util/status_matchers.h"

namespace private_set_intersection::packed {
namespace {

using test_util::FromHex;
using test_util::KeyFromHex;
using test_util::MaskAll;
using test_util::MaskOneAtATime;
using test_util::P384;
using test_util::ReMaskAll;
using test_util::ReMaskOneAtATime;
using test_util::ToHex;

// The scalar 1, so that masking a value yields H(value) itself.
constexpr absl::string_view kOneKeyHex =
    "000000000000000000000000000000000000000000000000"
    "000000000000000000000000000000000000000000000001";

// The P-384 suite under another tag, for vectors published under that tag.
Suite P384WithTag(absl::string_view tag) {
  Suite suite = P384();
  suite.domain_separation_tag = tag;
  return suite;
}

std::string Compressed(absl::string_view x_hex, absl::string_view y_hex) {
  const std::vector<uint8_t> y = FromHex(y_hex);
  return absl::StrCat((y.back() & 1) ? "03" : "02", x_hex);
}

TEST(Rfc9380, MatchesAppendixJ21) {
  const Suite suite =
      P384WithTag("QUUX-V01-CS02-with-P384_XMD:SHA-384_SSWU_RO_");
  struct Vector {
    std::string msg;
    absl::string_view x;
    absl::string_view y;
  };
  const std::vector<Vector> vectors = {
      {"",
       "eb9fe1b4f4e14e7140803c1d99d0a93cd823d2b024040f9c067a8eca1f5a2eeac9ad604"
       "973527a356f3fa3aeff0e4d83",
       "0c21708cff382b7f4643c07b105c2eaec2cead93a917d825601e63c8f21f6abd9abc22c"
       "93c2bed6f235954b25048bb1a"},
      {"abc",
       "e02fc1a5f44a7519419dd314e29863f30df55a514da2d655775a81d413003c4d4e7fd59"
       "af0826dfaad4200ac6f60abe1",
       "01f638d04d98677d65bef99aef1a12a70a4cbb9270ec55248c04530d8bc1f8f90f8a6a8"
       "59a7c1f1ddccedf8f96d675f6"},
      {"abcdef0123456789",
       "bdecc1c1d870624965f19505be50459d363c71a699a496ab672f9a5d6b78676400926fb"
       "ceee6fcd1780fe86e62b2aa89",
       "57cf1f99b5ee00f3c201139b3bfe4dd30a653193778d89a0accc5e0f47e46e4e4b85a05"
       "95da29c9494c1814acafe183c"},
      {"q128_" + std::string(128, 'q'),
       "03c3a9f401b78c6c36a52f07eeee0ec1289f178adf78448f43a3850e0456f5dd7f7633d"
       "d31676d990eda32882ab486c0",
       "cc183d0d7bdfd0a3af05f50e16a3f2de4abbc523215bf57c848d5ea662482b8c1f43dc4"
       "53a93b94a8026db58f3f5d878"},
      {"a512_" + std::string(512, 'a'),
       "7b18d210b1f090ac701f65f606f6ca18fb8d081e3bc6cbd937c5604325f1cdea4c15c10"
       "a54ef303aabf2ea58bd9947a4",
       "ea857285a33abb516732915c353c75c576bf82ccc96adb63c094dde580021eddeafd91f"
       "8c0bfee6f636528f3d0c47fd2"},
  };
  PSI_ASSERT_OK_AND_ASSIGN(MaskingKey one, KeyFromHex(suite, kOneKeyHex));
  std::vector<std::string> msgs;
  for (const Vector& v : vectors) msgs.push_back(v.msg);
  PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> hashed, MaskAll(one, msgs));
  for (std::size_t i = 0; i < vectors.size(); ++i) {
    const absl::Span<const uint8_t> point =
        absl::MakeConstSpan(hashed).subspan(i * 49, 49);
    EXPECT_EQ(ToHex(point), Compressed(vectors[i].x, vectors[i].y))
        << "msg of " << vectors[i].msg.size() << " bytes";
  }
  EXPECT_EQ(hashed, MaskOneAtATime(one, msgs));
  PSI_ASSERT_OK_AND_ASSIGN(MaskingKey key, MaskingKey::Generate(suite));
  PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> masked, MaskAll(key, msgs));
  EXPECT_EQ(masked, MaskOneAtATime(key, msgs));
  PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> re_masked,
                           ReMaskAll(key, hashed));
  EXPECT_EQ(re_masked, ReMaskOneAtATime(key, hashed));
}

// OPRF(P-384, SHA-384), mode 0: BlindedElement is Blind x HashToGroup(Input)
// and EvaluationElement is skSm x BlindedElement.
TEST(Rfc9497, MatchesOprfP384Sha384Vectors) {
  // The tag holds a zero byte, and the suite keeps only a view of it.
  static const std::string kTag("HashToGroup-OPRFV1-\x00-P384-SHA384", 32);
  const Suite suite = P384WithTag(kTag);
  PSI_ASSERT_OK_AND_ASSIGN(
      MaskingKey blind,
      KeyFromHex(suite,
                 "504650f53df8f16f6861633388936ea23338fa65ec36e0290022b48eb5628"
                 "89d89dbfa691d1cde91517fa222ed7ad364"));
  PSI_ASSERT_OK_AND_ASSIGN(
      MaskingKey server,
      KeyFromHex(suite,
                 "dfe7ddc41a4646901184f2b432616c8ba6d452f9bcd0c4f75a5150ef2b2ed"
                 "02ef40b8b92f60ae591bcabd72a6518f188"));
  struct Vector {
    absl::string_view input;
    absl::string_view blinded;
    absl::string_view evaluated;
  };
  const std::vector<Vector> vectors = {
      {"00",
       "02a36bc90e6db34096346eaf8b7bc40ee1113582155ad3797003ce614c835a874343701"
       "d3f2debbd80d97cbe45de6e5f1f",
       "03af2a4fc94770d7a7bf3187ca9cc4faf3732049eded2442ee50fbddda58b70ae299936"
       "6f72498cdbc43e6f2fc184afe30"},
      {"5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a",
       "02def6f418e3484f67a124a2ce1bfb19de7a4af568ede6a1ebb2733882510ddd43d05f2"
       "b1ab5187936a55e50a847a8b900",
       "034e9b9a2960b536f2ef47d8608b21597ba400d5abfa1825fd21c36b75f927f396bf371"
       "6c96129d1fa4a77fa1d479c8d7b"},
  };
  for (const Vector& v : vectors) {
    const std::vector<uint8_t> input = FromHex(v.input);
    const std::vector<std::string> values = {
        std::string(input.begin(), input.end())};
    PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> blinded,
                             MaskAll(blind, values));
    EXPECT_EQ(ToHex(blinded), v.blinded);
    EXPECT_EQ(blinded, MaskOneAtATime(blind, values));
    PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> evaluated,
                             ReMaskAll(server, FromHex(v.blinded)));
    EXPECT_EQ(ToHex(evaluated), v.evaluated);
    EXPECT_EQ(evaluated, ReMaskOneAtATime(server, FromHex(v.blinded)));
  }
}

std::string VectorsFilePath() {
#if defined(__EMSCRIPTEN__)
  // The WebAssembly build embeds the file at this path
  // (private_set_intersection/javascript/cpp/BUILD, packed_tests.js).
  return "/testdata/psi-p384-masking-vectors.json";
#else
  const char* runfiles = std::getenv("TEST_SRCDIR");
  const char* workspace = std::getenv("TEST_WORKSPACE");
  EXPECT_NE(runfiles, nullptr);
  EXPECT_NE(workspace, nullptr);
  if (runfiles == nullptr || workspace == nullptr) return "";
  return absl::StrCat(runfiles, "/", workspace,
                      "/private_set_intersection/cpp/packed/testdata/"
                      "psi-p384-masking-vectors.json");
#endif
}

std::string ReadVectorsFile() {
  std::ifstream file(VectorsFilePath(), std::ios::binary);
  EXPECT_TRUE(file.is_open());
  std::stringstream contents;
  contents << file.rdbuf();
  return contents.str();
}

using Record = std::map<std::string, std::string>;

// The file's objects are flat string fields, so each record is read as the
// run of "key": "value" pairs from one `first_key` to the next.
std::vector<Record> ReadRecords(const std::string& section,
                                const std::string& first_key) {
  static const std::regex kField(R"re("(\w+)"\s*:\s*"((?:[^"\\]|\\.)*)")re");
  std::vector<Record> records;
  for (auto it = std::sregex_iterator(section.begin(), section.end(), kField);
       it != std::sregex_iterator(); ++it) {
    const std::string key = (*it)[1];
    if (key == first_key) records.emplace_back();
    if (!records.empty()) records.back()[key] = (*it)[2];
  }
  return records;
}

class VectorsFile : public ::testing::Test {
 protected:
  void SetUp() override {
    const std::string contents = ReadVectorsFile();
    const std::size_t vectors_at = contents.find("\"vectors\"");
    const std::size_t refusals_at = contents.find("\"refusals\"");
    ASSERT_NE(vectors_at, std::string::npos);
    ASSERT_NE(refusals_at, std::string::npos);
    ASSERT_LT(vectors_at, refusals_at);
    vectors_ = ReadRecords(
        contents.substr(vectors_at, refusals_at - vectors_at), "maskingKeyHex");
    refusals_ = ReadRecords(contents.substr(refusals_at), "name");
    ASSERT_FALSE(vectors_.empty());
    ASSERT_FALSE(refusals_.empty());
  }

  std::vector<Record> vectors_;
  std::vector<Record> refusals_;
};

TEST_F(VectorsFile, DeclaresTheSuiteAndTag) {
  const std::string contents = ReadVectorsFile();
  EXPECT_NE(contents.find(absl::StrCat("\"suite\": \"", P384().name, "\"")),
            std::string::npos);
  EXPECT_NE(contents.find(absl::StrCat("\"dst\": \"",
                                       P384().domain_separation_tag, "\"")),
            std::string::npos);
}

TEST_F(VectorsFile, MaskReMaskAndUnmaskMatch) {
  const Suite& suite = P384();
  PSI_ASSERT_OK_AND_ASSIGN(MaskingKey one, KeyFromHex(suite, kOneKeyHex));
  bssl::UniquePtr<BN_CTX> ctx(BN_CTX_new());
  ASSERT_NE(ctx, nullptr);
  for (const Record& v : vectors_) {
    SCOPED_TRACE(v.at("inputUtf8Hex"));
    const std::vector<uint8_t> input_bytes = FromHex(v.at("inputUtf8Hex"));
    const std::vector<std::string> input = {
        std::string(input_bytes.begin(), input_bytes.end())};
    PSI_ASSERT_OK_AND_ASSIGN(MaskingKey k1,
                             KeyFromHex(suite, v.at("maskingKeyHex")));
    PSI_ASSERT_OK_AND_ASSIGN(MaskingKey k2,
                             KeyFromHex(suite, v.at("reMaskingKeyHex")));

    PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> hashed, MaskAll(one, input));
    EXPECT_EQ(ToHex(hashed), v.at("hashedHex"));
    PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> masked, MaskAll(k1, input));
    EXPECT_EQ(ToHex(masked), v.at("maskedHex"));
    PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> re_masked,
                             ReMaskAll(k2, masked));
    EXPECT_EQ(ToHex(re_masked), v.at("reMaskedHex"));
    EXPECT_EQ(hashed, MaskOneAtATime(one, input));
    EXPECT_EQ(masked, MaskOneAtATime(k1, input));
    EXPECT_EQ(re_masked, ReMaskOneAtATime(k2, masked));

    // Unmasking is re-masking by k1^-1 mod n.
    bssl::UniquePtr<BIGNUM> inverse(BN_mod_inverse(
        nullptr, k1.scalar(), EC_GROUP_get0_order(suite.group()), ctx.get()));
    ASSERT_NE(inverse, nullptr);
    std::vector<uint8_t> inverse_bytes(suite.key_bytes);
    ASSERT_TRUE(BN_bn2bin_padded(inverse_bytes.data(), inverse_bytes.size(),
                                 inverse.get()));
    PSI_ASSERT_OK_AND_ASSIGN(MaskingKey k1_inverse,
                             MaskingKey::FromBytes(suite, inverse_bytes));
    PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> unmasked,
                             ReMaskAll(k1_inverse, re_masked));
    EXPECT_EQ(ToHex(unmasked), v.at("unmaskedHex"));
    EXPECT_EQ(unmasked, ReMaskOneAtATime(k1_inverse, re_masked));
  }
}

// Every input of the file in one packed call gives the same points, in input
// order, as each input alone.
TEST_F(VectorsFile, OnePackedCallMatchesEachVector) {
  const Suite& suite = P384();
  std::map<std::string, std::vector<const Record*>> by_key;
  for (const Record& v : vectors_) by_key[v.at("maskingKeyHex")].push_back(&v);
  for (const auto& [key_hex, records] : by_key) {
    PSI_ASSERT_OK_AND_ASSIGN(MaskingKey key, KeyFromHex(suite, key_hex));
    std::vector<std::string> inputs;
    std::string expected;
    for (const Record* v : records) {
      const std::vector<uint8_t> bytes = FromHex(v->at("inputUtf8Hex"));
      inputs.emplace_back(bytes.begin(), bytes.end());
      expected += v->at("maskedHex");
    }
    PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> masked, MaskAll(key, inputs));
    EXPECT_EQ(ToHex(masked), expected);
    EXPECT_EQ(masked, MaskOneAtATime(key, inputs));
    PSI_ASSERT_OK_AND_ASSIGN(std::vector<uint8_t> re_masked,
                             ReMaskAll(key, masked));
    EXPECT_EQ(re_masked, ReMaskOneAtATime(key, masked));
  }
}

TEST_F(VectorsFile, EveryRefusalIsRefused) {
  PSI_ASSERT_OK_AND_ASSIGN(MaskingKey key, MaskingKey::Generate(P384()));
  for (const Record& refusal : refusals_) {
    SCOPED_TRACE(refusal.at("name"));
    const std::vector<uint8_t> input = FromHex(refusal.at("hex"));
    std::vector<uint8_t> out(input.size());
    EXPECT_EQ(ReMaskPoints(key, input, absl::MakeSpan(out)).code(),
              absl::StatusCode::kInvalidArgument);
  }
}

}  // namespace
}  // namespace private_set_intersection::packed
