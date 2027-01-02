import { describe, expect, test } from "vitest";

import { parse as parseYaml } from "yaml";

import { assembleExchangeSpec } from "@alcove/exchange-file/exchangeFile";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { serializeExchangeDocument } from "@alcove/exchange-file/exchangeDocument";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

import {
  ManagedConfigurationRefusedError,
  ManagedImportSftpRelayNeededError,
  readManagedCommandLinePairImport,
} from "@psi/managed/managedCommandLineImport";
import {
  SFTP_PRIVATE_KEY_PLACEHOLDER,
  composeManagedCronExport,
} from "@psi/managed/managedCronExport";
import {
  encodeManagedExchangeArtifact,
  parseManagedExchangeArtifact,
} from "@psi/managed/managedExchangeArtifact";
import {
  managedSftpRunTarget,
  runnableManagedExchangeOrRefuse,
} from "@psi/managed/managedExchangeRecord";
import { buildManagedExchangeRecord } from "@psi/managed/managedRecordBuild";
import { canReinviteFromRecord } from "@psi/managed/managedReinvite";

import { buildManagedDeposit } from "../../../src/exchange/manageOfferModel";
import { managedReinviteRecoveryCopy } from "../../../src/recurring/managedRunLaunchModel";
import { savedExchangeRow } from "../../../src/recurring/savedExchangesModel";
import { sftpPlaceholderExportNote } from "../../../src/recurring/managedCronExportModel";

import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";

/**
 * The files an exchange that runs over SFTP from this browser moves through:
 * its backup, its command-line export, and the import of a command-line pair
 * on sftp, each keeping the relay; and the recovery its re-invite offers.
 */

const linkageTerms = getDefaultLinkageTerms("County Health Dept");
const RELAY = "wss://relay.example.org/sftp";
const server = {
  host: "sftp.example.org",
  path: "/exchange",
  username: "riverbend",
};

