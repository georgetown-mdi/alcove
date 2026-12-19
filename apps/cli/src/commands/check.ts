import fs from "node:fs/promises";
import path from "node:path";

import type { Argv, Arguments } from "yargs";

import {
  CHECK_OUTPUT_VERSION,
  CHECK_PROBLEMS_EXIT_CODE,
  type CheckCauseKind,
  type CheckOutput,
  type CheckProblem,
  type CheckRemedy,
} from "@alcove/cli-contract";
import {
  DEFAULT_SERVER_CONNECT_TIMEOUT_MS,
  failureCauseOf,
  normalizeFiledropPath,
  sanitizeForDisplay,
  withTimeout,
} from "@alcove/core";
import type { ExchangeSpec } from "@alcove/core";

import { DEFAULT_CONFIG_PATH } from "../config";
import {
  localPathsNamed,
  resolveConfigFilePath,
  settingsUnreadBy,
} from "../config/configFilePaths";
import { readConfigAsWritten } from "../config/exchangeConfig";
import { checkFiledropDirectory } from "../connection/localFSClient";
import { CHECK_DOC_URL } from "../docLinks";
import { addLoggingOptions, configFileFlag } from "../optionDefinitions";
import { settleWithinCeiling } from "../util/ceiling";
import { shownCommandArgument, shownPath } from "../util/commandLine";
import { runOrExit } from "../util/exit";
import { PROCESS_RETURN_BUDGET_MS } from "../util/exitGate";
import { singleValue } from "../util/flags";
import { asciiSafeJsonText } from "../util/jsonLine";
import { configureLogging, logLevelFlag } from "../util/logging";
import {
  SERVICE_ACCOUNT_TOKEN_SETTING,
  serviceAccountTokenReference,
} from "../vaultKeyStore";

/** The setting each folder field of a `filedrop` connection is written at. */
const FOLDER_SETTINGS = [
  ["path", "connection.path"],
  ["inboundPath", "connection.inbound_path"],
  ["outboundPath", "connection.outbound_path"],
] as const;

/** A folder or file the configuration names, at the setting naming it. */
interface Named {
  setting: string;
  path: string;
}

/** The shared folders a run of `spec` reads and writes, as it opens them. */
function foldersNamed(spec: ExchangeSpec): Named[] {
  const { connection } = spec;
  if (connection.channel !== "filedrop") return [];
  return FOLDER_SETTINGS.flatMap(([field, setting]) => {
    const written = connection[field];
    return written === undefined
      ? []
      : [{ setting, path: normalizeFiledropPath(written) }];
  });
}

/**
 * The local files a run of `spec`, read from `configFile`, opens: each one a
 * setting the run reads names, resolved as the run resolves it.
 *
 * @throws {UsageError} for a path written in a form that cannot name a file
 *   here, as a run refuses it.
 */
function filesNamed(spec: ExchangeSpec, configFile: string): Named[] {
  const unread = settingsUnreadBy(spec, {});
  const written = localPathsNamed(spec)
    .filter(({ setting }) => !unread.has(setting))
    .map(({ setting, written, shown }) => ({
      setting,
      path: resolveConfigFilePath(configFile, setting, written, shown),
    }));
  return [...written, ...defaultTokenNamed(spec, configFile)];
}

/**
 * The service account token file a run signs in to Vault with where the
 * configuration does not write one, at the setting that would name it.
 */
function defaultTokenNamed(spec: ExchangeSpec, configFile: string): Named[] {
  if (spec.keyStore === undefined) return [];
  const { reference, byDefault } = serviceAccountTokenReference(
    spec.keyStore.auth,
  );
  if (!byDefault) return [];
  const setting = SERVICE_ACCOUNT_TOKEN_SETTING;
  return [
    {
      setting,
      path: resolveConfigFilePath(
        configFile,
        setting,
        reference.slice(1),
        reference,
      ),
    },
  ];
}

function errnoOf(err: unknown): unknown {
  return (err as { code?: unknown } | null)?.code;
}

/** Whether `err` is the system refusing this process access to a path. */
function accessRefused(err: unknown): boolean {
  const code = errnoOf(err);
  return code === "EACCES" || code === "EPERM";
}

function problem(
  setting: string,
  kind: CheckCauseKind,
  checked: string,
  remedy: CheckRemedy,
): CheckProblem {
  return { setting, cause: { kind, path: checked }, remedy };
}

/** Whether nothing at all is at `checked`. */
async function nothingAt(checked: string): Promise<boolean> {
  try {
    await fs.stat(checked);
    return false;
  } catch (err) {
    return errnoOf(err) === "ENOENT";
  }
}

/**
 * The problem with the file `named` names, if any. A missing file whose
 * folder is not there either is remedied by mounting that folder, and one
 * this process is refused access to by granting it. The file is opened for
 * nothing: only its type and this process's access are checked.
 */
