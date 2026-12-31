import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  MANAGED_EXCHANGE_DB_NAME,
  MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
  MANAGED_EXCHANGE_STORE_NAME,
  clearManagedExchanges,
  createManagedExchange,
  deleteManagedExchange,
  getManagedExchange,
  listManagedExchanges,
  persistManagedExchangeHostKeyPin,
  reconcileManagedBackupImport,
  reconcileManagedCommandLinePair,
  recordManagedExchangeLastRun,
  replaceManagedExchangeFromImport,
  runTransaction,
  updateManagedExchangeLocalFields,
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
  storableSftpCredential,
  withSignInChanges,
} from "@psi/managed/managedSftpCredential";
import {
  managedReplaceTarget,
  managedStoredCopy,
} from "@psi/managed/managedPairRecognition";
import { ManagedRunStoppedError } from "@psi/managed/managedWindowRuns";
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
import type { ManagedExchangeLocalEdits } from "@psi/managed/managedRecordLocalEdits";
import type { ManagedImportLiveCopyError } from "@psi/managed/managedExchangeImport";
import type { ManagedSftpCredentialRead } from "@psi/managed/managedSftpCredential";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";

const PASSWORD = "correct horse battery staple";

const SERVER: SFTPConnectionConfig["server"] = {
  host: "sftp.example.org",
  path: "/exchange",
  username: "riverbend",
  hostKeyFingerprint: `SHA256:${"k".repeat(42)}A`,
};

const OTHER_RELAY = "wss://relay.example.net/sftp";
const OTHER_PIN = `SHA256:${"w".repeat(42)}A`;

function sftpExchange(
  server: Partial<SFTPConnectionConfig["server"]> = {},
  sftpRelayUrl = "wss://relay.example.org/sftp",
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

/** Open `record`'s run, with somebody at the page only where `attended`, and
 * return what it ended with. */
async function runRefusal(
  record: RunnableManagedExchangeRecord,
  attended = false,
): Promise<unknown> {
  return await openManagedSftpRunConnection(record, {
    signal: new AbortController().signal,
    ...(attended && { confirmPresentedKey: () => Promise.resolve(false) }),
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

      expect(
        await rememberManagedSftpCredential(record, { key }),
      ).toBeUndefined();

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
    expect(await rememberManagedSftpCredential(gone, given)).toEqual({
      kind: "not-stored",
    });
    expect(await storedSignIn(gone.id)).toBeUndefined();

    const elsewhere = sftpExchange({ host: "other.example.org" });
    storedRecord(shown.id).exchangeFile = elsewhere.exchangeFile;
    expect(await rememberManagedSftpCredential(shown, given)).toEqual({
      kind: "account-changed",
    });
    expect(await storedSignIn(shown.id)).toBeUndefined();
  });
});

