// Confirms the vendored native PSI addon selected for THIS runtime loads and
// reproduces the committed byte-for-byte known-answer vectors (which are the WASM
// engine's output, so a match proves native/WASM interop). Native-only, so a
// minimal install of just the tarball is enough. The vitest native suites run on
// the glibc CI host and select the glibc build, so they cannot exercise the musl
// build; the native_alpine.yaml workflow runs this under node:26-alpine (the
// shipped CLI base image) to close that gap. native_package.yaml runs it with
// the installed node.exe against the addon the Windows MSI installs.
//
// Local (dev machine, uses the workspace install), from the repo root:
//
//   node packages/testkit/vectors/verify-native-wire-vectors.mjs
//
// The fixture path may be passed as argv[2] so the script can run from a scratch
// install directory -- see native_alpine.yaml, which installs the tarball fresh
// inside Alpine and copies this script next to it.
//
// Exits non-zero on any mismatch. Mirrors generate-psi-engine-wire-vectors.mjs.

import { readFileSync } from "node:fs";
import { join } from "node:path";

import loadNative from "@openmined/psi.js/psi_native_node.js";

const fixturePath =
  process.argv[2] ??
  join(process.cwd(), "packages/testkit/vectors/psi-engine-wire-vectors.json");
const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));

const toHex = (bytes) => Buffer.from(bytes).toString("hex");
const keyBytes = (hex) => Uint8Array.from(Buffer.from(hex, "hex"));

const glibc = process.report?.getReport?.().header?.glibcVersionRuntime;
const noGlibc =
  process.platform === "linux"
    ? "musl (no glibc runtime)"
    : `not applicable (${process.platform})`;
console.log(`runtime libc: ${glibc ? `glibc ${glibc}` : noGlibc}`);

const SUITE = 0;
const POINT_BYTES = fixture.pointBytes;

const psi = await loadNative();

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

const server = psi.keyFromBytes(SUITE, keyBytes(fixture.serverKeyHex));
const client = psi.keyFromBytes(SUITE, keyBytes(fixture.clientKeyHex));

const setup = copyIn(mask(server, fixture.serverInputs));
const permutation = psi.allocateIndices(fixture.serverInputs.length);
psi.sortPoints(SUITE, setup, permutation);
const setupBytes = setup.view().slice();
const sortingPermutation = [...permutation.view()];
permutation.free();

const request = mask(client, fixture.clientInputs);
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

const got = {
  setupHex: toHex(setupBytes),
  sortingPermutation,
  requestHex: toHex(request),
  responseHex: toHex(response),
  associationTable,
};

const fields = [
  "setupHex",
  "sortingPermutation",
  "requestHex",
  "responseHex",
  "associationTable",
];
let ok = true;
for (const field of fields) {
  const expected = JSON.stringify(fixture[field]);
  const actual = JSON.stringify(got[field]);
  const pass = actual === expected;
  ok &&= pass;
  console.log(`${pass ? "PASS" : "FAIL"}  ${field}`);
  if (!pass) {
    console.log(`   expected: ${expected}`);
    console.log(`   native:   ${actual}`);
  }
}

console.log(
  ok
    ? "\nOK: native backend reproduces the committed known-answer vectors byte-for-byte"
    : "\nFAIL: native output diverged from the committed vectors",
);
process.exit(ok ? 0 : 1);
