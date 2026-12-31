/**
 * Building a saved exchange record: the credential-free document and the new
 * record around it.
 */

import {
  assembleExchangeSpec,
  connectionFromLocator,
} from "@alcove/exchange-file/exchangeFile";
import { ExchangeSpecSchema } from "@alcove/exchange-file/exchangeSpec";

import { OwnRelaySchema } from "../transport/ownRelaySetting";

import {
  MANAGED_EXCHANGE_SCHEMA_VERSION,
  MANAGED_SFTP_CHANNEL,
  NO_DEFAULT_RELAY_REFUSAL,
  NO_HELD_APP_UPDATE,
  NO_SIGNING_IDENTITY,
  NO_STANDING_CONDITION,
  parseManagedExchangeRecord,
  withoutUndefinedValues,
} from "./managedExchangeRecord";

import type {
  ManagedExchangeLastRun,
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
  ManagedExchangeSide,
  ManagedRelayRegistrationPendingReason,
  ManagedSigningIdentityField,
  ManagedStandingCondition,
} from "./managedExchangeRecord";
import type {
  RelayRegistrar,
  SFTPConnectionConfig,
} from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { OwnRelay } from "../transport/ownRelaySetting";
import type { RotationHistoryEntry } from "@alcove/session/rotationHistory";
import type { WebRTCExchangeLocator } from "@alcove/exchange-file/exchangeFile";

/**
 * The SFTP connection a saved browser run is stored with: the server's host,
 * port, directory or pair of folders, username and host-key pins, and the
 * options stating how the run handled the exchange files, which the partner's
 * runs share. No credential or other option of the run reaches the record.
 */
function sftpConnectionWithoutCredential(
  connection: SFTPConnectionConfig,
): SFTPConnectionConfig {
  const {
    host,
    port,
    path,
    inboundPath,
    outboundPath,
    username,
    hostKeyFingerprint,
  } = connection.server;
  const { retainFiles, locklessRendezvous, timestampInFilename } =
    connection.options ?? {};
  const fileHandling = {
    ...(retainFiles !== undefined && { retainFiles }),
    ...(locklessRendezvous !== undefined && { locklessRendezvous }),
    ...(timestampInFilename !== undefined && { timestampInFilename }),
  };
  return {
    channel: MANAGED_SFTP_CHANNEL,
    server: {
      host,
      ...(port !== undefined && { port }),
      ...(path !== undefined && { path }),
      ...(inboundPath !== undefined && { inboundPath }),
      ...(outboundPath !== undefined && { outboundPath }),
      username,
      ...(hostKeyFingerprint !== undefined && { hostKeyFingerprint }),
    },
    ...(Object.keys(fileHandling).length > 0 && { options: fileHandling }),
  };
}

/** Everything a caller supplies to compose the persisted exchange-file document
 * from a credential-free webrtc locator. The linkage terms and connection locator
 * are the document's substance; the optional blocks mirror
 * {@link mintExchangeFile}'s input. */
export interface ManagedExchangeFileComposition {
  /** The credential-free webrtc rendezvous locator the connection block is
   * composed from (no credential is representable, see
   * {@link WebRTCExchangeLocator}), or the SFTP connection a saved run used,
   * of which only the server's address, folders, username and host-key pins
   * and the file handling are kept. */
  connection: WebRTCExchangeLocator | SFTPConnectionConfig;
  /** The validated linkage terms both parties agreed on. */
  linkageTerms: ExchangeSpec["linkageTerms"];
  /** This party's column metadata, when authored. */
  metadata?: ExchangeSpec["metadata"];
  /** This party's per-party standardization, when authored. */
  standardization?: ExchangeSpec["standardization"];
  /** The `deduplicate` an accepted invitation declared for the partner's own
   * side -- this party's terms-side commitment. Absent for a party that accepted
   * no invitation, which has no declaration to bind. */
  expectedPartnerDeduplicate?: boolean;
  /** Which of this party's own input columns its result file holds beside the
   * partner's values, decided at the mint and held verbatim so a scheduled
   * re-run writes the same file the one-shot run did. Absent where the
   * operator chose nothing, or the terms leave it nothing to act on. */
  includeOwnColumns?: ExchangeSpec["includeOwnColumns"];
  /** Whether this party's result file ends with the `matched_on_key` column,
   * decided at the mint and held verbatim like {@link includeOwnColumns}. */
  includeMatchingKey?: ExchangeSpec["includeMatchingKey"];
  /** The columns of this party's input that may hold no value in any row
   * though the keys match on them. Absent allows none. */
  allowedBlankColumns?: ExchangeSpec["allowedBlankColumns"];
  /** The field-delimiter choice this party's input file is read under and its
   * result file written with -- a character, or the reserved detect word --
   * chosen at the file step and held verbatim so a run with nobody present reads
   * the file the way the operator does. Absent reads and writes commas. */
  csvDelimiter?: ExchangeSpec["csvDelimiter"];
  /** This party's note on where its results are filed and how long they are
   * kept, written into its own exchange record at each run. Absent where the
   * operator wrote none. */
  retentionDisposition?: ExchangeSpec["retentionDisposition"];
  /** The relays this exchange's runs may use, written to the connection as
   * the command line's `connection.allowed_relays`. An empty list keeps no
   * TURN url; absent restricts none. */
  allowedRelays?: ReadonlyArray<string>;
  /** The receipt-signing block of an exchange that signs, held with no
   * identity file: the browser identity it signs with is the record's own
   * {@link ManagedExchangeRecord.signingIdentity}. */
  signing?: ExchangeSpec["signing"];
}

