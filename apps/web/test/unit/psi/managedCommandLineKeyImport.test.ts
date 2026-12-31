import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  KEY_FILE_MIGRATIONS,
  KeyFileSchema,
  keyFileSchemaFor,
  serializeKeyFile,
} from "@alcove/session/keyFile";
import { ROTATION_HISTORY_MAX_ENTRIES } from "@alcove/session/rotationHistory";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import {
  MAX_KEY_FILE_IMPORT_BYTES,
  ManagedConfigurationRefusedError,
  ManagedImportSigningIdentityNeededError,
  ManagedKeyFileRefusedError,
  ManagedPairSigningRefusedError,
  readManagedCommandLineConfiguration,
  readManagedCommandLineConfigurationImport,
  readManagedCommandLineKeyFile,
  readManagedCommandLineKeyFileFields,
  readManagedCommandLinePair,
  readManagedCommandLinePairImport,
} from "@psi/managed/managedCommandLineImport";
import {
  ManagedImportAlreadyHeldError,
  ManagedImportBackupNotConfigurationError,
  ManagedImportChosenCopyError,
  ManagedImportStoredCopyError,
  importManagedCommandLinePair,
  importManagedExchangeFile,
  managedInstallFields,
} from "@psi/managed/managedExchangeImport";
import {
  applyManagedExchangeCommandLinePair,
  applyManagedExchangeImportReplace,
} from "@psi/managed/managedRecordImport";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  composeManagedCronExport,
  composeManagedCronExportConfig,
} from "@psi/managed/managedCronExport";
import {
  encodeManagedExchangeArtifact,
  serializeManagedExchangeArtifact,
} from "@psi/managed/managedExchangeArtifact";
import {
  runnableManagedExchange,
  runnableManagedExchangeOrRefuse,
} from "@psi/managed/managedExchangeRecord";
import { applyManagedExchangeLocalEdits } from "@psi/managed/managedRecordLocalEdits";
import { documentRelayRows } from "@recurring/managedDetailModel";
import { heldSettings } from "@recurring/managedConfigurationModel";

import type {
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import type {
  ManagedImportDeps,
  ManagedPairImportDeps,
} from "@psi/managed/managedExchangeImport";
import type {
  ManagedPairReconcileOutcome,
  ManagedReplaceOutcome,
} from "@psi/managed/managedExchangeStore";
import type { BrowserSigningIdentity } from "@psi/signingIdentityStore";
import type { FormatMigrations } from "@alcove/document-schema/formatMigration";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";

// The key leg of the command-line import: an alcove.yaml read with the
// .alcove.key beside it installs a runnable record, the key file is validated
// on its own terms, a matching stored exchange is reconciled on the backup
// import's rule, and the secret appears on no surface -- no refusal, no log
// line, no request. The store-backed half (real IndexedDB) is the browser
// suite's.

const linkageTerms = getDefaultLinkageTerms("County Health Dept");

/** The secret the chosen stored copy holds, which a replace writes over. */
const STORED_SECRET = generateSharedSecret();

function newExchange(
  overrides: Partial<NewManagedExchange> = {},
): NewManagedExchange {
  return {
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms,
    }),
    side: "acceptor",
    sharedSecret: generateSharedSecret(),
    ...overrides,
  };
}

const unreached = () =>
  Promise.reject(new Error("a configuration import reached the backup leg"));

/** The backup leg's boundaries, which a configuration import calls none of. */
const UNREACHED_BACKUP_DEPS: Omit<ManagedImportDeps, "install"> = {
  reconcile: unreached,
  replace: unreached,
  markImported: unreached,
  now: () => new Date("2026-07-14T12:00:00.000Z"),
};

/** The two files the app's own command-line export writes for a record. */
function exportedPair(overrides: Partial<NewManagedExchange> = {}): {
  record: RunnableManagedExchangeRecord;
  configuration: string;
  key: string;
} {
  const record = runnableManagedExchangeOrRefuse(
    buildManagedExchangeRecord(newExchange(overrides)),
  );
  const exported = composeManagedCronExport(record);
  return {
    record,
    configuration: exported.config.text,
    key: exported.key.text,
  };
}

/** A `.alcove.key` as Alcove's own writer lays it out (`saveKeyFile`,
 * `apps/cli/src/keyFile.ts`): the pair, pretty-printed, and a newline. */
function commandLineKeyText(fields: object): string {
  return JSON.stringify(fields, null, 2) + "\n";
}

/** Everything an error exposes that a surface or a log line could show. */
function errorText(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return [
    error.name,
    error.message,
    String(error),
    error.stack ?? "",
    JSON.stringify(error),
    String(error.cause ?? ""),
  ].join("\n");
}

/** The error `run` throws; fails the test if it throws none. */
function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected a refusal");
}

/** The error `run` rejects with; fails the test if it resolves. */
async function rejectionOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("expected a refusal");
}

