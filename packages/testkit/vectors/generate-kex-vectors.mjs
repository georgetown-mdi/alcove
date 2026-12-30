// Independent generator for packages/testkit/vectors/kex-vectors.json.
//
// Reimplements the alcove-kex-v3 key schedule from scratch using Node's
// OpenSSL-backed `crypto` (createHash/createHmac/hkdfSync/createECDH) -- a
// different code path from the module under test, which uses WebCrypto
// (crypto.subtle). kex.test.ts asserts computeKexKeys reproduces these
// vectors. The Noise chaining HKDF is written here as the literal HMAC chain
// from the Noise definition; the module issues a single HKDF deriveBits
// call, and the two must agree byte for byte.
//
// It also re-checks the external anchors the "handshake core" corresponds to:
// the P-256 scalar multiplication and ECDH (RFC 6979 section A.2.5's key pair
// over the SP 800-186 section 3.2.1.3 base point) and RFC 5869 test case 3 (the
// Noise-style chaining HKDF).
//
// The prologue is both parties' version hellos, each as the bytes sent behind
// a two-byte length; the responder's holds a member no reader knows.
//
// The handshake includes a per-party request-encryption flag, bound into the
// transcript as a single byte MixHash'd as each message's handshake payload. The
// vectors below cover all four (initiator, responder) flag combinations so both
// flag values are pinned at each position; the chaining key and confirmation key
// are flag-independent (the flag enters h only, via MixHash) and are recorded
// once.
//
// Z enters one key-agreement derivation, an SP 800-56C two-step HKDF with
// FixedInfo = uPartyInfo || vPartyInfo and L = 2048 bits, whose first three
// 32-byte blocks are the Noise `ee` input, the rotation input `ka`, and the
// history input. It is computed here with hkdfSync over Z as bytes; the module
// derives Z straight into a non-extractable HKDF key.
//
// The rotation fixes both parties' 32-byte values and records each wrapped
// value and the next secret. The wraps are computed with OpenSSL's
// id-aes256-wrap (RFC 3394, anchored on its section 4.6 vector) and the
// next secret with node:crypto's HKDF, not with WebCrypto's AES-KW.
//
// Each case also records the schedule under a fixed previous secret, with the
// initiator's tag over the used-previous flag set. The history block records
// both secrets' verifiers, each role's history proof under the current
// secret's verifier, and each role's behind notice under the previous one.
//
// The suite4 block is suite 4 (P-256 ECDH with ML-KEM-1024) over the same
// P-256 keys, secrets and rotation values: its own tag and FixedInfo, the
// initiator's ML-KEM-1024 key from a fixed 64-byte seed, and a fixed
// ciphertext encapsulated to it once, since crypto.subtle takes no
// encapsulation randomness from its caller. K_pq comes from node:crypto's
// decapsulate; MixKey(K_pq) is the literal HMAC chain, and the hybrid-inputs
// derivation hkdfSync. The ML-KEM-1024 anchor is a published Wycheproof case.
//
// Run:  node packages/testkit/vectors/generate-kex-vectors.mjs
// It prints the JSON to stdout; redirect into kex-vectors.json to refresh,
// then run `npm run format`.

import {
  createCipheriv,
  createECDH,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  decapsulate,
  hkdfSync,
} from "node:crypto";

const PROTOCOL_NAME = "alcove-kex-v3:NNpsk0_P256_SHA256";
const SUITE_4_PROTOCOL_NAME = "alcove-kex-v4:NNpsk0_P256+MLKEM1024_SHA256";
const HYBRID_INPUTS_LABEL = "alcove-kex-v2:hybrid-inputs";
const SESSION_LABEL = "alcove-kex-v2:session";
const CONFIRM_KEY_LABEL = "alcove-kex-v2:confirm";
const INITIATOR_CONFIRM_LABEL = "alcove-kex-v2:initiator-confirm";
const RESPONDER_CONFIRM_LABEL = "alcove-kex-v2:responder-confirm";
const KEY_AGREEMENT_LABEL = "alcove-kex-v2:key-agreement";
const INITIATOR_WRAP_LABEL = "alcove-shared-secret-wrap-v2";
const RESPONDER_WRAP_LABEL = "alcove-shared-secret-wrap-responder-v2";
const NEXT_SECRET_LABEL = "alcove-shared-secret-next-v2";
const HISTORY_LABEL_PREFIX = "alcove-rotation-history-v2:";

// The pinned wire encoding: SEC1 uncompressed, 0x04 || X || Y.
const CURVE = "prime256v1";
const POINT_LEN = 65;
const UNCOMPRESSED_PREFIX = 0x04;

const hex = (b) => Buffer.from(b).toString("hex");
const fromHex = (s) => Buffer.from(s, "hex");
const b64url = (b) => Buffer.from(b).toString("base64url");
const sha256 = (d) => createHash("sha256").update(d).digest();
const hmac = (k, d) => createHmac("sha256", k).update(d).digest();
// Canonical single-byte encoding of a request-encryption flag for the transcript.
const flagByte = (requested) => Buffer.from([requested ? 1 : 0]);
// Mirrors @alcove/crypto-primitives/crypto's hkdfDerive: HKDF-SHA-256, 32-byte zero salt, named info.
const hkdfApp = (ikm, info, len) =>
  Buffer.from(
    hkdfSync("sha256", ikm, Buffer.alloc(32), Buffer.from(info, "utf8"), len),
  );

// RFC 3394 key wrap under a 256-bit key, through OpenSSL's id-aes256-wrap
// with the RFC's default initial value.
const aesKeyWrap = (kek, keyData) => {
  const cipher = createCipheriv(
    "id-aes256-wrap",
    kek,
    Buffer.from("a6a6a6a6a6a6a6a6", "hex"),
  );
  return Buffer.concat([cipher.update(keyData), cipher.final()]);
};

function ecdhFor(privateKeyHex) {
  const e = createECDH(CURVE);
  e.setPrivateKey(fromHex(privateKeyHex));
  return e;
}

// Noise chaining HKDF (rev 34 section 4.3): salt = ck, empty info, counter
// expand. Written as the literal HMAC chain the Noise definition specifies, so
// the module's single deriveBits call is checked against the definition rather
// than against itself.
function noiseHkdf(ck, ikm, n) {
  const tempKey = hmac(ck, ikm);
  const o1 = hmac(tempKey, Buffer.from([1]));
  const o2 = hmac(tempKey, Buffer.concat([o1, Buffer.from([2])]));
  if (n === 2) return [o1, o2];
  const o3 = hmac(tempKey, Buffer.concat([o2, Buffer.from([3])]));
  return [o1, o2, o3];
}

// The Noise prologue: both version hellos as sent, initiator first, each
// behind its length as a two-byte big-endian integer.
function helloPrologue(initiatorHello, responderHello) {
  const len = (b) => {
    const out = Buffer.alloc(2);
    out.writeUInt16BE(b.length);
    return out;
  };
  return Buffer.concat([
    len(initiatorHello),
    initiatorHello,
    len(responderHello),
    responderHello,
  ]);
}

