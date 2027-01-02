// Where diagnostics go and at what level: resolving --log-level, installing the
// stderr or --log-file sink, and the one bootstrap a command handler calls to
// get a logger with both applied.

import fs from "node:fs";
import path from "node:path";
import util from "node:util";

import logLibrary from "loglevel";
import type { Arguments } from "yargs";

import { UsageError } from "@alcove/errors/errors";
import {
  type DiagnosticSink,
  formatLogPrefix,
  getDiagnosticSink,
  getLogger,
  setDiagnosticSink,
  setLogLevel,
} from "@alcove/untrusted-text/logger";
import {
  messageWithOperatorText,
  operatorSuppliedText,
  operatorUsageError,
} from "@alcove/untrusted-text/operatorSuppliedText";
import {
  redactAndRenderWarning,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";
import {
  fsyncParentDir,
  restrictNewFileToOwnerOnWindows,
  stripExtendedAcls,
} from "@alcove/party-files/fileUtils";
import { errnoClause } from "@alcove/party-files/ownPathError";

import { singleValue } from "./flags";

// Mapping from log-level name to loglevel numeric constant. Module-private so
// logLevelFlag stays the only route from a --log-level value to a level.
// A Map rather than an object literal: the lookup key is an operator-supplied
// string, and an object literal answers `constructor`, `toString`, and every
// other Object.prototype member with an inherited function where a level
// number is expected, which the `=== undefined` rejection below cannot see.
const LOG_LEVELS = new Map<string, logLibrary.LogLevelNumbers>([
  ["silent", logLibrary.levels.SILENT],
  ["error", logLibrary.levels.ERROR],
  ["warn", logLibrary.levels.WARN],
  ["info", logLibrary.levels.INFO],
  ["debug", logLibrary.levels.DEBUG],
  ["trace", logLibrary.levels.TRACE],
]);

const LOG_LEVEL_NAMES = new Intl.ListFormat("en", {
  type: "disjunction",
}).format(LOG_LEVELS.keys());

/**
 * Read the `--log-level` option from parsed `Arguments` and return the loglevel
 * numeric constant naming it -- `silent`, `error`, `warn`, `info`, `debug`, or
 * `trace` -- defaulting to `info` when the flag is absent and matching
 * case-insensitively. A repeat is rejected by {@link singleValue}, and an empty
 * value, as an unset shell variable leaves, is refused; any other name
 * raises a {@link UsageError} echoing the value the operator supplied, so a typo
 * is reported rather than silently taken as the default.
 *
 * This is the single resolve every `--log-level`-bearing command reads through,
 * but it stops at the {@link UsageError}: mapping that to an exit is the
 * caller's, since the callers do not share one boundary. A command whose
 * logger does not exist yet wraps the call in `parseOrExit` (./flags);
 * `parseCommonBootstrapArgs` lets it propagate, since a parse function that
 * exits the process cannot be composed or tested; and a command already
 * inside `runOrExit` (./exit) lets it reach that handler.
 */
export function logLevelFlag(argv: Arguments): logLibrary.LogLevelNumbers {
  const given = singleValue(argv, "log-level") ?? "info";
  if (String(given).trim() === "")
    throw new UsageError(
      `--log-level is empty; give ${[...LOG_LEVELS.keys()].join(", ")}, or ` +
        "omit the flag to use info.",
    );
  const level = LOG_LEVELS.get(String(given).toLowerCase());
  if (level === undefined)
    throw new UsageError(
      `--log-level must be ${LOG_LEVEL_NAMES}, not "${String(given)}"`,
    );
  return level;
}

/**
 * A redirect of diagnostic output, returned by {@link configureLogFile} (to a
 * file) and {@link configureStderrLogging} (to stderr). A CLI handler installs
 * exactly one and closes it when the command ends.
 */
export interface LogSink {
  /**
   * Restore the diagnostic sink in place before the redirect -- or
   * {@link stderrSinkAfterClose} when there was none -- and, for the file sink,
   * close the underlying descriptor; best-effort and idempotent.
   */
  close(): void;
  /**
   * Write one line to wherever this sink sends diagnostics -- stderr, or the
   * `--log-file` descriptor -- with no `[ISO] [LEVEL] [CONTEXT]` prefix. It is
   * for text a command renders for a person to read rather than as a
   * diagnostic record: the prefix is about 50 columns wide, so a rendering an
   * operator reads in an 80-column console wraps on every line. Routing it
   * through the sink rather than straight to `process.stderr` is what keeps
   * `--log-file` capturing it, the difference from `writePromptLine`
   * (./prompt).
   *
   * The trailing newline is appended here; the write is guarded like a
   * prefixed line's -- a failure is reported (file sink) or dropped (stderr),
   * never thrown back at the caller.
   */
  writePlain(line: string): void;
}

function writeStderrLine(line: string): void {
  try {
    process.stderr.write(line);
  } catch {
    // process.stderr is the only sink here, so a wedged stderr leaves nowhere
    // to report the failure; drop the line rather than let a write error throw
    // back out of a log call into the exchange.
  }
}

/**
 * The diagnostic sink left in place when a {@link LogSink} closes with no
 * earlier sink to restore: every level as a plain `[ISO] [LEVEL] [CONTEXT]`
 * line on stderr, the same routing {@link configureStderrLogging} gives a run.
 *
 * Clearing the sink instead would hand a line emitted after teardown back to
 * loglevel's per-level `console` routing, where `trace` is `console.trace` --
 * a stack dump naming install paths -- and `info`/`debug` are stdout, among
 * the result data a command reserves it for. The browser keeps that per-level
 * routing, which is the library's default with no sink installed; this replaces
 * it for the CLI process only.
 */
const stderrSinkAfterClose: DiagnosticSink = (_methodName, prefix, args) =>
  writeStderrLine(util.format(prefix, ...args) + "\n");

/**
 * Install `writeLine` as the library's process-wide {@link DiagnosticSink},
 * returning a {@link LogSink} that restores the prior sink (and runs `onClose`,
 * if given) on close. This is what both CLI sinks build on -- the {@link
 * configureLogFile} file redirect and the default {@link
 * configureStderrLogging} stderr routing.
 *
 * the library resolves the diagnostic sink at each log CALL, not when a logger
 * is built, so this reroutes every logger -- including the ones a package and
 * the CLI construct at import time (`cleaning`, `file-utils`) -- the moment it
 * is installed, with no creation-order constraint. the library's
 * `setLogPrefixer` hands the sink the assembled `[ISO] [LEVEL] [CONTEXT]`
 * prefix and the message arguments, already stripped of private-key blocks;
 * `util.format` renders them into one line and `writeLine` appends the newline
 * and delivers it.
 *
 * {@link LogSink.writePlain} feeds the same `writeLine` with no prefix, so an
 * operator-facing line lands on the sink's destination alongside the prefixed
 * ones. It does NOT pass through the library's prefixer, so the private-key
 * strip above does not run on it: a caller composing a fragment someone else
 * chose redacts it at the composition site or not at all.
 *
 * Closing hands the library back the sink this found installed, or
 * {@link stderrSinkAfterClose} when it found none, so the CLI never returns to
 * the library's per-level `console` routing.
 */
function installLogSink(
  writeLine: (line: string, methodName?: logLibrary.LogLevelNames) => void,
  onClose?: () => void,
): LogSink {
  const previousSink = getDiagnosticSink();
  setDiagnosticSink((methodName, prefix, args) =>
    writeLine(formatLogLine(prefix, args), methodName),
  );
  return {
    writePlain(line: string): void {
      writeLine(line + "\n");
    },
    close(): void {
      // Restore the prior sink first, then run onClose (the file sink closes its
      // descriptor there). Because the library resolves the sink per log call,
      // restoring it detaches this sink from every logger at once -- a log
      // emitted after close() goes to the restored sink, never to a descriptor
      // onClose has already closed.
      setDiagnosticSink(previousSink ?? stderrSinkAfterClose);
      onClose?.();
    },
  };
}

function openLogFileForAppend(logFilePath: string): {
  fd: number;
  created: boolean;
} {
  try {
    return {
      fd: fs.openSync(
        logFilePath,
        fs.constants.O_WRONLY |
          fs.constants.O_APPEND |
          fs.constants.O_CREAT |
          fs.constants.O_EXCL,
        0o600,
      ),
      created: true,
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  }
  return { fd: fs.openSync(logFilePath, "a", 0o600), created: false };
}

/**
 * Redirect every diagnostic log line to `logFilePath` (append mode) instead of
 * the terminal, returning a {@link LogSink} the caller closes after the
 * exchange. Omitting the flag leaves logging on the terminal untouched -- a
 * handler only calls this when `--log-file` was given.
 *
 * An error-level line is also written to stderr, so a scheduler that mails
 * stderr reports a failed run's error and next step rather than nothing. The
 * copy is skipped when the file is stderr itself.
 *
 * The redirect is the library's process-wide {@link DiagnosticSink} (installed
 * via {@link installLogSink}), resolved at each log CALL, so it captures every
 * logger regardless of when it was built -- including the two constructed at
 * import time (`file-utils`, `cleaning`). Level filtering stays with loglevel,
 * so `--log-level silent` writes nothing to the file.
 *
 * Writes are synchronous (`fs.writeSync`), not buffered through a
 * `WriteStream`: a signal handler logs its last lines immediately before
 * `process.exit`, which would abandon a stream's unflushed buffer, losing
 * exactly the diagnostic an unattended operator opened the file to capture.
 * A synchronous write is out of this process before the call returns, so
 * `process.exit` cannot truncate it; {@link logToDisk} also survives a loss of
 * power.
 *
 * {@link LogSink.close} restores the prior sink before closing the descriptor,
 * so a log emitted after `close()` routes to the restored sink -- stderr, when
 * this was the only sink -- never to the closed descriptor. The write path
 * guards a failed `fs.writeSync` (a full disk) and reports it on stderr rather
 * than throwing back into the log call.
 *
 * The file is opened synchronously so an open failure is a
 * {@link UsageError} before any exchange work begins. A file this call creates
 * is owner-only (docs/spec/CREDENTIAL_STORAGE.md). The path is
 * operator-supplied, not attacker-derived, so the open skips `O_NOFOLLOW`.
 *
 * Between that open and the first write, on macOS the file's extended (NFSv4)
 * ACL is cleared, so no line is written while an inherited ACE could still
 * grant another principal the access the `0600` mode denies; the strip
 * follows a symlink at the path, matching the open. A descriptor that is not
 * a regular file (`/dev/stderr` on a pipe or terminal) is not stripped. A
 * regular file named through a `/dev/fd` or `/dev/std*` path cannot be
 * stripped: stderr's own file (`/dev/stderr` redirected to a file) is written
 * unstripped, and on macOS any other such file is refused as a
 * {@link UsageError} asking for the file's own path. A failed strip, or a
 * failed `fstat` of the descriptor, is fail-closed: the descriptor is released
 * and the run refused as a {@link UsageError} holding the refusal as its cause,
 * with an existing file's content untouched and a created one left empty.
 */
export function configureLogFile(logFilePath: string): LogSink {
  // Windows paths are accepted: fold backslashes to forward slashes on ingestion
  // (the Windows-path convention in CONTRIBUTING.md -- normalize backslashes
  // wherever a user can supply a local path) so a backslash or UNC form opens the
  // intended file.
  const normalized = normalizeLogFilePath(logFilePath);

  let fd: number;
  let created: boolean;
  try {
    // An existing --log-file path keeps its own permissions.
    ({ fd, created } = openLogFileForAppend(normalized));
  } catch (err) {
    const message = messageWithOperatorText`could not open log file ${operatorSuppliedText(
      logFilePath,
    )}${errnoClause(err)}`;
    throw operatorUsageError(message);
  }

  if (created) {
    try {
      restrictNewFileToOwnerOnWindows(normalized);
    } catch (err) {
      try {
        fs.closeSync(fd);
      } catch {
        /* already reported below */
      }
      try {
        fs.rmSync(normalized, { force: true });
      } catch {
        /* already reported below */
      }
      throw new UsageError(
        `could not restrict the new log file ${normalized} to your user ` +
          "account, so it was removed. Run again once icacls can change its " +
          "permissions, or name another log file.",
        { cause: err },
      );
    }
  }

  let isStderr: boolean;
  let regular: boolean;
  try {
    const file = fs.fstatSync(fd);
    isStderr = isSameFileAsStderr(file);
    regular = file.isFile();
    if (regular) {
      // The `chmod` child would resolve a descriptor path against its own
      // descriptors, not this process's, so it cannot reach this file.
      if (!namesDescriptorPath(normalized))
        stripExtendedAcls(normalized, { symlinks: "follow" });
      else if (!isStderr && process.platform === "darwin")
        throw new UsageError(
          `could not secure log file ${normalized}: its extended ACL cannot ` +
            "be cleared through a descriptor path. Name the file by its own " +
            "path instead.",
        );
    }
  } catch (err) {
    try {
      fs.closeSync(fd);
    } catch {
      // Best-effort close of the descriptor the open above took; the refusal
      // below is what the caller has to see.
    }
    if (err instanceof UsageError) throw err;
    // Reported through this function's own usage boundary, as its open failure
    // is, so a refused log file exits 64 before any exchange work begins rather
    // than escaping to the last-resort printer. The strip's refusal -- which
    // names the file and holds the underlying failure -- rides as the cause.
    throw new UsageError(`could not secure log file ${normalized}`, {
      cause: err,
    });
  }

  const loss: LogFileLoss = { path: normalized, lost: 0, reported: 0 };
  const active: ActiveLogFile = { loss, isStderr, regular, fd };
  activeLogFile = active;
  return installLogSink(
    (line, methodName) => {
      if (methodName === "error" && !isStderr) writeStderrLine(line);
      try {
        writeAll(fd, line);
      } catch (err) {
        // loglevel is redirected into this descriptor, so a mid-run write failure
        // (e.g. the disk filling) cannot be reported through the logger, and must
        // not throw out of a log call into the exchange.
        countLostLine(loss, err);
      }
    },
    () => {
      // installLogSink has already restored the prior sink, so the summary of
      // lines lost since the last report goes to stderr; release the fd last.
      // A double close throws EBADF, which is swallowed.
      summarizeLogFileLoss(loss);
      if (activeLogFile === active) activeLogFile = undefined;
      try {
        fs.closeSync(fd);
      } catch {
        // Best-effort: the descriptor may already be closed.
      }
    },
  );
}

// A `--log-file` naming stderr itself (`/dev/stderr`, or a path stderr is
// redirected to) would print twice each error-level line and each prompt-stream
// line the log copies.
function isSameFileAsStderr(file: fs.Stats): boolean {
  try {
    const stderr = fs.fstatSync(2);
    return file.dev === stderr.dev && file.ino === stderr.ino;
  } catch {
    return false;
  }
}

// `/dev/stderr`, `/dev/fd/2` and the like name a descriptor of the opening
// process rather than a file.
function namesDescriptorPath(logFilePath: string): boolean {
  return /^\/dev\/(?:std(?:in|out|err)|fd\/\d+)$/.test(
    path.posix.resolve(logFilePath),
  );
}

/** One diagnostic line as the installed sink writes it, newline included. */
function formatLogLine(prefix: string, args: readonly unknown[]): string {
  return util.format(prefix, ...args) + "\n";
}

/**
 * Matches a whole line the installed sink wrote at `methodName` whose message
 * is `messagePrefix` followed by text matching `captured`, whose groups keep
 * their numbers. Derived from {@link formatLogLine} and the library's prefix,
 * so a format change moves the writer and this reader together. The timestamp
 * and logger-name wildcards stop at `]`, so text inside a message cannot pose
 * as a prefix of its own.
 */
export function logFileLinePattern(
  methodName: logLibrary.LogLevelNames,
  messagePrefix: string,
  captured: RegExp,
): RegExp {
  const timestamp = "\u0000timestamp\u0000";
  const context = "\u0000context\u0000";
  const message = "\u0000message\u0000";
  const line = formatLogLine(formatLogPrefix(timestamp, methodName, context), [
    message,
  ]).slice(0, -1);
  const prefixField = String.raw`[^\]\n]*`;
  const source = escapeRegExp(line)
    .replace(timestamp, () => prefixField)
    .replace(context, () => prefixField)
    .replace(message, () => escapeRegExp(messagePrefix) + captured.source);
  return new RegExp(`^${source}$`, "gm");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

/**
 * The `--log-file` path as {@link configureLogFile} opens it, with Windows
 * backslashes folded to forward slashes.
 */
export function normalizeLogFilePath(logFilePath: string): string {
  return logFilePath.replace(/\\/g, "/");
}

/**
 * How far back from the end of a `--log-file` a run looks for a line an
 * earlier run wrote. A line beyond it counts as absent.
 */
export const LOG_FILE_SEARCH_BYTES = 8 * 1024 * 1024;

/**
 * The last `maxBytes` of the regular file at `logFilePath`, decoded as UTF-8
 * and starting at the first whole line inside that window; `undefined` when
 * the path is not a regular file or cannot be read. Opened non-blocking and
 * checked on the descriptor before any read, so a FIFO or device named as the
 * log file is never read from.
 */
export function readLogFileTail(
  logFilePath: string,
  maxBytes: number,
): string | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(
      normalizeLogFilePath(logFilePath),
      fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0),
    );
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return undefined;
    const length = Math.min(stat.size, maxBytes);
    const start = stat.size - length;
    const buf = Buffer.alloc(length);
    let offset = 0;
    while (offset < length) {
      const read = fs.readSync(
        fd,
        buf,
        offset,
        length - offset,
        start + offset,
      );
      if (read === 0) break;
      offset += read;
    }
    const text = buf.subarray(0, offset).toString("utf8");
    if (start === 0) return text;
    const firstBreak = text.indexOf("\n");
    return firstBreak === -1 ? "" : text.slice(firstBreak + 1);
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined)
      try {
        fs.closeSync(fd);
      } catch {
        // Best-effort: the read result does not depend on the close.
      }
  }
}

