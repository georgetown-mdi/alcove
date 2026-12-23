import { describe, expect, test } from "vitest";

import PSI from "@openmined/psi.js";

import { runExchange } from "../../src/exchange.ts";
import {
  divergentPartnerCertificate,
  partnerCertificateMoveUnrecordedMessage,
} from "../../src/exchange/signingChecks.ts";
import { createMessagePipe } from "../../src/connection/messageConnection.ts";
import { ReceiptVerificationError } from "../../src/records/signedReceipt.ts";
import { PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON } from "../../src/partnerAbortFrame.ts";
import {
  computeCertificateFingerprint,
  createSuccessionStatement,
  generateSigningIdentity,
  partnerCertificateCondition,
  signingKeyHandleFromIdentity,
} from "../../src/records/signingIdentity.ts";

import type { HandshakeRole } from "../../src/connection/handshakeRole.ts";
import type { MessageConnection } from "../../src/connection/messageConnection.ts";
import type { PartnerCertificateMoveRecorder } from "../../src/exchange/signingChecks.ts";
import type { RunExchangeOptions } from "../../src/exchange.ts";
import { prepared } from "../utils/support.ts";

// A partner that upgraded to a dual certificate presents the statement by
// which its pinned certificate vouches for the new one, and the run takes the
// new certificate on it, at the terms exchange, before anything is disclosed
// (docs/spec/SIGNED_RECEIPT.md, "The succession statement"). The five checks
// themselves are covered by signingSuccession.test.ts.

const psiLibrary = await PSI();

const upgraderRows = [
  { first_name: "Carol" },
  { first_name: "Elizabeth" },
  { first_name: "Henry" },
];
const pinnerRows = [{ first_name: "Carol" }, { first_name: "Elizabeth" }];

const sessionKey = new Uint8Array(32).fill(11) as Uint8Array<ArrayBuffer>;

const pinner = await generateSigningIdentity("Pinner Co");
const before = await generateSigningIdentity("Upgrader Co");
const after = await generateSigningIdentity("Upgrader Co", { format: "v2" });
const succession = await createSuccessionStatement(
  await signingKeyHandleFromIdentity(before),
  after.certificate,
);
const upgraded = { ...after, succession };

const pinnerFingerprint = await computeCertificateFingerprint(
  pinner.certificate,
);
const beforeFingerprint = await computeCertificateFingerprint(
  before.certificate,
);
const afterFingerprint = await computeCertificateFingerprint(after.certificate);

/** A connection that records every frame the party sends. */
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

/** Rewrite the `succession` on this party's outbound terms frame. */
function withTermsSuccession(
  conn: MessageConnection,
  replacement: unknown,
): MessageConnection {
  return {
    send: (data: unknown) =>
      conn.send(
        typeof data === "object" && data !== null && "linkageTerms" in data
          ? { ...data, succession: replacement }
          : data,
      ),
    receive: (timeoutMs?: number) => conn.receive(timeoutMs),
    close: () => conn.close(),
  };
}

function isTermsFrame(frame: unknown): frame is Record<string, unknown> {
  return typeof frame === "object" && frame !== null && "linkageTerms" in frame;
}

function isDecisionFrame(frame: unknown): frame is { decision: unknown } {
  return typeof frame === "object" && frame !== null && "decision" in frame;
}

interface PinnerOptions {
  pinnedFingerprint?: string;
  onPartnerCertificateMoved?: PartnerCertificateMoveRecorder;
  onPartnerCertificateMoveUnrecorded?: RunExchangeOptions["onPartnerCertificateMoveUnrecorded"];
  onPartnerCertificatePinned?: RunExchangeOptions["onPartnerCertificatePinned"];
  /** Rewrites the upgrader's outbound frames. */
  upgraderConn?: (conn: MessageConnection) => MessageConnection;
}

/**
 * Run the pinner, holding `pinnedFingerprint`, against the upgrader, which
 * signs with its dual certificate and presents its succession, in the seats
 * `pinnerRole` names. Settles both sides.
 */