// With `mlKem` ({ ek, ct, kPq }) this is suite 4's schedule: its tag, ek and
// ct MixHash'd after each party's point, and MixKey(kPq) after ee.
function computeKexKeys(
  psk,
  prologue,
  eInitPub,
  eRespPub,
  eeInput,
  iReq,
  rReq,
  mlKem,
) {
  // Noise InitializeSymmetric: a name of at most 32 bytes is zero-padded to 32
  // bytes, a longer one is hashed.
  const name = Buffer.from(
    mlKem === undefined ? PROTOCOL_NAME : SUITE_4_PROTOCOL_NAME,
    "utf8",
  );
  let h =
    name.length <= 32
      ? Buffer.concat([name, Buffer.alloc(32 - name.length)])
      : sha256(name);
  let ck = h;
  h = sha256(Buffer.concat([h, prologue])); // mixHash(prologue): both hellos
  {
    const [o1, o2] = noiseHkdf(ck, psk, 3); // mixKeyAndHash(psk)
    ck = o1;
    h = sha256(Buffer.concat([h, o2]));
  }
  // PSK mode: each `e` token is MixHash + MixKey (Noise rev 34 section 9.2). Each
  // party's request-encryption flag is MixHash'd as that message's payload, right
  // after its `e` token (MixHash only -- the flag need not be confidential, and
  // entering h alone leaves ck and the confirm key flag-independent).
  h = sha256(Buffer.concat([h, eInitPub])); // mixHash(initiator e)
  ck = noiseHkdf(ck, eInitPub, 2)[0]; // mixKey(initiator e)
  if (mlKem !== undefined) h = sha256(Buffer.concat([h, mlKem.ek])); // mixHash(ek_I)
  h = sha256(Buffer.concat([h, flagByte(iReq)])); // mixHash(initiator flag): msg1 payload
  h = sha256(Buffer.concat([h, eRespPub])); // mixHash(responder e)
  ck = noiseHkdf(ck, eRespPub, 2)[0]; // mixKey(responder e)
  if (mlKem !== undefined) h = sha256(Buffer.concat([h, mlKem.ct])); // mixHash(ct_R)
  h = sha256(Buffer.concat([h, flagByte(rReq)])); // mixHash(responder flag): msg2 payload
  {
    const [o1] = noiseHkdf(ck, eeInput, 2); // mixKey(ee): the derivation's first block
    ck = o1;
  }
  if (mlKem !== undefined) ck = noiseHkdf(ck, mlKem.kPq, 2)[0]; // mixKey(K_pq)
  const master = Buffer.concat([ck, h]);
  const sessionKey = hkdfApp(master, SESSION_LABEL, 32);
  const confirmKey = hkdfApp(ck, CONFIRM_KEY_LABEL, 32);
  return { ck, h, sessionKey, confirmKey };
}

// The responder's tag binds after h the byte of the message 2 field it is sent
// in: 0 for confirm (the current secret), 1 for previousConfirm.
const responderConfirmTag = (k, previousSchedule) =>
  hmac(
    k.confirmKey,
    Buffer.concat([
      Buffer.from(RESPONDER_CONFIRM_LABEL, "utf8"),
      k.h,
      flagByte(previousSchedule),
    ]),
  );

// Each party's value wrapped under the key its label derives from the session
// key; the initiator's tag binds the previous-secret flag and its wrapped value
// after h.
function computeRotation(k, initiatorValue, responderValue, usedPrevious) {
  const wrappedInitiatorValue = aesKeyWrap(
    hkdfApp(k.sessionKey, INITIATOR_WRAP_LABEL, 32),
    initiatorValue,
  );
  const wrappedResponderValue = aesKeyWrap(
    hkdfApp(k.sessionKey, RESPONDER_WRAP_LABEL, 32),
    responderValue,
  );
  const initiatorConfirm = hmac(
    k.confirmKey,
    Buffer.concat([
      Buffer.from(INITIATOR_CONFIRM_LABEL, "utf8"),
      k.h,
      flagByte(usedPrevious),
      wrappedInitiatorValue,
    ]),
  );
  return { wrappedInitiatorValue, wrappedResponderValue, initiatorConfirm };
}

// The rotation history: a verifier per secret, and the proofs and behind
// notices keyed by HKDF(verifier || historyInput) under a label naming the
// sender's role.
const historyLabel = (use) => HISTORY_LABEL_PREFIX + use;
const historyVerifier = (secret) =>
  hkdfApp(secret, historyLabel("verifier"), 32);
const historyMac = (verifier, use, prefix, input = historyInput) =>
  hmac(
    hkdfApp(Buffer.concat([verifier, input]), historyLabel(use), 32),
    Buffer.concat([prefix, eInitPub, eRespPub]),
  );
const countBytes = (count) => {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(count);
  return out;
};

// --- External anchors --------------------------------------------------------

// P-256 scalar multiplication and ECDH, anchored entirely on published values.
// The base point G is the one published for P-256 in SP 800-186 section
// 3.2.1.3 (FIPS 186-5 publishes no curve parameters of its own; it refers the
// recommended curves there); the private key d and its public point U are RFC
// 6979 section A.2.5's P-256 key pair. The ECDH shared secret over this curve
// is the X coordinate of the shared point, so both agreements below land on the
// published Ux:
//
//   ECDH(d, G) = X(d*G) = Ux    the scalar multiplication that turns a private
//                               key into a public one
//   ECDH(1, U) = X(1*U) = Ux    the peer-share half, with G as the private key
//
// A wrong curve, a wrong base point, or a wrong shared-secret convention breaks
// both.
const P256_ANCHOR = {
  generatorXHex:
    "6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296",
  generatorYHex:
    "4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5",
  privateKeyHex:
    "c9afa9d845ba75166b5c215767b1d6934e50c3db36e89b127b8a622b120f6721",
  publicKeyXHex:
    "60fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6",
  publicKeyYHex:
    "7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299",
};
const generatorPoint = fromHex(
  "04" + P256_ANCHOR.generatorXHex + P256_ANCHOR.generatorYHex,
);
const anchorPublicPoint = fromHex(
  "04" + P256_ANCHOR.publicKeyXHex + P256_ANCHOR.publicKeyYHex,
);
const anchorKey = ecdhFor(P256_ANCHOR.privateKeyHex);
if (hex(anchorKey.getPublicKey()) !== hex(anchorPublicPoint))
  throw new Error("RFC 6979 A.2.5 public-key self-check failed");
if (
  hex(anchorKey.computeSecret(generatorPoint)) !== P256_ANCHOR.publicKeyXHex ||
  hex(ecdhFor("1".padStart(64, "0")).computeSecret(anchorPublicPoint)) !==
    P256_ANCHOR.publicKeyXHex
)
  throw new Error("P-256 ECDH anchor self-check failed");

// RFC 5869 test case 3 (HKDF-SHA-256, empty salt and info). With empty salt,
// HKDF-Extract uses HashLen zero bytes, exactly noiseHkdf's salt=ck with a
// 32-byte zero ck. So noiseHkdf(zeros, ikm, 2) sliced to 42 bytes == TC3 OKM.
const TC3 = {
  ikm: "0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b",
  okm: "8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8",
};
const tc3Out = Buffer.concat(
  noiseHkdf(Buffer.alloc(32), fromHex(TC3.ikm), 2),
).subarray(0, 42);
if (hex(tc3Out) !== TC3.okm) throw new Error("RFC 5869 TC3 self-check failed");

// RFC 3394 section 4.6: 256 bits of key data wrapped under a 256-bit KEK.
const RFC3394_4_6 = {
  kekHex: "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
  keyDataHex:
    "00112233445566778899aabbccddeeff000102030405060708090a0b0c0d0e0f",
  ciphertextHex:
    "28c9f404c4b810f4cbccb35cfb87f8263f5786e2d80ed326cbc7f0e71a99f43bfb988b9b7a02dd21",
};
if (
  hex(
    aesKeyWrap(fromHex(RFC3394_4_6.kekHex), fromHex(RFC3394_4_6.keyDataHex)),
  ) !== RFC3394_4_6.ciphertextHex
)
  throw new Error("RFC 3394 section 4.6 self-check failed");

