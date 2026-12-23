import { describe, expect, test } from "vitest";

import PSI from "@openmined/psi.js";

import { runExchange } from "../../src/exchange.ts";
import {
  PARTNER_CERTIFICATE_REFUSAL_MESSAGES,
  REPLACED_PARTNER_CERTIFICATE_SENTENCE,
  divergentPartnerCertificate,
  divergentPartnerCertificateMessage,
  resolvePartnerCertificateOrAbort,
} from "../../src/exchange/signingChecks.ts";
import { createMessagePipe } from "../../src/connection/messageConnection.ts";
import { ReceiptVerificationError } from "../../src/records/signedReceipt.ts";
import {
  PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
  PARTNER_CERTIFICATE_UNAUTHORIZED_IDENTITY_ABORT_REASON,
  PARTNER_CERTIFICATE_UNVERIFIED_ABORT_REASON,
} from "../../src/partnerAbortFrame.ts";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  partnerCertificateCondition,
  signingKeyHandleFromIdentity,
} from "../../src/records/signingIdentity.ts";

import type { MessageConnection } from "../../src/connection/messageConnection.ts";
import type { SigningCertificate } from "../../src/records/signingIdentity.ts";
import { prepared } from "../utils/support.ts";

// A partner presenting a certificate other than the pin on file is held to the
// two checks a first contact applies before the refusal offers the step that
// trusts the presented fingerprint (docs/spec/SIGNED_RECEIPT.md, "Certificate
// presentation and first-contact pinning"). A failure withholds that step.

const psiLibrary = await PSI();

const pinnedPartner = await generateSigningIdentity("Responder Co");
const changedPartner = await generateSigningIdentity("Responder Co");
const otherName = await generateSigningIdentity("Elsewhere Co");
const unrelated = await generateSigningIdentity("Unrelated Co");
const pinnedFingerprint = await computeCertificateFingerprint(
  pinnedPartner.certificate,
);
const changedFingerprint = await computeCertificateFingerprint(
  changedPartner.certificate,
);

// The changed certificate's body with another certificate's signature: its
// fingerprint is the changed one, and it does not verify under its own key.
const unverifiedChange: SigningCertificate = {
  ...changedPartner.certificate,
  signature: unrelated.certificate.signature,
};

const initiatorIdentity = await generateSigningIdentity("Initiator Co");
const initiatorFingerprint = await computeCertificateFingerprint(
  initiatorIdentity.certificate,
);
const initiatorSigner = await signingKeyHandleFromIdentity(initiatorIdentity);
const partnerSigner = await signingKeyHandleFromIdentity(pinnedPartner);
const sessionKey = new Uint8Array(32).fill(7) as Uint8Array<ArrayBuffer>;

const TRUST_STEP = "alcove config set --partner-fingerprint=";

/** The step each check failure's message ends with where a pin is on file,
 * written out whole so a byte moving in core fails here. */
const PINNED_STEP = {
  unverified:
    "Their signing identity is damaged. The pin on file is unchanged. Ask " +
    "your partner to make a new signing identity, then run the exchange again.",
  unauthorizedIdentity:
    "The pin on file is unchanged. Ask your partner to sign with the " +
    "certificate bound to the identity in their terms, then run the exchange " +
    "again.",
} as const;

/** The refusal `resolvePartnerCertificateOrAbort` raised, and the frames it
 * sent the partner first. */
async function refusalOf(
  presented: SigningCertificate,
  partnerPredecessor?: { fingerprint: string; replacedOn: string },
): Promise<{ raised: unknown; sent: Array<unknown> }> {
  const sent: Array<unknown> = [];
  const [conn] = createMessagePipe();
  const recording: MessageConnection = {
    send: async (data: unknown) => {
      sent.push(data);
      await conn.send(data);
    },
    receive: (timeoutMs?: number) => conn.receive(timeoutMs),
    close: () => conn.close(),
  };
  const raised = await resolvePartnerCertificateOrAbort(recording, {
    partnerCertificate: presented,
    partnerCertificateMalformed: false,
    pinnedFingerprint,
    partnerAgreedIdentity: "Responder Co",
    ...(partnerPredecessor !== undefined && { partnerPredecessor }),
  }).then(
    () => {
      throw new Error("expected the resolution to refuse");
    },
    (reason: unknown) => reason,
  );
  return { raised, sent };
}

