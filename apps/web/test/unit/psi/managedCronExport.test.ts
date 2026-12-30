import { describe, expect, test, vi } from "vitest";

import {
  assembleExchangeSpec,
  connectionFromLocator,
} from "@alcove/exchange-file/exchangeFile";
import {
  generateSharedSecret,
  hasMintedTurnEntry,
} from "@alcove/connection-settings/connection";
import {
  runEnrollsAtInvitationRegistrar,
  selectRunRelay,
} from "@alcove/relay/relayCredential";
import { KeyFileSchema } from "@alcove/session/keyFile";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { parseSensitiveYaml } from "@alcove/document-schema/sensitiveFile";
import { serializeExchangeDocument } from "@alcove/exchange-file/exchangeDocument";

import { ZodError } from "zod";

import {
  CRON_EXPORT_CONFIG_FILE_NAME,
  CRON_EXPORT_INPUT_FILE_NAME,
  CRON_EXPORT_KEY_FILE_NAME,
  CRON_EXPORT_OUTPUT_FOLDER,
  composeManagedCronExport,
  composeManagedCronExportConfig,
} from "@psi/managed/managedCronExport";
import {
  MANAGED_EXCHANGE_ARTIFACT_VERSION,
  ManagedRelayUrlHeldError,
  managedRelayUrlHold,
  parseManagedExchangeRecord,
  runnableManagedExchangeOrRefuse,
} from "@psi/managed/managedExchangeRecord";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  composeManagedDocument,
  webrtcLocatorFromEndpoint,
} from "@exchange/manageOfferModel";
import { MANAGED_RELAY_REENROLLMENT_STEP } from "@psi/managed/managedFailureCopy";
import { MAX_RELAY_URLS } from "@psi/transport/ownRelaySetting";
import { applyManagedExchangeImportReplace } from "@psi/managed/managedRecordImport";
import { importManagedExchangeArtifact } from "@psi/managed/managedExchangeArtifact";
import { readManagedCommandLinePair } from "@psi/managed/managedCommandLineImport";

