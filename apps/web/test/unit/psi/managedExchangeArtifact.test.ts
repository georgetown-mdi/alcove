import {
  FormatMigrationError,
  declaresLaterFormatVersion,
} from "@alcove/document-schema/formatMigration";
import { describe, expect, test } from "vitest";
import { KeyFileSchema } from "@alcove/session/keyFile";
import { UsageError } from "@alcove/errors/errors";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { parseSensitiveYaml } from "@alcove/document-schema/sensitiveFile";

import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { ZodError } from "zod";

import {
  MANAGED_EXCHANGE_ARTIFACT_MIGRATIONS,
  MAX_ARTIFACT_IMPORT_BYTES,
  composeManagedBackup,
  encodeManagedExchangeArtifact,
  importManagedExchangeArtifact,
  keyFileFieldsFromRecord,
  parseManagedExchangeArtifact,
  reconstructRecordFromArtifact,
  serializeManagedExchangeArtifact,
} from "@psi/managed/managedExchangeArtifact";
import {
  MANAGED_EXCHANGE_ARTIFACT_VERSION,
  NO_STANDING_CONDITION,
  managedRelayUrlHold,
  parseManagedExchangeRecord,
  runnableManagedExchangeOrRefuse,
} from "@psi/managed/managedExchangeRecord";
import {
  ManagedConfigurationRefusedError,
  readManagedCommandLineConfiguration,
  readManagedCommandLineConfigurationImport,
} from "@psi/managed/managedCommandLineImport";
import {
  ManagedRelayRegistrationError,
  retryPendingManagedRelayRegistration,
} from "@psi/managed/managedRelayRegistration";
import {
  UNREADABLE_IMPORT_REASON,
  importFailureReason,
} from "@recurring/managedImportFailure";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import { DISCLOSURE_ACCOUNTING_VERSION } from "@psi/disclosureAccounting";
import { MANAGED_RELAY_REENROLLMENT_STEP } from "@psi/managed/managedFailureCopy";
import { MAX_CONFIGURATION_IMPORT_BYTES } from "@psi/managed/managedCommandLineDocument";
import { managedInstallFields } from "@psi/managed/managedExchangeImport";
import { webFailureMessage } from "@exchange/webFailureRemedy";

import { builtDisclosure, storedEntry } from "../../utils/disclosureFixtures";

