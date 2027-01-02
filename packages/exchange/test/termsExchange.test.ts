import { expect, test } from "vitest";

import {
  exchangeTerms,
  partnerRefusedTermsDelta,
  probeProtocolVersion,
  resolveRole,
  PROTOCOL_VERSION_MISMATCH_MESSAGE,
  TERMS_CHANGE_NOT_ACCEPTED_REASON,
  TERMS_ENVELOPE_FIELDS,
  termsDifferenceFacts,
  partnerStoppedAtTerms,
  termsDifferenceRefusedBy,
  termsRefusalUnsentColumns,
} from "../src/protocolSetup.ts";
import { termsDifferenceReason } from "../src/linkageTermsNegotiation.ts";
import { PROTOCOL_VERSION } from "@alcove/connection/versionHello";
import {
  MAX_NODE_COUNT,
  NodeCountExceededError,
} from "@alcove/document-schema/camelizeKeys";
import { MAX_NAME_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";
import { MAX_PSI_DECODE_ELEMENTS } from "@alcove/connection/frameSize";
import {
  PartnerProtocolRefusalError,
  ProtocolRefusalError,
  ConnectionError,
} from "@alcove/errors/errors";
import {
  isPartnerProtocolRefusal,
  olderVersionOf,
} from "@alcove/connection/failureClass";
import type {
  LinkageTerms,
  Output,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { PresentedHostKey } from "@alcove/file-sync/sshHostKey";
import type { PsiRole } from "../src/internal/psiRole.ts";

import {
  createMessagePipe,
  type MessageConnection,
} from "@alcove/connection/messageConnection";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import { randomBytes } from "@alcove/crypto-primitives/crypto";
import { recordingConnection } from "@alcove/connection/testing/recordingConnection";

// --- Test fixtures -----------------------------------------------------------

const sharedFields: LinkageTerms["linkageFields"] = [
  { name: "ssn", type: "ssn" },
];
const sharedKeys: LinkageTerms["linkageKeys"] = [
  { name: "SSN", elements: [{ field: "ssn" }] },
];

/** Both parties expect output and will share -- compatible pair. */
const termsA: LinkageTerms = {
  version: "1.0.0",
  identity: "Party A",
  date: "2025-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: sharedFields,
  linkageKeys: sharedKeys,
};

const termsB: LinkageTerms = {
  ...termsA,
  identity: "Party B",
};

function makeConnections(): [MessageConnection, MessageConnection] {
  return createMessagePipe();
}

/** Run an exchange between A (initiator) and B (responder). The record counts
 *  are fixed placeholders -- these fixtures exercise terms agreement, not role
 *  selection, which resolveRole covers separately below. */
async function runExchange(tA: LinkageTerms, tB: LinkageTerms) {
  const [connA, connB] = makeConnections();
  return Promise.allSettled([
    exchangeTerms(connA, "initiator", tA, 100),
    exchangeTerms(connB, "responder", tB, 200),
  ]);
}

function resolveBothRoles(
  outA: Output,
  outB: Output,
  sizeA: number,
  sizeB: number,
): { a: PsiRole; b: PsiRole } {
  return {
    a: resolveRole("initiator", outA, outB, sizeA, sizeB),
    b: resolveRole("responder", outB, outA, sizeB, sizeA),
  };
}

// --- Happy path --------------------------------------------------------------

test("compatible terms resolve for both parties, each holding the other's identity and no warnings", async () => {
  const [a, b] = await runExchange(termsA, termsB);
  if (a.status !== "fulfilled" || b.status !== "fulfilled") throw new Error();
  expect(a.value.partnerTerms.identity).toBe("Party B");
  expect(b.value.partnerTerms.identity).toBe("Party A");
  expect(a.value.warnings).toHaveLength(0);
  expect(b.value.warnings).toHaveLength(0);
});

test("date mismatch produces a warning but exchange proceeds", async () => {
  const [a, b] = await runExchange(termsA, { ...termsB, date: "2025-06-01" });
  expect(a.status).toBe("fulfilled");
  expect(b.status).toBe("fulfilled");
  if (a.status !== "fulfilled" || b.status !== "fulfilled") throw new Error();
  const line = "The dates of the two parties' linkage terms differ: ";
  expect(a.value.warnings.some((w) => w.startsWith(line))).toBe(true);
  expect(b.value.warnings.some((w) => w.startsWith(line))).toBe(true);
});

// --- Observed host-key advertisement -----------------------------------------

const hostKeyA: PresentedHostKey = {
  fingerprint: "SHA256:" + "a".repeat(43),
  keyType: "ssh-ed25519",
};
const hostKeyB: PresentedHostKey = {
  fingerprint: "SHA256:" + "b".repeat(43),
  keyType: "ssh-ed25519",
};

test("each party reads back the other's advertised observed host key", async () => {
  const [connA, connB] = makeConnections();
  const [a, b] = await Promise.all([
    exchangeTerms(connA, "initiator", termsA, 100, undefined, hostKeyA),
    exchangeTerms(connB, "responder", termsB, 200, undefined, hostKeyB),
  ]);
  expect(a.partnerHostKey).toEqual(hostKeyB);
  expect(b.partnerHostKey).toEqual(hostKeyA);
  expect(a.partnerHostKeyMalformed).toBe(false);
  expect(b.partnerHostKeyMalformed).toBe(false);
});

test("a party that observed no host key advertises none and reads partner's", async () => {
  const [connA, connB] = makeConnections();
  const [a, b] = await Promise.all([
    // Initiator advertises; responder (e.g. a file-drop mount) does not.
    exchangeTerms(connA, "initiator", termsA, 100, undefined, hostKeyA),
    exchangeTerms(connB, "responder", termsB, 200),
  ]);
  expect(a.partnerHostKey).toBeUndefined();
  expect(b.partnerHostKey).toEqual(hostKeyA);
  // A genuine absence is NOT a malformed advertisement: neither party flags it,
  // so the benign no-host-key path stays quiet.
  expect(a.partnerHostKeyMalformed).toBe(false);
  expect(b.partnerHostKeyMalformed).toBe(false);
});

test("no hostKey field is put on the wire when none is observed", async () => {
  // Post-handshake placement: a party that supplies no observed key (the
  // unauthenticated path, where the CLI withholds it) emits no `hostKey` field
  // at all, so there is nothing for an unauthenticated peer to read as injected.
  const [connA, connB] = makeConnections();
  const sent: Array<Record<string, unknown>> = [];
  const capturingA: MessageConnection = {
    send: (m: unknown) => {
      sent.push(m as Record<string, unknown>);
      return connA.send(m);
    },
    receive: (t?: number) => connA.receive(t),
    close: () => connA.close(),
  };
  await Promise.all([
    exchangeTerms(capturingA, "initiator", termsA, 100),
    exchangeTerms(connB, "responder", termsB, 200),
  ]);
  expect(sent.length).toBeGreaterThan(0);
  for (const frame of sent) expect("hostKey" in frame).toBe(false);
});

test("responder flags a present-but-malformed partner hostKey without aborting", async () => {
  // Fail-soft: the reconciliation only ever warns, so a malformed or over-bound
  // advertisement degrades to "no reconciliation" rather than aborting the
  // linkage or blaming the (valid) terms. Inject an over-bound fingerprint on
  // the initiator's frame and drive the responder by hand: the value is still
  // dropped (treated as no host key), but the present-but-malformed case is
  // exposed separately from a genuine absence so the CLI can log it.
  const [connA, connB] = makeConnections();
  const responder = exchangeTerms(connB, "responder", termsB, 200);
  await connA.send({
    linkageTerms: termsA,
    recordCount: 100,
    receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
    effectiveKeyCount: 1,
    protocolVersion: PROTOCOL_VERSION,
    hostKey: { fingerprint: "x".repeat(200), keyType: "ssh-ed25519" },
  });
  await connA.receive(); // drain the responder's terms + proceed (msg 2)
  await connA.send({ decision: "proceed" }); // msg 3
  const result = await responder;
  expect(result.partnerHostKey).toBeUndefined();
  expect(result.partnerHostKeyMalformed).toBe(true);
});

test("a null partner hostKey is treated as absent, not malformed", async () => {
  // A conforming party omits the field when it observed no host key; an explicit
  // `null` is JSON's "no value" form, so it is classified as a genuine absence
  // (the benign no-host-key path) rather than a malformed advertisement -- the
  // malformed flag stays false so no spurious diagnostic fires.
  const [connA, connB] = makeConnections();
  const responder = exchangeTerms(connB, "responder", termsB, 200);
  await connA.send({
    linkageTerms: termsA,
    recordCount: 100,
    receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
    effectiveKeyCount: 1,
    protocolVersion: PROTOCOL_VERSION,
    hostKey: null,
  });
  await connA.receive(); // drain the responder's terms + proceed (msg 2)
  await connA.send({ decision: "proceed" }); // msg 3
  const result = await responder;
  expect(result.partnerHostKey).toBeUndefined();
  expect(result.partnerHostKeyMalformed).toBe(false);
});

test("initiator flags a present-but-malformed partner hostKey without aborting", async () => {
  // The mirror of the responder case: a malformed advertisement on the
  // responder's message 2 is detected by the initiator. Drive the responder by
  // hand so the bad value can be injected on its frame.
  const [connA, connB] = makeConnections();
  const initiator = exchangeTerms(connA, "initiator", termsA, 100);
  await connB.receive(); // msg 1: initiator's terms
  await connB.send({
    linkageTerms: termsB,
    decision: "proceed",
    recordCount: 200,
    receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
    effectiveKeyCount: 1,
    protocolVersion: PROTOCOL_VERSION,
    hostKey: { fingerprint: "x".repeat(200), keyType: "ssh-ed25519" },
  });
  await connB.receive(); // msg 3: initiator's proceed
  const result = await initiator;
  expect(result.partnerHostKey).toBeUndefined();
  expect(result.partnerHostKeyMalformed).toBe(true);
});

// --- Protocol-version reconcile ----------------------------------------------

test("both parties advertise the protocol version on their terms messages", async () => {
  // The forward-looking clean check: both terms messages hold this build's
  // PROTOCOL_VERSION so a future wire-format boundary fails cleanly the moment
  // the two versions differ. Message 3 (the bare final decision) does not hold
  // it -- each party already read the other's version off message 1 / message 2.
  const [connA, connB] = makeConnections();
  const { conn: recordingA, sent: initiatorSent } = recordingConnection(connA);
  const { conn: recordingB, sent: responderSent } = recordingConnection(connB);
  const [a, b] = await Promise.all([
    exchangeTerms(recordingA, "initiator", termsA, 100),
    exchangeTerms(recordingB, "responder", termsB, 200),
  ]);
  // Same-version parties are unaffected: the exchange completes.
  expect(a.partnerTerms.identity).toBe("Party B");
  expect(b.partnerTerms.identity).toBe("Party A");
  expect(initiatorSent[0]).toMatchObject({ protocolVersion: PROTOCOL_VERSION });
  expect(responderSent[0]).toMatchObject({ protocolVersion: PROTOCOL_VERSION });
  expect("protocolVersion" in initiatorSent[1]).toBe(false);
});

// The key material a completed key exchange leaves both sides, so the rotation
// an authenticated run passes completes.
const HANDSHAKE_KEYS = {
  sessionKey: randomBytes(32),
  keyAgreementOutput: randomBytes(32),
  initiatorValue: randomBytes(32),
  expires: undefined,
};

// An authenticated run's terms exchange, whose rotation inputs name the
// protocol version the key exchange negotiated.
function exchangeAtVersion(
  conn: MessageConnection,
  role: "initiator" | "responder",
  negotiated: number,
) {
  return exchangeTerms(
    conn,
    role,
    role === "initiator" ? termsA : termsB,
    100,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      inputs: { ...HANDSHAKE_KEYS, negotiatedProtocolVersion: negotiated },
      store: () => {},
    },
  );
}

test("each terms message states the version the key exchange negotiated", async () => {
  const negotiated = PROTOCOL_VERSION + 4;
  const [connA, connB] = makeConnections();
  const { conn: recordingA, sent: initiatorSent } = recordingConnection(connA);
  const { conn: recordingB, sent: responderSent } = recordingConnection(connB);
  await Promise.all([
    exchangeAtVersion(recordingA, "initiator", negotiated),
    exchangeAtVersion(recordingB, "responder", negotiated),
  ]);
  expect(initiatorSent[0]).toMatchObject({ protocolVersion: negotiated });
  expect(responderSent[0]).toMatchObject({ protocolVersion: negotiated });
});

test("a terms message stating a version other than the negotiated one is refused", async () => {
  const [connA, connB] = makeConnections();
  const results = await Promise.allSettled([
    exchangeAtVersion(connA, "initiator", PROTOCOL_VERSION),
    exchangeAtVersion(connB, "responder", PROTOCOL_VERSION + 1),
  ]);
  for (const result of results) {
    expect(result.status).toBe("rejected");
    expect((result as PromiseRejectedResult).reason).toBeInstanceOf(
      ProtocolRefusalError,
    );
    expect(((result as PromiseRejectedResult).reason as Error).message).toBe(
      PROTOCOL_VERSION_MISMATCH_MESSAGE,
    );
  }
});

// --- Payload-intent advertisement (payload-disclosure refusal) ---------------

test("both parties advertise disclosesPayload on their terms messages, read back the partner's", async () => {
  // The payload-disclosure refusal reads the partner's advertised payload
  // intent, so both terms messages (message 1 for the initiator, message 2 for
  // the responder) hold disclosesPayload when the caller supplies it, and each
  // party reads the other's back. Message 3 -- the bare final decision -- does
  // not hold it.
  const [connA, connB] = makeConnections();
  const { conn: recordingA, sent: initiatorSent } = recordingConnection(connA);
  const { conn: recordingB, sent: responderSent } = recordingConnection(connB);
  const [a, b] = await Promise.all([
    exchangeTerms(
      recordingA,
      "initiator",
      termsA,
      100,
      undefined,
      undefined,
      true,
    ),
    exchangeTerms(
      recordingB,
      "responder",
      termsB,
      200,
      undefined,
      undefined,
      false,
    ),
  ]);
  expect(a.partnerDisclosesPayload).toBe(false);
  expect(b.partnerDisclosesPayload).toBe(true);
  expect(initiatorSent[0]).toMatchObject({ disclosesPayload: true });
  expect(responderSent[0]).toMatchObject({ disclosesPayload: false });
  expect("disclosesPayload" in initiatorSent[1]).toBe(false);
});

test("an omitted disclosesPayload reads back as undefined", async () => {
  // A caller that does not exercise the payload-disclosure refusal passes
  // nothing, so the field is omitted from the wire and the partner reads
  // `undefined` -- which the refusal treats as "discloses payload".
  const [connA, connB] = makeConnections();
  const [a, b] = await Promise.all([
    exchangeTerms(connA, "initiator", termsA, 100),
    exchangeTerms(connB, "responder", termsB, 200),
  ]);
  expect(a.partnerDisclosesPayload).toBeUndefined();
  expect(b.partnerDisclosesPayload).toBeUndefined();
});

test("a run with no key exchange states the version its rendezvous selected", async () => {
  const [connA, connB] = makeConnections();
  const recordedA = recordingConnection(connA);
  const recordedB = recordingConnection(connB);
  const selected = PROTOCOL_VERSION + 1;
  const run = (
    conn: MessageConnection,
    role: "initiator" | "responder",
    terms: LinkageTerms,
  ) =>
    exchangeTerms(
      conn,
      role,
      terms,
      100,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      MAX_PSI_DECODE_ELEMENTS,
      undefined,
      selected,
    );
  await Promise.all([
    run(recordedA.conn, "initiator", termsA),
    run(recordedB.conn, "responder", termsB),
  ]);
  expect(recordedA.sent[0].protocolVersion).toBe(selected);
  expect(recordedB.sent[0].protocolVersion).toBe(selected);
});

test("responder fails fast when message 1 advertises a different protocol version", async () => {
  // Fail-closed reconcile: a partner on a different PROTOCOL_VERSION is an
  // incompatible build, so the responder aborts with the actionable "run the
  // same version" diagnosis before it ever weighs the (here identical) terms --
  // turning a later cryptic frame-parse failure into one obvious line. Drive the
  // initiator by hand to inject a foreign version on message 1.
  const [connA, connB] = makeConnections();
  const responder = exchangeTerms(connB, "responder", termsB, 200);
  await connA.send({
    linkageTerms: termsA,
    recordCount: 100,
    receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
    protocolVersion: PROTOCOL_VERSION + 1,
  });
  // The responder relays the mismatch as its abort reason (message 2) so the
  // initiator learns the real cause too; drain it and confirm.
  const abort = await connA.receive();
  expect(abort).toMatchObject({
    decision: "abort",
    abortReasons: [PROTOCOL_VERSION_MISMATCH_MESSAGE],
  });
  await expect(responder).rejects.toThrow(PROTOCOL_VERSION_MISMATCH_MESSAGE);
  await expect(responder).rejects.toBeInstanceOf(ProtocolRefusalError);
});

test("initiator fails fast when message 2 advertises a different protocol version", async () => {
  // The mirror of the responder case: a foreign version on the responder's
  // message 2 is caught by the initiator, which aborts (message 3, decision-only)
  // with the same diagnosis. Drive the responder by hand to inject it.
  const [connA, connB] = makeConnections();
  const initiator = exchangeTerms(connA, "initiator", termsA, 100);
  await connB.receive(); // msg 1: initiator's terms
  await connB.send({
    linkageTerms: termsB,
    decision: "proceed",
    recordCount: 200,
    receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
    protocolVersion: PROTOCOL_VERSION + 1,
  });
  const abort = await connB.receive(); // msg 3: initiator's abort
  expect(abort).toMatchObject({
    decision: "abort",
    abortReasons: [PROTOCOL_VERSION_MISMATCH_MESSAGE],
  });
  await expect(initiator).rejects.toThrow(PROTOCOL_VERSION_MISMATCH_MESSAGE);
  await expect(initiator).rejects.toBeInstanceOf(ProtocolRefusalError);
});

test("responder fails fast when message 1 advertises no protocol version", async () => {
  // No deployed build predates the field, so a partner advertising none is a
  // non-conforming peer and draws the same refusal a foreign value does --
  // relayed as the abort reason so it fails with the named cause too. Drive the
  // initiator by hand to omit it.
  const [connA, connB] = makeConnections();
  const responder = exchangeTerms(connB, "responder", termsB, 200);
  await connA.send({ linkageTerms: termsA, recordCount: 100 }); // no version
  const abort = await connA.receive();
  expect(abort).toMatchObject({
    decision: "abort",
    abortReasons: [PROTOCOL_VERSION_MISMATCH_MESSAGE],
  });
  await expect(responder).rejects.toThrow(PROTOCOL_VERSION_MISMATCH_MESSAGE);
});

test("initiator fails fast when message 2 advertises no protocol version", async () => {
  // The mirror, so the refusal is symmetric across the two message paths: a
  // proceed frame holding no version is refused by the initiator, which still
  // SENDS its abort (message 3) rather than stranding the responder on its
  // receive timeout. Drive the responder by hand to omit the version.
  const [connA, connB] = makeConnections();
  const initiator = exchangeTerms(connA, "initiator", termsA, 100);
  await connB.receive(); // msg 1: initiator's terms
  await connB.send({
    linkageTerms: termsB,
    decision: "proceed",
    recordCount: 200,
    receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
    effectiveKeyCount: 1,
  }); // no version
  const abort = await connB.receive(); // msg 3: initiator's abort
  expect(abort).toMatchObject({
    decision: "abort",
    abortReasons: [PROTOCOL_VERSION_MISMATCH_MESSAGE],
  });
  // The decision-only frame closes an exchange already reconciled from both
  // sides, and no reconcile reads it, so it advertises nothing.
  expect("protocolVersion" in (abort as Record<string, unknown>)).toBe(false);
  await expect(initiator).rejects.toThrow(PROTOCOL_VERSION_MISMATCH_MESSAGE);
});

test("the responder's abort frame holds the protocol version", async () => {
  // The abort frame in the responder's message-2 slot advertises the version like
  // its proceed frame does. Without it the initiator -- which reconciles that
  // frame's version before it reads the decision -- would meet a same-version
  // partner's abort as a version skew and bury the reason the partner stated.
  // Driven through an incompatible-terms abort, the ordinary way that frame is
  // produced.
  const [connA, connB] = makeConnections();
  const { conn: recordingB, sent: responderSent } = recordingConnection(connB);
  const [a, b] = await Promise.allSettled([
    exchangeTerms(connA, "initiator", termsA, 100),
    exchangeTerms(
      recordingB,
      "responder",
      { ...termsB, algorithm: "psi-c" },
      200,
    ),
  ]);
  expect(responderSent[0]).toMatchObject({
    decision: "abort",
    protocolVersion: PROTOCOL_VERSION,
  });
  if (a.status !== "rejected" || b.status !== "rejected") throw new Error();
  // The initiator hears the terms cause the responder stated, not a version
  // skew. Read off the rendered chain rather than `.message`: a partner-stated
  // reason is a labelled cause link, never text inside the message.
  const initiatorRendered = sanitizeErrorForDisplay(a.reason);
  expect(initiatorRendered).toContain(
    "You chose to reveal the matched identifiers, and your partner chose count only.",
  );
  expect(initiatorRendered).not.toContain(PROTOCOL_VERSION_MISMATCH_MESSAGE);
});

test("responder fails fast when message 1 advertises a malformed protocol version", async () => {
  // A PRESENT-but-garbled version value (wrong type, non-integer) is not the same
  // as an absent one: it is read as `unknown` and reconciled to a mismatch, so the
  // operator still gets the actionable version diagnosis rather than a generic
  // "failed to parse" that buries the real cause (or a silent legacy pass-through).
  // Each of these is schema-invalid as a version yet must still fail closed.
  for (const bad of ["1", 1.5, null, true] as const) {
    const [connA, connB] = makeConnections();
    const responder = exchangeTerms(connB, "responder", termsB, 200);
    await connA.send({
      linkageTerms: termsA,
      recordCount: 100,
      receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
      protocolVersion: bad,
    });
    const abort = await connA.receive();
    expect(abort).toMatchObject({
      decision: "abort",
      abortReasons: [PROTOCOL_VERSION_MISMATCH_MESSAGE],
    });
    await expect(responder).rejects.toThrow(PROTOCOL_VERSION_MISMATCH_MESSAGE);
  }
});

test("initiator fails fast (and sends an abort) on a malformed message-2 version", async () => {
  // The mirror of the responder case AND a no-hang guard: a garbled version on
  // message 2 must reconcile to a mismatch and the initiator must still SEND
  // an abort (message 3) so the responder fails with the named cause
  // rather than stranding on its receive timeout. Drive the responder by hand.
  const [connA, connB] = makeConnections();
  const initiator = exchangeTerms(connA, "initiator", termsA, 100);
  await connB.receive(); // msg 1: initiator's terms
  await connB.send({
    linkageTerms: termsB,
    decision: "proceed",
    recordCount: 200,
    receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
    protocolVersion: "2", // present but garbled
  });
  const abort = await connB.receive(); // msg 3: initiator's abort -- must arrive
  expect(abort).toMatchObject({
    decision: "abort",
    abortReasons: [PROTOCOL_VERSION_MISMATCH_MESSAGE],
  });
  await expect(initiator).rejects.toThrow(PROTOCOL_VERSION_MISMATCH_MESSAGE);
});

test("a malformed sibling field does not bury the version skew (responder path)", async () => {
  const [connA, connB] = makeConnections();
  const responder = exchangeTerms(connB, "responder", termsB, 200);
  await connA.send({
    linkageTerms: termsA,
    recordCount: 100,
    receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
    protocolVersion: PROTOCOL_VERSION + 1,
    save: "yes", // non-boolean: throws the strict envelope parse
  });
  const abort = await connA.receive();
  expect(abort).toMatchObject({
    decision: "abort",
    abortReasons: [PROTOCOL_VERSION_MISMATCH_MESSAGE],
  });
  await expect(responder).rejects.toThrow(PROTOCOL_VERSION_MISMATCH_MESSAGE);
});

test("a malformed sibling field does not bury the version skew, and still aborts (initiator path)", async () => {
  // The initiator mirror AND a no-hang guard: on message 2 the version is probed and
  // reconciled BEFORE the strict parse, so a malformed sibling field co-occurring
  // with a version skew still yields the named diagnosis, and the initiator
  // still SENDS an abort (message 3) rather than throwing a bare parse
  // error that would strand the responder on its receive timeout. Drive the
  // responder by hand to inject the frame.
  const [connA, connB] = makeConnections();
  const initiator = exchangeTerms(connA, "initiator", termsA, 100);
  await connB.receive(); // msg 1: initiator's terms
  await connB.send({
    linkageTerms: termsB,
    decision: "proceed",
    recordCount: 200,
    receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
    protocolVersion: PROTOCOL_VERSION + 1,
    save: "yes", // non-boolean: throws the strict envelope parse
  });
  const abort = await connB.receive(); // msg 3: initiator's abort -- must arrive
  expect(abort).toMatchObject({
    decision: "abort",
    abortReasons: [PROTOCOL_VERSION_MISMATCH_MESSAGE],
  });
  await expect(initiator).rejects.toThrow(PROTOCOL_VERSION_MISMATCH_MESSAGE);
});

test("a same-version malformed sibling field still fails as a parse error, not a silent proceed", async () => {
  // The other half of the probe's contract: reading the version early must NOT let
  // a malformed frame through. With a MATCHING version, the reconcile is a no-op, so
  // the strict parse must still run and reject a non-boolean `save` -- the probe
  // defers to the full parse rather than reconstructing agreement from its partial
  // view. Guards against a future short-circuit that trusted the probe. Responder
  // path: the abort names the parse failure, never the (matching) version.
  const [connA, connB] = makeConnections();
  const responder = exchangeTerms(connB, "responder", termsB, 200);
  await connA.send({
    linkageTerms: termsA,
    recordCount: 100,
    receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
    protocolVersion: PROTOCOL_VERSION, // MATCHES -- reconcile is a no-op
    save: "yes", // non-boolean: the strict parse must still reject this
  });
  const abort = await connA.receive();
  expect(abort).toMatchObject({ decision: "abort" });
  expect((abort as { abortReasons?: string[] }).abortReasons?.[0]).toMatch(
    /failed to parse/,
  );
  expect((abort as { abortReasons?: string[] }).abortReasons?.[0]).not.toBe(
    PROTOCOL_VERSION_MISMATCH_MESSAGE,
  );
  await expect(responder).rejects.toThrow(/failed to parse/);
});

test("initiator: a same-version malformed message 2 still rejects as a protocol error", async () => {
  // The initiator mirror: a MATCHING version means the reconcile no-ops and the
  // strict parse (parseOrProtocolError) must still reject a non-boolean `save` as a
  // clean protocol ConnectionError -- not the version message, and not a silent
  // proceed. Drive the responder by hand to inject the frame.
  const [connA, connB] = makeConnections();
  const initiator = exchangeTerms(connA, "initiator", termsA, 100);
  await connB.receive(); // msg 1: initiator's terms
  await connB.send({
    linkageTerms: termsB,
    decision: "proceed",
    recordCount: 200,
    receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
    protocolVersion: PROTOCOL_VERSION, // MATCHES -- reconcile is a no-op
    save: "yes", // non-boolean: the strict parse must still reject this
  });
  const err = await initiator.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ConnectionError);
  expect((err as ConnectionError).kind).toBe("protocol");
  expect((err as Error).message).not.toBe(PROTOCOL_VERSION_MISMATCH_MESSAGE);
});

