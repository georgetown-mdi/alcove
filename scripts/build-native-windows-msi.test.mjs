import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

import {
  INSTALLER_DEFINITION_PATH,
  WIX_PIN_PATH,
  msiProductVersion,
  readWixPin,
  wixBuildArguments,
} from "./build-native-windows-msi.mjs";

// What the built MSI installs and removes is native_package.yaml's to show.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const readRepoFile = (name) => readFileSync(join(repoRoot, name), "utf8");

const roots = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("the WiX Toolset pin", () => {
  const GOOD_HASH = "a".repeat(64);

  function pinRoot(pin) {
    const root = mkdtempSync(join(tmpdir(), "native-windows-msi-"));
    roots.push(root);
    mkdirSync(join(root, dirname(WIX_PIN_PATH)), { recursive: true });
    writeFileSync(join(root, WIX_PIN_PATH), JSON.stringify(pin));
    return root;
  }

  it("is readable in the repository", () => {
    expect(Object.keys(readWixPin(repoRoot)).sort()).toEqual([
      "cliMsiSha256",
      "version",
    ]);
  });

  it.each([
    ["no version", undefined],
    ["a version with a prefix", "v5.0.2"],
    ["a major version whose terms ask a fee", "6.0.2"],
    ["a later major version", "50.0.2"],
  ])("refuses %s", (_name, version) => {
    const root = pinRoot({ version, cliMsiSha256: GOOD_HASH });
    expect(() => readWixPin(root)).toThrow(
      `${WIX_PIN_PATH} has no version of the form 5.MINOR.PATCH.`,
    );
  });

  it.each([
    ["no hash", undefined],
    ["a short hash", "a".repeat(63)],
    ["an uppercase hash", "A".repeat(64)],
  ])("refuses %s", (_name, cliMsiSha256) => {
    const root = pinRoot({ version: "5.0.2", cliMsiSha256 });
    expect(() => readWixPin(root)).toThrow(
      `${WIX_PIN_PATH} has no cliMsiSha256 of 64 lowercase hex characters.`,
    );
  });
});

describe("the MSI's version", () => {
  it.each([
    ["1.2.3", "1.2.3"],
    ["0.9.0-beta.2", "0.9.0"],
    ["1.2.3+build.4", "1.2.3"],
  ])("takes the three numbers of %s", (version, expected) => {
    expect(msiProductVersion(version)).toBe(expected);
  });

  it("is refused for a version of another form", () => {
    expect(() => msiProductVersion("1.2")).toThrow(
      "the version 1.2 in apps/cli/package.json is not of the form MAJOR.MINOR.PATCH",
    );
  });

  it("is refused naming the option it was given in", () => {
    expect(() => msiProductVersion("1.2", "--version")).toThrow(
      "the version 1.2 in --version is not of the form MAJOR.MINOR.PATCH",
    );
  });

  it("is read from the CLI's own version, and printed for the launcher's build", () => {
    const { version } = JSON.parse(readRepoFile("apps/cli/package.json"));
    expect(version.startsWith(msiProductVersion(version))).toBe(true);
    const printed = spawnSync(
      process.execPath,
      [
        join(repoRoot, "scripts/build-native-windows-msi.mjs"),
        "--print-version",
      ],
      { encoding: "utf8" },
    );
    expect(printed).toMatchObject({
      status: 0,
      stdout: `${msiProductVersion(version)}\n`,
    });
  });
});

const versionResourceValues = (name) =>
  Object.fromEntries(
    [...readRepoFile(name).matchAll(/VALUE "(\w+)", "([^"]*)"/g)].map(
      ([, key, value]) => [key, value],
    ),
  );

describe("the launcher's version resource", () => {
  it("names NOTICE's copyright and the installer's manufacturer", () => {
    const values = versionResourceValues("native/windows/launcher/alcove.rc");
    const manufacturer = /Manufacturer="([^"]*)"/.exec(
      readRepoFile(INSTALLER_DEFINITION_PATH),
    )?.[1];
    expect(values.LegalCopyright).toBe(
      readRepoFile("NOTICE").split(/\r?\n/)[0],
    );
    expect(values.CompanyName).toBe(manufacturer);
  });
});

describe("the engine addon's version resource", () => {
  it("names NOTICE's copyright and the library the engine is based on", () => {
    const values = versionResourceValues(
      "engine/private_set_intersection/napi/psi_native.rc",
    );
    expect(values.LegalCopyright).toBe(
      readRepoFile("NOTICE").split(/\r?\n/)[0],
    );
    expect(values.FileDescription).toContain("based on OpenMined PSI");
  });
});

describe("the wix arguments", () => {
  it("define each variable the installer definition uses, and no other", () => {
    const used = readRepoFile(INSTALLER_DEFINITION_PATH).matchAll(
      /\$\((\w+)\)/g,
    );
    const args = wixBuildArguments({
      definition: "alcove.wxs",
      tree: "tree",
      productVersion: "1.2.3",
      compressionLevel: "high",
      output: "out.msi",
    });
    const defined = args
      .filter((_arg, index) => args[index - 1] === "-d")
      .map((definition) => definition.split("=")[0]);
    expect(defined.sort()).toEqual(
      [...new Set([...used].map(([, name]) => name))].sort(),
    );
  });
});
