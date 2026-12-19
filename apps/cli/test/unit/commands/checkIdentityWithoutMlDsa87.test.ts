import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import YAML from "yaml";
import { generateSigningIdentity, isDualCertificate } from "@alcove/core";

import { configurationProblems } from "../../../src/commands/check";
import { saveSigningIdentity } from "../../../src/signingIdentityFile";

// The signing identity's load is put on a runtime that verifies ML-DSA-87 and
// cannot sign with it, as signingIdentityFileMlDsa.test.ts puts it.
vi.mock("@alcove/core", async (importActual) => {
  const actual = await importActual<typeof import("@alcove/core")>();
  return {
    ...actual,
    parseSigningIdentity: (raw: unknown) =>
      actual.parseSigningIdentity(raw, {
        mlDsa87: { verifies: async () => true, signs: async () => false },
      }),
  };
});

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-check-mldsa-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a dual identity this runtime cannot sign with is reported, with the command that replaces it", async () => {
  const configFile = path.join(dir, "alcove.yaml");
  const identityFile = path.join(dir, "identity.json");
  const identity = await generateSigningIdentity("Test Party", {
    format: "v2",
  });
  expect(isDualCertificate(identity.certificate)).toBe(true);
  saveSigningIdentity(identityFile, identity);
  fs.mkdirSync(path.join(dir, "shared"));
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection: { channel: "filedrop", path: path.join(dir, "shared") },
      signing: { mode: "certificate", identity_file: "./identity.json" },
      linkage_terms: {
        version: "1.0.0",
        identity: "Test Party",
        date: "2025-01-01",
        algorithm: "psi",
        output: { expects_output: true, share_with_partner: false },
        deduplicate: false,
        linkage_fields: [{ name: "ssn", type: "ssn" }],
        linkage_keys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
      },
    }),
  );
  expect((await configurationProblems(configFile)).problems).toEqual([
    {
      setting: "signing.identity_file",
      cause: { kind: "identityKeyUnsupported", path: identityFile },
      remedy: {
        kind: "runCommand",
        command: [
          "alcove",
          "identity",
          "fingerprint",
          "--config-file",
          configFile,
          "--force",
        ],
      },
    },
  ]);
});