// ML-KEM-1024 (FIPS 203): Wycheproof testvectors_v1/mlkem_1024_test.json,
// tcId 2, at commit 3fa63dd0344abb611f1fb1d77e119938603ea230. The key pair is
// expanded from the 64-byte seed d || z; the ciphertext decapsulates to K.
const ML_KEM_1024_ANCHOR = {
  source:
    "Wycheproof (github.com/C2SP/wycheproof) testvectors_v1/mlkem_1024_test.json, " +
    "tcId 2, commit 3fa63dd0344abb611f1fb1d77e119938603ea230",
  seedHex:
    "7c9935a0b07694aa0c6d10e4db6b1add2fd81a25ccb148032dcd739936737f2d" +
    "8626ed79d451140800e03b59b956f8210e556067407d13dc90fa9e8b872bfb8f",
  encapsulationKeyHex: [
    "537911957c125148a87f41589cb222d0d19229e2cb55e1a044791e7ca61192a4",
    "6460c3183d2bcd6de08a5e7651603acc349ca16cba18abb23a3e8c330d742159",
    "8a6278ec7ebfabca0ef488b2290554753499c0452e453815309955b8150fa1a1",
    "e393386dc12fdb27b38c6745f2944016ec457f39b18d604a07a1abe07bc84405",
    "0ffa8a06fa154a49d88fac775452d6a7c0e589bfb5c370c2c4b6201dda80c9ab",
    "2076ecc08b44522fda3326f033806dd2693f319739f40c4f42b24aca7098fb8f",
    "f5f9ac20292d02b56ac746801acccc84863dee32878497b69438bf9917762866",
    "50482c8d9d9587bc6a55b85c4d7fa74d02656b421c9e23e03a48d4b74425c26e",
    "4a20dd9562a4da0793f3a352ccc0f18217d868c7f5002abe768b1fc73f05744e",
    "7cc28f10344062c10e08eccced3c1f7d392c01d979dd718d8398374665a16a98",
    "70585c39d5589a50e133389c9b9a276c024260d9fc7711c81b6337b57da3c376",
    "d0cd74e14c73727b276656b9d8a4eb71896ff589d4b893e7110f3bb948ece291",
    "dd86c0b7468a678c746980c12aa6b95e2b0cbe4331bb24a33a270153aa472c47",
    "312382ca365c5f35259d025746fc6595fe636c767510a69c1e8a176b7949958f",
    "2697399497a2fc7364a12c8198295239c826cb5082086077282ed628651fc04c",
    "639b438522a9de309b14b086d6e923c551623bd72a733cb0dabc54a9416a99e7",
    "2c9fda1cb3fb9ba06b8adb2422d68cadc553c98202a17656478ac044ef345637",
    "8abce9991e0141ba79094fa8f77a300805d2d32ffc62bf0ca4554c330c2bb704",
    "2db35102f68b1a0062583865381c74dd913af70b26cf0923d0c4cb9716922225",
    "52a8f4b788b4afd1341a9df415cf203900f5ccf7f65988949a75580d04963985",
    "3100854b21f4018003502bb1ba95f556a5d67c7eb52410eba288a6d0635ca8a4",
    "f6d696d0a020c826938d34943c3808c79cc007768533216bc1b29da6c812eff3",
    "340baa8d2e65344f09bd47894f5a3a4118715b3c5020679327f9189f7e10856b",
    "238bb9b0ab4ca85abf4b21f5c76bccd71850b22e045928276a0f2e951db0707c",
    "6a116dc19113fa762dc5f20bd5d2ab5be71744dc9cbdb51ea757963aac56a90a",
    "0d8023bed1f5cae8a64da047279b353a096a835b0b2b023b6aa048989233079a",
    "eb467e522fa27a5822921e5c551b4f537536e46f3a6a97e72c3b063104e09a04",
    "0598940d872f6d871f5ef9b4355073b54769e45454e6a0819599408621ab4413",
    "b35507b0df578ce2d511d52058d5749df38b29d6cc58870caf92f69a75161406",
    "e71c5ff92451a77522b8b2967a2d58a49a81661aa65ac09b08c9fe45abc3851f",
    "99c730c45003aca2bf0f8424a19b7408a537d541c16f5682bfe3a7faea564f12",
    "98611a7f5f60922ba19de73b1917f1853273555199a649318b50773345c99746",
    "0856972acb43fc81ab6321b1c33c2bb5098bd489d696a0f70679c1213873d08b",
    "dad42844927216047205633212310ee9a06cb10016c805503c341a36d87e5607",
    "2eabe23731e34af7e2328f85cdb370ccaf00515b64c9c54bc837578447aacfae",
    "d5969aa351e7da4efa7b115c4c51f4a699779850295ca72d781ad41bc680532b",
    "89e710e2189eb3c50817ba255c7474c95ca9110cc43b8ba8e682c7fb7b0fdc26",
    "5c0483a65ca4514ee4b832aac5800c3b08e74f563951c1fbb210353efa1aa866",
    "856bc1e034733b0485dab1d020c6bf765ff60b3b801984a90c2fe970bf1de970",
    "04a6cf44b4984ab58258b4af71221cd17530a700c32959c9436344b5316f09cc",
    "ca7029a230d639dcb022d8ba79ba91cd6ab12ae1579c50c7bb10e30301a65cae",
    "3101d40c7ba927bb553148d1647024d4a06c8166d0b0b81269b7d5f4b34fb022",
    "f69152f514004a7c685368552343bb60360fbb9945edf446d345bdcaa7455c74",
    "ba0a551e184620fef97688773d50b6433ca7a7ac5cb6b7f671a15376e5a6747a",
    "623fa7bc6630373f5b1b512690a661377870a60a7a189683f9b0cf0466e1f750",
    "762631c4ab09f505c42dd28633569472735442851e321616d4009810777b6bd4",
    "6fa7224461a5cc27405dfbac0d39b002cab33433f2a86eb8ce91c134a6386f86",
    "0a1994eb4b6875a46d195581d173854b53d2293df3e9a822756cd8f212b325ca",
    "29b4f9f8cfbadf2e41869abfbad10738ad04cc752bc20c394746850e0c4847db",
  ].join(""),
  ciphertextHex: [
    "c9bead6b0c1114389bd4761c73ab9095b5809daac9f659bb564af226173052a4",
    "a3e7f2e5fd47d2b02aaeb5189e06b9f4ae98b619cb63efbdf3989a94b36e8ea0",
    "d700633b950a0ae2a78ed92e85c85c70e13e626fb263fac9681521c3ab22fdab",
    "29173c9616a2b037083ff7b2e019b5bcde068fac257ef8f12798411693c1bdcc",
    "65420997a513a8a69502620be8e4ce7362e412a76cf51c1f2433f1ab64ce0e5d",
    "2f56d7c9ade994d0e35d0aeef3ac515b482437664d8c1d25e5a5507cf80f970d",
    "3ea7226aacdc457cbf88a0560aa35bb2c5c455867e2159910a35810befe3aa10",
    "eb04d8d57147cb8f66d2b070bac43d1f1ffdd57a9399951f64965727bcb9f66a",
    "d42309dafc799c1c540af1af93eff68a86d61f5115db662dee7ac9a362677762",
    "b6a164a0fa0a4d859e4b8c8dbdb4e183f5e6808fc52229650caf7cf3e16de3d8",
    "95d148c35448ab8c2753c9831b24bd4921497eaa192565cabfd83c0c68dfe7d3",
    "92abf5e5e6f84bb9f5af4b7118c0b558105f9c10c9b6d70682e1de6e0689d710",
    "6a6374bd34aed7229e6cb356f2ea65e680ce7b1e2c3704e116a38542826e8a00",
    "1141baf2e34de37a03040986d4c0cd5d57f0701ce930986fd9525b58e2e59f45",
    "b8dd04c0f35b0f47970cc67079618eb9e6d91e9b0f8c6d2e165cf448a2c1ebf7",
    "1b6537e0f375185dfafef698b6239bb35580b315bcb5ed408c357f192def89bc",
    "1b75cdd6aae8b5faf0c3e13803f6bdfa76fb407fcbda790c329b3ee42fd3d3b0",
    "3bd5003f0bc432f7ba39631112452dfd12140433ff8980eb6a526ba85ef99477",
    "378b4dc76635a5cd5040e43b8c1fe4ee5e158e423bfc0c893c1d5613bed08da7",
    "19c9073184eeb36fd357380fb1873d8cbd36e2255e985b1b76819743a6584a9b",
    "3a580996c9c2eed9bbbfff78a6204b5e5eeae5f4efd2660078b37f0754ab5da8",
    "62e666b145b5f23f3d0977799929dfa2aedda53d152eda1d0d0e4ea43f6ed889",
    "bb965eefe0a7c685bb36770eaa874242c0e229cf6ce56defa5aeae64d0c40dda",
    "8aa26eaeb31458f070a3bc72e1619ee9b5f642291c56df5b7e43db6c802fc74f",
    "4f3f9b5c0d355c3aae520aa31229d12f3e7cc5d48e691191a36b283765f4133f",
    "0ff1fe2f01c6648b2798a74eb5d842a248f524a7e7f8974211297b44f0dd19f3",
    "86e86be6ba782de77fde887226f37a1c77bc5eddeee5bf46b67fb7478d559865",
    "f262caa84d64a8ce59e4df0818e14861526acd3483600f3dae7959d35d8181ca",
    "6a81ce791be00752da7759446a2cfbe00b8248b93491debd520220b755416d2f",
    "c6b7c8af2ff75e5bcbb8e7537380a5721c77484957a69271d8bafce0f166735f",
    "f869232de5d381afbf0e44d69172b79a35191949de09703b94222b13c385c608",
    "1e6d2ede1e57fe184ef8f60196b9a3a7b7eff7497191ca8741b5a01e79cb69a6",
    "1142e6f5d080fbb3e566f79e146f75c8a1097860841b4747df604dba954e4a8d",
    "9e0dccc1f609d05cf8d31219ecd60c312de684552f09227cb829291c645732c5",
    "f5d4d711639f42a23080aa34fe1420f219bd6bcf4e3b29b9d02293b2da81383e",
    "0a51d2bb186c7b0a211a0cd63acbfc0210401e985d436b3803d5601c24136afd",
    "1562522e45b457cb439178be4a87cce40346d34ae0f3c39103c8a3ebc9c86c8d",
    "b8fc5561eb0f3a143d4e9fe93a5cba6f6fcae5650d3f43d2668a5956c922893b",
    "816647ded0afc052a6c3d9d01a3d3af0f1ba807ff10491e131dc15e165cfd065",
    "0a1f2c313d7956141edcc61cb90e9e7abf2fe35fc9dc1bde88939fa11f7bbe3e",
    "b4d8ffa643b074d74f45113586e9bb12060003d71941f2da098dc0e96cad3255",
    "cf328ea2d3308c1f4585e89c613c426b7e798e1ec4e98fe6c71e7491f5eca0cd",
    "05115861bd160e3fe73a58a026ba538e0e256b92f1d7a2497570594856860ffd",
    "06b601ac575592f4ac612b5de7866042123ebc60c55768e3a7600a3260551f2b",
    "ea22bbf6b6c8246e80f9125c4bb9db354dd64ae695c15f5071f4abb9639207ca",
    "c7331b310f69a05f54b995de529a023f033b055db95287a14ba30a7cc526bb72",
    "4c417fba290636a996f286e3e9e939e4fe1c398b5c6599959d0b4445a327ec46",
    "9a1653cfaea7552cecec085ccaa68938ae4ac3c424f7e480439ebd2c992b5f6f",
    "95ec244b657dbdeaa9ae110aaf4d68bf4e27410d43ceef3e88e9c717dd44c9ee",
  ].join(""),
  sharedSecretHex:
    "489dd1e9c2be4af3482bdb35bb26ce760e6e414da6ecbe489985748a825f1cd6",
};

