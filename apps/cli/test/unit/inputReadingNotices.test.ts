import { describe, expect, test } from "vitest";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { dateOfBirthSteps } from "@alcove/standardization/builtInStandardization";
import type { PreparedExchange } from "@alcove/exchange/exchange";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { StatedColumnSettings } from "@alcove/standardization/columnSettings";

import { prepareForOnlineExchange } from "../../src/dataSpec";
import type { ResultDelivery } from "../../src/exchangeOutcome";
import {
  foundColumnsWithNoMatchNotice,
  readAsTypedNotice,
  unreadDatesNotices,
} from "../../src/run/notices";

type Field = LinkageTerms["linkageFields"][number];

const SSN: Field = { name: "ssn", type: "ssn" };
const MAIL: Field = { name: "partner's name for it", type: "email_address" };
const BORN: Field = { name: "born", type: "date_of_birth" };

const COLUMNS = ["ssn", "email", "dob"];

/** The run `stated` prepares under a key on each of `fields`, over a file with
 * the dates `dobs`. */
function prepare(
  fields: Field[],
  stated: StatedColumnSettings = {},
  dobs: string[] = ["12/25/1980"],
): PreparedExchange {
  return prepareForOnlineExchange(
    {
      linkageTerms: {
        version: "1.0.0",
        identity: "Agency A",
        date: "2026-01-01",
        algorithm: "psi",
        linkageStrategy: "cascade",
        output: { expectsOutput: true, shareWithPartner: true },
        deduplicate: false,
        linkageFields: fields,
        linkageKeys: fields.map(({ name }, at) => ({
          name: `KEY ${at}`,
          elements: [{ field: name }],
        })),
      },
      ...stated,
    },
    "Agency A",
    {
      rawRows: dobs.map((dob) => ({
        ssn: "531247869",
        email: "a@example.org",
        dob,
      })),
      columns: COLUMNS,
    },
    "configuration",
  );
}

const METADATA = inferMetadata(COLUMNS, []);
const SSN_ENTRY = {
  output: "ssn",
  input: "ssn",
  steps: [{ function: "remove_punctuation" as const }],
};

describe("the notice of fields read with no cleaning", () => {
  const CLEANING_HELP =
    "A value written differently, such as with other capitals, punctuation " +
    "or date layout, may then not match. To clean a field, give it an entry " +
    "in that block: its name as output, its column as input, and its steps. " +
    "See https://alcoveproject.org/docs/" +
    "EXCHANGE_REFERENCE#data-standardizing-transformations";

  test("names one field the block does not name by its type and column", () => {
    expect(
      readAsTypedNotice(
        prepare([SSN, MAIL], {
          metadata: METADATA,
          standardization: [SSN_ENTRY],
        }),
      ),
    ).toBe(
      "This run matches on this field as typed, no cleaning: email (email). " +
        "The standardization block of your configuration does not name it. " +
        CLEANING_HELP,
    );
  });

  test("gives each reason where several fields differ in it", () => {
    expect(
      readAsTypedNotice(
        prepare([SSN, MAIL, BORN], {
          metadata: METADATA,
          standardization: [
            SSN_ENTRY,
            { output: "born", input: "dob", steps: [] },
          ],
        }),
      ),
    ).toBe(
      "This run matches on these fields as typed, no cleaning: email (email), " +
        "date of birth (dob). The standardization block of your " +
        "configuration does not name them or gives them no steps. " +
        CLEANING_HELP,
    );
  });

  test.each<{ why: string; stated: StatedColumnSettings }>([
    { why: "no block is stated", stated: {} },
    { why: "only columns are stated", stated: { metadata: METADATA } },
    {
      why: "the column is found by its name, and so cleaned",
      stated: {
        metadata: inferMetadata(["ssn"], []),
        standardization: [SSN_ENTRY],
      },
    },
  ])("is none where $why", ({ stated }) => {
    expect(readAsTypedNotice(prepare([SSN, MAIL], stated))).toBeUndefined();
  });
});

