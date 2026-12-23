import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";
import YAML from "yaml";
import {
  generateSigningIdentity,
  SIGNING_IDENTITY_V2_VERSION,
} from "@alcove/core/records/signingIdentity";

import { configurationProblems } from "../../../src/commands/check";
import { saveKeyFile } from "../../../src/keyFile";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-check-no-name-"));
  saveKeyFile(path.join(dir, ".alcove.key"), {
    sharedSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM",
  });
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

test("an older-format identity under terms that name no identity gets the replacing command without --identity", async () => {
  const configFile = path.join(dir, "alcove.yaml");
  const identityFile = path.join(dir, "identity.json");
  const identity = await generateSigningIdentity("Test Party", {
    format: "v2",
  });
  const family = SIGNING_IDENTITY_V2_VERSION.slice(
    0,
    SIGNING_IDENTITY_V2_VERSION.lastIndexOf("/") + 1,
  );
  fs.writeFileSync(
    identityFile,
    JSON.stringify({ ...identity, version: `${family}v0` }),
    { mode: 0o600 },
  );
  fs.mkdirSync(path.join(dir, "shared"));
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection: { channel: "filedrop", path: path.join(dir, "shared") },
      signing: { mode: "certificate", identity_file: "./identity.json" },
      linkage_terms: {
        version: "1.0.0",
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
      cause: { kind: "identityFormatOlder", path: identityFile },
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
