/**
 * Reading a fresh invitation the partner sent against the acceptor-side
 * record it is meant for (docs/MANAGED_EXCHANGE.md, "Recovery: fast
 * re-invite"). The record takes the invitation's setup secret, and its
 * `expires`, only where the invitation is for this exchange: an endpoint on
 * the record's channel, an inviter that does not keep the exchange files,
 * terms the record's runs would accept without a terms change. An invitation
 * whose inviter keeps the files is refused, since the accept page refuses it
 * too; any other invitation is a new exchange, accepted on the accept page.
 *
 * Its signing fingerprint becomes the record's partner signing pin where the
 * record holds none ({@link heldPartnerFingerprint}). One other than the
 * fingerprint the record holds replaces it only once the operator confirmed
 * that change; until then the reading asks for the confirmation and nothing
 * is written. An invitation stating no fingerprint leaves the pin as it is,
 * so a run still refuses a partner signing with another identity. On sftp
 * nothing else of the invitation reaches the record: the record's own
 * connection, host-key pin, SFTP relay, client key and schedule are kept, and
 * where the invitation names another server, directory or relay the reading
 * says so for the page to show. On webrtc the record also takes the
 * invitation's coordination server and relay, as an accept of it stores
 * them, and the reading says which of the two differ from the record's.
 *
 * Pure: the decode, the lock, the check that the invitation's secret is not
 * one the record holds or retired, and the store write are the driver's
 * (./managedReinviteAcceptDriver.ts).
 */

import { compareTerms, isInvitationExpired } from "@alcove/core";

import {
  heldPartnerFingerprint,
  managedSftpRunTarget,
  storesPartnerPin,
} from "./managedExchangeRecord";
import { freshSetupSecretRotation } from "./managedReinvite";

import type {
  InvitationToken,
  SFTPEndpoint,
  WebRTCEndpoint,
} from "@alcove/core";
import type {
  ManagedExchangeAcceptedReinviteRotation,
  RunnableManagedExchangeRecord,
} from "./managedExchangeRecord";
import type { ManagedReinviteCheckedTerms } from "./managedExchangeStore";

/** Why an invitation is not taken into the record but accepted as a new
 * exchange: it names another channel, or its terms differ from the
 * record's. */
export type PartnerReinviteNewExchangeReason = "channel" | "terms";

/** A change of the partner's signing fingerprint an invitation asks for:
 * the fingerprint the record holds and the other one the invitation
 * states. */
export interface PartnerSigningChange {
  held: string;
  stated: string;
}

/** A change of the partner's signing fingerprint to confirm, with whether
 * taking it stores a pin: `false` where the document signs nothing, so the
 * stated fingerprint is only kept for comparison. */
export type PartnerSigningChangeToConfirm = PartnerSigningChange & {
  storesPin: boolean;
};

/** What becomes of the partner signing pin when an invitation is taken:
 * replaced by the invitation's after a confirmed change, kept because
 * the invitation states none, or, after a confirmed change on a document
 * that signs nothing, compared: no pin is stored and the stated fingerprint
 * is only kept to compare. Absent, the invitation states the pin already on
 * file, or the record held none. */
export type PartnerPinOutcome = "replaced" | "kept" | "compared";

/**
 * Whether `record`'s runs check a partner signing pin: it signs in
 * certificate mode and holds one. Only then does the pre-take note's claim
 * hold; an invitation stating no fingerprint leaves a pin as it is in either
 * mode.
 */
export function holdsPartnerSigningPin(
  record: Pick<RunnableManagedExchangeRecord, "exchangeFile">,
): boolean {
  const signing = record.exchangeFile.signing;
  return (
    signing?.mode === "certificate" && signing.partnerFingerprint !== undefined
  );
}

/** A connection setting the invitation names differently from the record,
 * which the record keeps. */
export type PartnerReinviteKeptSetting = "server" | "folder" | "relay";

/** A webrtc connection setting the invitation names differently from the
 * record, which the record takes from the invitation: its coordination
 * server, or the relay it names. */
export type PartnerReinviteTakenSetting = "server" | "relay";

/** What a fresh invitation from the partner comes to on an acceptor-side SFTP
 * record. */
