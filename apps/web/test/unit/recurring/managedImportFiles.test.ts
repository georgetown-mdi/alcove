import { describe, expect, test } from "vitest";

import { connectionFromLocator } from "@alcove/exchange-file/exchangeFile";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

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
} from "@psi/managed/managedRecordBuild";
import { MAX_RELAY_URL_LENGTH } from "@psi/transport/ownRelaySetting";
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
      "column types",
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
      "cleaning steps",
      {
        standardization: [
          { output: "first_name", input: "first_name", steps: [] },
        ],
      },
    ],
    [
      "expected_partner_deduplicate",
      "expected_partner_deduplicate",
      { expectedPartnerDeduplicate: true },
    ],
  ] as const)(
    "a landed pair whose file states %s names it as kept unchanged",
    (_name, words, settings) => {
      const notice = pairImportedNotice(importedPair(settings));

      expect(notice.title).toBe(PAIR_IMPORTED_NOTICE.title);
      expect(notice.lead).toBe(PAIR_IMPORTED_NOTICE.lead);
      expect(notice.consequences).toEqual([
        `This configuration states a setting this app keeps unchanged but does not edit: ${words}.`,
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
      "settings this app keeps unchanged but does not edit: column types, " +
        "expected_partner_deduplicate.",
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
        "does not edit: signing.",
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

  test("says nothing of the key file when it holds only fields it reads", () => {
    expect(pairImportedNotice(importedPair({}), { keyFileFields: [] })).toEqual(
      PAIR_IMPORTED_NOTICE,
    );
  });

  test("a landed pair names every relay address its runs use, escaped", () => {
    expect(
      pairImportedNotice({
        ...importedPair({}),
        ownRelay: {
          turn: [
            "turns:relay.example.org:443?transport=tcp",
            "turn:b\u202e.example.org",
          ],
          stun: ["stun:stun.example.org:3478"],
          websocket: "wss://relay.example.org/relay",
          provider: { provider: "cloudflare", keyId: "key-1" },
        },
      }).consequences,
    ).toEqual([
      "This exchange's settings here name these relays, which you can " +
        "change under Connection settings on its page. TURN server urls: " +
        "turns:relay.example.org:443?transport=tcp, " +
        "turn:b\\u202e.example.org; STUN server urls: " +
        "stun:stun.example.org:3478; WebSocket relay url: " +
        "wss://relay.example.org/relay; Cloudflare TURN key: key-1.",
    ]);
  });

  test("a replace names the addresses it kept, apart from the files' own", () => {
    const record = {
      ...importedPair({}),
      ownRelay: {
        turn: ["turn:stored\u202e.example.org"],
        stun: ["stun:new.example.org"],
        websocket: "wss://stored.example.org/",
        provider: { provider: "cloudflare", keyId: "key-1" } as const,
      },
    };
    const lead =
      "This exchange's settings here name these relays, which you can " +
      "change under Connection settings on its page. ";
    const keeps =
      "The files name none of the following that this app can use, so this " +
      "exchange keeps what it had. ";
    expect(
      pairImportedNotice(record, {}, { relayKinds: ["turn", "websocket"] })
        .consequences,
    ).toEqual([
      `${lead}STUN server urls: stun:new.example.org. ${keeps}` +
        "TURN server urls: turn:stored\\u202e.example.org; WebSocket relay " +
        "url: wss://stored.example.org/; Cloudflare TURN key: key-1.",
    ]);
    expect(
      pairImportedNotice(
        { ...record, ownRelay: { turn: [], stun: ["stun:old.example.org"] } },
        {},
        { relayKinds: ["stun"] },
      ).consequences,
    ).toEqual([`${lead}${keeps}STUN server urls: stun:old.example.org.`]);
  });

  test("a replace names the partner fingerprint it kept", () => {
    const partnerFingerprint = `${"P".repeat(42)}A`;
    expect(
      pairImportedNotice(
        importedPair({}),
        {},
        { relayKinds: [], partnerFingerprint },
      ).consequences,
    ).toEqual([
      "The files do not name your partner's fingerprint, so this exchange " +
        `keeps the one it had: ${partnerFingerprint}.`,
    ]);
  });

  test("a landed pair names the setting it left out", () => {
    expect(
      pairImportedNotice(importedPair({}), {
        settings: [{ kind: "turn-fixed-sign-in", entry: 2 }],
      }).consequences,
    ).toEqual([
      "This setting was not imported: entry 2 in connection.turn (this app " +
        "cannot use a fixed username and credential). An alcove.yaml " +
        "downloaded here leaves it out, so add it back before you run that " +
        "file.",
    ]);
  });

  test("a configuration imported alone names each setting it left out, and nothing where it left out none", () => {
    expect(
      configurationImportedNotice([
        { kind: "turn-provider-without-key-file", entry: 1 },
        { kind: "relay-registrar-without-key-file" },
      ])?.lead,
    ).toBe(
      "These settings were not imported: entry 1 in connection.turn (a " +
        "Cloudflare TURN key, which needs the key file), " +
        "connection.relay_registrar (it needs the key file). To include a " +
        "setting that needs the key file, import alcove.yaml and its key " +
        "file together. An alcove.yaml downloaded here leaves them out, so " +
        "add them back before you run that file.",
    );
    expect(configurationImportedNotice([])).toBeUndefined();
    expect(configurationImportedNotice()).toBeUndefined();
  });

  test("a landed pair names the registrar its file registers at, escaped", () => {
    expect(
      pairImportedNotice({
        ...importedPair({}),
        relayRegistrar: {
          url: "https://registrar.example.org\u202e",
          exchangeId: "riverbend-q3",
        },
      }).consequences,
    ).toEqual([
      "The file names this relay registrar, the server this exchange " +
        "registers its relay key at: https://registrar.example.org\\u202e.",
    ]);
  });

  test("a long host is named to its end in every line of the notice", () => {
    const pair = importedPair({});
    const { connection } = pair.exchangeFile;
    if (connection.channel !== "webrtc") throw new Error("expected webrtc");
    const longest = (scheme: string, end: string) =>
      scheme +
      "\u0436".repeat(MAX_RELAY_URL_LENGTH - scheme.length - end.length) +
      end;

    const lines = pairImportedNotice({
      ...pair,
      ownRelay: { turn: [longest("turn:", ".own.example.org")], stun: [] },
      relayRegistrar: {
        url: longest("https://", ".registrar.example.org"),
        exchangeId: "riverbend-q3",
      },
      exchangeFile: {
        ...pair.exchangeFile,
        connection: {
          ...connection,
          allowedRelays: [],
          invitationRelay: {
            turn: [longest("turn:", ".partner.example.org")],
            registrar: longest("https://", ".enroll.example.org"),
          },
        },
      },
    }).consequences;

    expect(lines).toHaveLength(4);
    expect(lines.join(" ")).not.toContain("[truncated]");
    for (const [line, end] of [
      [0, ".own.example.org"],
      [1, ".registrar.example.org"],
      [2, ".partner.example.org"],
      [2, ".enroll.example.org"],
      [3, ".own.example.org"],
      [3, ".partner.example.org"],
    ] as const)
      expect(lines[line]).toContain(end);
  });

  test("a landed pair names the addresses its allowed relays leave out", () => {
    const connection = {
      ...connectionFromLocator(webrtcLocator),
      role: "acceptor",
      turn: [
        { url: "turn:kept.example.org" },
        { url: "turn:own-out.example.org" },
      ],
      websocketRelay: "wss://own-out.example.org/relay",
      invitationRelay: { turn: ["turn:partner-out.example.org"] },
    };
    const leftOutLines = (allowedRelays?: Array<string>) =>
      pairImportedNotice(
        importedPair({
          connection: {
            ...connection,
            ...(allowedRelays !== undefined && { allowedRelays }),
          },
        }),
      ).consequences.filter((line) => line.includes("Allowed relays"));

    expect(leftOutLines(["kept.example.org"])).toEqual([
      "Runs here do not contact these hosts, because this exchange's Allowed " +
        "relays leave them out: turn:own-out.example.org, " +
        "turn:partner-out.example.org, wss://own-out.example.org/relay. " +
        "Change the list under Local settings on its page.",
    ]);
    expect(leftOutLines()).toEqual([]);
    expect(
      leftOutLines([
        "kept.example.org",
        "own-out.example.org",
        "partner-out.example.org",
      ]),
    ).toEqual([]);
  });

  test("a landed pair names the host of a provider's TURN key its allowed relays leave out", () => {
    const pair = importedPair({
      connection: {
        ...connectionFromLocator(webrtcLocator),
        role: "acceptor",
        allowedRelays: ["relay.example.org"],
      },
    });

    expect(
      pairImportedNotice({
        ...pair,
        ownRelay: {
          turn: [],
          stun: [],
          provider: { provider: "cloudflare", keyId: "key-1" },
        },
      }).consequences.at(-1),
    ).toContain("leave them out: turn.cloudflare.com.");
  });

  test("a landed pair names every address of the invitation's relay as the partner's, escaped", () => {
    const pair = importedPair({});
    const { connection } = pair.exchangeFile;
    if (connection.channel !== "webrtc") throw new Error("expected webrtc");

    expect(
      pairImportedNotice({
        ...pair,
        exchangeFile: {
          ...pair.exchangeFile,
          connection: {
            ...connection,
            invitationRelay: {
              turn: ["turn:b\u202e.example.org"],
              stun: ["stun:stun.partner.example.org:3478"],
              websocket: "wss://relay.partner.example.org/relay",
              registrar: "https://registrar.partner.example.org\u202e",
            },
          },
        },
      }).consequences,
    ).toEqual([
      "The file names these relay addresses as coming from your partner's " +
        "invitation. TURN server urls: " +
        "turn:b\\u202e.example.org; STUN server urls: " +
        "stun:stun.partner.example.org:3478; WebSocket relay url: " +
        "wss://relay.partner.example.org/relay; Relay registrar url: " +
        "https://registrar.partner.example.org\\u202e. If your partner does " +
        "not recognize them, remove this exchange and ask your partner for a " +
        "new invitation.",
    ]);
  });

  test("a pair import lists the invitation's relay its file sets", () => {
    const notice = pairImportedNotice(
      importedPair({
        connection: {
          ...connectionFromLocator(webrtcLocator),
          role: "acceptor",
          invitationRelay: { turn: ["turn:relay.partner.example.org"] },
        },
      }),
    );

    expect(notice.consequences).toEqual([
      expect.stringContaining(
        "TURN server urls: turn:relay.partner.example.org.",
      ),
    ]);
  });

  test("a landed pair names a TURN key its file lists and no run would use", () => {
    expect(
      pairImportedNotice(importedPair({}), { turnProvider: true }).consequences,
    ).toEqual([
      "The file names a Cloudflare TURN key that a command-line run does not " +
        "use, because another TURN server comes first or allowed_relays " +
        "leaves it out. It was not imported.",
    ]);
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
        `Dept", with the key whose fingerprint is ${fingerprint}.`,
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