interface LogFileLoss {
  path: string;
  lost: number;
  reported: number;
}

interface ActiveLogFile {
  loss: LogFileLoss;
  isStderr: boolean;
  regular: boolean;
  fd: number;
}

let activeLogFile: ActiveLogFile | undefined;

/**
 * The lines the installed `--log-file` sink could not save since the last
 * report, summarized once on stderr by this call; `undefined`, writing
 * nothing, when there is no file sink or it lost nothing new. A run calls it
 * before its terminal event so the count also reaches the event stream
 * (`reportLogFileLoss` in ../eventStream), and the sink's close calls it for
 * whatever was lost after that.
 */
export function takeLogFileLossReport():
  { notice: MessageWithOperatorText; lostLines: number } | undefined {
  return activeLogFile === undefined
    ? undefined
    : summarizeLogFileLoss(activeLogFile.loss);
}

// The first lost line is reported on stderr as it happens; later ones are
// counted for the summary takeLogFileLossReport gives.
function countLostLine(loss: LogFileLoss, err: unknown): void {
  loss.lost++;
  if (loss.lost === 1)
    writeStderrLine(
      redactAndRenderWarning(
        messageWithOperatorText`log file ${operatorSuppliedText(loss.path)} write error: `,
      ) +
        sanitizeErrorForDisplay(err) +
        ". Lines that cannot be written to it are counted, and the " +
        "count is reported before the command ends.\n",
    );
}