const mlKemPrivateFromSeed = (seed) =>
  createPrivateKey({
    key: seed,
    format: "raw-seed",
    asymmetricKeyType: "ml-kem-1024",
  });
const mlKemEncapsulationKey = (privateKey) =>
  createPublicKey(privateKey).export({ format: "raw-public" });
{
  const anchorKey = mlKemPrivateFromSeed(fromHex(ML_KEM_1024_ANCHOR.seedHex));
  if (
    hex(mlKemEncapsulationKey(anchorKey)) !==
      ML_KEM_1024_ANCHOR.encapsulationKeyHex ||
    hex(decapsulate(anchorKey, fromHex(ML_KEM_1024_ANCHOR.ciphertextHex))) !==
      ML_KEM_1024_ANCHOR.sharedSecretHex
  )
    throw new Error("ML-KEM-1024 Wycheproof anchor self-check failed");
}

// --- Known-answer vectors ----------------------------------------------------

const psk = Buffer.alloc(32, 0x42);
const eInitPriv = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1));
const eRespPriv = Buffer.from(Array.from({ length: 32 }, (_, i) => 0xff - i));
const eInit = ecdhFor(hex(eInitPriv));
const eResp = ecdhFor(hex(eRespPriv));
const eInitPub = eInit.getPublicKey();
const eRespPub = eResp.getPublicKey();
if (eInitPub.length !== POINT_LEN || eRespPub.length !== POINT_LEN)
  throw new Error("ephemeral public key is not a 65-byte point");
if (eInitPub[0] !== UNCOMPRESSED_PREFIX || eRespPub[0] !== UNCOMPRESSED_PREFIX)
  throw new Error("ephemeral public key is not uncompressed-prefixed");
const dh = eInit.computeSecret(eRespPub);
const dhCheck = eResp.computeSecret(eInitPub);
if (hex(dh) !== hex(dhCheck)) throw new Error("DH disagreement");

// The key-agreement derivation. Every FixedInfo item is fixed-length: the
// label (27 bytes), the protocol name (32), the role (9), the share (65).
const KEY_AGREEMENT_SALT = Buffer.alloc(64);
const KEY_AGREEMENT_OUTPUT_BYTES = 2048 / 8;
const partyInfo = (role, share) =>
  Buffer.concat([
    Buffer.from(KEY_AGREEMENT_LABEL, "utf8"),
    Buffer.from(PROTOCOL_NAME, "utf8"),
    Buffer.from(role, "utf8"),
    share,
  ]);
const fixedInfo = Buffer.concat([
  partyInfo("initiator", eInitPub),
  partyInfo("responder", eRespPub),
]);
if (fixedInfo.length !== 266)
  throw new Error("FixedInfo is not the 266-byte layout");
const keyAgreementOutput = Buffer.from(
  hkdfSync(
    "sha256",
    dh,
    KEY_AGREEMENT_SALT,
    fixedInfo,
    KEY_AGREEMENT_OUTPUT_BYTES,
  ),
);
const eeInput = keyAgreementOutput.subarray(0, 32);
const ka = keyAgreementOutput.subarray(32, 64);
const historyInput = keyAgreementOutput.subarray(64, 96);

// The two parties' rotation values, fixed. The next secret takes no flag or
// session-key input, so it is recorded once.
const initiatorValue = Buffer.from(
  Array.from({ length: 32 }, (_, i) => 0x40 + i),
);
const responderValue = Buffer.from(
  Array.from({ length: 32 }, (_, i) => 0x80 + i),
);
const nextSecret = hkdfApp(
  Buffer.concat([ka, initiatorValue, responderValue]),
  NEXT_SECRET_LABEL,
  32,
);

// All four (initiator, responder) request-encryption combinations, so both flag
// values are pinned at each position. applyEncryption is the OR both parties agree on.
const FLAG_CASES = [
  { name: "neither-requests", initiator: false, responder: false },
  { name: "initiator-only", initiator: true, responder: false },
  { name: "responder-only", initiator: false, responder: true },
  { name: "both-request", initiator: true, responder: true },
];

// A second secret both parties hold as their previous one. Each case records
// the schedule under it too: its responder tag is message 2's previousConfirm,
// and a handshake that completes under it sets the flag in the initiator's tag.
const previousPsk = Buffer.alloc(32, 0x43);

