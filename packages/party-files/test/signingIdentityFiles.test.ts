import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { shellWord } from "../src/commandLine.ts";
import {
  ownSigningIdentityFiles,
  signingKeyArgument,
} from "../src/signingIdentityLocation.ts";

// Every read or open of an identity file is recorded and refused, so a named
// pipe there fails the test instead of hanging it.
const opened = vi.hoisted(() => [] as string[]);

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const refusing =
    (real: (...args: never[]) => unknown) =>
    (file: unknown, ...rest: unknown[]) => {
      if (String(file).endsWith("signing-identity.json")) {
        opened.push(String(file));
        throw new Error("an identity file was opened");
      }
      return (real as (...args: unknown[]) => unknown)(file, ...rest);
    };
  const guarded = {
    ...actual,
    readFileSync: refusing(actual.readFileSync),
    openSync: refusing(actual.openSync),
  };
  return { ...guarded, default: guarded };
});

let dir: string;
let configFile: string;
let signingFolder: string;

beforeEach(() => {
  dir = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "alcove-own-identities-")),
  );
  signingFolder = path.join(dir, "signing");
  fs.mkdirSync(signingFolder);
  fs.mkdirSync(path.join(dir, "work"));
  configFile = path.join(dir, "work", "alcove.yaml");
  vi.stubEnv("ALCOVE_SIGNING_DIR", signingFolder);
  opened.length = 0;
});

const startFolder = process.cwd();

afterEach(() => {
  process.chdir(startFolder);
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

function put(...segments: string[]): string {
  const file = path.join(dir, ...segments);
  fs.writeFileSync(file, "PRIVATE");
  return file;
}

test("no file at any place is no identity", () => {
  expect(ownSigningIdentityFiles({ configFile }).present).toEqual([]);
  expect(
    ownSigningIdentityFiles({ configured: "./gone.json", configFile }).present,
  ).toEqual([]);
});

test("the named file is the one in use whether or not it is there", () => {
  const beside = put("work", ".alcove-signing-identity.json");
  expect(
    ownSigningIdentityFiles({ configured: "gone.json", configFile }),
  ).toEqual({ inUse: path.join(dir, "work", "gone.json"), present: [beside] });
});

test("with no file named, the default location is the one in use", () => {
  const inFolder = path.join(signingFolder, "alcove-signing-identity.json");
  expect(ownSigningIdentityFiles({ configFile }).inUse).toBe(inFolder);
  const beside = put("work", ".alcove-signing-identity.json");
  expect(ownSigningIdentityFiles({ configFile }).inUse).toBe(beside);
  put("signing", "alcove-signing-identity.json");
  expect(ownSigningIdentityFiles({ configFile }).inUse).toBe(inFolder);
});

test("the named file, the default one and the one beside the configuration are each found, copies too", () => {
  const named = put("work", "named.json");
  const inFolder = put("signing", "alcove-signing-identity.json");
  const beside = put("work", ".alcove-signing-identity.json");
  expect(
    ownSigningIdentityFiles({ configured: "named.json", configFile }),
  ).toEqual({ inUse: named, present: [named, inFolder, beside] });
});

test("one file at two of the places is found once, with no signing folder mounted too", () => {
  const beside = put("work", ".alcove-signing-identity.json");
  expect(
    ownSigningIdentityFiles({ configured: beside, configFile }).present,
  ).toEqual([beside]);
  vi.stubEnv("ALCOVE_SIGNING_DIR", path.join(dir, "unmounted"));
  expect(ownSigningIdentityFiles({ configFile }).present).toEqual([beside]);
});

test("the content of no identity file is read to find the files", () => {
  const inFolder = put("signing", "alcove-signing-identity.json");
  const beside = put("work", ".alcove-signing-identity.json");
  expect(
    ownSigningIdentityFiles({ configured: beside, configFile }).present,
  ).toEqual([beside, inFolder]);
  expect(ownSigningIdentityFiles({ configFile }).present).toEqual([
    inFolder,
    beside,
  ]);
  expect(opened).toEqual([]);
});

test.skipIf(process.platform === "win32")(
  "a named pipe in the signing folder is listed and not opened",
  () => {
    const pipe = path.join(signingFolder, "alcove-signing-identity.json");
    execFileSync("mkfifo", [pipe]);
    const beside = put("work", ".alcove-signing-identity.json");
    expect(ownSigningIdentityFiles({ configFile }).present).toEqual([
      pipe,
      beside,
    ]);
    expect(opened).toEqual([]);
  },
);

test("the default key needs no flag, unless a configuration in this folder would be read", () => {
  const key = put("signing", "alcove-signing-identity.json");
  process.chdir(dir);
  expect(signingKeyArgument(key, configFile)).toBe("");
  expect(signingKeyArgument(key)).toBe("");
  fs.writeFileSync(path.join(dir, "alcove.yaml"), "");
  expect(signingKeyArgument(key, configFile)).toBe(
    ` --config-file=${shellWord(configFile)}`,
  );
  expect(signingKeyArgument(key)).toBe(` --identity-file=${shellWord(key)}`);
});

test("any other key is selected by its configuration, else by its file", () => {
  put("signing", "alcove-signing-identity.json");
  const key = path.join(dir, "a key.json");
  process.chdir(dir);
  expect(signingKeyArgument(key, configFile)).toBe(
    ` --config-file=${shellWord(configFile)}`,
  );
  expect(signingKeyArgument(key)).toBe(` --identity-file=${shellWord(key)}`);
  expect(signingKeyArgument(key, "./alcove.yaml")).toBe("");
});
