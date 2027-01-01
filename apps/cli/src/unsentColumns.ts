// The lines a person adds to a configuration for columns it does not state:
// the ones it lists as sent to the partner while its metadata does not send
// them, as the display before a run and the remedy after the partner's refusal
// both state it, and the ones a run found by name and did not add.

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
import { MAX_NAME_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";
import { derivedFieldSteps } from "@alcove/standardization/standardization";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ExchangeDataSpec } from "@alcove/exchange/exchange";
import type { ColumnMetadata, Metadata } from "@alcove/linkage-terms/metadata";
import type { ColumnSettingsAdded } from "@alcove/standardization/columnSettingsToSave";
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
  /** The columns of the input file that `metadata` does not name. */
  undeclaredColumns: ReadonlyArray<string>;
}

/** The most columns listed one a line; the rest are counted. */
const COLUMNS_LISTED_MAX = 10;

/**
 * The columns `configuration` lists in `payload.send` that a run with
 * `metadata` does not send, of those in `among`, raw: an accepted invitation
 * puts the partner's own names there.
 */
export function unsentListedColumns(
  configuration: Pick<RunConfiguration, "linkageTerms">,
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

/** How to add lines to a configuration: `edit` ends a sentence, and `lines` go
 * beneath the message, present only where `edit` calls them "the lines below".
 */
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
 * Of `names`, the ones the `metadata` block of `configuration` does not list,
 * and the edit that sends the others, empty where it lists none.
 */
export function sendListedColumnsEdit(
  names: ReadonlyArray<string>,
  configuration: ConfigurationColumns,
): { unlisted: string[]; edit: string } {
  const roles = new Map(
    configuration.metadataBlock?.map(({ name, role }) => [name, role]),
  );
  const unlisted = names.filter((name) => !roles.has(name));
  if (unlisted.length === names.length) return { unlisted, edit: "" };
  const which =
    unlisted.length > 0
      ? "each one listed"
      : names.length === 1
        ? "it"
        : "each";
  const otherRole = names.some((name) => roles.get(name) === "ignored")
    ? ", with a role other than ignored"
    : "";
  return {
    unlisted,
    edit:
      `set is_payload: true for ${which} in the metadata block of ` +
      `${shownPath(configuration.path)}${otherRole}`,
  };
}

/**
 * How `configuration` comes to send `names`, none of which its `run` sends, for
 * a message that is shown. A column its `metadata` block lists is set there.
 * For any other this writes the lines to add ({@link entriesToSend}) to
 * {@link proposedColumnsPath}, replacing an earlier file, and `edit` names that
 * file. Where it cannot be written, the message holds the lines instead.
 */
export function sendColumnsEdit(
  names: ReadonlyArray<string>,
  run: RunColumns,
  configuration: ConfigurationColumns,
  writeOwnerOnly: WriteOwnerOnly,
): SendColumnsEdit {
  const { unlisted, edit } = sendListedColumnsEdit(names, configuration);
  if (unlisted.length === 0) return { edit, lines: undefined };
  const added = addLinesEdit(
    entriesToSend(unlisted, run, configuration),
    configuration.path,
    writeOwnerOnly,
    edit === "" ? undefined : "that file",
  );
  return edit === "" ? added : { ...added, edit: `${edit}, and ${added.edit}` };
}

/**
 * How the configuration at `configPath` comes to hold `added`. The lines are
 * written to {@link proposedColumnsPath}, replacing an earlier file, and `edit`
 * names that file. Where it cannot be written, `lines` holds them instead. The
 * configuration is named as `to`, where that is given.
 */
export function addLinesEdit(
  added: ColumnSettingsAdded,
  configPath: string,
  writeOwnerOnly: WriteOwnerOnly,
  to: string = shownPath(configPath),
): SendColumnsEdit {
  const text = linesOf(added, configPath);
  const proposal = proposedColumnsPath(configPath);
  const written = isWritten(() => writeOwnerOnly(proposal, `${text}\n`));
  return {
    edit:
      `add the lines ${written ? `in ${shownPath(proposal)}` : "below"} to ` +
      `${to}, each part where its note says`,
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
 * The entries that send `unlisted`. A column has the role the run gives it, so that
 * each field goes on reading the same column. Beside a `standardization` block,
 * a field the run reads from such a column takes the run's cleaning entry too,
 * without which it is matched on uncleaned. Without that block, a listed `ssn`
 * would also serve an `ssn4` field, so the `ssn4` column the run found is listed
 * with it.
 *
 * A configuration with no `metadata` block takes one that lists every column of
 * the input, since nothing is inferred beside a block and a column it leaves
 * out is not written under `include_own_columns: all`. One whose name is over
 * the length a configuration loads is left out.
 */
function entriesToSend(
  unlisted: ReadonlyArray<string>,
  run: RunColumns,
  configuration: ConfigurationColumns,
): ColumnSettingsAdded {
  const { metadataBlock, standardizationBlock } = configuration;
  const read = new Set(standardizationBlock?.map(({ input }) => input));
  const inRun = new Map(run.metadata.map((column) => [column.name, column]));
  const sent = new Map(
    unlisted.map((name): [string, ColumnMetadata] => [
      name,
      {
        ...(inRun.get(name) ?? entryOfUnnamed(name, read.has(name), "payload")),
        isPayload: true,
      },
    ]),
  );
  const undeclared = (): [string, ColumnMetadata][] =>
    run.undeclaredColumns.map((name) => [
      name,
      entryOfUnnamed(name, read.has(name), "ignored"),
    ]);
  const columns =
    metadataBlock === undefined
      ? [...new Map([...inRun, ...undeclared(), ...sent]).values()].filter(
          ({ name }) => name.length <= MAX_NAME_LENGTH,
        )
      : [
          ...(standardizationBlock === undefined
            ? foundBesideTheirSource(run.metadata, metadataBlock, sent)
            : []),
          ...sent.values(),
        ];
  const added = new Set(columns.map(({ name }) => name));
  const cleaned = new Set(standardizationBlock?.map(({ output }) => output));
  const cleaning =
    standardizationBlock === undefined
      ? []
      : (run.standardization ?? []).filter(
          ({ output, input }) => !cleaned.has(output) && added.has(input),
        );

  return {
    add: metadataBlock === undefined ? { metadata: columns } : {},
    entries: {
      ...(metadataBlock !== undefined && { metadata: columns }),
      ...(cleaning.length > 0 && { standardization: cleaning }),
    },
  };
}

/** `added` in printable ASCII, each part beneath a comment saying where in the
 * configuration at `configPath` it goes. */
function linesOf(
  { add, entries }: ColumnSettingsAdded,
  configPath: string,
): string {
  let nameReplaced = false;
  const shown = (name: string): string => {
    if (redactPrivateKeyMaterial(name) === name) return name;
    nameReplaced = true;
    return NAME_PLACEHOLDER;
  };
  const shownConfig = shownPath(configPath);
  const partOf = (block: "metadata" | "standardization"): string => {
    const whole = add[block] !== undefined;
    const { metadata, standardization } = whole ? add : entries;
    const text = configBlockText(
      block === "metadata"
        ? {
            metadata: metadata?.map((column) => ({
              ...column,
              name: shown(column.name),
            })),
          }
        : {
            standardization: standardization?.map((entry) => ({
              ...entry,
              output: shown(entry.output),
              input: shown(entry.input),
            })),
          },
    );
    return whole
      ? `# Add this at the end of ${shownConfig}, as its ${block} block:\n${text}`
      : `# Add this at the end of the ${block} block of ${shownConfig}, in ` +
          `line with the entries there:\n${text.slice(text.indexOf("\n") + 1)}`;
  };
  const lines = (["metadata", "standardization"] as const)
    .filter((block) => (add[block] ?? entries[block]) !== undefined)
    .map(partOf)
    .join("\n\n");
  return nameReplaced
    ? `# In place of ${NAME_PLACEHOLDER}, type the name, which Alcove does not ` +
        `show because it looks like a private key.\n\n${lines}`
    : lines;
}

/**
 * The entry, not sent, of a column the run's metadata does not name, which is
 * matched on only where a cleaning entry reads it (`isRead`) and otherwise has
 * the role `unread`. One that is read has the type `other`, so that no other
 * field of the type its name gives reads it too. An ID keeps its type, which
 * counts when a common ID is chosen to label the rows
 * (`withCommonIdAsRowLabel`).
 */
function entryOfUnnamed(
  name: string,
  isRead: boolean,
  unread: "payload" | "ignored",
): ColumnMetadata {
  const [{ type }] = inferMetadataForEveryColumn([name], []);
  const isId = type === "identifier" || type === "common_id";
  return {
    name,
    type: isRead && !isId ? "other" : type,
    role: isRead ? "linkage" : unread,
    isPayload: false,
  };
}

/** The columns of `runMetadata` that `metadataBlock` does not list and `sent`
 * does not send, whose field would be derived from a column of `sent` once
 * that one is listed. */
function foundBesideTheirSource(
  runMetadata: Metadata,
  metadataBlock: Metadata,
  sent: ReadonlyMap<string, ColumnMetadata>,
): Metadata {
  const listed = new Set(metadataBlock.map(({ name }) => name));
  const sources = [...sent.values()].filter(({ role }) => role === "linkage");
  return runMetadata.filter(
    ({ name, type }) =>
      !listed.has(name) &&
      !sent.has(name) &&
      sources.some(
        (source) => derivedFieldSteps(type, source.type) !== undefined,
      ),
  );
}

/** `text` with each line holding a backslash marked, so that no display
 * doubles it. {@link linesOf} leaves nothing in a line to escape. */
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
