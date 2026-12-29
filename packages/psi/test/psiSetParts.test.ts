import { afterEach, expect, test, vi } from "vitest";

import PSI from "@openmined/psi.js";

import { MAX_PSI_DECODE_ELEMENTS } from "@alcove/connection/frameSize";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import { PSI_ELEMENT_BYTES } from "@alcove/connection/psiElementScan";

import {
  PartnerProtocolRefusalError,
  PeerAbortError,
  ProtocolRefusalError,
  RoundCapacityError,
  RoundSetLimitError,
} from "@alcove/errors/errors";
import {
  connectionLayer,
  PARTNER_SET_OVER_CAPACITY_ABORT_REASON,
  PSI_SET_TOO_LARGE_ABORT_REASON,
  sendAbort,
} from "@alcove/connection/partnerAbortFrame";
import { PSIParticipant } from "../src/participant.ts";
import {
  failureCauseOf,
  failureCauseSentence,
} from "@alcove/failure-causes/failureCause";
import { InProcessPsiEngine } from "../src/psiEngine.ts";
import {
  partnerSetOverCeilingMessage,
  PSI_SET_PART_HEADER_BYTES,
  psiSetByteBound,
  psiSetParts,
  receivePsiSet,
  sendPsiSet,
} from "../src/psiSetParts.ts";
import { UNBOUNDED_PSI_ELEMENTS } from "../src/testing/psiElementBounds.ts";

import type {
  PackedEngine,
  PackedKey,
  PackedMatch,
} from "@openmined/psi.js/packed";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { PsiElementBounds } from "../src/singlePassSizing.ts";

const psiLibrary = await PSI();

afterEach(() => {
  vi.restoreAllMocks();
});

function bytes(count: number): Uint8Array {
  return Uint8Array.from({ length: count }, (_unused, i) => (i * 7) % 256);
}

/** Receives on `b` after sending `frames` on `a`, one pipe per call. */
async function receiveAfter(
  frames: Array<unknown>,
  maxSetBytes = Number.MAX_SAFE_INTEGER,
): Promise<Uint8Array> {
  const [a, b] = createMessagePipe();
  for (const frame of frames) await a.send(frame);
  return receivePsiSet(b, "client", "serverSetup", maxSetBytes);
}

function partsOf(set: Uint8Array, payloadBytes: number): Array<Uint8Array> {
  return [...psiSetParts(set, payloadBytes)];
}

test("a set joins back from its parts in order, at every split", async () => {
  for (const [size, payloadBytes] of [
    [0, 10],
    [1, 10],
    [10, 10],
    [11, 10],
    [95, 10],
    [95, 1],
  ]) {
    const set = bytes(size);
    const parts = partsOf(set, payloadBytes);
    expect(parts).toHaveLength(Math.max(1, Math.ceil(size / payloadBytes)));
    for (const part of parts)
      expect(part.byteLength).toBeLessThanOrEqual(
        PSI_SET_PART_HEADER_BYTES + payloadBytes,
      );
    expect(await receiveAfter(parts)).toEqual(set);
  }
});

test("every part's header states its index, the part count, and the set's length", () => {
  const parts = partsOf(bytes(25), 10);
  parts.forEach((part, index) => {
    const header = new DataView(part.buffer, 0, PSI_SET_PART_HEADER_BYTES);
    expect(header.getUint32(0)).toBe(index);
    expect(header.getUint32(4)).toBe(3);
    expect(header.getBigUint64(8)).toBe(25n);
  });
});

test("a missing part is refused", async () => {
  const [first, , third] = partsOf(bytes(25), 10);
  await expect(receiveAfter([first, third])).rejects.toThrow(
    new PartnerProtocolRefusalError(
      "client protocol error: inbound PSI serverSetup is missing part 1",
    ),
  );
  await expect(receiveAfter([third])).rejects.toThrow(/is missing part 0/);
});

test("a repeated part is refused", async () => {
  const [first, second] = partsOf(bytes(25), 10);
  await expect(receiveAfter([first, second, second])).rejects.toThrow(
    new PartnerProtocolRefusalError(
      "client protocol error: inbound PSI serverSetup repeats part 1",
    ),
  );
  await expect(receiveAfter([first, first])).rejects.toThrow(/repeats part 0/);
});