describe("a sign-in saved with a new exchange", () => {
  const credential = storableSftpCredential({ password: PASSWORD });

  test("is stored in the exchange's own transaction, as the page of a saved one stores it, and goes with the exchange", async () => {
    const { key } = await openedKeyFile();
    for (const given of [{ password: PASSWORD }, { key }]) {
      const at = fake.transactions.length;
      const record = await createManagedExchange(
        sftpExchange(),
        undefined,
        storableSftpCredential(given),
      );
      expect(fake.transactions.slice(at)).toMatchObject([
        {
          storeNames: expect.arrayContaining([
            MANAGED_EXCHANGE_STORE_NAME,
            MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
          ]) as unknown,
          outcome: "complete",
        },
      ]);
      const stored = await storedSignIn(record.id);
      expect(stored).toBeDefined();
      expect(await getManagedExchange(record.id)).toEqual(record);

      await rememberManagedSftpCredential(record, given);
      expect(stored).toEqual(await storedSignIn(record.id));
      await deleteManagedExchange(record.id);
      expect(await storedSignIn(record.id)).toBeUndefined();
    }
  });

  test.each([
    MANAGED_EXCHANGE_STORE_NAME,
    MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
  ])(
    "is not stored, nor is the exchange, where writing %s fails",
    async (failing) => {
      // Opens the database, so what is stored can be read.
      const kept = await createManagedExchange(sftpExchange());
      let written: Array<string> = [];
      fake.failRequests(
        ({ store, operation }) => {
          if (operation !== "add" && operation !== "put") return false;
          written = [...written, store];
          return store === failing;
        },
        new DOMException("full", "QuotaExceededError"),
      );
      await expect(
        createManagedExchange(sftpExchange(), undefined, credential),
      ).rejects.toThrow("full");
      fake.failRequests(() => false, new DOMException("unused"));

      expect(written).toContain(failing);
      const failed = fake.transactions.at(-1);
      expect(await listManagedExchanges()).toEqual([kept]);
      expect(failed?.outcome).toBe("abort");
      expect(
        await runTransaction(
          MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
          "readonly",
          ({ store }) => {
            const all = store(MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME).getAll();
            return (): unknown => all.result;
          },
        ),
      ).toEqual([]);
    },
  );

  test("is refused for an exchange that does not run over SFTP, and neither is stored", async () => {
    await expect(
      createManagedExchange(webrtcExchange(), undefined, credential),
    ).rejects.toThrow("no SFTP run");
    expect(await listManagedExchanges()).toEqual([]);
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
    storedRecord(record.id).schemaVersion = "alcove-managed-exchange/v15";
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
    ["relay", {}, OTHER_RELAY],
  ])(
    "does not sign in to the %s it no longer names with what is remembered for the stored one",
    async (_name, server, relay?: string) => {
      const stored = await savedAs(sftpExchange());
      await rememberManagedSftpCredential(stored, { password: PASSWORD });
      const earlier = {
        ...runnableManagedExchangeOrRefuse(
          buildManagedExchangeRecord(sftpExchange(server, relay)),
        ),
        id: stored.id,
      };
      const refusal = await runRefusal(earlier, true);
      expect(refusal).toBeInstanceOf(ManagedSftpAccountChangedError);
      // Nothing was given for this run, so there is nothing to give again.
      expect((refusal as Error).message).toBe(
        "The SFTP server, username, or relay was changed as the run started, " +
          "so the run did not sign in. Run the exchange again, and give the " +
          "sign-in if the page asks for it. If you did not make the change, " +
          "remove the exchange and import your own backup.",
      );
      expect(await runRefusal(earlier)).toBeInstanceOf(ManagedRunStoppedError);
    },
  );

  test.each([
    ["server", { host: "other.example.org" }],
    ["port", { port: 2222 }],
    ["user name", { username: "lakeside" }],
    ["relay", {}, OTHER_RELAY],
  ])(
    "does not sign in with what was given for another %s, and records that nothing was given for this one",
    async (_name, server, relay?: string) => {
      const stored = await savedAs(sftpExchange());
      const error = await openManagedSftpRunConnection(stored, {
        signal: new AbortController().signal,
        given: {
          credential: { password: PASSWORD },
          givenFor: buildManagedExchangeRecord(sftpExchange(server, relay)),
        },
        onRunNotice: () => {},
      }).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(ManagedSftpAccountChangedError);
      expect((error as Error).message).toBe(
        "The SFTP server, username, or relay was changed after you gave the " +
          "sign-in, so it was not used. Give it again. If you did not make " +
          "the change, remove the exchange and import your own backup.",
      );
      expect(browserSftpSignInFailure(error)).toBe("missing");
    },
  );
});

