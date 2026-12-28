import { expect, test } from "vitest";

import PSI from "@openmined/psi.js";

import { PSIParticipant } from "../../src/psi/participant.ts";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import {
  InternalConsistencyError,
  markPsiLibraryFailure,
  PeerAbortError,
  ConnectionError,
} from "@alcove/errors/errors";
import {
  PSI_SET_TOO_LARGE_ABORT_REASON,
  sendAbort,
} from "@alcove/connection/partnerAbortFrame";
import { decodePsiBinaryFrame } from "../../src/internal/psi/psiBinaryFrame.ts";
import { PsiOperationStoppedError } from "../../src/psi/psiWorkerEngine.ts";
import { InProcessPsiEngine } from "../../src/psi/psiEngine.ts";
import { PSI_ELEMENT_BYTES } from "@alcove/connection/psiElementScan";
import { psiTestKey } from "../utils/fixedKeyPsiLibrary.ts";
import { maskedSet } from "../utils/packedPsiReference.ts";
import { UNBOUNDED_PSI_ELEMENTS } from "../utils/psiElementBounds.ts";
import { asOnePsiSetPart } from "../utils/psiSetPart.ts";

import type { MessageConnection } from "@alcove/connection/messageConnection";

// The PSI rounds are where a refusal taken past the terms exchange reaches the
// partner: that refusal is one-sided, so the refusing party sends its abort to
// a partner already parked on the next round's binary frame. These drive one
// frame at that boundary and read what the parked party ends with -- an abort
// classified as the peer termination it is, and every other arrival keeping
// the cause it failed with.

const psiLibrary = await PSI();

// One round, driven to the point where the joiner is parked on the server
// setup, with `frame` delivered in the setup's place.
async function endOfRoundAfter(frame: unknown): Promise<Error | undefined> {
  const [senderConn, joinerConn] = createMessagePipe();
  const joiner = new PSIParticipant(
    "joiner",
    psiLibrary,
    { role: "joiner", verbose: 0 },
    UNBOUNDED_PSI_ELEMENTS,
  );
  const round = joiner.identifyIntersection(joinerConn, ["Carol"]).then(
    () => undefined,
    (err: unknown) => err as Error,
  );
  await senderConn.send(asOnePsiSetPart(frame));
  const ended = await round;
  await senderConn.close();
  return ended;
}

// A setup of one real point twice, whole elements but not strictly ascending.
function repeatedPointSetup(): Uint8Array {
  const point = maskedSet(psiLibrary, psiTestKey(1), ["Carol"]);
  const setup = new Uint8Array(2 * PSI_ELEMENT_BYTES);
  setup.set(point);
  setup.set(point, PSI_ELEMENT_BYTES);
  return setup;
}

// The reason the invitation-term binding puts on its abort, verbatim: a test
// reading what the partner shows must be driven by the frame the refusal
// actually sends.
const REFUSAL_REASON =
  "partner presented a deduplicate its invitation did not declare";

test("a partner's abort ends the parked round as a peer termination", async () => {
  // The frame comes from sendAbort rather than a literal, so what the parked
  // party is driven with is what a refusal puts on the wire.
  const sent: Array<unknown> = [];
  const sink: MessageConnection = {
    send: async (data: unknown) => {
      sent.push(data);
    },
    receive: async () => ({}),
    close: async () => {},
  };
  await sendAbort(sink, [REFUSAL_REASON]);

  const ended = await endOfRoundAfter(sent[0]);

  expect(ended).toBeInstanceOf(PeerAbortError);
  // What the operator is told: the partner ended the exchange and holds the
  // reason, rather than a decode message naming nothing they can act on.
  expect(ended?.message).toMatch(/Your partner stopped the exchange/);
  expect(ended?.message).toMatch(/Contact them; if their run failed/);
  // The abort's reasons are partner-written text and are not read here, so
  // nothing the partner authored reaches this party's display.
  expect(ended?.message).not.toContain(REFUSAL_REASON);
  expect(ended?.cause).toBeUndefined();
  expect((ended as PeerAbortError).partnerReason).toBeUndefined();
});

test("a round's fixed abort reason is kept as this build's own constant, and only alone", async () => {
  const alone = await endOfRoundAfter({
    decision: "abort",
    abortReasons: [PSI_SET_TOO_LARGE_ABORT_REASON],
  });
  expect(alone).toBeInstanceOf(PeerAbortError);
  expect((alone as PeerAbortError).partnerReason).toBe(
    PSI_SET_TOO_LARGE_ABORT_REASON,
  );

  for (const abortReasons of [
    [PSI_SET_TOO_LARGE_ABORT_REASON, REFUSAL_REASON],
    [`${PSI_SET_TOO_LARGE_ABORT_REASON} `],
    [7],
    PSI_SET_TOO_LARGE_ABORT_REASON,
  ]) {
    const ended = await endOfRoundAfter({ decision: "abort", abortReasons });
    expect(ended).toBeInstanceOf(PeerAbortError);
    expect((ended as PeerAbortError).partnerReason).toBeUndefined();
  }
});

test("a non-binary frame that is no abort is not reported as a refusal", async () => {
  // The acknowledgement frame of a later round arriving early: a non-conforming
  // peer sending the wrong frame has refused nothing, so the boundary names the
  // frame it awaited instead.
  const ended = await endOfRoundAfter({ status: "completed" });

  expect(ended).not.toBeInstanceOf(PeerAbortError);
  expect(ended).toBeInstanceOf(ConnectionError);
  expect((ended as ConnectionError).kind).toBe("protocol");
  expect(ended?.message).toBe(
    "joiner protocol error: inbound PSI serverSetup is not a binary frame",
  );
});

