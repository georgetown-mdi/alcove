/**
 * The copy of the section where an acceptor-side exchange that runs over SFTP
 * takes its partner's fresh invitation ({@link ./PartnerReinvite.tsx}): what
 * each outcome of the take states. No rendering and no I/O.
 */

import {
  ManagedExchangeSecretChangedError,
  ManagedReinviteTermsChangedError,
  ManagedReinviteWithheldError,
} from "@psi/managed/managedExchangeStore";
import { BROWSER_SFTP_RETAINED_FILES_REFUSAL } from "@psi/acceptInvitation";
import { dateTimeLabel } from "@psi/formatting";

import type {
  PartnerReinviteKeptSetting,
  PartnerReinviteNewExchangeReason,
} from "@psi/managed/managedReinviteAccept";
import type { PartnerReinviteResult } from "@psi/managed/managedReinviteAcceptDriver";

/** The section's heading, which the acceptor's recovery copy names. */
export const PARTNER_REINVITE_TITLE = "Fresh invitation from your partner";

/** What the section is for. */
export const PARTNER_REINVITE_TEXT =
  "When your partner re-invites you, paste their invitation here. If its " +
  "terms match this exchange's, this exchange takes its new secret. An " +
  "invitation with other terms is a new exchange.";

/** Why the section takes no invitation while a compromise response stands. */
export const PARTNER_REINVITE_COMPROMISE_REASON =
  "You answered that something does not add up, so this exchange takes no " +
  "fresh invitation from this channel. Reach your partner on a different " +
  "trusted channel first.";

/** The first sentence of an invitation that is a new exchange, by why. */
const NEW_EXCHANGE_SENTENCE: Readonly<
  Record<PartnerReinviteNewExchangeReason, string>
> = {
  channel: "This invitation does not run over SFTP, so it is a new exchange.",
  terms:
    "This invitation's terms differ from this exchange's, so it is a new " +
    "exchange.",
  signing:
    "This invitation names a signing identity other than the one this " +
    "exchange holds for your partner, so it is a new exchange.",
};

/** The steps after an invitation that is a new exchange. */
const NEW_EXCHANGE_STEPS =
  "Check with your partner that they sent it. To set it up, accept it as a " +
  "new exchange, and once you have saved that one, remove this one.";

/** What an invitation that is a new exchange states. */
export function partnerReinviteNewExchangeMessage(
  reason: PartnerReinviteNewExchangeReason,
): string {
  return `${NEW_EXCHANGE_SENTENCE[reason]} ${NEW_EXCHANGE_STEPS}`;
}

/** The label of each setting the exchange keeps where the invitation names
 * another. */
const KEPT_SETTING_NOUN: Readonly<Record<PartnerReinviteKeptSetting, string>> =
  {
    server: "SFTP server",
    folder: "folder",
    relay: "SFTP relay",
  };

/**
 * What a taken invitation states: the exchange took the new secret, by when
 * to run it, which is the stored record's `expires` after the take (the
 * earlier of the invitation's and the max-age bound), and, where the
 * invitation named settings other than this exchange's, that this exchange
 * kept its own.
 */
export function partnerReinviteTakenMessage({
  record,
  keptSettings,
}: Pick<
  Extract<PartnerReinviteResult, { kind: "taken" }>,
  "record" | "keptSettings"
>): string {
  const runBy =
    record.expires === undefined
      ? "Run it with your partner once by hand."
      : "Run it with your partner once by hand before " +
        `${dateTimeLabel(new Date(record.expires))}, when this exchange's ` +
        "new secret expires.";
  const nouns = keptSettings.map((setting) => KEPT_SETTING_NOUN[setting]);
  const listed =
    nouns.length < 3
      ? nouns.join(" and ")
      : `${nouns.slice(0, -1).join(", ")}, and ${nouns.at(-1) ?? ""}`;
  const kept =
    nouns.length === 0
      ? ""
      : ` The invitation names a different ${listed}; this exchange keeps its own.`;
  return `This exchange now uses the secret from your partner's invitation. ${runBy}${kept}`;
}

/** What an expired invitation states. */
export const PARTNER_REINVITE_EXPIRED =
  "This invitation has expired. Ask your partner to send a new one.";

/** What an invitation whose inviter keeps the exchange files states: the
 * accept page's own refusal of it. */
export const PARTNER_REINVITE_RETAINED_FILES =
  BROWSER_SFTP_RETAINED_FILES_REFUSAL;

/** What an invitation whose secret this exchange already uses states. */
export const PARTNER_REINVITE_IN_USE =
  "This exchange already uses the secret from this invitation, so nothing " +
  "changed.";

/** What an invitation whose secret this exchange already replaced states. */
export const PARTNER_REINVITE_USED_BEFORE =
  "This invitation was used here before, and its secret has since been " +
  "replaced, so nothing changed. Ask your partner to send a new one.";

/** What an invitation that could not be read states, before the decoder's
 * own description. */
export const PARTNER_REINVITE_UNREADABLE =
  "This is not an invitation this page can read. Copy the whole link or code " +
  "again, or ask your partner to send it again.";

/** What a take that failed for another reason states. */
export const PARTNER_REINVITE_FAILED = "Nothing changed here; try again.";

/** What a take that found the secret changed under it states. */
export const PARTNER_REINVITE_SECRET_CHANGED =
  "This exchange's shared secret changed while the invitation was being " +
  "taken, so nothing was saved. Try again.";

/** What a take that found the terms changed under it states. */
export const PARTNER_REINVITE_TERMS_CHANGED =
  "This exchange's terms changed while the invitation was being taken, so " +
  "nothing was saved. Use the invitation again to check it against the new " +
  "terms.";

/** What a take that threw `error` states. */
export function partnerReinviteFailedMessage(error: unknown): string {
  if (error instanceof ManagedReinviteWithheldError)
    return PARTNER_REINVITE_COMPROMISE_REASON;
  if (error instanceof ManagedExchangeSecretChangedError)
    return PARTNER_REINVITE_SECRET_CHANGED;
  if (error instanceof ManagedReinviteTermsChangedError)
    return PARTNER_REINVITE_TERMS_CHANGED;
  return PARTNER_REINVITE_FAILED;
}
