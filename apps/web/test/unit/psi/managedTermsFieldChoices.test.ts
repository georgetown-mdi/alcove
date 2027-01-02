import { describe, expect, test } from "vitest";

import {
  disclosedColumnNames,
  inferMetadata,
} from "@alcove/linkage-terms/metadata";
import {
  statedDateInputFormat,
  withDateInputFormat,
} from "@alcove/standardization/date";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";

import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  dateFormatChoosable,
  dateFormatText,
  fieldLineLabels,
  fieldLineNotes,
} from "@recurring/managedTermsFieldListModel";
import {
  managedChoicesHeld,
  managedDateReads,
  managedFieldLines,
  withManagedFieldChoice,
} from "@psi/managed/managedTermsFieldChoices";
import {
  managedDateFormatsOf,
  managedInputHeaderOf,
} from "@psi/managed/managedTermsColumns";
import { decideManagedTermsChange } from "@psi/managed/managedTermsDecision";
import { prepareManagedRerunExchange } from "@psi/managed/managedPreparedExchange";
import { termsNotAcceptableText } from "@recurring/managedTermsReviewModel";

import type {
  LinkageField,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type {
  ManagedFieldChoice,
  ManagedFieldLine,
  ManagedOwnSide,
} from "@psi/managed/managedTermsFieldChoices";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { ManagedTermsDecision } from "@psi/managed/managedTermsDecision";
import type { Metadata } from "@alcove/linkage-terms/metadata";

const NAMED = ["first_name", "last_name", "dob", "ssn"];
const METADATA: Metadata = [
  ...inferMetadata(NAMED, []),
  { name: "notes", type: "other", role: "payload", isPayload: true },
];
const FILE = [...NAMED, "notes", "daytime", "client_dob"];
const PHONE: LinkageField = { name: "phone", type: "phone_number" };
const before = getDefaultLinkageTerms("Agency A", inferMetadata(NAMED, []));
const nameOf = (type: LinkageField["type"]) =>
  before.linkageFields.find((field) => field.type === type)!.name;

const adding = (
  field: LinkageField,
  terms: LinkageTerms = before,
): LinkageTerms => ({
  ...terms,
  linkageFields: [...terms.linkageFields, field],
  linkageKeys: [
    ...terms.linkageKeys,
    { name: `by ${field.name}`, elements: [{ field: field.name }] },
  ],
});

/** The terms with no key left that reads `field`, and one that is only for
 * records without it. */
const onlyWithout = (field: string): LinkageTerms => ({
  ...before,
  linkageKeys: [
    ...before.linkageKeys.filter(({ elements }) =>
      elements.every((element) => element.field !== field),
    ),
    {
      name: "last name, no date",
      elements: [{ field: nameOf("last_name") }],
      condition: { missingField: field },
    },
  ],
});

const cleaning = (metadata: Metadata = METADATA, dates = "MM/DD/YYYY") =>
  getDefaultStandardization(metadata, before, { dateInputFormat: dates });

const DATES: Record<string, Array<string>> = {
  dob: ["12/31/1965"],
  client_dob: ["03/04/1965", "01/02/1970"],
};

interface Reviewed {
  decision: ManagedTermsDecision;
  stored: ExchangeSpec;
  lineOf: (field: string) => ManagedFieldLine;
}

function reviewing(
  own: ManagedOwnSide,
  partnerTerms: LinkageTerms,
  choices: ReadonlyArray<ManagedFieldChoice> = [],
  columns: ReadonlyArray<string> = FILE,
  dates: Record<string, Array<string>> = DATES,
): Reviewed {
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
  const terms = deriveAcceptedLinkageTerms(partnerTerms, "Agency B");
  const valuesOf = (name: string) => dates[name] ?? [];
  const read = managedInputHeaderOf(stored, columns, valuesOf);
  const header = {
    ...read,
    dates: managedDateReads(stored, terms, read, choices).map((date) =>
      managedDateFormatsOf(stored, date, valuesOf(date.column)),
    ),
  };
  const lines = managedFieldLines(stored, terms, header, choices);
  return {
    decision: decideManagedTermsChange(
      record,
      { scope: "apply", partnerTerms, choices },
      header,
    ),
    stored,
    lineOf: (name) => lines.find(({ field }) => field.name === name)!,
  };
}

const entryOf = ({ standardization }: ExchangeSpec, field: string) =>
  standardization?.find(({ output }) => output === field);
const VALUES: Record<string, string> = {
  first_name: "Ada",
  last_name: "Lovelace",
  dob: "12/31/1965",
  client_dob: "03/04/1965",
  ssn: "123456781",
  daytime: "202-555-0143",
  phone: "202-555-0143",
  notes: "x",
  id: "7",
};
const runOver = (exchangeFile: ExchangeSpec, columns = FILE) =>
  prepareManagedRerunExchange(
    exchangeFile,
    [Object.fromEntries(columns.map((name) => [name, VALUES[name] ?? "x"]))],
    [...columns],
  );

describe("a column chosen for a new field", () => {
  const choices = [{ field: "phone", column: "daytime" }];

  test("is declared, and not sent, where the exchange stores its columns and no cleaning", () => {
    const { decision, stored } = reviewing(
      { metadata: METADATA },
      adding(PHONE),
      choices,
    );
    expect(decision.acceptable).toBe(true);
    expect(decision.exchangeFile.metadata).toEqual([
      ...stored.metadata!,
      {
        name: "daytime",
        type: "phone_number",
        role: "linkage",
        isPayload: false,
      },
    ]);
    expect(decision.exchangeFile).not.toHaveProperty("standardization");
    expect(() => runOver(decision.exchangeFile)).not.toThrow();
  });

  test("gets the built-in cleaning beside stated cleaning, which stays as it was", () => {
    const { decision, stored } = reviewing(
      { metadata: METADATA, standardization: cleaning() },
      adding(PHONE),
      choices,
    );
    const { standardization } = decision.exchangeFile;
    expect(standardization?.slice(0, -1)).toEqual(stored.standardization);
    expect(standardization?.at(-1)).toEqual(
      expect.objectContaining({ output: "phone", input: "daytime" }),
    );
    expect(standardization?.at(-1)?.steps).not.toHaveLength(0);
    expect(() => runOver(decision.exchangeFile)).not.toThrow();
  });

  test("is the one line stored where the exchange stores its cleaning and no columns, and the others go on being read from the file", () => {
    const { decision, stored } = reviewing(
      { standardization: cleaning() },
      adding(PHONE),
      choices,
    );
    expect(decision.acceptable).toBe(true);
    expect(decision.exchangeFile).not.toHaveProperty("metadata");
    expect(decision.exchangeFile.standardization?.slice(0, -1)).toEqual(
      stored.standardization,
    );
    expect(() => runOver(decision.exchangeFile)).not.toThrow();
  });

  test("is stored with the columns found by name where the exchange stores neither, and no cleaning", () => {
    const open = reviewing({}, adding(PHONE));
    expect(open.lineOf("phone").column).toBeUndefined();
    expect(open.lineOf("phone").columnChoices).toContain("daytime");
    expect(open.decision.acceptable).toBe(false);
    const { decision } = reviewing({}, adding(PHONE), choices);
    expect(decision.acceptable).toBe(true);
    expect(decision.exchangeFile.metadata).toEqual([
      ...inferMetadata(NAMED, []),
      {
        name: "daytime",
        type: "phone_number",
        role: "linkage",
        isPayload: false,
      },
    ]);
    expect(decision.exchangeFile).not.toHaveProperty("standardization");
    expect(() => runOver(decision.exchangeFile)).not.toThrow();
  });

  test("can be one another field is read from", () => {
    const { decision, lineOf } = reviewing(
      { metadata: METADATA, standardization: cleaning() },
      adding(PHONE),
      [{ field: "phone", column: "ssn" }],
    );
    expect(lineOf("phone").columnChoices).toEqual(
      expect.arrayContaining(NAMED),
    );
    expect(entryOf(decision.exchangeFile, "phone")?.input).toBe("ssn");
    expect(decision.exchangeFile.metadata).toEqual(METADATA);
  });

  test("stays sent where it was", () => {
    const { decision } = reviewing(
      { metadata: METADATA, standardization: cleaning() },
      adding(PHONE),
      [{ field: "phone", column: "notes" }],
    );
    const { metadata } = decision.exchangeFile;
    expect(metadata?.find(({ name }) => name === "notes")).toEqual({
      name: "notes",
      type: "phone_number",
      role: "linkage",
      isPayload: true,
    });
    expect(disclosedColumnNames(metadata!)).toEqual(["notes"]);
  });

  test("is said to stop labelling the results where it did", () => {
    const labelled: Metadata = [
      ...METADATA,
      { name: "id", type: "identifier", role: "identifier", isPayload: false },
    ];
    const line = reviewing(
      { metadata: labelled },
      adding({ name: "member", type: "common_id" }),
      [{ field: "member", column: "id" }],
      [...FILE, "id"],
    ).lineOf("member");
    expect(line.column).toBe("id");
    expect(fieldLineNotes(line)).toContain(
      "If you accept, this column no longer labels the records in your " +
        "results. They are numbered instead.",
    );
  });
});

describe("the lines", () => {
  test("put a new field and one with no column first, and keep their place once a column is chosen", () => {
    const columns = FILE.filter((name) => name !== "ssn");
    const own = { metadata: METADATA, standardization: cleaning() };
    for (const choices of [
      [],
      [{ field: "phone", column: "daytime" }],
    ] as const) {
      const { decision, stored } = reviewing(
        own,
        adding(PHONE),
        choices,
        columns,
      );
      expect(
        managedFieldLines(
          stored,
          decision.exchangeFile.linkageTerms,
          { columns },
          choices,
        )
          .filter(({ toCheck }) => toCheck)
          .map(({ field }) => field.type),
      ).toEqual(["ssn", "ssn4", "phone_number"]);
    }
  });

  test("say which column is not in the file, and that renaming one to it helps where the right one is not listed", () => {
    const own: ManagedOwnSide = {
      metadata: [
        ...METADATA,
        {
          name: "client_dob",
          type: "date_of_birth",
          role: "linkage",
          isPayload: false,
        },
      ],
    };
    const over = (dates: string) =>
      reviewing(
        own,
        adding(PHONE),
        [{ field: "phone", column: "daytime" }],
        FILE.map((name) => (name === "dob" ? dates : name)),
      );
    const { decision, lineOf } = over("birth");
    const line = lineOf(nameOf("date_of_birth"));
    expect(line.inFile).toBe(false);
    expect(line.columnChoices).not.toContain("birth");
    expect(fieldLineNotes(line)).toEqual([
      'This exchange reads it from "\u2068dob\u2069", which is not in your ' +
        "file. If the right column is not listed, rename it in your file to " +
        '"\u2068dob\u2069".',
    ]);
    expect(decision.acceptable).toBe(false);

    const renamed = over("dob").decision;
    expect(renamed.acceptable).toBe(true);
    expect(() => runOver(renamed.exchangeFile)).not.toThrow();
  });

  test("say nothing of columns left out where the line has one in the file", () => {
    const { lineOf } = reviewing({ metadata: METADATA }, adding(PHONE));
    const line = lineOf(nameOf("last_name"));
    expect(line.columnsLeftOut).toBe(true);
    expect(fieldLineNotes(line)).toEqual([]);
    expect(fieldLineNotes(lineOf("phone"))).toEqual([
      "A column this exchange cannot use here is not listed.",
    ]);
  });

  test("tell two fields of a type apart by the partner's name, escaped", () => {
    const { decision, stored } = reviewing(
      { metadata: METADATA },
      adding({ name: 'other\u200b "last"', type: "last_name" }),
    );
    const labels = fieldLineLabels(
      managedFieldLines(stored, decision.exchangeFile.linkageTerms, {
        columns: FILE,
      }).map(({ field }) => field),
    );
    expect(labels).toContain('Last name "other\\u200b \\"last\\""');
    expect(new Set(labels).size).toBe(labels.length);
  });
});

describe("a date of birth read from another column", () => {
  const dob = nameOf("date_of_birth");
  const own = { metadata: METADATA, standardization: cleaning() };
  const layoutOf = (exchangeFile: ExchangeSpec) =>
    statedDateInputFormat(entryOf(exchangeFile, dob)?.steps ?? []);

  test("keeps its own cleaning, under a layout the new column's dates fit", () => {
    const steps = [
      {
        function: "replace_regex" as const,
        params: { pattern: "[.]", replacement: "" },
      },
      ...withDateInputFormat(
        cleaning().find((e) => e.output === dob)!.steps!,
        "YYYYMMDD",
      ),
    ];
    const { decision } = reviewing(
      {
        metadata: METADATA,
        standardization: cleaning().map((entry) =>
          entry.output === dob
            ? { ...entry, steps, maxPeoplePerValue: 7 }
            : entry,
        ),
      },
      adding(PHONE),
      [
        { field: "phone", column: "daytime" },
        { field: dob, column: "client_dob" },
      ],
    );
    const entry = entryOf(decision.exchangeFile, dob)!;
    expect(entry.input).toBe("client_dob");
    expect(entry.maxPeoplePerValue).toBe(7);
    expect(entry.steps?.[0]).toEqual(steps[0]);
    expect(layoutOf(decision.exchangeFile)).toBe("MM/DD/YYYY");
  });

  test("names the layout, and takes the other where the dates fit two", () => {
    const column = { field: dob, column: "client_dob" };
    const first = reviewing(own, adding(PHONE), [column]);
    expect(first.lineOf(dob).dates).toEqual({
      format: "MM/DD/YYYY",
      formats: ["MM/DD/YYYY", "DD/MM/YYYY"],
      choosable: true,
    });
    const choices = withManagedFieldChoice([column], {
      field: dob,
      dateInputFormat: "DD/MM/YYYY",
    });
    const { decision, lineOf } = reviewing(own, adding(PHONE), choices);
    expect(lineOf(dob).column).toBe("client_dob");
    expect(layoutOf(decision.exchangeFile)).toBe("DD/MM/YYYY");
    expect(withManagedFieldChoice(choices, column)).toEqual([column]);
  });

  test("cannot be accepted until its dates are read", () => {
    const { decision, stored } = reviewing(own, adding(PHONE), []);
    const record = buildManagedExchangeRecord({
      label: "Riverbend quarterly",
      exchangeFile: stored,
      side: "acceptor",
      sharedSecret: generateSharedSecret(),
    });
    const unread = decideManagedTermsChange(
      record,
      {
        scope: "apply",
        partnerTerms: adding(PHONE),
        choices: [
          { field: "phone", column: "daytime" },
          { field: dob, column: "client_dob" },
        ],
      },
      decision.write.header,
    );
    expect(unread.datesUnread).toBe(true);
    expect(unread.acceptable).toBe(false);
    expect(termsNotAcceptableText({ decision: unread })).toBeUndefined();
  });

  test("says so where the exchange stores no cleaning to hold a layout, or no date can be read", () => {
    const { lineOf } = reviewing({ metadata: METADATA }, adding(PHONE), [
      { field: dob, column: "client_dob" },
    ]);
    expect(dateFormatChoosable(lineOf(dob))).toBe(false);
    expect(fieldLineNotes(lineOf(dob))).toEqual([
      "Its dates are read as MM/DD/YYYY, but they also fit DD/MM/YYYY. If " +
        "MM/DD/YYYY is wrong, write the dates in your file as YYYY-MM-DD.",
    ]);
    expect(
      fieldLineNotes(
        reviewing(own, adding(PHONE), [
          { field: dob, column: "daytime" },
        ]).lineOf(dob),
      ),
    ).toEqual([
      "No single date format fits this column. Choose the column that holds " +
        "the dates, or write its dates all in one format, such as YYYY-MM-DD.",
    ]);
    expect(
      dateFormatText(
        reviewing({}, adding(PHONE), [], FILE, { dob: ["x"] }).lineOf(dob),
      ),
    ).toBe(
      "No single date format fits this column. Choose the column that holds " +
        "the dates, or write its dates all in one format, such as YYYY-MM-DD.",
    );
  });

  test.each([
    ["its columns alone", { metadata: METADATA }],
    ["neither columns nor cleaning", {}],
  ])(
    "written as YYYY-MM-DD, as the line says to, are read so where the exchange stores %s",
    (_, stored) => {
      const columns = [...FILE, "phone"];
      const written = ["1965-04-03", "1970-02-01"];
      const { lineOf, decision } = reviewing(
        stored,
        adding(PHONE),
        [{ field: "phone", column: "phone" }],
        columns,
        { dob: written },
      );
      expect(lineOf(dob).dates).toEqual({
        format: "YYYY-MM-DD",
        formats: ["YYYY-MM-DD"],
        choosable: false,
      });
      const { dataset } = prepareManagedRerunExchange(
        decision.exchangeFile,
        written.map((date) => ({
          ...Object.fromEntries(
            columns.map((name) => [name, VALUES[name] ?? "x"]),
          ),
          dob: date,
        })),
        columns,
      );
      expect(
        written.map((_date, row) => dataset.getField(dob)!.get(row)),
      ).toEqual([["19650403"], ["19700201"]]);
    },
  );

  test("in a layout the stored one does not read says so, and offers the one that does", () => {
    const stated = {
      metadata: METADATA,
      standardization: cleaning(METADATA, "YYYY-MM-DD"),
    };
    const { decision, lineOf, stored } = reviewing(stated, adding(PHONE));
    const line = lineOf(dob);
    expect(line.dates).toEqual({
      format: "YYYY-MM-DD",
      formats: ["MM/DD/YYYY"],
      choosable: true,
    });
    expect(dateFormatChoosable(line)).toBe(true);
    expect(dateFormatText(line)).toBe(
      "Not all dates in this column are written as YYYY-MM-DD. Choose the " +
        "format they are written in.",
    );
    expect(entryOf(decision.exchangeFile, dob)).toEqual(entryOf(stored, dob));

    const chosen = reviewing(stated, adding(PHONE), [
      { field: dob, dateInputFormat: "MM/DD/YYYY" },
    ]);
    expect(layoutOf(chosen.decision.exchangeFile)).toBe("MM/DD/YYYY");
    expect(dateFormatChoosable(chosen.lineOf(dob))).toBe(true);
    expect(dateFormatText(chosen.lineOf(dob))).toBe(
      "Its dates are read as MM/DD/YYYY.",
    );
  });
});

describe("a Social Security number's last four digits", () => {
  const lastFour = nameOf("ssn4");
  const columns = [...FILE, "last4"];
  const metadata: Metadata = [
    ...METADATA,
    { name: "last4", type: "ssn4", role: "linkage", isPayload: false },
  ];

  test.each([
    ["last4", "ssn"],
    ["ssn", "last4"],
  ])("are cleaned for the column they move to, from %s to %s", (from, to) => {
    const entryFrom = (column: string) =>
      entryOf(
        {
          standardization: cleaning(
            metadata.filter(({ name }) => name === column),
          ),
        } as ExchangeSpec,
        lastFour,
      );
    const { decision } = reviewing(
      {
        metadata,
        standardization: cleaning(metadata).map((entry) =>
          entry.output === lastFour ? entryFrom(from)! : entry,
        ),
      },
      adding(PHONE),
      [{ field: lastFour, column: to }],
      columns,
    );
    expect(entryOf(decision.exchangeFile, lastFour)).toEqual(entryFrom(to));
  });
});

describe("a date of birth only a key's condition reads", () => {
  const dob = nameOf("date_of_birth");
  const second: Metadata = [
    ...METADATA,
    {
      name: "client_dob",
      type: "date_of_birth",
      role: "linkage",
      isPayload: false,
    },
  ];

  test.each([
    ["with stated cleaning", cleaning()],
    ["with none", undefined],
  ])("can be marked as not in the file, %s", (_, standardization) => {
    const own = {
      metadata: METADATA,
      ...(standardization !== undefined && { standardization }),
    };
    expect(reviewing(own, onlyWithout(dob)).lineOf(dob).notInFile).toEqual({
      offered: true,
    });
    const { decision } = reviewing(own, onlyWithout(dob), [
      { field: dob, column: null },
    ]);
    expect(decision.acceptable).toBe(true);
    expect(decision.withoutColumn.map(({ name }) => name)).toEqual([dob]);
    expect(entryOf(decision.exchangeFile, dob)).toBeUndefined();
    expect(() => runOver(decision.exchangeFile)).not.toThrow();
  });

  test.each([
    ["another column of the type is declared", { metadata: second }],
    ["the exchange finds one by its name", { standardization: cleaning() }],
  ])("cannot where %s, which is named", (_, own) => {
    const line = reviewing(own, onlyWithout(dob)).lineOf(dob);
    const readInstead = "metadata" in own ? "client_dob" : "dob";
    expect(line.notInFile).toEqual({ readInstead });
    expect(fieldLineNotes(line)).toContain(
      `"Not in my file" is not offered, because this exchange would use ` +
        `"\u2068${readInstead}\u2069" instead.`,
    );
  });

  test("a field a key matches on is never offered as not in the file", () => {
    const { lineOf } = reviewing({ metadata: METADATA }, adding(PHONE));
    expect(lineOf("phone").notInFile).toBeUndefined();
    expect(lineOf(dob).notInFile).toBeUndefined();
  });
});

describe("several columns chosen", () => {
  const last = nameOf("last_name");
  const first = nameOf("first_name");
  const dob = nameOf("date_of_birth");
  const own = { metadata: METADATA };

  test("a line another one depends on offers only what leaves that one as chosen", () => {
    const held = [
      { field: last, column: "notes" },
      { field: "phone", column: "last_name" },
    ];
    const { lineOf } = reviewing(own, adding(PHONE), held);
    expect(lineOf(last).column).toBe("notes");
    expect(lineOf("phone").column).toBe("last_name");
    expect(lineOf(last).columnChoices).toContain("client_dob");
    expect(lineOf(last).columnChoices).not.toContain("last_name");

    const again = withManagedFieldChoice(held, {
      field: last,
      column: "client_dob",
    });
    const after = reviewing(own, adding(PHONE), again);
    expect(after.lineOf(last).column).toBe("client_dob");
    expect(after.lineOf("phone").column).toBe("last_name");
  });

  test("a date of birth read from another line's old column stays there when that line moves again", () => {
    const held = [
      { field: first, column: "notes" },
      { field: dob, column: "first_name" },
      { field: "phone", column: "daytime" },
    ];
    expect(reviewing(own, adding(PHONE), held).lineOf(dob).column).toBe(
      "first_name",
    );
    const after = reviewing(
      own,
      adding(PHONE),
      withManagedFieldChoice(held, { field: first, column: "client_dob" }),
    );
    expect(after.lineOf(first).column).toBe("client_dob");
    expect(after.lineOf(dob).column).toBe("first_name");
    expect(after.decision.acceptable).toBe(true);
  });

  test("one whose column left the file is cleared, and its line says so until it is chosen again", () => {
    const held = [
      { field: "phone", column: "daytime" },
      { field: last, column: "client_dob" },
    ];
    const columns = FILE.filter((name) => name !== "daytime");
    const { decision, stored, lineOf } = reviewing(
      own,
      adding(PHONE),
      held,
      columns,
    );
    const cleared =
      'Your earlier choice, "\u2068daytime\u2069", no longer fits your file ' +
      "and was cleared.";
    expect(lineOf("phone").column).toBeUndefined();
    expect(fieldLineNotes(lineOf("phone"))[0]).toBe(cleared);
    expect(lineOf(last).column).toBe("client_dob");
    expect(decision.acceptable).toBe(false);

    const { linkageTerms } = decision.exchangeFile;
    const next = withManagedFieldChoice(
      managedChoicesHeld(stored, linkageTerms, { columns }, held),
      { field: last, column: "last_name" },
    );
    const back = reviewing(own, adding(PHONE), next);
    expect(back.lineOf("phone").column).toBeUndefined();
    expect(fieldLineNotes(back.lineOf("phone"))[0]).toBe(cleared);
    const chosen = reviewing(
      own,
      adding(PHONE),
      withManagedFieldChoice(next, held[0]),
    );
    expect(chosen.lineOf("phone").column).toBe("daytime");
    expect(chosen.lineOf("phone").cleared).toBeUndefined();
  });

  test("a date format the file's dates no longer fit is cleared, and its line says so", () => {
    const { lineOf } = reviewing(
      { metadata: METADATA, standardization: cleaning() },
      adding(PHONE),
      [{ field: dob, column: "client_dob", dateInputFormat: "YYYYMMDD" }],
    );
    expect(lineOf(dob).column).toBe("client_dob");
    expect(fieldLineNotes(lineOf(dob))[0]).toBe(
      "Your earlier choice, YYYYMMDD, no longer fits your file and was " +
        "cleared.",
    );
  });
});

describe("a field the exchange stores no column for", () => {
  const named = [...FILE, "phone_number"];
  const found = {
    name: "phone_number",
    type: "phone_number",
    role: "linkage",
    isPayload: false,
  };

  test.each([
    ["columns and no cleaning", { metadata: METADATA }, METADATA],
    [
      "columns and cleaning",
      { metadata: METADATA, standardization: cleaning() },
      METADATA,
    ],
    ["neither", {}, inferMetadata(NAMED, [])],
  ])(
    "takes the one a run finds by its name, as a line to check, beside %s",
    (_, own, columns) => {
      const { decision, lineOf } = reviewing(own, adding(PHONE), [], named);
      expect(lineOf("phone")).toMatchObject({
        column: "phone_number",
        toCheck: true,
      });
      expect(lineOf("phone").columnChoices).toContain("daytime");
      expect(decision.acceptable).toBe(true);
      expect(decision.exchangeFile.metadata).toEqual([...columns, found]);
      const entry = entryOf(decision.exchangeFile, "phone");
      if ("standardization" in own)
        expect(entry).toMatchObject({ input: "phone_number" });
      else expect(entry).toBeUndefined();
    },
  );

  test("is not stored for a run's question, which lists no column", () => {
    const { decision, stored } = reviewing({}, adding(PHONE), [], named);
    const { write } = decision;
    const record = {
      ...buildManagedExchangeRecord({
        label: "Riverbend quarterly",
        exchangeFile: stored,
        side: "acceptor",
        sharedSecret: generateSharedSecret(),
      }),
    };
    const atRun = decideManagedTermsChange(record, { ...write, atRun: true });
    expect(atRun.exchangeFile.metadata).toBeUndefined();
    expect(
      decideManagedTermsChange(record, { ...write, atRun: true }, write.header)
        .exchangeFile.metadata,
    ).toBeUndefined();
  });

  const dob = nameOf("date_of_birth");
  const undated = METADATA.filter(({ name }) => name !== "dob");

  test.each([
    ["with no cleaning", undefined],
    ["with cleaning", cleaning(undated)],
  ])(
    "and only a key's condition reads is no longer said to have no column, %s, until the person says the file has none",
    (_, standardization) => {
      const own = {
        metadata: undated,
        ...(standardization !== undefined && { standardization }),
      };
      const open = reviewing(own, onlyWithout(dob));
      expect(open.lineOf(dob).column).toBe("dob");
      expect(open.decision.withoutColumn).toEqual([]);
      expect(open.decision.exchangeFile.metadata).toContainEqual({
        name: "dob",
        type: "date_of_birth",
        role: "linkage",
        isPayload: false,
      });
      const { dataset } = runOver(open.decision.exchangeFile);
      expect(dataset.keyValues(dob, 0)).toEqual(["19651231"]);

      const { decision } = reviewing(own, onlyWithout(dob), [
        { field: dob, column: null },
      ]);
      expect(decision.withoutColumn.map(({ name }) => name)).toEqual([dob]);
      const without = runOver(decision.exchangeFile);
      expect(
        without.metadata.filter(
          ({ type, role }) => type === "date_of_birth" && role === "linkage",
        ),
      ).toEqual([]);
    },
  );
});
