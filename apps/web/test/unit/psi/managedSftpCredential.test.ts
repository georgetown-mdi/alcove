import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  MANAGED_EXCHANGE_DB_NAME,
  MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
  MANAGED_EXCHANGE_STORE_NAME,
  clearManagedExchanges,
  createManagedExchange,
  deleteManagedExchange,
  getManagedExchange,
  recordManagedExchangeLastRun,
  replaceManagedExchangeFromImport,
} from "@psi/managed/managedExchangeStore";
import {
  MANAGED_SFTP_RECORD_REFUSALS,
  openManagedSftpRunConnection,
} from "@psi/managed/managedSftpRun";
import {
  ManagedSftpAccountChangedError,
  browserSftpSignInFailure,
} from "@psi/transport/browserSsh/browserSftpSignInRefusal";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  encodeManagedExchangeArtifact,
  serializeManagedExchangeArtifact,
} from "@psi/managed/managedExchangeArtifact";
import {
  forgetManagedSftpCredential,
  managedSshCredential,
  readManagedSftpCredential,
  rememberManagedSftpCredential,
} from "@psi/managed/managedSftpCredential";
import { betweenVisitNotice } from "@psi/managed/betweenVisitNotice";
import { composeManagedCronExport } from "@psi/managed/managedCronExport";
import { failedRun } from "@psi/managed/managedRunRotate";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { getManagedLocalState } from "@psi/managed/managedLocalState";
import { importManagedExchangeFile } from "@psi/managed/managedExchangeImport";
import { recentRunsOf } from "@psi/managed/managedRecordLastRun";
import { recordedRunFailure } from "@recurring/managedRunLaunchModel";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";
import { savedExchangeRow } from "@recurring/savedExchangesModel";

import {
  openedKeyFile,
  storeBrowserMadeKey,
  storeSignIn,
  storedSignIn,
} from "../../utils/sftpSignInFixtures";
import { createFakeIndexedDb } from "../../utils/fakeIndexedDb";

import type {
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import type { FakeIndexedDb } from "../../utils/fakeIndexedDb";
import type { ManagedSftpCredentialRead } from "@psi/managed/managedSftpCredential";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";

const PASSWORD = "correct horse battery staple";

const SERVER: SFTPConnectionConfig["server"] = {
  host: "sftp.example.org",
  path: "/exchange",
  username: "riverbend",
};

const RELAY = "wss://relay.example.org/sftp";
const OTHER_RELAY = "wss://relay.example.net/sftp";
const PIN = `SHA256:${"k".repeat(43)}`;
const OTHER_PIN = `SHA256:${"w".repeat(43)}`;

function sftpExchange(
  server: Partial<SFTPConnectionConfig["server"]> = {},
  sftpRelayUrl = RELAY,
): NewManagedExchange {
  return {
    label: "",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "sftp", server: { ...SERVER, ...server } },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "acceptor",
    sharedSecret: generateSharedSecret(),
    sftpRelayUrl,
  };
}

const webrtcExchange = (): NewManagedExchange => ({
  label: "",
  exchangeFile: composeManagedExchangeFile({
    connection: { channel: "webrtc", host: "signaling.example.org" },
    linkageTerms: getDefaultLinkageTerms("County Health Dept"),
  }),
  side: "acceptor",
  sharedSecret: generateSharedSecret(),
});

let fake: FakeIndexedDb;

