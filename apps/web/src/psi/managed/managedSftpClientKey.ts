/**
 * The client key an SFTP exchange saved in this browser authenticates to its
 * server with: an ECDSA P-256 pair. A saved exchange gets its key when it is
 * saved; an imported or restored one gets it the first time its sign-in key
 * panel opens or it runs, since a file cannot hold the key. It is kept
 * beside the record in {@link MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME} under the
 * record's `id`, and removed with it by `deleteManagedExchange`, and by an
 * import that replaces the record with one that no longer runs over SFTP here
 * (`replaceManagedExchangeFromImport`), in the replace's transaction; a replace
 * that keeps the record running over SFTP keeps the key. The private
 * key is generated not extractable, and IndexedDB keeps a `CryptoKey` by
 * structured clone with that flag, so it can sign from this browser profile
 * and cannot be read out of it. Spec: docs/spec/CREDENTIAL_STORAGE.md, Browser
 * SFTP client key.
 */

import { UsageError } from "@alcove/errors/errors";

import {
  NonExtractableEcdsaP256KeyPair,
  generateNonExtractableEcdsaP256CryptoKeyPair,
} from "../transport/browserSsh/nonExtractableEcdsaKey";
import { BrowserSshSignInKeyUnusableError } from "../transport/browserSsh/browserSshErrors";

import {
  MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
  MANAGED_EXCHANGE_STORE_NAME,
  createManagedExchange,
  requestPersistentStorage,
  runTransaction,
} from "./managedExchangeStore";
import {
  managedSftpRunTarget,
  safeParseManagedExchangeRecord,
  storedRecordAheadOfThisBuild,
} from "./managedExchangeRecord";
import { buildManagedExchangeRecord } from "./managedRecordBuild";

import type { ManagedExchangeRecord } from "./managedExchangeRecord";
import type { NewManagedExchange } from "./managedRecordBuild";

/** A saved SFTP exchange and the public half of its client key. */
export interface SavedManagedSftpExchange {
  record: ManagedExchangeRecord;
  /** The line the server's administrator adds to the account's
   * `authorized_keys` ({@link managedSftpAuthorizedKeysLine}). */
  authorizedKeysLine: string;
}

/**
 * The `authorized_keys` comment naming the exchange `id`. It states the
 * record's random id and never its label, which is the operator's free text.
 */
export function managedSftpClientKeyComment(id: string): string {
  return `alcove-exchange-${id}`;
}

/**
 * Save a new SFTP exchange with a client key generated for it, the record and
 * the key in one strict-durability transaction so neither is stored without
 * the other. Returns the record and the key's `authorized_keys` line, for the
 * page to show the operator to pass to the server's administrator.
 *
 * @throws {UsageError} where the document does not connect to an SFTP server.
 * @throws {ZodError} if the fields do not form a valid record.
 */
export async function createManagedSftpExchange(
  fields: NewManagedExchange,
): Promise<SavedManagedSftpExchange> {
  if (fields.exchangeFile.connection.channel !== "sftp")
    throw new UsageError(
      "this exchange does not connect to an SFTP server, so it takes no " +
        "client key",
    );
  const record = buildManagedExchangeRecord(fields);
  const pair = await generateNonExtractableEcdsaP256CryptoKeyPair();
  const key = await NonExtractableEcdsaP256KeyPair.fromCryptoKeyPair(pair);
  const authorizedKeysLine = await key.authorizedKeysLine(
    managedSftpClientKeyComment(record.id),
  );
  void requestPersistentStorage();
  await runTransaction(
    [MANAGED_EXCHANGE_STORE_NAME, MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME],
    "readwrite",
    ({ store }) => {
      store(MANAGED_EXCHANGE_STORE_NAME).add(record);
      store(MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME).add(
        { privateKey: pair.privateKey, publicKey: pair.publicKey },
        record.id,
      );
      return () => undefined;
    },
  );
  return { record, authorizedKeysLine };
}

/**
 * Save the exchange a completed run offered to keep: an SFTP one with a client
 * key generated for it ({@link createManagedSftpExchange}), returning its
 * `authorized_keys` line, and any other through `createManagedExchange`, with
 * the API token of the TURN key its own relay names where one is given. An SFTP
 * exchange uses no relay server, so its save stores no token.
 *
 * @throws what the save it takes throws.
 */
export async function depositManagedExchange(
  fields: NewManagedExchange,
  turnProviderToken?: string,
): Promise<{ authorizedKeysLine?: string }> {
  if (fields.sftpRelayUrl !== undefined) {
    const { authorizedKeysLine } = await createManagedSftpExchange(fields);
    return { authorizedKeysLine };
  }
  await createManagedExchange(fields, turnProviderToken);
  return {};
}

/** Whether `value` is a `CryptoKey` of `type`. */
function isCryptoKeyOfType(value: unknown, type: KeyType): value is CryptoKey {
  return value instanceof CryptoKey && value.type === type;
}

/**
 * The stored client key of the exchange `id`, or `undefined` where none is
 * stored. It signs through WebCrypto, and no method of it returns the private
 * key.
 *
 * @throws {BrowserSshSignInKeyUnusableError} where the stored value is not a
 *   P-256 key pair whose private key is not extractable.
 */
