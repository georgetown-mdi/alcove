import { describe, expect, test } from "vitest";

import PSI from "@openmined/psi.js";

import { runExchange } from "../../src/exchange.ts";
import {
  PARTNER_CERTIFICATE_REFUSAL_MESSAGES,
  REPLACED_PARTNER_CERTIFICATE_SENTENCE,
  divergentPartnerCertificate,
  divergentPartnerCertificateMessage,
  replacedPartnerCertificateMessage,
  resolvePartnerCertificateOrAbort,
} from "../../src/exchange/signingChecks.ts";
import { createMessagePipe } from "../../src/connection/messageConnection.ts";
import { ReceiptVerificationError } from "../../src/records/signedReceipt.ts";
import { PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON } from "../../src/partnerAbortFrame.ts";
import { statesItsOwnNextStep } from "@alcove/errors/errors";
import {
  COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import {
  computeCertificateFingerprint,
  createSuccessionStatement,
  generateSigningIdentity,
  partnerCertificateCondition,
  signingKeyHandleFromIdentity,
} from "../../src/records/signingIdentity.ts";
import { prepared } from "../utils/support.ts";

import type { HandshakeRole } from "../../src/connection/handshakeRole.ts";
import type { MessageConnection } from "../../src/connection/messageConnection.ts";
import type { PartnerPredecessor } from "../../src/config/signing.ts";

// A partner that presents the certificate a verified succession replaced, the
// one signing.partner_predecessor records, is refused as any certificate other
// than the pin is: same condition, abort reason and annotation, before any
// linkage key or payload row. Only the message differs, sending the partner
// back to its current identity first (docs/spec/SIGNED_RECEIPT.md, "The
// replaced fingerprint").

const psiLibrary = await PSI();

const pinner = await generateSigningIdentity("Pinner Co");
const replaced = await generateSigningIdentity("Partner Co");
const current = await generateSigningIdentity("Partner Co", { format: "v2" });
const unrelated = await generateSigningIdentity("Partner Co");
const pinnerFingerprint = await computeCertificateFingerprint(
  pinner.certificate,
);
const replacedFingerprint = await computeCertificateFingerprint(
  replaced.certificate,
);
const currentFingerprint = await computeCertificateFingerprint(
  current.certificate,
);
const unrelatedFingerprint = await computeCertificateFingerprint(
  unrelated.certificate,
);
const sessionKey = new Uint8Array(32).fill(5) as Uint8Array<ArrayBuffer>;

const predecessor: PartnerPredecessor = {
  fingerprint: replacedFingerprint,
  replacedOn: "2026-11-02",
};

const pinnerRows = [{ first_name: "Carol" }];
const partnerRows = [{ first_name: "Carol" }, { first_name: "Henry" }];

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

/** The refusal a resolution raises, the frames it sent, and the callbacks it
 * made; fails where it resolves. */
async function refusalOf(
  resolution: Omit<
    Parameters<typeof resolvePartnerCertificateOrAbort>[1],
    | "partnerCertificateMalformed"
    | "pinnedFingerprint"
    | "partnerAgreedIdentity"
  >,
): Promise<{ raised: unknown; sent: Array<unknown>; callbacks: number }> {
  const [raw] = createMessagePipe();
  const { conn, sent } = recording(raw);
  let callbacks = 0;
  const raised = await resolvePartnerCertificateOrAbort(conn, {
    partnerCertificateMalformed: false,
    pinnedFingerprint: currentFingerprint,
    partnerAgreedIdentity: "Partner Co",
    onPartnerCertificatePinned: () => {
      callbacks += 1;
    },
    onPartnerCertificateMoved: () => {
      callbacks += 1;
      return true;
    },
    onPartnerCertificateMoveUnrecorded: () => {
      callbacks += 1;
    },
    ...resolution,
  }).then(
    () => {
      throw new Error("expected the resolution to refuse");
    },
    (reason: unknown) => reason,
  );
  return { raised, sent, callbacks };
}

describe("the replaced certificate presented against the pin", () => {
  test("is refused as a divergence, with the replaced message", async () => {
    const { raised, sent, callbacks } = await refusalOf({
      partnerCertificate: replaced.certificate,
      partnerPredecessor: predecessor,
    });
    expect(raised).toBeInstanceOf(ReceiptVerificationError);
    expect(partnerCertificateCondition(raised)).toBe("divergent");
    expect(statesItsOwnNextStep(raised, { ownOnly: true })).toBe(true);
    expect(divergentPartnerCertificate(raised)).toStrictEqual({
      pinned: currentFingerprint,
      presented: replacedFingerprint,
    });
    expect(sent).toEqual([
      {
        decision: "abort",
        abortReasons: [PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON],
      },
    ]);
    expect(callbacks).toBe(0);
    const message = (raised as Error).message;
    expect(message).toBe(
      replacedPartnerCertificateMessage(
        { pinned: currentFingerprint, presented: replacedFingerprint },
        "2026-11-02",
      ),
    );
    expect(
      message.startsWith(
        `${PARTNER_CERTIFICATE_REFUSAL_MESSAGES.divergent} ${REPLACED_PARTNER_CERTIFICATE_SENTENCE}`,
      ),
    ).toBe(true);
    expect(message).toContain(
      "Your configuration records it as replaced on 2026-11-02.",
    );
    expect(message).toContain(
      "The replaced identity's signatures are only as strong as P-256.",
    );
  });

  test("with a succession statement that fails its checks, still gets the replaced message", async () => {
    // The statement vouches for the current certificate, not the one presented.
    const statement = await createSuccessionStatement(
      await signingKeyHandleFromIdentity(replaced),
      current.certificate,
    );
    for (const partnerSuccessionMalformed of [false, true]) {
      const { raised, callbacks } = await refusalOf({
        partnerCertificate: replaced.certificate,
        partnerPredecessor: predecessor,
        partnerSuccession: statement,
        partnerSuccessionMalformed,
      });
      expect(partnerCertificateCondition(raised)).toBe("divergent");
      expect((raised as Error).message).toContain(
        REPLACED_PARTNER_CERTIFICATE_SENTENCE,
      );
      expect(callbacks).toBe(0);
    }
  });

  test("the message sends the partner back before it offers the trust step", () => {
    const message = replacedPartnerCertificateMessage(
      { pinned: currentFingerprint, presented: replacedFingerprint },
      "2026-11-02",
    );
    const back = message.indexOf(
      "Ask your partner to sign with their current signing identity",
    );
    const trust = message.indexOf(
      `'alcove config set --partner-fingerprint=${replacedFingerprint}'`,
    );
    expect(back).toBeGreaterThan(0);
    expect(trust).toBeGreaterThan(back);
    expect(message).toContain(
      "If they tell you they went back to the replaced identity on purpose",
    );
  });
});

describe("a predecessor on file that the presented certificate is not", () => {
  test("another certificate gets the plain divergent message", async () => {
    const { raised } = await refusalOf({
      partnerCertificate: unrelated.certificate,
      partnerPredecessor: predecessor,
    });
    const pair = {
      pinned: currentFingerprint,
      presented: unrelatedFingerprint,
    };
    expect((raised as Error).message).toBe(
      divergentPartnerCertificateMessage(pair),
    );
    expect(divergentPartnerCertificate(raised)).toStrictEqual(pair);
  });

  test("a malformed predecessor fingerprint matches nothing", async () => {
    const { raised } = await refusalOf({
      partnerCertificate: replaced.certificate,
      partnerPredecessor: { fingerprint: "!", replacedOn: "2026-11-02" },
    });
    expect((raised as Error).message).not.toContain(
      REPLACED_PARTNER_CERTIFICATE_SENTENCE,
    );
  });

  test("the certificate matching the pin resolves to the pin", async () => {
    const [conn] = createMessagePipe();
    await expect(
      resolvePartnerCertificateOrAbort(conn, {
        partnerCertificate: current.certificate,
        partnerCertificateMalformed: false,
        pinnedFingerprint: currentFingerprint,
        partnerPredecessor: predecessor,
        partnerAgreedIdentity: "Partner Co",
      }),
    ).resolves.toBe(currentFingerprint);
  });
});

describe("the two divergent messages as text", () => {
  const pair = { pinned: currentFingerprint, presented: replacedFingerprint };
  test.each([
    ["divergent", divergentPartnerCertificateMessage(pair)],
    ["replaced", replacedPartnerCertificateMessage(pair, "2026-11-02")],
  ])(
    "the %s message survives the display escape and fits the display bound",
    (_label, message) => {
      expect(
        message.startsWith(PARTNER_CERTIFICATE_REFUSAL_MESSAGES.divergent),
      ).toBe(true);
      expect(
        sanitizeForDisplay(message, {
          maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
        }),
      ).toBe(message);
      expect(message.length).toBeLessThanOrEqual(
        COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
      );
    },
  );
});

describe("runExchange passes the predecessor to the terms-time resolution", () => {
  for (const pinnerRole of ["initiator", "responder"] as const) {
    test(`the ${pinnerRole} meeting the replaced certificate stops before any linkage key or payload row`, async () => {
      const partnerRole: HandshakeRole =
        pinnerRole === "initiator" ? "responder" : "initiator";
      const [first, second] = createMessagePipe();
      const rawRefusing = pinnerRole === "initiator" ? first : second;
      const rawPartner = pinnerRole === "initiator" ? second : first;
      const refusing = recording(rawRefusing);
      const partner = runExchange(
        rawPartner,
        partnerRole,
        prepared("Partner Co", partnerRows),
        {
          psiLibrary,
          signer: await signingKeyHandleFromIdentity(replaced),
          partnerFingerprint: pinnerFingerprint,
          sessionKey,
        },
      ).catch((reason: unknown) => reason);
      const raised = await runExchange(
        refusing.conn,
        pinnerRole,
        prepared("Pinner Co", pinnerRows),
        {
          psiLibrary,
          signer: await signingKeyHandleFromIdentity(pinner),
          partnerFingerprint: currentFingerprint,
          partnerPredecessor: predecessor,
          sessionKey,
        },
      ).catch((reason: unknown) => reason);
      await partner;
      await rawRefusing.close();
      await rawPartner.close();
      expect((raised as Error).message).toContain(
        REPLACED_PARTNER_CERTIFICATE_SENTENCE,
      );
      expect(divergentPartnerCertificate(raised)).toStrictEqual({
        pinned: currentFingerprint,
        presented: replacedFingerprint,
      });
      // Only the terms envelope and decision frames went out: a linkage-round
      // frame is a raw Uint8Array, an object frame with neither key is data.
      expect(
        refusing.sent.filter(
          (frame) =>
            typeof frame !== "object" ||
            frame === null ||
            frame instanceof Uint8Array ||
            !("linkageTerms" in frame || "decision" in frame),
        ),
      ).toEqual([]);
    });
  }
});
