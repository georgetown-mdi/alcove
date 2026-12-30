import { describe, expect, test } from "vitest";

import PSI from "@openmined/psi.js";

import {
  disclosedColumnNames,
  inferMetadata,
} from "@alcove/linkage-terms/metadata";
import {
  runExchange,
  undeclaredColumnsForOwnResult,
} from "@alcove/exchange/exchange";
import { UsageError } from "@alcove/errors/errors";
import { buildOutputTable } from "@alcove/exchange/payloadExchange";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
import { statedDateInputFormat } from "@alcove/standardization/date";
import { summarizeInvitation } from "@alcove/consent/invitationSummary";

import {
  acquireValidatedManagedInput,
  readManagedInputHeader,
} from "@psi/managed/managedInputHandle";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  decideManagedTermsChange,
  managedTermsShortfall,
} from "@psi/managed/managedTermsDecision";
import {
  managedInputHeaderOf,
  sameManagedInputHeader,
} from "@psi/managed/managedTermsColumns";
import { prepareManagedRerunExchange } from "@psi/managed/managedPreparedExchange";

import {
  termsFieldLabel,
  termsNoColumnNotes,
  termsNotAcceptableText,
  termsOwnSideNotes,
  termsShortfallText,
} from "@recurring/managedTermsReviewModel";
import { ownSideOfTermsRows } from "@recurring/managedDetailModel";

import type {
  LinkageField,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedTermsApplyWrite } from "@psi/managed/managedTermsDecision";
import type { ManagedTermsColumns } from "@psi/managed/managedTermsColumns";
import type { Metadata } from "@alcove/linkage-terms/metadata";

const LINKAGE_COLUMNS = ["first_name", "last_name", "dob", "ssn"];
const OWN_METADATA: Metadata = [
  ...inferMetadata(LINKAGE_COLUMNS, []),
  { name: "notes", type: "other", role: "payload", isPayload: true },
  { name: "daytime", type: "other", role: "ignored", isPayload: false },
];
const FILE_COLUMNS = [...LINKAGE_COLUMNS, "notes", "daytime", "evening"];

const partnerBefore: LinkageTerms = getDefaultLinkageTerms(
  "Agency A",
  inferMetadata(LINKAGE_COLUMNS, []),
);
const ownTerms = deriveAcceptedLinkageTerms(partnerBefore, "Agency B");

function recordHolding(
  own: Pick<ExchangeSpec, "metadata" | "standardization"> &
    Partial<Pick<ExchangeSpec, "includeOwnColumns">> = {
    metadata: OWN_METADATA,
  },
): ManagedExchangeRecord {
  return buildManagedExchangeRecord({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: ownTerms,
      ...own,
    }),
    side: "acceptor",
    sharedSecret: generateSharedSecret(),
  });
}

/** The partner's terms with `fields` added, and a key on each alone. */
function adding(...fields: Array<LinkageField>): ManagedTermsApplyWrite {
  return {
    scope: "apply",
    partnerTerms: {
      ...partnerBefore,
      linkageFields: [...partnerBefore.linkageFields, ...fields],
      linkageKeys: [
        ...partnerBefore.linkageKeys,
        ...fields.map(({ name }) => ({
          name: `by ${name}`,
          elements: [{ field: name }],
        })),
      ],
    },
  };
}

/** The partner's terms without `field` and every key that reads it. */
function dropping(field: string): ManagedTermsApplyWrite {
  return {
    scope: "apply",
    partnerTerms: {
      ...partnerBefore,
      linkageFields: partnerBefore.linkageFields.filter(
        ({ name }) => name !== field,
      ),
      linkageKeys: partnerBefore.linkageKeys.filter(
        ({ elements }) => !elements.some((element) => element.field === field),
      ),
    },
  };
}

const fieldOfType = (type: LinkageField["type"]): string =>
  partnerBefore.linkageFields.find((field) => field.type === type)!.name;

/** The file's columns, `values` by column where the date layout matters. */
function over(
  columns: ReadonlyArray<string>,
  picks: ManagedTermsColumns["picks"] = [],
  values: Partial<Record<string, Array<string>>> = {},
  cleaning?: ExchangeSpec["standardization"],
): ManagedTermsColumns {
  return {
    header: managedInputHeaderOf(
      columns,
      (name) => values[name] ?? [],
      cleaning,
    ),
    picks,
  };
}

const PHONE: LinkageField = { name: "phone", type: "phone_number" };
const ROW = {
  first_name: "Ada",
  last_name: "Lovelace",
  dob: "12/31/1965",
  ssn: "123456781",
  notes: "n",
  daytime: "202-555-0143",
  evening: "202-555-0144",
};

