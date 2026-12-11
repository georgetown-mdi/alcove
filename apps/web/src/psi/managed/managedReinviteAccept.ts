/**
 * Reading a fresh invitation the partner sent against the acceptor-side SFTP
 * record it is meant for (docs/MANAGED_EXCHANGE.md, "Recovery: fast
 * re-invite"). The record takes the invitation's setup secret, and its
 * `expires`, only where the invitation is for this exchange: an sftp
 * endpoint, an inviter that does not keep the exchange files, terms the
 * record's runs would accept without a terms change, and no inviter signing
 * fingerprint other than the one the record pins. An invitation whose inviter
 * keeps the files is refused, since the accept page refuses it too; any other
 * invitation is a new exchange, accepted on the accept page.
 *
 * Its signing fingerprint becomes the record's partner signing pin where the
 * record pins none. Nothing else of the invitation reaches the record: the
 * record's own connection, host-key pin, SFTP relay, client key and schedule
 * are kept, and where the invitation names another server, directory or
 * relay the reading says so for the page to show.
 *
 * Pure: the decode, the lock, the check that the invitation's secret is not
 * one the record holds or retired, and the store write are the driver's
 * (./managedReinviteAcceptDriver.ts).
 */

import { compareTerms, isInvitationExpired } from "@alcove/core";

import { freshSetupSecretRotation } from "./managedReinvite";
import { managedSftpRunTarget } from "./managedExchangeRecord";

import type { InvitationToken, SFTPEndpoint } from "@alcove/core";
import type {
  ManagedExchangeAcceptedReinviteRotation,
  RunnableManagedExchangeRecord,
} from "./managedExchangeRecord";
import type { ManagedReinviteCheckedTerms } from "./managedExchangeStore";

/** Why an invitation is not taken into the record but accepted as a new
 * exchange: it names another channel, its terms differ from the record's, or
 * it states an inviter signing fingerprint other than the one the record
 * pins. */
export type PartnerReinviteNewExchangeReason = "channel" | "terms" | "signing";

/** A connection setting the invitation names differently from the record,
 * which the record keeps. */
export type PartnerReinviteKeptSetting = "server" | "folder" | "relay";

/** What a fresh invitation from the partner comes to on an acceptor-side SFTP
 * record. */
export type PartnerReinviteReading =
  | {
      kind: "takes";
      /** The record write: the invitation's secret, the record's bound, and
       * the invitation's signing fingerprint where the record pins none. */
      rotation: ManagedExchangeAcceptedReinviteRotation;
      /** The record's terms the invitation was checked against, which the
       * write requires the stored record to still hold. */
      checkedTerms: ManagedReinviteCheckedTerms;
      /** The settings the invitation names differently, which the record
       * keeps. */
      keptSettings: ReadonlyArray<PartnerReinviteKeptSetting>;
    }
  | { kind: "new-exchange"; reason: PartnerReinviteNewExchangeReason }
  | { kind: "retained-files" }
  | { kind: "expired" };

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

/**
 * Read `token` against `record`, an acceptor-side record that runs over SFTP
 * here (`takesPartnerReinvite`, ./managedExchangeRecord.ts), at `now`: expired,
 * a new exchange, refused for the files its inviter keeps, or taken, with the
 * rotation the record writes. An expired invitation is refused before
 * anything else is read.
 *
 * @throws {RangeError} if the record's max-age policy stamps an expiry
 *   outside the representable range.
 */
export function readPartnerReinvite(
  record: RunnableManagedExchangeRecord,
  token: InvitationToken,
  now: number,
): PartnerReinviteReading {
  if (isInvitationExpired(token.expires, new Date(now)))
    return { kind: "expired" };
  const endpoint = token.connectionEndpoint;
  if (endpoint?.channel !== "sftp")
    return { kind: "new-exchange", reason: "channel" };
  if (token.inviterRetainsFiles === true) return { kind: "retained-files" };
  const { linkageTerms, expectedPartnerDeduplicate } = record.exchangeFile;
  const checkedTerms: ManagedReinviteCheckedTerms = {
    linkageTerms,
    ...(expectedPartnerDeduplicate !== undefined
      ? { expectedPartnerDeduplicate }
      : {}),
  };
  if (!termsMatchRecord(checkedTerms, token.linkageTerms))
    return { kind: "new-exchange", reason: "terms" };
  const pinned = record.exchangeFile.signing?.partnerFingerprint;
  const stated = token.inviterSigningFingerprint;
  if (pinned !== undefined && stated !== undefined && stated !== pinned)
    return { kind: "new-exchange", reason: "signing" };
  return {
    kind: "takes",
    rotation: {
      ...freshSetupSecretRotation(
        token.sharedSecret,
        token.expires,
        record.tokenMaxAgeDays,
        now,
      ),
      ...(pinned === undefined && stated !== undefined
        ? { partnerSigningFingerprint: stated }
        : {}),
    },
    checkedTerms,
    keptSettings: keptSettingsAgainst(record, endpoint),
  };
}
