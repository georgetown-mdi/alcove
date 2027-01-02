import { describe, expect, test } from "vitest";

import {
  disclosedColumnNames,
  inferMetadata,
  termsStatingDeclaredPayloadSend,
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
  weighManagedTermsChange,
} from "@psi/managed/managedTermsDecision";
import {
  managedInputHeaderOf,
  noMatchingColumnIn,
  sameManagedInputHeader,
} from "@psi/managed/managedTermsColumns";
import {
  termsNoColumnNotes,
  termsNotAcceptableText,
  termsStopRunText,
} from "@recurring/managedTermsReviewModel";
import { assessManagedInputColumns } from "@psi/managed/managedInputGuard";
import { managedTermsChangeSummary } from "@recurring/managedTermsSummaryRows";
import { prepareManagedRerunExchange } from "@psi/managed/managedPreparedExchange";
import { readManagedInputHeader } from "@psi/managed/managedInputHandle";

import type {
  LinkageField,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedTermsDecision } from "@psi/managed/managedTermsDecision";
import type { Metadata } from "@alcove/linkage-terms/metadata";

const LINKAGE_COLUMNS = ["first_name", "last_name", "dob", "ssn"];
const OWN_METADATA: Metadata = [
  ...inferMetadata(LINKAGE_COLUMNS, []),
  { name: "notes", type: "other", role: "payload", isPayload: true },
];
const FILE_COLUMNS = [...LINKAGE_COLUMNS, "notes", "daytime"];
const PHONE_METADATA = [...OWN_METADATA, ...inferMetadata(["phone"], [])];

const partnerBefore: LinkageTerms = getDefaultLinkageTerms(
  "Agency A",
  inferMetadata(LINKAGE_COLUMNS, []),
);
const ownTerms = deriveAcceptedLinkageTerms(partnerBefore, "Agency B");

type OwnSide = Pick<ExchangeSpec, "metadata" | "standardization">;