function sftpExchange(
  serverFields: Partial<SFTPConnectionConfig["server"]> = {},
  overrides: Partial<NewManagedExchange> = {},
): NewManagedExchange {
  return {
    label: "Riverbend over SFTP",
    exchangeFile: assembleExchangeSpec({
      connection: { channel: "sftp", server: { ...server, ...serverFields } },
      linkageTerms,
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    sftpRelayUrl: RELAY,
    ...overrides,
  };
}

function sftpRecord(...args: Parameters<typeof sftpExchange>) {
  return runnableManagedExchangeOrRefuse(
    buildManagedExchangeRecord(sftpExchange(...args)),
  );
}

/** The connection block of an exported alcove.yaml, as the file spells it. */
function exportedConnection(text: string): Record<string, unknown> {
  const document = parseYaml(text) as { connection: Record<string, unknown> };
  return document.connection;
}

describe("an exchange that runs over SFTP from this browser", () => {
  test("offers the inviter a re-invite, and asks the acceptor to be re-invited, never a one-off exchange", () => {
    const inviter = sftpRecord();
    const acceptor = sftpRecord({}, { side: "acceptor" });

    expect(canReinviteFromRecord(inviter)).toBe(true);
    expect(canReinviteFromRecord(acceptor)).toBe(false);
    expect(managedReinviteRecoveryCopy(inviter).lead).toBe(
      "Re-invite your partner.",
    );
    expect(managedReinviteRecoveryCopy(acceptor).lead).toBe(
      "Ask your partner to re-invite.",
    );
    for (const record of [inviter, acceptor])
      expect(JSON.stringify(managedReinviteRecoveryCopy(record))).not.toMatch(
        /one-off/,
      );
  });

  test("has a backup file that keeps its relay and holds no client key", () => {
    const record = sftpRecord();
    const artifact = encodeManagedExchangeArtifact(record);

    expect(artifact.local.sftpRelayUrl).toBe(RELAY);
    expect(parseManagedExchangeArtifact(JSON.stringify(artifact))).toEqual(
      artifact,
    );
    expect(JSON.stringify(artifact)).not.toMatch(/privateKey|ecdsa/i);
    expect(savedExchangeRow(record, undefined, Date.now()).backup.kind).toBe(
      "backup-needed",
    );
  });

  test("exports to the command line with its relay and the credential placeholder the command line refuses", () => {
    const record = sftpRecord();

    const exported = composeManagedCronExport(record);

    expect(exportedConnection(exported.config.text)).toMatchObject({
      channel: "sftp",
      sftp_relay: RELAY,
      server: { ...server, private_key: SFTP_PRIVATE_KEY_PLACEHOLDER },
    });
    expect(SFTP_PRIVATE_KEY_PLACEHOLDER).toMatch(/^REPLACE_WITH_/);
    expect(sftpPlaceholderExportNote(record)).toContain(
      SFTP_PRIVATE_KEY_PLACEHOLDER,
    );
  });
});

describe("a command-line pair on sftp", () => {
  /** The two files the command line holds for an SFTP exchange whose
   * credential is a file on its own machine. */
  function commandLinePair(withRelay: boolean): {
    configuration: string;
    key: string;
  } {
    const record = sftpRecord({ privateKey: "@~/.ssh/id_alcove" });
    const exported = composeManagedCronExport(record);
    const document = parseYaml(exported.config.text) as {
      connection: Record<string, unknown>;
    };
    if (!withRelay) delete document.connection.sftp_relay;
    return {
      configuration: withRelay
        ? exported.config.text
        : serializeExchangeDocument(
            buildManagedExchangeRecord(
              sftpExchange({ privateKey: "@~/.ssh/id_alcove" }),
            ).exchangeFile,
          ),
      key: exported.key.text,
    };
  }

  test("asks for the relay and side, naming the file's relay where it has one", () => {
    for (const withRelay of [true, false]) {
      const { configuration, key } = commandLinePair(withRelay);
      let asked: unknown;
      try {
        readManagedCommandLinePairImport(configuration, key);
      } catch (error) {
        asked = error;
      }
      expect(asked).toBeInstanceOf(ManagedImportSftpRelayNeededError);
      expect(
        (asked as ManagedImportSftpRelayNeededError).configurationRelay,
      ).toBe(withRelay ? RELAY : undefined);
    }
  });

  test.each([
    "wss://Relay.example.org/sftp",
    "wss://relay.example.org:443/sftp",
  ])("asks with the accepted form of the file's relay: %s", (written) => {
    const { configuration, key } = commandLinePair(true);
    expect(() =>
      readManagedCommandLinePairImport(
        configuration.replace(RELAY, written),
        key,
      ),
    ).toThrow(expect.objectContaining({ configurationRelay: RELAY }));
    expect(() =>
      readManagedCommandLinePairImport(
        configuration.replace(RELAY, `${written}?x`),
        key,
      ),
    ).toThrow(ManagedConfigurationRefusedError);
  });

  test.each(["inviter", "acceptor"] as const)(
    "runs as the %s over the relay given, keeping the credential reference, and exports both back",
    (side) => {
      const { configuration, key } = commandLinePair(true);

      const { record } = readManagedCommandLinePairImport(
        configuration,
        key,
        undefined,
        { relayUrl: "wss://own-relay.example.org/sftp", side },
      );

      expect(record.side).toBe(side);
      expect(record.sftpRelayUrl).toBe("wss://own-relay.example.org/sftp");
      expect(record.exchangeFile.connection).toEqual({
        channel: "sftp",
        server: { ...server, privateKey: "@~/.ssh/id_alcove" },
      });
      const exported = composeManagedCronExport(
        runnableManagedExchangeOrRefuse(record),
      );
      expect(exportedConnection(exported.config.text)).toMatchObject({
        sftp_relay: "wss://own-relay.example.org/sftp",
        server: { ...server, private_key: "@~/.ssh/id_alcove" },
      });
      expect(sftpPlaceholderExportNote(record)).toBeUndefined();
    },
  );

  const RETAIN = {
    retainFiles: true,
    locklessRendezvous: true,
    timestampInFilename: true,
  };

  /** Import the pair whose connection block is `connection`. */
  function importPairOver(
    connection: Pick<SFTPConnectionConfig, "server" | "options">,
  ) {
    const configuration = serializeExchangeDocument({
      ...buildManagedExchangeRecord(sftpExchange()).exchangeFile,
      connection: { channel: "sftp", ...connection },
    });
    return readManagedCommandLinePairImport(
      configuration,
      commandLinePair(true).key,
      undefined,
      { relayUrl: RELAY, side: "inviter" },
    ).record;
  }

  test.each([
    [
      "separate folders",
      {
        server: {
          host: server.host,
          username: server.username,
          inboundPath: "/in",
          outboundPath: "/out",
        },
        options: RETAIN,
      },
    ],
    ["kept exchange files", { server, options: RETAIN }],
    ["no lock file", { server, options: { locklessRendezvous: true } }],
    [
      "a name of its own",
      { server, options: { timestampInFilename: true, peerId: "site-a" } },
    ],
  ])("runs here with %s, and exports them back", (_name, connection) => {
    const record = runnableManagedExchangeOrRefuse(importPairOver(connection));
    expect(record.exchangeFile.connection).toEqual({
      channel: "sftp",
      ...connection,
    });
    expect(managedSftpRunTarget(record)?.connection).toMatchObject(connection);

    const exported = exportedConnection(
      composeManagedCronExport(record).config.text,
    );
    expect(exported).toMatchObject(
      snakeizeKeys(connection) as Record<string, unknown>,
    );
  });

  test("is refused where its server is not a plain address", () => {
    expect(() =>
      importPairOver({ server: { ...server, host: "sftp://x.org" } }),
    ).toThrow(ManagedConfigurationRefusedError);
  });
});

describe("the save of a completed SFTP run", () => {
  test("keeps the relay the run dialed and the key it checked, beside the connection with no credential", () => {
    const hostKeyFingerprint = `SHA256:${"k".repeat(43)}`;
    const savedServer = { ...server, hostKeyFingerprint };
    const deposit = buildManagedDeposit(
      {
        documentParts: { side: "acceptor", linkageTerms },
        connection: {
          channel: "sftp",
          server: { ...savedServer, password: "hunter2" },
          options: { peerTimeoutMs: 5_000 },
        },
        sftpRelayUrl: RELAY,
        allowedRelays: undefined,
        rotatedSecret: generateSharedSecret(),
        retiredInvitationSecret: { verifier: "A".repeat(43) },
        choices: { label: "Riverbend over SFTP" },
      },
      Date.now(),
    );

    expect(deposit.sftpRelayUrl).toBe(RELAY);
    expect(deposit.exchangeFile.connection).toEqual({
      channel: "sftp",
      server: savedServer,
    });
    expect(() => buildManagedExchangeRecord(deposit)).not.toThrow();
  });

  test("keeps the folders and file handling the run used, and no other option", () => {
    const options = {
      retainFiles: true,
      locklessRendezvous: true,
      timestampInFilename: true,
    };
    const splitServer = {
      host: server.host,
      username: server.username,
      inboundPath: "/from-partner",
      outboundPath: "/to-partner",
    };
    const deposit = buildManagedDeposit(
      {
        documentParts: { side: "acceptor", linkageTerms },
        connection: {
          channel: "sftp",
          server: splitServer,
          options: { ...options, peerTimeoutMs: 5_000 },
        },
        sftpRelayUrl: RELAY,
        allowedRelays: undefined,
        rotatedSecret: generateSharedSecret(),
        retiredInvitationSecret: { verifier: "A".repeat(43) },
        choices: { label: "Riverbend over SFTP" },
      },
      Date.now(),
    );
    const connection = { channel: "sftp", server: splitServer, options };
    expect(deposit.exchangeFile.connection).toEqual(connection);

    const record = runnableManagedExchangeOrRefuse(
      buildManagedExchangeRecord(deposit),
    );
    const artifact = encodeManagedExchangeArtifact(record);
    expect(
      parseManagedExchangeArtifact(JSON.stringify(artifact)).exchangeDocument,
    ).toBe(serializeExchangeDocument(deposit.exchangeFile));
  });
});
