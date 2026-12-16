// Regenerates signing-cert-vectors.json: the cross-implementation vectors for
// the signing certificate and identity file. Run from the repo root AFTER
// building core, with `openssl` on PATH:
//
//   npm run build -w packages/core
//   node packages/core/test/vectors/generate-signing-cert-vectors.mjs
//   npm run format
//
// ECDSA signing is randomized, so a signature is not a known answer and this
// file does not pin one produced by the module under test. What it pins instead:
//
//   - The deterministic anchors -- the public coordinates derived from the fixed
//     private scalar, and the certificate fingerprint, which covers the body and
//     never the signature. Any implementation given the same key and identity
//     reproduces both exactly.
//   - A verify-only self-signature produced by OPENSSL, over signed bytes this
//     script assembles from the spec rather than from the module under test. Two
//     independent things therefore have to agree for the checked-in certificate
//     to parse: the canonical signed-byte layout, and the fixed-length raw r||s
//     signature encoding. Both the Node suite and the browser suite (real
//     Chromium, a different crypto implementation) load these certificates, so
//     the vector is what provides interop with an implementation outside this
//     codebase.
//
// The `domain` labels and body shape below restate docs/spec/SIGNED_RECEIPT.md
// by design, not import it from signingIdentity.ts: a divergence between the
// two shows up as a checked-in certificate that no longer parses.
//
// The `v2` section beside the v1 vectors holds the v2 certificates (dual and
// ECDSA-only), their identity files, and the succession statements. Its ECDSA
// signatures, the certificates' and the statements', come from openssl as the
// v1 ones do. Its ML-DSA-87 self-signatures come from `crypto.subtle`, the one
// ML-DSA-87 signer this codebase has: the container's openssl has none. A
// vector made there cannot confirm that `crypto.subtle` signs the pure form
// with an empty context, which only a signature from a producer outside this
// codebase can (docs/spec/SIGNED_RECEIPT.md, Limits). Both signatures are
// randomized, so neither is a known answer.

import { execFileSync } from "node:child_process";
import { createPrivateKey } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  computeCertificateFingerprint,
  generateSigningIdentity,
} from "../../dist/core.esm.js";
import { canonicalBytes } from "../../dist/testing.esm.js";

const CERTIFICATE_VERSION = "alcove-signing-cert/v1";
const IDENTITY_VERSION = "alcove-signing-identity/v1";
const CERTIFICATE_V2_VERSION = "alcove-signing-cert/v2";
const IDENTITY_V2_VERSION = "alcove-signing-identity/v2";
const SUCCESSION_DOMAIN = "alcove-signing-cert-succession/v1";
const ML_DSA_87 = { name: "ML-DSA-87" };
const ECDSA_ONLY_RUNTIME = {
  signs: async () => false,
  verifies: async () => false,
};
const ALGORITHM = "ecdsa-p256-sha256";
const SIGNATURE_DOMAIN = "alcove-signing-cert-signature/v2";

const toBase64Url = (bytes) => Buffer.from(bytes).toString("base64url");

/** The certificate body exactly as docs/spec/SIGNED_RECEIPT.md specifies it. */
function certificateBody(identity, publicKey) {
  return {
    version: CERTIFICATE_VERSION,
    algorithm: ALGORITHM,
    identity,
    publicKey: {
      kty: publicKey.kty,
      crv: publicKey.crv,
      x: publicKey.x,
      y: publicKey.y,
    },
  };
}

function signatureInput(body) {
  return canonicalBytes({ domain: SIGNATURE_DOMAIN, certificate: body });
}

/**
 * Sign `message` with `jwk` by shelling out to the openssl CLI, returning the
 * unpadded base64url raw r||s. openssl emits a DER SEQUENCE of two INTEGERs;
 * `openssl asn1parse` prints them, so the two field elements are read from
 * openssl's own parse rather than from a DER decoder written here.
 */
function signWithOpenssl(jwk, message) {
  const dir = mkdtempSync(join(tmpdir(), "alcove-vectors-"));
  const keyPath = join(dir, "key.pem");
  const msgPath = join(dir, "message.bin");
  const sigPath = join(dir, "signature.der");
  writeFileSync(
    keyPath,
    createPrivateKey({ key: jwk, format: "jwk" }).export({
      type: "pkcs8",
      format: "pem",
    }),
  );
  writeFileSync(msgPath, Buffer.from(message));
  execFileSync("openssl", [
    "dgst",
    "-sha256",
    "-sign",
    keyPath,
    "-out",
    sigPath,
    msgPath,
  ]);
  const parsed = execFileSync("openssl", [
    "asn1parse",
    "-inform",
    "DER",
    "-in",
    sigPath,
  ]).toString();
  const fields = [...parsed.matchAll(/INTEGER\s+:([0-9A-F]+)/g)].map(
    (m) => m[1],
  );
  if (fields.length !== 2)
    throw new Error(
      `expected openssl to emit two INTEGER fields, got ${fields.length}`,
    );
  return toBase64Url(
    Buffer.concat(
      fields.map((hex) => Buffer.from(hex.padStart(64, "0"), "hex")),
    ),
  );
}

/** The v2 certificate body: the v1 members, and the ML-DSA-87 public key in a
 * dual certificate. */
function certificateBodyV2(identity, publicKey, mlDsaPublicKey) {
  return {
    ...certificateBody(identity, publicKey),
    version: CERTIFICATE_V2_VERSION,
    ...(mlDsaPublicKey !== undefined && {
      mlDsaPublicKey: {
        kty: mlDsaPublicKey.kty,
        alg: mlDsaPublicKey.alg,
        pub: mlDsaPublicKey.pub,
      },
    }),
  };
}

