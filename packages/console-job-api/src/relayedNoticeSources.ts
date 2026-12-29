import type { WarningSource } from "@alcove/cli-contract";

/**
 * The `source` values of the fd-3 `warning` events the console shows as
 * information: those whose lines the CLI logs at information level
 * (docs/notes/cli-warning-inventory.md, What information means for a relayed
 * row), and `payloadReceiveTaken`, which the console words itself as the list
 * of columns the partner sent and which asks nothing of the operator. The event type stays `warning` for a supervisor
 * reading fd 3, so the console shows these as information by their closed
 * `source`, never by parsing `message`.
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
  "payloadReceiveTaken",
] as const satisfies ReadonlyArray<WarningSource>;

/** Whether a relayed `warning` event of this `source` is shown as information. */
export function isRelayedInformationSource(source: unknown): boolean {
  return (RELAYED_INFORMATION_SOURCES as ReadonlyArray<unknown>).includes(
    source,
  );
}
