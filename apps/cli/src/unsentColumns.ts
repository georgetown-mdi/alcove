// The columns a configuration lists as sent to the partner while its metadata
// does not send them, and how to send one, as the display before a run and the
// remedy after the partner's refusal both state it.

import { listedPayloadSendNotSent } from "@alcove/linkage-terms/metadata";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { shellWord, shownPath } from "@alcove/party-files/commandLine";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ExchangeDataSpec } from "@alcove/core/exchange";
import type { Metadata } from "@alcove/linkage-terms/metadata";

/** The configuration a run read, and the delimiter it reads its input by:
 * `--csv-delimiter`, else the file's own `csv_delimiter`, else none. */
export interface ConfigurationFile {
  path: string;
  csvDelimiter: string | undefined;
}

/**
 * A {@link ConfigurationFile} with its terms as written and whether it has a
 * `metadata` block. Without one the run infers its columns.
 */
export interface RunConfiguration extends ConfigurationFile {
  linkageTerms: LinkageTerms;
  hasMetadataBlock: boolean;
}

/** The {@link RunConfiguration} of `spec`, read from `path` by a run that
 * reads its input by `csvDelimiter`, or `undefined` where it states no
 * terms. */
export function runConfigurationOf(
  spec: Pick<ExchangeDataSpec, "linkageTerms" | "metadata">,
  path: string,
  csvDelimiter: string | undefined,
): RunConfiguration | undefined {
  return spec.linkageTerms === undefined
    ? undefined
    : {
        linkageTerms: spec.linkageTerms,
        path,
        csvDelimiter,
        hasMetadataBlock: spec.metadata !== undefined,
      };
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

/** Where the step for a configuration with no `metadata` block has
 * `alcove init` write one. */
const NEW_BLOCK_FILE = "columns.yaml";

/** ` --csv-delimiter=VALUE` for a command line a message prints; empty where
 * the run was given none. */
function csvDelimiterArgument(csvDelimiter: string | undefined): string {
  if (csvDelimiter === undefined) return "";
  const value = csvDelimiter === "\t" ? "tab" : shellWord(csvDelimiter);
  return ` --csv-delimiter=${value}`;
}

/**
 * The edit to `configuration` that sends `names`, none of which `metadata`,
 * the run's own, sends. A column the metadata ignores or has no entry for
 * needs a role as well.
 *
 * A configuration with no `metadata` block first takes the one `alcove init`
 * writes, which lists every column the run inferred and holds the others as
 * commented entries: a block naming only `names` would leave the exchange
 * without its linkage columns, since nothing is inferred beside a block.
 *
 * `shown` renders the path: by default for a message no sink escapes again.
 */
export function sendColumnsEdit(
  names: ReadonlyArray<string>,
  metadata: Metadata,
  configuration: Omit<RunConfiguration, "linkageTerms">,
  shown: (path: string) => string = shownPath,
): string {
  const roles = new Map(metadata.map(({ name, role }) => [name, role]));
  const pronoun = names.length === 1 ? "it" : "each";
  const shownConfig = shown(configuration.path);
  if (!configuration.hasMetadataBlock)
    return (
      `run alcove init --config-file=${NEW_BLOCK_FILE}` +
      `${csvDelimiterArgument(configuration.csvDelimiter)} INPUT_FILE, copy the ` +
      `metadata block of ${NEW_BLOCK_FILE} into ${shownConfig}, which has ` +
      `none, and set is_payload: true for ${pronoun} there` +
      (names.every((name) => roles.has(name))
        ? ""
        : names.length === 1
          ? ", uncommenting its entry"
          : ", uncommenting an entry that is commented out")
    );
  const needsRole = names.some((name) => {
    const role = roles.get(name);
    return role === undefined || role === "ignored";
  });
  return (
    `set is_payload: true for ${pronoun} in the metadata block of ` +
    shownConfig +
    (needsRole
      ? ", with a role other than ignored, adding an entry with role: " +
        "payload for one it does not list"
      : "")
  );
}
