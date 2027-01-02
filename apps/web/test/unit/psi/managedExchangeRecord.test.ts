import { readFileSync } from "node:fs";

import {
  assembleExchangeSpec,
  connectionFromLocator,
} from "@alcove/exchange-file/exchangeFile";
import { describe, expect, test } from "vitest";
import { CSV_DELIMITER_DETECT } from "@alcove/csv/csvDelimiter";
import { FormatMigrationError } from "@alcove/document-schema/formatMigration";
import { InternalConsistencyError } from "@alcove/errors/errors";
import { KeyFileSchema } from "@alcove/session/keyFile";
import { MAX_REGISTRAR_RETRY_AFTER_SECONDS } from "@alcove/relay/relayRegistrarClient";
import { NO_DIRECT_CONNECTION_RELAYS } from "@alcove/failure-causes/failureCause";
import { ROTATION_HISTORY_MAX_ENTRIES } from "@alcove/session/rotationHistory";
import { ZodError } from "zod";
import { computeTermsHash } from "@alcove/records/exchangeRecord";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { handshakeRoleForRendezvousRole } from "@alcove/webrtc/rendezvous";
import { rotationHistoryPruneFixtures } from "@alcove/session/testing/rotationHistoryPruneFixtures";
import { termsAsTheRunStatedThem } from "@alcove/exchange/payloadExchange";

import { DEFAULT_RELAY_REFUSAL_CAUSES } from "@psi/transport/defaultRelayRefusal";
import { storedWorkingDirectoryUsable } from "@psi/managed/managedWorkingDirectory";

import {
  MANAGED_EXCHANGE_MIGRATIONS,
  MANAGED_EXCHANGE_SCHEMA_VERSION,
  MAX_LABEL_LENGTH,
  MAX_RECENT_RUNS,
  MAX_SCHEDULE_INTERVAL_DAYS,
  NO_DEFAULT_RELAY_REFUSAL,
  NO_HELD_APP_UPDATE,
  NO_SIGNING_IDENTITY,
  NO_STANDING_CONDITION,
  channelThisAppDoesNotRun,
  diagnoseManagedExchangeRecord,
  documentPartsThisAppDoesNotRun,
  managedAllowedRelays,
  managedOwnRelayRead,
  managedRelayUrlHold,
  managedSftpRunTarget,
  managedSigningFingerprint,
  parseManagedExchangeRecord,
  partitionReadableManagedExchanges,
  runnableManagedExchange,
  runnableManagedExchangeOrRefuse,
  safeParseManagedExchangeRecord,
  sftpDocumentNamesCredential,
  storedRecordAheadOfThisBuild,
} from "@psi/managed/managedExchangeRecord";
import {
  ManagedPartnerCertificateRefusalChangedError,
  applyManagedExchangePartnerSigningPin,
  applyManagedExchangeTrustedPartnerCertificate,
  partnerCertificateTrust,
  trustablePartnerCertificate,
} from "@psi/managed/managedRecordPartnerCertificate";
import {
  applyManagedExchangeCommandLinePair,
  applyManagedExchangeImportReplace,
} from "@psi/managed/managedRecordImport";
import {
  applyManagedExchangeLastRun,
  applyManagedExchangeStandingConditionCleared,
  recentRunsOf,
  standingConditionFrom,
} from "@psi/managed/managedRecordLastRun";
import {
  applyManagedExchangeLocalEdits,
  applyManagedExchangeWorkingDirectory,
} from "@psi/managed/managedRecordLocalEdits";
import {
  applyManagedExchangePreviousSecretDropped,
  applyManagedExchangeRotation,
  applyManagedExchangeRotationInFlight,
  applyManagedExchangeRotationInFlightCleared,
  rotationHistoryAfterRetiring,
  runRotationPrevious,
} from "@psi/managed/managedRecordRotation";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  connectionSettingsEdits,
  connectionSettingsTextFrom,
} from "@recurring/managedConnectionSettingsModel";
import {
  encodeManagedExchangeArtifact,
  reconstructRecordFromArtifact,
} from "@psi/managed/managedExchangeArtifact";
import { applyManagedExchangePayloadReceiveFill } from "@psi/managed/managedRecordTerms";
import { applyManagedExchangeReinviteRotation } from "@psi/managed/managedRecordReinvite";
import { applyManagedExchangeScheduleAdvance } from "@psi/managed/managedRecordSchedule";
import { managedKeyExchangeRole } from "@psi/managed/managedExchangeRun";

import {
  UNMOVABLE_CAUSE,
  UNMOVABLE_FIELD,
  atPreviousVersion,
  previousVersionMigrations,
} from "../../utils/storedFormatMigrations";
import { withTimeZone } from "../../utils/hostTimeZone";

import type {
  ManagedExchangeFailureKind,
  ManagedExchangeLastRun,
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
  ManagedHeldAppUpdate,
  ManagedStandingCondition,
  RunnableManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ManagedExchangeScheduleAdvance } from "@psi/managed/managedRecordSchedule";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { WebRTCExchangeLocator } from "@alcove/exchange-file/exchangeFile";

const TEST_RETIRED = { verifier: "A".repeat(43), at: 0 };

/** A certificate fingerprint of the canonical form, for this browser's own
 * signing identity. */
const SIGNING_FINGERPRINT = `${"S".repeat(42)}A`;

/** Another, for the partner's certificate. */
const PARTNER_FINGERPRINT = `${"P".repeat(42)}A`;
const OTHER_FINGERPRINT = `${"Q".repeat(42)}A`;

const linkageTerms = getDefaultLinkageTerms("County Health Dept");

const webrtcLocator: WebRTCExchangeLocator = {
  channel: "webrtc",
  host: "signaling.example.org",
  port: 3000,
  path: "/api/",
};

function exchangeFile() {
  return composeManagedExchangeFile({
    connection: webrtcLocator,
    linkageTerms,
  });
}

function newExchange(
  overrides: Partial<NewManagedExchange> = {},
): NewManagedExchange {
  return {
    label: "Riverbend quarterly",
    exchangeFile: exchangeFile(),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    ...overrides,
  };
}

/** A stored record narrowed the way every rotation caller narrows one: the
 * rotation and re-invite entry points take the record type that holds a secret. */
function runnableRecord(
  overrides: Partial<NewManagedExchange> = {},
): RunnableManagedExchangeRecord {
  return runnableManagedExchangeOrRefuse(
    buildManagedExchangeRecord(newExchange(overrides)),
  );
}

const schedule: ManagedExchangeSchedule = {
  anchor: "2026-01-06T14:00:00.000Z",
  intervalDays: 7,
  windowSeconds: 10_800,
  nextWindow: "2026-01-13T14:00:00.000Z",
  consecutiveMisses: 0,
};

describe("composeManagedExchangeFile", () => {
  test("composes a credential-free webrtc connection block", () => {
    const file = exchangeFile();
    expect(file.connection).toEqual(connectionFromLocator(webrtcLocator));
    expect(file.connection.channel).toBe("webrtc");
    // No authentication block: the secret lives in sharedSecret, never the
    // document.
    expect(file.authentication).toBeUndefined();
  });

  test("no credential is representable in the persisted document", () => {
    const file = exchangeFile();
    const server = (file.connection as { server?: Record<string, unknown> })
      .server;
    expect(server).toBeDefined();
    // The webrtc server locator has only host/port/path -- no PeerJS key, no
    // username, no relay credential.
    expect(Object.keys(server ?? {}).sort()).toEqual(["host", "path", "port"]);
    // Scanned as bare substrings, so a credential held as a VALUE (a PeerJS API
    // key, an SSH username) is caught wherever in the document it sits, not just a
    // property named for one.
    const serialized = JSON.stringify(file);
    expect(serialized).not.toContain("username");
    expect(serialized).not.toContain("key");
  });

  test("rejects a locator smuggling a credential-bearing field", () => {
    const smuggled = {
      ...webrtcLocator,
      // A PeerJS API key is not on the credential-free locator allowlist; the
      // strict endpoint schema rejects it rather than stripping it.
      key: "peerjs-secret",
    } as unknown as WebRTCExchangeLocator;
    expect(() =>
      composeManagedExchangeFile({ connection: smuggled, linkageTerms }),
    ).toThrow();
  });

  test("rejects an out-of-range port", () => {
    const badPort = { ...webrtcLocator, port: 70_000 };
    expect(() =>
      composeManagedExchangeFile({ connection: badPort, linkageTerms }),
    ).toThrow();
  });
});

describe("the stored field delimiter", () => {
  test("a chosen delimiter is composed into the stored document and survives a read", () => {
    const record = buildManagedExchangeRecord(
      newExchange({
        exchangeFile: composeManagedExchangeFile({
          connection: webrtcLocator,
          linkageTerms,
          csvDelimiter: "|",
        }),
      }),
    );
    expect(record.exchangeFile.csvDelimiter).toBe("|");
    expect(parseManagedExchangeRecord(record).exchangeFile.csvDelimiter).toBe(
      "|",
    );
  });

  test("the detect choice is stored as its own value, distinct from the field being absent", () => {
    const record = buildManagedExchangeRecord(
      newExchange({
        exchangeFile: composeManagedExchangeFile({
          connection: webrtcLocator,
          linkageTerms,
          csvDelimiter: CSV_DELIMITER_DETECT,
        }),
      }),
    );
    expect(record.exchangeFile.csvDelimiter).toBe(CSV_DELIMITER_DETECT);
    expect(parseManagedExchangeRecord(record).exchangeFile.csvDelimiter).toBe(
      CSV_DELIMITER_DETECT,
    );
  });

  test("a record holding no delimiter reads back with none, which its runs treat as a comma", () => {
    const record = buildManagedExchangeRecord(newExchange());
    expect(record.exchangeFile).not.toHaveProperty("csvDelimiter");
    expect(parseManagedExchangeRecord(record)).toEqual(record);
  });

  test("a delimiter outside the accepted set is refused at composition", () => {
    expect(() =>
      composeManagedExchangeFile({
        connection: webrtcLocator,
        linkageTerms,
        csvDelimiter: '"',
      }),
    ).toThrow();
  });
});

