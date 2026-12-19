import { describe, expect, test } from "vitest";

import {
  connectionFromLocator,
  generateSharedSecret,
  getDefaultLinkageTerms,
  snakeizeKeys,
} from "@alcove/core";

import { stringify as stringifyYaml } from "yaml";

import {
  BACKUP_NOT_PAIR_REASON,
  UNREADABLE_CONFIGURATION_REASON,
  alreadyHeldImportReason,
  pairImportFailureReason,
} from "@recurring/managedImportFailure";
import {
  KEY_FILE_ALONE_REASON,
  NOT_A_PAIR_REASON,
  PAIR_IMPORTED_NOTICE,
  TOO_MANY_FILES_REASON,
  configurationImportedNotice,
  managedImportFileChoice,
  pairImportedNotice,
} from "@recurring/managedImportFiles";
import {
  ManagedKeyFileRefusedError,
  ManagedPairSigningRefusedError,
  readManagedCommandLineKeyFile,
  readManagedCommandLinePair,
} from "@psi/managed/managedCommandLineImport";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedExchangeRecord";
import { ManagedImportBackupNotConfigurationError } from "@psi/managed/managedExchangeImport";

// Sorting a control's chosen files into one file or a configuration with its key
// file, by name alone, and what the pair import says when it refuses or lands.

const named = (name: string) => ({ name });

describe("sorting the chosen files", () => {
  test("nothing chosen is no choice", () => {
    expect(managedImportFileChoice([])).toBeUndefined();
  });

  test("one file that is not a key file is imported on its own", () => {
    const file = named("alcove.yaml");
    expect(managedImportFileChoice([file])).toEqual({ kind: "one", file });
  });

  test.each([".alcove.key", "alcove.key", "ALCOVE.KEY"])(
    "%s chosen alone is refused, naming the configuration to add",
    (name) => {
      expect(managedImportFileChoice([named(name)])).toEqual({
        kind: "refused",
        cause: "key-file-alone",
        reason: KEY_FILE_ALONE_REASON,
      });
    },
  );

  test("a configuration and a key file are a pair, in either order", () => {
    const configurationFile = named("alcove.yaml");
    const keyFile = named(".alcove.key");
    const pair = { kind: "pair", configurationFile, keyFile };
    expect(managedImportFileChoice([configurationFile, keyFile])).toEqual(pair);
    expect(managedImportFileChoice([keyFile, configurationFile])).toEqual(pair);
  });

  test.each([[["alcove.yaml", "other.yaml"]], [[".alcove.key", "alcove.key"]]])(
    "two files that are not one of each (%o) are refused",
    (names) => {
      expect(managedImportFileChoice(names.map(named))).toEqual({
        kind: "refused",
        cause: "not-a-pair",
        reason: NOT_A_PAIR_REASON,
      });
    },
  );

  test("more than two files are refused", () => {
    expect(
      managedImportFileChoice(
        ["alcove.yaml", ".alcove.key", "backup.json"].map(named),
      ),
    ).toEqual({
      kind: "refused",
      cause: "too-many-files",
      reason: TOO_MANY_FILES_REASON,
    });
  });
});

