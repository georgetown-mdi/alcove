/**
 * The changes an operator makes in place to a saved exchange record: the local
 * edits and the working-folder grant.
 */

import { OwnRelaySchema } from "../transport/ownRelaySetting";

import {
  NO_SIGNING_IDENTITY,
  parseManagedExchangeRecord,
  setOrDelete,
} from "./managedExchangeRecord";
import {
  connectionWithAllowedRelays,
  connectionWithSignalingServer,
  recordWithSftpSettings,
} from "./managedRecordConnection";
import { deriveEditedExpiry } from "./managedTokenAgeEdit";

import type {
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
} from "./managedExchangeRecord";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { ManagedSftpSettings } from "./managedRecordConnection";
import type { OwnColumnSelection } from "@alcove/linkage-terms/metadata";
import type { OwnRelay } from "../transport/ownRelaySetting";
import type { WebRTCExchangeLocator } from "@alcove/exchange-file/exchangeFile";

/**
 * Apply a working-folder grant to a record, producing a validated new record with
 * only `workingDirectoryHandle` changed. A `FileSystemDirectoryHandle` sets (or
 * re-points) the grant; `null` drops it, which leaves no run of this exchange
 * able to read its input with nobody present. Field-scoped, separate from a
 * rotation or a local edit, so taking a folder grant cannot hold a stale secret
 * or a stale document back over a concurrent write. The input record is not
 * mutated.
 *
 * @throws {ZodError} if the resulting record is invalid.
 */
export function applyManagedExchangeWorkingDirectory(
  record: ManagedExchangeRecord,
  handle: FileSystemDirectoryHandle | null,
): ManagedExchangeRecord {
  const next: ManagedExchangeRecord = { ...record };
  setOrDelete(next, "workingDirectoryHandle", handle);
  return parseManagedExchangeRecord(next);
}

/** The local fields an operator may edit in place without a re-invite: the
 * display label, the run schedule, the max-token-age policy, and the six
 * per-party settings of the document that are not terms (its own-columns
 * choice, its matched-key choice, the columns it allows to be blank, its field
 * delimiter, its retention note, and its webrtc connection's allowed relays),
 * and the connection settings: its
 * coordination server, its own relays, and its use of this site's relay
 * server, or its SFTP relay and server. The agreed terms, the rest of the
 * connection, and the secret are not editable here: the columns this party
 * sends change in place through {@link applyManagedExchangeSentColumns} and
 * what is matched on through {@link applyManagedExchangeTermsChange}, while a
 * change of the identifier column is a new exchange. */
export interface ManagedExchangeLocalEdits {
  /** A new display label (validated to {@link MAX_LABEL_LENGTH}). */
  label?: string;
  /** A new run schedule, or `null` to drop it (revert to attended-only). */
  schedule?: ManagedExchangeSchedule | null;
  /** A new max-token-age policy, or `null` to drop it. */
  tokenMaxAgeDays?: number | null;
  /** A new `includeOwnColumns` for the document, or `null` to drop it. */
  includeOwnColumns?: OwnColumnSelection | null;
  /** `true` to set the document's `includeMatchingKey`, or `null` to drop it. */
  includeMatchingKey?: true | null;
  /** A new `allowedBlankColumns` for the document, or `null` to drop it. */
  allowedBlankColumns?: Array<string> | null;
  /** A new `csvDelimiter` for the document, or `null` to drop it (a comma). */
  csvDelimiter?: string | null;
  /** A new `retentionDisposition` for the document, or `null` to drop it. */
  retentionDisposition?: string | null;
  /** New allowed relays for the document's webrtc connection, or `null` to
   * drop them so its runs use every relay they list. */
  allowedRelays?: ReadonlyArray<string> | null;
  /** New own relays for the exchange, or `null` to drop them. */
  ownRelay?: OwnRelay | null;
  /** Whether the exchange uses the relay server a build offers switched
   * off. */
  defaultRelayOn?: boolean;
  /** A new coordination server for the document's webrtc connection, held
   * to the validation its runs apply. */
  signalingServer?: Pick<WebRTCExchangeLocator, "host" | "port" | "path">;
  /** New SFTP settings for an exchange that runs over SFTP. A new host or port
   * drops the server's confirmed key ({@link recordWithSftpSettings}). */
  sftpSettings?: ManagedSftpSettings;
  /** The fingerprint of the browser identity the exchange signs its receipts
   * with, or `null` to sign nothing ({@link signingWithIdentity}). */
  signingIdentity?: string | null;
}

/** Local edits, or what derives them from the record they are applied to: a
 * form writing one part of a field another window may have changed. */
export type ManagedExchangeLocalEditsSource =
  | ManagedExchangeLocalEdits
  | ((stored: ManagedExchangeRecord) => ManagedExchangeLocalEdits);

/** The edits `source` makes to `stored`. */
export function localEditsFor(
  source: ManagedExchangeLocalEditsSource,
  stored: ManagedExchangeRecord,
): ManagedExchangeLocalEdits {
  return typeof source === "function" ? source(stored) : source;
}

/**
 * The record fields a receipt-setting edit sets: the browser identity and a
 * `certificate` signing block, or, for `null`, no identity and a `none` block.
 * Either keeps the partner pin the signing block holds in any mode, so turning
 * signing off and on again checks the partner against the pin; a `none` block
 * with no pin to keep is left out.
 */
