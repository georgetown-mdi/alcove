import { expect, test } from "vitest";

import PSI from "@openmined/psi.js";

import {
  resolveBothDirectionsDisclosePayload,
  resolveDirectionDisclosesPayload,
} from "../src/internal/termsRefusals.ts";
import { runExchange } from "../src/exchange.ts";
import {
  createMessagePipe,
  type MessageConnection,
} from "@alcove/connection/messageConnection";
import {
  PeerAbortError,
  PayloadDisclosureDivergenceError,
} from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";

import type { BuiltExchangeRecord } from "@alcove/records/exchangeRecord";
import type {
  LinkageStrategy,
  LinkageTerms,
  Output,
  Payload,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { ExchangeResult, RunExchangeOptions } from "../src/exchange.ts";
import type { ResolvedRunShape } from "../src/pairTableProjection.ts";
import type { PayloadDisclosureDirections } from "../src/internal/termsRefusals.ts";
import {
  firstNameAndSentNote,
  prepared,
  withSentNote,
} from "./preparedExchange.ts";
import { firstNameTerms } from "@alcove/linkage-terms/testing/minimalTerms";
import { readPartFrame } from "@alcove/psi/testing/matchedListPartFrames";
import { plainPayload } from "./plainPayload.ts";
import { RESOLVED_TABLE_LAYOUT } from "@alcove/psi/uint32ListParts";

// Single-pass message 3, the resolved table a helper is or is not sent.
const isResolvedTable = (frame: unknown): boolean =>
  readPartFrame(frame)?.layout === RESOLVED_TABLE_LAYOUT;

// Integration coverage of the linkageStrategy dispatch in runExchange: a
// single-pass exchange must flow through the full path -- role resolution, the
// payload exchange, the one-sided-output gate, and the audit record -- to the same
// result the cascade produces. linkViaSinglePassPSI's byte-identical parity with the
// cascade is pinned at the unit level (link.test.ts); these tests pin that the
// exchange.ts dispatch and every downstream consumer treat a single-pass result
// identically, which the unit path never exercises.

const psiLibrary = await PSI();

const serverRows = [
  { first_name: "Alice", note: "s-a" },
  { first_name: "Bob", note: "s-b" },
  { first_name: "Carol", note: "s-c" },
  { first_name: "Elizabeth", note: "s-e" },
];
const clientRows = [
  { first_name: "Carol", note: "c-c" },
  { first_name: "Elizabeth", note: "c-e" },
  { first_name: "Henry", note: "c-h" },
];

async function runBoth(
  strategy: LinkageStrategy,
  outInitiator: Output,
  outResponder: Output,
): Promise<[ExchangeResult, ExchangeResult]> {
  const [connInitiator, connResponder] = createMessagePipe();
  return Promise.all([
    runExchange(
      connInitiator,
      "initiator",
      prepared("Initiator Co", clientRows, {
        ...withSentNote,
        terms: { linkageStrategy: strategy, output: outInitiator },
      }),
      { psiLibrary },
    ),
    runExchange(
      connResponder,
      "responder",
      prepared("Responder Co", serverRows, {
        ...withSentNote,
        terms: { linkageStrategy: strategy, output: outResponder },
      }),
      { psiLibrary },
    ),
  ]);
}

function built(result: ExchangeResult): BuiltExchangeRecord {
  expect(result.audit).toBeDefined();
  return result.audit!;
}

const sortByIndex = (payload: ExchangeResult["partnerPayload"]) => {
  const { rowIndices, rows } = plainPayload(payload);
  return rowIndices
    .map((idx, i) => ({ idx, row: rows[i] }))
    .sort((a, b) => a.idx - b.idx);
};

const both: Output = { expectsOutput: true, shareWithPartner: true };

test("single-pass dispatch: a full runExchange yields the correct matched table and partner payload", async () => {
  const [initiator, responder] = await runBoth("single-pass", both, both);

  // Carol and Elizabeth overlap. The dispatch must route single-pass and
  // yield the same table cascade would, from each party's local
  // perspective: client rows 0,1 <-> server rows 2,3.
  expect(initiator.associationTable).toEqual([
    [0, 1],
    [2, 3],
  ]);
  expect(responder.associationTable).toEqual([
    [2, 3],
    [0, 1],
  ]);
  expect(built(initiator).record.resultSize).toBe(2);
  expect(built(responder).record.resultSize).toBe(2);

  // `note` is a declared payload column; under single-pass it must flow for exactly
  // the matched rows, keyed by the partner's row indices. This drives preparePayload
  // over a single-pass association table -- the path the unit tests never reach.
  expect(initiator.partnerPayload.columns).toEqual(["note"]);
  expect(sortByIndex(initiator.partnerPayload)).toEqual([
    { idx: 2, row: ["s-c"] }, // server Carol
    { idx: 3, row: ["s-e"] }, // server Elizabeth
  ]);

  expect(responder.partnerPayload.columns).toEqual(["note"]);
  expect(sortByIndex(responder.partnerPayload)).toEqual([
    { idx: 0, row: ["c-c"] }, // client Carol
    { idx: 1, row: ["c-e"] }, // client Elizabeth
  ]);
});

/**
 * A bound on the two-party PSI round below sized as a safety check for an
 * exchange that never completes, not as an assertion about how fast a
 * loaded machine runs 600 rows a side: the round costs about a second on an
 * idle container and crosses vitest's 5 s default when the rest of the
 * suite is competing for the same cores. Nothing here waits for it to
 * elapse on a healthy run.
 */
const LARGE_DATASET_HANG_BACKSTOP_MS = 60_000;

test(
  "single-pass completes a larger dataset under the derived cap",
  { timeout: LARGE_DATASET_HANG_BACKSTOP_MS },
  async () => {
    // A dataset far above the toy examples above must flow through the full
    // runExchange path to completion without the derived frame cap rejecting
    // it -- the regression the row-count-derived cap is meant to AVOID. 600
    // rows per side over one key is 600 (key, record) cells per party, yet
    // large enough that the derived byte cap is far tighter than the static
    // frame cap.
    const n = 600;
    const overlap = 200;
    const bigServer = Array.from({ length: n }, (_, i) => ({
      first_name: `srv-${i}`,
      note: `s-${i}`,
    }));
    // The first `overlap` client rows share a value with the server; the rest are
    // disjoint, so the intersection size is exactly `overlap`.
    const bigClient = Array.from({ length: n }, (_, i) => ({
      first_name: i < overlap ? `srv-${i}` : `cli-${i}`,
      note: `c-${i}`,
    }));

    const [connInitiator, connResponder] = createMessagePipe();
    const [initiator, responder] = await Promise.all([
      runExchange(
        connInitiator,
        "initiator",
        prepared("Initiator Co", bigClient, {
          ...withSentNote,
          terms: { linkageStrategy: "single-pass" },
        }),
        { psiLibrary },
      ),
      runExchange(
        connResponder,
        "responder",
        prepared("Responder Co", bigServer, {
          ...withSentNote,
          terms: { linkageStrategy: "single-pass" },
        }),
        { psiLibrary },
      ),
    ]);

    expect(initiator.associationTable?.[0]).toHaveLength(overlap);
    expect(responder.associationTable?.[0]).toHaveLength(overlap);
    expect(built(initiator).record.resultSize).toBe(overlap);
    expect(built(responder).record.resultSize).toBe(overlap);
  },
);

test("single-pass one-sided output: only the receiver gets the table and payload", async () => {
  const receiverOut: Output = { expectsOutput: true, shareWithPartner: false };
  const senderOut: Output = { expectsOutput: false, shareWithPartner: true };
  const [initiator, responder] = await runBoth(
    "single-pass",
    receiverOut,
    senderOut,
  );

  expect(initiator.resolvedRole).toBe("receiver");
  expect(responder.resolvedRole).toBe("sender");

  // The receiver gets the table and binds it; the no-output helper gets neither --
  // the same gate cascade uses, holding for a single-pass result too.
  expect(initiator.associationTable).toBeDefined();
  expect(responder.associationTable).toBeUndefined();
  expect(built(initiator).record.commitments.associationTable).toBeDefined();
  expect(built(responder).record.commitments.associationTable).toBeUndefined();

  // Send-gate: the receiver gets the helper's payload; the helper gets none. That
  // the helper's `note` payload arrives ALSO proves the payload-disclosing helper
  // still received its association-table half (preparePayload reads it to build the
  // enrichment) -- the table is withheld only from a helper disclosing no payload,
  // exercised by the blind-helper test below.
  expect(initiator.partnerPayload.columns).toEqual(["note"]);
  expect(responder.partnerPayload.columns).toEqual([]);
});

// A terms-exchange frame, the only frame kind that holds `linkageTerms`.
const isTermsFrame = (m: unknown): m is Record<string, unknown> =>
  typeof m === "object" && m !== null && "linkageTerms" in m;

// The helper's terms frame as the modified build the options describe sends it.
function modifiedHelperTermsFrame(
  frame: Record<string, unknown>,
  opts: OneSidedSinglePassOptions,
): Record<string, unknown> {
  const { disclosesPayload: _flag, ...withoutFlag } = frame;
  const advertised =
    opts.advertiseHelperDisclosure === undefined
      ? frame
      : opts.advertiseHelperDisclosure === "omitted"
        ? withoutFlag
        : { ...frame, disclosesPayload: opts.advertiseHelperDisclosure };
  if (opts.helperStatesNoSend !== true) return advertised;
  const terms = advertised.linkageTerms as LinkageTerms;
  const { send: _send, ...payload } = terms.payload ?? {};
  return { ...advertised, linkageTerms: { ...terms, payload } };
}

// The abort the payload-disclosure refusal sends before it throws, whole: the
// reason is a fixed literal, so a test reads the frame by equality.
const PAYLOAD_DISCLOSURE_ABORT_FRAME = {
  decision: "abort",
  abortReasons: [
    "a party asserts a payload disclosure the agreed linkage terms " +
      "declare no column for",
  ],
};

interface OneSidedSinglePassOptions {
  helperDiscloses: boolean;
  helperIsInitiator: boolean;
  helperPayload?: Payload;
  receiverPayload?: Payload;
  advertiseHelperDisclosure?: boolean | "omitted";
  // A modified helper build whose terms frame states no `payload.send`, where
  // a conforming build states the set its metadata discloses.
  helperStatesNoSend?: boolean;
  // The helper drops a resolved table it does not await, so the test reads
  // which frames moved rather than how the helper failed.
  helperReadsPastTable?: boolean;
  // A resolved table handed to the helper as it sends its reply, standing for
  // a modified build that picks its own rows instead of waiting for message 3.
  helperSuppliesOwnTable?: unknown;
  // The receiver's run options beside the library: a recurring run's fill
  // callback, which a one-off run does not pass.
  receiverOptions?: Partial<RunExchangeOptions>;
  // The silence each party waits out before its run ends.
  inactivityTimeoutMs?: number;
  // The receiver's own metadata transmitting a column, which the send gate
  // never lets reach a helper entitled to no output. Set where the shape
  // under test turns on the direction that moves nothing.
  receiverDiscloses?: boolean;
  // The strategy both parties agree, for the shapes that must behave the same
  // whether or not there is an association-table frame to withhold.
  strategy?: LinkageStrategy;
}

// Run a one-sided single-pass exchange (receiver expects output, helper
// does not) end to end, capturing every frame the HELPER's process
// receives so a test can assert -- at the wire -- whether the
// association-table frame (the only Array-shaped frame) reaches it.
// `helperDiscloses` gives the helper a payload column (so it is NOT
// blinded); `helperIsInitiator` swaps the handshake-role assignment so
// BOTH payload-exchange orderings are exercised (resolveRole always makes
// the output party the PSI receiver, so this only reorders the payload
// phase, where an untested permutation could hide a frame-desync hang).
//
// Both outcomes are settled rather than joined, so a test of a refusal reads
// each party's own verdict -- a refusal binding both parties has to be
// observed on both -- and neither rejection is left unhandled.
async function settleOneSidedSinglePass(
  opts: OneSidedSinglePassOptions,
): Promise<{
  receiver: PromiseSettledResult<ExchangeResult>;
  helper: PromiseSettledResult<ExchangeResult>;
  helperInbound: Array<unknown>;
  receiverInbound: Array<unknown>;
}> {
  const receiverOut: Output = { expectsOutput: true, shareWithPartner: false };
  const helperOut: Output = { expectsOutput: false, shareWithPartner: true };

  // Carol and Elizabeth overlap. Each party's rows gain a `note` payload column
  // only where that party discloses.
  const receiverRows: Array<Record<string, string>> = opts.receiverDiscloses
    ? [
        { first_name: "Carol", note: "r-c" },
        { first_name: "Elizabeth", note: "r-e" },
        { first_name: "Henry", note: "r-h" },
      ]
    : [
        { first_name: "Carol" },
        { first_name: "Elizabeth" },
        { first_name: "Henry" },
      ];
  const helperRows: Array<Record<string, string>> = opts.helperDiscloses
    ? [
        { first_name: "Alice", note: "h-a" },
        { first_name: "Bob", note: "h-b" },
        { first_name: "Carol", note: "h-c" },
        { first_name: "Elizabeth", note: "h-e" },
      ]
    : [
        { first_name: "Alice" },
        { first_name: "Bob" },
        { first_name: "Carol" },
        { first_name: "Elizabeth" },
      ];

  const prepare = (
    identity: string,
    output: Output,
    rows: Array<Record<string, string>>,
    columnNames: Array<string>,
    payload?: Payload,
  ) =>
    prepared(identity, rows, {
      ...(columnNames.includes("note")
        ? { metadata: firstNameAndSentNote }
        : {}),
      columns: columnNames,
      terms: {
        linkageStrategy: opts.strategy ?? "single-pass",
        output,
        ...(payload !== undefined ? { payload } : {}),
      },
    });

  const [connReceiver, connHelper] = createMessagePipe(
    opts.inactivityTimeoutMs === undefined
      ? undefined
      : { inactivityTimeoutMs: opts.inactivityTimeoutMs },
  );
  const helperInbound: Array<unknown> = [];
  const receiverInbound: Array<unknown> = [];
  let ownTable = opts.helperSuppliesOwnTable;
  let helperReplied = false;
  // A modified helper build advertises `disclosesPayload` on its terms frame
  // whatever its own data holds. Rewriting the frame on the way out models that
  // party while leaving this honest helper's own withhold decision (taken from
  // its metadata) alone, so the receiver's cross-check is what the test reads.
  // Any value can be stamped: true over metadata that discloses nothing, false
  // over metadata that discloses a column, and no flag at all over either.
  const capturingHelper: MessageConnection = {
    send: (m: unknown) => {
      // The single-pass reply is the first binary frame a helper sends.
      if (m instanceof Uint8Array) helperReplied = true;
      return connHelper.send(
        isTermsFrame(m) ? modifiedHelperTermsFrame(m, opts) : m,
      );
    },
    receive: async (timeoutMs?: number) => {
      if (ownTable !== undefined && helperReplied) {
        const table = ownTable;
        ownTable = undefined;
        return table;
      }
      const frame = await connHelper.receive(timeoutMs);
      helperInbound.push(frame);
      return opts.helperReadsPastTable === true && isResolvedTable(frame)
        ? capturingHelper.receive(timeoutMs)
        : frame;
    },
    close: () => connHelper.close(),
    setInboundFrameCap: connHelper.setInboundFrameCap?.bind(connHelper),
  };
  const capturingReceiver: MessageConnection = {
    send: (m: unknown) => connReceiver.send(m),
    receive: async (timeoutMs?: number) => {
      const frame = await connReceiver.receive(timeoutMs);
      receiverInbound.push(frame);
      return frame;
    },
    close: () => connReceiver.close(),
    setInboundFrameCap: connReceiver.setInboundFrameCap?.bind(connReceiver),
  };

  // The pipe is symmetric, so the two parties can sit on either end; the handshake
  // role (which orders the payload phase) is set independently per opts.
  const [helper, receiver] = await Promise.allSettled([
    runExchange(
      capturingHelper,
      opts.helperIsInitiator ? "initiator" : "responder",
      prepare(
        "Helper Co",
        helperOut,
        helperRows,
        opts.helperDiscloses ? ["first_name", "note"] : ["first_name"],
        opts.helperPayload,
      ),
      { psiLibrary },
    ),
    runExchange(
      capturingReceiver,
      opts.helperIsInitiator ? "responder" : "initiator",
      prepare(
        "Receiver Co",
        receiverOut,
        receiverRows,
        opts.receiverDiscloses ? ["first_name", "note"] : ["first_name"],
        opts.receiverPayload,
      ),
      { psiLibrary, ...opts.receiverOptions },
    ),
  ]);
  return { receiver, helper, helperInbound, receiverInbound };
}

// The settled harness above for the exchanges that complete: each party's
// result, with a rejection rethrown so the test reports the failure itself.
async function runOneSidedSinglePass(opts: OneSidedSinglePassOptions): Promise<{
  receiver: ExchangeResult;
  helper: ExchangeResult;
  helperInbound: Array<unknown>;
}> {
  const { receiver, helper, helperInbound } =
    await settleOneSidedSinglePass(opts);
  if (helper.status === "rejected") throw helper.reason;
  if (receiver.status === "rejected") throw receiver.reason;
  return { receiver: receiver.value, helper: helper.value, helperInbound };
}

test("single-pass one-sided, no-payload helper is blinded: table withheld, no hang", async () => {
  // The closeable case: a non-receiving helper whose data discloses no payload needs
  // nothing back, so the receiver withholds its association-table half at the source
  // -- the helper's process never receives, and so never learns, which of its own
  // records matched. The exchange still completes and the receiver gets its table.
  const { receiver, helper, helperInbound } = await runOneSidedSinglePass({
    helperDiscloses: false,
    helperIsInitiator: false,
  });

  expect(receiver.resolvedRole).toBe("receiver");
  expect(helper.resolvedRole).toBe("sender");

  // The receiver still resolves and receives its table; the helper gets none (gated
  // as before). Carol and Elizabeth overlap -> two matches for the receiver.
  expect(receiver.associationTable).toBeDefined();
  expect(receiver.associationTable?.[0]).toHaveLength(2);
  expect(helper.associationTable).toBeUndefined();

  // Neither side discloses payload, so both payload halves are empty.
  expect(receiver.partnerPayload.columns).toEqual([]);
  expect(helper.partnerPayload.columns).toEqual([]);

  // The blindness: no association-table frame ever reached the helper's process, and
  // the exchange completed without hanging (Promise.all resolved).
  expect(helperInbound.some(isResolvedTable)).toBe(false);
});

test("single-pass blind helper stays blind and hang-free with the helper as initiator", async () => {
  // The reverse handshake-role assignment: the blind helper is the INITIATOR, so it
  // sends first in the post-linkage payload phase (the other frame ordering the
  // primary test does not cover). The withholding and the no-hang guarantee must
  // hold in this permutation too.
  const { receiver, helper, helperInbound } = await runOneSidedSinglePass({
    helperDiscloses: false,
    helperIsInitiator: true,
  });

  expect(receiver.resolvedRole).toBe("receiver");
  expect(helper.resolvedRole).toBe("sender");
  expect(receiver.associationTable?.[0]).toHaveLength(2);
  expect(helper.associationTable).toBeUndefined();
  expect(helperInbound.some(isResolvedTable)).toBe(false);
});

test("single-pass one-sided, payload-disclosing helper still receives its table at the wire", async () => {
  // The other side of the gate: a non-receiving helper that DOES disclose payload
  // needs its matched rows to build the enrichment it sends, so the table is NOT
  // withheld -- its process receives the association-table frame. Asserted at the
  // wire (the frame arrives), not merely inferred from the receiver's payload.
  const { receiver, helper, helperInbound } = await runOneSidedSinglePass({
    helperDiscloses: true,
    helperIsInitiator: false,
  });

  expect(helper.resolvedRole).toBe("sender");
  // Still gated from the emitted result -- the helper is not entitled to output.
  expect(helper.associationTable).toBeUndefined();
  // The receiver gets the helper's disclosed payload for the matched rows...
  expect(receiver.partnerPayload.columns).toEqual(["note"]);
  // ...which is only possible because the helper received its association-table half:
  // the table frame (the only Array-shaped frame) DID reach the helper's process.
  expect(helperInbound.some(isResolvedTable)).toBe(true);
});

test("withheld-shaped agreed terms outrank an advertised disclosure", async () => {
  // The receiver's suppression binds to the agreed terms, not to what the sender
  // asserts about itself: a helper whose terms declare `payload.send: []`, mirrored
  // by the receiver's `payload.receive: []`, is bound to disclosing no column, so a
  // build advertising `disclosesPayload` true against those terms is still sent no
  // association-table half.
  const { receiver, helper, helperInbound } = await runOneSidedSinglePass({
    helperDiscloses: false,
    helperIsInitiator: false,
    helperPayload: { send: [] },
    receiverPayload: { receive: [] },
    advertiseHelperDisclosure: true,
  });

  expect(receiver.resolvedRole).toBe("receiver");
  expect(helper.resolvedRole).toBe("sender");
  expect(receiver.associationTable?.[0]).toHaveLength(2);
  expect(helperInbound.some(isResolvedTable)).toBe(false);
});

test("disclosing agreed terms still deliver the helper its half", async () => {
  // The other side of the same cross-check: agreed terms declaring the helper's
  // `payload.send`, mirrored by the receiver's `payload.receive`, bind it to
  // disclosing that column, so it needs its matched rows and the half arrives.
  const note = [{ name: "note" }];
  const { receiver, helper, helperInbound } = await runOneSidedSinglePass({
    helperDiscloses: true,
    helperIsInitiator: false,
    helperPayload: { send: note },
    receiverPayload: { receive: note },
  });

  expect(helper.resolvedRole).toBe("sender");
  expect(receiver.partnerPayload.columns).toEqual(["note"]);
  expect(helperInbound.some(isResolvedTable)).toBe(true);
});

test("a withheld-shaped payload.send outranks the flag on a lazy receiver", async () => {
  // The suppressed half of the same cross-check, on the pair the compatibility
  // check leaves lazy: the helper's terms declare `payload.send: []` while the
  // receiver declares no `payload.receive` at all, so the helper is bound to
  // disclosing no column by its own document, and a build advertising
  // `disclosesPayload` true against it is still sent no association-table half.
  const { receiver, helper, helperInbound } = await runOneSidedSinglePass({
    helperDiscloses: false,
    helperIsInitiator: false,
    helperPayload: { send: [] },
    advertiseHelperDisclosure: true,
  });

  expect(receiver.resolvedRole).toBe("receiver");
  expect(helper.resolvedRole).toBe("sender");
  expect(receiver.associationTable?.[0]).toHaveLength(2);
  expect(helperInbound.some(isResolvedTable)).toBe(false);
});

test("a disclosure an empty receive list contradicts is refused at the terms exchange", async () => {
  // The honest misconfiguration the binding must not silence: the helper's
  // metadata transmits `note` while its terms author no `payload.send` (the
  // guided and default paths author none), and the receiver declares an empty
  // `payload.receive`. The helper states the send set its metadata discloses
  // at the terms exchange, so the compatibility check holds the receive
  // against it and both parties stop there, before any association-table
  // frame reaches the helper.
  const { receiver, helper, helperInbound } = await settleOneSidedSinglePass({
    helperDiscloses: true,
    helperIsInitiator: false,
    receiverPayload: { receive: [] },
  });

  expect(helper.status).toBe("rejected");
  expect(receiver.status).toBe("rejected");
  const reasons = [helper, receiver].map(
    (outcome) => ((outcome as PromiseRejectedResult).reason as Error).message,
  );
  expect(reasons.some((m) => m.includes("remove payload.receive"))).toBe(true);
  expect(helperInbound.some(isResolvedTable)).toBe(false);
});

test("an asserted disclosure against terms stating no send set is refused", async () => {
  // A modified helper build states no `payload.send` and advertises a
  // disclosure, or leaves the flag out, against a receiver declaring an empty
  // `payload.receive`. The compatibility check passes that pair -- it holds the
  // receive against the DECLARED send -- so the contradiction is between the
  // agreed terms and the helper's assertion, and the receiver refuses it before
  // any association-table frame moves.
  for (const helperIsInitiator of [false, true])
    for (const advertiseHelperDisclosure of [true, "omitted"] as const) {
      const { receiver, helperInbound } = await settleOneSidedSinglePass({
        helperDiscloses: false,
        helperIsInitiator,
        receiverPayload: { receive: [] },
        advertiseHelperDisclosure,
        helperStatesNoSend: true,
      });

      expect(receiver.status).toBe("rejected");
      const reason = (receiver as PromiseRejectedResult).reason as Error;
      expect(reason).toBeInstanceOf(PayloadDisclosureDivergenceError);
      expect(reason.message).toContain("empty payload.receive");
      expect(reason.message).toContain("is set to send payload columns");
      expect(helperInbound.some(isResolvedTable)).toBe(false);
    }
});

// Every value a helper's flag can have, in both handshake roles.
const ADVERTISED_IN_EACH_ROLE = ([true, false, "omitted"] as const).flatMap(
  (advertised) =>
    (["responder", "initiator"] as const).map((helperRole) => ({
      advertised,
      helperRole,
    })),
);

test.for(
  ADVERTISED_IN_EACH_ROLE.flatMap((shape) =>
    (["no payload.send", "an empty payload.send"] as const).flatMap((stated) =>
      (["one-off", "recurring"] as const).map((run) => ({
        ...shape,
        stated,
        run,
      })),
    ),
  ),
)(
  "a helper stating $stated is not sent its half: flag $advertised, $helperRole, $run run",
  async ({ advertised, helperRole, stated, run }) => {
    const filled: Array<ReadonlyArray<string>> = [];
    const shapes: Array<ResolvedRunShape> = [];
    const { receiver, helper, helperInbound } = await runOneSidedSinglePass({
      helperDiscloses: false,
      helperIsInitiator: helperRole === "initiator",
      advertiseHelperDisclosure: advertised,
      helperReadsPastTable: true,
      ...(stated === "no payload.send"
        ? { helperStatesNoSend: true }
        : { helperPayload: { send: [] } }),
      receiverOptions: {
        onProtocolConfirmed: (_terms, _role, shape) => {
          shapes.push(shape);
        },
        ...(run === "recurring"
          ? {
              onPayloadReceiveFilled: (columns) => {
                filled.push(columns);
              },
            }
          : {}),
      },
    });

    expect(helperInbound.some(isResolvedTable)).toBe(false);
    expect(receiver.resolvedRole).toBe("receiver");
    expect(helper.resolvedRole).toBe("sender");
    expect(receiver.associationTable?.[0]).toHaveLength(2);
    expect(receiver.partnerPayload.columns).toEqual([]);
    // What the front ends read of the run agrees with what was sent.
    expect(
      shapes.map((shape) => shape.partnerAssociationTableWithheld),
    ).toEqual([true]);
    expect(filled).toEqual(run === "recurring" ? [[]] : []);
  },
);

test.for(ADVERTISED_IN_EACH_ROLE)(
  "a helper stating a column gets its half and the column arrives: flag $advertised, $helperRole",
  async ({ advertised, helperRole }) => {
    const { receiver, helper, helperInbound } = await runOneSidedSinglePass({
      helperDiscloses: true,
      helperIsInitiator: helperRole === "initiator",
      advertiseHelperDisclosure: advertised,
    });

    expect(helper.resolvedRole).toBe("sender");
    expect(helperInbound.some(isResolvedTable)).toBe(true);
    expect(receiver.partnerPayload.columns).toEqual(["note"]);
    expect(sortByIndex(receiver.partnerPayload)).toEqual([
      { idx: 2, row: ["h-c"] },
      { idx: 3, row: ["h-e"] },
    ]);
  },
);

test("a run set to send a column the helper's terms do not state does not complete", async () => {
  // The stated limit in docs/spec/PROTOCOL.md: a modified helper set to send a
  // column its terms leave out waits for a half the receiver withholds, and
  // the terms exchange refuses neither.
  for (const helperIsInitiator of [false, true]) {
    const { receiver, helper, helperInbound } = await settleOneSidedSinglePass({
      helperDiscloses: true,
      helperIsInitiator,
      helperStatesNoSend: true,
      inactivityTimeoutMs: 2000,
    });

    expect(helperInbound.some(isResolvedTable)).toBe(false);
    expect(receiver.status).toBe("rejected");
    expect(helper.status).toBe("rejected");
    // As the responder the helper reads the receiver's payload message where
    // it awaits its half and fails on it, so the receiver is the one waiting.
    const waiting = helperIsInitiator ? helper : receiver;
    expect(
      failureCauseOf((waiting as PromiseRejectedResult).reason)?.kind,
    ).toBe("inactivity-limit-reached");
    if (!helperIsInitiator)
      expect((helper as PromiseRejectedResult).reason).toMatchObject({
        message: expect.stringContaining("inbound resolved association table"),
      });
  }
});

test("a column the helper's terms do not state is refused when it arrives", async () => {
  // The same helper, sending without waiting for its half. The rows it picks
  // are the ones a conforming run of the same data hands it, so the refusal
  // rests on the column alone.
  const conforming = await runOneSidedSinglePass({
    helperDiscloses: true,
    helperIsInitiator: false,
  });
  const table = conforming.helperInbound.find(isResolvedTable);
  for (const helperIsInitiator of [false, true]) {
    const { receiver, helperInbound } = await settleOneSidedSinglePass({
      helperDiscloses: true,
      helperIsInitiator,
      helperStatesNoSend: true,
      helperSuppliesOwnTable: table,
      inactivityTimeoutMs: 1000,
    });

    expect(helperInbound.some(isResolvedTable)).toBe(false);
    expect(receiver.status).toBe("rejected");
    expect((receiver as PromiseRejectedResult).reason).toMatchObject({
      message: expect.stringContaining(
        "the columns the partner sent differ from the columns the agreed " +
          "linkage terms state it sends",
      ),
    });
  }
});

test("a helper owed no result may declare an empty payload.receive", async () => {
  // The direction that can move nothing must not refuse. The helper is
  // entitled to no output, so the send gate transmits it no column whatever
  // the receiver's own metadata holds -- and here that metadata does transmit
  // `note`, while the helper declares the empty `payload.receive` the schema
  // requires of a party expecting none. There is nothing for that declaration
  // to contradict, so the run completes and the helper's own `note` reaches
  // the receiver, on either strategy.
  for (const strategy of ["single-pass", "cascade"] as const) {
    const { receiver, helper, helperInbound } = await runOneSidedSinglePass({
      strategy,
      helperDiscloses: true,
      receiverDiscloses: true,
      helperIsInitiator: false,
      helperPayload: { receive: [] },
    });

    expect(helper.resolvedRole).toBe("sender");
    expect(receiver.partnerPayload.columns).toEqual(["note"]);
    // And nothing came back the other way: the helper is owed no result, so
    // the receiver's own disclosed column is never transmitted to it.
    expect(helper.partnerPayload.columns).toEqual([]);
    // Under single-pass the helper still receives its association-table half,
    // which is what building the payload above takes.
    if (strategy === "single-pass")
      expect(helperInbound.some(isResolvedTable)).toBe(true);
  }
});

test("the mirrored declaration on the party owed the result still refuses", async () => {
  // The same two parties with the empty declaration on the other document.
  // The RECEIVER is entitled to output, so the helper's disclosure has
  // somewhere to move and `payload.receive: []` on the party that would
  // receive it contradicts the send set the helper states. Both parties
  // refuse, and neither an association table nor a payload frame reaches
  // either of them.
  const { receiver, helper, helperInbound, receiverInbound } =
    await settleOneSidedSinglePass({
      helperDiscloses: true,
      receiverDiscloses: true,
      helperIsInitiator: false,
      receiverPayload: { receive: [] },
    });

  for (const outcome of [helper, receiver])
    expect(outcome.status).toBe("rejected");
  for (const inbound of [helperInbound, receiverInbound]) {
    expect(inbound.some(isResolvedTable)).toBe(false);
    expect(
      inbound.some(
        (f) => typeof f === "object" && f !== null && "hasData" in f,
      ),
    ).toBe(false);
  }
});

test("a one-sided divergence refusal aborts the party still waiting", async () => {
  // A modified helper whose advertisement diverges from its own metadata: the
  // metadata transmits nothing and its terms frame states no send set, while
  // the frame stamps `disclosesPayload` true, against a receiver declaring an
  // empty `payload.receive`. The two roles read different assertions -- the
  // helper its metadata, the receiver the flag -- so only the receiver
  // refuses, and the helper would otherwise sit on the pipe awaiting a
  // linkage frame the receiver never sends. The abort the refusal sends first
  // is what ends that wait.
  const { receiver, helper, helperInbound, receiverInbound } =
    await settleOneSidedSinglePass({
      helperDiscloses: false,
      helperIsInitiator: false,
      receiverPayload: { receive: [] },
      advertiseHelperDisclosure: true,
      helperStatesNoSend: true,
    });

  expect(receiver.status).toBe("rejected");
  expect((receiver as PromiseRejectedResult).reason).toBeInstanceOf(
    PayloadDisclosureDivergenceError,
  );
  // Settled at all, rather than parked until the suite's own timeout: the pipe
  // arms no inactivity deadline, so without the abort frame this helper never
  // returns and the test fails by timing out.
  expect(helper.status).toBe("rejected");
  expect(helperInbound).toContainEqual(PAYLOAD_DISCLOSURE_ABORT_FRAME);
  // The helper reads that frame parked at its PSI binary boundary, which
  // classifies it: the run ends naming the partner's termination rather than
  // on a decode message, and holds none of the reason the refusing side has.
  const helperReason = (helper as PromiseRejectedResult).reason as Error;
  expect(helperReason).toBeInstanceOf(PeerAbortError);
  expect(helperReason.message).toMatch(/Contact them; if their run failed/);
  expect(helperReason.message).not.toContain("payload disclosure");
  // Neither the association table (the only Array-shaped frame) nor a payload
  // frame moved in either direction before the refusal.
  for (const inbound of [helperInbound, receiverInbound]) {
    expect(inbound.some(isResolvedTable)).toBe(false);
    expect(
      inbound.some(
        (f) => typeof f === "object" && f !== null && "hasData" in f,
      ),
    ).toBe(false);
  }
});

test("the divergence refusal takes no message argument", () => {
  // Structural rather than asserted: with no parameter to pass, no call site
  // can interpolate a value read off either agreed document into the message
  // the operator is shown.
  expect(PayloadDisclosureDivergenceError.length).toBe(0);
});

interface TwoSidedOptions {
  strategy: LinkageStrategy;
  initiatorRows: typeof serverRows;
  responderRows: typeof serverRows;
  initiatorPayload?: Payload;
}

// Each party's outcome, every frame it put on the wire, and whatever was left
// unread in its inbound queue when both runs settled.
interface SettledTwoSided {
  initiator: PromiseSettledResult<ExchangeResult>;
  responder: PromiseSettledResult<ExchangeResult>;
  initiatorSent: Array<unknown>;
  responderSent: Array<unknown>;
  initiatorUnread: Array<unknown>;
  responderUnread: Array<unknown>;
}

// Everything left in a party's inbound queue once both runs have settled:
// what the peer put on the wire and this party never read. A frame the pipe
// already delivered resolves synchronously, so the bound below only decides
// how long the drain waits before concluding the queue is empty -- no
// assertion turns on its size.
const DRAINED_QUEUE_TIMEOUT_MS = 100;

async function drainInbound(conn: MessageConnection): Promise<Array<unknown>> {
  const frames: Array<unknown> = [];
  for (;;) {
    try {
      frames.push(await conn.receive(DRAINED_QUEUE_TIMEOUT_MS));
    } catch {
      return frames;
    }
  }
}

// Run a TWO-SIDED exchange (both parties expect output and share it, both
// datasets transmitting `note`) end to end, capturing every frame each party
// puts on the wire and draining what neither read. Row counts are set per
// party because role resolution follows the declared counts here -- the
// smaller dataset takes the PSI receiver seat -- which is how a test flips
// which seat a party's own declaration is held on.
async function settleTwoSided(opts: TwoSidedOptions): Promise<SettledTwoSided> {
  const [connInitiator, connResponder] = createMessagePipe();
  const initiatorSent: Array<unknown> = [];
  const responderSent: Array<unknown> = [];
  const capturing = (
    conn: MessageConnection,
    sent: Array<unknown>,
  ): MessageConnection => ({
    send: (m: unknown) => {
      sent.push(m);
      return conn.send(m);
    },
    receive: (timeoutMs?: number) => conn.receive(timeoutMs),
    close: () => conn.close(),
    setInboundFrameCap: conn.setInboundFrameCap?.bind(conn),
  });
  const prepare = (
    identity: string,
    rows: typeof serverRows,
    payload?: Payload,
  ) =>
    prepared(identity, rows, {
      ...withSentNote,
      terms: {
        linkageStrategy: opts.strategy,
        ...(payload !== undefined ? { payload } : {}),
      },
    });

  const [initiator, responder] = await Promise.allSettled([
    runExchange(
      capturing(connInitiator, initiatorSent),
      "initiator",
      prepare("Initiator Co", opts.initiatorRows, opts.initiatorPayload),
      { psiLibrary },
    ),
    runExchange(
      capturing(connResponder, responderSent),
      "responder",
      prepare("Responder Co", opts.responderRows),
      { psiLibrary },
    ),
  ]);
  return {
    initiator,
    responder,
    initiatorSent,
    responderSent,
    initiatorUnread: await drainInbound(connInitiator),
    responderUnread: await drainInbound(connResponder),
  };
}

// Whether a frame belongs to the terms exchange -- the terms themselves, or a
// bare decision frame. Every other frame kind the run sends (the PSI rounds,
// the association table, the payload) fails this, so asserting it over
// everything a party sent is the wire-level reading of "refused before any
// linkage round, association table or payload moved".
const isTermsOrDecisionFrame = (m: unknown): boolean =>
  typeof m === "object" && m !== null && (isTermsFrame(m) || "decision" in m);

function expectRefusedAtTermsExchange(settled: SettledTwoSided): void {
  const reasons = [settled.initiator, settled.responder].map((outcome) => {
    expect(outcome.status).toBe("rejected");
    return ((outcome as PromiseRejectedResult).reason as Error).message;
  });
  expect(reasons.some((m) => m.includes("remove payload.receive"))).toBe(true);
  for (const sent of [settled.initiatorSent, settled.responderSent])
    expect(sent.every(isTermsOrDecisionFrame)).toBe(true);
}

test("an empty receive list refuses the partner's disclosure on either seat", async () => {
  // The seat a party is given follows the declared record counts, which no
  // operator chooses. Two-sided single-pass, both parties' metadata
  // transmitting `note` and neither authoring a `payload.send`: the initiator
  // declares an empty `payload.receive`, so the send set the responder states
  // contradicts it. The same pair runs on both seatings -- the declaring party
  // on the smaller dataset (PSI receiver) and on the larger one (PSI sender) --
  // and each is paired with the control that declares no `payload.receive`,
  // which completes and hands that party the very column the declaration
  // refuses. Both seatings must refuse identically.
  for (const [initiatorRows, responderRows, seat] of [
    [clientRows, serverRows, "receiver"],
    [serverRows, clientRows, "sender"],
  ] as const) {
    const control = await settleTwoSided({
      strategy: "single-pass",
      initiatorRows,
      responderRows,
    });
    expect(control.initiator.status).toBe("fulfilled");
    const completed = (
      control.initiator as PromiseFulfilledResult<ExchangeResult>
    ).value;
    expect(completed.resolvedRole).toBe(seat);
    expect(completed.partnerPayload.columns).toEqual(["note"]);

    expectRefusedAtTermsExchange(
      await settleTwoSided({
        strategy: "single-pass",
        initiatorRows,
        responderRows,
        initiatorPayload: { receive: [] },
      }),
    );
  }
});

test("an empty receive list refuses under cascade too, before the first round", async () => {
  // The refusal reads what the terms state, not what a frame holds, so it
  // binds a strategy with no association-table frame to withhold. The
  // same pair as above under `cascade`: both parties refuse, and neither sends
  // a PSI round frame.
  expectRefusedAtTermsExchange(
    await settleTwoSided({
      strategy: "cascade",
      initiatorRows: clientRows,
      responderRows: serverRows,
      initiatorPayload: { receive: [] },
    }),
  );
});

// Every `payload` shape the per-direction resolution reads differently:
// absent, an empty dictionary, and each direction declared present-and-empty
// or present-with-a-column, alone and paired.
const PAYLOAD_SHAPES: ReadonlyArray<Payload | undefined> = [
  undefined,
  {},
  { send: [] },
  { receive: [] },
  { send: [], receive: [] },
  { send: [{ name: "note" }] },
  { receive: [{ name: "note" }] },
];

// The output entitlements two agreed documents can hold: each party's
// `expectsOutput` equals the other's `shareWithPartner`, which is what
// validateCompatibility holds them to, and the pair where neither expects
// output is the one it refuses outright.
const COMPATIBLE_OUTPUT_PAIRS: ReadonlyArray<readonly [Output, Output]> = [
  [
    { expectsOutput: true, shareWithPartner: true },
    { expectsOutput: true, shareWithPartner: true },
  ],
  [
    { expectsOutput: true, shareWithPartner: false },
    { expectsOutput: false, shareWithPartner: true },
  ],
  [
    { expectsOutput: false, shareWithPartner: true },
    { expectsOutput: true, shareWithPartner: false },
  ],
];

const matrixTerms = (
  output: Output,
  payload: Payload | undefined,
): LinkageTerms => ({
  ...firstNameTerms,
  linkageStrategy: "single-pass",
  identity: "Matrix Co",
  output,
  ...(payload !== undefined ? { payload } : {}),
});

// One direction's verdict with a refusal as a value, so a sweep can compare
// the two parties' readings of the same direction rather than one throw.
type DirectionOutcome = boolean | "refused";

const settleDirection = (
  asserts: boolean,
  disclosingTerms: LinkageTerms,
  receivingTerms: LinkageTerms,
): DirectionOutcome => {
  try {
    return resolveDirectionDisclosesPayload(
      asserts,
      disclosingTerms,
      receivingTerms,
    );
  } catch {
    return "refused";
  }
};

const settleBothDirections = (
  localAsserts: boolean,
  localTerms: LinkageTerms,
  partnerAsserts: boolean,
  partnerTerms: LinkageTerms,
): PayloadDisclosureDirections | "refused" => {
  try {
    return resolveBothDirectionsDisclosePayload(
      localAsserts,
      localTerms,
      partnerAsserts,
      partnerTerms,
    );
  } catch {
    return "refused";
  }
};

test("both parties resolve every direction of every conforming pair alike", () => {
  // A conforming party advertises exactly what its own metadata discloses, so
  // the two parties hold the same four inputs up to swapping local and
  // partner. Each party's own outbound direction must then equal the other's
  // reading of that same direction -- a refusal included -- or a receiver's
  // suppression and a sender's skip could disagree over a frame one of them
  // sends and the other never awaits. Swept over every declaration shape,
  // assertion and entitlement rather than sampled: nothing in the shape of
  // the resolution keeps a later refactor symmetric.
  let pairs = 0;
  for (const [localOutput, partnerOutput] of COMPATIBLE_OUTPUT_PAIRS)
    for (const localPayload of PAYLOAD_SHAPES)
      for (const partnerPayload of PAYLOAD_SHAPES)
        for (const localAsserts of [false, true])
          for (const partnerAsserts of [false, true]) {
            ++pairs;
            const localTerms = matrixTerms(localOutput, localPayload);
            const partnerTerms = matrixTerms(partnerOutput, partnerPayload);
            const localToPartner = settleDirection(
              localAsserts,
              localTerms,
              partnerTerms,
            );
            const partnerToLocal = settleDirection(
              partnerAsserts,
              partnerTerms,
              localTerms,
            );
            const pair = JSON.stringify({
              localOutput,
              localPayload,
              localAsserts,
              partnerOutput,
              partnerPayload,
              partnerAsserts,
            });

            // A direction whose receiving party is owed no result moves no
            // payload, so it resolves to no disclosure and never refuses.
            if (!partnerOutput.expectsOutput)
              expect(localToPartner, pair).toBe(false);
            if (!localOutput.expectsOutput)
              expect(partnerToLocal, pair).toBe(false);

            const local = settleBothDirections(
              localAsserts,
              localTerms,
              partnerAsserts,
              partnerTerms,
            );
            const partner = settleBothDirections(
              partnerAsserts,
              partnerTerms,
              localAsserts,
              localTerms,
            );
            if (localToPartner === "refused" || partnerToLocal === "refused") {
              expect(local, pair).toBe("refused");
              expect(partner, pair).toBe("refused");
              continue;
            }
            expect(local, pair).toEqual({ localToPartner, partnerToLocal });
            expect(partner, pair).toEqual({
              localToPartner: partnerToLocal,
              partnerToLocal: localToPartner,
            });
          }
  expect(pairs).toBe(
    COMPATIBLE_OUTPUT_PAIRS.length * PAYLOAD_SHAPES.length ** 2 * 4,
  );
});

test("the stated columns alone decide a direction that is not refused", () => {
  // The assertion can refuse a direction and never decides one, so either
  // value resolves to whether the disclosing party's `payload.send` names a
  // column, over every declaration shape and entitlement.
  for (const [disclosingOutput, receivingOutput] of COMPATIBLE_OUTPUT_PAIRS)
    for (const disclosingPayload of PAYLOAD_SHAPES)
      for (const receivingPayload of PAYLOAD_SHAPES)
        for (const asserts of [false, true]) {
          const outcome = settleDirection(
            asserts,
            matrixTerms(disclosingOutput, disclosingPayload),
            matrixTerms(receivingOutput, receivingPayload),
          );
          if (outcome === "refused") {
            expect(asserts).toBe(true);
            expect(receivingPayload?.receive).toEqual([]);
            continue;
          }
          expect(
            outcome,
            JSON.stringify({ disclosingPayload, receivingPayload, asserts }),
          ).toBe(
            receivingOutput.expectsOutput &&
              (disclosingPayload?.send ?? []).length > 0,
          );
        }
});
