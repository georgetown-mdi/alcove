import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ownSigningIdentityFiles } from "../src/signingIdentityLocation.ts";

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
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

function put(...segments: string[]): string {
  const file = path.join(dir, ...segments);
  fs.writeFileSync(file, "PRIVATE");
  return file;
}

test("no file at any place is no identity", () => {
  expect(ownSigningIdentityFiles({ configFile })).toEqual([]);
  expect(
    ownSigningIdentityFiles({ configured: "./gone.json", configFile }),
  ).toEqual([]);
});

test("the named file, the default one and the one beside the configuration are each found, copies too", () => {
  const named = put("work", "named.json");
  const inFolder = put("signing", "alcove-signing-identity.json");
  const beside = put("work", ".alcove-signing-identity.json");
  expect(
    ownSigningIdentityFiles({ configured: "named.json", configFile }),
  ).toEqual([named, inFolder, beside]);
});

test("one file at two of the places is found once, with no signing folder mounted too", () => {
  const beside = put("work", ".alcove-signing-identity.json");
  expect(ownSigningIdentityFiles({ configured: beside, configFile })).toEqual([
    beside,
  ]);
  vi.stubEnv("ALCOVE_SIGNING_DIR", path.join(dir, "unmounted"));
  expect(ownSigningIdentityFiles({ configFile })).toEqual([beside]);
});
