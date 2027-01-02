import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import {
  EXCHANGE_FILE_VERSION_POLICY,
  atLowestExchangeFileVersion,
  parseExchangeSpec,
} from "@alcove/exchange-file/exchangeSpec";
import {
  assembleExchangeSpec,
  connectionFromLocator,
} from "@alcove/exchange-file/exchangeFile";
import {
  snakeizeKey,
  snakeizeKeys,
} from "@alcove/document-schema/camelizeKeys";
import { buildKeyStrings } from "@alcove/standardization/standardization";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { parseSensitiveYaml } from "@alcove/document-schema/sensitiveFile";

import { stringify as stringifyYaml } from "yaml";

import { ZodError } from "zod";

import {
  ManagedConfigurationRefusedError,
  ManagedImportSigningIdentityNeededError,
  readManagedCommandLineConfiguration,
  readManagedCommandLinePair,
} from "@psi/managed/managedCommandLineImport";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  channelThisAppDoesNotRun,
  documentPartsThisAppDoesNotRun,
  runnableManagedExchange,
  runnableManagedExchangeOrRefuse,
} from "@psi/managed/managedExchangeRecord";
import {
  composeManagedCronExport,
  composeManagedCronExportConfig,
} from "@psi/managed/managedCronExport";
import { applyManagedExchangeLocalEdits } from "@psi/managed/managedRecordLocalEdits";
import { managedImportFileKind } from "@psi/managed/managedExchangeImport";
import { prepareManagedRerunExchange } from "@psi/managed/managedPreparedExchange";

import {
  encodeManagedExchangeArtifact,
  importManagedExchangeArtifact,
  serializeManagedExchangeArtifact,
} from "@psi/managed/managedExchangeArtifact";
import { heldSettingsNotice } from "@recurring/managedConfigurationModel";
import { savedExchangeRow } from "@recurring/savedExchangesModel";

import type {
  ExchangeLocator,
  WebRTCExchangeLocator,
} from "@alcove/exchange-file/exchangeFile";
import type {
  FileSyncOptions,
  SFTPConnectionConfig,
  WebRTCConnectionConfig,
} from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";

// Reading a command-line alcove.yaml back as a configuration-only record: what
// the app accepts, what it refuses and in whose words, that an unedited import
// and re-export is the same document, and that what lands holds no secret and so
// runs nowhere here.

const linkageTerms = getDefaultLinkageTerms("County Health Dept");

const webrtcLocator: WebRTCExchangeLocator = {
  channel: "webrtc",
  host: "signaling.example.org",
  port: 3000,
  path: "/api/",
};

/** The document the app itself composes, which is what its own command-line
 * export writes. */
function composedDocument(
  overrides: Partial<Parameters<typeof composeManagedExchangeFile>[0]> = {},
): ExchangeSpec {
  return composeManagedExchangeFile({
    connection: webrtcLocator,
    linkageTerms,
    ...overrides,
  });
}

function newExchange(
  overrides: Partial<NewManagedExchange> = {},
): NewManagedExchange {
  return {
    label: "Riverbend quarterly",
    exchangeFile: composedDocument(),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    ...overrides,
  };
}

/** The `alcove.yaml` text the app's own command-line export writes for a
 * record: the file an operator brings back. */
function exportedConfigText(overrides: Partial<NewManagedExchange> = {}) {
  return composeManagedCronExport(
    runnableManagedExchangeOrRefuse(
      buildManagedExchangeRecord(newExchange(overrides)),
    ),
  ).config.text;
}

/** A configuration file in the snake_case the CLI reads, stating its format
 * version as every writer does, so an export of it is compared field for
 * field. */
function configText(document: unknown): string {
  return stringifyYaml(
    snakeizeKeys(atLowestExchangeFileVersion(document as ExchangeSpec)),
  );
}

/** The document a hand-written file holds: the composed one plus the two fields
 * the export injects, since that is what a file on disk looks like. */
function commandLineDocument(overrides: Record<string, unknown> = {}) {
  const composed = composedDocument();
  return {
    ...composed,
    connection: { ...composed.connection, role: "acceptor" },
    ...overrides,
  };
}

/** A hand-written file holding one key spelled exactly as the operator wrote it,
 * at the document, the connection, or the connection's server block. The other
 * fixtures pass through the snake_case rewrite {@link configText} applies, which
 * would respell the key before the import ever read it. */
function configTextHoldingKey(
  key: string,
  block: "document" | "connection" | "server",
): string {
  const document = snakeizeKeys(commandLineDocument()) as Record<
    string,
    unknown
  >;
  const connection = document.connection as Record<string, unknown>;
  const line = { [key]: "hand-edited line" };
  if (block === "document") return stringifyYaml({ ...document, ...line });
  if (block === "connection")
    return stringifyYaml({
      ...document,
      connection: { ...connection, ...line },
    });
  return stringifyYaml({
    ...document,
    connection: {
      ...connection,
      server: { ...(connection.server as Record<string, unknown>), ...line },
    },
  });
}

/** The refusal a file meets, failing the test if it was accepted instead. */
function refusal(source: string): string {
  try {
    readManagedCommandLineConfiguration(source);
  } catch (error) {
    if (error instanceof ManagedConfigurationRefusedError) return error.message;
    throw error;
  }
  throw new Error("the import accepted a configuration it should have refused");
}

describe("accepting a command-line configuration", () => {
  test("the app's own exported alcove.yaml imports back", () => {
    const record = readManagedCommandLineConfiguration(exportedConfigText());

    expect(record.side).toBe("inviter");
    expect(record.exchangeFile.linkageTerms).toEqual(linkageTerms);
    expect(record.exchangeFile.connection.channel).toBe("webrtc");
  });

  test("a hand-written file's role becomes the record's side, off the document", () => {
    const record = readManagedCommandLineConfiguration(
      configText(commandLineDocument()),
    );

    expect(record.side).toBe("acceptor");
    expect(record.exchangeFile.connection).not.toHaveProperty("role");
  });

  test("the max-age policy is read as a local field, and the block dropped", () => {
    const record = readManagedCommandLineConfiguration(
      exportedConfigText({ tokenMaxAgeDays: 90 }),
    );

    expect(record.tokenMaxAgeDays).toBe(90);
    expect(record.exchangeFile.authentication).toBeUndefined();
  });

  test("what lands holds no secret, so it is not runnable", () => {
    const record = readManagedCommandLineConfiguration(exportedConfigText());

    expect(record.sharedSecret).toBeUndefined();
    expect(runnableManagedExchange(record)).toBe(false);
    expect(record.expires).toBeUndefined();
    expect(record.schedule).toBeUndefined();
    expect(record.lastRun).toBeUndefined();
  });
});

const sftpLocator: ExchangeLocator = {
  channel: "sftp",
  host: "sftp.example.org",
  port: 2222,
  path: "/exchange",
  options: { pollIntervalMs: 5000 },
};

const filedropLocator: ExchangeLocator = {
  channel: "filedrop",
  inboundPath: "/srv/exchange/inbound",
  outboundPath: "/srv/exchange/outbound",
  options: {
    retainFiles: true,
    timestampInFilename: true,
    locklessRendezvous: true,
  },
};