function recordHolding(
  own: OwnSide = { metadata: OWN_METADATA },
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

const statedCleaning = (metadata: Metadata = OWN_METADATA): OwnSide => ({
  metadata,
  standardization: getDefaultStandardization(metadata, ownTerms, {
    dateInputFormat: "MM/DD/YYYY",
  }),
});

const applying = (partnerTerms: LinkageTerms) =>
  ({ scope: "apply", partnerTerms }) as const;

/** `terms` with `fields` added, and a key on each alone. */
function adding(
  fields: ReadonlyArray<LinkageField>,
  terms: LinkageTerms = partnerBefore,
): LinkageTerms {
  return {
    ...terms,
    linkageFields: [...terms.linkageFields, ...fields],
    linkageKeys: [
      ...terms.linkageKeys,
      ...fields.map(({ name }) => ({
        name: `by ${name}`,
        elements: [{ field: name }],
      })),
    ],
  };
}

/** The partner's terms without `field` and every key that reads it. */
function dropping(field: string, terms = partnerBefore): LinkageTerms {
  return {
    ...terms,
    linkageFields: terms.linkageFields.filter(({ name }) => name !== field),
    linkageKeys: terms.linkageKeys.filter(
      ({ elements, condition }) =>
        condition?.missingField !== field &&
        !elements.some((element) => element.field === field),
    ),
  };
}

const fieldOfType = (type: LinkageField["type"]): string =>
  partnerBefore.linkageFields.find((field) => field.type === type)!.name;

const PHONE: LinkageField = { name: "phone", type: "phone_number" };
const VALUES: Record<string, string> = {
  first_name: "Ada",
  last_name: "Lovelace",
  dob: "12/31/1965",
  born: "12/31/1965",
  ssn: "123456781",
  phone: "202-555-0143",
  zip: "10001",
};
const rowOver = (columns: ReadonlyArray<string>) =>
  Object.fromEntries(columns.map((name) => [name, VALUES[name] ?? "x"]));

/** The decision on `partnerTerms` over a file with `columns`. */
function decided(
  record: ManagedExchangeRecord,
  partnerTerms: LinkageTerms,
  columns: ReadonlyArray<string> = FILE_COLUMNS,
): ManagedTermsDecision {
  return decideManagedTermsChange(
    record,
    applying(partnerTerms),
    managedInputHeaderOf(record.exchangeFile, columns, (name) => [
      VALUES[name] ?? "",
    ]),
  );
}

const prepare = (exchangeFile: ExchangeSpec, columns: ReadonlyArray<string>) =>
  prepareManagedRerunExchange(exchangeFile, [rowOver(columns)], [...columns]);

describe("a change that adds a field", () => {
  test("cannot be accepted until the input file is read", () => {
    const decision = decideManagedTermsChange(
      recordHolding(),
      applying(adding([PHONE])),
    );
    expect(decision.inputNeeded).toBe(true);
    expect(decision.acceptable).toBe(false);
  });

  test("is not acceptable where the file has no column for it, as a run would refuse", () => {
    const decision = decided(recordHolding(), adding([PHONE]));
    expect(decision.missing).toEqual([{ field: PHONE }]);
    expect(decision.acceptable).toBe(false);
    expect(() => prepare(decision.exchangeFile, FILE_COLUMNS)).toThrow(
      UsageError,
    );
    expect(termsNotAcceptableText({ decision })).toBe(
      "To accept these terms, choose a column for: Phone number. If your " +
        "file has no such column, ask your partner for terms without it.",
    );
  });

  test.each([
    ["declares one", { metadata: PHONE_METADATA }, PHONE_METADATA],
    ["declares columns without one", undefined, PHONE_METADATA],
    ["declares none", {}, inferMetadata([...LINKAGE_COLUMNS, "phone"], [])],
  ])(
    "is acceptable where the file has a column for it by its name and the exchange %s, and sends nothing more",
    (_, own, stored) => {
      const record = recordHolding(own);
      const columns = [...FILE_COLUMNS, "phone"];
      const decision = decided(record, adding([PHONE]), columns);
      expect(decision.missing).toEqual([]);
      expect(decision.acceptable).toBe(true);
      expect(decision.exchangeFile.metadata).toEqual(stored);
      expect(decision.exchangeFile.linkageTerms.payload).toEqual(
        record.exchangeFile.linkageTerms.payload,
      );
      const sent = (document: ExchangeSpec) =>
        disclosedColumnNames(prepare(document, columns).metadata);
      expect(sent(decision.exchangeFile)).toEqual(sent(record.exchangeFile));
    },
  );

  test("is not matched on a column because the partner named the field after it", () => {
    const named: LinkageField = { name: "notes", type: "phone_number" };
    const decision = decided(recordHolding(), adding([named]));
    expect(decision.missing).toEqual([{ field: named }]);
    expect(decision.acceptable).toBe(false);
  });

  test("names a column the exchange reads that the file no longer holds", () => {
    const decision = decided(
      recordHolding(statedCleaning(PHONE_METADATA)),
      adding([PHONE]),
      ["first_name", "last_name", "ssn", "phone", "notes"],
    );
    expect(decision.missing).toEqual([
      {
        field: expect.objectContaining({ type: "date_of_birth" }),
        column: "dob",
      },
    ]);
    expect(termsNotAcceptableText({ decision })).toContain(
      "choose a column for: Date of birth.",
    );
  });

  test("is not acceptable over a file without a column the exchange sends, and names it", () => {
    const columns = [...LINKAGE_COLUMNS, "phone"];
    const decision = decided(
      recordHolding({ metadata: PHONE_METADATA }),
      adding([PHONE]),
      columns,
    );
    expect(() => prepare(decision.exchangeFile, columns)).toThrow(
      /lacks a column you send to your partner: notes/,
    );
    expect(decision.acceptable).toBe(false);
    expect(termsNotAcceptableText({ decision })).toBe(
      "Your file lacks a column you send to your partner: notes. Add it " +
        "back, or check that this is the right file.",
    );
  });

  test("escapes the partner's name for a common ID", () => {
    const id: LinkageField = { name: 'ID\u200b "x"', type: "common_id" };
    expect(
      termsNotAcceptableText({
        decision: decided(recordHolding(), adding([id])),
      }),
    ).toContain('Common ID "ID\\u200b \\"x\\""');
  });
});

describe("a change of who receives the result", () => {
  const sentLines = (decision: ManagedTermsDecision) =>
    managedTermsChangeSummary(decision).sent;
  const giving = (expectsOutput: boolean): LinkageTerms => ({
    ...partnerBefore,
    output: { expectsOutput, shareWithPartner: true },
  });
  const deciding = (
    from: boolean,
    to: boolean,
    metadata: Metadata | undefined = OWN_METADATA,
  ) =>
    decideManagedTermsChange(
      buildManagedExchangeRecord({
        label: "Riverbend quarterly",
        exchangeFile: composeManagedExchangeFile({
          connection: { channel: "webrtc", host: "signaling.example.org" },
          linkageTerms: deriveAcceptedLinkageTerms(giving(from), "Agency B"),
          metadata,
        }),
        side: "acceptor",
        sharedSecret: generateSharedSecret(),
      }),
      applying(giving(to)),
    );
  const statedSend = (document: ExchangeSpec) => {
    const { linkageTerms, metadata } = prepare(document, FILE_COLUMNS);
    return termsStatingDeclaredPayloadSend(
      linkageTerms,
      metadata,
    ).payload?.send?.map(({ name }) => name);
  };

  test("that starts sending this party's columns names them", () => {
    const decision = deciding(false, true);
    expect(statedSend(decision.before)).toBeUndefined();
    expect(statedSend(decision.exchangeFile)).toEqual(["notes"]);
    expect(sentLines(decision)).toEqual([
      "With these terms, your partner also receives these columns from you: " +
        '"notes".',
    ]);
  });

  test("that stops sending them names them", () => {
    const decision = deciding(true, false);
    expect(statedSend(decision.before)).toEqual(["notes"]);
    expect(statedSend(decision.exchangeFile)).toBeUndefined();
    expect(sentLines(decision)).toEqual([
      "With these terms, your partner will not receive these columns from " +
        'you: "notes".',
    ]);
  });

  test("says nothing where nothing changes, or no column is sent", () => {
    expect(sentLines(deciding(true, true))).toEqual([]);
    expect(
      sentLines(deciding(false, true, PHONE_METADATA.slice(0, 4))),
    ).toEqual([]);
    const inferred = decided(recordHolding({}), {
      ...adding([PHONE]),
      output: { expectsOutput: false, shareWithPartner: true },
    });
    expect(sentLines(inferred)).toEqual([]);
  });

  test("escapes the columns' names", () => {
    const named: Metadata = [
      ...OWN_METADATA,
      { name: "n\u200bote", type: "other", role: "payload", isPayload: true },
    ];
    expect(sentLines(deciding(false, true, named))[0]).toContain(
      '"notes", "n\\u200bote".',
    );
  });
});

describe("one column for a Social Security number and its last four digits", () => {
  const LAST_FOUR: LinkageField = { name: "last four", type: "ssn4" };

  test.each([
    ["stated", statedCleaning()],
    ["not stated", { metadata: OWN_METADATA }],
    ["not stated and columns inferred", {}],
  ])("supplies both, with cleaning %s", (_, own) => {
    const decision = decided(recordHolding(own), adding([LAST_FOUR]));
    expect(decision.acceptable).toBe(true);
    expect(() => prepare(decision.exchangeFile, FILE_COLUMNS)).not.toThrow();
  });
});

describe("this party's own cleaning", () => {
  const entryOf = ({ standardization }: ExchangeSpec, field: string) =>
    standardization?.find(({ output }) => output === field);

  test("gains the built-in cleaning of a new field and keeps every other entry", () => {
    const record = recordHolding(statedCleaning(PHONE_METADATA));
    const { acceptable, exchangeFile } = decided(record, adding([PHONE]), [
      ...FILE_COLUMNS,
      "phone",
    ]);
    expect(acceptable).toBe(true);
    const before = record.exchangeFile.standardization!;
    expect(exchangeFile.standardization?.slice(0, before.length)).toEqual(
      before,
    );
    expect(exchangeFile.standardization?.slice(before.length)).toEqual(
      getDefaultStandardization(
        PHONE_METADATA,
        exchangeFile.linkageTerms,
      ).filter(({ output }) => output === "phone"),
    );
    expect(entryOf(exchangeFile, "phone")?.steps).not.toHaveLength(0);
  });

  test("keeps an entry of its own steps and limits as it is", () => {
    const lastName = fieldOfType("last_name");
    const own = {
      output: lastName,
      input: "last_name",
      steps: [{ function: "to_upper_case" as const }],
      maxPeoplePerValue: 7,
    };
    const { metadata, standardization } = statedCleaning();
    const { exchangeFile } = decided(
      recordHolding({
        metadata,
        standardization: standardization!.map((entry) =>
          entry.output === lastName ? own : entry,
        ),
      }),
      dropping(fieldOfType("ssn")),
    );
    expect(entryOf(exchangeFile, lastName)).toEqual(own);
  });

  test("loses the entry of a field the partner dropped, and a run under the result prepares", () => {
    const ssn = fieldOfType("ssn");
    const record = recordHolding(statedCleaning());
    const { acceptable, exchangeFile } = decided(record, dropping(ssn));
    expect(acceptable).toBe(true);
    expect(exchangeFile.standardization).toEqual(
      record.exchangeFile.standardization?.filter(
        ({ output }) => output !== ssn,
      ),
    );
    expect(() => prepare(exchangeFile, FILE_COLUMNS)).not.toThrow();
  });

  test("replaces the entry of a field that kept its name and changed its type", () => {
    const ssn = fieldOfType("ssn");
    const retyped = adding(
      [{ name: ssn, type: "phone_number" }],
      dropping(ssn),
    );
    const { acceptable, exchangeFile } = decided(
      recordHolding(statedCleaning(PHONE_METADATA)),
      retyped,
      [...FILE_COLUMNS, "phone"],
    );
    expect(acceptable).toBe(true);
    expect(
      exchangeFile.standardization?.filter(({ output }) => output === ssn),
    ).toEqual([expect.objectContaining({ output: ssn, input: "phone" })]);
  });

  test("reads a new date in the layout the file's own dates have", () => {
    const born: LinkageField = { name: "born", type: "date_of_birth" };
    const dob = fieldOfType("date_of_birth");
    const { metadata, standardization } = statedCleaning();
    const record = recordHolding({
      metadata,
      standardization: standardization!.filter(({ output }) => output !== dob),
    });
    const entryOver = (...dates: Array<string>) =>
      JSON.stringify(
        entryOf(
          decideManagedTermsChange(
            record,
            applying(adding([born], dropping(dob))),
            managedInputHeaderOf(
              record.exchangeFile,
              FILE_COLUMNS,
              () => dates,
            ),
          ).exchangeFile,
          "born",
        ),
      );
    expect(entryOver("31/12/1965", "01/02/1970")).toContain(
      '"inputFormat":"DD/MM/YYYY"',
    );
    expect(entryOver("1965-12-31")).toContain('"inputFormat":"YYYY-MM-DD"');
  });

  test("is not stated where the exchange stated none", () => {
    const { exchangeFile } = decided(
      recordHolding({ metadata: PHONE_METADATA }),
      adding([PHONE]),
      [...FILE_COLUMNS, "phone"],
    );
    expect(exchangeFile).not.toHaveProperty("standardization");
  });
});

describe("a change that leaves what is matched on alone", () => {
  test("needs no input file where the fields are only in another order", () => {
    const decision = decideManagedTermsChange(
      recordHolding(statedCleaning()),
      applying({
        ...partnerBefore,
        linkageFields: [...partnerBefore.linkageFields].reverse(),
      }),
    );
    expect(decision.inputNeeded).toBe(false);
    expect(decision.acceptable).toBe(true);
  });

  test.each([
    ["declared", statedCleaning()],
    ["inferred", {}],
  ])("needs no input file, with columns %s", (_, own) => {
    const record = recordHolding(own);
    const decision = decideManagedTermsChange(
      record,
      applying({ ...partnerBefore, payload: { send: [{ name: "county" }] } }),
    );
    expect(decision.inputNeeded).toBe(false);
    expect(decision.acceptable).toBe(true);
    expect(decision.exchangeFile.metadata).toEqual(
      record.exchangeFile.metadata,
    );
    expect(decision.exchangeFile.standardization).toEqual(
      record.exchangeFile.standardization,
    );
  });
});

describe("a date of birth that only a key's condition reads", () => {
  const dob = fieldOfType("date_of_birth");
  const withoutDate = dropping(dob);
  const conditional: LinkageTerms = {
    ...withoutDate,
    linkageFields: [
      ...withoutDate.linkageFields,
      { name: dob, type: "date_of_birth" },
    ],
    linkageKeys: [
      ...withoutDate.linkageKeys,
      {
        name: "last name, no date",
        elements: [{ field: fieldOfType("last_name") }],
        condition: { missingField: dob },
      },
    ],
  };
  const COLUMNS = ["first_name", "last_name", "ssn"];
  const WITHOUT_DATE = { metadata: inferMetadata(COLUMNS, []) };

  test.each([
    ["declared", WITHOUT_DATE],
    ["inferred", {}],
  ])("does not block, and is stated in one line, with columns %s", (_, own) => {
    const decision = decided(recordHolding(own), conditional, COLUMNS);
    expect(decision.acceptable).toBe(true);
    expect(decision.missing).toEqual([]);
    expect(decision.withoutColumn.map(({ name }) => name)).toEqual([dob]);
    expect(termsNotAcceptableText({ decision })).toBeUndefined();
    const said =
      "No column is in use for date of birth, so all your records count as " +
      "having none. A linkage key for records without one can then match two " +
      "different people.";
    expect(termsNoColumnNotes(decision, false)).toEqual([said]);
    expect(termsNoColumnNotes(decision, true)).toEqual([
      `${said} If your file has the dates, choose their column above.`,
    ]);
    expect(() => prepare(decision.exchangeFile, COLUMNS)).not.toThrow();
  });

  test("is named as its line is where the terms read another date of birth, which has a column", () => {
    const columns = [...COLUMNS, "birthday_x"];
    const cleaning = getDefaultStandardization(OWN_METADATA, ownTerms, {
      dateInputFormat: "MM/DD/YYYY",
    }).map((entry) =>
      entry.output === dob ? { ...entry, input: "birthday_x" } : entry,
    );
    const decision = decided(
      recordHolding({ standardization: cleaning }),
      {
        ...partnerBefore,
        linkageFields: [
          ...partnerBefore.linkageFields,
          { name: "birth2", type: "date_of_birth" },
        ],
        linkageKeys: [
          ...partnerBefore.linkageKeys,
          {
            name: "last name, no second date",
            elements: [{ field: fieldOfType("last_name") }],
            condition: { missingField: "birth2" },
          },
        ],
      },
      columns,
    );
    expect(decision.acceptable).toBe(true);
    expect(decision.withoutColumn.map(({ name }) => name)).toEqual(["birth2"]);
    const said =
      'No column is in use for Date of birth "birth2", so all your records ' +
      "count as having no value for it. A linkage key for records without it " +
      "can then match two different people.";
    expect(termsNoColumnNotes(decision, false)).toEqual([said]);
    expect(termsNoColumnNotes(decision, true)).toEqual([
      `${said} If your file has the dates, choose their column above.`,
    ]);
  });

  test("does not hide a field that needs a column, and is not stated where it has one", () => {
    const both = decided(
      recordHolding(WITHOUT_DATE),
      adding([PHONE], conditional),
      COLUMNS,
    );
    expect(both.missing).toEqual([{ field: PHONE }]);
    expect(both.withoutColumn).toHaveLength(1);
    expect(both.acceptable).toBe(false);
    expect(decided(recordHolding(), conditional).withoutColumn).toEqual([]);
  });
});

describe("terms no file can supply", () => {
  test("a key whose own rule drops every record is not acceptable", () => {
    const decision = decided(recordHolding(), {
      ...partnerBefore,
      linkageKeys: [
        ...partnerBefore.linkageKeys,
        {
          name: "birthday",
          elements: [
            {
              field: fieldOfType("date_of_birth"),
              transform: [
                { function: "parse_date", params: { inputFormat: "MM/DD" } },
              ],
            },
          ],
        },
      ],
    });
    expect(decision.acceptable).toBe(false);
    expect(decision.missing).toEqual([]);
    expect(termsNotAcceptableText({ decision })).toMatch(/drops every record/);
  });

  test("terms no run accepts name the rule they break", () => {
    const [first, ...rest] = partnerBefore.linkageKeys;
    const weighed = weighManagedTermsChange(
      recordHolding(),
      applying({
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
      }),
    );
    expect(weighed.error).toBeInstanceOf(UsageError);
    expect(termsNotAcceptableText(weighed)).toMatch(
      /The rule the terms break: .*pad_left/,
    );
  });
});

describe("what a run in progress says", () => {
  const WAIT = "Their terms wait on this exchange's page.";
  const NOT_KEPT =
    "Their terms could not be kept for this exchange's page; your next run " +
    "shows them again.";
  const NO_PHONE =
    "This run cannot go on: no column of your file is in use for Phone number.";

  test.each([
    [true, "Stop this run, then choose the column on this exchange's page."],
    [
      false,
      "Ask your partner for a terms update, and apply it on this exchange's " +
        "page to choose the column.",
    ],
  ])("is where to choose the column (kept: %s)", (kept, choose) => {
    for (const own of [undefined, {}])
      expect(
        termsStopRunText(
          { decision: decided(recordHolding(own), adding([PHONE])) },
          kept,
        ),
      ).toBe(`${NO_PHONE} ${choose}`);
  });

  test.each([
    [true, WAIT],
    [false, NOT_KEPT],
  ])(
    "is any other reason, and where the terms are (kept: %s)",
    (kept, where) => {
      const unsent = {
        decision: decided(
          recordHolding({ metadata: PHONE_METADATA }),
          adding([PHONE]),
          [...LINKAGE_COLUMNS, "phone"],
        ),
      };
      const refused = { error: new UsageError("the rule") };
      for (const weighed of [unsent, refused])
        expect(termsStopRunText(weighed, kept)).toBe(
          `This run cannot go on. ${termsNotAcceptableText(weighed)} ${where}`,
        );
    },
  );
});

describe("a file none of the exchange's columns are in", () => {
  test.each([
    ["no column recognized", {}, ["alpha", "beta"], true],
    ["one column recognized", {}, ["alpha", "ssn"], false],
    [
      "only a column the cleaning names",
      {
        standardization: [{ output: "ssn", input: "beta", steps: [] }],
      },
      ["alpha", "beta"],
      false,
    ],
  ])("with none declared: %s", (_, own, columns, none) => {
    const { exchangeFile } = recordHolding({});
    expect(noMatchingColumnIn({ ...exchangeFile, ...own }, columns)).toBe(none);
  });
});

describe("over every combination of these files, exchanges and changes", () => {
  const FILES = [
    [...LINKAGE_COLUMNS, "phone", "born", "zip", "member", "notes"],
    [...LINKAGE_COLUMNS, "phone"],
    LINKAGE_COLUMNS,
    ["first_name", "last_name", "ssn", "phone", "zip"],
    ["last_name", "dob", "member"],
    ["notes"],
  ];
  const DECLARED = [
    undefined,
    [...LINKAGE_COLUMNS, "phone", "zip"],
    LINKAGE_COLUMNS,
    ["first_name", "last_name", "ssn", "member"],
  ];
  const allFields = ownTerms.linkageFields.map(({ name }) => name);
  const CLEANED = [undefined, allFields, allFields.slice(1), []];
  const ADDED: Array<Array<LinkageField>> = [
    [],
    [PHONE],
    [{ name: "last four", type: "ssn4" }],
    [{ name: "second birth date", type: "date_of_birth" }, PHONE],
    [{ name: "notes", type: "zip_code" }],
    [{ name: "member number", type: "common_id" }],
  ];
  const DROPPED = [undefined, ...allFields];
  const cases = DECLARED.flatMap((declared) =>
    CLEANED.flatMap((cleaned) =>
      (declared === undefined ? [false] : [false, true]).map((sends) => ({
        declared,
        cleaned,
        sends,
      })),
    ),
  );
  const SENT: Metadata = [
    { name: "notes", type: "other", role: "payload", isPayload: true },
  ];

  test.each(cases)(
    "what is acceptable is what a run takes: columns $declared, sending notes $sends, cleaning $cleaned",
    ({ declared, cleaned, sends }) => {
      const metadata = declared && [
        ...inferMetadata(declared, []),
        ...(sends ? SENT : []),
      ];
      const record = recordHolding({
        ...(metadata !== undefined && { metadata }),
        ...(cleaned !== undefined && {
          standardization: getDefaultStandardization(
            metadata ?? inferMetadata(FILES[0], []),
            ownTerms,
          ).filter(({ output }) => cleaned.includes(output)),
        }),
      });
      const seen = { taken: 0, refused: 0 };
      for (const columns of FILES)
        for (const added of ADDED)
          for (const dropped of DROPPED) {
            if (added.length === 0 && dropped === undefined) continue;
            const { acceptable, exchangeFile, missing, missingSent } = decided(
              record,
              adding(
                added,
                dropped === undefined ? partnerBefore : dropping(dropped),
              ),
              columns,
            );
            const name = JSON.stringify({ columns, added, dropped });
            const run = () => prepare(exchangeFile, columns);
            expect(
              assessManagedInputColumns(exchangeFile, columns) === undefined,
              name,
            ).toBe(missing.length === 0);
            expect(missingSent, name).toEqual(
              sends && !columns.includes("notes") ? ["notes"] : [],
            );
            expect(missing.length + missingSent.length === 0, name).toBe(
              acceptable,
            );
            if (acceptable) expect(run, name).not.toThrow();
            else expect(run, name).toThrow(UsageError);
            const held = record.exchangeFile.metadata ?? [];
            const stored = exchangeFile.metadata ?? [];
            expect(stored.slice(0, held.length)).toEqual(held);
            expect(disclosedColumnNames(stored)).toEqual(
              disclosedColumnNames(held),
            );
            seen[acceptable ? "taken" : "refused"] += 1;
          }
      expect(seen.taken).toBeGreaterThan(0);
      expect(seen.refused).toBeGreaterThan(0);
    },
  );
});

describe("what a terms change reads of the input file", () => {
  const file = (text: string) =>
    ({ kind: "file", file: new File([text], "input.csv") }) as const;
  const { exchangeFile } = recordHolding();

  test("is the columns and the date layout, and no value", async () => {
    expect(
      await readManagedInputHeader(
        file("name,dob\nAda,31/12/1965\nGrace,22/01/1970\n"),
        exchangeFile,
      ),
    ).toEqual({ columns: ["name", "dob"], dateInputFormat: "DD/MM/YYYY" });
  });

  test("splits the header by the separator a run reads the file by", async () => {
    expect(
      await readManagedInputHeader(file("name;dob\nAda;1965-12-31\n"), {
        ...exchangeFile,
        csvDelimiter: ";",
      }),
    ).toEqual({ columns: ["name", "dob"], dateInputFormat: "YYYY-MM-DD" });
  });

  test("differs where a column or the date layout does, and not where only rows do", async () => {
    const read = (text: string) =>
      readManagedInputHeader(file(text), exchangeFile);
    const shown = await read("name,dob\nAda,12/31/1965\n");
    expect(
      sameManagedInputHeader(shown, await read("name,dob\nBo,11/30/1966\n")),
    ).toBe(true);
    for (const other of [
      "name,birth\nAda,12/31/1965\n",
      "name,dob\nAda,31/12/1965\n",
      "name,dob,extra\nAda,12/31/1965,\n",
    ])
      expect(sameManagedInputHeader(shown, await read(other))).toBe(false);
  });

  test("keeps the layout the exchange's cleaning states where the dates fit it as well", () => {
    const stated = recordHolding({
      metadata: OWN_METADATA,
      standardization: getDefaultStandardization(OWN_METADATA, ownTerms, {
        dateInputFormat: "DD/MM/YYYY",
      }),
    }).exchangeFile;
    const layout = (document: ExchangeSpec, ...dates: Array<string>) =>
      managedInputHeaderOf(document, LINKAGE_COLUMNS, () => dates)
        .dateInputFormat;
    expect(layout(stated, "03/12/1965")).toBe("DD/MM/YYYY");
    expect(layout(exchangeFile, "03/12/1965")).toBe("MM/DD/YYYY");
    expect(layout(stated, "12/31/1965")).toBe("MM/DD/YYYY");
    expect(layout(stated)).toBe("DD/MM/YYYY");
  });

  test("takes a column with no name, which an exchange that declares its columns runs over", () => {
    const columns = [...FILE_COLUMNS, ""];
    expect(
      decided(recordHolding(), dropping(fieldOfType("ssn")), columns)
        .acceptable,
    ).toBe(true);
  });
});