test("a non-object terms frame degrades cleanly (probe returns no version, reconcile refuses)", async () => {
  // The probe's `.catch` branch, exercised on a wire-reachable input: a bare
  // non-object frame (a hostile or corrupt peer). The probe returns `undefined`
  // rather than throwing, which the reconcile refuses as no readable version -- a
  // clean abort with the named diagnosis, never an uncaught exception or a hang.
  // Encodes the probe's "no readable version, no throw" contract as a check.
  const [connA, connB] = makeConnections();
  const responder = exchangeTerms(connB, "responder", termsB, 200);
  await connA.send("not an object");
  const abort = await connA.receive();
  expect(abort).toMatchObject({
    decision: "abort",
    abortReasons: [PROTOCOL_VERSION_MISMATCH_MESSAGE],
  });
  await expect(responder).rejects.toThrow(PROTOCOL_VERSION_MISMATCH_MESSAGE);
});

test("a throwing protocolVersion getter degrades to no readable version", () => {
  // The hardened edge of the probe's "no readable version" contract, fed to it
  // directly because a real transport's deserialized wire data can never take
  // this shape: a frame whose `protocolVersion` read THROWS (a throwing getter)
  // must degrade to `undefined`, the same outcome as a garbled, absent, or
  // non-object version, rather than escaping the schema's `.catch`. Removing
  // the hardening makes this check fail loudly, not silently drift.
  const frame = {
    linkageTerms: termsA,
    recordCount: 100,
    receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
    get protocolVersion(): unknown {
      throw new Error("boom");
    },
  };
  expect(probeProtocolVersion(frame)).toBeUndefined();
});

