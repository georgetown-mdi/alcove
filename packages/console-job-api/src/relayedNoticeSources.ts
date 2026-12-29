import type { WarningSource } from "@alcove/cli-contract";

/**
 * The `source` values of the fd-3 `warning` events the console shows as
 * information: lines the CLI logs at that level
 * (docs/notes/cli-warning-inventory.md, What information means for a relayed
 * row), and `payloadReceiveTaken`, which asks nothing of the operator. The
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
  "payloadReceiveTaken",
] as const satisfies ReadonlyArray<WarningSource>;

/** Whether a relayed `warning` event of this `source` is shown as information. */
export function isRelayedInformationSource(source: unknown): boolean {
  return (RELAYED_INFORMATION_SOURCES as ReadonlyArray<unknown>).includes(
    source,
  );
}
