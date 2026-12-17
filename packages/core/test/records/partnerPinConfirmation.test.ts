import { describe, expect, test } from "vitest";

import PSI from "@openmined/psi.js";

import { runExchange } from "../../src/exchange";
import {
  PARTNER_CERTIFICATE_REFUSAL_MESSAGES,
  UNCONFIRMED_PIN_DIVERGENCE_REASON,
  divergentPartnerCertificate,
  divergentPartnerCertificateMessage,
  resolvePartnerCertificateOrAbort,
  unconfirmedPinDivergenceMessage,
} from "../../src/exchange/signingChecks";
import { createMessagePipe } from "../../src/connection/messageConnection";
import { ReceiptVerificationError } from "../../src/records/signedReceipt";
import { statesItsOwnNextStep } from "../../src/errors";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  partnerCertificateCondition,
  signingKeyHandleFromIdentity,
} from "../../src/records/signingIdentity";
import { partnerPinConfirmed } from "../../src/config/signing";
import { prepared } from "../utils/support";

import type { MessageConnection } from "../../src/connection/messageConnection";

// A pin carries whether a run has confirmed it: an unconfirmed pin meeting a
// different certificate on the accepting side names a new invitation and no
// trust step, a confirmed one, or any pin on the inviting side, keeps the
// trust step, and an unconfirmed pin the presented certificate matches is
// handed to the caller to record as confirmed.

const psiLibrary = await PSI();

const identityA = await generateSigningIdentity("Initiator Co");
const identityB = await generateSigningIdentity("Responder Co");
const identityElsewhere = await generateSigningIdentity("Responder Co");
const fingerprintA = await computeCertificateFingerprint(identityA.certificate);
const fingerprintB = await computeCertificateFingerprint(identityB.certificate);
const fingerprintElsewhere = await computeCertificateFingerprint(
  identityElsewhere.certificate,
);
const signerA = await signingKeyHandleFromIdentity(identityA);
const signerB = await signingKeyHandleFromIdentity(identityB);
const sessionKey = new Uint8Array(32).fill(7) as Uint8Array<ArrayBuffer>;

const clientRows = [{ first_name: "Carol" }];
const serverRows = [{ first_name: "Carol" }, { first_name: "Henry" }];

/** The refusal a resolution raises, or a failure where it resolves. */
async function refusalOf(
  resolution: Parameters<typeof resolvePartnerCertificateOrAbort>[1],
): Promise<unknown> {
  const [conn] = createMessagePipe();
  return resolvePartnerCertificateOrAbort(conn, resolution).then(
    () => {
      throw new Error("expected the resolution to refuse");
    },
    (reason: unknown) => reason,
  );
}

/** A divergence: the partner presents B's certificate against a pin of
 * another certificate. */
const divergence = {
  partnerCertificate: identityB.certificate,
  partnerCertificateMalformed: false,
  pinnedFingerprint: fingerprintElsewhere,
  partnerAgreedIdentity: "Responder Co",
};

describe("a certificate other than the pin", () => {
  test("an unconfirmed pin on the accepting side names a new invitation and no trust step", async () => {
    const raised = await refusalOf({
      ...divergence,
      pinnedFingerprintConfirmed: false,
      acceptingSide: true,
    });
    expect(raised).toBeInstanceOf(ReceiptVerificationError);
    const message = (raised as Error).message;
    expect(message).toBe(
      unconfirmedPinDivergenceMessage({
        pinned: fingerprintElsewhere,
        presented: fingerprintB,
      }),
    );
    expect(
      message.startsWith(PARTNER_CERTIFICATE_REFUSAL_MESSAGES.divergent),
    ).toBe(true);
    expect(message).toContain(UNCONFIRMED_PIN_DIVERGENCE_REASON);
    expect(message).toContain("Ask your partner for a new invitation");
    expect(message).toContain("whether or not they changed signing identity");
    expect(message).not.toContain("alcove config set");
    expect(message).not.toContain("--partner-fingerprint");
    expect(divergentPartnerCertificate(raised)).toBeUndefined();
    expect(partnerCertificateCondition(raised)).toBe("divergent");
    expect(statesItsOwnNextStep(raised, { ownOnly: true })).toBe(true);
  });

  test.each([
    {
      label: "a confirmed pin on the accepting side",
      confirmed: true,
      accepting: true,
    },
    {
      label: "an unconfirmed pin on the inviting side",
      confirmed: false,
      accepting: false,
    },
    {
      label: "an unconfirmed pin on a side no run places",
      confirmed: false,
      accepting: undefined,
    },
    { label: "a pin stating no mark", confirmed: undefined, accepting: true },
  ])("$label keeps the trust step", async ({ confirmed, accepting }) => {
    const raised = await refusalOf({
      ...divergence,
      ...(confirmed !== undefined && { pinnedFingerprintConfirmed: confirmed }),
      ...(accepting !== undefined && { acceptingSide: accepting }),
    });
    const pair = { pinned: fingerprintElsewhere, presented: fingerprintB };
    expect((raised as Error).message).toBe(
      divergentPartnerCertificateMessage(pair),
    );
    expect(divergentPartnerCertificate(raised)).toEqual(pair);
  });

  test("the trust step's message also says what to do where the partner did not change identity", () => {
    const message = divergentPartnerCertificateMessage({
      pinned: fingerprintElsewhere,
      presented: fingerprintB,
    });
    expect(message).toContain("If your partner changed signing identity");
    expect(message).toContain(
      "If they did not, keep the pin: ask them to sign with the identity " +
        "whose fingerprint is pinned, then run the exchange again.",
    );
  });
});

