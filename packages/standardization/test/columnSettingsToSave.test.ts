import { describe, expect, test } from "vitest";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import type {
  LinkageField,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";

import { getDefaultStandardization } from "../src/builtInStandardization.ts";
import { columnSettingsForInput } from "../src/columnSettings.ts";
import { columnSettingsToSave } from "../src/columnSettingsToSave.ts";
import { columnValues, inferDateFormat } from "../src/date.ts";
import type { StatedColumnSettings } from "../src/columnSettings.ts";

const SSN: LinkageField = { name: "ssn", type: "ssn" };
const SSN4: LinkageField = { name: "last4", type: "ssn4" };
const EMAIL: LinkageField = { name: "email", type: "email_address" };
const BORN: LinkageField = { name: "born", type: "date_of_birth" };
const GIVEN: LinkageField = { name: "given", type: "first_name" };
const FAMILY: LinkageField = { name: "family", type: "last_name" };

const termsOf = (linkageFields: LinkageField[]): LinkageTerms => ({
  version: "1.0.0",
  identity: "Party",
  date: "2026-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields,
  linkageKeys: linkageFields.map(({ name }) => ({
    name: name.toUpperCase(),
    elements: [{ field: name }],
  })),
});

/** What a run under a key on each of `fields` saves over `stated`. */
function saved(
  fields: LinkageField[],
  stated: StatedColumnSettings,
  columnNames: string[],
  {
    rows = [],
    all = false,
  }: { rows?: Record<string, string>[]; all?: boolean } = {},
) {
  const terms = termsOf(fields);
  const read = columnSettingsForInput(terms, stated, columnNames, rows);
  const metadata = read.metadata ?? inferMetadata(columnNames, []);
  const dates = metadata.find(({ type }) => type === "date_of_birth");
  return columnSettingsToSave(
    terms,
    {
      stated,
      columnNames,
      metadata,
      standardization:
        read.standardization ??
        getDefaultStandardization(metadata, terms, {
          dateInputFormat:
            dates && inferDateFormat(columnValues(rows, dates.name)),
        }),
      found: read.found,
    },
    rows,
    all,
  );
}

describe("the columns that keep the cleaning out", () => {
  const columns = ["ssn", "first_name", "last_name", "dob"];
  const rows = [{ ssn: "531247869", first_name: "A", dob: "12/25/1980" }];
  const notMatchedOn = (...list: string[]) =>
    list.map((column) => ({ column, readForAnotherType: false }));

  test.each<{
    fields: LinkageField[];
    stated?: StatedColumnSettings;
    uncleaned: Array<{ column: string; readForAnotherType: boolean }>;
  }>([
    {
      fields: [SSN],
      uncleaned: notMatchedOn("first_name", "last_name", "dob"),
    },
    {
      fields: [SSN4, GIVEN, BORN],
      uncleaned: [
        { column: "ssn", readForAnotherType: true },
        ...notMatchedOn("last_name"),
      ],
    },
    {
      fields: [GIVEN],
      stated: { metadata: inferMetadata(["ssn", "first_name"], []) },
      uncleaned: notMatchedOn("ssn"),
    },
    { fields: [SSN, GIVEN, BORN, FAMILY], uncleaned: [] },
    {
      fields: [SSN],
      stated: {
        standardization: [{ output: "ssn", input: "ssn", steps: [] }],
      },
      uncleaned: [],
    },
  ])(
    "under $fields over $stated: $uncleaned",
    ({ fields, stated = {}, uncleaned }) => {
      const { add, uncleanedColumns } = saved(fields, stated, columns, {
        rows,
      });
      expect(uncleanedColumns).toEqual(uncleaned);
      expect(add.standardization !== undefined).toBe(
        uncleaned.length === 0 && stated.standardization === undefined,
      );
    },
  );
});

const names = (list: ReadonlyArray<{ name: string }> | undefined) =>
  list?.map(({ name }) => name);
const outputs = (list: ReadonlyArray<{ output: string }> | undefined) =>
  list?.map(({ output }) => output);

describe("the blocks a run adds to a configuration", () => {
  test("are both where it states neither, as inferred, with the column of each field", () => {
    const columns = ["client_id", "ssn", "notes"];
    const { add, columnByField } = saved([SSN], {}, columns);
    expect(add.metadata).toEqual(inferMetadata(columns, []));
    expect(add.standardization).toEqual(
      getDefaultStandardization(inferMetadata(columns, []), termsOf([SSN])),
    );
    expect([...columnByField]).toEqual([["ssn", "ssn"]]);
  });

  test("are none where it states both, whatever its dates show", () => {
    const metadata = inferMetadata(["dob"], []);
    const stated = {
      metadata,
      standardization: getDefaultStandardization(metadata, termsOf([BORN])),
    };
    expect(
      saved([BORN], stated, ["dob"], { rows: [{ dob: "01/02/1990" }] }),
    ).toMatchObject({ add: {}, unsettledDates: [] });
  });

  test("leave out a field found by name, in the cleaning of stated columns", () => {
    const { add, columnByField } = saved(
      [SSN, EMAIL],
      { metadata: inferMetadata(["ssn"], []) },
      ["ssn", "email"],
    );
    expect(add).not.toHaveProperty("metadata");
    expect(outputs(add.standardization)).toEqual(["ssn"]);
    expect([...columnByField.keys()]).toEqual(["ssn"]);
  });

  test("leave out a field found by name, in the columns of a stated cleaning", () => {
    const columns = ["client_id", "ssn"];
    const stated = {
      standardization: getDefaultStandardization(
        inferMetadata(columns, []),
        termsOf([SSN]),
      ),
    };
    const { add, columnByField } = saved([SSN, SSN4], stated, columns);
    expect(add).not.toHaveProperty("standardization");
    expect(names(add.metadata)).toEqual(["client_id"]);
    expect([...columnByField]).toEqual([["ssn", "ssn"]]);
  });

  test("are none where every field was found by name", () => {
    expect(
      saved([SSN], { metadata: inferMetadata(["client_id"], []) }, [
        "client_id",
        "ssn",
      ]),
    ).toEqual({
      add: {},
      columnByField: new Map(),
      unsettledDates: [],
      uncleanedColumns: [],
    });
    expect(saved([SSN4], { standardization: [] }, ["ssn"]).add).toEqual({});
  });

  test("hold no columns where leaving out a found one would change what another field reads", () => {
    // The SSN itself is matched on uncleaned, and would be cleaned once found.
    expect(
      saved([SSN, SSN4], { standardization: [] }, ["client_id", "ssn"]).add,
    ).toEqual({});
  });
});

describe("a column to match on that no field is cleaned from", () => {
  test.each([
    { why: "nothing reads it", columns: ["client_id", "ssn", "email"] },
    {
      why: "a common ID beside another ID",
      columns: ["client_id", "ssn", "medicaid_id"],
    },
    {
      why: "a second column of a type",
      columns: ["client_id", "ssn", "social_security_number"],
    },
  ])("is not listed, and the cleaning is saved: $why", ({ columns }) => {
    const { add } = saved([SSN], {}, columns);
    expect(names(add.metadata)).toEqual(["client_id", "ssn"]);
    expect(outputs(add.standardization)).toEqual(["ssn"]);
  });

  test.each([
    {
      why: "a common ID that labels the rows",
      field: SSN,
      columns: ["medicaid_id", "ssn", "email"],
    },
    {
      why: "a first name people are counted by",
      field: SSN,
      columns: ["client_id", "ssn", "first_name", "email"],
    },
    {
      why: "a date of birth people are counted by",
      field: SSN,
      columns: ["client_id", "ssn", "dob"],
    },
    {
      why: "a last name a first name is compared with",
      field: GIVEN,
      columns: ["client_id", "first_name", "last_name"],
    },
    {
      why: "an SSN read for its last four digits",
      field: SSN4,
      columns: ["client_id", "ssn"],
    },
  ])(
    "is listed, and the cleaning is not saved, where the next run would read otherwise without it: $why",
    ({ field, columns }) => {
      const { add, unsettledDates } = saved([field], {}, columns, {
        rows: [{ dob: "12/25/1980" }],
      });
      expect(add).toEqual({ metadata: inferMetadata(columns, []) });
      expect(unsettledDates).toEqual([]);
    },
  );

  test("keeps the cleaning out where the configuration lists it", () => {
    const columns = ["client_id", "ssn", "email"];
    const metadata = inferMetadata(columns, []);
    expect(saved([SSN], { metadata }, columns).add).toEqual({});
  });
});

describe("every column of the input", () => {
  test("includes one no field is cleaned from, listed as not matched on", () => {
    const { add } = saved([SSN], {}, ["client_id", "ssn", "email", "notes"], {
      all: true,
    });
    expect(
      add.metadata?.map(({ name, role, isPayload }) => [name, role, isPayload]),
    ).toEqual([
      ["client_id", "identifier", false],
      ["ssn", "linkage", false],
      ["email", "payload", false],
      ["notes", "payload", false],
    ]);
    expect(outputs(add.standardization)).toEqual(["ssn"]);
  });

  test("keeps every column as inferred, and the cleaning out, beside a date of birth no field is cleaned from", () => {
    const columns = ["client_id", "ssn4", "email", "dob"];
    const { add } = saved([SSN4], {}, columns, {
      rows: [{ dob: "12/25/1980" }],
      all: true,
    });
    expect(add).toEqual({ metadata: inferMetadata(columns, []) });
  });

  test("keeps every column as inferred beside an SSN read for its last four digits", () => {
    const columns = ["client_id", "ssn", "email"];
    const { add } = saved([SSN4], {}, columns, { all: true });
    expect(add).toEqual({ metadata: inferMetadata(columns, []) });
  });

  test("lists a common ID that labels the rows as matched on", () => {
    const { add } = saved([SSN], {}, ["medicaid_id", "ssn", "notes"], {
      all: true,
    });
    expect(add.metadata?.map(({ name, role }) => [name, role])).toEqual([
      ["medicaid_id", "linkage"],
      ["ssn", "linkage"],
      ["notes", "payload"],
    ]);
    expect(add).not.toHaveProperty("standardization");
  });

  test("is listed, not sent, for a result that holds them all", () => {
    const { add } = saved([SSN], {}, ["client_id", "ssn", "notes", "case_id"], {
      all: true,
    });
    expect(
      add.metadata?.map(({ name, role, isPayload }) => [name, role, isPayload]),
    ).toEqual([
      ["client_id", "identifier", false],
      ["ssn", "linkage", false],
      ["notes", "payload", false],
      ["case_id", "payload", false],
    ]);
  });

  test("includes one a stated cleaning matches on, listed as matched on", () => {
    const { add, columnByField } = saved(
      [SSN],
      { standardization: [{ output: "ssn", input: "national code" }] },
      ["national code", "notes"],
      { all: true },
    );
    expect(add.metadata?.map(({ name, role }) => [name, role])).toEqual([
      ["national code", "linkage"],
      ["notes", "payload"],
    ]);
    expect(columnByField.get("ssn")).toBe("national code");
  });
});

describe("the cleaning of a date column", () => {
  const many = (count: number, value: string) =>
    Array.from({ length: count }, () => value);

  test.each([
    { saves: true, values: ["01/02/1990", "01/25/1990"] },
    { saves: true, values: ["25/01/1990"] },
    { saves: true, values: ["1990-01-02"] },
    { saves: true, values: ["01251990"] },
    { saves: true, values: ["20080312", "20090704", "20101112"] },
    { saves: true, values: ["20080312", "20090704", "20101112", "20081503"] },
    { saves: true, values: [...many(300, "01/25/1990"), "25/01/1990"] },
    { saves: true, values: [...many(300, "25/01/1990"), "01/25/1990"] },
    {
      saves: true,
      values: [...many(55, "01/25/1990"), ...many(45, "25/01/1990")],
    },
    { saves: false, values: ["01/02/1990", "03/04/1985", ""] },
    { saves: false, values: ["01/02/90"] },
    { saves: false, values: ["01021990", "1021990"] },
    { saves: false, values: ["01/02/90", "03/04/85", "25/01/90", "31/12/81"] },
    { saves: false, values: ["25/12/1880", "01/02/1980"] },
    { saves: false, values: ["12/25/1980", "25/12/1980", "01/02/1980"] },
    { saves: false, values: ["01/25/1990", "1985-03-14"] },
    { saves: false, values: ["25/01/1990", "1985-03-14"] },
    { saves: false, values: many(50, "25/01/80") },
    { saves: false, values: many(50, "25011980") },
    { saves: false, values: [...many(300, "25/01/80"), "1985-03-14"] },
    { saves: false, values: [...many(300, "25.01.1980"), "1985-03-14"] },
    { saves: false, values: [...many(300, "25011980"), "1985-03-14"] },
    {
      saves: true,
      values: [...many(200, "01/25/1990"), ...many(100, "unknown")],
    },
    { saves: false, values: ["unknown"] },
    { saves: false, values: [""] },
  ])("is saved: $saves for $values", ({ saves, values }) => {
    const { add, unsettledDates } = saved([BORN], {}, ["dob"], {
      rows: values.map((dob) => ({ dob })),
    });
    expect(unsettledDates).toHaveLength(saves ? 0 : 1);
    expect(outputs(add.standardization)).toEqual(saves ? ["born"] : undefined);
  });
});
