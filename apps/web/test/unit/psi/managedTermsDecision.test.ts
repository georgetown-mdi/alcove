import { describe, expect, test } from "vitest";

import {
  disclosedColumnNames,
  inferMetadata,
} from "@alcove/linkage-terms/metadata";
import { UsageError } from "@alcove/errors/errors";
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
  own: Pick<ExchangeSpec, "metadata" | "standardization"> = {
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
): ManagedTermsColumns {
  return {
    header: managedInputHeaderOf(columns, (name) => values[name] ?? []),
    picks,
  };
}

const PHONE: LinkageField = { name: "phone", type: "phone_number" };
const ROW = {
  first_name: "Ada",
  last_name: "Lovelace",
  dob: "1965-12-10",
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
      dateInputFormat: "YYYY-MM-DD",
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
