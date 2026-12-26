import { describe, expect, test } from "vitest";

import {
  SFTP_PRIVATE_KEY_PLACEHOLDER,
  composeManagedCronExport,
} from "@psi/managed/managedCronExport";
import {
  encodeManagedExchangeArtifact,
  importManagedExchangeArtifact,
  serializeManagedExchangeArtifact,
} from "@psi/managed/managedExchangeArtifact";
import {
  parseManagedExchangeRecord,
  runnableManagedExchangeOrRefuse,
} from "@psi/managed/managedExchangeRecord";
import { runHoldMessage, runHoldTitle } from "@recurring/managedRunHoldModel";
import { applyManagedExchangeLocalEdits } from "@psi/managed/managedRecordLocalEdits";
import { managedRunHold } from "@psi/managed/managedRunHold";
import { readManagedCommandLinePairImport } from "@psi/managed/managedCommandLineImport";
import { savedExchangeRow } from "@recurring/savedExchangesModel";

import { HELD_RECORD_CASES, heldRecordFields } from "../../utils/heldRecords";
import { SFTP_RECORD_FIELDS } from "../../utils/sftpNoShow";
import { managedRecordFixture as record } from "../../utils/managedRecordFixture";

import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

// What holds a saved exchange's runs, what its page and its row say about it,
// that a backup of a held exchange restores held, and that the correction the
// page names lifts the hold.

const NOW = Date.parse("2026-07-14T12:00:00.000Z");

/** The text of `stored`'s backup file. */
function backupText(stored: ManagedExchangeRecord): string {
  return serializeManagedExchangeArtifact(
    encodeManagedExchangeArtifact(runnableManagedExchangeOrRefuse(stored)),
  );
}

/** `stored` exported for the command line, its alcove.yaml corrected by
 * replacing `from` with `to`, and both files imported. */
function correctedInTheFile(
  stored: ManagedExchangeRecord,
  from: string,
  to: string,
): ManagedExchangeRecord {
  const files = composeManagedCronExport(
    runnableManagedExchangeOrRefuse(stored),
  );
  expect(files.config.text).toContain(from);
  const placeholder = files.config.text.includes(SFTP_PRIVATE_KEY_PLACEHOLDER);
  const hold = managedRunHold(stored);
  expect(hold !== undefined && runHoldMessage(hold)).toEqual(
    placeholder
      ? expect.stringContaining(SFTP_PRIVATE_KEY_PLACEHOLDER)
      : expect.not.stringContaining(SFTP_PRIVATE_KEY_PLACEHOLDER),
  );
  return readManagedCommandLinePairImport(
    files.config.text
      .replace(from, to)
      .replace(SFTP_PRIVATE_KEY_PLACEHOLDER, '"@/keys/id_alcove"'),
    files.key.text,
    undefined,
    { relayUrl: "wss://relay.example.org/sftp", side: "inviter" },
  ).record;
}

describe.each(HELD_RECORD_CASES)("$kind", ({ fields, names, remedy }) => {
  test("opens and holds the runs, and the page names the setting and the fix", () => {
    const hold = managedRunHold(parseManagedExchangeRecord(record(fields)));

    if (hold === undefined) throw new Error("nothing held the runs");
    expect(runHoldTitle(hold)).toMatch(/^Runs are held until /);
    const message = runHoldMessage(hold);
    expect(message).toContain(names.page);
    expect(message).toContain(remedy);
    expect(message).toContain(
      "This exchange does not run, on its schedule or from this page, until",
    );
    expect(message).not.toMatch(/\.\.|undefined/);
  });

  test("the row names the setting and where to fix it", () => {
    const line = savedExchangeRow(record(fields), undefined, NOW).runHoldLine;

    expect(line).toContain(`${names.row} cannot be used.`);
    expect(line).toMatch(
      /Correct it under Connection settings on the exchange's page\.$|Set up this exchange again\.$|Ask your partner for a new invitation, and accept it\.$|Open the exchange to see how to correct it\.$/,
    );
  });
});

describe("a backup of a held exchange", () => {
  test.each(HELD_RECORD_CASES.filter((each) => !each.notInBackups))(
    "restores with the same hold over $kind",
    ({ fields }) => {
      const stored = parseManagedExchangeRecord(record(fields));

      const restored = importManagedExchangeArtifact(backupText(stored)).record;

      expect(managedRunHold(restored)).toEqual(managedRunHold(stored));
      expect(restored.sharedSecret).toBe(stored.sharedSecret);
    },
  );
});

