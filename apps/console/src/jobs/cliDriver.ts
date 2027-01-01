import path from "node:path";

import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

import {
  COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  DEFAULT_MAX_DISPLAY_LENGTH,
  DISPLAY_TRUNCATION_MARKER,
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import {
  TEARDOWN_LEFTOVER_FILES_CLAUSE,
  TEARDOWN_NOTICE_OPENING,
} from "@alcove/connection/transportTeardownNotice";
import {
  createPrivateKeyStreamRedactor,
  redactAndFitUnescaped,
  sanitizeErrorChainLinks,
  sanitizeSpansKeepingLineBreaks,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { LOG_LINE_PREFIX } from "@alcove/untrusted-text/logger";
import { MAX_PAYLOAD_ENTRIES } from "@alcove/linkage-terms/linkageTermsSchema";
import { failureCauseFromUntrusted } from "@alcove/failure-causes/failureCause";
import { messageFromReceivedSpans } from "@alcove/untrusted-text/operatorSuppliedText";
import { parseBoundedJson } from "@alcove/untrusted-text/boundedJson";
import { partnerOriginText } from "@alcove/untrusted-text/partnerOriginText";

import {
  PERSISTENCE_LOSS_EXIT_CODE,
  WARNING_EVENT_ML_DSA_87_NOT_CHECKED,
  failureCauseStreamField,
  isErrorEventPartnerCertificate,
  isEventType,
  isOlderVersionSide,
  isProgressPercent,
  isWarningSourceWithOwnText,
  ownProgressStep,
  termsSummaryFromUntrusted,
  unknownEventNotice,
} from "@alcove/cli-contract";

import {
  ERROR_MESSAGE_CHAIN_FIELD,
  ERROR_NEXT_STEP_FIELD,
  ERROR_NEXT_STEP_SPANS_FIELD,
  ERROR_PROXY_STEPS_FIELD,
} from "@alcove/console-job-api/relayErrorChain";
import { WARNING_FINISHED_MESSAGE_FIELD } from "@alcove/console-job-api/relayedNoticeSources";
import { WARNING_MESSAGE_SPANS_FIELD } from "@alcove/console-job-api/relayEvent";

import { allowBlankColumnFlag, identityFlag } from "./capturedCliChild";
import { cliChildStopWiring, signalCliChild } from "./cliChildStop";
import { PAYLOAD_RECEIVE_TAKEN_SOURCE } from "./payloadReceiveTakenNotice";

import type { ChildProcess } from "node:child_process";
import type { DisplaySpan } from "@alcove/untrusted-text/operatorSuppliedText";
import type { FailureCause } from "@alcove/failure-causes/failureCause";
import type { PartnerOriginText } from "@alcove/untrusted-text/partnerOriginText";
import type { Readable } from "node:stream";
import type { RelayEvent } from "@alcove/console-job-api/relayEvent";

/**
 * The closed vocabulary of `source` values on the `warning` events the console
 * relay composes itself, as opposed to the CLI values it passes through from fd
 * 3 (`WARNING_SOURCES` in packages/cli-contract/src/warningSources.ts,
 * published in docs/spec/CLI_EVENTS.md). Every value here is disjoint from that set, so a
 * supervisor reading one job stream tells a relay degradation from a CLI notice
 * by the field alone.
 *
 * docs/spec/SERVER_JOB_SUBPROCESS.md (Warning sources on the job stream) is the
 * registry every value is described in, and where a new synthesized notice
 * claims one. A value here that collides with a CLI one fails
 * relayWarningSources.test.ts.
 */
export const RELAY_WARNING_SOURCES = [
  "relayStreamUnavailable",
  "relayStreamOversizedLine",
  "relayStreamReadError",
  "relayUnparsableEvent",
  "relayUnknownEvent",
  "relayProcessError",
  "relayRendezvousPreflight",
  "relaySettingsEdit",
] as const;

/** One {@link RELAY_WARNING_SOURCES} value; see that list. */
export type RelayWarningSource = (typeof RELAY_WARNING_SOURCES)[number];

/**
 * A `warning` event the relay composed itself, for the job's event buffer.
 * `source` is a required parameter rather than a defaulted one, so a new
 * synthesized notice cannot reach the stream without claiming a value of its
 * own. `degraded` marks the fd-3 relay degradations, whose text says the relay
 * lost part of the CLI's stream rather than what the exchange did.
 *
 * The message is not re-sanitized here: a manager-composed event bypasses the
 * trust-boundary pass {@link validateAndSanitizeEvent} runs over the CLI's own
 * lines, so each call site composes the text the console sink escapes once as it
 * renders it.
 */
export function buildSynthesizedWarningEvent(
  source: RelayWarningSource,
  message: string,
  options: { degraded?: boolean } = {},
): RelayEvent {
  return {
    v: 1,
    type: "warning",
    source,
    message,
    ...(options.degraded === true ? { degraded: true } : {}),
  };
}

/**
 * How a driven CLI run terminated, reconciled with the CLI's terminal-event
 * contract (docs/spec/CLI_EVENTS.md, Terminal-event guarantees):
 * - `succeeded`: exit 0.
 * - `failed`: an organic failure (exit 64/69/70/76/77/1), with the code recorded.
 * - `cancelled`: an interrupt (exit 130 for SIGINT, 143 for SIGTERM), the
 *   legitimate "no terminal event + signal exit" case, or any failed exit of a
 *   run the operator cancelled before it reported its end
 *   ({@link exitAfterCancel}).
 * - `completedWithPersistenceLoss`: {@link PERSISTENCE_LOSS_EXIT_CODE}. The
 *   exchange completed and a local write did not, so the run must not be
 *   repeated -- re-running would re-send this party's data for an exchange that
 *   already happened. What was lost is named by the `warning` events the CLI
 *   emitted before its terminal event, which the relay already holds.
 */
type JobOutcome =
  "succeeded" | "failed" | "cancelled" | "completedWithPersistenceLoss";

/** The reconciled terminal state of a CLI run. */
export interface JobTerminalState {
  outcome: JobOutcome;
  /** The process exit code, when the child exited rather than dying to a signal. */
  exitCode: number | null;
  /** The signal that killed the child, when it died to one. */
  signal: NodeJS.Signals | null;
}

/**
 * What the run left behind besides its exit, delivered with the terminal state
 * so a run whose fd-3 stream said nothing still has a cause to report.
 */
export interface CliRunDiagnostics {
  /**
   * The message the child's stderr ends on ({@link lastStderrMessage}),
   * read off a tail bounded to the retention cap, with private-key material
   * already redacted out of the stream it was clipped from
   * ({@link attachStderrTail}); null when the child wrote none.
   *
   * BRANDED at that read, which is this console's decode chokepoint for the
   * child's output: the bytes are whatever the run wrote, a partner fragment
   * it rendered into a message among them, so the type refuses the forms that
   * would compose them into this console's own copy and leaves
   * `errorWithPartnerCauseLinks` the one way to put them in front of an
   * operator. Otherwise RAW, because its sink is the console seat, which
   * escapes the cause link it rides once as it renders it: escaping here as
   * well would double every literal backslash on its way to the operator
   * (CONTRIBUTING.md, Operator-facing escaping).
   */
  stderrTail: PartnerOriginText | null;
  /**
   * Whether that tail holds the CLI's report that its transport close left this
   * party's protocol files in the shared exchange directory
   * ({@link TEARDOWN_LEFTOVER_FILES_CLAUSE}).
   *
   * Read where the tail is still a plain string, since the branded type answers
   * nothing about its own bytes, and read from the tail because the report
   * takes no other channel: the CLI writes it on its operator log after the
   * run's terminal event, and nothing goes on fd 3 past that
   * (docs/spec/CLI_EVENTS.md, Terminal-event guarantees).
   */
  transportTeardownOverran: boolean;
}

/** Callbacks the job manager wires into a driven run. */
export interface CliDriverHandlers {
  /** A validated, sanitized fd-3 event. */
  onEvent: (event: RelayEvent) => void;
  /**
   * A degradation notice (a malformed/unknown fd-3 line, or an oversized stream)
   * reported as a synthesized warning rather than crashing the relay. `source`
   * names which degradation it is, one of {@link RELAY_WARNING_SOURCES}.
   */
  onDegraded: (source: RelayWarningSource, message: string) => void;
  /** The run's reconciled terminal state, delivered exactly once. */
  onTerminal: (state: JobTerminalState, diagnostics: CliRunDiagnostics) => void;
}

/** A handle on a running CLI child, exposing only signal delivery. */
export interface CliDriverHandle {
  /** Deliver a signal to the child ({@link signalCliChild}). Returns false if
   * the child already exited. */
  signal: (signal: NodeJS.Signals) => boolean;
  /** Whether the child is still running. */
  isRunning: () => boolean;
}

/** The environment variable that overrides the CLI binary path. */
export const JOB_CLI_BINARY_ENV = "JOB_CLI_BINARY";

/**
 * The workspace-relative default for the built CLI entry, resolved from this
 * module's location up to the repo root. Used when {@link JOB_CLI_BINARY_ENV} is
 * unset. This module lives at apps/console/src/jobs/, so four levels up is the
 * workspace root.
 */
function defaultCliBinaryPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(
    here,
    "..",
    "..",
    "..",
    "..",
    "apps",
    "cli",
    "dist",
    "index.js",
  );
}

/**
 * Resolve the CLI binary path: the {@link JOB_CLI_BINARY_ENV} override when set
 * (used both by production overrides and by tests pointing the driver at a stub),
 * otherwise the workspace-relative built entry.
 */
export function resolveCliBinaryPath(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const override = env[JOB_CLI_BINARY_ENV];
  if (override !== undefined && override.length > 0) return override;
  return defaultCliBinaryPath();
}

/**
 * The maximum length of child stderr retained as a diagnostic tail, in UTF-16
 * code units. Bounded so a chatty or hostile child cannot grow server memory
 * without limit.
 */
const STDERR_TAIL_CAP = 16_384;

/**
 * The maximum length of one fd-3 line, in UTF-16 code units. A longer line is
 * discarded as oversized, and the reader never buffers more than this of an
 * unterminated one.
 *
 * @internal exported for testing
 */
export const FD3_LINE_CAP = 1_048_576;

/** The CLI log level a diagnostic run asks for. */
const DIAGNOSTIC_LOG_LEVEL = "debug";

/** The run controls both spawn helpers accept: the recovery sweep, and the log
 * file a diagnostic run captures to. Both are server-decided -- the sweep from a
 * validated boolean on the intent, the path from the job's own workdir. */
export interface CliRunControls {
  /** Pass `--sweep-exchange-files`, the CLI's own pre-rendezvous recovery of a
   * directory a crashed prior run left protocol files in. */
  sweepExchangeFiles: boolean;
  /** The workdir-contained file the run's debug-level log is captured to, or
   * undefined for a run at today's verbosity with no capture. */
  logFilePath: string | undefined;
}

/**
 * The extra argv a run's diagnostic and recovery choices contribute, shared by
 * both invocation forms so they cannot state them differently.
 *
 * A diagnostic run raises the CLI's log level, turns on `--verbose`, and routes
 * output to `--log-file` in the job's workdir; the log path is always composed
 * server-side, never from a request. `--sweep-exchange-files` passes straight
 * through to the CLI, which owns the protocol-file classification and the
 * retain-mode guard.
 *
 * Every value-bearing flag uses the single `--flag=value` token form, so a
 * value cannot be misparsed by yargs as its own flag.
 */
function runControlArgv(controls: CliRunControls): Array<string> {
  return [
    ...(controls.sweepExchangeFiles ? ["--sweep-exchange-files"] : []),
    ...(controls.logFilePath !== undefined
      ? [
          `--log-level=${DIAGNOSTIC_LOG_LEVEL}`,
          "--verbose",
          `--log-file=${controls.logFilePath}`,
        ]
      : []),
  ];
}

/**
 * Spawn the CLI to run an `exchange` (config-and-key driven), wiring fd 3 for the
 * event stream. argv is assembled from a fixed template plus server-generated
 * absolute paths. The one path holding a client value is `inputPath`: the mounted
 * `inputFile.name`, admitted to a single safe segment and joined under the
 * server-anchored input mount, so the argv element is always an absolute path
 * passed positionally -- no client string is ever an interpretable token or flag.
 * The spawn itself (and the no-shell / fd-3 rationale) is {@link runCliChild}.
 */
export function spawnExchangeJob(args: {
  binaryPath: string;
  configPath: string;
  keyPath: string;
  inputPath: string;
  workdir: string;
  /** The directory the child runs in, where it is not `workdir`: the working
   * folder for a run of the operator's own file in place, which reads a
   * relative `@path` from there as `alcove exchange` run in that folder does. */
  cwd?: string;
  /** `--server-*=@<path>` tokens, each one argv element naming a credential
   * file the console checked, that replace the configuration's own credential
   * for this run. */
  credentialArgs?: Array<string>;
  eventStream: boolean;
  /** This run's diagnostic and recovery choices (see {@link CliRunControls}). */
  runControls: CliRunControls;
  handlers: CliDriverHandlers;
  /**
   * Extra environment variables merged into the child's minimal environment.
   * The production driver passes none; the driver tests use it to configure the
   * stub CLI. Not a channel for client input: it is set only by the server-side
   * caller, never derived from a request.
   */
  extraEnv?: NodeJS.ProcessEnv;
}): CliDriverHandle {
  const { binaryPath, configPath, keyPath, inputPath } = args;
  const { workdir, handlers, eventStream, extraEnv } = args;

  // Fixed argv template. Every element is a server constant or a server-anchored
  // absolute path; the one path with a client-derived segment (inputPath's final
  // name) is passed positionally, never as an interpretable token or flag. A
  // credential token joins its flag and its `@path`, which the operator may
  // have typed, in one element, so the path is never read as a flag.
  const argv: Array<string> = [
    binaryPath,
    "exchange",
    "--config-file",
    configPath,
    "--key-file",
    keyPath,
    ...(args.credentialArgs ?? []),
    ...runControlArgv(args.runControls),
    ...(eventStream ? ["--event-stream"] : []),
    inputPath,
    outputFolderArgument(workdir),
  ];

  return runCliChild(argv, args.cwd ?? workdir, handlers, extraEnv);
}

/**
 * Spawn the CLI to run a zero-setup exchange -- the positional `$0` form
 * (`alcove URL INPUT OUTPUT`), no subcommand token, no `--config-file`, no
 * `--key-file`, and never `--save`: it infers its terms from the input file,
 * holds no shared secret, and persists nothing beyond the run's own artifacts.
 * `connectionArgs` (the URL and, for sftp, the `--server-*` flags) and
 * `optionArgs` (the retain-mode trio, `--peer-id`, connection tuning) are built
 * server-side by {@link zeroSetupSftpArgv} / {@link zeroSetupFiledropArgv} and
 * {@link zeroSetupOptionsArgv}; every credential in them is an `@path`
 * reference, so no secret byte is on argv. `identity` and `linkageStrategy`
 * forward as single `--flag=value` tokens so a `-`-leading value cannot be
 * misparsed by yargs as its own flag. `deduplicate` forwards as the bare
 * `--deduplicate` and only when set: the flag defaults to off in the CLI and a
 * zero-setup run loads no configuration file for a `--no-` form to override.
 *
 * Shares the post-spawn tail with {@link spawnExchangeJob} through
 * {@link runCliChild}; the two differ only in the argv they build.
 */
export function spawnZeroSetupJob(args: {
  binaryPath: string;
  connectionArgs: Array<string>;
  optionArgs: Array<string>;
  inputPath: string;
  workdir: string;
  eventStream: boolean;
  /** This run's diagnostic and recovery choices (see {@link CliRunControls}). */
  runControls: CliRunControls;
  identity?: string;
  linkageStrategy?: "cascade" | "single-pass";
  /** This party's own side of the matching cardinality; emitted only when set. */
  deduplicate?: boolean;
  /** The field delimiter this run reads its input by and writes its result with;
   * emitted only when set, and an unset one reads and writes commas. */
  csvDelimiter?: string;
  /** The columns that may be blank in every row, one flag each. */
  allowedBlankColumns?: ReadonlyArray<string>;
  /** See {@link spawnExchangeJob}'s `extraEnv`; identical server-only channel. */
  extraEnv?: NodeJS.ProcessEnv;
  handlers: CliDriverHandlers;
}): CliDriverHandle {
  const { binaryPath, connectionArgs, inputPath } = args;
  const { workdir, handlers, eventStream, extraEnv } = args;
  const { identity, linkageStrategy, deduplicate, optionArgs } = args;
  const { csvDelimiter, allowedBlankColumns = [] } = args;

  // The URL is the first positional (connectionArgs[0]); input and output are the
  // trailing positionals. Every value-bearing flag is a single `--flag=value`
  // token, never a two-token pair, so a `-`-leading value cannot be misparsed by
  // yargs as its own flag. Boolean flags hold no value and stay bare. No
  // subcommand token, no --config-file/--key-file, no --save.
  const argv: Array<string> = [
    binaryPath,
    ...connectionArgs,
    ...optionArgs,
    ...(identity !== undefined ? [identityFlag(identity)] : []),
    ...(linkageStrategy !== undefined
      ? [`--linkage-strategy=${linkageStrategy}`]
      : []),
    ...(deduplicate === true ? ["--deduplicate"] : []),
    ...(csvDelimiter !== undefined ? [`--csv-delimiter=${csvDelimiter}`] : []),
    ...allowedBlankColumns.map(allowBlankColumnFlag),
    ...runControlArgv(args.runControls),
    ...(eventStream ? ["--event-stream"] : []),
    inputPath,
    outputFolderArgument(workdir),
  ];

  return runCliChild(argv, workdir, handlers, extraEnv);
}

/**
 * The OUTPUT positional of a driven run: the job's workdir, spelled with a
 * trailing separator so the CLI takes it as a folder without a stat of its
 * own. The CLI writes the record, keys and receipt in that folder
 * beside the result, under the same stamp
 * ({@link @alcove/console-job-api/runArtifactNames}), whatever directory it
 * runs in.
 */
export function outputFolderArgument(workdir: string): string {
  return workdir.endsWith(path.sep) ? workdir : `${workdir}${path.sep}`;
}

/**
 * Spawn `node argv` for a driven CLI run and attach the shared readers: the fd-3
 * event stream, the bounded stderr tail, and the terminal-state reconciliation.
 * `argv[0]` is the CLI binary path; `shell` is never used, so every element is an
 * allowlisted argv token, not an interpretable shell string. The one path holding
 * a client-derived segment (the input file's final name) is always passed
 * positionally, never as a flag. Shared by {@link spawnExchangeJob} and
 * {@link spawnZeroSetupJob}, which each contribute only their argv builder.
 *
 * `spawn` (not `execFile`) is used by design: passing an argv ARRAY with
 * `shell: false` gives the same allowlisted-argv, no-shell safety, but unlike
 * `execFile` it exposes the fd-3 pipe the event stream requires (`execFile`
 * caps stdio at three pipes and cannot hold fd 3).
 */
function runCliChild(
  argv: Array<string>,
  cwd: string,
  handlers: CliDriverHandlers,
  extraEnv: NodeJS.ProcessEnv | undefined,
): CliDriverHandle {
  const stopWiring = cliChildStopWiring();
  const child = spawn(process.execPath, [CLI_CHILD_NODE_FLAG, ...argv], {
    cwd,
    // Nothing reads the child's stdout, and an unread pipe would stall a child
    // writing past the pipe buffer short of its exit.
    stdio: [stopWiring.stdin, "ignore", "pipe", "pipe"],
    shell: false,
    windowsHide: stopWiring.windowsHide,
    env: { ...sanitizedChildEnv(), ...stopWiring.env, ...extraEnv },
  });

  attachFd3Reader(child, handlers);
  attachTerminalReconciliation(child, handlers, attachStderrTail(child));

  return {
    signal: (signal) => signalCliChild(child, signal),
    isRunning: () => child.exitCode === null && child.signalCode === null,
  };
}

/**
 * The node flag every console-started CLI process gets ahead of the binary
 * path, as the image's entrypoint starts the CLI: the PSI engine releases its
 * transient allocations through the global gc it exposes.
 */
export const CLI_CHILD_NODE_FLAG = "--expose-gc";

/**
 * The variables Windows sets that a CLI process there reads, itself or through
 * the system: LOCALAPPDATA names the folder its signing identity is in, and
 * USERPROFILE is its home folder (Node's `os.homedir`). SYSTEMROOT is where
 * the CLI finds the `icacls`, `whoami` and PowerShell it runs, and Windows the
 * system libraries of those and of Node. TEMP is Node's temporary folder, and
 * TMP the one Windows gives those programs, read before TEMP.
 */
const WINDOWS_CHILD_ENV = [
  "LOCALAPPDATA",
  "SYSTEMROOT",
  "TEMP",
  "TMP",
  "USERPROFILE",
] as const;

/**
 * The variables the CLI reads the network's proxy from, in both spellings.
 * One can hold the proxy's password, which the CLI never prints.
 */
const PROXY_CHILD_ENV = [
  "HTTPS_PROXY",
  "https_proxy",
  "HTTP_PROXY",
  "http_proxy",
  "NO_PROXY",
  "no_proxy",
  "NODE_USE_ENV_PROXY",
] as const;

/**
 * A minimal child environment, so the driven CLI inherits no ambient secrets
 * from the server process and behaves deterministically. It forwards, each
 * only when the server has it, PATH, HOME, LANG, LC_ALL and TZ; the OpenSSL
 * configuration OPENSSL_CONF and OPENSSL_MODULES, so the CLI uses the same
 * crypto provider as the server (on the -fips image, the FIPS provider); and
 * the operator's Node settings NODE_EXTRA_CA_CERTS and NODE_OPTIONS, so the CLI
 * trusts the certificate authority and runs under the heap ceiling the server
 * was started with; {@link PROXY_CHILD_ENV}; and ALCOVE_SIGNING_DIR and
 * XDG_CONFIG_HOME, so the CLI finds the signing identity where the console
 * does, ALCOVE_SIGNING_DIR made absolute from the console's own directory,
 * since a child's differs. The job's own inputs reach the child through files
 * in its workdir, not the environment. Shared with the host-key probe driver
 * ({@link ../jobs/sftpProbe}), which spawns the same CLI binary under the same
 * minimal environment. On Windows it also forwards
 * {@link WINDOWS_CHILD_ENV}.
 */
export function sanitizedChildEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of [
    "PATH",
    "HOME",
    "LANG",
    "LC_ALL",
    "TZ",
    "OPENSSL_CONF",
    "OPENSSL_MODULES",
    "NODE_EXTRA_CA_CERTS",
    "NODE_OPTIONS",
    ...PROXY_CHILD_ENV,
    "ALCOVE_SIGNING_DIR",
    "XDG_CONFIG_HOME",
    ...(process.platform === "win32" ? WINDOWS_CHILD_ENV : []),
  ]) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  if (env.ALCOVE_SIGNING_DIR)
    env.ALCOVE_SIGNING_DIR = path.resolve(env.ALCOVE_SIGNING_DIR);
  return env;
}

