import { afterEach, expect, test, vi } from "vitest";

import PSI from "@openmined/psi.js";

import {
  connectionEndReader,
  createMessagePipe,
  type MessageConnection,
} from "@alcove/connection/messageConnection";
import {
  buildRoundSet,
  groupDuplicatesAndRemoveUndefineds,
  removeDuplicatesAndUndefineds,
} from "../src/roundSet.ts";
import { linkViaPSI } from "../src/cascadeLink.ts";
import { linkViaSinglePassPSI } from "../src/singlePassLink.ts";
import {
  assertRoundDiagonalClosure,
  roundDiagonalClosureSteps,
} from "../src/entityClosure.ts";
import {
  MatchedValues,
  replaySinglePassCascade,
  singlePassCascadeReplaySteps,
} from "../src/internal/singlePassReplay.ts";
import { resolveRunGroupedReturn } from "../src/internal/partnerIndices.ts";
import { PSIParticipant } from "../src/participant.ts";
import { RETURNED_ELEMENT_LAYOUT } from "../src/uint32ListParts.ts";
import {
  partFrame,
  readPartFrame,
} from "../src/testing/matchedListPartFrames.ts";
import {
  resolveRoundCandidatePairs,
  roundCandidatePairSweep,
} from "../src/internal/roundResolution.ts";
import {
  EVENT_LOOP_HOLD_MS,
  EventLoopPacer,
  PACED_STRETCH_RECORDS,
  runPaced,
  runUnpaced,
  type PaceableSteps,
} from "@alcove/large-collections/eventLoop";
import { mulberry32 } from "@alcove/testkit/mulberry32";
import { makeParticipant } from "../src/testing/psiRuns.ts";
import { sortAssociationTable } from "../src/testing/associationTableOrder.ts";
import { UNBOUNDED_PSI_ELEMENTS } from "../src/testing/psiElementBounds.ts";
import { fanOutFreeBounds } from "../src/testing/singlePassBounds.ts";

import type { KeyCandidates } from "@alcove/linkage-terms/fanOutFunctions";
import type { AssociationTable } from "@alcove/linkage-terms/associationTable";
import type { EntityClusterSummary } from "../src/entityClosure.ts";
import type { LinkageCardinality } from "@alcove/linkage-terms/linkageTermsPolicy";

// Both strategies resolve their matches on an open connection, on the thread
// whose event loop answers the transport's liveness checks. These hold the
// passes over records and pairs to yielding as they go, and to the results the
// unpaced forms give.

afterEach(() => {
  vi.restoreAllMocks();
});

// Every reading of the clock is a full hold later than the one before, so a
// pacer is due each time it is asked.
function everyPacerReadingIsDue(): void {
  let now = performance.now();
  vi.spyOn(performance, "now").mockImplementation(
    () => (now += EVENT_LOOP_HOLD_MS),
  );
}

const read = (value: KeyCandidates): KeyCandidates => value;

const ROWS: Array<KeyCandidates> = [
  "a",
  undefined,
  "b",
  new Set(["c", "a"]),
  "",
  "b",
  new Set(["d", "d2"]),
  "e",
];

test.each([
  { permutation: undefined },
  { permutation: [3, 5, 8, 13, 21, 34, 55, 89] },
])(
  "a round's set built in paced stretches is the unpaced set (permutation $permutation)",
  async ({ permutation }) => {
    const dropped = await buildRoundSet(ROWS, read, false, permutation);
    const [values, rows] = removeDuplicatesAndUndefineds(ROWS, permutation);
    expect(dropped).toStrictEqual({ set: [values, { rows }], rowCount: 8 });

    const kept = await buildRoundSet(ROWS, read, true, permutation);
    expect(kept).toStrictEqual({
      set: groupDuplicatesAndRemoveUndefineds(ROWS, permutation),
      rowCount: 8,
    });
  },
);

test("the event loop runs while a round's set is built", async () => {
  const stretches = 3;
  let turns = 0;
  const timer = setInterval(() => ++turns, 0);
  const turnsAtStretch: Array<number> = [];
  function* rows(): Generator<KeyCandidates> {
    for (let i = 0; i < stretches * PACED_STRETCH_RECORDS; ++i) {
      if (i % PACED_STRETCH_RECORDS === 0) {
        turnsAtStretch.push(turns);
        const until = performance.now() + EVENT_LOOP_HOLD_MS;
        while (performance.now() < until);
      }
      yield `value ${i}`;
    }
  }
  try {
    const { rowCount } = await buildRoundSet(rows(), read, false);
    expect(rowCount).toBe(stretches * PACED_STRETCH_RECORDS);
  } finally {
    clearInterval(timer);
  }
  expect(turnsAtStretch).toHaveLength(stretches);
  for (let s = 1; s < stretches; ++s)
    expect(turnsAtStretch[s]).toBeGreaterThan(turnsAtStretch[s - 1]);
});

