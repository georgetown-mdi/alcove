import type { getLogger } from "@alcove/untrusted-text/logger";
import { detectFileConflicts } from "@alcove/party-files/fileUtils";

import {
  clearRelayRegistrationPending,
  clearRotationInFlight,
  dropPreviousSecret,
  loadKeyFile,
  markRotationInFlight,
  saveInvitedKeyFile,
  saveKeyFile,
  type KeyFile,
} from "./keyFile";
import { preflightKeyFilePath } from "./keyFilePreflight";
import type { KeyStoreKind } from "./keyStoreWords";

export { KeyStoreWriteConflictError, type KeyStoreKind } from "./keyStoreWords";

/**
 * Where a run keeps the rotating shared secret between runs: the key file on
 * disk by default, or a secrets manager the configuration's `key_store` block
 * names (docs/EXCHANGE_REFERENCE.md, key_store). Every command that reads or
 * rewrites the key builds one and goes through it.
 */
export interface KeyStore {
  readonly kind: KeyStoreKind;
  /**
   * The key's location as a message names it: the key file's path, or the
   * secret and server for a secrets manager. Operator-supplied text.
   */
  readonly location: string;
  /**
   * Read ahead what {@link startingContents} returns: a secrets manager signs
   * in and reads its secret here; the key file reads nothing ahead.
   */
  open(): Promise<void>;
  /**
   * The contents the run starts from, read where the configuration loads:
   * the key file reads its file here, so a failure to read it comes after
   * the configuration's own; a secrets manager returns what {@link open} read.
   * `savesNextSecret` is {@link loadKeyFile}'s.
   */
  startingContents(options?: {
    savesNextSecret?: boolean;
  }): KeyFile | undefined;
  /** The stored contents, or `undefined` where none are stored. */
  load(options?: { warnOnPermissive?: boolean }): Promise<KeyFile | undefined>;
  /** Whether a key is stored, so `--invitation` writes none over it. */
  holdsKey(): Promise<boolean>;
  /**
   * Store `data`. `exclusive` refuses where contents are already stored: the
   * key file throws `FileExistsError`, a secrets manager
   * `KeyStoreWriteConflictError`. A secrets manager also refuses, with that
   * error, contents changed since {@link open} read them or this store last
   * wrote them; any other read leaves that point where it was.
   */
  save(data: KeyFile, options?: { exclusive?: boolean }): Promise<void>;
  /** Store the key an invitation decoded, refusing a key stored since. */
  saveInvited(data: KeyFile): Promise<void>;
  /**
   * Check, before any credential is presented, that the rotated secret can be
   * stored, and return the store the run writes through: the key file checks
   * and trims its path ({@link preflightKeyFilePath}). `exclusive` is the one
   * the run's next {@link save} takes.
   */
  preflight(
    log: ReturnType<typeof getLogger>,
    options: { exclusive: boolean },
  ): KeyStore;
  /**
   * See `markRotationInFlight` in keyFile.ts. This and the three edits below
   * leave a key file holding another secret unchanged; a secrets manager
   * holding another secret refuses with `KeyStoreWriteConflictError`.
   */
  markRotationInFlight(sharedSecret: string, now: number): Promise<void>;
  /** See `clearRotationInFlight` in keyFile.ts. */
  clearRotationInFlight(sharedSecret: string): Promise<void>;
  /** See `dropPreviousSecret` in keyFile.ts. */
  dropPreviousSecret(sharedSecret: string): Promise<void>;
  /** See `clearRelayRegistrationPending` in keyFile.ts. */
  clearRelayRegistrationPending(sharedSecret: string): Promise<void>;
}

/** The key file at `keyFilePath` as a {@link KeyStore}. */
export function fileKeyStore(keyFilePath: string): KeyStore {
  return {
    kind: "file",
    location: keyFilePath,
    open: async () => {},
    startingContents: (options) => loadKeyFile(keyFilePath, options),
    load: async (options) => loadKeyFile(keyFilePath, options),
    holdsKey: async () => detectFileConflicts([keyFilePath]).length > 0,
    save: async (data, options) => saveKeyFile(keyFilePath, data, options),
    saveInvited: async (data) => saveInvitedKeyFile(keyFilePath, data),
    preflight: (log, options) =>
      fileKeyStore(preflightKeyFilePath(keyFilePath, log, options)),
    markRotationInFlight: async (sharedSecret, now) =>
      markRotationInFlight(keyFilePath, sharedSecret, now),
    clearRotationInFlight: async (sharedSecret) =>
      clearRotationInFlight(keyFilePath, sharedSecret),
    dropPreviousSecret: async (sharedSecret) =>
      dropPreviousSecret(keyFilePath, sharedSecret),
    clearRelayRegistrationPending: async (sharedSecret) =>
      clearRelayRegistrationPending(keyFilePath, sharedSecret),
  };
}

/** The key file's path where `store` is the key file, else `undefined`. */
export function keyFilePathOf(store: KeyStore | undefined): string | undefined {
  return store?.kind === "file" ? store.location : undefined;
}
