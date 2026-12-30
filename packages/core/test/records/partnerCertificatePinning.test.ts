import { describe, expect, test } from "vitest";

import PSI from "@openmined/psi.js";

import { runExchange } from "../../src/exchange.ts";
import {
  PARTNER_CERTIFICATE_REFUSAL_MESSAGES,
  assertPartnerReadsLocalCertificate,
  divergentPartnerCertificate,
  divergentPartnerCertificateMessage,
  resolvePartnerCertificateOrAbort,
} from "../../src/exchange/signingChecks.ts";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import { SIGNED_RECEIPT_V2_VERSION } from "@alcove/records/signedReceipt";
import {
  PARTNER_CANNOT_READ_CERTIFICATE_MESSAGE,
  PARTNER_CERTIFICATE_ABSENT_ABORT_REASON,
  PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
  PARTNER_CERTIFICATE_UNREADABLE_ABORT_REASON,
  PARTNER_CERTIFICATE_UNRECORDED_ABORT_REASON,
  PSI_SET_TOO_LARGE_ABORT_REASON,
  throwIfPartnerAbort,
} from "@alcove/connection/partnerAbortFrame";
import {
  PeerAbortError,
  statesItsOwnNextStep,
  ReceiptVerificationError,
} from "@alcove/errors/errors";
import {
  failureCauseOf,
  failureCauseSentence,
} from "@alcove/failure-causes/failureCause";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  signingKeyHandleFromIdentity,
  partnerCertificateCondition,
} from "@alcove/signing/signingIdentity";
import { MAX_TEXT_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";

import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { RunExchangeOptions } from "../../src/exchange.ts";
import type { PartnerCertificateRefusalKind } from "../../src/exchange/signingChecks.ts";
import { prepared } from "../utils/preparedExchange.ts";
import { firstNameTerms } from "@alcove/linkage-terms/testing/minimalTerms";

/** The step a first contact's check-failure message adds to the registered
 * literal, written out whole so a byte moving in core fails here. */
const FIRST_CONTACT_STEP = {
  unverified:
    "Their signing key is damaged. Ask your partner to make a new one " +
    "and send you only its fingerprint, and set signing.partner_fingerprint " +
    "to it.",
  unauthorizedIdentity:
    "Ask your partner to sign with the certificate bound to the identity in " +
    "their terms, or to set that identity to the name their certificate holds.",
} as const;

// The partner-certificate pin resolved at the terms exchange: both parties
// present their self-signed certificate on the terms envelope, each holds the
// presented value to the pin it has on file, and a party with none adopts the
// presented fingerprint as its first authenticated contact
// (docs/spec/SIGNED_RECEIPT.md, "Signing identity and certificate pinning").
// Every refusal here fires before the bootstrap frame and before any linkage
// key or payload row moves, which is what these tests hold.

const psiLibrary = await PSI();

const serverRows = [
  { first_name: "Carol" },
  { first_name: "Elizabeth" },
  { first_name: "Henry" },
];
const clientRows = [{ first_name: "Carol" }, { first_name: "Elizabeth" }];

// Fixed keys and a fixed session key so both parties derive the same binder.
const identityA = await generateSigningIdentity("Initiator Co", {
  privateKey: {
    kty: "EC",
    crv: "P-256",
    x: "GVQtflhIdfyWtA4RGHj1T0I9SSp06yAE1StWzYqyOgc",
    y: "9aIOTbxzjvOD_-qU-bR7fvyonZyFmNRUYARsDEronE4",
    d: "Cw4RFBcaHSAjJiksLzI1ODs-QURHSk1QU1ZZXF9iZWg",
  },
});
const identityB = await generateSigningIdentity("Responder Co", {
  privateKey: {
    kty: "EC",
    crv: "P-256",
    x: "BTjKXg73U-P7scjs7x2b4PTBObeQCmUWxRZUphXgOco",
    y: "vrypj5auTCXlpWtQ7dzQVRiLOO5FYAFEK2N6hkO_fnQ",
    d: "yM3S19zh5uvw9fr_BAkOExgdIicsMTY7QEVKT1RZXmM",
  },
});
// A valid signing identity bound to a party under which neither seat agrees
// on the terms.
const identityElsewhere = await generateSigningIdentity("Elsewhere Co");
const fingerprintA = await computeCertificateFingerprint(identityA.certificate);
const fingerprintB = await computeCertificateFingerprint(identityB.certificate);
const fingerprintElsewhere = await computeCertificateFingerprint(
  identityElsewhere.certificate,
);
const signerA = await signingKeyHandleFromIdentity(identityA);
const signerB = await signingKeyHandleFromIdentity(identityB);
const sessionKey = new Uint8Array(32).fill(11) as Uint8Array<ArrayBuffer>;

/** Which fixtures each handshake seat runs with. */
function seat(role: HandshakeRole) {
  return role === "initiator"
    ? {
        name: "Initiator Co",
        rows: clientRows,
        identity: identityA,
        signer: signerA,
        partnerFingerprint: fingerprintB,
      }
    : {
        name: "Responder Co",
        rows: serverRows,
        identity: identityB,
        signer: signerB,
        partnerFingerprint: fingerprintA,
      };
}

/** A connection that records, in order, every frame the party sends. */
function recording(conn: MessageConnection): {
  conn: MessageConnection;
  sent: Array<unknown>;
} {
  const sent: Array<unknown> = [];
  return {
    sent,
    conn: {
      send: async (data: unknown) => {
        sent.push(data);
        await conn.send(data);
      },
      receive: (timeoutMs?: number) => conn.receive(timeoutMs),
      close: () => conn.close(),
    },
  };
}

/** Whether a frame is a terms envelope: message 1 and message 2 both hold
 * terms. */
function isTermsFrame(frame: unknown): frame is Record<string, unknown> {
  return typeof frame === "object" && frame !== null && "linkageTerms" in frame;
}

/** Whether a frame is a decision frame, the bare proceed or the abort. */
function isDecisionFrame(frame: unknown): frame is { decision: unknown } {
  return typeof frame === "object" && frame !== null && "decision" in frame;
}

/** The terms frames a party sends. */
function termsFrames(sent: Array<unknown>): Array<Record<string, unknown>> {
  return sent.filter(isTermsFrame);
}

/** Rewrite the `certificate` on this party's outbound terms frame. */
function withTermsCertificate(
  conn: MessageConnection,
  replacement: unknown,
): MessageConnection {
  return {
    send: (data: unknown) =>
      conn.send(
        typeof data === "object" && data !== null && "linkageTerms" in data
          ? { ...data, certificate: replacement }
          : data,
      ),
    receive: (timeoutMs?: number) => conn.receive(timeoutMs),
    close: () => conn.close(),
  };
}

/** The reasons on the single abort frame a refusing party sent the peer. The
 * refusal is one-sided, so without that frame the peer waits out its
 * inactivity budget. */
function abortReasons(sent: Array<unknown>): unknown {
  const frames = sent.filter(
    (frame) => isDecisionFrame(frame) && frame.decision === "abort",
  );
  expect(frames).toHaveLength(1);
  return (frames[0] as { abortReasons?: unknown }).abortReasons;
}

/** Every frame outside the three a refusing party legitimately sends: its terms
 * envelope, the bare proceed decision, and the abort. Classified by exclusion
 * because a linkage-round frame is a raw `Uint8Array` (@alcove/psi/participant,
 * @alcove/psi/cascadeLink, @alcove/psi/singlePassLink), which a list of disclosing object shapes matches none of --
 * and that leak is what these assertions exist to catch. */
function disclosingFrames(sent: Array<unknown>): Array<unknown> {
  return sent.filter(
    (frame) => !isTermsFrame(frame) && !isDecisionFrame(frame),
  );
}

test("the disclosure helper counts every frame past a refusal's own", () => {
  // What the assertions below rest on. A linkage-round frame is a raw
  // Uint8Array, so a helper that recognized disclosing shapes by their object
  // fields would return an empty list for a leaked linkage key.
  const linkageKey = new Uint8Array([1, 2, 3]);
  expect(
    disclosingFrames([
      { linkageTerms: firstNameTerms, certificate: identityA.certificate },
      { decision: "proceed" },
      { decision: "abort", abortReasons: ["a party presented no certificate"] },
      linkageKey,
    ]),
  ).toEqual([linkageKey]);
});

describe("a first authenticated contact adopts the partner's certificate", () => {
  test("both sides pin, report the value, and sign against it", async () => {
    // Neither party holds a pin, so each adopts the fingerprint of the
    // certificate its partner presented at the terms exchange -- and the swap
    // that follows verifies against that same adopted value, which is what
    // lets the run produce a receipt at all.
    const adopted: Record<string, Array<string>> = {
      initiator: [],
      responder: [],
    };
    const [connInitiator, connResponder] = createMessagePipe();
    const [resInit, resResp] = await Promise.all([
      runExchange(
        connInitiator,
        "initiator",
        prepared("Initiator Co", clientRows),
        {
          psiLibrary,
          signer: signerA,
          sessionKey,
          onPartnerCertificatePinned: (fingerprint) => {
            adopted.initiator.push(fingerprint);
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
          onPartnerCertificatePinned: (fingerprint) => {
            adopted.responder.push(fingerprint);
          },
        },
      ),
    ]);

    expect(adopted.initiator).toEqual([fingerprintB]);
    expect(adopted.responder).toEqual([fingerprintA]);
    // Everything both parties signed is the same on both sides; the unsigned
    // envelope is where they differ, each holding the other party's terms.
    expect({ ...resInit.signedReceipt, partnerTerms: undefined }).toEqual({
      ...resResp.signedReceipt,
      partnerTerms: undefined,
    });
    expect(resInit.signedReceipt!.initiator.certificate).toEqual(
      identityA.certificate,
    );
    expect(resInit.signedReceipt!.responder.certificate).toEqual(
      identityB.certificate,
    );
  });

  test("a pin already on file is reported to no one and is what governs", async () => {
    // The adoption callback is the first-contact path alone: a run holding a
    // matching pin resolves to that value and reports nothing, so a recurring
    // exchange stays silent about a fingerprint the operator already has.
    const adopted: Array<string> = [];
    const [connInitiator, connResponder] = createMessagePipe();
    const [resInit] = await Promise.all([
      runExchange(
        connInitiator,
        "initiator",
        prepared("Initiator Co", clientRows),
        {
          psiLibrary,
          signer: signerA,
          partnerFingerprint: fingerprintB,
          sessionKey,
          onPartnerCertificatePinned: (fingerprint) => {
            adopted.push(fingerprint);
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
          partnerFingerprint: fingerprintA,
          sessionKey,
        },
      ),
    ]);
    expect(adopted).toEqual([]);
    expect(resInit.signedReceipt).toBeDefined();
  });
});

describe("a recorder that cannot record the adopted pin stops the run", () => {
  for (const refusingRole of ["initiator", "responder"] as const) {
    test(`an async recorder's rejection stops the ${refusingRole}, which aborts and discloses nothing`, async () => {
      const partnerRole: HandshakeRole =
        refusingRole === "initiator" ? "responder" : "initiator";
      const refusing = seat(refusingRole);
      const partnerSeat = seat(partnerRole);
      const recorderFailure = new Error("the pin could not be written");
      const [rawRefusing, rawPartner] = createMessagePipe();
      const refusingSide = recording(rawRefusing);
      const partner = runExchange(
        rawPartner,
        partnerRole,
        prepared(partnerSeat.name, partnerSeat.rows),
        {
          psiLibrary,
          signer: partnerSeat.signer,
          partnerFingerprint: partnerSeat.partnerFingerprint,
          sessionKey,
        },
      ).catch((reason: unknown) => reason);
      const raised = await runExchange(
        refusingSide.conn,
        refusingRole,
        prepared(refusing.name, refusing.rows),
        {
          psiLibrary,
          signer: refusing.signer,
          sessionKey,
          onPartnerCertificatePinned: async () => {
            await Promise.resolve();
            throw recorderFailure;
          },
        },
      ).then(
        () => {
          throw new Error("expected the recorder's rejection to stop the run");
        },
        (reason: unknown) => reason,
      );

      expect(raised).toBe(recorderFailure);
      expect(abortReasons(refusingSide.sent)).toEqual([
        PARTNER_CERTIFICATE_UNRECORDED_ABORT_REASON,
      ]);
      expect(disclosingFrames(refusingSide.sent)).toEqual([]);

      await rawRefusing.close();
      await rawPartner.close();
      expect(await partner).toBeInstanceOf(Error);
    });
  }
});

describe("a certificate that does not verify under its own key is not adopted", () => {
  // Adopting it would write a pin no later run could satisfy, so the first
  // contact refuses instead: the signature is tampered with in flight while
  // the body -- and so the fingerprint -- stays what the partner sent. Neither
  // seat holds a pin, so both reach the self-signature check.
  for (const refusingRole of ["initiator", "responder"] as const) {
    test(`the refusing ${refusingRole} discloses nothing and aborts`, async () => {
      const partnerRole: HandshakeRole =
        refusingRole === "initiator" ? "responder" : "initiator";
      const refusing = seat(refusingRole);
      const partnerSeat = seat(partnerRole);
      const tampered = {
        ...partnerSeat.identity.certificate,
        signature: refusing.identity.certificate.signature,
      };
      const adopted: Array<string> = [];
      const [rawRefusing, rawPartner] = createMessagePipe();
      const refusingSide = recording(rawRefusing);
      const partner = runExchange(
        withTermsCertificate(rawPartner, tampered),
        partnerRole,
        prepared(partnerSeat.name, partnerSeat.rows),
        {
          psiLibrary,
          signer: partnerSeat.signer,
          sessionKey,
        },
      ).catch((reason: unknown) => reason);
      const raised = await runExchange(
        refusingSide.conn,
        refusingRole,
        prepared(refusing.name, refusing.rows),
        {
          psiLibrary,
          signer: refusing.signer,
          sessionKey,
          onPartnerCertificatePinned: (fingerprint) => {
            adopted.push(fingerprint);
          },
        },
      ).then(
        () => {
          throw new Error("expected the first contact to refuse");
        },
        (reason: unknown) => reason,
      );

      expect(raised).toBeInstanceOf(ReceiptVerificationError);
      expect((raised as Error).message).toMatch(
        /does not verify under its own key/,
      );
      expect(adopted).toEqual([]);
      expect(disclosingFrames(refusingSide.sent)).toEqual([]);
      expect(abortReasons(refusingSide.sent)).toEqual([
        expect.stringMatching(/does not verify under its own key/),
      ]);

      await rawRefusing.close();
      await rawPartner.close();
      await partner;
    });
  }
});

describe("a certificate bound away from the partner's agreed terms is not adopted", () => {
  // The swap authorizes the presented certificate against the identity under
  // which the partner agreed on the terms, so a fingerprint adopted from a
  // certificate bound to any other name is a pin every later run refuses. The partner here
  // presents a valid self-signed certificate for a party it is not: the
  // self-signature check passes and the binding check is what refuses.
  for (const refusingRole of ["initiator", "responder"] as const) {
    test(`the refusing ${refusingRole} discloses nothing and aborts`, async () => {
      const partnerRole: HandshakeRole =
        refusingRole === "initiator" ? "responder" : "initiator";
      const refusing = seat(refusingRole);
      const partnerSeat = seat(partnerRole);
      const adopted: Array<string> = [];
      const [rawRefusing, rawPartner] = createMessagePipe();
      const refusingSide = recording(rawRefusing);
      const partner = runExchange(
        withTermsCertificate(rawPartner, identityElsewhere.certificate),
        partnerRole,
        prepared(partnerSeat.name, partnerSeat.rows),
        {
          psiLibrary,
          signer: partnerSeat.signer,
          sessionKey,
        },
      ).catch((reason: unknown) => reason);
      const raised = await runExchange(
        refusingSide.conn,
        refusingRole,
        prepared(refusing.name, refusing.rows),
        {
          psiLibrary,
          signer: refusing.signer,
          sessionKey,
          onPartnerCertificatePinned: (fingerprint) => {
            adopted.push(fingerprint);
          },
        },
      ).then(
        () => {
          throw new Error("expected the first contact to refuse");
        },
        (reason: unknown) => reason,
      );

      expect(raised).toBeInstanceOf(ReceiptVerificationError);
      expect((raised as Error).message).toMatch(
        /is bound to a name other than the identity in their agreed linkage terms/,
      );
      expect(adopted).toEqual([]);
      expect(disclosingFrames(refusingSide.sent)).toEqual([]);
      expect(abortReasons(refusingSide.sent)).toEqual([
        expect.stringMatching(
          /does not authorize the identity under which its holder agreed on the terms/,
        ),
      ]);

      await rawRefusing.close();
      await rawPartner.close();
      await partner;
    });
  }
});

describe("a certificate the wire format does not admit is refused at parse", () => {
  // The field is parsed through the bounded wire certificate schema before any
  // fingerprint or signature work touches it, so an over-bound value is
  // rejected at the parse rather than driving allocation proportional to it.
  // Both seats hold a pin, so a value that parsed would reach the pin match.
  const cases = [
    ["an over-bound identity", "x".repeat(MAX_TEXT_LENGTH + 1)],
    ["an identity with an unpaired surrogate", "Responder Co\ud800"],
  ] as const;

  for (const [label, identity] of cases)
    for (const refusingRole of ["initiator", "responder"] as const) {
      const overBound = {
        version: "alcove-signing-cert/v1",
        algorithm: "ecdsa-p256-sha256",
        identity,
        publicKey: identityB.certificate.publicKey,
        signature: identityB.certificate.signature,
      };
      test(`the refusing ${refusingRole} discloses nothing and aborts on ${label}`, async () => {
        const partnerRole: HandshakeRole =
          refusingRole === "initiator" ? "responder" : "initiator";
        const [rawRefusing, rawPartner] = createMessagePipe();
        const refusing = seat(refusingRole);
        const partnerSeat = seat(partnerRole);
        const refusingSide = recording(rawRefusing);
        const partner = runExchange(
          withTermsCertificate(rawPartner, overBound),
          partnerRole,
          prepared(partnerSeat.name, partnerSeat.rows),
          {
            psiLibrary,
            signer: partnerSeat.signer,
            partnerFingerprint: partnerSeat.partnerFingerprint,
            sessionKey,
          },
        ).catch((reason: unknown) => reason);
        const raised = await runExchange(
          refusingSide.conn,
          refusingRole,
          prepared(refusing.name, refusing.rows),
          {
            psiLibrary,
            signer: refusing.signer,
            partnerFingerprint: refusing.partnerFingerprint,
            sessionKey,
          },
        ).then(
          () => {
            throw new Error(
              "expected the over-bound certificate to be refused",
            );
          },
          (reason: unknown) => reason,
        );

        expect(raised).toBeInstanceOf(ReceiptVerificationError);
        expect((raised as Error).message).toMatch(
          /this version of Alcove cannot read/,
        );
        expect(disclosingFrames(refusingSide.sent)).toEqual([]);
        expect(abortReasons(refusingSide.sent)).toEqual([
          expect.stringMatching(/the wire format does not admit/),
        ]);

        const partnerError = await partner;
        await rawRefusing.close();
        await rawPartner.close();
        expect(partnerError).toBeInstanceOf(PeerAbortError);
        expect((partnerError as PeerAbortError).partnerReason).toBe(
          PARTNER_CERTIFICATE_UNREADABLE_ABORT_REASON,
        );
        expect((partnerError as Error).message).toBe(
          PARTNER_CANNOT_READ_CERTIFICATE_MESSAGE,
        );
        expect(failureCauseOf(partnerError)).toBeUndefined();
      });
    }
});

describe("a certificate this party's partner could not read is refused before it is sent", () => {
  test("a damaged local certificate stops the run with no frame sent", async () => {
    const [rawRefusing, rawPartner] = createMessagePipe();
    const refusingSide = recording(rawRefusing);
    const raised = await runExchange(
      refusingSide.conn,
      "initiator",
      prepared("Initiator Co", clientRows),
      {
        psiLibrary,
        signer: {
          ...signerA,
          certificate: { ...identityA.certificate, signature: "A".repeat(257) },
        },
        partnerFingerprint: fingerprintB,
        sessionKey,
      },
    ).then(
      () => {
        throw new Error("expected the local certificate to be refused");
      },
      (reason: unknown) => reason,
    );
    expect((raised as Error).message).toMatch(
      /your signing certificate is one your partner's run cannot read.*Replace your signing key with a new one/,
    );
    expect(refusingSide.sent).toEqual([]);
    await rawRefusing.close();
    await rawPartner.close();
  });

  test("every certificate kind this build makes passes the partner's parse", async () => {
    const kinds = [
      identityA,
      await generateSigningIdentity("Initiator Co", { format: "v2" }),
      await generateSigningIdentity("Initiator Co", {
        format: "v2",
        mlDsa87: { verifies: async () => true, signs: async () => false },
      }),
    ];
    for (const kind of kinds)
      expect(() =>
        assertPartnerReadsLocalCertificate(kind.certificate),
      ).not.toThrow();
  });
});

describe("a dual v2 certificate is admitted at the terms exchange and signs both halves", () => {
  test("a dual initiator and a v1 responder finish with a v2 receipt", async () => {
    const dual = await generateSigningIdentity("Initiator Co", {
      format: "v2",
      privateKey: identityA.privateKey,
    });
    const dualFingerprint = await computeCertificateFingerprint(
      dual.certificate,
    );
    const [connInitiator, connResponder] = createMessagePipe();
    const [resInit, resResp] = await Promise.all([
      runExchange(
        connInitiator,
        "initiator",
        prepared("Initiator Co", clientRows),
        {
          psiLibrary,
          signer: await signingKeyHandleFromIdentity(dual),
          partnerFingerprint: fingerprintB,
          sessionKey,
        },
      ),
      runExchange(
        connResponder,
        "responder",
        prepared("Responder Co", serverRows),
        {
          psiLibrary,
          signer: signerB,
          partnerFingerprint: dualFingerprint,
          sessionKey,
        },
      ),
    ]);
    const receipt = resResp.signedReceipt!;
    expect(receipt.version).toBe(SIGNED_RECEIPT_V2_VERSION);
    expect(receipt.initiator.certificate).toEqual(dual.certificate);
    expect(receipt.initiator.mlDsaSignature).toBeDefined();
    expect(receipt.responder).not.toHaveProperty("mlDsaSignature");
    expect({ ...resInit.signedReceipt, partnerTerms: undefined }).toEqual({
      ...receipt,
      partnerTerms: undefined,
    });
  });
});

describe("a partner presenting no certificate is refused on either seat", () => {
  for (const refusingRole of ["initiator", "responder"] as const) {
    test(`the refusing ${refusingRole} discloses nothing and aborts`, async () => {
      const partnerRole: HandshakeRole =
        refusingRole === "initiator" ? "responder" : "initiator";
      const refusing = seat(refusingRole);
      const partnerSeat = seat(partnerRole);
      const [rawRefusing, rawPartner] = createMessagePipe();
      const refusingSide = recording(rawRefusing);
      const partner = runExchange(
        rawPartner,
        partnerRole,
        prepared(partnerSeat.name, partnerSeat.rows),
        { psiLibrary },
      ).catch((reason: unknown) => reason);
      const raised = await runExchange(
        refusingSide.conn,
        refusingRole,
        prepared(refusing.name, refusing.rows),
        {
          psiLibrary,
          signer: refusing.signer,
          partnerFingerprint: refusing.partnerFingerprint,
          sessionKey,
        },
      ).then(
        () => {
          throw new Error("expected the unsigned partner to be refused");
        },
        (reason: unknown) => reason,
      );

      expect(raised).toBeInstanceOf(ReceiptVerificationError);
      expect((raised as Error).message).toMatch(
        /your partner does not sign receipts/,
      );
      expect(disclosingFrames(refusingSide.sent)).toEqual([]);
      expect(abortReasons(refusingSide.sent)).toEqual([
        expect.stringMatching(/presented no signing certificate/),
      ]);

      await rawRefusing.close();
      await rawPartner.close();
      await partner;
    });
  }
});

describe("a configured pin that is not a fingerprint is refused, never matched", () => {
  // The schema keeps a malformed pin out of a config read from disk, but a
  // SigningConfig assembled in code can still hold one, and the comparison
  // fails closed on it rather than throwing (matchesPinnedFingerprint). What
  // this holds is that the run then takes the DIVERGENCE arm: a pin nobody can
  // match is never read as no pin at all, so a valid partner certificate is
  // refused instead of being adopted over the operator's configured value.
  const malformed = [
    { label: "a value the base64url decode rejects", pin: "not a fingerprint" },
    { label: "a value of the wrong length", pin: fingerprintB.slice(0, 20) },
  ];

  for (const { label, pin } of malformed) {
    for (const refusingRole of ["initiator", "responder"] as const) {
      test(`the refusing ${refusingRole} refuses ${label}`, async () => {
        const partnerRole: HandshakeRole =
          refusingRole === "initiator" ? "responder" : "initiator";
        const refusing = seat(refusingRole);
        const partnerSeat = seat(partnerRole);
        const adopted: Array<string> = [];
        const [rawRefusing, rawPartner] = createMessagePipe();
        const refusingSide = recording(rawRefusing);
        const partner = runExchange(
          rawPartner,
          partnerRole,
          prepared(partnerSeat.name, partnerSeat.rows),
          {
            psiLibrary,
            signer: partnerSeat.signer,
            partnerFingerprint: partnerSeat.partnerFingerprint,
            sessionKey,
          },
        ).catch((reason: unknown) => reason);
        const raised = await runExchange(
          refusingSide.conn,
          refusingRole,
          prepared(refusing.name, refusing.rows),
          {
            psiLibrary,
            signer: refusing.signer,
            partnerFingerprint: pin,
            sessionKey,
            onPartnerCertificatePinned: (fingerprint) => {
              adopted.push(fingerprint);
            },
          },
        ).then(
          () => {
            throw new Error("expected the malformed pin to refuse");
          },
          (reason: unknown) => reason,
        );

        expect(raised).toBeInstanceOf(ReceiptVerificationError);
        expect((raised as Error).message).toMatch(
          /is not the one pinned in signing\.partner_fingerprint/,
        );
        expect(adopted).toEqual([]);
        expect(disclosingFrames(refusingSide.sent)).toEqual([]);
        expect(abortReasons(refusingSide.sent)).toEqual([
          expect.stringMatching(/is not the one its partner pinned/),
        ]);

        await rawRefusing.close();
        await rawPartner.close();
        await partner;
      });
    }
  }
});

describe("a run that does not sign in band presents no certificate", () => {
  const noCertificate = async (
    options: Partial<RunExchangeOptions>,
  ): Promise<void> => {
    const [rawLocal, rawPartner] = createMessagePipe();
    const localSide = recording(rawLocal);
    const partner = runExchange(
      rawPartner,
      "responder",
      prepared("Responder Co", serverRows),
      { psiLibrary },
    ).catch((reason: unknown) => reason);
    await runExchange(
      localSide.conn,
      "initiator",
      prepared("Initiator Co", clientRows),
      { psiLibrary, ...options },
    ).catch(() => undefined);
    const frames = termsFrames(localSide.sent);
    expect(frames).toHaveLength(1);
    expect(Object.keys(frames[0])).not.toContain("certificate");
    await rawLocal.close();
    await rawPartner.close();
    await partner;
  };

  test("a signing identity with no session key sends none", async () => {
    // The certificate is spread on the same predicate the signing step gates
    // on, so a party holding no session key puts nothing on the wire and pins
    // nothing.
    await noCertificate({ signer: signerA });
  });

  test("a session key with no signing identity sends none", async () => {
    await noCertificate({ sessionKey });
  });

  test("a run with neither sends none", async () => {
    await noCertificate({});
  });
});

describe("every terms-time pin refusal states its own next step and condition", () => {
  // Each of the five is raised with the `markStatesItsOwnNextStep` mark,
  // whose two-state convention is that an error holds it exactly when its
  // message holds the step to take. What the mark buys is a display layer
  // showing the refusal instead of fixed copy for its category -- the CLI's
  // stderr advisory, and the console seat's failed-partner-check alert, both
  // of which would misname a certificate that does not match the pin.
  const tampered = {
    ...identityB.certificate,
    signature: identityA.certificate.signature,
  };
  const refusals: Array<{
    label: string;
    kind: PartnerCertificateRefusalKind;
    resolution: Parameters<typeof resolvePartnerCertificateOrAbort>[1];
  }> = [
    {
      label: "a certificate the wire schema rejects",
      kind: "unreadable",
      resolution: {
        partnerCertificate: undefined,
        partnerCertificateMalformed: true,
        pinnedFingerprint: undefined,
        partnerAgreedIdentity: "Responder Co",
      },
    },
    {
      label: "a partner presenting none",
      kind: "absent",
      resolution: {
        partnerCertificate: undefined,
        partnerCertificateMalformed: false,
        pinnedFingerprint: undefined,
        partnerAgreedIdentity: "Responder Co",
      },
    },
    {
      label: "a certificate diverging from the pin",
      kind: "divergent",
      resolution: {
        partnerCertificate: identityB.certificate,
        partnerCertificateMalformed: false,
        pinnedFingerprint: fingerprintA,
        partnerAgreedIdentity: "Responder Co",
      },
    },
    {
      label: "a certificate that does not verify under its own key",
      kind: "unverified",
      resolution: {
        partnerCertificate: tampered,
        partnerCertificateMalformed: false,
        pinnedFingerprint: undefined,
        partnerAgreedIdentity: "Responder Co",
      },
    },
    {
      label: "a certificate bound to another party",
      kind: "unauthorizedIdentity",
      resolution: {
        partnerCertificate: identityB.certificate,
        partnerCertificateMalformed: false,
        pinnedFingerprint: undefined,
        partnerAgreedIdentity: "Someone Else",
      },
    },
  ];

  test.each(refusals)("$label is raised marked", async ({ resolution }) => {
    const [conn] = createMessagePipe();
    const raised = await resolvePartnerCertificateOrAbort(
      conn,
      resolution,
    ).then(
      () => {
        throw new Error("expected the resolution to refuse");
      },
      (reason: unknown) => reason,
    );
    expect(raised).toBeInstanceOf(ReceiptVerificationError);
    expect(statesItsOwnNextStep(raised, { ownOnly: true })).toBe(true);
    // The claim the mark makes: the message names what to do, not only what
    // went wrong. Every one of the five ends in an instruction.
    expect((raised as Error).message).toMatch(
      /Ask your partner |run the exchange again\.$/,
    );
  });

  test.each(refusals)(
    "$label raises the message and condition registered for $kind",
    async ({ kind, resolution }) => {
      // Per branch, so a branch handed the wrong condition raises copy naming
      // another certificate's failure -- a partner who presented none told to
      // re-share a fingerprint -- and fails here rather than reaching an
      // operator. The message is compared whole: a display layer identifies
      // the refusal by the literal core raised, so a byte of it moving out of
      // step with the published register is the same defect as the wrong
      // branch raising it.
      const [conn] = createMessagePipe();
      const raised = await resolvePartnerCertificateOrAbort(
        conn,
        resolution,
      ).then(
        () => {
          throw new Error("expected the resolution to refuse");
        },
        (reason: unknown) => reason,
      );
      const message = (raised as Error).message;
      if (kind === "divergent") {
        expect(
          message.startsWith(PARTNER_CERTIFICATE_REFUSAL_MESSAGES[kind]),
        ).toBe(true);
        expect(message).toBe(
          divergentPartnerCertificateMessage({
            pinned: fingerprintA,
            presented: fingerprintB,
          }),
        );
      } else if (kind === "unverified" || kind === "unauthorizedIdentity") {
        // A first contact: the registered literal, then the step that sets a pin.
        expect(message).toBe(
          `${PARTNER_CERTIFICATE_REFUSAL_MESSAGES[kind]} ${FIRST_CONTACT_STEP[kind]}`,
        );
      } else expect(message).toBe(PARTNER_CERTIFICATE_REFUSAL_MESSAGES[kind]);
      expect(partnerCertificateCondition(raised)).toBe(kind);
    },
  );

  test("the divergent refusal holds both fingerprints for a display layer", async () => {
    const [conn] = createMessagePipe();
    const raised = await resolvePartnerCertificateOrAbort(conn, {
      partnerCertificate: identityB.certificate,
      partnerCertificateMalformed: false,
      pinnedFingerprint: fingerprintA,
      partnerAgreedIdentity: "Responder Co",
    }).then(
      () => {
        throw new Error("expected the resolution to refuse");
      },
      (reason: unknown) => reason,
    );
    expect(divergentPartnerCertificate(raised)).toEqual({
      pinned: fingerprintA,
      presented: fingerprintB,
    });
    expect(
      divergentPartnerCertificate(new Error("wrapped", { cause: raised })),
    ).toEqual({ pinned: fingerprintA, presented: fingerprintB });
    expect(divergentPartnerCertificate(new Error("other"))).toBeUndefined();
  });

  test("the unreadable refusal asks the partner for a new identity's fingerprint alone", () => {
    // The signing identity file holds the partner's private key; the
    // fingerprint is the only value that crosses to this party.
    expect(PARTNER_CERTIFICATE_REFUSAL_MESSAGES.unreadable).toContain(
      "to make a new one and send you only its fingerprint, and set " +
        "signing.partner_fingerprint to it.",
    );
  });

  test.each(Object.keys(PARTNER_CERTIFICATE_REFUSAL_MESSAGES))(
    "the %s refusal assumes no command the partner runs",
    (kind) => {
      // The partner may be a web party, which runs no command: a remedy that
      // names one names where the web app shows the same value beside it.
      const message =
        PARTNER_CERTIFICATE_REFUSAL_MESSAGES[
          kind as PartnerCertificateRefusalKind
        ];
      if (message.includes("alcove signing fingerprint"))
        expect(message).toContain(
          "the web app shows it under 'Signed receipt'",
        );
    },
  );

  test("the divergent refusal shows both fingerprints and trusts only the presented one", () => {
    const pinned = "iWD-ZB69Oz6gOpaX_OoC7sD8ohIZj2lETC9qbl-IbPg";
    const presented = "-xQ3m9cP2ytVf7HkzR0sLwJb4aNdE6uG1oKiY8pTq5M";
    const message = divergentPartnerCertificateMessage({ pinned, presented });
    expect(message).toContain(
      `Pinned fingerprint: ${pinned}. Presented fingerprint: ${presented}.`,
    );
    expect(message).toContain(
      `trust it with 'alcove config set signing.partner_fingerprint=${presented}'`,
    );
    expect(message).toContain(
      "(the web app shows it under 'Signed receipt', and the command line " +
        "prints it with 'alcove signing fingerprint', 'alcove identity " +
        "fingerprint' on Alcove 0.9.0-beta.2, or 'alcove fingerprint' on " +
        "Alcove 0.9.0-beta.1)",
    );
    expect(message).not.toContain(pinned + "'");
    expect(message).not.toMatch(/invit/);
  });

  test("the divergent refusal asks for the check first, then covers a partner that changed identity and one that did not", () => {
    const message = divergentPartnerCertificateMessage({
      pinned: fingerprintA,
      presented: fingerprintB,
    });
    const check = message.indexOf(
      "Before you change the pin, ask your partner for their fingerprint",
    );
    const changed = message.indexOf(
      "If they changed signing keys and the presented fingerprint is theirs",
    );
    const didNot = message.indexOf(
      "If they did not change it, keep the pin and ask them to sign with the " +
        "pinned key, then run the exchange again.",
    );
    expect(check).toBeGreaterThan(0);
    expect(changed).toBeGreaterThan(check);
    expect(didNot).toBeGreaterThan(changed);
    expect(message.indexOf("alcove config set")).toBeGreaterThan(check);
  });

  test("the absent refusal names how a web partner turns signing on", () => {
    expect(PARTNER_CERTIFICATE_REFUSAL_MESSAGES.absent).toContain(
      "'Sign a receipt' turned on under 'Signed receipt' in the web app",
    );
  });

  test("the absent refusal states the stop and both ways forward", () => {
    expect(PARTNER_CERTIFICATE_REFUSAL_MESSAGES.absent).toBe(
      "your partner does not sign receipts, and this exchange does " +
        "(signing.mode: certificate), so the run stopped before any of your " +
        "data was sent. Ask your partner to sign receipts " +
        '(signing.mode "certificate" with a signing key of their own on ' +
        "the command line, or 'Sign a receipt' turned on under 'Signed " +
        'receipt\' in the web app), or set signing.mode to "none" to run ' +
        "without a receipt.",
    );
  });

  test("the unreadable refusal asks for a version check before a new identity", () => {
    // Two builds that differ can each make a certificate the other cannot
    // read, and a new identity from the same build does not change that.
    const message = PARTNER_CERTIFICATE_REFUSAL_MESSAGES.unreadable;
    const versionCheck = message.indexOf(
      "Ask your partner to check that you both run the same Alcove version",
    );
    expect(versionCheck).toBeGreaterThan(-1);
    expect(versionCheck).toBeLessThan(message.indexOf("make a new one"));
    expect(message).toContain('Or set signing.mode to "none" to run unsigned.');
  });

  test("an adopted first contact raises nothing to mark", async () => {
    const [conn] = createMessagePipe();
    const adopted = await resolvePartnerCertificateOrAbort(conn, {
      partnerCertificate: identityB.certificate,
      partnerCertificateMalformed: false,
      pinnedFingerprint: undefined,
      partnerAgreedIdentity: "Responder Co",
    });
    expect(adopted).toBe(fingerprintB);
  });
});

describe("the partner of an absent or divergent refusal reads which stop it was", () => {
  // A display layer maps each of the two to copy of its own, so the partner's
  // error has to hold the reason as this build's constant, and the catalog
  // cause a supervisor of the command line reads.
  const stops = [
    {
      label: "no certificate presented",
      reason: PARTNER_CERTIFICATE_ABSENT_ABORT_REASON,
      certificate: "absent",
      partnerSigns: false,
      refusingPin: (role: HandshakeRole) => seat(role).partnerFingerprint,
    },
    {
      label: "a certificate other than the one pinned",
      reason: PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
      certificate: "divergent",
      partnerSigns: true,
      refusingPin: () => fingerprintElsewhere,
    },
  ] as const;
  for (const stop of stops)
    for (const refusingRole of ["initiator", "responder"] as const)
      test(`${stop.label}, refused by the ${refusingRole}`, async () => {
        const partnerRole: HandshakeRole =
          refusingRole === "initiator" ? "responder" : "initiator";
        const refusing = seat(refusingRole);
        const partnerSeat = seat(partnerRole);
        const [rawRefusing, rawPartner] = createMessagePipe();
        const partner = runExchange(
          rawPartner,
          partnerRole,
          prepared(partnerSeat.name, partnerSeat.rows),
          {
            psiLibrary,
            sessionKey,
            ...(stop.partnerSigns ? { signer: partnerSeat.signer } : {}),
          },
        ).catch((reason: unknown) => reason);
        await runExchange(
          rawRefusing,
          refusingRole,
          prepared(refusing.name, refusing.rows),
          {
            psiLibrary,
            signer: refusing.signer,
            partnerFingerprint: stop.refusingPin(refusingRole),
            sessionKey,
          },
        ).catch(() => undefined);

        const partnerError = await partner;
        await rawRefusing.close();
        await rawPartner.close();
        expect(partnerError).toBeInstanceOf(PeerAbortError);
        expect((partnerError as PeerAbortError).partnerReason).toBe(
          stop.reason,
        );
        const cause = {
          kind: "partner-refused-certificate",
          certificate: stop.certificate,
        } as const;
        expect(failureCauseOf(partnerError)).toEqual(cause);
        expect((partnerError as PeerAbortError).message).toBe(
          failureCauseSentence(cause),
        );
      });
});

test("a partner abort with any other reason holds no catalog cause", () => {
  let raised: unknown;
  try {
    throwIfPartnerAbort({
      decision: "abort",
      abortReasons: [PSI_SET_TOO_LARGE_ABORT_REASON],
    });
  } catch (err) {
    raised = err;
  }
  expect(raised).toBeInstanceOf(PeerAbortError);
  expect((raised as PeerAbortError).partnerReason).toBe(
    PSI_SET_TOO_LARGE_ABORT_REASON,
  );
  expect(failureCauseOf(raised)).toBeUndefined();
  expect((raised as PeerAbortError).message).toBe(
    "Your partner stopped the exchange. Contact them; if their run " +
      "failed, it shows the reason.",
  );
});

test.each([
  {
    payload: "a reason naming a coordination cause",
    frame: {
      decision: "abort",
      abortReasons: ["coordination-certificate-unverified"],
    },
  },
  {
    payload: "a cause field naming the coordination certificate",
    frame: {
      decision: "abort",
      abortReasons: [PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON],
      failureCause: {
        kind: "coordination-certificate-unverified",
        check: "failed",
      },
      cause: { kind: "coordination-key-refused" },
      kind: "role-taken",
    },
  },
  {
    payload: "a frame stating a coordination server failure",
    frame: {
      decision: "abort",
      abortReasons: [{ kind: "coordination-server-connection-failed" }],
      failureCause: {
        kind: "coordination-server-connection-failed",
        failure: "server-error",
      },
    },
  },
  {
    payload: "a frame stating a WebSocket relay refusal",
    frame: {
      decision: "abort",
      abortReasons: ["relay-proof-expired"],
      failureCause: { kind: "relay-key-refused", state: "other-key" },
      cause: { kind: "relay-connection-failed", failure: "full" },
    },
  },
])(
  "a partner abort frame with $payload never yields a coordination or relay cause on this side",
  ({ frame }) => {
    let raised: unknown;
    try {
      throwIfPartnerAbort(frame);
    } catch (err) {
      raised = err;
    }
    expect(raised).toBeInstanceOf(PeerAbortError);
    const cause = failureCauseOf(raised);
    expect(cause?.kind ?? "").not.toMatch(
      /^coordination-|^relay-(key|proof|connection)-|^role-taken$/,
    );
    expect([undefined, "partner-refused-certificate"]).toContain(cause?.kind);
  },
);