describe("reading a .alcove.key", () => {
  test("the file Alcove writes is read as the key pair", () => {
    const sharedSecret = generateSharedSecret();
    expect(
      readManagedCommandLineKeyFile(
        commandLineKeyText({
          sharedSecret,
          expires: "2026-12-31T00:00:00.000Z",
        }),
      ),
    ).toEqual({ sharedSecret, expires: "2026-12-31T00:00:00.000Z" });
    expect(
      readManagedCommandLineKeyFile(commandLineKeyText({ sharedSecret })),
    ).toEqual({ sharedSecret });
  });

  test("a relay key registration the registrar has not confirmed is read", () => {
    const sharedSecret = generateSharedSecret();
    expect(
      readManagedCommandLineKeyFile(
        commandLineKeyText({
          sharedSecret,
          relayRegistrationPendingSince: "2026-09-01T00:00:00.000Z",
        }),
      ),
    ).toEqual({
      sharedSecret,
      relayRegistrationPendingSince: "2026-09-01T00:00:00.000Z",
    });
  });

  test("the key file the app's own export writes is read back", () => {
    const { record, key } = exportedPair({
      expires: "2026-12-31T00:00:00.000Z",
      tokenMaxAgeDays: 30,
    });
    expect(readManagedCommandLineKeyFile(key)).toEqual({
      sharedSecret: record.sharedSecret,
      expires: "2026-12-31T00:00:00.000Z",
    });
  });

  test("a field the key file schema does not know is refused as written by a newer Alcove, by name", () => {
    const sharedSecret = generateSharedSecret();
    const error = thrownBy(() =>
      readManagedCommandLineKeyFile(
        commandLineKeyText({
          sharedSecret,
          expires: "2026-12-31T00:00:00.000Z",
          fieldFromALaterBuild: sharedSecret,
        }),
      ),
    );
    expect(error).toBeInstanceOf(ManagedKeyFileRefusedError);
    expect((error as Error).message).toBe(
      'The key file has the field "fieldFromALaterBuild", which this version ' +
        "of Alcove does not read: it was made by a newer version of Alcove. " +
        "Use the version of Alcove that wrote the key file, or a newer one. " +
        "Nothing was imported.",
    );
    expect(errorText(error)).not.toContain(sharedSecret);
  });

  test("a field a rotation history entry does not know is refused as written by a newer Alcove, by name", () => {
    const sharedSecret = generateSharedSecret();
    const error = thrownBy(() =>
      readManagedCommandLineKeyFile(
        commandLineKeyText({
          sharedSecret,
          rotationHistory: [
            { verifier: generateSharedSecret(), fieldFromALaterBuild: 1 },
          ],
        }),
      ),
    );
    expect(error).toBeInstanceOf(ManagedKeyFileRefusedError);
    expect((error as Error).message).toBe(
      'The key file has the field "fieldFromALaterBuild", which this version ' +
        "of Alcove does not read: it was made by a newer version of Alcove. " +
        "Use the version of Alcove that wrote the key file, or a newer one. " +
        "Nothing was imported.",
    );
    expect(errorText(error)).not.toContain(sharedSecret);
  });

  test("a key file stating a newer version is refused naming the version", () => {
    const error = thrownBy(() =>
      readManagedCommandLineKeyFile(
        commandLineKeyText({
          version: 3,
          sharedSecret: generateSharedSecret(),
        }),
      ),
    );
    expect(error).toBeInstanceOf(ManagedKeyFileRefusedError);
    expect((error as Error).message).toMatch(
      /^The key file is format version 3, made by a newer version of Alcove/,
    );
  });

  test("a configuration stating its format version and notes imports, and the export holds both", () => {
    const { configuration, key } = exportedPair();
    expect(configuration.startsWith("format_version: 1\n")).toBe(true);
    const about = "about:\n  label: Quarterly match\n  from_a_later_build: 1\n";
    const imported = readManagedCommandLinePair(
      `${about}${configuration}`,
      key,
    );
    expect(imported.exchangeFile.formatVersion).toBe(1);
    const reexported = composeManagedCronExport(imported).config.text;
    expect(reexported.startsWith("format_version: 1\n")).toBe(true);
    expect(reexported).toContain(about);
  });

  test("a configuration leaving out its format version imports, and the export states it", () => {
    const { configuration, key } = exportedPair();
    const imported = readManagedCommandLinePair(
      configuration.replace(/^format_version: 1\n/, ""),
      key,
    );
    expect(imported.exchangeFile.formatVersion).toBeUndefined();
    expect(composeManagedCronExport(imported).config.text).toBe(configuration);
  });

  test("a key file exported here imports again and re-exports byte for byte", () => {
    const { record, configuration, key } = exportedPair({
      expires: "2026-12-31T00:00:00.000Z",
    });
    const imported = readManagedCommandLinePair(configuration, key);
    expect(imported.sharedSecret).toBe(record.sharedSecret);
    const reexported = composeManagedCronExport(imported).key.text;
    expect(reexported).toBe(key);
    expect(KeyFileSchema.parse(JSON.parse(reexported))).toEqual({
      sharedSecret: record.sharedSecret,
      expires: "2026-12-31T00:00:00.000Z",
    });
  });

  // Each refusal names what is wrong in fixed words. The near-miss secret in
  // each file is the value a message must not echo.
  const nearMiss = generateSharedSecret().slice(0, 42);
  const cases: Array<[string, string, string]> = [
    [
      "bytes that are not JSON",
      `{"sharedSecret": "${nearMiss}"`,
      "not a JSON file",
    ],
    [
      "a JSON list",
      JSON.stringify([nearMiss]),
      "does not hold the sharedSecret",
    ],
    [
      "a bare JSON string",
      JSON.stringify(nearMiss),
      "does not hold the sharedSecret",
    ],
    [
      "no sharedSecret",
      commandLineKeyText({ expires: "2026-12-31T00:00:00.000Z" }),
      "it has no sharedSecret",
    ],
    [
      "a secret Alcove would not write",
      commandLineKeyText({ sharedSecret: nearMiss }),
      "its sharedSecret is not an Alcove shared secret",
    ],
    [
      "a secret that is not a string",
      JSON.stringify({ sharedSecret: 42 }),
      "its sharedSecret is not an Alcove shared secret",
    ],
    [
      "an expires that is not a date and time",
      commandLineKeyText({
        sharedSecret: generateSharedSecret(),
        expires: nearMiss,
      }),
      "its expires is not a date and time",
    ],
    [
      "a pending relay registration that is not a date and time",
      commandLineKeyText({
        sharedSecret: generateSharedSecret(),
        relayRegistrationPendingSince: nearMiss,
      }),
      "its relayRegistrationPendingSince is not a date and time",
    ],
    [
      "a file over the cap",
      " ".repeat(10_001) + nearMiss,
      "larger than a key file",
    ],
  ];

  test.each(cases)(
    "%s is refused by name, echoing nothing",
    (_, source, named) => {
      const error = thrownBy(() => readManagedCommandLineKeyFile(source));
      expect(error).toBeInstanceOf(ManagedKeyFileRefusedError);
      expect((error as Error).message).toContain(named);
      expect((error as Error).message).toContain("Nothing was imported");
      expect(errorText(error)).not.toContain(nearMiss);
    },
  );

  test("a valid secret beside a bad field is still never echoed", () => {
    const sharedSecret = generateSharedSecret();
    const error = thrownBy(() =>
      readManagedCommandLineKeyFile(
        commandLineKeyText({ sharedSecret, expires: "tomorrow" }),
      ),
    );
    expect((error as Error).message).toContain("its expires is not");
    expect(errorText(error)).not.toContain(sharedSecret);
  });

  test("a rotationInFlightSince that is not a date and time is named, not the whole shape", () => {
    const sharedSecret = generateSharedSecret();
    const error = thrownBy(() =>
      readManagedCommandLineKeyFile(
        commandLineKeyText({ sharedSecret, rotationInFlightSince: "soon" }),
      ),
    );
    expect(error).toBeInstanceOf(ManagedKeyFileRefusedError);
    expect((error as Error).message).toContain(
      "its rotationInFlightSince is not a date and time",
    );
    expect((error as Error).message).not.toContain(
      "does not hold the sharedSecret",
    );
    expect(errorText(error)).not.toContain(sharedSecret);
  });
});

describe("reading a .alcove.key of an earlier version", () => {
  const FAILURE_REMEDY =
    "Use the version of Alcove that wrote the key file, or report the " +
    "failure to the Alcove maintainers.";

  function readUnder(table: FormatMigrations<number>, fields: object) {
    return readManagedCommandLineKeyFileFields(
      commandLineKeyText(fields),
      keyFileSchemaFor(table),
    );
  }

  test("a migration that throws is refused naming the version, the current version and the cause, never a value", () => {
    const sharedSecret = generateSharedSecret();
    const error = thrownBy(() =>
      readUnder(
        {
          ...KEY_FILE_MIGRATIONS,
          current: 3,
          steps: [
            {
              from: 2,
              to: 3,
              migrate: () => {
                throw new Error("expiresAt is not an instant");
              },
            },
          ],
        },
        { version: 2, sharedSecret },
      ),
    );
    expect(error).toBeInstanceOf(ManagedKeyFileRefusedError);
    expect((error as Error).message).toBe(
      "The key file is format version 2, and this version of Alcove could " +
        "not move it to version 3: expiresAt is not an instant. The file " +
        `was not changed. ${FAILURE_REMEDY} Nothing was imported.`,
    );
    expect((error as Error).message).not.toContain("does not hold");
    expect(errorText(error)).not.toContain(sharedSecret);
  });

  test("a version no chain of steps leads from is refused naming the version and the current version", () => {
    const sharedSecret = generateSharedSecret();
    const error = thrownBy(() =>
      readUnder(
        {
          ...KEY_FILE_MIGRATIONS,
          current: 3,
          steps: [{ from: 2, to: 3, migrate: (document) => document }],
        },
        { version: 1, sharedSecret },
      ),
    );
    expect(error).toBeInstanceOf(ManagedKeyFileRefusedError);
    expect((error as Error).message).toBe(
      "The key file is format version 1, and this version of Alcove could " +
        "not move it to version 3: it has no migration from version 1. The " +
        `file was not changed. ${FAILURE_REMEDY} Nothing was imported.`,
    );
    expect(errorText(error)).not.toContain(sharedSecret);
  });

  test("a field a migration renames is not named as unread", () => {
    const sharedSecret = generateSharedSecret();
    const table: FormatMigrations<number> = {
      ...KEY_FILE_MIGRATIONS,
      current: 2,
      steps: [
        {
          from: 1,
          to: 2,
          migrate: ({ expiresAt, ...rest }) => ({
            ...rest,
            expires: expiresAt,
          }),
        },
      ],
    };
    const read = readUnder(table, {
      version: 1,
      sharedSecret,
      expiresAt: "2026-12-31T00:00:00.000Z",
    });
    expect(read.fields).toEqual({
      sharedSecret,
      expires: "2026-12-31T00:00:00.000Z",
    });
    expect(read.unreadFieldNames).toEqual([]);
  });

  test("a field the migrated key file holds and the import drops is still named, never a value", () => {
    const sharedSecret = generateSharedSecret();
    const previous = generateSharedSecret();
    const table: FormatMigrations<number> = {
      ...KEY_FILE_MIGRATIONS,
      current: 2,
      steps: [
        {
          from: 1,
          to: 2,
          migrate: ({ oldSecret, ...rest }) => ({
            ...rest,
            previousSharedSecret: oldSecret,
          }),
        },
      ],
    };
    const read = readUnder(table, {
      version: 1,
      sharedSecret,
      oldSecret: previous,
    });
    expect(read.unreadFieldNames).toEqual(["previousSharedSecret"]);
    expect(JSON.stringify(read.unreadFieldNames)).not.toContain(previous);
  });
});