test("a pacer yields only once its hold has passed", async () => {
  let turns = 0;
  const timer = setInterval(() => ++turns, 0);
  try {
    const pacer = new EventLoopPacer();
    await pacer.yieldWhenDue();
    expect(turns).toBe(0);
    const until = performance.now() + EVENT_LOOP_HOLD_MS;
    while (performance.now() < until);
    await pacer.yieldWhenDue();
    expect(turns).toBeGreaterThan(0);
  } finally {
    clearInterval(timer);
  }
});

test("the paced sweep resolves a round as the unpaced sweep does", async () => {
  const pairs = 3 * PACED_STRETCH_RECORDS + 7;
  const senderRanks = Array.from({ length: pairs }, (_, i) => i >> 1);
  const receiverRanks = Array.from({ length: pairs }, (_, i) => (i * 7) % 911);
  const acceptance = { senderAcceptsOnce: true, receiverAcceptsOnce: true };
  everyPacerReadingIsDue();
  const yieldWhenDue = vi.spyOn(EventLoopPacer.prototype, "yieldWhenDue");
  const paced = await runPaced(
    roundCandidatePairSweep(senderRanks, receiverRanks, acceptance),
    new EventLoopPacer(),
  );
  // Every step the sweep yields is a point the pacer is asked at, and there is
  // at least one in each stretch of each pass over the pairs.
  let steps = 0;
  const sweep = roundCandidatePairSweep(senderRanks, receiverRanks, acceptance);
  while (!sweep.next().done) ++steps;
  expect(yieldWhenDue).toHaveBeenCalledTimes(steps);
  expect(steps).toBeGreaterThanOrEqual(
    Math.floor(pairs / PACED_STRETCH_RECORDS) * 2,
  );
  expect(paced).toStrictEqual(
    resolveRoundCandidatePairs(senderRanks, receiverRanks, acceptance),
  );
  expect(
    runUnpaced(roundCandidatePairSweep(senderRanks, receiverRanks, acceptance)),
  ).toStrictEqual(paced);
});

test(
  "every pass of a cascade round over its records yields as it goes",
  {
    timeout: 60_000,
  },
  async () => {
    const psiLibrary = await PSI();
    const stretches = 2;
    const rows = stretches * PACED_STRETCH_RECORDS;
    const values = [Array.from({ length: rows }, (_, i) => `value ${i}`)];
    const [starterConn, joinerConn] = createMessagePipe();
    const participant = (role: "starter" | "joiner"): PSIParticipant =>
      new PSIParticipant(
        role,
        psiLibrary,
        { role, verbose: -1 },
        UNBOUNDED_PSI_ELEMENTS,
      );
    const yieldWhenDue = vi.spyOn(EventLoopPacer.prototype, "yieldWhenDue");

    const [starter, joiner] = await Promise.all([
      linkViaPSI(
        { cardinality: "one-to-one" },
        participant("starter"),
        starterConn,
        values,
        fanOutFreeBounds(1, rows),
        -1,
      ),
      linkViaPSI(
        { cardinality: "one-to-one" },
        participant("joiner"),
        joinerConn,
        values,
        fanOutFreeBounds(1, rows),
        -1,
      ),
    ]);

    const identity = Array.from({ length: rows }, (_, i) => i);
    expect(sortAssociationTable(starter)).toStrictEqual([identity, identity]);
    expect(sortAssociationTable(joiner, true)).toStrictEqual([
      identity,
      identity,
    ]);
    // Each party's round asks its pacer once a stretch in at least eleven
    // passes over the round's records: the set build, the candidate-pair pass,
    // the groupings of the matches, the sweep, the two position-set
    // derivations, and the passes that record the accepted pairs.
    const passes = 11;
    expect(yieldWhenDue.mock.calls.length).toBeGreaterThanOrEqual(
      2 * passes * stretches,
    );
  },
);