describe("a change that adds a field", () => {
  test("cannot be accepted until the input file is read", () => {
    const decision = decideManagedTermsChange(recordHolding(), adding(PHONE));
    expect(decision.inputNeeded).toBe(true);
    expect(decision.acceptable).toBe(false);
  });

  test("names the field the file has no column for, preselects none, and is not acceptable", () => {
    const decision = decideManagedTermsChange(
      recordHolding(),
      adding(PHONE),
      over(FILE_COLUMNS),
    );
    expect(decision.missing).toEqual([{ field: PHONE }]);
    expect(decision.columnChoices).toEqual(["notes", "daytime", "evening"]);
    expect(decision.acceptable).toBe(false);
    expect(termsNotAcceptableText(decision)).toMatch(/has a column/);
  });

  test.each(["daytime", "evening"])(
    "matches on the column chosen (%s) and does not start sending it, and a run under the result prepares",
    (column) => {
      const record = recordHolding();
      const decision = decideManagedTermsChange(
        record,
        adding(PHONE),
        over(FILE_COLUMNS, [{ field: "phone", column }]),
      );
      expect(decision.acceptable).toBe(true);
      expect(decision.matchedColumns.get("phone")).toBe(column);
      const { exchangeFile } = decision;
      expect(exchangeFile.metadata).toContainEqual({
        name: column,
        type: "phone_number",
        role: "linkage",
        isPayload: false,
      });
      expect(disclosedColumnNames(exchangeFile.metadata ?? [])).toEqual([
        "notes",
      ]);
      expect(exchangeFile.linkageTerms.payload).toEqual(
        record.exchangeFile.linkageTerms.payload,
      );
      expect(() =>
        prepareManagedRerunExchange(exchangeFile, [ROW], FILE_COLUMNS),
      ).not.toThrow();
    },
  );

  test("keeps sending a chosen column that was already sent", () => {
    const { exchangeFile } = decideManagedTermsChange(
      recordHolding(),
      adding(PHONE),
      over(FILE_COLUMNS, [{ field: "phone", column: "notes" }]),
    );
    expect(disclosedColumnNames(exchangeFile.metadata ?? [])).toEqual([
      "notes",
    ]);
  });

  test("needs no choice where the exchange already matches on a column of the type", () => {
    const decision = decideManagedTermsChange(
      recordHolding({
        metadata: [...OWN_METADATA, ...inferMetadata(["phone_number"], [])],
      }),
      adding(PHONE),
      over([...FILE_COLUMNS, "phone_number"]),
    );
    expect(decision.missing).toEqual([]);
    expect(decision.acceptable).toBe(true);
    expect(decision.matchedColumns.get("phone")).toBe("phone_number");
  });

  test("ignores a choice of a column the file does not hold", () => {
    const decision = decideManagedTermsChange(
      recordHolding(),
      adding(PHONE),
      over(FILE_COLUMNS, [{ field: "phone", column: "fax" }]),
    );
    expect(decision.missing).toEqual([{ field: PHONE }]);
    expect(decision.acceptable).toBe(false);
  });

  test("asks for each common ID's own column", () => {
    const ids: Array<LinkageField> = [
      { name: "case number", type: "common_id" },
      { name: "member number", type: "common_id" },
    ];
    const one = decideManagedTermsChange(
      recordHolding(),
      adding(...ids),
      over(FILE_COLUMNS, [{ field: "case number", column: "daytime" }]),
    );
    expect(one.missing).toEqual([
      { field: ids[0], column: "daytime" },
      { field: ids[1] },
    ]);
    expect(one.acceptable).toBe(false);

    const both = decideManagedTermsChange(
      recordHolding(),
      adding(...ids),
      over(FILE_COLUMNS, [
        { field: "case number", column: "daytime" },
        { field: "member number", column: "evening" },
      ]),
    );
    expect(both.acceptable).toBe(true);
    expect(both.matchedColumns.get("case number")).toBe("daytime");
    expect(both.matchedColumns.get("member number")).toBe("evening");
  });
});

describe("this party's own cleaning", () => {
  const authored = () => ({
    metadata: OWN_METADATA,
    standardization: getDefaultStandardization(OWN_METADATA, ownTerms, {
      dateInputFormat: "MM/DD/YYYY",
    }),
  });
  const outputs = (exchangeFile: ExchangeSpec) =>
    exchangeFile.standardization?.map(({ output }) => output);

  test("loses the entry of a field the partner dropped, and a run under the result prepares", () => {
    const ssn = fieldOfType("ssn");
    const record = recordHolding(authored());
    expect(outputs(record.exchangeFile)).toContain(ssn);
    const decision = decideManagedTermsChange(
      record,
      dropping(ssn),
      over(FILE_COLUMNS),
    );
    expect(decision.acceptable).toBe(true);
    expect(outputs(decision.exchangeFile)).not.toContain(ssn);
    expect(decision.exchangeFile.standardization).toEqual(
      record.exchangeFile.standardization?.filter(
        ({ output }) => output !== ssn,
      ),
    );
    expect(() =>
      prepareManagedRerunExchange(decision.exchangeFile, [ROW], FILE_COLUMNS),
    ).not.toThrow();
  });

  test("replaces the entry of a field that kept its name and changed its type", () => {
    const ssn = fieldOfType("ssn");
    const kept = dropping(ssn) as { partnerTerms: LinkageTerms };
    const changed: ManagedTermsApplyWrite = {
      scope: "apply",
      partnerTerms: {
        ...kept.partnerTerms,
        linkageFields: [
          ...kept.partnerTerms.linkageFields,
          { name: ssn, type: "phone_number" },
        ],
        linkageKeys: [
          ...kept.partnerTerms.linkageKeys,
          { name: "by it", elements: [{ field: ssn }] },
        ],
      },
    };
    const record = recordHolding(authored());
    expect(
      decideManagedTermsChange(record, changed, over(FILE_COLUMNS)).acceptable,
    ).toBe(false);
    const { acceptable, exchangeFile } = decideManagedTermsChange(
      record,
      changed,
      over(FILE_COLUMNS, [{ field: ssn, column: "daytime" }]),
    );
    expect(acceptable).toBe(true);
    expect(
      exchangeFile.standardization?.filter(({ output }) => output === ssn),
    ).toEqual([expect.objectContaining({ output: ssn, input: "daytime" })]);
  });

  test("gains the built-in cleaning of a new field, a date's in the layout the file uses", () => {
    const birth: LinkageField = { name: "born", type: "date_of_birth" };
    const dob = fieldOfType("date_of_birth");
    const record = recordHolding({
      ...authored(),
      standardization: authored().standardization.filter(
        ({ output }) => output !== dob,
      ),
    });
    const { exchangeFile } = decideManagedTermsChange(
      record,
      adding(birth),
      over(FILE_COLUMNS, [], { dob: ["12/31/1965", "01/22/1970"] }),
    );
    const entry = exchangeFile.standardization?.find(
      ({ output }) => output === "born",
    );
    expect(entry?.input).toBe("dob");
    expect(JSON.stringify(entry)).toContain('"inputFormat":"MM/DD/YYYY"');
    expect(outputs(exchangeFile)).not.toContain(dob);
  });

  test("reads a new last-four field from the Social Security number column", () => {
    const { acceptable, exchangeFile } = decideManagedTermsChange(
      recordHolding(authored()),
      adding({ name: "last four", type: "ssn4" }),
      over(FILE_COLUMNS),
    );
    expect(acceptable).toBe(true);
    expect(
      exchangeFile.standardization?.find(({ output }) => output === "last four")
        ?.input,
    ).toBe("ssn");
  });

  test("is not stated where the exchange stated none", () => {
    const { exchangeFile } = decideManagedTermsChange(
      recordHolding(),
      adding(PHONE),
      over(FILE_COLUMNS, [{ field: "phone", column: "daytime" }]),
    );
    expect(exchangeFile).not.toHaveProperty("standardization");
  });
});

