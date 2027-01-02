import { camelizeKey } from "@alcove/document-schema/camelizeKeys";
import { OperatorConfigError } from "@alcove/errors/errors";
import { withCommandsToCopy } from "@alcove/errors/commandsToCopy";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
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
 * partner can have chosen the one in the file.
 */
export function setFoldersCommand(
  configPath: string,
  keys: readonly FolderKey[],
): string {
  return (
    `alcove config set${configFileArgument(configPath)}` +
    keys.map((key) => ` ${FOLDER_SETTINGS[key]}=PATH`).join("")
  );
}

/** The folder setting `issue` refuses, with the text `document` states there,
 * where there is one. */
function folderRefusedBy(
  issue: SchemaIssue,
  document: unknown,
): { key: FolderKey; written: string } | undefined {
  const [block, field, ...rest] = issue.path ?? [];
  const key = FOLDER_KEYS.find((each) => each === field);
  if (block !== "connection" || key === undefined || rest.length > 0)
    return undefined;
  const connection = (document as { connection?: object }).connection ?? {};
  const written: unknown = Object.entries(connection).find(
    ([name]) => camelizeKey(name) === key,
  )?.[1];
  return typeof written === "string" ? { key, written } : undefined;
}

/**
 * The refusal of a configuration whose `filedrop` connection names a folder
 * without its full path, as an acceptance writes it from an invitation: the
 * setting, its value, the command that sets it, and any other problem the
 * schema found (`err`). `undefined` where no folder is refused. The value is
 * left unmarked, so the display escapes it: the partner can have chosen it.
 */
export function foldersNotSetRefusal(
  configFile: string,
  document: unknown,
  err: unknown,
): OperatorConfigError | undefined {
  const { issues = [] } = err as { issues?: ReadonlyArray<SchemaIssue> };
  const folders = new Map<FolderKey, string>();
  const others: SchemaIssue[] = [];
  for (const issue of issues) {
    const folder = folderRefusedBy(issue, document);
    if (folder === undefined) others.push(issue);
    else folders.set(folder.key, folder.written);
  }
  if (folders.size === 0) return undefined;
  const one = folders.size === 1;
  const stated = [...folders]
    .map(
      ([key, written]) =>
        `${FOLDER_SETTINGS[key]} is "${redactAndFitUnescaped(
          written,
          DEFAULT_MAX_DISPLAY_LENGTH,
        )}"`,
    )
    .join(" and ");
  const fault = one
    ? `does not say where your shared folder is: ${stated}, not a full path. ` +
      "Set it to the full path of your own folder."
    : `does not say where your shared folders are: ${stated}, not full ` +
      "paths. Set each to the full path of your own folder.";
  const other =
    others.length === 0
      ? ""
      : ` The file has another problem to correct: ${describeConfigSchemaError({ issues: others })}.`;
  const message = messageWithOperatorText`config file ${operatorSuppliedText(
    configFile,
  )} ${fault}${other}`;
  return withCommandsToCopy(
    keepOperatorSuppliedText(new OperatorConfigError(message.text), message),
    [setFoldersCommand(configFile, [...folders.keys()])],
  );
}