test("a pacer throws what it stops on, at its next yield and not before", async () => {
  const stop = new Error("the connection ended");
  let stopReason: Error | undefined = undefined;
  everyPacerReadingIsDue();
  const pacer = new EventLoopPacer(() => stopReason);
  await pacer.yieldWhenDue();
  stopReason = stop;
  await expect(pacer.yieldWhenDue()).rejects.toBe(stop);
});

test("a round's set build stops within a stretch once its connection has ended", async () => {
  everyPacerReadingIsDue();
  const [conn, peer] = createMessagePipe();
  let rowsRead = 0;
  function* rows(): Generator<KeyCandidates> {
    for (let i = 0; i < 10 * PACED_STRETCH_RECORDS; ++i) {
      ++rowsRead;
      if (i === PACED_STRETCH_RECORDS) void peer.close();
      yield `value ${i}`;
    }
  }
  const build = buildRoundSet(
    rows(),
    read,
    false,
    undefined,
    new EventLoopPacer(connectionEndReader(conn)),
  );
  await expect(build).rejects.toMatchObject({ kind: "transport" });
  expect(rowsRead).toBeLessThanOrEqual(3 * PACED_STRETCH_RECORDS);
});

// One key whose candidate pairs form one chain of 2 * rows - 1 pairs: sender
// row `i` pairs with receiver rows `rows - 1 - i` and `rows - 2 - i`, each pair
// through a value of its own. Accepting the one largest pairing takes a search
// along the chain for each pair it discards.
function chainKeys(rows: number): {
  sender: Array<Set<string>>;
  receiver: Array<Set<string>>;
} {
  const sender = Array.from({ length: rows }, () => new Set<string>());
  const receiver = Array.from({ length: rows }, () => new Set<string>());
  for (let i = 0; i < rows; ++i)
    for (const row of [rows - 1 - i, rows - 2 - i]) {
      if (row < 0) continue;
      sender[i].add(`${i} with ${row}`);
      receiver[row].add(`${i} with ${row}`);
    }
  return { sender, receiver };
}

// Many records and few pairs: every row of both parties holds one shared value,
// which a round drops, but for a few rows that pair one to one.
const SPARSE_STRETCHES = 10;
const SPARSE_PAIRS = 5;
function sparseKeys(): {
  sender: Array<string>;
  receiver: Array<string>;
  senderRows: Array<number>;
  receiverRows: Array<number>;
} {
  const rows = SPARSE_STRETCHES * PACED_STRETCH_RECORDS;
  const sender = Array.from({ length: rows }, () => "shared");
  const receiver = [...sender];
  const senderRows = Array.from({ length: SPARSE_PAIRS }, (_, i) => i * 1000);
  const receiverRows = senderRows.map((row) => row + 1);
  for (const [i, row] of senderRows.entries()) {
    sender[row] = `value ${i}`;
    receiver[receiverRows[i]] = `value ${i}`;
  }
  return { sender, receiver, senderRows, receiverRows };
}

// Turns of the event loop since the count began.
function countTurns(): { readonly turns: number; stop: () => void } {
  const count = { turns: 0, stop: () => {} };
  const turn = () => {
    ++count.turns;
    next = setImmediate(turn);
  };
  let next = setImmediate(turn);
  count.stop = () => clearImmediate(next);
  return count;
}

// Enough pairs for every pass of the sweep to yield.
const CHAIN_ROWS = 600;

type Strategy = "single-pass" | "cascade";

interface StrategyRun {
  readonly strategy: Strategy;
  readonly cardinality?: LinkageCardinality;
  readonly sender: Array<KeyCandidates>;
  readonly receiver: Array<KeyCandidates>;
  /** Called once the receiver holds the one key's matched values. */
  readonly onReceiverMatches?: () => void;
  /** What the receiver is handed in place of each message it receives. */
  readonly alterReceived?: (message: unknown) => unknown;
  /** Called as each of the receiver's messages is sent or has arrived. */
  readonly onReceiverMessage?: () => void;
  readonly onReceiverClusters?: (summary: EntityClusterSummary) => void;
}

