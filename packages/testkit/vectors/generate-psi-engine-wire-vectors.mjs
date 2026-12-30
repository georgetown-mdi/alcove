// Regenerates psi-engine-wire-vectors.json: byte-for-byte known-answer vectors
// for the PSI sets of protocol version 2 -- the setup, request and response,
// each packed 49-byte P-384 points (docs/spec/PROTOCOL.md, PSI set framing) --
// with the setup's sorting permutation and the match's association table. Run
// from the repo root:
//
//   node packages/testkit/vectors/generate-psi-engine-wire-vectors.mjs
//   npm run format            # this script emits one array element per line;
//                             # format applies the repo's compact JSON layout
//
// Purpose: the interop anchor between the engine's two backends. The file pins
// the bytes the WebAssembly engine makes for fixed keys and inputs;
// psiEngineWireVectors.test.ts holds the WebAssembly engine to them and
// psiEngineWireVectorsNative.test.ts (with verify-native-wire-vectors.mjs) the
// native addon, so a backend or an engine re-vendor that changes a byte fails.
//
// Masking is deterministic for a fixed key and input (k x H(m), no nonce),
// which is why fixed-key vectors are byte-stable -- checked here by generating
// twice. Each key is 48 bytes with a leading zero byte, so it is below the
// P-384 group order.
//
// Distinct from psi-intersection-vectors.json, which pins the resolved
// intersection and association mapping rather than the bytes, and from
// psi-p384-masking-vectors.json, which pins the masking map itself against an
// independent reference.

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import PSI from "@openmined/psi.js";

const SUITE = 0;
const POINT_BYTES = 49;

const SERVER_KEY = new Uint8Array(48).fill(0x11);
SERVER_KEY[0] = 0x00;
const CLIENT_KEY = new Uint8Array(48).fill(0x22);
CLIENT_KEY[0] = 0x00;

const SERVER_INPUTS = [
  "Alice",
  "Bob",
  "Carol",
  "David",
  "Elizabeth",
  "Frank",
  "Greta",
];
const CLIENT_INPUTS = ["Carol", "Elizabeth", "Henry"];

// Key strings holding a lone surrogate, as a key built from a custom
// standardization can. The library replaces each with U+FFFD before the engine
// sees it (replaceLoneSurrogates), so the elements are those of the replaced
// strings; the vector stores the raw inputs and the bytes of the replaced ones.
const LONE_SURROGATE_SERVER_INPUTS = [
  "a\ud800b",
  "c\udc00",
  "\udc00\ud800",
  "e\ud83d\ude00",
  "plain",
];
const LONE_SURROGATE_CLIENT_INPUTS = [
  "\udc00\ud800",
  "c\udc00",
  "a\ufffdb",
  "e\ud83d\ude00",
  "absent",
];

const toHex = (bytes) => Buffer.from(bytes).toString("hex");

const psi = await PSI();

function copyIn(source) {
  const bytes = psi.allocateBytes(source.byteLength);
  bytes.view().set(source);
  return bytes;
}

function mask(key, inputs) {
  const encoded = inputs.map((input) => new TextEncoder().encode(input));
  const total = encoded.reduce((sum, value) => sum + value.byteLength, 0);
  const values = psi.allocateBytes(total);
  const offsets = psi.allocateIndices(encoded.length + 1);
  const out = psi.allocateBytes(encoded.length * POINT_BYTES);
  let at = 0;
  encoded.forEach((value, index) => {
    values.view().set(value, at);
    offsets.view()[index] = at;
    at += value.byteLength;
  });
  offsets.view()[encoded.length] = at;
  key.maskValues(values, offsets, out);
  const points = out.view().slice();
  values.free();
  offsets.free();
  out.free();
  return points;
}