/** A value for every option of a file-sync connection. */
const FILE_SYNC_OPTIONS = {
  peerTimeoutMs: 60_000,
  inactivityTimeoutMs: 60_000,
  serverConnectTimeoutMs: 10_000,
  maxReconnectAttempts: 5,
  pollIntervalMs: 2_000,
  retainFiles: true,
  ignoreFilesOlderThanMs: 7_200_000,
  timestampInFilename: true,
  locklessRendezvous: true,
  peerId: "county",
  connectionPerPoll: true,
  writeWithoutRenaming: true,
} satisfies Required<FileSyncOptions>;

/** A hand-written file's document on a channel this app does not run: the
 * credential-free connection its locator expands to, with the SFTP username an
 * operator fills in, and no `role`, which neither channel has. */
function documentOn(
  locator: ExchangeLocator,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const connection = connectionFromLocator(locator);
  return {
    ...assembleExchangeSpec({
      connection:
        connection.channel === "sftp"
          ? {
              ...connection,
              server: { ...connection.server, username: "exchange_operator" },
            }
          : connection,
      linkageTerms,
    }),
    ...overrides,
  };
}

/** The same document with one line added under its `connection.server` block. */
function sftpDocumentWithServerLine(line: Record<string, unknown>) {
  const document = documentOn(sftpLocator);
  const connection = document.connection as SFTPConnectionConfig;
  return {
    ...document,
    connection: { ...connection, server: { ...connection.server, ...line } },
  };
}

