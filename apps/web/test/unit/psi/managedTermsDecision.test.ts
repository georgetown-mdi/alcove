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
import { readManagedInputHeader } from "@psi/managed/managedInputHandle";

import {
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
  const UNSHOWN = "they do not show which format they are in";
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
        `Dates in your column born will be read as ${format}, the format they are written in, and not as MM/DD/YYYY.`,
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
    ["fits another as well", "DD/MM/YYYY", BOTH, "they fit MM/DD/YYYY as well"],
    ["fits another as well", "MM/DD/YYYY", BOTH, "they fit DD/MM/YYYY as well"],
    ["fits none", "MM/DD/YYYY", ["3 Dec 1965", "4 Nov 1970"], UNSHOWN],
    ["holds no value", "MM/DD/YYYY", [], UNSHOWN],
  ])(
    "stays where the chosen column %s (%s), and the review names it and asks for a check",
    (_, format, born, doubt) => {
      const { entry, notes } = choosing(kept(format), born);
      expect(entry).toEqual({
        ...kept(format).find(({ output }) => output === dob),
        input: "born",
      });
      expect(notes).toContain(
        `Dates in your column born will be read as ${format}, but ${doubt}. Check that they are ${format}, and`,
      );
    },
  );

  test("is a guess where it does not fit and several others do, and the review names both and asks for a check", () => {
    const { entry, notes } = choosing(kept("YYYY-MM-DD"), BOTH);
    expect(entry?.steps).toEqual(
      kept("MM/DD/YYYY").find(({ output }) => output === dob)?.steps,
    );
    expect(notes).toContain(
      "Dates in your column born will be read as MM/DD/YYYY and not as YYYY-MM-DD, but they fit DD/MM/YYYY as well. Check that they are MM/DD/YYYY, and",
    );
    expect(notes).not.toMatch(/the format they are written in/);
  });

  test("is certain where the layouts that fit read every value as the same date", () => {
    expect(choosing(kept("DD/MM/YYYY"), ["05/05/1965"]).notes).toBe("");
    expect(choosing(kept("YYYY-MM-DD"), ["05/05/1965"]).notes).toMatch(
      /the format they are written in/,
    );
  });

  test.each([
    ["one format", ["31/12/1965"], undefined],
    ["two formats", BOTH, "MM/DD/YYYY, but they fit DD/MM/YYYY as well. Check"],
    ["no format", ["3 Dec 1965"], `MM/DD/YYYY, but ${UNSHOWN}. Check`],
  ])(
    "of a new field is said only where the values do not show one: %s",
    (_, born, said) => {
      const field: LinkageField = { name: "born on", type: "date_of_birth" };
      const standardization = kept("MM/DD/YYYY").filter(
        ({ output }) => output !== dob,
      );
      const kin = dropping(dob) as { partnerTerms: LinkageTerms };
      const decision = decideManagedTermsChange(
        recordHolding({ metadata: OWN_METADATA, standardization }),
        {
          scope: "apply",
          partnerTerms: {
            ...kin.partnerTerms,
            linkageFields: [...kin.partnerTerms.linkageFields, field],
            linkageKeys: [{ name: "birth", elements: [{ field: field.name }] }],
          },
        },
        over(
          columns,
          [{ field: field.name, column: "born" }],
          { born },
          standardization,
        ),
      );
      expect(decision.acceptable).toBe(true);
      const notes = termsOwnSideNotes(decision.ownSideEffects!).join(" ");
      if (said === undefined) expect(notes).toBe("");
      else
        expect(notes).toContain(
          `Dates in your column born will be read as ${said}`,
        );
    },
  );

  test("stays unsaid where it is the one the column is written in, one Alcove does not infer included", () => {
    for (const [format, born] of [
      ["MM/DD/YYYY", ["12/31/1965"]],
      ["DD/MM/YY", ["31/12/65", "05/12/65", "06/11/66"]],
    ] as const) {
      const { entry, notes } = choosing(kept(format), [...born]);
      expect(entry?.steps).toEqual(
        kept(format).find(({ output }) => output === dob)?.steps,
      );
      expect(notes).toBe("");
    }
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
    expect([...header.dateInputFormats]).toEqual([["born", ["MM/DD/YYYY"]]]);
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