test("initiator fails fast (and sends an abort) on message 2 versions it cannot read or reconcile", async () => {
  // The initiator-side mirror of message 1's refusal symmetry: a non-object
  // frame, a throwing `protocolVersion` getter, and an explicit null are all
  // refused on message 2 by the same reconcile and fixed reason. The initiator
  // still SENDS its abort (message 3) rather than stranding the responder. The
  // throwing getter survives only because the in-process pipe passes frames by
  // reference; a real transport never produces that shape.
  const refusedVersionFrames: Array<[string, unknown]> = [
    ["non-object frame", "not an object"],
    [
      "explicit null version",
      {
        linkageTerms: termsB,
        decision: "proceed",
        recordCount: 200,
        receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
        effectiveKeyCount: 1,
        protocolVersion: null,
      },
    ],
    [
      "throwing version getter",
      {
        linkageTerms: termsB,
        decision: "proceed",
        recordCount: 200,
        receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
        effectiveKeyCount: 1,
        get protocolVersion(): unknown {
          throw new Error("boom");
        },
      },
    ],
  ];
  for (const [shape, frame] of refusedVersionFrames) {
    const [connA, connB] = makeConnections();
    const initiator = exchangeTerms(connA, "initiator", termsA, 100);
    await connB.receive(); // msg 1: initiator's terms
    await connB.send(frame);
    const abort = await connB.receive(); // msg 3: initiator's abort -- must arrive
    expect(abort, shape).toMatchObject({
      decision: "abort",
      abortReasons: [PROTOCOL_VERSION_MISMATCH_MESSAGE],
    });
    await expect(initiator, shape).rejects.toThrow(
      PROTOCOL_VERSION_MISMATCH_MESSAGE,
    );
  }
});

