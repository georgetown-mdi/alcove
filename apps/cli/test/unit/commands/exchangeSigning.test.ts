import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";

import { MAX_TEXT_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";
import {
  InternalConsistencyError,
  OperatorConfigError,
  UsageError,
} from "@alcove/errors/errors";
import {
  generateSigningIdentity,
  computeCertificateFingerprint,
} from "@alcove/core/records/signingIdentity";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  DISPLAY_TRUNCATION_MARKER,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import type { SigningConfig } from "@alcove/core/config/signing";
import type { SigningIdentity } from "@alcove/core/records/signingIdentity";
import {
  signReceiptContent,
  verifyReceiptSignature,
} from "@alcove/core/records/signedReceipt";
import type { ReceiptContent } from "@alcove/core/records/signedReceipt";
import { saveSigningIdentity } from "@alcove/party-files/signingIdentityFile";

import {
  certificateModeIdentityLocation,
  resolveSigningPersist,
} from "../../../src/commands/exchange";
import { nextStepBeneathFailure } from "../../../src/util/exit";
import { pathAsShellWord } from "../../platformPaths";
import {
  expectNoSigningFolder,
  withConfigHome,
} from "../../signingEnvironment";

let dir: string;

/** The configuration file an exchange would have been given: the only file a
 * freshly adopted partner fingerprint is written into, and unread by every
 * refusal below. */
const configPath = (): string => path.join(dir, "alcove.yaml");

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-signing-test-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** The resolver over the location a run finds for `signing`. */
const resolveAt = (
  signing: SigningConfig | undefined,
  termsIdentity: string | undefined,
  config: string,
  identityFileAsWritten?: string,
) =>
  resolveSigningPersist(
    signing,
    termsIdentity,
    config,
    identityFileAsWritten,
    certificateModeIdentityLocation(signing, config),
  );

const fixedPrivateKey = {
  kty: "EC",
  crv: "P-256",
  x: "JHWxrL6MWMbpKlF5G-EULYpHJ5M6PnEdleg66V0RCvo",
  y: "ZQuEikGWXN5_AKJYN-xh_HjLnqrQG4QpVkzPocFYbJg",
  d: "AwoRGB8mLTQ7QklQV15lbHN6gYiPlp2kq7K5wMfO1dw",
} as const;

const identity = await generateSigningIdentity("Party A", {
  privateKey: fixedPrivateKey,
});

test("returns null when signing is absent (the unsigned path)", async () => {
  await expect(
    resolveAt(undefined, "Party A", configPath()),
  ).resolves.toBeNull();
});

test("returns null for the non-certificate modes", async () => {
  // Neither signs, so neither needs an identity: the identity-file requirement
  // below is certificate mode's alone.
  const none: SigningConfig = { mode: "none" };
  const session: SigningConfig = { mode: "session-derived" };
  await expect(resolveAt(none, "Party A", configPath())).resolves.toBeNull();
  await expect(resolveAt(session, "Party A", configPath())).resolves.toBeNull();
});

test("certificate mode with no location throws rather than running unsigned", async () => {
  await expect(
    resolveSigningPersist(
      { mode: "certificate" },
      "Party A",
      configPath(),
      undefined,
      undefined,
    ),
  ).rejects.toThrow(InternalConsistencyError);
});

test("loads the identity and pin for certificate mode", async () => {
  const identityPath = path.join(dir, "signing-identity.json");
  saveSigningIdentity(identityPath, identity, { exclusive: true });
  const fingerprint = await computeCertificateFingerprint(identity.certificate);
  const config: SigningConfig = {
    mode: "certificate",
    identityFile: identityPath,
    partnerFingerprint: fingerprint,
  };
  const resolved = await resolveAt(config, "Party A", configPath());
  expect(resolved).not.toBeNull();
  expect(resolved!.signer.certificate).toEqual(identity.certificate);
  expect(resolved!.signer.privateKey.extractable).toBe(false);
  expect(resolved!.partnerFingerprint).toBe(fingerprint);
});

test("a live run passes the replaced fingerprint beside the pin, to word a refusal", async () => {
  // Core reads it only for the refusal's message, never in the pin's place
  // (docs/spec/SIGNED_RECEIPT.md, "The replaced fingerprint").
  const identityPath = path.join(dir, "signing-identity.json");
  saveSigningIdentity(identityPath, identity, { exclusive: true });
  const pin = `${"B".repeat(42)}A`;
  const partnerPredecessor = {
    fingerprint: await computeCertificateFingerprint(identity.certificate),
    replacedOn: "2026-12-01",
  };
  const resolved = await resolveAt(
    {
      mode: "certificate",
      identityFile: identityPath,
      partnerFingerprint: pin,
      partnerPredecessor,
    },
    "Party A",
    configPath(),
  );
  expect(resolved!.partnerFingerprint).toBe(pin);
  expect(resolved!.partnerPredecessor).toStrictEqual(partnerPredecessor);
});

test("the identity file's signer signs a receipt that verifies under its certificate", async () => {
  const identityPath = path.join(dir, "signing-identity.json");
  saveSigningIdentity(identityPath, identity, { exclusive: true });
  const resolved = await resolveAt(
    { mode: "certificate", identityFile: identityPath },
    "Party A",
    configPath(),
  );
  const content: ReceiptContent = {
    termsHash: "dGVybXNIYXNo",
    initiatorToResponderPayload: "aTJyUGF5bG9hZA",
    responderToInitiatorPayload: "cjJpUGF5bG9hZA",
    binder: "YmluZGVy",
  };
  const signature = await signReceiptContent(
    resolved!.signer,
    content,
    "initiator",
  );
  expect(
    await verifyReceiptSignature(
      identity.certificate,
      content,
      signature,
      "initiator",
    ),
  ).toBe(true);
});

test("certificate mode with no identity file at the named path is a usage error", async () => {
  const config: SigningConfig = {
    mode: "certificate",
    identityFile: path.join(dir, "does-not-exist.json"),
  };
  await expect(resolveAt(config, "Party A", configPath())).rejects.toThrow(
    UsageError,
  );
  await expect(resolveAt(config, "Party A", configPath())).rejects.toThrow(
    /no signing identity was found/,
  );
});

test("the not-found refusal names a relative path as written beside the absolute path tried", async () => {
  const identityFile = `${dir}${path.sep}gone/../id.json`;
  await expect(
    resolveAt(
      { mode: "certificate", identityFile },
      "Party A",
      configPath(),
      "gone/../id.json",
    ),
  ).rejects.toThrow(
    `found at ${path.join(fs.realpathSync(dir), "id.json")}, the path signing.identity_file 'gone/../id.json' names`,
  );
});

test("the not-found refusal names the configured path once and the command that creates it", async () => {
  const identityFile = path.join(dir, "does-not-exist.json");
  const err = await resolveAt(
    { mode: "certificate", identityFile },
    "Party A",
    configPath(),
  ).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  const message = (err as Error).message;
  expect(message.split(identityFile)).toHaveLength(2);
  expect(message).toContain("or create one there with the command below");
  expect(nextStepBeneathFailure(err)).toBe(
    `  alcove identity fingerprint --config-file=${pathAsShellWord(configPath())}`,
  );
});

test("a long configured path leaves the remedy inside the display cap", async () => {
  // signing.identity_file is bounded only by the schema's min(1), while the
  // composed message truncates at COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH: every
  // character of path the refusal spends twice is one the remedy loses. The
  // components stay under NAME_MAX so the read fails ENOENT (an absent file)
  // rather than on the name's length. The path is built to one length from the
  // filesystem root, so the temp directory's length cannot move the assertion.
  const targetLength = Math.floor(COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH / 2) + 1;
  const directory = path.join(
    path.parse(dir).root,
    ...Array.from({ length: 4 }, () => "d".repeat(100)),
  );
  const identityFile = path.join(
    directory,
    "f".repeat(targetLength - directory.length - path.sep.length),
  );
  expect(identityFile).toHaveLength(targetLength);
  const rendered = await resolveAt(
    { mode: "certificate", identityFile },
    "Party A",
    configPath(),
  ).then(
    () => "",
    (err: unknown) => sanitizeErrorForDisplay(err),
  );
  expect(rendered).toContain("point signing.identity_file at the file you");
  expect(rendered).not.toContain(DISPLAY_TRUNCATION_MARKER);
});

// --- read-only custody on the exchange path ----------------------------------

test.skipIf(process.platform === "win32")(
  "the exchange path reads an identity on a read-only directory and writes nothing",
  async () => {
    // The custody property CLI.md, EXCHANGE_REFERENCE.md, SECURITY_DESIGN.md, and
    // DEPLOYMENT.md all publish, and the whole reason the identity gets a mount of
    // its own: an exchange reads the file and writes neither it, its directory,
    // nor anything beside it. receipt verify's half of the same claim is pinned in
    // verifyReceipt.test.ts; this is the exchange half.
    const mount = fs.mkdtempSync(path.join(dir, "mount-"));
    const identityPath = path.join(mount, "alcove-signing-identity.json");
    saveSigningIdentity(identityPath, identity, { exclusive: true });
    const listing = fs.readdirSync(mount).sort();
    const bytes = fs.readFileSync(identityPath, "utf8");
    const mtimeMs = fs.statSync(identityPath).mtimeMs;
    fs.chmodSync(mount, 0o500);
    try {
      const resolved = await resolveAt(
        { mode: "certificate", identityFile: identityPath },
        "Party A",
        configPath(),
      );
      expect(resolved).not.toBeNull();
      expect(resolved!.signer.certificate).toEqual(identity.certificate);
      expect(resolved!.signer.privateKey.extractable).toBe(false);
      // The artifacts rather than an EACCES: a run with the privilege to ignore
      // the mode still has to leave the directory and the file as it found them.
      expect(fs.readdirSync(mount).sort()).toEqual(listing);
      expect(fs.readFileSync(identityPath, "utf8")).toBe(bytes);
      expect(fs.statSync(identityPath).mtimeMs).toBe(mtimeMs);
    } finally {
      fs.chmodSync(mount, 0o700);
    }
  },
);

// --- certificate mode naming no identity path --------------------------------
// The identity is then at its default location: the signing folder, else a
// file beside the configuration. No file there is the same usage error (exit
// 64) as a named path holding none, and it names `alcove identity fingerprint` as the
// command that makes one.

test("certificate mode naming no identity file signs with the one in the signing folder", async () => {
  const configHome = fs.mkdtempSync(path.join(dir, "config-home-"));
  const folder = path.join(configHome, "alcove");
  fs.mkdirSync(folder, { mode: 0o700 });
  const identityPath = path.join(folder, "alcove-signing-identity.json");
  saveSigningIdentity(identityPath, identity, { exclusive: true });
  const resolved = await withConfigHome(configHome, () =>
    resolveAt({ mode: "certificate" }, "Party A", configPath()),
  );
  expect(resolved!.signer.certificate).toEqual(identity.certificate);
  expect(resolved!.identityFilePath).toBe(identityPath);
});

test("certificate mode naming no identity file signs with one beside the configuration when the signing folder holds none", async () => {
  const configHome = fs.mkdtempSync(path.join(dir, "config-home-"));
  const identityPath = path.join(dir, ".alcove-signing-identity.json");
  saveSigningIdentity(identityPath, identity, { exclusive: true });
  const resolved = await withConfigHome(configHome, () =>
    resolveAt({ mode: "certificate" }, "Party A", configPath()),
  );
  expect(resolved!.identityFilePath).toBe(identityPath);
  expectNoSigningFolder(configHome);
});

test("certificate mode with no identity at the default location is refused, naming the folder and the command that makes one", async () => {
  const configHome = fs.mkdtempSync(path.join(dir, "config-home-"));
  const err = await withConfigHome(configHome, () =>
    resolveAt({ mode: "certificate" }, "Party A", configPath()),
  ).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(err).toBeInstanceOf(UsageError);
  const rendered = sanitizeErrorForDisplay(err);
  expect(rendered).toContain(
    "no signing identity was found at " +
      path.join(configHome, "alcove", "alcove-signing-identity.json") +
      ", in your signing folder.",
  );
  expect(rendered).toContain('signing.mode to "none"');
  expect(rendered).not.toContain(DISPLAY_TRUNCATION_MARKER);
  expect(nextStepBeneathFailure(err)).toBe(
    `  alcove identity fingerprint --config-file=${pathAsShellWord(configPath())}`,
  );
  // Refusing creates nothing: only `alcove identity fingerprint` writes an identity.
  expectNoSigningFolder(configHome);
  expect(fs.readdirSync(dir).sort()).toEqual([path.basename(configHome)]);
});

test("certificate mode with no pin resolves as a first contact", async () => {
  const identityPath = path.join(dir, "signing-identity.json");
  saveSigningIdentity(identityPath, identity, { exclusive: true });
  const config: SigningConfig = {
    mode: "certificate",
    identityFile: identityPath,
  };
  const resolved = await resolveAt(config, "Party A", configPath());
  // This resolver states no pin rule of its own: a block with no pin is a first
  // authenticated contact, which adopts the certificate the partner presents at
  // the terms exchange and records it into the configuration path passed here.
  // The absent pin travels through verbatim, which is what leaves the adoption
  // to the one place that can see the presented certificate.
  expect(resolved).not.toBeNull();
  expect(resolved!.partnerFingerprint).toBeUndefined();
  expect(resolved!.configPath).toBe(configPath());
});

// --- divergence from the run's linkage_terms.identity ------------------------
// The loaded certificate is bound to "Party A" throughout; only the terms
// identity handed to the resolver varies. A diverging run cannot leave both
// parties holding a verifiable receipt on either handshake role -- driven end
// to end in packages/core/test/records/signedReceiptEndToEnd.test.ts -- so this
// boundary refuses it before any credential, terms, or data are sent.

/** A certificate-mode block over the identity saved for this test. */
function certificateModeOver(
  identityPath: string,
  bound: SigningIdentity = identity,
): SigningConfig {
  saveSigningIdentity(identityPath, bound, { exclusive: true });
  return { mode: "certificate", identityFile: identityPath };
}

test("refuses when the loaded identity diverges from the run's terms identity", async () => {
  const config = certificateModeOver(path.join(dir, "signing-identity.json"));
  const rejection = resolveAt(
    config,
    "Party A, Agency A, a@agency-a.gov",
    configPath(),
  );
  // An OperatorConfigError, as its certificate-mode siblings in core are: the
  // CLI classifies it as a configuration error (exit 64) and the message is
  // composed only of this operator's own content.
  await expect(rejection).rejects.toThrow(OperatorConfigError);
  const message = await rejection.catch(
    (err: unknown) => (err as Error).message,
  );
  expect(message).toContain('"Party A"');
  expect(message).toContain('"Party A, Agency A, a@agency-a.gov"');
  expect(message).toContain("linkage_terms.identity");
  expect(message).toContain("so your partner would refuse the certificate");
});

test("the refusal offers the local config edit before the regeneration remedy, with the re-pin caution", async () => {
  const config = certificateModeOver(path.join(dir, "signing-identity.json"));
  const message = await resolveAt(
    config,
    "Party A, Agency A, a@agency-a.gov",
    configPath(),
  ).then(
    () => "",
    (err: unknown) => (err as Error).message,
  );
  // The local config edit is offered before the certificate-regeneration
  // remedy: an operator reading top to bottom sees the cheaper fix first.
  const editIndex = message.indexOf("Set linkage_terms.identity to the name");
  const regenerateIndex = message.indexOf("create a new identity");
  expect(editIndex).toBeGreaterThan(-1);
  expect(regenerateIndex).toBeGreaterThan(editIndex);
  // Regeneration changes the fingerprint the partner has pinned; the caution
  // is what keeps an operator from silently breaking that pin.
  expect(message).toContain("your partner must pin the new one");
  // Both remedies precede the two values they are about. The renderer caps a
  // composed link and `linkage_terms.identity` is bounded only by the terms
  // schema's text cap, so a long name has to truncate the values rather than the
  // remedy the operator acts on.
  expect(message.indexOf('is bound to "Party A"')).toBeGreaterThan(
    regenerateIndex,
  );
});

// The two identities land LAST in the refusal, so whatever the fixed prose
// spends of the renderer's per-link budget comes out of them -- and they are the
// values an operator has to compare to act on it. What erodes that room is copy
// rather than code, so both halves are checks: the fixed prose is held to a
// budget, and a realistic pair is driven through the display boundary whole.

/** Room the refusal must leave for the two identities together, in characters. */
const IDENTITY_PAIR_DISPLAY_BUDGET = 350;

// One realistic pair: the same person and agency written two ways, which is how
// the divergence arises -- an operator rewords `linkage_terms.identity` after
// the certificate was bound. At or past the longest shapes measured against this
// refusal (100 characters bound, 113 in the terms).
const REWORDED_BOUND_IDENTITY =
  "Dana Whitfield, Program Integrity Office, Kentucky State Health Agency, " +
  "dana.whitfield@health.example.gov";
const REWORDED_TERMS_IDENTITY =
  "Dana Whitfield, Office of Program Integrity, Records Unit, State Health " +
  "Agency, dana.whitfield@health.example.gov";

const rewordedIdentity = await generateSigningIdentity(
  REWORDED_BOUND_IDENTITY,
  {
    privateKey: fixedPrivateKey,
  },
);

test("the refusal's fixed prose leaves the identity pair room inside the display cap", async () => {
  const config = certificateModeOver(path.join(dir, "signing-identity.json"));
  const terms = "Party A, Agency A, a@agency-a.gov";
  const message = await resolveAt(config, terms, configPath()).then(
    () => "",
    (err: unknown) => (err as Error).message,
  );
  // The composed message less the two values it names; the certificate this
  // helper saves is bound to "Party A".
  const fixedProse = message.length - "Party A".length - terms.length;
  expect(fixedProse).toBeLessThanOrEqual(
    COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH - IDENTITY_PAIR_DISPLAY_BUDGET,
  );
});

test("a realistic identity pair reaches the operator un-truncated", async () => {
  expect(REWORDED_BOUND_IDENTITY.length).toBeGreaterThanOrEqual(100);
  expect(REWORDED_TERMS_IDENTITY.length).toBeGreaterThanOrEqual(113);
  const config = certificateModeOver(
    path.join(dir, "signing-identity.json"),
    rewordedIdentity,
  );
  const rendered = await resolveAt(
    config,
    REWORDED_TERMS_IDENTITY,
    configPath(),
  ).then(
    () => "",
    (err: unknown) => sanitizeErrorForDisplay(err),
  );
  // Through the sink that caps the link, not the raw message: the cap is what
  // would cut them, and it is the only place the operator ever sees them.
  expect(rendered).toContain(`"${REWORDED_BOUND_IDENTITY}"`);
  expect(rendered).toContain(`"${REWORDED_TERMS_IDENTITY}"`);
  expect(rendered).not.toContain(DISPLAY_TRUNCATION_MARKER);
});

test("a control-character label reaches the operator escaped, once", async () => {
  // The refusal composes both identities RAW; the single escape is the error
  // sink the CLI reports through (exitWithError -> sanitizeErrorForDisplay).
  // Escaping here as well would double every backslash the operator sees, so
  // both halves are asserted: the control bytes are gone, and the escape that
  // removed them ran exactly once.
  const config = certificateModeOver(path.join(dir, "signing-identity.json"));
  const esc = String.fromCharCode(0x1b);
  const label = `Party ${esc}[31mA\nAgency A`;
  const rendered = await resolveAt(config, label, configPath()).then(
    () => "",
    (err: unknown) => sanitizeErrorForDisplay(err),
  );
  expect(rendered).toContain("Party \\x1b[31mA\\x0aAgency A");
  expect(rendered).not.toContain("\\\\x1b");
  // Nothing outside printable ASCII survives to the operator's terminal. The
  // renderer frames a cause chain with its own newline, which is removed first
  // so the assertion is about the escaped fragment rather than that framing.
  expect(/[^\t\x20-\x7e]/.test(rendered.split("\n").join(" "))).toBe(false);
});

// --- a bound label the agreed terms cannot state ------------------------------
// The certificate schema admits a label holding a control or text-direction
// character or private key material, and `alcove identity fingerprint` refuses to bind
// a new one, so a file written before that check is how one still reaches this
// boundary. Its holder cannot author linkage_terms.identity to match it -- the
// terms refuse every one of these rules -- so the remedy the divergence refusal
// offers first is one they cannot perform, and this refusal names the exit that
// exists instead.

/** An obviously fake key block on one line, since the label refuses a line feed
 * before the key rule is reached. */
const FAKE_KEY_IN_A_LABEL =
  "-----BEGIN OPENSSH PRIVATE KEY----- MIIBytes -----END OPENSSH PRIVATE KEY-----";

test("a bound label the terms cannot state is refused with the re-key exit", async () => {
  const esc = String.fromCharCode(0x1b);
  for (const [index, label] of [
    `Records ${esc}[31mUnit`,
    "Records \u202eUnit",
    `Records Unit ${FAKE_KEY_IN_A_LABEL}`,
    `Records Unit ${"o".repeat(MAX_TEXT_LENGTH)}`,
  ].entries()) {
    const config = certificateModeOver(
      path.join(dir, `signing-identity-${index}.json`),
      await generateSigningIdentity(label, { privateKey: fixedPrivateKey }),
    );
    const rejection = resolveAt(
      config,
      "Agency A, a@agency-a.gov",
      configPath(),
    );
    await expect(rejection).rejects.toThrow(OperatorConfigError);
    const rendered = await rejection.then(
      () => "",
      (err: unknown) => sanitizeErrorForDisplay(err),
    );
    expect(rendered).toContain("a name linkage terms cannot hold");
    expect(rendered).toContain(
      "alcove identity fingerprint --force --identity",
    );
    expect(rendered).toContain("pin the new fingerprint");
    // The config edit the terms make impossible is not among the remedies.
    expect(rendered).not.toContain("Set linkage_terms.identity to the name");
    // No byte of the label reaches the operator, raw or escaped: the label is
    // the offending text itself. The terms value it diverges from is still
    // named, since that is the one the operator acts on.
    expect(rendered).not.toContain("Records");
    expect(rendered).not.toContain("\\x1b");
    expect(rendered).not.toContain("\\u202e");
    expect(rendered).not.toContain("MIIBytes");
    expect(rendered).not.toContain("BEGIN OPENSSH PRIVATE KEY");
    expect(rendered).not.toContain("[redacted private key]");
    expect(rendered).toContain('"Agency A, a@agency-a.gov"');
    expect(rendered).not.toContain(DISPLAY_TRUNCATION_MARKER);
  }
});

test("resolves when the loaded identity matches the run's terms identity", async () => {
  const config = certificateModeOver(path.join(dir, "signing-identity.json"));
  await expect(
    resolveAt(config, "Party A", configPath()),
  ).resolves.not.toBeNull();
});

test("resolves when the run has no terms identity", async () => {
  // Nothing to diverge from. A certificate-mode run that names no party is
  // unrunnable for its own reason and is refused ahead of this boundary, by core's
  // assertCertificateModeNamesLocalParty inside prepareForExchange -- so this
  // branch must not restate that refusal in a second spelling.
  const config = certificateModeOver(path.join(dir, "signing-identity.json"));
  await expect(
    resolveAt(config, undefined, configPath()),
  ).resolves.not.toBeNull();
  await expect(resolveAt(config, "", configPath())).resolves.not.toBeNull();
});