async function run(pinnerRole: HandshakeRole, options: PinnerOptions = {}) {
  const upgraderRole: HandshakeRole =
    pinnerRole === "initiator" ? "responder" : "initiator";
  const [first, second] = createMessagePipe();
  const pinnerConn = recording(pinnerRole === "initiator" ? first : second);
  const upgraderRaw = recording(pinnerRole === "initiator" ? second : first);
  const warnings: Array<string> = [];
  const [pinnerResult, upgraderResult] = await Promise.allSettled([
    runExchange(
      pinnerConn.conn,
      pinnerRole,
      prepared("Pinner Co", pinnerRows),
      {
        psiLibrary,
        signer: await signingKeyHandleFromIdentity(pinner),
        ...(options.pinnedFingerprint !== undefined && {
          partnerFingerprint: options.pinnedFingerprint,
        }),
        sessionKey,
        onWarning: (message) => warnings.push(message),
        ...(options.onPartnerCertificateMoved !== undefined && {
          onPartnerCertificateMoved: options.onPartnerCertificateMoved,
        }),
        ...(options.onPartnerCertificateMoveUnrecorded !== undefined && {
          onPartnerCertificateMoveUnrecorded:
            options.onPartnerCertificateMoveUnrecorded,
        }),
        ...(options.onPartnerCertificatePinned !== undefined && {
          onPartnerCertificatePinned: options.onPartnerCertificatePinned,
        }),
      },
    ),
    runExchange(
      (options.upgraderConn ?? ((conn) => conn))(upgraderRaw.conn),
      upgraderRole,
      prepared("Upgrader Co", upgraderRows),
      {
        psiLibrary,
        signer: await signingKeyHandleFromIdentity(upgraded),
        partnerFingerprint: pinnerFingerprint,
        sessionKey,
      },
    ),
  ]);
  return {
    pinnerResult,
    upgraderResult,
    warnings,
    pinnerSent: pinnerConn.sent,
    upgraderSent: upgraderRaw.sent,
  };
}

describe("a verified succession moves the pin at the terms exchange", () => {
  for (const pinnerRole of ["initiator", "responder"] as const) {
    test(`the ${pinnerRole} hands the move to its recorder and signs against the successor`, async () => {
      const moves: Array<unknown> = [];
      const outcome = await run(pinnerRole, {
        pinnedFingerprint: beforeFingerprint,
        onPartnerCertificateMoved: (move) => {
          moves.push(move);
          return true;
        },
      });
      expect(outcome.pinnerResult.status).toBe("fulfilled");
      expect(outcome.upgraderResult.status).toBe("fulfilled");
      expect(moves).toEqual([
        { predecessor: beforeFingerprint, successor: afterFingerprint },
      ]);
      // A recorded move is the recorder's to report.
      expect(outcome.warnings).toEqual([]);
      const receipt =
        outcome.pinnerResult.status === "fulfilled"
          ? outcome.pinnerResult.value.signedReceipt!
          : undefined;
      const upgraderBlock =
        pinnerRole === "initiator" ? receipt!.responder : receipt!.initiator;
      expect(upgraderBlock.certificate).toEqual(after.certificate);
      expect(upgraderBlock.mlDsaSignature).toBeDefined();
    });
  }

  test("the upgrader presents its statement beside its certificate on every run", async () => {
    const outcome = await run("initiator", {
      pinnedFingerprint: afterFingerprint,
    });
    const terms = outcome.upgraderSent.filter(isTermsFrame);
    expect(terms).toHaveLength(1);
    expect(terms[0]!["certificate"]).toEqual(after.certificate);
    expect(terms[0]!["succession"]).toEqual(succession);
    const keys = Object.keys(terms[0]!);
    expect(keys.indexOf("succession")).toBe(keys.indexOf("certificate") + 1);
  });
});

describe("a move no caller recorded continues the run and tells the operator", () => {
  const told = partnerCertificateMoveUnrecordedMessage({
    predecessor: beforeFingerprint,
    successor: afterFingerprint,
  });

  test.each([
    ["no recorder", undefined],
    ["a recorder that did not record it", () => false],
    [
      "a recorder that throws",
      () => {
        throw new Error("the configuration file is read-only");
      },
    ],
    [
      "a recorder that rejects",
      async () => Promise.reject(new Error("the write failed")),
    ],
  ] as Array<[string, PartnerCertificateMoveRecorder | undefined]>)(
    "with %s",
    async (_case, recorder) => {
      const outcome = await run("initiator", {
        pinnedFingerprint: beforeFingerprint,
        ...(recorder !== undefined && { onPartnerCertificateMoved: recorder }),
      });
      expect(outcome.pinnerResult.status).toBe("fulfilled");
      expect(outcome.warnings).toEqual([told]);
    },
  );

  test("a caller's own handler takes the move in place of the warning", async () => {
    const unrecorded: Array<unknown> = [];
    const outcome = await run("responder", {
      pinnedFingerprint: beforeFingerprint,
      onPartnerCertificateMoved: () => false,
      onPartnerCertificateMoveUnrecorded: (move) => {
        unrecorded.push(move);
      },
    });
    expect(outcome.pinnerResult.status).toBe("fulfilled");
    expect(unrecorded).toEqual([
      { predecessor: beforeFingerprint, successor: afterFingerprint },
    ]);
    expect(outcome.warnings).toEqual([]);
  });

  test("the message names both fingerprints and the step bound to the new one", () => {
    expect(told).toContain(`Pinned fingerprint: ${beforeFingerprint}.`);
    expect(told).toContain(`New fingerprint: ${afterFingerprint}.`);
    expect(told).toContain(
      `'alcove config set --partner-fingerprint=${afterFingerprint}'`,
    );
    expect(told).toMatch(/The pin on file is unchanged/);
  });
});

