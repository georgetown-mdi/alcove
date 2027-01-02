import { describe, expect, test } from "vitest";

import { FormatMigrationError } from "@alcove/document-schema/formatMigration";
import { exchangeRecordWithoutTerms } from "@alcove/records/exchangeRecord";

import {
  UNFILED_DISCLOSURE_VERSION,
  noteUnfiledDisclosure,
  parseStoredUnfiledDisclosures,
  storedNoteAheadOfThisBuild,
  unfiledDisclosureKey,
  unfiledDisclosuresAfterFiling,
  unfiledDisclosuresOf,
  withoutMayHaveSentRun,
} from "../../../src/psi/unfiledDisclosure.js";

import {
  UNMIGRATED_RECORD_VERSION,
  disclosureRecord,
  storedEntry,
  withUnreadPartnerTerms,
} from "../../utils/disclosureFixtures.js";
import {
  UNMOVABLE_CAUSE,
  UNMOVABLE_FIELD,
  atPreviousVersion,
  nextVersionOf,
  previousVersionMigrations,
} from "../../utils/storedFormatMigrations.js";

import type { StoredUnfiledDisclosures } from "../../../src/psi/unfiledDisclosure.js";

/**
 * The note a run leaves when its disclosure record never reached the accounting:
 * the shape at rest, the merge that keeps one entry per run, and the reading that
 * tells a run whose record can still be filed from one whose cannot.
 *
 * The fact and the retained record are separate things here, and the suite drives
 * them apart: a note whose record this build refuses must still say that a run
 * went unfiled, since that is the whole reason the note exists.
 */

const NOTED_AT = "2026-07-01T09:00:01.000Z";

function noted(
  entries: StoredUnfiledDisclosures["entries"],
): StoredUnfiledDisclosures {
  return { version: UNFILED_DISCLOSURE_VERSION, entries };
}

describe("where the note sits", () => {
  test("the key is not a key any accounting can be stored under", () => {
    const id = "6f1d1e1a-0000-4000-8000-000000000001";

    const key = unfiledDisclosureKey(id);

    // An array key orders and compares against no string key, so an exchange id
    // that spells the note's own key cannot reach another exchange's accounting.
    expect(Array.isArray(key)).toBe(true);
    expect(key).toEqual([id, "unfiled"]);
    expect(unfiledDisclosureKey(`${id}/unfiled`)).not.toEqual(key);
  });
});

describe("noting a run", () => {
  test("a first note starts one and keeps the record it retains", async () => {
    const record = await disclosureRecord();

    const note = noteUnfiledDisclosure(undefined, { at: NOTED_AT, record });

    expect(note.version).toBe(UNFILED_DISCLOSURE_VERSION);
    expect(note.entries).toEqual([{ at: NOTED_AT, record }]);
  });

  test("noting the same run twice leaves one entry", async () => {
    const record = await disclosureRecord();
    const first = noteUnfiledDisclosure(undefined, { at: NOTED_AT, record });

    // A second write of the same disclosure, at a different instant: the run is
    // identified by its record's own binding nonce, not by when it was noted.
    const again = noteUnfiledDisclosure(first, {
      at: "2026-07-02T09:00:00.000Z",
      record,
    });

    expect(again).toBe(first);
  });

  test("two runs that both went unfiled are both noted", async () => {
    const first = await disclosureRecord();
    const second = await disclosureRecord({
      createdAt: "2026-08-01T09:00:00.000Z",
    });

    const note = noteUnfiledDisclosure(
      noteUnfiledDisclosure(undefined, { at: NOTED_AT, record: first }),
      { at: "2026-08-01T09:00:01.000Z", record: second },
    );

    // The count of entries is the count of runs the accounting is short, so a
    // second shortfall may not displace the first.
    expect(note.entries).toHaveLength(2);
  });

  test("a run with no record is noted by its instant, and only once", () => {
    const first = noteUnfiledDisclosure(undefined, { at: NOTED_AT });

    const again = noteUnfiledDisclosure(first, { at: NOTED_AT });
    const later = noteUnfiledDisclosure(first, {
      at: "2026-08-01T09:00:00.000Z",
    });

    expect(again).toBe(first);
    expect(later.entries).toHaveLength(2);
  });
});