function generate(serverInputs, clientInputs) {
  const server = psi.keyFromBytes(SUITE, SERVER_KEY);
  const client = psi.keyFromBytes(SUITE, CLIENT_KEY);

  const setup = copyIn(mask(server, serverInputs));
  const permutation = psi.allocateIndices(serverInputs.length);
  psi.sortPoints(SUITE, setup, permutation);
  const setupBytes = setup.view().slice();
  const sortingPermutation = [...permutation.view()];
  permutation.free();

  const request = mask(client, clientInputs);
  const requestIn = copyIn(request);
  const responseOut = psi.allocateBytes(request.byteLength);
  server.reMaskPoints(requestIn, responseOut);
  const response = responseOut.view().slice();
  requestIn.free();
  responseOut.free();

  const match = client.createMatch();
  match.addSetupPiece(setup);
  match.sealSetup();
  setup.free();
  const responseIn = copyIn(response);
  match.matchResponsePiece(responseIn);
  responseIn.free();
  const { matchCount } = match.finish();
  const local = psi.allocateIndices(matchCount);
  const partner = psi.allocateIndices(matchCount);
  match.copyMatches(local, partner);
  const associationTable = [[...local.view()], [...partner.view()]];
  local.free();
  partner.free();
  match.delete();
  server.delete();
  client.delete();

  return {
    setupHex: toHex(setupBytes),
    sortingPermutation,
    requestHex: toHex(request),
    responseHex: toHex(response),
    associationTable,
  };
}

// Generate twice and assert byte-stability, so a future engine that is NOT
// deterministic for a fixed key cannot silently produce a fixture the consumer
// test can never reproduce.
const first = generate(SERVER_INPUTS, CLIENT_INPUTS);
const second = generate(SERVER_INPUTS, CLIENT_INPUTS);
// The elements are those of the replaced strings, which String.prototype
// .toWellFormed makes here independently of the library's replacement.
const wellFormed = (inputs) => inputs.map((input) => input.toWellFormed());
const loneSurrogateOutputs = generate(
  wellFormed(LONE_SURROGATE_SERVER_INPUTS),
  wellFormed(LONE_SURROGATE_CLIENT_INPUTS),
);
if (
  JSON.stringify(first) !== JSON.stringify(second) ||
  JSON.stringify(loneSurrogateOutputs) !==
    JSON.stringify(
      generate(
        wellFormed(LONE_SURROGATE_SERVER_INPUTS),
        wellFormed(LONE_SURROGATE_CLIENT_INPUTS),
      ),
    )
) {
  throw new Error(
    "PSI engine output is not deterministic for a fixed key; byte-level " +
      "known-answer vectors are not valid for this engine.",
  );
}

const doc = {
  description:
    "Byte-for-byte known-answer vectors for the PSI sets of protocol version " +
    "2: a setup, a request and a response, each packed 49-byte compressed " +
    "P-384 points, with the setup's sorting permutation (entry j is the input " +
    "index of sorted point j) and the association table (client request " +
    "indices, then the setup positions they match, in request order). Each " +
    "output is the exact bytes the vendored WebAssembly engine makes for the " +
    "fixed keys and inputs below; the native addon must reproduce them. " +
    "Regenerate with generate-psi-engine-wire-vectors.mjs in this directory.",
  protocolVersion: 2,
  suite: "P384_XMD:SHA-384_SSWU_RO_",
  dst: "ALCOVE-PSI-V02-with-P384_XMD:SHA-384_SSWU_RO_",
  pointBytes: POINT_BYTES,
  serverKeyHex: toHex(SERVER_KEY),
  clientKeyHex: toHex(CLIENT_KEY),
  serverInputs: SERVER_INPUTS,
  clientInputs: CLIENT_INPUTS,
  ...first,
  loneSurrogate: {
    serverInputs: LONE_SURROGATE_SERVER_INPUTS,
    clientInputs: LONE_SURROGATE_CLIENT_INPUTS,
    ...loneSurrogateOutputs,
  },
};

const outPath = fileURLToPath(
  new URL("./psi-engine-wire-vectors.json", import.meta.url),
);
writeFileSync(outPath, JSON.stringify(doc, null, 2) + "\n");
console.log(`wrote psi engine wire vectors to ${outPath}`);
