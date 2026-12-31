// The columns a configuration lists as sent to the partner while its metadata
// does not send them, and how to send one, as the display before a run and the
// remedy after the partner's refusal both state it.

import { listedPayloadSendNotSent } from "@alcove/linkage-terms/metadata";
import {
  redactAndSanitizeForDisplay,
  redactPrivateKeyMaterial,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import { shellWord, shownPath } from "@alcove/party-files/commandLine";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ExchangeDataSpec } from "@alcove/exchange/exchange";
import type { Metadata } from "@alcove/linkage-terms/metadata";

/** The configuration a run read, and the delimiter it reads its input by:
 * `--csv-delimiter`, else the file's own `csv_delimiter`, else none. */
export interface ConfigurationFile {
  path: string;
  csvDelimiter: string | undefined;
}

/**
 * A {@link ConfigurationFile} with its terms and its `metadata` block as
 * written. Without a block the run infers its columns.
 */
export interface RunConfiguration extends ConfigurationFile {
  linkageTerms: LinkageTerms;
  metadataBlock: Metadata | undefined;
  hasStandardizationBlock?: boolean;
}

/** The {@link RunConfiguration} of `spec`, read from `path` by a run that
 * reads its input by `csvDelimiter`, or `undefined` where it states no
 * terms. */
export function runConfigurationOf(
  spec: Pick<ExchangeDataSpec, "linkageTerms" | "metadata" | "standardization">,
  path: string,
  csvDelimiter: string | undefined,
): RunConfiguration | undefined {
  return spec.linkageTerms === undefined
    ? undefined
    : {
        linkageTerms: spec.linkageTerms,
        path,
        csvDelimiter,
        metadataBlock: spec.metadata,
        hasStandardizationBlock: spec.standardization !== undefined,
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

/** `command` is what writes the block `edit` copies, where the configuration
 * has none. */
interface SendColumnsStep {
  command?: string;
  edit: string;
}

/**
 * How `configuration` comes to send `names`, none of which `metadata`, the
 * run's own, sends. A column the file's block ignores or has no entry for needs
 * a role as well. One it has no entry for and the run matches on, found by its
 * name, takes `role: linkage`, so that the run goes on matching on it, and
 * beside a `standardization` block an entry there, without which it is matched
 * on uncleaned.
 *
 * A configuration with no `metadata` block first takes the one `alcove init`
 * writes, which lists every column the run inferred and holds the others as
 * commented entries: a block naming only `names` would leave the exchange
 * without its linkage columns, since nothing is inferred beside a block.
 */
function sendColumnsStep(
  names: ReadonlyArray<string>,
  metadata: Metadata,
  configuration: Omit<RunConfiguration, "linkageTerms">,
  shownConfig: string,
  shownName: (name: string) => string,
): SendColumnsStep {
  const run = new Map(metadata.map((column) => [column.name, column]));
  const pronoun = names.length === 1 ? "it" : "each";
  const { metadataBlock } = configuration;
  if (metadataBlock === undefined)
    return {
      command:
        `alcove init --config-file=${NEW_BLOCK_FILE}` +
        `${csvDelimiterArgument(configuration.csvDelimiter)} INPUT_FILE`,
      edit:
        `copy the metadata block of ${NEW_BLOCK_FILE} into ${shownConfig} ` +
        `and set is_payload: true for ${pronoun} there` +
        (names.every((name) => run.has(name))
          ? ""
          : names.length === 1
            ? ", uncommenting its entry"
            : ", uncommenting an entry that is commented out"),
    };
  const roles = new Map(metadataBlock.map(({ name, role }) => [name, role]));
  const found = names.flatMap((name) => {
    const column = run.get(name);
    return !roles.has(name) && column?.role === "linkage" ? [column] : [];
  });
  const needsRole = names.some((name) => {
    const role = roles.get(name);
    return (
      (role === undefined || role === "ignored") &&
      !found.some((column) => column.name === name)
    );
  });
  const entries = found.map(
    ({ name, type }) =>
      `adding ${names.length === 1 ? "its" : "an"} entry with ` +
      `type: ${type} and role: linkage` +
      (names.length === 1 ? "" : ` for ${shownName(name)}`),
  );
  const foundStep =
    found.length === 0
      ? ""
      : `, ${entries.join(" and ")}, so that ` +
        `${found.length === 1 ? "it goes" : "they go"} on being matched on`;
  const otherStep = !needsRole
    ? ""
    : found.length === 0
      ? ", with a role other than ignored, adding an entry with role: " +
        "payload for one it does not list"
      : ". Give every other column a role other than ignored, and add an " +
        "entry with role: payload for one the block does not list";
  const cleaningStep =
    found.length === 0 || !configuration.hasStandardizationBlock
      ? ""
      : (needsRole
          ? `. For ${found.map(({ name }) => shownName(name)).join(" and ")}, `
          : ", and ") +
        "add an entry for the field, with its steps, to the standardization " +
        "block";
  return {
    edit:
      `set is_payload: true for ${pronoun} in the metadata block of ` +
      shownConfig +
      foundStep +
      otherStep +
      cleaningStep,
  };
}

/**
 * {@link sendColumnsStep} as the end of a sentence, the path escaped. A
 * command is on a line of its own, two spaces past `indent`, where the lines
 * of the message begin.
 */
export function sendColumnsEdit(
  names: ReadonlyArray<string>,
  metadata: Metadata,
  configuration: Omit<RunConfiguration, "linkageTerms">,
  indent = "",
): string {
  const { command, edit } = sendColumnsStep(
    names,
    metadata,
    configuration,
    shownPath(configuration.path),
    redactAndSanitizeForDisplay,
  );
  return command === undefined
    ? edit
    : `run:\n${indent}  ${command}\n${indent}Then ${edit}`;
}

/**
 * {@link sendColumnsStep} on one line, for a message its sink escapes whole,
 * line breaks included. The path is raw. A delimiter whose argument that escape
 * would change, such as a single quote, is left out of the command and named in
 * words, since the command shown would not paste.
 */
export function sendColumnsEditOnOneLine(
  names: ReadonlyArray<string>,
  metadata: Metadata,
  configuration: Omit<RunConfiguration, "linkageTerms">,
): string {
  const argument = csvDelimiterArgument(configuration.csvDelimiter);
  const pastes = sanitizeForDisplay(argument) === argument;
  const { command, edit } = sendColumnsStep(
    names,
    metadata,
    pastes ? configuration : { ...configuration, csvDelimiter: undefined },
    redactPrivateKeyMaterial(configuration.path),
    redactPrivateKeyMaterial,
  );
  if (command === undefined) return edit;
  const delimiter = pastes ? "" : " with the same --csv-delimiter as this run";
  return `run ${command}${delimiter}, ${edit}`;
}
