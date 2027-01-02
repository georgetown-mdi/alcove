// The command's data in and data out: the input CSV as a readable stream, and
// the result CSV written owner-only to a path or plainly to stdout. Kept apart
// from the diagnostic sink in ./logging, which owns stderr.

import fs from "node:fs";
import path from "node:path";

import { DEFAULT_CSV_DELIMITER } from "@alcove/csv/csvDelimiter";
import { UsageError } from "@alcove/errors/errors";
import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { redactPrivateKeyMaterial } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { replaceControlsInResultCell } from "@alcove/untrusted-text/sanitizeForDisplay";

import { settleWithinCeiling, type CeilingOutcome } from "./ceiling";
import { missingDrive, noDriveSentences } from "../missingDrive";
import { sentenceWithOwnValue } from "../ownValueSentence";
import { InputNotFoundError, withExitCode } from "./exit";
import { isMissing } from "./missingFile";
import { startsWithUrlScheme } from "./positionals";
import { writePromptLine } from "./prompt";
import { UNAVAILABLE_EXIT_CODE } from "@alcove/cli-contract";
import { createOwnerOnlyWriteStream } from "@alcove/party-files/fileUtils";
import {
  errnoClause,
  withOwnPathMarked,
} from "@alcove/party-files/ownPathError";
import { pathForSystem } from "@alcove/party-files/realPath";

/**
 * Resolve a CSV input positional to the readable stream @alcove/csv's `loadCSVFile`
 * consumes: `process.stdin` when `input` is `-`, otherwise the file at
 * `input`, opened with `fs.createReadStream` after confirming it exists.
 *
 * The not-found error names `input` as the operator's own text, so it renders
 * as they typed it rather than escaped, and every caller must pass a path that
 * came from argv or from the operator's configuration. A partner- or
 * server-delivered string passed here would reach the display unescaped.
 *
 * A path that does not resolve to anything -- a missing file or directory
 * component, or a symbolic link whose target is missing -- throws an
 * {@link InputNotFoundError} (exit 66), since a scheduled run can wait for it
 * to land. On Windows its message also names a drive this session does not
 * have ({@link missingDrive}). Any other stat failure, such as a parent
 * directory the process cannot search, throws an `Error` annotated with exit
 * 69 and naming the OS error code, since waiting will not fix it.
 *
 * `allowStdin` gates the `-` case. Every input command supports stdin;
 * `accept` supports it only with `--consent-to-terms`, since otherwise it
 * reads its interactive y/N confirmation from `process.stdin`
 * (`promptConfirm`), and stdin is single-use -- a stdin CSV would starve that
 * prompt into a silent decline. The rejection message is command-agnostic,
 * since the default is `false`.
 *
 * When `-` is allowed but `process.stdin` is an interactive terminal with
 * nothing piped in, reading it would block forever, so that case is rejected
 * up front as a {@link UsageError} naming both alternatives. The check is
 * strict `=== true`: `isTTY` is `undefined` (not `false`) for a pipe, a `<`
 * redirect, or `/dev/null`, so a strict test can never reject a legitimate
 * non-interactive run.
 *
 * The guard covers only an interactive terminal; a non-TTY stream that
 * delivers data but never reaches EOF (an unclosed FIFO, a stalled producer)
 * still blocks -- a visible, interruptible hang, not data loss.
 */
export function openInputSource(
  input: string,
  { allowStdin = false }: { allowStdin?: boolean } = {},
): NodeJS.ReadableStream {
  if (input === "-") {
    if (!allowStdin)
      throw new UsageError(
        "this command cannot read its input CSV from stdin; pass a file path " +
          "instead of `-`",
      );
    if (process.stdin.isTTY === true)
      throw new UsageError(
        "nothing is piped to stdin, so `-` would wait for input forever; pipe " +
          "a CSV (e.g. `cat data.csv | alcove exchange - results/`) or pass " +
          "a file path instead of `-`",
      );
    return process.stdin;
  }
  try {
    fs.statSync(input);
  } catch (err) {
    throw inputStatError(input, err);
  }
  return fs.createReadStream(input);
}

/**
 * Whether `input`, given as a file or folder, may be a URL, which can hold a
 * password, or a pasted invitation: 200 characters of base64url on end,
 * unlikely in a file name. `name:text@` counts as a URL whose scheme was
 * mistyped or left out; the drive a Windows path starts with does not.
 */
