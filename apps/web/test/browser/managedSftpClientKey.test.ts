/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands } from "vitest/browser";

import {
  assembleExchangeSpec,
  connectionFromLocator,
} from "@alcove/exchange-file/exchangeFile";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  MANAGED_EXCHANGE_DB_NAME,
  MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME,
  MANAGED_EXCHANGE_LOCAL_STORE_NAME,
  MANAGED_EXCHANGE_RESULTS_STORE_NAME,
  MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
  MANAGED_EXCHANGE_STORE_NAME,
  clearManagedExchanges,
  createManagedExchange,
  deleteManagedExchange,
  getManagedExchange,
  listManagedExchanges,
  openManagedExchangeDatabase,
  replaceManagedExchangeFromImport,
} from "@psi/managed/managedExchangeStore";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  createManagedSftpExchange,
  ensureManagedSftpClientKey,
  getManagedSftpClientKey,
  managedSftpAuthorizedKeysLine,
} from "@psi/managed/managedSftpClientKey";
import {
  encodeManagedExchangeArtifact,
  serializeManagedExchangeArtifact,
} from "@psi/managed/managedExchangeArtifact";
import { connectBrowserSsh } from "@psi/transport/browserSsh/browserSshClient";
import { importManagedExchangeFile } from "@psi/managed/managedExchangeImport";
import { openManagedSftpRunConnection } from "@psi/managed/managedSftpRun";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import type {
  SshTarget,
  SshTargetOptions,
} from "../devServer/sshTargetCommands";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";

/**
 * An SFTP exchange's client key in Chromium's IndexedDB, where the store
 * keeps the `CryptoKey` by structured clone, and its `authorized_keys` line
 * against a real OpenSSH sshd through the SFTP relay
 * (test/devServer/sshTargetCommands.ts).
 */

declare module "vitest/internal/browser" {
  interface BrowserCommands {
    sshTargetAvailable: () => Promise<boolean>;
    startSshTarget: (options: SshTargetOptions) => Promise<SshTarget>;
    authorizeSshKey: (id: number, line: string) => Promise<void>;
    stopSshTarget: (id: number) => Promise<void>;
  }
}

// Without an sshd this skips, and the run's prerequisite gate
// (test/requireTestPrerequisites.ts) names it, failing the run in CI.
const sshTest = test.skipIf(!(await commands.sshTargetAvailable()));