describe("accepting a configuration on a channel this app does not run", () => {
  test.each([
    ["sftp", sftpLocator],
    ["filedrop", filedropLocator],
  ] as const)(
    "a %s configuration imports as a configuration only, with no side",
    (channel, locator) => {
      const record = readManagedCommandLineConfiguration(
        configText(documentOn(locator)),
      );

      expect(record.exchangeFile.connection.channel).toBe(channel);
      expect(record.side).toBeUndefined();
      expect(record.sharedSecret).toBeUndefined();
      expect(runnableManagedExchange(record)).toBe(false);
    },
  );

  describe.each([
    ["sftp", sftpLocator],
    ["filedrop", filedropLocator],
  ] as const)("a %s file's connection options", (_channel, locator) => {
    test.each(Object.entries(FILE_SYNC_OPTIONS))(
      "%s is kept unchanged, and the notice names connection.options",
      (option, value) => {
        const document = documentOn(locator);
        const options = { ...filedropLocator.options, [option]: value };
        const record = readManagedCommandLineConfiguration(
          configText({
            ...document,
            connection: { ...(document.connection as object), options },
          }),
        );

        expect(record.exchangeFile.connection).toMatchObject({ options });
        expect(heldSettingsNotice(record)).toContain("connection.options");
      },
    );
  });

  test("an sftp file's provider options are kept unchanged, and the notice names them", () => {
    const document = documentOn(sftpLocator);
    const providerOptions = { algorithms: { cipher: ["aes256-gcm"] } };
    const record = readManagedCommandLineConfiguration(
      configText({
        ...document,
        connection: { ...(document.connection as object), providerOptions },
      }),
    );

    expect(record.exchangeFile.connection).toMatchObject({ providerOptions });
    expect(heldSettingsNotice(record)).toContain("connection.provider_options");
  });

  test("a role on a connection that has none is refused by name", () => {
    const document = documentOn(sftpLocator);
    const message = refusal(
      configText({
        ...document,
        connection: {
          ...(document.connection as SFTPConnectionConfig),
          role: "acceptor",
        },
      }),
    );

    expect(message).toContain("connection.role");
  });

  test("an SFTP private key named by @path is held as written", () => {
    const privateKey = "@/home/operator/.ssh/exchange_key";
    const record = readManagedCommandLineConfiguration(
      configText(sftpDocumentWithServerLine({ privateKey })),
    );

    const { connection } = record.exchangeFile;
    expect(connection.channel === "sftp" && connection.server.privateKey).toBe(
      privateKey,
    );
  });

  test("an SFTP password written into the file is refused, never echoed", () => {
    const password = "password-not-in-any-message";
    const message = refusal(
      configText(sftpDocumentWithServerLine({ password })),
    );

    expect(message).toContain("connection.server.password");
    expect(message).toContain("write the setting as @");
    expect(message).not.toContain(password);
  });

  test.each([
    ["private_key", { privateKey: "-----BEGIN OPENSSH PRIVATE KEY-----" }],
    [
      "private_key_passphrase",
      { privateKey: "@/keys/exchange_key", privateKeyPassphrase: "words" },
    ],
  ])("an SFTP %s written into the file is refused by name", (field, line) => {
    const message = refusal(configText(sftpDocumentWithServerLine(line)));

    expect(message).toContain(`connection.server.${field}`);
    for (const value of Object.values(line))
      if (!value.startsWith("@")) expect(message).not.toContain(value);
  });

  test("an SFTP host-key pin and keyboard_interactive are held as written", () => {
    const hostKeyFingerprint = [`SHA256:${"A".repeat(43)}`, "@/pins/second"];
    const record = readManagedCommandLineConfiguration(
      configText(
        sftpDocumentWithServerLine({
          password: "@/secrets/sftp-password",
          keyboardInteractive: true,
          hostKeyFingerprint,
        }),
      ),
    );

    const { connection } = record.exchangeFile;
    if (connection.channel !== "sftp") throw new Error("not an sftp record");
    expect(connection.server.hostKeyFingerprint).toEqual(hostKeyFingerprint);
    expect(connection.server.keyboardInteractive).toBe(true);
  });

  test("a provisioning endpoint and provider options are held with @path credentials", () => {
    const document = sftpDocumentWithServerLine({
      provision: {
        host: "wake.example.org",
        auth: { bearer: "@/secrets/wake.bearer" },
      },
    });
    const record = readManagedCommandLineConfiguration(
      configText({
        ...document,
        connection: {
          ...document.connection,
          providerOptions: {
            readyTimeout: 20000,
            passphrase: "@/secrets/key.passphrase",
          },
        },
      }),
    );

    const { connection } = record.exchangeFile;
    if (connection.channel !== "sftp") throw new Error("not an sftp record");
    expect(connection.server.provision?.auth?.bearer).toBe(
      "@/secrets/wake.bearer",
    );
    expect(connection.providerOptions).toEqual({
      readyTimeout: 20000,
      passphrase: "@/secrets/key.passphrase",
    });
  });

  test("a literal credential in provisioning auth or a provider option is refused", () => {
    const secrets = ["bearer-not-echoed", "option-not-echoed"];
    const document = sftpDocumentWithServerLine({
      provision: { host: "wake.example.org", auth: { bearer: secrets[0] } },
    });
    const message = refusal(
      configText({
        ...document,
        connection: {
          ...document.connection,
          providerOptions: { password: secrets[1] },
        },
      }),
    );

    expect(message).toContain(
      "connection.provider_options.password, " +
        "connection.server.provision.auth.bearer",
    );
    for (const secret of secrets) expect(message).not.toContain(secret);
  });

  test.each(["password", "passphrase", "privateKey", "private_key"])(
    "a literal %s under provider options is refused by name",
    (key) => {
      const document = sftpDocumentWithServerLine({});
      const message = refusal(
        configText({
          ...document,
          connection: {
            ...document.connection,
            providerOptions: {
              algorithms: { cipher: ["aes256-gcm@openssh.com"] },
              [key]: "option-not-echoed",
            },
          },
        }),
      );

      expect(message).toContain(`connection.provider_options.${key}`);
      expect(message).not.toContain("connection.provider_options.algorithms");
      expect(message).not.toContain("option-not-echoed");
    },
  );

  test.each([
    { case: "a numeric password", options: { password: 482915 } },
    { case: "a boolean passphrase", options: { passphrase: true } },
  ])("$case under provider options is refused by name", ({ options }) => {
    const [[key, value]] = Object.entries(options);
    const document = sftpDocumentWithServerLine({});
    const source = configText({
      ...document,
      connection: { ...document.connection, providerOptions: options },
    });
    expect(source).toContain(`${key}: ${String(value)}\n`);

    const message = refusal(source);

    expect(message).toContain(`connection.provider_options.${key}`);
    expect(message).not.toContain(String(value));
  });

  test.each([
    ["password:x1y2z3", "password:"],
    ["PassPhrase :x1y2z3", "PassPhrase :"],
    ["private_key:x1y2z3:more", "private_key:"],
    ["privateKey: x1y2z3", "privateKey:"],
  ])(
    "a provider option named %s is refused by its part up to the colon",
    (key, shown) => {
      const document = sftpDocumentWithServerLine({});
      for (const value of [null, true, "v7w8", "@/keys/option", { a: "v7w8" }])
        for (const providerOptions of [
          { [key]: value },
          { algorithms: { [key]: value } },
        ]) {
          const message = refusal(
            stringifyYaml({
              ...(snakeizeKeys(document) as Record<string, unknown>),
              connection: {
                ...(snakeizeKeys(document.connection) as object),
                provider_options: providerOptions,
              },
            }),
          );

          expect(message).toContain(shown);
          expect(message).toContain("connection.provider_options.");
          expect(message).not.toMatch(/x1y2z3|v7w8|more/);
        }
    },
  );

  test("a provider option whose part before a colon names no credential is held", () => {
    const document = sftpDocumentWithServerLine({});
    const providerOptions = { "cipher:password": "aes256-gcm@openssh.com" };

    const record = readManagedCommandLineConfiguration(
      configText({
        ...document,
        connection: { ...document.connection, providerOptions },
      }),
    );

    expect(record.exchangeFile.connection).toMatchObject({ providerOptions });
  });

  test("a credential key in another case or nested deeper is refused by its path", () => {
    const document = sftpDocumentWithServerLine({});
    const message = refusal(
      configText({
        ...document,
        connection: {
          ...document.connection,
          providerOptions: {
            Password: "upper-not-echoed",
            algorithms: {
              cipher: ["aes256-gcm@openssh.com"],
              password: "nested-not-echoed",
            },
          },
        },
      }),
    );

    expect(message).toContain(
      "connection.provider_options.Password, " +
        "connection.provider_options.algorithms.password",
    );
    expect(message).not.toContain(
      "connection.provider_options.algorithms.cipher",
    );
    expect(message).not.toContain("upper-not-echoed");
    expect(message).not.toContain("nested-not-echoed");
  });

  test("an @path under a respelled or nested credential key is held", () => {
    const providerOptions = {
      PASSPHRASE: "@/secrets/key.passphrase",
      algorithms: {
        cipher: ["aes256-gcm@openssh.com"],
        password: "@/secrets/nested.password",
      },
    };
    const document = sftpDocumentWithServerLine({});
    const record = readManagedCommandLineConfiguration(
      configText({
        ...document,
        connection: { ...document.connection, providerOptions },
      }),
    );

    const { connection } = record.exchangeFile;
    if (connection.channel !== "sftp") throw new Error("not an sftp record");
    expect(connection.providerOptions).toEqual(providerOptions);
  });

  test("a literal cipher option is held and comes back unchanged on export", () => {
    const providerOptions = {
      algorithms: { cipher: ["aes256-gcm@openssh.com", "aes128-ctr"] },
      keepaliveInterval: 10000,
    };
    const document = sftpDocumentWithServerLine({
      password: "@/secrets/sftp-password",
    });
    const source = configText({
      ...document,
      connection: { ...document.connection, providerOptions },
    });

    const record = readManagedCommandLineConfiguration(source);
    const { connection } = record.exchangeFile;
    if (connection.channel !== "sftp") throw new Error("not an sftp record");
    expect(connection.providerOptions).toEqual(providerOptions);

    const reexported = parseExchangeSpec(
      parseSensitiveYaml(
        composeManagedCronExportConfig(record).config.text,
        "re-export",
      ),
    );
    expect(reexported).toEqual(
      parseExchangeSpec(parseSensitiveYaml(source, "import")),
    );
  });

  /** A hand-written SFTP file whose `provider_options` is `written`, as YAML
   * text, since a tag is lost in a parsed value. */
  function sftpFileWithOptions(written: string): string {
    const source = configText(sftpDocumentWithServerLine({}));
    const edited = source.replace(
      /^connection:\n/m,
      `connection:\n  provider_options: ${written}\n`,
    );
    expect(edited).not.toBe(source);
    return edited;
  }

  const KEY_TEXT = JSON.stringify({ sharedSecret: generateSharedSecret() });
  const BOTH_IMPORTS: Array<[string, (source: string) => unknown]> = [
    ["the import of the file alone", readManagedCommandLineConfiguration],
    [
      "the import with its key file",
      (source) => readManagedCommandLinePair(source, KEY_TEXT),
    ],
  ];

  describe.each(BOTH_IMPORTS)("%s", (_leg, read) => {
    test.each([
      ["{algorithms: !!omap [password: x1y2z3]}", ".algorithms"],
      ["{algorithms: !!set {x1y2z3}}", ".algorithms"],
      ["{a: [1, {b: !!omap [c: x1y2z3]}]}", ".a.b"],
      ['{"a:x1y2z3": !!set {x1y2z3}}', ".a:"],
      ["!!omap [password: x1y2z3]", ""],
      ["!!set {x1y2z3}", ""],
    ])("refuses the provider options %s by name", (written, shown) => {
      let refused: unknown;
      try {
        read(sftpFileWithOptions(written));
      } catch (error) {
        refused = error;
      }

      expect(refused).toBeInstanceOf(ManagedConfigurationRefusedError);
      expect((refused as Error).message).toBe(
        "This configuration holds an ordered map or a set (!!omap or " +
          "!!set), which this app does not keep: " +
          `connection.provider_options${shown}. Write each as a plain map ` +
          "or list and import it again.",
      );
    });
  });

  test("an ordered map under a credential key is refused as a credential", () => {
    expect(
      refusal(sftpFileWithOptions("{password: !!omap [a: x1y2z3]}")),
    ).toContain(
      "writes a credential into the file itself: " +
        "connection.provider_options.password.",
    );
  });

  test.each([
    [
      "a date",
      "{readyTimeout: !!timestamp 2020-01-01}",
      { readyTimeout: "2020-01-01T00:00:00.000Z" },
    ],
    [
      "binary data",
      "{readyTimeout: !!binary AQID}",
      { readyTimeout: [1, 2, 3] },
    ],
  ])("%s written with a tag is held and exported", (_kind, written, again) => {
    const record = readManagedCommandLineConfiguration(
      sftpFileWithOptions(written),
    );

    expect(
      parseSensitiveYaml(
        composeManagedCronExportConfig(record).config.text,
        "re-export",
      ),
    ).toMatchObject({ connection: { provider_options: again } });
  });

  test.each(["password", "passphrase"])(
    "a date or binary data under %s is refused as a credential",
    (key) => {
      for (const value of ["!!timestamp 2020-01-01", "!!binary AQID"])
        expect(refusal(sftpFileWithOptions(`{${key}: ${value}}`))).toContain(
          "writes a credential into the file itself: " +
            `connection.provider_options.${key}.`,
        );
    },
  );

  test("a key outside the schema under an SFTP server block is refused, not trimmed", () => {
    const message = refusal(
      stringifyYaml(
        snakeizeKeys(sftpDocumentWithServerLine({ mysteryKey: "a line" })),
      ),
    );

    expect(message).toContain("server.mystery_key");
  });
});