describe("buildManagedExchangeRecord", () => {
  test("assigns a fresh id and the v1 schemaVersion", () => {
    const record = buildManagedExchangeRecord(newExchange());
    expect(record.schemaVersion).toBe(MANAGED_EXCHANGE_SCHEMA_VERSION);
    expect(record.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    const other = buildManagedExchangeRecord(newExchange());
    expect(other.id).not.toBe(record.id);
  });

  test("round-trips through parse unchanged", () => {
    const record = buildManagedExchangeRecord(
      newExchange({
        workingDirectoryHandle: { name: "work" } as FileSystemDirectoryHandle,
        tokenMaxAgeDays: 90,
        expires: "2026-04-06T14:00:00.000Z",
        schedule,
      }),
    );
    expect(parseManagedExchangeRecord(record)).toEqual(record);
  });

  test("the opt-in policy fields default to absent", () => {
    const record = buildManagedExchangeRecord(newExchange());
    expect(record).not.toHaveProperty("tokenMaxAgeDays");
    expect(record).not.toHaveProperty("expires");
    expect(record).not.toHaveProperty("schedule");
    expect(record).not.toHaveProperty("workingDirectoryHandle");
    expect(record).not.toHaveProperty("lastRun");
  });

  test("enforces the label length cap at write", () => {
    const atCap = "x".repeat(MAX_LABEL_LENGTH);
    expect(() =>
      buildManagedExchangeRecord(newExchange({ label: atCap })),
    ).not.toThrow();
    const overCap = "x".repeat(MAX_LABEL_LENGTH + 1);
    expect(() =>
      buildManagedExchangeRecord(newExchange({ label: overCap })),
    ).toThrow();
  });

  test("rejects a malformed shared secret", () => {
    expect(() =>
      buildManagedExchangeRecord(newExchange({ sharedSecret: "not-a-secret" })),
    ).toThrow();
  });

  test("rejects an exchangeFile holding an authentication block", () => {
    const withAuth = {
      ...exchangeFile(),
      authentication: { sharedSecret: generateSharedSecret() },
    };
    expect(() =>
      buildManagedExchangeRecord(newExchange({ exchangeFile: withAuth })),
    ).toThrow();
  });
});

describe("no-input-content invariant", () => {
  test("the record holds only a folder pointer, never file contents", () => {
    const folder = { name: "work" } as FileSystemDirectoryHandle;
    const record = buildManagedExchangeRecord(
      newExchange({ workingDirectoryHandle: folder }),
    );
    expect(record.workingDirectoryHandle).toBe(folder);
    // The record's own fields hold no row value or file content: only the
    // pointer, the terms' column shape, the connection, and the secret.
    expect(Object.keys(record).sort()).toEqual([
      "defaultRelayRefusal",
      "exchangeFile",
      "heldAppUpdate",
      "id",
      "label",
      "schemaVersion",
      "sharedSecret",
      "side",
      "signingIdentity",
      "standingCondition",
      "workingDirectoryHandle",
    ]);
  });

  test("a stored record holding a separate input-file pointer reads without it", () => {
    // A record saved while the input was a pointer of its own reads as one
    // holding no folder, so its surfaces ask for the folder once and the old
    // pointer is never followed.
    const stored = {
      ...buildManagedExchangeRecord(newExchange({ schedule })),
      inputFileHandle: { name: "records.csv" },
    };
    const record = parseManagedExchangeRecord(stored);
    expect(record).not.toHaveProperty("inputFileHandle");
    expect(record).not.toHaveProperty("workingDirectoryHandle");
    expect(record.schedule).toEqual(schedule);
  });

  test("a stored record holding a separate results-folder pointer reads without it", () => {
    const stored = {
      ...buildManagedExchangeRecord(newExchange({ schedule })),
      outputDirectoryHandle: { name: "results" },
    };
    const record = parseManagedExchangeRecord(stored);
    expect(record).not.toHaveProperty("outputDirectoryHandle");
    expect(record).not.toHaveProperty("workingDirectoryHandle");
    expect(storedWorkingDirectoryUsable(record.workingDirectoryHandle)).toBe(
      false,
    );
  });
});

describe("a stored document holding a key the document schema does not read", () => {
  test.each(["expectedPayloadColumns", "zzProbeKey"])(
    "is refused for %s",
    (key) => {
      const built = buildManagedExchangeRecord(newExchange({ schedule }));
      const result = safeParseManagedExchangeRecord({
        ...built,
        exchangeFile: { ...built.exchangeFile, [key]: ["age"] },
      });
      if (result.success) throw new Error("the record parsed");
      expect(result.error).toBeInstanceOf(ZodError);
      expect((result.error as ZodError).issues).toMatchObject([
        {
          code: "unrecognized_keys",
          keys: [key],
          path: ["exchangeFile"],
        },
      ]);
    },
  );
});

describe("a record an earlier version stored", () => {
  const rename = { field: "label", storedName: "name" };
  const migrations = previousVersionMigrations(
    "A saved exchange",
    "schemaVersion",
    MANAGED_EXCHANGE_SCHEMA_VERSION,
    rename,
  );

  test("is migrated in memory, the stored value unchanged", () => {
    const record = buildManagedExchangeRecord(newExchange());
    const stored = atPreviousVersion({ ...record }, "schemaVersion", rename);
    const before = structuredClone(stored);

    expect(parseManagedExchangeRecord(stored, migrations)).toEqual(record);
    expect(stored).toEqual(before);
  });

  test("whose migration fails is refused naming the cause, the stored value unchanged", () => {
    const stored = {
      ...atPreviousVersion(
        { ...buildManagedExchangeRecord(newExchange()) },
        "schemaVersion",
        rename,
      ),
      [UNMOVABLE_FIELD]: true,
    };
    const before = structuredClone(stored);

    expect(() => parseManagedExchangeRecord(stored, migrations)).toThrow(
      UNMOVABLE_CAUSE,
    );
    expect(safeParseManagedExchangeRecord(stored).success).toBe(false);
    expect(stored).toEqual(before);
  });
});

describe("parseManagedExchangeRecord reader-rejects-unknown", () => {
  test("rejects an unrecognized schemaVersion rather than migrating", () => {
    const record = buildManagedExchangeRecord(newExchange());
    const future = { ...record, schemaVersion: "alcove-managed-exchange/v15" };
    const result = safeParseManagedExchangeRecord(future);
    expect(result.success).toBe(false);
    expect(() => parseManagedExchangeRecord(future)).toThrow();
  });

  test("tells a later schemaVersion from a damaged or earlier one", () => {
    const record = buildManagedExchangeRecord(newExchange());
    expect(
      storedRecordAheadOfThisBuild({
        ...record,
        schemaVersion: "alcove-managed-exchange/v15",
      }),
    ).toBe(true);
    for (const schemaVersion of [
      MANAGED_EXCHANGE_SCHEMA_VERSION,
      "alcove-managed-exchange/v3",
      "alcove-managed-exchange/v05",
      "alcove-managed-exchange/damaged",
    ])
      expect(storedRecordAheadOfThisBuild({ ...record, schemaVersion })).toBe(
        false,
      );
    expect(storedRecordAheadOfThisBuild({ ...record, label: 7 })).toBe(false);
  });

  test("writes and accepts the v14 schemaVersion", () => {
    const record = buildManagedExchangeRecord(newExchange());
    expect(MANAGED_EXCHANGE_SCHEMA_VERSION).toBe("alcove-managed-exchange/v14");
    expect(record.schemaVersion).toBe("alcove-managed-exchange/v14");
    expect(record.signingIdentity).toEqual(NO_SIGNING_IDENTITY);
    expect(safeParseManagedExchangeRecord(record).success).toBe(true);
  });

  test("migrates a v4 record to one that signs nothing, leaving the stored value as it was", () => {
    const record = buildManagedExchangeRecord(newExchange({ schedule }));
    const stored: Record<string, unknown> = {
      ...record,
      schemaVersion: "alcove-managed-exchange/v4",
    };
    delete stored.signingIdentity;
    const kept = structuredClone(stored);

    const migrated = parseManagedExchangeRecord(stored);

    expect(migrated).toEqual(record);
    expect(migrated.signingIdentity).toEqual({ kind: "none" });
    expect(runnableManagedExchange(migrated)).toBeDefined();
    expect(stored).toEqual(kept);
  });

  const sftpServer = {
    host: "sftp.example.org",
    path: "/exchange",
    username: "riverbend",
    hostKeyFingerprint: `SHA256:${"k".repeat(43)}`,
  };

  /** A record that runs over SFTP here, as a save from a run stores it. */
  function storedSftpRecord() {
    return buildManagedExchangeRecord({
      label: "Riverbend over SFTP",
      exchangeFile: composeManagedExchangeFile({
        connection: { channel: "sftp", server: sftpServer },
        linkageTerms,
      }),
      side: "acceptor",
      sharedSecret: generateSharedSecret(),
      sftpRelayUrl: "wss://relay.example.org/sftp",
    });
  }

  /** A runnable SFTP record naming its credentials by `@` reference, as a
   * command-line import stores it. */
  function storedSftpRecordWithCredentialReference() {
    return buildManagedExchangeRecord({
      label: "Riverbend from the command line",
      exchangeFile: assembleExchangeSpec({
        connection: {
          channel: "sftp",
          server: {
            ...sftpServer,
            privateKey: "@~/.ssh/id_alcove",
            privateKeyPassphrase: "@~/.ssh/id_alcove.pass",
          },
        },
        linkageTerms,
      }),
      side: "acceptor",
      sharedSecret: generateSharedSecret(),
      sftpRelayUrl: "wss://relay.example.org/sftp",
    });
  }

  /** A configuration-only SFTP record whose connection names its relay. */
  function storedSftpConfigurationWithRelay() {
    return buildManagedExchangeRecord({
      label: "Riverbend configuration",
      exchangeFile: assembleExchangeSpec({
        connection: {
          channel: "sftp",
          server: sftpServer,
          sftpRelay: "wss://relay.example.org/sftp",
        },
        linkageTerms,
      }),
    });
  }

  test.each([
    "alcove-managed-exchange/v7",
    "alcove-managed-exchange/v8",
    "alcove-managed-exchange/v9",
    "alcove-managed-exchange/v10",
    "alcove-managed-exchange/v11",
    "alcove-managed-exchange/v12",
    "alcove-managed-exchange/v13",
  ])(
    "reads a %s record as the same v14 record with every field kept, leaving the stored value as it was",
    (schemaVersion) => {
      for (const record of [
        buildManagedExchangeRecord(newExchange({ schedule })),
        storedSftpRecord(),
        storedSftpRecordWithCredentialReference(),
        storedSftpConfigurationWithRelay(),
      ]) {
        const stored = { ...record, schemaVersion };
        const kept = structuredClone(stored);

        expect(storedRecordAheadOfThisBuild(stored)).toBe(false);
        expect(parseManagedExchangeRecord(stored)).toEqual(record);
        expect(stored).toEqual(kept);
      }
    },
  );

  test.each([
    ["as that build stored it", undefined],
    ["malformed", "short"],
  ])(
    "a saved exchange v0.9.0-beta.2 moved a pin on reads without the replaced fingerprint, %s",
    (_what, malformed) => {
      const wrote = JSON.parse(
        readFileSync(
          new URL(
            "../../../../../packages/testkit/shipped/v0.9.0-beta.2/moved-pin.saved-exchange.json",
            import.meta.url,
          ),
          "utf8",
        ),
      ) as { exchangeFile: { signing: Record<string, unknown> } };
      expect(wrote.exchangeFile.signing).toHaveProperty("partnerPredecessor");
      if (malformed !== undefined)
        wrote.exchangeFile.signing["partnerPredecessor"] = malformed;

      const read = parseManagedExchangeRecord(wrote);

      expect(read.schemaVersion).toBe(MANAGED_EXCHANGE_SCHEMA_VERSION);
      expect(read.exchangeFile.signing).toEqual({
        mode: "certificate",
        partnerFingerprint: "qrtGOX_zlSFjlyM6-pB5iSagw8B7L-YTbCZB4qCjbDk",
      });
      expect(parseManagedExchangeRecord(read)).toEqual(read);
    },
  );

  // A record as production's v11 build stored it, written out rather than
  // built, so a member this build adds cannot hide in it.
  test("reads a stored v11 record as one that allows no blank column, with every member kept", () => {
    const stored = {
      schemaVersion: "alcove-managed-exchange/v11",
      id: "5b0f0a4e-6f8e-4a6b-9a58-6f0d4f1b8c11",
      label: "Riverbend quarterly",
      exchangeFile: JSON.parse(
        JSON.stringify(newExchange().exchangeFile),
      ) as unknown,
      side: "inviter",
      sharedSecret: newExchange().sharedSecret,
      schedule,
      lastRun: {
        at: "2026-12-26T09:00:00.000Z",
        outcome: "failed",
        failureKind: "terms-shortfall",
        singleColumnInput: true,
      },
      recentRuns: [
        {
          at: "2026-12-26T09:00:00.000Z",
          outcome: "failed",
          failureKind: "terms-shortfall",
          singleColumnInput: true,
        },
        { at: "2026-12-19T09:00:00.000Z", outcome: "succeeded" },
      ],
      standingCondition: { kind: "none" },
      signingIdentity: { kind: "none" },
      heldAppUpdate: { kind: "none" },
      defaultRelayRefusal: { kind: "none" },
    };
    const kept = structuredClone(stored);

    const read = parseManagedExchangeRecord(stored);

    expect(JSON.parse(JSON.stringify(read))).toEqual({
      ...kept,
      schemaVersion: MANAGED_EXCHANGE_SCHEMA_VERSION,
    });
    expect(read.exchangeFile.allowedBlankColumns).toBeUndefined();
    expect(stored).toEqual(kept);
  });

  test("keeps the @ reference credentials and the connection's relay through the v7 step", () => {
    const withReference = parseManagedExchangeRecord({
      ...storedSftpRecordWithCredentialReference(),
      schemaVersion: "alcove-managed-exchange/v7",
    });
    const configuration = parseManagedExchangeRecord({
      ...storedSftpConfigurationWithRelay(),
      schemaVersion: "alcove-managed-exchange/v7",
    });

    expect(withReference.schemaVersion).toBe("alcove-managed-exchange/v14");
    expect(sftpDocumentNamesCredential(withReference.exchangeFile)).toBe(true);
    expect(withReference.exchangeFile.connection).toMatchObject({
      server: { privateKey: "@~/.ssh/id_alcove" },
    });
    expect(configuration.exchangeFile.connection).toMatchObject({
      sftpRelay: "wss://relay.example.org/sftp",
    });
  });

  test("a v9 record holding only earlier failure kinds reads as the same v14 record, leaving the stored value as it was", () => {
    const earlierKinds: Array<ManagedExchangeLastRun["failureKind"]> = [
      "auth",
      "transport",
      "partner-refused-certificate",
      "terms-change",
      "cancelled",
    ];
    for (const failureKind of earlierKinds) {
      const record = buildManagedExchangeRecord(
        newExchange({
          schedule,
          lastRun: {
            at: "2026-07-14T09:00:00.000Z",
            outcome: "failed",
            failureKind,
          },
        }),
      );
      const stored = {
        ...record,
        schemaVersion: "alcove-managed-exchange/v9",
      };
      const kept = structuredClone(stored);

      expect(storedRecordAheadOfThisBuild(stored)).toBe(false);
      expect(parseManagedExchangeRecord(stored)).toEqual(record);
      expect(stored).toEqual(kept);
    }
  });

  test("holds both fingerprints of a changed server key, and refuses any other shape", () => {
    const saved = [`SHA256:${"a".repeat(42)}A`, `SHA256:${"b".repeat(42)}E`];
    const presented = `SHA256:${"c".repeat(42)}I`;
    const read = (changedServerKey: unknown) =>
      safeParseManagedExchangeRecord({
        ...buildManagedExchangeRecord(newExchange()),
        lastRun: {
          at: "2026-07-14T09:00:00.000Z",
          outcome: "failed",
          failureKind: "sftp-server-key-changed",
          changedServerKey,
        },
      });
    for (const held of [
      { saved, presented },
      { saved, presented, acceptedBefore: true },
    ])
      expect(read(held)).toMatchObject({
        success: true,
        data: { lastRun: { changedServerKey: held } },
      });
    for (const refused of [
      { saved: [], presented },
      { saved: ["@pins.txt"], presented },
      { saved, presented: "SHA256:short" },
      { saved },
      { saved, presented, acceptedBefore: false },
      { saved, presented, host: "sftp.example.org" },
    ])
      expect(read(refused).success).toBe(false);
  });

  test("holds a file-handling mismatch and a matched count, and refuses any other shape", () => {
    const read = (fields: Record<string, unknown>) =>
      safeParseManagedExchangeRecord({
        ...buildManagedExchangeRecord(newExchange()),
        lastRun: {
          at: "2026-07-14T09:00:00.000Z",
          outcome: "succeeded",
          ...fields,
        },
      });
    for (const held of [
      { fileHandling: { setting: "retain-files", thisSideOn: false } },
      {
        fileHandling: {
          setting: "retain-files",
          thisSideOn: true,
          separateFolders: true,
        },
      },
      { matchedRecords: { count: 0 } },
      { matchedRecords: { count: 41, reportedByPartner: true } },
      { stoppedAtTerms: true },
    ])
      expect(read(held)).toMatchObject({
        success: true,
        data: { lastRun: held },
      });
    for (const refused of [
      { fileHandling: { setting: "peer-timeout", thisSideOn: false } },
      {
        fileHandling: {
          setting: "retain-files",
          thisSideOn: true,
          folder: "/out",
        },
      },
      { matchedRecords: { count: -1 } },
      { matchedRecords: { count: 1.5 } },
      { matchedRecords: { count: 1, rows: ["a"] } },
      { matchedRecords: { count: 1, reportedByPartner: false } },
      { stoppedAtTerms: false },
    ])
      expect(read(refused).success).toBe(false);
  });

  test.each([
    "file-handling-mismatch",
    "partner-channel-not-reliable",
    "shared-name",
    "message-write-unconfirmed",
    "matching-column-blank",
    "sftp-server-key-changed",
  ] as const)("reads back the %s failure kind at v14", (failureKind) => {
    const record = buildManagedExchangeRecord(
      newExchange({
        lastRun: {
          at: "2026-07-14T09:00:00.000Z",
          outcome: "failed",
          failureKind,
        },
      }),
    );

    expect(record.schemaVersion).toBe("alcove-managed-exchange/v14");
    expect(parseManagedExchangeRecord(record).lastRun?.failureKind).toBe(
      failureKind,
    );
    expect(
      parseManagedExchangeRecord(JSON.parse(JSON.stringify(record))),
    ).toEqual(record);
  });

  test.each(["alcove-managed-exchange/v5", "alcove-managed-exchange/v6"])(
    "refuses a record stored under the staging literal %s as an earlier version no step leads from",
    (schemaVersion) => {
      const stored = {
        ...buildManagedExchangeRecord(newExchange({ schedule })),
        schemaVersion,
      };
      expect(storedRecordAheadOfThisBuild(stored)).toBe(false);
      expect(() => parseManagedExchangeRecord(stored)).toThrow(
        FormatMigrationError,
      );
    },
  );

  const storedHeldUpdate = {
    kind: "held",
    at: "2026-01-06T14:30:00.000Z",
    holders: ["run", "file"],
  } as const;
  const storedRelayRefusal = {
    kind: "refused",
    at: "2026-01-06T14:30:00.000Z",
    cause: "rate-limit",
    retryAfterSeconds: 600,
  } as const;

  test.each([
    [["heldAppUpdate"]],
    [["defaultRelayRefusal"]],
    [["heldAppUpdate", "defaultRelayRefusal"]],
  ])(
    "reads a v4 record with no %j as holding the none form, keeping the other field",
    (absent) => {
      const record = {
        ...buildManagedExchangeRecord(newExchange({ schedule })),
        heldAppUpdate: storedHeldUpdate,
        defaultRelayRefusal: storedRelayRefusal,
      };
      const stored: Record<string, unknown> = {
        ...record,
        schemaVersion: "alcove-managed-exchange/v4",
      };
      for (const field of absent) delete stored[field];
      const kept = structuredClone(stored);

      expect(parseManagedExchangeRecord(stored)).toEqual({
        ...record,
        heldAppUpdate: absent.includes("heldAppUpdate")
          ? NO_HELD_APP_UPDATE
          : storedHeldUpdate,
        defaultRelayRefusal: absent.includes("defaultRelayRefusal")
          ? NO_DEFAULT_RELAY_REFUSAL
          : storedRelayRefusal,
      });
      expect(stored).toEqual(kept);
    },
  );

  test("reads a default relay refusal naming each cause, with or without a wait", () => {
    for (const cause of DEFAULT_RELAY_REFUSAL_CAUSES)
      for (const wait of [{}, { retryAfterSeconds: 4200 }]) {
        const defaultRelayRefusal = {
          kind: "refused",
          at: "2026-01-06T14:30:00.000Z",
          cause,
          ...wait,
        };
        expect(
          parseManagedExchangeRecord({
            ...buildManagedExchangeRecord(newExchange()),
            defaultRelayRefusal,
          }).defaultRelayRefusal,
        ).toEqual(defaultRelayRefusal);
      }
  });

  test.each([
    ["an unknown cause", { cause: "busy" }],
    ["the registrar's own text", { cause: "other", reason: "held" }],
    ["a negative wait", { cause: "other", retryAfterSeconds: -1 }],
    ["a fractional wait", { cause: "other", retryAfterSeconds: 1.5 }],
    [
      "a wait past the bound",
      {
        cause: "other",
        retryAfterSeconds: MAX_REGISTRAR_RETRY_AFTER_SECONDS + 1,
      },
    ],
  ])("rejects a default relay refusal holding %s", (_name, fields) => {
    const stored = {
      ...buildManagedExchangeRecord(newExchange()),
      defaultRelayRefusal: {
        kind: "refused",
        at: "2026-01-06T14:30:00.000Z",
        ...fields,
      },
    };
    expect(safeParseManagedExchangeRecord(stored).success).toBe(false);
  });

  test.each([
    ["no holder", []],
    ["a holder twice", ["run", "run"]],
    ["an unknown holder", ["tab"]],
  ])("rejects a held app update naming %s", (_name, holders) => {
    const stored = {
      ...buildManagedExchangeRecord(newExchange()),
      heldAppUpdate: { kind: "held", at: "2026-01-06T14:30:00.000Z", holders },
    };
    expect(safeParseManagedExchangeRecord(stored).success).toBe(false);
  });

  test("refuses a record stored under the v2 literal by name", () => {
    // A v2 record's condition cannot hold the operator's answer, and no step
    // leads from the development literal, so the reader refuses it rather than
    // reading it as unanswered.
    const stored = {
      ...buildManagedExchangeRecord(newExchange()),
      schemaVersion: "alcove-managed-exchange/v2",
    };
    expect(() => parseManagedExchangeRecord(stored)).toThrow(
      new FormatMigrationError(
        MANAGED_EXCHANGE_MIGRATIONS,
        "alcove-managed-exchange/v2",
        MANAGED_EXCHANGE_SCHEMA_VERSION,
        "it has no migration from version alcove-managed-exchange/v2",
      ),
    );
  });

  test("rejects a record stored under the v1 literal", () => {
    const stored: Record<string, unknown> = {
      ...buildManagedExchangeRecord(newExchange()),
      schemaVersion: "alcove-managed-exchange/v1",
    };
    delete stored.standingCondition;
    expect(() => parseManagedExchangeRecord(stored)).toThrow(
      FormatMigrationError,
    );
  });

  test("rejects a record with no standingCondition: the field is required", () => {
    const stored: Record<string, unknown> = {
      ...buildManagedExchangeRecord(newExchange()),
    };
    delete stored.standingCondition;
    expect(safeParseManagedExchangeRecord(stored).success).toBe(false);
  });

  test("reads back every recorded failure kind, the terms shortfall included", () => {
    const kinds: Array<ManagedExchangeLastRun["failureKind"]> = [
      "auth",
      "transport",
      "storage",
      "custody-unreadable",
      "input",
      "terms-shortfall",
      "cancelled",
    ];
    for (const failureKind of kinds) {
      const record = buildManagedExchangeRecord(
        newExchange({
          lastRun: {
            at: "2026-07-14T09:00:00.000Z",
            outcome: "failed",
            failureKind,
          },
        }),
      );
      expect(parseManagedExchangeRecord(record).lastRun?.failureKind).toBe(
        failureKind,
      );
    }
  });

  test("refuses a handed-off failure kind, which no run records", () => {
    const stored = {
      ...buildManagedExchangeRecord(newExchange()),
      lastRun: {
        at: "2026-07-14T09:00:00.000Z",
        outcome: "failed",
        failureKind: "handed-off",
      },
    };
    expect(safeParseManagedExchangeRecord(stored).success).toBe(false);
  });

  test("reads back every recorded outcome, the skipped window included", () => {
    // A record written before an outcome was added holds one of the others, and
    // widening the enum leaves every one of them reading as it did.
    const outcomes: Array<ManagedExchangeLastRun["outcome"]> = [
      "succeeded",
      "failed",
      "desynced",
      "missed",
      "skipped",
    ];
    for (const outcome of outcomes) {
      const record = buildManagedExchangeRecord(
        newExchange({ lastRun: { at: "2026-07-14T09:00:00.000Z", outcome } }),
      );
      expect(parseManagedExchangeRecord(record).lastRun?.outcome).toBe(outcome);
    }
  });

  test("rejects an outcome it does not recognize rather than dropping the entry", () => {
    const future = {
      ...buildManagedExchangeRecord(newExchange()),
      lastRun: {
        at: "2026-07-14T09:00:00.000Z",
        outcome: "outcome-from-a-later-build",
      },
    };
    expect(safeParseManagedExchangeRecord(future).success).toBe(false);
  });

  test("a record written before a kind existed still reads unchanged", () => {
    // Widening the enum only adds members, so a stored entry an earlier build
    // wrote -- a linkage shortfall recorded as "input" -- loads and reads back unchanged.
    const legacy = {
      ...buildManagedExchangeRecord(newExchange()),
      lastRun: {
        at: "2026-07-14T09:00:00.000Z",
        outcome: "failed",
        failureKind: "input",
      },
    };
    expect(parseManagedExchangeRecord(legacy).lastRun).toEqual(legacy.lastRun);
  });

  test("reads a too-large entry that names whose set it was", () => {
    const lastRun = {
      at: "2026-07-14T09:00:00.000Z",
      outcome: "failed",
      failureKind: "too-large",
      tooLargeBound: "webrtc-message",
    } as const;
    for (const tooLargeSetOwner of ["local", "partner"]) {
      const written = {
        ...buildManagedExchangeRecord(newExchange()),
        lastRun: { ...lastRun, tooLargeSetOwner },
      };
      expect(parseManagedExchangeRecord(written).lastRun).toEqual(lastRun);
    }
  });

  test("reads back which bound a too-large refusal found the set over", () => {
    for (const tooLargeBound of [
      "partner-ceiling",
      "webrtc-message",
    ] as const) {
      const lastRun: ManagedExchangeLastRun = {
        at: "2026-07-14T09:00:00.000Z",
        outcome: "failed",
        failureKind: "too-large",
        tooLargeBound,
      };
      const record = buildManagedExchangeRecord(newExchange({ lastRun }));
      expect(parseManagedExchangeRecord(record).lastRun).toEqual(lastRun);
    }
  });

  test("reads back a too-large refusal whose set could not be counted", () => {
    const lastRun: ManagedExchangeLastRun = {
      at: "2026-07-14T09:00:00.000Z",
      outcome: "failed",
      failureKind: "too-large",
      setUncounted: true,
    };
    const record = buildManagedExchangeRecord(newExchange({ lastRun }));
    expect(parseManagedExchangeRecord(record).lastRun).toEqual(lastRun);
  });

  test("rejects an uncounted marker written as false", () => {
    const written = {
      ...buildManagedExchangeRecord(newExchange()),
      lastRun: {
        at: "2026-07-14T09:00:00.000Z",
        outcome: "failed",
        failureKind: "too-large",
        setUncounted: false,
      },
    };
    expect(safeParseManagedExchangeRecord(written).success).toBe(false);
  });

  test("reads a window that passed while the app was closed as stored, and admits its marker only as true", () => {
    const lastRun: ManagedExchangeLastRun = {
      at: "2026-07-14T09:00:00.000Z",
      outcome: "missed",
      appNotRunning: true,
    };
    const record = buildManagedExchangeRecord(newExchange({ lastRun }));
    expect(parseManagedExchangeRecord(record).lastRun).toStrictEqual(lastRun);
    expect(
      safeParseManagedExchangeRecord({
        ...record,
        lastRun: { ...lastRun, appNotRunning: false },
      }).success,
    ).toBe(false);
  });

  test.each([
    { oversizedInput: true as const },
    { missingInput: true as const },
    {},
  ])(
    "reads an input failure holding %o as stored, at the current version and at v10",
    (reading) => {
      const lastRun: ManagedExchangeLastRun = {
        at: "2026-07-14T09:00:00.000Z",
        outcome: "failed",
        failureKind: "input",
        ...reading,
      };
      const record = buildManagedExchangeRecord(newExchange({ lastRun }));
      expect(record.schemaVersion).toBe("alcove-managed-exchange/v14");
      for (const schemaVersion of [
        record.schemaVersion,
        "alcove-managed-exchange/v10",
      ])
        expect(
          parseManagedExchangeRecord({ ...record, schemaVersion }).lastRun,
        ).toStrictEqual(lastRun);
    },
  );

  test("reads back the blank columns a run stopped on, up to the longest name", () => {
    const blankColumns = [
      { name: "ssn", type: "ssn" as const },
      { name: "ssn 2", type: "ssn" as const, lastFourOnly: true as const },
      { name: "n".repeat(256), type: "last_name" as const },
    ];
    const lastRun: ManagedExchangeLastRun = {
      at: "2026-07-14T09:00:00.000Z",
      outcome: "failed",
      failureKind: "matching-column-blank",
      blankColumns,
    };
    const record = buildManagedExchangeRecord(newExchange({ lastRun }));
    expect(parseManagedExchangeRecord(record).lastRun).toStrictEqual(lastRun);
  });

  test.each([
    ["no column", []],
    ["an empty name", [{ name: "", type: "ssn" }]],
    ["a name past the longest", [{ name: "n".repeat(257), type: "ssn" }]],
    ["an unknown type", [{ name: "ssn", type: "social" }]],
    ["a member it does not know", [{ name: "ssn", type: "ssn", rows: 9 }]],
    [
      "a last-four mark that is not true",
      [{ name: "ssn", type: "ssn", lastFourOnly: false }],
    ],
    [
      "a last-four mark beside another type",
      [{ name: "phone", type: "phone_number", lastFourOnly: true }],
    ],
  ])("refuses blank columns naming %s", (_what, blankColumns) => {
    expect(
      safeParseManagedExchangeRecord({
        ...buildManagedExchangeRecord(newExchange()),
        lastRun: {
          at: "2026-07-14T09:00:00.000Z",
          outcome: "failed",
          failureKind: "matching-column-blank",
          blankColumns,
        },
      }).success,
    ).toBe(false);
  });

  test.each([
    "sftp-connections-refused",
    "sftp-sessions-cut-off",
    "sftp-server-sent-too-much",
    "sftp-sign-in",
    "sftp-sign-in-key-unusable",
    "sftp-sign-in-missing",
  ] as const)(
    "reads back a run that ended %s as its own kind",
    (failureKind) => {
      const lastRun: ManagedExchangeLastRun = {
        at: "2026-07-14T09:00:00.000Z",
        outcome: "failed",
        failureKind,
      };
      const record = buildManagedExchangeRecord(newExchange({ lastRun }));
      expect(parseManagedExchangeRecord(record).lastRun).toStrictEqual(lastRun);
    },
  );

  test.each(
    [
      ...NO_DIRECT_CONNECTION_RELAYS.map((relay) => ({
        failureKind: "no-direct-connection" as const,
        noDirectConnectionRelay: relay,
      })),
      {
        failureKind: "no-direct-connection" as const,
        noDirectConnectionRelay: "none" as const,
        defaultRelayOff: true as const,
      },
      { failureKind: "transport" as const, defaultRelayOff: true as const },
    ].map((reading) => [reading]),
  )("reads back a connection the networks did not allow: %o", (reading) => {
    const lastRun: ManagedExchangeLastRun = {
      at: "2026-07-14T09:00:00.000Z",
      outcome: "failed",
      ...reading,
    };
    const record = buildManagedExchangeRecord(newExchange({ lastRun }));
    expect(parseManagedExchangeRecord(record).lastRun).toStrictEqual(lastRun);
  });

  test.each([
    { noDirectConnectionRelay: "turn:relay.example.org" },
    { defaultRelayOff: false },
  ])("refuses a relay reading outside its closed set: %o", (reading) => {
    const record = buildManagedExchangeRecord(newExchange());
    const read = (added: object): boolean =>
      safeParseManagedExchangeRecord({
        ...record,
        lastRun: {
          at: "2026-07-14T09:00:00.000Z",
          outcome: "failed",
          failureKind: "no-direct-connection",
          ...added,
        },
      }).success;
    expect(read({})).toBe(true);
    expect(read(reading)).toBe(false);
  });

  test.each([
    "alcove-managed-exchange/v10",
    "alcove-managed-exchange/v12",
    "alcove-managed-exchange/v13",
    "alcove-managed-exchange/v14",
  ])("reads a %s record's transport failure as stored", (schemaVersion) => {
    const lastRun: ManagedExchangeLastRun = {
      at: "2026-07-14T09:00:00.000Z",
      outcome: "failed",
      failureKind: "transport",
    };
    const record = buildManagedExchangeRecord(newExchange({ lastRun }));
    expect(
      parseManagedExchangeRecord({
        ...record,
        schemaVersion,
      }).lastRun,
    ).toStrictEqual(lastRun);
  });

  test("reads back a failed save marked that the next run can reach the partner", () => {
    const lastRun: ManagedExchangeLastRun = {
      at: "2026-07-14T09:00:00.000Z",
      outcome: "failed",
      failureKind: "storage",
      nextRunHeals: true,
    };
    const record = buildManagedExchangeRecord(newExchange({ lastRun }));
    expect(parseManagedExchangeRecord(record).lastRun).toEqual(lastRun);
  });

  test("rejects a next-run marker written as false", () => {
    const written = {
      ...buildManagedExchangeRecord(newExchange()),
      lastRun: {
        at: "2026-07-14T09:00:00.000Z",
        outcome: "failed",
        failureKind: "storage",
        nextRunHeals: false,
      },
    };
    expect(safeParseManagedExchangeRecord(written).success).toBe(false);
  });

  test.each(["no-token", 401, 403, 404] as const)(
    "keeps why a TURN key stopped a run: %s",
    (reason) => {
      const lastRun: ManagedExchangeLastRun = {
        at: "2026-07-14T09:00:00.000Z",
        outcome: "failed",
        failureKind: "turn-provider-credential",
        turnKeyFailure: { provider: "cloudflare", reason },
      };
      const record = buildManagedExchangeRecord(newExchange({ lastRun }));
      expect(parseManagedExchangeRecord(record).lastRun).toEqual(lastRun);
    },
  );

  test.each([
    { provider: "cloudflare", reason: 500 },
    { provider: "cloudflare", reason: "no-token", keyId: "0123456789abcdef" },
  ])("rejects a TURN key failure it does not recognize: %o", (failure) => {
    const written = {
      ...buildManagedExchangeRecord(newExchange()),
      lastRun: {
        at: "2026-07-14T09:00:00.000Z",
        outcome: "failed",
        failureKind: "turn-provider-credential",
        turnKeyFailure: failure,
      },
    };
    expect(safeParseManagedExchangeRecord(written).success).toBe(false);
  });

  test("rejects a bound it does not recognize", () => {
    const future = {
      ...buildManagedExchangeRecord(newExchange()),
      lastRun: {
        at: "2026-07-14T09:00:00.000Z",
        outcome: "failed",
        failureKind: "too-large",
        tooLargeBound: "message-file",
      },
    };
    expect(safeParseManagedExchangeRecord(future).success).toBe(false);
  });

  test("rejects a failure kind it does not recognize rather than dropping it", () => {
    // The reader-rejects-unknown rule's converse: a kind a later build added is
    // refused whole and loudly, never read with the kind silently absent.
    const future = {
      ...buildManagedExchangeRecord(newExchange()),
      lastRun: {
        at: "2026-07-14T09:00:00.000Z",
        outcome: "failed",
        failureKind: "kind-from-a-later-build",
      },
    };
    expect(safeParseManagedExchangeRecord(future).success).toBe(false);
  });
});

describe("applyManagedExchangeLocalEdits", () => {
  test("edits the label in place without touching the document or secret", () => {
    const record = buildManagedExchangeRecord(newExchange());
    const edited = applyManagedExchangeLocalEdits(record, {
      label: "Riverbend monthly",
    });
    expect(edited.label).toBe("Riverbend monthly");
    expect(edited.exchangeFile).toEqual(record.exchangeFile);
    expect(edited.sharedSecret).toBe(record.sharedSecret);
    expect(edited.id).toBe(record.id);
    // The input record is not mutated.
    expect(record.label).toBe("Riverbend quarterly");
  });

  test("sets and drops the schedule and the max-age policy", () => {
    const record = buildManagedExchangeRecord(newExchange());
    const withSchedule = applyManagedExchangeLocalEdits(record, {
      schedule,
      tokenMaxAgeDays: 30,
    });
    expect(withSchedule.schedule).toEqual(schedule);
    expect(withSchedule.tokenMaxAgeDays).toBe(30);

    const dropped = applyManagedExchangeLocalEdits(withSchedule, {
      schedule: null,
      tokenMaxAgeDays: null,
    });
    expect(dropped).not.toHaveProperty("schedule");
    expect(dropped).not.toHaveProperty("tokenMaxAgeDays");
  });

  test("sets and drops the document's field delimiter", () => {
    const record = buildManagedExchangeRecord(newExchange());
    const set = applyManagedExchangeLocalEdits(record, { csvDelimiter: "|" });
    expect(set.exchangeFile.csvDelimiter).toBe("|");

    const dropped = applyManagedExchangeLocalEdits(set, { csvDelimiter: null });
    expect(dropped.exchangeFile).not.toHaveProperty("csvDelimiter");
    expect(dropped.exchangeFile).toEqual(record.exchangeFile);
  });

  test("re-validates the label cap on edit", () => {
    const record = buildManagedExchangeRecord(newExchange());
    expect(() =>
      applyManagedExchangeLocalEdits(record, {
        label: "x".repeat(MAX_LABEL_LENGTH + 1),
      }),
    ).toThrow();
  });

  test("sets and drops the connection's allowed relays, leaving the rest of the connection", () => {
    const record = buildManagedExchangeRecord(newExchange());
    const set = applyManagedExchangeLocalEdits(record, {
      allowedRelays: ["relay.example.org"],
      retentionDisposition: "Filed with the program office.",
    });
    expect(set.exchangeFile.connection).toEqual({
      ...record.exchangeFile.connection,
      allowedRelays: ["relay.example.org"],
    });
    expect(set.exchangeFile.retentionDisposition).toBe(
      "Filed with the program office.",
    );
    expect(managedAllowedRelays(set.exchangeFile)).toEqual([
      "relay.example.org",
    ]);

    const dropped = applyManagedExchangeLocalEdits(set, {
      allowedRelays: null,
    });
    expect(dropped.exchangeFile.connection).toEqual(
      record.exchangeFile.connection,
    );
    expect(managedAllowedRelays(dropped.exchangeFile)).toBeUndefined();
    expect(set.exchangeFile.connection).toMatchObject({
      allowedRelays: ["relay.example.org"],
    });
  });

  test("an empty list is set as one", () => {
    const edited = applyManagedExchangeLocalEdits(
      buildManagedExchangeRecord(newExchange()),
      { allowedRelays: [] },
    );
    expect(managedAllowedRelays(edited.exchangeFile)).toEqual([]);
  });

  test("an allowed relay off the library's entry form is refused", () => {
    const record = buildManagedExchangeRecord(newExchange());
    expect(() =>
      applyManagedExchangeLocalEdits(record, {
        allowedRelays: ["turns:relay.example.org:443"],
      }),
    ).toThrow();
  });

  test("allowed relays on a connection other than webrtc are refused, not dropped", () => {
    const record = buildManagedExchangeRecord({
      label: "Riverbend quarterly",
      exchangeFile: assembleExchangeSpec({
        connection: connectionFromLocator({
          channel: "filedrop",
          path: "/exchange",
        }),
        linkageTerms,
      }),
    });
    expect(() =>
      applyManagedExchangeLocalEdits(record, {
        allowedRelays: ["relay.example.org"],
      }),
    ).toThrow(/webrtc connection, not filedrop/);
  });

  test("an edit that does not touch the policy leaves expires untouched", () => {
    const record = buildManagedExchangeRecord(
      newExchange({ tokenMaxAgeDays: 90, expires: "2026-04-06T14:00:00.000Z" }),
    );
    const edited = applyManagedExchangeLocalEdits(record, {
      label: "Riverbend monthly",
    });
    expect(edited.expires).toBe("2026-04-06T14:00:00.000Z");
    expect(edited.tokenMaxAgeDays).toBe(90);
  });

  // The settings card sends the policy on every save, `null` while it is off.
  test("a save restating a set policy leaves expires untouched", () => {
    const record = buildManagedExchangeRecord(
      newExchange({ tokenMaxAgeDays: 90, expires: "2026-04-06T14:00:00.000Z" }),
    );
    const edited = applyManagedExchangeLocalEdits(record, {
      label: "Riverbend monthly",
      tokenMaxAgeDays: 90,
    });
    expect(edited.expires).toBe("2026-04-06T14:00:00.000Z");
    expect(edited.tokenMaxAgeDays).toBe(90);
  });

  test("a save restating no policy keeps a bound held without one", () => {
    const record = buildManagedExchangeRecord(
      newExchange({ expires: "2026-04-06T14:00:00.000Z" }),
    );
    expect(record).not.toHaveProperty("tokenMaxAgeDays");
    const edited = applyManagedExchangeLocalEdits(record, {
      label: "Renamed",
      tokenMaxAgeDays: null,
    });
    expect(edited.label).toBe("Renamed");
    expect(edited.expires).toBe("2026-04-06T14:00:00.000Z");
    expect(edited).not.toHaveProperty("tokenMaxAgeDays");
  });

  test("a save restating a policy on a record with no bound stamps none", () => {
    const record = buildManagedExchangeRecord(
      newExchange({ tokenMaxAgeDays: 90 }),
    );
    expect(record).not.toHaveProperty("expires");
    const edited = applyManagedExchangeLocalEdits(record, {
      label: "Renamed",
      tokenMaxAgeDays: 90,
    });
    expect(edited).not.toHaveProperty("expires");
  });

  // The security corner: editing the max-token-age policy re-derives `expires`
  // conservatively -- an edit never pushes the bound later than the anchor
  // derivation (docs/spec/MANAGED_EXCHANGE_RECORD.md, the `expires` row). The four
  // cases are pinned here at the edit boundary; the pure derivation is unit-tested
  // in managedTokenAgeEdit.test.ts.
  const MS_PER_DAY = 86_400_000;
  const anchor = Date.parse("2026-01-01T00:00:00.000Z");
  const expires90 = new Date(anchor + 90 * MS_PER_DAY).toISOString();
  const editNow = anchor + 200 * MS_PER_DAY;

  test("shortening the policy recomputes expires earlier from the anchor", () => {
    const record = buildManagedExchangeRecord(
      newExchange({ tokenMaxAgeDays: 90, expires: expires90 }),
    );
    const edited = applyManagedExchangeLocalEdits(
      record,
      { tokenMaxAgeDays: 30 },
      editNow,
    );
    expect(edited.tokenMaxAgeDays).toBe(30);
    expect(edited.expires).toBe(
      new Date(anchor + 30 * MS_PER_DAY).toISOString(),
    );
    expect(Date.parse(edited.expires as string)).toBeLessThan(
      Date.parse(expires90),
    );
  });

  test("lengthening the policy keeps the current bound (no extension without a rotation)", () => {
    const record = buildManagedExchangeRecord(
      newExchange({ tokenMaxAgeDays: 90, expires: expires90 }),
    );
    const edited = applyManagedExchangeLocalEdits(
      record,
      { tokenMaxAgeDays: 365 },
      editNow,
    );
    expect(edited.tokenMaxAgeDays).toBe(365);
    expect(edited.expires).toBe(expires90);
  });

  test("adding a policy where none existed stamps now + days", () => {
    const record = buildManagedExchangeRecord(newExchange());
    expect(record).not.toHaveProperty("expires");
    const edited = applyManagedExchangeLocalEdits(
      record,
      { tokenMaxAgeDays: 30 },
      editNow,
    );
    expect(edited.tokenMaxAgeDays).toBe(30);
    expect(edited.expires).toBe(
      new Date(editNow + 30 * MS_PER_DAY).toISOString(),
    );
  });

  test("clearing the policy drops the policy and keeps the bound", () => {
    const record = buildManagedExchangeRecord(
      newExchange({ tokenMaxAgeDays: 90, expires: expires90 }),
    );
    const edited = applyManagedExchangeLocalEdits(
      record,
      { tokenMaxAgeDays: null },
      editNow,
    );
    expect(edited).not.toHaveProperty("tokenMaxAgeDays");
    expect(edited.expires).toBe(expires90);
  });

  test("clearing the policy keeps a bound earlier than the policy's stamp", () => {
    // A re-invite stamps the invitation's expiry, earlier than the policy's.
    const inviteExpires = new Date(anchor + 3_600_000).toISOString();
    const record = buildManagedExchangeRecord(
      newExchange({ tokenMaxAgeDays: 90, expires: inviteExpires }),
    );
    const edited = applyManagedExchangeLocalEdits(
      record,
      { label: "Renamed", tokenMaxAgeDays: null },
      anchor + 60_000,
    );
    expect(edited).not.toHaveProperty("tokenMaxAgeDays");
    expect(edited.expires).toBe(inviteExpires);
  });
});

describe("applyManagedExchangePayloadReceiveFill", () => {
  test("records the filled list in the stored terms and nothing else", () => {
    const record = runnableRecord({ schedule });
    const filled = applyManagedExchangePayloadReceiveFill(record, [
      "program",
      "enrolled",
    ]);
    expect(filled.exchangeFile.linkageTerms.payload?.receive).toEqual([
      { name: "program" },
      { name: "enrolled" },
    ]);
    expect({
      ...filled.exchangeFile.linkageTerms,
      payload: undefined,
    }).toEqual({ ...record.exchangeFile.linkageTerms, payload: undefined });
    expect(filled.sharedSecret).toBe(record.sharedSecret);
    expect(filled.schedule).toEqual(record.schedule);
  });

  test("the filled record's terms re-derive the first run's agreed-terms hash", async () => {
    // The first run hashed this party's terms as stated on the wire: send
    // stated from the stored metadata, receive unset. The record the fill
    // wrote, stated the same way, hashes to that value.
    const metadata: Metadata = [
      { name: "ssn", type: "ssn", role: "linkage", isPayload: false },
      { name: "visit", type: "other", role: "payload", isPayload: true },
    ];
    const record = runnableRecord({
      exchangeFile: composeManagedExchangeFile({
        connection: webrtcLocator,
        linkageTerms,
        metadata,
      }),
    });
    const partnerStated: LinkageTerms = {
      ...getDefaultLinkageTerms("Partner Clinic"),
      payload: { send: [{ name: "program", description: "enrolled" }] },
    };
    const statedTerms = (from: ManagedExchangeRecord) =>
      termsAsTheRunStatedThem(from.exchangeFile.linkageTerms, {
        metadata: from.exchangeFile.metadata,
      }).terms;
    const runHash = await computeTermsHash(statedTerms(record), partnerStated);
    const filled = applyManagedExchangePayloadReceiveFill(record, ["program"]);
    expect(statedTerms(filled).payload).toEqual({
      send: [{ name: "visit" }],
      receive: [{ name: "program" }],
    });
    expect(await computeTermsHash(statedTerms(filled), partnerStated)).toBe(
      runHash,
    );
  });

  test("refuses terms that already state the list", () => {
    const record = runnableRecord({
      exchangeFile: composeManagedExchangeFile({
        connection: webrtcLocator,
        linkageTerms: { ...linkageTerms, payload: { receive: [] } },
      }),
    });
    expect(() =>
      applyManagedExchangePayloadReceiveFill(record, ["program"]),
    ).toThrow("already state payload.receive");
  });
});

describe("applyManagedExchangeRotation", () => {
  test("a string expires sets the bound; the secret advances", () => {
    const record = runnableRecord();
    const rotatedSecret = generateSharedSecret();
    const rotated = applyManagedExchangeRotation(
      record,
      {
        sharedSecret: rotatedSecret,
        expires: "2026-10-06T14:00:00.000Z",
      },
      TEST_RETIRED,
    );
    expect(rotated.sharedSecret).toBe(rotatedSecret);
    expect(rotated.expires).toBe("2026-10-06T14:00:00.000Z");
  });

  test("a null expires deletes the key, not merely sets it undefined", () => {
    const record = runnableRecord({ expires: "2026-04-06T14:00:00.000Z" });
    const rotated = applyManagedExchangeRotation(
      record,
      {
        sharedSecret: generateSharedSecret(),
        expires: null,
      },
      TEST_RETIRED,
    );
    expect(rotated).not.toHaveProperty("expires");
  });

  test("touches only the rotation fields; everything else survives", () => {
    const record = runnableRecord({ tokenMaxAgeDays: 90, schedule });
    const rotated = applyManagedExchangeRotation(
      record,
      {
        sharedSecret: generateSharedSecret(),
        expires: null,
      },
      TEST_RETIRED,
    );
    expect(rotated.id).toBe(record.id);
    expect(rotated.label).toBe(record.label);
    expect(rotated.exchangeFile).toEqual(record.exchangeFile);
    expect(rotated.side).toBe(record.side);
    expect(rotated.tokenMaxAgeDays).toBe(90);
    expect(rotated.schedule).toEqual(schedule);
  });

  test("rejects a malformed rotated secret at this pure layer", () => {
    const record = runnableRecord();
    expect(() =>
      applyManagedExchangeRotation(
        record,
        {
          sharedSecret: "not-a-secret",
          expires: null,
        },
        TEST_RETIRED,
      ),
    ).toThrow();
  });

  test("does not mutate the input record", () => {
    const record = runnableRecord({ expires: "2026-04-06T14:00:00.000Z" });
    const originalSecret = record.sharedSecret;
    applyManagedExchangeRotation(
      record,
      {
        sharedSecret: generateSharedSecret(),
        expires: null,
      },
      TEST_RETIRED,
    );
    expect(record.sharedSecret).toBe(originalSecret);
    expect(record.expires).toBe("2026-04-06T14:00:00.000Z");
  });
});

describe("the rotation history", () => {
  const AT = Date.parse("2026-07-14T12:00:00.000Z");
  const PAST = "2026-07-01T00:00:00.000Z";
  const FUTURE = "2026-12-31T00:00:00.000Z";
  const entry = (expires?: string) => ({
    verifier: generateSharedSecret(),
    ...(expires !== undefined ? { expires } : {}),
  });
  const retired = (verifier = generateSharedSecret()) => ({
    verifier,
    at: AT,
  });

  test("a run's rotation puts the retired secret's entry, with its expires, at the head", () => {
    const older = entry(FUTURE);
    const record = runnableRecord({
      expires: FUTURE,
      rotationHistory: [older],
    });
    const verifier = generateSharedSecret();
    const rotated = applyManagedExchangeRotation(
      record,
      { sharedSecret: generateSharedSecret(), expires: null },
      retired(verifier),
    );
    expect(rotated.rotationHistory).toEqual([
      { verifier, expires: FUTURE },
      older,
    ]);
  });

  test("a re-invite puts the retired secret's entry at the head", () => {
    const record = runnableRecord();
    const verifier = generateSharedSecret();
    const reinvited = applyManagedExchangeReinviteRotation(
      record,
      {
        sharedSecret: generateSharedSecret(),
        expires: null,
        signalingServer: { host: "signaling.example.org" },
      },
      retired(verifier),
    );
    expect(reinvited.rotationHistory).toEqual([{ verifier }]);
  });

  test("keeps at most the newest entries the bound allows", () => {
    const full = Array.from({ length: ROTATION_HISTORY_MAX_ENTRIES }, () =>
      entry(),
    );
    const record = runnableRecord({ rotationHistory: full });
    const verifier = generateSharedSecret();
    const history = rotationHistoryAfterRetiring(record, retired(verifier));
    expect(history).toHaveLength(ROTATION_HISTORY_MAX_ENTRIES);
    expect(history[0]).toEqual({ verifier });
    expect(history.slice(1)).toEqual(full.slice(0, -1));
  });

  test("removes the oldest entries whose expires has passed", () => {
    const kept = entry(FUTURE);
    const record = runnableRecord({
      rotationHistory: [kept, entry(PAST), entry(PAST)],
    });
    expect(rotationHistoryAfterRetiring(record, retired()).slice(1)).toEqual([
      kept,
    ]);
  });

  test("an expired entry newer than one in force keeps its place, so each position still counts rotations", () => {
    const expired = entry(PAST);
    const inForce = entry();
    const record = runnableRecord({ rotationHistory: [expired, inForce] });
    expect(rotationHistoryAfterRetiring(record, retired()).slice(1)).toEqual([
      expired,
      inForce,
    ]);
  });

  test("a retired secret already expired at the write is removed with it, leaving no history", () => {
    const record = runnableRecord({ expires: PAST });
    const rotated = applyManagedExchangeRotation(
      record,
      { sharedSecret: generateSharedSecret(), expires: null },
      retired(),
    );
    expect(rotated).not.toHaveProperty("rotationHistory");
  });

  test.each(rotationHistoryPruneFixtures.map((f) => [f.label, f] as const))(
    "a rotation write prunes the history as every app does: %s",
    (_label, fixture) => {
      const record = runnableRecord({
        ...(fixture.retired?.expires !== undefined
          ? { expires: fixture.retired.expires }
          : {}),
        rotationHistory: [...fixture.history],
      });
      const verifier = generateSharedSecret();
      const retiredEntry =
        fixture.retired === undefined
          ? []
          : [
              {
                verifier,
                ...(fixture.retired.expires !== undefined
                  ? { expires: fixture.retired.expires }
                  : {}),
              },
            ];
      expect(
        rotationHistoryAfterRetiring(
          record,
          { verifier, at: fixture.now },
          fixture.retired !== undefined,
        ),
      ).toEqual([...retiredEntry, ...fixture.history].slice(0, fixture.kept));
    },
  );

  test("the record refuses a history longer than the bound, or a malformed verifier", () => {
    expect(() =>
      runnableRecord({
        rotationHistory: Array.from(
          { length: ROTATION_HISTORY_MAX_ENTRIES + 1 },
          () => entry(),
        ),
      }),
    ).toThrow();
    expect(() =>
      runnableRecord({ rotationHistory: [{ verifier: "not-a-verifier" }] }),
    ).toThrow();
  });

  test("an empty history is stored as none", () => {
    expect(runnableRecord({ rotationHistory: [] })).not.toHaveProperty(
      "rotationHistory",
    );
  });

  test("a configuration-only record holds no history", () => {
    const { sharedSecret: _sharedSecret, ...configuration } = newExchange();
    expect(() =>
      buildManagedExchangeRecord({
        ...configuration,
        rotationHistory: [entry()],
      }),
    ).toThrow(/rotationHistory/);
  });

  test("an import replace takes the import's history", () => {
    const history = [entry()];
    const replaced = applyManagedExchangeImportReplace(
      runnableRecord({ rotationHistory: [entry()] }),
      runnableRecord({ rotationHistory: history }),
      "backup",
    );
    expect(replaced.rotationHistory).toEqual(history);
  });
});

describe("the previous secret", () => {
  const PREVIOUS_EXPIRES = "2026-12-31T00:00:00.000Z";
  const retired = { verifier: generateSharedSecret(), at: 0 };

  /** A runnable record holding `previousSharedSecret` and, where given, its
   * `previousExpires`. */
  function holding(
    previousSharedSecret: string,
    previousExpires?: string,
    overrides: Partial<NewManagedExchange> = {},
  ): RunnableManagedExchangeRecord {
    return runnableManagedExchangeOrRefuse(
      parseManagedExchangeRecord({
        ...buildManagedExchangeRecord(
          newExchange({ side: "acceptor", ...overrides }),
        ),
        previousSharedSecret,
        ...(previousExpires !== undefined ? { previousExpires } : {}),
      }),
    );
  }

  test("the record holds it with its own expires, an expires only beside a secret, and a well-formed secret only", () => {
    const record = holding(generateSharedSecret(), PREVIOUS_EXPIRES);
    expect(record.previousExpires).toBe(PREVIOUS_EXPIRES);
    expect(() =>
      parseManagedExchangeRecord({
        ...buildManagedExchangeRecord(newExchange()),
        previousExpires: PREVIOUS_EXPIRES,
      }),
    ).toThrow(/previousExpires is held only beside previousSharedSecret/);
    expect(() => holding("not-a-secret")).toThrow();
  });

  test("a configuration-only record holds none", () => {
    const { sharedSecret: _sharedSecret, ...configuration } = newExchange();
    expect(() =>
      parseManagedExchangeRecord({
        ...buildManagedExchangeRecord(configuration),
        previousSharedSecret: generateSharedSecret(),
      }),
    ).toThrow(/previousSharedSecret/);
  });

  test("the initiator's store keeps the secret its key exchange used, with that secret's expires; the responder's keeps none", () => {
    const record = runnableRecord({ expires: PREVIOUS_EXPIRES });
    expect(runRotationPrevious(record, "initiator", "current")).toEqual({
      previous: {
        sharedSecret: record.sharedSecret,
        expires: PREVIOUS_EXPIRES,
      },
    });
    expect(runRotationPrevious(record, "responder", "current")).toEqual({});
  });

  test("a key exchange under the previous secret keeps that secret and marks it used", () => {
    const previous = generateSharedSecret();
    const record = holding(previous, PREVIOUS_EXPIRES);
    expect(runRotationPrevious(record, "initiator", "previous")).toEqual({
      previous: { sharedSecret: previous, expires: PREVIOUS_EXPIRES },
      usedPrevious: true,
    });
  });

  test("a key exchange under a previous secret the record does not hold is refused", () => {
    expect(() =>
      runRotationPrevious(runnableRecord(), "initiator", "previous"),
    ).toThrow(InternalConsistencyError);
  });

  test("a rotation sets the previous secret it states and drops one where it states none", () => {
    const record = holding(generateSharedSecret(), PREVIOUS_EXPIRES);
    const stated = { sharedSecret: generateSharedSecret() };
    const kept = applyManagedExchangeRotation(
      record,
      { sharedSecret: generateSharedSecret(), expires: null, previous: stated },
      retired,
    );
    expect(kept.previousSharedSecret).toBe(stated.sharedSecret);
    expect(kept).not.toHaveProperty("previousExpires");
    const dropped = applyManagedExchangeRotation(
      record,
      { sharedSecret: generateSharedSecret(), expires: null },
      retired,
    );
    expect(dropped).not.toHaveProperty("previousSharedSecret");
    expect(dropped).not.toHaveProperty("previousExpires");
  });

  test("a rotation under the previous secret adds no history entry for the current secret it replaces", () => {
    const older = { verifier: generateSharedSecret() };
    const previous = generateSharedSecret();
    const record = runnableManagedExchangeOrRefuse(
      parseManagedExchangeRecord({
        ...holding(previous),
        rotationHistory: [older],
      }),
    );
    const rotated = applyManagedExchangeRotation(
      record,
      {
        sharedSecret: generateSharedSecret(),
        expires: null,
        previous: { sharedSecret: previous },
        usedPrevious: true,
      },
      retired,
    );
    expect(rotated.rotationHistory).toEqual([older]);
    expect(rotated.previousSharedSecret).toBe(previous);
  });

  test("the partner's save drops it and nothing else", () => {
    const record = holding(generateSharedSecret(), PREVIOUS_EXPIRES);
    const dropped = applyManagedExchangePreviousSecretDropped(record);
    expect(dropped).not.toHaveProperty("previousSharedSecret");
    expect(dropped).not.toHaveProperty("previousExpires");
    const {
      previousSharedSecret: _secret,
      previousExpires: _expires,
      ...rest
    } = record;
    expect(dropped).toEqual(rest);
    const none = runnableRecord();
    expect(applyManagedExchangePreviousSecretDropped(none)).toBe(none);
  });

  test("a re-invite drops it", () => {
    const reinvited = applyManagedExchangeReinviteRotation(
      holding(generateSharedSecret(), PREVIOUS_EXPIRES),
      {
        sharedSecret: generateSharedSecret(),
        expires: null,
        signalingServer: { host: "signaling.example.org" },
      },
      retired,
    );
    expect(reinvited).not.toHaveProperty("previousSharedSecret");
    expect(reinvited).not.toHaveProperty("previousExpires");
  });

  test("an import replace keeps none of the stored record's", () => {
    const replaced = applyManagedExchangeImportReplace(
      holding(generateSharedSecret(), PREVIOUS_EXPIRES),
      runnableRecord({ side: "acceptor" }),
      "backup",
    );
    expect(replaced).not.toHaveProperty("previousSharedSecret");
  });
});

describe("applyManagedExchangeReinviteRotation", () => {
  const authFailure: ManagedExchangeLastRun = {
    at: "2026-07-14T09:00:00.000Z",
    outcome: "failed",
    failureKind: "auth",
  };

  test("rotates the secret AND drops the consumed lastRun", () => {
    const record = runnableRecord({ lastRun: authFailure });
    const rotatedSecret = generateSharedSecret();
    const rotated = applyManagedExchangeReinviteRotation(
      record,
      {
        sharedSecret: rotatedSecret,
        expires: null,
        signalingServer: { host: "signaling.example.org" },
      },
      TEST_RETIRED,
    );
    expect(rotated.sharedSecret).toBe(rotatedSecret);
    // The failure the re-invite recovers from must not re-derive at the next visit.
    expect(rotated).not.toHaveProperty("lastRun");
  });

  test("a null expires deletes the standing bound", () => {
    const record = runnableRecord({ expires: "2026-04-06T14:00:00.000Z" });
    const rotated = applyManagedExchangeReinviteRotation(
      record,
      {
        sharedSecret: generateSharedSecret(),
        expires: null,
        signalingServer: { host: "signaling.example.org" },
      },
      TEST_RETIRED,
    );
    expect(rotated).not.toHaveProperty("expires");
  });

  test("clears lastRun even when there was none (a no-op drop)", () => {
    const record = runnableRecord();
    const rotated = applyManagedExchangeReinviteRotation(
      record,
      {
        sharedSecret: generateSharedSecret(),
        expires: null,
        signalingServer: { host: "signaling.example.org" },
      },
      TEST_RETIRED,
    );
    expect(rotated).not.toHaveProperty("lastRun");
  });

  test("restamps expires from the rotation and touches nothing else", () => {
    const record = runnableRecord({
      tokenMaxAgeDays: 90,
      schedule,
      lastRun: authFailure,
    });
    const rotated = applyManagedExchangeReinviteRotation(
      record,
      {
        sharedSecret: generateSharedSecret(),
        expires: "2026-10-06T14:00:00.000Z",
        signalingServer: {
          host: "signaling.example.org",
          port: 3000,
          path: "/api/",
        },
      },
      TEST_RETIRED,
    );
    expect(rotated.expires).toBe("2026-10-06T14:00:00.000Z");
    expect(rotated.exchangeFile).toEqual(record.exchangeFile);
    expect(rotated.tokenMaxAgeDays).toBe(90);
    expect(rotated.schedule).toEqual(schedule);
  });

  test("stores the coordination server the re-invite named, keeping the rest of the connection", () => {
    const record = runnableRecord({
      exchangeFile: composeManagedExchangeFile({
        connection: webrtcLocator,
        linkageTerms,
        allowedRelays: ["relay.example.org"],
      }),
    });
    const rotated = applyManagedExchangeReinviteRotation(
      record,
      {
        sharedSecret: generateSharedSecret(),
        expires: null,
        signalingServer: { host: "coordination.agency.example", port: 443 },
      },
      TEST_RETIRED,
    );
    expect(rotated.exchangeFile.connection).toEqual({
      channel: "webrtc",
      server: { host: "coordination.agency.example", port: 443 },
      allowedRelays: ["relay.example.org"],
    });
    expect(rotated.exchangeFile.linkageTerms).toEqual(
      record.exchangeFile.linkageTerms,
    );
  });

  test("does not mutate the input record", () => {
    const record = runnableRecord({ lastRun: authFailure });
    applyManagedExchangeReinviteRotation(
      record,
      {
        sharedSecret: generateSharedSecret(),
        expires: null,
        signalingServer: { host: "signaling.example.org" },
      },
      TEST_RETIRED,
    );
    expect(record.lastRun).toEqual(authFailure);
  });
});

describe("applyManagedExchangeWorkingDirectory", () => {
  // A FileSystemDirectoryHandle is an opaque platform object the schema holds as
  // an optional unknown (no runtime shape assertion; see the schema note), so a
  // stand-in object exercises the set path in Node -- the real handle's
  // structured-clone round-trip is the browser suite's.
  const folder = { kind: "directory", name: "Results" } as unknown as never;

  test("sets the grant, touching nothing else", () => {
    const record = buildManagedExchangeRecord(
      newExchange({ tokenMaxAgeDays: 90, schedule }),
    );
    const granted = applyManagedExchangeWorkingDirectory(record, folder);
    expect(granted.workingDirectoryHandle).toBe(folder);
    expect(granted.sharedSecret).toBe(record.sharedSecret);
    expect(granted.exchangeFile).toEqual(record.exchangeFile);
    expect(granted.schedule).toEqual(schedule);
  });

  test("re-points to a replacement folder, and a null drops the grant", () => {
    const record = applyManagedExchangeWorkingDirectory(
      buildManagedExchangeRecord(newExchange()),
      folder,
    );
    const other = { kind: "directory", name: "Other" } as unknown as never;
    expect(
      applyManagedExchangeWorkingDirectory(record, other)
        .workingDirectoryHandle,
    ).toBe(other);
    expect(
      applyManagedExchangeWorkingDirectory(record, null),
    ).not.toHaveProperty("workingDirectoryHandle");
  });

  test("does not mutate the input record", () => {
    const record = buildManagedExchangeRecord(newExchange());
    applyManagedExchangeWorkingDirectory(record, folder);
    expect(record.workingDirectoryHandle).toBeUndefined();
  });
});

describe("applyManagedExchangeLastRun", () => {
  const olderRun: ManagedExchangeLastRun = {
    at: "2026-07-14T12:00:00.000Z",
    outcome: "succeeded",
  };
  const newerRun: ManagedExchangeLastRun = {
    at: "2026-07-14T13:00:00.000Z",
    outcome: "failed",
    failureKind: "storage",
  };

  /** Apply an entry from a run that began at the instant the entry itself
   * names -- an instantaneous run, which is what a test setting up stored
   * bookkeeping stands for. The run-start rule is driven by the tests that
   * pass a start of their own. */
  function applyStamped(
    record: ManagedExchangeRecord,
    lastRun: ManagedExchangeLastRun,
  ): ManagedExchangeRecord {
    return applyManagedExchangeLastRun(record, lastRun, Date.parse(lastRun.at));
  }

  test("records an outcome, leaving the secret and document untouched", () => {
    const record = buildManagedExchangeRecord(newExchange());
    const updated = applyStamped(record, olderRun);
    expect(updated.lastRun).toEqual(olderRun);
    expect(updated.sharedSecret).toBe(record.sharedSecret);
    expect(updated.exchangeFile).toEqual(record.exchangeFile);
    // The input record is not mutated.
    expect(record).not.toHaveProperty("lastRun");
  });

  test("a newer entry overwrites an older stored one", () => {
    const record = applyStamped(
      buildManagedExchangeRecord(newExchange()),
      olderRun,
    );
    expect(applyStamped(record, newerRun).lastRun).toEqual(newerRun);
  });

  test("an entry staler than the stored one is a no-op", () => {
    const record = applyStamped(
      buildManagedExchangeRecord(newExchange()),
      newerRun,
    );
    const applied = applyStamped(record, olderRun);
    expect(applied.lastRun).toEqual(newerRun);
  });

  test("an entry with the same instant overwrites (only strictly-staler no-ops)", () => {
    const record = applyStamped(
      buildManagedExchangeRecord(newExchange()),
      newerRun,
    );
    const sameInstant: ManagedExchangeLastRun = {
      at: newerRun.at,
      outcome: "missed",
    };
    expect(applyStamped(record, sameInstant).lastRun).toEqual(sameInstant);
  });

  test("a failure does not overwrite a success stamped after its run began", () => {
    // A scheduled attempt opens, an attended run completes and stamps its
    // success inside that attempt's peer wait, and the attempt then no-shows
    // and stamps a NEWER `missed` entry. Monotonicity admits that write; the
    // run-start rule is what holds it off.
    const runStartedAtMs = Date.parse("2026-07-14T12:00:00.000Z");
    const attendedSuccess: ManagedExchangeLastRun = {
      at: "2026-07-14T12:05:00.000Z",
      outcome: "succeeded",
    };
    const record = applyStamped(
      buildManagedExchangeRecord(newExchange()),
      attendedSuccess,
    );
    const noShow: ManagedExchangeLastRun = {
      at: "2026-07-14T12:10:00.000Z",
      outcome: "missed",
    };
    expect(
      applyManagedExchangeLastRun(record, noShow, runStartedAtMs).lastRun,
    ).toEqual(attendedSuccess);
  });

  test("a failure whose run began after the stored success writes normally", () => {
    const attendedSuccess: ManagedExchangeLastRun = {
      at: "2026-07-14T12:05:00.000Z",
      outcome: "succeeded",
    };
    const record = applyStamped(
      buildManagedExchangeRecord(newExchange()),
      attendedSuccess,
    );
    const laterFailure: ManagedExchangeLastRun = {
      at: "2026-07-14T12:20:00.000Z",
      outcome: "failed",
      failureKind: "transport",
    };
    expect(
      applyManagedExchangeLastRun(
        record,
        laterFailure,
        Date.parse("2026-07-14T12:10:00.000Z"),
      ).lastRun,
    ).toEqual(laterFailure);
  });

  test("a success stamped at the run's own start instant is kept", () => {
    // A tie is not evidence the failure is the newer fact, and a success is the
    // entry nothing re-derives once overwritten.
    const runStartedAtMs = Date.parse("2026-07-14T12:00:00.000Z");
    const success: ManagedExchangeLastRun = {
      at: "2026-07-14T12:00:00.000Z",
      outcome: "succeeded",
    };
    const record = applyStamped(
      buildManagedExchangeRecord(newExchange()),
      success,
    );
    const failure: ManagedExchangeLastRun = {
      at: "2026-07-14T12:10:00.000Z",
      outcome: "failed",
      failureKind: "transport",
    };
    expect(
      applyManagedExchangeLastRun(record, failure, runStartedAtMs).lastRun,
    ).toEqual(success);
  });

  test("a success always writes over a stored failure it postdates", () => {
    const record = applyStamped(
      buildManagedExchangeRecord(newExchange()),
      newerRun,
    );
    const success: ManagedExchangeLastRun = {
      at: "2026-07-14T14:00:00.000Z",
      outcome: "succeeded",
    };
    expect(
      applyManagedExchangeLastRun(
        record,
        success,
        Date.parse("2026-07-14T12:30:00.000Z"),
      ).lastRun,
    ).toEqual(success);
  });

  test("a failure writes over a stored failure whatever the run start", () => {
    // The rule protects a success, not any newer entry: two failing runs still
    // leave the newer outcome standing.
    const record = applyStamped(buildManagedExchangeRecord(newExchange()), {
      at: "2026-07-14T12:05:00.000Z",
      outcome: "failed",
      failureKind: "auth",
    });
    expect(
      applyManagedExchangeLastRun(
        record,
        newerRun,
        Date.parse("2026-07-14T12:00:00.000Z"),
      ).lastRun,
    ).toEqual(newerRun);
  });

  test("a stored entry stamped after the writer's clock holds nothing off", () => {
    // A success stamped while the clock ran a day fast, since corrected.
    const nowMs = Date.parse("2026-07-14T12:00:00.000Z");
    const record = applyStamped(buildManagedExchangeRecord(newExchange()), {
      at: "2026-07-15T12:00:00.000Z",
      outcome: "succeeded",
    });
    const failure: ManagedExchangeLastRun = {
      at: "2026-07-14T12:00:00.000Z",
      outcome: "failed",
      failureKind: "transport",
    };
    expect(
      applyManagedExchangeLastRun(record, failure, nowMs - 60_000, nowMs)
        .lastRun,
    ).toEqual(failure);
  });

  test("staleness compares instants, not strings, across ISO precisions", () => {
    // A whole-second ISO stamp sorts lexicographically AFTER a fractional stamp
    // of a later instant ("...00Z" > "...00.500Z" as strings); the guard must
    // still treat it as the older instant and keep the newer entry.
    const fractionalNewer: ManagedExchangeLastRun = {
      at: "2026-07-14T12:00:00.500Z",
      outcome: "failed",
      failureKind: "storage",
    };
    const wholeSecondOlder: ManagedExchangeLastRun = {
      at: "2026-07-14T12:00:00Z",
      outcome: "succeeded",
    };
    const record = applyStamped(
      buildManagedExchangeRecord(newExchange()),
      fractionalNewer,
    );
    expect(applyStamped(record, wholeSecondOlder).lastRun).toEqual(
      fractionalNewer,
    );
  });
});

describe("applyManagedExchangeScheduleAdvance", () => {
  const advancedSchedule: ManagedExchangeSchedule = {
    ...schedule,
    nextWindow: "2026-01-20T14:00:00.000Z",
    consecutiveMisses: 1,
  };
  const missedRun: ManagedExchangeLastRun = {
    at: "2026-01-13T17:00:00.000Z",
    outcome: "missed",
  };

  function scheduled(): ManagedExchangeRecord {
    return buildManagedExchangeRecord(newExchange({ schedule }));
  }

  test("moves the planned window, the count, and the outcome together", () => {
    const record = scheduled();
    const advanced = applyManagedExchangeScheduleAdvance(record, {
      schedule: advancedSchedule,
      fromNextWindow: schedule.nextWindow,
      fromConsecutiveMisses: schedule.consecutiveMisses,
      evidenceSharedSecret: record.sharedSecret,
      lastRun: missedRun,
    });
    expect(advanced.schedule).toEqual(advancedSchedule);
    expect(advanced.lastRun).toEqual(missedRun);
    expect(advanced.sharedSecret).toBe(record.sharedSecret);
    expect(advanced.exchangeFile).toEqual(record.exchangeFile);
    // The input record is not mutated.
    expect(record.schedule).toEqual(schedule);
  });

  test("records a held app update, replaces it with none, and leaves it where the advance carries none", () => {
    const record = scheduled();
    const held: ManagedHeldAppUpdate = {
      kind: "held",
      at: "2026-01-13T14:00:00.000Z",
      holders: ["run", "edits"],
    };
    const step = {
      schedule: advancedSchedule,
      fromNextWindow: schedule.nextWindow,
      fromConsecutiveMisses: schedule.consecutiveMisses,
      // A re-invite's secret: the held update lands all the same.
      evidenceSharedSecret: generateSharedSecret(),
    };
    const recorded = applyManagedExchangeScheduleAdvance(record, {
      ...step,
      heldAppUpdate: held,
    });
    expect(recorded.heldAppUpdate).toEqual(held);

    const back = { ...recorded, schedule };
    expect(
      applyManagedExchangeScheduleAdvance(back, step).heldAppUpdate,
    ).toEqual(held);
    expect(
      applyManagedExchangeScheduleAdvance(back, {
        ...step,
        heldAppUpdate: NO_HELD_APP_UPDATE,
      }).heldAppUpdate,
    ).toEqual(NO_HELD_APP_UPDATE);
  });

  test("records a default relay refusal, replaces it with none, and leaves it where the advance carries none", () => {
    const refused = {
      kind: "refused" as const,
      at: "2026-01-13T14:00:00.000Z",
      cause: "address-cap" as const,
      retryAfterSeconds: 1200,
    };
    const step = {
      schedule: advancedSchedule,
      fromNextWindow: schedule.nextWindow,
      fromConsecutiveMisses: schedule.consecutiveMisses,
      // A re-invite's secret: the refusal lands all the same.
      evidenceSharedSecret: generateSharedSecret(),
    };
    const recorded = applyManagedExchangeScheduleAdvance(scheduled(), {
      ...step,
      defaultRelayRefusal: refused,
    });
    expect(recorded.defaultRelayRefusal).toEqual(refused);

    const back = { ...recorded, schedule };
    expect(
      applyManagedExchangeScheduleAdvance(back, step).defaultRelayRefusal,
    ).toEqual(refused);
    expect(
      applyManagedExchangeScheduleAdvance(back, {
        ...step,
        defaultRelayRefusal: NO_DEFAULT_RELAY_REFUSAL,
      }).defaultRelayRefusal,
    ).toEqual(NO_DEFAULT_RELAY_REFUSAL);
  });

  test("lands its entry over a stored one stamped after the writer's clock", () => {
    const record = parseManagedExchangeRecord({
      ...scheduled(),
      lastRun: { at: "2026-02-13T17:00:00.000Z", outcome: "succeeded" },
    });
    const advanced = applyManagedExchangeScheduleAdvance(
      record,
      {
        schedule: advancedSchedule,
        fromNextWindow: schedule.nextWindow,
        fromConsecutiveMisses: schedule.consecutiveMisses,
        evidenceSharedSecret: record.sharedSecret,
        lastRun: missedRun,
      },
      Date.parse("2026-01-14T00:00:00.000Z"),
    );
    expect(advanced.lastRun).toEqual(missedRun);
  });

  test("advances the schedule alone when the window produced no bookkeeping", () => {
    const advanced = applyManagedExchangeScheduleAdvance(scheduled(), {
      schedule: advancedSchedule,
      fromNextWindow: schedule.nextWindow,
      fromConsecutiveMisses: schedule.consecutiveMisses,
      evidenceSharedSecret: undefined,
    });
    expect(advanced.schedule).toEqual(advancedSchedule);
    expect(advanced).not.toHaveProperty("lastRun");
  });

  test("a record whose schedule was dropped is left entirely unchanged", () => {
    // The operator reverted the exchange to attended-only from another tab while
    // the window ran; the advance must not resurrect the schedule.
    const record = buildManagedExchangeRecord(newExchange());
    const advanced = applyManagedExchangeScheduleAdvance(record, {
      schedule: advancedSchedule,
      fromNextWindow: schedule.nextWindow,
      fromConsecutiveMisses: schedule.consecutiveMisses,
      evidenceSharedSecret: record.sharedSecret,
      lastRun: missedRun,
    });
    expect(advanced).not.toHaveProperty("schedule");
    expect(advanced).not.toHaveProperty("lastRun");
  });

  test("a cadence the operator re-entered is not overwritten", () => {
    const record = buildManagedExchangeRecord(
      newExchange({ schedule: { ...schedule, intervalDays: 14 } }),
    );
    const advanced = applyManagedExchangeScheduleAdvance(record, {
      schedule: advancedSchedule,
      fromNextWindow: schedule.nextWindow,
      fromConsecutiveMisses: schedule.consecutiveMisses,
      evidenceSharedSecret: record.sharedSecret,
      lastRun: missedRun,
    });
    // The planned window the advance holds was derived from the replaced
    // cadence, so neither half of it lands.
    expect(advanced.schedule).toEqual({ ...schedule, intervalDays: 14 });
    expect(advanced).not.toHaveProperty("lastRun");
  });

  test("an anchor or width change also holds the advance off", () => {
    for (const stored of [
      { ...schedule, anchor: "2026-01-07T14:00:00.000Z" },
      { ...schedule, windowSeconds: 7200 },
    ]) {
      const advanced = applyManagedExchangeScheduleAdvance(
        buildManagedExchangeRecord(newExchange({ schedule: stored })),
        {
          schedule: advancedSchedule,
          fromNextWindow: schedule.nextWindow,
          fromConsecutiveMisses: schedule.consecutiveMisses,
          evidenceSharedSecret: undefined,
          lastRun: missedRun,
        },
      );
      expect(advanced.schedule).toEqual(stored);
      expect(advanced).not.toHaveProperty("lastRun");
    }
  });

  test("an advance behind a newer one cannot rewind the plan or the count", () => {
    // Two wakes' bookkeeping tails are no more serialized than two runs': the
    // earlier wake's write can land after the newer one's, where an
    // unconditioned write would rewind the plan and drop the count back to the
    // one miss the newer advance had already moved past.
    const newer = applyManagedExchangeScheduleAdvance(scheduled(), {
      schedule: {
        ...schedule,
        nextWindow: "2026-01-27T14:00:00.000Z",
        consecutiveMisses: 2,
      },
      fromNextWindow: schedule.nextWindow,
      fromConsecutiveMisses: schedule.consecutiveMisses,
      evidenceSharedSecret: undefined,
    });
    const applied = applyManagedExchangeScheduleAdvance(newer, {
      schedule: advancedSchedule,
      fromNextWindow: schedule.nextWindow,
      fromConsecutiveMisses: schedule.consecutiveMisses,
      evidenceSharedSecret: newer.sharedSecret,
      lastRun: missedRun,
    });
    expect(applied.schedule).toEqual({
      ...schedule,
      nextWindow: "2026-01-27T14:00:00.000Z",
      consecutiveMisses: 2,
    });
    expect(applied).not.toHaveProperty("lastRun");
  });

  test("a re-plan on the same cadence is not clobbered by a running window", () => {
    // The operator re-planned the next attempt (and cleared the count) from
    // another tab while the window ran. The cadence still matches, so only the
    // planned window the advance was computed from tells the two apart.
    const replanned = {
      ...schedule,
      nextWindow: "2026-02-03T14:00:00.000Z",
      consecutiveMisses: 0,
    };
    const record = applyManagedExchangeLocalEdits(scheduled(), {
      schedule: replanned,
    });
    const advanced = applyManagedExchangeScheduleAdvance(record, {
      schedule: advancedSchedule,
      fromNextWindow: schedule.nextWindow,
      fromConsecutiveMisses: schedule.consecutiveMisses,
      evidenceSharedSecret: record.sharedSecret,
      lastRun: missedRun,
    });
    expect(advanced.schedule).toEqual(replanned);
    expect(advanced).not.toHaveProperty("lastRun");
  });

  test("a count the operator cleared is not restored by a wake that read it", () => {
    // The wake read a count of 3 and computed a fourth miss; the operator
    // cleared the count from another tab while the window ran, leaving the plan
    // itself untouched, so the count alone tells the stale advance from a live
    // one -- and the count is what the two-miss escalation reads.
    const counted = { ...schedule, consecutiveMisses: 3 };
    const cleared = { ...schedule, consecutiveMisses: 0 };
    const record = applyManagedExchangeLocalEdits(
      buildManagedExchangeRecord(newExchange({ schedule: counted })),
      { schedule: cleared },
    );
    const advanced = applyManagedExchangeScheduleAdvance(record, {
      schedule: { ...advancedSchedule, consecutiveMisses: 4 },
      fromNextWindow: schedule.nextWindow,
      fromConsecutiveMisses: counted.consecutiveMisses,
      evidenceSharedSecret: record.sharedSecret,
      lastRun: missedRun,
    });
    expect(advanced.schedule).toEqual(cleared);
    expect(advanced).not.toHaveProperty("lastRun");
  });

  test("the plan is matched as an instant, not a string, across ISO precisions", () => {
    // The same moments, stored whole-second and held fractional: a string
    // comparison would treat them as a different cadence and a different plan.
    const record = buildManagedExchangeRecord(
      newExchange({
        schedule: {
          ...schedule,
          anchor: "2026-01-06T14:00:00Z",
          nextWindow: "2026-01-13T14:00:00Z",
        },
      }),
    );
    const advanced = applyManagedExchangeScheduleAdvance(record, {
      schedule: advancedSchedule,
      fromNextWindow: schedule.nextWindow,
      fromConsecutiveMisses: schedule.consecutiveMisses,
      evidenceSharedSecret: record.sharedSecret,
      lastRun: missedRun,
    });
    expect(advanced.schedule).toEqual(advancedSchedule);
    expect(advanced.lastRun).toEqual(missedRun);
  });

  test("a plan the guard cannot read matches nothing and writes nothing", () => {
    // Unreadable either way: no instant at all, and one whose wall clock has no
    // designator to read it against (which would otherwise match or not by the
    // host's zone).
    for (const fromNextWindow of ["soon", "2026-01-13T14:00:00"]) {
      const advanced = applyManagedExchangeScheduleAdvance(scheduled(), {
        schedule: advancedSchedule,
        fromNextWindow,
        fromConsecutiveMisses: schedule.consecutiveMisses,
        evidenceSharedSecret: undefined,
        lastRun: missedRun,
      });
      expect(advanced.schedule).toEqual(schedule);
      expect(advanced).not.toHaveProperty("lastRun");
    }
  });

  test("a stale outcome is dropped while the schedule still advances", () => {
    // A run that landed after the window closed already recorded the newer
    // outcome; the window's own miss must not mask it, but the window did close.
    const record = applyManagedExchangeLastRun(
      scheduled(),
      { at: "2026-01-13T18:00:00.000Z", outcome: "succeeded" },
      Date.parse("2026-01-13T18:00:00.000Z"),
    );
    const advanced = applyManagedExchangeScheduleAdvance(record, {
      schedule: advancedSchedule,
      fromNextWindow: schedule.nextWindow,
      fromConsecutiveMisses: schedule.consecutiveMisses,
      evidenceSharedSecret: record.sharedSecret,
      lastRun: missedRun,
    });
    expect(advanced.schedule).toEqual(advancedSchedule);
    expect(advanced.lastRun).toEqual({
      at: "2026-01-13T18:00:00.000Z",
      outcome: "succeeded",
    });
  });

  test("a stored stamp with no UTC designator compares as no run, not host-local", () => {
    const offsetless = "2026-01-13T18:00:00";
    const moments = ["UTC", "America/New_York"].map((zone) =>
      withTimeZone(zone, () => Date.parse(offsetless)),
    );
    // The stamp really is host-sensitive, so nothing below passes vacuously:
    // read against the host zone it names a different moment per machine, and
    // either reading would rank it newer than the window's own entry and
    // suppress it.
    expect(moments[0]).not.toBe(moments[1]);
    expect(moments[0]).toBeGreaterThan(Date.parse(missedRun.at));
    expect(moments[1]).toBeGreaterThan(Date.parse(missedRun.at));

    // A record only a hand edit or a tampered artifact produces: the schema
    // admits no such stamp, and the monotonicity guard must not be the one place
    // that reads it against whatever zone the browser runs in.
    const record: ManagedExchangeRecord = {
      ...scheduled(),
      lastRun: { at: offsetless, outcome: "succeeded" },
    };
    for (const zone of ["UTC", "America/New_York"]) {
      const advanced = withTimeZone(zone, () =>
        applyManagedExchangeScheduleAdvance(record, {
          schedule: advancedSchedule,
          fromNextWindow: schedule.nextWindow,
          fromConsecutiveMisses: schedule.consecutiveMisses,
          evidenceSharedSecret: record.sharedSecret,
          lastRun: missedRun,
        }),
      );
      expect(advanced.schedule).toEqual(advancedSchedule);
      expect(advanced.lastRun).toEqual(missedRun);
    }
  });

  test("an advance the schema would reject writes nothing", () => {
    expect(() =>
      applyManagedExchangeScheduleAdvance(scheduled(), {
        schedule: { ...advancedSchedule, consecutiveMisses: -1 },
        fromNextWindow: schedule.nextWindow,
        fromConsecutiveMisses: schedule.consecutiveMisses,
        evidenceSharedSecret: undefined,
      }),
    ).toThrow();
  });
});

describe("the recent runs list", () => {
  function run(
    day: number,
    overrides: Partial<ManagedExchangeLastRun> = {},
  ): ManagedExchangeLastRun {
    return {
      at: new Date(Date.UTC(2026, 6, day, 9)).toISOString(),
      outcome: "failed",
      failureKind: "transport",
      ...overrides,
    };
  }

  function record(): ManagedExchangeRecord {
    return buildManagedExchangeRecord(newExchange({ schedule }));
  }

  function applyStamped(
    stored: ManagedExchangeRecord,
    entry: ManagedExchangeLastRun,
  ): ManagedExchangeRecord {
    return applyManagedExchangeLastRun(
      stored,
      entry,
      Date.parse(entry.at),
      Date.parse("2026-12-31T00:00:00.000Z"),
    );
  }

  test("round-trips through parse unchanged, every kind of entry included", () => {
    const recentRuns = [
      run(5, {
        failureKind: "partner-set-too-large",
        refusedInRound: true,
      }),
      run(4, { failureKind: "too-large", tooLargeBound: "partner-ceiling" }),
      run(3, { failureKind: "terms-shortfall", singleColumnInput: true }),
      { at: run(2).at, outcome: "missed" as const },
      { at: run(1).at, outcome: "succeeded" as const },
    ];
    const stored = { ...record(), lastRun: recentRuns[0], recentRuns };
    expect(parseManagedExchangeRecord(stored)).toEqual(stored);
  });

  test("refuses a list longer than the bound rather than trimming it at read", () => {
    const recentRuns = Array.from({ length: MAX_RECENT_RUNS + 1 }, (_, index) =>
      run(index + 1),
    );
    expect(() =>
      parseManagedExchangeRecord({ ...record(), recentRuns }),
    ).toThrow();
  });

  test("refuses an entry holding a value the bookkeeping does not admit", () => {
    expect(() =>
      parseManagedExchangeRecord({
        ...record(),
        recentRuns: [{ ...run(1), failureKind: "timeout" }],
      }),
    ).toThrow();
  });

  test("each recorded outcome goes to the head, and the oldest falls off at the bound", () => {
    let stored = record();
    for (let day = 1; day <= MAX_RECENT_RUNS + 3; day += 1)
      stored = applyStamped(stored, run(day));
    expect(stored.recentRuns).toHaveLength(MAX_RECENT_RUNS);
    expect(stored.recentRuns?.[0]).toEqual(stored.lastRun);
    expect(stored.recentRuns?.map((entry) => entry.at)).toEqual(
      Array.from(
        { length: MAX_RECENT_RUNS },
        (_, index) => run(MAX_RECENT_RUNS + 3 - index).at,
      ),
    );
  });

  test("a record without recentRuns starts it from the run it holds", () => {
    const older = parseManagedExchangeRecord({ ...record(), lastRun: run(1) });
    expect(older).not.toHaveProperty("recentRuns");
    expect(recentRunsOf(older)).toEqual([run(1)]);

    const success: ManagedExchangeLastRun = {
      at: run(2).at,
      outcome: "succeeded",
    };
    const next = applyStamped(older, success);
    expect(next.recentRuns).toEqual([success, run(1)]);
  });

  test("a record no run has written lists nothing", () => {
    expect(recentRunsOf(record())).toEqual([]);
  });

  test("an entry the write rules drop does not join the list", () => {
    const stored = applyStamped(record(), run(2));
    const unchanged = applyStamped(stored, run(1));
    expect(unchanged.recentRuns).toEqual([run(2)]);
  });

  test("a schedule advance holding an entry adds it to the list", () => {
    const stored = applyStamped(record(), run(1));
    const missed: ManagedExchangeLastRun = {
      at: "2026-07-14T17:00:00.000Z",
      outcome: "missed",
    };
    const advanced = applyManagedExchangeScheduleAdvance(
      stored,
      {
        schedule: { ...schedule, consecutiveMisses: 1 },
        fromNextWindow: schedule.nextWindow,
        fromConsecutiveMisses: schedule.consecutiveMisses,
        evidenceSharedSecret: stored.sharedSecret,
        lastRun: missed,
      },
      Date.parse("2026-12-31T00:00:00.000Z"),
    );
    expect(advanced.recentRuns).toEqual([missed, run(1)]);
  });

  test("a re-invite drops the last run but keeps the list", () => {
    const stored = runnableManagedExchangeOrRefuse(
      applyStamped(record(), run(1, { failureKind: "auth" })),
    );
    const rotated = applyManagedExchangeReinviteRotation(
      stored,
      {
        sharedSecret: generateSharedSecret(),
        expires: null,
        signalingServer: { host: "signaling.example.org" },
      },
      TEST_RETIRED,
    );
    expect(rotated).not.toHaveProperty("lastRun");
    expect(rotated.recentRuns).toEqual([run(1, { failureKind: "auth" })]);
  });

  test("a configuration-only record holds no list", () => {
    const configurationOnly = buildManagedExchangeRecord(
      newExchange({ sharedSecret: undefined }),
    );
    expect(() =>
      parseManagedExchangeRecord({
        ...configurationOnly,
        recentRuns: [run(1)],
      }),
    ).toThrow(/recentRuns/);
  });
});

describe("diagnoseManagedExchangeRecord", () => {
  test("returns only the display essentials -- id, label, side, and last-run date", () => {
    const record = buildManagedExchangeRecord(
      newExchange({ label: "Riverbend quarterly", side: "acceptor" }),
    );
    const withRun = applyManagedExchangeLastRun(
      record,
      { at: "2026-07-10T09:00:00.000Z", outcome: "succeeded" },
      Date.parse("2026-07-10T09:00:00.000Z"),
    );
    expect(diagnoseManagedExchangeRecord(withRun)).toEqual({
      id: withRun.id,
      label: "Riverbend quarterly",
      side: "acceptor",
      lastRunAt: "2026-07-10T09:00:00.000Z",
    });
  });

  test("names the channel in place of the side for a configuration this app does not run", () => {
    const {
      sharedSecret: _sharedSecret,
      side: _side,
      ...rest
    } = buildManagedExchangeRecord(newExchange({ label: "Shared folder" }));
    const essentials = diagnoseManagedExchangeRecord({
      ...rest,
      exchangeFile: {
        ...rest.exchangeFile,
        connection: { channel: "filedrop", path: "/srv/exchange" },
      },
    });
    expect(essentials).toEqual({
      id: rest.id,
      label: "Shared folder",
      elsewhereChannel: "filedrop",
    });
  });

  test("omits the last-run date for a never-run record", () => {
    const record = buildManagedExchangeRecord(newExchange());
    expect(diagnoseManagedExchangeRecord(record).lastRunAt).toBeUndefined();
  });

  test("never exposes the secret or the document", () => {
    const record = buildManagedExchangeRecord(newExchange());
    const essentials = diagnoseManagedExchangeRecord(record);
    // The essentials object is display-only: the secret, the document, and the
    // handle must not be reachable through it.
    expect(Object.keys(essentials).sort()).toEqual(["id", "label", "side"]);
    expect(JSON.stringify(essentials)).not.toContain(record.sharedSecret);
  });

  test("throws on a value the strict read would reject", () => {
    const record = buildManagedExchangeRecord(newExchange());
    expect(() =>
      diagnoseManagedExchangeRecord({
        ...record,
        schemaVersion: "alcove-managed-exchange/v15",
      }),
    ).toThrow();
  });
});

describe("partitionReadableManagedExchanges", () => {
  /** A record holding a period past the schema's ceiling -- the shape a
   * pre-ceiling import or a hand-edit leaves behind, which the strict read
   * rejects. Assembled past the schema on purpose: the builder would refuse it. */
  function outOfBoundsRecord(): unknown {
    const record = buildManagedExchangeRecord(
      newExchange({ label: "Out of bounds", schedule }),
    );
    return {
      ...record,
      schedule: { ...schedule, intervalDays: MAX_SCHEDULE_INTERVAL_DAYS + 1 },
    };
  }

  test("skips an out-of-bounds record and keeps every readable one", () => {
    const first = buildManagedExchangeRecord(newExchange({ label: "First" }));
    const second = buildManagedExchangeRecord(newExchange({ label: "Second" }));
    const bad = outOfBoundsRecord();
    // What the strict read does with the same value, for contrast: the whole
    // list fails, which is the wholesale rejection the tolerant read exists to
    // avoid at an unattended wake.
    expect(() => parseManagedExchangeRecord(bad)).toThrow();

    const read = partitionReadableManagedExchanges(
      [first.id, "legacy-key", second.id],
      [first, bad, second],
    );

    expect(read.records.map((record) => record.label)).toEqual([
      "First",
      "Second",
    ]);
    expect(read.unreadableIds).toEqual(["legacy-key"]);
  });

  test("reports the stored key, not the unreadable entry's own id", () => {
    const record = buildManagedExchangeRecord(newExchange());
    // A failed parse leaves the entry's own `id` untrusted, so the key the store
    // holds it under is what a report names and a delete acts on.
    const read = partitionReadableManagedExchanges(
      ["the-store-key"],
      [{ ...record, id: "the-embedded-id", schedule: { nonsense: true } }],
    );

    expect(read.records).toEqual([]);
    expect(read.unreadableIds).toEqual(["the-store-key"]);
  });

  test("skips an entry an app upgrade invalidated, on the same reading", () => {
    const good = buildManagedExchangeRecord(newExchange({ label: "Good" }));
    const read = partitionReadableManagedExchanges(
      ["future", good.id],
      [{ ...good, schemaVersion: "alcove-managed-exchange/v15" }, good],
    );

    expect(read.records.map((record) => record.id)).toEqual([good.id]);
    expect(read.unreadableIds).toEqual(["future"]);
  });

  test("never throws, even when no entry parses at all", () => {
    const read = partitionReadableManagedExchanges(
      ["a", "b"],
      [undefined, "not a record"],
    );

    expect(read.records).toEqual([]);
    expect(read.unreadableIds).toEqual(["a", "b"]);
  });

  test("reports nothing unreadable for a store of valid records", () => {
    const record = buildManagedExchangeRecord(newExchange());
    const read = partitionReadableManagedExchanges([record.id], [record]);

    expect(read.records).toEqual([record]);
    expect(read.unreadableIds).toEqual([]);
  });

  test("reads a stored registrar url back as its origin, losing nothing else", () => {
    const record = buildManagedExchangeRecord(newExchange());
    const stored = {
      ...record,
      relayRegistrar: {
        url: "https://Relay.example.org:443/",
        exchangeId: "riverbend-weekly",
      },
    };
    const read = partitionReadableManagedExchanges([record.id], [stored]);

    expect(read.unreadableIds).toEqual([]);
    expect(read.records).toEqual([
      {
        ...stored,
        relayRegistrar: {
          url: "https://relay.example.org",
          exchangeId: "riverbend-weekly",
        },
      },
    ]);
  });
});

// The standing condition: raised by the two failure kinds whose remedy is
// out-of-band, cleared by the operator's acknowledgement, by a re-invite, and by
// deleting the record -- never by a stamp, which is the whole point of keeping it
// beside `lastRun` rather than inside it.

describe("standingConditionFrom", () => {
  const at = "2026-07-14T12:00:00.000Z";

  test("a failed-closed handshake and a failed rotation persist raise one", () => {
    expect(
      standingConditionFrom({ at, outcome: "failed", failureKind: "auth" }),
    ).toEqual({ since: at, kind: "auth" });
    expect(
      standingConditionFrom({ at, outcome: "failed", failureKind: "storage" }),
    ).toEqual({ since: at, kind: "storage" });
  });

  test("every other outcome raises none", () => {
    // Each of these is answered by an act on this device, or by nothing at all,
    // so `lastRun` accounts for it whole.
    const kinds: Array<ManagedExchangeLastRun["failureKind"]> = [
      "transport",
      "custody-unreadable",
      "input",
      "terms-shortfall",
      "cancelled",
    ];
    for (const failureKind of kinds)
      expect(
        standingConditionFrom({ at, outcome: "failed", failureKind }),
      ).toBeUndefined();
    expect(standingConditionFrom({ at, outcome: "missed" })).toBeUndefined();
    expect(standingConditionFrom({ at, outcome: "succeeded" })).toBeUndefined();
  });
});

describe("the standing condition across the bookkeeping writes", () => {
  const raisedAt = "2026-07-14T12:00:00.000Z";
  const laterAt = "2026-07-14T13:00:00.000Z";
  const standing: ManagedStandingCondition = { since: raisedAt, kind: "auth" };

  function withCondition(): RunnableManagedExchangeRecord {
    return runnableManagedExchangeOrRefuse(
      applyManagedExchangeLastRun(
        buildManagedExchangeRecord(newExchange({ schedule })),
        { at: raisedAt, outcome: "failed", failureKind: "auth" },
        Date.parse(raisedAt),
      ),
    );
  }

  test("a failed handshake raises it beside its own stamp", () => {
    const record = withCondition();
    expect(record.standingCondition).toEqual(standing);
    expect(record.lastRun?.failureKind).toBe("auth");
  });

  test("a no-show stamp replaces the entry and leaves the condition standing", () => {
    // The stamp that consumed the evidence before this field existed: it holds no
    // failure kind of its own, so the record would read as a benign no-show.
    const missed: ManagedExchangeLastRun = { at: laterAt, outcome: "missed" };
    const after = applyManagedExchangeLastRun(
      withCondition(),
      missed,
      Date.parse(laterAt),
    );
    expect(after.lastRun).toEqual(missed);
    expect(after.standingCondition).toEqual(standing);
  });

  test("a successful run advances the stamp and does not settle the condition", () => {
    const after = applyManagedExchangeLastRun(
      withCondition(),
      { at: laterAt, outcome: "succeeded" },
      Date.parse(laterAt),
    );
    expect(after.lastRun?.outcome).toBe("succeeded");
    expect(after.standingCondition).toEqual(standing);
  });

  describe("the partner's failed save", () => {
    const partnerStorageAt = raisedAt;
    const partnerStorage: ManagedStandingCondition = {
      since: partnerStorageAt,
      kind: "partner-storage",
    };
    function withPartnerStorage(): RunnableManagedExchangeRecord {
      return runnableManagedExchangeOrRefuse(
        applyManagedExchangeLastRun(
          buildManagedExchangeRecord(newExchange({ schedule })),
          {
            at: partnerStorageAt,
            outcome: "failed",
            failureKind: "partner-storage",
          },
          Date.parse(partnerStorageAt),
        ),
      );
    }

    test("a successful run after it clears it", () => {
      const record = withPartnerStorage();
      expect(record.standingCondition).toEqual(partnerStorage);
      const after = applyManagedExchangeLastRun(
        record,
        { at: laterAt, outcome: "succeeded" },
        Date.parse(laterAt),
      );
      expect(after.lastRun?.outcome).toBe("succeeded");
      expect(after.standingCondition).toEqual(NO_STANDING_CONDITION);
    });

    test("a success after this device's own failed save leaves it standing", () => {
      const failedSaveAt = "2026-07-14T12:30:00.000Z";
      const failedSave = applyManagedExchangeLastRun(
        withPartnerStorage(),
        { at: failedSaveAt, outcome: "failed", failureKind: "storage" },
        Date.parse(failedSaveAt),
      );
      expect(failedSave.standingCondition).toEqual(partnerStorage);
      const after = applyManagedExchangeLastRun(
        failedSave,
        { at: laterAt, outcome: "succeeded" },
        Date.parse(laterAt),
      );
      expect(after.lastRun?.outcome).toBe("succeeded");
      expect(after.standingCondition).toEqual(partnerStorage);
    });

    test("a no-show after it leaves it standing", () => {
      const after = applyManagedExchangeLastRun(
        withPartnerStorage(),
        { at: laterAt, outcome: "missed" },
        Date.parse(laterAt),
      );
      expect(after.standingCondition).toEqual(partnerStorage);
    });

    test("its entry arriving after a later success raises nothing", () => {
      // A failing run's bookkeeping is written after its lock released, so a
      // later run's success can land first.
      const succeeded = applyManagedExchangeLastRun(
        buildManagedExchangeRecord(newExchange()),
        { at: laterAt, outcome: "succeeded" },
        Date.parse(laterAt),
      );
      const after = applyManagedExchangeLastRun(
        succeeded,
        {
          at: partnerStorageAt,
          outcome: "failed",
          failureKind: "partner-storage",
        },
        Date.parse(partnerStorageAt),
      );
      expect(after.lastRun?.outcome).toBe("succeeded");
      expect(after.standingCondition).toEqual(NO_STANDING_CONDITION);
    });

    test("a success stamped before it does not clear it", () => {
      const after = applyManagedExchangeLastRun(
        withPartnerStorage(),
        { at: "2026-07-14T11:00:00.000Z", outcome: "succeeded" },
        Date.parse("2026-07-14T10:00:00.000Z"),
      );
      expect(after.standingCondition).toEqual(partnerStorage);
    });

    test("a schedule advance carrying it over a later recorded success raises nothing", () => {
      const succeeded = applyManagedExchangeLastRun(
        buildManagedExchangeRecord(newExchange({ schedule })),
        { at: laterAt, outcome: "succeeded" },
        Date.parse(laterAt),
      );
      const advanced = applyManagedExchangeScheduleAdvance(succeeded, {
        schedule: {
          ...schedule,
          nextWindow: "2026-01-20T14:00:00.000Z",
          consecutiveMisses: schedule.consecutiveMisses,
        },
        fromNextWindow: schedule.nextWindow,
        fromConsecutiveMisses: schedule.consecutiveMisses,
        evidenceSharedSecret: succeeded.sharedSecret,
        standingCondition: partnerStorage,
      });
      expect(advanced.standingCondition).toEqual(NO_STANDING_CONDITION);
    });

    describe("left standing beside a later listed success", () => {
      const newerAt = "2026-07-14T14:00:00.000Z";
      // A record an earlier version wrote: its success did not clear the
      // condition.
      function staleBesideSuccess(
        condition: ManagedStandingCondition = partnerStorage,
      ): ManagedExchangeRecord {
        return {
          ...applyManagedExchangeLastRun(
            buildManagedExchangeRecord(newExchange({ schedule })),
            { at: laterAt, outcome: "succeeded" },
            Date.parse(laterAt),
          ),
          standingCondition: condition,
        };
      }
      function writeRun(
        record: ManagedExchangeRecord,
        condition: ManagedStandingCondition,
        nowMs?: number,
      ): ManagedExchangeRecord {
        return applyManagedExchangeLastRun(
          record,
          {
            at: condition.since,
            outcome: "failed",
            failureKind: condition.kind,
          },
          Date.parse(condition.since),
          nowMs,
        );
      }
      function writeAdvance(
        record: ManagedExchangeRecord,
        condition: ManagedStandingCondition,
        nowMs?: number,
      ): ManagedExchangeRecord {
        return applyManagedExchangeScheduleAdvance(
          record,
          {
            schedule: {
              ...schedule,
              nextWindow: "2026-01-20T14:00:00.000Z",
              consecutiveMisses: schedule.consecutiveMisses,
            },
            fromNextWindow: schedule.nextWindow,
            fromConsecutiveMisses: schedule.consecutiveMisses,
            evidenceSharedSecret: record.sharedSecret,
            standingCondition: condition,
          },
          nowMs,
        );
      }
      const writeSites = [
        ["a run's entry", writeRun],
        ["a schedule advance", writeAdvance],
      ] as const;

      describe.each(writeSites)("written by %s", (_site, write) => {
        test.each(["storage", "partner-storage"] as const)(
          "a newer %s condition stands in its place",
          (kind) => {
            const newer: ManagedStandingCondition = { since: newerAt, kind };
            const after = write(staleBesideSuccess(), newer);
            expect(after.standingCondition).toEqual(newer);
          },
        );

        test("a partner's failed save stamped before the success clears with it", () => {
          const late: ManagedStandingCondition = {
            since: "2026-07-14T12:30:00.000Z",
            kind: "partner-storage",
          };
          const after = write(staleBesideSuccess(), late);
          expect(after.standingCondition).toEqual(NO_STANDING_CONDITION);
        });

        test("a partner's failed save stands beside a listed success stamped after the write", () => {
          const futureAt = "2026-07-20T09:00:00.000Z";
          const futureSuccess = applyManagedExchangeLastRun(
            buildManagedExchangeRecord(newExchange({ schedule })),
            { at: futureAt, outcome: "succeeded" },
            Date.parse(futureAt),
            Date.parse(futureAt),
          );
          const raised: ManagedStandingCondition = {
            since: newerAt,
            kind: "partner-storage",
          };
          const after = write(futureSuccess, raised, Date.parse(newerAt));
          expect(after.standingCondition).toEqual(raised);
        });
      });
    });
  });

  describe("this device's failed save", () => {
    const betweenAt = "2026-07-14T12:30:00.000Z";
    const storage: ManagedStandingCondition = {
      since: raisedAt,
      kind: "storage",
    };
    function withStorage(nextRunHeals?: true): RunnableManagedExchangeRecord {
      return runnableManagedExchangeOrRefuse(
        applyManagedExchangeLastRun(
          buildManagedExchangeRecord(newExchange({ schedule })),
          {
            at: raisedAt,
            outcome: "failed",
            failureKind: "storage",
            ...(nextRunHeals && { nextRunHeals }),
          },
          Date.parse(raisedAt),
        ),
      );
    }
    function succeed(
      record: ManagedExchangeRecord,
      at: string = laterAt,
    ): ManagedExchangeRecord {
      return applyManagedExchangeLastRun(
        record,
        { at, outcome: "succeeded" },
        Date.parse(at),
      );
    }
    function advance(
      record: ManagedExchangeRecord,
      carried: Pick<
        ManagedExchangeScheduleAdvance,
        "lastRun" | "standingCondition"
      >,
    ): ManagedExchangeRecord {
      return applyManagedExchangeScheduleAdvance(record, {
        schedule: {
          ...schedule,
          nextWindow: "2026-01-20T14:00:00.000Z",
          consecutiveMisses: schedule.consecutiveMisses,
        },
        fromNextWindow: schedule.nextWindow,
        fromConsecutiveMisses: schedule.consecutiveMisses,
        evidenceSharedSecret: record.sharedSecret,
        ...carried,
      });
    }

    test.each([
      ["", undefined],
      [" whose partner kept the secret it used", true],
    ] as const)("a successful run after it clears it%s", (_case, heals) => {
      const record = withStorage(heals);
      expect(record.standingCondition).toEqual(storage);
      const after = succeed(record);
      expect(after.lastRun?.outcome).toBe("succeeded");
      expect(after.standingCondition).toEqual(NO_STANDING_CONDITION);
    });

    test.each(["auth", "storage"] as const)(
      "a %s failure listed between it and the success keeps it",
      (failureKind) => {
        const between = applyManagedExchangeLastRun(
          withStorage(),
          { at: betweenAt, outcome: "failed", failureKind },
          Date.parse(betweenAt),
        );
        expect(between.standingCondition).toEqual(storage);
        expect(succeed(between).standingCondition).toEqual(storage);
      },
    );

    test("a no-show after it leaves it standing", () => {
      const after = applyManagedExchangeLastRun(
        withStorage(),
        { at: laterAt, outcome: "missed" },
        Date.parse(laterAt),
      );
      expect(after.standingCondition).toEqual(storage);
    });

    test("a success stamped before it does not clear it", () => {
      const after = applyManagedExchangeLastRun(
        withStorage(),
        { at: "2026-07-14T11:00:00.000Z", outcome: "succeeded" },
        Date.parse("2026-07-14T10:00:00.000Z"),
      );
      expect(after.standingCondition).toEqual(storage);
    });

    test("its entry arriving after a later success raises nothing", () => {
      const succeeded = succeed(
        buildManagedExchangeRecord(newExchange({ schedule })),
      );
      const after = applyManagedExchangeLastRun(
        succeeded,
        { at: raisedAt, outcome: "failed", failureKind: "storage" },
        Date.parse(raisedAt),
      );
      expect(after.lastRun?.outcome).toBe("succeeded");
      expect(after.standingCondition).toEqual(NO_STANDING_CONDITION);
    });

    test("a failed-closed handshake after the success raises its own auth condition", () => {
      const authAt = "2026-07-14T14:00:00.000Z";
      const after = applyManagedExchangeLastRun(
        succeed(withStorage()),
        { at: authAt, outcome: "failed", failureKind: "auth" },
        Date.parse(authAt),
      );
      expect(after.standingCondition).toEqual({ since: authAt, kind: "auth" });
    });

    describe("the schedule-advance write applies the same rule", () => {
      const success: ManagedExchangeLastRun = {
        at: laterAt,
        outcome: "succeeded",
      };

      test("a success it carries clears the condition", () => {
        expect(
          advance(withStorage(), { lastRun: success }).standingCondition,
        ).toEqual(NO_STANDING_CONDITION);
      });

      test("the condition it carries over a later recorded success raises nothing", () => {
        const succeeded = succeed(
          buildManagedExchangeRecord(newExchange({ schedule })),
        );
        expect(
          advance(succeeded, { standingCondition: storage }).standingCondition,
        ).toEqual(NO_STANDING_CONDITION);
      });

      test("a failed-closed handshake listed between keeps the condition", () => {
        const between = applyManagedExchangeLastRun(
          withStorage(),
          { at: betweenAt, outcome: "failed", failureKind: "auth" },
          Date.parse(betweenAt),
        );
        expect(
          advance(between, { lastRun: success }).standingCondition,
        ).toEqual(storage);
      });
    });
  });

  test("the first condition stands; a later one leaves it as it is", () => {
    const after = applyManagedExchangeLastRun(
      withCondition(),
      { at: laterAt, outcome: "failed", failureKind: "storage" },
      Date.parse(laterAt),
    );
    expect(after.standingCondition).toEqual(standing);
  });

  test("it is raised even where the write rules drop the entry that raised it", () => {
    // The rules choose which of two runs' stamps the record keeps; the condition is
    // not a stamp but evidence nobody has answered, so a run that met one raises it
    // whether or not its entry is written.
    const succeeded = applyManagedExchangeLastRun(
      buildManagedExchangeRecord(newExchange()),
      { at: laterAt, outcome: "succeeded" },
      Date.parse(laterAt),
    );
    const after = applyManagedExchangeLastRun(
      succeeded,
      {
        at: "2026-07-14T13:30:00.000Z",
        outcome: "failed",
        failureKind: "auth",
      },
      Date.parse(raisedAt),
    );
    expect(after.lastRun?.outcome).toBe("succeeded");
    expect(after.standingCondition).toEqual({
      since: "2026-07-14T13:30:00.000Z",
      kind: "auth",
    });
  });

  test("a re-invite drops it with the run bookkeeping", () => {
    const reinvited = applyManagedExchangeReinviteRotation(
      withCondition(),
      {
        sharedSecret: generateSharedSecret(),
        expires: null,
        signalingServer: { host: "signaling.example.org" },
      },
      TEST_RETIRED,
    );
    expect(reinvited.standingCondition).toEqual(NO_STANDING_CONDITION);
    expect(reinvited).not.toHaveProperty("lastRun");
  });

  test("a run's own rotation does not drop it: only the re-invite recovery does", () => {
    const rotated = applyManagedExchangeRotation(
      withCondition(),
      {
        sharedSecret: generateSharedSecret(),
        expires: null,
      },
      TEST_RETIRED,
    );
    expect(rotated.standingCondition).toEqual(standing);
  });

  test("the operator's acknowledgement clears it and nothing else", () => {
    const record = withCondition();
    const cleared = applyManagedExchangeStandingConditionCleared(record);
    expect(cleared.standingCondition).toEqual(NO_STANDING_CONDITION);
    expect(cleared.lastRun).toEqual(record.lastRun);
    expect(cleared.sharedSecret).toBe(record.sharedSecret);
    // The input record is not mutated.
    expect(record.standingCondition).toEqual(standing);
  });

  test("clearing a record that holds none is a no-op", () => {
    const record = buildManagedExchangeRecord(newExchange());
    expect(
      applyManagedExchangeStandingConditionCleared(record).standingCondition,
    ).toEqual(NO_STANDING_CONDITION);
  });

  test("a schedule advance keeps a condition its window's run could not persist", () => {
    // The window that counts no miss at all: the store refused the rotation write
    // and the run's own bookkeeping write, then answered this one.
    const record = buildManagedExchangeRecord(newExchange({ schedule }));
    const advanced = applyManagedExchangeScheduleAdvance(record, {
      schedule: {
        ...schedule,
        nextWindow: "2026-01-20T14:00:00.000Z",
        consecutiveMisses: schedule.consecutiveMisses,
      },
      fromNextWindow: schedule.nextWindow,
      fromConsecutiveMisses: schedule.consecutiveMisses,
      evidenceSharedSecret: record.sharedSecret,
      standingCondition: { since: raisedAt, kind: "storage" },
    });
    expect(advanced.standingCondition).toEqual({
      since: raisedAt,
      kind: "storage",
    });
    expect(advanced).not.toHaveProperty("lastRun");
  });

  test("a schedule advance over a secret a re-invite replaced moves the plan alone", () => {
    const record = buildManagedExchangeRecord(newExchange({ schedule }));
    const next = {
      ...schedule,
      nextWindow: "2026-01-20T14:00:00.000Z",
      consecutiveMisses: schedule.consecutiveMisses,
    };
    const advanced = applyManagedExchangeScheduleAdvance(record, {
      schedule: next,
      fromNextWindow: schedule.nextWindow,
      fromConsecutiveMisses: schedule.consecutiveMisses,
      evidenceSharedSecret: generateSharedSecret(),
      lastRun: { at: raisedAt, outcome: "skipped" },
      standingCondition: { since: raisedAt, kind: "auth" },
    });
    expect(advanced.schedule).toEqual(next);
    expect(advanced.standingCondition).toEqual(NO_STANDING_CONDITION);
    expect(advanced).not.toHaveProperty("lastRun");
  });

  test("the advance does not replace a condition the run's own write already raised", () => {
    const advanced = applyManagedExchangeScheduleAdvance(withCondition(), {
      schedule: {
        ...schedule,
        nextWindow: "2026-01-20T14:00:00.000Z",
        consecutiveMisses: schedule.consecutiveMisses,
      },
      fromNextWindow: schedule.nextWindow,
      fromConsecutiveMisses: schedule.consecutiveMisses,
      evidenceSharedSecret: undefined,
      standingCondition: { since: laterAt, kind: "storage" },
    });
    expect(advanced.standingCondition).toEqual(standing);
  });

  test("a stored condition survives the record's own parse", () => {
    const parsed = parseManagedExchangeRecord({
      ...buildManagedExchangeRecord(newExchange()),
      standingCondition: standing,
    });
    expect(parsed.standingCondition).toEqual(standing);
  });

  test("an unknown condition kind is rejected rather than read with the kind dropped", () => {
    const result = safeParseManagedExchangeRecord({
      ...buildManagedExchangeRecord(newExchange()),
      standingCondition: { since: raisedAt, kind: "tampered" },
    });
    expect(result.success).toBe(false);
  });
});

describe("a record an earlier build put on hold", () => {
  const raisedAt = "2026-07-14T12:00:00.000Z";
  const answeredAt = "2026-07-14T15:00:00.000Z";
  const laterAt = "2026-07-14T18:00:00.000Z";

  /** The stored value of a scheduled exchange whose operator gave the
   * suspected-compromise answer, as an earlier build wrote it. */
  function onHold(kind = "auth") {
    return {
      ...buildManagedExchangeRecord(newExchange({ schedule })),
      standingCondition: {
        since: raisedAt,
        kind,
        response: { kind: "compromise", at: answeredAt },
      },
    };
  }

  test("loads with its schedule off, the hold gone, and the rest as it was", () => {
    const stored = onHold();
    const { schedule: _off, ...rest } = stored;
    expect(parseManagedExchangeRecord(stored)).toEqual({
      ...rest,
      standingCondition: { since: raisedAt, kind: "auth" },
    });
    // The stored value is not mutated.
    expect(stored.schedule).toEqual(schedule);
    expect(stored.standingCondition.response).toBeDefined();
  });

  test.each(["auth", "storage", "partner-storage"])(
    "raised by a %s failure, no later success clears its condition",
    (kind) => {
      const loaded = parseManagedExchangeRecord(onHold(kind));
      const after = applyManagedExchangeLastRun(
        loaded,
        { at: laterAt, outcome: "succeeded" },
        Date.parse(laterAt),
      );
      expect(after.standingCondition).toEqual({
        since: raisedAt,
        kind: "auth",
      });
    },
  );

  test("keeps a schedule turned on after it loaded", () => {
    const turnedOn = applyManagedExchangeLocalEdits(
      parseManagedExchangeRecord(onHold()),
      { schedule },
      Date.parse(laterAt),
    );
    expect(parseManagedExchangeRecord(turnedOn).schedule).toEqual(schedule);
  });

  test("loads with no schedule where it had none", () => {
    const { schedule: _none, ...unscheduled } = onHold();
    const loaded = parseManagedExchangeRecord(unscheduled);
    expect(loaded.schedule).toBeUndefined();
    expect(loaded.standingCondition).toEqual({ since: raisedAt, kind: "auth" });
  });

  test("an unknown member nested in the condition is refused, not dropped", () => {
    // Strict one level down as well as at the top: a build that does not know a
    // member must refuse the record rather than read it with the member gone.
    const result = safeParseManagedExchangeRecord({
      ...buildManagedExchangeRecord(newExchange()),
      standingCondition: {
        since: raisedAt,
        kind: "auth",
        acknowledgedAt: answeredAt,
      },
    });
    expect(result.success).toBe(false);
  });

  test("an unknown answer kind is refused", () => {
    const result = safeParseManagedExchangeRecord({
      ...buildManagedExchangeRecord(newExchange()),
      standingCondition: {
        since: raisedAt,
        kind: "auth",
        response: { kind: "acknowledged", at: answeredAt },
      },
    });
    expect(result.success).toBe(false);
  });
});

describe("the configuration-only record", () => {
  /** The fields a command-line configuration installs: no shared secret, which
   * is what withholds every run of it here. */
  function configurationFields(): NewManagedExchange {
    const { sharedSecret: _sharedSecret, ...rest } = newExchange();
    return rest;
  }

  test("builds and parses without a shared secret", () => {
    const record = buildManagedExchangeRecord(configurationFields());

    expect(record.sharedSecret).toBeUndefined();
    expect(runnableManagedExchange(record)).toBe(false);
    expect(parseManagedExchangeRecord(record)).toEqual(record);
  });

  test("holds no default relay refusal", () => {
    expect(() =>
      parseManagedExchangeRecord({
        ...buildManagedExchangeRecord(configurationFields()),
        defaultRelayRefusal: {
          kind: "refused",
          at: "2026-01-06T14:30:00.000Z",
          cause: "other",
        },
      }),
    ).toThrow(/configuration only/);
  });

  test("the narrowing refuses it rather than composing an empty secret", () => {
    expect(() =>
      runnableManagedExchangeOrRefuse(
        buildManagedExchangeRecord(configurationFields()),
      ),
    ).toThrow(/configuration only/);
  });

  test("neither rotation reaches it: the narrowing runs first and it stays keyless", () => {
    // Both rotation appliers take the narrowed record type, so the store's
    // id-taking rotation and re-invite writes narrow the record they read inside
    // the transaction -- this is that narrowing, on a stored configuration-only
    // record.
    const stored = parseManagedExchangeRecord(
      buildManagedExchangeRecord(configurationFields()),
    );
    const rotation = {
      sharedSecret: generateSharedSecret(),
      expires: null,
      signalingServer: { host: "signaling.example.org" },
    };

    expect(() =>
      applyManagedExchangeRotation(
        runnableManagedExchangeOrRefuse(stored),
        rotation,
        TEST_RETIRED,
      ),
    ).toThrow(/configuration only/);
    expect(() =>
      applyManagedExchangeReinviteRotation(
        runnableManagedExchangeOrRefuse(stored),
        rotation,
        TEST_RETIRED,
      ),
    ).toThrow(/configuration only/);
    expect(stored.sharedSecret).toBeUndefined();
  });

  test("holds nothing a run or a secret produces", () => {
    for (const held of [
      { expires: "2026-04-06T14:00:00.000Z" },
      { schedule },
      { lastRun: { at: "2026-03-07T14:00:00.000Z", outcome: "succeeded" } },
      { workingDirectoryHandle: { name: "work" } as FileSystemDirectoryHandle },
    ])
      expect(() =>
        parseManagedExchangeRecord({
          ...buildManagedExchangeRecord(configurationFields()),
          ...held,
        }),
      ).toThrow();
  });

  // Each field the configuration-only rule binds to the secret, written out
  // here rather than read from the list that drives the rule, so a field
  // dropped from that list fails its own case. Every value parses beside a
  // secret, so a refusal below is this rule's and not the field's own.
  const SECRET_BOUND_SAMPLES: ReadonlyArray<
    [string, Partial<ManagedExchangeRecord>]
  > = [
    ["expires", { expires: "2026-04-06T14:00:00.000Z" }],
    ["schedule", { schedule }],
    [
      "lastRun",
      { lastRun: { at: "2026-03-07T14:00:00.000Z", outcome: "succeeded" } },
    ],
    [
      "recentRuns",
      {
        recentRuns: [{ at: "2026-03-07T14:00:00.000Z", outcome: "succeeded" }],
      },
    ],
    [
      "rotationInFlightSince",
      { rotationInFlightSince: "2026-03-07T14:00:00.000Z" },
    ],
    [
      "relayRegistrar",
      {
        relayRegistrar: {
          url: "https://relay.example.org",
          exchangeId: "riverbend-weekly",
        },
      },
    ],
    [
      "relayRegistrationPendingSince",
      { relayRegistrationPendingSince: "2026-03-07T14:00:00.000Z" },
    ],
    [
      "ownRelay",
      {
        ownRelay: {
          turn: ["turns:relay.example.org:443?transport=tcp"],
          stun: ["stun:relay.example.org:3478"],
        },
      },
    ],
    ["defaultRelayOn", { defaultRelayOn: true }],
    ["rotationHistory", { rotationHistory: [{ verifier: "A".repeat(43) }] }],
    ["previousSharedSecret", { previousSharedSecret: generateSharedSecret() }],
    [
      "heldAppUpdate",
      {
        heldAppUpdate: {
          kind: "held",
          at: "2026-01-06T14:30:00.000Z",
          holders: ["run"],
        },
      },
    ],
    [
      "defaultRelayRefusal",
      {
        defaultRelayRefusal: {
          kind: "refused",
          at: "2026-01-06T14:30:00.000Z",
          cause: "other",
        },
      },
    ],
    [
      "signingIdentity",
      {
        exchangeFile: {
          ...newExchange().exchangeFile,
          signing: { mode: "certificate" },
        },
        signingIdentity: { kind: "browser", fingerprint: SIGNING_FINGERPRINT },
      },
    ],
    [
      "workingDirectoryHandle",
      { workingDirectoryHandle: { name: "work" } as FileSystemDirectoryHandle },
    ],
  ];

  const CONFIGURATION_ONLY_MESSAGE =
    "a record without a sharedSecret is configuration only and must hold " +
    "no expires, schedule, lastRun, recentRuns, rotationInFlightSince, " +
    "relayRegistrar, relayRegistrationPendingSince, ownRelay, " +
    "defaultRelayOn, rotationHistory, previousSharedSecret, held app " +
    "update, default relay refusal, signing key, or platform handle";

  test.each(SECRET_BOUND_SAMPLES)(
    "refuses %s for the configuration-only rule, and admits it beside a secret",
    (_field, held) => {
      const secured = safeParseManagedExchangeRecord({
        ...buildManagedExchangeRecord(newExchange()),
        ...held,
      });
      expect(secured.success ? undefined : secured.error).toBeUndefined();

      const configuration = safeParseManagedExchangeRecord({
        ...buildManagedExchangeRecord(configurationFields()),
        ...held,
      });
      if (configuration.success) throw new Error("the record parsed");
      expect(configuration.error).toBeInstanceOf(ZodError);
      expect(
        (configuration.error as ZodError).issues.map(({ message }) => message),
      ).toEqual([CONFIGURATION_ONLY_MESSAGE]);
    },
  );

  test("a max-age edit sets the policy and stamps no bound on a secret it has none for", () => {
    const record = buildManagedExchangeRecord(configurationFields());

    const edited = applyManagedExchangeLocalEdits(record, {
      tokenMaxAgeDays: 30,
    });

    expect(edited.tokenMaxAgeDays).toBe(30);
    expect(edited.expires).toBeUndefined();
  });
});

describe("a record on a channel this app does not run", () => {
  const sftpDocument = assembleExchangeSpec({
    connection: connectionFromLocator({
      channel: "sftp",
      host: "sftp.example.org",
      path: "/exchange",
    }),
    linkageTerms,
  });

  test("is a configuration only, with no side, and says which channel", () => {
    const record = buildManagedExchangeRecord({
      label: "",
      exchangeFile: sftpDocument,
    });

    expect(runnableManagedExchange(record)).toBe(false);
    expect(channelThisAppDoesNotRun(record.exchangeFile)).toBe("sftp");
    expect(channelThisAppDoesNotRun(exchangeFile())).toBeUndefined();
  });

  test("cannot hold a secret, so no run, rotation, or backup reaches it", () => {
    expect(() =>
      buildManagedExchangeRecord({
        label: "",
        exchangeFile: sftpDocument,
        sharedSecret: generateSharedSecret(),
      }),
    ).toThrow(/sftp ones beside an sftpRelayUrl only/);
  });

  test("holds no side, and a webrtc record holds one", () => {
    expect(() =>
      buildManagedExchangeRecord({
        label: "",
        exchangeFile: sftpDocument,
        side: "inviter",
      }),
    ).toThrow(/side exactly when/);
    expect(() =>
      buildManagedExchangeRecord({ label: "", exchangeFile: exchangeFile() }),
    ).toThrow(/side exactly when/);
  });
});

describe("an sftp exchange saved with the relay its run used", () => {
  const relayUrl = "wss://relay.example.org/sftp";
  const server = {
    host: "sftp.example.org",
    path: "/exchange",
    username: "riverbend",
  };
  function sftpRunFields(
    overrides: Partial<NewManagedExchange> = {},
  ): NewManagedExchange {
    return {
      label: "Riverbend over SFTP",
      exchangeFile: composeManagedExchangeFile({
        connection: { channel: "sftp", server },
        linkageTerms,
      }),
      side: "acceptor",
      sharedSecret: generateSharedSecret(),
      sftpRelayUrl: relayUrl,
      ...overrides,
    };
  }

  test("runs here, over its own connection and relay", () => {
    const record = runnableManagedExchangeOrRefuse(
      buildManagedExchangeRecord(sftpRunFields()),
    );

    expect(managedSftpRunTarget(record)).toEqual({
      connection: { channel: "sftp", server },
      relayUrl,
    });
    expect(managedSftpRunTarget(runnableRecord())).toBeUndefined();
  });

  test("keeps no sign-in credential the composed connection carried", () => {
    const record = buildManagedExchangeRecord(
      sftpRunFields({
        exchangeFile: composeManagedExchangeFile({
          connection: {
            channel: "sftp",
            server: { ...server, password: "hunter2", privateKey: "@key" },
          },
          linkageTerms,
        }),
      }),
    );

    expect(JSON.stringify(record.exchangeFile)).not.toContain("hunter2");
    expect(managedSftpRunTarget(record)?.connection).toEqual({
      channel: "sftp",
      server,
    });
  });

  test.each([
    ["password", { password: "hunter2" }],
    ["privateKey", { privateKey: "-----BEGIN OPENSSH PRIVATE KEY-----" }],
    [
      "privateKey passphrase",
      { privateKey: "@key", privateKeyPassphrase: "phrase" },
    ],
  ])("refuses a document stating a literal %s", (_name, credential) => {
    const credentialFile = assembleExchangeSpec({
      connection: { channel: "sftp", server: { ...server, ...credential } },
      linkageTerms,
    });

    expect(() =>
      buildManagedExchangeRecord(
        sftpRunFields({ exchangeFile: credentialFile }),
      ),
    ).toThrow();
  });

  test("keeps a command-line credential named by @ reference, and runs over its own relay", () => {
    const credential = {
      privateKey: "@~/.ssh/id_alcove",
      privateKeyPassphrase: "@~/.ssh/id_alcove.pass",
    };
    const credentialFile = assembleExchangeSpec({
      connection: { channel: "sftp", server: { ...server, ...credential } },
      linkageTerms,
    });

    const record = buildManagedExchangeRecord(
      sftpRunFields({ exchangeFile: credentialFile }),
    );

    expect(record.exchangeFile).toEqual(credentialFile);
    expect(managedSftpRunTarget(record)?.relayUrl).toBe(relayUrl);
    expect(sftpDocumentNamesCredential(record.exchangeFile)).toBe(true);
    expect(
      sftpDocumentNamesCredential(
        buildManagedExchangeRecord(sftpRunFields()).exchangeFile,
      ),
    ).toBe(false);
  });

  test("holds the relay only beside a secret, and a side beside the relay", () => {
    const { sharedSecret: _secret, ...configuration } = sftpRunFields();
    expect(() => buildManagedExchangeRecord(configuration)).toThrow();
    const { side: _side, ...sideless } = sftpRunFields();
    expect(() => buildManagedExchangeRecord(sideless)).toThrow(
      /side exactly when/,
    );
    expect(() =>
      buildManagedExchangeRecord({
        ...newExchange(),
        sftpRelayUrl: relayUrl,
      }),
    ).toThrow();
  });

  test("refuses a relay that is not a wss url", () => {
    expect(() =>
      buildManagedExchangeRecord(
        sftpRunFields({ sftpRelayUrl: "ws://relay.example.org/sftp" }),
      ),
    ).toThrow(/sftpRelayUrl/);
  });

  test("a key exchange with no assigned role is refused on it, and a webrtc record's follows its side", () => {
    const record = runnableManagedExchangeOrRefuse(
      buildManagedExchangeRecord(sftpRunFields()),
    );

    expect(() => managedKeyExchangeRole(record)).toThrow(
      InternalConsistencyError,
    );
    expect(managedKeyExchangeRole(record, "responder")).toBe("responder");
    expect(managedKeyExchangeRole(runnableRecord())).toBe(
      handshakeRoleForRendezvousRole(runnableRecord().side),
    );
  });
});

describe("the rotation-in-flight marker", () => {
  const MARKED_AT = "2026-07-13T09:00:00.000Z";

  test("is set with its instant, and a later mark keeps the first", () => {
    const marked = applyManagedExchangeRotationInFlight(
      runnableRecord(),
      MARKED_AT,
    );
    expect(marked.rotationInFlightSince).toBe(MARKED_AT);
    expect(
      applyManagedExchangeRotationInFlight(marked, "2026-07-14T09:00:00.000Z")
        .rotationInFlightSince,
    ).toBe(MARKED_AT);
  });

  test("the rotation write removes it with the secret it stores", () => {
    const marked = applyManagedExchangeRotationInFlight(
      runnableRecord(),
      MARKED_AT,
    );
    const rotated = applyManagedExchangeRotation(
      marked,
      {
        sharedSecret: generateSharedSecret(),
        expires: null,
      },
      TEST_RETIRED,
    );
    expect(rotated).not.toHaveProperty("rotationInFlightSince");
  });

  test("the re-invite's rotation removes it too", () => {
    const marked = applyManagedExchangeRotationInFlight(
      runnableRecord(),
      MARKED_AT,
    );
    const reinvited = applyManagedExchangeReinviteRotation(
      marked,
      {
        sharedSecret: generateSharedSecret(),
        expires: null,
        signalingServer: { host: "signaling.example.org" },
      },
      TEST_RETIRED,
    );
    expect(reinvited).not.toHaveProperty("rotationInFlightSince");
  });

  test("a run that ended with nobody able to have stored removes it and nothing else", () => {
    const record = runnableRecord();
    const marked = applyManagedExchangeRotationInFlight(record, MARKED_AT);
    const cleared = applyManagedExchangeRotationInFlightCleared(marked);
    expect(cleared).not.toHaveProperty("rotationInFlightSince");
    expect(cleared).toEqual(record);
    expect(applyManagedExchangeRotationInFlightCleared(record)).toBe(record);
  });

  test("a run's bookkeeping leaves it standing", () => {
    const marked = applyManagedExchangeRotationInFlight(
      runnableRecord(),
      MARKED_AT,
    );
    const stamped = applyManagedExchangeLastRun(
      marked,
      { at: "2026-07-14T09:00:00.000Z", outcome: "missed" },
      Date.parse("2026-07-14T08:00:00.000Z"),
    );
    expect(stamped.rotationInFlightSince).toBe(MARKED_AT);
  });

  test("a failed-closed handshake's bookkeeping removes it with the condition it raises", () => {
    const marked = applyManagedExchangeRotationInFlight(
      runnableRecord(),
      MARKED_AT,
    );
    const stamped = applyManagedExchangeLastRun(
      marked,
      {
        at: "2026-07-14T09:00:00.000Z",
        outcome: "failed",
        failureKind: "auth",
      },
      Date.parse("2026-07-14T08:00:00.000Z"),
    );
    expect(stamped).not.toHaveProperty("rotationInFlightSince");
    expect(stamped.standingCondition.kind).toBe("auth");
  });

  test("a dropped connection's bookkeeping leaves it standing", () => {
    const marked = applyManagedExchangeRotationInFlight(
      runnableRecord(),
      MARKED_AT,
    );
    const stamped = applyManagedExchangeLastRun(
      marked,
      {
        at: "2026-07-14T09:00:00.000Z",
        outcome: "failed",
        failureKind: "transport",
      },
      Date.parse("2026-07-14T08:00:00.000Z"),
    );
    expect(stamped.rotationInFlightSince).toBe(MARKED_AT);
  });

  // A failure that raises a standing condition answers the marker, and so
  // does a refused terms change, which comes before either side stores; every
  // other kind leaves it for the next visit to read.
  const removesMarker = {
    auth: true,
    storage: true,
    transport: false,
    "custody-unreadable": false,
    input: false,
    "terms-shortfall": false,
    "matching-column-blank": false,
    "too-large": false,
    "partner-set-too-large": false,
    "partner-refused-set": false,
    "partner-storage": true,
    "partner-refused-terms": false,
    "partner-refused-certificate": false,
    "partner-channel-not-reliable": false,
    "refused-partner-certificate": false,
    "partner-stopped-signing": false,
    "signing-identity-missing": false,
    "turn-provider-credential": false,
    "partner-protocol-refusal": false,
    "partner-stop-at-matching-start": false,
    "partner-stopped-responding": false,
    "shard-stalled": false,
    "terms-change": true,
    "shared-name": false,
    "message-write-unconfirmed": false,
    "sftp-connections-refused": false,
    "sftp-sessions-cut-off": false,
    "sftp-server-sent-too-much": false,
    "sftp-sign-in": false,
    "sftp-sign-in-key-unusable": false,
    "sftp-sign-in-missing": false,
    "sftp-server-key-changed": false,
    "file-handling-mismatch": false,
    "other-run-files": false,
    "no-direct-connection": false,
    "partner-data-unusable": false,
    cancelled: false,
  } satisfies Record<ManagedExchangeFailureKind, boolean>;

  test.each(Object.entries(removesMarker))(
    "a %s failure's bookkeeping removes it: %s",
    (failureKind, removes) => {
      const marked = applyManagedExchangeRotationInFlight(
        runnableRecord(),
        MARKED_AT,
      );
      const stamped = applyManagedExchangeLastRun(
        marked,
        {
          at: "2026-07-14T09:00:00.000Z",
          outcome: "failed",
          failureKind: failureKind as ManagedExchangeFailureKind,
        },
        Date.parse("2026-07-14T08:00:00.000Z"),
      );
      if (removes) expect(stamped).not.toHaveProperty("rotationInFlightSince");
      else expect(stamped.rotationInFlightSince).toBe(MARKED_AT);
    },
  );

  test("a failure stamped before a later run's marker leaves that marker", () => {
    const marked = applyManagedExchangeRotationInFlight(
      runnableRecord(),
      "2026-07-14T10:00:00.000Z",
    );
    const stamped = applyManagedExchangeLastRun(
      marked,
      {
        at: "2026-07-14T09:00:00.000Z",
        outcome: "failed",
        failureKind: "auth",
      },
      Date.parse("2026-07-14T08:00:00.000Z"),
    );
    expect(stamped.rotationInFlightSince).toBe("2026-07-14T10:00:00.000Z");
  });

  test("a configuration-only record cannot hold one", () => {
    const configurationOnly = buildManagedExchangeRecord({
      label: "Riverbend quarterly",
      exchangeFile: exchangeFile(),
      side: "inviter",
    });
    expect(
      safeParseManagedExchangeRecord({
        ...configurationOnly,
        rotationInFlightSince: MARKED_AT,
      }).success,
    ).toBe(false);
  });

  test("a value that is not an ISO instant is refused", () => {
    expect(
      safeParseManagedExchangeRecord({
        ...runnableRecord(),
        rotationInFlightSince: "soon",
      }).success,
    ).toBe(false);
  });

  test("a command-line key file holding one reads as a key pair", () => {
    expect(
      KeyFileSchema.safeParse({
        sharedSecret: generateSharedSecret(),
        rotationInFlightSince: MARKED_AT,
      }).success,
    ).toBe(true);
  });
});

describe("the columns this party receives across an import", () => {
  const send = [{ name: "program" }];
  const stated = [{ name: "enrolled_on" }];
  const otherStated = [{ name: "case_status" }];

  function withPayload(
    payload: LinkageTerms["payload"],
    overrides: Partial<NewManagedExchange> = {},
  ): ManagedExchangeRecord {
    return buildManagedExchangeRecord({
      ...newExchange(overrides),
      exchangeFile: composeManagedExchangeFile({
        connection: webrtcLocator,
        linkageTerms: { ...linkageTerms, payload },
      }),
    });
  }

  const imports = {
    "a backup replacing a saved copy": (
      stored: LinkageTerms["payload"],
      imported: LinkageTerms["payload"],
    ) =>
      applyManagedExchangeImportReplace(
        withPayload(stored),
        runnableManagedExchangeOrRefuse(withPayload(imported)),
        "backup",
      ),
    "a pair replacing a saved copy": (
      stored: LinkageTerms["payload"],
      imported: LinkageTerms["payload"],
    ) =>
      applyManagedExchangeImportReplace(
        withPayload(stored),
        runnableManagedExchangeOrRefuse(withPayload(imported)),
        "command-line",
      ),
    "a pair completing a configuration": (
      stored: LinkageTerms["payload"],
      imported: LinkageTerms["payload"],
    ) =>
      applyManagedExchangeCommandLinePair(
        withPayload(stored, { sharedSecret: undefined }),
        runnableManagedExchangeOrRefuse(withPayload(imported)),
      ),
  };

  describe.each(Object.entries(imports))("%s", (_name, apply) => {
    const payloadAfter = (
      stored: LinkageTerms["payload"],
      imported: LinkageTerms["payload"],
    ) => apply(stored, imported).exchangeFile.linkageTerms.payload;

    test("keeps a stored list the import leaves unset", () => {
      expect(
        payloadAfter({ send, receive: stated }, { send: otherStated }),
      ).toEqual({ send: otherStated, receive: stated });
      expect(payloadAfter({ receive: stated }, undefined)).toEqual({
        receive: stated,
      });
    });

    test("takes the list the import states", () => {
      for (const receive of [otherStated, []])
        expect(
          payloadAfter({ send, receive: stated }, { send, receive }),
        ).toEqual({ send, receive });
      expect(payloadAfter({ send }, { send, receive: stated })).toEqual({
        send,
        receive: stated,
      });
    });

    test("keeps a stored empty list as an empty list", () => {
      expect(payloadAfter({ send, receive: [] }, { send })).toEqual({
        send,
        receive: [],
      });
      expect(payloadAfter({ receive: [] }, undefined)).toEqual({ receive: [] });
    });

    test("states no list where neither does", () => {
      expect(payloadAfter(undefined, undefined)).toBeUndefined();
      expect(payloadAfter({ send }, { send })).toEqual({ send });
    });
  });

  test("the backup of a replaced record states the kept list", () => {
    const replaced = imports["a backup replacing a saved copy"](
      { receive: stated },
      undefined,
    );

    expect(
      reconstructRecordFromArtifact(encodeManagedExchangeArtifact(replaced))
        .exchangeFile.linkageTerms.payload?.receive,
    ).toEqual(stated);
  });
});

describe("the allowed relays across an import", () => {
  const stored = ["relay.example.org"];
  const stated = ["other.example.org:443"];

  function withAllowedRelays(
    allowedRelays: Array<string> | undefined,
    overrides: Partial<NewManagedExchange> = {},
  ): ManagedExchangeRecord {
    return buildManagedExchangeRecord({
      ...newExchange(overrides),
      exchangeFile: composeManagedExchangeFile({
        connection: webrtcLocator,
        linkageTerms,
        ...(allowedRelays !== undefined && { allowedRelays }),
      }),
    });
  }

  test.each<
    [
      string,
      (
        kept: Array<string> | undefined,
        imported: RunnableManagedExchangeRecord,
      ) => RunnableManagedExchangeRecord,
    ]
  >([
    [
      "a backup replacing a saved copy",
      (kept, imported) =>
        applyManagedExchangeImportReplace(
          withAllowedRelays(kept),
          imported,
          "backup",
        ),
    ],
    [
      "a pair replacing a saved copy",
      (kept, imported) =>
        applyManagedExchangeImportReplace(
          withAllowedRelays(kept),
          imported,
          "command-line",
        ),
    ],
    [
      "a pair completing a configuration",
      (kept, imported) =>
        applyManagedExchangeCommandLinePair(
          withAllowedRelays(kept, { sharedSecret: undefined }),
          imported,
        ),
    ],
  ])(
    "%s keeps the stored list unless the import states one",
    (_name, apply) => {
      const listAfter = (
        kept: Array<string> | undefined,
        imported: Array<string> | undefined,
      ) =>
        apply(
          kept,
          runnableManagedExchangeOrRefuse(withAllowedRelays(imported)),
        ).exchangeFile.connection;

      expect(listAfter(stored, undefined)).toHaveProperty(
        "allowedRelays",
        stored,
      );
      expect(listAfter([], undefined)).toHaveProperty("allowedRelays", []);
      for (const list of [stated, []])
        expect(listAfter(stored, list)).toHaveProperty("allowedRelays", list);
      expect(listAfter(undefined, stated)).toHaveProperty(
        "allowedRelays",
        stated,
      );
      expect(listAfter(undefined, undefined)).not.toHaveProperty(
        "allowedRelays",
      );
    },
  );
});

describe("the partner certificate fingerprint across an import", () => {
  type Signing = ManagedExchangeRecord["exchangeFile"]["signing"];

  function withSigning(
    signing: Signing,
    overrides: Partial<NewManagedExchange> = {},
  ): ManagedExchangeRecord {
    return buildManagedExchangeRecord({
      ...newExchange(overrides),
      exchangeFile: composeManagedExchangeFile({
        connection: webrtcLocator,
        linkageTerms,
        ...(signing !== undefined && { signing }),
      }),
      ...(signing?.mode === "certificate" &&
        !("sharedSecret" in overrides) && {
          signingIdentity: {
            kind: "browser",
            fingerprint: `${"S".repeat(42)}A`,
          },
        }),
    });
  }

  test.each<[string, (stored: Signing, imported: Signing) => Signing]>([
    ...(["backup", "command-line"] as const).map(
      (source): [string, (stored: Signing, imported: Signing) => Signing] => [
        `a ${source} import replacing a saved copy`,
        (stored, imported) =>
          applyManagedExchangeImportReplace(
            withSigning(stored),
            runnableManagedExchangeOrRefuse(withSigning(imported)),
            source,
          ).exchangeFile.signing,
      ],
    ),
    [
      "a pair completing a configuration",
      (stored, imported) =>
        applyManagedExchangeCommandLinePair(
          withSigning(stored, { sharedSecret: undefined }),
          runnableManagedExchangeOrRefuse(withSigning(imported)),
        ).exchangeFile.signing,
    ],
  ])(
    "%s keeps the stored one only where the import names none",
    (_name, signingAfter) => {
      const stored: Signing = {
        mode: "certificate",
        partnerFingerprint: OTHER_FINGERPRINT,
      };
      expect(signingAfter(stored, { mode: "certificate" })).toEqual(stored);
      expect(
        signingAfter(stored, {
          mode: "certificate",
          partnerFingerprint: PARTNER_FINGERPRINT,
        }),
      ).toEqual({
        mode: "certificate",
        partnerFingerprint: PARTNER_FINGERPRINT,
      });
      expect(
        signingAfter(
          { mode: "none", partnerFingerprint: OTHER_FINGERPRINT },
          {
            mode: "certificate",
          },
        ),
      ).toEqual(stored);
      expect(signingAfter({ mode: "certificate" }, undefined)).toBeUndefined();
    },
  );

  test("files that sign nothing still sign nothing, and state every other field of their block", () => {
    const stored = withSigning({
      mode: "certificate",
      partnerFingerprint: OTHER_FINGERPRINT,
    });
    const replacedWith = (signing: Signing) =>
      applyManagedExchangeImportReplace(
        stored,
        runnableManagedExchangeOrRefuse(withSigning(signing)),
        "command-line",
      );
    expect(replacedWith(undefined)).toMatchObject({
      exchangeFile: {
        signing: { mode: "none", partnerFingerprint: OTHER_FINGERPRINT },
      },
      signingIdentity: { kind: "none" },
    });
    expect(
      replacedWith({ mode: "none", identityFile: "./own.json" }).exchangeFile
        .signing,
    ).toEqual({
      mode: "none",
      identityFile: "./own.json",
      partnerFingerprint: OTHER_FINGERPRINT,
    });
  });
});

describe("applyManagedExchangeImportReplace", () => {
  const otherSchedule: ManagedExchangeSchedule = {
    ...schedule,
    intervalDays: 14,
  };

  function ran(
    record: ManagedExchangeRecord,
    at: string,
    entry: Partial<ManagedExchangeLastRun> = {},
  ): RunnableManagedExchangeRecord {
    return runnableManagedExchangeOrRefuse(
      applyManagedExchangeLastRun(
        record,
        { at, outcome: "succeeded", ...entry },
        Date.parse(at),
        Date.parse("2026-12-31T00:00:00.000Z"),
      ),
    );
  }

  test("takes the import's secret and terms, and keeps the stored id, label, and folder grant", () => {
    const handle = {} as FileSystemDirectoryHandle;
    const stored = {
      ...runnableRecord({ label: "Kept label", schedule }),
      workingDirectoryHandle: handle,
    };
    const imported = runnableRecord({
      label: "Backup label",
      schedule: otherSchedule,
      tokenMaxAgeDays: 30,
    });

    const replaced = applyManagedExchangeImportReplace(
      stored,
      imported,
      "backup",
    );
    expect(replaced.id).toBe(stored.id);
    expect(replaced.label).toBe("Kept label");
    expect(replaced.workingDirectoryHandle).toBe(handle);
    expect(replaced.sharedSecret).toBe(imported.sharedSecret);
    expect(replaced.exchangeFile).toEqual(imported.exchangeFile);
    expect(replaced.tokenMaxAgeDays).toBe(30);
    expect(replaced.schedule).toEqual(otherSchedule);
  });

  test("takes the imported file's pin", () => {
    const signed = (partnerFingerprint: string) =>
      runnableRecord({
        exchangeFile: composeManagedExchangeFile({
          connection: webrtcLocator,
          linkageTerms,
          signing: { mode: "certificate", partnerFingerprint },
        }),
        signingIdentity: {
          kind: "browser",
          fingerprint: `${"S".repeat(42)}A`,
        },
      });
    const pin = `${"P".repeat(42)}A`;

    for (const source of ["backup", "command-line"] as const)
      expect(
        applyManagedExchangeImportReplace(
          signed(`${"Q".repeat(42)}A`),
          signed(pin),
          source,
        ).exchangeFile.signing,
      ).toEqual({ mode: "certificate", partnerFingerprint: pin });
  });

  test("keeps the stored default relay refusal, which is this device's alone", () => {
    const defaultRelayRefusal = {
      kind: "refused" as const,
      at: "2026-07-01T09:00:00.000Z",
      cause: "relay-full" as const,
    };
    const stored = { ...runnableRecord({ schedule }), defaultRelayRefusal };
    for (const source of ["backup", "command-line"] as const)
      expect(
        applyManagedExchangeImportReplace(stored, runnableRecord(), source)
          .defaultRelayRefusal,
      ).toEqual(defaultRelayRefusal);
  });

  test("a pair import keeps the stored schedule, which a pair has no field for", () => {
    const stored = runnableRecord({ schedule });
    const replaced = applyManagedExchangeImportReplace(
      stored,
      runnableRecord(),
      "command-line",
    );
    expect(replaced.schedule).toEqual(schedule);
  });

  test("keeps the newer last run and both copies' run lists, newest first, a shared entry once", () => {
    const shared = "2026-07-01T09:00:00.000Z";
    const stored = ran(
      ran(buildManagedExchangeRecord(newExchange({ schedule })), shared),
      "2026-07-03T09:00:00.000Z",
    );
    const imported = ran(
      ran(buildManagedExchangeRecord(newExchange({ schedule })), shared),
      "2026-07-08T09:00:00.000Z",
      { outcome: "failed", failureKind: "transport" },
    );

    const replaced = applyManagedExchangeImportReplace(
      stored,
      imported,
      "backup",
    );
    expect(replaced.lastRun?.at).toBe("2026-07-08T09:00:00.000Z");
    expect(recentRunsOf(replaced).map(({ at }) => at)).toEqual([
      "2026-07-08T09:00:00.000Z",
      "2026-07-03T09:00:00.000Z",
      shared,
    ]);
    expect(
      applyManagedExchangeImportReplace(imported, stored, "backup").lastRun?.at,
    ).toBe("2026-07-08T09:00:00.000Z");
  });

  test("the merged run list holds at most the bound", () => {
    let stored: ManagedExchangeRecord = buildManagedExchangeRecord(
      newExchange({ schedule }),
    );
    let imported: ManagedExchangeRecord = buildManagedExchangeRecord(
      newExchange({ schedule }),
    );
    for (let day = 1; day <= MAX_RECENT_RUNS; day += 1) {
      stored = ran(stored, new Date(Date.UTC(2026, 5, day, 9)).toISOString());
      imported = ran(
        imported,
        new Date(Date.UTC(2026, 6, day, 9)).toISOString(),
      );
    }
    const replaced = applyManagedExchangeImportReplace(
      stored,
      runnableManagedExchangeOrRefuse(imported),
      "backup",
    );
    expect(recentRunsOf(replaced)).toHaveLength(MAX_RECENT_RUNS);
    expect(recentRunsOf(replaced)).toEqual(recentRunsOf(imported));
  });

  test("a condition standing on the stored copy stays, so the replace clears none", () => {
    const raisedAt = "2026-07-14T12:00:00.000Z";
    const stored = ran(
      buildManagedExchangeRecord(newExchange({ schedule })),
      raisedAt,
      { outcome: "failed", failureKind: "auth" },
    );
    const replaced = applyManagedExchangeImportReplace(
      stored,
      runnableRecord(),
      "backup",
    );
    expect(replaced.standingCondition).toEqual({
      since: raisedAt,
      kind: "auth",
    });

    const importedRaised = ran(
      buildManagedExchangeRecord(newExchange({ schedule })),
      raisedAt,
      { outcome: "failed", failureKind: "auth" },
    );
    expect(
      applyManagedExchangeImportReplace(
        runnableRecord(),
        importedRaised,
        "backup",
      ).standingCondition,
    ).toEqual(importedRaised.standingCondition);
    expect(
      applyManagedExchangeImportReplace(
        runnableRecord(),
        runnableRecord(),
        "backup",
      ).standingCondition,
    ).toEqual(NO_STANDING_CONDITION);
  });

  test("drops the stored rotation-in-flight marker, which belongs to the replaced secret", () => {
    const stored = applyManagedExchangeRotationInFlight(
      runnableRecord(),
      "2026-07-13T09:00:00.000Z",
    );
    expect(
      applyManagedExchangeImportReplace(stored, runnableRecord(), "backup"),
    ).not.toHaveProperty("rotationInFlightSince");
  });

  test("does not change its inputs", () => {
    const stored = runnableRecord({ schedule });
    const imported = runnableRecord();
    const before = structuredClone([stored, imported]);
    applyManagedExchangeImportReplace(stored, imported, "backup");
    expect([stored, imported]).toEqual(before);
  });
});

describe("the exchange's own relays and default relay switch", () => {
  const OWN_RELAY = {
    turn: ["turns:relay.example.org:443?transport=tcp"],
    stun: ["stun:relay.example.org:3478"],
    websocket: "wss://wsrelay.example.org/relay",
  };

  test("a new record keeps them, and one given none or the switch off holds neither", () => {
    const record = buildManagedExchangeRecord(
      newExchange({ ownRelay: OWN_RELAY, defaultRelayOn: true }),
    );
    expect(record.ownRelay).toEqual(OWN_RELAY);
    expect(record.defaultRelayOn).toBe(true);
    expect(parseManagedExchangeRecord(record)).toEqual(record);

    const plain = buildManagedExchangeRecord(
      newExchange({ defaultRelayOn: false }),
    );
    expect(plain).not.toHaveProperty("ownRelay");
    expect(plain).not.toHaveProperty("defaultRelayOn");
  });

  test("a stored record with neither field reads as no own relay and the switch off", () => {
    const {
      ownRelay: _ownRelay,
      defaultRelayOn: _on,
      ...older
    } = buildManagedExchangeRecord(
      newExchange({ ownRelay: OWN_RELAY, defaultRelayOn: true }),
    );
    const read = parseManagedExchangeRecord(older);
    expect(read.schemaVersion).toBe(MANAGED_EXCHANGE_SCHEMA_VERSION);
    expect(managedOwnRelayRead(read)).toEqual({ kind: "none" });
    expect(read.defaultRelayOn).toBeUndefined();
  });

  test.each([
    ["names no url", { turn: [], stun: [] }],
    ["holds a credential", { ...OWN_RELAY, username: "operator" }],
  ])("an own relay that %s is refused", (_case, ownRelay) => {
    const record = buildManagedExchangeRecord(newExchange());
    expect(() => parseManagedExchangeRecord({ ...record, ownRelay })).toThrow(
      ZodError,
    );
  });

  type StunSetting = "own-relay" | "exchange-file" | "invitation-relay";

  /** A record stored with `commaStun` as the one stun entry of each setting
   * of `settings`, as a build before the split wrote it. */
  function storedWithStunEntry(
    commaStun: string,
    settings: ReadonlyArray<StunSetting> = [
      "own-relay",
      "exchange-file",
      "invitation-relay",
    ],
  ): ManagedExchangeRecord {
    const record = buildManagedExchangeRecord(newExchange());
    if (record.exchangeFile.connection.channel !== "webrtc")
      throw new Error("not a webrtc record");
    return {
      ...record,
      ...(settings.includes("own-relay") && {
        ownRelay: { turn: [], stun: [commaStun] },
      }),
      exchangeFile: {
        ...record.exchangeFile,
        connection: {
          ...record.exchangeFile.connection,
          ...(settings.includes("exchange-file") && { stun: [commaStun] }),
          ...(settings.includes("invitation-relay") && {
            invitationRelay: { stun: [commaStun] },
          }),
        },
      },
    };
  }

  test("a stored stun entry joining urls with commas reads as those urls", () => {
    const split = ["stun:a.org:3478", "stun:b.org"];
    const read = parseManagedExchangeRecord(
      storedWithStunEntry("stun:a.org:3478,b.org"),
    );
    expect(read.ownRelay?.stun).toEqual(split);
    expect(read.exchangeFile.connection).toMatchObject({
      stun: split,
      invitationRelay: { stun: split },
    });
    expect(managedRelayUrlHold(read)).toBeUndefined();
  });

  const SECRET_STUN = "stun:a.org:3478,b.org,https://SECRET.org";

  test.each([
    [
      "own-relay" as const,
      {
        setting: "own-relay",
        kind: "stun",
        problem: {
          line: 1,
          message:
            "the 3rd stun url in this line must begin with stun: or " +
            "stuns:, for example stun:stun.example.org:3478",
        },
      },
    ],
    [
      "exchange-file" as const,
      {
        setting: "exchange-file",
        kind: "stun",
        position: { entry: 1, url: 3 },
      },
    ],
    [
      "invitation-relay" as const,
      {
        setting: "invitation-relay",
        kind: "stun",
        position: { entry: 1, url: 3 },
      },
    ],
  ])(
    "a record stored with a %s stun entry joining a url that is not valid loads as stored, its runs held, naming the url by position and never its text",
    (setting, hold) => {
      const stored = storedWithStunEntry(SECRET_STUN, [setting]);
      const read = parseManagedExchangeRecord(stored);
      expect(read).toEqual(stored);
      expect(managedRelayUrlHold(read)).toEqual(hold);
      expect(JSON.stringify(managedRelayUrlHold(read))).not.toContain("SECRET");
    },
  );

  test("the own relay's hold is named first, then the exchange file's, then the invitation's", () => {
    const all = storedWithStunEntry(SECRET_STUN);
    expect(managedRelayUrlHold(all)?.setting).toBe("own-relay");
    expect(
      managedRelayUrlHold(
        storedWithStunEntry(SECRET_STUN, ["exchange-file", "invitation-relay"]),
      )?.setting,
    ).toBe("exchange-file");
  });

  test("a stored turn entry with a trailing comma loads held, naming the empty part", () => {
    const record = buildManagedExchangeRecord(newExchange());
    if (record.exchangeFile.connection.channel !== "webrtc")
      throw new Error("not a webrtc record");
    const ownRelay = { turn: ["turns:relay.example.org:443,"], stun: [] };
    expect(
      managedRelayUrlHold(parseManagedExchangeRecord({ ...record, ownRelay })),
    ).toEqual({
      setting: "own-relay",
      kind: "turn",
      problem: {
        line: 1,
        message:
          "the 2nd turn url in this line is empty; remove the extra comma",
      },
    });
    const turn = [
      { url: "turn:ok.example.org" },
      { url: "turn:a.example.org:3478,", username: "u", credential: "c" },
    ];
    const read = parseManagedExchangeRecord({
      ...record,
      exchangeFile: {
        ...record.exchangeFile,
        connection: { ...record.exchangeFile.connection, turn },
      },
    });
    expect(read.exchangeFile.connection).toMatchObject({ turn });
    expect(managedRelayUrlHold(read)).toEqual({
      setting: "exchange-file",
      kind: "turn",
      position: { entry: 2, url: 2 },
    });
  });

  test.each([
    [
      "a blank turn entry",
      { turn: ["turns:a.org:443", ""], stun: [] },
      "turn",
      "stored entry 2 is blank; a save writes the list without it",
    ],
    [
      "a whitespace stun entry",
      { turn: [], stun: ["stun:a.org", " "] },
      "stun",
      "stored entry 2 is blank; a save writes the list without it",
    ],
    [
      "a turn entry holding a line break",
      { turn: ["turns:a.org:443\nturns:b.org:443"], stun: [] },
      "turn",
      "stored entry 1 holds a line break; a save writes each line as its own entry",
    ],
  ] as const)(
    "a stored own relay with %s loads held, and a save of the list as the field shows it lifts the hold",
    (_shape, ownRelay, kind, message) => {
      const record = buildManagedExchangeRecord(newExchange());
      const held = parseManagedExchangeRecord({ ...record, ownRelay });
      expect(held.ownRelay).toEqual(ownRelay);
      expect(managedRelayUrlHold(held)).toEqual({
        setting: "own-relay",
        kind,
        problem: { message },
      });

      const shown = connectionSettingsTextFrom(held, "https:");
      const edits = connectionSettingsEdits(shown, shown.server, "https:");
      if (!edits.ok) throw new Error("the field shows a list a save refuses");
      const saved = applyManagedExchangeLocalEdits(held, edits.edits);
      expect(managedRelayUrlHold(saved)).toBeUndefined();
    },
  );

  test("an invitation's relay list past its limit loads held", () => {
    const hosts = Array.from({ length: 9 }, (_, i) => `h${i}.org`).join(",");
    const record = buildManagedExchangeRecord(newExchange());
    if (record.exchangeFile.connection.channel !== "webrtc")
      throw new Error("not a webrtc record");
    const read = parseManagedExchangeRecord({
      ...record,
      exchangeFile: {
        ...record.exchangeFile,
        connection: {
          ...record.exchangeFile.connection,
          invitationRelay: { turn: [`turn:${hosts}`] },
        },
      },
    });
    expect(managedRelayUrlHold(read)).toEqual({
      setting: "invitation-relay",
      kind: "turn",
      position: { pastLimit: 8 },
    });
  });

  test("a new record or own relay with a url that is not valid is refused", () => {
    const record = buildManagedExchangeRecord(newExchange());
    const held = storedWithStunEntry(SECRET_STUN);
    expect(() =>
      buildManagedExchangeRecord(
        newExchange({ exchangeFile: held.exchangeFile }),
      ),
    ).toThrow(ZodError);
    expect(() =>
      buildManagedExchangeRecord(
        newExchange({ ownRelay: { turn: [], stun: [SECRET_STUN] } }),
      ),
    ).toThrow(ZodError);
    expect(() =>
      applyManagedExchangeLocalEdits(record, {
        ownRelay: { turn: ["stun:relay.example.org"], stun: [] },
      }),
    ).toThrow(ZodError);
  });

  test("a held record keeps its hold through other writes, and a corrected own relay lifts it, keeping the key and the partner pin", () => {
    const signed = buildManagedExchangeRecord(
      newExchange({
        exchangeFile: composeManagedExchangeFile({
          connection: webrtcLocator,
          linkageTerms,
          signing: {
            mode: "certificate",
            partnerFingerprint: PARTNER_FINGERPRINT,
          },
        }),
        signingIdentity: { kind: "browser", fingerprint: SIGNING_FINGERPRINT },
      }),
    );
    const held = parseManagedExchangeRecord({
      ...signed,
      ownRelay: { turn: ["turns:relay.example.org:443,"], stun: [] },
    });
    expect(managedRelayUrlHold(held)).toBeDefined();

    const relabelled = applyManagedExchangeLocalEdits(held, { label: "x" });
    expect(relabelled.ownRelay).toEqual(held.ownRelay);
    expect(managedRelayUrlHold(relabelled)).toBeDefined();

    const fixed = applyManagedExchangeLocalEdits(relabelled, {
      ownRelay: OWN_RELAY,
    });
    expect(managedRelayUrlHold(fixed)).toBeUndefined();
    expect(fixed.sharedSecret).toBe(held.sharedSecret);
    expect(fixed.exchangeFile.signing?.partnerFingerprint).toBe(
      PARTNER_FINGERPRINT,
    );
    expect(managedSigningFingerprint(fixed)).toBe(SIGNING_FINGERPRINT);
    expect(runnableManagedExchange(fixed)).toBe(true);
  });

  test("a switch stored as false is refused", () => {
    const record = buildManagedExchangeRecord(newExchange());
    expect(() =>
      parseManagedExchangeRecord({ ...record, defaultRelayOn: false }),
    ).toThrow(ZodError);
  });

  test("a configuration-only record holds neither", () => {
    const { sharedSecret: _secret, ...configuration } = newExchange();
    const record = buildManagedExchangeRecord(configuration);
    expect(() =>
      parseManagedExchangeRecord({ ...record, ownRelay: OWN_RELAY }),
    ).toThrow(/configuration only/);
    expect(() =>
      parseManagedExchangeRecord({ ...record, defaultRelayOn: true }),
    ).toThrow(/configuration only/);
  });

  test("local edits set and drop them", () => {
    const record = buildManagedExchangeRecord(newExchange());
    const set = applyManagedExchangeLocalEdits(record, {
      ownRelay: OWN_RELAY,
      defaultRelayOn: true,
    });
    expect(set.ownRelay).toEqual(OWN_RELAY);
    expect(set.defaultRelayOn).toBe(true);
    expect(set.exchangeFile).toEqual(record.exchangeFile);

    const untouched = applyManagedExchangeLocalEdits(set, { label: "x" });
    expect(untouched.ownRelay).toEqual(OWN_RELAY);
    expect(untouched.defaultRelayOn).toBe(true);

    const dropped = applyManagedExchangeLocalEdits(set, {
      ownRelay: null,
      defaultRelayOn: false,
    });
    expect(dropped).not.toHaveProperty("ownRelay");
    expect(dropped).not.toHaveProperty("defaultRelayOn");
  });

  test("a local edit sets the coordination server, leaving the rest of the connection", () => {
    const record = buildManagedExchangeRecord(newExchange());
    const edited = applyManagedExchangeLocalEdits(record, {
      signalingServer: {
        host: "coordination.agency.example",
        port: 443,
        path: "/signal/",
      },
    });
    expect(edited.exchangeFile.connection).toEqual({
      ...record.exchangeFile.connection,
      server: {
        host: "coordination.agency.example",
        port: 443,
        path: "/signal/",
      },
    });
    expect(edited.exchangeFile.linkageTerms).toEqual(
      record.exchangeFile.linkageTerms,
    );
  });

  test.each([
    ["a host that is not a host name alone", { host: "a@b", path: "/api/" }],
    [
      "a path that does not start with a slash",
      { host: "example.org", path: "api/" },
    ],
  ])("a local edit naming %s is refused", (_case, signalingServer) => {
    const record = buildManagedExchangeRecord(newExchange());
    expect(() =>
      applyManagedExchangeLocalEdits(record, { signalingServer }),
    ).toThrow();
  });

  test("a backup replace takes the import's, and a pair replace keeps the stored switch and takes only the pair's TURN urls", () => {
    const stored = runnableRecord({
      ownRelay: OWN_RELAY,
      defaultRelayOn: true,
    });
    const fromBackup = applyManagedExchangeImportReplace(
      stored,
      runnableRecord(),
      "backup",
    );
    expect(fromBackup).not.toHaveProperty("ownRelay");
    expect(fromBackup).not.toHaveProperty("defaultRelayOn");

    const fromPair = applyManagedExchangeImportReplace(
      stored,
      runnableRecord(),
      "command-line",
    );
    expect(fromPair.ownRelay).toEqual(OWN_RELAY);
    expect(fromPair.defaultRelayOn).toBe(true);

    const pairTurn = { turn: ["turns:pair.example.org:443"], stun: [] };
    expect(
      applyManagedExchangeImportReplace(
        stored,
        runnableRecord({ ownRelay: pairTurn }),
        "command-line",
      ).ownRelay,
    ).toEqual({ ...OWN_RELAY, turn: pairTurn.turn });
    expect(
      applyManagedExchangeImportReplace(
        runnableRecord(),
        runnableRecord({ ownRelay: pairTurn }),
        "command-line",
      ).ownRelay,
    ).toEqual(pairTurn);
  });

  describe("across a channel change", () => {
    const sftpRelayUrl = "wss://relay.example.org/sftp";
    function sftpPair(): RunnableManagedExchangeRecord {
      return runnableRecord({
        exchangeFile: composeManagedExchangeFile({
          connection: {
            channel: "sftp",
            server: {
              host: "sftp.example.org",
              path: "/exchange",
              username: "riverbend",
            },
          },
          linkageTerms,
        }),
        sftpRelayUrl,
      });
    }

    test("an sftp pair over a stored webrtc copy keeps none of its relays, and parses", () => {
      const stored = runnableRecord({
        ownRelay: OWN_RELAY,
        defaultRelayOn: true,
      });

      const replaced = applyManagedExchangeImportReplace(
        stored,
        sftpPair(),
        "command-line",
      );

      expect(parseManagedExchangeRecord(replaced)).toEqual(replaced);
      expect(replaced).not.toHaveProperty("ownRelay");
      expect(replaced).not.toHaveProperty("defaultRelayOn");
      expect(replaced.sftpRelayUrl).toBe(sftpRelayUrl);
      expect(replaced.id).toBe(stored.id);
    });

    test("a webrtc pair over a stored sftp copy keeps no SFTP relay, and parses", () => {
      const stored = sftpPair();
      const pairTurn = { turn: ["turns:pair.example.org:443"], stun: [] };

      const replaced = applyManagedExchangeImportReplace(
        stored,
        runnableRecord({ ownRelay: pairTurn }),
        "command-line",
      );

      expect(parseManagedExchangeRecord(replaced)).toEqual(replaced);
      expect(replaced).not.toHaveProperty("sftpRelayUrl");
      expect(replaced.ownRelay).toEqual(pairTurn);
      expect(replaced).not.toHaveProperty("defaultRelayOn");
    });

    test("a channel change resets the stored default relay refusal, and a same-channel replace keeps it", () => {
      const defaultRelayRefusal = {
        kind: "refused" as const,
        at: "2026-07-01T09:00:00.000Z",
        cause: "relay-full" as const,
      };
      const stored = { ...runnableRecord(), defaultRelayRefusal };

      const changed = applyManagedExchangeImportReplace(
        stored,
        sftpPair(),
        "command-line",
      );
      expect(parseManagedExchangeRecord(changed)).toEqual(changed);
      expect(changed.defaultRelayRefusal).toEqual(NO_DEFAULT_RELAY_REFUSAL);

      const kept = applyManagedExchangeImportReplace(
        stored,
        runnableRecord(),
        "command-line",
      );
      expect(kept.defaultRelayRefusal).toEqual(defaultRelayRefusal);
    });
  });
});

describe("an exchange that signs its receipts", () => {
  /** The fields of an exchange saved from a signed run: a `certificate`
   * signing block, pinning the partner where `pin` is given, and this
   * browser's identity. */
  function signingFields(
    pin: string | null = PARTNER_FINGERPRINT,
    overrides: Partial<NewManagedExchange> = {},
  ): NewManagedExchange {
    return newExchange({
      exchangeFile: composeManagedExchangeFile({
        connection: webrtcLocator,
        linkageTerms,
        signing: {
          mode: "certificate",
          ...(pin !== null ? { partnerFingerprint: pin } : {}),
        },
      }),
      signingIdentity: { kind: "browser", fingerprint: SIGNING_FINGERPRINT },
      ...overrides,
    });
  }

  test("holds a secret beside a certificate block and the identity it signs with", () => {
    const record = buildManagedExchangeRecord(signingFields());

    expect(runnableManagedExchange(record)).toBe(true);
    expect(managedSigningFingerprint(record)).toBe(SIGNING_FINGERPRINT);
    expect(record.exchangeFile.signing).toEqual({
      mode: "certificate",
      partnerFingerprint: PARTNER_FINGERPRINT,
    });
    expect(documentPartsThisAppDoesNotRun(record.exchangeFile)).toEqual([
      "signing",
    ]);
    expect(
      documentPartsThisAppDoesNotRun(
        record.exchangeFile,
        record.signingIdentity,
      ),
    ).toEqual([]);
  });

  test("refuses a secret beside a certificate block with no identity in this browser", () => {
    expect(() =>
      buildManagedExchangeRecord(
        signingFields(PARTNER_FINGERPRINT, {
          signingIdentity: NO_SIGNING_IDENTITY,
        }),
      ),
    ).toThrow(/states no part this app cannot run/);
  });

  test("holds an identity only beside a certificate block", () => {
    expect(() =>
      buildManagedExchangeRecord(
        newExchange({
          signingIdentity: {
            kind: "browser",
            fingerprint: SIGNING_FINGERPRINT,
          },
        }),
      ),
    ).toThrow(/signing mode is certificate/);
  });

  test("refuses an identity fingerprint not of the canonical form", () => {
    expect(() =>
      buildManagedExchangeRecord(
        signingFields(PARTNER_FINGERPRINT, {
          signingIdentity: { kind: "browser", fingerprint: "short" },
        }),
      ),
    ).toThrow();
  });

  test("holds a schedule: a scheduled run signs as an attended one does", () => {
    const record = buildManagedExchangeRecord(
      signingFields(PARTNER_FINGERPRINT, { schedule }),
    );
    expect(record.schedule).toEqual(schedule);
    expect(managedSigningFingerprint(record)).toBe(SIGNING_FINGERPRINT);
  });

  test("the receipt setting switches the identity and keeps the partner pin", () => {
    const record = buildManagedExchangeRecord(signingFields());
    const other = `${"O".repeat(42)}A`;

    const switched = applyManagedExchangeLocalEdits(record, {
      signingIdentity: other,
    });

    expect(switched.signingIdentity).toEqual({
      kind: "browser",
      fingerprint: other,
    });
    expect(switched.exchangeFile.signing).toEqual({
      mode: "certificate",
      partnerFingerprint: PARTNER_FINGERPRINT,
    });
    expect(record.signingIdentity).toEqual({
      kind: "browser",
      fingerprint: SIGNING_FINGERPRINT,
    });
  });

  test("the receipt setting turned off drops the identity and keeps the partner pin in a none block", () => {
    const record = buildManagedExchangeRecord(signingFields());

    const off = applyManagedExchangeLocalEdits(record, {
      signingIdentity: null,
    });

    expect(off.signingIdentity).toEqual(NO_SIGNING_IDENTITY);
    expect(off.exchangeFile.signing).toEqual({
      mode: "none",
      partnerFingerprint: PARTNER_FINGERPRINT,
    });
    expect(managedSigningFingerprint(off)).toBeUndefined();
    expect(runnableManagedExchange(off)).toBe(true);
  });

  test("the receipt setting turned off with no partner pin leaves no signing block", () => {
    const record = buildManagedExchangeRecord(signingFields(null));

    const off = applyManagedExchangeLocalEdits(record, {
      signingIdentity: null,
    });

    expect(off.exchangeFile.signing).toBeUndefined();
    expect(off.signingIdentity).toEqual(NO_SIGNING_IDENTITY);
  });

  test("the receipt setting turned off and on again restores the partner pin, which a run never replaces", () => {
    const off = applyManagedExchangeLocalEdits(
      buildManagedExchangeRecord(signingFields()),
      { signingIdentity: null },
    );

    const on = runnableManagedExchangeOrRefuse(
      applyManagedExchangeLocalEdits(off, {
        signingIdentity: SIGNING_FINGERPRINT,
      }),
    );

    expect(on.exchangeFile.signing).toEqual({
      mode: "certificate",
      partnerFingerprint: PARTNER_FINGERPRINT,
    });
    expect(on.signingIdentity).toEqual({
      kind: "browser",
      fingerprint: SIGNING_FINGERPRINT,
    });
    expect(() =>
      applyManagedExchangePartnerSigningPin(on, `${"Q".repeat(42)}A`),
    ).toThrow(/never replaces/);
  });

  test("the receipt setting turned off and on with a different identity keeps the original pin", () => {
    const off = applyManagedExchangeLocalEdits(
      buildManagedExchangeRecord(signingFields()),
      { signingIdentity: null },
    );
    const other = `${"O".repeat(42)}A`;

    const on = applyManagedExchangeLocalEdits(off, { signingIdentity: other });

    expect(on.signingIdentity).toEqual({ kind: "browser", fingerprint: other });
    expect(on.exchangeFile.signing).toEqual({
      mode: "certificate",
      partnerFingerprint: PARTNER_FINGERPRINT,
    });
  });

  test("a re-invite while signing is off keeps the kept pin, so signing turned on again checks the partner against it", () => {
    const off = runnableManagedExchangeOrRefuse(
      applyManagedExchangeLocalEdits(
        buildManagedExchangeRecord(signingFields()),
        { signingIdentity: null },
      ),
    );

    const reinvited = applyManagedExchangeReinviteRotation(
      off,
      {
        sharedSecret: generateSharedSecret(),
        expires: null,
        signalingServer: { host: "signaling.example.org" },
      },
      TEST_RETIRED,
    );
    expect(reinvited.exchangeFile.signing).toEqual({
      mode: "none",
      partnerFingerprint: PARTNER_FINGERPRINT,
    });

    const on = applyManagedExchangeLocalEdits(reinvited, {
      signingIdentity: SIGNING_FINGERPRINT,
    });
    expect(on.exchangeFile.signing).toEqual({
      mode: "certificate",
      partnerFingerprint: PARTNER_FINGERPRINT,
    });
  });

  test("the receipt setting turned on signs with an unpinned certificate block, which the first contact pins", () => {
    const record = buildManagedExchangeRecord(
      newExchange({
        exchangeFile: composeManagedExchangeFile({
          connection: webrtcLocator,
          linkageTerms,
        }),
      }),
    );

    const on = applyManagedExchangeLocalEdits(record, {
      signingIdentity: SIGNING_FINGERPRINT,
    });

    expect(on.signingIdentity).toEqual({
      kind: "browser",
      fingerprint: SIGNING_FINGERPRINT,
    });
    expect(on.exchangeFile.signing).toEqual({ mode: "certificate" });
    expect(runnableManagedExchange(on)).toBe(true);
  });

  test("a pin adopted at the first contact is stored, and the same one again changes nothing", () => {
    const unpinned = runnableManagedExchangeOrRefuse(
      buildManagedExchangeRecord(signingFields(null)),
    );

    const pinned = applyManagedExchangePartnerSigningPin(
      unpinned,
      PARTNER_FINGERPRINT,
    );

    expect(pinned.exchangeFile.signing?.partnerFingerprint).toBe(
      PARTNER_FINGERPRINT,
    );
    expect(unpinned.exchangeFile.signing?.partnerFingerprint).toBeUndefined();
    expect(
      applyManagedExchangePartnerSigningPin(pinned, PARTNER_FINGERPRINT),
    ).toBe(pinned);
  });

  test("a pin on file is never replaced", () => {
    const pinned = runnableManagedExchangeOrRefuse(
      buildManagedExchangeRecord(signingFields()),
    );
    expect(() =>
      applyManagedExchangePartnerSigningPin(pinned, `${"Q".repeat(42)}A`),
    ).toThrow(/never replaces/);
  });

  test("a pin is recorded only for an exchange that signs", () => {
    expect(() =>
      applyManagedExchangePartnerSigningPin(
        runnableRecord(),
        PARTNER_FINGERPRINT,
      ),
    ).toThrow(/certificate mode/);
  });

  test("a re-invite keeps the partner pin and the identity", () => {
    const pinned = runnableManagedExchangeOrRefuse(
      buildManagedExchangeRecord(signingFields()),
    );

    const reinvited = applyManagedExchangeReinviteRotation(
      pinned,
      {
        sharedSecret: generateSharedSecret(),
        expires: null,
        signalingServer: { host: "signaling.example.org" },
      },
      TEST_RETIRED,
    );

    expect(reinvited.exchangeFile.signing).toEqual({
      mode: "certificate",
      partnerFingerprint: PARTNER_FINGERPRINT,
    });
    expect(reinvited.signingIdentity).toEqual(pinned.signingIdentity);
    expect(() =>
      applyManagedExchangePartnerSigningPin(reinvited, OTHER_FINGERPRINT),
    ).toThrow(/never replaces/);
  });

  test("a stored record holding a field no build reads takes no pin from it", () => {
    const stored = {
      ...buildManagedExchangeRecord(signingFields(null)),
      partnerFingerprintBeforeReinvite: PARTNER_FINGERPRINT,
    };
    const read = parseManagedExchangeRecord(stored);
    expect(read).not.toHaveProperty("partnerFingerprintBeforeReinvite");
    expect(read.exchangeFile.signing).toEqual({ mode: "certificate" });
  });

  test("a parsed record whose signing block is none with a partner pin is valid", () => {
    const record = buildManagedExchangeRecord(signingFields());
    const read = parseManagedExchangeRecord({
      ...record,
      exchangeFile: {
        ...record.exchangeFile,
        signing: { mode: "none", partnerFingerprint: PARTNER_FINGERPRINT },
      },
      signingIdentity: NO_SIGNING_IDENTITY,
    });
    expect(read.exchangeFile.signing).toEqual({
      mode: "none",
      partnerFingerprint: PARTNER_FINGERPRINT,
    });
  });

  test("a stored document holding the command line's before-invite pin reads with that value dropped", () => {
    const record = buildManagedExchangeRecord(signingFields());
    const read = parseManagedExchangeRecord({
      ...record,
      exchangeFile: {
        ...record.exchangeFile,
        signing: {
          ...record.exchangeFile.signing,
          partnerFingerprintBeforeInvite: OTHER_FINGERPRINT,
        },
      },
    });
    expect(read.exchangeFile.signing).toEqual({
      mode: "certificate",
      partnerFingerprint: PARTNER_FINGERPRINT,
    });
  });

  test("a last run records the two fingerprints of a refused certificate", () => {
    const record = buildManagedExchangeRecord(signingFields());
    const lastRun = {
      at: "2026-01-06T14:30:00.000Z",
      outcome: "failed",
      failureKind: "refused-partner-certificate",
      partnerCertificate: {
        pinned: PARTNER_FINGERPRINT,
        presented: OTHER_FINGERPRINT,
      },
    } as const;
    const read = parseManagedExchangeRecord({ ...record, lastRun });
    expect(read.lastRun).toEqual(lastRun);
    expect(trustablePartnerCertificate(read)).toEqual(
      lastRun.partnerCertificate,
    );
    expect(() =>
      parseManagedExchangeRecord({
        ...record,
        lastRun: {
          ...lastRun,
          partnerCertificate: { pinned: PARTNER_FINGERPRINT, presented: "x" },
        },
      }),
    ).toThrow();
  });

  describe("trusting the stored refusal", () => {
    const refused = {
      pinned: PARTNER_FINGERPRINT,
      presented: OTHER_FINGERPRINT,
    };
    const refusal = {
      at: "2026-01-06T14:30:00.000Z",
      outcome: "failed",
      failureKind: "refused-partner-certificate",
      partnerCertificate: refused,
    } as const;
    const withLastRun = (
      fields: ReturnType<typeof signingFields>,
      lastRun?: ManagedExchangeLastRun,
    ) =>
      runnableManagedExchangeOrRefuse({
        ...buildManagedExchangeRecord(fields),
        ...(lastRun !== undefined && { lastRun }),
      });

    test("replaces the pin with the recorded presented fingerprint, once", () => {
      const pinned = withLastRun(signingFields(), refusal);
      const trusted = applyManagedExchangeTrustedPartnerCertificate(
        pinned,
        refused,
      );
      expect(trusted.exchangeFile.signing?.partnerFingerprint).toBe(
        OTHER_FINGERPRINT,
      );
      expect(partnerCertificateTrust(trusted, refused)).toBe("trusted");
      expect(partnerCertificateTrust(pinned, refused)).toBe("trustable");
      expect(trusted.lastRun).toEqual(refusal);
      expect(trustablePartnerCertificate(trusted)).toBeUndefined();
      expect(() =>
        applyManagedExchangeTrustedPartnerCertificate(trusted, refused),
      ).toThrow(/no refused partner certificate/);
    });

    test("writes the stored presented fingerprint when the shown refusal matches it", () => {
      const pinned = withLastRun(signingFields(), refusal);
      const trusted = applyManagedExchangeTrustedPartnerCertificate(pinned, {
        ...refused,
      });
      expect(trusted.exchangeFile.signing?.partnerFingerprint).toBe(
        refusal.partnerCertificate.presented,
      );
    });

    test.each([
      [
        "presented",
        { pinned: PARTNER_FINGERPRINT, presented: `${"T".repeat(42)}A` },
      ],
      [
        "pinned",
        { pinned: `${"R".repeat(42)}A`, presented: OTHER_FINGERPRINT },
      ],
    ] as const)(
      "refuses a shown refusal whose %s fingerprint differs from the stored one",
      (_field, shown) => {
        const pinned = withLastRun(signingFields(), refusal);
        expect(() =>
          applyManagedExchangeTrustedPartnerCertificate(pinned, shown),
        ).toThrow(ManagedPartnerCertificateRefusalChangedError);
        expect(pinned.exchangeFile.signing?.partnerFingerprint).toBe(
          PARTNER_FINGERPRINT,
        );
      },
    );

    test("a refusal replaced after it was shown is not trusted", () => {
      const replaced = {
        ...refusal,
        partnerCertificate: {
          pinned: PARTNER_FINGERPRINT,
          presented: `${"T".repeat(42)}A`,
        },
      };
      const pinned = withLastRun(signingFields(), replaced);
      expect(() =>
        applyManagedExchangeTrustedPartnerCertificate(pinned, refused),
      ).toThrow(ManagedPartnerCertificateRefusalChangedError);
      expect(pinned.lastRun).toEqual(replaced);
      expect(pinned.exchangeFile.signing?.partnerFingerprint).toBe(
        PARTNER_FINGERPRINT,
      );
    });

    test.each([
      ["no last run", undefined],
      [
        "a last run of another failure kind",
        { at: refusal.at, outcome: "failed", failureKind: "transport" },
      ],
      [
        "a refusal that stored no fingerprints",
        {
          at: refusal.at,
          outcome: "failed",
          failureKind: "refused-partner-certificate",
        },
      ],
    ] as const)("refuses a record with %s", (_name, lastRun) => {
      expect(() =>
        applyManagedExchangeTrustedPartnerCertificate(
          withLastRun(signingFields(), lastRun),
          refused,
        ),
      ).toThrow(/no refused partner certificate/);
    });

    test("refuses once the pin has moved from the refused one", () => {
      expect(() =>
        applyManagedExchangeTrustedPartnerCertificate(
          withLastRun(signingFields(`${"R".repeat(42)}A`), refusal),
          refused,
        ),
      ).toThrow(/no refused partner certificate/);
      expect(() =>
        applyManagedExchangeTrustedPartnerCertificate(
          withLastRun(signingFields(null), refusal),
          refused,
        ),
      ).toThrow(/no refused partner certificate/);
      expect(
        partnerCertificateTrust(
          buildManagedExchangeRecord(signingFields(`${"R".repeat(42)}A`)),
          refused,
        ),
      ).toBeUndefined();
    });
  });
});
