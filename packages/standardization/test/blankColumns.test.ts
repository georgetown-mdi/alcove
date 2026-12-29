import { describe, expect, test } from "vitest";

import {
  blankMatchingColumns,
  fieldHasValue,
  fieldHoldsLastFourOnly,
} from "../src/blankColumns.ts";
import type { BlankColumn } from "../src/blankColumns.ts";
import { getDefaultLinkageTerms } from "../src/builtInLinkageTerms.ts";
import { getDefaultStandardization } from "../src/builtInStandardization.ts";
import {
  StandardizedField,
  buildStandardizedDataset,
} from "../src/standardization.ts";

import type { CSVRow } from "@alcove/csv/file";
import type {
  LinkageField,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { ColumnMetadata } from "@alcove/linkage-terms/metadata";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

const linkageColumns = (
  types: Record<string, ColumnMetadata["type"]>,
): Array<ColumnMetadata> =>
  Object.entries(types).map(([name, type]) => ({
    name,
    type,
    role: "linkage",
    isPayload: false,
  }));

/** Terms with one single-field key per field. */
const termsOver = (fields: Array<LinkageField>): LinkageTerms => ({
  version: "1.0.0",
  identity: "test",
  date: "2025-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: false },
  deduplicate: false,
  linkageFields: fields,
  linkageKeys: fields.map(({ name }) => ({
    name: `key ${name}`,
    elements: [{ field: name }],
  })),
});

/** The blank columns of `rows` as a run computes them, and the fields asked. */
function blankIn(params: {
  rows: Array<CSVRow>;
  metadata: Array<ColumnMetadata>;
  terms: LinkageTerms;
  standardization?: Standardization;
  allowedBlankColumns?: Array<string>;
}): { blank: Array<BlankColumn>; scanned: Array<string> } {
  const { rows, metadata, terms, allowedBlankColumns = [] } = params;
  const standardization =
    params.standardization ??
    getDefaultStandardization(metadata, {
      ...terms,
    });
  const dataset = buildStandardizedDataset(
    standardization,
    rows,
    metadata,
    terms,
    [],
  );
  const scanned: Array<string> = [];
  const blank = blankMatchingColumns({
    terms,
    standardization,
    metadata,
    allowedBlankColumns,
    holdsLastFourOnly: (name) => {
      const field = dataset.getField(name);
      return field !== undefined && fieldHoldsLastFourOnly(field, rows);
    },
    hasValue: (name) => {
      scanned.push(name);
      const field = dataset.getField(name);
      return field !== undefined && fieldHasValue(field, rows);
    },
  });
  return { blank, scanned };
}

const FIELD_TYPES: Array<LinkageField["type"]> = [
  "ssn",
  "ssn4",
  "common_id",
  "first_name",
  "last_name",
  "date_of_birth",
  "phone_number",
  "email_address",
  "street_number",
  "street_name",
  "unit",
  "city",
  "zip_code",
  "state",
  "county",
];

const column = (
  type: LinkageField["type"],
  cells: Array<string>,
  steps?: Standardization[number]["steps"],
): Array<BlankColumn> =>
  blankIn({
    rows: cells.map((c) => ({ c })),
    metadata: linkageColumns({ c: type }),
    terms: termsOver([{ name: type, type }]),
    ...(steps !== undefined && {
      standardization: [{ output: type, input: "c", steps }],
    }),
  }).blank;

describe("a column with no value in any row", () => {
  test.each(FIELD_TYPES)(
    "every cell empty or spaces is blank for a %s field, cleaned by default",
    (type) => {
      expect(column(type, ["", "  ", "\t"])).toEqual([
        { name: "c", types: [type] },
      ]);
    },
  );

  test.each([
    ["ssn", "000-00-0000"],
    ["phone_number", "999-999-9999"],
  ] as const)("a %s column of %s placeholders is blank", (type, value) => {
    expect(column(type, [value, value])).toEqual([
      { name: "c", types: [type] },
    ]);
  });

  test("an empty string left by custom cleaning counts as no value", () => {
    const blank = [{ name: "c", types: ["first_name"] }];
    expect(column("first_name", ["", ""], [])).toEqual(blank);
    expect(
      column("first_name", ["", " "], [{ function: "trim_whitespace" }]),
    ).toEqual(blank);
  });

  test("cleaning that fills a constant is not blank", () => {
    expect(
      column(
        "first_name",
        ["", ""],
        [
          { function: "null_if", params: { values: [""] } },
          { function: "coalesce", params: { default: "NONE" } },
        ],
      ),
    ).toEqual([]);
  });

  test("one usable row among empty ones is not blank", () => {
    expect(column("ssn", ["", "", "078-05-1121", ""])).toEqual([]);
  });

  test("the same value in every row is not blank", () => {
    expect(column("ssn", Array(5).fill("078-05-1121"))).toEqual([]);
  });

  test("a file with no rows has no blank column", () => {
    expect(column("ssn", [])).toEqual([]);
  });
});

describe("which columns are reported", () => {
  const SSN_TWO_WAYS = termsOver([
    { name: "ssn", type: "ssn" },
    { name: "ssn4", type: "ssn4" },
  ]);
  const ssnMetadata = linkageColumns({ S: "ssn" });

  test("a column two fields read is reported once, with both types", () => {
    expect(
      blankIn({
        rows: [{ S: "" }],
        metadata: ssnMetadata,
        terms: SSN_TWO_WAYS,
      }).blank,
    ).toEqual([{ name: "S", types: ["ssn", "ssn4"] }]);
  });

  test.each(["***-**-8924", "8924"])(
    "an SSN column holding only %s is blank for the SSN alone",
    (value) => {
      expect(
        blankIn({
          rows: [{ S: value }],
          metadata: ssnMetadata,
          terms: SSN_TWO_WAYS,
        }).blank,
      ).toEqual([{ name: "S", types: ["ssn"], lastFourOnly: true }]);
    },
  );

  const ssnColumn = (...cells: Array<string>) =>
    blankIn({
      rows: cells.map((S) => ({ S })),
      metadata: ssnMetadata,
      terms: SSN_TWO_WAYS,
    }).blank;

  test.each([
    ["8924 in every row", ["8924", "1234"]],
    ["a mask over the first five digits", ["***-**-8924", "XXX-XX-0012"]],
    ["a masked cell beside a bare one", ["***-**-8924", "8924"]],
    ["zeros over the first five digits", ["000-00-8924"]],
    ["a last four that lost its leading zero", ["924"]],
    ["some rows blank, first and last", ["", "8924", " ", "***-**-1234", ""]],
    ["some rows no cleaning reads", ["N/A", "8924", "XXX-XX-XXXX"]],
  ])("a column of %s holds only the last four digits", (_, cells) => {
    expect(ssnColumn(...cells)).toEqual([
      { name: "S", types: ["ssn"], lastFourOnly: true },
    ]);
  });

  test.each([
    "123-45-6789",
    "078-05-1120",
    "999-99-9999",
    "123-45-0000",
    "078-05-XXXX",
    "078-05-####",
    "XXX-05-1120",
    "\uff11\uff12\uff13-45-6789",
  ])(
    "%s among last fours holds more than four digits: blank as an empty column is",
    (cell) => {
      const blank = [{ name: "S", types: ["ssn"] }];
      expect(ssnColumn(cell, "8924")).toEqual(blank);
      expect(ssnColumn("8924", cell)).toEqual(blank);
    },
  );

  test.each([
    ["last", ["", "8924", "***-**-1234", "078-05-1121"]],
    ["first", ["078-05-1121", "8924", ""]],
  ])("one full number, %s among last fours, is not blank", (_, cells) => {
    expect(ssnColumn(...cells)).toEqual([]);
  });

  test.each([
    ["numbers with a 900 area", ["912-34-5678"]],
    ["one such number among last fours", ["8924", "912-34-5678", "1234"]],
    ["the last six digits", ["45-8924"]],
  ])(
    "%s give the last four but are not only that: blank as an empty column is",
    (_, cells) => {
      expect(ssnColumn(...cells)).toEqual([{ name: "S", types: ["ssn"] }]);
    },
  );

  test("the last four digits are found where the terms do not match on them", () => {
    expect(column("ssn", ["8924", ""])).toEqual([
      { name: "c", types: ["ssn"], lastFourOnly: true },
    ]);
    expect(column("phone_number", ["8924"])).toEqual([
      { name: "c", types: ["phone_number"] },
    ]);
    expect(column("ssn4", ["8924"])).toEqual([]);
  });

  test("an allowed column of last fours is left out", () => {
    expect(
      blankIn({
        rows: [{ S: "8924" }],
        metadata: ssnMetadata,
        terms: SSN_TWO_WAYS,
        allowedBlankColumns: ["S"],
      }),
    ).toEqual({ blank: [], scanned: [] });
  });

  test("an allowed column is left out for all its fields and not scanned", () => {
    expect(
      blankIn({
        rows: [{ S: "", P: "" }],
        metadata: linkageColumns({ S: "ssn", P: "phone_number" }),
        terms: termsOver([
          { name: "ssn", type: "ssn" },
          { name: "ssn4", type: "ssn4" },
          { name: "phone", type: "phone_number" },
        ]),
        allowedBlankColumns: ["S"],
      }),
    ).toEqual({
      blank: [{ name: "P", types: ["phone_number"] }],
      scanned: ["phone"],
    });
  });

  test("a field no key reads, or only a key's condition reads, does not count", () => {
    const fields: Array<LinkageField> = [
      { name: "last", type: "last_name" },
      { name: "ssn", type: "ssn" },
      { name: "phone", type: "phone_number" },
    ];
    expect(
      blankIn({
        rows: [{ L: "Rivera", S: "", P: "" }],
        metadata: linkageColumns({
          L: "last_name",
          S: "ssn",
          P: "phone_number",
        }),
        terms: {
          ...termsOver(fields),
          linkageKeys: [
            {
              name: "last, no ssn",
              elements: [{ field: "last" }],
              condition: { missingField: "ssn" },
            },
          ],
        },
      }),
    ).toEqual({ blank: [], scanned: ["last"] });
  });

  test("the default terms report a blank SSN column among filled ones", () => {
    const metadata = linkageColumns({
      ssn: "ssn",
      first: "first_name",
      last: "last_name",
      dob: "date_of_birth",
    });
    const row = { first: "Ana", last: "Rivera", dob: "02/03/1990" };
    const terms = getDefaultLinkageTerms("test", metadata);
    expect(
      blankIn({ rows: [{ ...row, ssn: "" }], metadata, terms }).blank,
    ).toEqual([{ name: "ssn", types: ["ssn", "ssn4"] }]);
    expect(
      blankIn({ rows: [{ ...row, ssn: "078-05-1121" }], metadata, terms })
        .blank,
    ).toEqual([]);
  });
});

describe("the scan", () => {
  /** Scan a column of `cells`, each a first name that no cleaning changes,
   * noting the rows read and the cells cleaned. */
  function scan(cells: Array<string | undefined>) {
    const rowsRead = new Set<number>();
    const rows = cells.map((cell, index) => ({
      get c() {
        rowsRead.add(index);
        return cell as string;
      },
    }));
    const field = new StandardizedField("first", "c", [], rows);
    const cleaned: Array<string | undefined> = [];
    const hasValue = fieldHasValue(
      {
        rawCell: (row) => field.rawCell(row),
        evaluateRow: (row) => {
          cleaned.push(field.rawCell(row));
          return field.evaluateRow(row);
        },
      } as StandardizedField,
      rows,
    );
    return { hasValue, rowsRead: rowsRead.size, cleaned };
  }

  test("stops at the first value", () => {
    const cells = Array.from({ length: 100 }, (_, i) => (i < 2 ? "" : "Ana"));
    expect(scan(cells)).toEqual({
      hasValue: true,
      rowsRead: 3,
      cleaned: ["", "Ana"],
    });
  });

  test("cleans a repeated cell once, and reads every row for a value", () => {
    const blank = Array<string | undefined>(100).fill("");
    expect(scan(blank)).toEqual({
      hasValue: false,
      rowsRead: 100,
      cleaned: [""],
    });
    expect(scan([...blank, undefined, "", "Ana"])).toEqual({
      hasValue: true,
      rowsRead: 103,
      cleaned: ["", undefined, "Ana"],
    });
  });
});