/**
 * Line-buffer fd 3 as NDJSON. Each complete line is parsed, schema-validated
 * against the v1 vocabulary, and every string field sanitized before it reaches
 * the handler. A malformed or unknown line does not crash the relay: it is
 * reported as a degradation notice and dropped. The size cap applies to each
 * line on its own, so an oversized line costs only itself, and it bounds the
 * buffer so an unterminated flood cannot grow without limit.
 *
 * @internal exported for unit tests, which drive the stream-level degradations
 * (an absent fd 3, a read error on it) a spawned child cannot stage.
 */
export function attachFd3Reader(
  child: ChildProcess,
  handlers: CliDriverHandlers,
): void {
  const fd3Raw = child.stdio[3];
  if (
    fd3Raw === null ||
    fd3Raw === undefined ||
    typeof fd3Raw === "number" ||
    typeof (fd3Raw as Readable).setEncoding !== "function"
  ) {
    handlers.onDegraded(
      "relayStreamUnavailable",
      "CLI event stream (fd 3) was not available",
    );
    return;
  }
  const fd3 = fd3Raw as Readable;
  let buffer = "";
  // Set once an oversized line has been reported while still unterminated, so
  // the rest of it is dropped up to its newline rather than parsed as a line.
  let discardingOversizedLine = false;
  const reportOversizedLine = (): void =>
    handlers.onDegraded(
      "relayStreamOversizedLine",
      "CLI event stream line exceeded the size cap",
    );
  fd3.setEncoding("utf8");
  fd3.on("data", (chunk: string) => {
    buffer += chunk;
    let newlineIndex = buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);
      if (discardingOversizedLine) discardingOversizedLine = false;
      else if (line.length > FD3_LINE_CAP) reportOversizedLine();
      else handleFd3Line(line, handlers);
      newlineIndex = buffer.indexOf("\n");
    }
    if (buffer.length > FD3_LINE_CAP) {
      if (!discardingOversizedLine) reportOversizedLine();
      discardingOversizedLine = true;
      buffer = "";
    }
  });
  fd3.on("end", () => {
    const trailing = buffer.trim();
    if (trailing.length > 0 && !discardingOversizedLine)
      handleFd3Line(trailing, handlers);
    buffer = "";
  });
  fd3.on("error", () => {
    handlers.onDegraded(
      "relayStreamReadError",
      "CLI event stream (fd 3) reported a read error",
    );
  });
}