function summarizeLogFileLoss(
  loss: LogFileLoss,
): { notice: MessageWithOperatorText; lostLines: number } | undefined {
  if (loss.lost === loss.reported) return undefined;
  const lostLines = loss.lost - loss.reported;
  loss.reported = loss.lost;
  const notice = messageWithOperatorText`${lostLines} diagnostic ${
    lostLines === 1 ? "line" : "lines"
  } could not be saved to log file ${operatorSuppliedText(
    loss.path,
  )}, and the file may be missing them. Check the disk or mount holding the file before the next run.`;
  writeStderrLine(`${redactAndRenderWarning(notice)}\n`);
  return { notice, lostLines };
}

/**
 * Log `line` as `log` logs one at `level`, but at every `--log-level` except
 * `silent`, and flush a `--log-file` to disk before returning. A flush that
 * fails counts as a lost line.
 *
 * Returns whether the line reached the log: false at `silent`, where the write
 * lost it and where the flush failed; true otherwise, for a log that is not a
 * regular file and on a file system without the flush call too.
 */
export function logToDisk(
  log: ReturnType<typeof getLogger>,
  loggerName: string,
  line: string,
  level: "info" | "warn" = "info",
): boolean {
  if (log.getLevel() >= logLibrary.levels.SILENT) return false;
  const prefix = formatLogPrefix(new Date().toISOString(), level, loggerName);
  const file = activeLogFile;
  const lostBefore = file?.loss.lost;
  getDiagnosticSink()?.(level, prefix, [line]);
  if (file === undefined) return true;
  // A line the write lost is not flushed, so it is counted once.
  if (file.loss.lost !== lostBefore) return false;
  if (!file.regular) return true;
  try {
    flushIfSupported(() => fs.fsyncSync(file.fd));
    // A folder this account cannot read cannot be opened to be flushed.
    flushIfSupported(() => fsyncParentDir(file.loss.path), ["EACCES", "EPERM"]);
  } catch (err) {
    countLostLine(file.loss, err);
    return false;
  }
  return true;
}

