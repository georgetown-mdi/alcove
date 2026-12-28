/**
 * The mounted configuration as `GET /api/jobs/config` states it to the browser:
 * an explicitly mapped projection of the settings the authoring forms edit.
 */

import type {
  RelayRegistrar,
  TurnProviderEntry,
} from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import type { SigningConfig } from "@alcove/core/config/signing";

import type { JobSigningIdentityLocation } from "./intentSchemas.ts";

/** A channel the console opens a configuration on. */
export type OpenedChannel = "sftp" | "filedrop" | "webrtc";

/**
 * The SFTP connection as the response states it: the fields the console's
 * connection form edits, and a `credentialMethod` naming WHICH credential the
 * file states rather than the credential itself. `username` and
 * `hostKeyFingerprint` are here because the form edits both; the credential,
 * its passphrase, and every `@path` among them are not, and no value of theirs
 * leaves the server.
 */
export interface DisclosedSftpServer {
  host: string;
  port?: number;
  path?: string;
  inboundPath?: string;
  outboundPath?: string;
  username?: string;
  hostKeyFingerprint?: string | Array<string>;
  keyboardInteractive?: boolean;
  credentialMethod?: "password" | "private_key";
}

/**
 * The SFTP connection of an opened configuration as a save that changed it
 * left it: the server the reopened file names, and its credential fields as
 * `GET /api/jobs/config` names them.
 */
export interface SavedSftpConnection {
  server: DisclosedSftpServer;
  warnings: Array<string>;
  inlineCredentials?: Array<string>;
  consoleOwnedCredentials?: Array<string>;
  unreadableCredentials?: Array<string>;
  suppliedCredentials?: Array<string>;
}

/** The `signing` settings the receipts card edits. The identity file is a
 * path, so it is not in the document: the response states the path only for a
 * file run in place ({@link InPlaceSigningIdentity}). */
export interface DisclosedSigning {
  mode: SigningConfig["mode"];
  partnerFingerprint?: string;
}

/**
 * The `signing.identity_file` a configuration the console runs in place names:
 * `identityFile` as the file spells it, the path that run signs with, and
 * `consoleLocation`, the location the receipts card holds for it: `folder`
 * where it is the console's default key.
 */
export interface InPlaceSigningIdentity {
  identityFile: string;
  consoleLocation: { mount: "folder" } | JobSigningIdentityLocation;
}

/**
 * The file-sync tuning fields the authoring forms edit, projected from @alcove/connection-settings's
 * `FileSyncOptions` by name so a field a later schema version adds
 * reaches no browser until this states it.
 */
export interface DisclosedFileSyncOptions {
  peerTimeoutMs?: number;
  inactivityTimeoutMs?: number;
  serverConnectTimeoutMs?: number;
  maxReconnectAttempts?: number;
  pollIntervalMs?: number;
  timestampInFilename?: boolean;
  locklessRendezvous?: boolean;
  peerId?: string;
  retainFiles?: boolean;
  connectionPerPoll?: boolean;
  writeWithoutRenaming?: boolean;
  ignoreFilesOlderThanMs?: number | "infinite";
}

/**
 * One entry of an opened file's `connection.turn`, in the file's order, one
 * for each url where an entry joins several. `account` is an entry that states
 * a credential, or names a provider, which sets no url: what it states is not
 * sent.
 */
export type DisclosedTurnEntry =
  | { url: string; account?: true }
  | { provider: TurnProviderEntry["provider"]; account: true };

/** The relays an opened webrtc file names of its own, not including the ones
 * an accepted invitation named. */
export interface DisclosedOwnRelay {
  turn?: Array<DisclosedTurnEntry>;
  websocket?: string;
  relayRegistrar?: RelayRegistrar;
}

/**
 * The document as the browser receives it: the authoring forms' own fields and
 * nothing else. Not an {@link ExchangeSpec} -- it is a projection, so a field
 * added to the shared schema reaches no browser until this states it.
 */
export interface DisclosedExchangeDocument {
  channel: OpenedChannel;
  server?: DisclosedSftpServer;
  /** A webrtc connection's coordination server as the `ws://` or `wss://`
   * address the run dials: its host, port, path and scheme, and not its key
   * or user name. */
  signalingServer?: string;
  /** The TURN urls a webrtc run of the file relays through, as the CLI
   * chooses them: an accepted invitation's relay, else the file's own
   * `turn` entries, each entry's url alone. Absent where it names none. */
  relayTurnUrls?: Array<string>;
  /** Absent where a webrtc file names no relay of its own. */
  ownRelay?: DisclosedOwnRelay;
  /** A webrtc file's `connection.allowed_relays`, each entry a relay host
   * with an optional port and no credential. Absent where the file states
   * none; empty where it lists none. */
  allowedRelays?: Array<string>;
  /** The run mints a credential for the file's own `turn` entries, which
   * state none, so the relay accepts the run only once it holds the exchange's
   * key. Absent otherwise. */
  relayCredentialMinted?: true;
  options?: DisclosedFileSyncOptions;
  linkageTerms: ExchangeSpec["linkageTerms"];
  metadata?: ExchangeSpec["metadata"];
  standardization?: ExchangeSpec["standardization"];
  includeOwnColumns?: ExchangeSpec["includeOwnColumns"];
  includeMatchingKey?: boolean;
  allowedBlankColumns?: ExchangeSpec["allowedBlankColumns"];
  csvDelimiter?: string;
  retentionDisposition?: string;
  signing?: DisclosedSigning;
  /** The file's `authentication.token_max_age_days`, the one setting of that
   * block a run uses. The load takes out the shared secret and its expiry
   * where the block states them (`apps/console/src/jobs/configLoad.ts`). */
  tokenMaxAgeDays?: number;
}
