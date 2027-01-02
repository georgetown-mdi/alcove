import { afterEach, describe, expect, test, vi } from "vitest";

import { matchedListParts } from "../src/matchedListParts.ts";
import {
  INDEX_LIST_LAYOUT,
  MAPPED_ELEMENT_LAYOUT,
  OWNER_LISTS_LAYOUT,
  receiveWordList,
  RESOLVED_TABLE_LAYOUT,
  wordListEntryBytes,
  wordListSource,
  type WordList,
  type WordListEntries,
  type WordListLayout,
} from "../src/uint32ListParts.ts";

import type { MessageConnection } from "@alcove/connection/messageConnection";

// How a word list's columns grow as its parts arrive
// (docs/spec/LINKAGE_MESSAGES.md, "How a word list's columns grow").

/** The runner's collector, exposed by `--expose-gc` (`execArgv` in this
 * package's vitest config). */
const collect = (globalThis as { gc?: () => void }).gc;

const NO_COLLECTOR_REASON =
  "run without --expose-gc: held memory measured with no collector to settle " +
  "the heap stands for nothing";

const PAYLOAD_BYTES = 1 << 24;

// A connection whose every receive takes the next of `parts`, `onReceive`
// running first with the count of parts already taken.
function connectionOver(
  parts: Iterator<Uint8Array>,
  onReceive: (taken: number) => void = () => undefined,
): MessageConnection {
  let taken = 0;
  return {
    send: () => Promise.resolve(),
    receive: () => {
      onReceive(taken++);
      const next = parts.next();
      return next.done === true
        ? Promise.reject(new Error("no further part"))
        : Promise.resolve(next.value);
    },
    close: () => Promise.resolve(),
  };
}

function receive(
  conn: MessageConnection,
  layout: WordListLayout,
  entries: number,
  maxValues = 1,
): Promise<WordList> {
  const entryBytes = wordListEntryBytes(layout, maxValues);
  return receiveWordList(conn, "", "list", { entries, entryBytes }, [layout]);
}

function heldBytes(): number {
  for (let i = 0; i < 3; i++) collect?.();
  const { heapUsed, arrayBuffers } = process.memoryUsage();
  return heapUsed + arrayBuffers;
}

describe("the memory a list holds as its parts arrive", () => {
  const ENTRIES = 600_000;

  // The bytes held once every part but a last one of one entry is read.
  async function heldBeforeLastPart(
    layout: WordListLayout,
    maxPartEntries: number,
  ): Promise<number> {
    const list: WordListEntries = {
      entries: ENTRIES + 1,
      column: (_column, index) => index,
      ragged: (index) => [index],
    };
    const parts = matchedListParts(
      wordListSource(layout, list),
      PAYLOAD_BYTES,
      maxPartEntries,
    );
    const first = parts.next().value as Uint8Array;
    const rest = (function* () {
      yield first;
      yield* parts;
    })();
    const lastPart = Math.ceil((ENTRIES + 1) / maxPartEntries) - 1;
    const before = heldBytes();
    let held = 0;
    const received = await receive(
      connectionOver(rest, (taken) => {
        if (taken === lastPart) held = heldBytes() - before;
      }),
      layout,
      ENTRIES + 1,
    );
    expect(received.entries).toBe(ENTRIES + 1);
    return held;
  }

  // Other memory of the process, freed or made meanwhile, moves a reading by
  // some hundreds of kilobytes either way, which the bounds leave room for.
  test.for([
    ["an index list", INDEX_LIST_LAYOUT],
    ["owner lists", OWNER_LISTS_LAYOUT],
    ["a mapped-element list", MAPPED_ELEMENT_LAYOUT],
    ["a resolved table", RESOLVED_TABLE_LAYOUT],
  ] as Array<[string, WordListLayout]>)(
    "is the size of the entries of %s, in few parts or many",
    async ([, layout], ctx) => {
      ctx.skip(collect === undefined, NO_COLLECTOR_REASON);
      const entryBytes = wordListEntryBytes(layout, 1) * ENTRIES;
      const few = await heldBeforeLastPart(layout, ENTRIES / 4);
      const many = await heldBeforeLastPart(layout, 1);
      expect(few / entryBytes).toBeGreaterThan(0.5);
      expect(few / entryBytes).toBeLessThan(1.5);
      expect(many / entryBytes).toBeGreaterThan(0.5);
      expect(many / entryBytes).toBeLessThan(1.5);
    },
  );
});

describe("growing columns", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test.each([1, 7, 5_000, 16_384, 16_385, 20_000])(
    "keep every word in order, in parts of %i entries",
    async (maxPartEntries) => {
      const entries = 50_000;
      const list: WordListEntries = {
        entries,
        column: (column, index) => 0xffff_ffff - 2 * index - column,
        ragged: (index) =>
          Array.from({ length: index % 4 }, (_, k) => 0x8000_0000 + index + k),
      };
      for (const layout of [RESOLVED_TABLE_LAYOUT, MAPPED_ELEMENT_LAYOUT]) {
        const parts = matchedListParts(
          wordListSource(layout, list),
          PAYLOAD_BYTES,
          maxPartEntries,
        );
        const received = await receive(
          connectionOver(parts),
          layout,
          entries,
          3,
        );
        const each = Array.from({ length: entries }, (_, index) => index);
        expect(received.columns).toStrictEqual(
          Array.from({ length: layout.columns }, (_, column) =>
            Uint32Array.from(each, (index) => list.column(column, index)),
          ),
        );
        const lists = layout.ragged
          ? each.map((index) => Array.from(list.ragged!(index)))
          : [];
        expect(received.counts).toStrictEqual(
          Uint32Array.from(lists, (values) => values.length),
        );
        expect(received.values).toStrictEqual(Uint32Array.from(lists.flat()));
      }
    },
  );

  test("take room for what has arrived, not for the count a list declares", async () => {
    const declared = 1_000_000_000_000;
    const sent = 200;
    const parts = (function* () {
      for (let index = 0; index < sent; index++) {
        const part = new Uint8Array(28);
        const view = new DataView(part.buffer);
        view.setUint32(0, index);
        view.setUint32(4, 0xffff_ffff);
        view.setBigUint64(8, BigInt(declared));
        view.setUint32(16, INDEX_LIST_LAYOUT.tag, true);
        view.setUint32(20, 1, true);
        view.setUint32(24, index, true);
        yield part;
      }
    })();
    let allocated = 0;
    vi.stubGlobal(
      "Uint32Array",
      new Proxy(Uint32Array, {
        construct(target, args: Array<unknown>) {
          const made = Reflect.construct(target, args) as Uint32Array;
          allocated += made.length;
          return made;
        },
      }),
    );
    const allocatedAt: Array<number> = [];
    await expect(
      receive(
        connectionOver(parts, () => allocatedAt.push(allocated)),
        INDEX_LIST_LAYOUT,
        declared,
      ),
    ).rejects.toThrow("no further part");
    expect(allocatedAt).toHaveLength(sent + 1);
    allocatedAt.forEach((words, read) => {
      expect(words).toBeGreaterThanOrEqual(read);
      expect(words).toBeLessThanOrEqual(2 * read);
    });
  });
});