export type PartnerReinviteReading =
  | {
      kind: "takes";
      /** The record write: the invitation's secret, the record's bound, and
       * what becomes of the partner signing pin. */
      rotation: ManagedExchangeAcceptedReinviteRotation;
      /** What the write does to a partner signing pin the record holds. */
      partnerPin?: PartnerPinOutcome;
      /** The record's terms the invitation was checked against, which the
       * write requires the stored record to still hold. */
      checkedTerms: ManagedReinviteCheckedTerms;
      /** The settings the invitation names differently, which the record
       * keeps. */
      keptSettings: ReadonlyArray<PartnerReinviteKeptSetting>;
      /** The settings the invitation names differently, which the record
       * takes from it. */
      takenSettings: ReadonlyArray<PartnerReinviteTakenSetting>;
    }
  | ({ kind: "signing-change" } & PartnerSigningChangeToConfirm)
  | { kind: "new-exchange"; reason: PartnerReinviteNewExchangeReason }
  | { kind: "retained-files" }
  | { kind: "expired" };

/** The parts of `record`'s document an invitation is checked against. */
function checkedTermsOf(
  record: RunnableManagedExchangeRecord,
): ManagedReinviteCheckedTerms {
  const { linkageTerms, expectedPartnerDeduplicate } = record.exchangeFile;
  return {
    linkageTerms,
    ...(expectedPartnerDeduplicate !== undefined
      ? { expectedPartnerDeduplicate }
      : {}),
  };
}

/**
 * Whether `token` is for `record` as {@link readPartnerReinvite} reads it
 * before its expiry, retained files and signing fingerprint: its endpoint is
 * on the record's channel and the record's runs would take its terms without
 * a terms change. The accept page finds the saved exchanges it offers an
 * opened invitation to by this.
 */
export function partnerReinviteMatchesRecord(
  record: RunnableManagedExchangeRecord,
  token: Pick<InvitationToken, "connectionEndpoint" | "linkageTerms">,
): boolean {
  return (
    token.connectionEndpoint?.channel ===
      record.exchangeFile.connection.channel &&
    termsMatchRecord(checkedTermsOf(record), token.linkageTerms)
  );
}

/**
 * Whether the record's runs would take `inviterTerms` without a terms change:
 * core's comparison of the record's own terms, `checked`, against the
 * inviter's finds no difference it refuses on, the partner's `deduplicate`
 * held to the one the record expects.
 */
function termsMatchRecord(
  checked: ManagedReinviteCheckedTerms,
  inviterTerms: InvitationToken["linkageTerms"],
): boolean {
  const { linkageTerms, expectedPartnerDeduplicate } = checked;
  const comparison = compareTerms(
    linkageTerms,
    inviterTerms,
    expectedPartnerDeduplicate !== undefined
      ? { partnerDeduplicate: expectedPartnerDeduplicate }
      : {},
  );
  return (
    comparison.otherTermDifferences.length === 0 &&
    comparison.sentMessage === undefined &&
    comparison.receivedMessage === undefined &&
    comparison.partnerDeduplicateMessage === undefined
  );
}

/** The settings `endpoint` names differently from the record's own, in the
 * order the page lists them. */
function keptSettingsAgainst(
  record: RunnableManagedExchangeRecord,
  endpoint: SFTPEndpoint,
): Array<PartnerReinviteKeptSetting> {
  const target = managedSftpRunTarget(record);
  if (target === undefined) return [];
  const { server } = target.connection;
  const kept: Array<PartnerReinviteKeptSetting> = [];
  if (endpoint.host !== server.host || endpoint.port !== server.port)
    kept.push("server");
  if (
    endpoint.path !== server.path ||
    endpoint.inboundPath !== server.outboundPath ||
    endpoint.outboundPath !== server.inboundPath
  )
    kept.push("folder");
  if (endpoint.relayUrl !== undefined && endpoint.relayUrl !== target.relayUrl)
    kept.push("relay");
  return kept;
}

/** The webrtc settings `endpoint` names differently from the record's
 * connection, which the take replaces, in the order the page lists them. */