// The two version hellos. The initiator's is the hello this build sends; the
// responder's holds a member no reader knows, which the prologue still binds.
const SUITE_ID = 3;
const initiatorHello = Buffer.from(
  `{"kex":[${SUITE_ID}],"protocol":[2],"envelope":[1,2]}`,
  "utf8",
);
const responderHello = Buffer.from(
  `{"kex":[${SUITE_ID}],"protocol":[2],"envelope":[1,2],"later":{"note":"x"}}`,
  "utf8",
);
const prologue = helloPrologue(initiatorHello, responderHello);

const computed = FLAG_CASES.map((c) => {
  const k = computeKexKeys(
    psk,
    prologue,
    eInitPub,
    eRespPub,
    eeInput,
    c.initiator,
    c.responder,
  );
  const p = computeKexKeys(
    previousPsk,
    prologue,
    eInitPub,
    eRespPub,
    eeInput,
    c.initiator,
    c.responder,
  );
  return {
    c,
    k: { ...k, responderConfirm: responderConfirmTag(k, false) },
    p: { ...p, responderConfirm: responderConfirmTag(p, true) },
    r: computeRotation(k, initiatorValue, responderValue, false),
    rp: computeRotation(p, initiatorValue, responderValue, true),
  };
});

// The history values, flag-independent: they take only the verifier, the
// history input and the two shares. The notices are made under the previous
// secret's verifier, as a side that retired it three rotations ago makes them.
const NOTICE_COUNT = 3;
const verifier = historyVerifier(psk);
const previousVerifier = historyVerifier(previousPsk);
const history = {
  verifierHex: hex(verifier),
  previousVerifierHex: hex(previousVerifier),
  initiatorProofHex: hex(
    historyMac(verifier, "proof-initiator", Buffer.alloc(0)),
  ),
  responderProofHex: hex(
    historyMac(verifier, "proof-responder", Buffer.alloc(0)),
  ),
  noticeCount: NOTICE_COUNT,
  initiatorNoticeHex: hex(
    historyMac(previousVerifier, "notice-initiator", countBytes(NOTICE_COUNT)),
  ),
  responderNoticeHex: hex(
    historyMac(previousVerifier, "notice-responder", countBytes(NOTICE_COUNT)),
  ),
};

// The flag enters h only (MixHash), so the chaining key and the confirmation key
// derived from it are flag-independent. Assert that here and record them once.
const chainingKeyHex = hex(computed[0].k.ck);
const confirmKeyHex = hex(computed[0].k.confirmKey);
for (const { k } of computed) {
  if (hex(k.ck) !== chainingKeyHex || hex(k.confirmKey) !== confirmKeyHex)
    throw new Error(
      "request-encryption flag perturbed ck or confirmKey; it must MixHash into h only",
    );
}

const cases = computed.map(({ c, k, p, r, rp }) => ({
  name: c.name,
  initiatorRequestsEncryption: c.initiator,
  responderRequestsEncryption: c.responder,
  applyEncryption: c.initiator || c.responder,
  handshakeHashHex: hex(k.h),
  sessionKeyHex: hex(k.sessionKey),
  initiatorConfirmHex: hex(r.initiatorConfirm),
  responderConfirmHex: hex(k.responderConfirm),
  wrappedInitiatorValueHex: hex(r.wrappedInitiatorValue),
  wrappedResponderValueHex: hex(r.wrappedResponderValue),
  underPrevious: {
    handshakeHashHex: hex(p.h),
    sessionKeyHex: hex(p.sessionKey),
    confirmKeyHex: hex(p.confirmKey),
    responderConfirmHex: hex(p.responderConfirm),
    wrappedInitiatorValueHex: hex(rp.wrappedInitiatorValue),
    initiatorConfirmHex: hex(rp.initiatorConfirm),
  },
  wire: {
    msg1: {
      kexMsg: "1",
      hello: b64url(initiatorHello),
      e: { [String(SUITE_ID)]: b64url(eInitPub) },
      reqEnc: c.initiator,
    },
    msg2: {
      kexMsg: "2",
      hello: b64url(responderHello),
      e: b64url(eRespPub),
      confirm: b64url(k.responderConfirm),
      previousConfirm: b64url(p.responderConfirm),
      historyProof: b64url(Buffer.from(history.responderProofHex, "hex")),
      reqEnc: c.responder,
    },
    msg3: {
      kexMsg: "3",
      confirm: b64url(r.initiatorConfirm),
      initiatorValue: b64url(r.wrappedInitiatorValue),
      usedPrevious: false,
    },
    termsResponderValue: b64url(r.wrappedResponderValue),
  },
}));

// --- Suite 4: P-256 ECDH with ML-KEM-1024 ------------------------------------