describe("a key file that holds the command line's invitation record", () => {
  test("names no unread field where invitationVerifier is the only one", () => {
    const read = readManagedCommandLineKeyFileFields(
      commandLineKeyText({
        version: 2,
        sharedSecret: generateSharedSecret(),
        invitationVerifier: generateSharedSecret(),
      }),
    );
    expect(read.unreadFieldNames).toEqual([]);
  });

  test("still names another unread field beside invitationVerifier, and never the verifier", () => {
    const read = readManagedCommandLineKeyFileFields(
      commandLineKeyText({
        version: 2,
        sharedSecret: generateSharedSecret(),
        previousSharedSecret: generateSharedSecret(),
        invitationVerifier: generateSharedSecret(),
      }),
    );
    expect(read.unreadFieldNames).toEqual(["previousSharedSecret"]);
  });
});

describe("reading a configuration with its key file", () => {
  test("the pair builds a runnable record holding the key file's secret", () => {
    const { record, configuration, key } = exportedPair({
      expires: "2026-12-31T00:00:00.000Z",
      tokenMaxAgeDays: 30,
    });
    const imported = readManagedCommandLinePair(configuration, key);
    expect(runnableManagedExchange(imported)).toBe(true);
    expect(imported.sharedSecret).toBe(record.sharedSecret);
    expect(imported.expires).toBe("2026-12-31T00:00:00.000Z");
    expect(imported.tokenMaxAgeDays).toBe(30);
    expect(imported.side).toBe("acceptor");
    expect(imported.exchangeFile).toEqual({
      formatVersion: 1,
      ...record.exchangeFile,
    });
    expect(imported.id).not.toBe(record.id);
    // The secret lands in the record's own secret field and nowhere else in it.
    const { sharedSecret: _secret, ...rest } = imported;
    expect(JSON.stringify(rest)).not.toContain(record.sharedSecret);
  });

  test("a pending relay registration in the key file is carried onto the record", () => {
    const { record, configuration } = exportedPair();
    const imported = readManagedCommandLinePair(
      configuration,
      commandLineKeyText({
        sharedSecret: record.sharedSecret,
        relayRegistrationPendingSince: "2026-09-01T00:00:00.000Z",
      }),
    );
    expect(imported.relayRegistrationPendingSince).toBe(
      "2026-09-01T00:00:00.000Z",
    );
    expect(imported.relayRegistrar).toBeUndefined();
    expect(imported.sharedSecret).toBe(record.sharedSecret);
  });

  test("the configuration alone still builds an editable record that does not run", () => {
    const { configuration } = exportedPair();
    const imported = readManagedCommandLineConfiguration(configuration);
    expect(runnableManagedExchange(imported)).toBe(false);
    expect(imported.sharedSecret).toBeUndefined();
  });

  test("a refused key file refuses the pair, with no secret in the refusal", () => {
    const { configuration, record } = exportedPair();
    const error = thrownBy(() =>
      readManagedCommandLinePair(
        configuration,
        commandLineKeyText({
          sharedSecret: record.sharedSecret,
          expires: "soon",
        }),
      ),
    );
    expect(error).toBeInstanceOf(ManagedKeyFileRefusedError);
    expect(errorText(error)).not.toContain(record.sharedSecret);
  });

  test("a refused configuration refuses the pair, with no secret in the refusal", () => {
    const sharedSecret = generateSharedSecret();
    const configuration = stringifyYaml(
      snakeizeKeys({
        ...newExchange().exchangeFile,
        connection: { channel: "webrtc", server: { host: "x.example.org" } },
      }),
    );
    const error = thrownBy(() =>
      readManagedCommandLinePair(
        configuration,
        commandLineKeyText({ sharedSecret }),
      ),
    );
    expect(error).toBeInstanceOf(ManagedConfigurationRefusedError);
    expect(errorText(error)).not.toContain(sharedSecret);
  });

  test("a configuration on a channel this app does not run is refused with its key file", () => {
    const sharedSecret = generateSharedSecret();
    const configuration = stringifyYaml(
      snakeizeKeys({
        ...newExchange().exchangeFile,
        connection: {
          channel: "filedrop",
          path: "/srv/exchange",
        },
      }),
    );
    const error = thrownBy(() =>
      readManagedCommandLinePair(
        configuration,
        commandLineKeyText({ sharedSecret }),
      ),
    );
    expect(error).toBeInstanceOf(ManagedConfigurationRefusedError);
    expect((error as Error).message).toBe(
      "This configuration runs over a shared folder, which this app does not " +
        "run, so its key file cannot be used here. Import the alcove.yaml on " +
        "its own to edit its settings here, and run the exchange in the " +
        "console or on the command line.",
    );
    expect(errorText(error)).not.toContain(sharedSecret);
  });
});

describe("a configuration that signs, imported with its key file", () => {
  const PARTNER_PIN = "0123456789012345678901234567890123456789abA";
  const OWN_FINGERPRINT = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ";
  const signing = {
    mode: "certificate",
    identityFile: "/run/signing/alcove-signing-identity.json",
    partnerFingerprint: PARTNER_PIN,
  } as const;

  function signingConfiguration(
    overrides: Record<string, unknown> = {},
  ): string {
    const document = newExchange().exchangeFile;
    return stringifyYaml(
      snakeizeKeys({
        ...document,
        connection: { ...document.connection, role: "inviter" },
        signing,
        ...overrides,
      }),
    );
  }

  const ownSigner = {
    fingerprint: OWN_FINGERPRINT,
    name: "County Health Dept",
  };

  test("asks for the identity once both files are read, and writes nothing", () => {
    const sharedSecret = generateSharedSecret();
    const error = thrownBy(() =>
      readManagedCommandLinePair(
        signingConfiguration(),
        commandLineKeyText({ sharedSecret }),
      ),
    );
    expect(error).toBeInstanceOf(ManagedImportSigningIdentityNeededError);
    const needed = error as ManagedImportSigningIdentityNeededError;
    expect(needed.partyName).toBe("County Health Dept");
    expect(needed.identityFile).toBe(signing.identityFile);
    expect(errorText(error)).not.toContain(sharedSecret);
    expect(
      thrownBy(() =>
        readManagedCommandLinePair(signingConfiguration(), "not json"),
      ),
    ).toBeInstanceOf(ManagedKeyFileRefusedError);
  });

  test("runs with an identity for its party, keeping its pin and identity file", () => {
    const sharedSecret = generateSharedSecret();
    const record = readManagedCommandLinePair(
      signingConfiguration(),
      commandLineKeyText({ sharedSecret }),
      ownSigner,
    );
    expect(record.signingIdentity).toEqual({
      kind: "browser",
      fingerprint: OWN_FINGERPRINT,
    });
    expect(record.exchangeFile.signing).toEqual(signing);
    expect(runnableManagedExchange(record)).toBe(true);
  });

  test("an identity whose certificate names another party is refused", () => {
    const sharedSecret = generateSharedSecret();
    const error = thrownBy(() =>
      readManagedCommandLinePair(
        signingConfiguration(),
        commandLineKeyText({ sharedSecret }),
        { ...ownSigner, name: "Riverbend Clinic" },
      ),
    );
    expect(error).toBeInstanceOf(ManagedPairSigningRefusedError);
    expect((error as Error).message).toBe(
      'The key you chose signs as "Riverbend Clinic", and this ' +
        'configuration\'s linkage_terms.identity is "County Health Dept". ' +
        'Choose the key for "County Health Dept", or load its signing key ' +
        "file.",
    );
  });

  test("a signing mode the format does not have is refused, naming the two it has", () => {
    const sharedSecret = generateSharedSecret();
    const error = thrownBy(() =>
      readManagedCommandLinePair(
        signingConfiguration({ signing: { mode: "session-derived" } }),
        commandLineKeyText({ sharedSecret }),
        ownSigner,
      ),
    );
    expect(error).toBeInstanceOf(ManagedConfigurationRefusedError);
    expect((error as Error).message).toBe(
      "This file is not a valid Alcove configuration. Fix this setting in " +
        "the file and import it again: signing.mode. Set signing.mode to " +
        "none or certificate.",
    );
    expect(errorText(error)).not.toContain(sharedSecret);
  });

  test("a certificate block beside terms naming no party is refused", () => {
    const { identity: _unnamed, ...unnamedTerms } = linkageTerms;
    const error = thrownBy(() =>
      readManagedCommandLinePair(
        signingConfiguration({ linkageTerms: unnamedTerms }),
        commandLineKeyText({ sharedSecret: generateSharedSecret() }),
        ownSigner,
      ),
    );
    expect(error).toBeInstanceOf(ManagedConfigurationRefusedError);
    expect((error as Error).message).toContain(
      "sets no linkage_terms.identity",
    );
  });

  test("the import reads the chosen identity and refuses one this browser cannot sign with", async () => {
    const key = commandLineKeyText({ sharedSecret: generateSharedSecret() });
    const read = vi.fn((fingerprint: string) =>
      Promise.resolve(
        fingerprint === OWN_FINGERPRINT
          ? ({ ...ownSigner } as unknown as BrowserSigningIdentity)
          : undefined,
      ),
    );
    const deps = { ...recordingDeps(), readSigningIdentity: read };
    const { record } = await importManagedCommandLinePair(
      signingConfiguration(),
      key,
      deps,
      { signingIdentity: OWN_FINGERPRINT },
    );
    expect(read).toHaveBeenCalledWith(OWN_FINGERPRINT);
    expect(record.signingIdentity).toEqual({
      kind: "browser",
      fingerprint: OWN_FINGERPRINT,
    });
    expect(deps.installed).toEqual([record]);

    for (const failing of [
      () => Promise.resolve(undefined),
      () => Promise.reject(new Error("the stored key must not be extractable")),
    ]) {
      const refusedDeps = { ...recordingDeps(), readSigningIdentity: failing };
      const error = await rejectionOf(() =>
        importManagedCommandLinePair(signingConfiguration(), key, refusedDeps, {
          signingIdentity: OWN_FINGERPRINT,
        }),
      );
      expect(error).toBeInstanceOf(ManagedPairSigningRefusedError);
      expect(refusedDeps.installed).toHaveLength(0);
      expect(refusedDeps.reconcile).not.toHaveBeenCalled();
    }
  });

  test("completing a configuration-only record takes the chosen identity", () => {
    const sharedSecret = generateSharedSecret();
    const configurationOnly = readManagedCommandLineConfiguration(
      signingConfiguration(),
    );
    const completed = applyManagedExchangeCommandLinePair(
      configurationOnly,
      readManagedCommandLinePair(
        signingConfiguration(),
        commandLineKeyText({ sharedSecret }),
        ownSigner,
      ),
    );
    expect(completed.id).toBe(configurationOnly.id);
    expect(completed.signingIdentity).toEqual({
      kind: "browser",
      fingerprint: OWN_FINGERPRINT,
    });
    expect(completed.exchangeFile.signing).toEqual(signing);
  });

  test("runs on a schedule: a replace keeps the stored one, and one can be set", () => {
    const schedule = {
      anchor: "2026-01-06T14:00:00.000Z",
      intervalDays: 7,
      windowSeconds: 10_800,
      nextWindow: "2026-01-13T14:00:00.000Z",
      consecutiveMisses: 0,
    };
    const imported = runnableManagedExchangeOrRefuse(
      readManagedCommandLinePair(
        signingConfiguration(),
        commandLineKeyText({ sharedSecret: generateSharedSecret() }),
        ownSigner,
      ),
    );
    const scheduledCopy = buildManagedExchangeRecord(
      newExchange({ side: "inviter", schedule }),
    );

    const replaced = applyManagedExchangeImportReplace(
      scheduledCopy,
      imported,
      "command-line",
    );
    expect(replaced.schedule).toEqual(schedule);
    expect(replaced.signingIdentity).toEqual({
      kind: "browser",
      fingerprint: OWN_FINGERPRINT,
    });
    expect(replaced.exchangeFile.signing).toEqual(signing);

    expect(
      applyManagedExchangeLocalEdits(imported, { schedule }).schedule,
    ).toEqual(schedule);
  });
});