test("a version mismatch is diagnosed ahead of a simultaneous terms mismatch", async () => {
  // When the partner differs on BOTH the protocol version AND the linkage terms,
  // the version skew is the root cause, so its diagnosis wins: the abort names the
  // version, not the terms. Pins the "reconcile before validateCompatibility"
  // ordering the branch comments assert (a check, not just prose). The injected
  // terms still parse (psi-c is a valid algorithm), so the responder would reach
  // the algorithm-incompatibility abort if the version check did not run first.
  const [connA, connB] = makeConnections();
  const responder = exchangeTerms(connB, "responder", termsB, 200);
  await connA.send({
    linkageTerms: { ...termsA, algorithm: "psi-c" },
    recordCount: 100,
    receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
    protocolVersion: PROTOCOL_VERSION + 1,
  });
  const abort = await connA.receive();
  expect(abort).toMatchObject({
    decision: "abort",
    abortReasons: [PROTOCOL_VERSION_MISMATCH_MESSAGE],
  });
  await expect(responder).rejects.toThrow(PROTOCOL_VERSION_MISMATCH_MESSAGE);
});

test("initiator: a version skew on an abort frame wins over the peer's abort reason", async () => {
  // Precedence pin: checkProtocolVersion runs before the abort-decision
  // check, so a message 2 that both aborts AND holds a SKEWED version is
  // diagnosed as the skew, not the peer's stated reason. A conforming abort
  // holds this build's own version, so the reconcile no-ops and the peer's
  // reason shows instead -- a skewed version here is reachable only from a
  // non-conforming or malicious peer.
  const [connA, connB] = makeConnections();
  const initiator = exchangeTerms(connA, "initiator", termsA, 100);
  await connB.receive(); // msg 1: initiator's terms
  await connB.send({
    linkageTerms: termsB,
    decision: "abort",
    abortReasons: ["responder rejected for its own stated reason"],
    protocolVersion: PROTOCOL_VERSION + 1, // non-conforming: an abort holding a version
  });
  // The initiator diagnoses the skew first and best-effort sends its own abort
  // (msg 3) holding the version message -- not a relay of the peer's reason -- so the
  // hand-driven responder is not stranded on its receive timeout. Drain and confirm.
  const abort = await connB.receive();
  expect(abort).toMatchObject({
    decision: "abort",
    abortReasons: [PROTOCOL_VERSION_MISMATCH_MESSAGE],
  });
  const err = await initiator.catch((e: unknown) => e);
  expect((err as Error).message).toBe(PROTOCOL_VERSION_MISMATCH_MESSAGE);
  expect((err as Error).message).not.toContain("responder rejected");
});

// --- Role determination ------------------------------------------------------

test("only initiator expects output -> initiator is receiver", () => {
  const outA = { expectsOutput: true, shareWithPartner: false };
  const outB = { expectsOutput: false, shareWithPartner: true };
  const { a, b } = resolveBothRoles(outA, outB, 100, 200);
  expect(a).toBe("receiver");
  expect(b).toBe("sender");
});

test("only responder expects output -> responder is receiver", () => {
  const outA = { expectsOutput: false, shareWithPartner: true };
  const outB = { expectsOutput: true, shareWithPartner: false };
  const { a, b } = resolveBothRoles(outA, outB, 100, 200);
  expect(a).toBe("sender");
  expect(b).toBe("receiver");
});

test("both expect output, initiator has fewer records -> initiator is receiver", () => {
  const out = { expectsOutput: true, shareWithPartner: true };
  const { a, b } = resolveBothRoles(out, out, 50, 200);
  expect(a).toBe("receiver");
  expect(b).toBe("sender");
});

test("both expect output, responder has fewer records -> responder is receiver", () => {
  const out = { expectsOutput: true, shareWithPartner: true };
  const { a, b } = resolveBothRoles(out, out, 200, 50);
  expect(a).toBe("sender");
  expect(b).toBe("receiver");
});

test("both expect output, equal record counts -> initiator is receiver", () => {
  const out = { expectsOutput: true, shareWithPartner: true };
  const { a, b } = resolveBothRoles(out, out, 100, 100);
  expect(a).toBe("receiver");
  expect(b).toBe("sender");
});

test("record counts ride the terms messages, not a separate frame", async () => {
  const [connA, connB] = makeConnections();
  const { conn: recordingA, sent: initiatorSent } = recordingConnection(connA);
  const { conn: recordingB, sent: responderSent } = recordingConnection(connB);
  const [a, b] = await Promise.all([
    exchangeTerms(recordingA, "initiator", termsA, 100),
    exchangeTerms(recordingB, "responder", termsB, 200),
  ]);

  expect(a.partnerRecordCount).toBe(200);
  expect(b.partnerRecordCount).toBe(100);

  expect(initiatorSent[0]).toMatchObject({
    linkageTerms: termsA,
    recordCount: 100,
    receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
  });
  expect(responderSent[0]).toMatchObject({
    linkageTerms: termsB,
    decision: "proceed",
    recordCount: 200,
    receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
  });

  for (const frame of [...initiatorSent, ...responderSent]) {
    if ("recordCount" in frame) expect("linkageTerms" in frame).toBe(true);
  }
});

// --- No width rides the envelope ---------------------------------------------
// The per-key candidate widths every derived single-pass bound reads are a
// function of the AGREED terms, which both parties hold once this exchange
// returns, so neither declares a width to the other and neither reads one.

test("neither terms message holds a width field", async () => {
  const [connA, connB] = makeConnections();
  const { conn: recordingA, sent: initiatorSent } = recordingConnection(connA);
  const { conn: recordingB, sent: responderSent } = recordingConnection(connB);
  await Promise.all([
    exchangeTerms(recordingA, "initiator", termsA, 100),
    exchangeTerms(recordingB, "responder", termsB, 200),
  ]);

  for (const frame of [...initiatorSent, ...responderSent])
    expect(frame).not.toHaveProperty("effectiveKeyCount");
  for (const fields of Object.values(TERMS_ENVELOPE_FIELDS))
    expect(fields).not.toContain("effectiveKeyCount");
});

test("a terms frame still holding the retired width field is ignored", async () => {
  // The envelope schemas are non-strict, so a peer that still declares a width
  // has it stripped at the parse and the exchange proceeds on the widths both
  // parties derive. By design, not incidental: the field held nothing
  // the agreed terms do not, so there is nothing for a refusal to protect.
  const [connA, connB] = makeConnections();
  const responder = exchangeTerms(connB, "responder", termsB, 200);
  await connA.send({
    linkageTerms: termsA,
    recordCount: 100,
    receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
    effectiveKeyCount: 20,
    protocolVersion: PROTOCOL_VERSION,
  });
  const msg2 = (await connA.receive()) as Record<string, unknown>;
  expect(msg2).toMatchObject({ decision: "proceed" });
  await connA.send({ decision: "proceed" });

  const result = await responder;
  expect(result.partnerRecordCount).toBe(100);
  expect(result.warnings).toEqual([]);
});

test("a partner's terms still holding a rule-set citation are read without it", async () => {
  // The terms schema drops a key it does not read, so a peer that still sends
  // the retired citation is held to its fields and keys alone, which agree.
  const [connA, connB] = makeConnections();
  const responder = exchangeTerms(connB, "responder", termsB, 200);
  await connA.send({
    linkageTerms: {
      ...termsA,
      linkageRuleSet: {
        fieldSet: { name: "baseline-pii", version: "1.0.0" },
        keySet: { name: "example-keys", version: "1.0.0" },
      },
    },
    recordCount: 100,
    receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
    protocolVersion: PROTOCOL_VERSION,
  });
  const msg2 = (await connA.receive()) as Record<string, unknown>;
  expect(msg2).toMatchObject({ decision: "proceed" });
  await connA.send({ decision: "proceed" });

  const result = await responder;
  expect(result.partnerTerms).not.toHaveProperty("linkageRuleSet");
  expect(result.warnings).toEqual([]);
});

// --- Missing record count ----------------------------------------------------

test("initiator aborts when a proceed frame omits the record count", async () => {
  // recordCount is optional on the message-2 schema because that frame doubles as
  // the responder's abort frame, so a proceed that omits it is not a schema
  // rejection: the initiator enforces presence explicitly (the count feeds role
  // resolution and the single-pass element bounds) and aborts rather than
  // proceeding without it. Drive the responder by hand to inject a countless
  // proceed frame.
  const [connA, connB] = makeConnections();
  const initiator = exchangeTerms(connA, "initiator", termsA, 100);
  await connB.receive(); // msg 1: initiator's terms
  await connB.send({
    linkageTerms: termsB,
    decision: "proceed",
    protocolVersion: PROTOCOL_VERSION,
  }); // no recordCount
  // The initiator sends an abort (msg 3) and then throws; drain the abort so
  // connB does not dangle, and confirm it holds the reason.
  const abort = await connB.receive();
  expect(abort).toMatchObject({
    decision: "abort",
    abortReasons: ["partner omitted record count"],
  });
  await expect(initiator).rejects.toThrow(
    "partner omitted record count on terms exchange",
  );
  await expect(initiator).rejects.toBeInstanceOf(ProtocolRefusalError);
});

test("responder rejects a message 1 that omits the record count", async () => {
  // recordCount is required on message 1 (the initiator's opening terms are never
  // an abort), so an omitted count is a schema rejection: the responder relays it
  // as a failed-to-parse abort rather than proceeding without a count.
  const [connA, connB] = makeConnections();
  const responder = exchangeTerms(connB, "responder", termsB, 200);
  await connA.send({
    linkageTerms: termsA,
    effectiveKeyCount: 1,
    protocolVersion: PROTOCOL_VERSION,
  }); // msg 1 without recordCount
  // The responder aborts (msg 2) with a parse-failure reason; drain it.
  const abort = await connA.receive();
  expect(abort).toMatchObject({ decision: "abort" });
  await expect(responder).rejects.toThrow(
    "linkage terms are incompatible: partner linkage terms failed to parse",
  );
  await expect(responder).rejects.toBeInstanceOf(ProtocolRefusalError);
});

