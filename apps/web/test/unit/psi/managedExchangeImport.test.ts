import { describe, expect, test, vi } from "vitest";

import {
  assembleExchangeSpec,
  connectionFromLocator,
} from "@alcove/exchange-file/exchangeFile";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

import { stringify as stringifyYaml } from "yaml";

import {
  ManagedImportAlreadyHeldError,
  ManagedImportLiveCopyError,
  importManagedExchange,
  importManagedExchangeFile,
  managedImportFileKind,
  managedInstallFields,
} from "@psi/managed/managedExchangeImport";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  encodeManagedExchangeArtifact,
  serializeManagedExchangeArtifact,
} from "@psi/managed/managedExchangeArtifact";
import { DISCLOSURE_ACCOUNTING_VERSION } from "@psi/disclosureAccounting";
import { MAX_CONFIGURATION_IMPORT_BYTES } from "@psi/managed/managedCommandLineDocument";
import { composeManagedCronExport } from "@psi/managed/managedCronExport";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import { disclosureRecord, storedEntry } from "../../utils/disclosureFixtures";

import type {
  ManagedBackupReconcileOutcome,
  ManagedReplaceOutcome,
} from "@psi/managed/managedExchangeStore";
import type {
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import type { ManagedImportDeps } from "@psi/managed/managedExchangeImport";
import type { ManagedStoredCopy } from "@psi/managed/managedPairRecognition";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";

/** A record built from `fields` and narrowed to the runnable shape: every fixture
 * here is built with a shared secret, and the export paths take the record type
 * that holds one. */
function runnableRecord(
  fields: NewManagedExchange,
): RunnableManagedExchangeRecord {
  return runnableManagedExchangeOrRefuse(buildManagedExchangeRecord(fields));
}

// The backup import, tested in Node with injected dependencies: a valid
// artifact installs and is marked imported-and-backed-up; a stored record
// holding its secret refuses the import; a malformed or tampered file
// is rejected before any install, so the store is left untouched. Each import
// also reports which of the source's device-local grants the imported record
// does not hold. The store-backed install (real IndexedDB) is the browser suite's.

const linkageTerms = getDefaultLinkageTerms("County Health Dept");

function goodBytes(accounting?: unknown): string {
  const record = runnableRecord({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms,
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
  });
  return serializeManagedExchangeArtifact(
    encodeManagedExchangeArtifact(record, accounting),
  );
}

/** A record holding the device-local working-folder grant, or none. */
function recordHolding(grants: {
  workingFolder?: boolean;
}): RunnableManagedExchangeRecord {
  return runnableRecord({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms,
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    ...(grants.workingFolder === true
      ? {
          workingDirectoryHandle: {
            name: "work",
          } as FileSystemDirectoryHandle,
        }
      : {}),
  });
}

/** A backup of a record that held the device-local working folder. */
function grantedBytes(): string {
  return serializeManagedExchangeArtifact(
    encodeManagedExchangeArtifact(recordHolding({ workingFolder: true })),
  );
}

/** A backup of a record that WAS scheduled and did hold a working folder: the
 * artifact holds the schedule, and the handle is a device-local platform
 * object no artifact can hold. */
function scheduledBytes(): string {
  const record = runnableRecord({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms,
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    workingDirectoryHandle: {} as FileSystemDirectoryHandle,
    schedule: {
      anchor: "2026-01-06T14:00:00.000Z",
      intervalDays: 7,
      windowSeconds: 10_800,
      nextWindow: "2026-01-06T14:00:00.000Z",
      consecutiveMisses: 0,
    },
  });
  return serializeManagedExchangeArtifact(
    encodeManagedExchangeArtifact(record),
  );
}

function recordingDeps(
  reconciled: ManagedBackupReconcileOutcome = { kind: "no-match" },
  replaced: ManagedReplaceOutcome = { kind: "changed" },
): ManagedImportDeps & {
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

describe("importManagedExchange", () => {
  test("installs the reconstructed record and marks it imported and backed-up", async () => {
    const deps = recordingDeps();
    const { record: installed } = await importManagedExchange(
      goodBytes(),
      deps,
    );
    expect(deps.reconcile).toHaveBeenCalledOnce();
    expect(deps.installed).toHaveLength(1);
    expect(deps.markImported).toHaveBeenCalledWith(
      installed.id,
      "2026-07-14T12:00:00.000Z",
    );
  });

  test("a marker-write failure after a fresh install still reports success", async () => {
    const deps = recordingDeps();
    deps.markImported.mockRejectedValueOnce(new Error("marker write failed"));
    const { record: installed } = await importManagedExchange(
      goodBytes(),
      deps,
    );
    // The record is durable; a best-effort marker failure must not fail the import
    // (a retry would duplicate it).
    expect(deps.installed).toHaveLength(1);
    expect(installed).toBe(deps.installed[0]);
  });

  test("the installed record has no working-folder handle", async () => {
    const deps = recordingDeps();
    const { record: installed } = await importManagedExchange(
      grantedBytes(),
      deps,
    );
    expect(installed).not.toHaveProperty("workingDirectoryHandle");
  });

  test("has a backed-up schedule but still no handle, so no import can run unattended", async () => {
    // The converse of the deposit path (test/unit/exchange/manageOfferModel.test.ts,
    // which writes no schedule): an import can have a schedule and
    // reconstructs no handle, so neither path on its own assembles the pair the
    // unattended runner fires on. The source record here HELD a handle, so what
    // is asserted is that the round trip drops it rather than that there was
    // nothing to drop.
    const deps = recordingDeps();
    const { record: installed } = await importManagedExchange(
      scheduledBytes(),
      deps,
    );
    expect(installed.schedule).toMatchObject({
      nextWindow: "2026-01-06T14:00:00.000Z",
      intervalDays: 7,
    });
    expect(installed).not.toHaveProperty("workingDirectoryHandle");
  });

  test("a fresh install reports the grants the source held and it does not", async () => {
    const deps = recordingDeps();
    const { missingGrants } = await importManagedExchange(grantedBytes(), deps);
    // The handle does not serialize, so a fresh install holds none: the operator
    // is told at the import rather than by a scheduled run a window later.
    expect(missingGrants).toEqual(["working-folder"]);
  });

  test("an import of a source that held neither grant reports none", async () => {
    const deps = recordingDeps();
    const { missingGrants } = await importManagedExchange(goodBytes(), deps);
    expect(missingGrants).toEqual([]);
  });

  test("a malformed file installs nothing (store left untouched)", async () => {
    const deps = recordingDeps();
    await expect(importManagedExchange("not json {{{", deps)).rejects.toThrow();
    expect(deps.installed).toHaveLength(0);
    expect(deps.markImported).not.toHaveBeenCalled();
  });

  test("a tampered secret installs nothing", async () => {
    const deps = recordingDeps();
    const artifact = JSON.parse(goodBytes());
    artifact.key.sharedSecret = "not-a-secret";
    await expect(
      importManagedExchange(JSON.stringify(artifact), deps),
    ).rejects.toThrow();
    expect(deps.installed).toHaveLength(0);
  });
});

describe("a fresh install keeps what the backup holds", () => {
  test("a raised standing condition survives the install, and an earlier build's hold turns the schedule off", async () => {
    // A backup restored on a new browser profile installs fresh, and the install
    // must not be the act that clears the condition.
    const standingCondition = {
      since: "2026-07-01T14:00:00.000Z",
      kind: "auth",
    } as const;
    const source = runnableRecord({
      label: "Riverbend quarterly",
      exchangeFile: composeManagedExchangeFile({
        connection: { channel: "webrtc", host: "signaling.example.org" },
        linkageTerms,
      }),
      side: "inviter",
      sharedSecret: generateSharedSecret(),
      schedule: {
        anchor: "2026-01-06T14:00:00.000Z",
        intervalDays: 7,
        windowSeconds: 10_800,
        nextWindow: "2026-01-06T14:00:00.000Z",
        consecutiveMisses: 0,
      },
      standingCondition,
    });
    const artifact = JSON.parse(
      serializeManagedExchangeArtifact(encodeManagedExchangeArtifact(source)),
    );
    expect(artifact.local.schedule).toBeDefined();
    artifact.local.standingCondition.response = {
      kind: "compromise",
      at: "2026-07-01T15:00:00.000Z",
    };
    const bytes = JSON.stringify(artifact);
    const stored: Array<ManagedExchangeRecord> = [];
    const deps: ManagedImportDeps = {
      ...recordingDeps(),
      install: (record) => {
        const created = buildManagedExchangeRecord(
          managedInstallFields(record),
        );
        stored.push(created);
        return Promise.resolve(created);
      },
    };

    const { record } = await importManagedExchange(bytes, deps);

    expect(stored).toEqual([record]);
    expect(record.id).not.toBe(source.id);
    expect(record.standingCondition).toEqual(standingCondition);
    expect(record.schedule).toBeUndefined();
  });

  test("a backup holding no condition installs with none", () => {
    const record = runnableRecord({
      label: "Riverbend quarterly",
      exchangeFile: composeManagedExchangeFile({
        connection: { channel: "webrtc", host: "signaling.example.org" },
        linkageTerms,
      }),
      side: "inviter",
      sharedSecret: generateSharedSecret(),
    });

    expect(managedInstallFields(record)).not.toHaveProperty(
      "standingCondition",
    );
    expect(
      buildManagedExchangeRecord(managedInstallFields(record))
        .standingCondition,
    ).toEqual(record.standingCondition);
  });
});

describe("importManagedExchangeFile routes by what the file is", () => {
  /** The `alcove.yaml` the app's own command-line export writes, which is the
   * file an operator brings back. */
  function configurationBytes(): string {
    return composeManagedCronExport(
      runnableRecord({
        label: "Riverbend quarterly",
        exchangeFile: composeManagedExchangeFile({
          connection: { channel: "webrtc", host: "signaling.example.org" },
          linkageTerms,
        }),
        side: "acceptor",
        sharedSecret: generateSharedSecret(),
      }),
    ).config.text;
  }

  test("a backup artifact takes the backup leg", async () => {
    const deps = recordingDeps();

    await importManagedExchangeFile(goodBytes(), deps);

    expect(deps.reconcile).toHaveBeenCalledOnce();
    expect(deps.installed).toHaveLength(1);
  });

  test("a command-line configuration installs a record holding no secret", async () => {
    const deps = recordingDeps();

    const { record, missingGrants } = await importManagedExchangeFile(
      configurationBytes(),
      deps,
    );

    expect(record.sharedSecret).toBeUndefined();
    expect(record.side).toBe("acceptor");
    expect(missingGrants).toEqual([]);
    expect(deps.installed).toHaveLength(1);
  });

  test("a configuration whose relay entry joins a url that is not valid is refused, naming it, and installs nothing", async () => {
    const deps = recordingDeps();
    const source = configurationBytes().replace(
      /^connection:\n/m,
      "connection:\n  invitation_relay:\n    stun:\n" +
        "      - stun:a.example.org:3478,https://b.example\n",
    );

    await expect(importManagedExchangeFile(source, deps)).rejects.toMatchObject(
      {
        name: "ManagedConfigurationRefusedError",
        message: expect.stringContaining(
          "In connection.invitation_relay.stun[0], the 2nd stun url in the " +
            "1st entry must begin with stun: or stuns:",
        ),
      },
    );
    expect(deps.installed).toEqual([]);
  });

  test("a configuration reconciles against nothing and marks nothing", async () => {
    // It brings no secret to match a stored record on, and no file it could be
    // restored from: neither the reconciliation nor the import marker has anything to
    // act on.
    const deps = recordingDeps();

    await importManagedExchangeFile(configurationBytes(), deps);

    expect(deps.reconcile).not.toHaveBeenCalled();
    expect(deps.markImported).not.toHaveBeenCalled();
  });

  test("a configuration this app cannot hold installs nothing", async () => {
    const deps = recordingDeps();

    await expect(
      importManagedExchangeFile("channel: nonsense\n", deps),
    ).rejects.toThrow();
    expect(deps.installed).toHaveLength(0);
  });
});

describe("a backup reconciles against the exchange it holds", () => {
  test("a live copy holding its secret refuses, installing nothing", async () => {
    const deps = recordingDeps({ kind: "held", label: "Riverbend quarterly" });

    await expect(
      importManagedExchange(goodBytes(), deps),
    ).rejects.toBeInstanceOf(ManagedImportAlreadyHeldError);
    await expect(
      importManagedExchange(goodBytes(), deps),
    ).rejects.toMatchObject({ label: "Riverbend quarterly" });
    expect(deps.installed).toHaveLength(0);
    expect(deps.markImported).not.toHaveBeenCalled();
  });

  test("live copies by terms and side are named together, installing nothing", async () => {
    const deps = recordingDeps({
      kind: "live-copy",
      copies: [
        { id: "listed-id", label: "Riverbend quarterly", state: "runs-here" },
        { id: "second-id", label: "", state: "runs-here" },
      ],
    });

    await expect(
      importManagedExchangeFile(goodBytes(), deps),
    ).rejects.toBeInstanceOf(ManagedImportLiveCopyError);
    await expect(
      importManagedExchangeFile(goodBytes(), deps),
    ).rejects.toMatchObject({
      copies: [
        { id: "listed-id", label: "Riverbend quarterly", state: "runs-here" },
        { id: "second-id", label: "", state: "runs-here" },
      ],
    });
    expect(deps.installed).toHaveLength(0);
    expect(deps.markImported).not.toHaveBeenCalled();
  });

  test("the live copies carry the order the histories state against the backup", async () => {
    const copies: Array<ManagedStoredCopy> = [
      { id: "listed-id", label: "Riverbend quarterly", state: "runs-here" },
    ];
    const describeCopies = vi.fn((listed: ReadonlyArray<ManagedStoredCopy>) =>
      Promise.resolve(
        listed.map((copy) => ({ ...copy, order: "import-newer" as const })),
      ),
    );
    const deps = {
      ...recordingDeps({ kind: "live-copy", copies }),
      describeCopies,
    };
    const bytes = goodBytes();

    await expect(importManagedExchangeFile(bytes, deps)).rejects.toMatchObject({
      copies: [{ ...copies[0], order: "import-newer" }],
    });
    expect(describeCopies).toHaveBeenCalledWith(
      copies,
      expect.objectContaining({
        sharedSecret: JSON.parse(bytes).key.sharedSecret,
      }),
    );
    expect(deps.installed).toHaveLength(0);
  });

  test("a confirmed import passes the named records on as the ones to go beside", async () => {
    const deps = recordingDeps();

    await importManagedExchangeFile(goodBytes(), deps, {
      besideIds: ["listed-id", "second-id"],
    });

    expect(deps.reconcile).toHaveBeenCalledWith(expect.anything(), {
      besideIds: ["listed-id", "second-id"],
    });
    expect(deps.installed).toHaveLength(1);
  });

  test("a held record whose saved state does not parse is named as such", async () => {
    const deps = recordingDeps({
      kind: "held",
      label: "Riverbend quarterly",
      stateUnreadable: true,
    });

    await expect(
      importManagedExchange(goodBytes(), deps),
    ).rejects.toMatchObject({
      name: "ManagedImportAlreadyHeldError",
      stateUnreadable: true,
    });
    expect(deps.installed).toHaveLength(0);
  });

  test("a chosen record is replaced in place, installing nothing beside it", async () => {
    const stored = runnableRecord({
      label: "Riverbend quarterly",
      exchangeFile: composeManagedExchangeFile({
        connection: { channel: "webrtc", host: "signaling.example.org" },
        linkageTerms,
      }),
      side: "inviter",
      sharedSecret: generateSharedSecret(),
    });
    const deps = recordingDeps(
      { kind: "replace", id: stored.id, sharedSecret: stored.sharedSecret },
      { kind: "replaced", record: stored },
    );

    const { record } = await importManagedExchangeFile(goodBytes(), deps, {
      into: { id: stored.id },
    });

    expect(deps.reconcile).toHaveBeenCalledWith(expect.anything(), {
      into: { id: stored.id },
    });
    expect(deps.replace).toHaveBeenCalledWith(
      expect.objectContaining({
        id: stored.id,
        sharedSecret: stored.sharedSecret,
      }),
      "2026-07-14T12:00:00.000Z",
      expect.anything(),
      "backup",
      undefined,
    );
    expect(record).toBe(stored);
    expect(deps.installed).toHaveLength(0);
    expect(deps.markImported).not.toHaveBeenCalled();
  });

  test("a replace a run or a change refuses installs nothing and says which", async () => {
    for (const reason of ["run-in-flight", "changed"] as const) {
      const deps = recordingDeps(
        { kind: "replace", id: "listed-id", sharedSecret: "listed-secret" },
        { kind: reason },
      );
      await expect(
        importManagedExchange(goodBytes(), deps, { into: { id: "listed-id" } }),
      ).rejects.toMatchObject({ name: "ManagedImportChosenCopyError", reason });
      expect(deps.installed).toHaveLength(0);
    }
    const gone = recordingDeps({ kind: "chosen-copy-changed" });
    await expect(
      importManagedExchange(goodBytes(), gone, { into: { id: "listed-id" } }),
    ).rejects.toMatchObject({
      name: "ManagedImportChosenCopyError",
      reason: "changed",
    });
    expect(gone.replace).not.toHaveBeenCalled();
    expect(gone.installed).toHaveLength(0);
  });

  test("a configuration on a channel this app does not run installs, reconciling nothing", async () => {
    const deps = recordingDeps();

    const { record } = await importManagedExchangeFile(
      stringifyYaml(
        snakeizeKeys(
          assembleExchangeSpec({
            connection: connectionFromLocator({
              channel: "filedrop",
              inboundPath: "/srv/exchange/inbound",
              outboundPath: "/srv/exchange/outbound",
              options: {
                retainFiles: true,
                timestampInFilename: true,
                locklessRendezvous: true,
              },
            }),
            linkageTerms,
          }),
        ),
      ),
      deps,
    );

    expect(record.exchangeFile.connection.channel).toBe("filedrop");
    expect(record.sharedSecret).toBeUndefined();
    expect(deps.reconcile).not.toHaveBeenCalled();
  });
});

describe("the backup's accounting of disclosures", () => {
  const accountingOf = async () => ({
    version: DISCLOSURE_ACCOUNTING_VERSION,
    entries: [storedEntry(await disclosureRecord())],
  });

  test("is handed to the install and to the replace, and nothing is reported", async () => {
    const accounting = await accountingOf();
    const install = vi.fn((record: ManagedExchangeRecord) =>
      Promise.resolve(record),
    );
    const fresh = await importManagedExchange(goodBytes(accounting), {
      ...recordingDeps(),
      install,
    });
    expect(install).toHaveBeenCalledWith(
      expect.anything(),
      "backup",
      accounting,
    );
    expect(fresh).not.toHaveProperty("accountingNotRestored");

    const replacing = recordingDeps(
      { kind: "replace", id: "listed-id", sharedSecret: "listed-secret" },
      {
        kind: "replaced",
        record: runnableManagedExchangeOrRefuse(fresh.record),
      },
    );
    const replaced = await importManagedExchange(
      goodBytes(accounting),
      replacing,
      { into: { id: "listed-id" } },
    );
    expect(replacing.replace.mock.calls[0].at(-1)).toEqual(accounting);
    expect(replaced).not.toHaveProperty("accountingNotRestored");
  });

  test("one that cannot be read, or that the file left out, installs the exchange and says so", async () => {
    for (const [accounting, cause] of [
      [{ version: DISCLOSURE_ACCOUNTING_VERSION, entries: [{}] }, "unreadable"],
      [null, "left-out"],
    ] as const) {
      const deps = recordingDeps();
      const { accountingNotRestored } = await importManagedExchange(
        goodBytes(accounting),
        deps,
      );
      expect(accountingNotRestored).toBe(cause);
      expect(deps.installed).toHaveLength(1);
    }
  });

  test("a saved copy whose own accounting cannot be read is replaced and says so", async () => {
    const stored = recordHolding({});
    const deps = recordingDeps(
      { kind: "replace", id: stored.id, sharedSecret: stored.sharedSecret },
      { kind: "replaced", record: stored, accountingNotMerged: true },
    );

    const imported = await importManagedExchange(
      goodBytes(await accountingOf()),
      deps,
      { into: { id: stored.id } },
    );

    expect(imported.record).toBe(stored);
    expect(imported.accountingNotRestored).toBe("stored-unreadable");
  });

  test("a backup over the configuration's bound is still told apart, and no other file that size is parsed as YAML", () => {
    const padding = "x".repeat(MAX_CONFIGURATION_IMPORT_BYTES);

    expect(managedImportFileKind(goodBytes({ padding }))).toBe("backup");
    // The backup leg's refusal is the one that says to check the chosen file.
    expect(managedImportFileKind(`connection: ${padding}`)).toBe("backup");
    expect(managedImportFileKind("connection: here")).toBe(
      "command-line-configuration",
    );
  });
});