describe("the cleaning a field had, once a column is chosen for it", () => {
  const lastName = fieldOfType("last_name");
  const steps = [
    { function: "to_upper_case" as const },
    { function: "substring" as const, params: { start: 0, length: 4 } },
  ];
  const ownCleaning = getDefaultStandardization(OWN_METADATA, ownTerms).map(
    (entry) =>
      entry.output === lastName
        ? { output: lastName, input: "last_name", steps, maxPeoplePerValue: 7 }
        : entry,
  );
  const renamed = FILE_COLUMNS.map((name) =>
    name === "last_name" ? "daytime_name" : name,
  );

  test.each([
    ["declared", { metadata: OWN_METADATA }],
    ["inferred", {}],
  ])(
    "keeps its steps and limit on the chosen column, with %s columns, and the review shows them",
    (_, columns) => {
      const record = recordHolding({
        ...columns,
        standardization: ownCleaning,
      });
      const decision = decideManagedTermsChange(
        record,
        adding({ name: "last four", type: "ssn4" }),
        over(renamed, [{ field: lastName, column: "daytime_name" }]),
      );
      expect(decision.acceptable).toBe(true);
      const { standardization } = decision.exchangeFile;
      expect(standardization?.slice(0, ownCleaning.length)).toEqual(
        ownCleaning.map((entry) =>
          entry.output === lastName
            ? { ...entry, input: "daytime_name" }
            : entry,
        ),
      );
      const cleaning = ownSideOfTermsRows(
        decision.exchangeFile,
        decision.matchedColumns,
      ).find(({ label }) => label === "Cleaning");
      expect(cleaning?.values).toContainEqual(
        expect.stringMatching(
          /from column daytime_name: 2 steps, not the built-in ones; .*more than 7 people/,
        ),
      );
    },
  );
});