// --- Receive ceiling ---------------------------------------------------------

test("each party's receive ceiling rides its terms message and reads back as the partner's", async () => {
  const [connA, connB] = makeConnections();
  const { conn: recordingA, sent: initiatorSent } = recordingConnection(connA);
  const { conn: recordingB, sent: responderSent } = recordingConnection(connB);
  const [a, b] = await Promise.all([
    exchangeTerms(
      recordingA,
      "initiator",
      termsA,
      100,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      8_388_608,
    ),
    exchangeTerms(recordingB, "responder", termsB, 200),
  ]);

  expect(initiatorSent[0]).toMatchObject({ receiveCeiling: 8_388_608 });
  expect(responderSent[0]).toMatchObject({
    decision: "proceed",
    receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
  });
  expect(a.partnerReceiveCeiling).toBe(MAX_PSI_DECODE_ELEMENTS);
  expect(b.partnerReceiveCeiling).toBe(8_388_608);
});

const CEILINGS_OUT_OF_BOUNDS: Array<unknown> = [
  0,
  -1,
  MAX_PSI_DECODE_ELEMENTS + 1,
  1.5,
  "16777216",
  null,
];

test.each(CEILINGS_OUT_OF_BOUNDS)(
  "the responder refuses a message 1 stating a receive ceiling of %s",
  async (receiveCeiling) => {
    const [connA, connB] = makeConnections();
    const responder = exchangeTerms(connB, "responder", termsB, 200);
    await connA.send({
      linkageTerms: termsA,
      recordCount: 100,
      receiveCeiling,
      protocolVersion: PROTOCOL_VERSION,
    });
    const abort = await connA.receive();
    expect(abort).toMatchObject({ decision: "abort" });
    expect((abort as { abortReasons?: string[] }).abortReasons?.[0]).toMatch(
      /failed to parse: .*receiveCeiling/,
    );
    await expect(responder).rejects.toBeInstanceOf(ProtocolRefusalError);
  },
);

test.each(CEILINGS_OUT_OF_BOUNDS)(
  "the initiator refuses a message 2 stating a receive ceiling of %s",
  async (receiveCeiling) => {
    const [connA, connB] = makeConnections();
    const initiator = exchangeTerms(connA, "initiator", termsA, 100);
    await connB.receive();
    await connB.send({
      linkageTerms: termsB,
      decision: "proceed",
      recordCount: 200,
      receiveCeiling,
      protocolVersion: PROTOCOL_VERSION,
    });
    const err = await initiator.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConnectionError);
    expect((err as ConnectionError).kind).toBe("protocol");
  },
);

test("a receive ceiling at either end of its bounds is admitted", async () => {
  for (const ceiling of [1, MAX_PSI_DECODE_ELEMENTS]) {
    const [connA, connB] = makeConnections();
    const [a, b] = await Promise.all([
      exchangeTerms(
        connA,
        "initiator",
        termsA,
        100,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        ceiling,
      ),
      exchangeTerms(
        connB,
        "responder",
        termsB,
        200,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        ceiling,
      ),
    ]);
    expect(a.partnerReceiveCeiling).toBe(ceiling);
    expect(b.partnerReceiveCeiling).toBe(ceiling);
  }
});

test("initiator aborts when a proceed frame omits the receive ceiling", async () => {
  // Optional on the message-2 schema for the reason recordCount is: that frame
  // doubles as the responder's abort frame.
  const [connA, connB] = makeConnections();
  const initiator = exchangeTerms(connA, "initiator", termsA, 100);
  await connB.receive();
  await connB.send({
    linkageTerms: termsB,
    decision: "proceed",
    recordCount: 200,
    protocolVersion: PROTOCOL_VERSION,
  });
  const abort = await connB.receive();
  expect(abort).toMatchObject({
    decision: "abort",
    abortReasons: ["partner omitted receive ceiling"],
  });
  await expect(initiator).rejects.toThrow(
    "partner omitted receive ceiling on terms exchange",
  );
  await expect(initiator).rejects.toBeInstanceOf(ProtocolRefusalError);
});

test("responder rejects a message 1 that omits the receive ceiling", async () => {
  const [connA, connB] = makeConnections();
  const responder = exchangeTerms(connB, "responder", termsB, 200);
  await connA.send({
    linkageTerms: termsA,
    recordCount: 100,
    protocolVersion: PROTOCOL_VERSION,
  });
  const abort = await connA.receive();
  expect(abort).toMatchObject({ decision: "abort" });
  await expect(responder).rejects.toThrow(
    "linkage terms are incompatible: partner linkage terms failed to parse",
  );
});

// --- Incompatible terms ------------------------------------------------------

test("an incompatibility rejects both parties with a message identifying the cause", async () => {
  const results = await runExchange(termsA, { ...termsB, algorithm: "psi-c" });
  expect(results[0].status).toBe("rejected");
  expect(results[1].status).toBe("rejected");
  const messages = results
    .filter((r) => r.status === "rejected")
    .map((r) => (r as PromiseRejectedResult).reason.message as string);
  expect(
    messages.some(
      (m) => m.includes("your partner chose") || m.includes("abort"),
    ),
  ).toBe(true);
  // One party refuses the terms and the other reads its abort: both are
  // refusals the CLI exits EX_PROTOCOL on.
  for (const result of results)
    expect((result as PromiseRejectedResult).reason).toBeInstanceOf(
      ProtocolRefusalError,
    );
});

test("responder renders partner bytes in a linkage-terms parse error escaped once", async () => {
  // End-to-end guard on the display boundary: a partner whose terms fail to
  // parse with a bidi override, an ANSI escape and a literal backslash in the
  // issue PATH reaches the operator with those bytes neutralized, and with the
  // backslash count of ONE escape of what the partner sent. Asserted on the
  // rendered chain rather than on `.message`, which holds the partner's bytes
  // raw for the renderer to escape.
  // The dangerous bytes lead the key, with padding past the length bound behind
  // them, so what neutralizes them is the escape and not the display cap.
  const evilBytes = "\x1b[31m\u202e\\";
  const evilKey = evilBytes + "x".repeat(MAX_NAME_LENGTH);
  const [connA, connB] = makeConnections();
  const responder = exchangeTerms(connB, "responder", termsB, 200);
  await connA.send({
    recordCount: 100,
    receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
    effectiveKeyCount: 1,
    protocolVersion: PROTOCOL_VERSION,
    linkageTerms: {
      ...termsA,
      linkageKeys: [
        {
          name: "SSN",
          elements: [
            {
              field: "ssn",
              transform: [{ function: "trim", params: { [evilKey]: 1 } }],
            },
          ],
        },
      ],
    },
  });
  const reason = await responder.then(
    () => {
      throw new Error("expected the responder to reject");
    },
    (e: unknown) => e as Error,
  );
  const rendered = sanitizeErrorForDisplay(reason);
  expect(rendered).toContain("failed to parse");
  expect(rendered).toContain(`params.${sanitizeForDisplay(evilBytes)}`);
  expect(rendered).not.toContain("\u202e");
  expect(rendered).not.toContain("\x1b");
});

test("initiator: a pathological-count abortReasons fails cleanly, not with a RangeError", async () => {
  // The partner's decision frame (termsWithDecisionMessage, message 2) holds an
  // optional abortReasons list. A pathological count there made Zod throw
  // `Invalid string length` building its error from one issue per entry; the
  // boundedArray gate turns it into one clean count issue, so receiveParsed
  // raises a ConnectionError("protocol") with a non-RangeError cause.
  const [connA, connB] = makeConnections();
  const initiator = exchangeTerms(connA, "initiator", termsA, 100);
  await connB.receive(); // consume the initiator's terms (message 1)
  // An abort frame holds no recordCount (like save, role metadata is not spread
  // onto an abort) but does hold the protocol version, as a conforming
  // responder's does; the initiator throws on the abort before it would read a
  // count.
  await connB.send({
    linkageTerms: termsB,
    decision: "abort",
    protocolVersion: PROTOCOL_VERSION,
    abortReasons: Array.from({ length: 4_000_000 }, () => 123),
  });
  const err = await initiator.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ConnectionError);
  expect((err as ConnectionError).kind).toBe("protocol");
  expect((err as ConnectionError).cause).not.toBeInstanceOf(RangeError);
});

// --- Abort-send failure on the responder -------------------------------------

test("exchangeTerms responder: rejects (does not hang) when abort send fails on incompatible terms", async () => {
  const [connA, connB] = makeConnections();
  // Wrap connB so its send always rejects (simulating a transport-layer
  // failure on the responder side) while receive still delivers msg1 from the
  // initiator. The responder reads the terms, detects the incompatible
  // algorithm, and attempts to send the abort, which fails.
  const failingB: MessageConnection = {
    send: () => Promise.reject(new Error("simulated transport failure")),
    receive: (timeoutMs?: number) => connB.receive(timeoutMs),
    close: () => connB.close(),
  };

  const responder = exchangeTerms(
    failingB,
    "responder",
    { ...termsB, algorithm: "psi-c" },
    200,
  );
  // Inject msg1 (the initiator's terms) directly. Running the initiator's
  // exchangeTerms is not possible here because the responder's reply (the
  // failed abort send) never reaches connA, and the initiator would hang. The
  // recordCount keeps msg1 well-formed so the responder reaches the algorithm
  // incompatibility (not a parse error) before its abort send fails.
  await connA.send({
    linkageTerms: termsA,
    recordCount: 100,
    receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
    effectiveKeyCount: 1,
    protocolVersion: PROTOCOL_VERSION,
  });
  await expect(responder).rejects.toThrow(
    "Your partner's linkage terms and yours differ",
  );
});

// --- Partner fragments composed around first-party copy -----------------------
// Abort reasons and compatibility errors are partner-written text standing
// beside this exchange's own copy. The display sink redacts each rendered
// link forward from a dangling BEGIN to the end of that link, so an
// unredacted marker planted in one fragment deletes everything composed
// behind it -- the next reason, or the sentence naming the mismatch. Each is
// redacted where it is composed, which bounds that rule to the fragment.

// The first-party text opening the reason at a 1-based position: the position
// the elimination leads every label with
// (packages/untrusted-text/src/partnerOriginText.ts), then the label
// protocolSetup passes it.
const reasonLabel = (position: number): string =>
  `${position}. reason your partner gave: `;