describe("a corrected setting", () => {
  test.each([
    [
      "a url in the exchange's own relay",
      "a url in its own relay",
      { ownRelay: { turn: ["turns:relay.example.org:443"], stun: [] } },
    ],
    [
      "a port in the exchange's own relay",
      "a port in its own relay",
      { ownRelay: { turn: [], stun: ["stun:stun.example.org:3478"] } },
    ],
    [
      "the coordination server",
      "the coordination server of the inviting party",
      { signalingServer: { host: "signaling.example.org", path: "/api/" } },
    ],
  ])("%s, saved under Connection settings, lifts the hold", (_, kind, edit) => {
    const held = record(heldRecordFields(kind));
    expect(managedRunHold(held)).toBeDefined();

    const corrected = applyManagedExchangeLocalEdits(held, edit);

    expect(managedRunHold(corrected)).toBeUndefined();
    expect(
      savedExchangeRow(corrected, undefined, NOW).runHoldLine,
    ).toBeUndefined();
  });

  test.each([
    ["a standardization step", "start: 0", "start: 1"],
    ["the SFTP host", "sftp://sftp.example.org", "sftp.example.org"],
    ["the SFTP username", 'username: ""', "username: riverbend"],
    ["the SFTP peer id", "site/one", "site-one"],
  ])(
    "%s, corrected in the exported alcove.yaml and imported, lifts the hold",
    (kind, from, to) => {
      const held = record(heldRecordFields(kind));
      expect(managedRunHold(held)).toBeDefined();

      const corrected = correctedInTheFile(held, from, to);

      expect(managedRunHold(corrected)).toBeUndefined();
      expect(corrected.sharedSecret).toBe(held.sharedSecret);
    },
  );
});

describe("a setting that does not hold the runs", () => {
  test("a record with none is not held", () => {
    expect(managedRunHold(record())).toBeUndefined();
    expect(managedRunHold(record(SFTP_RECORD_FIELDS))).toBeUndefined();
  });

  test("a step of the linkage terms", () => {
    const { exchangeFile } = record();
    const step = { function: "no_such_function" };
    const [key, ...keys] = exchangeFile.linkageTerms.linkageKeys;
    const [element, ...elements] = key.elements;
    const stored = record({
      exchangeFile: {
        ...exchangeFile,
        linkageTerms: {
          ...exchangeFile.linkageTerms,
          linkageKeys: [
            {
              ...key,
              elements: [{ ...element, transform: [step] }, ...elements],
            },
            ...keys,
          ],
        },
      },
    });

    expect(managedRunHold(parseManagedExchangeRecord(stored))).toBeUndefined();
  });

  test("a port in the relay the partner's invitation named", () => {
    const { exchangeFile } = record();
    const stored = record({
      side: "acceptor",
      exchangeFile: {
        ...exchangeFile,
        connection: {
          ...exchangeFile.connection,
          invitationRelay: { turn: ["turn:relay.example.org:99999"] },
        },
      } as ExchangeSpec,
    });

    expect(managedRunHold(parseManagedExchangeRecord(stored))).toBeUndefined();
  });

  test("an sftp credential or provisioning call, which a run here does not read", () => {
    const { exchangeFile, sftpRelayUrl } = SFTP_RECORD_FIELDS;
    const { connection } = exchangeFile;
    if (connection.channel !== "sftp") throw new Error("the fixture is sftp");
    const stored = record({
      sftpRelayUrl,
      exchangeFile: {
        ...exchangeFile,
        connection: {
          ...connection,
          server: {
            ...connection.server,
            password: "@",
            provision: { host: "wake.example.org/x", auth: { bearer: "@" } },
          },
        },
      },
    });

    expect(managedRunHold(stored)).toBeUndefined();
  });

  test("a configuration-only record states no hold in its row", () => {
    const { sharedSecret: _secret, ...configuration } = record(
      heldRecordFields("a standardization step"),
    );

    expect(
      savedExchangeRow(configuration, undefined, NOW).runHoldLine,
    ).toBeUndefined();
  });
});