beforeEach(() => {
  fake = createFakeIndexedDb();
  vi.stubGlobal("indexedDB", fake.factory);
  // Clearing the saved exchanges removes a stored value, and Node has no
  // usable localStorage of its own.
  vi.stubGlobal("localStorage", { removeItem: () => {} });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The stored record `id`, as the store holds it. */
function storedRecord(id: string): Record<string, unknown> {
  return fake.stored(
    MANAGED_EXCHANGE_DB_NAME,
    MANAGED_EXCHANGE_STORE_NAME,
    id,
  ) as Record<string, unknown>;
}

function heldCredential(read: ManagedSftpCredentialRead) {
  if (read.kind !== "held") throw new Error(`nothing held: ${read.kind}`);
  return read.credential;
}

/** Open `record`'s run with nobody at the page, and return what it ended with. */
async function runRefusal(
  record: RunnableManagedExchangeRecord,
): Promise<unknown> {
  return await openManagedSftpRunConnection(record, {
    signal: new AbortController().signal,
    onRunNotice: () => {},
  }).then(
    () => undefined,
    (error: unknown) => error,
  );
}

const savedAs = async (fields: NewManagedExchange) =>
  runnableManagedExchangeOrRefuse(await createManagedExchange(fields));

describe("what this browser remembers for an exchange", () => {
  test("is nothing for one saved here", async () => {
    const record = await createManagedExchange(sftpExchange());
    expect(await readManagedSftpCredential(record)).toEqual({
      kind: "none",
    });
    expect(await storedSignIn(record.id)).toBeUndefined();
  });

  test.each(["ed25519", "ecdsa-p256"] as const)(
    "is an %s key as its parts alone, which signs once read back",
    async (kind) => {
      const record = await createManagedExchange(sftpExchange());
      const { key, publicKey } = await openedKeyFile(kind);

      expect(await rememberManagedSftpCredential(record, { key })).toBe(true);

      const stored = (await storedSignIn(record.id)) as Record<string, unknown>;
      expect(Object.keys(stored).sort()).toEqual([
        "kind",
        "method",
        "privateKey",
        "publicKeyBlob",
      ]);
      const privateKey = stored.privateKey as CryptoKey;
      expect(privateKey.extractable).toBe(false);
      for (const format of ["pkcs8", "jwk"] as const)
        await expect(
          crypto.subtle.exportKey(format, privateKey),
        ).rejects.toMatchObject({ name: "InvalidAccessError" });

      const read = heldCredential(await readManagedSftpCredential(record));
      const credential = await managedSshCredential(read);
      expect(credential.key?.keyAlgorithmName).toBe(key.keyAlgorithmName);
      expect(await credential.key?.getPublicKeyBytes()).toEqual(
        await key.getPublicKeyBytes(),
      );
      const data = new TextEncoder().encode("session identifier");
      const signature = await crypto.subtle.sign(
        { name: privateKey.algorithm.name, hash: "SHA-256" },
        privateKey,
        data,
      );
      expect(
        await crypto.subtle.verify(
          { name: publicKey.algorithm.name, hash: "SHA-256" },
          publicKey,
          signature,
          data,
        ),
      ).toBe(true);
      expect((await credential.key!.sign(data)).length).toBeGreaterThan(0);
    },
  );

  test("holds no more of the buffer behind the public key than the key", async () => {
    const record = await createManagedExchange(sftpExchange());
    const { key } = await openedKeyFile();
    const file = new Uint8Array(4096).fill(7);
    file.set(key.publicKeyBlob, 100);
    const view = file.subarray(100, 100 + key.publicKeyBlob.length);
    Object.defineProperty(key, "publicKeyBlob", { value: view });

    await rememberManagedSftpCredential(record, { key });

    const { publicKeyBlob } = (await storedSignIn(record.id)) as {
      publicKeyBlob: Uint8Array;
    };
    expect(publicKeyBlob).toEqual(new Uint8Array(view));
    expect(publicKeyBlob.buffer.byteLength).toBe(view.length);
  });

  test("is a password, in place of the key before it", async () => {
    const record = await createManagedExchange(sftpExchange());
    const { key } = await openedKeyFile();
    await rememberManagedSftpCredential(record, { key });

    await rememberManagedSftpCredential(record, { password: PASSWORD });

    expect(await storedSignIn(record.id)).toEqual({
      method: "password",
      password: PASSWORD,
    });
    const read = heldCredential(await readManagedSftpCredential(record));
    expect(await managedSshCredential(read)).toEqual({ password: PASSWORD });
  });

  test("is the key an earlier build made here, until another takes its place", async () => {
    const record = await createManagedExchange(sftpExchange());
    const line = await storeBrowserMadeKey(record.id);

    const read = heldCredential(await readManagedSftpCredential(record));
    expect(read.method).toBe("browser-key");
    const { key } = await managedSshCredential(read);
    const blob = (await key!.getPublicKeyBytes()).toString("base64");
    expect(line).toBe(`ecdsa-sha2-nistp256 ${blob}`);

    await rememberManagedSftpCredential(record, { password: PASSWORD });
    expect(await storedSignIn(record.id)).toEqual({
      method: "password",
      password: PASSWORD,
    });
  });

  test("is never in the record, a backup or an export", async () => {
    const record = await savedAs(sftpExchange());
    await rememberManagedSftpCredential(record, { password: PASSWORD });

    const stored = runnableManagedExchangeOrRefuse(
      (await getManagedExchange(record.id))!,
    );
    expect(stored).toEqual(record);
    const backup = serializeManagedExchangeArtifact(
      encodeManagedExchangeArtifact(stored),
    );
    const exported = composeManagedCronExport(stored);
    for (const text of [backup, exported.config.text, exported.key.text])
      expect(text).not.toContain(PASSWORD);

    await deleteManagedExchange(record.id);
    const { record: restored } = await importManagedExchangeFile(backup);
    expect(await readManagedSftpCredential(restored)).toEqual({
      kind: "none",
    });
  });

  test("is not stored for a record that is gone or signs in elsewhere since", async () => {
    const shown = await createManagedExchange(sftpExchange());
    const gone = buildManagedExchangeRecord(sftpExchange());
    const given = { password: PASSWORD };
    expect(await rememberManagedSftpCredential(gone, given)).toBe(false);
    expect(await storedSignIn(gone.id)).toBeUndefined();

    const elsewhere = sftpExchange({ host: "other.example.org" });
    storedRecord(shown.id).exchangeFile = elsewhere.exchangeFile;
    expect(await rememberManagedSftpCredential(shown, given)).toBe(false);
    expect(await storedSignIn(shown.id)).toBeUndefined();

    const pinned = await createManagedExchange(
      sftpExchange({ hostKeyFingerprint: PIN }),
    );
    Object.assign(storedRecord(pinned.id), {
      exchangeFile: sftpExchange({ hostKeyFingerprint: OTHER_PIN })
        .exchangeFile,
      sftpRelayUrl: OTHER_RELAY,
    });
    expect(await rememberManagedSftpCredential(pinned, given)).toBe(false);
    expect(await storedSignIn(pinned.id)).toBeUndefined();
  });
});

describe("a stored value no run can use", () => {
  test.each([
    ["not an object", "spoiled"],
    ["an empty password", { method: "password", password: "" }],
    ["a pair that is not keys", { privateKey: "a", publicKey: "b" }],
    ["a method this build does not know", { method: "agent" }],
  ])("%s reads as unusable", async (_name, value) => {
    const record = await savedAs(sftpExchange());
    await storeSignIn(record.id, value);
    expect(await readManagedSftpCredential(record)).toEqual({
      kind: "unusable",
    });
    expect(browserSftpSignInFailure(await runRefusal(record))).toBe(
      "key-unusable",
    );
  });

  test("an extractable private key reads as unusable", async () => {
    const record = await savedAs(sftpExchange());
    const { privateKey, publicKey } = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    );
    for (const value of [
      { privateKey, publicKey },
      {
        method: "key-file",
        kind: "ecdsa-p256",
        privateKey,
        publicKeyBlob: new Uint8Array(4),
      },
    ]) {
      await storeSignIn(record.id, value);
      expect((await readManagedSftpCredential(record)).kind).toBe("unusable");
    }
  });

  test("a key of another kind than it names does not sign in", async () => {
    const record = await savedAs(sftpExchange());
    const { key } = await openedKeyFile("ecdsa-p256");
    await rememberManagedSftpCredential(record, { key });
    const stored = (await storedSignIn(record.id)) as Record<string, unknown>;
    for (const kind of ["ed25519", "unknown"]) {
      await storeSignIn(record.id, { ...stored, kind });
      expect(browserSftpSignInFailure(await runRefusal(record))).toBe(
        "key-unusable",
      );
    }
  });
});

describe("a run with nothing to sign in with", () => {
  test("is refused before it dials, and recorded with what to do", async () => {
    const record = await savedAs(sftpExchange());
    const error = await runRefusal(record);
    expect(browserSftpSignInFailure(error)).toBe("missing");
    expect((error as Error).message).toContain("under SFTP sign-in");
  });
});

describe("a run whose stored record has no SFTP run", () => {
  test("is refused where no record is stored", async () => {
    const record = runnableManagedExchangeOrRefuse(
      buildManagedExchangeRecord(sftpExchange()),
    );
    expect(await runRefusal(record)).toMatchObject({
      message: MANAGED_SFTP_RECORD_REFUSALS["not-stored"],
    });
  });

  test("is refused where a later build wrote the record", async () => {
    const record = await savedAs(sftpExchange());
    storedRecord(record.id).schemaVersion = "alcove-managed-exchange/v14";
    expect(await runRefusal(record)).toMatchObject({
      message: MANAGED_SFTP_RECORD_REFUSALS["later-version"],
    });
  });

  test("is refused where the record does not parse", async () => {
    const record = await savedAs(sftpExchange());
    storedRecord(record.id).label = 7;
    expect(await runRefusal(record)).toMatchObject({
      message: MANAGED_SFTP_RECORD_REFUSALS.unreadable,
    });
  });

  test("is refused where the stored record no longer runs over SFTP, given a password or not", async () => {
    const stored = await createManagedExchange(webrtcExchange());
    const record = {
      ...runnableManagedExchangeOrRefuse(
        buildManagedExchangeRecord(sftpExchange()),
      ),
      id: stored.id,
    };
    expect(await runRefusal(record)).toMatchObject({
      message: MANAGED_SFTP_RECORD_REFUSALS["not-sftp"],
    });
    await expect(
      openManagedSftpRunConnection(record, {
        signal: new AbortController().signal,
        given: { credential: { password: PASSWORD }, givenFor: record },
        onRunNotice: () => {},
      }),
    ).rejects.toThrow(MANAGED_SFTP_RECORD_REFUSALS["not-sftp"]);
  });

  test.each([
    ["server", { host: "other.example.org" }],
    ["port", { port: 2222 }],
    ["user name", { username: "lakeside" }],
  ])(
    "does not sign in to the %s it no longer names with what is remembered for the stored one",
    async (_name, server) => {
      const stored = await savedAs(sftpExchange());
      await rememberManagedSftpCredential(stored, { password: PASSWORD });
      const earlier = {
        ...runnableManagedExchangeOrRefuse(
          buildManagedExchangeRecord(sftpExchange(server)),
        ),
        id: stored.id,
      };
      expect(await runRefusal(earlier)).toBeInstanceOf(
        ManagedSftpAccountChangedError,
      );
    },
  );

  test.each([
    ["another server", sftpExchange({ host: "other.example.org" })],
    ["another port", sftpExchange({ port: 2222 })],
    ["another user name", sftpExchange({ username: "lakeside" })],
    [
      "another relay and server key",
      sftpExchange({ hostKeyFingerprint: OTHER_PIN }, OTHER_RELAY),
    ],
    ["another relay and no server key", sftpExchange({}, OTHER_RELAY)],
  ])(
    "does not sign in with what was given for %s, and records that nothing was given for this one",
    async (_name, shown) => {
      const stored = await savedAs(sftpExchange({ hostKeyFingerprint: PIN }));
      const error = await openManagedSftpRunConnection(stored, {
        signal: new AbortController().signal,
        given: {
          credential: { password: PASSWORD },
          givenFor: buildManagedExchangeRecord(shown),
        },
        onRunNotice: () => {},
      }).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(ManagedSftpAccountChangedError);
      expect(browserSftpSignInFailure(error)).toBe("missing");
    },
  );
});

describe("removing what is remembered", () => {
  test.each([
    ["another relay and adds a server key", PIN, OTHER_RELAY, false],
    [
      "another relay, with no server key before or after",
      undefined,
      OTHER_RELAY,
      true,
    ],
    ["no other relay and adds a server key", PIN, RELAY, true],
  ])(
    "an import over an exchange with no server key that names %s keeps it: %#",
    async (_name, hostKeyFingerprint, relay, kept) => {
      const record = await remembered();
      const imported = runnableManagedExchangeOrRefuse(
        buildManagedExchangeRecord(
          sftpExchange(
            hostKeyFingerprint === undefined ? {} : { hostKeyFingerprint },
            relay,
          ),
        ),
      );
      const outcome = await replaceManagedExchangeFromImport(
        record.id,
        record.sharedSecret,
        new Date().toISOString(),
        imported,
        "command-line",
      );
      expect(outcome.kind).toBe("replaced");
      expect((await storedSignIn(record.id)) !== undefined).toBe(kept);
      // What was typed for the earlier record is held to the same rule.
      expect(
        await rememberManagedSftpCredential(record, { password: PASSWORD }),
      ).toBe(kept);
    },
  );

  async function remembered(): Promise<ManagedExchangeRecord> {
    const record = await createManagedExchange(sftpExchange());
    await rememberManagedSftpCredential(record, { password: PASSWORD });
    return record;
  }

  test("forgetting removes it and leaves the exchange", async () => {
    const record = await remembered();
    await forgetManagedSftpCredential(record.id);
    expect(await storedSignIn(record.id)).toBeUndefined();
    expect(await getManagedExchange(record.id)).toEqual(record);
  });

  test("deleting the exchange removes it in the same transaction", async () => {
    const [record, other] = [await remembered(), await remembered()];
    const deleteAt = fake.transactions.length;
    await deleteManagedExchange(record.id);
    expect(fake.transactions.slice(deleteAt)).toHaveLength(1);
    expect(fake.transactions[deleteAt].storeNames).toEqual(
      expect.arrayContaining([
        MANAGED_EXCHANGE_STORE_NAME,
        MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
      ]),
    );
    expect(await storedSignIn(record.id)).toBeUndefined();
    expect(await storedSignIn(other.id)).toBeDefined();
  });

  test("clearing every exchange removes every one", async () => {
    const record = await remembered();
    await clearManagedExchanges();
    expect(await storedSignIn(record.id)).toBeUndefined();
  });

  test.each([
    ["another server", sftpExchange({ host: "other.example.org" }), false],
    ["another port", sftpExchange({ port: 2222 }), false],
    ["another user name", sftpExchange({ username: "lakeside" }), false],
    ["WebRTC", webrtcExchange(), false],
    ["the same account, its port named", sftpExchange({ port: 22 }), true],
    ["another folder of the account", sftpExchange({ path: "/other" }), true],
    [
      "another relay and server key",
      sftpExchange({ hostKeyFingerprint: OTHER_PIN }, OTHER_RELAY),
      false,
    ],
    [
      "another relay, and one more server key",
      sftpExchange({ hostKeyFingerprint: [PIN, OTHER_PIN] }, OTHER_RELAY),
      false,
    ],
    [
      "another relay alone",
      sftpExchange({ hostKeyFingerprint: [PIN] }, OTHER_RELAY),
      true,
    ],
    [
      "another server key alone",
      sftpExchange({ hostKeyFingerprint: OTHER_PIN }),
      true,
    ],
    ["another relay and no server key", sftpExchange({}, OTHER_RELAY), true],
  ])(
    "an import that signs in to %s keeps it: %#",
    async (_name, imported, kept) => {
      for (const store of [
        (record: ManagedExchangeRecord) =>
          rememberManagedSftpCredential(record, { password: PASSWORD }),
        (record: ManagedExchangeRecord) => storeBrowserMadeKey(record.id),
      ]) {
        const record = await createManagedExchange(
          sftpExchange({ hostKeyFingerprint: PIN }),
        );
        await store(record);
        const outcome = await replaceManagedExchangeFromImport(
          record.id,
          record.sharedSecret,
          new Date().toISOString(),
          runnableManagedExchangeOrRefuse(buildManagedExchangeRecord(imported)),
          "command-line",
        );
        expect(outcome.kind).toBe("replaced");
        expect((await storedSignIn(record.id)) !== undefined).toBe(kept);
      }
    },
  );
});

test.each([
  "sftp-sign-in",
  "sftp-sign-in-key-unusable",
  "sftp-sign-in-missing",
] as const)(
  "restored from a backup after a %s failure shows the failure in its history alone",
  async (failureKind) => {
    const record = await createManagedExchange(sftpExchange());
    const lastRun = failedRun(Date.now() - 60_000, "failed", failureKind);
    await recordManagedExchangeLastRun(record.id, lastRun, 0);
    const failed = await getManagedExchange(record.id);
    expect(
      recordedRunFailure(failed!, undefined, Date.now(), false)?.kind,
    ).toBe(failureKind);
    const backup = serializeManagedExchangeArtifact(
      encodeManagedExchangeArtifact(runnableManagedExchangeOrRefuse(failed!)),
    );
    await deleteManagedExchange(record.id);

    const { record: restored } = await importManagedExchangeFile(backup);

    const local = await getManagedLocalState(restored.id);
    expect(
      recordedRunFailure(restored, local, Date.now(), false),
    ).toBeUndefined();
    expect(savedExchangeRow(restored, local, Date.now()).status).toBe(
      "No run since you imported it",
    );
    expect(
      betweenVisitNotice({
        record: restored,
        local,
        caughtUpMisses: 1,
        disposition: undefined,
        now: Date.now(),
      })?.kind,
    ).not.toBe(failureKind);
    expect(recentRunsOf(restored)).toEqual([lastRun]);

    const nextRun = failedRun(Date.now() + 1_000, "failed", failureKind);
    await recordManagedExchangeLastRun(restored.id, nextRun, 0);
    expect(
      recordedRunFailure(
        (await getManagedExchange(restored.id))!,
        local,
        Date.now() + 1_000,
        false,
      )?.kind,
    ).toBe(failureKind);
  },
);