describe("what the pair import says", () => {
  test("a landed pair says the exchange runs here now and names the run to stop", () => {
    expect(PAIR_IMPORTED_NOTICE.lead).toContain("runs in this browser now");
    expect(PAIR_IMPORTED_NOTICE.lead).toContain(
      "Stop any command-line schedule",
    );
  });

  const webrtcLocator = {
    channel: "webrtc",
    host: "signaling.example.org",
  } as const;

  /** A pair import of a hand-written webrtc configuration stating `settings`
   * beside the connection and the terms. */
  function importedPair(settings: Record<string, unknown>) {
    const document = {
      ...composeManagedExchangeFile({
        connection: webrtcLocator,
        linkageTerms: getDefaultLinkageTerms("County Health Dept"),
      }),
      connection: { ...connectionFromLocator(webrtcLocator), role: "acceptor" },
      ...settings,
    };
    return readManagedCommandLinePair(
      stringifyYaml(snakeizeKeys(document)),
      JSON.stringify({ sharedSecret: generateSharedSecret() }),
    );
  }

  test.each([
    [
      "metadata",
      {
        metadata: [
          {
            name: "case_id",
            type: "identifier",
            role: "identifier",
            isPayload: false,
          },
        ],
      },
    ],
    [
      "standardization",
      {
        standardization: [
          { output: "first_name", input: "first_name", steps: [] },
        ],
      },
    ],
    ["expected_partner_deduplicate", { expectedPartnerDeduplicate: true }],
  ] as const)(
    "a landed pair whose file states %s names it as kept unchanged",
    (name, settings) => {
      const notice = pairImportedNotice(importedPair(settings));

      expect(notice.title).toBe(PAIR_IMPORTED_NOTICE.title);
      expect(notice.lead).toBe(PAIR_IMPORTED_NOTICE.lead);
      expect(notice.consequences).toEqual([
        `This configuration states a setting this app keeps unchanged but does not show or edit: ${name}.`,
      ]);
    },
  );

  test("a landed pair names every such setting its file states, never a value", () => {
    const notice = pairImportedNotice(
      importedPair({
        metadata: [
          {
            name: "program",
            type: "other",
            role: "payload",
            isPayload: true,
          },
        ],
        expectedPartnerDeduplicate: true,
      }),
    );

    expect(notice.consequences).toHaveLength(1);
    expect(notice.consequences[0]).toContain(
      "settings this app keeps unchanged but does not show or edit: " +
        "expected_partner_deduplicate, metadata.",
    );
    expect(notice.consequences[0]).not.toContain("program");
  });

  test("a landed pair whose file states signing off with a partner pin names no setting", () => {
    const signing = {
      mode: "none",
      partnerFingerprint: `${"P".repeat(42)}A`,
    };

    expect(pairImportedNotice(importedPair({ signing }))).toEqual(
      PAIR_IMPORTED_NOTICE,
    );
  });

  test("a configuration-only record whose file states signing off with a partner pin names it", () => {
    const record = buildManagedExchangeRecord({
      label: "",
      exchangeFile: {
        ...composeManagedExchangeFile({
          connection: webrtcLocator,
          linkageTerms: getDefaultLinkageTerms("County Health Dept"),
        }),
        connection: connectionFromLocator(webrtcLocator),
        signing: { mode: "none", partnerFingerprint: `${"P".repeat(42)}A` },
      },
      side: "acceptor",
    });

    expect(pairImportedNotice(record).consequences).toEqual([
      "This configuration states a setting this app keeps unchanged but " +
        "does not show or edit: signing.",
    ]);
  });

  test("a landed pair whose file states none of them adds no line", () => {
    expect(pairImportedNotice(importedPair({}))).toEqual(PAIR_IMPORTED_NOTICE);
  });

  test("names the key-file fields the import did not read, escaped, never a value", () => {
    const notice = pairImportedNotice(importedPair({}), {
      keyFileFields: ["previousSharedSecret", "prev\u202eExpires"],
    });
    expect(notice.consequences).toEqual([
      "The key file holds fields this app does not read, so they were not " +
        "imported: previousSharedSecret, prev\\u202eExpires.",
    ]);
  });

  test("names each relay url the import left out, escaped, as several", () => {
    const leftOut =
      "connection.stun: the 2nd stun url in the 1st entry is not a valid url";
    const notice = pairImportedNotice(importedPair({}), {
      relayUrls: [leftOut, "connection.turn: x\u202ey"],
    });
    expect(notice.consequences).toEqual([
      "The alcove.yaml lists relay urls the import could not use, so the import left " +
        "them out and kept the other urls of the same entry: " +
        `${leftOut}; connection.turn: x\\u202ey.`,
    ]);
  });

  test("a relay url left out only for being past the eighth is not called not valid", () => {
    const past =
      "connection.invitation_relay.stun: the 9th stun url, in the 1st " +
      "entry, is more than the 8 a relay locator holds";
    const notice = pairImportedNotice(importedPair({}), {
      relayUrls: [past],
    });
    expect(notice.consequences).toEqual([
      "The alcove.yaml lists a relay url the import could not use, so the import left " +
        "it out and kept the other urls of the same entry: " +
        `${past}.`,
    ]);
    expect(notice.consequences.join(" ")).not.toContain("not valid");
  });

  test("names a single relay url the import left out as one, and ends after the list", () => {
    const leftOut =
      "connection.stun: the 2nd stun url in the 1st entry is not a valid url";
    const notice = pairImportedNotice(importedPair({}), {
      relayUrls: [leftOut],
    });
    expect(notice.consequences).toEqual([
      "The alcove.yaml lists a relay url the import could not use, so the import left " +
        "it out and kept the other urls of the same entry: " +
        `${leftOut}.`,
    ]);
  });

  test("a configuration imported on its own says nothing unless it left out a relay url", () => {
    expect(configurationImportedNotice([])).toBeUndefined();
    expect(configurationImportedNotice(["connection.stun: why"])).toMatchObject(
      {
        title: "Imported without a relay url",
        consequences: [expect.stringContaining("connection.stun: why.")],
      },
    );
  });

  test("says nothing of the key file when it holds only fields it reads", () => {
    expect(pairImportedNotice(importedPair({}), { keyFileFields: [] })).toEqual(
      PAIR_IMPORTED_NOTICE,
    );
  });

  test("a pair naming a relay registrar adds no line about its relay", () => {
    expect(
      pairImportedNotice({
        ...importedPair({}),
        relayRegistrar: {
          url: "https://relay.example.org:8443",
          exchangeId: "riverbend-q3",
        },
        ownRelay: {
          turn: ["turns:relay.example.org:443?transport=tcp"],
          stun: [],
        },
      }),
    ).toEqual(PAIR_IMPORTED_NOTICE);
  });

  test("a refused key file states its own reason, and never the secret", () => {
    const sharedSecret = generateSharedSecret();
    let refusal: unknown;
    try {
      readManagedCommandLineKeyFile(
        JSON.stringify({ sharedSecret, expires: sharedSecret }),
      );
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(ManagedKeyFileRefusedError);
    const reason = pairImportFailureReason(refusal);
    expect(reason).toContain("its expires is not a date and time");
    expect(reason).not.toContain(sharedSecret);
  });

  test("a landed pair that signs names the party and the identity it signs with", () => {
    const fingerprint = `${"S".repeat(42)}A`;
    const notice = pairImportedNotice(
      readManagedCommandLinePair(
        stringifyYaml(
          snakeizeKeys({
            ...composeManagedExchangeFile({
              connection: webrtcLocator,
              linkageTerms: getDefaultLinkageTerms("County Health Dept"),
            }),
            connection: {
              ...connectionFromLocator(webrtcLocator),
              role: "acceptor",
            },
            signing: {
              mode: "certificate",
              partnerFingerprint: `${"P".repeat(42)}A`,
            },
          }),
        ),
        JSON.stringify({ sharedSecret: generateSharedSecret() }),
        { fingerprint, name: "County Health Dept" },
      ),
    );

    expect(notice.consequences).toEqual([
      "This browser signs this exchange's receipts as \"County Health " +
        `Dept", with the identity whose fingerprint is ${fingerprint}.`,
    ]);
  });

  test("an identity that cannot sign the pair states its own reason, escaped", () => {
    expect(
      pairImportFailureReason(
        new ManagedPairSigningRefusedError('signs as "A‮B"'),
      ),
    ).toBe('signs as "A\\u202eB"');
  });

  test("a backup file as the configuration is named as a backup", () => {
    expect(
      pairImportFailureReason(new ManagedImportBackupNotConfigurationError()),
    ).toBe(BACKUP_NOT_PAIR_REASON);
  });

  test("anything else leaves the configuration file to check", () => {
    expect(pairImportFailureReason(new Error("x"))).toBe(
      UNREADABLE_CONFIGURATION_REASON,
    );
  });

  test("the store's refusal names the exchange, or names it neutrally", () => {
    expect(alreadyHeldImportReason("Riverbend")).toContain('"Riverbend"');
    expect(alreadyHeldImportReason("")).toMatch(/^That exchange/);
  });
});