// What a flush answers on a file system that does not have the call.
const UNSUPPORTED_FLUSH_CODES = ["EINVAL", "ENOSYS", "ENOTSUP", "EOPNOTSUPP"];

function flushIfSupported(
  flush: () => void,
  alsoIgnored: readonly string[] = [],
): void {
  try {
    flush();
  } catch (err) {
    const { code = "" } = err as NodeJS.ErrnoException;
    if (!UNSUPPORTED_FLUSH_CODES.includes(code) && !alsoIgnored.includes(code))
      throw err;
  }
}

/**
 * False for a `--log-file` that is stderr itself, where a log copy of a line
 * already written to stderr would print it a second time.
 */
export function logFileSeparateFromStderr(): boolean {
  return activeLogFile !== undefined && !activeLogFile.isStderr;
}

/**
 * Route ALL loglevel diagnostic output to stderr, returning a {@link LogSink}
 * the caller closes when the command ends. This is the CLI's default logging
 * sink, installed whenever `--log-file` is NOT given, and it reserves stdout
 * exclusively for a command's result data -- the exchange result CSV, the
 * invitation token, the `fingerprint` summary -- so a piped or redirected
 * result is never corrupted by an interleaved diagnostic line.
 *
 * Without it, loglevel's default routing sends `info`/`debug` to stdout and
 * only `warn`/`error` to stderr, so a redirected run would splice diagnostic
 * lines into the result file. This sink sends every level to
 * `process.stderr` instead, so `alcove <cmd> 2>/dev/null` yields clean
 * result data on stdout. The interactive confirmation prompt
 * (`promptConfirm` in ./prompt) already writes to stderr for the same
 * reason.
 *
 * `--log-file` supersedes this: a handler installs {@link configureLogFile}
 * instead, capturing every level to the file, including the loggers built at
 * import time (`file-utils`, `cleaning`).
 */