describe("a statement that does not move the pin", () => {
  test("a statement whose predecessor is not the pin is refused as a divergence, before anything is disclosed", async () => {
    const moves: Array<unknown> = [];
    const otherPin = await computeCertificateFingerprint(
      (await generateSigningIdentity("Upgrader Co")).certificate,
    );
    const outcome = await run("initiator", {
      pinnedFingerprint: otherPin,
      onPartnerCertificateMoved: (move) => {
        moves.push(move);
        return true;
      },
    });
    expect(outcome.pinnerResult.status).toBe("rejected");
    const refusal =
      outcome.pinnerResult.status === "rejected"
        ? (outcome.pinnerResult.reason as unknown)
        : undefined;
    expect(refusal).toBeInstanceOf(ReceiptVerificationError);
    expect(partnerCertificateCondition(refusal)).toBe("divergent");
    expect(divergentPartnerCertificate(refusal)).toEqual({
      pinned: otherPin,
      presented: afterFingerprint,
    });
    expect(moves).toEqual([]);
    const aborts = outcome.pinnerSent.filter(
      (frame) => isDecisionFrame(frame) && frame.decision === "abort",
    );
    expect(aborts).toEqual([
      {
        decision: "abort",
        abortReasons: [PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON],
      },
    ]);
    expect(
      outcome.pinnerSent.filter(
        (frame) => !isTermsFrame(frame) && !isDecisionFrame(frame),
      ),
    ).toEqual([]);
  });

  test.each([
    ["one over the wire bound", { ...succession, signature: "A".repeat(257) }],
    ["one with a member outside the two", { ...succession, note: "added" }],
    ["one that is not an object", "a statement"],
  ])(
    "%s is refused at parse, and the divergence with it",
    async (_case, replacement) => {
      const outcome = await run("initiator", {
        pinnedFingerprint: beforeFingerprint,
        onPartnerCertificateMoved: () => true,
        upgraderConn: (conn) => withTermsSuccession(conn, replacement),
      });
      expect(outcome.pinnerResult.status).toBe("rejected");
      expect(
        outcome.pinnerResult.status === "rejected"
          ? partnerCertificateCondition(outcome.pinnerResult.reason)
          : undefined,
      ).toBe("divergent");
    },
  );

  test("a pin that matches leaves the statement unread", async () => {
    const moves: Array<unknown> = [];
    const outcome = await run("initiator", {
      pinnedFingerprint: afterFingerprint,
      onPartnerCertificateMoved: (move) => {
        moves.push(move);
        return true;
      },
      // A statement that would fail every check, which is not read.
      upgraderConn: (conn) =>
        withTermsSuccession(conn, {
          ...succession,
          signature: "A".repeat(257),
        }),
    });
    expect(outcome.pinnerResult.status).toBe("fulfilled");
    expect(moves).toEqual([]);
    expect(outcome.warnings).toEqual([]);
  });

  test("a first contact adopts the presented certificate and leaves the statement unread", async () => {
    const moves: Array<unknown> = [];
    const pinned: Array<string> = [];
    const outcome = await run("initiator", {
      onPartnerCertificateMoved: (move) => {
        moves.push(move);
        return true;
      },
      onPartnerCertificatePinned: (fingerprint) => {
        pinned.push(fingerprint);
      },
    });
    expect(outcome.pinnerResult.status).toBe("fulfilled");
    expect(pinned).toEqual([afterFingerprint]);
    expect(moves).toEqual([]);
  });
});
