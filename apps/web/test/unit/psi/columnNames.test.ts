import { describe, expect, test } from "vitest";

import { MAX_NAME_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";

import {
  emptyColumnPositions,
  overlongColumnsAlert,
  sanitizedColumnsAlert,
  unnameableColumnsAlert,
} from "../../../src/psi/columnNames.js";

describe("emptyColumnPositions", () => {
  test("returns the 1-based positions of empty-named columns, in order", () => {
    expect(emptyColumnPositions(["ssn", "", "first_name", ""])).toEqual([2, 4]);
  });

  test("is empty for a fully-named header", () => {
    expect(emptyColumnPositions(["ssn", "first_name"])).toEqual([]);
  });

  test("treats only zero-length names as empty (a blank-but-present name is kept)", () => {
    // Matches the .min(1) the schemas floor at: " " has length 1, so it is not an
    // empty name and is left to the (non-empty) downstream handling.
    expect(emptyColumnPositions([" "])).toEqual([]);
  });
});

describe("unnameableColumnsAlert", () => {
  test("names a single column position in the singular", () => {
    const alert = unnameableColumnsAlert([3], []);
    expect(alert.title).toBe("This file has an unnamed column");
    expect(alert.message).toContain("Column 3");
    expect(alert.message).toContain("has no name");
  });

  test("pluralizes the title and message for multiple positions", () => {
    const alert = unnameableColumnsAlert([2, 4], []);
    expect(alert.title).toBe("This file has unnamed columns");
    expect(alert.message).toContain("Columns 2, 4");
    expect(alert.message).toContain("have no name");
  });

  test("blames the removal, not a blank cell, when the read emptied the name", () => {
    // A header made only of control characters is neither a trailing
    // comma nor a blank cell, so the stated cause and remedy must not be those.
    const alert = unnameableColumnsAlert([2], [2]);
    expect(alert.message).toContain("invisible control characters");
    expect(alert.message).toContain("ordinary characters");
    expect(alert.message).not.toContain("trailing comma");
  });

  test("states both causes when only some empty names came from the removal", () => {
    const alert = unnameableColumnsAlert([2, 5], [2]);
    expect(alert.message).toContain("Columns 2, 5");
    expect(alert.message).toContain("Column 2 held");
    expect(alert.message).toContain("invisible control characters");
    expect(alert.message).toContain("trailing comma");
  });

  test("keeps the blank-cell cause when the removal touched other columns only", () => {
    const alert = unnameableColumnsAlert([4], [2]);
    expect(alert.message).toContain("trailing comma");
    expect(alert.message).not.toContain("invisible control characters");
  });
});

describe("overlongColumnsAlert", () => {
  test("names a single column position in the singular, with the ceiling", () => {
    const alert = overlongColumnsAlert([3]);
    expect(alert.title).toBe("This column name is too long to send");
    expect(alert.message).toContain("Column 3");
    expect(alert.message).toContain("its name is");
    expect(alert.message).toContain(`${MAX_NAME_LENGTH} characters`);
  });

  test("pluralizes the title and message for multiple positions", () => {
    const alert = overlongColumnsAlert([1, 3]);
    expect(alert.title).toBe("These column names are too long to send");
    expect(alert.message).toContain("Columns 1, 3");
    expect(alert.message).toContain("their names are");
  });

  test("offers both remedies at a seat with a disclosure control", () => {
    const alert = overlongColumnsAlert([2]);
    expect(alert.message).toMatch(
      /Shorten the header in your file, or set that column so it is not sent\.$/,
    );
    expect(overlongColumnsAlert([2], { canWithhold: true })).toEqual(alert);
  });

  test("offers only a shorter header at a seat with no disclosure control", () => {
    const single = overlongColumnsAlert([2], { canWithhold: false });
    expect(single.message).toMatch(
      /cannot start\. Shorten the header in your file\.$/,
    );
    expect(single.message).not.toContain("not sent");
    const plural = overlongColumnsAlert([1, 2], { canWithhold: false });
    expect(plural.message).toMatch(/Shorten the headers in your file\.$/);
    expect(plural.message).not.toContain("not sent");
  });
});

describe("sanitizedColumnsAlert", () => {
  const COLUMNS = ["first_name", "last_name", "dob", "zip", "phone"];
  const NUMBERED = "the later one has a number added, as in name_1";

  test("says of one column what was removed and what to check", () => {
    expect(sanitizedColumnsAlert([3], COLUMNS)).toEqual({
      title: "An invisible control character was removed from a column name",
      message:
        "Column 3 in your CSV had invisible characters in its name. They " +
        "were removed, also from the name sent to your partner where the " +
        "exchange takes it from the header. Check that the name still reads " +
        "as it does in your file. If it does not, correct the header row " +
        "and choose the file again.",
    });
  });

  test("says it of several columns in the plural", () => {
    expect(sanitizedColumnsAlert([2, 5], COLUMNS)).toEqual({
      title: "Invisible control characters removed from column names",
      message:
        "Columns 2, 5 in your CSV had invisible characters in their names. " +
        "They were removed, also from the names sent to your partner where " +
        "the exchange takes them from the header. Check that the names " +
        "still read as they do in your file. If they do not, correct the " +
        "header row and choose the file again.",
    });
  });

  test("interpolates no name, only the positions", () => {
    // A name of the file's would put the reordering characters a strip missed
    // back into the copy.
    const { message } = sanitizedColumnsAlert([2, 4], COLUMNS);
    expect(message).toMatch(/^[ -~]*$/);
    expect(message.match(/\d+/g)).toEqual(["2", "4"]);
    for (const column of COLUMNS) expect(message).not.toContain(column);
  });

  test.each([
    ["the numbered column was changed", ["name", "name_1"], [2]],
    ["the column it repeats was changed", ["name", "name_1"], [1]],
    ["the name holds a line break", ["a\nb", "a\nb_2"], [1]],
  ])("speaks of numbering where %s", (_, columns, positions) => {
    expect(sanitizedColumnsAlert(positions, columns).message).toContain(
      NUMBERED,
    );
  });

  test.each([
    ["no name is numbered", COLUMNS, [1]],
    ["neither of the two was changed", ["name", "name_1", "dob"], [3]],
    ["the numbered name repeats none", ["line_1", "dob"], [1]],
    ["the numbered name comes first", ["name_1", "name"], [1]],
  ])("leaves numbering out where %s", (_, columns, positions) => {
    expect(sanitizedColumnsAlert(positions, columns).message).not.toContain(
      NUMBERED,
    );
  });
});