// The initiator's ML-KEM-1024 key from a fixed seed, and one ciphertext
// encapsulated to its encapsulation key by node:crypto's encapsulate, fixed
// here as an input.
const mlKemSeed = Buffer.from(Array.from({ length: 64 }, (_, i) => 0x10 + i));
const mlKemPrivate = mlKemPrivateFromSeed(mlKemSeed);
const ekI = mlKemEncapsulationKey(mlKemPrivate);
const ctR = fromHex(
  [
    "d98d412cf3a01d2c5ad1b81a9bae62f4ef5b1486927f950dfc64add30b6acb03",
    "ecd82bf59f64b5771e41820f3634b0522b2002d7e6f9780d4c466b1a18786fce",
    "7d6892520bb469f1af3e1d089204edbac6ff1f779a57e739facb3237ce63dd34",
    "17eb3f4a455eee5137b94d3bf72a903a31caffb56ef3a7822305d4d54e01f339",
    "6b11da38460f674355808271144717e1540b70837da6b4bc2ef613256c5b1e90",
    "641e4e74278a087dc049fda3bad2be572fda2271011d4223bc4b40f2e235085b",
    "baedff7bd27a1b558f5c04ad8c2abea457d0a4a7c10487eb2a58d65d435595fd",
    "9ad76aad801144c719948f540265102dd7abf0e9fc24a7bd42e3f5da4abf3914",
    "a05097d90170bad0f6c43c90e25bb041e5140e352cd8a47c0756cab221b0d4dd",
    "6bd10cf3353fa8f2cc6efc8249d2064e62c0c8abce854d7479991539d060e56a",
    "8312c9388d2c6abb7aa042347d5fd2dc6de39be764a657ec7dc40b15ea5d1a8b",
    "35cda8e4af71f0bdc733ed01b11d2313390def02ad8680deb79f2dcc07201bf5",
    "685db33637669ed6776326fe85c8c9b883a02217183e527776a9a2e6d5523ff4",
    "f3d8d0d7210a2860dc67bc87e9117fbc974d7bb9c358ce8b4e4171ddad290daa",
    "f58334ac6458ce4fea878d255d1fd79b4f8ed6461fa48d705b0e2c43b321197a",
    "fa623806a24071328289a743fbfb8a176a26c19b3991a9b4b44c0039807e8689",
    "e7b066454413a0e2a609860b4a00694665d254233dcb77ac498c75855d561dcd",
    "4e5b053a77821235e1a8347609e14c33099be2f26be20b7015463922d10eadf3",
    "2a272f36ad27d54fed9c0d318cca1cfcb5de5d17c5f464b7bf8e96efe1cf80bd",
    "7e425295b0684941cbc9ec0b9f4e730250757c4db57baed6ead52d1713678d4c",
    "c7d110fc77f7875c41525aa916fb47cd6510f5ff2aa5c859b30de87ac799d3d6",
    "2954f34c50a016dc1f67a15327dfa5b5e2383350a6e4519c150d395f0940fee1",
    "c5816f6c936b372c3d9cc331369f633afdac0b48d69a6ebe1267d9384b02159b",
    "181c5836e7b777aed8ca0984ade2e6c78ee9069b7413c0c9f87420f4c75a66b8",
    "19a2c78e7f1b41401f6d3c689bbc604b7c4eb4f076a4811635eb0ee5e252c991",
    "52660e9d6b5ccc2709a1c9e6923faa1fa5c1a7514c2f53fabeba3a7cfc021ceb",
    "7ac9a3041e0c2a5d9c6d0a370ccedf7e1876de079baa5176d1785563cea0ddca",
    "648c81d7159edf63682b530c9bbee6ad797e7c1008fd719747e744db08b587e1",
    "4b15fc0e8f009a130c4b118343cebe01600ff9fbb308c6def76d5137c031b875",
    "22e419e229bea19b06b312a9aa2708f2cb4f217d57b016ae0c8cbe55b9d64dd9",
    "862884db448387ca1bb4a734d4d29f090beb1c1d97e53970797d6dd40027602a",
    "0948cf3bb452490338f75871ec8965e2639fa7a308f75f49e9f39d0c448b8557",
    "38ceb8b4f2e282e6d6d5858e08742b8ad4c5f20150330a3fe05fe1b56b30eec3",
    "5fb1de4d6864a97f66d45bafb2cdc6333d83a27221c42db3b9d3d2fabcd52861",
    "77f54c4ba035e7ffad7e48586e1f9a03b99513e62fd7afcf1a6e5a12bcbcc9c5",
    "8d1149007cb00a90e299bd1df473cf20afd1560ee4a8c677367724177d1f123a",
    "3fd7c1459bb60ac34d4e7c4ca2f6319ff4c3b64b09fdb4a8f561762222fd27b8",
    "3253f1250e0f646aea75c5efe18567c91cac7adced62c5010db233f86bce267f",
    "f34fd4a78d7d0ec7b15668cf7eb68a7097d15af40b6176e1983fb532b273ef5d",
    "e322cf5379c4b8b1dfd41058b3c37728dda4195c2e7e44bf51f412f4bcceb270",
    "24177e514c3f307c1858365fefcbd13eeb4ab3fbe121d8ac83a1229fc304aa98",
    "c48bd2b778a0bd30262a9035e2fff657f38177d4514eb4875f9249e2d179b9d0",
    "d542dbd37ca850c7d918fe0e601fcef74e2227bdf6a078db375c081ca86969b1",
    "bd96a734d0a2ae223d7339c7c71aa72ef08b1f2c1511b7ae586230e5f8cbf114",
    "1c58f9bde9b4dce268b7c4a1d2b4c977989ae8e5d22e8ee3aefc5118fd38eb26",
    "c483a327d23a7df987ebf4af47872acffc221d4ede7bbeb1a44a0a4578ef7d67",
    "c19c98c4123d5194deb5db0395818ef76a17fc995b97c167cfafb80a3549bb22",
    "5694290666e7c572688e6c44ba955d91e86ec4d66ef24cfee74122295d523041",
    "5de11739287f4dd1fcaafe46f79536e8e36387de9b26a60b9297b55f26091129",
  ].join(""),
);
if (ekI.length !== 1568 || ctR.length !== 1568)
  throw new Error("ML-KEM-1024 key or ciphertext is not 1,568 bytes");
const kPq = decapsulate(mlKemPrivate, ctR);
const suite4MlKem = { ek: ekI, ct: ctR, kPq };

// The unselected suite-3 share message 1 also holds, from a key pair of its
// own: not validated, derived from or bound.
const unselectedSuite3Priv = Buffer.from(
  Array.from({ length: 32 }, (_, i) => 0x21 + i),
);
const unselectedSuite3Pub = ecdhFor(hex(unselectedSuite3Priv)).getPublicKey();

// Suite 4's FixedInfo names its 42-byte tag: 286 bytes. ek_I, ct_R and K_pq
// do not enter it.
const partyInfo4 = (role, share) =>
  Buffer.concat([
    Buffer.from(KEY_AGREEMENT_LABEL, "utf8"),
    Buffer.from(SUITE_4_PROTOCOL_NAME, "utf8"),
    Buffer.from(role, "utf8"),
    share,
  ]);
const fixedInfo4 = Buffer.concat([
  partyInfo4("initiator", eInitPub),
  partyInfo4("responder", eRespPub),
]);
if (fixedInfo4.length !== 286)
  throw new Error("suite 4 FixedInfo is not the 286-byte layout");
const keyAgreementOutput4 = Buffer.from(
  hkdfSync(
    "sha256",
    dh,
    KEY_AGREEMENT_SALT,
    fixedInfo4,
    KEY_AGREEMENT_OUTPUT_BYTES,
  ),
);
const eeInput4 = keyAgreementOutput4.subarray(0, 32);
const kaBlock4 = keyAgreementOutput4.subarray(32, 64);
const historyBlock4 = keyAgreementOutput4.subarray(64, 96);

// The hybrid-inputs derivation: HKDF over K_pq, salted with ka || k_his.
const hybridInputs = Buffer.from(
  hkdfSync(
    "sha256",
    kPq,
    Buffer.concat([kaBlock4, historyBlock4]),
    Buffer.from(HYBRID_INPUTS_LABEL, "utf8"),
    64,
  ),
);
const ka4 = hybridInputs.subarray(0, 32);
const historyInput4 = hybridInputs.subarray(32, 64);
const nextSecret4 = hkdfApp(
  Buffer.concat([ka4, initiatorValue, responderValue]),
  NEXT_SECRET_LABEL,
  32,
);

const SUITE_4_ID = 4;
const initiatorHello4 = Buffer.from(
  `{"kex":[${SUITE_ID},${SUITE_4_ID}],"protocol":[2],"envelope":[1,2]}`,
  "utf8",
);
const responderHello4 = Buffer.from(
  `{"kex":[${SUITE_ID},${SUITE_4_ID}],"protocol":[2],"envelope":[1,2],"later":{"note":"x"}}`,
  "utf8",
);
const prologue4 = helloPrologue(initiatorHello4, responderHello4);

const computed4 = FLAG_CASES.map((c) => {
  const schedule = (secret) =>
    computeKexKeys(
      secret,
      prologue4,
      eInitPub,
      eRespPub,
      eeInput4,
      c.initiator,
      c.responder,
      suite4MlKem,
    );
  const k = schedule(psk);
  const p = schedule(previousPsk);
  return {
    c,
    k: { ...k, responderConfirm: responderConfirmTag(k, false) },
    p: { ...p, responderConfirm: responderConfirmTag(p, true) },
    r: computeRotation(k, initiatorValue, responderValue, false),
    rp: computeRotation(p, initiatorValue, responderValue, true),
  };
});

const history4 = {
  initiatorProofHex: hex(
    historyMac(verifier, "proof-initiator", Buffer.alloc(0), historyInput4),
  ),
  responderProofHex: hex(
    historyMac(verifier, "proof-responder", Buffer.alloc(0), historyInput4),
  ),
  noticeCount: NOTICE_COUNT,
  initiatorNoticeHex: hex(
    historyMac(
      previousVerifier,
      "notice-initiator",
      countBytes(NOTICE_COUNT),
      historyInput4,
    ),
  ),
  responderNoticeHex: hex(
    historyMac(
      previousVerifier,
      "notice-responder",
      countBytes(NOTICE_COUNT),
      historyInput4,
    ),
  ),
};

const chainingKey4Hex = hex(computed4[0].k.ck);
const confirmKey4Hex = hex(computed4[0].k.confirmKey);
for (const { k } of computed4) {
  if (hex(k.ck) !== chainingKey4Hex || hex(k.confirmKey) !== confirmKey4Hex)
    throw new Error("suite 4: a request-encryption flag perturbed ck");
}