describe("refusing what this app cannot hold", () => {
  test("a credential-bearing connection names the fields, never their values", () => {
    const credential = "peerjs-key-not-in-any-message";
    const message = refusal(
      configText(
        commandLineDocument({
          connection: {
            ...connectionFromLocator(webrtcLocator),
            role: "inviter",
            server: { host: "signaling.example.org", key: credential },
          },
        }),
      ),
    );

    expect(message).toContain("server.key");
    expect(message).not.toContain(credential);
  });

  test("a shared secret in the file is refused: the key file is not imported", () => {
    const secret = generateSharedSecret();
    const message = refusal(
      configText(
        commandLineDocument({ authentication: { sharedSecret: secret } }),
      ),
    );

    expect(message).toContain("shared_secret");
    expect(message).toContain("the key file");
    expect(message).not.toContain(secret);
  });

  test("a connection naming no role is refused rather than guessed", () => {
    const message = refusal(configText(composedDocument()));

    expect(message).toContain("role: inviter");
    expect(message).toContain("role: acceptor");
  });

  test("bytes that are not YAML at all are refused", () => {
    expect(() => readManagedCommandLineConfiguration("\tnot: [yaml")).toThrow();
  });

  test("a document off the exchange-file schema names the lines to fix", () => {
    const message = refusal(
      configText(
        commandLineDocument({ linkage_terms: { identity: "no keys here" } }),
      ),
    );

    expect(message).toContain("linkage_terms");
    expect(message).toContain("import it again");
  });

  test.each([
    ['{"hello":1}'],
    ["[1, 2]"],
    ["first_name,last_name"],
    ["version: 1.0.0\nidentity: Agency B"],
  ])("a file with no section of a configuration, %j, is not one", (text) => {
    expect(refusal(text)).toBe(
      "This file is not an Alcove exchange configuration. Check that you " +
        "chose the alcove.yaml this exchange runs under, and import it again.",
    );
  });

  test.each(["connection", "linkage_terms"])(
    "a file with %s alone is named the settings to fix",
    (section) => {
      const document = snakeizeKeys(commandLineDocument()) as Record<
        string,
        unknown
      >;
      const message = refusal(stringifyYaml({ [section]: document[section] }));

      expect(message).toContain(
        "This file is not a valid Alcove configuration.",
      );
      expect(message).toContain(
        section === "connection" ? "linkage_terms" : "connection",
      );
    },
  );

  test.each(["strat", 5])(
    "a provision mode of %j is refused naming start as the only value to set",
    (mode) => {
      expect(
        refusal(
          configText(
            sftpDocumentWithServerLine({
              provision: { mode, host: "provisioner-from-file.example.org" },
            }),
          ),
        ),
      ).toBe(
        "This file is not a valid Alcove configuration. Fix this setting in " +
          "the file and import it again: connection.server.provision.mode. " +
          "Set connection.server.provision.mode to start.",
      );
    },
  );

  test("an sftp server with mode create and no host is refused naming the host, echoing nothing", () => {
    const document = sftpDocumentWithServerLine({
      path: "/relay-path-from-file/",
      provision: {
        mode: "create",
        host: "provisioner-from-file.example.org",
        path: "/provision-path-from-file",
      },
    });
    const { host: _host, ...server } = document.connection.server;
    const message = refusal(
      configText({
        ...document,
        connection: { ...document.connection, server },
      }),
    );

    expect(message).toContain("connection.server.host");
    expect(message).not.toMatch(/from-file/);
  });

  test.each([
    "expected_payload_columns",
    "disclosed_payload_columns",
    "outbound_payload_consent",
  ])("%s at the top level is refused as any unread key is", (key) => {
    const message = refusal(
      configText(commandLineDocument({ [key]: ["age"] })),
    );

    expect(message).toContain(key);
    expect(message).toBe(
      refusal(
        configText(commandLineDocument({ zz_probe_key: ["age"] })),
      ).replace("zz_probe_key", key),
    );
  });

  test("a key with no space after its colon is named up to the colon", () => {
    expect(
      refusal(configText(commandLineDocument({ "password:held_Value": null }))),
    ).toBe(
      "This file is not a valid Alcove configuration. Fix this setting in " +
        "the file and import it again: password:. Put a space after the " +
        "colon, between the setting's name and its value.",
    );
  });

  test("a key outside the schema is named as possibly from a newer version", () => {
    const message = refusal(
      configText(commandLineDocument({ surprise_field: "hand-edited line" })),
    );

    expect(message).toBe(
      "This configuration has a setting this app does not recognize, possibly " +
        "from a newer version of Alcove: surprise_field. Reload this page and " +
        "import it again. If it is refused again, check the spelling of that " +
        "setting in the file.",
    );
  });

  test("several keys outside the schema are named together", () => {
    expect(
      refusal(
        configText(
          commandLineDocument({ surprise_field: 1, another_field: 2 }),
        ),
      ),
    ).toBe(
      "This configuration has settings this app does not recognize, possibly " +
        "from a newer version of Alcove: surprise_field, another_field. " +
        "Reload this page and import it again. If it is refused again, check " +
        "the spelling of those settings in the file.",
    );
  });

  test("a key outside the schema beside an invalid setting gets its own remedy", () => {
    expect(
      refusal(
        configText(
          commandLineDocument({ csvDelimiter: ";;", surprise_field: 1 }),
        ),
      ),
    ).toBe(
      "This file is not a valid Alcove configuration. Fix this setting in " +
        "the file and import it again: csv_delimiter. This configuration has " +
        "a setting this app does not recognize, possibly from a newer version " +
        "of Alcove: surprise_field. Reload this page and import it again. If " +
        "it is refused again, check the spelling of that setting in the file.",
    );
  });

  test("a newer format version is refused as a newer file, by both imports", () => {
    const source = stringifyYaml({
      ...(snakeizeKeys(commandLineDocument()) as Record<string, unknown>),
      format_version: EXCHANGE_FILE_VERSION_POLICY.current + 1,
      surprise_field: "from a newer version",
    });
    const message = refusal(source);

    expect(message).toBe(
      "This configuration was made by a newer version of Alcove than this " +
        "page. Reload this page and import it again.",
    );
    expect(() =>
      readManagedCommandLinePair(
        source,
        JSON.stringify({ sharedSecret: generateSharedSecret() }),
      ),
    ).toThrow(message);
  });

  test("a format version that is not a version is a setting to fix", () => {
    expect(
      refusal(
        stringifyYaml({
          ...(snakeizeKeys(commandLineDocument()) as Record<string, unknown>),
          format_version: "newest",
        }),
      ),
    ).toContain("Fix this setting in the file");
  });

  test("a key outside the schema under a block is named with its block", () => {
    const document = commandLineDocument();
    const message = refusal(
      configText({
        ...document,
        connection: {
          ...(document.connection as WebRTCConnectionConfig),
          secret_sauce: "hand-edited line",
        },
      }),
    );

    expect(message).toContain("connection.secret_sauce");
  });

  test.each(["mysteryKey", "Mystery-Key", "MYSTERY_KEY"])(
    "a top-level key outside the schema is named exactly as written: %s",
    (key) => {
      const message = refusal(configTextHoldingKey(key, "document"));

      expect(message).toContain(key);
      expect(message).not.toContain(snakeizeKey(key));
    },
  );

  test.each(["mysteryKey", "Mystery-Key", "MYSTERY_KEY"])(
    "a key outside the schema under the connection is named as written: %s",
    (key) => {
      const message = refusal(configTextHoldingKey(key, "connection"));

      expect(message).toContain(`connection.${key}`);
      expect(message).not.toContain(snakeizeKey(key));
    },
  );

  test("a webrtc connection stating ice_provision is refused as any unread key is", () => {
    const message = refusal(
      configTextHoldingKey("ice_provision", "connection"),
    );

    expect(message).toContain("connection.ice_provision");
    expect(message).toBe(
      refusal(configTextHoldingKey("zz_probe_key", "connection")).replace(
        "zz_probe_key",
        "ice_provision",
      ),
    );
  });

  test.each([
    ["the webrtc connection", "connection.zz_probe", { zzProbe: 1 }],
    [
      "relay_registrar",
      "connection.relay_registrar.zz_probe",
      {
        turn: [{ url: "turn:relay.example.org:3478" }],
        relayRegistrar: {
          url: "https://registrar.example.org",
          exchangeId: "agency-a",
          zzProbe: 1,
        },
      },
    ],
  ])(
    "an unknown key in %s is refused as one in an sftp connection is",
    (_block, field, lines) => {
      const webrtc = commandLineDocument();
      const sftp = documentOn(sftpLocator);
      const inSftp = refusal(
        configText({
          ...sftp,
          connection: {
            ...(sftp.connection as SFTPConnectionConfig),
            zzProbe: 1,
          },
        }),
      );

      expect(inSftp).toContain("possibly from a newer version");
      expect(
        refusal(
          configText({
            ...webrtc,
            connection: { ...webrtc.connection, ...lines },
          }),
        ),
      ).toBe(inSftp.replace("connection.zz_probe", field));
    },
  );

  test("a misplaced sftp_relay stays a setting to fix, beside a key that is possibly newer", () => {
    const document = commandLineDocument();
    const message = refusal(
      configText({
        ...document,
        connection: {
          ...document.connection,
          sftpRelay: "wss://relay.example.org",
          zzProbe: 1,
        },
      }),
    );

    expect(message).toBe(
      "This file is not a valid Alcove configuration. Fix this setting in " +
        "the file and import it again: connection.sftp_relay. This " +
        "configuration has a setting this app does not recognize, possibly " +
        "from a newer version of Alcove: connection.zz_probe. Reload this " +
        "page and import it again. If it is refused again, check the " +
        "spelling of that setting in the file.",
    );
  });

  test.each(["standardization", "a linkage key"])(
    "an unknown cleaning step in %s is imported, and a run is refused on it",
    (where) => {
      const columns = ["first_name", "last_name", "date_of_birth"];
      const row = {
        first_name: "Ada",
        last_name: "Lovelace",
        date_of_birth: "12/10/1985",
      };
      // The keys these columns can produce, so nothing else refuses the run.
      const terms = getDefaultLinkageTerms(
        "County Health Dept",
        inferMetadata(columns, []),
      );
      const transform = [{ function: "zz_newer_step" }];
      const overrides =
        where === "standardization"
          ? {
              linkageTerms: terms,
              standardization: [
                { output: "first_name", input: "first_name", steps: transform },
              ],
            }
          : {
              linkageTerms: {
                ...terms,
                linkageKeys: terms.linkageKeys.map((key) => ({
                  ...key,
                  elements: key.elements.map((element) => ({
                    ...element,
                    transform,
                  })),
                })),
              },
            };
      const record = readManagedCommandLineConfiguration(
        configText(commandLineDocument(overrides)),
      );

      // A linkage key's step is compiled where the run builds the key.
      expect(() => {
        const prepared = prepareManagedRerunExchange(
          record.exchangeFile,
          [row],
          columns,
        );
        buildKeyStrings(
          prepared.linkageTerms.linkageKeys[0],
          prepared.dataset,
          0,
        );
      }).toThrow(
        where === "standardization"
          ? /unknown standardization function/
          : /cannot run on this version of Alcove/,
      );
    },
  );

  test("a key outside the schema under a nested block is refused, not trimmed", () => {
    // The blocks below the top level strip an unrecognized key on parse, so an
    // import that stored the parse result would hand the command line back a
    // file a line short of the one it read.
    const document = commandLineDocument();
    const message = refusal(
      configText({
        ...document,
        linkageTerms: { ...document.linkageTerms, mysterySetting: "a line" },
      }),
    );

    expect(message).toContain("linkage_terms.mystery_setting");
    expect(message).toContain("import it again");
  });

  test("one setting written in both spellings is refused, naming both lines", () => {
    // The case conversion ahead of the schema reads the two as one key and keeps
    // one of them, so neither the parse nor the document-against-result
    // comparison sees the other go. The refusal names both lines to fix.
    const message = refusal(
      stringifyYaml({
        ...(snakeizeKeys(commandLineDocument()) as Record<string, unknown>),
        retention_disposition: "partner_program",
        retentionDisposition: "other_program",
      }),
    );

    expect(message).toContain("Fix these settings in the file");
    expect(message).toContain("retention_disposition");
    expect(message).toContain("retentionDisposition");
    expect(message).not.toContain("partner_program");
  });

  test("a key_store block is refused by name, and nothing it states is shown", () => {
    const message = refusal(
      stringifyYaml({
        ...(snakeizeKeys(commandLineDocument()) as Record<string, unknown>),
        key_store: {
          backend: "vault",
          address: "https://vault.example.org:8200",
          path: "alcove/agency-b",
          auth: { method: "kubernetes", role: "alcove-agency-b" },
        },
      }),
    );

    expect(message).toContain("key_store");
    expect(message).not.toContain("vault.example.org");
  });

  test("a key outside the schema under the server block is refused, not trimmed", () => {
    const message = refusal(configTextHoldingKey("mysteryKey", "server"));

    expect(message).toContain("server.mysteryKey");
    expect(() =>
      readManagedCommandLineConfiguration(
        configTextHoldingKey("mysteryKey", "server"),
      ),
    ).toThrow(ManagedConfigurationRefusedError);
  });

  /** A webrtc file whose server block holds `password:VALUE`, typed with no
   * space after its colon, in place of `PLACEHOLDER: null`. */
  function serverHolding(line: string, style: "block" | "flow"): string {
    const document = snakeizeKeys(commandLineDocument()) as {
      connection: object;
    };
    const server = { host: "peers.example.org", PLACEHOLDER: null };
    const text = {
      ...document,
      connection: { ...document.connection, server },
    };
    return style === "flow"
      ? JSON.stringify(text).replace('"PLACEHOLDER":null', line)
      : stringifyYaml(text).replace("PLACEHOLDER: null", line);
  }

  test.each([
    ["the flow form", "password:held_passWord", "flow"],
    ["the block form", "password:held_passWord: x", "block"],
    ["an explicit key", "? password:held_passWord", "block"],
  ] as const)(
    "a server key typed with no space after its colon is named up to it, %s",
    (_form, line, style) => {
      const message = refusal(serverHolding(line, style));

      expect(message).toContain("connection.server.password:");
      expect(message).not.toMatch(/held|passWord|pass_word/);
    },
  );

  test("a provider option's key is named up to its colon", () => {
    const document = sftpDocumentWithServerLine({});
    const message = refusal(
      configText({
        ...document,
        connection: {
          ...document.connection,
          providerOptions: {
            "outer:held_passWord": { password: "option-not-echoed" },
          },
        },
      }),
    );

    expect(message).toContain("connection.provider_options.outer:.password");
    expect(message).not.toMatch(/held|passWord|pass_word|option-not-echoed/);
  });

  test("a webrtc server block stating provision is refused naming it", () => {
    const document = commandLineDocument();
    const connection = document.connection as { server: object };
    const message = refusal(
      configText({
        ...document,
        connection: {
          ...connection,
          server: {
            ...connection.server,
            provision: { host: "wake.example.org" },
          },
        },
      }),
    );

    expect(message).toContain(
      "Remove these lines from the connection and import it again: " +
        "server.provision.",
    );
  });

  test("a refused field is named as the file spells it, not as Zod saw it", () => {
    const document = commandLineDocument({ csvDelimiter: ";;" });
    const connection = document.connection as WebRTCConnectionConfig;
    const message = refusal(
      configText({
        ...document,
        connection: {
          ...connection,
          server: { ...connection.server, port: 70_000 },
        },
      }),
    );

    expect(message).toContain("csv_delimiter");
    expect(message).toContain("connection.server.port");
    expect(message).not.toContain("csvDelimiter");
  });

  test("nothing about a refused file is representable as a record", () => {
    expect(() =>
      readManagedCommandLineConfiguration(configText({ connection: {} })),
    ).toThrow();
  });
});