describe("the date layout of a kept entry, once a column is chosen for it", () => {
  /** Dates that fit MM/DD/YYYY and DD/MM/YYYY, and differ between them. */
  const BOTH = ["03/12/1965", "04/11/1970"];
  const dob = fieldOfType("date_of_birth");
  const kept = (dateInputFormat: string) =>
    getDefaultStandardization(OWN_METADATA, ownTerms, { dateInputFormat });
  const onDatesAlone: ManagedTermsApplyWrite = {
    scope: "apply",
    partnerTerms: {
      ...partnerBefore,
      linkageKeys: [{ name: "birth", elements: [{ field: dob }] }],
    },
  };
  const columns = FILE_COLUMNS.map((name) => (name === "dob" ? "born" : name));
  const choosing = (
    standardization: NonNullable<ExchangeSpec["standardization"]>,
    born: Array<string>,
  ) => {
    const decision = decideManagedTermsChange(
      recordHolding({ metadata: OWN_METADATA, standardization }),
      onDatesAlone,
      over(
        columns,
        [{ field: dob, column: "born" }],
        { born },
        standardization,
      ),
    );
    expect(decision.acceptable).toBe(true);
    return {
      exchangeFile: decision.exchangeFile,
      entry: decision.exchangeFile.standardization?.find(
        ({ output }) => output === dob,
      ),
      notes: termsOwnSideNotes(decision.ownSideEffects!).join(" "),
    };
  };

  test.each([
    ["YYYY-MM-DD", ["1965-12-03", "1970-01-22"]],
    ["DD/MM/YYYY", ["03/12/1965", "22/01/1970"]],
    ["MMDDYYYY", ["12031965", "1221970"]],
  ])(
    "becomes the chosen column's, %s, the review says so, and a run matches on it",
    async (format, born) => {
      const { exchangeFile, entry, notes } = choosing(kept("MM/DD/YYYY"), born);
      expect(entry).toEqual({
        ...kept(format).find(({ output }) => output === dob),
        input: "born",
      });
      expect(notes).toContain(
        `Dates in your column born will be read as ${format}. Check`,
      );

      const people = (dates: Array<string>, column: string) =>
        dates.map((date, index) => ({
          first_name: "Ada",
          last_name: "Lovelace",
          ssn: `12345678${index + 1}`,
          notes: "n",
          daytime: "",
          evening: "",
          [column]: date,
        }));
      const own = prepareManagedRerunExchange(
        exchangeFile,
        people(born, "born"),
        columns,
      );
      const partner = prepareManagedRerunExchange(
        {
          ...exchangeFile,
          linkageTerms: (onDatesAlone as { partnerTerms: LinkageTerms })
            .partnerTerms,
          metadata: inferMetadata(LINKAGE_COLUMNS, []),
          standardization: kept("YYYY-MM-DD"),
          expectedPartnerDeduplicate: undefined,
        },
        people(["1965-12-03", "1970-12-02"], "dob"),
        LINKAGE_COLUMNS,
      );
      // The second person's date is another one, so one pair matches.
      const psiLibrary = await PSI();
      const [partnerEnd, ownEnd] = createMessagePipe();
      const [, result] = await Promise.all([
        runExchange(partnerEnd, "initiator", partner, { psiLibrary }),
        runExchange(ownEnd, "responder", own, { psiLibrary }),
      ]);
      expect(result.associationTable?.map((side) => [...side])).toEqual([
        [0],
        [0],
      ]);
    },
  );

  test.each([
    ["is the one it is written in", "MM/DD/YYYY", ["12/31/1965"]],
    ["is no candidate", "DD/MM/YY", ["31/12/65", "05/12/65", "06/11/66"]],
    ["fits as well as another", "DD/MM/YYYY", BOTH],
    ["fits nothing better than another does", "MM/DD/YYYY", ["3 Dec 1965"]],
    ["has no value to read", "MM/DD/YYYY", []],
  ])("stays where it %s (%s), and the review names it", (_, format, born) => {
    const { entry, notes } = choosing(kept(format), born);
    expect(entry).toEqual({
      ...kept(format).find(({ output }) => output === dob),
      input: "born",
    });
    expect(notes).toBe(
      `Dates in your column born will be read as ${format}. Check that your file writes them that way, and rewrite them if not.`,
    );
  });

  test("becomes the first that fits where several do and it does not", () => {
    const { entry, notes } = choosing(kept("YYYY-MM-DD"), BOTH);
    expect(entry?.steps).toEqual(
      kept("MM/DD/YYYY").find(({ output }) => output === dob)?.steps,
    );
    expect(notes).toMatch(/born will be read as MM\/DD\/YYYY\. Check/);
  });

  test("of new fields is named once for a column, and not where the file lacks it", () => {
    const fields = ["born on", "birthday"].map((name): LinkageField => ({
      name,
      type: "date_of_birth",
    }));
    const standardization = kept("MM/DD/YYYY").filter(
      ({ output }) => output !== dob,
    );
    const notes = (file: Array<string>, picks: ManagedTermsColumns["picks"]) =>
      termsOwnSideNotes(
        decideManagedTermsChange(
          recordHolding({ metadata: OWN_METADATA, standardization }),
          adding(...fields),
          over(file, picks, { born: ["31/12/1965"] }, standardization),
        ).ownSideEffects!,
      ).join(" ");
    const picks = fields.map(({ name }) => ({ field: name, column: "born" }));
    expect(notes(columns, picks)).toBe(
      "Dates in your column born will be read as DD/MM/YYYY. Check that your file writes them that way, and rewrite them if not.",
    );
    expect(notes(columns, [])).toBe("");
  });

  /** The formats the entries on "born" get, and the notes, where `fields` have
   * cleaning in the formats given, `settled` on "born" and others on a column
   * the file lacks, and "added" is new on "born". */
  const sharing = (
    fields: Record<string, string>,
    settled: ReadonlyArray<string>,
    born: Array<string>,
  ) => {
    const typed = (name: string): LinkageField => ({
      name,
      type: "date_of_birth",
    });
    const names = Object.keys(fields);
    const standardization = names.flatMap((name) =>
      getDefaultStandardization(
        OWN_METADATA,
        { ...ownTerms, linkageFields: [typed(name)] },
        { dateInputFormat: fields[name] },
      ).map((entry) => ({
        ...entry,
        input: settled.includes(name) ? "born" : "dob",
      })),
    );
    const record = recordHolding({ metadata: OWN_METADATA, standardization });
    record.exchangeFile.linkageTerms = {
      ...record.exchangeFile.linkageTerms,
      linkageFields: [
        ...record.exchangeFile.linkageTerms.linkageFields,
        ...names.map(typed),
      ],
    };
    const { exchangeFile, ownSideEffects } = decideManagedTermsChange(
      record,
      adding(...[...names, "added"].map(typed)),
      over(
        columns,
        [...names, "added"].map((field) => ({ field, column: "born" })),
        { born },
        standardization,
      ),
    );
    return {
      formats: Object.fromEntries(
        (exchangeFile.standardization ?? [])
          .filter(({ input, output }) => input === "born" && output !== dob)
          .map(({ output, steps }) => [
            output,
            statedDateInputFormat(steps ?? []),
          ]),
      ),
      notes: termsOwnSideNotes(ownSideEffects!).filter((note) =>
        note.startsWith("Dates in"),
      ),
    };
  };
  const READS_DAY_FIRST =
    "Dates in your column born will be read as DD/MM/YYYY. Check that your file writes them that way, and rewrite them if not.";

  test.each([
    ["a new field and a kept entry", { a: "DD/MM/YYYY" }, ["a"], BOTH],
    [
      "a moved entry and one already there, listed after it",
      { b: "MM/DD/YYYY", a: "DD/MM/YYYY" },
      ["a"],
      BOTH,
    ],
    [
      "two moved entries",
      { a: "DD/MM/YYYY", b: "MM/DD/YYYY", c: "YYYY-MM-DD" },
      [],
      BOTH,
    ],
    [
      "entries on a column with no value to read",
      { a: "DD/MM/YYYY", b: "MM/DD/YYYY" },
      ["a"],
      [],
    ],
  ])("is one for %s on one column", (_, fields, settled, born) => {
    const { formats, notes } = sharing(fields, settled, born);
    expect(formats).toEqual(
      Object.fromEntries(
        [...Object.keys(fields), "added"].map((name) => [name, "DD/MM/YYYY"]),
      ),
    );
    expect(notes).toEqual([READS_DAY_FIRST]);
  });

  test("is not that of an entry already on the column where another reads more", () => {
    expect(
      sharing({ a: "DD/MM/YYYY", b: "YYYY-MM-DD" }, ["a"], ["12/31/1965"])
        .formats,
    ).toMatchObject({ a: "DD/MM/YYYY", b: "MM/DD/YYYY" });
  });

  test("stays for two kept entries on one column that differ, and only the new field's is named", () => {
    const { formats, notes } = sharing(
      { a: "DD/MM/YYYY", b: "MM/DD/YYYY" },
      ["a", "b"],
      BOTH,
    );
    expect(formats).toEqual({
      a: "DD/MM/YYYY",
      b: "MM/DD/YYYY",
      added: "DD/MM/YYYY",
    });
    expect(notes).toEqual([READS_DAY_FIRST]);
  });

  test("is the one its own steps read, and they are kept", () => {
    const steps = [
      {
        function: "replace_regex" as const,
        params: { pattern: "[.]", replacement: "/" },
      },
      {
        function: "parse_date" as const,
        params: { inputFormat: "MM/DD/YYYY", outputFormat: "YYYYMMDD" },
      },
    ];
    const own = kept("MM/DD/YYYY").map((entry) =>
      entry.output === dob ? { ...entry, steps } : entry,
    );
    expect(choosing(own, ["31.12.1965"]).entry?.steps).toEqual([
      steps[0],
      {
        ...steps[1],
        params: { ...steps[1].params, inputFormat: "DD/MM/YYYY" },
      },
    ]);
    expect(choosing(own, ["12.31.1965"]).entry?.steps).toEqual(steps);
  });
});

