import { describe, expect, test } from "vitest";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import type { ColumnMetadata } from "@alcove/linkage-terms/metadata";
import type {
  LinkageField,
  LinkageKey,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";

import { getDefaultStandardization } from "../src/builtInStandardization.ts";
import { columnSettingsForInput } from "../src/columnSettings.ts";
import type { StatedColumnSettings } from "../src/columnSettings.ts";
import { decideLinkageTermsVerdict } from "../src/linkageSatisfiability.ts";

const SSN: LinkageField = { name: "ssn", type: "ssn" };
const EMAIL: LinkageField = { name: "email", type: "email_address" };

/** Terms with a key on each of `linkageFields`, or on `linkageKeys`. */
function termsOf(
  linkageFields: LinkageField[],
  linkageKeys: LinkageKey[] = linkageFields.map(({ name }) => ({
    name: name.toUpperCase(),
    elements: [{ field: name }],
  })),
): LinkageTerms {
  return {
    version: "1.0.0",
    identity: "Party",
    date: "2026-01-01",
    algorithm: "psi",
    linkageStrategy: "cascade",
    output: { expectsOutput: true, shareWithPartner: true },
    deduplicate: false,
    linkageFields,
    linkageKeys,
  };
}

const linkage = (
  name: string,
  type: ColumnMetadata["type"],
): ColumnMetadata => ({ name, type, role: "linkage", isPayload: false });

const STORED = inferMetadata(["client_id", "ssn"], []);
const CLEANING = getDefaultStandardization(STORED, termsOf([SSN]));
const BOTH: StatedColumnSettings = {
  metadata: STORED,
  standardization: CLEANING,
};
const NOTHING = { metadata: [], standardization: [] };

const settings = (
  fields: LinkageTerms | LinkageField[],
  stated: StatedColumnSettings,
  columns: string[],
  rows: Record<string, string>[] = [],
) =>
  columnSettingsForInput(
    Array.isArray(fields) ? termsOf(fields) : fields,
    stated,
    columns,
    rows,
  );

describe("a field no stated column serves", () => {
  test("is given its column by name, not sent, and its type's cleaning", () => {
    const result = settings([SSN, EMAIL], BOTH, ["client_id", "ssn", "E-mail"]);
    const column = linkage("E-mail", "email_address");
    const [cleaning] = getDefaultStandardization([column], termsOf([EMAIL]));
    expect(result.found).toEqual({
      metadata: [column],
      standardization: [cleaning],
    });
    expect(cleaning.steps?.length).toBeGreaterThan(0);
    expect(result.metadata).toEqual([...STORED, column]);
    expect(result.standardization).toEqual([...CLEANING, cleaning]);
  });

  test("leaves the standardization unstated where only the columns are stated", () => {
    const result = settings([SSN, EMAIL], { metadata: STORED }, [
      "ssn",
      "email",
    ]);
    expect(result.metadata).toHaveLength(STORED.length + 1);
    expect(result).not.toHaveProperty("standardization");
    expect(result.found.standardization.map(({ output }) => output)).toEqual([
      "email",
    ]);
  });

  test("takes the first of two columns of its type, as inference does", () => {
    const { found } = settings([SSN, EMAIL], BOTH, [
      "ssn",
      "email",
      "email_address",
    ]);
    expect(found.metadata).toEqual([linkage("email", "email_address")]);
  });

  test("passes over a short name beside a fuller one the metadata names", () => {
    const first: LinkageField = { name: "given", type: "first_name" };
    const stated = {
      metadata: [
        ...STORED,
        {
          name: "first_name",
          type: "first_name",
          role: "ignored",
          isPayload: false,
        } as const,
      ],
    };
    expect(
      settings([SSN, first], stated, ["ssn", "first", "first_name"]).found,
    ).toEqual(NOTHING);
    expect(
      settings([SSN, first], { metadata: STORED }, ["ssn", "first"]).found
        .metadata,
    ).toEqual([linkage("first", "first_name")]);
  });

  test("has its dates read in the format its column holds", () => {
    const born: LinkageField = { name: "dob", type: "date_of_birth" };
    const { found } = settings(
      [SSN, born],
      BOTH,
      ["ssn", "dob"],
      [{ dob: "25/12/1980" }, { dob: "31/01/1975" }],
    );
    expect(found.standardization[0].steps).toContainEqual(
      expect.objectContaining({
        function: "parse_date",
        params: expect.objectContaining({ inputFormat: "DD/MM/YYYY" }),
      }),
    );
  });

  test("is found where only a key's condition names it", () => {
    const born: LinkageField = { name: "dob", type: "date_of_birth" };
    const terms = termsOf(
      [SSN, born],
      [
        {
          name: "SSN",
          elements: [{ field: "ssn" }],
          condition: { missingField: "dob" },
        },
      ],
    );
    expect(
      settings(terms, BOTH, ["ssn", "dob"], [{ dob: "1980-12-25" }]).found
        .metadata,
    ).toEqual([linkage("dob", "date_of_birth")]);

    const without = settings(terms, BOTH, ["ssn"]);
    expect(without.found).toEqual(NOTHING);
    expect(
      decideLinkageTermsVerdict(
        ["ssn"],
        terms,
        without.standardization,
        without.metadata,
      ).fullySatisfied,
    ).toBe(true);
  });

  test("lists every column people are counted by, matched on or not", () => {
    const { metadata, everyColumn } = settings([SSN, EMAIL], BOTH, [
      "ssn",
      "email",
      "first_name",
    ]);
    expect(metadata?.map(({ name }) => name)).not.toContain("first_name");
    expect(everyColumn).toContainEqual(linkage("first_name", "first_name"));
  });

  test("admits a file with an unnamed column", () => {
    expect(
      settings([SSN, EMAIL], BOTH, ["ssn", "", "email"]).found.metadata,
    ).toEqual([linkage("email", "email_address")]);
  });
});

describe("no column is found, and the stated blocks are returned", () => {
  test.each<{
    name: string;
    fields: LinkageTerms | LinkageField[];
    stated: StatedColumnSettings;
    columns: string[];
  }>([
    {
      name: "where every field has its column",
      fields: [SSN],
      stated: BOTH,
      columns: ["ssn", "email"],
    },
    {
      name: "where nothing is stated",
      fields: [SSN, EMAIL],
      stated: {},
      columns: ["ssn", "email"],
    },
    {
      name: "where the file has no such column",
      fields: [SSN, EMAIL],
      stated: BOTH,
      columns: ["ssn", "notes"],
    },
    {
      name: "for a field no key reads",
      fields: termsOf(
        [SSN, EMAIL],
        [{ name: "SSN", elements: [{ field: "ssn" }] }],
      ),
      stated: BOTH,
      columns: ["ssn", "email"],
    },
    {
      name: "for a stated column the file lacks",
      fields: [SSN],
      stated: BOTH,
      columns: ["social_security_number"],
    },
    {
      name: "for a field a stated cleaning entry names",
      fields: [EMAIL],
      stated: {
        metadata: [
          {
            name: "mail",
            type: "email_address",
            role: "ignored",
            isPayload: false,
          },
        ],
        standardization: [{ output: "email", input: "mail" }],
      },
      columns: ["mail", "email"],
    },
    ...(["ignored", "payload", "identifier"] as const).map((role) => ({
      name: `where the metadata lists the column as ${role}`,
      fields: [SSN, EMAIL],
      stated: {
        metadata: [
          ...STORED,
          {
            name: "email",
            type: "email_address",
            role,
            isPayload: false,
          } as const,
        ],
        standardization: CLEANING,
      },
      columns: ["ssn", "email"],
    })),
    {
      name: "where only cleaning is stated and leaves a field with a column out",
      fields: [SSN, EMAIL],
      stated: { standardization: CLEANING },
      columns: ["ssn", "email"],
    },
  ])("$name", ({ fields, stated, columns }) => {
    const result = settings(fields, stated, columns);
    expect(result.found).toEqual(NOTHING);
    expect(result.metadata).toEqual(stated.metadata);
    expect(result.standardization).toEqual(stated.standardization);
  });
});

test("a common ID is found where one column is named for it, and left undecided where two are", () => {
  const member: LinkageField = { name: "member", type: "common_id" };
  const terms = termsOf([SSN, member]);
  const names = ["cin", "medicaid_id"];
  expect(inferMetadata(names, []).map(({ type }) => type)).toEqual([
    "common_id",
    "common_id",
  ]);
  expect(settings(terms, BOTH, ["ssn", names[0]]).found.metadata).toEqual([
    linkage(names[0], "common_id"),
  ]);

  const columns = ["ssn", ...names];
  const { found, metadata, standardization } = settings(terms, BOTH, columns);
  expect(found).toEqual(NOTHING);
  expect(
    decideLinkageTermsVerdict(columns, terms, standardization, metadata)
      .unsatisfiedFieldColumns,
  ).toEqual([{ field: member, column: undefined, undecided: true }]);
});

test("the last four of an SSN are read from an SSN column the metadata does not name", () => {
  const last4: LinkageField = { name: "last4", type: "ssn4" };
  const email = { metadata: inferMetadata(["email"], []) };
  expect(
    settings([EMAIL, last4], email, ["email", "ssn"]).found.metadata,
  ).toEqual([linkage("ssn", "ssn")]);

  // Named by the metadata, it keeps the use stated for it.
  expect(settings([SSN, last4], BOTH, ["ssn"]).found).toEqual(NOTHING);

  const cleaningOnly = settings([SSN, last4], { standardization: CLEANING }, [
    "ssn",
  ]);
  expect(cleaningOnly.found.metadata).toEqual([]);
  expect(cleaningOnly).not.toHaveProperty("metadata");
  expect(cleaningOnly.found.standardization).toEqual([
    expect.objectContaining({ output: "last4", input: "ssn" }),
  ]);
});