export function configureStderrLogging(): LogSink {
  return installLogSink(writeStderrLine);
}

/**
 * Run `before` immediately ahead of every diagnostic line the installed sink
 * writes, returning the removal that puts the sink back as it was found. The
 * PSI progress display passes its live-line clear, so a log line drops the live
 * row before writing rather than landing on top of it.
 *
 * Installed over whatever sink a command's {@link configureLogging} put in
 * place, so the destination is unchanged -- stderr, or the `--log-file` -- and
 * only the moment before each write is added. With no sink installed there is
 * nothing to wrap: this installs nothing and the removal is a no-op, leaving
 * the library's own per-level routing alone.
 */
export function runBeforeEachLogLine(before: () => void): () => void {
  const sink = getDiagnosticSink();
  if (sink === undefined) return () => {};
  setDiagnosticSink((methodName, prefix, args) => {
    before();
    sink(methodName, prefix, args);
  });
  return () => setDiagnosticSink(sink);
}

/**
 * The logger-and-cleanup pair returned by {@link configureLogging}: the command's
 * logger, built after the sink and level are installed, and a `close` that
 * restores the prior diagnostic sink and releases any file descriptor.
 */
export interface ConfiguredLogging {
  /** The command's logger, created after the sink is installed and the level applied. */
  log: ReturnType<typeof getLogger>;
  /**
   * Write one line to the same destination `log` writes to -- stderr, or the
   * `--log-file` -- with no `[ISO] [LEVEL] [CONTEXT]` prefix, for a rendering a
   * command produces for a person to read (see {@link LogSink.writePlain}).
   * Level filtering is loglevel's, so it does not apply here: a caller that wants
   * its rendering silenced with the logger reads `log.getLevel()` and decides.
   */
  writePlainLine(line: string): void;
  /**
   * Restore the diagnostic sink in place before the redirect -- or
   * {@link stderrSinkAfterClose} when there was none -- and, for the file
   * sink, close the underlying descriptor; best-effort and idempotent. A handler
   * calls this in its `finally`; a signal handler's `process.exit` bypasses it,
   * but the sink's writes are synchronous and already durable, so nothing is
   * lost.
   */
  close(): void;
}