describe("a column chosen where the exchange declares none of its own", () => {
  const withRow = (columns: ReadonlyArray<string>) =>
    Object.fromEntries(
      columns.map((name) => [
        name,
        (ROW as Record<string, string>)[name] ?? "x",
      ]),
    );
  /** The result file's header for a run under `exchangeFile` over `columns`. */
  const resultHeader = (
    exchangeFile: ExchangeSpec,
    columns: Array<string>,
  ): Array<string> => {
    const rows = [withRow(columns)];
    const prepared = prepareManagedRerunExchange(exchangeFile, rows, columns);
    expect(disclosedColumnNames(prepared.metadata)).toEqual([]);
    return buildOutputTable(
      [[0], [0]],
      rows,
      prepared.metadata,
      { columns: [], rowIndices: [], rows: [] },
      prepared.includeOwnColumns,
      undeclaredColumnsForOwnResult(prepared),
    ).headers;
  };
  const notesOf = (
    ...change: Parameters<typeof decideManagedTermsChange>
  ): string =>
    termsOwnSideNotes(decideManagedTermsChange(...change).ownSideEffects!).join(
      " ",
    );

  test("is stored as cleaning alone, and this and a later result file keep every column", () => {
    const record = recordHolding({ includeOwnColumns: "all" });
    const change = [
      record,
      adding(PHONE),
      over(FILE_COLUMNS, [{ field: "phone", column: "daytime" }], {
        dob: ["12/31/1965", "01/22/1970"],
      }),
    ] as const;
    const { acceptable, exchangeFile } = decideManagedTermsChange(...change);
    expect(acceptable).toBe(true);
    expect(exchangeFile).not.toHaveProperty("metadata");
    const { standardization, linkageTerms } = exchangeFile;
    expect(standardization?.filter(({ output }) => output !== "phone")).toEqual(
      getDefaultStandardization(
        inferMetadata(LINKAGE_COLUMNS, []),
        linkageTerms,
        { dateInputFormat: "MM/DD/YYYY" },
      ),
    );
    expect(
      standardization?.find(({ output }) => output === "phone")?.input,
    ).toBe("daytime");

    for (const columns of [FILE_COLUMNS, [...FILE_COLUMNS, "county"]])
      expect(resultHeader(exchangeFile, columns)).toEqual(
        resultHeader(record.exchangeFile, columns),
      );
    expect(resultHeader(exchangeFile, [...FILE_COLUMNS, "county"])).toEqual(
      expect.arrayContaining(["notes", "daytime", "evening", "county"]),
    );
    expect(notesOf(...change)).toMatch(/keeps the cleaning listed below/);
    expect(notesOf(...change)).not.toMatch(/result file/);
  });

  test("declares every column of the file where it is the record identifier, and the review says what changes", () => {
    const columns = ["id", ...FILE_COLUMNS];
    const record = recordHolding({ includeOwnColumns: "all" });
    const change = [
      record,
      adding({ name: "member number", type: "common_id" }),
      over(columns, [{ field: "member number", column: "id" }]),
    ] as const;
    const { acceptable, exchangeFile } = decideManagedTermsChange(...change);
    expect(acceptable).toBe(true);
    expect(exchangeFile).not.toHaveProperty("standardization");
    expect(exchangeFile.metadata?.map(({ name }) => name)).toEqual(columns);
    expect(resultHeader(exchangeFile, columns)).toEqual([
      "your_row",
      "partner_row",
      ...columns,
    ]);
    const notes = notesOf(...change);
    expect(notes).toMatch(/only a later file has/);
    expect(notes).toMatch(/hold your own row number, and not your column id/);
    expect(notes).not.toMatch(/no longer hold/);
  });

  test("is said not to count toward the cleaning's screens where it is a name", () => {
    const columns = ["last_name", "dob", "ssn", "given"];
    const change = [
      recordHolding({}),
      adding({ name: "last four", type: "ssn4" }),
      over(columns, [{ field: fieldOfType("first_name"), column: "given" }]),
    ] as const;
    expect(decideManagedTermsChange(...change).acceptable).toBe(true);
    expect(notesOf(...change)).toMatch(/does not read these columns: given\./);
  });
});