describe("import then export", () => {
  test("re-exporting an unedited import yields an equivalent document", () => {
    const exported = exportedConfigText({ tokenMaxAgeDays: 45 });
    const record = readManagedCommandLineConfiguration(exported);

    const reexported = composeManagedCronExportConfig(record).config.text;

    expect(
      parseExchangeSpec(parseSensitiveYaml(reexported, "re-export")),
    ).toEqual(parseExchangeSpec(parseSensitiveYaml(exported, "export")));
  });

  test("a setting this app holds without an editor survives the round trip", () => {
    // The rule's middle outcome: a setting the app can keep but not edit is
    // written back out as it was read (docs/spec/EXCHANGE_FILE.md, "What a
    // consumer does with a setting it cannot honor"). `retention_disposition` is
    // one -- operator-authored free text a stored document may hold, which no
    // screen here edits.
    const note = "Filed with the program office for seven years.";
    const imported = configText({
      ...commandLineDocument(),
      retentionDisposition: note,
    });
    const record = readManagedCommandLineConfiguration(imported);

    expect(record.exchangeFile.retentionDisposition).toBe(note);
    const reexported = parseExchangeSpec(
      parseSensitiveYaml(
        composeManagedCronExportConfig(record).config.text,
        "re-export",
      ),
    );
    expect(reexported.retentionDisposition).toBe(note);
  });

  test("a relay the accepted invitation named survives the round trip", () => {
    const invitationRelay = {
      turn: ["turns:relay.example.org:443?transport=tcp"],
      stun: ["stun:relay.example.org:3478"],
    };
    const composed = commandLineDocument();
    const imported = configText({
      ...composed,
      connection: { ...composed.connection, invitationRelay },
    });
    const record = readManagedCommandLineConfiguration(imported);

    expect(record.exchangeFile.connection).toMatchObject({ invitationRelay });
    const reexported = composeManagedCronExportConfig(record).config.text;
    expect(reexported).toContain("invitation_relay:");
    expect(
      parseExchangeSpec(parseSensitiveYaml(reexported, "re-export")),
    ).toEqual(parseExchangeSpec(parseSensitiveYaml(imported, "import")));
  });

  test("the fail-closed per-party fields survive the round trip", () => {
    const exported = exportedConfigText({
      exchangeFile: composedDocument({
        metadata: [
          {
            name: "case_id",
            type: "identifier",
            role: "identifier",
            isPayload: false,
          },
          { name: "program", type: "other", role: "payload", isPayload: true },
        ],
        expectedPartnerDeduplicate: true,
      }),
    });
    const record = readManagedCommandLineConfiguration(exported);

    expect(record.exchangeFile.expectedPartnerDeduplicate).toBe(true);

    const reexported = parseExchangeSpec(
      parseSensitiveYaml(
        composeManagedCronExportConfig(record).config.text,
        "re-export",
      ),
    );
    expect(reexported.expectedPartnerDeduplicate).toBe(true);
  });
});

