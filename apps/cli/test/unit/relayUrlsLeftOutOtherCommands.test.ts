import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";
import YAML from "yaml";

import {
  COMMAND_LINE_EXPORT_RELAY_CASES,
  withCapturedLogs,
} from "@alcove/core/testing";

import { getDefaultLinkageTerms } from "@alcove/core";

import { readExistingAcceptConfig } from "../../src/commands/accept";
import {
  loadConfigWebRTCConnection,
  persistAcceptedPartnerFingerprint,
  persistExpectedPartnerDeduplicate,
  persistInvitationRelay,
  persistProvisionedServerAddress,
  persistStatedPayloadSend,
  persistTermsUpdate,
} from "../../src/config";
import {
  readPartnershipConfig,
  readPartnershipTermsSource,
} from "../../src/termsUpdateFiles";

// A saved configuration whose comma-joined relay entries name urls that are
// not valid, and more than a relay locator holds: the commands that read it
// offline leave those out and warn, and the commands that write it back keep
// each relay entry as the operator wrote it.

const STUN_ENTRY = "stun:a.example.org:3478,ftp:SECRETHOST,b.example.org";
const NINE = Array.from({ length: 9 }, (_, i) => `h${i}.example.org`).join(",");
const INVITATION_STUN_ENTRY = `stun:${NINE}`;

const SETTING_WARNINGS = [
  expect.stringContaining(
    "connection.stun: the 2nd stun url in the 1st entry must begin with " +
      "stun: or stuns:",
  ),
  expect.stringContaining(
    "connection.invitation_relay.stun: the 9th stun url, in the 1st entry, " +
      "is more than the 8 a relay locator holds",
  ),
];

let dir: string;
let configFile: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-relay-other-"));
  configFile = path.join(dir, "alcove.yaml");
  const document = YAML.parse(
    COMMAND_LINE_EXPORT_RELAY_CASES.ownRelay.document,
  ) as { connection: Record<string, unknown> };
  document.connection["stun"] = [STUN_ENTRY];
  document.connection["invitation_relay"] = { stun: [INVITATION_STUN_ENTRY] };
  fs.writeFileSync(configFile, YAML.stringify(document));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function connectionOnDisk(): Record<string, unknown> {
  return (
    YAML.parse(fs.readFileSync(configFile, "utf8")) as {
      connection: Record<string, unknown>;
    }
  ).connection;
}

function warnings(logs: ReadonlyArray<{ message: string }>): string[] {
  return logs.map((entry) => entry.message);
}

test("an offline alcove invite reads the saved connection, leaving out and warning", () => {
  const [connection, logs] = withCapturedLogs(() =>
    loadConfigWebRTCConnection(configFile),
  );
  expect(connection).toMatchObject({
    stun: ["stun:a.example.org:3478", "stun:b.example.org"],
    invitationRelay: {
      stun: Array.from({ length: 8 }, (_, i) => `stun:h${i}.example.org`),
    },
  });
  expect(warnings(logs)).toEqual([
    expect.stringContaining("connection.stun:"),
    expect.stringContaining("connection.invitation_relay.stun:"),
  ]);
  expect(warnings(logs).join("\n")).not.toMatch(/SECRET/);
});

test("alcove accept reads the kept configuration, leaving out and warning", () => {
  const [spec, logs] = withCapturedLogs(() =>
    readExistingAcceptConfig(configFile, {
      against: "the invitation",
      retryWith: "the same invitation",
    }),
  );
  expect(spec?.connection).toMatchObject({
    stun: ["stun:a.example.org:3478", "stun:b.example.org"],
  });
  expect(warnings(logs)).toEqual(SETTING_WARNINGS);
});

test("alcove terms update reads the terms source, warning of what a load leaves out", () => {
  const [, logs] = withCapturedLogs(() =>
    readPartnershipTermsSource(configFile),
  );
  expect(warnings(logs)).toEqual(SETTING_WARNINGS);
});

test("alcove terms apply reads the partnership's configuration, leaving out and warning", () => {
  const [spec, logs] = withCapturedLogs(() =>
    readPartnershipConfig(configFile),
  );
  expect(spec.connection).toMatchObject({
    stun: ["stun:a.example.org:3478", "stun:b.example.org"],
  });
  expect(warnings(logs)).toEqual(SETTING_WARNINGS);
});

test("a configuration with no valid url left in an entry is refused by each read", () => {
  const document = YAML.parse(fs.readFileSync(configFile, "utf8")) as {
    connection: Record<string, unknown>;
  };
  document.connection["stun"] = ["ftp:a,ftp:b"];
  fs.writeFileSync(configFile, YAML.stringify(document));
  expect(() => loadConfigWebRTCConnection(configFile)).toThrow(
    /the 1st stun url in the 1st entry must begin/,
  );
  expect(() =>
    readExistingAcceptConfig(configFile, {
      against: "the invitation",
      retryWith: "the same invitation",
    }),
  ).toThrow(/the 1st stun url in the 1st entry must begin/);
  expect(() => readPartnershipConfig(configFile)).toThrow(
    /the 1st stun url in the 1st entry must begin/,
  );
});

// Each write below is one a command makes to the file it read; none may write
// the split form of, or drop a part from, the connection's own entries.
const WRITES: ReadonlyArray<[string, () => void]> = [
  [
    "alcove invite writing the payload it states",
    () => persistStatedPayloadSend(configFile, [{ name: "id" }]),
  ],
  [
    "alcove invite writing a created server's address",
    () =>
      persistProvisionedServerAddress(configFile, {
        host: "created.example.org",
      }),
  ],
  [
    "alcove accept recording the deduplicate commitment",
    () => persistExpectedPartnerDeduplicate(configFile, true),
  ],
  [
    "alcove accept recording the inviter's signing fingerprint",
    () => {
      persistAcceptedPartnerFingerprint(
        configFile,
        "WiJHb37O9YMHrcF0R6g0UXgzAjW60jWYVSTgqA326yg",
      );
    },
  ],
  [
    "alcove accept refreshing the invitation's relay",
    () => {
      persistInvitationRelay(configFile, { stun: ["stun:new.example.org"] });
    },
  ],
  [
    "alcove terms update and apply writing the terms",
    () =>
      persistTermsUpdate(configFile, {
        linkageTerms: getDefaultLinkageTerms("Agency A"),
        expectedPartnerDeduplicate: "unchanged",
      }),
  ],
];

test.each(WRITES)(
  "%s keeps each relay entry as the operator wrote it",
  (_command, write) => {
    const ownEntries = {
      stun: connectionOnDisk()["stun"],
      turn: connectionOnDisk()["turn"],
    };
    expect(ownEntries.stun).toEqual([STUN_ENTRY]);
    write();
    const after = connectionOnDisk();
    expect({ stun: after["stun"], turn: after["turn"] }).toEqual(ownEntries);
    expect(fs.readFileSync(configFile, "utf8")).toContain(STUN_ENTRY);
  },
);

test("alcove accept keeps the invitation_relay entry as written where it writes nothing there", () => {
  persistExpectedPartnerDeduplicate(configFile, true);
  expect(connectionOnDisk()["invitation_relay"]).toEqual({
    stun: [INVITATION_STUN_ENTRY],
  });
});