describe("laying a pair over the stored record it completes", () => {
  /** A configuration-only record of `newExchange`'s exchange: the only kind a
   * pair completes. */
  function configurationOnly(
    overrides: Partial<NewManagedExchange> = {},
  ): ManagedExchangeRecord {
    const record = buildManagedExchangeRecord(
      newExchange({ ...overrides, sharedSecret: undefined }),
    );
    expect(runnableManagedExchange(record)).toBe(false);
    return record;
  }

  test("the pair's fields complete the record; its id, label, and standing condition stay", () => {
    const stored = configurationOnly({
      label: "Riverbend quarterly",
      tokenMaxAgeDays: 14,
      standingCondition: {
        kind: "auth",
        since: "2026-07-01T00:00:00.000Z",
      },
    });
    const imported = runnableManagedExchangeOrRefuse(
      buildManagedExchangeRecord(
        newExchange({ label: "", expires: "2026-10-01T00:00:00.000Z" }),
      ),
    );
    const completed = applyManagedExchangeCommandLinePair(stored, imported);
    expect(completed.id).toBe(stored.id);
    expect(completed.label).toBe("Riverbend quarterly");
    expect(completed.standingCondition).toEqual(stored.standingCondition);
    expect(completed.sharedSecret).toBe(imported.sharedSecret);
    expect(completed.expires).toBe("2026-10-01T00:00:00.000Z");
    expect(completed.tokenMaxAgeDays).toBeUndefined();
    expect(completed.side).toBe(imported.side);
    expect(completed.exchangeFile).toEqual(imported.exchangeFile);
  });

  const REGISTRAR = {
    url: "https://relay.example.org:8443",
    exchangeId: "riverbend-q3",
  };

  test("the pair's relay registrar and pending registration land on the record, or none", () => {
    const stored = configurationOnly();
    const pair = (fields: Partial<NewManagedExchange>) =>
      runnableManagedExchangeOrRefuse(
        buildManagedExchangeRecord(newExchange({ label: "", ...fields })),
      );

    const pending = applyManagedExchangeCommandLinePair(
      stored,
      pair({
        relayRegistrar: REGISTRAR,
        relayRegistrationPendingSince: "2026-09-01T00:00:00.000Z",
      }),
    );
    expect(pending.relayRegistrar).toEqual(REGISTRAR);
    expect(pending.relayRegistrationPendingSince).toBe(
      "2026-09-01T00:00:00.000Z",
    );
    expect(pending).not.toHaveProperty("relayRegistrationPendingReason");

    const confirmed = applyManagedExchangeCommandLinePair(
      stored,
      pair({ relayRegistrar: REGISTRAR }),
    );
    expect(confirmed.relayRegistrar).toEqual(REGISTRAR);
    expect(confirmed).not.toHaveProperty("relayRegistrationPendingSince");

    const none = applyManagedExchangeCommandLinePair(stored, pair({}));
    expect(none).not.toHaveProperty("relayRegistrar");
    expect(none).not.toHaveProperty("relayRegistrationPendingSince");
  });

  test("a record holding a secret is refused: completing takes a configuration only", () => {
    const stored = runnableManagedExchangeOrRefuse(
      buildManagedExchangeRecord(newExchange()),
    );
    const imported = runnableManagedExchangeOrRefuse(
      buildManagedExchangeRecord(newExchange({ label: "" })),
    );
    expect(() =>
      applyManagedExchangeCommandLinePair(stored, imported),
    ).toThrow();
  });
});

/** Injected boundaries for the pair import, recording what it wrote. */
function recordingDeps(
  reconciled: ManagedPairReconcileOutcome = { kind: "no-match" },
  replaced: ManagedReplaceOutcome = { kind: "changed" },
): ManagedPairImportDeps & {
  installed: Array<ManagedExchangeRecord>;
  reconcile: ReturnType<typeof vi.fn>;
  replace: ReturnType<typeof vi.fn>;
  markImported: ReturnType<typeof vi.fn>;
} {
  const installed: Array<ManagedExchangeRecord> = [];
  return {
    installed,
    reconcile: vi.fn(() => Promise.resolve(reconciled)),
    replace: vi.fn(() => Promise.resolve(replaced)),
    install: (record) => {
      installed.push(record);
      return Promise.resolve(record);
    },
    markImported: vi.fn(() => Promise.resolve()),
    now: () => new Date("2026-07-14T12:00:00.000Z"),
  };
}

