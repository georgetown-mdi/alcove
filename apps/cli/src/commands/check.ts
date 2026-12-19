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
import { shownCommandArgument, shownPath } from "../util/commandLine";
import { runOrExit } from "../util/exit";
import { singleValue } from "../util/flags";
import { asciiSafeJsonText } from "../util/jsonLine";
import { configureLogging, logLevelFlag } from "../util/logging";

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
  return localPathsNamed(spec)
    .filter(({ setting }) => !unread.has(setting))
    .map(({ setting, written, shown }) => ({
      setting,
      path: resolveConfigFilePath(configFile, setting, written, shown),
    }));
}

function errnoOf(err: unknown): unknown {
  return (err as { code?: unknown } | null)?.code;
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
 * folder is not there either is remedied by mounting that folder. The file is
 * opened for nothing: only its type and this process's access are checked.
 */
async function fileProblem({
  setting,
  path: file,
}: Named): Promise<CheckProblem | undefined> {
  const changeSetting: CheckRemedy = { kind: "changeSetting", setting };
  let isFile: boolean;
  try {
    isFile = (await fs.stat(file)).isFile();
  } catch (err) {
    const code = errnoOf(err);
    if (code !== "ENOENT" && code !== "ENOTDIR")
      return problem(setting, "fileUnreadable", file, changeSetting);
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
  } catch {
    return problem(setting, "fileUnreadable", file, changeSetting);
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
    return problem(
      setting,
      cause?.kind === "folder-missing" ? "folderMissing" : "folderUnreachable",
      folder,
      { kind: "mountFolder", folder },
    );
  }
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
): Promise<CheckProblem | undefined> {
  try {
    return await withTimeout(
      check(named),
      timeoutMs,
      `timed out checking ${named.path} after ${timeoutMs} ms`,
    );
  } catch {
    return problem(
      named.setting,
      unanswered,
      named.path,
      unanswered === "folderUnreachable"
        ? { kind: "mountFolder", folder: named.path }
        : { kind: "changeSetting", setting: named.setting },
    );
  }
}

/**
 * The problems a run of the configuration at `configFile` would meet in the
 * files and folders it names, as this process sees them: each shared folder,
 * then each file. Each is checked under the connection's
 * `server_connect_timeout_ms`, the bound a run's folder check has. Nothing is
 * written, and no file's contents are read.
 *
 * @throws {OperatorConfigError} where the file is missing, cannot be read or
 *   parsed, or is not a valid configuration, naming the file and the cause.
 * @throws {UsageError} for a path written in a form that cannot name a file
 *   here, as a run refuses it.
 */
export async function configurationProblems(
  configFile: string,
): Promise<CheckProblem[]> {
  const { spec } = readConfigAsWritten(configFile);
  const timeoutMs =
    spec.connection.options?.serverConnectTimeoutMs ??
    DEFAULT_SERVER_CONNECT_TIMEOUT_MS;
  const found = await Promise.all([
    ...foldersNamed(spec).map((named) =>
      bounded(named, folderProblem, "folderUnreachable", timeoutMs),
    ),
    ...filesNamed(spec, configFile).map((named) =>
      bounded(named, fileProblem, "fileUnreadable", timeoutMs),
    ),
  ]);
  return found.filter((entry): entry is CheckProblem => entry !== undefined);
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

/** What each remedy tells the operator to do. */
function remedyText(remedy: CheckRemedy): string {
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
      `    To fix, ${remedyText(remedy)}`,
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
          "exits 78. Runs no exchange, reads no credential, and writes\n" +
          "nothing.",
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

export async function handler(argv: Arguments): Promise<void> {
  let closeLogging: (() => void) | undefined;
  try {
    await runOrExit("check", async () => {
      const { close } = configureLogging({
        logLevel: logLevelFlag(argv),
        logFile: singleValue(argv, "log-file") as string | undefined,
        name: "check",
      });
      closeLogging = close;
      const configPath = configFileFlag(argv);
      const problems = await configurationProblems(configPath);
      if (argv["json"] === true) {
        const output: CheckOutput = { version: CHECK_OUTPUT_VERSION, problems };
        process.stdout.write(`${asciiSafeJsonText(JSON.stringify(output))}\n`);
      } else process.stdout.write(`${problemsReport(configPath, problems)}\n`);
      // Not process.exit: the report may still be draining to a pipe.
      if (problems.length > 0) process.exitCode = CHECK_PROBLEMS_EXIT_CODE;
    });
  } finally {
    closeLogging?.();
  }
}
