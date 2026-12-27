import fs from "node:fs";

import { afterEach, expect, test, vi } from "vitest";

import {
  windowsFolder,
  windowsProgramOnPath,
  windowsProgramPath,
} from "../src/windowsPrograms.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

test("each program is at its place in the folder %SystemRoot% names", () => {
  vi.stubEnv("SystemRoot", "D:\\Win");
  expect(windowsFolder()).toBe("D:\\Win");
  expect(windowsProgramPath("icacls")).toBe("D:\\Win\\System32\\icacls.exe");
  expect(windowsProgramPath("whoami")).toBe("D:\\Win\\System32\\whoami.exe");
  expect(windowsProgramPath("rundll32")).toBe(
    "D:\\Win\\System32\\rundll32.exe",
  );
  expect(windowsProgramPath("powershell")).toBe(
    "D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
  );
});

const DEVICE_PATHS = [
  "\\\\?\\Windows",
  "\\\\.\\Windows",
  "\\\\?\\C:Windows",
  "\\\\?\\GLOBALROOT\\x",
  "\\\\?\\C:\\..\\D:\\tools",
  "\\\\?\\C:\\tools",
];

test.each([
  undefined,
  "",
  "Windows",
  "\\Windows",
  "/Windows",
  "D:Windows",
  ...DEVICE_PATHS,
])("with %%SystemRoot%% %j, the folder is C:\\Windows", (value) => {
  vi.stubEnv("SystemRoot", value);
  expect(windowsFolder()).toBe("C:\\Windows");
});

/** Have a file at each of `programs` alone, or at every path. */
function programsAt(...programs: string[]): void {
  vi.spyOn(fs, "existsSync").mockImplementation(
    (file) => programs.length === 0 || programs.includes(String(file)),
  );
}

test("the first folder on PATH that has the program is taken", () => {
  programsAt("D:\\b\\tool.exe", "D:\\c\\tool.exe");
  vi.stubEnv("PATH", "D:\\a;D:\\b;D:\\c");
  expect(windowsProgramOnPath("tool")).toBe("D:\\b\\tool.exe");
  vi.stubEnv("PATH", "D:\\a");
  expect(windowsProgramOnPath("tool")).toBeUndefined();
});

test.each([
  "",
  ".",
  "tools",
  "\\tools",
  "/tools",
  '"\\tools"',
  "C:tools",
  "\\\\server",
  ...DEVICE_PATHS,
])("the PATH entry %j is skipped", (entry) => {
  programsAt();
  vi.stubEnv("PATH", entry);
  expect(windowsProgramOnPath("tool")).toBeUndefined();
  vi.stubEnv("PATH", `${entry};D:\\next`);
  expect(windowsProgramOnPath("tool")).toBe("D:\\next\\tool.exe");
});

test.each([
  ["C:\\tools", "C:\\tools\\tool.exe"],
  ["C:/tools", "C:\\tools\\tool.exe"],
  ['"C:\\tools"', "C:\\tools\\tool.exe"],
  ["\\\\server\\share\\tools", "\\\\server\\share\\tools\\tool.exe"],
  ["C:\\..\\..\\tools", "C:\\tools\\tool.exe"],
  ["\\\\server\\share\\..\\..\\tools", "\\\\server\\share\\tools\\tool.exe"],
])("the PATH entry %j is searched", (entry, program) => {
  programsAt(program);
  vi.stubEnv("PATH", entry);
  expect(windowsProgramOnPath("tool")).toBe(program);
});

test("without PATH, no program is found", () => {
  vi.stubEnv("PATH", undefined);
  expect(windowsProgramOnPath("tool")).toBeUndefined();
});
