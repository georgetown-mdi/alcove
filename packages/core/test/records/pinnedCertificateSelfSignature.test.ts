import { describe, expect, test } from "vitest";

import { resolvePartnerCertificateOrAbort } from "../../src/exchange/signingChecks.ts";
import { createMessagePipe } from "../../src/connection/messageConnection.ts";
import { getDefaultLinkageTerms } from "../../src/defaults/builtInLinkageTerms.ts";
import {
  ReceiptVerificationError,
  exchangeSignedReceipt,
} from "../../src/records/signedReceipt.ts";
import {
  computeCertificateFingerprint,
  createSuccessionStatement,
  generateSigningIdentity,
  partnerCertificateCondition,
  signingKeyHandleFromIdentity,
} from "../../src/records/signingIdentity.ts";

import type { MlDsa87Support } from "../../src/records/mlDsa87.ts";
import type {
  PartnerCertificateMove,
  PinnedCertificateSelfSignature,
} from "../../src/exchange/signingChecks.ts";
import type { ReceiptContent } from "../../src/records/signedReceipt.ts";
import type {
  DualSigningCertificate,
  SigningCertificate,
  SuccessionStatement,
} from "../../src/records/signingIdentity.ts";

// The terms exchange tells its caller how it checked the certificate a pin
// now names, on a first contact and on a move, without changing what it
// accepts or refuses (docs/spec/SIGNED_RECEIPT.md, "Limits").

const VERIFIES: MlDsa87Support = {
  verifies: async () => true,
  signs: async () => false,
};
const NEITHER: MlDsa87Support = {
  verifies: async () => false,
  signs: async () => false,
};

const IDENTITY = "Upgrader Co";
const v1 = await generateSigningIdentity(IDENTITY);
const dual = await generateSigningIdentity(IDENTITY, { format: "v2" });
const otherDual = await generateSigningIdentity(IDENTITY, { format: "v2" });
const partner = await generateSigningIdentity("Pinner Co");

/** `dual`'s certificate with another certificate's ML-DSA-87 self-signature:
 * its ECDSA self-signature and its fingerprint are `dual`'s. */
const mlDsaTampered: DualSigningCertificate = {
  ...(dual.certificate as DualSigningCertificate),
  mlDsaSignature: (otherDual.certificate as DualSigningCertificate)
    .mlDsaSignature,
};

const succession = await createSuccessionStatement(
  await signingKeyHandleFromIdentity(v1),
  dual.certificate,
);
const v1Fingerprint = await computeCertificateFingerprint(v1.certificate);
const dualFingerprint = await computeCertificateFingerprint(dual.certificate);

interface Resolution {
  presented: SigningCertificate;
  mlDsa87: MlDsa87Support;
  pinnedFingerprint?: string;
  partnerSuccession?: SuccessionStatement;
  /** What the move recorder answers. */
  recordsMove?: boolean;
}

/** Resolve `presented` at the terms exchange, collecting what each callback
 * was given. */
async function resolve(resolution: Resolution) {
  const [conn] = createMessagePipe();
  const pinned: Array<[string, PinnedCertificateSelfSignature]> = [];
  const moved: Array<[PartnerCertificateMove, PinnedCertificateSelfSignature]> =
    [];
  const unrecorded: Array<
    [PartnerCertificateMove, PinnedCertificateSelfSignature]
  > = [];
  const outcome = await resolvePartnerCertificateOrAbort(conn, {
    partnerCertificate: resolution.presented,
    partnerCertificateMalformed: false,
    pinnedFingerprint: resolution.pinnedFingerprint,
    partnerAgreedIdentity: IDENTITY,
    partnerSuccession: resolution.partnerSuccession,
    mlDsa87: resolution.mlDsa87,
    onPartnerCertificatePinned: (fingerprint, selfSignature) => {
      pinned.push([fingerprint, selfSignature]);
    },
    onPartnerCertificateMoved: (move, selfSignature) => {
      moved.push([{ ...move }, selfSignature]);
      return resolution.recordsMove ?? true;
    },
    onPartnerCertificateMoveUnrecorded: (move, selfSignature) => {
      unrecorded.push([{ ...move }, selfSignature]);
    },
  }).then(
    (fingerprint) => ({ fingerprint, refusal: undefined }),
    (refusal: unknown) => ({ fingerprint: undefined, refusal }),
  );
  return { ...outcome, pinned, moved, unrecorded };
}

describe("a first contact tells the caller how the adopted certificate was checked", () => {
  test("a dual certificate on a runtime that cannot verify ML-DSA-87 is pinned as not checked", async () => {
    const result = await resolve({
      presented: dual.certificate,
      mlDsa87: NEITHER,
    });
    expect(result.fingerprint).toBe(dualFingerprint);
    expect(result.pinned).toEqual([[dualFingerprint, "ml-dsa-87-not-checked"]]);
  });

  test("a dual certificate on a runtime that verifies ML-DSA-87 is pinned as verified", async () => {
    const result = await resolve({
      presented: dual.certificate,
      mlDsa87: VERIFIES,
    });
    expect(result.pinned).toEqual([[dualFingerprint, "verified"]]);
  });

  test("a certificate with no ML-DSA-87 key is pinned as verified on either runtime", async () => {
    for (const mlDsa87 of [NEITHER, VERIFIES]) {
      const result = await resolve({ presented: v1.certificate, mlDsa87 });
      expect(result.pinned).toEqual([[v1Fingerprint, "verified"]]);
    }
  });

  test("an ML-DSA-87 self-signature that does not verify is pinned unchecked where it cannot be checked, and refused where it can", async () => {
    const unchecked = await resolve({
      presented: mlDsaTampered,
      mlDsa87: NEITHER,
    });
    expect(unchecked.pinned).toEqual([
      [dualFingerprint, "ml-dsa-87-not-checked"],
    ]);

    const checked = await resolve({
      presented: mlDsaTampered,
      mlDsa87: VERIFIES,
    });
    expect(checked.refusal).toBeInstanceOf(ReceiptVerificationError);
    expect(partnerCertificateCondition(checked.refusal)).toBe("unverified");
    expect(checked.pinned).toEqual([]);
  });
});