describe("a configuration's allowed relays", () => {
  const keyText = (): string =>
    JSON.stringify({ sharedSecret: generateSharedSecret() });

  /** A hand-written file whose connection sets `allowedRelays`. */
  function relaysConfigText(allowedRelays: ReadonlyArray<string>): string {
    const composed = commandLineDocument();
    return configText({
      ...composed,
      connection: { ...composed.connection, allowedRelays },
    });
  }

  function documentOf(text: string, label: string): ExchangeSpec {
    return parseExchangeSpec(parseSensitiveYaml(text, label));
  }

  test.each([
    ["a list", ["relay.example.org", "backup.example.org:443"]],
    ["an empty list", []],
  ])(
    "%s is held on the record and exported back as the file stated it",
    (_case, allowedRelays) => {
      const imported = relaysConfigText(allowedRelays);
      const record = readManagedCommandLineConfiguration(imported);

      expect(record.exchangeFile.connection).toMatchObject({ allowedRelays });
      const reexported = composeManagedCronExportConfig(record).config.text;
      expect(reexported).toContain("allowed_relays:");
      expect(documentOf(reexported, "re-export")).toEqual(
        documentOf(imported, "import"),
      );
    },
  );

  test("a pair import holds them on the exchange that runs here, and exports them back", () => {
    const imported = relaysConfigText(["relay.example.org"]);
    const record = readManagedCommandLinePair(imported, keyText());

    expect(record.exchangeFile.connection).toMatchObject({
      allowedRelays: ["relay.example.org"],
    });
    expect(
      documentOf(composeManagedCronExport(record).config.text, "re-export"),
    ).toEqual(documentOf(imported, "import"));
  });

  test.each([
    ["a list", ["relay.example.org"]],
    ["an empty list", []],
  ])("%s survives a backup and its restore", (_case, allowedRelays) => {
    const record = readManagedCommandLinePair(
      relaysConfigText(allowedRelays),
      keyText(),
    );

    const restored = importManagedExchangeArtifact(
      serializeManagedExchangeArtifact(encodeManagedExchangeArtifact(record)),
    ).record;

    expect(restored.exchangeFile.connection).toMatchObject({ allowedRelays });
    expect(restored.exchangeFile).toEqual(record.exchangeFile);
  });
});

