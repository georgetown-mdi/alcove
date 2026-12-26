import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import YAML from "yaml";
import { generateSigningIdentity } from "@alcove/core/records/signingIdentity";
import { saveSigningIdentity } from "@alcove/party-files/signingIdentityFile";

import { configurationProblems } from "../../../src/commands/check";
import { saveKeyFile } from "../../../src/keyFile";

// A relative path into a mount that is slow to answer: resolving it stats it
// synchronously, so the call holds the process for longer than a check's time
// limit before any check has run.
const RESOLVE_BLOCKS_MS = 600;
const TIME_LIMIT_MS = 250;

vi.mock("@alcove/party-files/configFilePaths", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@alcove/party-files/configFilePaths")
    >();
  return {
    ...actual,
    resolveConfigFilePath: (
      ...args: Parameters<typeof actual.resolveConfigFilePath>
    ) => {
      const until = Date.now() + RESOLVE_BLOCKS_MS;
      while (Date.now() < until) {
        // Busy-wait: a synchronous stat that does not return.
      }
      return actual.resolveConfigFilePath(...args);
    },
  };
});

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-check-resolve-"));
  saveKeyFile(path.join(dir, ".alcove.key"), {
    sharedSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM",
  });
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

test("reports a healthy shared folder as fine though resolving a file's path outlasts the time limit", async () => {
  const shared = path.join(dir, "shared");
  fs.mkdirSync(shared);
  saveSigningIdentity(
    path.join(dir, "identity.json"),
    await generateSigningIdentity("Test Party", { format: "v2" }),
  );
  const configFile = path.join(dir, "alcove.yaml");
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection: {
        channel: "filedrop",
        path: shared,
        options: { server_connect_timeout_ms: TIME_LIMIT_MS },
      },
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
  expect(await configurationProblems(configFile)).toEqual({
    problems: [],
    abandoned: false,
    signing: { mode: "certificate", identityFile: "./identity.json" },
    unusedCommonIds: [],
    warnings: [],
    signedReceipts: expect.objectContaining({ state: "on" }),
  });
});