const suite4 = {
  description:
    "Suite 4 (P-256 ECDH with ML-KEM-1024) over the same pre-shared " +
    "secrets, P-256 ephemeral private keys and rotation values as suite 3 " +
    "(inputs above). It fixes both hellos listing 3 and 4, the initiator's " +
    "ML-KEM-1024 decapsulation key as a 64-byte seed, and a ciphertext " +
    "encapsulated to its encapsulation key once, as an input. K_pq is " +
    "node:crypto's decapsulation of that ciphertext; the module reproduces " +
    "it in the initiator role from the seed (importKey raw-seed, then " +
    "decapsulateKey) and takes it in the responder role as an imported " +
    "HKDF key.",
  construction: {
    protocolName: SUITE_4_PROTOCOL_NAME,
    hybridInputsLabel: HYBRID_INPUTS_LABEL,
    share:
      "1,633 bytes: the 65-byte P-256 point, then ek_I (message 1, key '4') " +
      "or ct_R (message 2), each 1,568 bytes.",
    keyAgreement:
      "As suite 3's, with suite 4's protocol name in both party-info " +
      "fields: FixedInfo is 286 bytes over the two P-256 points.",
    note:
      "h0 = SHA-256(protocolName), the name being 42 bytes; ck0 = h0. " +
      "MixHash(prologue), MixKeyAndHash(psk), MixHash(eInitiatorPub), " +
      "MixKey(eInitiatorPub), MixHash(ekI), MixHash(initiatorFlagByte), " +
      "MixHash(eResponderPub), MixKey(eResponderPub), MixHash(ctR), " +
      "MixHash(responderFlagByte), MixKey(ee), MixKey(K_pq). Session key, " +
      "confirmation key and tags as suite 3's.",
    hybridInputs:
      "OKM = HKDF-SHA-256(IKM = K_pq, salt = ka || historyInput, info = " +
      "hybridInputsLabel, L = 512 bits); ka4 = OKM[0:32] replaces ka in the " +
      "next secret, historyInput4 = OKM[32:64] replaces historyInput in the " +
      "history proofs and notices, which still take the two P-256 points.",
  },
  inputs: {
    mlKemSeedHex: hex(mlKemSeed),
    ciphertextHex: hex(ctR),
    unselectedSuite3EphemeralPrivateHex: hex(unselectedSuite3Priv),
  },
  derived: {
    encapsulationKeyHex: hex(ekI),
    mlKemSharedSecretHex: hex(kPq),
    initiatorShareHex: hex(Buffer.concat([eInitPub, ekI])),
    responderShareHex: hex(Buffer.concat([eRespPub, ctR])),
    keyAgreementFixedInfoHex: hex(fixedInfo4),
    keyAgreementEeHex: hex(eeInput4),
    keyAgreementKaHex: hex(kaBlock4),
    keyAgreementHistoryInputHex: hex(historyBlock4),
    hybridKaHex: hex(ka4),
    hybridHistoryInputHex: hex(historyInput4),
    initiatorHelloHex: hex(initiatorHello4),
    responderHelloHex: hex(responderHello4),
    prologueHex: hex(prologue4),
    chainingKeyHex: chainingKey4Hex,
    confirmKeyHex: confirmKey4Hex,
    nextSecretHex: hex(nextSecret4),
    nextSecret: b64url(nextSecret4),
  },
  history: history4,
  cases: computed4.map(({ c, k, p, r, rp }) => ({
    name: c.name,
    initiatorRequestsEncryption: c.initiator,
    responderRequestsEncryption: c.responder,
    applyEncryption: c.initiator || c.responder,
    handshakeHashHex: hex(k.h),
    sessionKeyHex: hex(k.sessionKey),
    initiatorConfirmHex: hex(r.initiatorConfirm),
    responderConfirmHex: hex(k.responderConfirm),
    wrappedInitiatorValueHex: hex(r.wrappedInitiatorValue),
    wrappedResponderValueHex: hex(r.wrappedResponderValue),
    underPrevious: {
      handshakeHashHex: hex(p.h),
      sessionKeyHex: hex(p.sessionKey),
      confirmKeyHex: hex(p.confirmKey),
      responderConfirmHex: hex(p.responderConfirm),
      wrappedInitiatorValueHex: hex(rp.wrappedInitiatorValue),
      initiatorConfirmHex: hex(rp.initiatorConfirm),
    },
    wire: {
      msg1: {
        kexMsg: "1",
        hello: b64url(initiatorHello4),
        e: {
          [String(SUITE_ID)]: b64url(unselectedSuite3Pub),
          [String(SUITE_4_ID)]: b64url(Buffer.concat([eInitPub, ekI])),
        },
        reqEnc: c.initiator,
      },
      msg2: {
        kexMsg: "2",
        hello: b64url(responderHello4),
        e: b64url(Buffer.concat([eRespPub, ctR])),
        confirm: b64url(k.responderConfirm),
        previousConfirm: b64url(p.responderConfirm),
        historyProof: b64url(Buffer.from(history4.responderProofHex, "hex")),
        reqEnc: c.responder,
      },
      msg3: {
        kexMsg: "3",
        confirm: b64url(r.initiatorConfirm),
        initiatorValue: b64url(r.wrappedInitiatorValue),
        usedPrevious: false,
      },
      termsResponderValue: b64url(r.wrappedResponderValue),
    },
  })),
};