describe("import, edit, and export on every channel", () => {
  /** Every setting a stored document can hold outside the connection, so a
   * round trip that dropped one would show. */
  const heldSettings = {
    linkageTerms: {
      ...linkageTerms,
      payload: {
        send: [{ name: "program", description: "Program enrolled in" }],
        receive: [{ name: "outcome" }],
      },
      legalAgreement: {
        reference: "MOU-2026-0042",
        purpose: "Program evaluation",
        expirationDate: "2027-06-30",
      },
    },
    metadata: [
      {
        name: "case_id",
        type: "identifier",
        role: "identifier",
        isPayload: false,
      },
      {
        name: "program",
        type: "other",
        role: "payload",
        isPayload: true,
        description: "Program enrolled in",
      },
    ],
    standardization: [
      { output: "ssn", input: "SSN", steps: [{ function: "trim" }] },
    ],
    expectedPartnerDeduplicate: true,
    includeOwnColumns: "disclosed",
    csvDelimiter: ";",
    retentionDisposition: "Filed with the program office for seven years.",
    authentication: { tokenMaxAgeDays: 90 },
  };

  /** A value for every setting this app edits, each unlike the one above. */
  const edits = {
    includeOwnColumns: "all",
    csvDelimiter: "\t",
    retentionDisposition: "Destroyed after 90 days.",
    tokenMaxAgeDays: 30,
  } as const;

  const webrtcDocument = {
    ...composedDocument(),
    ...heldSettings,
    connection: { ...connectionFromLocator(webrtcLocator), role: "acceptor" },
  };

  const sftpDocument = documentOn(sftpLocator, heldSettings);
  const sftpConnection = sftpDocument.connection as SFTPConnectionConfig;
  const sftpDocumentWithCredential = {
    ...sftpDocument,
    connection: {
      ...sftpConnection,
      server: {
        ...sftpConnection.server,
        password: "@secret.txt",
        keyboardInteractive: true,
        hostKeyFingerprint: `SHA256:${"B".repeat(42)}A`,
      },
      options: {
        ...sftpConnection.options,
        peerTimeoutMs: 600_000,
        connectionPerPoll: true,
      },
      providerOptions: { readyTimeout: 20_000 },
    },
  };

  test.each([
    ["webrtc", webrtcDocument],
    ["sftp", sftpDocument],
    [
      "sftp with an @path password and a host-key pin",
      sftpDocumentWithCredential,
    ],
    ["filedrop", documentOn(filedropLocator, heldSettings)],
  ] as const)(
    "a %s configuration comes back with every edit and nothing dropped",
    (channel, document) => {
      const source = configText(document);
      const imported = readManagedCommandLineConfiguration(source);

      const edited = applyManagedExchangeLocalEdits(imported, {
        label: "Riverbend quarterly",
        ...edits,
      });
      const exported = parseExchangeSpec(
        parseSensitiveYaml(
          composeManagedCronExportConfig(edited).config.text,
          "re-export",
        ),
      );

      expect(edited.label).toBe("Riverbend quarterly");
      expect(runnableManagedExchange(edited)).toBe(false);
      expect(channelThisAppDoesNotRun(edited.exchangeFile)).toBe(
        channel === "webrtc"
          ? undefined
          : edited.exchangeFile.connection.channel,
      );
      const { tokenMaxAgeDays, ...documentEdits } = edits;
      expect(exported).toEqual({
        ...parseExchangeSpec(parseSensitiveYaml(source, "import")),
        ...documentEdits,
        authentication: { tokenMaxAgeDays },
      });
    },
  );
});

describe("a signing block this app cannot run", () => {
  // Every field the block can hold, each with a value the round trip must not
  // touch: an `@` in a local path is text here, never a file reference.
  const signing = {
    mode: "certificate",
    identityFile: "@/run/signing/alcove-signing-identity.json",
    partnerFingerprint: "0123456789012345678901234567890123456789abA",
  } as const;

  const signingInFile = {
    mode: "certificate",
    identity_file: signing.identityFile,
    partner_fingerprint: signing.partnerFingerprint,
  };

  test("imports as a configuration only, holding the block unchanged", () => {
    const record = readManagedCommandLineConfiguration(
      configText(commandLineDocument({ signing })),
    );

    expect(record.exchangeFile.signing).toEqual(signing);
    expect(record.sharedSecret).toBeUndefined();
    expect(runnableManagedExchange(record)).toBe(false);
    expect(documentPartsThisAppDoesNotRun(record.exchangeFile)).toEqual([
      "signing",
    ]);
  });

  test.each([
    ["webrtc", commandLineDocument({ signing })],
    ["sftp", documentOn(sftpLocator, { signing })],
    ["filedrop", documentOn(filedropLocator, { signing })],
  ] as const)(
    "on %s, an edited import exports the block with every value unchanged",
    (_channel, document) => {
      const source = configText(document);
      const imported = readManagedCommandLineConfiguration(source);
      const edited = applyManagedExchangeLocalEdits(imported, {
        label: "Riverbend quarterly",
        tokenMaxAgeDays: 30,
        csvDelimiter: ";",
        retentionDisposition: "Filed with the program office.",
      });

      expect(edited.exchangeFile.signing).toEqual(signing);
      const text = composeManagedCronExportConfig(edited).config.text;
      expect(parseSensitiveYaml(text, "re-export")).toMatchObject({
        signing: signingInFile,
      });
      expect(
        parseExchangeSpec(parseSensitiveYaml(text, "re-export")).signing,
      ).toEqual(signing);
    },
  );

  test("an unedited import exports the document it read", () => {
    const source = configText(commandLineDocument({ signing }));
    const record = readManagedCommandLineConfiguration(source);

    expect(
      parseExchangeSpec(
        parseSensitiveYaml(
          composeManagedCronExportConfig(record).config.text,
          "re-export",
        ),
      ),
    ).toEqual(parseExchangeSpec(parseSensitiveYaml(source, "import")));
  });

  describe("the replaced fingerprint v0.9.0-beta.2 kept beside the pin", () => {
    const PIN = "qrtGOX_zlSFjlyM6-pB5iSagw8B7L-YTbCZB4qCjbDk";
    const REPLACED = "SfzOxnEXngRzBz_JHoGEVSIIHKtn_ECwKAqq5Wznhxw";
    const wrote = readFileSync(
      new URL(
        "../../../../../packages/testkit/shipped/v0.9.0-beta.2/moved-pin-filedrop.alcove.yaml",
        import.meta.url,
      ),
      "utf8",
    );

    test("is left out on import, and the export writes the pin alone", () => {
      expect(wrote).toContain(REPLACED);

      const record = readManagedCommandLineConfiguration(wrote);

      expect(record.exchangeFile.signing).toEqual({
        mode: "certificate",
        identityFile: "/run/signing/alcove-signing-identity.json",
        partnerFingerprint: PIN,
      });
      const text = composeManagedCronExportConfig(record).config.text;
      expect(text).toContain(`partner_fingerprint: ${PIN}`);
      expect(text).not.toContain("partner_predecessor");
      expect(text).not.toContain(REPLACED);
    });

    test.each([
      ["a text", "short"],
      ["an empty value", null],
      ["a malformed fingerprint", { fingerprint: "short" }],
      ["an unknown member", { fingerprint: REPLACED, note: "kept" }],
    ])("is left out where it is %s", (_what, value) => {
      const document = snakeizeKeys(commandLineDocument({ signing })) as Record<
        string,
        unknown
      >;
      const source = stringifyYaml({
        ...document,
        signing: {
          ...(document.signing as Record<string, unknown>),
          partner_predecessor: value,
        },
      });

      expect(
        readManagedCommandLineConfiguration(source).exchangeFile.signing,
      ).toEqual(signing);
    });
  });

  test("a record holding a secret cannot also hold the block", () => {
    expect(() =>
      buildManagedExchangeRecord(
        newExchange({ exchangeFile: { ...composedDocument(), signing } }),
      ),
    ).toThrow(ZodError);
  });
});

