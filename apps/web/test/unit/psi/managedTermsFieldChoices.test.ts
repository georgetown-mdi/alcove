import { describe, expect, test } from "vitest";

import {
  disclosedColumnNames,
  inferMetadata,
} from "@alcove/linkage-terms/metadata";
import {
  statedDateInputFormat,
  withDateInputFormat,
} from "@alcove/standardization/date";
import { decideLinkageTermsVerdict } from "@alcove/standardization/linkageSatisfiability";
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
  managedDateFormatsOf,
  managedInputHeaderOf,
} from "@psi/managed/managedTermsColumns";
import {
  managedDateReads,
  managedFieldLines,
  withManagedFieldChoice,
} from "@psi/managed/managedTermsFieldChoices";
import {
  termsNotAcceptableText,
  termsStopRunText,
} from "@recurring/managedTermsReviewModel";
import { decideManagedTermsChange } from "@psi/managed/managedTermsDecision";
import { prepareManagedRerunExchange } from "@psi/managed/managedPreparedExchange";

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
  const valuesOf = (name: string) => DATES[name] ?? [];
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

  test("cannot be stored alone where the exchange stores neither, so none is offered and the page says to rename it", () => {
    const { decision, lineOf } = reviewing({}, adding(PHONE), choices);
    expect(decision.exchangeFile).not.toHaveProperty("metadata");
    expect(decision.exchangeFile).not.toHaveProperty("standardization");
    expect(lineOf("phone").columnChoices).toEqual([]);
    expect(termsNotAcceptableText({ decision })).toBe(
      "Your input file has no column this exchange can use for: Phone " +
        "number. Nothing was changed. Check that this is the right file, or " +
        "rename the column for each in it to a name Alcove recognizes. If " +
        "that does not help, ask your partner for terms without them.",
    );

    const alone: Array<ManagedOwnSide> = [
      { standardization: [{ output: "phone", input: "daytime" }] },
      {
        metadata: [
          {
            name: "daytime",
            type: "phone_number",
            role: "linkage",
            isPayload: false,
          },
        ],
      },
    ];
    for (const { metadata, standardization } of alone)
      expect(
        decideLinkageTermsVerdict(
          FILE,
          decision.exchangeFile.linkageTerms,
          standardization,
          metadata ?? inferMetadata(FILE, []),
        ).fullySatisfied,
      ).toBe(false);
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
      "This column no longer labels the records in your results. They are " +
        "numbered instead.",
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

  test("say which column is not in the file", () => {
    const { lineOf } = reviewing(
      { metadata: METADATA },
      adding(PHONE),
      [],
      FILE.filter((name) => name !== "dob"),
    );
    const line = lineOf(nameOf("date_of_birth"));
    expect(line.inFile).toBe(false);
    expect(fieldLineNotes(line)[0]).toBe(
      'This exchange reads it from "\u2068dob\u2069", which is not in your ' +
        "file.",
    );
  });

  test("tell two fields of a type apart by the partner's name, escaped", () => {
    const { decision, stored } = reviewing(
      { metadata: METADATA },
      adding({ name: 'other\u200b "last"', type: "last_name" }),
    );
    const labels = fieldLineLabels(
      managedFieldLines(stored, decision.exchangeFile.linkageTerms, {
        columns: FILE,
      }),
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
    expect(dateFormatText(lineOf(dob))).toBe(
      "Its dates fit more than one format: MM/DD/YYYY, DD/MM/YYYY. Each run " +
        "of this exchange reads them as MM/DD/YYYY, and you cannot change " +
        "that here.",
    );
    expect(
      dateFormatText(
        reviewing(own, adding(PHONE), [
          { field: dob, column: "daytime" },
        ]).lineOf(dob),
      ),
    ).toBe("No date this page can read was found in this column.");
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
      `"Not in my file" is not a choice, because this exchange would then ` +
        `read it from "\u2068${readInstead}\u2069".`,
    );
  });

  test("a field a key matches on is never offered as not in the file", () => {
    const { lineOf } = reviewing({ metadata: METADATA }, adding(PHONE));
    expect(lineOf("phone").notInFile).toBeUndefined();
    expect(lineOf(dob).notInFile).toBeUndefined();
  });
});

test("a run that stops says where the column is chosen, where its terms are kept", () => {
  const { decision } = reviewing({ metadata: METADATA }, adding(PHONE));
  const remedy =
    "To go on without them, ask your partner for terms that leave them out.";
  expect(termsStopRunText({ decision }, true)).toMatch(
    new RegExp(`choose a column for each on this page\\. ${remedy}$`),
  );
  expect(termsStopRunText({ decision }, false)).not.toContain("choose");
});