const vector = {
  description:
    "Known-answer vectors for the alcove-kex-v3 P-256 authenticated key " +
    "exchange (Noise NNpsk0 over P-256 ECDH + explicit role-asymmetric key " +
    "confirmation + a per-party request-encryption flag bound into the " +
    "transcript). Fixes the pre-shared secret, both ephemeral P-256 private " +
    "keys and both version hellos (the prologue), and records the " +
    "key-agreement derivation's FixedInfo and its three " +
    "blocks, and, for all four (initiator, responder) flag combinations, " +
    "the handshake hash, session key, and both confirmation tags. It also " +
    "fixes both parties' rotation values and records, per combination, each " +
    "value AES-KW-wrapped under its key from the session key, and once the " +
    "next shared secret derived over ka and both values. Each case also " +
    "records the schedule under a fixed previous secret, whose responder tag " +
    "is message 2's second tag, with the initiator's tag for a handshake " +
    "completed under it; and the history verifiers, both history proofs and " +
    "both behind notices are recorded once. computeKexKeys, " +
    "responderConfirmTag, initiatorConfirmTag, deriveKeyAgreement, the " +
    "rotation functions and the history functions " +
    "in packages/session/src reproduce them from these inputs; kex.test.ts " +
    "checks that on Node and apps/web's browser suite checks the same file " +
    "against the browser build in real Chromium. The chaining key and " +
    "confirmation key are flag-independent (the flag is MixHash'd into h only) " +
    "and recorded once under derived. The key-schedule mix chain is faithful " +
    "Noise NNpsk0 (PSK mode: each e token is MixHash + MixKey; each message's " +
    "flag is the MixHash'd handshake payload), but the overall handshake is " +
    "pinned by this file and is NOT wire-compatible with generic Noise: the " +
    "protocol name differs (so the initial h differs), the prologue holds " +
    "the responder's hello, which only message 2 delivers, and, instead of Noise " +
    "Split(), the session key uses a custom KDF over ck||h with an added " +
    "explicit confirmation round. So no end-to-end Noise vector corresponds. " +
    "What does correspond is checked separately: the P-256 scalar " +
    "multiplication and ECDH against published values, and the Noise-style " +
    "chaining HKDF against RFC 5869 test case 3 (see externalAnchors and " +
    "kex.test.ts).",
  construction: {
    pattern: "Noise NNpsk0 over P-256",
    protocolName: PROTOCOL_NAME,
    hash: "SHA-256",
    dh:
      "P-256 ECDH: the shared-secret computation of SP 800-56A Rev 3 section " +
      "5.7.1.2, over the curve parameters of SP 800-186 section 3.2.1.3. " +
      "ephemeralUnified is the label the KAS-ECC-SSC row of the security " +
      "policy for CMVP certificate 5438 (module 3.2.2-799901ad7ab41d45) gives " +
      "the section 6.1.2.2 scheme built on that computation, not that " +
      "publication's name for the computation itself.",
    pointEncoding:
      "SEC1 uncompressed, 0x04 || X || Y, 65 bytes. Pinned: a share in any " +
      "other encoding of the same point (compressed 0x02/0x03 || X, hybrid " +
      "0x06/0x07 || X || Y) is rejected rather than decoded.",
    sharedSecret:
      "The 32-byte X coordinate of the shared point (SP 800-56A Rev 3 Z). " +
      "The module derives it into a non-extractable HKDF key; it is recorded " +
      "here as bytes only for the check.",
    kdf: "HKDF-SHA-256",
    keyAgreementLabel: KEY_AGREEMENT_LABEL,
    keyAgreement:
      "One SP 800-56C two-step HKDF-SHA-256 call over Z: salt = 64 zero " +
      "bytes, info = FixedInfo = uPartyInfo || vPartyInfo, L = 2048 bits. " +
      "uPartyInfo = keyAgreementLabel || protocolName || 'initiator' || " +
      "eInitiatorPub; vPartyInfo = keyAgreementLabel || protocolName || " +
      "'responder' || eResponderPub; every item fixed-length, 266 bytes in " +
      "all. The first three 32-byte blocks of the output are ee (the Noise " +
      "ee input), ka (the rotation input) and historyInput; the rest is " +
      "discarded.",
    sessionLabel: SESSION_LABEL,
    confirmKeyLabel: CONFIRM_KEY_LABEL,
    initiatorConfirmLabel: INITIATOR_CONFIRM_LABEL,
    responderConfirmLabel: RESPONDER_CONFIRM_LABEL,
    prologue:
      "u16be(len(initiatorHello)) || initiatorHello || " +
      "u16be(len(responderHello)) || responderHello, each hello the UTF-8 " +
      "JSON bytes as sent (base64url-encoded as message 1's and message 2's " +
      "hello field). The responder's hello holds a member no reader knows, " +
      "bound all the same.",
    requestEncryptionFlag:
      "Single byte (0x01 if the party requests the additional " +
      "application-encryption layer, else 0x00), MixHash'd as that message's " +
      "handshake payload right after the party's e token. MixHash only.",
    note:
      "h0 = protocolName zero-padded to 32 bytes (it is exactly 32, so h0 is " +
      "the name itself); ck0 = h0. Tokens (PSK mode -- each e is " +
      "MixHash then MixKey; each flag is MixHash'd as the message payload): " +
      "MixHash(prologue), MixKeyAndHash(psk), MixHash(eInitiatorPub), " +
      "MixKey(eInitiatorPub), MixHash(initiatorFlagByte), MixHash(eResponderPub), " +
      "MixKey(eResponderPub), MixHash(responderFlagByte), MixKey(ee). sessionKey " +
      "= HKDF(ck||h, sessionLabel, 32); confirmKey = HKDF(ck, confirmKeyLabel, " +
      "32); responder confirm = HMAC(confirmKey, label||h||scheduleByte), " +
      "scheduleByte 0x00 for msg2's confirm (the current secret) and 0x01 " +
      "for its previousConfirm (the previous secret); initiator " +
      "confirm = HMAC(confirmKey, label||h||usedPreviousByte||" +
      "wrappedInitiatorValue), usedPreviousByte 0x01 when the initiator " +
      "completed under its previous secret, else 0x00.",
    initiatorWrapLabel: INITIATOR_WRAP_LABEL,
    responderWrapLabel: RESPONDER_WRAP_LABEL,
    nextSecretLabel: NEXT_SECRET_LABEL,
    rotation:
      "Each wrapped value = AES-KW (RFC 3394, default IV) of the party's " +
      "32-byte value under HKDF(sessionKey, that party's wrap label, 32). " +
      "nextSecret = HKDF(ka || initiatorValue || responderValue, " +
      "nextSecretLabel, 32). The initiator's wrapped value travels in msg3, " +
      "the responder's as the terms message 2 field responderValue.",
    historyLabelPrefix: HISTORY_LABEL_PREFIX,
    history:
      "verifier = HKDF(secret, prefix + 'verifier', 32). A proof = " +
      "HMAC(HKDF(verifier || historyInput, prefix + 'proof-<sender role>', 32), " +
      "eInitiatorPub || eResponderPub), under the verifier of the sender's " +
      "current secret. A behind notice = HMAC(HKDF(verifier || historyInput, prefix + " +
      "'notice-<sender role>', 32), u32be(count) || eInitiatorPub || " +
      "eResponderPub), under the verifier of the peer's secret.",
  },
  inputs: {
    pskHex: hex(psk),
    previousPskHex: hex(previousPsk),
    initiatorEphemeralPrivateHex: hex(eInitPriv),
    responderEphemeralPrivateHex: hex(eRespPriv),
    initiatorValueHex: hex(initiatorValue),
    responderValueHex: hex(responderValue),
  },
  derived: {
    initiatorEphemeralPublicHex: hex(eInitPub),
    responderEphemeralPublicHex: hex(eRespPub),
    dhSharedSecretHex: hex(dh),
    keyAgreementFixedInfoHex: hex(fixedInfo),
    keyAgreementEeHex: hex(eeInput),
    keyAgreementKaHex: hex(ka),
    keyAgreementHistoryInputHex: hex(historyInput),
    initiatorHelloHex: hex(initiatorHello),
    responderHelloHex: hex(responderHello),
    prologueHex: hex(prologue),
    chainingKeyHex,
    confirmKeyHex,
    nextSecretHex: hex(nextSecret),
    nextSecret: b64url(nextSecret),
  },
  history,
  cases,
  suite4,
  externalAnchors: {
    note:
      "The externally-published references the handshake core corresponds to. " +
      "Verified in this generator and re-verified in kex.test.ts.",
    p256ScalarMultiplicationAndEcdh: {
      curve: "P-256",
      ...P256_ANCHOR,
      sharedSecretHex: P256_ANCHOR.publicKeyXHex,
      note:
        "generatorXHex/generatorYHex are the P-256 base point published in " +
        "SP 800-186 section 3.2.1.3; privateKeyHex with publicKeyXHex/" +
        "publicKeyYHex is RFC 6979 section A.2.5's P-256 key pair. " +
        "ECDH(privateKey, generator) and ECDH(1, publicKey) both equal " +
        "sharedSecretHex, which is publicKeyXHex, because the ECDH shared " +
        "secret over this curve is the X coordinate of the shared point.",
    },
    rfc5869TestCase3: {
      hash: "SHA-256",
      ikmHex: TC3.ikm,
      saltHex: "",
      infoHex: "",
      length: 42,
      okmHex: TC3.okm,
      note:
        "noiseHkdf(ck = 32 zero bytes, ikm, 2) truncated to 42 bytes equals " +
        "this OKM, anchoring the Noise chaining HKDF to standard HKDF.",
    },
    rfc3394Section4_6: {
      ...RFC3394_4_6,
      note:
        "256 bits of key data wrapped under a 256-bit KEK, the shape of each " +
        "rotation wrap. The generator's id-aes256-wrap and the module's " +
        "crypto.subtle AES-KW both reproduce it.",
    },
    mlKem1024: {
      ...ML_KEM_1024_ANCHOR,
      note:
        "A published FIPS 203 ML-KEM-1024 known answer. The key pair " +
        "expanded from seedHex (d || z) has encapsulationKeyHex as its " +
        "encapsulation key, and ciphertextHex decapsulates under it to " +
        "sharedSecretHex. node:crypto reproduces it here, and kex tests " +
        "check the platform's crypto.subtle against it.",
    },
  },
};

process.stdout.write(JSON.stringify(vector, null, 2) + "\n");
