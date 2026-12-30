import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";
import YAML from "yaml";

import { COMMAND_LINE_EXPORT_RELAY_CASES } from "@alcove/exchange-file/testing/commandLineExportRelayDocuments";
import { persistOwnSettings } from "@alcove/party-files/settingsEdit";

import { loadConfig } from "../../src/config/exchangeConfig";
import { saveKeyFile } from "../../src/keyFile";

// A saved configuration whose comma-joined relay entry names a url that is not
// valid: the CLI load and `alcove config set` refuse it, naming the setting
// and the url's position, never its text.

const TOKEN = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

const ENTRY = "stun:a.example.org:3478,ftp:SECRETHOST,b.example.org";

const REFUSAL =
  /connection\.stun\.0: the 2nd stun url in the 1st entry must begin with stun: or stuns:, for example stun:stun\.example\.org:3478/;

let dir: string;
let configFile: string;
let keyFile: string;

function writeStun(entry: string): void {
  const document = YAML.parse(
    COMMAND_LINE_EXPORT_RELAY_CASES.ownRelay.document,
  ) as { connection: Record<string, unknown> };
  document.connection["stun"] = [entry];
  fs.writeFileSync(configFile, YAML.stringify(document));
}

function refusalOf(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected a refusal");
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-relay-refusal-"));
  configFile = path.join(dir, "alcove.yaml");
  keyFile = path.join(dir, ".alcove.key");
  writeStun(ENTRY);
  saveKeyFile(keyFile, { sharedSecret: TOKEN });
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a run's load refuses the file, naming the setting and the url's position", () => {
  const message = refusalOf(() => loadConfig({ configFile, keyFile }));
  expect(message).toMatch(REFUSAL);
  expect(message).not.toMatch(/SECRET/);
});

test("a run's load refuses an empty part a trailing comma leaves", () => {
  writeStun("stun:a.example.org:3478,");
  expect(refusalOf(() => loadConfig({ configFile, keyFile }))).toMatch(
    /connection\.stun\.0: the 2nd stun url in the 1st entry is empty; remove the extra comma/,
  );
});

test("alcove config set refuses the file the same way and leaves it as written", () => {
  const before = fs.readFileSync(configFile, "utf8");
  const message = refusalOf(() =>
    persistOwnSettings(configFile, () => [
      {
        keyPath: ["connection", "options", "peer_timeout_ms"],
        label: "--peer-timeout",
        value: 60000,
      },
    ]),
  );
  expect(message).toMatch(REFUSAL);
  expect(message).not.toMatch(/SECRET/);
  expect(fs.readFileSync(configFile, "utf8")).toBe(before);
});