describe("the columns the review's notes name", () => {
  test("hold a chosen column the screens pass over for an earlier one of its type", () => {
    const given: LinkageField = { name: "given name", type: "first_name" };
    const first = fieldOfType("first_name");
    const cleaning = getDefaultStandardization(OWN_METADATA, ownTerms).map(
      (entry) =>
        entry.output === first ? { ...entry, input: "nickname" } : entry,
    );
    const decision = decideManagedTermsChange(
      recordHolding({ standardization: cleaning }),
      adding(given),
      over([...LINKAGE_COLUMNS, "given"], [{ field: first, column: "given" }]),
    );
    expect(decision.matchedColumns.get(first)).toBe("given");
    expect(decision.ownSideEffects?.columnsNotScreenedBy).toEqual(["given"]);
  });

  test("are all named, however long the list", () => {
    const names = [`a${"b".repeat(200)}`, `c${"d".repeat(200)}`, "last one"];
    const [note] = termsOwnSideNotes({
      cleaningStored: false,
      columnsStored: false,
      dateFormats: [],
      columnsNotScreenedBy: [],
      resultColumnsLost: names,
      resultColumnsGained: [],
    });
    expect(note).toContain(names.join(", "));
  });
});

describe("what accepting changes in the result file", () => {
  const notesOf = (decision: ReturnType<typeof decideManagedTermsChange>) =>
    termsOwnSideNotes(decision.ownSideEffects!).join(" ");

  test("is said where the new terms match on the common ID that labelled the rows", () => {
    const decision = decideManagedTermsChange(
      recordHolding({
        metadata: [
          ...OWN_METADATA,
          {
            name: "medicaid_id",
            type: "common_id",
            role: "linkage",
            isPayload: false,
          },
        ],
      }),
      adding({ name: "member number", type: "common_id" }),
      over([...FILE_COLUMNS, "medicaid_id"]),
    );
    expect(decision.missing).toEqual([]);
    expect(notesOf(decision)).toMatch(
      /your own row number, and not your column medicaid_id/,
    );
  });

  test("is said where a chosen column joins it, and nothing is said where nothing changes", () => {
    const choosing = (column: string) =>
      decideManagedTermsChange(
        recordHolding({ metadata: OWN_METADATA, includeOwnColumns: "all" }),
        adding(PHONE),
        over(FILE_COLUMNS, [{ field: "phone", column }]),
      );
    expect(notesOf(choosing("evening"))).toMatch(
      /will also hold .*: evening\./,
    );
    expect(notesOf(choosing("daytime"))).toBe("");
  });
});

test("a common ID's name reads the same in its choice, the rows, and the full terms", () => {
  const field: LinkageField = { name: 'ID\u200b "x"', type: "common_id" };
  const { exchangeFile, matchedColumns } = decideManagedTermsChange(
    recordHolding({
      metadata: OWN_METADATA,
      standardization: getDefaultStandardization(OWN_METADATA, ownTerms),
    }),
    adding(field),
    over(FILE_COLUMNS, [{ field: field.name, column: "daytime" }]),
  );
  const { linkageTerms } = exchangeFile;
  const label = 'Common ID "ID\\u200b \\"x\\""';
  expect(termsFieldLabel(field, linkageTerms)).toBe(label);
  const [matched, cleaning] = ownSideOfTermsRows(exchangeFile, matchedColumns);
  expect(matched.values).toContain(`${label}, from column daytime`);
  expect(cleaning.values?.join()).toContain(`${label}, from column daytime:`);
  expect(
    summarizeInvitation({
      linkageTerms,
      expires: "2027-01-01T00:00:00.000Z",
    }).linkageFields.map((shown) => shown.label),
  ).toContain(label);
});

describe("a change that leaves what is matched on alone", () => {
  const sendingMore: ManagedTermsApplyWrite = {
    scope: "apply",
    partnerTerms: { ...partnerBefore, payload: { send: [{ name: "county" }] } },
  };

  test("needs no input file, and shows the columns matched on", () => {
    const decision = decideManagedTermsChange(recordHolding(), sendingMore);
    expect(decision.inputNeeded).toBe(false);
    expect(decision.acceptable).toBe(true);
    expect(decision.exchangeFile.metadata).toEqual(OWN_METADATA);
    const [matched] = ownSideOfTermsRows(
      decision.exchangeFile,
      decision.matchedColumns,
    );
    expect(matched.values).toHaveLength(partnerBefore.linkageFields.length);
  });

  test("needs it where the exchange declares no columns of its own", () => {
    const record = recordHolding({});
    expect(decideManagedTermsChange(record, sendingMore).inputNeeded).toBe(
      true,
    );
    const decision = decideManagedTermsChange(
      record,
      sendingMore,
      over(FILE_COLUMNS),
    );
    expect(decision.acceptable).toBe(true);
    expect(decision.exchangeFile).not.toHaveProperty("metadata");
  });
});

