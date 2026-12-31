// The columns a configuration lists as sent to the partner while its metadata
// does not send them, and how to send one, as the display before a run and the
// remedy after the partner's refusal both state it.

import path from "node:path";

import { besideFile } from "@alcove/cli-contract/config-paths";
import { CONFIG_PLACEHOLDER_PREFIX } from "@alcove/exchange-file/configPlaceholder";
import {
  inferMetadataForEveryColumn,
  listedPayloadSendNotSent,
} from "@alcove/linkage-terms/metadata";
import {
  markOwnValues,
  type MessageWithOperatorText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import {
  redactAndSanitizeForDisplay,
  redactPrivateKeyMaterial,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import { shellWord, shownPath } from "@alcove/party-files/commandLine";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ExchangeDataSpec } from "@alcove/exchange/exchange";
import type { ColumnMetadata, Metadata } from "@alcove/linkage-terms/metadata";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

import { configBlockText } from "./configTemplate";

/** The configuration a run read, and the delimiter it reads its input by:
 * `--csv-delimiter`, else the file's own `csv_delimiter`, else none. */
export interface ConfigurationFile {
  path: string;
  csvDelimiter: string | undefined;
}

/** The column blocks a configuration at `path` states, as written. Without a
 * `metadata` block its run infers its columns. */
export interface ConfigurationColumns {
  path: string;
  metadataBlock: Metadata | undefined;
  standardizationBlock: Standardization | undefined;
}

/** {@link ConfigurationColumns} with the configuration's terms. */
export interface RunConfiguration extends ConfigurationColumns {
  linkageTerms: LinkageTerms;
}

/** The {@link RunConfiguration} of `spec`, read from `path`, or `undefined`
 * where it states no terms. */
export function runConfigurationOf(
  spec: Pick<ExchangeDataSpec, "linkageTerms" | "metadata" | "standardization">,
  path: string,
): RunConfiguration | undefined {
  return spec.linkageTerms === undefined
    ? undefined
    : {
        linkageTerms: spec.linkageTerms,
        path,
        metadataBlock: spec.metadata,
        standardizationBlock: spec.standardization,
      };
}

/** The columns a run reads, and its cleaning entries, among them the ones it
 * added for the columns it found by name (`ColumnSettings.found`). */
export interface RunColumns {
  metadata: Metadata;
  standardization: Standardization | undefined;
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

/** How to send columns: `edit` ends a sentence, and `lines` go beneath the
 * message, present only where `edit` calls them "the lines below". */
export interface SendColumnsEdit {
  edit: string;
  lines: MessageWithOperatorText | undefined;
}

/** `writeFileOwnerOnly` of `@alcove/party-files/fileUtils`, handed in by the
 * command that shows the message, so that rendering a failure loads no code
 * that writes files. */
export type WriteOwnerOnly = (filePath: string, content: string) => void;

/** Where {@link sendColumnsEdit} writes the lines to add: beside the
 * configuration, named after it. */
export function proposedColumnsPath(configPath: string): string {
  return besideFile(
    configPath,
    `${path.parse(configPath).name}.proposed-columns.yaml`,
  );
}

/**
 * How `configuration` comes to send `names`, none of which its `run` sends, for
 * a message that is shown. A column its `metadata` block lists is set there.
 * For any other this writes the lines to add ({@link linesToAdd}) to
 * {@link proposedColumnsPath}, replacing an earlier file, and `edit` names that
 * file. Where it cannot be written, the message holds the lines instead.
 */
export function sendColumnsEdit(
  names: ReadonlyArray<string>,
  run: RunColumns,
  configuration: ConfigurationColumns,
  writeOwnerOnly: WriteOwnerOnly,
): SendColumnsEdit {
  const { metadataBlock } = configuration;
  const shownConfig = shownPath(configuration.path);
  const roles = new Map(metadataBlock?.map(({ name, role }) => [name, role]));
  const unlisted = names.filter((name) => !roles.has(name));
  const otherRole = names.some((name) => roles.get(name) === "ignored")
    ? ", with a role other than ignored"
    : "";
  const setInBlock = (which: string): string =>
    `set is_payload: true for ${which} in the metadata block of ` +
    `${shownConfig}${otherRole}`;
  if (unlisted.length === 0)
    return {
      edit: setInBlock(names.length === 1 ? "it" : "each"),
      lines: undefined,
    };
  const text = linesToAdd(unlisted, run, configuration);
  const proposal = proposedColumnsPath(configuration.path);
  const written = isWritten(() => writeOwnerOnly(proposal, `${text}\n`));
  const add = (to: string): string =>
    `add the lines ${written ? `in ${shownPath(proposal)}` : "below"} to ` +
    `${to}, each part where its note says`;
  return {
    edit:
      unlisted.length === names.length
        ? add(shownConfig)
        : `${setInBlock("each one listed")}, and ${add("that file")}`,
    lines: written ? undefined : withBackslashesAsWritten(text),
  };
}

function isWritten(write: () => void): boolean {
  try {
    write();
    return true;
  } catch {
    return false;
  }
}

/** What stands in an entry for a name that looks like a private key, which no
 * display shows. A run refuses a configuration that still holds it. */
const NAME_PLACEHOLDER = `${CONFIG_PLACEHOLDER_PREFIX}NAME`;

/**
 * The entries `alcove init` would write for `unlisted`, each block's beneath a
 * comment saying where it goes, all in printable ASCII. A column has the role
 * the run gives it, so that the run goes on matching on the same columns. The
 * entries go last in the block, since the first column of a type is the one
 * matched on. Beside a `standardization` block, a field the run reads from such
 * a column takes the run's cleaning entry too, without which it is matched on
 * uncleaned.
 *
 * A configuration with no `metadata` block takes one that lists every column of
 * the run, since nothing is inferred beside a block.
 */
function linesToAdd(
  unlisted: ReadonlyArray<string>,
  run: RunColumns,
  configuration: ConfigurationColumns,
): string {
  const { metadataBlock, standardizationBlock } = configuration;
  const read = new Set(standardizationBlock?.map(({ input }) => input));
  const inRun = new Map(run.metadata.map((column) => [column.name, column]));
  const sent = new Map(
    unlisted.map((name): [string, ColumnMetadata] => [
      name,
      {
        ...(inRun.get(name) ?? {
          name,
          type: inferMetadataForEveryColumn([name], [])[0].type,
          role: read.has(name) ? "linkage" : "payload",
        }),
        isPayload: true,
      },
    ]),
  );
  const columns =
    metadataBlock === undefined
      ? [...new Map([...inRun, ...sent]).values()]
      : [...sent.values()];
  const added = new Set(columns.map(({ name }) => name));
  const cleaned = new Set(standardizationBlock?.map(({ output }) => output));
  const cleaning =
    standardizationBlock === undefined
      ? []
      : (run.standardization ?? []).filter(
          ({ output, input }) => !cleaned.has(output) && added.has(input),
        );

  const shown = (name: string): string =>
    redactPrivateKeyMaterial(name) === name ? name : NAME_PLACEHOLDER;
  const metadata = columns.map((column) => ({
    ...column,
    name: shown(column.name),
  }));
  const standardization = cleaning.map((entry) => ({
    ...entry,
    output: shown(entry.output),
    input: shown(entry.input),
  }));
  const shownConfig = shownPath(configuration.path);
  const atEndOf = (block: string): string =>
    `# Add this at the end of the ${block} block of ${shownConfig}, in line ` +
    "with the entries there:\n";
  const parts = [
    metadataBlock === undefined
      ? `# Add this at the end of ${shownConfig}, as its metadata block:\n` +
        configBlockText({ metadata })
      : atEndOf("metadata") + entriesOf({ metadata }),
    ...(standardization.length === 0
      ? []
      : [atEndOf("standardization") + entriesOf({ standardization })]),
  ];
  const lines = parts.join("\n\n");
  return lines.includes(NAME_PLACEHOLDER)
    ? `# In place of ${NAME_PLACEHOLDER}, type the name, which Alcove does not ` +
        `show because it looks like a private key.\n\n${lines}`
    : lines;
}

/** The entries of the one block `block` holds, without the block's own key. */
function entriesOf(block: object): string {
  const text = configBlockText(block);
  return text.slice(text.indexOf("\n") + 1);
}

/** `text` with each line holding a backslash marked, so that no display
 * doubles it. {@link linesToAdd} leaves nothing in a line to escape. */
function withBackslashesAsWritten(text: string): MessageWithOperatorText {
  return markOwnValues(
    text,
    text.split("\n").filter((line) => line.includes("\\")),
  );
}

/** Where the step on one line has `alcove init` write a `metadata` block. */
const NEW_BLOCK_FILE = "columns.yaml";

/**
 * How a `configuration` with no `metadata` block comes to send the column
 * `name`, which its run, with `metadata`, does not: on one line, for a message
 * its sink escapes whole, line breaks included, so it names the command that
 * writes the block rather than the block. The path is raw. A delimiter whose
 * argument that escape would change, such as a single quote, is left out of the
 * command and named in words, since the command shown would not paste.
 */
export function newMetadataBlockEditOnOneLine(
  name: string,
  metadata: Metadata,
  { path, csvDelimiter }: ConfigurationFile,
): string {
  const argument =
    csvDelimiter === undefined
      ? ""
      : ` --csv-delimiter=${csvDelimiter === "\t" ? "tab" : shellWord(csvDelimiter)}`;
  const pastes = sanitizeForDisplay(argument) === argument;
  return (
    `run alcove init --config-file=${NEW_BLOCK_FILE}${pastes ? argument : ""} ` +
    `INPUT_FILE${pastes ? "" : " with the same --csv-delimiter as this run"}, ` +
    `copy the metadata block of ${NEW_BLOCK_FILE} into ` +
    `${redactPrivateKeyMaterial(path)} and set is_payload: true for it there` +
    (metadata.some((column) => column.name === name)
      ? ""
      : ", uncommenting its entry")
  );
}
