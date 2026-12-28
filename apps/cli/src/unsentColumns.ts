// The columns a configuration lists as sent to the partner while its metadata
// does not send them, and how to send one, as the display before a run and the
// remedy after the partner's refusal both state it.

import { listedPayloadSendNotSent } from "@alcove/linkage-terms/metadata";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { shownPath } from "@alcove/party-files/commandLine";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";

/** The configuration a run read: its terms as written, and its path. */
export interface RunConfiguration {
  linkageTerms: LinkageTerms;
  path: string;
}

/** The most columns listed one a line; the rest are counted. */
const COLUMNS_LISTED_MAX = 10;

/**
 * The columns `configuration` lists in `payload.send` that a run with
 * `metadata` does not send, of those in `among`, raw: an accepted invitation
 * puts the partner's own names there.
 */
export function unsentListedColumns(
  configuration: RunConfiguration,
  metadata: Metadata,
  among: ReadonlyArray<string>,
): string[] {
  const considered = new Set(among);
  return listedPayloadSendNotSent(configuration.linkageTerms, metadata).filter(
    (name) => considered.has(name),
  );
}

/** One line for each of `names`, escaped, so a name holding a separator stays
 * one name. */
export function columnListLines(names: ReadonlyArray<string>): string[] {
  const remaining = names.length - COLUMNS_LISTED_MAX;
  return [
    ...names
      .slice(0, COLUMNS_LISTED_MAX)
      .map((name) => `- ${redactAndSanitizeForDisplay(name)}`),
    ...(remaining > 0 ? [`and ${remaining} more`] : []),
  ];
}

/**
 * The edit to the configuration at `configPath` that sends `names`, none of
 * which `metadata` sends: a column the metadata ignores or has no entry for
 * needs a role as well.
 */
export function sendColumnsEdit(
  names: ReadonlyArray<string>,
  metadata: Metadata,
  configPath: string,
): string {
  const roles = new Map(metadata.map(({ name, role }) => [name, role]));
  const needsRole = names.some((name) => {
    const role = roles.get(name);
    return role === undefined || role === "ignored";
  });
  return (
    `set is_payload: true for ${names.length === 1 ? "it" : "each"} in the ` +
    `metadata block of ${shownPath(configPath)}` +
    (needsRole
      ? ", with a role other than ignored, adding an entry with role: " +
        "payload for one it does not list"
      : "")
  );
}