/**
 * Compose the persisted exchange-file document from a credential-free webrtc
 * locator, through the same {@link assembleExchangeSpec} the mint path
 * serializes, so one code path holds the assembly rule for both artifacts. The
 * connection is expanded from the locator through {@link connectionFromLocator}
 * (validated through the strict `WebRTCEndpointSchema`, so a credential-bearing
 * field is rejected rather than stripped), with `allowedRelays` beside it where
 * given; the schema's parse result, never the raw input, is what the record
 * persists, so no credential is representable in a stored document and no
 * `authentication` block is ever assembled. An SFTP connection keeps the
 * fields {@link sftpConnectionWithoutCredential} names and no other.
 *
 * @throws {ZodError} if the assembled spec fails validation (an out-of-range port,
 *   a malformed locator, a smuggled unknown key on the locator, an allowed
 *   relay not of the library's entry form).
 */
export function composeManagedExchangeFile(
  composition: ManagedExchangeFileComposition,
): ExchangeSpec {
  const { connection: locator, allowedRelays, ...document } = composition;
  const connection =
    locator.channel === MANAGED_SFTP_CHANNEL
      ? sftpConnectionWithoutCredential(locator)
      : connectionFromLocator(locator);
  return assembleExchangeSpec({
    ...document,
    connection:
      allowedRelays !== undefined && connection.channel === "webrtc"
        ? { ...connection, allowedRelays: [...allowedRelays] }
        : connection,
  });
}

/** The fields a caller supplies to create a new managed exchange record. The
 * `id` and `schemaVersion` are assigned by {@link buildManagedExchangeRecord};
 * the local policy and bookkeeping fields default to absent (the opt-in
 * policy). */
export interface NewManagedExchange {
  /** The operator's display label (validated to {@link MAX_LABEL_LENGTH}). */
  label: string;
  /** The composed exchange-file document (see
   * {@link composeManagedExchangeFile}). */
  exchangeFile: ExchangeSpec;
  /** This party's side of the partnership. Present exactly when the document's
   * connection is webrtc or the record runs over sftp (see
   * {@link ManagedExchangeRecord.side}). */
  side?: ManagedExchangeSide;
  /** The SFTP relay an sftp exchange's runs dial, beside its secret (see
   * {@link ManagedExchangeRecord.sftpRelayUrl}). */
  sftpRelayUrl?: string;
  /** The current rotated shared secret. Absent only for a configuration-only
   * record, which holds settings to edit and export and runs nothing here (see
   * {@link ManagedExchangeRecord.sharedSecret}). */
  sharedSecret?: string;
  /** A working-folder grant, when the operator has already taken one. */
  workingDirectoryHandle?: FileSystemDirectoryHandle;
  /** The max-token-age policy, when the operator opts in. */
  tokenMaxAgeDays?: number;
  /** The `expires` stamp, when a policy is already in force. */
  expires?: string;
  /** The agreed run schedule, when saved as recurring. */
  schedule?: ManagedExchangeSchedule;
  /** Prior run bookkeeping to retain. Set only by an import, which restores
   * the artifact's snapshot of `lastRun` so the first wake after an import reads the
   * same catch-up state the source had; a freshly-created record has no run yet. */
  lastRun?: ManagedExchangeLastRun;
  /** A standing condition to retain. Set only by an import, for the reason
   * `lastRun` is: an import that dropped one would be a way to clear a condition
   * only the operator, a re-invite, or a delete may clear. */
  standingCondition?: ManagedStandingCondition;
  /** The relay registrar the exchange registers at, set only by an import of
   * a backup or a command-line pair naming one. */
  relayRegistrar?: RelayRegistrar;
  /** An unconfirmed relay key registration, set only by an import of a backup
   * or a key file recording one, so the first run here retries it. */
  relayRegistrationPendingSince?: string;
  /** Why no run can confirm {@link relayRegistrationPendingSince}, set only by
   * a backup import holding it beside the marker. */
  relayRegistrationPendingReason?: ManagedRelayRegistrationPendingReason;
  /** The rotation history: the entry of the invitation's secret on a deposit
   * after a completed run, or the history a backup or key file holds on an
   * import. An empty history is stored as none. */
  rotationHistory?: ReadonlyArray<RotationHistoryEntry>;
  /** The exchange's own relays, where it has any. */
  ownRelay?: OwnRelay;
  /** `true` where the exchange uses the relay server a build offers switched
   * off. */
  defaultRelayOn?: boolean;
  /** The browser identity the exchange signs with, where it signs; absent
   * signs nothing. */
  signingIdentity?: ManagedSigningIdentityField;
}