describe("a date of birth that only a key's condition reads", () => {
  const BORN: LinkageField = { name: "birth date", type: "date_of_birth" };
  const COLUMNS = ["first_name", "last_name", "ssn", "born", "notes"];
  const VALUES = { born: ["12/31/1965", "01/22/1970"] };
  const without = (
    dropping(fieldOfType("date_of_birth")) as {
      partnerTerms: LinkageTerms;
    }
  ).partnerTerms;
  const conditional = (...fields: Array<LinkageField>) => ({
    scope: "apply" as const,
    partnerTerms: {
      ...without,
      linkageFields: [...without.linkageFields, BORN, ...fields],
      linkageKeys: [
        ...without.linkageKeys.filter(({ condition }) => !condition),
        ...fields.map(({ name }) => ({
          name: `by ${name}`,
          elements: [{ field: name }],
        })),
        {
          name: "last name, no date",
          elements: [{ field: fieldOfType("last_name") }],
          condition: { missingField: BORN.name },
        },
      ],
    },
  });
  const row = { ...ROW, born: "12/31/1965" };

  test("is offered a column and can go without one, and the review says what follows", () => {
    const decision = decideManagedTermsChange(
      recordHolding({}),
      conditional(),
      over(COLUMNS, [], VALUES),
    );
    expect(decision.missing).toEqual([{ field: BORN, optional: true }]);
    expect(decision.columnChoices).toContain("born");
    expect(decision.acceptable).toBe(true);
    expect(termsNotAcceptableText(decision)).toBeUndefined();
    expect(termsNoColumnNotes(decision)).toEqual([
      "Your exchange reads no date of birth from this file, so every record of yours counts as having none. A linkage key that matches only where a record has none can then match any of your records. If your file has a date of birth, choose its column above.",
    ]);
    expect(() =>
      prepareManagedRerunExchange(decision.exchangeFile, [row], COLUMNS),
    ).not.toThrow();
  });

  test.each([
    ["inferred", {}],
    ["declared", { metadata: inferMetadata(COLUMNS, []) }],
  ])("is read from the column chosen, with %s columns", (_name, own) => {
    const decision = decideManagedTermsChange(
      recordHolding(own),
      conditional(),
      over(COLUMNS, [{ field: BORN.name, column: "born" }], VALUES),
    );
    expect(decision.missing).toEqual([
      { field: BORN, optional: true, column: "born" },
    ]);
    expect(decision.acceptable).toBe(true);
    expect(decision.matchedColumns.get(BORN.name)).toBe("born");
    expect(termsNoColumnNotes(decision)).toEqual([]);
    const { metadata } = prepareManagedRerunExchange(
      decision.exchangeFile,
      [row],
      COLUMNS,
    );
    expect(disclosedColumnNames(metadata)).toEqual([]);
  });

  test("does not stand in for a field that needs a column", () => {
    const decision = decideManagedTermsChange(
      recordHolding({}),
      conditional(PHONE),
      over(COLUMNS, [{ field: BORN.name, column: "born" }], VALUES),
    );
    expect(decision.missing).toEqual([
      { field: PHONE },
      { field: BORN, optional: true, column: "born" },
    ]);
    expect(decision.acceptable).toBe(false);
    expect(termsNotAcceptableText(decision)).toMatch(
      /every field above that is not marked optional has a column/,
    );
  });

  test("is asked for once with a date of birth a key matches on, as needing a column", () => {
    const matched: LinkageField = { name: "dob", type: "date_of_birth" };
    const decided = (picks: ManagedTermsColumns["picks"]) =>
      decideManagedTermsChange(
        recordHolding({}),
        conditional(matched),
        over(COLUMNS, picks, VALUES),
      );
    expect(decided([]).missing).toEqual([{ field: matched }]);
    expect(decided([]).acceptable).toBe(false);
    const { acceptable, matchedColumns } = decided([
      { field: matched.name, column: "born" },
    ]);
    expect(acceptable).toBe(true);
    expect(matchedColumns.get(matched.name)).toBe("born");
    expect(matchedColumns.get(BORN.name)).toBe("born");
  });

  test("sends a run in progress to the page, which offers the column, unless the file has one", () => {
    const shortfall = managedTermsShortfall(
      recordHolding({}),
      conditional(),
      over(COLUMNS).header,
    );
    expect(shortfall).toEqual({
      kind: "columns",
      missing: [BORN],
      optional: true,
    });
    expect(termsShortfallText(shortfall!, conditional().partnerTerms)).toMatch(
      /choose the column, or apply them without one/,
    );
    expect(
      managedTermsShortfall(
        recordHolding({}),
        conditional(),
        over([...COLUMNS, "dob"]).header,
      ),
    ).toBeUndefined();
  });
});

