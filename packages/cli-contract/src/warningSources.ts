/**
 * The closed vocabulary of `warning` `source` values, naming which of this
 * party's notices raised the warning. Like `type`, every value is this party's
 * own string and none is partner-derived, so a consumer switching on it can
 * tell the cross-party host-key divergence security signal from a routine
 * per-run notice without parsing `message` -- which an unattended supervisor
 * otherwise has to, to decide whether to alert.
 *
 * `persistenceLoss` is the one value tied to an exit code: the CLI stamps it
 * at the single call site that also sets `PERSISTENCE_LOSS_EXIT_CODE`, so the
 * source and the code cannot part.
 *
 * docs/spec/CLI_EVENTS.md (Warning sources) is the registry every value is
 * described in, and where a new warning source claims one.
 */
export const WARNING_SOURCES = [
  "termsExchange",
  "hostKeyDivergence",
  "partnerCertificatePinned",
  "unnamedPartnerRecord",
  "resolvedCardinality",
  "pairTableAdvisory",
  "signingWithoutRecord",
  "undeclaredColumns",
  "payloadSendBeyondConfiguration",
  "payloadReceiveTaken",
  "terminatedRunRecord",
  "persistenceLoss",
  "logFileLoss",
  "memoryShortfall",
  "writeWithoutRenaming",
  "invitationRelayEnrollment",
  "rotationHeal",
  "previousSecretKept",
  "partnerMlDsa87NotChecked",
  "runFilesInSharedFolder",
  "unfinishedRun",
  "coordinationIdHeld",
  "networkProxy",
  "networkProxyUnusable",
  "slowerMatching",
  "sessionPerPoll",
  "fieldsReadAsTyped",
  "datesNotRead",
  "foundColumnsWithNoMatch",
  "cleaningNotSaved",
] as const;

/** One {@link WARNING_SOURCES} value; see that list. */
export type WarningSource = (typeof WARNING_SOURCES)[number];

/**
 * The sources whose message marks a value only this party chose, a path of its
 * own. A `warning` event's `unescapedMessageSpans` is written and relayed on
 * these alone. A source whose message holds the partner's text beside a path
 * the CLI marked belongs here; one with no such path does not.
 */
export const WARNING_SOURCES_WITH_OWN_TEXT = [
  "partnerCertificatePinned",
  "undeclaredColumns",
  "terminatedRunRecord",
  "persistenceLoss",
  "logFileLoss",
  "runFilesInSharedFolder",
] as const satisfies ReadonlyArray<WarningSource>;

/** Whether `source` is one of {@link WARNING_SOURCES_WITH_OWN_TEXT}. */
export function isWarningSourceWithOwnText(source: unknown): boolean {
  return (WARNING_SOURCES_WITH_OWN_TEXT as ReadonlyArray<unknown>).includes(
    source,
  );
}
