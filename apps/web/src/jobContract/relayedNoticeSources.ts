import type { WarningSource } from "@alcove/cli-contract";

/**
 * The `source` values of the fd-3 `warning` events whose lines the CLI logs at
 * information level (docs/notes/cli-warning-inventory.md, What information
 * means for a relayed row). The event type stays `warning` for a supervisor
 * reading fd 3, so the console shows these as information by their closed
 * `source`, never by parsing `message`. `partnerCertificatePinned` is absent:
 * the CLI logs it as a warning when the pin differs from one an offline invite
 * cleared, and the event carries no level, so every line of it stays a warning.
 */
const RELAYED_INFORMATION_SOURCES = [
  "termsExchange",
  "resolvedCardinality",
  "pairTableAdvisory",
  "undeclaredColumns",
  "writeWithoutRenaming",
  "invitationRelayEnrollment",
] as const satisfies ReadonlyArray<WarningSource>;

/** Whether a relayed `warning` event of this `source` is shown as information. */
export function isRelayedInformationSource(source: unknown): boolean {
  return (RELAYED_INFORMATION_SOURCES as ReadonlyArray<unknown>).includes(
    source,
  );
}
