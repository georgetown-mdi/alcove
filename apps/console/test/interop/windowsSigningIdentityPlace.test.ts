import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { cliEntry } from "@alcove/testkit/cliParty";
import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  defaultSigningIdentity,
  runSigningFingerprint,
  signingIdentityPath,
} from "@jobs/signingIdentity";

import { stubPlatform } from "../utils/stubPlatform";

// The console stands on Windows and the CLI child on this machine, with one
// scratch XDG_CONFIG_HOME as the account's folder of both.
vi.mock(
  "@alcove/cli-contract/signing-identity-location",
  async (importOriginal) => {
    const { posixSigningFolder } = await import("../utils/posixSigningFolder");
    return posixSigningFolder(await importOriginal());
  },
);

const { scratchDir, cleanup } = trackScratchDirs();

let configHome: string;
let dataRoot: string;
let childEnv: NodeJS.ProcessEnv;

beforeEach(() => {
  configHome = scratchDir("place-account");
  dataRoot = scratchDir("place-data");
  childEnv = { PATH: process.env.PATH, XDG_CONFIG_HOME: configHome };
  vi.stubEnv("XDG_CONFIG_HOME", configHome);
  vi.stubEnv("ALCOVE_SIGNING_DIR", "");
  stubPlatform("win32");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  cleanup();
});

const run = () =>
  runSigningFingerprint({
    binaryPath: cliEntry,
    dataRoot,
    identityPath: defaultSigningIdentity(dataRoot).path,
    identityLabel: "Agency A",
    childEnv,
  });

/** The fingerprint the CLI prints, run in the working folder with no flag. */
function cliFingerprint(): string {
  return execFileSync(
    process.execPath,
    [cliEntry, "identity", "fingerprint", "--identity=Agency A"],
    { cwd: dataRoot, env: childEnv, encoding: "utf8" },
  ).trim();
}

test.each([
  ["no alcove.yaml", undefined],
  ["an alcove.yaml naming no key", "signing:\n  mode: certificate\n"],
])(
  "the console creates the key the CLI finds, with %s",
  async (_case, source) => {
    if (source !== undefined)
      fs.writeFileSync(path.join(dataRoot, "alcove.yaml"), source);
    const folder = path.join(configHome, "alcove");
    expect(fs.existsSync(folder)).toBe(false);
    const created = await run();
    expect(created).toMatchObject({
      kind: "ok",
      created: true,
      boundIdentity: "Agency A",
    });
    expect(fs.readdirSync(folder)).toEqual(["alcove-signing-identity.json"]);
    expect(fs.existsSync(signingIdentityPath(dataRoot))).toBe(false);
    expect(created).toMatchObject({ fingerprint: cliFingerprint() });
  },
);

test("an alcove.yaml naming another file does not move where the console creates the key", async () => {
  fs.writeFileSync(
    path.join(dataRoot, "alcove.yaml"),
    "signing:\n  mode: certificate\n  identity_file: other.json\n",
  );
  expect(await run()).toMatchObject({ kind: "ok", created: true });
  expect(fs.readdirSync(path.join(configHome, "alcove"))).toEqual([
    "alcove-signing-identity.json",
  ]);
  expect(fs.readdirSync(dataRoot)).toEqual(["alcove.yaml"]);
});

test("the console uses a key left in the working folder where it is, as the CLI does", async () => {
  const left = signingIdentityPath(dataRoot);
  execFileSync(
    process.execPath,
    [
      cliEntry,
      "identity",
      "fingerprint",
      "--identity=Agency A",
      `--identity-file=${left}`,
    ],
    { cwd: dataRoot, env: childEnv },
  );
  fs.writeFileSync(
    path.join(dataRoot, "alcove.yaml"),
    "signing:\n  mode: certificate\n",
  );
  const before = fs.readFileSync(left);
  expect(await run()).toMatchObject({
    kind: "ok",
    created: false,
    fingerprint: cliFingerprint(),
  });
  expect(fs.readFileSync(left).equals(before)).toBe(true);
  expect(fs.existsSync(path.join(configHome, "alcove"))).toBe(false);
});