// The rendered opening of the first abort reason on a link: the renderer's
// cause-link separator, then that label.
const REASON_LINK = `\ncaused by: ${reasonLabel(1)}`;
// The opening of the next reason packed on that same link: the line break the
// elimination places between two reasons, then the label the second reason has.
const PACKED_REASON = `\n${reasonLabel(2)}`;
const BEGIN_MARKER = "-----BEGIN OPENSSH PRIVATE KEY-----";
const END_MARKER = "-----END OPENSSH PRIVATE KEY-----";
const REDACTION = "[redacted private key]";

/** The initiator's abort slot: the partner's message 2 carries the reasons. */
async function initiatorAbortRender(reasons: string[]): Promise<string> {
  const [connA, connB] = makeConnections();
  const initiator = exchangeTerms(connA, "initiator", termsA, 100);
  await connB.receive();
  await connB.send({
    linkageTerms: termsB,
    decision: "abort",
    protocolVersion: PROTOCOL_VERSION,
    abortReasons: reasons,
  });
  return sanitizeErrorForDisplay(await initiator.catch((err: unknown) => err));
}

/** The responder's abort slot: the partner's message 3 carries the reasons. */
async function responderAbortRender(reasons: string[]): Promise<string> {
  const [connA, connB] = makeConnections();
  const responder = exchangeTerms(connB, "responder", termsB, 200);
  await connA.send({
    linkageTerms: termsA,
    recordCount: 100,
    receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
    protocolVersion: PROTOCOL_VERSION,
  });
  await connA.receive();
  await connA.send({ decision: "abort", abortReasons: reasons });
  return sanitizeErrorForDisplay(await responder.catch((err: unknown) => err));
}

const abortRenders = [initiatorAbortRender, responderAbortRender];

test("a marker in an abort reason leaves the reason behind it", async () => {
  for (const render of abortRenders) {
    const rendered = await render([BEGIN_MARKER, "the second reason"]);
    expect(rendered).toContain(
      "Your partner stopped the exchange at the linkage terms",
    );
    expect(rendered).toContain(REDACTION);
    expect(rendered).toContain("the second reason");
  }
});

test("a lone END marker in an abort reason deletes nothing", async () => {
  for (const render of abortRenders)
    expect(await render([END_MARKER, "the second reason"])).toBe(
      `Your partner stopped the exchange at the linkage terms${REASON_LINK}${END_MARKER}` +
        `${PACKED_REASON}the second reason`,
    );
});

test("a field one party declares and the other does not is named on both sides", async () => {
  // Each side of a zero-setup run infers its terms from its own header, so a
  // file without an SSN column yields terms without the ssn field. The
  // responder refuses on the difference, and each party states it from its own
  // side.
  const dobOnly: LinkageTerms = {
    ...termsB,
    linkageFields: [{ name: "dob", type: "date_of_birth" }],
    linkageKeys: [{ name: "DOB", elements: [{ field: "dob" }] }],
  };
  const withSsn: LinkageTerms = {
    ...termsA,
    linkageFields: [...dobOnly.linkageFields, ...sharedFields],
    linkageKeys: [...dobOnly.linkageKeys, ...sharedKeys],
  };
  const [a, b] = await runExchange(withSsn, dobOnly);
  const rendered = (settled: PromiseSettledResult<unknown>): string =>
    sanitizeErrorForDisplay((settled as PromiseRejectedResult).reason);

  expect(rendered(b)).toBe(
    "Your partner's linkage terms and yours differ. " +
      'Linkage fields do not match: only your partner declares "ssn". ' +
      'Linkage keys do not match: only your partner declares "SSN".',
  );
  expect(rendered(a)).toBe(
    "Your partner stopped the exchange because the linkage terms differ. " +
      'Linkage fields do not match: only you declare "ssn". ' +
      'Linkage keys do not match: only you declare "SSN".',
  );
  expect(rendered(a)).not.toContain("\\x0a");
});

test("a plain abort reason displays as its own text", async () => {
  for (const render of abortRenders)
    expect(await render(["the operator declined the terms"])).toBe(
      `Your partner stopped the exchange at the linkage terms${REASON_LINK}` +
        `the operator declined the terms`,
    );
});

/**
 * Both parties' renders of a payload-column mismatch: the responder weighs the
 * terms and throws the incompatibility, and the initiator words the same
 * difference from its own copy of both documents.
 */
async function columnMismatchRenders(
  name: string,
): Promise<{ initiator: string; responder: string }> {
  const [a, b] = await runExchange(termsA, {
    ...termsB,
    payload: { receive: [{ name }] },
  });
  const rendered = (settled: PromiseSettledResult<unknown>): string =>
    sanitizeErrorForDisplay((settled as PromiseRejectedResult).reason);
  return { initiator: rendered(a), responder: rendered(b) };
}

test("a marker in a partner column name leaves the diagnostic it names", async () => {
  const { initiator, responder } = await columnMismatchRenders(BEGIN_MARKER);
  expect(responder).toBe(
    "Your partner's linkage terms and yours differ. You expect the column " +
      `"${REDACTION}", and your partner does not send it.`,
  );
  expect(initiator).toBe(
    "Your partner stopped the exchange because the linkage terms differ. " +
      `You do not send the column "${REDACTION}", and your partner expects it.`,
  );
});

test("a plain partner column name displays as its own text", async () => {
  const { initiator, responder } = await columnMismatchRenders("email");
  expect(responder).toBe(
    `Your partner's linkage terms and yours differ. You expect the column "email", and your partner does not send it.`,
  );
  expect(initiator).toBe(
    "Your partner stopped the exchange because the linkage terms differ. " +
      'You do not send the column "email", and your partner expects it.',
  );
});

// --- Each party words a terms refusal from its own side -----------------------

const PARTNER_REFUSED =
  "Your partner stopped the exchange because the linkage terms differ. ";
const REFUSED = "Your partner's linkage terms and yours differ. ";
const NOT_NAMED =
  " These differ too, though your partner's refusal did not name them. ";

/** Each party's rendered failure: the initiator's first. */
function bothRenders(settled: PromiseSettledResult<unknown>[]): string[] {
  return settled.map((outcome) => {
    if (outcome.status !== "rejected") throw new Error("expected a refusal");
    return sanitizeErrorForDisplay(outcome.reason);
  });
}

const agreement = {
  reference: "MOU-001",
  purpose: "Care coordination",
  expirationDate: "2099-01-01",
};

// One case per kind of term the responder refuses on, with the sentence each
// party reads: the initiator, which the responder's abort reached, and the
// responder, which refused.
const RESPONDER_REFUSALS: ReadonlyArray<{
  kind: string;
  responderTerms: LinkageTerms;
  initiator: string;
  responder: string;
}> = [
  {
    kind: "algorithm",
    responderTerms: { ...termsB, algorithm: "psi-c" },
    initiator:
      "You chose to reveal the matched identifiers, and your partner chose count only.",
    responder:
      "You chose count only, and your partner chose to reveal the matched identifiers.",
  },
  {
    kind: "linkage strategy",
    responderTerms: { ...termsB, linkageStrategy: "single-pass" },
    initiator:
      "You chose one key at a time, and your partner chose all keys at once.",
    responder:
      "You chose all keys at once, and your partner chose one key at a time.",
  },
  {
    kind: "output",
    responderTerms: {
      ...termsB,
      output: { expectsOutput: false, shareWithPartner: true },
    },
    initiator:
      "You give your partner the results, and your partner does not expect them.",
    responder:
      "You do not expect the results, and your partner gives them to you.",
  },
  {
    kind: "linkage fields",
    responderTerms: {
      ...termsB,
      linkageFields: [{ name: "ssn", type: "ssn4" }],
    },
    initiator:
      'Linkage fields do not match: you and your partner declare "ssn" differently.',
    responder:
      'Linkage fields do not match: you and your partner declare "ssn" differently.',
  },
  {
    kind: "linkage keys",
    responderTerms: {
      ...termsB,
      linkageKeys: [{ name: "SSN-only", elements: [{ field: "ssn" }] }],
    },
    initiator:
      'Linkage keys do not match: only you declare "SSN"; only your partner declares "SSN-only".',
    responder:
      'Linkage keys do not match: only you declare "SSN-only"; only your partner declares "SSN".',
  },
  {
    kind: "legal agreement",
    responderTerms: { ...termsB, legalAgreement: agreement },
    initiator: "Your partner has a legal agreement but you do not.",
    responder: "You have a legal agreement but your partner does not.",
  },
  {
    kind: "payload columns",
    responderTerms: { ...termsB, payload: { receive: [{ name: "email" }] } },
    initiator:
      'You do not send the column "email", and your partner expects it.',
    responder:
      'You expect the column "email", and your partner does not send it.',
  },
];

test.each(RESPONDER_REFUSALS)(
  "a $kind refusal is worded from each party's own side",
  async ({ kind, responderTerms, initiator, responder }) => {
    const [connA, connB] = makeConnections();
    const { conn: recordingB, sent } = recordingConnection(connB);
    const [initiatorRender, responderRender] = bothRenders(
      await Promise.allSettled([
        exchangeTerms(connA, "initiator", termsA, 100),
        exchangeTerms(recordingB, "responder", responderTerms, 200),
      ]),
    );
    expect(initiatorRender).toBe(PARTNER_REFUSED + initiator);
    expect(responderRender).toBe(REFUSED + responder);
    // The abort names the term, not the responder's wording of it.
    expect(sent[0]).toMatchObject({
      decision: "abort",
      abortReasons: [`the linkage terms differ in ${kind}`],
    });
  },
);

test("a refusal by the initiator is worded from each party's own side", async () => {
  // The initiator refuses on the columns it receives, after the responder has
  // proceeded, so its abort reaches the responder at message 3.
  const [initiatorRender, responderRender] = bothRenders(
    await runExchange(
      { ...termsA, payload: { receive: [{ name: "email" }] } },
      termsB,
    ),
  );
  expect(initiatorRender).toBe(
    REFUSED +
      'You expect the column "email", and your partner does not send it.',
  );
  expect(responderRender).toBe(
    PARTNER_REFUSED +
      'You do not send the column "email", and your partner expects it.',
  );
});