test("a set declaring more bytes than the bound admits is refused at its first part", async () => {
  const parts = partsOf(bytes(25), 10);
  // Only the first part is queued: a receiver that read on would wait forever.
  await expect(receiveAfter(parts.slice(0, 1), 24)).rejects.toThrow(
    new PartnerProtocolRefusalError(
      "client protocol error: inbound PSI serverSetup declares 25 bytes, " +
        "over the 24 the agreed record counts admit",
    ),
  );
  expect(await receiveAfter(parts, 25)).toEqual(bytes(25));

  // A length no buffer could hold is refused by the bound, where allocating
  // it would have thrown a RangeError instead.
  const huge = partsOf(bytes(25), 10)[0];
  new DataView(huge.buffer).setBigUint64(8, 2n ** 62n);
  await expect(receiveAfter([huge], psiSetByteBound(10))).rejects.toThrow(
    new PartnerProtocolRefusalError(
      "client protocol error: inbound PSI serverSetup declares " +
        "4611686018427387904 bytes, over the 490 the agreed record counts admit",
    ),
  );
});

test("a set within the bound but over this party's capacity is refused at its first part as its capacity, and the partner told", async () => {
  const parts = partsOf(bytes(25), 10);
  const [a, b] = createMessagePipe();
  // Only the first part is queued: a receiver that read on would wait forever.
  await a.send(parts[0]);
  const refusal = await receivePsiSet(b, "client", "serverSetup", 25, {
    setBytes: 24,
    elements: 3,
  }).catch((err: unknown) => err);
  expect(refusal).toBeInstanceOf(RoundCapacityError);
  expect((refusal as Error).message).toBe(partnerSetOverCeilingMessage(3));
  expect(await a.receive()).toEqual({
    decision: "abort",
    abortReasons: [PARTNER_SET_OVER_CAPACITY_ABORT_REASON],
  });

  const [c, d] = createMessagePipe();
  for (const part of parts) await c.send(part);
  expect(
    await receivePsiSet(d, "client", "serverSetup", 25, {
      setBytes: 25,
      elements: 3,
    }),
  ).toEqual(bytes(25));
});

test("a joined set over the memory the caller has is refused at its first part, and the partner told", async () => {
  const parts = partsOf(bytes(25), 10);
  const refusal = new Error("too large to join");
  const roomFor = (room: number) => (setBytes: number) => {
    if (setBytes > room) throw refusal;
  };
  const [a, b] = createMessagePipe();
  // Only the first part is queued: a receiver that read on would wait forever.
  await a.send(parts[0]);
  await expect(
    receivePsiSet(b, "client", "response", 25, undefined, roomFor(24)),
  ).rejects.toBe(refusal);
  expect(await a.receive()).toEqual({
    decision: "abort",
    abortReasons: [PARTNER_SET_OVER_CAPACITY_ABORT_REASON],
  });

  const [c, d] = createMessagePipe();
  for (const part of parts) await c.send(part);
  expect(
    await receivePsiSet(d, "client", "response", 25, undefined, roomFor(25)),
  ).toEqual(bytes(25));
});

test("a set whose parts run past the length it was weighed at is refused at the part that does", async () => {
  // Each header states 12 bytes for the 20 the two parts hold.
  const parts = partsOf(bytes(20), 10);
  for (const part of parts) new DataView(part.buffer).setBigUint64(8, 12n);
  const checkJoinedSet = vi.fn();
  const [a, b] = createMessagePipe();
  for (const part of parts) await a.send(part);
  await expect(
    receivePsiSet(b, "client", "response", 25, undefined, checkJoinedSet),
  ).rejects.toThrow(
    new PartnerProtocolRefusalError(
      "client protocol error: inbound PSI response part 1 runs past the " +
        "set's declared length",
    ),
  );
  expect(checkJoinedSet.mock.calls).toEqual([[12, expect.any(Function)]]);
});

test("a joined set's check is awaited before the set is joined or refused, while its parts queue", async () => {
  const parts = partsOf(bytes(25), 10);
  const refusal = new Error("too large to join");
  for (const refuses of [false, true]) {
    const [a, b] = createMessagePipe();
    await a.send(parts[0]);
    let decide = (): void => {};
    const decided = new Promise<void>((resolve, reject) => {
      decide = () => (refuses ? reject(refusal) : resolve());
    });
    const checkJoinedSet = vi.fn(() => decided);
    const received = receivePsiSet(
      b,
      "client",
      "response",
      25,
      undefined,
      checkJoinedSet,
    ).catch((error: unknown) => error);
    await vi.waitFor(() => expect(checkJoinedSet).toHaveBeenCalledTimes(1));
    for (const part of parts.slice(1)) await a.send(part);
    expect(b.nextQueuedMessageBytes?.()).toBe(parts[1].byteLength);
    decide();
    expect(await received).toEqual(refuses ? refusal : bytes(25));
    if (refuses)
      expect(await a.receive()).toEqual({
        decision: "abort",
        abortReasons: [PARTNER_SET_OVER_CAPACITY_ABORT_REASON],
      });
  }
});

