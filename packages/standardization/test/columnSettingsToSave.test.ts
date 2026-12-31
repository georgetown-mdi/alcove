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
    ).toEqual({ add: {}, columnByField: new Map(), unsettledDates: [] });
    expect(saved([SSN4], { standardization: [] }, ["ssn"]).add).toEqual({});
  });

  test("hold no columns where leaving out a found one would change what another field reads", () => {
    // The SSN itself is matched on uncleaned, and would be cleaned once found.
    expect(
      saved([SSN, SSN4], { standardization: [] }, ["client_id", "ssn"]).add,
    ).toEqual({});
  });
});

describe("every column of the input", () => {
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
  const BIRTHS_2001_TO_2012 = ["20080312", "20090704", "20101112"];
  const LONG_MONTH_FIRST = Array.from({ length: 300 }, () => "01/25/1990");
  const LONG_DAY_FIRST = Array.from({ length: 300 }, () => "25/01/1990");

  test.each([
    { shown: "a day above 12", values: ["01/02/1990", "01/25/1990"] },
    { shown: "a day above 12, day first", values: ["25/01/1990"] },
    { shown: "the year first", values: ["1990-01-02"] },
    { shown: "no separators and a day above 12", values: ["01251990"] },
    {
      shown: "the year first, no separators, in 2001 to 2012",
      values: BIRTHS_2001_TO_2012,
    },
    {
      shown: "the same, but for one invalid date",
      values: [...BIRTHS_2001_TO_2012, "20081503"],
    },
    {
      shown: "the month first, but for one of many",
      values: [...LONG_MONTH_FIRST, "25/01/1990"],
    },
    {
      shown: "the day first, but for one of many",
      values: [...LONG_DAY_FIRST, "01/25/1990"],
    },
  ])("is saved where the values show $shown", ({ values }) => {
    const { add, unsettledDates } = saved([BORN], {}, ["dob"], {
      rows: values.map((dob) => ({ dob })),
    });
    expect(unsettledDates).toEqual([]);
    expect(outputs(add.standardization)).toEqual(["born"]);
  });

  test.each([
    {
      shown: "no day above 12",
      values: ["01/02/1990", "03/04/1985", ""],
      readAs: "MM/DD/YYYY",
      evidence: { shows: "either", other: "DD/MM/YYYY" },
    },
    {
      shown: "no day above 12, two-digit years",
      values: ["01/02/90"],
      readAs: "MM/DD/YY",
      evidence: { shows: "either", other: "DD/MM/YY" },
    },
    {
      shown: "no day above 12, no separators",
      values: ["01021990", "1021990"],
      readAs: "MMDDYYYY",
      evidence: { shows: "either", other: "DDMMYYYY" },
    },
    {
      shown: "a day-first layout no run infers, by some of them",
      values: ["01/02/90", "03/04/85", "05/06/72", "25/01/90", "31/12/81"],
      readAs: "MM/DD/YY",
      evidence: { shows: "other", other: "DD/MM/YY" },
    },
    {
      shown: "a day above 12 only in a year the cleaning drops",
      values: ["25/12/1880", "01/02/1980"],
      readAs: "DD/MM/YYYY",
      evidence: { shows: "either", other: "MM/DD/YYYY" },
    },
    {
      shown: "the month first and the day first, one each",
      values: ["12/25/1980", "25/12/1980", "01/02/1980"],
      readAs: "MM/DD/YYYY",
      evidence: { shows: "several" },
    },
    {
      shown: "two layouts, half each",
      values: ["01/25/1990", "1985-03-14"],
      readAs: "MM/DD/YYYY",
      evidence: { shows: "several" },
    },
    {
      shown: "no dates",
      values: ["unknown"],
      readAs: "MM/DD/YYYY",
      evidence: { shows: "none" },
    },
    {
      shown: "no values",
      values: [""],
      readAs: "MM/DD/YYYY",
      evidence: { shows: "none" },
    },
  ])(
    "is not saved where they show $shown, and the columns are",
    ({ values, readAs, evidence }) => {
      const { add, unsettledDates, columnByField } = saved(
        [SSN, BORN],
        {},
        ["ssn", "dob"],
        { rows: values.map((dob) => ({ ssn: "531247869", dob })) },
      );
      expect(unsettledDates).toEqual([{ column: "dob", readAs, evidence }]);
      expect(add).not.toHaveProperty("standardization");
      expect(names(add.metadata)).toEqual(["ssn", "dob"]);
      expect(Object.fromEntries(columnByField)).toEqual({
        ssn: "ssn",
        born: "dob",
      });
    },
  );
});
