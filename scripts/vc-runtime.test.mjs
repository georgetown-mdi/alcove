// Unit tests of the check native_package.yaml runs on the Windows tree and on
// the installed MSI: native/windows/vc-runtime/loaded-modules.mjs. Which
// modules Windows loads is the workflow's to show.

import { describe, expect, it } from "vitest";

import {
  isVcRuntimeFile,
  vcRuntimeProblems,
} from "../native/windows/vc-runtime/loaded-modules.mjs";

const INSTALL = "C:\\Program Files\\Alcove";
const FOLDER = `${INSTALL}\\app\\node_modules\\@openmined\\psi.js\\prebuilds\\win32-x64`;
const ADDON = `${FOLDER}\\node.napi.node`;
const SYSTEM = "C:\\Windows\\System32";
const WINDOWS_OWN = [
  `${INSTALL}\\node\\node.exe`,
  `${SYSTEM}\\ntdll.dll`,
  `${SYSTEM}\\ucrtbase.dll`,
  `${SYSTEM}\\msvcrt.dll`,
];
const FILES = ["msvcp140.dll", "vcruntime140.dll"];

const problems = (...modules) =>
  vcRuntimeProblems([...WINDOWS_OWN, ...modules], INSTALL, FILES);

describe("the check of the loaded Visual C++ runtime", () => {
  it("passes when each file came from the addon's folder, in any case", () => {
    expect(
      problems(
        ADDON,
        `${FOLDER}\\MSVCP140.dll`,
        `${FOLDER.toLowerCase()}\\vcruntime140.dll`,
      ),
    ).toEqual([]);
  });

  it("names a file that came from System32", () => {
    expect(
      problems(ADDON, `${FOLDER}\\msvcp140.dll`, `${SYSTEM}\\VCRUNTIME140.dll`),
    ).toEqual([
      `${SYSTEM}\\VCRUNTIME140.dll is loaded, which is not in ${FOLDER}.`,
    ]);
  });

  it("names a runtime file from elsewhere that the tree does not ship", () => {
    expect(
      problems(
        ADDON,
        `${FOLDER}\\msvcp140.dll`,
        `${FOLDER}\\vcruntime140.dll`,
        `${SYSTEM}\\msvcp140_atomic_wait.dll`,
      ),
    ).toEqual([
      `${SYSTEM}\\msvcp140_atomic_wait.dll is loaded, which is not in ${FOLDER}.`,
    ]);
  });

  it("names a file that is not loaded", () => {
    expect(problems(ADDON, `${FOLDER}\\msvcp140.dll`)).toEqual([
      "vcruntime140.dll is not loaded.",
    ]);
  });

  it("fails when the addon is not loaded, or is not the install's", () => {
    expect(problems()).toEqual(["node.napi.node is not loaded."]);
    for (const other of [
      "D:\\other\\node.napi.node",
      "C:\\Program Files\\Alcove 2\\node.napi.node",
    ]) {
      expect(problems(other)).toEqual([
        `${other} is loaded, which is not in ${INSTALL}.`,
      ]);
    }
  });
});

describe("the Visual C++ runtime's file names", () => {
  it.each([
    "vcruntime140_1.dll",
    "MSVCP140.dll",
    "msvcp140_codecvt_ids.dll",
    "concrt140.dll",
    "vccorlib140.dll",
  ])("include %s", (name) => {
    expect(isVcRuntimeFile(`${SYSTEM}\\${name}`)).toBe(true);
  });

  it.each(["msvcrt.dll", "msvcp_win.dll", "ucrtbase.dll", "kernel32.dll"])(
    "leave out %s, which is part of Windows",
    (name) => {
      expect(isVcRuntimeFile(`${SYSTEM}\\${name}`)).toBe(false);
    },
  );
});
