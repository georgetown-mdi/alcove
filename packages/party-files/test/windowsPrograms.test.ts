import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  windowsFolder,
  windowsProgramOnPath,
  windowsProgramPath,
} from "../src/windowsPrograms.ts";

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-windows-programs-"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

test("each program is at its place in the folder %SystemRoot% names", () => {
  vi.stubEnv("SystemRoot", root);
  expect(windowsFolder()).toBe(root);
  const system = path.join(root, "System32");
  expect(windowsProgramPath("icacls")).toBe(path.join(system, "icacls.exe"));
  expect(windowsProgramPath("whoami")).toBe(path.join(system, "whoami.exe"));
  expect(windowsProgramPath("rundll32")).toBe(
    path.join(system, "rundll32.exe"),
  );
  expect(windowsProgramPath("powershell")).toBe(
    path.join(system, "WindowsPowerShell", "v1.0", "powershell.exe"),
  );
});

test.each([undefined, "", "Windows"])(
  "with %%SystemRoot%% %j, the folder is C:\\Windows",
  (value) => {
    vi.stubEnv("SystemRoot", value);
    expect(windowsFolder()).toBe("C:\\Windows");
  },
);

test("a program on PATH is found in an absolute entry alone", () => {
  const [relative, without, first, second] = ["a", "b", "c", "d"].map((name) =>
    path.join(root, name),
  );
  for (const folder of [relative, without, first, second]) fs.mkdirSync(folder);
  for (const folder of [relative, first, second])
    fs.writeFileSync(path.join(folder, "tool.exe"), "");
  const setPath = (...folders: string[]) =>
    vi.stubEnv(
      "PATH",
      ["", path.relative(process.cwd(), relative), ...folders].join(
        path.delimiter,
      ),
    );
  setPath(without, first, second);
  expect(windowsProgramOnPath("tool")).toBe(path.join(first, "tool.exe"));
  setPath(without);
  expect(windowsProgramOnPath("tool")).toBeUndefined();
});

test("a quoted PATH entry names the folder inside the quotes", () => {
  fs.writeFileSync(path.join(root, "tool.exe"), "");
  vi.stubEnv("PATH", `"${root}"`);
  expect(windowsProgramOnPath("tool")).toBe(path.join(root, "tool.exe"));
});

test("without PATH, no program is found", () => {
  vi.stubEnv("PATH", undefined);
  expect(windowsProgramOnPath("tool")).toBeUndefined();
});
