import type { Argv, Arguments } from "yargs";
import logLibrary from "loglevel";

import { defaultSigningFolder } from "@alcove/cli-contract/signing-identity-location";
import { UsageError } from "@alcove/errors/errors";
import { proxyFailureSteps } from "@alcove/connection-settings/environmentProxy";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import {
  KEY_STORE_CHECK_DOC_URL,
  SHARED_FOLDER_CHECK_DOC_URL,
} from "../docLinks";
import { runKeyStoreChecks } from "../doctor/keyStore";
import { runMountChecks } from "../doctor/mount";
import { runProbe } from "../doctor/probe";
import { readSmbMountInput, readSmbProbeInput } from "../doctor/smbEnvironment";
import type { DoctorMode, DoctorReport } from "../doctor/verdict";
import {
  DOCTOR_EXIT_CODE,
  overallOf,
  verdictJson,
  verdictLines,
} from "../doctor/verdict";
import { registerMovedCommands } from "../movedCommands";
import {
  addLoggingOptions,
  configFileFlag,
  EXCHANGE_CONFIG_FILE_DESCRIPTION,
} from "../optionDefinitions";
import { runOrExit } from "../util/exit";
import { declarePositionals } from "../util/positionals";
import { parseOrExit, singleValue } from "../util/flags";
import { configureLogging, logLevelFlag } from "../util/logging";
import { configuredVaultKeyStore } from "../config/exchangeConfig";
import {
  builder as hostKeyBuilder,
  handler as hostKeyHandler,
} from "./probeHostKey";

// `alcove doctor` answers "why did the file drop not work" before an exchange
// is attempted: `doctor probe` checks over the network as smbclient sees it,
// `doctor mount` through the kernel as a mounted folder. Connection inputs come
// from the SMB_* environment, never flags, so a password never becomes an argv
// value. `doctor key-store` checks the Vault secret a `key_store` block names,
// and `doctor host-key` reads an SFTP server's host key. Full behavior and the
// `--json` verdict contract: docs/CLI.md, "Checking a network shared folder",
// and docs/spec/CLI_DOCTOR.md.

/**
 * Add the options every check printing the doctor verdict takes: `--json` and
 * the logging options.
 */
export function doctorOptions(cmd: Argv): Argv {
  return addLoggingOptions(
    cmd.option("json", {
      type: "boolean",
      default: false,
      describe:
        "print the machine-readable verdict on stdout instead of the " +
        "human-readable check lines",
    }),
  );
}

/** Handler for `alcove doctor probe`. */
export function probeHandler(argv: Arguments): Promise<void> {
  return runDoctorChecks(argv, "probe", "doctor-probe", () =>
    runProbe(readSmbProbeInput(process.env)),
  );
}

/** Handler for `alcove doctor mount DIRECTORY`. */
export function mountHandler(argv: Arguments): Promise<void> {
  return runDoctorChecks(argv, "mount", "doctor-mount", () =>
    runMountChecks(
      // Backslashes are folded on ingestion, the convention every
      // operator-supplied local path in the CLI follows.
      (singleValue(argv, "directory") as string).replace(/\\/g, "/"),
      readSmbMountInput(process.env),
    ),
  );
}

/** Handler for `alcove doctor key-store`. */
export function keyStoreHandler(argv: Arguments): Promise<void> {
  return runDoctorChecks(argv, "key-store", "doctor-key-store", () =>
    checkKeyStore(configFileFlag(argv)),
  );
}

/** The refusal of `doctor key-store` for a configuration with no `key_store`. */
export const KEY_STORE_CHECK_NO_BLOCK =
  "doctor key-store checks the Vault secret a key_store block names, and " +
  "this configuration has none. Nothing was contacted. Name the " +
  "configuration that has one with --config-file.";

/**
 * Run `doctor key-store` against the Vault secret the `key_store` block of
 * the configuration at `configFile` names. Nothing is written to it.
 *
 * @internal exported for testing
 * @throws {UsageError} where the configuration has no `key_store` block.
 */
export async function checkKeyStore(configFile: string): Promise<DoctorReport> {
  const store = configuredVaultKeyStore(configFile);
  if (store === undefined) throw new UsageError(KEY_STORE_CHECK_NO_BLOCK);
  return runKeyStoreChecks(store);
}