test.each(["the partner's close", "this side's close"])(
  "%s ends a joined set's check with the connection's error, and no abort is sent",
  async (closing) => {
    const [a, b] = createMessagePipe();
    await a.send(partsOf(bytes(25), 10)[0]);
    const send = vi.fn((data: unknown) => b.send(data));
    let waiting = false;
    const received = receivePsiSet(
      connectionLayer(b, { send }),
      "client",
      "response",
      25,
      undefined,
      async (_setBytes, connectionEnd) => {
        waiting = true;
        await vi.waitFor(() => expect(connectionEnd()).toBeDefined());
        throw connectionEnd()!;
      },
    ).catch((error: unknown) => error);
    await vi.waitFor(() => expect(waiting).toBe(true));
    await (closing === "this side's close" ? b : a).close();
    expect(await received).toBe(await b.terminated?.());
    expect(send).not.toHaveBeenCalled();
  },
);

test("a part whose send fails on a connection still open raises that failure without waiting", async () => {
  const [a] = createMessagePipe();
  const failure = new Error("the send failed");
  const sender = connectionLayer(a, {
    send: () => Promise.reject(failure),
  });
  await expect(sendPsiSet(sender, bytes(25))).rejects.toBe(failure);
});

test("a sender cut off mid-set with no abort received raises the send's failure", async () => {
  const [a, b] = createMessagePipe();
  await b.close();
  await expect(sendPsiSet(a, bytes(25))).rejects.toThrow(
    "peer closed the connection",
  );
});

test("a set in one part is not weighed, since nothing is joined", async () => {
  const checkJoinedSet = vi.fn();
  for (const size of [0, 10]) {
    const [a, b] = createMessagePipe();
    for (const part of partsOf(bytes(size), 10)) await a.send(part);
    await receivePsiSet(b, "client", "response", 25, undefined, checkJoinedSet);
  }
  expect(checkJoinedSet).not.toHaveBeenCalled();
});

test("a set over the bound is refused as a protocol error even when it is also over this party's capacity", async () => {
  const [a, b] = createMessagePipe();
  await a.send(partsOf(bytes(25), 10)[0]);
  const refusal = await receivePsiSet(b, "client", "serverSetup", 24, {
    setBytes: 20,
    elements: 3,
  }).catch((err: unknown) => err);
  expect(refusal).toEqual(
    new PartnerProtocolRefusalError(
      "client protocol error: inbound PSI serverSetup declares 25 bytes, " +
        "over the 24 the agreed record counts admit",
    ),
  );
  await b.close();
  await expect(a.receive()).rejects.toThrow("peer closed the connection");
});

test("an abort in place of any part ends the receive as the partner's abort", async () => {
  const parts = partsOf(bytes(25), 10);
  for (let k = 0; k < parts.length; k++) {
    const [a, b] = createMessagePipe();
    for (const part of parts.slice(0, k)) await a.send(part);
    await sendAbort(a, [PSI_SET_TOO_LARGE_ABORT_REASON]);
    await expect(
      receivePsiSet(b, "client", "serverSetup", 25),
    ).rejects.toBeInstanceOf(PeerAbortError);
  }
});

