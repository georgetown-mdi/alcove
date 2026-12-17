import path from "node:path";
import { describe, expect, test } from "vitest";

import {
  isWindowsDrivePath,
  isWindowsDriveRelativePath,
  isWindowsRootRelativePath,
  unusablePathForm,
} from "../../../src/util/windowsPathForms";

const SAMPLES = [
  "C:\\data\\in.csv",
  "C:/data/in.csv",
  "c:\\x",
  "C:in.csv",
  "C:",
  "z:",
  "\\data\\in.csv",
  "/data/in.csv",
  "\\\\server\\share\\in.csv",
  "//server/share/in.csv",
  "\\\\?\\C:\\in.csv",
  "data/C:in.csv",
  "./C:in.csv",
  "back\\slash",
  "a\\:b",
  "1:x",
  "in.csv",
  "~/in.csv",
  "",
];

describe("the leading Windows forms agree with path.win32", () => {
  test.each(SAMPLES)("%j", (sample) => {
    const { root } = path.win32.parse(sample);
    expect(isWindowsDrivePath(sample)).toBe(/^[a-z]:[\\/]$/i.test(root));
    expect(isWindowsDriveRelativePath(sample)).toBe(/^[a-z]:$/i.test(root));
    expect(isWindowsDriveRelativePath(sample)).toBe(
      root !== "" && !path.win32.isAbsolute(sample),
    );
    expect(isWindowsRootRelativePath(sample)).toBe(
      root === "\\" || root === "/",
    );
  });
});

describe("unusablePathForm", () => {
  test.each([
    ["C:\\data\\in.csv", "drive"],
    ["C:/data/in.csv", "drive"],
    ["C:in.csv", "driveRelative"],
    ["a:b/c", "driveRelative"],
    ["C:", "driveRelative"],
  ] as const)("refuses %j off Windows", (written, form) => {
    expect(path.posix.isAbsolute(written)).toBe(false);
    expect(unusablePathForm(written, "linux")).toBe(form);
    expect(unusablePathForm(written, "darwin")).toBe(form);
  });

  test.each([
    "/data/in.csv",
    "data/C:in.csv",
    "./C:in.csv",
    "1:x",
    "back\\slash",
    "a\\:b",
    "\\data\\in.csv",
    "\\\\server\\share\\in.csv",
    "in.csv",
    "~/in.csv",
  ])("keeps %j off Windows", (written) => {
    expect(unusablePathForm(written, "linux")).toBeUndefined();
  });

  test.each([
    ["C:in.csv", "driveRelative"],
    ["C:", "driveRelative"],
    ["\\data\\in.csv", "rootRelative"],
    ["/data/in.csv", "rootRelative"],
  ] as const)("refuses %j on Windows", (written, form) => {
    expect(unusablePathForm(written, "win32")).toBe(form);
  });

  test.each([
    "C:\\data\\in.csv",
    "C:/data/in.csv",
    "\\\\server\\share\\in.csv",
    "//server/share/in.csv",
    "\\\\?\\C:\\in.csv",
    "data\\in.csv",
    ".\\C-in.csv",
    "~\\in.csv",
  ])("keeps %j on Windows", (written) => {
    expect(unusablePathForm(written, "win32")).toBeUndefined();
  });
});