export function builder(cmd: Argv): Argv {
  // A native Windows install has no `smbclient`, which the probe needs.
  const sharedFolderHelp =
    process.platform === "win32" && !defaultSigningFolder().inImage
      ? "Check a network shared folder before an exchange: run doctor mount\n" +
        "on its network path. doctor probe does not finish here. Check the\n"
      : "Check a network shared folder before an exchange: doctor probe over\n" +
        "the network, doctor mount through the mount. Run both. Check the\n";
  return registerMovedCommands(
    cmd
      .usage(
        "Usage: $0 doctor <probe | mount DIRECTORY | key-store | " +
          "host-key SFTP_URL> [options]\n\n" +
          sharedFolderHelp +
          "Vault secret a key_store block names: doctor key-store. Read an\n" +
          "SFTP server's host-key fingerprint: doctor host-key.",
      )
      .command(
        "probe",
        "Check the shared folder over the network, without mounting it",
        (probe) =>
          doctorOptions(
            declarePositionals(probe, { command: "doctor probe", usage: "" }),
          )
            .usage("Usage: $0 doctor probe [options]")
            .epilog(
              "Reads the connection from the environment, not from flags: " +
                "SMB_SERVER, SMB_SHARE, and SMB_USER are required; SMB_PASS, " +
                "SMB_PATH, SMB_DOMAIN, SMB_DIALECT, SMB_MARKER, and SMB_TOKEN " +
                `are optional. See ${SHARED_FOLDER_CHECK_DOC_URL}`,
            ),
        probeHandler,
      )
      .command(
        "mount [directory]",
        "Check an already-mounted shared folder",
        (mount) =>
          doctorOptions(
            declarePositionals(mount, {
              command: "doctor mount",
              usage: "DIRECTORY [options]",
              required: ["directory"],
            }),
          )
            .usage("Usage: $0 doctor mount DIRECTORY [options]")
            .epilog(
              "Reads SMB_MARKER and SMB_TOKEN from the environment to find the " +
                "marker a doctor probe left; without them the cross-check is " +
                `skipped. See ${SHARED_FOLDER_CHECK_DOC_URL}`,
            )
            .positional("directory", {
              type: "string",
              describe: "the mounted shared folder to check",
              demandOption: true,
            }),
        mountHandler,
      )
      .command(
        "key-store",
        "Check the Vault secret the configuration's key_store block names",
        (keyStore) =>
          doctorOptions(
            declarePositionals(keyStore, {
              command: "doctor key-store",
              usage: "",
            }).option("config-file", {
              type: "string",
              describe: EXCHANGE_CONFIG_FILE_DESCRIPTION,
            }),
          )
            .usage("Usage: $0 doctor key-store [options]")
            .epilog(
              "Signs in to Vault as a run does, reads the secret, and asks " +
                "Vault whether this run's token may make the write a run " +
                "makes. Writes nothing to the secret. " +
                `See ${KEY_STORE_CHECK_DOC_URL}`,
            ),
        keyStoreHandler,
      )
      .command(
        "host-key [sftp-url]",
        "Read and print an SFTP server's host-key fingerprint (no credential sent)",
        hostKeyBuilder,
        hostKeyHandler,
      ),
    ["doctor"],
  ).demandCommand(
    1,
    "specify which checks to run: `doctor probe`, `doctor mount DIRECTORY`, " +
      "`doctor key-store`, or `doctor host-key SFTP_URL`",
  );
}

/**
 * `report` with what to check about the network's proxy after the action of
 * each failed check whose host was not reached through it: the relay or
 * registrar a `relay` check names, and Vault for a `key-store` one.
 */
function withProxySteps(report: DoctorReport): DoctorReport {
  if (report.mode !== "relay" && report.mode !== "key-store") return report;
  return {
    ...report,
    checks: report.checks.map((check) => {
      const steps =
        check.status === "fail"
          ? proxyFailureSteps(check.url ?? check.registrar)
          : [];
      return steps.length === 0
        ? check
        : { ...check, action: [check.action, ...steps].join(" ").trim() };
    }),
  };
}

/**
 * Run one doctor check and print its verdict: the human check lines, or the
 * `--json` document with `--json`. `check` is handed the writer for lines a
 * check states before it contacts anything, which is written at every log
 * level. The check lines are written at `info`, and those of a `relay` verdict
 * that is not `ok` at `warn` and `error` too. The exit code is the verdict's.
 */
export async function runDoctorChecks(
  argv: Arguments,
  mode: DoctorMode,
  loggerName: string,
  check: (
    writeStatementLine: (line: string) => void,
  ) => DoctorReport | Promise<DoctorReport>,
): Promise<void> {
  const logLevel = parseOrExit(() => logLevelFlag(argv));
  const {
    log,
    writePlainLine,
    close: closeLogging,
  } = parseOrExit(() =>
    configureLogging({
      logLevel,
      logFile: singleValue(argv, "log-file") as string | undefined,
      name: loggerName,
    }),
  );

  const writesCheckLines = (report: DoctorReport): boolean =>
    log.getLevel() <=
    (mode === "relay" && overallOf(report) !== "ok"
      ? logLibrary.levels.ERROR
      : logLibrary.levels.INFO);
  const writeLine = (line: string): void =>
    writePlainLine(redactAndSanitizeForDisplay(line));
  // Reached by the operator-input faults readSmbProbeInput and
  // readSmbMountInput raise (doctor/smbEnvironment), by a configuration
  // checkRelay or checkKeyStore cannot load or refuses, and by anything the
  // checks did not turn into a verdict -- a failing tool becomes a verdict
  // rather than a throw. exitCodeForError classifies whichever arrives.
  try {
    await runOrExit(log, async () => {
      const report = withProxySteps(await check(writeLine));
      emit(
        report,
        argv["json"] === true,
        writesCheckLines(report) ? writeLine : () => undefined,
      );
      // Not process.exit: the verdict may still be draining to a pipe, and the
      // exit code is the caller's whole machine-readable answer when --json is
      // not in use.
      process.exitCode = DOCTOR_EXIT_CODE[overallOf(report)];
    });
  } finally {
    closeLogging();
  }
}

/**
 * Write the verdict: the `--json` document goes to stdout alone (one line,
 * `console.log`); the human check lines go through `writeLine`, which writes
 * to the logger's destination unprefixed, gated by the log level, and escaped
 * there since the lines contain server-controlled bytes (an
 * NT_STATUS token, smbclient's own output) and configuration text (a TURN
 * url). Full contract for both forms, including the JSON line's own ASCII
 * encoder: docs/spec/CLI_DOCTOR.md.
 */
function emit(
  report: DoctorReport,
  json: boolean,
  writeLine: (line: string) => void,
): void {
  if (json) {
    console.log(verdictJson(report));
    return;
  }
  for (const line of verdictLines(report)) writeLine(line);
}