describe("the entry a run leaves before it sends", () => {
  const SENT_AT = "2026-08-01T09:00:00.000Z";

  test("is kept beside an unfiled run's, and reads as one that may have sent", () => {
    const note = noteUnfiledDisclosure(noted([{ at: NOTED_AT }]), {
      at: SENT_AT,
      mayHaveSent: true,
    });

    expect(unfiledDisclosuresOf(parseStoredUnfiledDisclosures(note))).toEqual([
      { at: NOTED_AT },
      { at: SENT_AT, mayHaveSent: true },
    ]);
  });

  test("never stands in for an entry saying that the run disclosed", () => {
    const note = noteUnfiledDisclosure(
      noted([{ at: SENT_AT, mayHaveSent: true }]),
      { at: SENT_AT },
    );

    expect(note.entries).toEqual([
      { at: SENT_AT, mayHaveSent: true },
      { at: SENT_AT },
    ]);
  });

  test("is dropped alone, by its own instant", () => {
    const note = noted([
      { at: SENT_AT },
      { at: NOTED_AT, mayHaveSent: true },
      { at: SENT_AT, mayHaveSent: true },
    ]);

    expect(withoutMayHaveSentRun(note, SENT_AT)?.entries).toEqual([
      { at: SENT_AT },
      { at: NOTED_AT, mayHaveSent: true },
    ]);
    expect(
      withoutMayHaveSentRun(
        noted([{ at: SENT_AT, mayHaveSent: true }]),
        SENT_AT,
      ),
    ).toBeUndefined();
  });

  test("outlives the filing of another run's record", async () => {
    const record = await disclosureRecord();
    const left = unfiledDisclosuresAfterFiling(
      noted([
        { at: NOTED_AT, record },
        { at: SENT_AT, mayHaveSent: true },
      ]),
      new Set([record.bindingNonce]),
    );

    expect(left?.entries).toEqual([{ at: SENT_AT, mayHaveSent: true }]);
  });

  test("moves a v3 note forward with its entries unchanged", () => {
    expect(
      parseStoredUnfiledDisclosures({
        version: "alcove-unfiled-disclosure/v3",
        entries: [{ at: NOTED_AT }],
      }),
    ).toEqual(noted([{ at: NOTED_AT }]));
  });
});

describe("a note an earlier version stored", () => {
  const rename = { field: "entries", storedName: "runs" };
  const migrations = previousVersionMigrations(
    "The note",
    "version",
    UNFILED_DISCLOSURE_VERSION,
    rename,
  );

  test("is migrated in memory, the stored value unchanged", () => {
    const stored = atPreviousVersion(
      noted([{ at: NOTED_AT }]) as unknown as Record<string, unknown>,
      "version",
      rename,
    );
    const before = structuredClone(stored);

    expect(parseStoredUnfiledDisclosures(stored, migrations)).toEqual(
      noted([{ at: NOTED_AT }]),
    );
    expect(stored).toEqual(before);
  });

  test("is written at the current version by the next note", () => {
    const read = parseStoredUnfiledDisclosures(
      atPreviousVersion(
        noted([{ at: NOTED_AT }]) as unknown as Record<string, unknown>,
        "version",
        rename,
      ),
      migrations,
    );

    expect(
      noteUnfiledDisclosure(read, { at: "2026-08-01T09:00:00.000Z" }),
    ).toEqual(noted([{ at: NOTED_AT }, { at: "2026-08-01T09:00:00.000Z" }]));
  });

  test("whose migration fails is refused naming the cause, the stored value unchanged", () => {
    const stored = {
      ...atPreviousVersion(
        noted([{ at: NOTED_AT }]) as unknown as Record<string, unknown>,
        "version",
        rename,
      ),
      [UNMOVABLE_FIELD]: true,
    };
    const before = structuredClone(stored);

    expect(() => parseStoredUnfiledDisclosures(stored, migrations)).toThrow(
      UNMOVABLE_CAUSE,
    );
    expect(stored).toEqual(before);
  });

  test("at a version no step leads from is refused by name", () => {
    expect(() =>
      parseStoredUnfiledDisclosures({
        version: "alcove-unfiled-disclosure/v1",
        entries: [],
      }),
    ).toThrow(FormatMigrationError);
  });
});

describe("the stored note", () => {
  test("a value under another version is refused", () => {
    expect(() =>
      parseStoredUnfiledDisclosures({
        version: nextVersionOf(UNFILED_DISCLOSURE_VERSION),
        entries: [],
      }),
    ).toThrow();
  });

  test("an unknown key is refused", () => {
    expect(() =>
      parseStoredUnfiledDisclosures({
        ...noted([]),
        filed: true,
      }),
    ).toThrow();
  });

  test("an entry that may have sent holds no record", async () => {
    const record = await disclosureRecord();
    expect(() =>
      parseStoredUnfiledDisclosures(
        noted([
          {
            at: NOTED_AT,
            mayHaveSent: true,
            record,
          },
        ]),
      ),
    ).toThrow();
  });

  test("a record this build refuses does not refuse the note", async () => {
    const stranded = {
      ...(await disclosureRecord()),
      version: UNMIGRATED_RECORD_VERSION,
    };

    const stored = parseStoredUnfiledDisclosures(
      noted([{ at: NOTED_AT, record: stranded }]),
    );

    // The note survives a record-format move because the parse looks inside no
    // record: what it keeps is that a run disclosed and was never filed, which
    // no record format can invalidate. The record is still at rest, so the
    // reading marks it apart from a run that built none.
    expect(stored.entries).toHaveLength(1);
    expect(unfiledDisclosuresOf(stored)).toEqual([
      { at: NOTED_AT, unreadableRecordRetained: true },
    ]);
  });
});