describe("an unconfirmed pin the presented certificate matches", () => {
  const matching = {
    partnerCertificate: identityB.certificate,
    partnerCertificateMalformed: false,
    pinnedFingerprint: fingerprintB,
    partnerAgreedIdentity: "Responder Co",
  };

  test("is handed to the recorder once, and the run goes on with it", async () => {
    const confirmed: Array<string> = [];
    const [conn] = createMessagePipe();
    await expect(
      resolvePartnerCertificateOrAbort(conn, {
        ...matching,
        pinnedFingerprintConfirmed: false,
        onPartnerCertificateConfirmed: (fingerprint) => {
          confirmed.push(fingerprint);
        },
      }),
    ).resolves.toBe(fingerprintB);
    expect(confirmed).toEqual([fingerprintB]);
  });

  test("a confirmed pin is not handed to the recorder", async () => {
    const confirmed: Array<string> = [];
    const [conn] = createMessagePipe();
    for (const pinnedFingerprintConfirmed of [true, undefined])
      await resolvePartnerCertificateOrAbort(conn, {
        ...matching,
        ...(pinnedFingerprintConfirmed !== undefined && {
          pinnedFingerprintConfirmed,
        }),
        onPartnerCertificateConfirmed: (fingerprint) => {
          confirmed.push(fingerprint);
        },
      });
    expect(confirmed).toEqual([]);
  });

  test("a recorder that fails does not stop the run", async () => {
    const [conn] = createMessagePipe();
    await expect(
      resolvePartnerCertificateOrAbort(conn, {
        ...matching,
        pinnedFingerprintConfirmed: false,
        onPartnerCertificateConfirmed: () =>
          Promise.reject(new Error("the configuration is read-only")),
      }),
    ).resolves.toBe(fingerprintB);
  });
});

describe("runExchange passes the mark to the terms-time resolution", () => {
  test("a run passing the check against an unconfirmed pin reports it, and signs", async () => {
    const confirmed: Array<string> = [];
    const [connInitiator, connResponder] = createMessagePipe();
    const [resInit] = await Promise.all([
      runExchange(
        connInitiator,
        "initiator",
        prepared("Initiator Co", clientRows),
        {
          psiLibrary,
          signer: signerA,
          sessionKey,
          partnerFingerprint: fingerprintB,
          partnerFingerprintConfirmed: false,
          acceptingSide: true,
          onPartnerCertificateConfirmed: (fingerprint) => {
            confirmed.push(fingerprint);
          },
        },
      ),
      runExchange(
        connResponder,
        "responder",
        prepared("Responder Co", serverRows),
        {
          psiLibrary,
          signer: signerB,
          sessionKey,
          partnerFingerprint: fingerprintA,
        },
      ),
    ]);
    expect(confirmed).toEqual([fingerprintB]);
    expect(resInit.signedReceipt).toBeDefined();
  });

  test("an unconfirmed pin meeting another certificate stops before any linkage key or payload row", async () => {
    const sent: Array<unknown> = [];
    const [rawRefusing, rawPartner] = createMessagePipe();
    const refusing: MessageConnection = {
      send: async (data: unknown) => {
        sent.push(data);
        await rawRefusing.send(data);
      },
      receive: (timeoutMs?: number) => rawRefusing.receive(timeoutMs),
      close: () => rawRefusing.close(),
    };
    const partner = runExchange(
      rawPartner,
      "responder",
      prepared("Responder Co", serverRows),
      { psiLibrary, signer: signerB, sessionKey },
    ).catch((reason: unknown) => reason);
    const raised = await runExchange(
      refusing,
      "initiator",
      prepared("Initiator Co", clientRows),
      {
        psiLibrary,
        signer: signerA,
        sessionKey,
        partnerFingerprint: fingerprintElsewhere,
        partnerFingerprintConfirmed: false,
        acceptingSide: true,
      },
    ).catch((reason: unknown) => reason);
    await partner;
    await rawRefusing.close();
    await rawPartner.close();
    expect((raised as Error).message).toContain(
      UNCONFIRMED_PIN_DIVERGENCE_REASON,
    );
    expect(divergentPartnerCertificate(raised)).toBeUndefined();
    // Only the terms envelope and decision frames went out: a linkage-round
    // frame is a raw Uint8Array, an object frame with neither key is data.
    expect(
      sent.filter(
        (frame) =>
          typeof frame !== "object" ||
          frame === null ||
          frame instanceof Uint8Array ||
          !("linkageTerms" in frame || "decision" in frame),
      ),
    ).toEqual([]);
  });
});

describe("the stored mark", () => {
  test("only an explicit false is unconfirmed, so a block written before it reads as confirmed", () => {
    expect(partnerPinConfirmed(undefined)).toBe(true);
    expect(partnerPinConfirmed({})).toBe(true);
    expect(partnerPinConfirmed({ partnerFingerprintConfirmed: true })).toBe(
      true,
    );
    expect(partnerPinConfirmed({ partnerFingerprintConfirmed: false })).toBe(
      false,
    );
  });
});