test("a part that disagrees with the set's framing is refused", async () => {
  const [first, second, third] = partsOf(bytes(25), 10);

  const recounted = second.slice();
  new DataView(recounted.buffer).setUint32(4, 4);
  await expect(receiveAfter([first, recounted])).rejects.toThrow(
    /part 1 declares a different set than part 0/,
  );

  const relengthed = second.slice();
  new DataView(relengthed.buffer).setBigUint64(8, 26n);
  await expect(receiveAfter([first, relengthed])).rejects.toThrow(
    /part 1 declares a different set than part 0/,
  );

  const overlong = new Uint8Array(third.byteLength + 1);
  overlong.set(third);
  await expect(receiveAfter([first, second, overlong])).rejects.toThrow(
    /part 2 runs past the set's declared length/,
  );

  await expect(
    receiveAfter([first, second, third.subarray(0, third.byteLength - 1)]),
  ).rejects.toThrow(/ends short of the set's declared length/);

  await expect(receiveAfter([first.subarray(0, 15)])).rejects.toThrow(
    /part 0 is shorter than its header/,
  );

  const tooManyParts = partsOf(bytes(2), 10)[0];
  new DataView(tooManyParts.buffer).setUint32(4, 3);
  await expect(receiveAfter([tooManyParts])).rejects.toThrow(
    /declares 3 parts for a set of 2 bytes/,
  );

  const noParts = partsOf(bytes(2), 10)[0];
  new DataView(noParts.buffer).setUint32(4, 0);
  await expect(receiveAfter([noParts])).rejects.toThrow(
    /declares 0 parts for a set of 2 bytes/,
  );
});

test("a part with no set bytes is refused unless it is an empty set's only part", async () => {
  const parts = partsOf(bytes(25), 10);
  const headerOnly = parts[0].slice(0, PSI_SET_PART_HEADER_BYTES);
  const [a, b] = createMessagePipe();
  for (const frame of [headerOnly, ...parts]) await a.send(frame);
  const receive = vi.spyOn(b, "receive");
  await expect(receivePsiSet(b, "client", "serverSetup", 25)).rejects.toThrow(
    new PartnerProtocolRefusalError(
      "client protocol error: inbound PSI serverSetup part 0 holds no set bytes",
    ),
  );
  expect(receive).toHaveBeenCalledTimes(1);

  const emptyLast = parts[2].slice(0, PSI_SET_PART_HEADER_BYTES);
  await expect(receiveAfter([parts[0], parts[1], emptyLast])).rejects.toThrow(
    /part 2 holds no set bytes/,
  );

  expect(await receiveAfter(partsOf(bytes(0), 10))).toEqual(new Uint8Array(0));
});

function values(count: number, prefix: string): Array<string> {
  return Array.from({ length: count }, (_unused, i) => `${prefix}-${i}`);
}

/** The record counts a count-only round states, the over party's set in `overRole`. */
function declaredCounts(
  overRole: "starter" | "joiner",
  overSet: ReadonlyArray<string>,
  partnerSet: ReadonlyArray<string>,
): { senderRecords: number; receiverRecords: number } {
  const [sender, receiver] =
    overRole === "starter" ? [overSet, partnerSet] : [partnerSet, overSet];
  return { senderRecords: sender.length, receiverRecords: receiver.length };
}

/** A joiner bounded by `elementBounds`, parked on a setup fed by `feed`. */
async function joinerFed(
  elementBounds: PsiElementBounds,
  feed: (starter: MessageConnection) => Promise<void>,
): Promise<unknown> {
  const [a, b] = createMessagePipe();
  const joiner = new PSIParticipant(
    "client",
    psiLibrary,
    { role: "joiner", verbose: -1 },
    elementBounds,
  );
  const ended = joiner.identifyIntersection(b, values(3, "j")).then(
    () => "completed",
    (err: unknown) => err,
  );
  await feed(a);
  const outcome = await ended;
  joiner.dispose();
  await a.close();
  return outcome;
}

test("a round ends on an abort in place of a setup part before the setup completes", async () => {
  const pieces = vi.spyOn(
    InProcessPsiEngine.prototype,
    "receiveServerSetupPiece",
  );
  const complete = vi.spyOn(
    InProcessPsiEngine.prototype,
    "completeServerSetup",
  );
  const engine = new InProcessPsiEngine(
    psiLibrary,
    "starter",
    "server",
    "identifier-revealing",
  );
  const { setup } = await engine.createServerSetup(values(100, "s"));
  engine.dispose();
  const parts = partsOf(setup, 1000);
  expect(parts.length).toBeGreaterThan(2);

  const ended = await joinerFed(UNBOUNDED_PSI_ELEMENTS, async (starter) => {
    await starter.send(parts[0]);
    await starter.send(parts[1]);
    await sendAbort(starter, [PSI_SET_TOO_LARGE_ABORT_REASON]);
  });
  expect(ended).toBeInstanceOf(PeerAbortError);
  // Each part reaches the engine as it arrives; the setup never completes.
  expect(pieces).toHaveBeenCalledTimes(2);
  expect(complete).not.toHaveBeenCalled();
});

test("a round refuses a setup out of ascending order at the part that shows it, before reading the rest or sending its request", async () => {
  const request = vi.spyOn(InProcessPsiEngine.prototype, "createClientRequest");
  const engine = new InProcessPsiEngine(
    psiLibrary,
    "starter",
    "server",
    "identifier-revealing",
  );
  const { setup } = await engine.createServerSetup(values(100, "s"));
  engine.dispose();
  const parts = partsOf(withElementsSwapped(setup, 10), 1000);
  expect(parts.length).toBeGreaterThan(2);

  // Only the first part is sent: the elements it swaps lie inside it.
  const ended = await joinerFed(UNBOUNDED_PSI_ELEMENTS, (starter) =>
    starter.send(parts[0]),
  );
  expect((ended as Error).message).toBe(
    "client protocol error: PSI server setup is not in strictly ascending element order",
  );
  expect(request).not.toHaveBeenCalled();
});

// `setup` with its elements at `index` and `index + 1` swapped, so it is not
// in ascending order there.
function withElementsSwapped(setup: Uint8Array, index: number): Uint8Array {
  const at = (element: number) =>
    setup.subarray(
      element * PSI_ELEMENT_BYTES,
      (element + 1) * PSI_ELEMENT_BYTES,
    );
  const swapped = setup.slice();
  swapped.set(at(index + 1), index * PSI_ELEMENT_BYTES);
  swapped.set(at(index), (index + 1) * PSI_ELEMENT_BYTES);
  return swapped;
}

test("a round refuses a setup not a whole number of elements at its first part, before any part reaches the engine", async () => {
  const pieces = vi.spyOn(
    InProcessPsiEngine.prototype,
    "receiveServerSetupPiece",
  );
  // Five ascending full-length elements and one byte, in two parts.
  const setup = new Uint8Array(5 * PSI_ELEMENT_BYTES + 1);
  for (let index = 0; index < 5; index += 1)
    setup.fill(
      index + 1,
      index * PSI_ELEMENT_BYTES,
      (index + 1) * PSI_ELEMENT_BYTES,
    );
  const parts = partsOf(setup, 140);
  expect(parts).toHaveLength(2);
  const ended = await joinerFed(UNBOUNDED_PSI_ELEMENTS, async (starter) => {
    for (const part of parts) await starter.send(part);
  });
  expect(ended).toBeInstanceOf(ProtocolRefusalError);
  expect((ended as Error).message).toBe(
    "client protocol error: malformed inbound PSI serverSetup frame",
  );
  expect(pieces).not.toHaveBeenCalled();
});

// `library` with every match its keys create counted as created and deleted.
function countingMatches(
  library: PackedEngine,
  matches: { created: number; deleted: number },
): PackedEngine {
  const counted = (match: PackedMatch): PackedMatch => ({
    addSetupPiece: (bytes, length) => match.addSetupPiece(bytes, length),
    sealSetup: () => match.sealSetup(),
    matchResponsePiece: (bytes, length, progress) =>
      match.matchResponsePiece(bytes, length, progress),
    finish: (progress) => match.finish(progress),
    copyMatches: (response, setup) => match.copyMatches(response, setup),
    delete: () => {
      matches.deleted += 1;
      match.delete();
    },
  });
  const counting = (key: PackedKey): PackedKey => ({
    exportBytes: () => key.exportBytes(),
    maskValues: (values, offsets, out, options) =>
      key.maskValues(values, offsets, out, options),
    reMaskPoints: (points, out, options) =>
      key.reMaskPoints(points, out, options),
    createMatch: (options) => {
      const match = key.createMatch(options);
      matches.created += 1;
      return counted(match);
    },
    delete: () => key.delete(),
  });
  return {
    backend: library.backend,
    allocateBytes: (length) => library.allocateBytes(length),
    allocateIndices: (length) => library.allocateIndices(length),
    generateKey: (suite) => counting(library.generateKey(suite)),
    keyFromBytes: (suite, key) => counting(library.keyFromBytes(suite, key)),
    sortPoints: (suite, points, permutation) =>
      library.sortPoints(suite, points, permutation),
  };
}

test.each([
  ["an abort in place of its next part", "abort"],
  ["its next part out of ascending order", "not-ascending"],
] as const)(
  "a setup refused at %s after a part reached the engine leaves no live partial match",
  async (_label, refusal) => {
    const matches = { created: 0, deleted: 0 };
    const counting = countingMatches(psiLibrary, matches);
    const engine = new InProcessPsiEngine(
      psiLibrary,
      "starter",
      "server",
      "identifier-revealing",
    );
    const { setup } = await engine.createServerSetup(values(100, "s"));
    engine.dispose();
    // Elements 25 and 26 lie in the second part.
    const parts = partsOf(withElementsSwapped(setup, 25), 1000);
    expect(parts.length).toBeGreaterThan(2);
    const [a, b] = createMessagePipe();
    const joiner = new PSIParticipant(
      "client",
      counting,
      { role: "joiner", verbose: -1 },
      UNBOUNDED_PSI_ELEMENTS,
    );
    const ended = joiner.identifyIntersection(b, values(3, "j")).then(
      () => "completed",
      (err: unknown) => err,
    );
    await a.send(parts[0]);
    if (refusal === "abort")
      await sendAbort(a, [PSI_SET_TOO_LARGE_ABORT_REASON]);
    else await a.send(parts[1]);
    const outcome = await ended;
    const liveAtRefusal = matches.created - matches.deleted;
    joiner.dispose();
    await a.close();

    expect(outcome).toBeInstanceOf(
      refusal === "abort" ? PeerAbortError : ProtocolRefusalError,
    );
    expect(matches.created).toBe(1);
    expect(liveAtRefusal).toBe(0);
    expect(matches.deleted).toBe(1);
  },
);

test("a round refuses a setup longer than the partner's record counts admit", async () => {
  const decode = vi.spyOn(
    InProcessPsiEngine.prototype,
    "receiveServerSetupPiece",
  );
  const engine = new InProcessPsiEngine(
    psiLibrary,
    "starter",
    "server",
    "identifier-revealing",
  );
  const { setup } = await engine.createServerSetup(values(10, "s"));
  engine.dispose();
  const bounds = { ...UNBOUNDED_PSI_ELEMENTS, setup: 9 };

  const ended = await joinerFed(bounds, (starter) =>
    sendPsiSet(starter, setup),
  );
  expect(ended).toBeInstanceOf(ProtocolRefusalError);
  expect((ended as Error).message).toBe(
    `client protocol error: inbound PSI serverSetup declares ` +
      `${setup.byteLength} bytes, over the ${psiSetByteBound(9)} the agreed ` +
      "record counts admit",
  );
  expect(decode).not.toHaveBeenCalled();

  // At the count the setup holds, the same set is admitted.
  expect(setup.byteLength).toBeLessThanOrEqual(psiSetByteBound(10));
});

/** `conn` stating `ceiling` as its ceiling on a partner's set. */
// This party's receive ceiling `local`, with the partner's at the protocol's
// maximum.
const localCeiling = (local: number) => ({
  local,
  partner: MAX_PSI_DECODE_ELEMENTS,
});

// A joiner held to `ceiling` and the setup element bound `setupBound`, fed
// only the first of several parts of a 10-value setup: a receiver that
// allocated the joined set and read on would wait forever. Returns how the
// joiner's round ended and the first frame it sent.
async function joinerFedFirstSetupPart(
  setupBound: number,
  ceiling: number,
): Promise<{ outcome: unknown; firstSent: unknown }> {
  const engine = new InProcessPsiEngine(
    psiLibrary,
    "starter",
    "server",
    "identifier-revealing",
  );
  const { setup } = await engine.createServerSetup(values(10, "s"));
  engine.dispose();
  expect(setup.byteLength).toBeGreaterThan(psiSetByteBound(9));
  expect(setup.byteLength).toBeLessThanOrEqual(psiSetByteBound(10));
  const [a, b] = createMessagePipe();
  const joiner = new PSIParticipant(
    "client",
    psiLibrary,
    { role: "joiner", verbose: -1 },
    { ...UNBOUNDED_PSI_ELEMENTS, setup: setupBound },
    undefined,
    undefined,
    localCeiling(ceiling),
  );
  const ended = joiner.identifyIntersection(b, values(3, "j")).then(
    () => "completed",
    (err: unknown) => err,
  );
  await a.send(partsOf(setup, 100)[0]);
  const outcome = await ended;
  joiner.dispose();
  // The joiner sends any abort before its round ends, so a short wait
  // finds it queued.
  const firstSent = await a.receive(50).catch((err: unknown) => err);
  await a.close();
  return { outcome, firstSent };
}

test("a round refuses a partner's setup within the record counts but over this party's receive ceiling at its first part, as this party's capacity", async () => {
  const decode = vi.spyOn(
    InProcessPsiEngine.prototype,
    "receiveServerSetupPiece",
  );
  const { outcome, firstSent } = await joinerFedFirstSetupPart(10, 9);
  expect(outcome).toBeInstanceOf(RoundCapacityError);
  expect((outcome as Error).message).toBe(partnerSetOverCeilingMessage(9));
  expect(firstSent).toEqual({
    decision: "abort",
    abortReasons: [PARTNER_SET_OVER_CAPACITY_ABORT_REASON],
  });
  expect(decode).not.toHaveBeenCalled();
});

test("a round refuses a partner's setup over the record counts as a protocol error, whatever this party's receive ceiling", async () => {
  const decode = vi.spyOn(
    InProcessPsiEngine.prototype,
    "receiveServerSetupPiece",
  );
  for (const ceiling of [5, 9, 20]) {
    const { outcome, firstSent } = await joinerFedFirstSetupPart(9, ceiling);
    expect(outcome).toBeInstanceOf(ProtocolRefusalError);
    expect((outcome as Error).message).toMatch(
      new RegExp(
        `inbound PSI serverSetup declares \\d+ bytes, over the ` +
          `${psiSetByteBound(9)} the agreed record counts admit$`,
      ),
    );
    expect(firstSent).not.toEqual(
      expect.objectContaining({ decision: "abort" }),
    );
  }
  expect(decode).not.toHaveBeenCalled();
});

test.each([
  ["a starter holds the partner's request to it", "starter", 1, 3, "starter"],
  ["a joiner holds the partner's setup to it", "joiner", 3, 1, "joiner"],
  ["a joiner's own response is not held to it", "joiner", 1, 3, undefined],
] as const)(
  "this party's receive ceiling on a partner's set: %s",
  async (_name, ceilingRole, starterValues, joinerValues, refusedRole) => {
    const ceiling = 2;
    const [a, b] = createMessagePipe();
    const participant = (role: "starter" | "joiner") =>
      new PSIParticipant(
        role === "starter" ? "server" : "client",
        psiLibrary,
        { role, verbose: -1 },
        UNBOUNDED_PSI_ELEMENTS,
        undefined,
        undefined,
        role === ceilingRole ? localCeiling(ceiling) : undefined,
      );
    const starter = participant("starter");
    const joiner = participant("joiner");
    const run = (
      p: PSIParticipant,
      conn: MessageConnection,
      set: Array<string>,
    ): Promise<unknown> =>
      p.identifyIntersection(conn, set).then(
        () => "completed",
        (err: unknown) => err,
      );
    const ends = {
      starter: run(starter, a, values(starterValues, "s")),
      joiner: run(joiner, b, values(joinerValues, "j")),
    };
    if (refusedRole === undefined) {
      expect(await Promise.all([ends.starter, ends.joiner])).toEqual([
        "completed",
        "completed",
      ]);
    } else {
      const refusal = await ends[refusedRole];
      expect(refusal).toBeInstanceOf(RoundCapacityError);
      expect((refusal as Error).message).toBe(
        partnerSetOverCeilingMessage(ceiling),
      );
    }
    // The refusing side sends nothing more, so its partner is released by
    // the close.
    await Promise.all([a.close(), b.close()]);
    await Promise.all([ends.starter, ends.joiner]);
    starter.dispose();
    joiner.dispose();
  },
);

test.each([
  ["starter", false],
  ["starter", true],
  ["joiner", false],
  ["joiner", true],
] as const)(
  "a %s whose own set is one value over the decode cap refuses it before sending any part (count-only: %s)",
  async (overRole, countOnly) => {
    const build = [
      vi.spyOn(InProcessPsiEngine.prototype, "createServerSetup"),
      vi.spyOn(InProcessPsiEngine.prototype, "createPermutedSetup"),
      vi.spyOn(InProcessPsiEngine.prototype, "createClientRequest"),
    ];
    const [a, b] = createMessagePipe();
    const sent: Array<unknown> = [];
    const overConn: MessageConnection = {
      send: (data) => {
        sent.push(data);
        return a.send(data);
      },
      receive: (timeoutMs) => a.receive(timeoutMs),
      close: () => a.close(),
    };
    const partnerRole = overRole === "starter" ? "joiner" : "starter";
    const mode = countOnly ? "count-only-permuted" : "identifier-revealing";
    const participant = (role: "starter" | "joiner") =>
      new PSIParticipant(
        role === "starter" ? "server" : "client",
        psiLibrary,
        { role, verbose: -1 },
        UNBOUNDED_PSI_ELEMENTS,
        new InProcessPsiEngine(
          psiLibrary,
          role,
          role === "starter" ? "server" : "client",
          mode,
        ),
      );
    const over = participant(overRole);
    const partner = participant(partnerRole);
    // Sparse: the check reads only the count, so no value is materialized.
    const overSet = new Array<string>(MAX_PSI_DECODE_ELEMENTS + 1);
    const partnerSet = values(3, "p");
    const declared = declaredCounts(overRole, overSet, partnerSet);
    const run = (
      p: PSIParticipant,
      conn: MessageConnection,
      set: Array<string>,
    ): Promise<unknown> =>
      (countOnly
        ? p.countPermutedRound(conn, set, declared)
        : p.identifyIntersection(conn, set)
      ).then(
        () => "completed",
        (err: unknown) => err,
      );
    const [overEnd, partnerEnd] = await Promise.all([
      run(over, overConn, overSet),
      run(partner, b, partnerSet),
    ]);
    over.dispose();
    partner.dispose();
    await a.close();

    expect(overEnd).toBeInstanceOf(RoundSetLimitError);
    expect((overEnd as RoundSetLimitError).reason).toBe("over-set-maximum");
    const cause = {
      kind: "set-over-limit",
      stage: "in-round",
      limit: "set-maximum",
      limitValues: MAX_PSI_DECODE_ELEMENTS,
      valueCount: MAX_PSI_DECODE_ELEMENTS + 1,
    } as const;
    expect(failureCauseOf(overEnd)).toEqual(cause);
    expect((overEnd as Error).message).toBe(failureCauseSentence(cause));
    expect((overEnd as Error).message).toBe(
      "Too large to send: the set you send for this linkage key holds " +
        "16,777,217 values, over the 16,777,216 one set can hold, so the " +
        "exchange stopped before sending it and told your partner.",
    );
    expect(sent).toEqual([
      { decision: "abort", abortReasons: [PSI_SET_TOO_LARGE_ABORT_REASON] },
    ]);
    expect(partnerEnd).toBeInstanceOf(PeerAbortError);
    for (const spy of build)
      for (const [built] of spy.mock.calls)
        expect(built.length).toBeLessThanOrEqual(MAX_PSI_DECODE_ELEMENTS);
  },
);

test.each([
  ["starter", false],
  ["starter", true],
  ["joiner", false],
  ["joiner", true],
] as const)(
  "a %s whose own set is over the partner's stated ceiling refuses it before building it (count-only: %s)",
  async (overRole, countOnly) => {
    const build = [
      vi.spyOn(InProcessPsiEngine.prototype, "createServerSetup"),
      vi.spyOn(InProcessPsiEngine.prototype, "createPermutedSetup"),
      vi.spyOn(InProcessPsiEngine.prototype, "createClientRequest"),
    ];
    const [a, b] = createMessagePipe();
    const sent: Array<unknown> = [];
    const overConn: MessageConnection = {
      send: (data) => {
        sent.push(data);
        return a.send(data);
      },
      receive: (timeoutMs) => a.receive(timeoutMs),
      close: () => a.close(),
    };
    const partnerRole = overRole === "starter" ? "joiner" : "starter";
    const mode = countOnly ? "count-only-permuted" : "identifier-revealing";
    const participant = (role: "starter" | "joiner") =>
      new PSIParticipant(
        role === "starter" ? "server" : "client",
        psiLibrary,
        { role, verbose: -1 },
        UNBOUNDED_PSI_ELEMENTS,
        new InProcessPsiEngine(
          psiLibrary,
          role,
          role === "starter" ? "server" : "client",
          mode,
        ),
        undefined,
        role === overRole
          ? { local: MAX_PSI_DECODE_ELEMENTS, partner: 2 }
          : undefined,
      );
    const over = participant(overRole);
    const partner = participant(partnerRole);
    const overSet = values(3, "o");
    const partnerSet = values(2, "p");
    const declared = declaredCounts(overRole, overSet, partnerSet);
    const run = (
      p: PSIParticipant,
      conn: MessageConnection,
      set: Array<string>,
    ): Promise<unknown> =>
      (countOnly
        ? p.countPermutedRound(conn, set, declared)
        : p.identifyIntersection(conn, set)
      ).then(
        () => "completed",
        (err: unknown) => err,
      );
    const [overEnd, partnerEnd] = await Promise.all([
      run(over, overConn, overSet),
      run(partner, b, partnerSet),
    ]);
    over.dispose();
    partner.dispose();
    await a.close();

    expect(overEnd).toBeInstanceOf(RoundSetLimitError);
    expect((overEnd as RoundSetLimitError).reason).toBe("over-partner-ceiling");
    expect(failureCauseOf(overEnd)).toEqual({
      kind: "set-over-limit",
      stage: "in-round",
      limit: "partner-ceiling",
      limitValues: 2,
      valueCount: 3,
    });
    expect((overEnd as Error).message).toBe(
      "Too large for your partner: the set you send for this linkage key " +
        "holds 3 values, over the 2 your partner can receive in one PSI set, " +
        "so the exchange stopped before sending it and told your partner.",
    );
    expect(sent).toEqual([
      { decision: "abort", abortReasons: [PSI_SET_TOO_LARGE_ABORT_REASON] },
    ]);
    expect(partnerEnd).toBeInstanceOf(PeerAbortError);
    for (const spy of build)
      for (const [built] of spy.mock.calls) expect(built.length).toBe(2);
  },
);

test("the element scan holds a partner's setup or request to this party's receive ceiling", async () => {
  const engine = (role: "starter" | "joiner") =>
    new InProcessPsiEngine(
      psiLibrary,
      role,
      role === "starter" ? "server" : "client",
      "identifier-revealing",
    );
  const starterEngine = engine("starter");
  const joinerEngine = engine("joiner");
  const { setup } = await starterEngine.createServerSetup(values(3, "s"));
  const request = await joinerEngine.createClientRequest(values(3, "j"));
  const response = await starterEngine.processClientRequest(request);
  starterEngine.dispose();
  joinerEngine.dispose();
  const held = (role: "starter" | "joiner") =>
    new PSIParticipant(
      role === "starter" ? "server" : "client",
      psiLibrary,
      { role, verbose: -1 },
      UNBOUNDED_PSI_ELEMENTS,
      undefined,
      undefined,
      localCeiling(2),
    );
  const decode = [
    vi.spyOn(InProcessPsiEngine.prototype, "processClientRequest"),
    vi.spyOn(InProcessPsiEngine.prototype, "receiveServerSetup"),
  ];

  const starter = held("starter");
  await expect(starter.processClientRequest(request)).rejects.toThrow(
    new PartnerProtocolRefusalError(
      "server protocol error: inbound PSI request declares more than 2 " +
        "encrypted element(s)",
    ),
  );
  starter.dispose();
  const joiner = held("joiner");
  await expect(joiner.computeValueMatches(setup, response)).rejects.toThrow(
    "client protocol error: inbound PSI serverSetup declares more than 2 " +
      "encrypted element(s)",
  );
  joiner.dispose();
  for (const spy of decode) expect(spy).not.toHaveBeenCalled();
});