async function fileProblem({
  setting,
  path: file,
}: Named): Promise<CheckProblem | undefined> {
  const changeSetting: CheckRemedy = { kind: "changeSetting", setting };
  const unreadable = (err: unknown): CheckProblem =>
    problem(
      setting,
      "fileUnreadable",
      file,
      accessRefused(err) ? { kind: "grantAccess", path: file } : changeSetting,
    );
  let isFile: boolean;
  try {
    isFile = (await fs.stat(file)).isFile();
  } catch (err) {
    const code = errnoOf(err);
    if (code !== "ENOENT" && code !== "ENOTDIR") return unreadable(err);
    const folder = path.dirname(file);
    return problem(
      setting,
      "fileMissing",
      file,
      (await nothingAt(folder))
        ? { kind: "mountFolder", folder }
        : changeSetting,
    );
  }
  if (!isFile) return problem(setting, "notAFile", file, changeSetting);
  try {
    await fs.access(file, fs.constants.R_OK);
    return undefined;
  } catch (err) {
    return unreadable(err);
  }
}

/**
 * Whether this process is refused read and write access to `folder`. The
 * run's folder check reports such a failure without its code, so the access
 * call is made again to read it.
 */
async function folderAccessRefused(folder: string): Promise<boolean> {
  try {
    await fs.access(folder, fs.constants.R_OK | fs.constants.W_OK);
    return false;
  } catch (err) {
    return accessRefused(err);
  }
}

/**
 * The problem with the shared folder `named` names, if any, as the run's own
 * folder check finds it ({@link checkFiledropDirectory}).
 */
async function folderProblem({
  setting,
  path: folder,
}: Named): Promise<CheckProblem | undefined> {
  try {
    await checkFiledropDirectory(folder);
    return undefined;
  } catch (err) {
    const cause = failureCauseOf(err);
    if (cause?.kind === "folder-missing" && cause.code === "ENOTDIR")
      return problem(setting, "notAFolder", folder, {
        kind: "changeSetting",
        setting,
      });
    if (cause?.kind === "folder-missing")
      return problem(setting, "folderMissing", folder, {
        kind: "mountFolder",
        folder,
      });
    return problem(
      setting,
      "folderUnreachable",
      folder,
      (await folderAccessRefused(folder))
        ? { kind: "grantAccess", path: folder }
        : { kind: "mountFolder", folder },
    );
  }
}

/** A check's problem, if any, and whether it was abandoned on its time limit. */
interface Checked {
  found: CheckProblem | undefined;
  abandoned: boolean;
}

/**
 * `check` of `named`, a file or folder that does not answer within
 * `timeoutMs` reported as one this process cannot use.
 */
async function bounded(
  named: Named,
  check: (named: Named) => Promise<CheckProblem | undefined>,
  unanswered: CheckCauseKind,
  timeoutMs: number,
): Promise<Checked> {
  try {
    const found = await withTimeout(
      check(named),
      timeoutMs,
      `timed out checking ${named.path} after ${timeoutMs} ms`,
    );
    return { found, abandoned: false };
  } catch {
    const found = problem(
      named.setting,
      unanswered,
      named.path,
      unanswered === "folderUnreachable"
        ? { kind: "mountFolder", folder: named.path }
        : { kind: "changeSetting", setting: named.setting },
    );
    return { found, abandoned: true };
  }
}

/**
 * The problems a run of the configuration at `configFile` would meet in the
 * files and folders it names, as this process sees them: each shared folder,
 * then each file, with whether any check was abandoned on its time limit. Each
 * is checked under the connection's `server_connect_timeout_ms`, the bound a
 * run's folder check has. Nothing is written, and no file's contents are read.
 *
 * @throws {OperatorConfigError} where the file is missing, cannot be read or
 *   parsed, or is not a valid configuration, naming the file and the cause.
 * @throws {UsageError} for a path written in a form that cannot name a file
 *   here, as a run refuses it.
 */
export async function configurationProblems(
  configFile: string,
): Promise<{ problems: CheckProblem[]; abandoned: boolean }> {
  const { spec } = readConfigAsWritten(configFile);
  const timeoutMs =
    spec.connection.options?.serverConnectTimeoutMs ??
    DEFAULT_SERVER_CONNECT_TIMEOUT_MS;
  // Resolving a path stats it synchronously, so it runs before any timer starts.
  const files = filesNamed(spec, configFile);
  const checked = await Promise.all([
    ...foldersNamed(spec).map((named) =>
      bounded(named, folderProblem, "folderUnreachable", timeoutMs),
    ),
    ...files.map((named) =>
      bounded(named, fileProblem, "fileUnreadable", timeoutMs),
    ),
  ]);
  return {
    problems: checked.flatMap(({ found }) => (found ? [found] : [])),
    abandoned: checked.some(({ abandoned }) => abandoned),
  };
}

