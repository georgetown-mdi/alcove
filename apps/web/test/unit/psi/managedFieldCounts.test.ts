import { describe, expect, test } from "vitest";

import { MatchingColumnBlankError } from "@alcove/errors/errors";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
import { inferMetadata } from "@alcove/linkage-terms/metadata";

import {
  COUNTED_RECORDS_MAX,
  managedFieldCounts,
} from "@psi/managed/managedFieldCounts";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  fieldCountText,
  fieldLineRow,
} from "@recurring/managedTermsFieldListModel";
import {
  managedDateReads,
  managedDatesUnread,
  managedFieldLines,
} from "@psi/managed/managedTermsFieldChoices";
import { decideManagedTermsChange } from "@psi/managed/managedTermsDecision";
import { prepareManagedRerunExchange } from "@psi/managed/managedPreparedExchange";
import { readManagedInputForReview } from "@psi/managed/managedInputHandle";

import type {
  ManagedFieldChoice,
  ManagedFieldLine,
  ManagedOwnSide,
} from "@psi/managed/managedTermsFieldChoices";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { ManagedFieldCount } from "@psi/managed/managedFieldCounts";

const NAMED = ["first_name", "last_name", "dob", "ssn"];
const METADATA = inferMetadata(NAMED, []);
const before = getDefaultLinkageTerms("Agency A", METADATA);
const DOB = before.linkageFields.find(
  ({ type }) => type === "date_of_birth",
)!.name;
const partnerTerms = {
  ...before,
  linkageFields: [
    ...before.linkageFields,
    { name: "phone", type: "phone_number" as const },
  ],
  linkageKeys: [
    ...before.linkageKeys,
    { name: "by phone", elements: [{ field: "phone" }] },
  ],
};
const terms = deriveAcceptedLinkageTerms(partnerTerms, "Agency B");
const cleaning = (dateInputFormat: string) =>
  getDefaultStandardization(METADATA, before, { dateInputFormat });

const HEADER = [...NAMED, "daytime", "client_dob"].join(",");
/** `count` records, of which every fourth has no usable phone number. */
const fileOf = (count: number) =>
  [
    HEADER,
    ...Array.from({ length: count }, (_, index) =>
      [
        "Ada",
        "Lovelace",
        "12/31/1965",
        String(123456001 + index),
        index % 4 === 0 ? "none" : `202-555-${1000 + (index % 9000)}`,
        "31/12/1965",
      ].join(","),
    ),
  ].join("\n") + "\n";

/** The review of the change over `text`, read for `readFor` and shown with
 * `choices`. */
async function reviewing(
  own: ManagedOwnSide & Pick<ExchangeSpec, "allowedBlankColumns">,
  text: string,
  choices: ReadonlyArray<ManagedFieldChoice> = [],
  readFor = choices,
) {
  const record = buildManagedExchangeRecord({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: deriveAcceptedLinkageTerms(before, "Agency B"),
      ...own,
    }),
    side: "acceptor",
    sharedSecret: generateSharedSecret(),
  });
  const stored = record.exchangeFile;
  const { header, records } = await readManagedInputForReview(
    { kind: "file", file: new File([text], "clients.csv") },
    stored,
    (read) => managedDateReads(stored, terms, read, readFor),
  );
  const { exchangeFile } = decideManagedTermsChange(
    record,
    { scope: "apply", partnerTerms, choices },
    header,
  );
  const counts =
    records === undefined
      ? undefined
      : managedFieldCounts(
          exchangeFile,
          header,
          records,
          managedDatesUnread(stored, terms, header, choices),
        );
  const lines = managedFieldLines(stored, terms, header, choices);
  const lineOf = (name: string): ManagedFieldLine =>
    lines.find(({ field }) => field.name === name)!;
  return {
    header,
    records,
    exchangeFile,
    counts,
    lineOf,
    said: (name: string) => fieldCountText(lineOf(name), counts?.get(name)),
  };
}

const PHONE_CHOICE = { field: "phone", column: "daytime" };