function takenSettingsAgainst(
  record: RunnableManagedExchangeRecord,
  endpoint: WebRTCEndpoint,
): Array<PartnerReinviteTakenSetting> {
  const { connection } = record.exchangeFile;
  if (connection.channel !== "webrtc") return [];
  const { server } = connection;
  const taken: Array<PartnerReinviteTakenSetting> = [];
  if (
    endpoint.host !== server.host ||
    endpoint.port !== server.port ||
    endpoint.path !== server.path
  )
    taken.push("server");
  if (
    JSON.stringify(endpoint.relay) !==
    JSON.stringify(connection.invitationRelay)
  )
    taken.push("relay");
  return taken;
}

/**
 * The pin fields of the rotation taking an invitation that states `stated`
 * into `record`, or the change to confirm where `stated` differs from the
 * fingerprint the record holds and `confirmed` is not that very change.
 */
function partnerPinRotation(
  record: RunnableManagedExchangeRecord,
  stated: string | undefined,
  confirmed: PartnerSigningChange | undefined,
):
  | {
      fields: Pick<
        ManagedExchangeAcceptedReinviteRotation,
        "partnerSigningFingerprint" | "replacesPartnerSigningFingerprint"
      >;
      outcome?: PartnerPinOutcome;
    }
  | { change: PartnerSigningChangeToConfirm } {
  const pinned = record.exchangeFile.signing?.partnerFingerprint;
  const held = heldPartnerFingerprint(record);
  if (stated === undefined)
    return pinned === undefined
      ? { fields: {} }
      : { fields: {}, outcome: "kept" };
  if (held === undefined || held === stated)
    return {
      fields: stated === pinned ? {} : { partnerSigningFingerprint: stated },
    };
  const storesPin = storesPartnerPin(record.exchangeFile.signing);
  if (confirmed?.held !== held || confirmed.stated !== stated)
    return { change: { held, stated, storesPin } };
  return {
    fields: {
      partnerSigningFingerprint: stated,
      replacesPartnerSigningFingerprint: held,
    },
    outcome: storesPin ? "replaced" : "compared",
  };
}

/**
 * Read `token` against `record`, an acceptor-side record that runs here
 * (`takesPartnerInvitationInPlace`, ./managedExchangeRecord.ts), at `now`:
 * expired, a new exchange, refused for the files its inviter keeps, a change
 * of the partner's signing fingerprint to confirm, or taken, with the
 * rotation the record writes. `confirmedSigningChange` is the change the
 * operator confirmed; only that exact change is taken. An expired invitation
 * is refused before anything else is read.
 *
 * @throws {RangeError} if the record's max-age policy stamps an expiry
 *   outside the representable range.
 */
export function readPartnerReinvite(
  record: RunnableManagedExchangeRecord,
  token: InvitationToken,
  now: number,
  confirmedSigningChange?: PartnerSigningChange,
): PartnerReinviteReading {
  if (isInvitationExpired(token.expires, new Date(now)))
    return { kind: "expired" };
  const endpoint = token.connectionEndpoint;
  if (
    endpoint === undefined ||
    endpoint.channel !== record.exchangeFile.connection.channel ||
    endpoint.channel === "filedrop"
  )
    return { kind: "new-exchange", reason: "channel" };
  if (token.inviterRetainsFiles === true) return { kind: "retained-files" };
  const checkedTerms = checkedTermsOf(record);
  if (!termsMatchRecord(checkedTerms, token.linkageTerms))
    return { kind: "new-exchange", reason: "terms" };
  const pin = partnerPinRotation(
    record,
    token.inviterSigningFingerprint,
    confirmedSigningChange,
  );
  if ("change" in pin) return { kind: "signing-change", ...pin.change };
  return {
    kind: "takes",
    rotation: {
      ...freshSetupSecretRotation(
        token.sharedSecret,
        token.expires,
        record.tokenMaxAgeDays,
        now,
      ),
      ...pin.fields,
      ...(endpoint.channel === "webrtc" ? { webrtcEndpoint: endpoint } : {}),
    },
    ...(pin.outcome !== undefined ? { partnerPin: pin.outcome } : {}),
    checkedTerms,
    keptSettings:
      endpoint.channel === "sftp" ? keptSettingsAgainst(record, endpoint) : [],
    takenSettings:
      endpoint.channel === "webrtc"
        ? takenSettingsAgainst(record, endpoint)
        : [],
  };
}
