import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";
import YAML from "yaml";

import {
  COMMAND_LINE_EXPORT_RELAY_CASES,
  withCapturedLogs,
} from "@alcove/core/testing";

import { loadConfig } from "../../src/config/exchangeConfig";
import { persistOwnSettings } from "../../src/config/settingsEdit";
import { saveKeyFile } from "../../src/keyFile";

// A saved configuration whose comma-joined relay entry names a url that is not
// valid: the CLI load and `alcove config set` leave that url out and warn.

const TOKEN = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

const LEFT_OUT =
  "connection.stun: the 2nd stun url in the 1st entry must begin with " +
  "stun: or stuns:, for example stun:stun.example.org:3478. That url is " +
  "left out and the entry's other urls are used; correct it in the file, " +
  "or remove it.";

let dir: string;
let configFile: string;
let keyFile: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-relay-left-out-"));
  configFile = path.join(dir, "alcove.yaml");
  keyFile = path.join(dir, ".alcove.key");
  const document = YAML.parse(
    COMMAND_LINE_EXPORT_RELAY_CASES.ownRelay.document,
  ) as { connection: Record<string, unknown> };
  document.connection["stun"] = [
    "stun:a.example.org:3478,ftp:SECRETHOST,b.example.org",
  ];
  fs.writeFileSync(configFile, YAML.stringify(document));
  saveKeyFile(keyFile, { sharedSecret: TOKEN });
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a run's load leaves the url out, keeps the entry's others, and warns naming it", () => {
  const [{ connection }, logs] = withCapturedLogs(() =>
    loadConfig({ configFile, keyFile }),
  );
  expect(connection).toHaveProperty("stun", [
    "stun:a.example.org:3478",
    "stun:b.example.org",
  ]);
  const warnings = logs.map((entry) => entry.message);
  expect(warnings).toEqual([expect.stringContaining(LEFT_OUT)]);
  expect(warnings.join("\n")).not.toMatch(/SECRET/);
});

test("alcove config set warns the same way and leaves the entry as written", () => {
  const [, logs] = withCapturedLogs(() =>
    persistOwnSettings(configFile, () => [
      {
        keyPath: ["connection", "options", "peer_timeout_ms"],
        label: "--peer-timeout",
        value: 60000,
      },
    ]),
  );
  expect(logs.map((entry) => entry.message)).toEqual([
    expect.stringContaining(LEFT_OUT),
  ]);
  expect(fs.readFileSync(configFile, "utf8")).toContain(
    "stun:a.example.org:3478,ftp:SECRETHOST,b.example.org",
  );
});