/** What each cause tells the operator happened, at the path shown. */
const CAUSE_TEXT: Readonly<Record<CheckCauseKind, (shown: string) => string>> =
  {
    fileMissing: (shown) => `There is no file at ${shown}.`,
    notAFile: (shown) => `${shown} is not a file.`,
    fileUnreadable: (shown) => `This process cannot read ${shown}.`,
    folderMissing: (shown) => `There is no folder at ${shown}.`,
    notAFolder: (shown) => `${shown} is not a folder.`,
    folderUnreachable: (shown) =>
      `This process could not read and write in the folder ${shown}.`,
  };

/** What each remedy tells the operator to do about a problem of `cause`. */
function remedyText(remedy: CheckRemedy, cause: CheckCauseKind): string {
  switch (remedy.kind) {
    case "changeSetting":
      return `change ${sanitizeForDisplay(remedy.setting)} in the config file.`;
    case "runCommand":
      return `run ${remedy.command.map(shownCommandArgument).join(" ")}`;
    case "askPartner":
      return (
        `ask your partner about ${sanitizeForDisplay(remedy.setting)}, ` +
        "which their invitation set."
      );
    case "mountFolder":
      return (
        `mount ${shownPath(remedy.folder)} so this process can reach it; ` +
        "in a container, mount it at that path."
      );
    case "grantAccess":
      return (
        "give the user this process runs as permission to " +
        `${cause === "folderUnreachable" ? "read and write in" : "read"} ` +
        `${shownPath(remedy.path)}; in a container, that is the user the ` +
        "container runs as."
      );
  }
}

/**
 * The report `alcove check` prints for the configuration at `configFile`: a
 * line naming the file and the count, then each problem as its setting and
 * cause, with the remedy on a line under it.
 */
export function problemsReport(
  configFile: string,
  problems: readonly CheckProblem[],
): string {
  const file = shownPath(configFile);
  if (problems.length === 0)
    return `Checked config file ${file}: no problems found.`;
  const count =
    problems.length === 1 ? "1 problem" : `${problems.length} problems`;
  const lines = [`Checked config file ${file}: ${count} found.`];
  for (const { setting, cause, remedy } of problems) {
    lines.push(
      `  ${sanitizeForDisplay(setting)}: ${CAUSE_TEXT[cause.kind](shownPath(cause.path))}`,
      `    To fix, ${remedyText(remedy, cause.kind)}`,
    );
  }
  return lines.join("\n");
}

export function builder(cmd: Argv): Argv {
  return addLoggingOptions(
    cmd
      .usage(
        "Usage: $0 check [--config-file FILE] [--json]\n\n" +
          "Check that a run of alcove.yaml can use the files and folders it\n" +
          "names, as this process sees them (inside the container when run\n" +
          "there): each file is there and readable, and the shared folder is\n" +
          "there and can be read and written. Each problem is printed with\n" +
          "its setting, its cause, and what to do, and the command then\n" +
          "exits 78. Runs no exchange, opens no credential file, and\n" +
          "writes nothing.",
      )
      .epilog(`See ${CHECK_DOC_URL}`)
      .option("config-file", {
        type: "string",
        describe: `the configuration to check (default: ${DEFAULT_CONFIG_PATH})`,
      })
      .option("json", {
        type: "boolean",
        default: false,
        describe:
          "print one JSON line on stdout in place of the report: each " +
          "problem's setting, cause, and remedy",
      }),
  );
}

/**
 * Write `text` to stdout, resolving once it has left the process or the write
 * failed: the write's own callback, the one the result CSV's drain to stdout
 * waits on for its last line (`../util/dataIo`).
 */
function writeToStdout(text: string): Promise<void> {
  return new Promise((resolve) => {
    process.stdout.write(text, () => resolve());
  });
}

export async function handler(argv: Arguments): Promise<void> {
  let closeLogging: (() => void) | undefined;
  let writtenBeforeExit: Promise<void> | undefined;
  try {
    await runOrExit("check", async () => {
      const { close } = configureLogging({
        logLevel: logLevelFlag(argv),
        logFile: singleValue(argv, "log-file") as string | undefined,
        name: "check",
      });
      closeLogging = close;
      const configPath = configFileFlag(argv);
      const { problems, abandoned } = await configurationProblems(configPath);
      const output: CheckOutput = { version: CHECK_OUTPUT_VERSION, problems };
      const written = writeToStdout(
        argv["json"] === true
          ? `${asciiSafeJsonText(JSON.stringify(output))}\n`
          : `${problemsReport(configPath, problems)}\n`,
      );
      // Not process.exit: the report may still be draining to a pipe.
      if (problems.length > 0) process.exitCode = CHECK_PROBLEMS_EXIT_CODE;
      if (abandoned) writtenBeforeExit = written;
    });
  } finally {
    closeLogging?.();
  }
  if (writtenBeforeExit === undefined) return;
  // An abandoned check's file-system request holds the event loop until the
  // mount answers, so the process ends here once the report is out.
  const report = writtenBeforeExit;
  await settleWithinCeiling(PROCESS_RETURN_BUDGET_MS, () => report);
  process.exit(CHECK_PROBLEMS_EXIT_CODE);
}
