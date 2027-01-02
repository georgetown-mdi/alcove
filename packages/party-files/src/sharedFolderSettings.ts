import { safeParseConnectionConfig } from "@alcove/connection-settings/connection";
import { camelizeKey } from "@alcove/document-schema/camelizeKeys";
import { OperatorConfigError } from "@alcove/errors/errors";
import { withCommandsToCopy } from "@alcove/errors/commandsToCopy";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { quoteTermsValue } from "@alcove/linkage-terms/compatibilityMessage";
import { redactAndFitUnescaped } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { DEFAULT_MAX_DISPLAY_LENGTH } from "@alcove/untrusted-text/sanitizeForDisplay";

import { configFileArgument } from "./commandLine.ts";
import {
  describeConfigSchemaError,
  type SchemaIssue,
} from "./configDocument.ts";

/** The settings that name a shared folder, by the key each loads as. */
const FOLDER_SETTINGS = {
  path: "connection.path",
  inboundPath: "connection.inbound_path",
  outboundPath: "connection.outbound_path",
} as const;

/** A key of a `filedrop` connection that names a shared folder. */
export type FolderKey = keyof typeof FOLDER_SETTINGS;

/** Every {@link FolderKey}, the folder read from before the one written to. */
export const FOLDER_KEYS = Object.keys(
  FOLDER_SETTINGS,
) as ReadonlyArray<FolderKey>;

/**
 * The `alcove config set` command that sets each folder of `keys` in
 * `configPath`, its value left to fill in. It is one command, since the file
 * loads only once every folder is a full path. It takes no folder name: a
 * partner can have chosen the one in the file. It removes each of `removed`.
 */
export function setFoldersCommand(
  configPath: string,
  keys: readonly FolderKey[],
  removed: readonly FolderKey[] = [],
): string {
  return (
    `alcove config set${configFileArgument(configPath)}` +
    keys.map((key) => ` ${FOLDER_SETTINGS[key]}=PATH`).join("") +
    removed.map((key) => ` --unset ${FOLDER_SETTINGS[key]}`).join("")
  );
}

/**
 * A folder name in quotes that no character in it can end: a quote inside it is
 * doubled, after the cut, which could otherwise split a pair. Unescaped, for the
 * one escape of the error or log line that shows it.
 */
export function quotedFolderName(name: string): string {
  const widest = name.includes('"') ? 2 : 1;
  return quoteTermsValue(
    redactAndFitUnescaped(name, DEFAULT_MAX_DISPLAY_LENGTH / widest),
  );
}

/** The settings of `keys` in words, with "and" between them. */
const named = (keys: readonly FolderKey[]): string =>
  keys.map((key) => FOLDER_SETTINGS[key]).join(" and ");

/** The `connection` block of `document`, where it states one. */
const connectionIn = (document: unknown): object | undefined =>
  (document as { connection?: object } | null)?.connection;

/** The value of each folder setting the `connection` block of `document`
 * states. */
function foldersStated(document: unknown): Map<FolderKey, unknown> {
  return new Map(
    Object.entries(connectionIn(document) ?? {}).flatMap(([name, value]) => {
      const key = FOLDER_KEYS.find((each) => each === camelizeKey(name));
      return key === undefined || value === null ? [] : [[key, value] as const];
    }),
  );
}

/** Whether `document` has a `filedrop` connection with no folder, or with one
 * that is not a full path. */
function hasFolderNotSet(document: unknown): boolean {
  const { channel } = (connectionIn(document) ?? {}) as { channel?: unknown };
  const folders = [...foldersStated(document).values()];
  return (
    channel === "filedrop" &&
    (folders.length === 0 || !folders.every(isFullPath))
  );
}

/** Whether `value` is a full path, by the `filedrop` connection's own rule. */
function isFullPath(value: unknown): boolean {
  return safeParseConnectionConfig({ channel: "filedrop", path: value })
    .success;
}

/** The folder setting `issue` refuses, where it refuses one. */
function folderRefusedBy({ path = [] }: SchemaIssue): FolderKey | undefined {
  const [block, field, ...rest] = path;
  return block === "connection" && rest.length === 0
    ? FOLDER_KEYS.find((each) => each === field)
    : undefined;
}

/** Whether `issue` is about which of the folder settings the connection names
 * together, which a file naming both forms has to choose first. */
function isOfFolderForms({ code, path, message }: SchemaIssue): boolean {
  return (
    code === "custom" &&
    path?.join(".") === "connection" &&
    message?.includes("inbound_path") === true
  );
}

