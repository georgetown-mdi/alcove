import { describe, expect, test } from "vitest";

import {
  MAX_FOLDER_NAME_LENGTH,
  isBareFolderName,
  lastPathSegment,
} from "../../src/config/folderName.ts";

describe("isBareFolderName", () => {
  test.each(["agency-exchange", ".ssh", "a b", "x".repeat(255), "é"])(
    "admits %j",
    (name) => {
      expect(isBareFolderName(name)).toBe(true);
    },
  );

  test.each([
    ["empty", ""],
    ["dot", "."],
    ["dot-dot", ".."],
    ["a forward slash", "a/b"],
    ["a backslash", "a\\b"],
    ["NUL", "a\u0000b"],
    ["a line feed", "a\nb"],
    ["the unit separator", "a\u001fb"],
    ["DEL", "a\u007fb"],
    ["one code unit too many", "x".repeat(256)],
  ])("refuses %s", (_label, name) => {
    expect(isBareFolderName(name)).toBe(false);
  });

  test("counts UTF-16 code units, so an astral character costs two", () => {
    const astral = "\u{1f600}";
    expect(MAX_FOLDER_NAME_LENGTH).toBe(255);
    expect(isBareFolderName(astral.repeat(127))).toBe(true);
    expect(isBareFolderName(astral.repeat(128))).toBe(false);
  });
});

describe("lastPathSegment", () => {
  test.each([
    ["/mnt/shares/agency-exchange", "agency-exchange"],
    ["/mnt/shares/agency-exchange/", "agency-exchange"],
    ["C:\\shares\\agency", "agency"],
    ["relative//two", "two"],
    ["/", ""],
    ["", ""],
    ["C:", "C:"],
  ])("reduces %j to %j", (dirPath, segment) => {
    expect(lastPathSegment(dirPath)).toBe(segment);
  });
});