export function signingWithIdentity(
  exchangeFile: ExchangeSpec,
  fingerprint: string | null,
): Pick<ManagedExchangeRecord, "exchangeFile" | "signingIdentity"> {
  const { signing, ...rest } = exchangeFile;
  const pin = signing?.partnerFingerprint;
  const kept = pin !== undefined ? { partnerFingerprint: pin } : {};
  if (fingerprint === null)
    return {
      exchangeFile:
        pin === undefined
          ? rest
          : { ...rest, signing: { mode: "none", ...kept } },
      signingIdentity: NO_SIGNING_IDENTITY,
    };
  return {
    exchangeFile: { ...rest, signing: { mode: "certificate", ...kept } },
    signingIdentity: { kind: "browser", fingerprint },
  };
}

/** The edits that change the document rather than a record field. */
const LOCAL_DOCUMENT_EDIT_FIELDS = [
  "includeOwnColumns",
  "includeMatchingKey",
  "allowedBlankColumns",
  "csvDelimiter",
  "retentionDisposition",
] as const satisfies ReadonlyArray<
  keyof ManagedExchangeLocalEdits & keyof ExchangeSpec
>;

/**
 * Apply local edits to a record, producing a validated new record. Only the
 * label, schedule, max-token-age policy, the document's six per-party
 * settings, the connection settings, and the receipt setting update in place;
 * a `null` drops the corresponding optional field. The result is
 * re-validated through the schema, so an over-long label, a refused
 * delimiter, an allowed relay not of the library's entry form, or an
 * own-columns or matched-key choice on terms that cannot act on it is rejected
 * here exactly as at create or import. The input record is not mutated.
 *
 * An edit to `tokenMaxAgeDays` re-derives `expires` conservatively through
 * {@link deriveEditedExpiry}: a shorter policy recomputes the bound from the
 * reconstructed advance anchor, a longer one keeps the current bound (it takes
 * effect only at the next rotation), an added policy stamps `now + days`, and a
 * cleared policy keeps the bound until the next rotation. The rule never moves
 * `expires` later, so an edit cannot stretch a stored credential's life without a
 * rotation (see {@link ./managedTokenAgeEdit.ts}). `now` is the anchor for an
 * added policy; default `Date.now()` for callers that do not inject a clock. An
 * edit that leaves `tokenMaxAgeDays` absent or equal to the stored policy (`null`
 * equal to no policy) leaves `expires` untouched.
 *
 * @throws {ZodError} if the edited record is invalid.
 * @throws {Error} if `allowedRelays` or `signalingServer` is edited on a
 *   connection other than webrtc, `sftpSettings` on an exchange that does not
 *   run over SFTP here, or `signalingServer` or `sftpSettings` names a server a
 *   run would refuse.
 */
export function applyManagedExchangeLocalEdits(
  record: ManagedExchangeRecord,
  edits: ManagedExchangeLocalEdits,
  now: number = Date.now(),
): ManagedExchangeRecord {
  const next: ManagedExchangeRecord = { ...record };
  if (edits.label !== undefined) next.label = edits.label;
  setOrDelete(next, "schedule", edits.schedule);
  if (edits.allowedRelays !== undefined)
    next.exchangeFile = {
      ...next.exchangeFile,
      connection: connectionWithAllowedRelays(
        next.exchangeFile.connection,
        edits.allowedRelays,
      ),
    };
  if (edits.signalingServer !== undefined)
    next.exchangeFile = {
      ...next.exchangeFile,
      connection: connectionWithSignalingServer(
        next.exchangeFile.connection,
        edits.signalingServer,
      ),
    };
  if (edits.sftpSettings !== undefined)
    Object.assign(next, recordWithSftpSettings(next, edits.sftpSettings));
  if (edits.signingIdentity !== undefined)
    Object.assign(
      next,
      signingWithIdentity(next.exchangeFile, edits.signingIdentity),
    );
  setOrDelete(
    next,
    "ownRelay",
    edits.ownRelay === undefined || edits.ownRelay === null
      ? edits.ownRelay
      : OwnRelaySchema.parse(edits.ownRelay),
  );
  if (edits.defaultRelayOn === true) next.defaultRelayOn = true;
  else if (edits.defaultRelayOn === false) delete next.defaultRelayOn;
  if (LOCAL_DOCUMENT_EDIT_FIELDS.some((field) => edits[field] !== undefined)) {
    const exchangeFile: ExchangeSpec = { ...next.exchangeFile };
    for (const field of LOCAL_DOCUMENT_EDIT_FIELDS)
      setOrDelete(exchangeFile, field, edits[field]);
    next.exchangeFile = exchangeFile;
  }
  // An edit restating the stored policy, `null` for none, re-derives nothing.
  if (
    edits.tokenMaxAgeDays !== undefined &&
    (edits.tokenMaxAgeDays ?? undefined) !== record.tokenMaxAgeDays
  ) {
    setOrDelete(next, "tokenMaxAgeDays", edits.tokenMaxAgeDays);
    // `expires` bounds the stored secret, so a record holding none takes the
    // policy alone: the bound is stamped by the run that gives it a secret.
    if (record.sharedSecret !== undefined)
      setOrDelete(
        next,
        "expires",
        deriveEditedExpiry(record, edits.tokenMaxAgeDays, now),
      );
  }
  return parseManagedExchangeRecord(next);
}