import type {
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
  RunnableManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { RelayRegistrar } from "@alcove/connection-settings/connection";
import type { WebRTCExchangeLocator } from "@alcove/exchange-file/exchangeFile";

/** A record built from `fields` and narrowed to the runnable shape: every fixture
 * here is built with a shared secret, and the export paths take the record type
 * that holds one. */
function runnableRecord(
  fields: NewManagedExchange,
): RunnableManagedExchangeRecord {
  return runnableManagedExchangeOrRefuse(buildManagedExchangeRecord(fields));
}

// The export/import artifact, tested in Node without a store: the round-trip
// restores a runnable record minus the handle, the artifact's two halves satisfy
// the CLI's exchange-file and key-file shapes, and a malformed or tampered file is
// rejected without a record ever being reconstructed.

const linkageTerms = getDefaultLinkageTerms("County Health Dept");

const webrtcLocator: WebRTCExchangeLocator = {
  channel: "webrtc",
  host: "signaling.example.org",
  port: 3000,
  path: "/api/",
};

const schedule: ManagedExchangeSchedule = {
  anchor: "2026-01-06T14:00:00.000Z",
  intervalDays: 7,
  windowSeconds: 10_800,
  nextWindow: "2026-01-13T14:00:00.000Z",
  consecutiveMisses: 0,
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

describe("export/import round-trip", () => {
  test("restores a runnable record (fresh id, no handle, fields preserved)", () => {
    const record = runnableRecord(
      newExchange({
        workingDirectoryHandle: { name: "work" } as FileSystemDirectoryHandle,
        tokenMaxAgeDays: 90,
        expires: "2026-04-06T14:00:00.000Z",
        schedule,
      }),
    );
    const restored = reconstructRecordFromArtifact(
      encodeManagedExchangeArtifact(record),
    );

    // A take-over mints a fresh id, never a copy of the source's.
    expect(restored.id).not.toBe(record.id);
    // The handle does not serialize: an imported record re-acquires one by
    // selection.
    expect(restored).not.toHaveProperty("inputFileHandle");
    // Everything else round-trips.
    expect(restored.label).toBe(record.label);
    expect(restored.side).toBe(record.side);
    expect(restored.sharedSecret).toBe(record.sharedSecret);
    expect(restored.expires).toBe(record.expires);
    expect(restored.tokenMaxAgeDays).toBe(90);
    expect(restored.schedule).toEqual(schedule);
    expect(restored.exchangeFile).toEqual({
      formatVersion: 1,
      ...record.exchangeFile,
    });
  });

  test("keeps the exchange's own relays and default relay switch, in the local block", () => {
    const ownRelay = {
      turn: ["turns:relay.example.org:443?transport=tcp"],
      stun: [],
      websocket: "wss://wsrelay.example.org/relay",
    };
    const record = runnableRecord(
      newExchange({ ownRelay, defaultRelayOn: true }),
    );
    const artifact = encodeManagedExchangeArtifact(record);
    expect(artifact.local).toMatchObject({ ownRelay, defaultRelayOn: true });
    const restored = reconstructRecordFromArtifact(
      parseManagedExchangeArtifact(serializeManagedExchangeArtifact(artifact)),
    );
    expect(restored.ownRelay).toEqual(ownRelay);
    expect(restored.defaultRelayOn).toBe(true);

    const plain = encodeManagedExchangeArtifact(runnableRecord(newExchange()));
    expect(plain.local).not.toHaveProperty("ownRelay");
    expect(plain.local).not.toHaveProperty("defaultRelayOn");
  });

  test("restores the backup of a record whose own relay holds a stun entry joining urls with commas, as those urls", () => {
    const built = buildManagedExchangeRecord(newExchange());
    const stored = runnableManagedExchangeOrRefuse(
      parseManagedExchangeRecord({
        ...built,
        ownRelay: { turn: [], stun: ["stun:a.org:3478,b.org"] },
      }),
    );
    const restored = importManagedExchangeArtifact(
      serializeManagedExchangeArtifact(encodeManagedExchangeArtifact(stored)),
    ).record;
    expect(restored.ownRelay?.stun).toEqual(["stun:a.org:3478", "stun:b.org"]);
  });

  test("restores and holds the backup of a record whose own relay holds a stun entry joining a url that is not valid, as stored", () => {
    const stun = ["stun:a.org:3478,b.org,https://c.org"];
    const stored = runnableManagedExchangeOrRefuse(
      parseManagedExchangeRecord({
        ...buildManagedExchangeRecord(newExchange()),
        ownRelay: { turn: [], stun },
      }),
    );
    const restored = importManagedExchangeArtifact(
      serializeManagedExchangeArtifact(encodeManagedExchangeArtifact(stored)),
    ).record;
    expect(restored.ownRelay).toEqual({ turn: [], stun });
    expect(managedRelayUrlHold(restored)).toEqual(managedRelayUrlHold(stored));
    expect(managedRelayUrlHold(restored)).toMatchObject({
      setting: "own-relay",
      kind: "stun",
    });
  });

  test("restores and holds the backup of a record whose invitation relay holds a url that is not valid, as stored", () => {
    const built = buildManagedExchangeRecord(newExchange({ side: "acceptor" }));
    const invitationRelay = { turn: ["turns:relay.example.org:443,"] };
    const stored = runnableManagedExchangeOrRefuse(
      parseManagedExchangeRecord({
        ...built,
        exchangeFile: {
          ...built.exchangeFile,
          connection: { ...built.exchangeFile.connection, invitationRelay },
        },
      }),
    );
    const restored = importManagedExchangeArtifact(
      serializeManagedExchangeArtifact(encodeManagedExchangeArtifact(stored)),
    ).record;
    expect(restored.exchangeFile.connection).toMatchObject({ invitationRelay });
    expect(managedRelayUrlHold(restored)).toMatchObject({
      setting: "invitation-relay",
      kind: "turn",
    });
  });

  test("refuses the backup of a record whose own relay holds a WebSocket relay url that is not valid", () => {
    const artifact = encodeManagedExchangeArtifact(
      runnableRecord(newExchange()),
    ) as unknown as { local: Record<string, unknown> };
    artifact.local.ownRelay = {
      turn: [],
      stun: [],
      websocket: "https://relay.example.org/relay",
    };
    let thrown: unknown;
    try {
      importManagedExchangeArtifact(JSON.stringify(artifact));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ZodError);
    expect((thrown as ZodError).issues.map((issue) => issue.path)).toEqual([
      ["local", "ownRelay", "websocket"],
    ]);
  });

  test("keeps the run bookkeeping across the round trip", () => {
    const record = runnableRecord(newExchange());
    const withRun = {
      ...record,
      lastRun: {
        at: "2026-07-10T09:00:00.000Z",
        outcome: "succeeded" as const,
      },
    };
    const restored = reconstructRecordFromArtifact(
      encodeManagedExchangeArtifact(withRun),
    );
    expect(restored.lastRun).toEqual(withRun.lastRun);
  });

  test("the run history stays out of the artifact and the import has none", () => {
    const record = runnableRecord(newExchange());
    const recentRuns = [
      { at: "2026-07-12T09:00:00.000Z", outcome: "succeeded" as const },
      { at: "2026-07-11T09:00:00.000Z", outcome: "succeeded" as const },
      { at: "2026-07-10T09:00:00.000Z", outcome: "succeeded" as const },
    ];
    const withHistory = {
      ...record,
      lastRun: recentRuns[0],
      recentRuns,
    };
    const artifact = encodeManagedExchangeArtifact(withHistory);
    expect(artifact.local).not.toHaveProperty("recentRuns");
    const restored = reconstructRecordFromArtifact(artifact);
    expect(restored).not.toHaveProperty("recentRuns");
  });

  test("keeps a standing condition across the round trip", () => {
    // An export that dropped it would be a fourth way to clear one, and only the
    // operator's acknowledgement, a re-invite, and a delete may.
    const withCondition = {
      ...runnableRecord(newExchange()),
      standingCondition: {
        since: "2026-07-10T09:00:00.000Z",
        kind: "auth" as const,
      },
    };
    const restored = reconstructRecordFromArtifact(
      encodeManagedExchangeArtifact(withCondition),
    );
    expect(restored.standingCondition).toEqual(withCondition.standingCondition);
  });

  test("an unknown member nested in the condition is refused, not dropped", () => {
    // This build's strict schema reaches inside the condition as well as around
    // it: an unknown member refuses the whole artifact rather than reconstructing
    // a record with the member gone.
    const artifact = JSON.parse(
      serializeManagedExchangeArtifact(
        encodeManagedExchangeArtifact(runnableRecord(newExchange())),
      ),
    ) as { local: Record<string, unknown> };
    artifact.local.standingCondition = {
      since: "2026-07-10T09:00:00.000Z",
      kind: "auth",
      settledAt: "2026-07-10T11:00:00.000Z",
    };
    expect(() =>
      importManagedExchangeArtifact(JSON.stringify(artifact)),
    ).toThrow();
  });

  test("a record with none standing round-trips to the none form", () => {
    const record = runnableRecord(newExchange());
    const artifact = encodeManagedExchangeArtifact(record);
    expect(artifact.local).not.toHaveProperty("standingCondition");
    expect(reconstructRecordFromArtifact(artifact).standingCondition).toEqual(
      NO_STANDING_CONDITION,
    );
  });

  test("serialize then importManagedExchangeArtifact round-trips from bytes", () => {
    const record = runnableRecord(newExchange());
    const bytes = serializeManagedExchangeArtifact(
      encodeManagedExchangeArtifact(record),
    );
    const { record: restored } = importManagedExchangeArtifact(bytes);
    expect(restored.sharedSecret).toBe(record.sharedSecret);
    expect(restored.exchangeFile).toEqual({
      formatVersion: 1,
      ...record.exchangeFile,
    });
  });

  test("a secret-only export (no expires) round-trips", () => {
    const record = runnableRecord(newExchange());
    const artifact = encodeManagedExchangeArtifact(record);
    expect(artifact.key).not.toHaveProperty("expires");
    const restored = reconstructRecordFromArtifact(artifact);
    expect(restored).not.toHaveProperty("expires");
  });
});

describe("CLI separability", () => {
  test("the embedded document parses as an exchange file", () => {
    const record = runnableRecord(
      newExchange({ expires: "2026-04-06T14:00:00.000Z" }),
    );
    const artifact = encodeManagedExchangeArtifact(record);
    // The embedded half is valid alcove.yaml text: parse it through the CLI's own
    // exchange-file parse path.
    const parsed = parseExchangeSpec(
      parseSensitiveYaml(artifact.exchangeDocument, "test"),
    );
    expect(parsed).toEqual({ formatVersion: 1, ...record.exchangeFile });
    // The document is credential-free and has no secret half.
    expect(parsed.authentication).toBeUndefined();
    expect(artifact.exchangeDocument).not.toContain(record.sharedSecret);
  });

  test("the key block is a lift-out .alcove.key: exact CLI field names, camelCase", () => {
    const record = runnableRecord(
      newExchange({ expires: "2026-04-06T14:00:00.000Z" }),
    );
    const artifact = encodeManagedExchangeArtifact(record);
    // The .alcove.key file the CLI reads is camelCase JSON (sharedSecret, expires),
    // parsed without a snake_case conversion, so the key block's JSON keys must be
    // exactly those names -- the block lifts out verbatim into a valid key file with
    // no renaming. Pin the literal key names, not just the values.
    expect(Object.keys(artifact.key).sort()).toEqual([
      "expires",
      "sharedSecret",
    ]);
    expect(artifact.key).not.toHaveProperty("shared_secret");
    // And it reads as a command-line key file, so the block lifts out as one.
    const key = KeyFileSchema.parse(artifact.key);
    expect(key.sharedSecret).toBe(record.sharedSecret);
    expect(key.expires).toBe(record.expires);
  });

  test("a tampered schedule with intervalDays: 0 is rejected (artifact no laxer than record)", () => {
    const record = runnableRecord(newExchange({ schedule }));
    const bytes = serializeManagedExchangeArtifact(
      encodeManagedExchangeArtifact(record),
    );
    const artifact = JSON.parse(bytes);
    artifact.local.schedule.intervalDays = 0;
    // The artifact schema reuses the canonical schedule schema (min bounds), so a
    // zero interval is rejected at the artifact parse, not merely at reconstruction.
    expect(() =>
      parseManagedExchangeArtifact(JSON.stringify(artifact)),
    ).toThrow();
  });

  test("the local fields are cleanly separated into their own block", () => {
    const record = runnableRecord(
      newExchange({ tokenMaxAgeDays: 90, schedule }),
    );
    const artifact = encodeManagedExchangeArtifact(record);
    // The local fields the CLI ignores live in one block, apart from the two CLI
    // halves.
    expect(Object.keys(artifact.local).sort()).toEqual([
      "label",
      "schedule",
      "side",
      "tokenMaxAgeDays",
    ]);
    expect(artifact.artifactVersion).toBe(MANAGED_EXCHANGE_ARTIFACT_VERSION);
  });

  test("a default relay refusal on the record stays out of the export", () => {
    const record = {
      ...runnableRecord(newExchange({ schedule })),
      defaultRelayRefusal: {
        kind: "refused" as const,
        at: "2026-01-06T14:30:00.000Z",
        cause: "relay-full" as const,
        retryAfterSeconds: 600,
      },
    };
    expect(
      serializeManagedExchangeArtifact(encodeManagedExchangeArtifact(record)),
    ).not.toMatch(/defaultRelayRefusal|relay-full/);
  });
});

describe("the grants the source held", () => {
  test("a source holding a working folder marks it, and an import reports it", () => {
    const record = runnableRecord(
      newExchange({
        workingDirectoryHandle: { name: "work" } as FileSystemDirectoryHandle,
      }),
    );
    const artifact = encodeManagedExchangeArtifact(record);
    expect(artifact.local.heldOutputFolder).toBe(true);
    expect(artifact.local).not.toHaveProperty("heldInputFile");
    // The handle itself does not cross the bytes, so the marker is all an
    // import has to go on.
    const imported = importManagedExchangeArtifact(
      serializeManagedExchangeArtifact(artifact),
    );
    expect(imported.heldGrants).toEqual(["working-folder"]);
    expect(imported.record).not.toHaveProperty("workingDirectoryHandle");
  });

  test("an artifact marking the input file a separate pointer held reports the folder", () => {
    // A backup written while the input was a pointer of its own: what the
    // operator takes again here is the folder that pointer's file goes in.
    const artifact = JSON.parse(
      serializeManagedExchangeArtifact(
        encodeManagedExchangeArtifact(runnableRecord(newExchange())),
      ),
    );
    artifact.local.heldInputFile = true;
    expect(
      importManagedExchangeArtifact(JSON.stringify(artifact)).heldGrants,
    ).toEqual(["working-folder"]);
    artifact.local.heldOutputFolder = true;
    expect(
      importManagedExchangeArtifact(JSON.stringify(artifact)).heldGrants,
    ).toEqual(["working-folder"]);
  });

  test("a source holding none writes no marker and reports none", () => {
    const artifact = encodeManagedExchangeArtifact(
      runnableRecord(newExchange()),
    );
    expect(artifact.local).not.toHaveProperty("heldInputFile");
    expect(artifact.local).not.toHaveProperty("heldOutputFolder");
    expect(
      importManagedExchangeArtifact(serializeManagedExchangeArtifact(artifact))
        .heldGrants,
    ).toEqual([]);
  });

  test("an artifact written before the markers existed reports none", () => {
    // An older backup file the operator still holds: no marker is not a claim the
    // source had nothing, so the import says nothing rather than guessing.
    const artifact = JSON.parse(
      serializeManagedExchangeArtifact(
        encodeManagedExchangeArtifact(
          runnableRecord(
            newExchange({
              workingDirectoryHandle: {
                name: "work",
              } as FileSystemDirectoryHandle,
            }),
          ),
        ),
      ),
    );
    delete artifact.local.heldOutputFolder;
    expect(
      importManagedExchangeArtifact(JSON.stringify(artifact)).heldGrants,
    ).toEqual([]);
  });
});

describe("rejection of malformed or tampered imports", () => {
  function goodBytes(): string {
    return serializeManagedExchangeArtifact(
      encodeManagedExchangeArtifact(runnableRecord(newExchange())),
    );
  }

  test("non-JSON bytes are rejected", () => {
    expect(() => importManagedExchangeArtifact("not json {{{")).toThrow();
  });

  test("an unrecognized artifactVersion is rejected", () => {
    const artifact = JSON.parse(goodBytes());
    artifact.artifactVersion = "alcove-managed-exchange-backup/v9";
    expect(() =>
      parseManagedExchangeArtifact(JSON.stringify(artifact)),
    ).toThrow();
  });

  test("an artifact at a version no migration leads from is refused by name", () => {
    const artifact = JSON.parse(goodBytes());
    artifact.artifactVersion = "alcove-managed-exchange-backup/v1";
    const bytes = JSON.stringify(artifact);
    expect(() => importManagedExchangeArtifact(bytes)).toThrow(
      FormatMigrationError,
    );
    expect(() => importManagedExchangeArtifact(bytes)).toThrow(
      "The backup file is format version alcove-managed-exchange-backup/v1, " +
        "and this version of Alcove could not move it to version " +
        `${MANAGED_EXCHANGE_ARTIFACT_VERSION}: it has no migration from ` +
        "version alcove-managed-exchange-backup/v1.",
    );
  });

  test("an artifact tagged v2 is refused naming the cause and no value from it", () => {
    // No build wrote this tag, so no step leads from it.
    const record = runnableRecord(newExchange({ label: "Riverbend 2026" }));
    const artifact = JSON.parse(
      serializeManagedExchangeArtifact(encodeManagedExchangeArtifact(record)),
    );
    artifact.artifactVersion = "alcove-managed-exchange-backup/v2";
    artifact.local.standingCondition = {
      since: "2026-07-10T09:00:00.000Z",
      kind: "auth",
      response: { kind: "compromise", at: "2026-07-11T10:30:00.000Z" },
    };
    const bytes = JSON.stringify(artifact);

    let caught: unknown;
    try {
      importManagedExchangeArtifact(bytes);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(FormatMigrationError);
    const message = (caught as Error).message;
    expect(message).toBe(
      "The backup file is format version alcove-managed-exchange-backup/v2, " +
        "and this version of Alcove could not move it to version " +
        `${MANAGED_EXCHANGE_ARTIFACT_VERSION}: it has no migration from ` +
        "version alcove-managed-exchange-backup/v2. The file was not " +
        "changed. Export the backup again from the device that holds the " +
        "exchange, or set up a new exchange with your partner.",
    );
    for (const value of [
      record.label,
      record.sharedSecret,
      "2026-07-10T09:00:00.000Z",
      "2026-07-11T10:30:00.000Z",
      "compromise",
    ])
      expect(message).not.toContain(value);
  });

  test("an unknown top-level key is rejected (reader-rejects-unknown)", () => {
    const artifact = JSON.parse(goodBytes());
    artifact.smuggled = "extra";
    expect(() =>
      parseManagedExchangeArtifact(JSON.stringify(artifact)),
    ).toThrow();
  });

  test("a key block holding the rotation-in-flight marker is refused as an unknown field", () => {
    const artifact = JSON.parse(goodBytes());
    artifact.key.rotationInFlightSince = "2026-04-06T14:00:00.000Z";
    expect(() =>
      parseManagedExchangeArtifact(JSON.stringify(artifact)),
    ).toThrow(
      expect.objectContaining({
        issues: [
          expect.objectContaining({
            code: "custom",
            path: ["key"],
            message: expect.stringContaining('"rotationInFlightSince"'),
          }),
        ],
      }),
    );
  });

  describe("everything but the accounting is held to a configuration's bound", () => {
    const refused = (edit: (artifact: any) => void) => {
      const artifact = JSON.parse(goodBytes());
      edit(artifact);
      const bytes = JSON.stringify(artifact);
      expect(bytes.length).toBeLessThan(MAX_ARTIFACT_IMPORT_BYTES);
      let refusal: unknown;
      try {
        importManagedExchangeArtifact(bytes);
      } catch (error) {
        refusal = error;
      }
      expect(refusal).toBeInstanceOf(UsageError);
      expect(importFailureReason(refusal)).toBe(UNREADABLE_IMPORT_REASON);
    };

    test("an exchange document over it is refused, however little of it is settings", () => {
      refused((artifact) => {
        artifact.exchangeDocument += `# ${"x".repeat(MAX_CONFIGURATION_IMPORT_BYTES)}\n`;
      });
    });

    test("the document is measured in bytes", () => {
      refused((artifact) => {
        artifact.exchangeDocument += `# ${"\u20ac".repeat(MAX_CONFIGURATION_IMPORT_BYTES / 2)}\n`;
      });
    });

    test("the other fields are refused over it, together", () => {
      refused((artifact) => {
        artifact.local.lastRun = {
          at: "2026-07-14T12:00:00.000Z",
          outcome: "failed",
          failureKind: "matching-column-blank",
          blankColumns: Array.from({ length: 5000 }, (_, index) => ({
            name: `${"x".repeat(250)}${index}`,
            type: "last_name",
          })),
        };
      });
    });
  });

  test("an accounting close to the file's cap is written and read back", async () => {
    const { record: entry } = await builtDisclosure({});
    const accounting = {
      version: DISCLOSURE_ACCOUNTING_VERSION,
      entries: Array.from({ length: 11_000 }, (_, index) => ({
        ...storedEntry(entry),
        bindingNonce: index.toString().padStart(43, "A"),
      })),
    };

    const { serialized, accountingLeftOut } = composeManagedBackup(
      runnableRecord(newExchange()),
      accounting,
    );

    expect(accountingLeftOut).toBeUndefined();
    expect(serialized.length).toBeGreaterThan(0.8 * MAX_ARTIFACT_IMPORT_BYTES);
    expect(importManagedExchangeArtifact(serialized).accounting).toEqual({
      kind: "accounting",
      accounting,
    });
  });

  describe("an unknown member named with a secret", () => {
    const secretName = generateSharedSecret();
    const secretValue = generateSharedSecret();

    function refusal(edit: (artifact: any) => void): ZodError {
      const artifact = JSON.parse(goodBytes());
      edit(artifact);
      try {
        parseManagedExchangeArtifact(JSON.stringify(artifact));
      } catch (error) {
        expect(error).toBeInstanceOf(ZodError);
        return error as ZodError;
      }
      throw new Error("the artifact was imported");
    }

    test.each([
      [
        "the key block",
        (artifact: any) => {
          artifact.key[secretName] = secretValue;
        },
        ["key"],
      ],
      [
        "a rotation history entry",
        (artifact: any) => {
          artifact.key.rotationHistory = [
            { verifier: generateSharedSecret(), [secretName]: secretValue },
          ];
        },
        ["key", "rotationHistory", 0],
      ],
      [
        "the top level",
        (artifact: any) => {
          artifact[secretName] = secretValue;
        },
        [],
      ],
      [
        "the local block",
        (artifact: any) => {
          artifact.local[secretName] = secretValue;
        },
        ["local"],
      ],
    ])("in %s is refused without its name or value", (_where, edit, path) => {
      const error = refusal(edit);
      const text = [
        error.message,
        ...error.issues.map((issue) => issue.message),
      ].join("\n");
      expect(text).not.toContain(secretName);
      expect(text).not.toContain(secretValue);
      expect(text).toContain("<redacted>");
      expect(error.issues).toEqual([
        expect.objectContaining({
          code: "custom",
          path,
          message: expect.stringMatching(/^The backup file has the field /),
        }),
      ]);
      expect(error.issues[0]).not.toHaveProperty("params");
      expect(text).not.toContain("key file");
    });
  });

  test("a key block holding only the secret and its expiry imports", () => {
    const artifact = JSON.parse(goodBytes());
    artifact.key.expires = "2026-04-06T14:00:00.000Z";
    expect(Object.keys(artifact.key).sort()).toEqual([
      "expires",
      "sharedSecret",
    ]);
    const { record } = importManagedExchangeArtifact(JSON.stringify(artifact));
    expect(record.sharedSecret).toBe(artifact.key.sharedSecret);
    expect(record.expires).toBe("2026-04-06T14:00:00.000Z");
  });

  test("a tampered (malformed) shared secret is rejected", () => {
    const artifact = JSON.parse(goodBytes());
    artifact.key.sharedSecret = "not-a-secret";
    expect(() =>
      parseManagedExchangeArtifact(JSON.stringify(artifact)),
    ).toThrow();
  });

  test("a document tampered to hold an authentication block is rejected", () => {
    const artifact = JSON.parse(goodBytes());
    // Smuggle a secret into the embedded document: the reconstructed record must
    // reject it (the document has no authentication block).
    artifact.exchangeDocument = `${artifact.exchangeDocument}\nauthentication:\n  shared_secret: ${generateSharedSecret()}\n`;
    expect(() =>
      reconstructRecordFromArtifact(
        parseManagedExchangeArtifact(JSON.stringify(artifact)),
      ),
    ).toThrow();
  });

  test("a non-parseable embedded document is rejected", () => {
    const artifact = JSON.parse(goodBytes());
    artifact.exchangeDocument = "key: : : not yaml";
    const parsed = parseManagedExchangeArtifact(JSON.stringify(artifact));
    expect(() => reconstructRecordFromArtifact(parsed)).toThrow();
  });

  test("a missing key block is rejected", () => {
    const artifact = JSON.parse(goodBytes());
    delete artifact.key;
    expect(() =>
      parseManagedExchangeArtifact(JSON.stringify(artifact)),
    ).toThrow();
  });
});

describe("a backup's webrtc connection outside the credential-free locator", () => {
  /** The refusal `run` raises, failing the test if it raises something else. */
  function refusalOf(run: () => unknown): ManagedConfigurationRefusedError {
    try {
      run();
    } catch (error) {
      if (error instanceof ManagedConfigurationRefusedError) return error;
      throw error;
    }
    throw new Error("expected a refusal");
  }

  /** The field names a refusal message lists after its colon. */
  function refusedFields(message: string): Array<string> {
    const listed = /: (.+?)\. [A-Z]/.exec(message);
    if (listed === null) throw new Error(`no field list in: ${message}`);
    return listed[1].split(", ");
  }

  /** A backup of a runnable webrtc record whose embedded document `edit`
   * rewrites, as JSON text, and the edited document. */
  function editedBackup(
    edit: (document: { connection: Record<string, unknown> }) => void,
  ): { backup: string; document: { connection: Record<string, unknown> } } {
    const artifact = JSON.parse(
      serializeManagedExchangeArtifact(
        encodeManagedExchangeArtifact(runnableRecord(newExchange())),
      ),
    );
    const document = parseSensitiveYaml(
      artifact.exchangeDocument,
      "test backup document",
    ) as { connection: Record<string, unknown> };
    edit(document);
    artifact.exchangeDocument = stringifyYaml(document);
    return { backup: JSON.stringify(artifact), document };
  }

  const credential = "backup-credential-not-in-any-message";

  test("a backup whose TURN entry holds a credential is refused, naming turn, where a command-line import leaves the entry out", () => {
    const { backup, document } = editedBackup((edited) => {
      edited.connection.turn = [
        {
          url: "turn:relay.example.org:3478",
          username: "operator",
          credential,
        },
      ];
    });
    const backupRefusal = refusalOf(() =>
      reconstructRecordFromArtifact(parseManagedExchangeArtifact(backup)),
    );
    const commandLineImport = readManagedCommandLineConfigurationImport(
      stringifyYaml({
        ...document,
        connection: { ...document.connection, role: "inviter" },
      }),
    );
    expect(refusedFields(backupRefusal.message)).toEqual(["turn"]);
    expect(commandLineImport.settingsLeftOut).toEqual([
      { kind: "turn-fixed-sign-in", entry: 1 },
    ]);
    for (const text of [
      backupRefusal.message,
      JSON.stringify(commandLineImport),
    ])
      expect(text).not.toContain(credential);
  });

  const additions: Array<
    [string, (connection: Record<string, unknown>) => void]
  > = [
    [
      "server.username",
      (connection) => {
        (connection.server as Record<string, unknown>).username = credential;
      },
    ],
    [
      "server.key",
      (connection) => {
        (connection.server as Record<string, unknown>).key = credential;
      },
    ],
    [
      "provider_options",
      (connection) => {
        connection.provider_options = { secret: credential };
      },
    ],
  ];

  test.each(additions)(
    "a backup whose connection holds %s refuses the fields a command-line import of it does",
    (field, add) => {
      const { backup, document } = editedBackup((edited) =>
        add(edited.connection),
      );

      const backupRefusal = refusalOf(() =>
        reconstructRecordFromArtifact(parseManagedExchangeArtifact(backup)),
      );
      const commandLineRefusal = refusalOf(() =>
        readManagedCommandLineConfiguration(
          stringifyYaml({
            ...document,
            connection: { ...document.connection, role: "inviter" },
          }),
        ),
      );

      expect(refusedFields(backupRefusal.message)).toEqual(
        refusedFields(commandLineRefusal.message),
      );
      expect(backupRefusal.message).toMatch(
        /^This backup's configuration holds settings this app does not keep /,
      );
      expect(backupRefusal.message).toContain(
        "Remove them from the configuration inside the backup file and " +
          "import it again.",
      );
      expect(backupRefusal.message).toContain(field);
      expect(backupRefusal.message).not.toContain(credential);
    },
  );

  test("a backup whose sftp connection writes a password in is refused in a backup's words", () => {
    const { backup } = editedBackup((edited) => {
      edited.connection = {
        channel: "sftp",
        server: {
          host: "sftp.example.org",
          username: "operator",
          password: credential,
        },
      };
    });

    const refusal = refusalOf(() =>
      reconstructRecordFromArtifact(parseManagedExchangeArtifact(backup)),
    );

    expect(refusal.message).toBe(
      "This backup's configuration writes a credential into the file " +
        "itself: connection.server.password. This app does not store a " +
        "credential. Remove it from the configuration inside the backup " +
        "file and import it again.",
    );
  });
});

describe("the relay key registration", () => {
  const REGISTRAR: RelayRegistrar = {
    url: "https://relay.example.org:8443",
    exchangeId: "riverbend-q3",
  };
  const PENDING_SINCE = "2026-09-29T12:00:00.000Z";

  function enrolledRecord(
    pending?: Pick<
      ManagedExchangeRecord,
      "relayRegistrationPendingSince" | "relayRegistrationPendingReason"
    >,
  ): RunnableManagedExchangeRecord {
    return runnableRecord(
      newExchange({ relayRegistrar: REGISTRAR, ...pending }),
    );
  }

  /** The backup's bytes imported the way the import control reads them. */
  function restored(
    record: RunnableManagedExchangeRecord,
  ): RunnableManagedExchangeRecord {
    return runnableManagedExchangeOrRefuse(
      importManagedExchangeArtifact(
        serializeManagedExchangeArtifact(encodeManagedExchangeArtifact(record)),
      ).record,
    );
  }

  test("an enrolled record with no pending registration restores its registrar", () => {
    const record = enrolledRecord();
    const artifact = encodeManagedExchangeArtifact(record);
    expect(artifact.local.relayRegistrar).toEqual(REGISTRAR);
    expect(artifact.key).not.toHaveProperty("relayRegistrationPendingSince");
    expect(artifact.local).not.toHaveProperty("relayRegistrationPendingReason");

    const back = restored(record);
    expect(back.relayRegistrar).toEqual(REGISTRAR);
    expect(back).not.toHaveProperty("relayRegistrationPendingSince");
    expect(back).not.toHaveProperty("relayRegistrationPendingReason");
  });

  test("a pending registration rides the key block, which still reads as a key file", () => {
    const record = enrolledRecord({
      relayRegistrationPendingSince: PENDING_SINCE,
    });
    const artifact = encodeManagedExchangeArtifact(record);
    expect(artifact.key.relayRegistrationPendingSince).toBe(PENDING_SINCE);
    expect(
      KeyFileSchema.parse(artifact.key).relayRegistrationPendingSince,
    ).toBe(PENDING_SINCE);

    const back = restored(record);
    expect(back.relayRegistrar).toEqual(REGISTRAR);
    expect(back.relayRegistrationPendingSince).toBe(PENDING_SINCE);
    expect(back).not.toHaveProperty("relayRegistrationPendingReason");
  });

  test("a re-invite's pending registration restores with its reason", () => {
    const record = enrolledRecord({
      relayRegistrationPendingSince: PENDING_SINCE,
      relayRegistrationPendingReason: "reinvite",
    });
    const artifact = encodeManagedExchangeArtifact(record);
    expect(artifact.local.relayRegistrationPendingReason).toBe("reinvite");
    expect(artifact.key).not.toHaveProperty("relayRegistrationPendingReason");

    const back = restored(record);
    expect(back.relayRegistrationPendingSince).toBe(PENDING_SINCE);
    expect(back.relayRegistrationPendingReason).toBe("reinvite");
  });

  test.each([
    ["no pending registration", {}],
    [
      "a pending registration",
      { relayRegistrationPendingSince: PENDING_SINCE },
    ],
    [
      "a re-invite's pending registration",
      {
        relayRegistrationPendingSince: PENDING_SINCE,
        relayRegistrationPendingReason: "reinvite" as const,
      },
    ],
  ])(
    "a fresh install from a restore with %s keeps the registration",
    (_case, pending) => {
      const record = enrolledRecord(pending);
      const installed = buildManagedExchangeRecord(
        managedInstallFields(restored(record)),
      );
      expect(installed.relayRegistrar).toEqual(REGISTRAR);
      expect(installed.relayRegistrationPendingSince).toBe(
        record.relayRegistrationPendingSince,
      );
      expect(installed.relayRegistrationPendingReason).toBe(
        record.relayRegistrationPendingReason,
      );
    },
  );

  test("the first run of a restored record retries the pending registration before it connects", async () => {
    const back = restored(
      enrolledRecord({ relayRegistrationPendingSince: PENDING_SINCE }),
    );
    const sent: Array<string> = [];
    const cleared: Array<string> = [];
    await retryPendingManagedRelayRegistration(
      back,
      REGISTRAR,
      {
        fetch: (input: string | URL | Request) => {
          sent.push(String(input));
          return Promise.resolve(
            new Response(JSON.stringify({ maxAgeDays: null, lapsesAt: null }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
          );
        },
      },
      {
        clearPending: (id, secret) => {
          cleared.push(secret);
          return Promise.resolve({ ...back, id });
        },
      },
    );
    expect(sent).toEqual([
      "https://relay.example.org:8443/exchanges/riverbend-q3",
    ]);
    expect(cleared).toEqual([back.sharedSecret]);
  });

  test("the first run of a record restored with a re-invite's pending registration sends nothing and names re-enrollment", async () => {
    const back = restored(
      enrolledRecord({
        relayRegistrationPendingSince: PENDING_SINCE,
        relayRegistrationPendingReason: "reinvite",
      }),
    );
    const error = await retryPendingManagedRelayRegistration(back, REGISTRAR, {
      fetch: () => Promise.reject(new Error("no request expected")),
    }).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(ManagedRelayRegistrationError);
    expect(webFailureMessage(error)).toContain(MANAGED_RELAY_REENROLLMENT_STEP);
  });

  test("a backup holding a pending registration's reason without the registration is refused", () => {
    const artifact = JSON.parse(
      serializeManagedExchangeArtifact(
        encodeManagedExchangeArtifact(enrolledRecord()),
      ),
    );
    artifact.local.relayRegistrationPendingReason = "reinvite";
    expect(() =>
      importManagedExchangeArtifact(JSON.stringify(artifact)),
    ).toThrow(ZodError);
  });

  test("a backup holding a re-invite's pending registration without its registrar is refused whole", () => {
    const artifact = JSON.parse(
      serializeManagedExchangeArtifact(
        encodeManagedExchangeArtifact(
          enrolledRecord({
            relayRegistrationPendingSince: PENDING_SINCE,
            relayRegistrationPendingReason: "reinvite",
          }),
        ),
      ),
    );
    delete artifact.local.relayRegistrar;
    expect(() =>
      parseManagedExchangeArtifact(JSON.stringify(artifact)),
    ).toThrow(
      "local.relayRegistrationPendingReason is held only beside " +
        "key.relayRegistrationPendingSince and local.relayRegistrar",
    );
  });

  test("a backup naming a registrar the record schema refuses is refused", () => {
    const artifact = JSON.parse(
      serializeManagedExchangeArtifact(
        encodeManagedExchangeArtifact(enrolledRecord()),
      ),
    );
    artifact.local.relayRegistrar = {
      url: "http://relay.example.org",
      exchangeId: "riverbend-q3",
    };
    expect(() =>
      importManagedExchangeArtifact(JSON.stringify(artifact)),
    ).toThrow(ZodError);
  });

  test("a backup whose embedded document names a registrar is refused, the registrar having its own block", () => {
    const artifact = JSON.parse(
      serializeManagedExchangeArtifact(
        encodeManagedExchangeArtifact(runnableRecord(newExchange())),
      ),
    );
    const document = parseSensitiveYaml(
      artifact.exchangeDocument,
      "test backup document",
    ) as { connection: Record<string, unknown> };
    document.connection.relay_registrar = {
      url: REGISTRAR.url,
      exchange_id: REGISTRAR.exchangeId,
    };
    document.connection.turn = [{ url: "turns:relay.example.org:443" }];
    artifact.exchangeDocument = stringifyYaml(document);
    expect(() =>
      importManagedExchangeArtifact(JSON.stringify(artifact)),
    ).toThrow(ManagedConfigurationRefusedError);
  });
});

describe("the rotation history", () => {
  const history = [
    { verifier: `${"a".repeat(42)}A`, expires: "2026-04-06T14:00:00.000Z" },
    { verifier: `${"b".repeat(42)}E` },
  ];

  test("rides the key block, which still reads as a key file", () => {
    const record = runnableRecord(newExchange({ rotationHistory: history }));
    const artifact = encodeManagedExchangeArtifact(record);
    expect(artifact.key.rotationHistory).toEqual(history);
    expect(KeyFileSchema.parse(artifact.key).rotationHistory).toEqual(history);
    expect(artifact.local).not.toHaveProperty("rotationHistory");
  });

  test("round-trips through the bytes, newest first", () => {
    const record = runnableRecord(newExchange({ rotationHistory: history }));
    const { record: restored } = importManagedExchangeArtifact(
      serializeManagedExchangeArtifact(encodeManagedExchangeArtifact(record)),
    );
    expect(restored.rotationHistory).toEqual(history);
    expect(
      buildManagedExchangeRecord(
        managedInstallFields(runnableManagedExchangeOrRefuse(restored)),
      ).rotationHistory,
    ).toEqual(history);
  });

  test("a record with none writes none and restores none", () => {
    const artifact = encodeManagedExchangeArtifact(
      runnableRecord(newExchange()),
    );
    expect(artifact.key).not.toHaveProperty("rotationHistory");
    expect(reconstructRecordFromArtifact(artifact)).not.toHaveProperty(
      "rotationHistory",
    );
  });

  test("a record holding a previous secret exports the history and not the previous secret, in the backup and the command-line key file", () => {
    const previousSharedSecret = generateSharedSecret();
    const record = runnableManagedExchangeOrRefuse(
      parseManagedExchangeRecord({
        ...buildManagedExchangeRecord(
          newExchange({ side: "acceptor", rotationHistory: history }),
        ),
        previousSharedSecret,
        previousExpires: "2026-04-06T14:00:00.000Z",
      }),
    );
    const bytes = serializeManagedExchangeArtifact(
      encodeManagedExchangeArtifact(record),
    );
    expect(bytes).not.toContain(previousSharedSecret);
    expect(bytes).not.toContain("previousExpires");
    const keyFields = keyFileFieldsFromRecord(record);
    expect(keyFields).not.toHaveProperty("previousSharedSecret");
    expect(keyFields).not.toHaveProperty("previousExpires");
    expect(keyFields.rotationHistory).toEqual(history);
    const { record: restored } = importManagedExchangeArtifact(bytes);
    expect(restored).not.toHaveProperty("previousSharedSecret");
    expect(restored.rotationHistory).toEqual(history);
  });

  test.each([
    ["previousSharedSecret", generateSharedSecret()],
    ["previousExpires", "2026-04-06T14:00:00.000Z"],
  ])(
    "a key block holding %s is refused as an unknown field",
    (field, value) => {
      const artifact = JSON.parse(
        serializeManagedExchangeArtifact(
          encodeManagedExchangeArtifact(runnableRecord(newExchange())),
        ),
      );
      artifact.key[field] = value;
      expect(() =>
        parseManagedExchangeArtifact(JSON.stringify(artifact)),
      ).toThrow(
        expect.objectContaining({
          issues: [
            expect.objectContaining({
              code: "custom",
              path: ["key"],
              message: expect.stringContaining(`"${field}"`),
            }),
          ],
        }),
      );
    },
  );

  test("a key block holding a malformed history entry is refused", () => {
    const artifact = JSON.parse(
      serializeManagedExchangeArtifact(
        encodeManagedExchangeArtifact(runnableRecord(newExchange())),
      ),
    );
    artifact.key.rotationHistory = [{ verifier: "not-a-verifier" }];
    expect(() =>
      parseManagedExchangeArtifact(JSON.stringify(artifact)),
    ).toThrow();
  });
});

describe("the signing identity", () => {
  const OWN = `${"S".repeat(42)}A`;
  const PARTNER = `${"P".repeat(42)}A`;

  function signingRecord(): RunnableManagedExchangeRecord {
    return runnableRecord(
      newExchange({
        exchangeFile: composeManagedExchangeFile({
          connection: webrtcLocator,
          linkageTerms,
          signing: { mode: "certificate", partnerFingerprint: PARTNER },
        }),
        signingIdentity: { kind: "browser", fingerprint: OWN },
      }),
    );
  }

  test("a backup names the identity by fingerprint, holds the pin in its document, and restores both", () => {
    const artifact = encodeManagedExchangeArtifact(signingRecord());
    expect(artifact.artifactVersion).toBe("alcove-managed-exchange-backup/v8");
    expect(artifact.local.signingIdentity).toBe(OWN);
    expect(artifact.exchangeDocument).toContain(PARTNER);

    const restored = importManagedExchangeArtifact(
      serializeManagedExchangeArtifact(artifact),
    ).record;

    expect(restored.signingIdentity).toEqual({
      kind: "browser",
      fingerprint: OWN,
    });
    expect(restored.exchangeFile.signing).toEqual({
      mode: "certificate",
      partnerFingerprint: PARTNER,
    });
  });

  test.each([
    [
      "as v0.9.0-beta.2 wrote it",
      { fingerprint: `${"R".repeat(42)}A`, replaced_on: "2026-12-14" },
    ],
    ["malformed", "short"],
  ])(
    "a v0.9.0-beta.2 backup restores without the replaced fingerprint in it, %s",
    (_what, predecessor) => {
      const signing = {
        mode: "certificate",
        partnerFingerprint: PARTNER,
      } as const;
      const artifact = encodeManagedExchangeArtifact(
        runnableRecord(
          newExchange({
            exchangeFile: composeManagedExchangeFile({
              connection: webrtcLocator,
              linkageTerms,
              signing,
            }),
            signingIdentity: { kind: "browser", fingerprint: OWN },
          }),
        ),
      );
      const document = parseYaml(artifact.exchangeDocument) as {
        signing: Record<string, unknown>;
      };
      document.signing["partner_predecessor"] = predecessor;

      const restored = importManagedExchangeArtifact(
        serializeManagedExchangeArtifact({
          ...artifact,
          exchangeDocument: stringifyYaml({ ...document, format_version: 3 }),
        }),
      ).record;

      expect(restored.exchangeFile.signing).toEqual(signing);
      expect(
        encodeManagedExchangeArtifact(runnableManagedExchangeOrRefuse(restored))
          .exchangeDocument,
      ).not.toContain("partner_predecessor");
    },
  );

  test("a backup of an exchange that signs nothing holds no identity", () => {
    const artifact = encodeManagedExchangeArtifact(
      runnableRecord(newExchange()),
    );
    expect(artifact.local).not.toHaveProperty("signingIdentity");
  });

  test("a v3 backup restores, signing nothing", () => {
    const artifact = JSON.parse(
      serializeManagedExchangeArtifact(
        encodeManagedExchangeArtifact(
          runnableRecord(newExchange({ schedule })),
        ),
      ),
    ) as Record<string, unknown>;
    artifact.artifactVersion = "alcove-managed-exchange-backup/v3";

    const restored = importManagedExchangeArtifact(
      JSON.stringify(artifact),
    ).record;

    expect(restored.signingIdentity).toEqual({ kind: "none" });
    expect(restored.schedule).toEqual(schedule);
  });

  test.each([
    "alcove-managed-exchange-backup/v4",
    "alcove-managed-exchange-backup/v5",
    "alcove-managed-exchange-backup/v6",
    "alcove-managed-exchange-backup/v7",
  ])("a %s backup reads as v8 with every field kept", (artifactVersion) => {
    const written = JSON.parse(
      serializeManagedExchangeArtifact(
        encodeManagedExchangeArtifact({ ...signingRecord(), schedule }),
      ),
    ) as Record<string, unknown>;
    expect(written.artifactVersion).toBe(MANAGED_EXCHANGE_ARTIFACT_VERSION);
    const earlier = { ...written, artifactVersion };

    const read = parseManagedExchangeArtifact(JSON.stringify(earlier));

    expect(read.artifactVersion).toBe("alcove-managed-exchange-backup/v8");
    expect(read).toEqual(written);
    expect(read.local.signingIdentity).toBe(OWN);
    expect(read.local.schedule).toEqual(schedule);
  });

  test("a backup holds the run that stopped on a changed server key, and restores it", () => {
    const lastRun = {
      at: "2026-07-14T09:00:00.000Z",
      outcome: "failed",
      failureKind: "sftp-server-key-changed",
      changedServerKey: {
        saved: [`SHA256:${"a".repeat(42)}A`],
        presented: `SHA256:${"b".repeat(42)}E`,
        acceptedBefore: true,
      },
    } as const;
    const restored = importManagedExchangeArtifact(
      serializeManagedExchangeArtifact(
        encodeManagedExchangeArtifact(runnableRecord(newExchange({ lastRun }))),
      ),
    ).record;
    expect(restored.lastRun).toEqual(lastRun);
  });

  test("a backup holds the columns allowed to be blank and the run that stopped on one, and restores both", () => {
    const lastRun = {
      at: "2026-07-14T09:00:00.000Z",
      outcome: "failed",
      failureKind: "matching-column-blank",
      blankColumns: [
        { name: "ssn", type: "ssn", lastFourOnly: true },
        { name: "phone, home", type: "phone_number" },
      ],
    } as const;
    const artifact = encodeManagedExchangeArtifact(
      runnableRecord(
        newExchange({
          exchangeFile: composeManagedExchangeFile({
            connection: webrtcLocator,
            linkageTerms,
            allowedBlankColumns: ["ssn", "phone, home"],
          }),
          lastRun,
        }),
      ),
    );

    const restored = importManagedExchangeArtifact(
      serializeManagedExchangeArtifact(artifact),
    ).record;

    expect(restored.exchangeFile.allowedBlankColumns).toEqual([
      "ssn",
      "phone, home",
    ]);
    expect(restored.lastRun).toEqual(lastRun);
  });

  test("a backup naming the session-derived mode restores with signing off, all else kept", () => {
    const source = runnableRecord(
      newExchange({
        schedule,
        exchangeFile: composeManagedExchangeFile({
          connection: webrtcLocator,
          linkageTerms,
          signing: { mode: "none", partnerFingerprint: PARTNER },
        }),
      }),
    );
    const artifact = encodeManagedExchangeArtifact(source);
    const exchangeDocument = artifact.exchangeDocument.replace(
      "mode: none",
      "mode: session-derived",
    );
    expect(exchangeDocument).not.toBe(artifact.exchangeDocument);

    const { record } = importManagedExchangeArtifact(
      JSON.stringify({ ...artifact, exchangeDocument }),
    );

    const unedited = importManagedExchangeArtifact(JSON.stringify(artifact));
    expect(record).toEqual({ ...unedited.record, id: record.id });
    expect(record.exchangeFile.signing).toEqual({
      mode: "none",
      partnerFingerprint: PARTNER,
    });
    expect(() => readManagedCommandLineConfiguration(exchangeDocument)).toThrow(
      "Set signing.mode to none or certificate.",
    );
  });

  test("an identity that is not a fingerprint is refused", () => {
    const artifact = JSON.parse(
      serializeManagedExchangeArtifact(
        encodeManagedExchangeArtifact(signingRecord()),
      ),
    ) as { local: Record<string, unknown> };
    artifact.local.signingIdentity = "not a fingerprint";
    expect(() =>
      parseManagedExchangeArtifact(JSON.stringify(artifact)),
    ).toThrow(ZodError);
  });
});

describe("the accounting of disclosures in a backup", () => {
  async function accountingOfTwoRuns() {
    const built = [
      await builtDisclosure({ createdAt: "2026-07-01T09:00:00.000Z" }),
      await builtDisclosure({
        createdAt: "2026-08-01T09:00:00.000Z",
        outcome: "receipt-swap-terminated",
      }),
    ];
    return {
      built,
      accounting: {
        version: DISCLOSURE_ACCOUNTING_VERSION,
        entries: built.map(({ record }) => storedEntry(record)),
      },
    };
  }

  const backupBytes = (accounting?: unknown) =>
    serializeManagedExchangeArtifact(
      encodeManagedExchangeArtifact(
        runnableRecord(newExchange({ schedule })),
        accounting,
      ),
    );

  test("holds each run's record as stored, and none of its verification keys", async () => {
    const { built, accounting } = await accountingOfTwoRuns();

    const bytes = backupBytes(accounting);

    expect(importManagedExchangeArtifact(bytes).accounting).toEqual({
      kind: "accounting",
      accounting,
    });
    for (const { keys } of built)
      for (const salt of Object.values(keys.salts))
        expect(bytes).not.toContain(salt);
  });

  test("an exchange with none writes no accounting, and a backup from before it held one still imports", () => {
    const written = JSON.parse(backupBytes()) as Record<string, unknown>;
    expect(written).not.toHaveProperty("disclosureAccounting");

    const served = {
      ...written,
      artifactVersion: "alcove-managed-exchange-backup/v6",
    };
    const imported = importManagedExchangeArtifact(JSON.stringify(served));

    expect(imported.accounting).toEqual({ kind: "none" });
    expect(imported.record.schedule).toEqual(schedule);
  });

  test("a page at the version production serves names the file as a newer version's", async () => {
    const { accounting } = await accountingOfTwoRuns();
    const served = {
      ...MANAGED_EXCHANGE_ARTIFACT_MIGRATIONS,
      current: "alcove-managed-exchange-backup/v6",
      steps: MANAGED_EXCHANGE_ARTIFACT_MIGRATIONS.steps.filter(
        ({ from }) => from !== "alcove-managed-exchange-backup/v6",
      ),
    };

    expect(
      declaresLaterFormatVersion(JSON.parse(backupBytes(accounting)), served),
    ).toBe(true);
  });

  test.each([
    ["an entry that is no exchange record", { entries: [{ not: "a record" }] }],
    ["a member the format does not name", { planted: "text" }],
    ["a later version", { version: "alcove-disclosure-accounting/v99" }],
    ["entries that are no list", { entries: "text" }],
  ])(
    "one with %s leaves the exchange restorable and is reported",
    async (_what, damage) => {
      const { accounting } = await accountingOfTwoRuns();

      const imported = importManagedExchangeArtifact(
        backupBytes({ ...accounting, ...damage }),
      );

      expect(imported.accounting).toEqual({ kind: "unreadable" });
      expect(imported.record.schedule).toEqual(schedule);
    },
  );
});