test("each party's terms refusal states which party refused", async () => {
  // The responder refuses on the algorithm and the initiator reads its abort;
  // then the initiator refuses on the columns it receives and the responder
  // reads its abort at message 3.
  const reasons = (settled: PromiseSettledResult<unknown>[]): unknown[] =>
    settled.map((outcome) =>
      outcome.status === "rejected" ? outcome.reason : undefined,
    );
  const [byResponderAtInitiator, byResponder] = reasons(
    await runExchange(termsA, { ...termsB, algorithm: "psi-c" }),
  );
  expect(termsDifferenceRefusedBy(byResponder)).toBe("this-party");
  expect(termsDifferenceRefusedBy(byResponderAtInitiator)).toBe("partner");
  const [byInitiator, byInitiatorAtResponder] = reasons(
    await runExchange(
      { ...termsA, payload: { receive: [{ name: "email" }] } },
      termsB,
    ),
  );
  expect(termsDifferenceRefusedBy(byInitiator)).toBe("this-party");
  expect(termsDifferenceRefusedBy(byInitiatorAtResponder)).toBe("partner");
  expect(
    [
      byResponder,
      byResponderAtInitiator,
      byInitiator,
      byInitiatorAtResponder,
      new Error("wrapped", { cause: byInitiatorAtResponder }),
    ].map(partnerStoppedAtTerms),
  ).toEqual([false, true, false, true, true]);
  // Read through a wrap, as a transport wraps it.
  expect(
    termsDifferenceRefusedBy(new Error("wrapped", { cause: byInitiator })),
  ).toBe("this-party");
});

test("each party's terms refusal says what differs, naming its own keys alone", async () => {
  const reasons = (settled: PromiseSettledResult<unknown>[]): unknown[] =>
    settled.map((outcome) =>
      outcome.status === "rejected" ? outcome.reason : undefined,
    );
  const withZip: LinkageTerms = {
    ...termsB,
    linkageFields: [...sharedFields, { name: "zip_code", type: "zip_code" }],
    linkageKeys: [
      {
        name: "SSN + ZIP5",
        elements: [{ field: "ssn" }, { field: "zip_code" }],
      },
      ...sharedKeys,
    ],
  };
  const [atInitiator, atResponder] = reasons(
    await runExchange(termsA, withZip),
  );
  expect(termsDifferenceRefusedBy(atResponder)).toBe("this-party");
  expect(termsDifferenceFacts(atResponder)).toEqual({
    kinds: ["linkage-fields", "linkage-keys"],
    localKeys: ["SSN + ZIP5"],
    fields: {
      onlyLocal: ["zip_code"],
      onlyPartner: [],
      explainFieldsAndKeys: true,
    },
  });
  expect(termsDifferenceRefusedBy(atInitiator)).toBe("partner");
  expect(termsDifferenceFacts(atInitiator)).toEqual({
    kinds: ["linkage-fields", "linkage-keys"],
    localKeys: [],
    fields: {
      onlyLocal: [],
      onlyPartner: ["zip_code"],
      explainFieldsAndKeys: true,
    },
  });

  for (const strategyRefusal of reasons(
    await runExchange(termsA, { ...termsB, linkageStrategy: "single-pass" }),
  ))
    expect(termsDifferenceFacts(strategyRefusal)).toEqual({
      kinds: ["linkage-strategy"],
      localKeys: [],
      fields: { onlyLocal: [], onlyPartner: [], explainFieldsAndKeys: true },
    });
});

test("a refusal over more than a field one party has says that the field does not explain it", async () => {
  const settled = await runExchange(termsA, {
    ...termsB,
    linkageFields: [...sharedFields, { name: "zip_code", type: "zip_code" }],
    linkageKeys: [
      { name: "renamed", elements: [{ field: "ssn" }] },
      { name: "ZIP", elements: [{ field: "zip_code" }] },
    ],
  });
  for (const outcome of settled)
    expect(
      termsDifferenceFacts((outcome as PromiseRejectedResult).reason)?.fields
        .explainFieldsAndKeys,
    ).toBe(false);
});

test("an abort naming no differing term is not a terms difference refusal", async () => {
  const [connA, connB] = makeConnections();
  const initiator = exchangeTerms(connA, "initiator", termsA, 100);
  await connB.receive();
  await connB.send({
    linkageTerms: termsB,
    decision: "abort",
    protocolVersion: PROTOCOL_VERSION,
    abortReasons: ["the operator declined the terms"],
  });
  const refusal = await initiator.catch((err: unknown) => err);
  expect(refusal).toBeInstanceOf(ProtocolRefusalError);
  expect(termsDifferenceRefusedBy(refusal)).toBeUndefined();
});

test("a terms frame missing a required field is the partner's protocol refusal", async () => {
  const [connA, connB] = makeConnections();
  const initiator = exchangeTerms(connA, "initiator", termsA, 100);
  await connB.receive();
  await connB.send({
    linkageTerms: termsB,
    decision: "proceed",
    protocolVersion: PROTOCOL_VERSION,
  });
  await connB.receive();
  const refusal = await initiator.catch((err: unknown) => err);
  expect(refusal).toBeInstanceOf(PartnerProtocolRefusalError);
  expect(isPartnerProtocolRefusal(refusal)).toBe(true);
  expect(
    isPartnerProtocolRefusal(
      new ConnectionError("send failed", "transport", { cause: refusal }),
    ),
  ).toBe(true);
  expect(olderVersionOf(refusal)).toBeUndefined();
});

test("a protocol version mismatch names the party running the older version where it can", async () => {
  for (const [advertised, older] of [
    [PROTOCOL_VERSION + 1, "this-party"],
    [PROTOCOL_VERSION - 1, "partner"],
    ["2", "unknown"],
    [undefined, "unknown"],
  ] as const) {
    const [connA, connB] = makeConnections();
    const responder = exchangeTerms(connB, "responder", termsB, 200);
    await connA.send({
      linkageTerms: termsA,
      recordCount: 100,
      receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
      protocolVersion: advertised,
    });
    await connA.receive();
    const refusal = await responder.catch((err: unknown) => err);
    expect(isPartnerProtocolRefusal(refusal)).toBe(true);
    expect(olderVersionOf(refusal), String(advertised)).toBe(older);
  }
});

test("neither the partner's abort nor a terms refusal is the partner's protocol refusal", async () => {
  const [byPartner, byThisParty] = (
    await runExchange(termsA, { ...termsB, algorithm: "psi-c" })
  ).map((outcome) =>
    outcome.status === "rejected" ? outcome.reason : undefined,
  );
  expect(isPartnerProtocolRefusal(byPartner)).toBe(false);
  expect(isPartnerProtocolRefusal(byThisParty)).toBe(false);

  const [connA, connB] = makeConnections();
  const initiator = exchangeTerms(connA, "initiator", termsA, 100);
  await connB.receive();
  await connB.send({
    linkageTerms: termsB,
    decision: "abort",
    protocolVersion: PROTOCOL_VERSION,
    abortReasons: ["the operator declined the terms"],
  });
  const abort = await initiator.catch((err: unknown) => err);
  expect(abort).toBeInstanceOf(ProtocolRefusalError);
  expect(isPartnerProtocolRefusal(abort)).toBe(false);

  const responderSide = makeConnections();
  const responder = exchangeTerms(responderSide[1], "responder", termsB, 200);
  await responderSide[0].send({
    linkageTerms: termsA,
    recordCount: 100,
    receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
    protocolVersion: PROTOCOL_VERSION,
  });
  await responderSide[0].receive();
  await responderSide[0].send({ decision: "abort" });
  expect(
    isPartnerProtocolRefusal(await responder.catch((err: unknown) => err)),
  ).toBe(false);

  expect(isPartnerProtocolRefusal(new Error("data channel closed"))).toBe(
    false,
  );
});

/** The initiator's error for a responder abort giving `abortReasons`. */
async function initiatorErrorForAbort(
  abortReasons: string[],
  partnerTerms: unknown = termsB,
  ownTerms: LinkageTerms = termsA,
  expectedPartnerDeduplicate?: boolean,
): Promise<unknown> {
  const [connA, connB] = makeConnections();
  const initiator = exchangeTerms(
    connA,
    "initiator",
    ownTerms,
    100,
    undefined,
    undefined,
    undefined,
    undefined,
    { expectedPartnerDeduplicate },
  );
  await connB.receive();
  await connB.send({
    linkageTerms: partnerTerms,
    decision: "abort",
    protocolVersion: PROTOCOL_VERSION,
    abortReasons,
  });
  return initiator.catch((err: unknown) => err);
}

test("a partner that did not take this party's terms refuses over the terms that differ, not over a change", async () => {
  const refusal = await initiatorErrorForAbort(
    ["the operator declined the terms", TERMS_CHANGE_NOT_ACCEPTED_REASON],
    { ...termsB, linkageStrategy: "single-pass" },
  );
  expect(refusal).toBeInstanceOf(ProtocolRefusalError);
  expect(termsDifferenceRefusedBy(refusal)).toBe("partner");
  expect(sanitizeErrorForDisplay(refusal)).toBe(
    "Your partner stopped the exchange because the linkage terms differ. " +
      "You chose one key at a time, and your partner chose all keys at once.\n" +
      "caused by: 1. reason your partner gave: the operator declined the terms",
  );
  expect(partnerRefusedTermsDelta(refusal)).toEqual({
    received: undefined,
    sent: undefined,
    partnerDeduplicate: undefined,
    otherTerms: [
      "you chose one key at a time, and your partner chose all keys at once",
    ],
  });
});

test("a partner that did not take terms this party's comparison finds alike refuses over deduplicate", async () => {
  const refusal = await initiatorErrorForAbort([
    TERMS_CHANGE_NOT_ACCEPTED_REASON,
  ]);
  const difference =
    "your partner expects your deduplicate to be true, and it is false";
  expect(sanitizeErrorForDisplay(refusal)).toBe(
    `${PARTNER_REFUSED}Y${difference.slice(1)}.`,
  );
  expect(partnerRefusedTermsDelta(refusal)).toMatchObject({
    otherTerms: [difference],
  });
});

test("a partner that did not take terms and whose own cannot be read names none", async () => {
  const refusal = await initiatorErrorForAbort(
    [TERMS_CHANGE_NOT_ACCEPTED_REASON],
    { unreadable: true },
  );
  expect(termsDifferenceRefusedBy(refusal)).toBe("partner");
  expect(sanitizeErrorForDisplay(refusal)).toBe(
    "Your partner stopped the exchange because the linkage terms differ",
  );
  expect(partnerRefusedTermsDelta(refusal)).toBeUndefined();
});