/** What a refusal of a `filedrop` connection's folders says. */
export interface FoldersNotSet {
  /** What is wrong and what to do, as what follows the file's name. Unescaped:
   * it can quote a folder name a partner chose. */
  fault: string;
  /** Every problem that is not of the folders. */
  others: SchemaIssue[];
  /** The command that sets the folders, where one corrects them. */
  commands: string[];
}

/** The edit whose document {@link foldersNotSet} judges. */
export interface FoldersEdit {
  /** The document as the file holds it, without the edit. */
  before: unknown;
  /** Whether `value`, at `setting`, is or repeats a value the edit gave, which
   * is not shown. */
  gave: (setting: string, value: unknown) => boolean;
}

/**
 * What is wrong with a configuration whose `filedrop` connection names a folder
 * without its full path, as an acceptance writes it from an invitation, by the
 * `issues` the schema found in `document`: the setting, its value, and the
 * command that sets it. `undefined` where no folder is refused, and for an
 * `edit` of a file whose folders were set. The command works on the file as it
 * is, so for an edit it sets every folder that file has without a full path and
 * removes each the edit removed. A file that names one shared folder and also
 * one for a direction gets no command, since no value of either corrects it.
 */
export function foldersNotSet(
  configFile: string,
  document: unknown,
  issues: readonly SchemaIssue[],
  edit?: FoldersEdit,
): FoldersNotSet | undefined {
  if (edit !== undefined && !hasFolderNotSet(edit.before)) return undefined;
  const inFile = foldersStated(document);
  const directions = FOLDER_KEYS.filter(
    (key) => key !== "path" && inFile.has(key),
  );
  const bothForms = inFile.has("path") && directions.length > 0;
  // The name of each folder refused, `undefined` where it is not shown.
  const folders = new Map<FolderKey, string | undefined>();
  const others: SchemaIssue[] = [];
  for (const issue of issues) {
    const key = folderRefusedBy(issue);
    const written = key && inFile.get(key);
    if (key !== undefined && edit?.gave(FOLDER_SETTINGS[key], written))
      folders.set(key, undefined);
    else if (key !== undefined && typeof written === "string")
      folders.set(key, written);
    else if (!bothForms || !isOfFolderForms(issue)) others.push(issue);
  }
  if (folders.size === 0) return undefined;
  const one = folders.size === 1;
  const allShown = ![...folders.values()].includes(undefined);
  const each = [...folders].map(([key, written]) =>
    written === undefined
      ? `${FOLDER_SETTINGS[key]} is not a full path`
      : `${FOLDER_SETTINGS[key]} is ${quotedFolderName(written)}` +
        (allShown && !one ? "" : ", not a full path"),
  );
  const stated =
    allShown && !one
      ? `${each.join(" and ")}, not full paths`
      : each.join(", and ");
  const fault = bothForms
    ? `names one shared folder (${named(["path"])}) and also one for ` +
      `${directions.length > 1 ? "each" : "a"} direction ` +
      `(${named(directions)}). Remove one of the two forms, and give each ` +
      "folder you keep its full path."
    : one
      ? `does not say where your shared folder is: ${stated}. ` +
        "Set it to the full path of your own folder."
      : `does not say where your shared folders are: ${stated}. ` +
        "Set each to the full path of your own folder.";
  const before = edit === undefined ? inFile : foldersStated(edit.before);
  const toSet = FOLDER_KEYS.filter(
    (key) =>
      folders.has(key) || (inFile.has(key) && !isFullPath(before.get(key))),
  );
  const removed = FOLDER_KEYS.filter(
    (key) => before.has(key) && !inFile.has(key),
  );
  return {
    fault,
    others,
    commands: bothForms ? [] : [setFoldersCommand(configFile, toSet, removed)],
  };
}

/**
 * The refusal of a configuration {@link foldersNotSet} finds a folder not set
 * in, with any other problem the schema found (`err`); `undefined` where it
 * finds none. A folder name is left unmarked, so the display escapes it: the
 * partner can have chosen it.
 */
export function foldersNotSetRefusal(
  configFile: string,
  document: unknown,
  err: unknown,
): OperatorConfigError | undefined {
  const { issues = [] } = err as { issues?: ReadonlyArray<SchemaIssue> };
  const found = foldersNotSet(configFile, document, issues);
  if (found === undefined) return undefined;
  const { fault, others, commands } = found;
  const other =
    others.length === 0
      ? ""
      : ` The file has another problem to correct: ${describeConfigSchemaError({ issues: others })}.`;
  const message = messageWithOperatorText`config file ${operatorSuppliedText(
    configFile,
  )} ${fault}${other}`;
  const refusal = keepOperatorSuppliedText(
    new OperatorConfigError(message.text),
    message,
  );
  return withCommandsToCopy(refusal, commands);
}