describe("importing a configuration with its key file", () => {
  test("with no match, installs the runnable record and marks it imported", async () => {
    const { configuration, key, record } = exportedPair();
    const deps = recordingDeps();
    const { record: installed, missingGrants } =
      await importManagedCommandLinePair(configuration, key, deps);
    expect(deps.reconcile).toHaveBeenCalledOnce();
    expect(deps.installed).toEqual([installed]);
    expect(installed.sharedSecret).toBe(record.sharedSecret);
    expect(runnableManagedExchange(installed)).toBe(true);
    expect(missingGrants).toEqual([]);
    expect(deps.markImported).toHaveBeenCalledWith(
      installed.id,
      "2026-07-14T12:00:00.000Z",
    );
  });

  test("a stored exchange holding the secret refuses, installing nothing", async () => {
    const { configuration, key, record } = exportedPair();
    const deps = recordingDeps({ kind: "held", label: "Riverbend" });
    const error = await rejectionOf(() =>
      importManagedCommandLinePair(configuration, key, deps),
    );
    expect(error).toBeInstanceOf(ManagedImportAlreadyHeldError);
    expect((error as ManagedImportAlreadyHeldError).label).toBe("Riverbend");
    expect(errorText(error)).not.toContain(record.sharedSecret);
    expect(deps.installed).toHaveLength(0);
    expect(deps.markImported).not.toHaveBeenCalled();
  });

  test("a stored exchange with its terms and side is offered, and nothing is written", async () => {
    const { configuration, key, record } = exportedPair();
    const copies = [
      { id: "stored", label: "Riverbend", state: "configuration-only" },
    ] as const;
    const deps = recordingDeps({ kind: "stored-copy", copies });
    const error = await rejectionOf(() =>
      importManagedCommandLinePair(configuration, key, deps),
    );
    expect(error).toBeInstanceOf(ManagedImportStoredCopyError);
    expect((error as ManagedImportStoredCopyError).copies).toEqual(copies);
    expect(errorText(error)).not.toContain(record.sharedSecret);
    expect(deps.installed).toHaveLength(0);
    expect(deps.markImported).not.toHaveBeenCalled();
  });

  test("the operator's answer reaches the reconciliation", async () => {
    const { configuration, key } = exportedPair();
    const at = "2026-07-14T12:00:00.000Z";
    for (const answer of [
      { into: { id: "stored" } },
      { besideIds: ["stored"] },
    ]) {
      const deps = recordingDeps();
      await importManagedCommandLinePair(configuration, key, deps, answer);
      expect(deps.reconcile).toHaveBeenCalledWith(
        expect.objectContaining({ side: "acceptor" }),
        at,
        answer,
      );
    }
  });

  test("a chosen configuration-only exchange is completed in place, installing nothing", async () => {
    const { configuration, key, record } = exportedPair();
    const deps = recordingDeps({ kind: "completed", record });
    const result = await importManagedCommandLinePair(
      configuration,
      key,
      deps,
      { into: { id: record.id } },
    );
    expect(result.record).toBe(record);
    expect(deps.installed).toHaveLength(0);
    expect(deps.markImported).not.toHaveBeenCalled();
  });

  test("a chosen exchange that changed since is refused, writing nothing", async () => {
    const { configuration, key } = exportedPair();
    const deps = recordingDeps({ kind: "chosen-copy-changed" });
    const error = await rejectionOf(() =>
      importManagedCommandLinePair(configuration, key, deps, {
        into: { id: "gone" },
      }),
    );
    expect(error).toBeInstanceOf(ManagedImportChosenCopyError);
    expect(deps.installed).toHaveLength(0);
  });

  test("a chosen exchange that runs here is replaced in place over the secret it holds, installing nothing", async () => {
    const { configuration, key, record } = exportedPair();
    const deps = recordingDeps(
      { kind: "replace", id: record.id, sharedSecret: STORED_SECRET },
      { kind: "replaced", record },
    );
    const result = await importManagedCommandLinePair(
      configuration,
      key,
      deps,
      { into: { id: record.id } },
    );
    expect(deps.replace).toHaveBeenCalledWith(
      expect.objectContaining({ id: record.id, sharedSecret: STORED_SECRET }),
      "2026-07-14T12:00:00.000Z",
      expect.objectContaining({ sharedSecret: record.sharedSecret }),
      "command-line",
      undefined,
    );
    expect(result.record).toBe(record);
    expect(deps.installed).toHaveLength(0);
    expect(deps.markImported).not.toHaveBeenCalled();
  });

  test("a replace a run holds off is refused as a run in progress", async () => {
    const { configuration, key, record } = exportedPair();
    const deps = recordingDeps(
      { kind: "replace", id: record.id, sharedSecret: STORED_SECRET },
      { kind: "run-in-flight" },
    );
    const error = await rejectionOf(() =>
      importManagedCommandLinePair(configuration, key, deps, {
        into: { id: record.id },
      }),
    );
    expect(error).toBeInstanceOf(ManagedImportChosenCopyError);
    expect((error as ManagedImportChosenCopyError).reason).toBe(
      "run-in-flight",
    );
    expect(errorText(error)).not.toContain(record.sharedSecret);
    expect(deps.installed).toHaveLength(0);
  });

  test("a replace that finds the saved sign-in changed asks again over what is stored, installing nothing", async () => {
    const { configuration, key, record } = exportedPair();
    const copies = [
      { id: record.id, label: "Riverbend", state: "runs-here" },
    ] as const;
    for (const again of [
      { kind: "stored-copy", copies },
      { kind: "no-match" },
    ] as const) {
      const deps = recordingDeps(again, { kind: "sign-in-changed" });
      deps.reconcile.mockResolvedValueOnce({
        kind: "replace",
        id: record.id,
        sharedSecret: STORED_SECRET,
      });
      const error = await rejectionOf(() =>
        importManagedCommandLinePair(configuration, key, deps, {
          into: { id: record.id },
        }),
      );
      expect(error).toMatchObject(
        again.kind === "stored-copy"
          ? { name: "ManagedImportStoredCopyError", copies }
          : { name: "ManagedImportChosenCopyError", reason: "changed" },
      );
      expect(deps.reconcile).toHaveBeenCalledTimes(2);
      expect(deps.reconcile.mock.calls[1][2]).toBeUndefined();
      expect(deps.replace).toHaveBeenCalledOnce();
      expect(deps.installed).toHaveLength(0);
    }
  });

  test("a malformed key file reaches no store step", async () => {
    const { configuration } = exportedPair();
    const deps = recordingDeps();
    await expect(
      importManagedCommandLinePair(configuration, "{not json", deps),
    ).rejects.toBeInstanceOf(ManagedKeyFileRefusedError);
    expect(deps.reconcile).not.toHaveBeenCalled();
    expect(deps.installed).toHaveLength(0);
  });

  test("the app's backup file given as the configuration is refused as one", async () => {
    const { record, key } = exportedPair();
    const backup = serializeManagedExchangeArtifact(
      encodeManagedExchangeArtifact(record),
    );
    const deps = recordingDeps();
    const error = await rejectionOf(() =>
      importManagedCommandLinePair(backup, key, deps),
    );
    expect(error).toBeInstanceOf(ManagedImportBackupNotConfigurationError);
    expect(errorText(error)).not.toContain(record.sharedSecret);
    expect(deps.reconcile).not.toHaveBeenCalled();
  });

  test("a failed import marker still reports the durable install", async () => {
    const { configuration, key } = exportedPair();
    const deps = recordingDeps();
    deps.markImported.mockImplementation(() =>
      Promise.reject(new Error("marker write failed")),
    );
    const { record } = await importManagedCommandLinePair(
      configuration,
      key,
      deps,
    );
    expect(deps.installed).toEqual([record]);
  });
});