/**
 * Parse and validate one fd-3 line. Uses a bounded JSON parse followed by a
 * structural check against the v1 vocabulary; anything that does not validate is
 * a degradation, not a crash.
 */
function handleFd3Line(line: string, handlers: CliDriverHandlers): void {
  const trimmed = line.trim();
  if (trimmed.length === 0) return;
  let parsed: unknown;
  try {
    parsed = parseBoundedJson(trimmed);
  } catch {
    handlers.onDegraded(
      "relayUnparsableEvent",
      "CLI emitted a non-JSON event line",
    );
    return;
  }
  const event = validateAndSanitizeEvent(parsed);
  if (event === null) {
    handlers.onDegraded("relayUnknownEvent", unknownCliEventNotice(parsed));
    return;
  }
  handlers.onEvent(event);
}

/**
 * The operator's notice for a parsed fd-3 value {@link validateAndSanitizeEvent}
 * refused: what arrived and what to do.
 */
function unknownCliEventNotice(value: unknown): string {
  return unknownEventNotice(value, {
    sender: "The command-line tool",
    reader: "this console",
    remedy:
      "Check that the console and the alcove command-line tool it runs " +
      "come from the same release.",
  });
}

/**
 * Validate a parsed fd-3 value against the v1 event schema -- its version and
 * its `type` -- and sanitize every string field (recursively, through arrays
 * and nested objects) before it is buffered or relayed -- defense in depth on
 * top of the CLI's own construction-time sanitizing -- save the two warning
 * fields below, which the seat escapes once. Returns null for anything that
 * does not match the schema.
 *
 * A `warning` event's own `message` keeps the wider
 * {@link WARNING_MESSAGE_MAX_DISPLAY_LENGTH} budget the CLI composed it to,
 * and is taken from the CLI's text before its escape rather than escaped here
 * ({@link relayedWarningMessage}); every other string (a stage label, a nested
 * value, an event's own keys) is escaped at the per-value default.
 *
 * A terminal `error` event's `message` crosses as a structured chain in
 * {@link ERROR_MESSAGE_CHAIN_FIELD} instead of one flat-capped value: up to
 * `MAX_ERROR_CAUSE_DEPTH` links, each escaped at
 * `COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH`, rebuilt by the seat (`errorMessageOf`
 * in `apps/web/src/psi/jobClient/serverJobExchangeDriver.ts`). Splitting first
 * keeps a later link's recovery instruction from being cut off by a single flat
 * 256-character cap.
 *
 * The chain field is the relay's own on every event type: a same-named key from
 * the source is dropped, then reassigned from this pass's own derivation, so no
 * source ever hands the seat a whole chain directly. A source key of
 * {@link WARNING_FINISHED_MESSAGE_FIELD} is dropped likewise, since the console
 * alone writes it (`withConsolePayloadReceiveTakenNotice`).
 *
 * Where the event's `nextStep` is the text its `message` ends with after a line
 * break, the chain is split from the report before that break and the step
 * crosses on its own, in parts too where one is this party's own
 * ({@link relayedErrorReport}). Its `proxySteps` cross as a
 * short list of lines ({@link relayedProxySteps}).
 *
 * A terminal `error` event's `cause` and `termsChange` are rebuilt from their
 * known fields only ({@link relayedFailureCause}, {@link relayedTermsChange}),
 * and dropped whole where they are not the shape the CLI emits -- a cause whose
 * kind has no row in the contract's `FAILURE_CAUSE_STREAM_FIELDS` among them --
 * so the event is still relayed and the seat reads its message instead. Its
 * `olderVersion` is kept only as one of the values the CLI emits, and its
 * `partnerCertificate` only as two distinct canonical fingerprints. A
 * `warning` event's `mlDsa87SelfSignature` is kept only as the one value the
 * CLI emits.
 *
 * An `ownProgress` event is rebuilt from its known fields, and one that is not
 * the shape the CLI emits becomes the event that clears it.
 *
 * A `payloadReceiveTaken` warning's `columns` is the other field left unescaped
 * ({@link relayedTakenColumnNames}): the console composes its notice from those
 * names for the run view's single escape, and escapes the served field itself
 * (`withConsolePayloadReceiveTakenNotice` in `./payloadReceiveTakenNotice.ts`).
 */