function sftpExchange(): NewManagedExchange {
  return {
    label: "",
    exchangeFile: assembleExchangeSpec({
      connection: connectionFromLocator({
        channel: "sftp",
        host: "sftp.example.org",
        path: "/exchange",
      }),
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
  };
}

/** A saved exchange that runs over SFTP through `relayUrl`, its server named
 * by `target` where given. */
function runnableSftpExchange(
  relayUrl: string,
  target?: SshTarget,
): NewManagedExchange {
  return {
    label: "",
    exchangeFile: composeManagedExchangeFile({
      connection: {
        channel: "sftp",
        server: {
          host: target?.serverHost ?? "sftp.example.org",
          ...(target !== undefined && { port: target.serverPort }),
          path: target?.remoteRoot ?? "/exchange",
          username: target?.username ?? "riverbend",
        },
      },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "acceptor",
    sharedSecret: generateSharedSecret(),
    sftpRelayUrl: relayUrl,
  };
}

/** The value stored under `id` in the key store, read on its own connection. */
async function rawStoredKey(id: string): Promise<unknown> {
  const db = await openManagedExchangeDatabase();
  try {
    return await new Promise<unknown>((resolve, reject) => {
      const read = db
        .transaction(MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME, "readonly")
        .objectStore(MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME)
        .get(id);
      read.onsuccess = () => resolve(read.result);
      read.onerror = () => reject(read.error);
    });
  } finally {
    db.close();
  }
}

async function deleteDatabase(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(MANAGED_EXCHANGE_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

const started: Array<number> = [];

beforeEach(async () => {
  await clearManagedExchanges();
});

afterEach(async () => {
  await Promise.all(started.splice(0).map((id) => commands.stopSshTarget(id)));
  await clearManagedExchanges();
});

describe("the key in IndexedDB", () => {
  test("is stored as a CryptoKey that stays non-extractable and signs after a read back", async () => {
    const { record, authorizedKeysLine } =
      await createManagedSftpExchange(sftpExchange());

    const stored = (await rawStoredKey(record.id)) as CryptoKeyPair;
    expect(stored.privateKey).toBeInstanceOf(CryptoKey);
    expect(stored.privateKey.extractable).toBe(false);
    for (const format of ["pkcs8", "jwk", "raw"] as const)
      await expect(
        crypto.subtle.exportKey(format, stored.privateKey),
      ).rejects.toMatchObject({ name: "InvalidAccessError" });

    const key = await getManagedSftpClientKey(record.id);
    expect(key).toBeDefined();
    expect(await managedSftpAuthorizedKeysLine(record.id)).toBe(
      authorizedKeysLine,
    );
    const data = new TextEncoder().encode("session identifier");
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      stored.privateKey,
      data,
    );
    expect(
      await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        stored.publicKey,
        signature,
        data,
      ),
    ).toBe(true);
  });

  test("goes when the exchange is deleted", async () => {
    const { record } = await createManagedSftpExchange(sftpExchange());
    await deleteManagedExchange(record.id);
    expect(await rawStoredKey(record.id)).toBeUndefined();
    expect(await getManagedSftpClientKey(record.id)).toBeUndefined();
  });

  test("a database an earlier build created gains the key store and keeps its records", async () => {
    await deleteDatabase();
    const earlier = buildManagedExchangeRecord(sftpExchange());
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(MANAGED_EXCHANGE_DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore(MANAGED_EXCHANGE_STORE_NAME, {
          keyPath: "id",
        }).add(earlier);
        db.createObjectStore(MANAGED_EXCHANGE_LOCAL_STORE_NAME);
        db.createObjectStore(MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME);
        db.createObjectStore(MANAGED_EXCHANGE_RESULTS_STORE_NAME);
      };
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => reject(request.error);
    });

    expect(await getManagedExchange(earlier.id)).toEqual(earlier);
    const { record } = await createManagedSftpExchange(sftpExchange());
    expect(await getManagedSftpClientKey(record.id)).toBeDefined();
  });
});

describe("an SFTP exchange saved without a key", () => {
  test("gains one before its first run, and its page shows the same line after", async () => {
    const record = await createManagedExchange(
      runnableSftpExchange("wss://relay.example.org/sftp"),
    );
    expect(await getManagedSftpClientKey(record.id)).toBeUndefined();

    const line = await managedSftpAuthorizedKeysLine(record.id);

    expect(line).toMatch(/^ecdsa-sha2-nistp256 /);
    const stored = (await rawStoredKey(record.id)) as CryptoKeyPair;
    expect(stored.privateKey.extractable).toBe(false);
    expect(await ensureManagedSftpClientKey(record.id)).toBeDefined();
    expect(await rawStoredKey(record.id)).toEqual(stored);
    expect(await managedSftpAuthorizedKeysLine(record.id)).toBe(line);
  });

  test("gains none where it does not run over SFTP here or is no longer saved", async () => {
    const configurationOnly = await createManagedExchange(sftpExchange());

    expect(
      await managedSftpAuthorizedKeysLine(configurationOnly.id),
    ).toBeUndefined();
    expect(await rawStoredKey(configurationOnly.id)).toBeUndefined();
    expect(await ensureManagedSftpClientKey("not-saved")).toBeUndefined();
    expect(await rawStoredKey("not-saved")).toBeUndefined();
  });
});

describe("a backup of an SFTP exchange", () => {
  test("restores its relay, and the restored exchange signs in with a fresh key", async () => {
    const { record, authorizedKeysLine } = await createManagedSftpExchange(
      runnableSftpExchange("wss://relay.example.org/sftp"),
    );
    const backup = serializeManagedExchangeArtifact(
      encodeManagedExchangeArtifact(runnableManagedExchangeOrRefuse(record)),
    );
    await deleteManagedExchange(record.id);

    const { record: restored } = await importManagedExchangeFile(backup);

    expect(restored.sftpRelayUrl).toBe("wss://relay.example.org/sftp");
    expect(restored.exchangeFile.connection).toEqual(
      record.exchangeFile.connection,
    );
    expect(await listManagedExchanges()).toHaveLength(1);
    expect(await rawStoredKey(restored.id)).toBeUndefined();
    const line = await managedSftpAuthorizedKeysLine(restored.id);
    expect(line).toMatch(/^ecdsa-sha2-nistp256 /);
    expect(line).not.toBe(authorizedKeysLine);
  });
});

describe("a replace of a stored SFTP exchange", () => {
  const RELAY = "wss://relay.example.org/sftp";

  test("by a pair on WebRTC removes the key, which no record would read", async () => {
    const { record } = await createManagedSftpExchange(
      runnableSftpExchange(RELAY),
    );
    expect(await rawStoredKey(record.id)).toBeDefined();
    const webrtcPair = runnableManagedExchangeOrRefuse(
      buildManagedExchangeRecord({
        label: "",
        exchangeFile: composeManagedExchangeFile({
          connection: { channel: "webrtc", host: "signaling.example.org" },
          linkageTerms: getDefaultLinkageTerms("County Health Dept"),
        }),
        side: "acceptor",
        sharedSecret: generateSharedSecret(),
      }),
    );

    const outcome = await replaceManagedExchangeFromImport(
      record.id,
      record.sharedSecret,
      new Date().toISOString(),
      webrtcPair,
      "command-line",
    );

    expect(outcome.kind).toBe("replaced");
    expect(await rawStoredKey(record.id)).toBeUndefined();
    expect(await managedSftpAuthorizedKeysLine(record.id)).toBeUndefined();
  });

  test("by an SFTP import keeps the same key", async () => {
    const { record } = await createManagedSftpExchange(
      runnableSftpExchange(RELAY),
    );
    const before = await rawStoredKey(record.id);
    expect(before).toBeDefined();
    const sftpPair = runnableManagedExchangeOrRefuse({
      ...record,
      sharedSecret: generateSharedSecret(),
    });

    const outcome = await replaceManagedExchangeFromImport(
      record.id,
      record.sharedSecret,
      new Date().toISOString(),
      sftpPair,
      "command-line",
    );

    expect(outcome.kind).toBe("replaced");
    expect(await rawStoredKey(record.id)).toEqual(before);
  });
});

sshTest(
  "OpenSSH accepts the saved line and the key read back from the store authenticates",
  async () => {
    const target = await commands.startSshTarget({ origin: location.origin });
    started.push(target.id);
    const { record, authorizedKeysLine } =
      await createManagedSftpExchange(sftpExchange());
    await commands.authorizeSshKey(target.id, authorizedKeysLine);

    const key = await getManagedSftpClientKey(record.id);
    expect(key).toBeDefined();
    const session = await connectBrowserSsh({
      relayUrl: target.relayUrl,
      username: target.username,
      key: key!,
      onHostKey: () => true,
    });
    await session.close();
  },
);

describe("the run connection of a saved SFTP exchange", () => {
  test("a scheduled run with no pinned server key is refused before it dials", async () => {
    const { record } = await createManagedSftpExchange(
      runnableSftpExchange("wss://relay.invalid/sftp"),
    );

    await expect(
      openManagedSftpRunConnection(runnableManagedExchangeOrRefuse(record), {
        signal: new AbortController().signal,
        onRunNotice: () => {},
      }),
    ).rejects.toThrow(/No host key is pinned for the SFTP server/);
    expect(await getManagedExchange(record.id)).toEqual(record);
  });

  test("a run of an exchange stored without a key makes and stores one first, and a later run keeps it", async () => {
    const record = runnableManagedExchangeOrRefuse(
      await createManagedExchange(
        runnableSftpExchange("wss://relay.invalid/sftp"),
      ),
    );
    expect(await rawStoredKey(record.id)).toBeUndefined();
    const run = () =>
      openManagedSftpRunConnection(record, {
        signal: new AbortController().signal,
        onRunNotice: () => {},
      });

    await expect(run()).rejects.toThrow(
      /No host key is pinned for the SFTP server/,
    );
    const stored = (await rawStoredKey(record.id)) as CryptoKeyPair;
    expect(stored.privateKey).toBeInstanceOf(CryptoKey);
    expect(stored.privateKey.extractable).toBe(false);
    const line = await managedSftpAuthorizedKeysLine(record.id);
    await expect(run()).rejects.toThrow(
      /No host key is pinned for the SFTP server/,
    );
    expect(await managedSftpAuthorizedKeysLine(record.id)).toBe(line);
  });

  sshTest(
    "an attended first run stores the key the operator trusts before it waits for the partner",
    async () => {
      const target = await commands.startSshTarget({
        origin: location.origin,
        tls: true,
      });
      started.push(target.id);
      const { record, authorizedKeysLine } = await createManagedSftpExchange(
        runnableSftpExchange(target.relayUrl, target),
      );
      await commands.authorizeSshKey(target.id, authorizedKeysLine);
      const presented: Array<string> = [];

      await expect(
        openManagedSftpRunConnection(runnableManagedExchangeOrRefuse(record), {
          signal: new AbortController().signal,
          onRunNotice: () => {},
          peerWaitTimeoutMs: 1_000,
          confirmPresentedKey: (key) => {
            presented.push(key.fingerprint);
            return Promise.resolve(true);
          },
        }),
      ).rejects.toThrow();

      expect(presented).toHaveLength(1);
      const stored = await getManagedExchange(record.id);
      const connection = stored?.exchangeFile.connection;
      expect(
        connection?.channel === "sftp"
          ? connection.server.hostKeyFingerprint
          : undefined,
      ).toEqual(presented[0]);
    },
  );
});