// One key under `strategy`: each party's table as a promise, and its end of the
// connection.
async function startRun(run: StrategyRun): Promise<{
  sender: Promise<AssociationTable>;
  receiver: Promise<AssociationTable>;
  senderConn: MessageConnection;
  receiverConn: MessageConnection;
}> {
  const library = await PSI();
  const [senderConn, receiverConn] = createMessagePipe();
  const participant = makeParticipant(library, "joiner");
  const matches =
    run.strategy === "cascade" ? "identifyIntersection" : "computeValueMatches";
  const original = participant[matches].bind(participant) as (
    ...args: Array<unknown>
  ) => Promise<AssociationTable>;
  vi.spyOn(participant, matches).mockImplementation(
    async (...args: Array<unknown>) => {
      const found = await original(...args);
      run.onReceiverMatches?.();
      return found;
    },
  );
  const observed = Object.create(receiverConn, {
    send: {
      value: (data: unknown) => {
        run.onReceiverMessage?.();
        return receiverConn.send(data);
      },
    },
    receive: {
      value: async (timeoutMs?: number) => {
        const message = await receiverConn.receive(timeoutMs);
        run.onReceiverMessage?.();
        return run.alterReceived === undefined
          ? message
          : run.alterReceived(message);
      },
    },
    terminated: { value: () => receiverConn.terminated!() },
  }) as MessageConnection;
  const cardinality = run.cardinality ?? "one-to-one";
  const link = (role: "starter" | "joiner") => {
    const joins = role === "joiner";
    const party = joins ? participant : makeParticipant(library, role);
    const conn = joins ? observed : senderConn;
    const data = [joins ? run.receiver : run.sender];
    const bounds = {
      partnerRecordCount: (joins ? run.sender : run.receiver).length,
      keyWidths: [2],
      localFanOutFactor: 1,
    };
    const clusters = joins ? run.onReceiverClusters : undefined;
    return run.strategy === "cascade"
      ? linkViaPSI(
          { cardinality },
          party,
          conn,
          data,
          bounds,
          -1,
          undefined,
          clusters,
        )
      : linkViaSinglePassPSI(
          { cardinality },
          party,
          conn,
          data,
          bounds,
          false,
          -1,
          undefined,
          clusters,
        );
  };
  return {
    sender: link("starter"),
    receiver: link("joiner"),
    senderConn,
    receiverConn,
  };
}

function stepCount(steps: PaceableSteps<unknown>): number {
  let count = 0;
  while (!steps.next().done) ++count;
  return count;
}

test("the event loop runs while a single-pass receiver resolves one long chain", async () => {
  const rows = 200;
  const loop = countTurns();
  const yieldWhenDue = vi.spyOn(EventLoopPacer.prototype, "yieldWhenDue");
  let turnsAtMatches: number | undefined;
  let turnsAtTable: number | undefined;
  try {
    const { sender, receiver } = await startRun({
      strategy: "single-pass",
      ...chainKeys(rows),
      onReceiverMatches: () => {
        everyPacerReadingIsDue();
        turnsAtMatches = loop.turns;
      },
      onReceiverMessage: () => {
        if (turnsAtMatches !== undefined) turnsAtTable ??= loop.turns;
      },
    });
    const [senderTable, receiverTable] = await Promise.all([sender, receiver]);
    const ascending = Array.from({ length: rows }, (_, i) => i);
    const facing = ascending.map((i) => rows - 1 - i);
    expect(receiverTable).toStrictEqual([ascending, facing]);
    expect(senderTable).toStrictEqual([ascending, facing]);
  } finally {
    loop.stop();
  }
  const yields = yieldWhenDue.mock.calls.length;
  expect(yields).toBeGreaterThan(10);
  expect(turnsAtTable! - turnsAtMatches!).toBeGreaterThanOrEqual(yields - 1);
});

test("the event loop runs while a single-pass receiver replays many records with few pairs", async () => {
  const { sender, receiver, senderRows, receiverRows } = sparseKeys();
  const loop = countTurns();
  let turnsAtMatches: number | undefined;
  let turnsAtTable: number | undefined;
  try {
    const run = await startRun({
      strategy: "single-pass",
      sender,
      receiver,
      onReceiverMatches: () => {
        everyPacerReadingIsDue();
        turnsAtMatches = loop.turns;
      },
      onReceiverMessage: () => {
        if (turnsAtMatches !== undefined) turnsAtTable ??= loop.turns;
      },
    });
    const [senderTable, receiverTable] = await Promise.all([
      run.sender,
      run.receiver,
    ]);
    expect(receiverTable).toStrictEqual([receiverRows, senderRows]);
    expect(senderTable).toStrictEqual([senderRows, receiverRows]);
  } finally {
    loop.stop();
  }
  // A yield in each stretch of each pass over the records: each party's build,
  // the sender's rows, and the table.
  expect(turnsAtTable! - turnsAtMatches!).toBeGreaterThanOrEqual(
    4 * SPARSE_STRETCHES - 1,
  );
});