describe("reading the noted runs", () => {
  test("a retained record names its own run instant", async () => {
    const record = await disclosureRecord();

    const read = unfiledDisclosuresOf(noted([{ at: NOTED_AT, record }]));

    expect(read).toEqual([{ at: record.createdAt, record }]);
  });

  test("a retained record whose terms this build cannot read can be filed", async () => {
    const record = await disclosureRecord();

    const read = unfiledDisclosuresOf(
      noted([{ at: NOTED_AT, record: withUnreadPartnerTerms(record) }]),
    );

    expect(read).toMatchObject([{ at: record.createdAt }]);
    expect(read[0].unreadableRecordRetained).toBeUndefined();
    expect(exchangeRecordWithoutTerms(read[0].record!)).toEqual(
      storedEntry(record),
    );
  });

  test("a run that retained no record is reported as the fact alone", () => {
    expect(unfiledDisclosuresOf(noted([{ at: NOTED_AT }]))).toEqual([
      { at: NOTED_AT },
    ]);
  });
});

describe("what filing leaves behind", () => {
  test("a filed run is dropped and an unfiled one is kept", async () => {
    const filed = await disclosureRecord();
    const stranded = await disclosureRecord({
      createdAt: "2026-08-01T09:00:00.000Z",
    });
    const stored = noted([
      { at: NOTED_AT, record: filed },
      { at: "2026-08-01T09:00:01.000Z", record: stranded },
      { at: "2026-09-01T09:00:00.000Z" },
    ]);

    const left = unfiledDisclosuresAfterFiling(
      stored,
      new Set([filed.bindingNonce]),
    );

    expect(left?.entries).toEqual([
      { at: "2026-08-01T09:00:01.000Z", record: stranded },
      { at: "2026-09-01T09:00:00.000Z" },
    ]);
  });

  test("filing the last noted run leaves nothing to keep", async () => {
    const record = await disclosureRecord();

    const left = unfiledDisclosuresAfterFiling(
      noted([{ at: NOTED_AT, record }]),
      new Set([record.bindingNonce]),
    );

    // Undefined rather than an empty note: the store removes the key, so an
    // exchange that owes nothing holds nothing.
    expect(left).toBeUndefined();
  });
});

describe("whether a stored note is ahead of this build", () => {
  test("a later note version is, and this, an earlier, or an unordered one is not", () => {
    expect(
      storedNoteAheadOfThisBuild({
        version: nextVersionOf(UNFILED_DISCLOSURE_VERSION),
        entries: [],
      }),
    ).toBe(true);
    for (const version of [
      UNFILED_DISCLOSURE_VERSION,
      "alcove-unfiled-disclosure/v1",
      "alcove-unfiled-disclosure/v03",
      "alcove-disclosure-accounting/v9",
    ])
      expect(storedNoteAheadOfThisBuild({ version, entries: [] })).toBe(false);
  });
});

/**
 * The exchange-record format reset to v1 at release 0.9.0, so a record an
 * earlier hosted build retained names an ordinal above this build's, the same
 * ordinals a later build will reuse. The note's own version is what tells the
 * two apart.
 */
describe("a note a release before 0.9.0 wrote", () => {
  test.each(
    Array.from(
      { length: 11 },
      (_, index) => `alcove-exchange-record/v${index + 2}`,
    ),
  )(
    "holding a record at %s reads as a run whose record cannot be filed, never a stale page",
    async (version) => {
      const raw = {
        version: "alcove-unfiled-disclosure/v2",
        entries: [
          {
            at: NOTED_AT,
            record: { ...storedEntry(await disclosureRecord()), version },
          },
        ],
      };

      expect(storedNoteAheadOfThisBuild(raw)).toBe(false);
      const stored = parseStoredUnfiledDisclosures(raw);
      expect(stored.version).toBe(UNFILED_DISCLOSURE_VERSION);
      expect(unfiledDisclosuresOf(stored)).toEqual([
        { at: NOTED_AT, unreadableRecordRetained: true },
      ]);
    },
  );

  test("a note a later build writes, at a later note version, is a stale page", () => {
    const raw = {
      version: nextVersionOf(UNFILED_DISCLOSURE_VERSION),
      entries: [{ at: NOTED_AT }],
    };

    expect(() => parseStoredUnfiledDisclosures(raw)).toThrow();
    expect(storedNoteAheadOfThisBuild(raw)).toBe(true);
  });
});