export function validateAndSanitizeEvent(value: unknown): RelayEvent | null {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return null;
  const record = value as Record<string, unknown>;
  if (record.v !== 1) return null;
  const type = record.type;
  if (!isEventType(type)) return null;
  if (type === "ownProgress") return { v: 1, type, ...ownProgressStep(record) };
  const sanitized: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(record)) {
    const outKey: string = sanitizeForDisplay(key);
    // A source key of a field only the console writes is dropped on every event
    // type. The ESCAPED key decides this, since that is the key that would land.
    if (
      outKey === ERROR_MESSAGE_CHAIN_FIELD ||
      outKey === WARNING_FINISHED_MESSAGE_FIELD
    )
      continue;
    if (
      type === "error" &&
      (outKey === ERROR_NEXT_STEP_FIELD ||
        outKey === ERROR_NEXT_STEP_SPANS_FIELD)
    )
      continue;
    if (type === "error" && outKey === ERROR_PROXY_STEPS_FIELD) {
      const steps = relayedProxySteps(field);
      if (steps !== undefined) sanitized[outKey] = steps;
      continue;
    }
    if (type === "error" && key === "termsChange") {
      const termsChange = relayedTermsChange(field);
      if (termsChange !== undefined) sanitized[outKey] = termsChange;
      continue;
    }
    if (type === "error" && key === "cause") {
      const cause = relayedFailureCause(field);
      if (cause !== undefined) sanitized[outKey] = cause;
      continue;
    }
    if (type === "error" && key === "olderVersion") {
      if (isOlderVersionSide(field)) sanitized[outKey] = field;
      continue;
    }
    if (type === "error" && key === "partnerCertificate") {
      if (isErrorEventPartnerCertificate(field))
        sanitized[outKey] = {
          pinned: field.pinned,
          presented: field.presented,
        };
      continue;
    }
    if (type === "warning" && key === "mlDsa87SelfSignature") {
      if (field === WARNING_EVENT_ML_DSA_87_NOT_CHECKED)
        sanitized[outKey] = field;
      continue;
    }
    if (
      type === "warning" &&
      key === "columns" &&
      record.source === PAYLOAD_RECEIVE_TAKEN_SOURCE
    ) {
      const names = relayedTakenColumnNames(field);
      if (names !== undefined) sanitized[outKey] = names;
      continue;
    }
    if (
      type === "warning" &&
      (key === "message" ||
        key === UNESCAPED_MESSAGE_FIELD ||
        key === UNESCAPED_MESSAGE_SPANS_FIELD ||
        outKey === WARNING_MESSAGE_SPANS_FIELD)
    )
      continue;
    // The partner's figure, kept only as the integer from 0 to 100 the CLI
    // emits; anything else is dropped, leaving the event that clears it.
    if (type === "partnerProgress" && key === "percent") {
      if (isProgressPercent(field)) sanitized[outKey] = field;
      continue;
    }
    sanitized[outKey] = sanitizeValue(field);
  }
  if (type === "warning")
    Object.assign(sanitized, relayedWarningMessage(record));
  // Unconditional for an error event, so the field's provenance does not vary
  // with what the source sent: no string `message` is no chain to split, and an
  // empty one is inert at the seat, which then reads its flat-field fallback.
  const chain =
    type === "error"
      ? relayedErrorReport(record, relayedFailureCause(record.cause))
      : {};
  return { ...sanitized, ...chain, v: 1, type };
}

