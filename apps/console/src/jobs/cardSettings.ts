import type { JobConfigurationSettings } from "@alcove/console-job-api/intentSchemas";
import type { OwnSettingName } from "@alcove/party-files/ownSettings";

/**
 * Each of this party's own settings a card of the page edits on an opened
 * sftp or filedrop configuration, by the name a save request gives it, and
 * its key in `alcove.yaml`.
 */
export const CARD_SETTING_KEYS: {
  readonly [Name in keyof Required<JobConfigurationSettings>]: OwnSettingName;
} = {
  pollIntervalMs: "connection.options.poll_interval_ms",
  peerTimeoutMs: "connection.options.peer_timeout_ms",
  inactivityTimeoutMs: "connection.options.inactivity_timeout_ms",
  serverConnectTimeoutMs: "connection.options.server_connect_timeout_ms",
  maxReconnectAttempts: "connection.options.max_reconnect_attempts",
  retainFiles: "connection.options.retain_files",
  timestampInFilename: "connection.options.timestamp_in_filename",
  locklessRendezvous: "connection.options.lockless_rendezvous",
  peerId: "connection.options.peer_id",
  writeWithoutRenaming: "connection.options.write_without_renaming",
  connectionPerPoll: "connection.options.connection_per_poll",
  ignoreFilesOlderThanMs: "connection.options.ignore_files_older_than_ms",
  csvDelimiter: "csv_delimiter",
  includeMatchingKey: "include_matching_key",
  allowedBlankColumns: "allowed_blank_columns",
  includeOwnColumns: "include_own_columns",
  retentionDisposition: "retention_disposition",
  tokenMaxAgeDays: "authentication.token_max_age_days",
  signingMode: "signing.mode",
};

/** The {@link CARD_SETTING_KEYS} a hand-back of an opened webrtc
 * configuration writes, the only ones its cards edit (`handBackSettings` in
 * {@link ./jobManager}). */
export const WEBRTC_CARD_SETTINGS = [
  "csvDelimiter",
  "includeMatchingKey",
  "allowedBlankColumns",
  "includeOwnColumns",
  "retentionDisposition",
  "signingMode",
] as const satisfies ReadonlyArray<keyof JobConfigurationSettings>;

/** The settings the relay fields under an opened webrtc file's coordination
 * server edit. */
export const RELAY_FIELD_SETTINGS: ReadonlyArray<string> = [
  "connection.turn",
  "connection.websocket_relay",
  "connection.relay_registrar",
  "connection.relay_registrar.url",
  "connection.relay_registrar.exchange_id",
];
