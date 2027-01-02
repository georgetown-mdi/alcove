import { describe, expect, test } from "vitest";

import {
  assertDeclaredPayloadColumnsPresent,
  describeUndeclaredColumns,
  disclosedColumnNames,
  inferMetadata,
  inferMetadataForEveryColumn,
  UNDECLARED_COLUMNS_LISTED_MAX,
  undeclaredColumnNames,
  termsStatingDeclaredPayloadSend,
} from "@alcove/linkage-terms/metadata";
import {
  OperatorConfigError,
  SentColumnsMissingError,
  UsageError,
} from "@alcove/errors/errors";
import {
  prepareForExchange,
  resolveExchangeInputs,
  undeclaredColumnsForOwnResult,
} from "../src/exchange.ts";
import {
  buildOutputTable,
  preparePayload,
  termsAsTheRunStatedThem,
} from "../src/payloadExchange.ts";
import {
  heldBackColumnNames,
  matchedFieldColumns,
  resolveFieldColumns,
} from "@alcove/standardization/standardization";
import {
  DISPLAY_TRUNCATION_MARKER,
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

const REMEDY = "To send one, declare it.";

describe("inference sends only what it recognizes", () => {
  test("an unrecognized column is left out of the inferred metadata", () => {
    const metadata = inferMetadata(["first_name", "notes"], []);
    expect(metadata.map((column) => column.name)).toEqual(["first_name"]);
    expect(disclosedColumnNames(metadata)).toEqual([]);
  });

  test("a sole _id column is the identifier and is not sent", () => {
    expect(inferMetadata(["case_id", "dob"], [])).toContainEqual({
      name: "case_id",
      type: "identifier",
      role: "identifier",
      isPayload: false,
    });
  });

  test("an _id column beside an id column is left out", () => {
    const metadata = inferMetadata(["id", "case_id"], []);
    expect(metadata.map((column) => column.name)).toEqual(["id"]);
  });

  test("of two _id columns, the first is the identifier and the second is left out", () => {
    expect(inferMetadata(["case_id", "person_id"], [])).toEqual([
      {
        name: "case_id",
        type: "identifier",
        role: "identifier",
        isPayload: false,
      },
    ]);
  });

  test("a recognized alias keeps its mapped values", () => {
    expect(inferMetadata(["DOB", "id", "zip"], [])).toEqual([
      {
        name: "DOB",
        type: "date_of_birth",
        role: "linkage",
        isPayload: false,
      },
      { name: "id", type: "identifier", role: "identifier", isPayload: false },
      { name: "zip", type: "zip_code", role: "linkage", isPayload: false },
    ]);
  });

  test("the every-column variant lists the rest as ignored, in header order", () => {
    expect(inferMetadataForEveryColumn(["notes", "id", "case_id"], [])).toEqual(
      [
        { name: "notes", type: "other", role: "ignored", isPayload: false },
        {
          name: "id",
          type: "identifier",
          role: "identifier",
          isPayload: false,
        },
        {
          name: "case_id",
          type: "identifier",
          role: "ignored",
          isPayload: false,
        },
      ],
    );
  });

  test("the every-column variant refuses an empty name as inference does", () => {
    expect(() => inferMetadataForEveryColumn(["a", ""], [])).toThrow(
      UsageError,
    );
  });
});

describe("the undeclared-column list", () => {
  test("names the input columns inferred metadata leaves out", () => {
    const columns = ["first_name", "notes", "id", "case_id", "amount"];
    expect(undeclaredColumnNames(columns, inferMetadata(columns, []))).toEqual([
      "notes",
      "case_id",
      "amount",
    ]);
  });

  test("names the input columns an authored block does not name", () => {
    const metadata: Metadata = [
      {
        name: "first_name",
        type: "first_name",
        role: "linkage",
        isPayload: false,
      },
      { name: "notes", type: "other", role: "ignored", isPayload: false },
    ];
    expect(
      undeclaredColumnNames(["first_name", "notes", "dob"], metadata),
    ).toEqual(["dob"]);
  });

  test("is empty when every column is declared, and the notice is absent", () => {
    const columns = ["first_name", "last_name"];
    const undeclared = undeclaredColumnNames(
      columns,
      inferMetadata(columns, []),
    );
    expect(undeclared).toEqual([]);
    expect(describeUndeclaredColumns(undeclared, REMEDY)).toBeUndefined();
  });

  test("the notice names each column and ends with the remedy", () => {
    expect(describeUndeclaredColumns(["notes"], REMEDY)).toBe(
      `Not sent to your partner: notes. ${REMEDY}`,
    );
    expect(describeUndeclaredColumns(["notes", "amount"], REMEDY)).toBe(
      `Not sent to your partner: notes, amount. ${REMEDY}`,
    );
  });

  test("the notice lists a bounded number of names and counts the rest", () => {
    const undeclared = Array.from({ length: 300 }, (_, i) => `column_${i}`);
    const notice = describeUndeclaredColumns(undeclared, REMEDY) ?? "";
    const listed = undeclared.slice(0, UNDECLARED_COLUMNS_LISTED_MAX);
    expect(notice).toContain(`: ${listed.join(", ")}, and 280 more. `);
    expect(notice).not.toContain(undeclared[UNDECLARED_COLUMNS_LISTED_MAX]);
    expect(notice.endsWith(REMEDY)).toBe(true);
  });

  test("the remedy survives the warning cap however wide the names are", () => {
    // Each name escapes to six characters per code unit, so the listed
    // names alone would pass the cap.
    const wide = Array.from(
      { length: 25 },
      (_, i) => "\u0430".repeat(200) + String(i),
    );
    const notice = describeUndeclaredColumns(wide, REMEDY) ?? "";
    const shown = sanitizeForDisplay(notice, {
      maxLength: WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
    });
    expect(shown).not.toContain(DISPLAY_TRUNCATION_MARKER);
    expect(shown.endsWith(REMEDY)).toBe(true);
    expect(notice).toMatch(/, and \d+ more\. /);
  });

  test("the remedy survives the warning cap after three escape passes", () => {
    const names = Array.from(
      { length: 600 },
      (_, i) => "\\\u0430".repeat(60) + String(i),
    );
    const notice = describeUndeclaredColumns(names, REMEDY) ?? "";
    let shown = notice;
    for (let pass = 0; pass < 3; pass += 1)
      shown = sanitizeForDisplay(shown, {
        maxLength: Number.POSITIVE_INFINITY,
      });
    expect(shown.length).toBeLessThanOrEqual(
      WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
    );
    expect(shown.endsWith(REMEDY)).toBe(true);
    expect(notice).toMatch(/, and \d+ more\. /);
  });

  test("a key marker in a name is redacted in that name alone", () => {
    const notice =
      describeUndeclaredColumns(
        ["-----BEGIN PRIVATE KEY-----", "notes"],
        REMEDY,
      ) ?? "";
    expect(notice).toBe(
      `Not sent to your partner: [redacted private key], notes. ${REMEDY}`,
    );
  });

  test("overlong names are counted rather than listed", () => {
    const overlong = "x".repeat(10_000);
    expect(describeUndeclaredColumns([overlong], REMEDY)).toBe(
      `Not sent to your partner: 1 column. ${REMEDY}`,
    );
    expect(describeUndeclaredColumns([overlong, "notes"], REMEDY)).toBe(
      `Not sent to your partner: 2 columns. ${REMEDY}`,
    );
  });

  test("prepareForExchange sets it on the prepared exchange", () => {
    const prepared = prepareForExchange(
      {},
      "alice",
      [{ first_name: "Ann", last_name: "Lee", dob: "1980-01-02", notes: "x" }],
      ["first_name", "last_name", "dob", "notes"],
    );
    expect(prepared.undeclaredColumns).toEqual(["notes"]);
    expect(disclosedColumnNames(prepared.metadata)).toEqual([]);
  });

  test("an undeclared column never reaches the payload frame", () => {
    const columns = [
      "first_name",
      "last_name",
      "dob",
      "notes",
      "case_id",
      "person_id",
    ];
    const row = {
      first_name: "Ann",
      last_name: "Lee",
      dob: "1980-01-02",
      notes: "x",
      case_id: "c1",
      person_id: "p1",
    };
    const prepared = prepareForExchange({}, "alice", [row], columns);
    expect(preparePayload([row], prepared.metadata, [[0], [0]])).toEqual({
      hasData: false,
    });
  });
});

describe("a standardization transform naming an undeclared column", () => {
  const linkageTerms: LinkageTerms = {
    version: "1.0.0",
    identity: "alice",
    date: "2026-01-01",
    algorithm: "psi",
    linkageStrategy: "cascade",
    output: { expectsOutput: true, shareWithPartner: true },
    deduplicate: false,
    linkageFields: [
      { name: "first_name", type: "first_name" },
      { name: "last_name", type: "last_name" },
    ],
    linkageKeys: [
      {
        name: "FN_LN",
        elements: [{ field: "first_name" }, { field: "last_name" }],
      },
    ],
  };
  const columns = ["id", "first_name", "maiden_name"];
  const row = { id: "r1", first_name: "Ann", maiden_name: "Lee" };
  const standardization: Standardization = [
    {
      output: "last_name",
      input: "maiden_name",
      steps: [{ function: "to_upper_case" }],
    },
  ];

  test("matches on it as the transform states, and still never sends it", () => {
    const prepared = prepareForExchange(
      { linkageTerms, standardization },
      "alice",
      [row],
      columns,
    );
    expect(prepared.undeclaredColumns).toEqual(["maiden_name"]);
    expect(
      resolveFieldColumns(linkageTerms, standardization, prepared.metadata).get(
        "last_name",
      )?.column,
    ).toBe("maiden_name");
    expect(prepared.dataset.getField("last_name")?.get(0)).toEqual(["LEE"]);
    expect(preparePayload([row], prepared.metadata, [[0], [0]])).toEqual({
      hasData: false,
    });
  });
});

describe("this party's own result file", () => {
  const columns = ["id", "first_name", "last_name", "dob", "notes", "case_id"];
  const row = {
    id: "r1",
    first_name: "Ann",
    last_name: "Lee",
    dob: "1980-01-02",
    notes: "x",
    case_id: "c1",
  };
  const noPartnerPayload = { columns: [], rowIndices: [], rows: [] };
  const linkageColumns: Metadata = [
    { name: "dob", type: "date_of_birth", role: "linkage", isPayload: false },
    {
      name: "first_name",
      type: "first_name",
      role: "linkage",
      isPayload: false,
    },
    { name: "last_name", type: "last_name", role: "linkage", isPayload: false },
  ];

  test("`all` over inferred metadata writes an undeclared column after the declared ones", () => {
    const prepared = prepareForExchange({}, "alice", [row], columns);
    expect(prepared.metadataInferred).toBe(true);
    expect(prepared.undeclaredColumns).toEqual(["notes", "case_id"]);
    const { headers, rows } = buildOutputTable(
      [[0], [0]],
      prepared.rawRows,
      prepared.metadata,
      noPartnerPayload,
      "all",
      undeclaredColumnsForOwnResult(prepared),
    );
    expect(headers).toEqual([
      "id",
      "partner_row",
      "first_name",
      "last_name",
      "dob",
      "notes",
      "case_id",
    ]);
    expect(rows).toEqual([["r1", "0", "Ann", "Lee", "1980-01-02", "x", "c1"]]);
  });

  test("`all` leaves out a column an authored metadata block does not declare", () => {
    const metadata: Metadata = [
      { name: "dob", type: "date_of_birth", role: "linkage", isPayload: false },
      { name: "id", type: "identifier", role: "identifier", isPayload: false },
      {
        name: "first_name",
        type: "first_name",
        role: "linkage",
        isPayload: false,
      },
      {
        name: "last_name",
        type: "last_name",
        role: "linkage",
        isPayload: false,
      },
    ];
    const prepared = prepareForExchange({ metadata }, "alice", [row], columns);
    expect(prepared.metadataInferred).toBe(false);
    expect(prepared.undeclaredColumns).toEqual(["notes", "case_id"]);
    expect(undeclaredColumnsForOwnResult(prepared)).toEqual([]);
    const { headers } = buildOutputTable(
      [[0], [0]],
      prepared.rawRows,
      prepared.metadata,
      noPartnerPayload,
      "all",
      undeclaredColumnsForOwnResult(prepared),
    );
    expect(headers).toEqual([
      "id",
      "partner_row",
      "dob",
      "first_name",
      "last_name",
    ]);
  });

  test("`all` writes an ignored column an authored block declares", () => {
    const metadata: Metadata = [
      { name: "id", type: "identifier", role: "identifier", isPayload: false },
      ...linkageColumns,
      { name: "notes", type: "other", role: "ignored", isPayload: false },
    ];
    const prepared = prepareForExchange({ metadata }, "alice", [row], columns);
    const { headers } = buildOutputTable(
      [[0], [0]],
      prepared.rawRows,
      prepared.metadata,
      noPartnerPayload,
      "all",
      undeclaredColumnsForOwnResult(prepared),
    );
    expect(headers).toEqual([
      "id",
      "partner_row",
      "dob",
      "first_name",
      "last_name",
      "notes",
    ]);
  });

  test.each([
    ["inferred metadata", undefined],
    [
      "an authored metadata block",
      [
        { name: "id", type: "identifier", role: "identifier", isPayload: true },
        ...linkageColumns,
      ] satisfies Metadata,
    ],
  ])("`disclosed` leaves an undeclared column out under %s", (_, metadata) => {
    const prepared = prepareForExchange(
      metadata === undefined ? {} : { metadata },
      "alice",
      [row],
      columns,
    );
    expect(prepared.undeclaredColumns).toContain("notes");
    const { headers } = buildOutputTable(
      [[0], [0]],
      prepared.rawRows,
      prepared.metadata,
      noPartnerPayload,
      "disclosed",
      undeclaredColumnsForOwnResult(prepared),
    );
    expect(headers).toEqual(["id", "partner_row"]);
  });

  test("a prepared exchange that does not say its metadata was inferred writes no undeclared column", () => {
    expect(
      undeclaredColumnsForOwnResult({ undeclaredColumns: ["notes"] }),
    ).toEqual([]);
  });

  test("the payload frame holds no undeclared column", () => {
    const prepared = prepareForExchange({}, "alice", [row], columns);
    expect(preparePayload([row], prepared.metadata, [[0], [0]])).toEqual({
      hasData: false,
    });
  });
});

describe("a sent column the input does not hold", () => {
  const metadata: Metadata = [
    {
      name: "first_name",
      type: "first_name",
      role: "linkage",
      isPayload: false,
    },
    { name: "last_name", type: "last_name", role: "linkage", isPayload: false },
    { name: "notes", type: "other", role: "payload", isPayload: true },
    { name: "amount", type: "other", role: "payload", isPayload: true },
    { name: "ssn", type: "ssn", role: "ignored", isPayload: true },
  ];

  test("is refused naming each missing column", () => {
    let caught: unknown;
    try {
      assertDeclaredPayloadColumnsPresent(metadata, [
        "first_name",
        "last_name",
      ]);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(OperatorConfigError);
    expect(caught).toBeInstanceOf(SentColumnsMissingError);
    expect((caught as SentColumnsMissingError).missing).toEqual([
      "notes",
      "amount",
    ]);
    expect((caught as Error).message).toBe(
      "Your file lacks 2 columns you send to your partner: notes, amount. " +
        "Add them back, check that this is the right file, or change the " +
        "exchange so that it does not send them.",
    );
  });

  test("keeps the fix in view however many and however long the names are", () => {
    const sent: Metadata = Array.from({ length: 30 }, (_, i) => ({
      name: `${i}${"\u0430".repeat(200)}`,
      type: "other",
      role: "payload",
      isPayload: true,
    }));
    let caught: unknown;
    try {
      assertDeclaredPayloadColumnsPresent(sent, ["first_name"]);
    } catch (error) {
      caught = error;
    }
    expect((caught as Error).message).toContain(", and 20 more. ");
    expect(sanitizeErrorForDisplay(caught)).toContain(
      "change the exchange so that it does not send them.",
    );
  });

  test("passes when the input holds every sent column", () => {
    expect(() =>
      assertDeclaredPayloadColumnsPresent(metadata, [
        "first_name",
        "last_name",
        "notes",
        "amount",
      ]),
    ).not.toThrow();
  });

  test("is refused by resolveExchangeInputs, before any preparation", () => {
    expect(() =>
      resolveExchangeInputs({ metadata }, "alice", ["first_name", "notes"], []),
    ).toThrow(/lacks a column you send to your partner: amount\./);
  });

  test("is refused by prepareForExchange with no commitment on record", () => {
    expect(() =>
      prepareForExchange(
        { metadata },
        "alice",
        [{ first_name: "Ann", last_name: "Lee", notes: "x" }],
        ["first_name", "last_name", "notes"],
      ),
    ).toThrow(OperatorConfigError);
  });
});

test("an input with no recognized column gets default terms with no key", () => {
  // A pipe-delimited file read with the comma default is one unrecognized
  // column: its default terms declare no key, rather than every built-in key.
  const { linkageTerms, undeclaredColumns } = resolveExchangeInputs(
    {},
    "alice",
    ["first_name|last_name|dob"],
    [],
  );
  expect(linkageTerms.linkageKeys).toEqual([]);
  expect(undeclaredColumns).toEqual(["first_name|last_name|dob"]);
});

describe("direct-mode inference sends every column that is neither a linkage key nor an identifier", () => {
  const columns = [
    "first_name",
    "last_name",
    "dob",
    "ssn",
    "phone",
    "email",
    "zip",
    "notes",
    "case_id",
    "household_id",
  ];
  const row = {
    first_name: "Ann",
    last_name: "Lee",
    dob: "1980-01-02",
    ssn: "223456789",
    phone: "4155552671",
    email: "ann@example.org",
    zip: "20001",
    notes: "x",
    case_id: "c1",
    household_id: "h1",
  };
  const linkageKeyColumns = [
    "first_name",
    "last_name",
    "dob",
    "ssn",
    "phone",
    "email",
    "zip",
  ];

  test("a non-key column is sent; no _id column and no linkage key is", () => {
    const metadata = inferMetadata(columns, [], { mode: "direct" });
    expect(disclosedColumnNames(metadata)).toEqual(["notes"]);
    for (const name of linkageKeyColumns)
      expect(metadata.find((column) => column.name === name)).toMatchObject({
        role: "linkage",
        isPayload: false,
      });
    expect(metadata.filter((column) => column.type === "identifier")).toEqual([
      {
        name: "case_id",
        type: "identifier",
        role: "identifier",
        isPayload: false,
      },
      {
        name: "household_id",
        type: "identifier",
        role: "ignored",
        isPayload: false,
      },
    ]);
  });

  test("several identifier columns are all declared and none is sent, and id keeps the identifier role", () => {
    expect(
      inferMetadata(["id", "case_id", "person_id", "dob"], [], {
        mode: "direct",
      }),
    ).toEqual([
      { name: "id", type: "identifier", role: "identifier", isPayload: false },
      {
        name: "case_id",
        type: "identifier",
        role: "ignored",
        isPayload: false,
      },
      {
        name: "person_id",
        type: "identifier",
        role: "ignored",
        isPayload: false,
      },
      {
        name: "dob",
        type: "date_of_birth",
        role: "linkage",
        isPayload: false,
      },
    ]);
  });

  test("a sole _id column is the identifier and is not sent", () => {
    expect(
      inferMetadata(["case_id", "dob"], [], { mode: "direct" }),
    ).toContainEqual({
      name: "case_id",
      type: "identifier",
      role: "identifier",
      isPayload: false,
    });
  });

  test("a linkage key is recognized by its folded name, so First Name is kept back and Given is sent", () => {
    const metadata = inferMetadata(["First Name", "first_name", "Given"], [], {
      mode: "direct",
    });
    expect(metadata).toEqual([
      {
        name: "First Name",
        type: "first_name",
        role: "linkage",
        isPayload: false,
      },
      {
        name: "first_name",
        type: "first_name",
        role: "linkage",
        isPayload: false,
      },
      { name: "Given", type: "other", role: "payload", isPayload: true },
    ]);
    expect(disclosedColumnNames(metadata)).toEqual(["Given"]);
  });

  test("leaves no column undeclared, whatever the header", () => {
    const headers = [
      columns,
      ["notes"],
      ["constructor", "__proto__", "toString"],
      ["ID", "Identifier", "x_ID", "a", "a"],
      ["first_name|last_name|notes"],
    ];
    for (const header of headers) {
      expect(
        inferMetadataForEveryColumn(header, [], { mode: "direct" }).filter(
          (column) => column.role === "ignored" && column.type !== "identifier",
        ),
      ).toEqual([]);
      expect(
        undeclaredColumnNames(
          header,
          inferMetadata(header, [], { mode: "direct" }),
        ),
      ).toEqual([]);
    }
  });

  test("refuses an empty name as the default mode does", () => {
    expect(() => inferMetadata(["a", ""], [], { mode: "direct" })).toThrow(
      UsageError,
    );
  });

  test("prepareForExchange in direct mode puts those columns on the payload frame", () => {
    const prepared = prepareForExchange(
      {},
      "alice",
      [row],
      columns,
      [],
      "direct",
    );
    expect(prepared.undeclaredColumns).toEqual([]);
    const payload = preparePayload([row], prepared.metadata, [[0], [0]]);
    expect(payload).toMatchObject({ hasData: true, columns: ["notes"] });
  });

  test("the terms a direct run states name those columns as its send set", () => {
    const { metadata, linkageTerms } = resolveExchangeInputs(
      {},
      "alice",
      columns,
      [],
      "direct",
    );
    expect(
      termsStatingDeclaredPayloadSend(linkageTerms, metadata).payload?.send,
    ).toEqual([{ name: "notes" }]);
  });
});

describe("an invited or recurring run keeps the declared-only rule", () => {
  const columns = ["id", "first_name", "last_name", "dob", "notes", "case_id"];
  const row = {
    id: "1",
    first_name: "Ann",
    last_name: "Lee",
    dob: "1980-01-02",
    notes: "x",
    case_id: "c1",
  };

  test("prepareForExchange by default withholds a column the metadata does not name, and sends no column", () => {
    const prepared = prepareForExchange({}, "alice", [row], columns);
    expect(prepared.undeclaredColumns).toEqual(["notes", "case_id"]);
    expect(
      prepared.metadata.find((column) => column.name === "id"),
    ).toMatchObject({ role: "identifier", isPayload: false });
    expect(preparePayload([row], prepared.metadata, [[0], [0]])).toEqual({
      hasData: false,
    });
  });

  test("a configuration with no metadata block states the same empty payload.send", () => {
    const { metadata, linkageTerms } = resolveExchangeInputs(
      {},
      "alice",
      columns,
      [],
    );
    expect(
      termsStatingDeclaredPayloadSend(linkageTerms, metadata).payload?.send ??
        [],
    ).toEqual([]);
    expect(
      termsAsTheRunStatedThem(linkageTerms, {
        inputHeader: { columns, sanitizedColumnPositions: [] },
      }).terms.payload?.send ?? [],
    ).toEqual([]);
  });

  test("a metadata block that declares id sent still sends it", () => {
    const metadata: Metadata = [
      { name: "id", type: "identifier", role: "identifier", isPayload: true },
      {
        name: "first_name",
        type: "first_name",
        role: "linkage",
        isPayload: false,
      },
      {
        name: "last_name",
        type: "last_name",
        role: "linkage",
        isPayload: false,
      },
      { name: "dob", type: "date_of_birth", role: "linkage", isPayload: false },
    ];
    const prepared = prepareForExchange({ metadata }, "alice", [row], columns);
    expect(preparePayload([row], prepared.metadata, [[0], [0]])).toMatchObject({
      hasData: true,
      columns: ["id"],
    });
    expect(
      termsStatingDeclaredPayloadSend(prepared.linkageTerms, prepared.metadata)
        .payload?.send,
    ).toEqual([{ name: "id" }]);
  });

  test("an authored metadata block is used as written in direct mode too", () => {
    const metadata: Metadata = [
      { name: "dob", type: "date_of_birth", role: "linkage", isPayload: false },
    ];
    const resolved = resolveExchangeInputs(
      { metadata },
      "alice",
      ["dob", "notes"],
      [],
      "direct",
    );
    expect(resolved.metadata).toBe(metadata);
    expect(resolved.undeclaredColumns).toEqual(["notes"]);
  });
});

describe("the columns the run holds back", () => {
  const linkageTerms: LinkageTerms = {
    version: "1.0.0",
    identity: "alice",
    date: "2026-01-01",
    algorithm: "psi",
    linkageStrategy: "cascade",
    output: { expectsOutput: true, shareWithPartner: true },
    deduplicate: false,
    linkageFields: [
      { name: "first_name", type: "first_name" },
      { name: "date_of_birth", type: "date_of_birth" },
    ],
    linkageKeys: [
      {
        name: "FN_DOB",
        elements: [{ field: "first_name" }, { field: "date_of_birth" }],
      },
    ],
  };
  const column = (name: string, type: Metadata[number]["type"]) => ({
    name,
    type,
    role: "linkage" as const,
    isPayload: false,
  });

  test("an authored metadata entry the input lacks is not listed", () => {
    const metadata: Metadata = [
      column("first_name", "first_name"),
      column("dob", "date_of_birth"),
      column("ghost_phone", "phone_number"),
    ];
    expect(
      heldBackColumnNames(
        metadata,
        ["id", "first_name", "dob"],
        linkageTerms,
        undefined,
      ),
    ).toEqual([]);
  });

  test("the columns follow the input order, not the metadata order", () => {
    const metadata: Metadata = [
      column("email", "email_address"),
      column("first_name", "first_name"),
      column("dob", "date_of_birth"),
      column("phone", "phone_number"),
    ];
    expect(
      heldBackColumnNames(
        metadata,
        ["phone", "first_name", "dob", "id", "email"],
        linkageTerms,
        undefined,
      ),
    ).toEqual(["phone", "email"]);
  });

  test("a column the metadata does not declare is not listed", () => {
    const metadata: Metadata = [
      column("first_name", "first_name"),
      column("dob", "date_of_birth"),
    ];
    expect(
      heldBackColumnNames(
        metadata,
        ["first_name", "dob", "notes"],
        linkageTerms,
        undefined,
      ),
    ).toEqual([]);
  });

  test("the matched columns are the ones each field reads", () => {
    const metadata: Metadata = [
      column("first_name", "first_name"),
      column("dob", "date_of_birth"),
      column("date_of_birth", "date_of_birth"),
    ];
    expect(matchedFieldColumns(metadata, linkageTerms, undefined)).toEqual(
      new Map([
        ["first_name", "first_name"],
        ["date_of_birth", "dob"],
      ]),
    );
    expect(
      heldBackColumnNames(
        metadata,
        ["first_name", "dob", "date_of_birth"],
        linkageTerms,
        undefined,
      ),
    ).toEqual(["date_of_birth"]);
  });

  test("a column only a key condition reads is not held back", () => {
    const conditionedTerms: LinkageTerms = {
      ...linkageTerms,
      linkageKeys: [
        {
          name: "FN",
          elements: [{ field: "first_name" }],
          condition: { missingField: "date_of_birth" },
        },
      ],
    };
    const metadata: Metadata = [
      column("first_name", "first_name"),
      column("dob", "date_of_birth"),
      column("phone", "phone_number"),
    ];
    expect(matchedFieldColumns(metadata, conditionedTerms, undefined)).toEqual(
      new Map([
        ["first_name", "first_name"],
        ["date_of_birth", "dob"],
      ]),
    );
    expect(
      heldBackColumnNames(
        metadata,
        ["first_name", "dob", "phone"],
        conditionedTerms,
        undefined,
      ),
    ).toEqual(["phone"]);
  });
});