/**
 * The relayed `error` event's chain field, split from the report its `message`
 * states, and its `nextStep`, each escaped line by line with the CLI's own line
 * breaks kept, a chain link at the composed-message cap and the step at
 * {@link WARNING_MESSAGE_MAX_DISPLAY_LENGTH}. The step crosses only where
 * `message` is the report, a line break and that step
 * (docs/spec/CLI_EVENTS.md, the `error` event), and the chain is then split
 * from the report alone. Otherwise the whole `message` is split and no step
 * crosses.
 *
 * A part of the step the event's `nextStepSpans` mark as this party's own is
 * rendered as typed, and crosses marked in {@link ERROR_NEXT_STEP_SPANS_FIELD},
 * only where the spans are well-formed and join back to the step.
 *
 * The results folder of a `result-file-not-written` `cause` is shown as typed in
 * the chain too.
 */
function relayedErrorReport(
  record: Record<string, unknown>,
  cause: FailureCause | undefined,
): Record<string, unknown> {
  const { message, nextStep } = record;
  const ownPath = ownPathOfCause(cause);
  if (typeof message !== "string") return { [ERROR_MESSAGE_CHAIN_FIELD]: [] };
  const step =
    typeof nextStep === "string" && nextStep.length > 0 ? nextStep : undefined;
  if (step === undefined || !message.endsWith(`\n${step}`))
    return {
      [ERROR_MESSAGE_CHAIN_FIELD]: sanitizeErrorChainLinks(message, ownPath),
    };
  const { text, spans } = sanitizeSpansKeepingLineBreaks(
    messageFromReceivedSpans(step, record[ERROR_NEXT_STEP_SPANS_FIELD]) ?? step,
    WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  );
  return {
    [ERROR_MESSAGE_CHAIN_FIELD]: sanitizeErrorChainLinks(
      message.slice(0, message.length - step.length - 1),
      ownPath,
    ),
    [ERROR_NEXT_STEP_FIELD]: text,
    ...(spans.some((span) => span.operatorSupplied) && {
      [ERROR_NEXT_STEP_SPANS_FIELD]: spans,
    }),
  };
}

