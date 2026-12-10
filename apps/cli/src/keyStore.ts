import {
  clearRelayRegistrationPending,
  clearRotationInFlight,
  dropPreviousSecret,
  loadKeyFile,
  markRotationInFlight,
  saveKeyFile,
  type KeyFile,
} from "./keyFile";

export { KeyStoreWriteConflictError } from "./keyFile";

/**
 * Where a run keeps the rotating shared secret between runs: the key file on
 * disk by default, or a secrets manager the configuration's `key_store` block
 * names (docs/EXCHANGE_REFERENCE.md, key_store). Every operation that reads or
 * rewrites the key goes through it, and each update reads the stored contents
 * and writes them back only where the stored secret is the one the run holds.
 */
export interface KeyStore {
  readonly kind: "file" | "vault";
  /**
   * The key's location as a message names it: the key file's path, or the
   * secret and server for a secrets manager. Operator-supplied text.
   */
  readonly location: string;
  /** The stored contents, or `undefined` where none are stored. */
  load(options?: { warnOnPermissive?: boolean }): Promise<KeyFile | undefined>;
  /**
   * Store `data`. `exclusive` refuses where contents are already stored: the
   * key file throws `FileExistsError`, a secrets manager
   * {@link KeyStoreWriteConflictError}. A secrets manager also refuses, with
   * that error, contents changed since this store last read or wrote them.
   */
  save(data: KeyFile, options?: { exclusive?: boolean }): Promise<void>;
  /** See `markRotationInFlight` in keyFile.ts. */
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
    load: async (options) => loadKeyFile(keyFilePath, options),
    save: async (data, options) => saveKeyFile(keyFilePath, data, options),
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
