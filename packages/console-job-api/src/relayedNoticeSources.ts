import type { WarningSource } from "@alcove/cli-contract";

/**
 * The `source` values of the fd-3 `warning` events the console shows as
 * information: lines the CLI logs at that level
 * (docs/notes/cli-warning-inventory.md, What information means for a relayed
 * row), `fieldsReadAsTyped`, which the CLI's display before a run marks, and
 * `payloadReceiveTaken`, which asks nothing of the operator. The
 * console tells them by `source`, never by parsing `message`.
 */
const RELAYED_INFORMATION_SOURCES = [
  "termsExchange",
  "partnerCertificatePinned",
  "resolvedCardinality",
  "pairTableAdvisory",
  "undeclaredColumns",
  "writeWithoutRenaming",
  "invitationRelayEnrollment",
  "networkProxy",
  "slowerMatching",
  "sessionPerPoll",
  "fieldsReadAsTyped",
  "datesNotRead",
  "foundColumnsWithNoMatch",
  "cleaningNotSaved",
  "payloadReceiveTaken",
] as const satisfies ReadonlyArray<WarningSource>;

/**
 * The field of a relayed `warning` event holding its words for a run that
 * finished, `message` holding those for any other ending. The console server
 * alone writes it.
 */
export const WARNING_FINISHED_MESSAGE_FIELD = "finishedMessage";

/** Whether a relayed `warning` event of this `source` is shown as information. */
export function isRelayedInformationSource(source: unknown): boolean {
  return (RELAYED_INFORMATION_SOURCES as ReadonlyArray<unknown>).includes(
    source,
  );
}