test("a frame delivered as an ArrayBuffer is read as the bytes it holds", async () => {
  // What the browser WebRTC transport delivers for a sent Uint8Array. The
  // length check reads an ArrayBuffer as a zero-length frame, so a boundary
  // that passed one through would take every browser-run frame past the
  // amplification guard uncounted.
  const malformed = await endOfRoundAfter(
    new Uint8Array([9, 9, 9, 9, 9, 9, 9, 9]).buffer,
  );

  expect(malformed?.message).toBe(
    "joiner protocol error: malformed inbound PSI serverSetup frame",
  );

  // And an ArrayBuffer the length check accepts reaches the library, rather
  // than being classified as the wrong frame before any byte is read.
  const decoded = await endOfRoundAfter(repeatedPointSetup().buffer);

  expect(decoded).not.toBeInstanceOf(PeerAbortError);
  expect(decoded?.message).toBe(
    "joiner protocol error: PSI server setup is not in strictly ascending element order",
  );
});

test("a library failure is classified and keeps its cause", async () => {
  // A failure raised inside the PSI library names no condition of its own, so
  // the boundary names itself and holds what failed as the cause.
  const failure = markPsiLibraryFailure(
    new Error("Tried to read past the end of the data 5 > 4"),
  );
  const ended = await decodePsiBinaryFrame("joiner", "serverSetup", () =>
    Promise.reject(failure),
  ).then(
    () => undefined,
    (err: unknown) => err as Error,
  );

  expect(ended).toBeInstanceOf(ConnectionError);
  expect((ended as ConnectionError).kind).toBe("protocol");
  expect(ended?.message).toBe(
    "joiner protocol error: inbound PSI serverSetup failed to decode",
  );
  expect(ended?.cause).toBe(failure);
});

test("a failure the library did not raise is raised unchanged", async () => {
  for (const failure of [
    new Error("the engine's own diagnosis"),
    new PsiOperationStoppedError(),
    new InternalConsistencyError("a local invariant broke"),
  ]) {
    const ended = await decodePsiBinaryFrame("joiner", "serverSetup", () =>
      Promise.reject(failure),
    ).then(
      () => undefined,
      (err: unknown) => err as Error,
    );

    expect(ended).toBe(failure);
  }
});

test("a frame the library cannot read is reported as the frame failing to decode", async () => {
  // A request of one element that is not a point on the curve passes the
  // length check, and the engine refuses it.
  const ended = await revealingSender()
    .processClientRequest(new Uint8Array(PSI_ELEMENT_BYTES))
    .then(
      () => undefined,
      (err: unknown) => err as Error,
    );

  expect(ended).toBeInstanceOf(ConnectionError);
  expect((ended as ConnectionError).kind).toBe("protocol");
  expect(ended?.message).toBe(
    "sender protocol error: inbound PSI request failed to decode",
  );
  expect((ended?.cause as Error).message).toMatch(
    /is not a canonical compressed P-384 point/,
  );
});

test("a frame the engine diagnoses keeps its diagnosis as the top line", async () => {
  // A server setup of whole elements whose two elements are equal: the
  // engine states that condition, so re-labeling it "failed to decode" would
  // report the wrong fault to the operator.
  const ended = await endOfRoundAfter(repeatedPointSetup());

  expect(ended).not.toBeInstanceOf(PeerAbortError);
  expect(ended?.message).toBe(
    "joiner protocol error: PSI server setup is not in strictly ascending element order",
  );
});

// A sender parked on the request frame.
function revealingSender(): PSIParticipant {
  return new PSIParticipant(
    "sender",
    psiLibrary,
    { role: "starter", verbose: 0 },
    UNBOUNDED_PSI_ELEMENTS,
    new InProcessPsiEngine(
      psiLibrary,
      "starter",
      "sender",
      "identifier-revealing",
    ),
  );
}

test("a role precondition this party broke is not reported as a bad frame", async () => {
  // The engine holds no server, so the call never reaches a decode at all. A
  // local invariant break must not be presented to the operator as the
  // partner having sent something the round could not read.
  const joinerSide = new PSIParticipant(
    "joiner",
    psiLibrary,
    { role: "joiner", verbose: 0 },
    UNBOUNDED_PSI_ELEMENTS,
  );

  const ended = await joinerSide
    .processClientRequest(maskedSet(psiLibrary, psiTestKey(1), ["Carol"]))
    .then(
      () => undefined,
      (err: unknown) => err as Error,
    );

  expect(ended?.message).toBe(
    "joiner: processClientRequest requires the server role",
  );
  expect(ended).not.toBeInstanceOf(ConnectionError);
});

test("a frame the length check rejects is unchanged by the classification", async () => {
  // The amplification guard runs on the raw bytes above the library, so a
  // frame it rejects never reaches the decode and keeps the guard's own
  // diagnosis.
  const ended = await endOfRoundAfter(new Uint8Array([9, 9, 9, 9, 9, 9, 9, 9]));

  expect(ended).not.toBeInstanceOf(PeerAbortError);
  expect(ended?.message).toBe(
    "joiner protocol error: malformed inbound PSI serverSetup frame",
  );
});