describe("removing what is remembered", () => {
  const OTHER_KEY = sftpExchange({ hostKeyFingerprint: OTHER_PIN });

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
    [
      "the same server through another relay",
      sftpExchange({}, OTHER_RELAY),
      false,
    ],
    ["WebRTC", webrtcExchange(), false],
    ["the same account, its port named", sftpExchange({ port: 22 }), true],
    ["another folder of the account", sftpExchange({ path: "/other" }), true],
    ["the same account, its server key alone changed", OTHER_KEY, true],
  ])(
    "an import that signs in to %s keeps it: %#",
    async (_name, imported, kept) => {
      for (const store of [
        (record: ManagedExchangeRecord) =>
          rememberManagedSftpCredential(record, { password: PASSWORD }),
        (record: ManagedExchangeRecord) => storeBrowserMadeKey(record.id),
      ]) {
        const record = await createManagedExchange(sftpExchange());
        await store(record);
        const { method } = heldCredential(
          await readManagedSftpCredential(record),
        );
        const copy = managedStoredCopy(record);
        const asked = await withSignInChanges(
          [copy],
          buildManagedExchangeRecord(imported),
        );
        expect(asked).toEqual([
          !kept
            ? { ...copy, signInRemoved: method }
            : imported === OTHER_KEY
              ? { ...copy, signInKeptForNewServerKey: "changed" }
              : copy,
        ]);
        const outcome = await replaceManagedExchangeFromImport(
          managedReplaceTarget(record, asked[0]),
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

test("an import that pins the first key of a server the copy was edited to says so, and keeps the sign-in", async () => {
  const created = await createManagedExchange(sftpExchange());
  await rememberManagedSftpCredential(created, { password: PASSWORD });
  const host = "new.example.org";
  const edited = await updateManagedExchangeLocalFields(created.id, {
    sftpSettings: { host },
  });
  const copy = managedStoredCopy(edited);
  const asked = (server: Partial<SFTPConnectionConfig["server"]>) =>
    withSignInChanges(
      [copy],
      buildManagedExchangeRecord(sftpExchange({ host, ...server })),
    );
  expect(await asked({})).toEqual([
    { ...copy, signInKeptForNewServerKey: "first" },
  ]);
  expect(await asked({ hostKeyFingerprint: undefined })).toEqual([copy]);
  const outcome = await replaceManagedExchangeFromImport(
    managedReplaceTarget(edited, { signInKeptForNewServerKey: "first" }),
    new Date().toISOString(),
    runnableManagedExchangeOrRefuse(
      buildManagedExchangeRecord(sftpExchange({ host })),
    ),
    "command-line",
  );
  expect(outcome.kind).toBe("replaced");
  expect(await storedSignIn(created.id)).toBeDefined();
});

/** A backup of `imported`, and the one stored copy its import asks about. */
async function askedAboutBackup(imported: NewManagedExchange) {
  const backup = serializeManagedExchangeArtifact(
    encodeManagedExchangeArtifact(
      runnableManagedExchangeOrRefuse(buildManagedExchangeRecord(imported)),
    ),
  );
  const error: unknown = await importManagedExchangeFile(backup).then(
    () => undefined,
    (refused: unknown) => refused,
  );
  const [copy] = (error as ManagedImportLiveCopyError).copies;
  return { backup, copy };
}

test("a yes to an import whose question was asked before the server was edited changes nothing", async () => {
  const saved = await savedAs(sftpExchange());
  await rememberManagedSftpCredential(saved, { password: PASSWORD });
  const host = "new.example.org";
  const { backup, copy } = await askedAboutBackup(
    sftpExchange({ host, hostKeyFingerprint: OTHER_PIN }),
  );
  expect(copy).toMatchObject({ id: saved.id, signInRemoved: "password" });

  const edited = await updateManagedExchangeLocalFields(saved.id, {
    sftpSettings: { host },
  });

  await expect(
    importManagedExchangeFile(backup, undefined, { into: copy }),
  ).rejects.toMatchObject({
    name: "ManagedImportChosenCopyError",
    reason: "changed",
  });
  expect(await getManagedExchange(saved.id)).toEqual(edited);
  expect(await storedSignIn(saved.id)).toBeDefined();

  const again = await askedAboutBackup(
    sftpExchange({ host, hostKeyFingerprint: OTHER_PIN }),
  );
  expect(again.copy).toMatchObject({ signInKeptForNewServerKey: "first" });
  await importManagedExchangeFile(again.backup, undefined, {
    into: again.copy,
  });
  expect(await storedSignIn(saved.id)).toBeDefined();
});

describe("an import answered after the saved sign-in changed", () => {
  const remember = (record: ManagedExchangeRecord) =>
    rememberManagedSftpCredential(record, { password: PASSWORD });
  const makeKey = (record: ManagedExchangeRecord) =>
    storeBrowserMadeKey(record.id);
  const forget = (record: ManagedExchangeRecord) =>
    forgetManagedSftpCredential(record.id);
  type Change = (record: ManagedExchangeRecord) => Promise<unknown>;
  const anotherServer = () => sftpExchange({ host: "new.example.org" });
  const anotherKey = () => sftpExchange({ hostKeyFingerprint: OTHER_PIN });

  test.each<
    [string, () => NewManagedExchange, Change | undefined, Change, object]
  >([
    [
      "removes a password saved since",
      anotherServer,
      undefined,
      remember,
      { signInRemoved: "password" },
    ],
    [
      "removes another kind of sign-in",
      anotherServer,
      remember,
      makeKey,
      { signInRemoved: "browser-key" },
    ],
    ["has no sign-in left to remove", anotherServer, remember, forget, {}],
    [
      "keeps a password saved since for a new server key",
      anotherKey,
      undefined,
      remember,
      { signInKeptForNewServerKey: "changed" },
    ],
  ])(
    "asks again and changes nothing where it %s",
    async (_name, imported, before, since, stated) => {
      const saved = await savedAs(sftpExchange());
      await before?.(saved);
      const { backup, copy } = await askedAboutBackup(imported());
      await since(saved);
      const signIn = await storedSignIn(saved.id);

      const answered = importManagedExchangeFile(backup, undefined, {
        into: copy,
      });

      await expect(answered).rejects.toMatchObject({
        name: "ManagedImportLiveCopyError",
        copies: [{ ...managedStoredCopy(saved), ...stated }],
      });
      expect(await listManagedExchanges()).toEqual([saved]);
      expect(await storedSignIn(saved.id)).toEqual(signIn);

      const { copies } = (await answered.catch(
        (error: unknown) => error,
      )) as ManagedImportLiveCopyError;
      const { record } = await importManagedExchangeFile(backup, undefined, {
        into: copies[0],
      });
      expect(record.id).toBe(saved.id);
      expect(record.sharedSecret).not.toBe(saved.sharedSecret);
    },
  );

  test("the store's replace writes nothing over a sign-in the question did not name", async () => {
    const saved = await savedAs(sftpExchange());
    await remember(saved);
    for (const source of ["backup", "command-line"] as const)
      expect(
        await replaceManagedExchangeFromImport(
          managedReplaceTarget(saved),
          new Date().toISOString(),
          buildManagedExchangeRecord(anotherServer()),
          source,
        ),
      ).toEqual({ kind: "sign-in-changed" });
    expect(await getManagedExchange(saved.id)).toEqual(saved);
    expect(await storedSignIn(saved.id)).toBeDefined();
  });

  test("keeps a password saved since without asking again, where the question would read the same", async () => {
    const saved = await savedAs(sftpExchange());
    const { backup, copy } = await askedAboutBackup(sftpExchange());
    await remember(saved);
    await importManagedExchangeFile(backup, undefined, { into: copy });
    expect(await storedSignIn(saved.id)).toBeDefined();
  });
});

test.each<[string, (id: string) => Promise<unknown>]>([
  ...(
    [
      ["host", { host: "new.example.org" }],
      ["port", { port: 2222 }],
      ["user name", { username: "lakeside" }],
      ["relay", { relayUrl: OTHER_RELAY }],
    ] as const
  ).map(([name, sftpSettings]): [string, (id: string) => Promise<unknown>] => [
    `${name} was edited`,
    (id) => updateManagedExchangeLocalFields(id, { sftpSettings }),
  ]),
  [
    "server key was added to",
    (id) => persistManagedExchangeHostKeyPin(id, OTHER_PIN, SERVER),
  ],
])(
  "no import replaces a copy whose %s after the question or the reconciliation",
  async (_name, change) => {
    for (const pair of [false, true]) {
      const saved = await savedAs(sftpExchange());
      const imported = runnableManagedExchangeOrRefuse(
        buildManagedExchangeRecord(sftpExchange()),
      );
      const reconcile = async () => {
        const into = managedStoredCopy(saved);
        return pair
          ? await reconcileManagedCommandLinePair(
              imported,
              new Date().toISOString(),
              { into },
            )
          : await reconcileManagedBackupImport(imported, { into });
      };
      const target = await reconcile();
      if (target.kind !== "replace") throw new Error(target.kind);

      await change(saved.id);
      const changed = await getManagedExchange(saved.id);

      expect(await reconcile()).toEqual({ kind: "chosen-copy-changed" });
      expect(
        await replaceManagedExchangeFromImport(
          target,
          new Date().toISOString(),
          imported,
          pair ? "command-line" : "backup",
        ),
      ).toEqual({ kind: "changed" });
      expect(await getManagedExchange(saved.id)).toEqual(changed);
    }
  },
);

test.each<[string, NewManagedExchange, ManagedExchangeLocalEdits]>([
  ["folder", sftpExchange(), { sftpSettings: { path: "/other" } }],
  [
    "port, named as the default,",
    sftpExchange(),
    { sftpSettings: { port: 22 } },
  ],
  ["label", sftpExchange(), { label: "Riverbend" }],
  [
    "schedule",
    sftpExchange(),
    {
      schedule: {
        anchor: "2026-01-06T14:00:00.000Z",
        intervalDays: 7,
        windowSeconds: 10_800,
        nextWindow: "2026-01-13T14:00:00.000Z",
        consecutiveMisses: 0,
      },
    },
  ],
  ["column setting", sftpExchange(), { allowedBlankColumns: ["ssn"] }],
  [
    "coordination server",
    webrtcExchange(),
    { signalingServer: { host: "other.example.org" } },
  ],
])(
  "an import replaces a copy whose %s alone was edited after the question",
  async (_name, exchange, edits) => {
    const saved = await savedAs(exchange);
    const { backup, copy } = await askedAboutBackup({
      ...exchange,
      sharedSecret: generateSharedSecret(),
    });
    expect(copy.id).toBe(saved.id);
    await updateManagedExchangeLocalFields(saved.id, edits);
    const { record } = await importManagedExchangeFile(backup, undefined, {
      into: copy,
    });
    expect(record.id).toBe(saved.id);
    expect(record.sharedSecret).not.toBe(saved.sharedSecret);
  },
);

test("an import of a backup from another relay says which saved sign-in it removes, and nothing where none is saved", async () => {
  const saved = await savedAs(sftpExchange());
  const backup = serializeManagedExchangeArtifact(
    encodeManagedExchangeArtifact({
      ...saved,
      sharedSecret: generateSharedSecret(),
      sftpRelayUrl: OTHER_RELAY,
    }),
  );
  const asked = async () =>
    await importManagedExchangeFile(backup).then(
      () => undefined,
      (error: unknown) => (error as ManagedImportLiveCopyError).copies,
    );
  const copy = managedStoredCopy(saved);
  expect(await asked()).toEqual([copy]);
  await storeBrowserMadeKey(saved.id);
  expect(await asked()).toEqual([{ ...copy, signInRemoved: "browser-key" }]);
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