export async function getManagedSftpClientKey(
  id: string,
): Promise<NonExtractableEcdsaP256KeyPair | undefined> {
  const raw = await runTransaction(
    MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
    "readonly",
    ({ store }) => {
      const read = store(MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME).get(id);
      return (): unknown => read.result;
    },
  );
  if (raw === undefined) return undefined;
  const { privateKey, publicKey } = (raw ?? {}) as Record<string, unknown>;
  if (
    !isCryptoKeyOfType(privateKey, "private") ||
    !isCryptoKeyOfType(publicKey, "public")
  )
    throw new BrowserSshSignInKeyUnusableError({
      cause: new Error("The saved SFTP sign-in key is not a key pair."),
    });
  const key = await NonExtractableEcdsaP256KeyPair.fromCryptoKeyPair({
    privateKey,
    publicKey,
  }).catch((error: unknown) => {
    throw new BrowserSshSignInKeyUnusableError({ cause: error });
  });
  key.comment = managedSftpClientKeyComment(id);
  return key;
}

/**
 * What {@link readOrMakeManagedSftpClientKey} found: the key, or why the
 * exchange `id` has none and gets none -- no record is stored under it, the
 * stored one was written by a later build or does not parse, or it does not
 * run over SFTP here.
 */
export type ManagedSftpClientKeyOutcome =
  | { kind: "held"; key: NonExtractableEcdsaP256KeyPair }
  | { kind: "not-stored" }
  | { kind: "later-version" }
  | { kind: "unreadable" }
  | { kind: "not-sftp" };

/** Why the stored value `raw` takes no key, or `undefined` where it is a
 * record that runs over SFTP here. */
function keylessReason(
  raw: unknown,
): Exclude<ManagedSftpClientKeyOutcome, { kind: "held" }> | undefined {
  if (raw === undefined) return { kind: "not-stored" };
  const parsed = safeParseManagedExchangeRecord(raw);
  if (!parsed.success)
    return storedRecordAheadOfThisBuild(raw)
      ? { kind: "later-version" }
      : { kind: "unreadable" };
  return managedSftpRunTarget(parsed.data) === undefined
    ? { kind: "not-sftp" }
    : undefined;
}

/**
 * The client key of the exchange `id`, generated and stored first where the
 * exchange runs over SFTP here and this browser holds none for it. A saved
 * exchange gets its key when it is saved; an imported or restored one gets it
 * here, the first time its sign-in key panel opens or it runs. The key is
 * added in a transaction that reads the record and the key store first, so a
 * key is stored only beside a record that runs over SFTP, and never in place
 * of one already stored.
 *
 * @throws {Error} as {@link getManagedSftpClientKey} does.
 */
export async function readOrMakeManagedSftpClientKey(
  id: string,
): Promise<ManagedSftpClientKeyOutcome> {
  const held = await getManagedSftpClientKey(id);
  if (held !== undefined) return { kind: "held", key: held };
  const pair = await generateNonExtractableEcdsaP256CryptoKeyPair();
  const keyless = await runTransaction(
    [MANAGED_EXCHANGE_STORE_NAME, MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME],
    "readwrite",
    ({ store, readEach }) => {
      const keys = store(MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME);
      let reason: ReturnType<typeof keylessReason>;
      readEach(
        [store(MANAGED_EXCHANGE_STORE_NAME).get(id), keys.get(id)] as const,
        ([record, key]) => {
          reason = keylessReason(record);
          if (key !== undefined || reason !== undefined) return;
          keys.add(
            { privateKey: pair.privateKey, publicKey: pair.publicKey },
            id,
          );
        },
      );
      return () => reason;
    },
  );
  if (keyless !== undefined) return keyless;
  const key = await getManagedSftpClientKey(id);
  return key === undefined ? { kind: "not-stored" } : { kind: "held", key };
}

/**
 * {@link readOrMakeManagedSftpClientKey}'s key, or `undefined` where the
 * exchange `id` has none and gets none.
 *
 * @throws {Error} as {@link getManagedSftpClientKey} does.
 */
export async function ensureManagedSftpClientKey(
  id: string,
): Promise<NonExtractableEcdsaP256KeyPair | undefined> {
  const outcome = await readOrMakeManagedSftpClientKey(id);
  return outcome.kind === "held" ? outcome.key : undefined;
}

/**
 * The `authorized_keys` line of the exchange `id`'s client key --
 * `ecdsa-sha2-nistp256`, the base64 public-key blob, and
 * {@link managedSftpClientKeyComment} -- generating the key first where
 * {@link ensureManagedSftpClientKey} does, or `undefined` where the exchange
 * does not run over SFTP here.
 *
 * @throws {Error} as {@link getManagedSftpClientKey} does.
 */
export async function managedSftpAuthorizedKeysLine(
  id: string,
): Promise<string | undefined> {
  const key = await ensureManagedSftpClientKey(id);
  return await key?.authorizedKeysLine(managedSftpClientKeyComment(id));
}