/**
 * The path `cause` states, where only this party chooses it, the report holds no
 * text of a partner's or a server's, and the page shows the chain.
 */
function ownPathOfCause(cause: FailureCause | undefined): string | undefined {
  return cause?.kind === "result-file-not-written" ? cause.path : undefined;
}

/**
 * The most entries a relayed `error` event's `proxySteps` keeps. The CLI sends
 * one per address a run failed to reach through its proxy; 8 is an arbitrary
 * working value above the few a run dials.
 */
export const RELAY_PROXY_STEPS_CAP = 8;

/**
 * A relayed `error` event's `proxySteps`: the first {@link RELAY_PROXY_STEPS_CAP}
 * entries, each escaped at the composed-message cap, or undefined -- the field
 * dropped -- where the value is not a list of non-empty strings.
 */
function relayedProxySteps(value: unknown): Array<string> | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const kept: Array<unknown> = value.slice(0, RELAY_PROXY_STEPS_CAP);
  if (!kept.every((entry) => typeof entry === "string" && entry !== ""))
    return undefined;
  return kept.map((entry) =>
    sanitizeForDisplay(entry as string, {
      maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
    }),
  );
}

/**
 * The most diagnostics a relayed terms change holds, and the most column names
 * a relayed `payloadReceiveTaken` warning keeps. The bound holds a subverted
 * source to a size the console's page can lay out. A terms change's column
 * lists hold as many names as a terms document may declare.
 */
export const RELAY_TERMS_CHANGE_LIST_CAP = 256;

/** One list of a relayed terms change, at most `maxEntries` long: strings
 * only, each escaped. */
function relayedNames(
  value: unknown,
  maxEntries: number,
  maxLength?: number,
): Array<string> | undefined {
  if (!Array.isArray(value) || value.length > maxEntries) return undefined;
  if (!value.every((entry) => typeof entry === "string")) return undefined;
  return value.map((entry: string) =>
    sanitizeForDisplay(entry, maxLength !== undefined ? { maxLength } : {}),
  );
}

/**
 * The column list of a relayed `payloadReceiveTaken` warning: its first
 * {@link RELAY_TERMS_CHANGE_LIST_CAP} names, each cut, redacted and fitted to
 * the per-value budget but not escaped. Cut rather than dropped past the cap,
 * since the event's `columnCount` still counts the rest; undefined -- the
 * field dropped -- where the kept names are not all strings.
 */
function relayedTakenColumnNames(value: unknown): Array<string> | undefined {
  if (!Array.isArray(value)) return undefined;
  const kept: Array<unknown> = value.slice(0, RELAY_TERMS_CHANGE_LIST_CAP);
  if (!kept.every((entry) => typeof entry === "string")) return undefined;
  return kept.map((entry: string) =>
    redactAndFitUnescaped(entry, DEFAULT_MAX_DISPLAY_LENGTH),
  );
}

/**
 * The field of a CLI `warning` event holding its text before the CLI's escape
 * (docs/spec/CLI_EVENTS.md, the `warning` event).
 */
export const UNESCAPED_MESSAGE_FIELD = "unescapedMessage";

/** The field of a CLI `warning` event holding {@link UNESCAPED_MESSAGE_FIELD}
 * in parts, its own paths marked. */
export const UNESCAPED_MESSAGE_SPANS_FIELD = "unescapedMessageSpans";

/**
 * The `message` a relayed `warning` event takes: the CLI's
 * {@link UNESCAPED_MESSAGE_FIELD} where it is a string, cut, redacted and
 * fitted to {@link WARNING_MESSAGE_MAX_DISPLAY_LENGTH} but not escaped, since
 * the seat's warning sink (`appendSanitizedRunWarning` in
 * `apps/web/src/psi/runWarnings.ts`) escapes every warning it shows once.
 * Escaping it here too would double every literal backslash on its way to the
 * operator.
 *
 * Where that field is absent or not a string -- a `payloadReceiveTaken`
 * warning, whose message the console replaces, or a child outside the CLI's
 * shape -- the CLI's escaped `message` is escaped again as any other field
 * is, which costs fidelity and nothing else. Neither field is relayed under
 * its own name otherwise.
 *
 * The {@link WARNING_MESSAGE_SPANS_FIELD} beside it is kept only on a source
 * whose message the CLI marks a path of its own in, and only where the spans
 * are well-formed and join back to the message as relayed, redacted and cut.
 * Anywhere else it is dropped, and the seat escapes the whole message.
 */
