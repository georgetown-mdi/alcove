import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";
import YAML from "yaml";

import { COMMAND_LINE_EXPORT_RELAY_CASES } from "@alcove/core/testing/config/commandLineExportRelayDocuments";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { readExistingAcceptConfig } from "../../src/commands/accept";
import {
  persistAcceptedPartnerFingerprint,
  persistExpectedPartnerDeduplicate,
  persistInvitationRelay,
  persistProvisionedServerAddress,
  persistStatedPayloadSend,
  persistTermsUpdate,
  readInviteConfigSource,
} from "../../src/config";
import { readConfigAsWritten } from "../../src/config/exchangeConfig";
import {
  readPartnershipConfig,
  readPartnershipTermsSource,
} from "../../src/termsUpdateFiles";

// A saved configuration whose comma-joined relay entries name a url that is
// not valid, or more urls than a relay locator holds: each command that reads
// it offline refuses it, naming the setting and the url's position and never
// its text. One whose entries are all valid is read, and the commands that
// write it back keep each relay entry as the operator wrote it.

const STUN_ENTRY = "stun:a.example.org:3478,b.example.org";
const EIGHT = Array.from({ length: 8 }, (_, i) => `h${i}.example.org`).join(
  ",",
);
const INVITATION_STUN_ENTRY = `stun:${EIGHT}`;

const BAD_STUN_ENTRY = "stun:a.example.org:3478,ftp:SECRETHOST,b.example.org";
const NINE_STUN_ENTRY = `stun:${EIGHT},h8.example.org`;

const STUN_REFUSAL =
  /connection\.stun\.0: the 2nd stun url in the 1st entry must begin with stun: or stuns:, for example stun:stun\.example\.org:3478/;
const PAST_LIMIT_REFUSAL =
  /connection\.invitation_relay\.stun\.0: the 9th stun url, in the 1st entry, is more than the 8 the list may hold; remove a url from the list/;

let dir: string;
let configFile: string;

function writeRelays(stun: string, invitationStun: string): void {
  const document = YAML.parse(
    COMMAND_LINE_EXPORT_RELAY_CASES.ownRelay.document,
  ) as { connection: Record<string, unknown> };
  document.connection["stun"] = [stun];
  document.connection["invitation_relay"] = { stun: [invitationStun] };
  fs.writeFileSync(configFile, YAML.stringify(document));
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-relay-other-"));
  configFile = path.join(dir, "alcove.yaml");
  writeRelays(STUN_ENTRY, INVITATION_STUN_ENTRY);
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

function refusalOf(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected a refusal");
}

const readInviteConnection = () =>
  readInviteConfigSource(configFile)?.connection();

const READS: ReadonlyArray<[string, () => unknown]> = [
  ["an offline alcove invite", readInviteConnection],
  [
    "alcove accept comparing the kept configuration",
    () =>
      readExistingAcceptConfig(configFile, {
        against: "the invitation",
        retryWith: "the same invitation",
      }),
  ],
  ["alcove terms update", () => readPartnershipTermsSource(configFile)],
  ["alcove terms apply", () => readPartnershipConfig(configFile)],
  ["alcove check", () => readConfigAsWritten(configFile)],
];

test.each(READS)("%s reads a file whose entries are all valid", (_, read) => {
  expect(read).not.toThrow();
});

test("an offline alcove invite names each url of a comma-joined entry", () => {
  expect(readInviteConnection()).toMatchObject({
    stun: ["stun:a.example.org:3478", "stun:b.example.org"],
    invitationRelay: {
      stun: Array.from({ length: 8 }, (_, i) => `stun:h${i}.example.org`),
    },
  });
});

test.each(READS)(
  "%s refuses a url that is not valid, naming it by position",
  (_, read) => {
    writeRelays(BAD_STUN_ENTRY, INVITATION_STUN_ENTRY);
    const message = refusalOf(read);
    expect(message).toMatch(STUN_REFUSAL);
    expect(message).not.toMatch(/SECRET/);
  },
);

test("alcove terms update reads relay urls only on a webrtc connection", () => {
  writeRelays(BAD_STUN_ENTRY, INVITATION_STUN_ENTRY);
  expect(() => readPartnershipTermsSource(configFile)).toThrow(STUN_REFUSAL);

  const document = YAML.parse(fs.readFileSync(configFile, "utf8")) as {
    connection: Record<string, unknown>;
  };
  document.connection["channel"] = "filedrop";
  document.connection["path"] = "./exchange";
  fs.writeFileSync(configFile, YAML.stringify(document));
  expect(() => readPartnershipTermsSource(configFile)).not.toThrow();
});

test.each(READS)(
  "%s refuses an empty part a trailing comma leaves",
  (_, read) => {
    writeRelays("stun:a.example.org:3478,", INVITATION_STUN_ENTRY);
    expect(refusalOf(read)).toMatch(
      /connection\.stun\.0: the 2nd stun url in the 1st entry is empty; remove the extra comma/,
    );
  },
);

test.each(READS)(
  "%s refuses an invitation relay list past the eighth url",
  (_, read) => {
    writeRelays(STUN_ENTRY, NINE_STUN_ENTRY);
    expect(refusalOf(read)).toMatch(PAST_LIMIT_REFUSAL);
  },
);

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
