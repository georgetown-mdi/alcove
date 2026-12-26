import { describe, expect, test } from "vitest";

import {
  declaredFormatVersion,
  EACH_ELEMENT,
  formatVersionBelowNeededIssues,
  formatVersionNeeded,
  newerFormatMemberMessage,
  withoutOldDefaults,
} from "../src/formatVersion.ts";
import type { FormatVersionPolicy } from "../src/formatVersion.ts";

const POLICY: FormatVersionPolicy = {
  current: 3,
  features: [
    { path: ["a"], name: "a", version: 2, oldDefault: false },
    { path: ["nested", "b"], name: "nested.b", version: 3, oldDefault: [] },
    { path: ["c"], name: "c", version: 2 },
  ],
};

describe("formatVersionNeeded", () => {
  test("is 1 for a document using no listed field", () => {
    expect(formatVersionNeeded({ other: true }, POLICY)).toEqual({
      version: 1,
    });
  });

  test("is the highest version among the fields present, naming that field", () => {
    const needed = formatVersionNeeded({ a: true, nested: { b: [1] } }, POLICY);
    expect(needed.version).toBe(3);
    expect(needed.feature?.name).toBe("nested.b");
  });

  test("counts a field present at its old default", () => {
    expect(formatVersionNeeded({ a: false }, POLICY).version).toBe(2);
  });
});

describe("a feature naming a value through arrays", () => {
  const VALUE_POLICY: FormatVersionPolicy = {
    current: 3,
    features: [
      {
        path: ["rows", EACH_ELEMENT, "kind"],
        name: "rows[].kind: new",
        version: 3,
        value: "new",
      },
      {
        path: ["rows", EACH_ELEMENT, "flag"],
        name: "rows[].flag",
        version: 2,
        oldDefault: false,
      },
    ],
  };

  test("counts only an element holding the value, at that element's path", () => {
    expect(
      formatVersionNeeded({ rows: [{ kind: "old" }] }, VALUE_POLICY),
    ).toEqual({ version: 1 });
    const needed = formatVersionNeeded(
      { rows: [{ kind: "old" }, { kind: "new" }] },
      VALUE_POLICY,
    );
    expect(needed.version).toBe(3);
    expect(needed.at).toEqual(["rows", 1, "kind"]);
  });

  test("steps into arrays only, and reaches nothing where the path is absent", () => {
    for (const document of [
      { rows: { kind: "new" } },
      { rows: [["new"]] },
      { other: [{ kind: "new" }] },
      { rows: [null, 1, "new"] },
    ])
      expect(formatVersionNeeded(document, VALUE_POLICY).version).toBe(1);
  });

  test("leaves out an old default in every element", () => {
    expect(
      withoutOldDefaults(
        { rows: [{ flag: false }, { flag: true }, { kind: "x" }] },
        VALUE_POLICY,
      ),
    ).toEqual({ rows: [{}, { flag: true }, { kind: "x" }] });
  });

  test("refuses the value under an earlier version at the element's path", () => {
    const issues = formatVersionBelowNeededIssues(
      "The file",
      "v",
      { rows: [{ kind: "new" }] },
      1,
      VALUE_POLICY,
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ path: ["rows", 0, "kind"] });
  });
});

describe("withoutOldDefaults", () => {
  test("leaves out each field holding its old default, nested ones included", () => {
    const document = { a: false, nested: { b: [], kept: 1 }, c: "x" };
    expect(withoutOldDefaults(document, POLICY)).toEqual({
      nested: { kept: 1 },
      c: "x",
    });
    expect(document.a).toBe(false);
  });

  test("keeps a field holding any other value, and one with no old default", () => {
    const document = { a: true, nested: { b: [1] }, c: false };
    expect(withoutOldDefaults(document, POLICY)).toEqual(document);
  });
});

describe("declaredFormatVersion", () => {
  test.each([
    [1, 1],
    ["2", 2],
    ["10", 10],
  ])("reads %j as %j", (value, expected) => {
    expect(declaredFormatVersion(value)).toBe(expected);
  });

  test.each([0, -1, 1.5, "0", "01", "2a", "", null, undefined, {}])(
    "reads %j as no version",
    (value) => {
      expect(declaredFormatVersion(value)).toBeUndefined();
    },
  );
});

describe("newerFormatMemberMessage", () => {
  test("names one field or several, fitted, with the remedy", () => {
    expect(newerFormatMemberMessage("The file", ["x"], "Update.")).toBe(
      'The file has the field "x", which this version of Alcove does not ' +
        "read: it was made by a newer version of Alcove. Update.",
    );
    expect(newerFormatMemberMessage("The file", ["x", "y"], "Update.")).toBe(
      'The file has the fields "x", "y", which this version of Alcove does ' +
        "not read: it was made by a newer version of Alcove. Update.",
    );
    expect(newerFormatMemberMessage("The file", ["x:held"], "")).toContain(
      'the field "x:", which',
    );
    expect(
      newerFormatMemberMessage("The file", ["z".repeat(5000)], "").length,
    ).toBeLessThan(1000);
  });
});

describe("formatVersionBelowNeededIssues", () => {
  const LENIENT: FormatVersionPolicy = {
    current: 3,
    features: [
      {
        path: ["read"],
        name: "read",
        version: 2,
        readUnderEarlierVersions: true,
      },
      { path: ["refused"], name: "refused", version: 2 },
      {
        path: ["later"],
        name: "later",
        version: 3,
        readUnderEarlierVersions: true,
      },
    ],
  };

  test("raises none for a field read under earlier versions", () => {
    const stated = { read: 1, later: 1 };
    expect(
      formatVersionBelowNeededIssues("The file", "v", stated, 1, LENIENT),
    ).toEqual([]);
  });

  test("still counts that field toward the version a writer states", () => {
    expect(formatVersionNeeded({ read: 1 }, LENIENT).version).toBe(2);
    expect(formatVersionNeeded({ later: 1 }, LENIENT).version).toBe(3);
  });

  test("refuses another field beside it, naming that field", () => {
    const stated = { read: 1, refused: 1, later: 1 };
    const issues = formatVersionBelowNeededIssues(
      "The file",
      "v",
      stated,
      1,
      LENIENT,
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ path: ["refused"] });
  });
});