function relayedWarningMessage(record: Record<string, unknown>): {
  message?: unknown;
  [WARNING_MESSAGE_SPANS_FIELD]?: ReadonlyArray<DisplaySpan>;
} {
  const unescaped = record[UNESCAPED_MESSAGE_FIELD];
  if (typeof unescaped === "string") {
    const relayed = redactAndFitUnescaped(
      unescaped,
      WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
    );
    const marked = isWarningSourceWithOwnText(record.source)
      ? messageFromReceivedSpans(relayed, record[UNESCAPED_MESSAGE_SPANS_FIELD])
      : undefined;
    return {
      message: relayed,
      ...(marked !== undefined && {
        [WARNING_MESSAGE_SPANS_FIELD]: marked.spans,
      }),
    };
  }
  const { message } = record;
  if (typeof message === "string")
    return {
      message: sanitizeForDisplay(message, {
        maxLength: WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
      }),
    };
  return message === undefined ? {} : { message: sanitizeValue(message) };
}

/** One direction of a relayed terms change, or undefined when malformed. */
function relayedColumnsChange(
  value: unknown,
): { added: Array<string>; removed: Array<string> } | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const { added, removed } = value as Record<string, unknown>;
  const addedNames = relayedNames(added, MAX_PAYLOAD_ENTRIES);
  const removedNames = relayedNames(removed, MAX_PAYLOAD_ENTRIES);
  return addedNames !== undefined && removedNames !== undefined
    ? { added: addedNames, removed: removedNames }
    : undefined;
}

/**
 * An `error` event's `termsChange` (docs/spec/CLI_EVENTS.md), rebuilt from
 * its known fields only and each string escaped again at this boundary: a
 * column name under the per-value cap, a diagnostic under the warning cap the
 * CLI composed it under. The sentences of `summary` are passed on as written,
 * held to printable ASCII and to the CLI's own bound
 * (`termsSummaryFromUntrusted`). Undefined -- the field dropped -- where any
 * part is not the shape the CLI emits, so the console never shows half a change.
 */
function relayedTermsChange(
  value: unknown,
): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const source = value as Record<string, unknown>;
  if (typeof source.proposalWritten !== "boolean") return undefined;
  const { firstRun } = source;
  if (firstRun !== undefined && typeof firstRun !== "boolean") return undefined;
  const otherTerms = relayedNames(
    source.otherTerms,
    RELAY_TERMS_CHANGE_LIST_CAP,
    WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  );
  if (otherTerms === undefined) return undefined;
  const out: Record<string, unknown> = {
    proposalWritten: source.proposalWritten,
    ...(firstRun === undefined ? {} : { firstRun }),
    otherTerms,
  };
  for (const direction of ["received", "sent"] as const) {
    if (source[direction] === undefined) continue;
    const change = relayedColumnsChange(source[direction]);
    if (change === undefined) return undefined;
    out[direction] = change;
  }
  const deduplicate = source.partnerDeduplicate;
  if (deduplicate !== undefined) {
    const { expected, presented } = (deduplicate ?? {}) as Record<
      string,
      unknown
    >;
    if (typeof expected !== "boolean" || typeof presented !== "boolean")
      return undefined;
    out.partnerDeduplicate = { expected, presented };
  }
  if (source.partnerDeduplicateOn !== undefined) {
    if (source.partnerDeduplicateOn !== true) return undefined;
    out.partnerDeduplicateOn = true;
  }
  if (source.summary !== undefined) {
    const summary = termsSummaryFromUntrusted(source.summary);
    if (summary === undefined) return undefined;
    out.summary = summary;
  }
  return out;
}

/**
 * An `error` event's `cause` (docs/spec/CLI_EVENTS.md), rebuilt by @alcove/failure-causes's
 * `failureCauseFromUntrusted` from the facts its kind holds, then by the
 * contract's `failureCauseStreamField`, which escapes its path or host again
 * at this boundary, save a path only this party chooses, which it renders as
 * typed. Undefined -- the field dropped -- where the kind is not on
 * the allowlist or a fact is not the type and value the catalog declares.
 */
function relayedFailureCause(value: unknown): FailureCause | undefined {
  const cause = failureCauseFromUntrusted(value);
  return cause === undefined ? undefined : failureCauseStreamField(cause);
}

/**
 * Recursively sanitize a JSON value through the display escaper: every string,
 * whether a value or an object key, so no partner-influenced text crosses the
 * trust boundary unescaped. A known event's keys are fixed, but a subverted
 * source could emit arbitrary keys, so keys are escaped for the same reason
 * values are.
 */
function sanitizeValue(value: unknown): unknown {
  if (typeof value === "string") return sanitizeForDisplay(value);
  if (Array.isArray(value)) return value.map(sanitizeValue);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>))
      out[sanitizeForDisplay(key)] = sanitizeValue(inner);
    return out;
  }
  return value;
}

/**
 * Retain a bounded tail of the child's stderr for diagnostics: the last
 * {@link STDERR_TAIL_CAP} code units it wrote, private-key material already
 * redacted. A rolling window, so the bytes a failing run wrote LAST are the
 * ones kept.
 *
 * The stream is redacted BEFORE the window clips it, which is what a window
 * needs and a redaction of the retained tail cannot give it: a key longer
 * than {@link STDERR_TAIL_CAP} reaches the window as body alone, its BEGIN
 * marker already evicted and its END not yet written, and no rule reading
 * the tail can tell that body from any other bytes. The redactor consumes
 * the child's stderr in the order it was written, so the window only ever
 * holds output it has already passed
 * ({@link createPrivateKeyStreamRedactor}). Everything else about the tail
 * stays RAW: escaping is the display sink's, and redaction is not escaping.
 *
 * The redactor holds back part of each delivery until the next one arrives,
 * so `end` flushes the remainder into the window rather than leaving the
 * child's last line short of what it wrote.
 *
 * Both diagnostics come off one read of the window.
 */
export function attachStderrTail(child: ChildProcess): {
  read: () => CliRunDiagnostics;
} {
  // One unit past the cap, so a window cut at its front is told from one
  // holding all the run wrote.
  const tail = retainRedactedTail(child.stderr, STDERR_TAIL_CAP + 1, "end");
  // Cut to its last message, tested for emptiness and read for the teardown
  // notice HERE, the last place the bytes are a plain string: past the brand
  // nothing can read a length, a boundary or a substring off them, and a run
  // whose child wrote nothing must carry no cause link rather than an empty
  // one.
  return {
    read: () => {
      const retained = tail();
      const written = retained.slice(-STDERR_TAIL_CAP);
      const { message, startsWithWindow, transportTeardownOverran } =
        lastStderrMessage(written);
      const trimmed = message.trim();
      const cutFront = startsWithWindow && retained.length > written.length;
      return {
        stderrTail:
          trimmed.length === 0
            ? null
            : partnerOriginText(
                cutFront ? DISPLAY_TRUNCATION_MARKER + trimmed : trimmed,
              ),
        transportTeardownOverran,
      };
    },
  };
}