/** A pure ML-DSA-87 signature, empty context, through crypto.subtle. */
async function signWithMlDsa87(jwk, message) {
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: jwk.kty, alg: jwk.alg, pub: jwk.pub, priv: jwk.priv },
    ML_DSA_87,
    false,
    ["sign"],
  );
  return toBase64Url(
    new Uint8Array(await crypto.subtle.sign(ML_DSA_87, key, message)),
  );
}

const path = fileURLToPath(
  new URL("./signing-cert-vectors.json", import.meta.url),
);
const data = JSON.parse(readFileSync(path, "utf8"));

for (const vector of data.vectors) {
  const identity = await generateSigningIdentity(vector.identity, {
    privateKey: vector.privateKey,
  });
  const publicKey = identity.certificate.publicKey;
  const body = certificateBody(vector.identity, publicKey);
  const signature = signWithOpenssl(vector.privateKey, signatureInput(body));
  const certificate = { ...body, signature };
  vector.expected = {
    publicKeyX: publicKey.x,
    publicKeyY: publicKey.y,
    fingerprint: await computeCertificateFingerprint(body),
  };
  vector.certificate = certificate;
  vector.identityFile = {
    version: IDENTITY_VERSION,
    privateKey: vector.privateKey,
    certificate,
  };
}

data.externalAnchors = {
  signatureProducer: execFileSync("openssl", ["version"]).toString().trim(),
  note:
    "Every checked-in self-signature was produced by the openssl CLI named " +
    "above (openssl dgst -sha256 -sign, DER read back through openssl " +
    "asn1parse and re-encoded as the fixed-length raw r||s), over signed bytes " +
    "this generator assembles from docs/spec/SIGNED_RECEIPT.md. A suite that " +
    "parses these certificates is therefore accepting a signature produced " +
    "outside this codebase.",
};

for (const vector of data.v2.vectors) {
  const dual = vector.mlDsaPrivateKey !== undefined;
  const generated = await generateSigningIdentity(vector.identity, {
    format: "v2",
    privateKey: vector.privateKey,
    ...(dual
      ? { mlDsaPrivateKey: vector.mlDsaPrivateKey }
      : { mlDsa87: ECDSA_ONLY_RUNTIME }),
  });
  const publicKey = generated.certificate.publicKey;
  if (
    publicKey.x !== vector.privateKey.x ||
    publicKey.y !== vector.privateKey.y
  )
    throw new Error(`${vector.name}: the private key's coordinates are wrong`);
  if (
    dual &&
    generated.certificate.mlDsaPublicKey?.pub !== vector.mlDsaPrivateKey.pub
  )
    throw new Error(
      `${vector.name}: the ML-DSA-87 public key is not the seed's`,
    );
  const body = certificateBodyV2(
    vector.identity,
    publicKey,
    generated.certificate.mlDsaPublicKey,
  );
  const signed = signatureInput(body);
  const certificate = {
    ...body,
    signature: signWithOpenssl(vector.privateKey, signed),
    ...(dual && {
      mlDsaSignature: await signWithMlDsa87(vector.mlDsaPrivateKey, signed),
    }),
  };
  vector.expected = {
    publicKeyX: publicKey.x,
    publicKeyY: publicKey.y,
    fingerprint: await computeCertificateFingerprint(body),
  };
  vector.certificate = certificate;
  vector.identityFile = {
    version: IDENTITY_V2_VERSION,
    privateKey: vector.privateKey,
    ...(dual && { mlDsaPrivateKey: vector.mlDsaPrivateKey }),
    certificate,
  };
}

const vectorNamed = (name) =>
  [...data.vectors, ...data.v2.vectors].find((vector) => vector.name === name);

for (const succession of data.v2.successions) {
  const predecessor = vectorNamed(succession.predecessor);
  const successor = vectorNamed(succession.successor);
  const predecessorFingerprint = predecessor.expected.fingerprint;
  const successorFingerprint = successor.expected.fingerprint;
  succession.expected = { predecessorFingerprint, successorFingerprint };
  succession.statement = {
    certificate: predecessor.certificate,
    signature: signWithOpenssl(
      predecessor.privateKey,
      canonicalBytes({
        domain: SUCCESSION_DOMAIN,
        predecessor: predecessorFingerprint,
        successor: successorFingerprint,
      }),
    ),
  };
}

data.v2.externalAnchors = {
  signatureProducer: data.externalAnchors.signatureProducer,
  mlDsaSigner: "crypto.subtle, ML-DSA-87, no context member",
  note:
    "Every ECDSA signature in this section, the certificates' and the " +
    "succession statements', was produced by the openssl CLI named above, as " +
    "the v1 ones are. Every ML-DSA-87 self-signature was produced through " +
    "crypto.subtle by this generator, since no producer outside this codebase " +
    "was available: the container's openssl has no ML-DSA-87. A suite that " +
    "accepts one has therefore shown that the module's signed bytes and " +
    "encodings agree with crypto.subtle's own verify, and has NOT shown that " +
    "crypto.subtle signs the pure, empty-context form the spec requires. That " +
    "needs a vector from a producer outside this codebase " +
    "(docs/spec/SIGNED_RECEIPT.md, Limits).",
};

writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
console.log(
  `regenerated ${data.vectors.length} signing-cert vectors and ` +
    `${data.v2.vectors.length} v2 vectors`,
);