test("an abort over no term records no difference in the terms", async () => {
  const refusal = await initiatorErrorForAbort(["the operator declined"]);
  expect(termsDifferenceRefusedBy(refusal)).toBeUndefined();
  expect(partnerRefusedTermsDelta(refusal)).toBeUndefined();
});

test("a partner that did not take terms leaving out a column it asks for is refused over the column", async () => {
  const refusal = await initiatorErrorForAbort(
    ["the operator declined the terms", TERMS_CHANGE_NOT_ACCEPTED_REASON],
    { ...termsB, payload: { receive: [{ name: "email" }] } },
  );
  expect(refusal).toBeInstanceOf(ProtocolRefusalError);
  expect(termsDifferenceRefusedBy(refusal)).toBe("partner");
  expect(termsRefusalUnsentColumns(refusal)).toEqual({
    columns: ["email"],
    onlyDifference: true,
    sendsUnaskedColumns: false,
  });
  expect(partnerRefusedTermsDelta(refusal)).toEqual({
    received: undefined,
    sent: { added: [], removed: ["email"] },
    partnerDeduplicate: undefined,
    otherTerms: [],
  });
  const shown = sanitizeErrorForDisplay(refusal);
  expect(shown).toMatch(
    /^Your partner stopped the exchange because the linkage terms differ\. You do not send the column "email", and your partner expects it\./,
  );
  expect(shown).toContain("the operator declined the terms");
  expect(shown).not.toContain(TERMS_CHANGE_NOT_ACCEPTED_REASON);
});

test("a refusal over an unsent column and another term names both", async () => {
  const refusal = await initiatorErrorForAbort(
    [TERMS_CHANGE_NOT_ACCEPTED_REASON],
    {
      ...termsB,
      payload: { receive: [{ name: "email" }] },
      legalAgreement: {
        reference: "DUA-1",
        purpose: "research",
        expirationDate: "2099-01-01",
      },
    },
  );
  expect(termsRefusalUnsentColumns(refusal)).toEqual({
    columns: ["email"],
    onlyDifference: false,
    sendsUnaskedColumns: false,
  });
  expect((refusal as Error).message).toContain("legal agreement");
  expect((refusal as Error).message).toContain(
    'You do not send the column "email"',
  );
});

test("an unsent column is not the only difference where the received columns differ too", async () => {
  const refusal = await initiatorErrorForAbort(
    [termsDifferenceReason("payload")],
    { ...termsB, payload: { receive: [{ name: "email" }] } },
    { ...termsA, payload: { receive: [{ name: "notes" }] } },
  );
  expect(termsRefusalUnsentColumns(refusal)).toEqual({
    columns: ["email"],
    onlyDifference: false,
    sendsUnaskedColumns: false,
  });
  expect(sanitizeErrorForDisplay(refusal)).toBe(
    PARTNER_REFUSED +
      'You do not send the column "email", and your partner expects it.' +
      NOT_NAMED +
      'You expect the column "notes", and your partner does not send it.',
  );
});

test("a partner's refusal over a term lists the received columns and the other terms it did not name", async () => {
  const refusal = await initiatorErrorForAbort(
    [termsDifferenceReason("linkage-strategy")],
    {
      ...termsB,
      linkageStrategy: "single-pass",
      legalAgreement: agreement,
      payload: { send: [{ name: "a" }] },
    },
    { ...termsA, payload: { receive: [{ name: "notes" }] } },
  );
  const strategy =
    "you chose one key at a time, and your partner chose all keys at once";
  expect(sanitizeErrorForDisplay(refusal)).toBe(
    PARTNER_REFUSED +
      "You chose one key at a time, and your partner chose all keys at once." +
      NOT_NAMED +
      "Your partner has a legal agreement but you do not. " +
      'You expect the column "notes", and your partner does not send it; you do not expect the column "a", and your partner sends it.',
  );
  expect(partnerRefusedTermsDelta(refusal)).toMatchObject({
    otherTerms: [strategy, "your partner has a legal agreement but you do not"],
  });
});

test("an unsent column is not the only difference where the partner's deduplicate differs too", async () => {
  const refusal = await initiatorErrorForAbort(
    [termsDifferenceReason("payload")],
    { ...termsB, deduplicate: true, payload: { receive: [{ name: "email" }] } },
    termsA,
    false,
  );
  expect(termsRefusalUnsentColumns(refusal)).toEqual({
    columns: ["email"],
    onlyDifference: false,
    sendsUnaskedColumns: false,
  });
  expect(partnerRefusedTermsDelta(refusal)).toMatchObject({
    partnerDeduplicate: { expected: false, presented: true },
  });
  expect((refusal as Error).message).toContain(
    `${NOT_NAMED}You expect your partner's deduplicate to be false, and it is true.`,
  );
});

test("a refusal naming the payload columns records the unsent ones, and one over another term does not", async () => {
  const asking: LinkageTerms = {
    ...termsB,
    payload: { receive: [{ name: "email" }] },
  };
  expect(
    termsRefusalUnsentColumns(
      await initiatorErrorForAbort([termsDifferenceReason("payload")], asking),
    ),
  ).toEqual({
    columns: ["email"],
    onlyDifference: true,
    sendsUnaskedColumns: false,
  });
  expect(
    termsRefusalUnsentColumns(
      await initiatorErrorForAbort(
        [termsDifferenceReason("deduplicate")],
        asking,
      ),
    ),
  ).toBeUndefined();
});

test.each([
  ["a trailing space", `${TERMS_CHANGE_NOT_ACCEPTED_REASON} `],
  ["another case", TERMS_CHANGE_NOT_ACCEPTED_REASON.toUpperCase()],
  ["a prefix", `note: ${TERMS_CHANGE_NOT_ACCEPTED_REASON}`],
  ["a truncation", TERMS_CHANGE_NOT_ACCEPTED_REASON.slice(0, -1)],
])(
  "an abort reason differing from the not-accepted reason by %s is not a terms refusal",
  async (_, reason) => {
    const refusal = await initiatorErrorForAbort([reason]);
    expect(refusal).toBeInstanceOf(ProtocolRefusalError);
    expect(termsDifferenceRefusedBy(refusal)).toBeUndefined();
  },
);

test("a deduplicate refusal is worded from each party's own side", async () => {
  // Only the refusing party knows the value it holds its partner to; the
  // partner reads it as the other value from its own.
  const [connA, connB] = makeConnections();
  const [initiatorRender, responderRender] = bothRenders(
    await Promise.allSettled([
      exchangeTerms(connA, "initiator", termsA, 100),
      exchangeTerms(
        connB,
        "responder",
        termsB,
        200,
        undefined,
        undefined,
        undefined,
        undefined,
        { expectedPartnerDeduplicate: true },
      ),
    ]),
  );
  expect(initiatorRender).toBe(
    PARTNER_REFUSED +
      "Your partner expects your deduplicate to be true, and it is false.",
  );
  expect(responderRender).toBe(
    REFUSED +
      "You expect your partner's deduplicate to be true, and it is false.",
  );
});

test("a refusal naming a term is stated without values where the partner's terms do not parse", async () => {
  const [connA, connB] = makeConnections();
  const initiator = exchangeTerms(connA, "initiator", termsA, 100);
  await connB.receive();
  await connB.send({
    linkageTerms: { not: "terms" },
    decision: "abort",
    protocolVersion: PROTOCOL_VERSION,
    abortReasons: [
      "the linkage terms differ in algorithm",
      "the operator declined the terms",
    ],
  });
  expect(
    sanitizeErrorForDisplay(await initiator.catch((err: unknown) => err)),
  ).toBe(
    `${PARTNER_REFUSED}The linkage terms differ in algorithm.${REASON_LINK}the operator declined the terms`,
  );
});

test.each(["initiator", "responder"] as const)(
  "%s refuses partner terms over the node bound under a provider_options param",
  async (role) => {
    const [connOwn, connPartner] = makeConnections();
    const own = exchangeTerms(connOwn, role, termsB, 200);
    const partnerMessage = {
      recordCount: 100,
      receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
      effectiveKeyCount: 1,
      protocolVersion: PROTOCOL_VERSION,
      linkageTerms: {
        ...termsA,
        linkageKeys: [
          {
            name: "SSN",
            elements: [
              {
                field: "ssn",
                transform: [
                  {
                    function: "trim",
                    params: {
                      provider_options: Array.from(
                        { length: MAX_NODE_COUNT },
                        () => 0,
                      ),
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
    };
    if (role === "initiator") {
      await connPartner.receive();
      await connPartner.send({ ...partnerMessage, decision: "proceed" });
    } else {
      await connPartner.send(partnerMessage);
    }
    const refusal = await own.catch((err: unknown) => err);
    expect(refusal).toBeInstanceOf(ProtocolRefusalError);
    expect(sanitizeErrorForDisplay(refusal)).toContain(
      new NodeCountExceededError().message,
    );
    const abort = (await connPartner.receive()) as { abortReasons?: string[] };
    expect(abort).toMatchObject({ decision: "abort" });
    expect(abort.abortReasons?.[0]).toContain("failed to parse");
  },
);

test("responder refuses partner terms holding two keys that fold to one name", async () => {
  // Resolving the pair to one key would let the parties derive different
  // agreed-terms hashes, so the terms are refused and the abort names both.
  const [connA, connB] = makeConnections();
  const responder = exchangeTerms(connB, "responder", termsB, 200);
  await connA.send({
    recordCount: 100,
    receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
    effectiveKeyCount: 1,
    protocolVersion: PROTOCOL_VERSION,
    linkageTerms: {
      ...termsA,
      linkageKeys: [
        {
          name: "SSN",
          elements: [
            {
              field: "ssn",
              transform: [
                {
                  function: "substring",
                  params: { start: 1, max_len: 9, length: 9, maxLen: 9 },
                },
              ],
            },
          ],
        },
      ],
    },
  });
  const abort = (await connA.receive()) as { abortReasons?: string[] };
  expect(abort).toMatchObject({ decision: "abort" });
  expect(abort.abortReasons?.[0]).toContain("failed to parse");
  expect(abort.abortReasons?.[0]).toContain(
    'keys "max_len" and "maxLen" are read as the same key, "maxLen"',
  );
  await expect(responder).rejects.toThrow(/"max_len" and "maxLen"/);
});
