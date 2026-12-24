import { describe, expect, test } from "vitest";

import type { ColumnMetadata } from "@alcove/linkage-terms/metadata";
import type {
  LinkageField,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";

import {
  unusedCommonIdColumns,
  unusedCommonIdNote,
} from "../src/standardization.ts";

const column = (
  name: string,
  type: ColumnMetadata["type"],
  role: ColumnMetadata["role"] = "linkage",
): ColumnMetadata => ({ name, type, role, isPayload: false });

const LAST_NAME = column("last_name", "last_name");
const CIN = column("CIN", "common_id");
const CASE = column("case", "common_id");

/** Terms with one key for each field listed. */
const termsOver = (...linkageFields: Array<LinkageField>): LinkageTerms => ({
  version: "1.0.0",
  identity: "Agency A",
  date: "2026-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields,
  linkageKeys: linkageFields.map(({ name }) => ({
    name,
    elements: [{ field: name }],
  })),
});

const BY_NAME = termsOver({ name: "last_name", type: "last_name" });
const BY_ID = termsOver({ name: "member", type: "common_id" });

describe("unusedCommonIdColumns", () => {
  test("lists a common ID no key reads", () => {
    expect(unusedCommonIdColumns([LAST_NAME, CIN], BY_NAME, undefined)).toEqual(
      ["CIN"],
    );
  });

  test("a field declared for it that no key names does not use it", () => {
    const terms = {
      ...BY_NAME,
      linkageFields: [...BY_NAME.linkageFields, ...BY_ID.linkageFields],
    };
    expect(unusedCommonIdColumns([LAST_NAME, CIN], terms, undefined)).toEqual([
      "CIN",
    ]);
  });

  test("lists none where a key reads it", () => {
    expect(unusedCommonIdColumns([LAST_NAME, CIN], BY_ID, undefined)).toEqual(
      [],
    );
  });

  test("lists only the one of two that no key reads", () => {
    expect(
      unusedCommonIdColumns([CIN, CASE], BY_ID, [
        { output: "member", input: "case" },
      ]),
    ).toEqual(["CIN"]);
  });

  test("lists none while a key's field has no column, which may be this one", () => {
    expect(unusedCommonIdColumns([CIN, CASE], BY_ID, undefined)).toEqual([]);
  });

  test("lists no column kept out of matching, nor one of another type", () => {
    expect(
      unusedCommonIdColumns(
        [
          LAST_NAME,
          column("CIN", "common_id", "identifier"),
          column("case", "common_id", "ignored"),
          column("member_id", "identifier"),
        ],
        BY_NAME,
        undefined,
      ),
    ).toEqual([]);
  });
});

test.each(["linkage key", "matching key"] as const)(
  "the note on a %s names the column and where to add a key",
  (keyTerm) => {
    expect(unusedCommonIdNote(keyTerm, "CIN", "the config file")).toBe(
      `No ${keyTerm} uses the Common ID column "CIN"; to match on it, add a ` +
        "key in the config file.",
    );
  },
);
