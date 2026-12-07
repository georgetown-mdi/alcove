import { describe, expect, test, vi } from "vitest";

import {
  generateSharedSecret,
  getDefaultLinkageTerms,
  serializeExchangeDocument,
} from "@alcove/core";

import {
  SFTP_EXPORT_REFUSAL,
  composeManagedCronExport,
} from "@psi/managed/managedCronExport";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
  runnableManagedExchangeOrRefuse,
} from "@psi/managed/managedExchangeRecord";
import { backUpManagedExchangeToFolder } from "@psi/managed/managedExchangeExport";
import { betweenVisitNotice } from "@psi/managed/betweenVisitNotice";
import { canReinviteFromRecord } from "@psi/managed/managedReinvite";
import { encodeManagedExchangeArtifact } from "@psi/managed/managedExchangeArtifact";
import { managedBackupApplies } from "@psi/managed/managedBackupState";
import { readManagedCommandLinePairImport } from "@psi/managed/managedCommandLineImport";

import { buildManagedDeposit } from "../../../src/exchange/manageOfferModel";
import { managedReinviteRecoveryCopy } from "../../../src/recurring/managedRunLaunchModel";
import { savedExchangeRow } from "../../../src/recurring/savedExchangesModel";

import type { ManagedFolderBackupDeps } from "@psi/managed/managedExchangeExport";

/**
 * What an exchange that runs over SFTP from this browser withholds, each
 * with what the operator can do instead: the re-invite, the backup and its
 * reminders, the command-line export, and the import of a command-line pair
 * on sftp.
 */

const linkageTerms = getDefaultLinkageTerms("County Health Dept");

function sftpRecord() {
  return runnableManagedExchangeOrRefuse(
    buildManagedExchangeRecord({
      label: "Riverbend over SFTP",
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
      side: "inviter",
      sharedSecret: generateSharedSecret(),
      sftpRelayUrl: "wss://relay.example.org/sftp",
    }),
  );
}

describe("an exchange that runs over SFTP from this browser", () => {
  test("offers no re-invite, and its recovery is a one-off exchange saved again", () => {
    const record = sftpRecord();

    expect(canReinviteFromRecord(record)).toBe(false);
    expect(managedReinviteRecoveryCopy(record).lead).toBe(
      "Run a one-off exchange with your partner and save it again.",
    );
    expect(
      managedReinviteRecoveryCopy(record, "if-runs-keep-failing").lead,
    ).toMatch(/^If runs keep failing, run a one-off exchange/);
  });

  test("has no command-line export, saying why and what to do", () => {
    expect(() => composeManagedCronExport(sftpRecord())).toThrow(
      SFTP_EXPORT_REFUSAL,
    );
  });

  test("has no backup file, and is neither asked for one nor backed up into its folder", async () => {
    const record = sftpRecord();

    expect(managedBackupApplies(record)).toBe(false);
    expect(() => encodeManagedExchangeArtifact(record)).toThrow(
      /no backup file can restore it/,
    );
    expect(savedExchangeRow(record, undefined, Date.now()).backup).toEqual({
      kind: "not-applicable",
    });
    expect(
      betweenVisitNotice({
        record,
        local: undefined,
        caughtUpMisses: 0,
        disposition: "succeeded",
        now: Date.now(),
      }),
    ).toBeUndefined();
    const writeToFolder = vi.fn();
    const deps = {
      readRecord: () => Promise.resolve(record),
      writeToFolder,
    } as unknown as ManagedFolderBackupDeps;
    expect(await backUpManagedExchangeToFolder(record.id, deps)).toEqual({
      kind: "not-applicable",
    });
    expect(writeToFolder).not.toHaveBeenCalled();
  });
});

describe("a command-line pair on sftp", () => {
  test("is refused, naming the run saved from this browser as the way to run it here", () => {
    const configuration = serializeExchangeDocument(sftpRecord().exchangeFile);

    expect(() => readManagedCommandLinePairImport(configuration, "{}")).toThrow(
      "This configuration runs over SFTP. This app runs an SFTP exchange " +
        "only when it was saved from a run in this browser, so its key file " +
        "cannot be used here. Import the alcove.yaml on its own to edit its " +
        "settings here and run the exchange with Alcove on the command " +
        "line, or run a one-off SFTP exchange with your partner here and " +
        "save it.",
    );
  });
});

describe("the save of a completed SFTP run", () => {
  test("keeps the relay the run dialed and the key it checked, beside the connection with no credential", () => {
    const hostKeyFingerprint = `SHA256:${"k".repeat(43)}`;
    const server = {
      host: "sftp.example.org",
      path: "/exchange",
      username: "riverbend",
      hostKeyFingerprint,
    };
    const deposit = buildManagedDeposit(
      {
        documentParts: { side: "acceptor", linkageTerms },
        connection: {
          channel: "sftp",
          server: { ...server, password: "hunter2" },
          options: { peerTimeoutMs: 5_000 },
        },
        sftpRelayUrl: "wss://relay.example.org/sftp",
        allowedRelays: undefined,
        rotatedSecret: generateSharedSecret(),
        choices: { label: "Riverbend over SFTP" },
      },
      Date.now(),
    );

    expect(deposit.sftpRelayUrl).toBe("wss://relay.example.org/sftp");
    expect(deposit.exchangeFile.connection).toEqual({
      channel: "sftp",
      server,
    });
    expect(() => buildManagedExchangeRecord(deposit)).not.toThrow();
  });
});