import type {
  ExchangeLocator,
  WebRTCExchangeLocator,
} from "@alcove/exchange-file/exchangeFile";
import type {
  ManagedExchangeSide,
  RunnableManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import type { DefaultRelayBuild } from "@utils/clientConfig";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { OwnRelay } from "@psi/transport/ownRelaySetting";
import type { WebRTCConnectionConfig } from "@alcove/connection-settings/connection";

/** A record built from `fields` and narrowed to the runnable shape: every fixture
 * here is built with a shared secret, and the export paths take the record type
 * that holds one. */
function runnableRecord(
  fields: NewManagedExchange,
): RunnableManagedExchangeRecord {
  return runnableManagedExchangeOrRefuse(buildManagedExchangeRecord(fields));
}

// The command-line export composer, tested in Node without a store, a download,
// or a spend: the two files it emits are the ones `alcove exchange` opens, the
// document it composes is the stored one plus exactly the two fields the CLI
// needs, the secret stays in the key half, the source record is untouched, and a
// record the app could not have created is refused rather than exported.

const linkageTerms = getDefaultLinkageTerms("County Health Dept");

const webrtcLocator: WebRTCExchangeLocator = {
  channel: "webrtc",
  host: "signaling.example.org",
  port: 3000,
  path: "/api/",
};

function newExchange(
  overrides: Partial<NewManagedExchange> = {},
): NewManagedExchange {
  return {
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: webrtcLocator,
      linkageTerms,
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    ...overrides,
  };
}

function managedRecord(
  overrides: Partial<NewManagedExchange> = {},
): RunnableManagedExchangeRecord {
  return runnableRecord(newExchange(overrides));
}

/** The exported configuration read back the way the CLI reads it: the sensitive
 * YAML chokepoint, then the library's exchange-file parser. */
function parseExportedConfig(record: RunnableManagedExchangeRecord) {
  return parseExchangeSpec(
    parseSensitiveYaml(
      composeManagedCronExport(record).config.text,
      "exported alcove.yaml",
    ),
  );
}

describe("the two files the CLI opens", () => {
  test("are named for the CLI's default config path and the command's --key-file", () => {
    const exported = composeManagedCronExport(managedRecord());
    expect(exported.config.fileName).toBe("alcove.yaml");
    expect(exported.key.fileName).toBe("alcove.key");
    expect(exported.argv).toContain("--key-file=alcove.key");
    expect(CRON_EXPORT_CONFIG_FILE_NAME).toBe("alcove.yaml");
    expect(CRON_EXPORT_KEY_FILE_NAME).toBe("alcove.key");
  });

  test("the exported configuration parses through the library's exchange-spec parser", () => {
    const parsed = parseExportedConfig(
      managedRecord({ expires: "2026-04-06T14:00:00.000Z" }),
    );
    expect(parsed.connection.channel).toBe("webrtc");
    expect(parsed.linkageTerms).toEqual(linkageTerms);
  });

  test("the exported configuration is the snake_case YAML the CLI loads", () => {
    const exported = composeManagedCronExport(
      managedRecord({ tokenMaxAgeDays: 90 }),
    );
    // parseExchangeSpec camelizes, so it would accept either spelling; the
    // on-disk file is snake_case, which is what a CLI load and an operator
    // reading the file both expect.
    expect(exported.config.text).toContain("linkage_terms:");
    expect(exported.config.text).toContain("token_max_age_days: 90");
    expect(exported.config.text).not.toContain("linkageTerms:");
  });

  test("the emitted command is the CLI's own invocation, run beside the two files", () => {
    // `alcove exchange [options] INPUT_FILE [OUTPUT_FILE]` with the config read
    // at its default, and the key and a log in the folder it runs in: no flag
    // the CLI does not have, and no path.
    expect(composeManagedCronExport(managedRecord()).command).toBe(
      "alcove exchange --log-file=exchange.log --key-file=alcove.key " +
        `${CRON_EXPORT_INPUT_FILE_NAME} ${CRON_EXPORT_OUTPUT_FOLDER}`,
    );
  });
});

describe("the injected role", () => {
  test.each<ManagedExchangeSide>(["inviter", "acceptor"])(
    "equals the record's side (%s)",
    (side) => {
      const record = managedRecord({ side });
      const parsed = parseExportedConfig(record);
      expect(parsed.connection).toMatchObject({
        channel: "webrtc",
        role: side,
      });
      // The stored document has none: the browser dispatches on the local side
      // field, and only the CLI derives a peer id from `role`.
      expect(record.exchangeFile.connection).not.toHaveProperty("role");
    },
  );

  test("is, with the format version, the only thing the export adds to a policy-free document", () => {
    const record = managedRecord();
    // Nothing synthesized: no stun list the browser run never used, no path or
    // value from any machine, and no field the stored document did not have
    // beyond the format version every writer states.
    expect(parseExportedConfig(record)).toEqual({
      formatVersion: 1,
      ...record.exchangeFile,
      connection: { ...record.exchangeFile.connection, role: record.side },
    });
  });
});

describe("the max-age policy", () => {
  test("is included in the exported document so it survives CLI rotation", () => {
    const parsed = parseExportedConfig(managedRecord({ tokenMaxAgeDays: 90 }));
    // The CLI stamps a rotated token's expires only from this config key, so an
    // export that dropped it would hand over a bound that lapses at the first
    // rotation.
    expect(parsed.authentication).toEqual({ tokenMaxAgeDays: 90 });
  });

  test("leaves no authentication block at all when the record has none", () => {
    const record = managedRecord();
    expect(parseExportedConfig(record).authentication).toBeUndefined();
    expect(composeManagedCronExport(record).config.text).not.toContain(
      "authentication",
    );
  });

  test("puts no secret into the configuration half", () => {
    const record = managedRecord({
      tokenMaxAgeDays: 90,
      expires: "2026-04-06T14:00:00.000Z",
    });
    const exported = composeManagedCronExport(record);
    // The secret and its bound ride the key file alone: the authentication block
    // the export writes is the operator-authored, secret-free spelling, and the
    // CLI's loader would warn-and-strip an injected field found here.
    expect(exported.config.text).not.toContain(record.sharedSecret);
    expect(exported.config.text).not.toContain("shared_secret");
    expect(exported.config.text).not.toContain("expires");
    const parsed = parseExportedConfig(record);
    expect(parsed.authentication?.sharedSecret).toBeUndefined();
    expect(parsed.authentication?.expires).toBeUndefined();
  });
});

describe("the exported key file", () => {
  test("parses as the CLI key-file shape, with the exact CLI field names", () => {
    const record = managedRecord({ expires: "2026-04-06T14:00:00.000Z" });
    const exported = composeManagedCronExport(record);
    const parsed: unknown = JSON.parse(exported.key.text);
    // The key file the CLI reads is camelCase JSON, parsed without a
    // snake_case conversion, so the file's own key names must be exactly these.
    expect(Object.keys(parsed as object).sort()).toEqual([
      "expires",
      "sharedSecret",
      "version",
    ]);
    const key = KeyFileSchema.parse(parsed);
    expect(key.sharedSecret).toBe(record.sharedSecret);
    expect(key.expires).toBe(record.expires);
  });

  test("omits expires when no bound is in force", () => {
    const record = managedRecord();
    const parsed: unknown = JSON.parse(
      composeManagedCronExport(record).key.text,
    );
    expect(Object.keys(parsed as object)).toEqual(["version", "sharedSecret"]);
    expect(KeyFileSchema.parse(parsed).sharedSecret).toBe(record.sharedSecret);
  });

  test("is written the way the CLI writes one: 2-space JSON, trailing newline", () => {
    const record = managedRecord();
    expect(composeManagedCronExport(record).key.text).toBe(
      `${JSON.stringify({ version: 1, sharedSecret: record.sharedSecret }, null, 2)}\n`,
    );
  });
});

describe("neither exported file is an importable artifact", () => {
  test("the import flow refuses both", () => {
    // The hand-off's surfaces say these two files are the exchange's backup of
    // record, and name no import recovery -- because there is nothing here the
    // import flow takes. That is this check rather than a sentence in the copy.
    const exported = composeManagedCronExport(managedRecord());
    for (const file of [exported.config, exported.key])
      expect(() => importManagedExchangeArtifact(file.text)).toThrow();
  });
});

describe("the source record", () => {
  test("is not mutated by an export", () => {
    const record = managedRecord({
      tokenMaxAgeDays: 90,
      expires: "2026-04-06T14:00:00.000Z",
    });
    const before = structuredClone(record);
    composeManagedCronExport(record);
    expect(record).toEqual(before);
  });

  test("still parses as a valid stored record after an export", () => {
    const record = managedRecord({ tokenMaxAgeDays: 90 });
    composeManagedCronExport(record);
    // The stored document must have no authentication block (the read-path
    // refine rejects one), so the injected block must not have leaked back.
    expect(() => parseManagedExchangeRecord(record)).not.toThrow();
    expect(record.exchangeFile.authentication).toBeUndefined();
    expect(record.exchangeFile.connection).not.toHaveProperty("role");
  });
});

describe("a record that is not a webrtc exchange", () => {
  const nonWebrtcLocators: Array<[string, ExchangeLocator]> = [
    ["filedrop", { channel: "filedrop", path: "/srv/exchange" }],
    ["sftp", { channel: "sftp", host: "sftp.example.org", path: "/exchange" }],
  ];

  function documentOn(locator: ExchangeLocator): ExchangeSpec {
    return assembleExchangeSpec({
      connection: connectionFromLocator(locator),
      linkageTerms,
    });
  }

  test.each(nonWebrtcLocators)(
    "cannot hold a secret, so no key half is ever composed for one (%s)",
    (_channel, locator) => {
      // A hand-crafted artifact is the one route to a secret on such a record;
      // the record schema refuses it there, so the key file this app writes is
      // always a webrtc exchange's.
      expect(() =>
        buildManagedExchangeRecord(
          newExchange({ exchangeFile: documentOn(locator), side: undefined }),
        ),
      ).toThrow(ZodError);
    },
  );

  test.each(nonWebrtcLocators)(
    "exports its configuration with no role (%s)",
    (channel, locator) => {
      const record = buildManagedExchangeRecord({
        label: "Riverbend quarterly",
        exchangeFile: documentOn(locator),
      });

      const exported = parseExchangeSpec(
        parseSensitiveYaml(
          composeManagedCronExportConfig(record).config.text,
          "exported alcove.yaml",
        ),
      );

      expect(exported.connection.channel).toBe(channel);
      expect(exported.connection).not.toHaveProperty("role");
      expect(exported).toEqual({ formatVersion: 1, ...record.exchangeFile });
    },
  );

  /** A configuration-only sftp record whose server states `server` lines. */
  function sftpRecordWith(server: Record<string, unknown>) {
    const connection = connectionFromLocator(nonWebrtcLocators[1][1]);
    if (connection.channel !== "sftp") throw new Error("not an sftp locator");
    return buildManagedExchangeRecord({
      label: "Riverbend quarterly",
      exchangeFile: assembleExchangeSpec({
        connection: {
          ...connection,
          server: { ...connection.server, ...server },
        },
        linkageTerms,
      }),
    });
  }

  test("writes an sftp @path credential and host-key pin back as stored", () => {
    const record = sftpRecordWith({
      privateKey: "@/keys/exchange_key",
      privateKeyPassphrase: "@/keys/exchange_key.passphrase",
      hostKeyFingerprint: `SHA256:${"A".repeat(43)}`,
    });
    const { text } = composeManagedCronExportConfig(record).config;

    expect(text).toContain('private_key: "@/keys/exchange_key"');
    expect(
      parseExchangeSpec(parseSensitiveYaml(text, "exported alcove.yaml")),
    ).toEqual({ formatVersion: 1, ...record.exchangeFile });
  });

  test("refuses an sftp credential stored as a value, naming it and not echoing it", () => {
    const record = sftpRecordWith({ password: "stored-password-not-echoed" });

    let message = "";
    try {
      composeManagedCronExportConfig(record);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toContain("connection.server.password");
    expect(message).not.toContain("stored-password-not-echoed");
  });
});

/** A record as a hand-crafted artifact import produces one. The import path
 * validates the embedded document with the full exchange schema and the
 * command-line import's allowlist rather than the record composer, so a
 * document part the composer never writes but a command-line file may hold
 * reaches a record this way. */
function importedRecordWithDocument(
  exchangeFile: ExchangeSpec,
): RunnableManagedExchangeRecord {
  return runnableManagedExchangeOrRefuse(
    importManagedExchangeArtifact(
      JSON.stringify({
        artifactVersion: MANAGED_EXCHANGE_ARTIFACT_VERSION,
        exchangeDocument: serializeExchangeDocument(exchangeFile),
        key: { sharedSecret: generateSharedSecret() },
        local: { label: "Imported quarterly", side: "inviter" },
      }),
    ).record,
  );
}

/** A record holding a webrtc connection the app could not compose. The backup
 * import refuses such a document, but the record schema admits it, so a record
 * stored before that refusal can still reach the export. */
function recordWithStoredConnection(
  connection: WebRTCConnectionConfig,
): RunnableManagedExchangeRecord {
  return runnableRecord({
    label: "Imported quarterly",
    exchangeFile: assembleExchangeSpec({ connection, linkageTerms }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
  });
}

/** The message the export refuses a record with, failing the test if it composed
 * one instead. */
function exportRefusal(record: RunnableManagedExchangeRecord): string {
  try {
    composeManagedCronExport(record);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("the export composed a record it was expected to refuse");
}

describe("a webrtc connection outside the credential-free locator subset", () => {
  const locatorServer = {
    host: "signaling.example.org",
    port: 3000,
    path: "/api/",
  };

  // Each row is a field the shared webrtc connection schema can represent and
  // the locator expansion never writes: the export must name it and republish
  // none of it. The value column is what the emitted alcove.yaml would have
  // handed the CLI to resolve, and is what the refusal must not echo back.
  const outsideLocatorSubset: Array<
    [string, WebRTCConnectionConfig, string, string]
  > = [
    [
      "a TURN relay credential",
      {
        channel: "webrtc",
        server: locatorServer,
        turn: [
          {
            url: "turn:relay.example.org",
            username: "relay-account",
            credential: "@/home/other/turn.secret",
          },
        ],
      },
      "turn",
      "@/home/other/turn.secret",
    ],
    [
      "an opaque provider-options token",
      {
        channel: "webrtc",
        server: locatorServer,
        providerOptions: { token: "@/home/other/peerjs.token" },
      },
      "provider_options",
      "@/home/other/peerjs.token",
    ],
    [
      "a PeerJS server key",
      {
        channel: "webrtc",
        server: { ...locatorServer, key: "@/home/other/peerjs.key" },
      },
      "server.key",
      "@/home/other/peerjs.key",
    ],
    [
      "a server username",
      {
        channel: "webrtc",
        server: { ...locatorServer, username: "other-machine-account" },
      },
      "server.username",
      "other-machine-account",
    ],
    [
      "a server provisioning endpoint's auth",
      {
        channel: "webrtc",
        server: {
          ...locatorServer,
          provision: {
            host: "provision.example.org",
            auth: { bearer: "@/home/other/provision.bearer" },
          },
        },
      },
      "server.provision",
      "@/home/other/provision.bearer",
    ],
    [
      "a stun list the locator never carried",
      {
        channel: "webrtc",
        server: locatorServer,
        stun: ["stun:stun.example.org"],
      },
      "stun",
      "stun:stun.example.org",
    ],
    [
      "a document-carried role",
      { channel: "webrtc", server: locatorServer, role: "acceptor" },
      "role",
      "acceptor",
    ],
  ];

  test.each(outsideLocatorSubset)(
    "is refused rather than republished (%s)",
    (_case, connection, field, value) => {
      const record = recordWithStoredConnection(connection);
      const message = exportRefusal(record);
      expect(message).toContain(field);
      // Named in kind: the field, never what it holds.
      expect(message).not.toContain(value);
    },
  );

  test("names every offending field at once, and no value", () => {
    const record = recordWithStoredConnection({
      channel: "webrtc",
      server: { ...locatorServer, key: "@/home/other/peerjs.key" },
      turn: [
        {
          url: "turn:relay.example.org",
          username: "relay-account",
          credential: "@/home/other/turn.secret",
        },
      ],
      providerOptions: { token: "@/home/other/peerjs.token" },
    });
    const message = exportRefusal(record);
    // The whole list, in one deterministic order, and nothing else named.
    expect(message).toContain(
      "command line: provider_options, server.key, turn. Import this exchange again",
    );
    for (const value of [
      "@/home/other/peerjs.key",
      "@/home/other/peerjs.token",
      "@/home/other/turn.secret",
    ])
      expect(message).not.toContain(value);
  });

  test("admits a locator that has only the optional fields it composed", () => {
    // The allowlist is the expansion's own output, so an omitted optional
    // locator field is admitted exactly as a present one is.
    const record = managedRecord({
      exchangeFile: composeManagedExchangeFile({
        connection: { channel: "webrtc", host: "signaling.example.org" },
        linkageTerms,
      }),
    });
    expect(parseExportedConfig(record).connection).toEqual({
      channel: "webrtc",
      server: { host: "signaling.example.org" },
      role: record.side,
    });
  });
});

describe("an accepted exchange whose invitation named a relay", () => {
  test("exports the relay as invitation_relay", () => {
    const relay = {
      turn: ["turns:relay.example.org:443?transport=tcp"],
      stun: ["stun:relay.example.org:3478"],
    };
    const record = managedRecord({
      side: "acceptor",
      exchangeFile: composeManagedDocument(
        { side: "acceptor", linkageTerms },
        webrtcLocatorFromEndpoint({
          channel: "webrtc",
          host: "signaling.example.org",
          relay,
        }),
      ),
    });

    const exported = composeManagedCronExport(record).config.text;

    expect(exported).toContain("invitation_relay:");
    expect(parseExportedConfig(record).connection).toEqual({
      channel: "webrtc",
      server: { host: "signaling.example.org" },
      invitationRelay: relay,
      role: "acceptor",
    });
  });
});

describe("the record's own allowed relays", () => {
  const relay = {
    turn: ["turns:relay.example.org:443?transport=tcp"],
    stun: ["stun:relay.example.org:3478"],
  };

  function acceptedRecord(
    allowedRelays?: ReadonlyArray<string>,
  ): RunnableManagedExchangeRecord {
    return managedRecord({
      side: "acceptor",
      exchangeFile: composeManagedDocument(
        { side: "acceptor", linkageTerms },
        webrtcLocatorFromEndpoint({
          channel: "webrtc",
          host: "signaling.example.org",
          relay,
        }),
        allowedRelays,
      ),
    });
  }

  function exportedConnection(record: RunnableManagedExchangeRecord) {
    return parseExchangeSpec(
      parseSensitiveYaml(
        composeManagedCronExport(record).config.text,
        "exported alcove.yaml",
      ),
    ).connection;
  }

  test("are exported as the CLI's field", () => {
    const exported = composeManagedCronExport(
      acceptedRecord(["relay.example.org"]),
    ).config.text;

    expect(exported).toContain("allowed_relays:");
    expect(exportedConnection(acceptedRecord(["relay.example.org"]))).toEqual({
      channel: "webrtc",
      server: { host: "signaling.example.org" },
      invitationRelay: relay,
      allowedRelays: ["relay.example.org"],
      role: "acceptor",
    });
  });

  test("a record holding none writes no field", () => {
    const exported = composeManagedCronExport(acceptedRecord()).config.text;
    expect(exported).not.toContain("allowed_relays");
  });

  test("an empty list is written as one, keeping no TURN url", () => {
    expect(exportedConnection(acceptedRecord([]))).toMatchObject({
      allowedRelays: [],
    });
  });

  test("allowed relays that leave out every relay the configuration names are written as stored", () => {
    expect(
      exportedConnection(acceptedRecord(["other.example.org"])),
    ).toMatchObject({ allowedRelays: ["other.example.org"] });
  });

  test("this browser's stored allowed relays do not reach the export", () => {
    vi.stubGlobal("localStorage", {
      getItem: (key: string) =>
        key === "alcove-relay-restriction"
          ? JSON.stringify({ version: 1, allowedRelays: ["relay.example.org"] })
          : null,
    });
    try {
      expect(exportedConnection(acceptedRecord())).not.toHaveProperty(
        "allowedRelays",
      );
      expect(
        exportedConnection(acceptedRecord(["other.example.org"])),
      ).toMatchObject({ allowedRelays: ["other.example.org"] });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("an authentication block on the stored document", () => {
  function recordCarrying(
    authentication: ExchangeSpec["authentication"],
    overrides: Partial<NewManagedExchange> = {},
  ): RunnableManagedExchangeRecord {
    const record = managedRecord(overrides);
    return {
      ...record,
      exchangeFile: { ...record.exchangeFile, authentication },
    };
  }

  test("is not a record shape the read path admits", () => {
    // The refusals below are the composer holding its own contract on the shape
    // it is handed, not a second copy of this rule -- so this measures the same
    // secret-bearing block they do.
    expect(() =>
      parseManagedExchangeRecord(
        recordCarrying({
          sharedSecret: generateSharedSecret(),
          expires: "2026-04-06T14:00:00.000Z",
        }),
      ),
    ).toThrow();
  });

  test.each([
    ["no max-age policy is set", {}],
    ["a max-age policy is set", { tokenMaxAgeDays: 90 }],
  ] as Array<[string, Partial<NewManagedExchange>]>)(
    "cannot reach the configuration half when %s",
    (_case, overrides) => {
      const secret = generateSharedSecret();
      const record = recordCarrying(
        { sharedSecret: secret, expires: "2026-04-06T14:00:00.000Z" },
        overrides,
      );
      const message = exportRefusal(record);
      expect(message).toContain("authentication");
      expect(message).not.toContain(secret);
    },
  );
});

describe("a signing block on the stored document", () => {
  // Every field here is live on the operator's scheduled CLI run: identityFile
  // is opened as this party's private signing identity, and partnerFingerprint
  // is the pin a presented partner certificate is trusted against.
  const signing = {
    mode: "certificate",
    identityFile: "@/home/other/alcove-signing.identity",
    partnerFingerprint: "0123456789012345678901234567890123456789abA",
  } as const;

  const documentWithSigning = assembleExchangeSpec({
    connection: connectionFromLocator(webrtcLocator),
    linkageTerms,
    signing,
  });

  test("cannot ride an artifact into a record holding a secret", () => {
    expect(() => importedRecordWithDocument(documentWithSigning)).toThrow(
      ZodError,
    );
  });

  test("is exported unchanged from a configuration-only record", () => {
    const record = buildManagedExchangeRecord({
      label: "Imported quarterly",
      exchangeFile: documentWithSigning,
      side: "inviter",
    });
    const exported = parseExchangeSpec(
      parseSensitiveYaml(
        composeManagedCronExportConfig(record).config.text,
        "exported alcove.yaml",
      ),
    );
    expect(exported.signing).toEqual(signing);
  });
});

describe("an exchange that signs with this browser's identity", () => {
  const OWN = `${"S".repeat(42)}A`;
  const PARTNER = `${"P".repeat(42)}A`;

  function signingRecord(identityFile?: string): RunnableManagedExchangeRecord {
    return runnableRecord(
      newExchange({
        exchangeFile: composeManagedExchangeFile({
          connection: webrtcLocator,
          linkageTerms,
          signing: {
            mode: "certificate",
            partnerFingerprint: PARTNER,
            ...(identityFile !== undefined ? { identityFile } : {}),
          },
        }),
        signingIdentity: { kind: "browser", fingerprint: OWN },
      }),
    );
  }

  test("writes the pin and the file name this browser offers the identity under", () => {
    const record = signingRecord();
    const composed = composeManagedCronExport(record);

    expect(parseExportedConfig(record).signing).toEqual({
      mode: "certificate",
      partnerFingerprint: PARTNER,
      identityFile: "alcove-signing-identity-County-Health-Dept.json",
    });
    expect(composed.signingIdentityFile).toEqual({
      path: "alcove-signing-identity-County-Health-Dept.json",
      from: "browser",
      fingerprint: OWN,
    });
    expect(composed.bindPaths).toEqual([]);
    expect(record.exchangeFile.signing?.identityFile).toBeUndefined();
  });

  test("keeps the identity file an imported configuration named, and mounts it", () => {
    const record = signingRecord("/srv/alcove/county.identity.json");
    const composed = composeManagedCronExport(record);

    expect(parseExportedConfig(record).signing?.identityFile).toBe(
      "/srv/alcove/county.identity.json",
    );
    expect(composed.signingIdentityFile).toEqual({
      path: "/srv/alcove/county.identity.json",
      from: "configuration",
      fingerprint: OWN,
    });
    expect(composed.bindPaths).toEqual([
      { path: "/srv/alcove/county.identity.json", readOnly: true },
    ]);
  });

  test("names no identity file for an exchange that signs nothing", () => {
    expect(composeManagedCronExport(managedRecord()).signingIdentityFile).toBe(
      undefined,
    );
  });
});

describe("the exportable top-level document fields", () => {
  test("admit every field the record composer itself writes", () => {
    // The allowlist is the composer's own output, so a document holding each
    // optional block exports rather than being refused as unrecognized.
    const record = managedRecord({
      exchangeFile: composeManagedExchangeFile({
        connection: webrtcLocator,
        linkageTerms,
        metadata: [
          { name: "SSN", type: "ssn", role: "linkage", isPayload: false },
        ],
        standardization: [{ output: "ssn", input: "SSN" }],
        expectedPartnerDeduplicate: true,
      }),
    });
    expect(parseExportedConfig(record)).toEqual({
      formatVersion: 1,
      ...record.exchangeFile,
      connection: { ...record.exchangeFile.connection, role: record.side },
    });
  });

  test("admit the retention note the record spec sanctions", () => {
    const retentionDisposition =
      "Filed with the county records office; disposed after seven years.";
    const record = importedRecordWithDocument(
      assembleExchangeSpec({
        connection: connectionFromLocator(webrtcLocator),
        linkageTerms,
        retentionDisposition,
      }),
    );
    expect(parseExportedConfig(record).retentionDisposition).toBe(
      retentionDisposition,
    );
  });
});

describe("the relay key registration", () => {
  const REGISTRAR = {
    url: "https://relay.example.org:8443",
    exchangeId: "riverbend-q3",
  };
  const PENDING_SINCE = "2026-09-29T12:00:00.000Z";
  const OWN_TURN = "turns:relay.example.org:443?transport=tcp";
  const ownTurn = { ownRelay: { turn: [OWN_TURN], stun: [] } };

  function exportedConfig(
    record: RunnableManagedExchangeRecord,
  ): WebRTCConnectionConfig {
    const connection = parseExchangeSpec(
      parseSensitiveYaml(
        composeManagedCronExport(record).config.text,
        "exported alcove.yaml",
      ),
    ).connection;
    if (connection.channel !== "webrtc") throw new Error("expected webrtc");
    return connection;
  }

  function exportedKey(record: RunnableManagedExchangeRecord) {
    return KeyFileSchema.parse(
      JSON.parse(composeManagedCronExport(record).key.text),
    );
  }

  test("an enrolled record's configuration names the registrar and the exchange's own TURN urls, each minted", () => {
    const record = managedRecord({
      relayRegistrar: REGISTRAR,
      ownRelay: { turn: [OWN_TURN], stun: ["stun:stun.example.org:3478"] },
    });
    const connection = exportedConfig(record);
    expect(connection.relayRegistrar).toEqual(REGISTRAR);
    expect(connection.turn).toEqual([{ url: OWN_TURN }]);
    expect(hasMintedTurnEntry(connection.turn)).toBe(true);
    expect(selectRunRelay(connection).turn).toEqual([
      { source: "own", url: OWN_TURN },
    ]);
    expect(connection.stun).toEqual(["stun:stun.example.org:3478"]);
    expect(composeManagedCronExport(record).config.text).toContain(
      "relay_registrar:\n    url: https://relay.example.org:8443",
    );
    expect(exportedKey(record)).not.toHaveProperty(
      "relayRegistrationPendingSince",
    );
  });

  test("a pending registration is written as the key file's own marker", () => {
    const record = managedRecord({
      relayRegistrar: REGISTRAR,
      relayRegistrationPendingSince: PENDING_SINCE,
      ...ownTurn,
    });
    const key = exportedKey(record);
    expect(key.relayRegistrationPendingSince).toBe(PENDING_SINCE);
    expect(key.sharedSecret).toBe(record.sharedSecret);
  });

  test("a re-invite's pending registration is refused, naming owner-token re-enrollment", () => {
    const record = managedRecord({
      relayRegistrar: REGISTRAR,
      relayRegistrationPendingSince: PENDING_SINCE,
      relayRegistrationPendingReason: "reinvite",
      ...ownTurn,
    });
    expect(() => composeManagedCronExport(record)).toThrow(
      "This exchange's re-invite replaced its shared secret, and the relay " +
        "registrar at https://relay.example.org:8443 (exchange riverbend-q3) " +
        "has not confirmed the relay key derived from the new one, so a " +
        "command-line run could not register it either. First " +
        `${MANAGED_RELAY_REENROLLMENT_STEP}, then export again.`,
    );
  });

  test("a re-invite's pending registration naming no registrar is refused", () => {
    // The record schema refuses this shape; the refusal must not rely on it.
    const record: RunnableManagedExchangeRecord = {
      ...managedRecord(ownTurn),
      relayRegistrationPendingSince: PENDING_SINCE,
      relayRegistrationPendingReason: "reinvite",
    };
    expect(() => composeManagedCronExport(record)).toThrow(
      "This exchange's re-invite replaced its shared secret, and the relay " +
        "registrar has not confirmed the relay key derived from the new one",
    );
  });

  test.each<[string, Partial<NewManagedExchange>]>([
    ["no own relay", {}],
    [
      "an own relay naming STUN only",
      { ownRelay: { turn: [], stun: ["stun:stun.example.org"] } },
    ],
  ])(
    "an enrolled record is refused with %s, naming both ways past it",
    (_case, own) => {
      const record = managedRecord({ relayRegistrar: REGISTRAR, ...own });
      expect(() => composeManagedCronExport(record)).toThrow(
        "but this exchange names no TURN url to write there. Add your " +
          "relay's TURN url under Connection settings on this exchange's " +
          "page, or stop registering under Relay registration, then export " +
          "again.",
      );
    },
  );

  test("a relay the old relay page left in storage does not reach the export", () => {
    vi.stubGlobal("localStorage", {
      getItem: (key: string) =>
        key === "alcove-own-relay"
          ? JSON.stringify({ version: 1, turn: [OWN_TURN], stun: [] })
          : null,
    });
    try {
      const record = managedRecord({ relayRegistrar: REGISTRAR });
      expect(() => composeManagedCronExport(record)).toThrow(
        "names no TURN url",
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("a record naming no registrar writes its TURN url and no registrar", () => {
    const connection = exportedConfig(managedRecord(ownTurn));
    expect(connection.turn).toEqual([{ url: OWN_TURN }]);
    expect(connection.relayRegistrar).toBeUndefined();
  });

  describe("an enrolled record whose invitation named a relay", () => {
    const DEFAULT_TURN = "turns:turn.example.org:443?transport=tcp";
    const DEFAULT_REGISTRAR = "https://registrar.example.org";
    const PARTNER_TURN = "turns:partner-relay.example.org:443?transport=tcp";

    function invitedRecord(
      relay: { turn?: Array<string>; stun?: Array<string>; registrar?: string },
      overrides: Partial<NewManagedExchange> = {},
    ): RunnableManagedExchangeRecord {
      return managedRecord({
        side: "acceptor",
        exchangeFile: composeManagedDocument(
          { side: "acceptor", linkageTerms },
          webrtcLocatorFromEndpoint({
            channel: "webrtc",
            host: "signaling.example.org",
            relay,
          }),
        ),
        relayRegistrar: REGISTRAR,
        ...ownTurn,
        ...overrides,
      });
    }

    function exported(record: RunnableManagedExchangeRecord) {
      const composed = composeManagedCronExport(record);
      const connection = parseExchangeSpec(
        parseSensitiveYaml(composed.config.text, "exported alcove.yaml"),
      ).connection;
      if (connection.channel !== "webrtc") throw new Error("expected webrtc");
      return {
        connection,
        text: composed.config.text,
        key: KeyFileSchema.parse(JSON.parse(composed.key.text)),
      };
    }

    test("writes the registrar, the own TURN url, and the invitation's relay whole", () => {
      const relay = {
        turn: [PARTNER_TURN, DEFAULT_TURN],
        stun: ["stun:stun.example.org:3478"],
        registrar: DEFAULT_REGISTRAR,
      };
      const { connection, text, key } = exported(
        invitedRecord(relay, { relayRegistrationPendingSince: PENDING_SINCE }),
      );
      expect(connection.relayRegistrar).toEqual(REGISTRAR);
      expect(connection.turn).toEqual([{ url: OWN_TURN }]);
      expect(connection.invitationRelay).toEqual(relay);
      expect(text).toContain(`registrar: ${DEFAULT_REGISTRAR}`);
      expect(selectRunRelay(connection).turn).toEqual([
        { source: "own", url: OWN_TURN },
        { source: "invitation", url: PARTNER_TURN },
        { source: "invitation", url: DEFAULT_TURN },
      ]);
      expect(key.relayRegistrationPendingSince).toBe(PENDING_SINCE);
    });

    test("one naming only the default relay keeps it and its registrar", () => {
      const relay = { turn: [DEFAULT_TURN], registrar: DEFAULT_REGISTRAR };
      const { connection } = exported(invitedRecord(relay));
      expect(connection.invitationRelay).toEqual(relay);
      expect(connection.relayRegistrar).toEqual(REGISTRAR);
    });

    test("an invitation relay naming no registrar is written as named", () => {
      const { connection } = exported(invitedRecord({ turn: [PARTNER_TURN] }));
      expect(connection.invitationRelay).toEqual({ turn: [PARTNER_TURN] });
      expect(connection.relayRegistrar).toEqual(REGISTRAR);
    });

    test("a re-invite's pending registration is refused as for any enrolled record", () => {
      const record: RunnableManagedExchangeRecord = {
        ...invitedRecord({ turn: [PARTNER_TURN] }),
        relayRegistrationPendingSince: PENDING_SINCE,
        relayRegistrationPendingReason: "reinvite",
      };
      expect(() => composeManagedCronExport(record)).toThrow(
        "This exchange's re-invite replaced its shared secret",
      );
    });

    test("is refused where the exchange names no TURN url, as any enrolled record is", () => {
      expect(() =>
        composeManagedCronExport(
          invitedRecord({ turn: [PARTNER_TURN] }, { ownRelay: undefined }),
        ),
      ).toThrow("but this exchange names no TURN url");
    });
  });
});

describe("the exchange's own relay settings", () => {
  const OWN_TURN = "turns:relay.example.org:443?transport=tcp";
  const OWN_STUN = "stun:stun.example.org:3478";
  const OWN_WEBSOCKET = "wss://relay.example.org/relay";
  const DEFAULT_TURN = "turns:turn.site.example.org:443?transport=tcp";
  const DEFAULT_WEBSOCKET = "wss://relay.site.example.org/";
  const DEFAULT_REGISTRAR = "https://registrar.site.example.org";

  const DEFAULT_STUN = "stun:turn.site.example.org:3478";

  function siteRelay(
    kind: "on" | "opt-in",
    stunUrl?: string,
  ): () => DefaultRelayBuild {
    return () => ({
      kind,
      relay: {
        turnUrl: DEFAULT_TURN,
        websocketUrl: DEFAULT_WEBSOCKET,
        registrarUrl: DEFAULT_REGISTRAR,
        ...(stunUrl !== undefined && { stunUrl }),
      },
    });
  }

  function exported(
    record: RunnableManagedExchangeRecord,
    build?: () => DefaultRelayBuild,
  ) {
    const composed = composeManagedCronExport(record, build);
    const { connection } = parseExchangeSpec(
      parseSensitiveYaml(composed.config.text, "exported alcove.yaml"),
    );
    if (connection.channel !== "webrtc") throw new Error("expected webrtc");
    return { connection, leavesOut: composed.leavesOutDefaultRelay };
  }

  function invitedBy(relay: {
    turn?: Array<string>;
    stun?: Array<string>;
    registrar?: string;
  }): Pick<NewManagedExchange, "exchangeFile" | "side"> {
    return {
      side: "acceptor",
      exchangeFile: composeManagedExchangeFile({
        connection: { ...webrtcLocator, relay },
        linkageTerms,
      }),
    };
  }

  test("are written before the invitation's, the provider's key first and no credential", () => {
    const invitation = {
      turn: ["turns:partner.example.org:443"],
      stun: ["stun:partner.example.org:3478"],
    };
    const { connection } = exported(
      managedRecord({
        ...invitedBy(invitation),
        ownRelay: {
          turn: [OWN_TURN],
          stun: [OWN_STUN],
          websocket: OWN_WEBSOCKET,
          provider: { provider: "cloudflare", keyId: "key-1" },
        },
      }),
    );
    expect(connection.turn).toEqual([
      {
        provider: "cloudflare",
        keyId: "key-1",
        apiToken: "@./cloudflare-api-token.txt",
      },
      { url: OWN_TURN },
    ]);
    expect(connection.stun).toEqual([OWN_STUN]);
    expect(connection.websocketRelay).toBe(OWN_WEBSOCKET);
    expect(connection.invitationRelay).toEqual(invitation);
    const run = selectRunRelay(connection);
    expect(run.turn?.[0]).toEqual({ source: "own", url: OWN_TURN });
    expect(run.stun?.[0]).toBe(OWN_STUN);
  });

  test("a url a credential may be written in is refused, and never repeated", () => {
    const record = managedRecord({
      ownRelay: { turn: ["turn:pw=hidden.example.org:3478"], stun: [] },
    });
    expect(() => composeManagedCronExport(record)).toThrow(
      /^This exchange cannot be exported for the command line: a url in the TURN server urls under Connection settings (?!.*hidden).* Correct it under Connection settings and save, then export again\.$/,
    );
  });

  test("an imported file's options are written back", () => {
    const base = newExchange();
    if (base.exchangeFile.connection.channel !== "webrtc")
      throw new Error("expected webrtc");
    const options = { peerTimeoutMs: 120_000 };
    const { connection } = exported(
      managedRecord({
        exchangeFile: {
          ...base.exchangeFile,
          connection: { ...base.exchangeFile.connection, options },
        },
      }),
    );
    expect(connection.options).toEqual(options);
  });

  test.each<[string, "on" | "opt-in", Partial<NewManagedExchange>, boolean]>([
    ["the build turns it on", "on", {}, true],
    ["the exchange turns it on", "opt-in", { defaultRelayOn: true }, true],
    ["the exchange leaves it off", "opt-in", {}, false],
  ])(
    "this site's relay stays out of the file where %s, and the export says whether a run here uses it",
    (_case, kind, overrides, leavesOut) => {
      const { connection, leavesOut: said } = exported(
        managedRecord(overrides),
        siteRelay(kind),
      );
      expect(connection).not.toHaveProperty("turn");
      expect(connection).not.toHaveProperty("websocketRelay");
      expect(said).toBe(leavesOut);
    },
  );

  test("the allowed relays that leave this site's relay out of a run here leave nothing to say", () => {
    const { leavesOut } = exported(
      managedRecord({
        exchangeFile: composeManagedExchangeFile({
          connection: webrtcLocator,
          linkageTerms,
          allowedRelays: ["relay.example.org"],
        }),
      }),
      siteRelay("on"),
    );
    expect(leavesOut).toBe(false);
  });

  test("this site's relay entered as the exchange's own is left out, since a command-line run cannot enroll there", () => {
    const { connection, leavesOut } = exported(
      managedRecord({
        ownRelay: {
          turn: [DEFAULT_TURN, OWN_TURN],
          stun: [],
          websocket: DEFAULT_WEBSOCKET,
        },
      }),
      siteRelay("opt-in"),
    );
    expect(connection.turn).toEqual([{ url: OWN_TURN }]);
    expect(connection).not.toHaveProperty("websocketRelay");
    expect(leavesOut).toBe(true);
  });

  test.each<[string, string, Array<string>, boolean]>([
    ["this site's", DEFAULT_REGISTRAR, [DEFAULT_TURN, OWN_TURN], false],
    ["another", "https://registrar.example.org", [OWN_TURN], true],
  ])(
    "with a key registered at %s registrar, this site's TURN url is written only for this site's",
    (_case, url, written, leftOut) => {
      const { connection, leavesOut } = exported(
        managedRecord({
          relayRegistrar: { url, exchangeId: "riverbend-q3" },
          ownRelay: { turn: [DEFAULT_TURN, OWN_TURN], stun: [] },
        }),
        siteRelay("opt-in"),
      );
      expect(connection.turn).toEqual(written.map((own) => ({ url: own })));
      expect(leavesOut).toBe(leftOut);
    },
  );

  test.each<[string, Array<string>]>([
    ["first", [DEFAULT_TURN, OWN_TURN]],
    ["last", [OWN_TURN, DEFAULT_TURN]],
  ])(
    "a pair exported and imported back unedited keeps this site's relay, listed %s",
    (_case, turn) => {
      const stored = managedRecord({
        ownRelay: { turn, stun: [], websocket: DEFAULT_WEBSOCKET },
      });
      const files = composeManagedCronExport(stored, siteRelay("opt-in"));
      expect(files.config.text).not.toContain(DEFAULT_TURN);

      const replaced = applyManagedExchangeImportReplace(
        stored,
        readManagedCommandLinePair(files.config.text, files.key.text),
        "command-line",
        siteRelay("opt-in"),
      );

      expect(replaced.ownRelay).toEqual(stored.ownRelay);
    },
  );

  test("this site's WebSocket relay url, named without its TURN url, is left out and said so, since runs here use it", () => {
    const { connection, leavesOut } = exported(
      managedRecord({
        ownRelay: {
          turn: [OWN_TURN],
          stun: [],
          websocket: DEFAULT_WEBSOCKET,
        },
      }),
      siteRelay("opt-in"),
    );
    expect(connection).not.toHaveProperty("websocketRelay");
    expect(leavesOut).toBe(true);
  });

  test.each<[string, Partial<NewManagedExchange>]>([
    [
      "both its urls are named and the allowed relays leave them out",
      {
        exchangeFile: composeManagedExchangeFile({
          connection: webrtcLocator,
          linkageTerms,
          allowedRelays: ["relay.example.org"],
        }),
        ownRelay: {
          turn: [DEFAULT_TURN, OWN_TURN],
          stun: [],
          websocket: DEFAULT_WEBSOCKET,
        },
      },
    ],
  ])(
    "this site's relay is left out where no run here uses it either: %s",
    (_case, fields) => {
      const { connection, leavesOut } = exported(
        managedRecord({
          relayRegistrar: {
            url: "https://registrar.example.org",
            exchangeId: "riverbend-q3",
          },
          ...fields,
        }),
        siteRelay("opt-in"),
      );
      expect(connection.turn).toEqual([{ url: OWN_TURN }]);
      expect(connection).not.toHaveProperty("websocketRelay");
      expect(leavesOut).toBe(false);
    },
  );

  test("a key registered at another registrar is refused where this site's is the only TURN url, naming both ways past it", () => {
    const record = managedRecord({
      relayRegistrar: {
        url: "https://registrar.example.org",
        exchangeId: "riverbend-q3",
      },
      ownRelay: { turn: [DEFAULT_TURN], stun: [] },
    });
    expect(() => composeManagedCronExport(record, siteRelay("opt-in"))).toThrow(
      "names no TURN url to write there. Add your relay's TURN url under " +
        "Connection settings on this exchange's page, or stop registering " +
        "under Relay registration, then export again.",
    );
  });

  test.each<[string, OwnRelay, OwnRelay | undefined, OwnRelay | undefined]>([
    [
      "its urls beside others",
      {
        turn: [DEFAULT_TURN, OWN_TURN],
        stun: [DEFAULT_STUN, OWN_STUN],
        websocket: DEFAULT_WEBSOCKET,
      },
      { turn: [OWN_TURN], stun: [OWN_STUN] },
      { turn: [OWN_TURN], stun: [OWN_STUN] },
    ],
    [
      "the only urls",
      {
        turn: [DEFAULT_TURN],
        stun: [DEFAULT_STUN],
        websocket: DEFAULT_WEBSOCKET,
      },
      undefined,
      undefined,
    ],
    [
      "its urls, the others kept with every kind the file names none of",
      {
        turn: [OWN_TURN, DEFAULT_TURN],
        stun: [OWN_STUN],
        websocket: DEFAULT_WEBSOCKET,
      },
      undefined,
      { turn: [OWN_TURN], stun: [OWN_STUN] },
    ],
  ])(
    "this site's relay, written to the file and deleted there, goes on a replace: %s",
    (_case, ownRelay, named, expected) => {
      const build = siteRelay("opt-in", DEFAULT_STUN);
      const stored = managedRecord({
        relayRegistrar: { url: DEFAULT_REGISTRAR, exchangeId: "riverbend-q3" },
        ownRelay,
      });
      const written = composeManagedCronExport(stored, build).config.text;
      expect(written).toContain(DEFAULT_TURN);
      expect(written).toContain(DEFAULT_WEBSOCKET);

      expect(
        applyManagedExchangeImportReplace(
          stored,
          managedRecord({ ownRelay: named }),
          "command-line",
          build,
        ).ownRelay,
      ).toEqual(expected);
    },
  );

  test("a pair naming as many TURN urls as one list takes leaves this site's out", () => {
    const named = Array.from(
      { length: MAX_RELAY_URLS },
      (_, index) => `turn:relay-${index}.example.org`,
    );
    const stored = managedRecord({
      ownRelay: { turn: [DEFAULT_TURN, OWN_TURN], stun: [] },
    });
    const files = composeManagedCronExport(
      managedRecord({ ownRelay: { turn: named, stun: [] } }),
      siteRelay("opt-in"),
    );

    const replaced = applyManagedExchangeImportReplace(
      stored,
      readManagedCommandLinePair(files.config.text, files.key.text),
      "command-line",
      siteRelay("opt-in"),
    );

    expect(replaced.ownRelay?.turn).toEqual(named);
  });

  test("this site's relay stays where the invitation names it with its registrar", () => {
    const relay = { turn: [DEFAULT_TURN], registrar: DEFAULT_REGISTRAR };
    const { connection } = exported(
      managedRecord({
        ...invitedBy(relay),
        ownRelay: { turn: [DEFAULT_TURN], stun: [] },
      }),
      siteRelay("opt-in"),
    );
    expect(connection.turn).toEqual([{ url: DEFAULT_TURN }]);
    expect(connection.invitationRelay).toEqual(relay);
    expect(runEnrollsAtInvitationRegistrar(connection)).toBe(true);
  });
});

describe("a record a relay url holds", () => {
  const REFUSED_STUN = "stun:a.org:3478,https://relay.example.org";

  /** A stored record holding `REFUSED_STUN` in `setting`, as a build before
   * the comma split could store it. */
  function heldRecord(
    setting: "own-relay" | "invitation-relay",
  ): RunnableManagedExchangeRecord {
    const record = managedRecord();
    if (setting === "own-relay")
      return { ...record, ownRelay: { turn: [], stun: [REFUSED_STUN] } };
    const connection = record.exchangeFile.connection as WebRTCConnectionConfig;
    return {
      ...record,
      exchangeFile: {
        ...record.exchangeFile,
        connection: {
          ...connection,
          invitationRelay: { stun: [REFUSED_STUN] },
        },
      },
    };
  }

  test.each(["own-relay", "invitation-relay"] as const)(
    "is refused for the command line, both halves (%s)",
    (setting) => {
      const record = heldRecord(setting);
      expect(managedRelayUrlHold(record)?.setting).toBe(setting);
      expect(() => composeManagedCronExport(record)).toThrow(
        ManagedRelayUrlHeldError,
      );
      expect(() => composeManagedCronExportConfig(record)).toThrow(
        "cannot be exported for the command line",
      );
    },
  );
});