describe("a changed partner certificate is checked before the trust step is offered", () => {
  test("one passing both checks is refused with the trust step bound to its fingerprint", async () => {
    const { raised, sent } = await refusalOf(changedPartner.certificate);
    expect(partnerCertificateCondition(raised)).toBe("divergent");
    expect((raised as Error).message).toBe(
      divergentPartnerCertificateMessage({
        pinned: pinnedFingerprint,
        presented: changedFingerprint,
      }),
    );
    expect(divergentPartnerCertificate(raised)).toEqual({
      pinned: pinnedFingerprint,
      presented: changedFingerprint,
    });
    expect(sent).toEqual([
      expect.objectContaining({
        abortReasons: [PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON],
      }),
    ]);
  });

  test.each([
    {
      check: "self-signature",
      presented: () => unverifiedChange,
      kind: "unverified",
      abortReason: PARTNER_CERTIFICATE_UNVERIFIED_ABORT_REASON,
    },
    {
      check: "terms-identity",
      presented: () => otherName.certificate,
      kind: "unauthorizedIdentity",
      abortReason: PARTNER_CERTIFICATE_UNAUTHORIZED_IDENTITY_ABORT_REASON,
    },
  ] as const)(
    "one failing the $check check is refused for that check, with no trust step",
    async ({ presented, kind, abortReason }) => {
      const { raised, sent } = await refusalOf(presented());
      expect(raised).toBeInstanceOf(ReceiptVerificationError);
      expect(partnerCertificateCondition(raised)).toBe(kind);
      expect((raised as Error).message).toBe(
        `${PARTNER_CERTIFICATE_REFUSAL_MESSAGES[kind]} ${PINNED_STEP[kind]}`,
      );
      expect((raised as Error).message).not.toContain(TRUST_STEP);
      expect((raised as Error).message).not.toContain("partner_fingerprint");
      expect((raised as Error).message).not.toContain("--partner-fingerprint=");
      expect((raised as Error).message).not.toMatch(/\bverified\b/);
      expect(divergentPartnerCertificate(raised)).toBeUndefined();
      expect(sent).toEqual([
        expect.objectContaining({ abortReasons: [abortReason] }),
      ]);
    },
  );

  test("the replaced certificate is held to the same checks before its own trust step", async () => {
    const replaced = {
      fingerprint: changedFingerprint,
      replacedOn: "2026-06-30",
    };
    const passing = await refusalOf(changedPartner.certificate, replaced);
    expect((passing.raised as Error).message).toContain(
      REPLACED_PARTNER_CERTIFICATE_SENTENCE,
    );
    expect((passing.raised as Error).message).toContain(
      `${TRUST_STEP}${changedFingerprint}`,
    );

    const failing = await refusalOf(unverifiedChange, replaced);
    expect(partnerCertificateCondition(failing.raised)).toBe("unverified");
    expect((failing.raised as Error).message).not.toContain(
      REPLACED_PARTNER_CERTIFICATE_SENTENCE,
    );
    expect(divergentPartnerCertificate(failing.raised)).toBeUndefined();
  });
});

describe("a run whose partner presents a changed certificate that fails a check", () => {
  // The initiator pins the responder's certificate, and the responder presents
  // another on the terms envelope. The refusal is the initiator's, before any
  // linkage key or payload row moves.
  function presenting(
    conn: MessageConnection,
    certificate: SigningCertificate,
  ): MessageConnection {
    return {
      send: (data: unknown) =>
        conn.send(
          typeof data === "object" && data !== null && "linkageTerms" in data
            ? { ...data, certificate }
            : data,
        ),
      receive: (timeoutMs?: number) => conn.receive(timeoutMs),
      close: () => conn.close(),
    };
  }

  test.each([
    {
      check: "self-signature",
      presented: unverifiedChange,
      kind: "unverified",
    },
    {
      check: "terms-identity",
      presented: otherName.certificate,
      kind: "unauthorizedIdentity",
    },
  ] as const)(
    "the $check check refuses it at the terms exchange and pins nothing",
    async ({ presented, kind }) => {
      const sent: Array<unknown> = [];
      const [rawInitiator, rawResponder] = createMessagePipe();
      const initiatorConn: MessageConnection = {
        send: async (data: unknown) => {
          sent.push(data);
          await rawInitiator.send(data);
        },
        receive: (timeoutMs?: number) => rawInitiator.receive(timeoutMs),
        close: () => rawInitiator.close(),
      };
      const adopted: Array<string> = [];
      const partner = runExchange(
        presenting(rawResponder, presented),
        "responder",
        prepared("Responder Co", [{ first_name: "Carol" }]),
        {
          psiLibrary,
          signer: partnerSigner,
          partnerFingerprint: initiatorFingerprint,
          sessionKey,
        },
      ).catch((reason: unknown) => reason);
      const raised = await runExchange(
        initiatorConn,
        "initiator",
        prepared("Initiator Co", [{ first_name: "Carol" }]),
        {
          psiLibrary,
          signer: initiatorSigner,
          partnerFingerprint: pinnedFingerprint,
          sessionKey,
          onPartnerCertificatePinned: (fingerprint) => {
            adopted.push(fingerprint);
          },
        },
      ).then(
        () => {
          throw new Error("expected the run to refuse");
        },
        (reason: unknown) => reason,
      );

      expect(partnerCertificateCondition(raised)).toBe(kind);
      expect((raised as Error).message).toBe(
        `${PARTNER_CERTIFICATE_REFUSAL_MESSAGES[kind]} ${PINNED_STEP[kind]}`,
      );
      expect((raised as Error).message).not.toContain(TRUST_STEP);
      expect(divergentPartnerCertificate(raised)).toBeUndefined();
      expect(adopted).toEqual([]);
      expect(
        sent.filter(
          (frame) =>
            !(
              typeof frame === "object" &&
              frame !== null &&
              ("linkageTerms" in frame || "decision" in frame)
            ),
        ),
      ).toEqual([]);

      await rawInitiator.close();
      await rawResponder.close();
      await partner;
    },
  );
});