describe("the notice of dates not read", () => {
  const CONFIGURATION = { path: "alcove.yaml", csvDelimiter: undefined };
  const dates = ["12/25/1980", "1980-12-25", "unknown", "", "01/30/1970"];
  const SAVED: StatedColumnSettings = {
    metadata: METADATA,
    standardization: [
      { output: "born", input: "dob", steps: dateOfBirthSteps("MM/DD/YYYY") },
    ],
  };

  test.each<{ with: string; stated: StatedColumnSettings }>([
    { with: "an inferred layout", stated: {} },
    { with: "a saved layout", stated: SAVED },
    {
      with: "a column found by its name",
      stated: {
        metadata: inferMetadata(["ssn"], []),
        standardization: [SSN_ENTRY],
      },
    },
  ])("states the number, the column and the layout: $with", ({ stated }) => {
    const notices = unreadDatesNotices(
      prepare(
        [...(stated.standardization?.[0] === SSN_ENTRY ? [SSN] : []), BORN],
        stated,
        dates,
      ),
      CONFIGURATION,
    );
    expect(notices).toEqual([
      "In the column dob, read for date of birth, 2 of 4 values are not " +
        "dates in the layout MM/DD/YYYY, so this run does not match on them. " +
        "Correct them in your file, or, if its dates are in another layout, " +
        "set input_format: see https://alcoveproject.org/docs/" +
        "CLI#setting-the-date-layout-yourself",
    ]);
    for (const value of dates.filter((date) => date !== ""))
      expect(notices.join()).not.toContain(value);
  });

  test("states one value in the singular", () => {
    expect(
      unreadDatesNotices(
        prepare([BORN], SAVED, ["12/25/1980", "unknown"]),
        CONFIGURATION,
      )[0],
    ).toContain(
      "1 of 2 values is not a date in the layout MM/DD/YYYY, so this run " +
        "does not match on it. Correct it in your file",
    );
  });

  test("is none where every date is read, or no key reads them", () => {
    expect(unreadDatesNotices(prepare([BORN], SAVED))).toEqual([]);
    expect(unreadDatesNotices(prepare([SSN], {}, dates))).toEqual([]);
  });
});

describe("the notice of a column found by its name after no match", () => {
  const NOTHING: ResultDelivery = { kind: "stdout", matchedRows: 0 };
  const found = prepare([SSN, BORN], {
    metadata: inferMetadata(["ssn"], []),
  });

  test.each<{ result: ResultDelivery }>([
    { result: NOTHING },
    {
      result: { kind: "count", intersectionCount: 0, reportedByPartner: true },
    },
  ])("names the field and the column after $result", ({ result }) => {
    expect(foundColumnsWithNoMatchNotice(found, result)).toBe(
      "This run matched nobody, and read this field from a column it found " +
        "by name, because your configuration lists none for it: date of " +
        "birth (dob). If that is not what you mean, list the right column in " +
        "the metadata block with role: linkage and, where there is a " +
        "standardization block, add the field's entry there. See " +
        "https://alcoveproject.org/docs/" +
        "EXCHANGE_REFERENCE#a-field-no-listed-column-serves",
    );
  });

  test.each<{ why: string; run: PreparedExchange; result: ResultDelivery }>([
    {
      why: "something matched",
      run: found,
      result: { kind: "stdout", matchedRows: 1 },
    },
    {
      why: "this party got no result",
      run: found,
      result: { kind: "withheld" },
    },
    {
      why: "the configuration lists the column",
      run: prepare([SSN, BORN], { metadata: METADATA }),
      result: NOTHING,
    },
    {
      why: "the configuration states no block",
      run: prepare([SSN, BORN]),
      result: NOTHING,
    },
  ])("is none where $why", ({ run, result }) => {
    expect(foundColumnsWithNoMatchNotice(run, result)).toBeUndefined();
  });
});