describe("the record identifier chosen after another column was", () => {
  const COLUMNS = ["id", ...FILE_COLUMNS];
  const MEMBER: LinkageField = { name: "member number", type: "common_id" };
  const row = { ...ROW, id: "7" };
  const both = adding(PHONE, MEMBER);
  const earlier = () =>
    decideManagedTermsChange(
      recordHolding({ includeOwnColumns: "all" }),
      adding(PHONE),
      over(COLUMNS, [{ field: PHONE.name, column: "daytime" }]),
    ).exchangeFile;

  test("leaves that column matched on, and starts and stops sending none", () => {
    const before = earlier();
    expect(before).not.toHaveProperty("metadata");
    const { acceptable, exchangeFile, matchedColumns } =
      decideManagedTermsChange(
        { ...recordHolding(), exchangeFile: before },
        both,
        over(COLUMNS, [{ field: MEMBER.name, column: "id" }]),
      );
    expect(acceptable).toBe(true);
    expect(matchedColumns.get(PHONE.name)).toBe("daytime");
    expect(matchedColumns.get(MEMBER.name)).toBe("id");
    expect(exchangeFile.metadata).toContainEqual({
      name: "daytime",
      type: "phone_number",
      role: "linkage",
      isPayload: false,
    });
    expect(exchangeFile.metadata).toContainEqual(
      expect.objectContaining({ name: "evening", role: "ignored" }),
    );
    const sentUnder = (document: ExchangeSpec) =>
      disclosedColumnNames(
        prepareManagedRerunExchange(document, [row], COLUMNS).metadata,
      );
    expect(sentUnder(exchangeFile)).toEqual(sentUnder(before));
    expect(sentUnder(exchangeFile)).toEqual([]);
    expect(exchangeFile.linkageTerms.payload).toEqual(
      before.linkageTerms.payload,
    );
  });

  test("leaves a new field of that column's type to be chosen for", () => {
    const second: LinkageField = { name: "second phone", type: "phone_number" };
    const decision = decideManagedTermsChange(
      { ...recordHolding(), exchangeFile: earlier() },
      adding(PHONE, MEMBER, second),
      over(COLUMNS, [{ field: MEMBER.name, column: "id" }]),
    );
    expect(decision.missing).toContainEqual({ field: second });
    expect(decision.acceptable).toBe(false);
  });
});

describe("why a run in progress cannot take a change on", () => {
  const header = over(FILE_COLUMNS).header;

  test("names the fields with no column", () => {
    const shortfall = managedTermsShortfall(
      recordHolding(),
      adding(PHONE),
      header,
    );
    expect(shortfall).toEqual({ kind: "columns", missing: [PHONE] });
    expect(
      termsShortfallText(
        shortfall!,
        (adding(PHONE) as { partnerTerms: LinkageTerms }).partnerTerms,
      ),
    ).toMatch(/choose the column/);
  });

  test("is nothing where the file covers the change", () => {
    expect(
      managedTermsShortfall(
        recordHolding(),
        dropping(fieldOfType("ssn")),
        header,
      ),
    ).toBeUndefined();
  });

  test("is not asked over a file with an unnamed column that the exchange cannot take, which stops the run first", async () => {
    const source = {
      kind: "file",
      file: new File([`${FILE_COLUMNS.join(",")},\n`], "input.csv"),
    } as const;
    await expect(
      acquireValidatedManagedInput(recordHolding({}).exchangeFile, source),
    ).rejects.toThrow(/has an empty name/);
    await acquireValidatedManagedInput(recordHolding().exchangeFile, source);
    expect(
      managedTermsShortfall(
        recordHolding(),
        dropping(fieldOfType("ssn")),
        over([...FILE_COLUMNS, ""]).header,
      ),
    ).toBeUndefined();
  });

  test("names the rule terms no run accepts break", () => {
    const [first, ...rest] = partnerBefore.linkageKeys;
    const shortfall = managedTermsShortfall(
      recordHolding(),
      {
        scope: "apply",
        partnerTerms: {
          ...partnerBefore,
          linkageKeys: [
            {
              ...first,
              elements: [
                {
                  ...first.elements[0],
                  transform: [{ function: "pad_left", params: {} }],
                },
                ...first.elements.slice(1),
              ],
            },
            ...rest,
          ],
        },
      },
      header,
    );
    expect(shortfall).toEqual({
      kind: "not-runnable",
      cause: expect.any(UsageError),
    });
  });
});

test("a key whose own rule drops every record is not acceptable, before or during a run", () => {
  const dob = fieldOfType("date_of_birth");
  const write: ManagedTermsApplyWrite = {
    scope: "apply",
    partnerTerms: {
      ...partnerBefore,
      linkageKeys: [
        ...partnerBefore.linkageKeys,
        {
          name: "birthday",
          elements: [
            {
              field: dob,
              transform: [
                { function: "parse_date", params: { inputFormat: "MM/DD" } },
              ],
            },
          ],
        },
      ],
    },
  };
  const decision = decideManagedTermsChange(
    recordHolding(),
    write,
    over(FILE_COLUMNS),
  );
  expect(decision.acceptable).toBe(false);
  expect(decision.missing).toEqual([]);
  expect(termsNotAcceptableText(decision)).toMatch(/drops every record/);
  expect(
    managedTermsShortfall(recordHolding(), write, over(FILE_COLUMNS).header),
  ).toEqual({ kind: "dead-keys" });
});

describe("the input file's header", () => {
  const file = (text: string) =>
    ({ kind: "file", file: new File([text], "input.csv") }) as const;

  test("holds the columns and the date layouts, and no value", async () => {
    const header = await readManagedInputHeader(
      file("name,born\nAda,12/31/1965\nGrace,01/22/1970\n"),
    );
    expect(header.columns).toEqual(["name", "born"]);
    expect([...header.dateInputFormats]).toEqual([["born", "MM/DD/YYYY"]]);
    expect(
      JSON.stringify([header.columns, [...header.dateInputFormats]]),
    ).not.toMatch(/Ada|1965/);
  });

  test("differs where a column or a date layout does, and not where only rows do", async () => {
    const read = (text: string) => readManagedInputHeader(file(text));
    const shown = await read("name,born\nAda,12/31/1965\n");
    expect(
      sameManagedInputHeader(shown, await read("name,born\nBo,11/30/1966\n")),
    ).toBe(true);
    expect(
      sameManagedInputHeader(shown, await read("name,birth\nAda,12/31/1965\n")),
    ).toBe(false);
    expect(
      sameManagedInputHeader(shown, await read("name,born\nAda,31/12/1965\n")),
    ).toBe(false);
  });
});