describe("a move tells the caller how the successor was checked", () => {
  const move = { predecessor: v1Fingerprint, successor: dualFingerprint };

  const runtimes = [
    ["cannot verify", NEITHER, "ml-dsa-87-not-checked"],
    ["verifies", VERIFIES, "verified"],
  ] as const;

  test.each(runtimes)(
    "a recorded move on a runtime that %s ML-DSA-87 passes the successor's state",
    async (_runtime, mlDsa87, selfSignature) => {
      const result = await resolve({
        presented: dual.certificate,
        pinnedFingerprint: v1Fingerprint,
        partnerSuccession: succession,
        mlDsa87,
      });
      expect(result.fingerprint).toBe(dualFingerprint);
      expect(result.moved).toEqual([[move, selfSignature]]);
      expect(result.unrecorded).toEqual([]);
    },
  );

  test.each(runtimes)(
    "a move no caller recorded, on a runtime that %s ML-DSA-87, passes the same state on",
    async (_runtime, mlDsa87, selfSignature) => {
      const result = await resolve({
        presented: dual.certificate,
        pinnedFingerprint: v1Fingerprint,
        partnerSuccession: succession,
        mlDsa87,
        recordsMove: false,
      });
      expect(result.fingerprint).toBe(dualFingerprint);
      expect(result.unrecorded).toEqual([[move, selfSignature]]);
    },
  );

  test("a successor whose ML-DSA-87 self-signature does not verify moves unchecked where it cannot be checked, and is refused where it can", async () => {
    const unchecked = await resolve({
      presented: mlDsaTampered,
      pinnedFingerprint: v1Fingerprint,
      partnerSuccession: succession,
      mlDsa87: NEITHER,
    });
    expect(unchecked.moved).toEqual([[move, "ml-dsa-87-not-checked"]]);

    const checked = await resolve({
      presented: mlDsaTampered,
      pinnedFingerprint: v1Fingerprint,
      partnerSuccession: succession,
      mlDsa87: VERIFIES,
    });
    expect(partnerCertificateCondition(checked.refusal)).toBe("unverified");
    expect(checked.moved).toEqual([]);
    expect(checked.unrecorded).toEqual([]);
  });
});

describe("what checks a pinned certificate's ML-DSA-87 self-signature later", () => {
  // Measured for the notices' wording: the terms exchange of a later run with
  // the pin on file compares fingerprints only, and the receipt swap of that
  // run checks the self-signature where its runtime verifies ML-DSA-87.
  const content: ReceiptContent = {
    termsHash: "dGVybXNIYXNo",
    initiatorToResponderPayload: "aTJyUGF5bG9hZA",
    responderToInitiatorPayload: "cjJpUGF5bG9hZA",
    binder: "YmluZGVy",
  };

  /** The swap where the dual party presents `mlDsaTampered` to a partner
   * holding its pin on `mlDsa87`: the partner's outcome. */
  async function swapAgainstPin(mlDsa87: MlDsa87Support) {
    const [initiatorConn, responderConn] = createMessagePipe();
    const send = initiatorConn.send.bind(initiatorConn);
    initiatorConn.send = (frame) =>
      send({
        ...(frame as Record<string, unknown>),
        certificate: mlDsaTampered,
      });
    let told = 0;
    const initiator = exchangeSignedReceipt(initiatorConn, "initiator", {
      signer: await signingKeyHandleFromIdentity(dual),
      pinnedFingerprint: await computeCertificateFingerprint(
        partner.certificate,
      ),
      partnerIdentity: "Pinner Co",
      content,
      partnerTerms: getDefaultLinkageTerms("Pinner Co"),
    }).catch(() => undefined);
    const responder = await exchangeSignedReceipt(responderConn, "responder", {
      signer: await signingKeyHandleFromIdentity(partner),
      pinnedFingerprint: dualFingerprint,
      partnerIdentity: IDENTITY,
      content,
      partnerTerms: getDefaultLinkageTerms(IDENTITY),
      mlDsa87,
      onPartnerMlDsa87NotChecked: () => {
        told += 1;
      },
    }).then(
      () => undefined,
      (refusal: unknown) => refusal,
    );
    await initiatorConn.close();
    await responderConn.close();
    await initiator;
    return { refusal: responder, told };
  }

  test("the terms exchange of a later run with the pin on file does not check it", async () => {
    const result = await resolve({
      presented: mlDsaTampered,
      pinnedFingerprint: dualFingerprint,
      mlDsa87: VERIFIES,
    });
    expect(result.fingerprint).toBe(dualFingerprint);
    expect(result.refusal).toBeUndefined();
  });

  test("the receipt swap of a later run that verifies ML-DSA-87 checks it and refuses one that does not verify", async () => {
    const { refusal } = await swapAgainstPin(VERIFIES);
    expect(refusal).toBeInstanceOf(ReceiptVerificationError);
    expect((refusal as Error).message).toMatch(
      /partner certificate is not trusted.*ML-DSA-87 self-signature does not verify/,
    );
  });

  test("the receipt swap of a run that cannot verify ML-DSA-87 takes it and says so", async () => {
    const { refusal, told } = await swapAgainstPin(NEITHER);
    expect(refusal).toBeUndefined();
    expect(told).toBe(1);
  });
});