describe("the secret reaches no log line and no request", () => {
  const consoleMethods = [
    "log",
    "info",
    "warn",
    "error",
    "debug",
    "trace",
  ] as const;
  let consoleSpies: Array<ReturnType<typeof vi.spyOn>>;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    consoleSpies = consoleMethods.map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    fetchSpy = vi.fn(() => Promise.reject(new Error("no request expected")));
    vi.stubGlobal("fetch", fetchSpy);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** Every argument any console method was called with, as text. */
  function everythingLogged(): string {
    return consoleSpies
      .flatMap((spy) => spy.mock.calls)
      .map((call: Array<unknown>) =>
        call.map((argument) => errorText(argument)).join(" "),
      )
      .join("\n");
  }

  test("an accepted pair, and every refusal of one, logs and sends nothing holding it", async () => {
    const { configuration, key, record } = exportedPair();
    await importManagedCommandLinePair(configuration, key, recordingDeps());
    await rejectionOf(() =>
      importManagedCommandLinePair(
        configuration,
        key,
        recordingDeps({ kind: "held", label: "" }),
      ),
    );
    await rejectionOf(() =>
      importManagedCommandLinePair(
        configuration,
        commandLineKeyText({ sharedSecret: record.sharedSecret, expires: 1 }),
        recordingDeps(),
      ),
    );
    await rejectionOf(() =>
      importManagedCommandLinePair("connection: [", key, recordingDeps()),
    );
    expect(everythingLogged()).not.toContain(record.sharedSecret);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("the relay key registration across the command-line files", () => {
  const REGISTRAR = {
    url: "https://relay.example.org:8443",
    exchangeId: "riverbend-q3",
  };
  const PENDING_SINCE = "2026-09-29T12:00:00.000Z";
  const OWN_TURN = "turns:relay.example.org:443?transport=tcp";
  const ownRelay = { turn: [OWN_TURN], stun: [] };

  test.each([
    ["no pending registration", {}],
    [
      "a pending registration",
      { relayRegistrationPendingSince: PENDING_SINCE },
    ],
  ])(
    "an exported pair with %s reads back with its registrar and marker",
    (_case, pending) => {
      const { record, configuration, key } = exportedPair({
        relayRegistrar: REGISTRAR,
        ownRelay,
        ...pending,
      });
      const imported = readManagedCommandLinePair(configuration, key);
      expect(imported.relayRegistrar).toEqual(REGISTRAR);
      expect(imported.relayRegistrationPendingSince).toBe(
        record.relayRegistrationPendingSince,
      );
      expect(imported).not.toHaveProperty("relayRegistrationPendingReason");
      // The registrar and the minted TURN entries beside it leave the stored
      // document, so a re-export writes the same file.
      expect(imported.exchangeFile).toEqual({
        formatVersion: 1,
        ...record.exchangeFile,
      });
      expect(imported.ownRelay).toEqual(ownRelay);
      expect(composeManagedCronExport(imported).config.text).toBe(
        configuration,
      );
    },
  );

  test("a fresh install of an imported pair keeps its registrar and marker", async () => {
    const { configuration, key } = exportedPair({
      relayRegistrar: REGISTRAR,
      relayRegistrationPendingSince: PENDING_SINCE,
      ownRelay,
    });
    const deps = recordingDeps();
    deps.install = (record) =>
      Promise.resolve(buildManagedExchangeRecord(managedInstallFields(record)));
    const { record: installed } = await importManagedCommandLinePair(
      configuration,
      key,
      deps,
    );
    expect(installed.relayRegistrar).toEqual(REGISTRAR);
    expect(installed.relayRegistrationPendingSince).toBe(PENDING_SINCE);
    expect(installed.ownRelay).toEqual(ownRelay);
  });

  test("a pair naming no registrar reads back with its own relay and no registrar", () => {
    const { configuration, key } = exportedPair({ ownRelay });
    const imported = readManagedCommandLinePair(configuration, key);
    expect(imported.ownRelay).toEqual(ownRelay);
    expect(imported).not.toHaveProperty("relayRegistrar");
  });

  test("a pair import whose key file misspells expires is refused naming the fields, never a value, and stores nothing", async () => {
    const { record, configuration } = exportedPair();
    const misspelledBound = "2026-12-31T00:00:00.000Z";
    const deps = recordingDeps();
    const error = await importManagedCommandLinePair(
      configuration,
      commandLineKeyText({
        sharedSecret: record.sharedSecret,
        expiry: misspelledBound,
        expire: record.sharedSecret,
      }),
      deps,
    ).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ManagedKeyFileRefusedError);
    expect((error as Error).message).toContain(
      'has the fields "expiry", "expire"',
    );
    expect(errorText(error)).not.toContain(misspelledBound);
    expect(errorText(error)).not.toContain(record.sharedSecret);
    expect(deps.installed).toEqual([]);
  });

  test("a pair import whose key file holds a previous secret lands without it and names it, never a value, and keeps the rotation history", async () => {
    const { record, configuration } = exportedPair();
    const previous = generateSharedSecret();
    const rotationHistory = [
      { verifier: generateSharedSecret(), expires: "2026-12-31T00:00:00.000Z" },
      { verifier: generateSharedSecret() },
    ];
    const result = await importManagedCommandLinePair(
      configuration,
      commandLineKeyText({
        sharedSecret: record.sharedSecret,
        previousSharedSecret: previous,
        previousExpires: "2026-12-31T00:00:00.000Z",
        rotationHistory,
      }),
      recordingDeps(),
    );
    expect(result.record.sharedSecret).toBe(record.sharedSecret);
    expect(result.record).not.toHaveProperty("previousSharedSecret");
    expect(result.record).not.toHaveProperty("previousExpires");
    expect(result.record.rotationHistory).toEqual(rotationHistory);
    expect(result.unreadKeyFileFields).toEqual([
      "previousSharedSecret",
      "previousExpires",
    ]);
    expect(JSON.stringify(result.unreadKeyFileFields)).not.toContain(previous);
  });

  test("a pair import keeps the newest entries of a rotation history longer than the record holds", async () => {
    const { record, configuration } = exportedPair();
    const rotationHistory = Array.from(
      { length: ROTATION_HISTORY_MAX_ENTRIES + 3 },
      () => ({ verifier: generateSharedSecret() }),
    );
    const result = await importManagedCommandLinePair(
      configuration,
      commandLineKeyText({
        sharedSecret: record.sharedSecret,
        rotationHistory,
      }),
      recordingDeps(),
    );
    expect(result.record.rotationHistory).toEqual(
      rotationHistory.slice(0, ROTATION_HISTORY_MAX_ENTRIES),
    );
  });

  test("a key file holding the longest history and every field, as the command line writes it, is under the import cap", () => {
    const entry = {
      verifier: generateSharedSecret(),
      expires: "2026-12-31T00:00:00.000Z",
    };
    const text = serializeKeyFile({
      sharedSecret: generateSharedSecret(),
      expires: entry.expires,
      rotationInFlightSince: entry.expires,
      relayRegistrationPendingSince: entry.expires,
      previousSharedSecret: generateSharedSecret(),
      previousExpires: entry.expires,
      rotationHistory: Array.from(
        { length: ROTATION_HISTORY_MAX_ENTRIES },
        () => entry,
      ),
    });
    expect(new TextEncoder().encode(text).byteLength).toBeLessThan(
      MAX_KEY_FILE_IMPORT_BYTES,
    );
    expect(readManagedCommandLineKeyFile(text).rotationHistory).toHaveLength(
      ROTATION_HISTORY_MAX_ENTRIES,
    );
  });

  test("the command-line export writes the rotation history and no previous secret, and the pair import reads the history back", async () => {
    const rotationHistory = [
      { verifier: generateSharedSecret(), expires: "2026-12-31T00:00:00.000Z" },
      { verifier: generateSharedSecret() },
    ];
    const { configuration, key } = exportedPair({ rotationHistory });
    const written = KeyFileSchema.parse(JSON.parse(key));
    expect(written.rotationHistory).toEqual(rotationHistory);
    expect(written).not.toHaveProperty("previousSharedSecret");
    expect(written).not.toHaveProperty("previousExpires");
    const result = await importManagedCommandLinePair(
      configuration,
      key,
      recordingDeps(),
    );
    expect(result.record.rotationHistory).toEqual(rotationHistory);
    expect(result).not.toHaveProperty("unreadKeyFileFields");
  });

  test("a key file whose rotation history is not the list Alcove writes is refused, naming the field and never a value", async () => {
    const { record, configuration } = exportedPair();
    const notAVerifier = "not-a-verifier-but-a-value-to-keep-out";
    const refusal = await importManagedCommandLinePair(
      configuration,
      commandLineKeyText({
        sharedSecret: record.sharedSecret,
        rotationHistory: [{ verifier: notAVerifier }],
      }),
      recordingDeps(),
    ).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(ManagedKeyFileRefusedError);
    expect(errorText(refusal)).toContain(
      "its rotationHistory is not the list Alcove writes",
    );
    expect(errorText(refusal)).not.toContain(notAVerifier);
    expect(errorText(refusal)).not.toContain(record.sharedSecret);
  });

  test("a pair import whose key file holds only fields it reads names none", async () => {
    const { configuration, key } = exportedPair();
    const result = await importManagedCommandLinePair(
      configuration,
      key,
      recordingDeps(),
    );
    expect(result).not.toHaveProperty("unreadKeyFileFields");
  });

  test("the configuration alone leaves out the registrar, says so, and imports the rest", async () => {
    const { configuration } = exportedPair({
      relayRegistrar: REGISTRAR,
      ownRelay,
    });
    const deps = recordingDeps();
    const { record, settingsLeftOut } = await importManagedExchangeFile(
      configuration,
      { ...UNREACHED_BACKUP_DEPS, install: deps.install },
    );
    expect(settingsLeftOut).toEqual([
      { kind: "relay-registrar-without-key-file" },
    ]);
    expect(record).not.toHaveProperty("relayRegistrar");
    const { connection } = record.exchangeFile;
    expect(connection).not.toHaveProperty("relayRegistrar");
    expect(connection).toHaveProperty("turn", [{ url: OWN_TURN }]);
    expect(composeManagedCronExportConfig(record).config.text).not.toContain(
      "relay_registrar",
    );
  });

  test("more TURN urls beside the registrar than an exchange keeps are refused, naming the bound", () => {
    const { configuration, key } = exportedPair({
      relayRegistrar: REGISTRAR,
      ownRelay,
    });
    const nine = Array.from(
      { length: 9 },
      (_, index) => `    - url: turn:relay${index}.example.org:3478\n`,
    ).join("");
    const edited = configuration.replace(
      `  turn:\n    - url: ${OWN_TURN}\n`,
      `  turn:\n${nine}`,
    );
    expect(edited).not.toBe(configuration);
    const error = thrownBy(() => readManagedCommandLinePair(edited, key));
    expect(error).toBeInstanceOf(ManagedConfigurationRefusedError);
    expect((error as Error).message).toBe(
      "This configuration's relay settings cannot be imported as written. " +
        "connection.turn names more than the 8 urls this app keeps. Leave " +
        "the ones you use. Then import it again.",
    );
  });

  test("a TURN entry with a fixed sign-in is left out by its place, and the rest imports", async () => {
    const { configuration, key } = exportedPair({
      relayRegistrar: REGISTRAR,
      ownRelay,
    });
    const credential = "turn-credential-not-stored";
    const edited = configuration.replace(
      `  turn:\n    - url: ${OWN_TURN}\n`,
      `  turn:\n    - url: ${OWN_TURN}\n` +
        '    - url: "turn:fixed.example.org,turn:fixed.example.org:443"\n' +
        "      username: fixed-operator\n" +
        `      credential: ${credential}\n`,
    );
    expect(edited).not.toBe(configuration);
    const deps = recordingDeps();
    const pair = await importManagedCommandLinePair(edited, key, deps);
    expect(pair.record.ownRelay).toEqual(ownRelay);
    expect(pair.record.relayRegistrar).toEqual(REGISTRAR);
    const alone = await importManagedExchangeFile(edited, {
      ...UNREACHED_BACKUP_DEPS,
      install: deps.install,
    });
    expect(alone.record.exchangeFile.connection).toHaveProperty("turn", [
      { url: OWN_TURN },
    ]);

    const fixed = { kind: "turn-fixed-sign-in", entry: 2 };
    expect(pair.settingsLeftOut).toEqual([fixed]);
    expect(alone.settingsLeftOut).toEqual([
      fixed,
      { kind: "relay-registrar-without-key-file" },
    ]);
    for (const text of [credential, "fixed-operator", "fixed.example.org"])
      expect(JSON.stringify([pair, alone])).not.toContain(text);
  });

  test("a url refused beside a fixed sign-in is named by its place in the file", () => {
    const { configuration, key } = exportedPair();
    const source = configuration.replace(
      "connection:\n",
      "connection:\n  turn:\n" +
        "    - {url: 'turn:pw=hidden.example.org', username: u, credential: hidden-too}\n" +
        "    - url: turn:b.example.org:70000\n",
    );
    const error = thrownBy(() => readManagedCommandLinePair(source, key));
    expect(error).toBeInstanceOf(ManagedConfigurationRefusedError);
    expect((error as Error).message).toMatch(
      /^This configuration's relay settings cannot be imported as written\. Entry 2 in connection\.turn: the turn url names a port/,
    );
    expect(errorText(error)).not.toContain("hidden");
  });

  test("a provider key behind only a fixed sign-in is imported", () => {
    const { configuration, key } = exportedPair();
    const source = configuration.replace(
      "connection:\n",
      "connection:\n  turn:\n" +
        "    - {url: 'turn:a.example.org', username: u, credential: c}\n" +
        "    - {provider: cloudflare, key_id: key-1, api_token: token-1}\n",
    );
    const read = readManagedCommandLinePairImport(source, key);
    expect(read.record.ownRelay).toEqual({
      turn: [],
      stun: [],
      provider: { provider: "cloudflare", keyId: "key-1" },
    });
    expect(read.unusedTurnProvider).toBe(false);
    expect(JSON.stringify(read)).not.toContain("token-1");
  });
});

describe("the exchange's own relay settings across the command-line files", () => {
  const ownRelay = {
    turn: ["turns:relay.example.org:443?transport=tcp", "turn:b.example.org"],
    stun: ["stun:stun.example.org:3478"],
    websocket: "wss://relay.example.org/relay",
  };
  const OPTIONS = "  options:\n    peer_timeout_ms: 120000\n";

  /** `configuration` with `lines` added to its connection block. */
  function withConnectionLines(configuration: string, lines: string): string {
    return configuration.replace("connection:\n", `connection:\n${lines}`);
  }

  test("an exported pair reads back with the same addresses, and a file's options are kept through a further export", () => {
    const { record, configuration, key } = exportedPair({ ownRelay });
    const imported = readManagedCommandLinePair(
      withConnectionLines(configuration, OPTIONS),
      key,
    );
    expect(imported.ownRelay).toEqual(ownRelay);
    expect(imported.exchangeFile.connection).toEqual({
      ...record.exchangeFile.connection,
      options: { peerTimeoutMs: 120_000 },
    });
    expect(heldSettings(imported)).toContain("connection.options");
    const again = composeManagedCronExport(imported).config.text;
    expect(again).toContain("peer_timeout_ms: 120000");
    expect(readManagedCommandLinePair(again, key)).toMatchObject({
      ownRelay,
      exchangeFile: imported.exchangeFile,
    });
  });

  test("imported alone, the addresses and options stay in the document and export back", () => {
    const { configuration } = exportedPair({ ownRelay });
    const source = withConnectionLines(configuration, OPTIONS);
    const record = readManagedCommandLineConfiguration(source);
    expect(record).not.toHaveProperty("ownRelay");
    expect(record.exchangeFile.connection).toMatchObject({
      turn: ownRelay.turn.map((url) => ({ url })),
      stun: ownRelay.stun,
      websocketRelay: ownRelay.websocket,
      options: { peerTimeoutMs: 120_000 },
    });
    expect(documentRelayRows(record.exchangeFile)).toEqual([
      { label: "TURN server urls", values: ownRelay.turn },
      { label: "STUN server urls", values: ownRelay.stun },
      { label: "WebSocket relay url", values: [ownRelay.websocket] },
    ]);
    const exportedAgain = composeManagedCronExportConfig(record).config.text;
    expect(parseYaml(exportedAgain)).toEqual(parseYaml(source));
  });

  test("the command-line guide's relay block imports", () => {
    const { configuration, key } = exportedPair();
    const guide = readFileSync(
      new URL("../../../../../site/guides/cli-invite.md", import.meta.url),
      "utf8",
    );
    const block = /^ {2}turn:\n {4}- url: .+\n/m.exec(guide)?.[0];
    if (block === undefined) throw new Error("the guide has no relay block");
    const source = withConnectionLines(configuration, block);
    expect(readManagedCommandLinePair(source, key).ownRelay?.turn).toEqual([
      block.trim().split("url: ")[1],
    ]);
    expect(() => readManagedCommandLineConfiguration(source)).not.toThrow();
  });

  test.each([
    [
      "a port no relay is dialed on",
      "  turn:\n    - url: turn:a.example.org\n    - url: turn:b.example.org:70000\n",
      "Entry 2 in connection.turn: the turn url names a port that is not " +
        "from 1 to 65535.",
      "b.example.org",
    ],
    [
      "a bad url after a provider entry",
      "  turn:\n    - {provider: cloudflare, key_id: k1, api_token: token-1}\n" +
        "    - url: turn:b.example.org:70000\n",
      "Entry 2 in connection.turn: the turn url names a port that is not " +
        "from 1 to 65535.",
      "b.example.org",
    ],
    [
      "a bad url after an entry joining two urls",
      "  turn:\n    - url: 'turn:a.example.org,turn:a.example.org:443'\n" +
        "    - url: turn:b.example.org:70000\n",
      "Entry 2 in connection.turn: the turn url names a port that is not " +
        "from 1 to 65535.",
      "b.example.org",
    ],
    [
      "a bad STUN url after an entry joining two urls",
      "  stun:\n    - 'stun:a.example.org,stun:a.example.org:3478'\n" +
        "    - stun:b.example.org:70000\n",
      "Entry 2 in connection.stun: the stun url names a port that is not " +
        "from 1 to 65535.",
      "b.example.org",
    ],
    [
      "a url that may hold a credential after a provider and a joined entry",
      "  turn:\n    - {provider: cloudflare, key_id: k1, api_token: token-1}\n" +
        "    - url: 'turn:a.example.org,turn:a.example.org:443'\n" +
        "    - url: turn:pw=hidden.example.org\n",
      "Entry 3 in connection.turn holds an = sign where a credential may be",
      "hidden",
    ],
    [
      "a url that may hold a credential",
      "  turn:\n    - url: turn:pw=hidden.example.org\n",
      "Entry 1 in connection.turn holds an = sign where a credential may be",
      "hidden",
    ],
    [
      "more STUN urls than an exchange keeps",
      `  stun:\n${"    - stun:s.example.org\n".repeat(9)}`,
      "connection.stun names more than the 8 urls this app keeps",
      "s.example.org",
    ],
    [
      "a url longer than the settings page takes",
      `  stun:\n    - stun:${"s".repeat(1100)}.example.org\n`,
      "Entry 1 in connection.stun: this url is longer than 1024 characters; " +
        "shorten it.",
      "sssss",
    ],
    [
      "an invitation's url on a port no relay is dialed on",
      "  invitation_relay:\n    turn:\n      - turn:a.example.org\n" +
        "      - turn:b.example.org:70000\n",
      "Entry 2 in connection.invitation_relay.turn: the turn url names a " +
        "port that is not from 1 to 65535.",
      "b.example.org",
    ],
    [
      "an invitation's bad url after an entry joining two urls",
      "  invitation_relay:\n    turn:\n" +
        "      - 'turn:a.example.org,turn:a.example.org:443'\n" +
        "      - turn:b.example.org:70000\n",
      "Entry 2 in connection.invitation_relay.turn: the turn url names a " +
        "port that is not from 1 to 65535.",
      "b.example.org",
    ],
    [
      "an invitation's TURN url that may hold a credential",
      "  invitation_relay:\n    turn:\n      - turn:pw=hidden.example.org\n",
      "Entry 1 in connection.invitation_relay.turn holds an = sign where " +
        "a credential may be",
      "hidden",
    ],
    [
      "an invitation's STUN url that may hold a credential",
      "  invitation_relay:\n    stun:\n      - stun:pw=hidden.example.org\n",
      "Entry 1 in connection.invitation_relay.stun holds an = sign where " +
        "a credential may be",
      "hidden",
    ],
    [
      "more urls than an invitation holds",
      "  invitation_relay:\n    turn:\n" +
        "      - turn:s.example.org\n".repeat(9),
      "connection.invitation_relay.turn",
      "s.example.org",
    ],
    [
      "more urls than an invitation holds, joined with commas",
      "  invitation_relay:\n    turn:\n      - " +
        `"${Array.from({ length: 9 }, (_, index) => `turn:s${index}.example.org`).join(",")}"\n`,
      "connection.invitation_relay.turn",
      "s1.example.org",
    ],
  ])(
    "%s is refused with or without the key file, by its setting and never its text",
    (_case, lines, says, unsaid) => {
      const { configuration, key } = exportedPair();
      const source = withConnectionLines(configuration, lines);
      for (const read of [
        () => readManagedCommandLinePair(source, key),
        () => readManagedCommandLineConfiguration(source),
      ]) {
        const error = thrownBy(read);
        expect(error).toBeInstanceOf(ManagedConfigurationRefusedError);
        expect((error as Error).message).toContain(says);
        expect((error as Error).message).not.toContain(unsaid);
      }
    },
  );

  test("an entry joining two urls that may hold a credential is named once", () => {
    const { configuration, key } = exportedPair();
    const source = withConnectionLines(
      configuration,
      "  stun:\n    - stun:s.example.org\n" +
        "    - 'stun:pw=hidden.example.org,stun:key=hidden.example.org'\n",
    );
    const error = thrownBy(() => readManagedCommandLinePair(source, key));
    expect((error as Error).message).toBe(
      "This configuration's relay settings cannot be imported as written. " +
        "Entry 2 in connection.stun holds an = sign where a credential may " +
        "be, and this app does not store one. Take that part out of the url. " +
        "Then import it again.",
    );
  });

  const TWO_PROVIDER_KEYS =
    "  turn:\n" +
    "    - {provider: cloudflare, key_id: k1, api_token: token-1}\n" +
    "    - url: turn:own.example.org\n" +
    "    - {provider: cloudflare, key_id: k2, api_token: '@./t'}\n";

  test("two provider keys are refused with the key file", () => {
    const { configuration, key } = exportedPair();
    const error = thrownBy(() =>
      readManagedCommandLinePair(
        withConnectionLines(configuration, TWO_PROVIDER_KEYS),
        key,
      ),
    );
    expect(error).toBeInstanceOf(ManagedConfigurationRefusedError);
    expect((error as Error).message).toContain(
      "connection.turn names more than one Cloudflare TURN key",
    );
    expect((error as Error).message).not.toContain("k1");
  });

  test("a provider key without the key file is left out by its place, and the rest imports", () => {
    const { configuration } = exportedPair();
    const read = readManagedCommandLineConfigurationImport(
      withConnectionLines(configuration, TWO_PROVIDER_KEYS),
    );
    expect(read.settingsLeftOut).toEqual([
      { kind: "turn-provider-without-key-file", entry: 1 },
      { kind: "turn-provider-without-key-file", entry: 3 },
    ]);
    expect(read.record.exchangeFile.connection).toHaveProperty("turn", [
      { url: "turn:own.example.org" },
    ]);
    for (const text of ["k1", "k2", "token-1"])
      expect(JSON.stringify(read)).not.toContain(text);
  });

  test("a configuration whose one TURN entry is left out states no turn", () => {
    const { configuration } = exportedPair({
      ownRelay: {
        turn: [],
        stun: [],
        provider: { provider: "cloudflare", keyId: "key-1" },
      },
    });
    expect(
      readManagedCommandLineConfiguration(configuration).exchangeFile
        .connection,
    ).not.toHaveProperty("turn");
  });

  test("a replace returns the kinds of relay and the partner fingerprint the stored exchange kept", async () => {
    const pin = `${"P".repeat(42)}A`;
    const stored = exportedPair({
      ownRelay,
      exchangeFile: {
        ...newExchange().exchangeFile,
        signing: { mode: "none", partnerFingerprint: pin },
      },
    }).record;
    const replace = async (overrides: Partial<NewManagedExchange>) => {
      const { configuration, key, record } = exportedPair(overrides);
      const replaced = applyManagedExchangeImportReplace(
        stored,
        record,
        "command-line",
      );
      return importManagedCommandLinePair(
        configuration,
        key,
        recordingDeps(
          { kind: "replace", id: stored.id, sharedSecret: STORED_SECRET },
          { kind: "replaced", record: replaced },
        ),
        { into: { id: stored.id } },
      );
    };
    expect(
      (
        await replace({
          ownRelay: { turn: [], stun: ["stun:new.example.org"] },
        })
      ).kept,
    ).toEqual({ relayKinds: ["turn", "websocket"], partnerFingerprint: pin });
    expect(
      await replace({ ownRelay, exchangeFile: stored.exchangeFile }),
    ).not.toHaveProperty("kept");
  });

  test.each([
    ["names every kind", ownRelay, ownRelay],
    [
      "names a STUN url alone",
      { turn: [], stun: ["stun:new.example.org"] },
      {
        turn: ["turn:stored.example.org"],
        stun: ["stun:new.example.org"],
        websocket: "wss://stored.example.org/",
        provider: { provider: "cloudflare", keyId: "stored" },
      },
    ],
    [
      "names a TURN url alone",
      { turn: ["turn:new.example.org"], stun: [] },
      {
        turn: ["turn:new.example.org"],
        stun: ["stun:stored.example.org"],
        websocket: "wss://stored.example.org/",
      },
    ],
  ])(
    "a pair that %s replaces the stored addresses of that kind and keeps the others",
    (_case, named, expected) => {
      const stored = exportedPair({
        ownRelay: {
          turn: ["turn:stored.example.org"],
          stun: ["stun:stored.example.org"],
          websocket: "wss://stored.example.org/",
          provider: { provider: "cloudflare", keyId: "stored" },
        },
      }).record;
      const imported = exportedPair({ ownRelay: named }).record;
      expect(
        applyManagedExchangeImportReplace(stored, imported, "command-line")
          .ownRelay,
      ).toEqual(expected);
    },
  );
});