export function mayHoldSecret(input: string): boolean {
  return (
    input.includes("://") ||
    startsWithUrlScheme(input) ||
    /[^/\\:]:.*@/s.test(input.replace(/^[a-z]:[/\\]/i, "")) ||
    /[\w-]{200}/.test(input)
  );
}

/**
 * The refusal of a path that {@link mayHoldSecret}, without the path. `what`
 * names the argument, such as `input`.
 */
export function unnamedFileMessage(what: string, err: unknown): string {
  return (
    `The ${what} given is not the name of a file Alcove can read` +
    `${isMissing(err) ? "" : errnoClause(err)}. Name a file on this computer.`
  );
}

function inputStatError(input: string, err: unknown): Error {
  const missing = isMissing(err);
  if (mayHoldSecret(input)) {
    const unnamed = unnamedFileMessage("input", err);
    return missing
      ? new InputNotFoundError(unnamed)
      : withExitCode(new Error(unnamed), UNAVAILABLE_EXIT_CODE);
  }
  if (missing) {
    const drive =
      (err as NodeJS.ErrnoException).code === "ENOENT"
        ? missingDrive(input)
        : undefined;
    const message =
      drive !== undefined
        ? messageWithOperatorText`${operatorSuppliedText(input)} does not exist. ${noDriveSentences(drive, "file")}`
        : isSymbolicLink(input)
          ? messageWithOperatorText`${operatorSuppliedText(input)} is a symbolic link to a file that does not exist. Restore that file, or name another file.`
          : missingInputMessage(input);
    return keepOperatorSuppliedText(
      new InputNotFoundError(message.text),
      message,
    );
  }
  const message = messageWithOperatorText`${operatorSuppliedText(input)} cannot be read${errnoClause(err)}`;
  return withExitCode(
    keepOperatorSuppliedText(new Error(message.text), message),
    UNAVAILABLE_EXIT_CODE,
  );
}

function missingInputMessage(
  input: string,
): ReturnType<typeof messageWithOperatorText> {
  const full = pathForSystem(input);
  const folder = operatorSuppliedText(path.dirname(full));
  const name = operatorSuppliedText(path.basename(full));
  return isFolder(path.dirname(full))
    ? messageWithOperatorText`The folder "${folder}" has no file named ${name}. Put your input there as ${name}, or name another file.`
    : messageWithOperatorText`There is no folder "${folder}". Create or mount it and put your input there as ${name}, or name another file.`;
}

function isFolder(folder: string): boolean {
  try {
    return fs.statSync(folder).isDirectory();
  } catch {
    return false;
  }
}