/**
 * The one logging bootstrap every command handler shares: pick the diagnostic
 * sink ({@link configureLogFile} when `logFile` is given, else the default
 * {@link configureStderrLogging}), apply the resolved `logLevel` across every
 * logger (the library's `setLogLevel`), and build the logger named `name`.
 * Returns the logger, a prefix-free writer onto the same destination
 * ({@link ConfiguredLogging.writePlainLine}), and a single `close` that
 * restores the prior sink and releases any file descriptor.
 *
 * Neither the sink nor the level depends on this running before a logger is
 * built: the library resolves the sink per log call, and `setLogLevel` sweeps
 * the loggers that already exist as well as setting the default for later ones.
 * That is what applies `--log-level` to the two loggers constructed at
 * import time (`file-utils`, `cleaning`).
 *
 * `logLevel` and `logFile` are resolved by the caller -- through
 * {@link logLevelFlag}, or `parseCommonBootstrapArgs` -- so this helper does
 * no argv parsing. {@link configureLogFile} still throws a {@link UsageError}
 * on an unopenable `--log-file` path, so a caller keeps that mapped to exit 64
 * by invoking this inside its existing usage boundary (`parseOrExit` in
 * ./flags, or a command's `runOrExit`).
 */
export function configureLogging(params: {
  logLevel: logLibrary.LogLevelNumbers;
  logFile: string | undefined;
  name: string;
}): ConfiguredLogging {
  const { logLevel, logFile, name } = params;
  const sink =
    logFile !== undefined
      ? configureLogFile(logFile)
      : configureStderrLogging();
  setLogLevel(logLevel);
  const log = getLogger(name);
  return {
    log,
    writePlainLine: (line: string) => sink.writePlain(line),
    close: () => sink.close(),
  };
}

// Write the whole buffer to `fd`, looping over a partial write. fs.writeSync on a
// regular file normally writes everything in one call, but POSIX permits a short
// write, which would silently truncate a long line (a serialized object) -- so
// drain the remainder rather than trust a single call.
function writeAll(fd: number, text: string): void {
  const buf = Buffer.from(text, "utf8");
  let offset = 0;
  while (offset < buf.length)
    offset += fs.writeSync(fd, buf, offset, buf.length - offset);
}