/**
 * Build a complete {@link ManagedExchangeRecord} from the caller's fields: assign
 * a fresh `id` and the v14 `schemaVersion`, then validate the whole record through
 * the schema so the label cap, the credential-free document, and the secret
 * format are enforced at write. The optional local fields are attached only when
 * present, so an absent policy is an omitted key rather than an explicit
 * `undefined`; `standingCondition` is required, so it is always written, holding
 * {@link NO_STANDING_CONDITION} unless an import supplies one to retain, and
 * `heldAppUpdate` and `defaultRelayRefusal` hold {@link NO_HELD_APP_UPDATE}
 * and {@link NO_DEFAULT_RELAY_REFUSAL}: each is this device's alone.
 * `signingIdentity` holds {@link NO_SIGNING_IDENTITY} unless the caller names
 * one. The document and the own relay are new values, so a relay url the
 * stored record's read would keep is refused here, except for a backup's
 * (`relayUrls` of `"keep"`), whose record is kept with its runs held.
 *
 * @throws {ZodError} if the assembled record is invalid (an over-long label, a
 *   malformed secret, a document holding an `authentication` block, a relay
 *   url that is not valid).
 */
export function buildManagedExchangeRecord(
  fields: NewManagedExchange,
  relayUrls: "refuse" | "keep" = "refuse",
): ManagedExchangeRecord {
  const record = {
    schemaVersion: MANAGED_EXCHANGE_SCHEMA_VERSION,
    id: crypto.randomUUID(),
    label: fields.label,
    exchangeFile:
      relayUrls === "keep"
        ? fields.exchangeFile
        : ExchangeSpecSchema.parse(fields.exchangeFile),
    ...withoutUndefinedValues({
      side: fields.side,
      sftpRelayUrl: fields.sftpRelayUrl,
      sharedSecret: fields.sharedSecret,
      workingDirectoryHandle: fields.workingDirectoryHandle,
      tokenMaxAgeDays: fields.tokenMaxAgeDays,
      expires: fields.expires,
      schedule: fields.schedule,
      lastRun: fields.lastRun,
      relayRegistrar: fields.relayRegistrar,
      relayRegistrationPendingSince: fields.relayRegistrationPendingSince,
      relayRegistrationPendingReason: fields.relayRegistrationPendingReason,
      ownRelay:
        fields.ownRelay === undefined || relayUrls === "keep"
          ? fields.ownRelay
          : OwnRelaySchema.parse(fields.ownRelay),
    }),
    ...(fields.rotationHistory !== undefined &&
    fields.rotationHistory.length > 0
      ? { rotationHistory: fields.rotationHistory }
      : {}),
    ...(fields.defaultRelayOn === true ? { defaultRelayOn: true } : {}),
    standingCondition: fields.standingCondition ?? NO_STANDING_CONDITION,
    heldAppUpdate: NO_HELD_APP_UPDATE,
    defaultRelayRefusal: NO_DEFAULT_RELAY_REFUSAL,
    signingIdentity: fields.signingIdentity ?? NO_SIGNING_IDENTITY,
  };
  return parseManagedExchangeRecord(record);
}