// A receiver's own close is what Ctrl+C causes; the partner's is a transport
// failure. Either way the run ends with the connection's own error.
test.each([
  { strategy: "single-pass", shape: "one long chain", closes: "receiver" },
  { strategy: "single-pass", shape: "one long chain", closes: "sender" },
  { strategy: "single-pass", shape: "few pairs", closes: "receiver" },
  { strategy: "single-pass", shape: "few pairs", closes: "sender" },
  { strategy: "cascade", shape: "one long chain", closes: "receiver" },
  { strategy: "cascade", shape: "one long chain", closes: "sender" },
] as const)(
  "a $strategy receiver resolving $shape stops when the $closes closes the connection",
  async ({ strategy, shape, closes }) => {
    const yieldWhenDue = vi.spyOn(EventLoopPacer.prototype, "yieldWhenDue");
    let yieldsAtClose: number | undefined;
    let sentAfterMatches = false;
    let matched = false;
    const run = await startRun({
      strategy,
      ...(shape === "few pairs" ? sparseKeys() : chainKeys(200)),
      onReceiverMatches: () => {
        everyPacerReadingIsDue();
        matched = true;
        setImmediate(() => {
          yieldsAtClose = yieldWhenDue.mock.calls.length;
          void (
            closes === "receiver" ? run.receiverConn : run.senderConn
          ).close();
        });
      },
      onReceiverMessage: () => {
        if (matched) sentAfterMatches = true;
      },
    });
    const sender = run.sender.catch(() => undefined);
    const ended: unknown = await run.receiver.catch((error: unknown) => error);
    expect(ended).toBe(await run.receiverConn.terminated!());
    expect(ended).toMatchObject({
      kind: closes === "receiver" ? "closed" : "transport",
    });
    expect(sentAfterMatches).toBe(false);
    expect(yieldWhenDue.mock.calls.length - yieldsAtClose!).toBeLessThanOrEqual(
      2,
    );
    await sender;
  },
);

const cellsOf = (cells: Array<Array<number>>) => ({
  count: (row: number) => cells[row].length,
  valueAt: (row: number, k: number) => cells[row][k],
});

test("the paced single-pass replay gives the unpaced replay's tables, pair for pair", async () => {
  const rand = mulberry32(0x9a3c);
  const randomKey = (rows: number, alphabet: number) =>
    cellsOf(
      Array.from({ length: rows }, () => {
        const held = new Set<number>();
        for (let width = Math.floor(rand() * 4); width > 0; --width)
          held.add(Math.floor(rand() * alphabet));
        return [...held].sort((a, b) => a - b);
      }),
    );
  const chainOf = (rows: number) => {
    const keys = chainKeys(rows);
    const ids = new Map<string, number>();
    for (const row of keys.sender)
      for (const value of row) ids.set(value, ids.size);
    return [keys.receiver, keys.sender].map((key) =>
      cellsOf(key.map((row) => [...row].map((value) => ids.get(value)!))),
    );
  };
  const keysOf = (rows: number, alphabet: number) => [
    randomKey(rows, alphabet),
    randomKey(rows, alphabet),
  ];
  const [chainReceiver, chainSender] = chainOf(CHAIN_ROWS);
  const inputs = [
    { rows: CHAIN_ROWS, receiver: [chainReceiver], sender: [chainSender] },
    { rows: 6000, receiver: keysOf(6000, 12000), sender: keysOf(6000, 12000) },
  ];
  const ids = Array.from({ length: 12000 }, (_, k) => k);
  const matched = MatchedValues.of(ids, ids);
  everyPacerReadingIsDue();
  for (const localKeepsDuplicates of [false, true])
    for (const partnerKeepsDuplicates of [false, true])
      for (const { rows, receiver, sender } of inputs) {
        const replay: Parameters<typeof replaySinglePassCascade> = [
          receiver,
          sender,
          matched,
          rows,
          rows,
          { localKeepsDuplicates, partnerKeepsDuplicates },
        ];
        const unpaced = replaySinglePassCascade(...replay);
        expect(unpaced.table[0].length).toBeGreaterThanOrEqual(CHAIN_ROWS);
        const paced = singlePassCascadeReplaySteps(...replay);
        expect(
          stepCount(singlePassCascadeReplaySteps(...replay)),
        ).toBeGreaterThan(0);
        expect(await runPaced(paced, new EventLoopPacer())).toStrictEqual(
          unpaced,
        );
      }
});

