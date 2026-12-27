import { afterEach, describe, expect, test } from "vitest";

import {
  isNetworkFolderPath,
  isUnnamedNetworkFolderError,
} from "../../src/networkFolder";
import { setPlatform } from "../stubPlatform";

describe("isNetworkFolderPath", () => {
  test.each([
    ["//host/share", true],
    ["\\\\host\\share", true],
    ["/\\host\\share", true],
    ["\\/host/share", true],
    ["/srv/share", false],
    ["/srv//share", false],
    ["C:\\share", false],
    ["C:/share", false],
  ])("%s -> %s", (folderPath, expected) => {
    expect(isNetworkFolderPath(folderPath)).toBe(expected);
  });
});

describe("isUnnamedNetworkFolderError", () => {
  let restore = (): void => {};
  afterEach(() => restore());

  test.each([
    ["win32", "//host/share", "UNKNOWN", true],
    ["win32", "\\\\host\\share", "UNKNOWN", true],
    ["win32", "//host/share", "ENOENT", false],
    ["win32", "//host/share", "EPERM", false],
    ["win32", "C:/share", "UNKNOWN", false],
    ["linux", "//host/share", "UNKNOWN", false],
  ] as const)(
    "on %s, %s failing with %s -> %s",
    (on, folder, code, expected) => {
      restore = setPlatform(on);
      const err = Object.assign(new Error(code), { code });
      expect(isUnnamedNetworkFolderError(folder, err)).toBe(expected);
    },
  );

  test.each([undefined, null, "UNKNOWN"])(
    "a thrown %s is not one",
    (thrown) => {
      restore = setPlatform("win32");
      expect(isUnnamedNetworkFolderError("//host/share", thrown)).toBe(false);
    },
  );
});