/** `written`, a child's stderr, without the time, level and context
 * {@link LOG_LINE_PREFIX} matches at the start of each line. */
export function withoutLogPrefixes(written: string): string {
  return written
    .split("\n")
    .map((line) => line.replace(LOG_LINE_PREFIX, ""))
    .join("\n");
}

/**
 * The message `written`, a run's kept stderr, ends on, without the log
 * prefixes: the last error logged that is not a transport-teardown notice and
 * everything after it, those notices left out; where every logged error is such
 * a notice, the last of them and everything after it; where no error is logged,
 * the last line logged at any level and everything after it; and all of
 * `written` where it holds no logged line, which alone sets `startsWithWindow`.
 * The lines before it are the run's progress.
 *
 * `transportTeardownOverran` is true where one of those notices, each a single
 * line, holds {@link TEARDOWN_LEFTOVER_FILES_CLAUSE}.
 */
function lastStderrMessage(written: string): {
  message: string;
  startsWithWindow: boolean;
  transportTeardownOverran: boolean;
} {
  const lines = written.split("\n");
  const levels = lines.map((line) => LOG_LINE_PREFIX.exec(line)?.[1]);
  const notices = lines.map(
    (line, index) =>
      levels[index] === "ERROR" &&
      line.replace(LOG_LINE_PREFIX, "").startsWith(TEARDOWN_NOTICE_OPENING),
  );
  const ownError = levels
    .map((level, index) => level === "ERROR" && !notices[index])
    .lastIndexOf(true);
  const anyError = levels.lastIndexOf("ERROR");
  const from =
    ownError !== -1
      ? ownError
      : anyError !== -1
        ? anyError
        : levels.map((level) => level !== undefined).lastIndexOf(true);
  const kept = lines.filter(
    (_line, index) => index >= from && (ownError === -1 || !notices[index]),
  );
  return {
    message: withoutLogPrefixes(kept.join("\n")),
    startsWithWindow: from === -1,
    transportTeardownOverran: lines.some(
      (line, index) =>
        notices[index] && line.includes(TEARDOWN_LEFTOVER_FILES_CLAUSE),
    ),
  };
}

/**
 * Retain `cap` code units of what `stream` delivers, the first or the last as
 * `keep` says, private-key material redacted from the stream before the window
 * clips it ({@link attachStderrTail} states why that order). A cut at the end
 * is marked. The read is untrimmed and RAW: escaping is the display sink's.
 */
export function retainRedactedTail(
  stream: Readable | null,
  cap: number,
  keep: "start" | "end",
): () => string {
  let tail = "";
  let cut = false;
  const redactor = createPrivateKeyStreamRedactor();
  const retain = (text: string): void => {
    if (text.length === 0 || cut) return;
    tail = tail + text;
    if (tail.length <= cap) return;
    if (keep === "end") tail = tail.slice(-cap);
    else {
      tail = tail.slice(0, cap) + DISPLAY_TRUNCATION_MARKER;
      cut = true;
    }
  };
  if (stream !== null) {
    stream.setEncoding("utf8");
    stream.on("data", (chunk: string) => {
      retain(redactor.push(chunk));
    });
    stream.on("end", () => {
      retain(redactor.close());
    });
  }
  return () => tail;
}

/**
 * Reconcile the child's exit into a {@link JobTerminalState}, delivered exactly
 * once. The exit-code contract (docs/spec/CLI_EVENTS.md):
 * - 0 -> succeeded.
 * - 130 (SIGINT) / 143 (SIGTERM) -> cancelled; a signal exit legitimately has no
 *   terminal fd-3 event, so this is not treated as a broken stream.
 * - 73 -> completedWithPersistenceLoss; the exchange completed and a local write
 *   did not.
 * - any other exit / a death to a signal -> failed, with the code recorded.
 *
 * Whether the CLI emitted its own terminal fd-3 event is the manager's concern
 * (it synthesizes one when a non-interrupt exit produced none); this layer only
 * classifies the exit and hands the run's diagnostics along with it, so the
 * manager can name the cause in a terminal it had to synthesize. They ride the
 * terminal delivery on every path, the spawn-failure one included, so the tail
 * reaches the operator through one sink and a run that emitted its own terminal
 * event does not read its diagnosis twice.
 */
function attachTerminalReconciliation(
  child: ChildProcess,
  handlers: CliDriverHandlers,
  diagnostics: { read: () => CliRunDiagnostics },
): void {
  let delivered = false;
  const deliver = (exitCode: number | null, signal: NodeJS.Signals | null) => {
    if (delivered) return;
    delivered = true;
    handlers.onTerminal(classifyExit(exitCode, signal), diagnostics.read());
  };
  // "close", not "exit": close fires only after every stdio stream has drained,
  // so the CLI's own terminal fd-3 event is always parsed before the exit is
  // classified. On "exit" the terminal line can still sit in the pipe buffer,
  // and the manager would synthesize a misclassified terminal in its place.
  // An `error` does not deliver: Node emits `close` after a failed spawn too,
  // and a failed kill leaves the child running.
  let spawnFailed = false;
  child.on("close", (code, signal) =>
    spawnFailed ? deliver(1, null) : deliver(code, signal),
  );
  child.on("error", (error: Error) => {
    if (child.pid === undefined) spawnFailed = true;
    handlers.onDegraded(
      "relayProcessError",
      `CLI process error: ${redactAndFitUnescaped(error.message, DEFAULT_MAX_DISPLAY_LENGTH)}`,
    );
  });
}

/** Map a raw exit code / signal to a reconciled terminal state. */
export function classifyExit(
  exitCode: number | null,
  signal: NodeJS.Signals | null,
): JobTerminalState {
  if (exitCode === 0)
    return { outcome: "succeeded", exitCode: 0, signal: null };
  if (exitCode === 130 || exitCode === 143)
    return { outcome: "cancelled", exitCode, signal: null };
  if (exitCode === PERSISTENCE_LOSS_EXIT_CODE)
    return {
      outcome: "completedWithPersistenceLoss",
      exitCode,
      signal: null,
    };
  if (signal === "SIGINT")
    return { outcome: "cancelled", exitCode: null, signal };
  if (signal === "SIGTERM")
    return { outcome: "cancelled", exitCode: null, signal };
  return { outcome: "failed", exitCode, signal };
}

/**
 * The terminal state of a run the operator cancelled and that emitted no
 * terminal event: a crash or the SIGKILL that ends the escalation is
 * `cancelled`, with its exit code and signal kept. An exit stating that the
 * exchange completed, with or without a lost local write, is unchanged.
 */
export function exitAfterCancel(state: JobTerminalState): JobTerminalState {
  return state.outcome === "failed"
    ? { ...state, outcome: "cancelled" }
    : state;
}
