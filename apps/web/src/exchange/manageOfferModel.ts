/**
 * The "manage this exchange" offer made at invite creation (the inviter) and at
 * accept (the acceptor): it composes the fields a managed-exchange deposit
 * needs from what each completion screen already has, runs the deposit
 * ({@link depositOffer}), derives the offer's copy, and keeps the offer's
 * progress value.
 *
 * Deposit shape and composition rules: docs/spec/MANAGED_EXCHANGE_RECORD.md,
 * "Record shape". Declining leaves no record, so a caller that declines never
 * composes.
 */

import {
  deriveHistoryVerifier,
  pruneRotationHistory,
} from "@alcove/session/rotationHistory";
import { MAX_TEXT_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";
import { MAX_TOKEN_MAX_AGE_DAYS } from "@alcove/connection-settings/connection";

import {
  RETENTION_NOTE_PROBLEM,
  inactivityCadenceNote,
} from "@psi/receiptsModel";
import {
  refusedColumnNames,
  savedExchangeColumnRefusalAlert,
} from "@psi/columnNames";
import { NOTE_CONTROL_CHAR_PATTERN } from "@alcove/console-job-api/intentSchemas";
import { createManagedExchange } from "@psi/managed/managedExchangeStore";
import { maxAgeDaysError } from "@psi/tokenMaxAge";
import { whenDiagnostic } from "@utils/diagnostics";

import {
  MAX_LABEL_LENGTH,
  parseStoredInstant,
} from "@psi/managed/managedExchangeRecord";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { rotationWriteBack } from "@psi/managed/managedRunRotate";
import { storableSftpCredential } from "@psi/managed/managedSftpCredential";

import { turnTokenSave, turnTokenToSave } from "./oneOffTurnKey";

import type {
  InvitationToken,
  WebRTCEndpoint,
} from "@alcove/exchange-file/invitation";
import type { AlertContent } from "@components/csvIntake";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { ManagedExchangeSide } from "@psi/managed/managedExchangeRecord";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { OwnRelay } from "@psi/transport/ownRelaySetting";
import type { PersonSshCredential } from "@psi/transport/browserSsh/browserSshClient";
import type { RotationHistoryEntry } from "@alcove/session/rotationHistory";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import type { WebRTCExchangeLocator } from "@alcove/exchange-file/exchangeFile";

/** The deposit's progress, driven by the host that owns the store write. */
export type ManageOfferStatus = "idle" | "depositing" | "deposited" | "error";

/** What a save does with the API token of the Cloudflare TURN key the
 * exchange's runs use: stores it, or stores none because the page no longer
 * holds it. */
export type TurnTokenSave = "stored" | "not-held";

/**
 * The offer's whole host-held state. A refusal is representable only beside
 * `error`, so a reset cannot clear the progress and leave a refusal disabling
 * the deposit with nothing on screen to explain it. `turnToken` is what the
 * save under way or landed does with the token, and `signInSaved` whether it
 * stores the SFTP sign-in, which the page drops after the save took it.
 */
export type ManageOfferState =
  | {
      status: "idle";
      refusal?: undefined;
      turnToken?: undefined;
      signInSaved?: undefined;
    }
  | {
      status: "depositing" | "deposited";
      refusal?: undefined;
      turnToken?: TurnTokenSave;
      signInSaved?: boolean;
    }
  | {
      status: "error";
      refusal?: AlertContent;
      turnToken?: undefined;
      signInSaved?: undefined;
    };

/** The offer's state before any deposit, and the value every path that abandons
 * or restarts an exchange resets to. */
export const MANAGE_OFFER_IDLE: ManageOfferState = { status: "idle" };

/**
 * The credential-free {@link WebRTCExchangeLocator} the managed record's
 * connection block is composed from, out of the invitation's webrtc endpoint
 * (docs/spec/MANAGED_EXCHANGE_RECORD.md, "The connection block:
 * credential-free by composition"). An absent optional is dropped, since the
 * composer's strict parse rejects `undefined`; the relay is kept so a
 * scheduled re-run uses the relay the invitation named.
 */
export function webrtcLocatorFromEndpoint(
  endpoint: WebRTCEndpoint,
): WebRTCExchangeLocator {
  return {
    channel: "webrtc",
    host: endpoint.host,
    ...(endpoint.port !== undefined ? { port: endpoint.port } : {}),
    ...(endpoint.path !== undefined ? { path: endpoint.path } : {}),
    ...(endpoint.relay !== undefined ? { relay: endpoint.relay } : {}),
  };
}

/** The record schema's label cap, re-exported for the offer component. */
export { MAX_LABEL_LENGTH };

/** The record schema's max-token-age cap in days, re-exported for the offer
 * component. */
export { MAX_TOKEN_MAX_AGE_DAYS };

/** This party's exchange-file document minus the connection, which is supplied
 * separately as a webrtc locator. */
export interface ManagedExchangeDocumentParts {
  /**
   * This party's side, and the deposit's one statement of it:
   * {@link buildManagedDeposit} records this same value as the record's `side`,
   * so a deposit cannot store one side with the other side's document.
   */
  side: ManagedExchangeSide;
  /** This party's linkage terms -- the inviter's minted terms, or the acceptor's
   * derived perspective (identity replaced, output/payload mirrored). */
  linkageTerms: ExchangeSpec["linkageTerms"];
  /** This party's edited column metadata, when authored. */
  metadata?: Metadata;
  /** This party's per-party standardization, when authored. */
  standardization?: Standardization;
  /**
   * The acceptor's record of the invitation's `linkageTerms.deduplicate`, so a
   * managed re-run refuses an inviter presenting anything else, as the CLI
   * accept persists it. The inviter omits it.
   */
  expectedPartnerDeduplicate?: boolean;
  /** This party's own-columns output choice from the mint, kept verbatim. */
  includeOwnColumns?: ExchangeSpec["includeOwnColumns"];
  /** This party's matched-key output choice from the mint, kept verbatim. */
  includeMatchingKey?: ExchangeSpec["includeMatchingKey"];
  /** The columns this party allowed to be blank, kept verbatim. */
  allowedBlankColumns?: ExchangeSpec["allowedBlankColumns"];
  /** The field delimiter this party's file was read by at the file step, kept
   * verbatim; absent where the operator left it to detection. */
  csvDelimiter?: ExchangeSpec["csvDelimiter"];
  /** This party's retention note, never sent; absent where the operator wrote
   * none. */
  retentionDisposition?: ExchangeSpec["retentionDisposition"];
}

/**
 * Compose this party's persisted exchange-file document from its parts, the
 * credential-free webrtc locator, and the relays its runs may use, which the
 * connection holds as its `allowedRelays` where given. A partner fingerprint
 * adds a `certificate` signing block pinning it.
 * `expectedPartnerDeduplicate` is copied verbatim, never re-derived; `false`
 * is preserved and only an absent field is omitted.
 *
 * @throws {ZodError} if the assembled document fails schema validation (a
 *   malformed locator, an out-of-range port).
 */
export function composeManagedDocument(
  parts: ManagedExchangeDocumentParts,
  connection: WebRTCExchangeLocator | SFTPConnectionConfig,
  allowedRelays?: ReadonlyArray<string>,
  partnerSigningFingerprint?: string,
): ExchangeSpec {
  return composeManagedExchangeFile({
    connection,
    ...(allowedRelays !== undefined ? { allowedRelays } : {}),
    ...(partnerSigningFingerprint !== undefined
      ? {
          signing: {
            mode: "certificate",
            partnerFingerprint: partnerSigningFingerprint,
          },
        }
      : {}),
    linkageTerms: parts.linkageTerms,
    ...(parts.metadata !== undefined ? { metadata: parts.metadata } : {}),
    ...(parts.standardization !== undefined
      ? { standardization: parts.standardization }
      : {}),
    ...(parts.expectedPartnerDeduplicate !== undefined
      ? { expectedPartnerDeduplicate: parts.expectedPartnerDeduplicate }
      : {}),
    ...(parts.includeOwnColumns !== undefined
      ? { includeOwnColumns: parts.includeOwnColumns }
      : {}),
    ...(parts.includeMatchingKey !== undefined
      ? { includeMatchingKey: parts.includeMatchingKey }
      : {}),
    ...(parts.allowedBlankColumns !== undefined
      ? { allowedBlankColumns: parts.allowedBlankColumns }
      : {}),
    ...(parts.csvDelimiter !== undefined
      ? { csvDelimiter: parts.csvDelimiter }
      : {}),
    ...(parts.retentionDisposition !== undefined
      ? { retentionDisposition: parts.retentionDisposition }
      : {}),
  });
}

/** The operator's choices on the manage offer. The schedule is set later, on
 * the exchange's own page (see {@link ../recurring/scheduleEntryModel.ts}). */
export interface ManageOfferChoices {
  /** The operator-supplied display label for the partnership. */
  label: string;
  /** The opt-in max-token-age policy in whole days; `undefined` is no bound. */
  tokenMaxAgeDays?: number;
  /** The retention note as {@link retentionNoteValue} resolves it. */
  retentionDisposition?: string;
  /** Whether to store what the SFTP run signed in with for later runs. Absent
   * where the offer did not ask. */
  keepSftpSignIn?: boolean;
}

/** Everything a completion screen supplies to turn the offer into a deposit. */
export interface ManagedDepositInputs {
  /** This party's document parts, including its `side`. */
  documentParts: ManagedExchangeDocumentParts;
  /** The locator the document's connection block is composed from: the
   * invitation's webrtc endpoint, or the SFTP connection the run signed in
   * over, with the server key it checked and no credential. */
  connection: WebRTCExchangeLocator | SFTPConnectionConfig;
  /** The SFTP relay the run dialed, which later runs dial; present exactly
   * beside an SFTP connection. */
  sftpRelayUrl?: string;
  /** The list the exchange's own run used, which the record keeps as its own:
   * the list committed on the review of the invitation this browser accepted
   * or created; `undefined` where none was set. */
  allowedRelays: ReadonlyArray<string> | undefined;
  /** The own relays the exchange's own run listed, which the record keeps as
   * its own; absent where it listed none. */
  ownRelay?: OwnRelay;
  /** Whether the exchange's own run used the relay server the build offers
   * switched off, which the record keeps. */
  defaultRelayOn?: boolean;
  /** The next shared secret the completed run's terms exchange derived, stored
   * as the record's live secret. */
  rotatedSecret: string;
  /** The history entry of the invitation's secret, which the completed run
   * retired ({@link invitationHistoryEntry}). */
  retiredInvitationSecret: RotationHistoryEntry;
  /** The operator's label, opt-in max-age policy, and retention note. */
  choices: ManageOfferChoices;
  /** The two certificate fingerprints a signed run's receipt is signed under:
   * the identity this browser signed with, which the record signs its later
   * runs with, and the partner's, which it pins. Absent where the run signed
   * nothing. */
  signing?: { ownFingerprint: string; partnerFingerprint: string };
}

/**
 * Assemble the {@link NewManagedExchange} fields a deposit persists, composing
 * the document here so the record's `side` comes from the same parts. The label
 * is stored verbatim; the record schema enforces its cap at the store write.
 * Opting into a max-age policy stamps `expires` through
 * {@link rotationWriteBack}; opting out leaves both fields absent
 * (docs/spec/MANAGED_EXCHANGE_RECORD.md, the `expires` row). A signed run's
 * deposit keeps its signing: a `certificate` signing block pinning the
 * partner's fingerprint, and the identity this browser signed with. The
 * rotation history holds the invitation's secret, pruned at `now` as a run's
 * rotation write prunes the secret it retires, so an invitation already past
 * its `expires` leaves none.
 *
 * @param now The instant the max-age stamp counts from, and the history is
 *   pruned at.
 * @throws {RangeError} (from {@link rotationWriteBack}) if `tokenMaxAgeDays` is
 *   not a positive integer or stamps an expiry outside the representable range.
 * @throws {ZodError} (from {@link composeManagedDocument}) if the composed
 *   document fails schema validation.
 */
export function buildManagedDeposit(
  inputs: ManagedDepositInputs,
  now: number,
): NewManagedExchange {
  const { tokenMaxAgeDays } = inputs.choices;
  const stamp = rotationWriteBack(inputs.rotatedSecret, tokenMaxAgeDays, now);
  const rotationHistory = pruneRotationHistory(
    [inputs.retiredInvitationSecret],
    now,
    parseStoredInstant,
  );
  return {
    label: inputs.choices.label,
    exchangeFile: composeManagedDocument(
      {
        ...inputs.documentParts,
        ...(inputs.choices.retentionDisposition !== undefined
          ? { retentionDisposition: inputs.choices.retentionDisposition }
          : {}),
      },
      inputs.connection,
      inputs.allowedRelays,
      inputs.signing?.partnerFingerprint,
    ),
    side: inputs.documentParts.side,
    sharedSecret: inputs.rotatedSecret,
    ...(inputs.sftpRelayUrl !== undefined
      ? { sftpRelayUrl: inputs.sftpRelayUrl }
      : {}),
    ...(inputs.ownRelay !== undefined ? { ownRelay: inputs.ownRelay } : {}),
    ...(inputs.defaultRelayOn === true ? { defaultRelayOn: true } : {}),
    ...(tokenMaxAgeDays !== undefined ? { tokenMaxAgeDays } : {}),
    ...(stamp.expires !== null ? { expires: stamp.expires } : {}),
    ...(rotationHistory.length > 0 ? { rotationHistory } : {}),
    ...(inputs.signing !== undefined
      ? {
          signingIdentity: {
            kind: "browser",
            fingerprint: inputs.signing.ownFingerprint,
          },
        }
      : {}),
  };
}

/**
 * The rotation-history entry of an invitation's secret, which the run that
 * used it retired: its {@link deriveHistoryVerifier} value and the
 * invitation's own `expires`, the entry a run's rotation write records for
 * the secret it replaces.
 */
export async function invitationHistoryEntry(
  invitation: Pick<InvitationToken, "sharedSecret" | "expires">,
): Promise<RotationHistoryEntry> {
  return {
    verifier: await deriveHistoryVerifier(invitation.sharedSecret),
    ...(invitation.expires !== undefined
      ? { expires: invitation.expires }
      : {}),
  };
}

/** The connection a deposit keeps and the relays its later runs use: a WebRTC
 * exchange's own relay settings, or an SFTP exchange's relay with none. */
export type DepositedConnection = Pick<
  ManagedDepositInputs,
  | "connection"
  | "sftpRelayUrl"
  | "allowedRelays"
  | "ownRelay"
  | "defaultRelayOn"
>;

/** What a deposit reports to the screen that offers it. */
export type ManageOfferAction =
  | {
      type: "manage-offer-started" | "manage-offer-deposited";
      turnToken?: TurnTokenSave;
      signInSaved?: boolean;
    }
  | { type: "manage-offer-failed"; refusal?: AlertContent };

/** What a completion screen hands {@link depositOffer}. */
export interface OfferedDeposit {
  /** The relay settings the finished run used. */
  runSettings: Parameters<typeof turnTokenSave>[0];
  /** The API token as typed for the run's TURN key. */
  typedToken: string;
  /** What the SFTP run signed in with, where the page still holds it. */
  signedInWith?: PersonSshCredential | undefined;
  /** The invitation whose secret the run retired. */
  invitation: Parameters<typeof invitationHistoryEntry>[0];
  /** The document's column metadata, which names the column a refused document
   * was refused for. */
  metadata: Metadata | undefined;
  /** This party's document and connection. A throw here fails the deposit as a
   * refused store write does. */
  compose: () => DepositedConnection &
    Pick<ManagedDepositInputs, "documentParts">;
  rotatedSecret: string;
  choices: ManageOfferChoices;
  /** The finished run's receipt, where it signed one. */
  receipt: ManagedDepositInputs["signing"];
}

/**
 * Deposit a managed-exchange record for a finished exchange, reporting its
 * progress as it goes. Never rejects: a failure is reported as
 * `manage-offer-failed`, and outside diagnostic mode its log holds only the
 * error's name.
 */
export async function depositOffer(
  offered: OfferedDeposit,
  report: (action: ManageOfferAction) => void,
): Promise<void> {
  const { typedToken, choices, rotatedSecret, receipt } = offered;
  const turnToken = turnTokenSave(offered.runSettings, typedToken);
  const keptSignIn =
    choices.keepSftpSignIn === true ? offered.signedInWith : undefined;
  const saves = {
    ...(turnToken !== undefined && { turnToken }),
    ...(keptSignIn !== undefined && { signInSaved: true }),
  };
  report({ type: "manage-offer-started", ...saves });
  try {
    const composed = offered.compose();
    const retiredInvitationSecret = await invitationHistoryEntry(
      offered.invitation,
    );
    await createManagedExchange(
      buildManagedDeposit(
        {
          ...composed,
          rotatedSecret,
          retiredInvitationSecret,
          choices,
          ...(receipt !== undefined
            ? {
                signing: {
                  ownFingerprint: receipt.ownFingerprint,
                  partnerFingerprint: receipt.partnerFingerprint,
                },
              }
            : {}),
        },
        Date.now(),
      ),
      turnTokenToSave(composed, typedToken),
      keptSignIn && storableSftpCredential(keptSignIn),
    );
    report({ type: "manage-offer-deposited", ...saves });
  } catch (error) {
    console.error(
      "managed exchange deposit failed:",
      error instanceof Error ? error.name : typeof error,
    );
    whenDiagnostic(() =>
      console.error("managed exchange deposit failed (detail):", error),
    );
    // The alert names the column out of the document's own metadata, which is
    // what the refused parse read; a failure no column explains leaves the
    // generic copy standing.
    const refused = refusedColumnNames(offered.metadata);
    report({
      type: "manage-offer-failed",
      ...(refused.length > 0
        ? { refusal: savedExchangeColumnRefusalAlert(refused) }
        : {}),
    });
  }
}

/** Whether the label is within the cap the deposit enforces, so a component can
 * gate its action without catching the schema's throw. An empty label is
 * permitted. */
export function labelWithinCap(label: string): boolean {
  return label.length <= MAX_LABEL_LENGTH;
}

/** The opted-in max-age field's validation, re-exported for the offer
 * component. */
export { maxAgeDaysError };

/**
 * The cadence line shown when the operator sets a max-age policy, or
 * `undefined` when none is set (docs/MANAGED_EXCHANGE.md, "Expiry is its own
 * state, never routed through attack framing").
 */
export function maxAgeCadenceNote(
  tokenMaxAgeDays: number | undefined,
): string | undefined {
  if (tokenMaxAgeDays === undefined) return undefined;
  return inactivityCadenceNote(tokenMaxAgeDays);
}

/** The operator guidance for the label field (docs/SECURITY_DESIGN.md,
 * "Metadata at rest: presence and shape"). */
export const LABEL_GUIDANCE =
  "A name for this exchange. It is never sent to your partner, but it appears in results and backup file names, and in notifications.";

/** The problem a retention note holding a control character reports. */
export const RETENTION_NOTE_CONTROL_CHARACTER_PROBLEM =
  "The retention note must not contain a control character (a NUL or an " +
  "ESC, for instance). A tab, a line break, or a carriage return is fine.";

/**
 * The field error for a retention note as typed, or `undefined` where it can be
 * saved. The length bound is the exchange document's; the control-character
 * rule is the console's, so a note one app accepts the other does too.
 */
export function retentionNoteError(note: string): string | undefined {
  const trimmed = note.trim();
  if (trimmed.length > MAX_TEXT_LENGTH) return RETENTION_NOTE_PROBLEM;
  if (NOTE_CONTROL_CHAR_PATTERN.test(trimmed))
    return RETENTION_NOTE_CONTROL_CHARACTER_PROBLEM;
  return undefined;
}

/** The retention note a document holds for the note as typed: trimmed, and
 * `undefined` where nothing is left. */
export function retentionNoteValue(note: string): string | undefined {
  const trimmed = note.trim();
  return trimmed === "" ? undefined : trimmed;
}