describe("a signing block whose mode is none", () => {
  // `none` asks for no receipt, which this app meets by signing nothing, so
  // the block is held unchanged and the exchange runs here.
  const signing = { mode: "none", identityFile: "~/keys/@quarterly.json" };
  const keyText = (): string =>
    JSON.stringify({ sharedSecret: generateSharedSecret() });

  test("imports with its key file as an exchange that runs here", () => {
    const record = readManagedCommandLinePair(
      configText(commandLineDocument({ signing })),
      keyText(),
    );

    expect(record.exchangeFile.signing).toEqual(signing);
    expect(runnableManagedExchange(record)).toBe(true);
    expect(documentPartsThisAppDoesNotRun(record.exchangeFile)).toEqual([]);
    expect(savedExchangeRow(record, undefined, Date.now())).toMatchObject({
      configurationOnly: false,
    });
  });

  test("exports the block unchanged, to the command line and in a backup", () => {
    const record = readManagedCommandLinePair(
      configText(commandLineDocument({ signing })),
      keyText(),
    );

    const text = composeManagedCronExport(record).config.text;
    expect(parseSensitiveYaml(text, "re-export")).toMatchObject({
      signing: { mode: "none", identity_file: signing.identityFile },
    });
    expect(
      parseExchangeSpec(parseSensitiveYaml(text, "re-export")).signing,
    ).toEqual(signing);
    const restored = importManagedExchangeArtifact(
      serializeManagedExchangeArtifact(encodeManagedExchangeArtifact(record)),
    ).record;
    expect(restored.exchangeFile.signing).toEqual(signing);
    expect(restored.sharedSecret).toBe(record.sharedSecret);
  });

  test("a certificate block is a configuration only alone, and its key file alone does not run it", () => {
    const document = commandLineDocument({
      signing: { mode: "certificate" },
    });

    expect(() =>
      readManagedCommandLinePair(configText(document), keyText()),
    ).toThrow(ManagedImportSigningIdentityNeededError);
    const alone = readManagedCommandLineConfiguration(configText(document));
    expect(runnableManagedExchange(alone)).toBe(false);
    expect(documentPartsThisAppDoesNotRun(alone.exchangeFile)).toEqual([
      "signing",
    ]);
  });
});

describe("routing a file to its leg", () => {
  test("the app's backup artifact routes to the backup leg", () => {
    const bytes = serializeManagedExchangeArtifact(
      encodeManagedExchangeArtifact(
        runnableManagedExchangeOrRefuse(
          buildManagedExchangeRecord(newExchange()),
        ),
      ),
    );

    expect(managedImportFileKind(bytes)).toBe("backup");
  });

  test("a command-line configuration routes to the configuration leg", () => {
    expect(managedImportFileKind(exportedConfigText())).toBe(
      "command-line-configuration",
    );
  });

  test("bytes that parse as neither are the backup leg's to refuse", () => {
    expect(managedImportFileKind("\tnot: [yaml")).toBe("backup");
  });
});

describe("the configuration-only record shape", () => {
  test("a schedule cannot be stored on a record holding no secret", () => {
    const configuration =
      readManagedCommandLineConfiguration(exportedConfigText());

    expect(() =>
      buildManagedExchangeRecord({
        label: configuration.label,
        exchangeFile: configuration.exchangeFile,
        side: configuration.side,
        schedule: {
          anchor: "2026-01-06T14:00:00.000Z",
          intervalDays: 7,
          windowSeconds: 3600,
          nextWindow: "2026-01-13T14:00:00.000Z",
          consecutiveMisses: 0,
        },
      }),
    ).toThrow(ZodError);
  });

  test("the widest assembled document is still what the app composes", () => {
    // The probe the refusals measure against: a spec assembled from the same
    // locator holds only fields the import accepts, so a refusal above reports a
    // field the file added rather than one composition itself produces.
    const assembled = assembleExchangeSpec({
      connection: connectionFromLocator(webrtcLocator),
      linkageTerms,
    });

    expect(() =>
      readManagedCommandLineConfiguration(
        configText({
          ...assembled,
          connection: { ...assembled.connection, role: "inviter" },
        }),
      ),
    ).not.toThrow();
  });
});

describe("a key the file format does not read, under a block", () => {
  const keyText = (): string =>
    JSON.stringify({ sharedSecret: generateSharedSecret() });

  /** A file whose `block` holds `key` beside what the export composes. */
  function holding(block: "signing" | "linkage_terms", key: string): string {
    const document = snakeizeKeys(commandLineDocument()) as Record<
      string,
      unknown
    >;
    const base =
      block === "signing"
        ? { mode: "none" }
        : (document.linkage_terms as Record<string, unknown>);
    return stringifyYaml({
      ...document,
      [block]: { ...base, [key]: { field_set: "./r.json" } },
    });
  }

  test.each([
    ["signing", "receipt_output"],
    ["signing", "receiptOutput"],
    ["linkage_terms", "linkage_rule_set"],
  ] as const)(
    "%s.%s is refused as any unread key of the block is, by both imports",
    (block, key) => {
      const message = refusal(holding(block, key));

      expect(message).toContain(`${block}.${key}`);
      expect(message).toBe(
        refusal(holding(block, "zz_probe_key")).replace("zz_probe_key", key),
      );
      expect(() =>
        readManagedCommandLinePair(holding(block, key), keyText()),
      ).toThrow(message);
    },
  );
});

describe("a relay entry joining urls with commas", () => {
  const keyText = (): string =>
    JSON.stringify({ sharedSecret: generateSharedSecret() });

  function stunConfigText(stun: ReadonlyArray<string>): string {
    const composed = commandLineDocument();
    return configText({
      ...composed,
      connection: { ...composed.connection, invitationRelay: { stun } },
    });
  }

  test("is held as one url per entry", () => {
    const record = readManagedCommandLineConfiguration(
      stunConfigText(["stun:a.example.org:3478,b.example.org:3479"]),
    );

    expect(record.exchangeFile.connection).toMatchObject({
      invitationRelay: {
        stun: ["stun:a.example.org:3478", "stun:b.example.org:3479"],
      },
    });
  });

  test("is refused for a url that is not valid, naming the setting, the url's position, the reason and the fix, never its text", () => {
    const source = stunConfigText([
      "stun:a.example.org:3478,https://secret-host.example",
    ]);
    const message = refusal(source);

    expect(message).toBe(
      "This file is not a valid Alcove configuration. Fix this setting in " +
        "the file and import it again: connection.invitation_relay.stun[0]. " +
        "In connection.invitation_relay.stun[0], the 2nd stun url in the 1st " +
        "entry must begin with stun: or stuns:, for example " +
        "stun:stun.example.org:3478.",
    );
    expect(message).not.toContain("secret-host");
    expect(() => readManagedCommandLinePair(source, keyText())).toThrow(
      message,
    );
  });

  test("is refused for an empty part, and for a url past the eighth", () => {
    expect(refusal(stunConfigText(["stun:a.example.org,"]))).toContain(
      "In connection.invitation_relay.stun[0], the 2nd stun url in the 1st " +
        "entry is empty; remove the extra comma.",
    );
    const nine = Array.from({ length: 9 }, (_, i) => `h${i}.org`).join(",");
    expect(refusal(stunConfigText([`stun:${nine}`]))).toContain(
      "In connection.invitation_relay.stun[0], the 9th stun url, in the 1st " +
        "entry, is more than the 8 the list may hold; remove a url from the " +
        "list.",
    );
  });

  test("is refused when it names no valid url", () => {
    expect(
      refusal(stunConfigText(["https://a.example,https://b.example"])),
    ).toContain("invitation_relay.stun");
  });
});