describe("the count of a line's usable values", () => {
  const own = { metadata: METADATA, standardization: cleaning("MM/DD/YYYY") };

  test("is of the column the line is read from, and of the one chosen in its place", async () => {
    const text = fileOf(400);
    const none = await reviewing(own, text);
    expect(none.lineOf("phone").column).toBeUndefined();
    expect(none.said("phone")).toBeUndefined();
    const chosen = await reviewing(own, text, [PHONE_CHOICE]);
    expect(chosen.said("phone")).toBe("Usable in 300 of 400 records.");
    const wrong = await reviewing(own, text, [
      { field: "phone", column: "last_name" },
    ]);
    expect(wrong.said("phone")).toBe(
      "No record in your file has a usable value, so a run with this file will " +
        "stop. Check the column.",
    );
  });

  test.each<[string, number, Array<string> | undefined, string, boolean]>([
    [
      "says a run will stop where the whole file has no usable value",
      40,
      undefined,
      "No record in your file has a usable value, so a run with this file will " +
        "stop. Check the column.",
      true,
    ],
    [
      "does not where the column may be blank",
      40,
      ["last_name"],
      "No record in your file has a usable value. Check the column.",
      false,
    ],
    [
      "does not where only the first records were counted",
      COUNTED_RECORDS_MAX + 1,
      undefined,
      "None of the first 1,000 records has a usable value. Check the column.",
      true,
    ],
  ])("%s", async (_, records, allowedBlankColumns, text, stops) => {
    const review = await reviewing(
      { ...own, ...(allowedBlankColumns && { allowedBlankColumns }) },
      fileOf(records),
      [{ field: "phone", column: "last_name" }],
    );
    expect(review.said("phone")).toBe(text);
    const run = () =>
      prepareManagedRerunExchange(
        review.exchangeFile,
        [...review.records!.rows],
        [...review.header.columns],
      );
    if (stops) expect(run).toThrow(MatchingColumnBlankError);
    else expect(run).not.toThrow();
  });

  test("is of the date format in use", async () => {
    const wrong = { ...own, standardization: cleaning("YYYY-MM-DD") };
    const text = fileOf(3);
    expect((await reviewing(wrong, text)).said(DOB)).toBe(
      "No record in your file has a usable value, so a run with this file will " +
        "stop. Check the column and its date format.",
    );
    expect(
      (
        await reviewing(wrong, text, [
          { field: DOB, dateInputFormat: "MM/DD/YYYY" },
        ])
      ).said(DOB),
    ).toBe("Usable in 3 of 3 records.");
  });

  test("is of the stored cleaning steps", async () => {
    const standardization = own.standardization.map((entry) =>
      entry.output === DOB
        ? {
            ...entry,
            steps: [
              {
                function: "filter_regex" as const,
                params: { pattern: "1999" },
              },
              ...(entry.steps ?? []),
            ],
          }
        : entry,
    );
    const { counts } = await reviewing({ ...own, standardization }, fileOf(3));
    expect(counts?.get(DOB)?.usable).toBe(0);
    expect((await reviewing(own, fileOf(3))).counts?.get(DOB)?.usable).toBe(3);
  });

  test("states that it is over part of a longer file, and over all of one just as long", async () => {
    const longer = await reviewing(own, fileOf(COUNTED_RECORDS_MAX + 1), [
      PHONE_CHOICE,
    ]);
    expect(longer.records?.rows).toHaveLength(COUNTED_RECORDS_MAX);
    expect(longer.said("phone")).toBe(
      "Usable in 750 of the first 1,000 records.",
    );
    const whole = await reviewing(own, fileOf(COUNTED_RECORDS_MAX), [
      PHONE_CHOICE,
    ]);
    expect(whole.said("phone")).toBe("Usable in 750 of 1,000 records.");
    const wrong = await reviewing(own, fileOf(COUNTED_RECORDS_MAX + 1), [
      { field: "phone", column: "last_name" },
    ]);
    expect(wrong.said("phone")).toBe(
      "None of the first 1,000 records has a usable value. Check the column.",
    );
  });

  test("is left out for a file with no record, and where its records cannot be read", async () => {
    expect((await reviewing(own, `${HEADER}\n`)).counts).toEqual(new Map());
    const broken = await reviewing(own, `${fileOf(2)}Ada,Lovelace\n`);
    expect(broken.header.columns).toEqual(HEADER.split(","));
    expect(broken.records).toBeUndefined();
  });

  test("is left out while the file was read for an earlier choice, and is the new column's once it is read for that", async () => {
    const choices = [{ field: DOB, column: "client_dob" }];
    const late = await reviewing(own, fileOf(3), choices, []);
    expect(late.lineOf(DOB).column).toBe("client_dob");
    expect(late.said(DOB)).toBeUndefined();
    expect(late.said("phone")).toBeUndefined();
    expect(late.counts?.size).toBeGreaterThan(0);
    const read = await reviewing(own, fileOf(3), choices);
    expect(read.said(DOB)).toBe("Usable in 3 of 3 records.");
  });

  test("is in the note of a line with no choice", () => {
    const line = {
      field: { name: "phone", type: "phone_number" },
      column: "phone",
    } as ManagedFieldLine;
    const count: ManagedFieldCount = { usable: 1, total: 1, whole: true };
    expect(fieldLineRow(line, "Phone number", count)).toEqual({
      label: "Phone number",
      value: "phone",
      note: "Usable in 1 of 1 record.",
    });
  });
});