function isSymbolicLink(input: string): boolean {
  try {
    return fs.lstatSync(input).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * True when stdout (fd 1) is a redirected regular file -- a `> file` shell
 * redirect -- as opposed to a TTY, a pipe, or a character device like
 * `/dev/null`. `fs.fstatSync(1).isFile()` is the distinguishing test:
 * `process.stdout.isTTY` cannot tell a `> file` redirect from a pipe (both
 * report `undefined`). Best-effort: any stat failure yields `false`, since a
 * detection fault must never abort the result write it only annotates.
 */
function stdoutIsRedirectedFile(): boolean {
  try {
    return fs.fstatSync(1).isFile();
  } catch {
    return false;
  }
}

/**
 * How long the stdout result may go with no line leaving the process before
 * the run gives up on the reader. A pipe's consumer sets the pace, and a
 * result of any size can take as long as that consumer needs to read it, so
 * what this bounds is a consumer that has stopped reading altogether and would
 * otherwise hold a finished run open with no one left to receive what it is
 * holding. Each time the reader takes what is buffered starts it again.
 */
const STDOUT_RESULT_IDLE_CEILING_MS = 60_000;

// Installed for the rest of the process once a result write to stdout has
// failed or reached its drain ceiling. The pipe still holds what was not
// flushed, so a reader that dies later -- during the exchange record and
// receipt writes, or the transport teardown -- emits an `'error'` on a stream
// with no listener, which ends the process before the run's terminal event.
// The loss is already reported by the throw that installs this, and nothing
// after it writes to stdout, so there is nothing further to say about one.
let laterStdoutErrorsIgnored = false;
function ignoreStdoutError(): void {}
function ignoreLaterStdoutErrors(): void {
  if (laterStdoutErrorsIgnored) return;
  laterStdoutErrorsIgnored = true;
  process.stdout.on("error", ignoreStdoutError);
}

/**
 * Remove the `process.stdout` `'error'` guard a failed result write leaves
 * installed, so a case drives that install from a known state.
 *
 * @internal exported for testing
 */
export function resetStdoutErrorGuard(): void {
  if (!laterStdoutErrorsIgnored) return;
  process.stdout.off("error", ignoreStdoutError);
  laterStdoutErrorsIgnored = false;
}

/**
 * Write the result CSV to stdout, resolving once the last line has left the
 * process and REJECTING if no line has left it for `idleCeilingMs` or if the
 * write fails.
 *
 * The drain waits on the LAST LINE's own write callback. A zero-length chunk
 * written after the rows is not equivalent: measured against a reader taking
 * 50,000 lines in 5 ms bursts, its callback fires with the stream's queue
 * already empty while the real write is still in flight, and an exit taken on
 * it truncated the result (45,582 of 50,000 lines), where the last line's
 * callback delivered all 50,000.
 *
 * The lines before it are written under BACKPRESSURE -- fill the stream's
 * buffer, wait for its `'drain'`, write on -- and each `'drain'` is the
 * progress that restarts the ceiling ({@link settleWithinCeiling}). That is
 * what makes the ceiling a bound on a reader that STOPPED rather than on one
 * that is slow: a consumer taking a large result in small reads holds the
 * drain open for as long as it needs, where a total budget would fail it
 * however much it had taken. Writing every line in one pass reports nothing
 * to bound: measured against 60,000 lines read at about 1 MB/s, one pass hands
 * libuv a single write it completes at the end, and all 60,001 callbacks
 * arrive together 6.4 s in, where the same result written under backpressure
 * reported 77 drains spread across it. A reader taking less than the stream's
 * buffer in a whole ceiling is read as stopped, which at a ceiling of a minute
 * is a kilobyte a second.
 *
 * Reaching the ceiling is a result that was not delivered, which is what the
 * caller's own result-write failure path reports, so it is raised rather than
 * resolved: resolving would hand back a flush and a give-up as the same
 * outcome, and the run would report a result it still holds as written.
 *
 * A reader that CLOSES the pipe -- `alcove ... | head -1` past the pipe's own
 * buffer -- is the same loss and takes the same path, over two channels
 * because neither covers it alone. The last line's callback reports an EPIPE
 * that reaches that line, and an `'error'` listener held for the drain's
 * duration reports one that reaches any earlier write, whose callback this
 * does not take; without that listener `process.stdout` emits an unhandled
 * `'error'` and the run ends there, before it reports the loss.
 *
 * Either failure leaves a no-op `'error'` listener behind it for the rest of
 * the process ({@link ignoreLaterStdoutErrors}): the data the reader did not
 * take is still queued, so a reader that dies during the writes or the
 * teardown that follow would otherwise end the run before its terminal event.
 * A drain that finished leaves nothing queued and removes its listener.
 */
async function writeResultToStdout(
  headers: ReadonlyArray<string>,
  rows: Iterable<ReadonlyArray<string>>,
  idleCeilingMs: number,
  delimiter: string,
): Promise<void> {
  // Both assigned by the executor inside the wait below, which runs
  // synchronously before that call returns.
  let rejectDrain!: (err: unknown) => void;
  let onDrain!: () => void;
  let outcome: CeilingOutcome;
  // A row that fails to build is the row's own error, not a lost stdout.
  const rowErrors: Array<unknown> = [];
  let changedCells = 0;
  const showCell = (cell: string): string => {
    const shown = terminalCell(cell, delimiter);
    if (shown !== cell) changedCells += 1;
    return shown;
  };
  try {
    outcome = await settleWithinCeiling(
      idleCeilingMs,
      (noteProgress) =>
        new Promise<void>((resolve, reject) => {
          rejectDrain = reject;
          process.stdout.on("error", reject);
          const flushed = (err?: Error | null): void => {
            if (err === undefined || err === null) resolve();
            else reject(err);
          };
          const lines = resultLines(
            headers,
            rows,
            delimiter,
            process.stdout.isTTY === true ? showCell : undefined,
          );
          const step = (): IteratorResult<string, void> | undefined => {
            try {
              return lines.next();
            } catch (err) {
              rowErrors.push(err);
              reject(err);
              return undefined;
            }
          };
          let current = step();
          const pump = (): void => {
            while (current !== undefined && current.done !== true) {
              const line = current.value;
              current = step();
              if (current === undefined) return;
              const isLast = current.done === true;
              const accepted = process.stdout.write(
                line,
                isLast ? flushed : undefined,
              );
              // The last line waits on its own callback rather than on a
              // further drain, which is the same wait one event later.
              if (!accepted && !isLast) {
                process.stdout.once("drain", onDrain);
                return;
              }
            }
          };
          onDrain = (): void => {
            noteProgress();
            pump();
          };
          pump();
        }),
    );
  } catch (err) {
    ignoreLaterStdoutErrors();
    if (rowErrors.length > 0) throw rowErrors[0];
    const cause = {
      kind: "result-not-delivered",
      failure: "write-failed",
    } as const;
    throw markFailureCause(
      new Error(failureCauseSentence(cause), { cause: err }),
      cause,
    );
  } finally {
    // The pump is parked on a drain that never came where the wait expired,
    // and writing on once the run has reported the loss would hand lines to a
    // reader it has already told the operator is gone.
    process.stdout.off("drain", onDrain);
    process.stdout.off("error", rejectDrain);
  }
  if (!outcome.finished) {
    ignoreLaterStdoutErrors();
    const cause = {
      kind: "result-not-delivered",
      failure: "stalled",
      timedOutMs: idleCeilingMs,
    } as const;
    throw markFailureCause(new Error(failureCauseSentence(cause)), cause);
  }
  if (changedCells > 0) {
    ignoreLaterStderrErrors();
    writePromptLine(changedCellsLine(changedCells));
  }
}

/**
 * Write formatted exchange results to a file or stdout as CSV, resolving once
 * the write is complete. When given an output path, the result CSV -- the
 * most sensitive artifact the tool produces -- is created owner-only (see
 * {@link createOwnerOnlyWriteStream}).
 *
 * `headers` and `rows` arrive as RFC 4180 FIELDS, not as raw values: @alcove/exchange's
 * `buildOutputTable` quotes any cell containing `delimiter`, a double quote,
 * CR or LF and doubles that cell's embedded quotes. The file branch and a
 * piped or redirected stdout join the fields with `delimiter` and escape
 * nothing themselves -- a second pass there would double-escape and break the
 * verify path's re-supply. Stdout on a terminal replaces the controls in
 * each cell, and that output is not re-supplied. The caller must
 * pass the delimiter it built the table under: escaping against one delimiter
 * and joining with another writes a file that does not read back. Pinned by the
 * write-then-read round trip in `test/unit/util/resultCsvEscaping.test.ts`.
 *
 * The file path is owned end to end: the returned promise settles on the
 * stream's `'close'` -- resolving once all rows are flushed, the descriptor
 * closed and the file renamed onto the output path, rejecting once the temp
 * file is removed, with the catalog's `result-file-not-written` cause over
 * the first `'error'`, or with a row's own failure as it is -- so a mid-write or close failure
 * (a full disk, a revoked mount) is recoverable rather than crashing with no
 * diagnostic, and the
 * caller can order a later write (a `--save` configuration) after the
 * result file is durable. Resolving on `'close'` rather than `'finish'`
 * matters: a networked or userspace filesystem (NFS/CIFS/FUSE) and a full
 * disk both defer their error to the `close(2)` that follows the last
 * flushed write, arriving after `'finish'` -- which would report a truncated
 * result CSV as written.
 *
 * The stdout branch (no path given) writes to `process.stdout`, showing each
 * cell through {@link replaceControlsInResultCell} when stdout is a terminal,
 * with one stderr line counting the cells that changed, and writing it
 * byte for byte to a pipe or a redirect, and resolves
 * once the last line has been flushed to the descriptor. A write to a pipe is
 * buffered, so resolving before the flush would hand the caller a result that
 * is only partly out of the process, and the run's exit would truncate it.
 * That wait is bounded by how long it goes with nothing leaving the process --
 * a reader that never reads again would otherwise hold the run forever, while
 * a slow one is entitled to as long as it takes -- and reaching the bound
 * rejects, on the same channel as the file branch's own faults: what the
 * reader did not take is as lost as a result that never reached disk, and the
 * caller reports both the same way. A reader that closes the pipe rather than
 * stalling at it rejects on that same channel, from the failed write instead
 * of from the bound. `idleCeilingMs` is that bound; it is a parameter so a
 * test can drive the expiry rather than wait one out.
 *
 * Before it writes, it checks whether stdout is a redirected
 * regular file ({@link stdoutIsRedirectedFile}) and, if so, notifies the
 * operator on `log` at ERROR level (not warn, since a routine
 * `--log-level error` must not hide an operator-actionable data exposure): a
 * `> file` redirect is created by the shell under its umask, not the
 * owner-only permissions a result in an OUTPUT_FOLDER gets, so on a shared host the
 * matched records can silently land group/world-readable. Detection is
 * fd-1-local -- a redirect applied outside this process (e.g. across a
 * container boundary) is undetectable, so the absence of the notice is not a
 * guarantee the output is owner-only.
 */
export function writeOutput(
  output: string | undefined,
  headers: ReadonlyArray<string>,
  rows: Iterable<ReadonlyArray<string>>,
  log: { error: (message: string) => void },
  idleCeilingMs: number = STDOUT_RESULT_IDLE_CEILING_MS,
  delimiter: string = DEFAULT_CSV_DELIMITER,
): Promise<void> {
  if (output === undefined) {
    if (stdoutIsRedirectedFile())
      log.error(
        "result written to redirected stdout: the shell created that file " +
          "under its umask, not the owner-only permissions a result in an " +
          "OUTPUT_FOLDER gets, so on a shared host the matched records may be " +
          "group/world-readable. Pass an OUTPUT_FOLDER argument (for example " +
          "./) instead of redirecting stdout with `>` to have Alcove create " +
          "the result owner-only.",
      );
    return writeResultToStdout(headers, rows, idleCeilingMs, delimiter);
  }
  return new Promise<void>((resolve, reject) => {
    // A failure to create the file (a missing parent dir, the fchmod/icacls
    // refusal) rejects the promise too, rather than throwing past it -- the
    // caller sees one failure channel.
    let out: ReturnType<typeof createOwnerOnlyWriteStream>;
    try {
      out = createOwnerOnlyWriteStream(output);
    } catch (err) {
      reject(resultFileNotWritten(output, err));
      return;
    }
    // Settled on 'close' either way: that is when the rows are at the output
    // path, or, after a failure, when the temp file holding them is removed.
    let failure: { readonly error: unknown } | undefined;
    out.on("error", (err) => {
      failure ??= { error: resultFileNotWritten(output, err) };
    });
    out.on("close", () => {
      if (failure === undefined) resolve();
      else reject(failure.error);
    });
    // Written under backpressure, each line built as it is reached, so the
    // stream never queues the whole result.
    const lines = resultLines(headers, rows, delimiter, undefined);
    const pump = (): void => {
      try {
        while (failure === undefined) {
          const next = lines.next();
          if (next.done === true) {
            out.end();
            return;
          }
          if (!out.write(next.value)) {
            out.once("drain", pump);
            return;
          }
        }
      } catch (err) {
        failure = { error: err };
        out.destroy();
      }
    };
    pump();
  });
}

/** The failure to write the results file `output`, naming its folder. */
function resultFileNotWritten(output: string, error: unknown): Error {
  const cause = {
    kind: "result-file-not-written",
    path: redactPrivateKeyMaterial(path.dirname(pathForSystem(output))),
  } as const;
  const message = sentenceWithOwnValue(cause);
  return markFailureCause(
    keepOperatorSuppliedText(
      new Error(message.text, { cause: withOwnPathMarked(error) }),
      message,
    ),
    cause,
  );
}

// A bare field holds no delimiter, but a marker can add one where the delimiter
// is `<`, `>` or a hex digit, so that field is quoted.
function terminalCell(cell: string, delimiter: string): string {
  const shown = replaceControlsInResultCell(cell);
  return !cell.startsWith('"') && shown.includes(delimiter)
    ? `"${shown}"`
    : shown;
}

// What a run saves after its result is still to come, so a stderr whose reader
// is gone must not end the run here.
function ignoreStderrError(): void {}
function ignoreLaterStderrErrors(): void {
  if (process.stderr.listeners("error").includes(ignoreStderrError)) return;
  process.stderr.on("error", ignoreStderrError);
}

function changedCellsLine(count: number): string {
  const cells =
    count === 1
      ? "1 result cell has characters"
      : `${count.toLocaleString("en-US")} result cells have characters`;
  return (
    `${cells} shown as codes such as <0a>. For the exact values, pipe or ` +
    "redirect the output, or name an OUTPUT_FOLDER."
  );
}

// The result's lines: the header, then each row, every line ending in LF.
// `showCell` is applied to each cell before the join.
function* resultLines(
  headers: ReadonlyArray<string>,
  rows: Iterable<ReadonlyArray<string>>,
  delimiter: string,
  showCell: ((cell: string) => string) | undefined,
): Generator<string, void, undefined> {
  const line = (cells: ReadonlyArray<string>): string =>
    (showCell === undefined ? cells : cells.map(showCell)).join(delimiter) +
    "\n";
  yield line(headers);
  for (const row of rows) yield line(row);
}