// One value on every row of both parties: the table is every pair of rows, and
// the round one block.
const SHARED_ROWS = 50;
const SHARED_KEY = Array.from({ length: SHARED_ROWS }, () => "one value");

test("the event loop runs while a cascade's entity closure is checked", async () => {
  const loop = countTurns();
  let turnsAtLastMessage = 0;
  let turnsAtClusters: number | undefined;
  try {
    const { sender, receiver } = await startRun({
      strategy: "cascade",
      cardinality: "many-to-many",
      sender: SHARED_KEY,
      receiver: SHARED_KEY,
      onReceiverMatches: everyPacerReadingIsDue,
      onReceiverMessage: () => {
        turnsAtLastMessage = loop.turns;
      },
      onReceiverClusters: () => {
        turnsAtClusters = loop.turns;
      },
    });
    await Promise.all([sender, receiver]);
  } finally {
    loop.stop();
  }
  // At least one yield in each stretch of each of the check's passes over the
  // pairs: the clusters, the pairs' places, their rounds, their grouping, the
  // block, and the coverage.
  const stretches = Math.floor(SHARED_ROWS ** 2 / PACED_STRETCH_RECORDS);
  expect(turnsAtClusters! - turnsAtLastMessage).toBeGreaterThanOrEqual(
    6 * stretches,
  );
});

test("the check of a returned list yields in each pass over its entries", () => {
  const stretches = 3;
  const rows = stretches * PACED_STRETCH_RECORDS;
  const identity = Array.from({ length: rows }, (_, row) => row);
  const steps = stepCount(
    resolveRunGroupedReturn("client", "the list", identity, rows, {
      rounds: identity.map(() => 0),
      runLengths: identity.map(() => 1),
      ownerStarts: [...identity, rows],
      owners: identity,
    }),
  );
  // The range check, the count of the ranks, the runs, their ranks, and the
  // grouping of the rows.
  expect(steps).toBeGreaterThanOrEqual(5 * stretches);
});

test("a returned list at fault is refused as the partner's after the connection has ended", async () => {
  let altered = false;
  const run = await startRun({
    strategy: "cascade",
    cardinality: "many-to-many",
    sender: SHARED_KEY,
    receiver: SHARED_KEY,
    onReceiverMatches: everyPacerReadingIsDue,
    // The receiver sends its own returned list, then checks the one it got.
    onReceiverMessage: () => {
      if (altered) setImmediate(() => void run.receiverConn.close());
    },
    alterReceived: (message) => {
      const part = readPartFrame(message);
      if (part?.layout !== RETURNED_ELEMENT_LAYOUT) return message;
      altered = true;
      const list = part.body as Array<unknown>;
      return partFrame(
        [...list.slice(0, -1), list[0]],
        part.header,
        RETURNED_ELEMENT_LAYOUT,
      );
    },
  });
  const sender = run.sender.catch(() => undefined);
  await expect(run.receiver).rejects.toMatchObject({
    kind: "protocol",
    message: expect.stringMatching(/names one partner row twice/),
  });
  await sender;
});

test("a single-pass receiver paces its replay and its entity closure check", async () => {
  const yieldWhenDue = vi.spyOn(EventLoopPacer.prototype, "yieldWhenDue");
  let clusters: EntityClusterSummary | undefined;
  const { sender, receiver } = await startRun({
    strategy: "single-pass",
    cardinality: "many-to-many",
    sender: SHARED_KEY,
    receiver: SHARED_KEY,
    onReceiverClusters: (summary) => {
      clusters = summary;
    },
  });
  const [, table] = await Promise.all([sender, receiver]);
  const rows = SHARED_KEY.map((_, row) => row);
  const check = [
    "client",
    table,
    table[0].map(() => 0),
    [{ localRows: rows, partnerRows: rows }],
  ] as const;
  const cells = [cellsOf(rows.map(() => [0]))];
  const replaySteps = stepCount(
    singlePassCascadeReplaySteps(
      cells,
      cells,
      MatchedValues.of([0], [0]),
      SHARED_ROWS,
      SHARED_ROWS,
      { localKeepsDuplicates: true, partnerKeepsDuplicates: true },
    ),
  );
  expect(replaySteps).toBeGreaterThan(0);
  const closureSteps = stepCount(roundDiagonalClosureSteps(...check));
  expect(closureSteps).toBeGreaterThan(0);
  expect(yieldWhenDue).toHaveBeenCalledTimes(replaySteps + closureSteps);
  expect(clusters).toStrictEqual(assertRoundDiagonalClosure(...check));
});