describe("a count is of the values a run finds", () => {
  test.each<[string, ManagedOwnSide]>([
    [
      "columns and cleaning",
      { metadata: METADATA, standardization: cleaning("MM/DD/YYYY") },
    ],
    ["columns alone", { metadata: METADATA }],
    ["cleaning alone", { standardization: cleaning("MM/DD/YYYY") }],
    ["neither", {}],
  ])("where the exchange stores %s", async (_, own) => {
    // A name Alcove finds by itself, where no column can be chosen.
    const text = fileOf(40).replace("daytime", "phone_number");
    const { counts, exchangeFile, header, records } = await reviewing(
      own,
      text,
      own.metadata === undefined
        ? []
        : [{ field: "phone", column: "phone_number" }],
    );
    const { dataset } = prepareManagedRerunExchange(
      { ...exchangeFile, allowedBlankColumns: [...header.columns] },
      [...records!.rows],
      [...header.columns],
    );
    expect(counts?.get("phone")?.usable).toBe(30);
    for (const { name } of terms.linkageFields)
      expect(counts?.get(name)?.usable, name).toBe(
        records!.rows.filter((_row, index) =>
          dataset
            .getField(name)!
            .get(index)
            .some((value) => value !== ""),
        ).length,
      );
  });

  const DATES: Record<string, (day: string) => string> = {
    "MM/DD/YYYY": (day) => `12/${day}/1965`,
    "YYYY-MM-DD": (day) => `1965-12-${day}`,
    "DD/MM/YYYY": (day) => `${day}/12/1965`,
    "no one format": (day) =>
      Number(day) % 2 === 0 ? `12/${day}/1965` : `1965-12-${day}`,
  };
  const FORMATS = Object.keys(DATES);
  const STORED: ReadonlyArray<[string, boolean, boolean]> = [
    ["columns and cleaning", true, true],
    ["columns alone", true, false],
    ["cleaning alone", false, true],
    ["neither", false, false],
  ];
  test.each(
    STORED.flatMap(([stored, columns, cleaned]) =>
      FORMATS.flatMap((from) =>
        FORMATS.filter((to) => to !== from).map((to) => ({
          stored,
          columns,
          cleaned,
          from,
          to,
        })),
      ),
    ),
  )(
    "where the exchange stores $stored and a date column in $to is chosen over one in $from",
    async ({ columns, cleaned, from, to }) => {
      const text =
        [
          HEADER.replace("daytime", "phone_number"),
          ...Array.from({ length: 12 }, (_, index) => {
            const day = String(index + 14);
            return `Ada,Lovelace,${DATES[from](day)},${123456001 + index},202-555-0143,${DATES[to](day)}`;
          }),
        ].join("\n") + "\n";
      const { counts, exchangeFile, header, lineOf, records } = await reviewing(
        {
          ...(columns && { metadata: METADATA }),
          ...(cleaned && {
            standardization: cleaning(
              from === "no one format" ? "MM/DD/YYYY" : from,
            ),
          }),
        },
        text,
        [
          { field: DOB, column: "client_dob" },
          ...(columns ? [{ field: "phone", column: "phone_number" }] : []),
        ],
      );
      const { dataset } = prepareManagedRerunExchange(
        { ...exchangeFile, allowedBlankColumns: [...header.columns] },
        [...records!.rows],
        [...header.columns],
      );
      const found = records!.rows.filter((_row, index) =>
        dataset
          .getField(DOB)!
          .get(index)
          .some((value) => value !== ""),
      ).length;
      const chosen = columns || cleaned;
      expect(lineOf(DOB).column).toBe(chosen ? "client_dob" : "dob");
      if ((chosen ? to : from) !== "no one format") expect(found).toBe(12);
      expect(counts?.get(DOB)?.usable).toBe(found);
    },
  );

  test("is left out where no cleaning is stored and the dates of the column were not read", async () => {
    const { exchangeFile, header, records } = await reviewing(
      { metadata: METADATA },
      fileOf(3),
      [{ field: DOB, column: "client_dob" }],
    );
    const counts = managedFieldCounts(
      exchangeFile,
      { ...header, dates: undefined },
      records!,
    );
    expect(counts.has(DOB)).toBe(false);
    expect(counts.get("ssn")?.usable).toBe(3);
  });
});
