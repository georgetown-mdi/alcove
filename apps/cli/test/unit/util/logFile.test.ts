import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import logLibrary from "loglevel";
import { UsageError } from "@alcove/errors/errors";
import {
  type DiagnosticSink,
  getDiagnosticSink,
  getLogger,
  setDiagnosticSink,
} from "@alcove/untrusted-text/logger";
import {
  keepFirstPartyLineBreaks,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import {
  configureLogFile,
  logFileLinePattern,
  logToDisk,
  readLogFileTail,
  takeLogFileLossReport,
} from "../../../src/util/logging";
import { parseCommonBootstrapArgs } from "../../../src/optionDefinitions";
import {
  argv,
  captureStdio,
  snapshotDiagnosticSinkAndLevel,
} from "../../loggingTestSupport";

// configureLogFile installs the library's process-wide diagnostic sink (the
// call site every prefixed logger consults at emit time). These tests snapshot
// and restore that sink -- and the level -- around each case, and give every
// test a uniquely named logger so state from one test never bleeds into
// another.

let tmpDir: string;

snapshotDiagnosticSinkAndLevel();

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-logfile-"));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// --- (a) log lines appear in the file when --log-file is set -----------------

test("configureLogFile: redirects loglevel output to the file with the standard prefix", () => {
  // Writes are synchronous, so the lines are on disk by the time logging returns
  // -- no flush wait, and process.exit could not truncate them.
  const logPath = path.join(tmpDir, "run.log");
  const sink = configureLogFile(logPath);
  logLibrary.setDefaultLevel(logLibrary.levels.INFO);
  const log = getLogger("logfile-test-a");

  log.info("hello from the file sink");
  log.warn("a warning too");
  sink.close();

  const contents = fs.readFileSync(logPath, "utf8");
  expect(contents).toContain("hello from the file sink");
  expect(contents).toContain("a warning too");
  // setLogPrefixer's [ISO] [LEVEL] [CONTEXT] prefix is preserved through the
  // file sink: the prefixer passes it as the first argument and util.format
  // renders it ahead of the message exactly as console.log would.
  expect(contents).toMatch(
    /\[INFO\] \[logfile-test-a\] hello from the file sink/,
  );
  expect(contents).toMatch(/\[WARN\] \[logfile-test-a\] a warning too/);
});

test("configureLogFile: a first-party block reaches the file on its own lines", () => {
  // The unattended operator's copy of a refusal whose structure is the line
  // break: what they read in the file is the block, not one run-together line
  // with the breaks spelled out as escapes.
  const logPath = path.join(tmpDir, "block.log");
  const lines = [
    "the configuration file disagrees with the invitation:",
    '  - algorithm: existing "psi-c" vs required "psi"',
  ];
  const stdio = captureStdio();
  const sink = configureLogFile(logPath);
  logLibrary.setDefaultLevel(logLibrary.levels.ERROR);
  try {
    getLogger("logfile-test-block").error(
      sanitizeErrorForDisplay(
        keepFirstPartyLineBreaks(new UsageError(lines.join("\n")), lines),
      ),
    );
  } finally {
    sink.close();
    stdio.restore();
  }

  const written = fs.readFileSync(logPath, "utf8").split("\n");
  expect(written[0].endsWith(lines[0])).toBe(true);
  expect(written[1]).toBe(lines[1]);
  const mailed = stdio.stderrWrites.join("").split("\n");
  expect(mailed[0].endsWith(lines[0])).toBe(true);
  expect(mailed[1]).toBe(lines[1]);
});

test("configureLogFile: opens in append mode, preserving existing content", () => {
  const logPath = path.join(tmpDir, "existing.log");
  fs.writeFileSync(logPath, "PRE-EXISTING LINE\n");

  const sink = configureLogFile(logPath);
  logLibrary.setDefaultLevel(logLibrary.levels.INFO);
  getLogger("logfile-test-append").info("appended line");
  sink.close();

  const contents = fs.readFileSync(logPath, "utf8");
  expect(contents).toContain("PRE-EXISTING LINE");
  expect(contents).toContain("appended line");
  expect(contents.indexOf("PRE-EXISTING LINE")).toBeLessThan(
    contents.indexOf("appended line"),
  );
});

test.skipIf(process.platform === "win32")(
  "configureLogFile: a newly created log file is owner-only (no group/world access)",
  () => {
    // The log can hold partner identity, linkage keys, and data categories, so it
    // is created owner-only rather than inheriting a world-readable umask default.
    // Assert the disclosure-relevant invariant (no group/world bits) rather than an
    // exact mode, since a restrictive umask may tighten 0o600 further but never
    // widen it. POSIX permissions only.
    const logPath = path.join(tmpDir, "perms.log");
    const sink = configureLogFile(logPath);
    logLibrary.setDefaultLevel(logLibrary.levels.INFO);
    getLogger("logfile-test-perms").info("line");
    sink.close();

    expect(fs.statSync(logPath).mode & 0o077).toBe(0);
  },
);

test("configureLogFile: a long message is written whole, not truncated by a short write", () => {
  // writeAll loops over a partial fs.writeSync, so a large serialized argument
  // lands in full rather than being clipped to the first kernel write.
  const logPath = path.join(tmpDir, "long.log");
  const sink = configureLogFile(logPath);
  logLibrary.setDefaultLevel(logLibrary.levels.INFO);
  const payload = "x".repeat(200_000);
  getLogger("logfile-test-long").info(payload);
  sink.close();

  expect(fs.readFileSync(logPath, "utf8")).toContain(payload);
});

test("configureLogFile: a Windows-style backslash path is normalized before opening", () => {
  // Backslashes are folded to forward slashes on ingestion (the Windows-path
  // convention), so a path written with backslashes opens its forward-slash form.
  const sub = path.join(tmpDir, "sub");
  fs.mkdirSync(sub);
  const target = path.join(sub, "win.log");
  const backslashed = target.replace(/\//g, "\\");

  const sink = configureLogFile(backslashed);
  logLibrary.setDefaultLevel(logLibrary.levels.INFO);
  getLogger("logfile-test-win").info("windows path line");
  sink.close();

  expect(fs.existsSync(target)).toBe(true);
  expect(fs.readFileSync(target, "utf8")).toContain("windows path line");
});

test("configureLogFile: close() restores the diagnostic sink in place before it", () => {
  // The install/restore is bracketed, so the library's diagnostic sink is left
  // as it was found and a log emitted after close() routes to the restored
  // sink, not the fd.
  const outerSink: DiagnosticSink = () => {};
  setDiagnosticSink(outerSink);
  const sink = configureLogFile(path.join(tmpDir, "restore.log"));
  expect(getDiagnosticSink()).not.toBe(outerSink);
  sink.close();
  expect(getDiagnosticSink()).toBe(outerSink);
});

test("configureLogFile: close() is idempotent", () => {
  // A redundant restore is a no-op and the second fs.closeSync throws EBADF,
  // which close() swallows, so a double close must not throw.
  const sink = configureLogFile(path.join(tmpDir, "idem.log"));
  sink.close();
  expect(() => sink.close()).not.toThrow();
});

test("configureLogFile: after close(), logging detaches from the file onto stderr", () => {
  // close() hands the library back the sink it found -- stderr, when this
  // redirect was the only one installed -- and then closes the fd. Because the
  // library resolves the sink per log call, a line emitted after close() never
  // reaches the closed descriptor: it neither throws nor appends to the file,
  // and it keeps its prefix instead of taking loglevel's console leaves, where
  // trace prints a stack and info and debug print on stdout.
  const logPath = path.join(tmpDir, "closed.log");
  setDiagnosticSink(undefined);
  const sink = configureLogFile(logPath);
  logLibrary.setDefaultLevel(logLibrary.levels.TRACE);
  const log = getLogger("logfile-test-closed");
  log.info("before close");
  sink.close();

  const afterCloseContents = fs.readFileSync(logPath, "utf8");
  expect(afterCloseContents).toContain("before close");

  const { stdoutWrites, stderrWrites, restore } = captureStdio();
  try {
    expect(() => log.trace("after close")).not.toThrow();
  } finally {
    restore();
  }
  expect(stderrWrites.join("")).toMatch(
    /^\[[^\]]+\] \[TRACE\] \[logfile-test-closed\] after close\n$/,
  );
  expect(stdoutWrites.join("")).toBe("");
  // The file did not grow: the post-close line went to stderr, not the fd.
  expect(fs.readFileSync(logPath, "utf8")).toBe(afterCloseContents);
});

test("configureLogFile: lines lost after the run-end report are summarized once at close", () => {
  // A line that fails after takeLogFileLossReport ran -- the teardown after
  // the terminal event, or a command that ran no exchange -- is still counted,
  // and close() states the count on stderr once. A second close adds nothing.
  const openSpy = vi.spyOn(fs, "openSync");
  const sink = configureLogFile(path.join(tmpDir, "lost.log"));
  const logFd = openSpy.mock.results[0].value as number;
  openSpy.mockRestore();
  const realWriteSync = fs.writeSync;
  const writeSpy = vi.spyOn(fs, "writeSync").mockImplementation(((
    fd: number,
    ...args: never[]
  ) => {
    if (fd === logFd) throw new Error("EIO: i/o error, write");
    return (realWriteSync as (...a: unknown[]) => number)(fd, ...args);
  }) as typeof fs.writeSync);
  const { stderrWrites, restore } = captureStdio();
  try {
    sink.writePlain("lost before the report");
    expect(takeLogFileLossReport()?.lostLines).toBe(1);
    expect(takeLogFileLossReport()).toBeUndefined();
    sink.writePlain("lost after the report");
    sink.writePlain("also lost after the report");
    sink.close();
    sink.close();
  } finally {
    restore();
    writeSpy.mockRestore();
  }
  expect(stderrWrites.filter((w) => w.includes("write error"))).toHaveLength(1);
  expect(stderrWrites.filter((w) => w.includes("log file"))).toEqual([
    expect.stringContaining("write error: EIO"),
    expect.stringMatching(/^1 diagnostic line could not be written/),
    expect.stringMatching(/^2 diagnostic lines could not be written/),
  ]);
});

test.skipIf(process.platform === "win32")(
  "configureLogFile: both lost-line reports replace what could drive a terminal in the log file's path",
  () => {
    const dir = path.join(tmpDir, "a\u001b[2J\u2028b");
    fs.mkdirSync(dir);
    const openSpy = vi.spyOn(fs, "openSync");
    const sink = configureLogFile(`${dir}\\lost.log`);
    const logFd = openSpy.mock.results[0].value as number;
    openSpy.mockRestore();
    const realWriteSync = fs.writeSync;
    const writeSpy = vi.spyOn(fs, "writeSync").mockImplementation(((
      fd: number,
      ...args: never[]
    ) => {
      if (fd === logFd) throw new Error("EIO: i/o error, write");
      return (realWriteSync as (...a: unknown[]) => number)(fd, ...args);
    }) as typeof fs.writeSync);
    const { stderrWrites, restore } = captureStdio();
    try {
      sink.writePlain("lost");
      sink.close();
    } finally {
      restore();
      writeSpy.mockRestore();
    }
    const shown = `${tmpDir}/a<1b>[2J<2028>b/lost.log`;
    expect(stderrWrites).toEqual([
      `log file ${shown} write error: EIO: i/o error, write. Lines that ` +
        "cannot be written to it are counted, and the count is reported " +
        "before the command ends.\n",
      `1 diagnostic line could not be written to log file ${shown}, and the ` +
        "file is missing them. Check the disk or mount holding the file " +
        "before the next run.\n",
    ]);
  },
);

test("configureLogFile: a sink that lost nothing reports nothing", () => {
  const sink = configureLogFile(path.join(tmpDir, "whole.log"));
  const { stderrWrites, restore } = captureStdio();
  try {
    sink.writePlain("written");
    expect(takeLogFileLossReport()).toBeUndefined();
    sink.close();
  } finally {
    restore();
  }
  expect(stderrWrites).toEqual([]);
});

test("configureLogFile: diagnostics go to the file, never stdout", () => {
  // The file sink is a distinct branch from the stderr sink; pin that a log
  // written to the file never also reaches stdout, which would corrupt a piped
  // result. Spy stdout, log every level to the file, and assert stdout stays
  // clean while the file captures the lines.
  const logPath = path.join(tmpDir, "purity.log");
  const { stdoutWrites, restore } = captureStdio();
  const sink = configureLogFile(logPath);
  logLibrary.setDefaultLevel(logLibrary.levels.TRACE);
  try {
    const log = getLogger("logfile-test-purity");
    log.trace("trace to file");
    log.info("info to file");
    log.debug("debug to file");
    log.warn("warn to file");
    log.error("error to file");
  } finally {
    sink.close();
    restore();
  }
  const stdout = stdoutWrites.join("");
  expect(stdout).not.toMatch(/\[(TRACE|DEBUG|INFO|WARN|ERROR)\]/);
  expect(stdout).not.toContain("to file");
  const contents = fs.readFileSync(logPath, "utf8");
  for (const level of ["TRACE", "INFO", "DEBUG", "WARN", "ERROR"])
    expect(contents).toContain(`[${level}]`);
});

test("configureLogFile: reroutes a logger created BEFORE the sink was installed", () => {
  // The call-time property the stderr sink's twin test pins, here for the file
  // sink: a logger built before configureLogFile runs -- as
  // @alcove/standardization's and the CLI's import-time loggers (cleaning,
  // file-utils) are -- still writes to the file once the sink is installed, so
  // --log-file captures them.
  const logPath = path.join(tmpDir, "precreated.log");
  logLibrary.setDefaultLevel(logLibrary.levels.INFO);
  const log = getLogger("logfile-test-precreated");
  const sink = configureLogFile(logPath);
  try {
    log.info("late-routed to file");
  } finally {
    sink.close();
  }
  expect(fs.readFileSync(logPath, "utf8")).toContain("late-routed to file");
});

// --- (b) the option is omitted, so there is no file to open ----------------

test("parseCommonBootstrapArgs: logFile is undefined when --log-file is omitted", () => {
  expect(parseCommonBootstrapArgs(argv({})).logFile).toBeUndefined();
});

// --- (c) a non-existent parent directory produces a clean error --------------

test("configureLogFile: a missing parent directory is a clean usage error", () => {
  const logPath = path.join(tmpDir, "does-not-exist", "run.log");
  expect(() => configureLogFile(logPath)).toThrow(UsageError);
  expect(() => configureLogFile(logPath)).toThrow(/could not open log file/);
  // The open failed synchronously, so nothing was created.
  expect(fs.existsSync(path.join(tmpDir, "does-not-exist"))).toBe(false);
});

// --- repeated flag rejection (the singleValue convention) --------------------

test("parseCommonBootstrapArgs: a repeated --log-file is a usage error naming the flag", () => {
  expect(() =>
    parseCommonBootstrapArgs(argv({ "log-file": ["a.log", "b.log"] })),
  ).toThrow("--log-file may be given only once");
});

// --- (c) what a scheduler mailing stderr receives ----------------------------

test("configureLogFile: an error-level line reaches stderr as well as the file, and no other level does", () => {
  // Cron mails stderr, so a failed run's error and next step must reach it
  // even though every line goes to the file.
  const logPath = path.join(tmpDir, "errors.log");
  const { stderrWrites, restore } = captureStdio();
  const sink = configureLogFile(logPath);
  logLibrary.setDefaultLevel(logLibrary.levels.TRACE);
  try {
    const log = getLogger("logfile-test-errors");
    log.trace("trace stays in the file");
    log.debug("debug stays in the file");
    log.info("info stays in the file");
    log.warn("warn stays in the file");
    log.error("the run failed; do this next");
  } finally {
    sink.close();
    restore();
  }
  expect(stderrWrites.join("")).toMatch(
    /^\[[^\]]+\] \[ERROR\] \[logfile-test-errors\] the run failed; do this next\n$/,
  );
  expect(fs.readFileSync(logPath, "utf8")).toContain(
    "[ERROR] [logfile-test-errors] the run failed; do this next",
  );
});

test("configureLogFile: a log file that is stderr itself gets each error line once", () => {
  // `--log-file /dev/stderr` resolves to the descriptor stderr already holds;
  // the descriptor identity is faked, since the runner owns this process's fd 2.
  const logPath = path.join(tmpDir, "is-stderr.log");
  const realFstat = fs.fstatSync;
  const fstat = vi
    .spyOn(fs, "fstatSync")
    .mockImplementation(((fd: number) =>
      Object.assign(realFstat(fd), { dev: 1, ino: 1 })) as typeof fs.fstatSync);
  const { stderrWrites, restore } = captureStdio();
  const sink = configureLogFile(logPath);
  logLibrary.setDefaultLevel(logLibrary.levels.ERROR);
  try {
    getLogger("logfile-test-is-stderr").error("written once");
  } finally {
    sink.close();
    restore();
    fstat.mockRestore();
  }
  expect(stderrWrites.join("")).toBe("");
  expect(fs.readFileSync(logPath, "utf8")).toContain("written once");
});

test("configureLogFile: --log-level silent copies nothing to stderr", () => {
  const logPath = path.join(tmpDir, "silent.log");
  const { stderrWrites, restore } = captureStdio();
  const sink = configureLogFile(logPath);
  logLibrary.setDefaultLevel(logLibrary.levels.SILENT);
  try {
    getLogger("logfile-test-silent").error("dropped by the level");
  } finally {
    sink.close();
    restore();
  }
  expect(stderrWrites.join("")).toBe("");
});

test("logFileLinePattern: matches a line the file sink wrote, at its level only", () => {
  // Written through the real logger and sink, so a change to either the
  // prefix or the line format fails here instead of leaving a reader of the
  // file matching nothing.
  const logPath = path.join(tmpDir, "run.log");
  const sink = configureLogFile(logPath);
  logLibrary.setDefaultLevel(logLibrary.levels.INFO);
  const log = getLogger("logfile-test-pattern");
  log.info("marker: info-1");
  log.warn("marker: warn-2");
  log.warn("  marker: indented-3");
  sink.close();

  const contents = fs.readFileSync(logPath, "utf8");
  const found = [
    ...contents.matchAll(logFileLinePattern("warn", "marker: ", /(\S+)/)),
  ].map((match) => match[1]);
  expect(found).toEqual(["warn-2"]);
});

test("logFileLinePattern: a message cannot supply a prefix of its own", () => {
  const logPath = path.join(tmpDir, "run.log");
  const sink = configureLogFile(logPath);
  logLibrary.setDefaultLevel(logLibrary.levels.INFO);
  getLogger("logfile-test-forged").info("x] [WARN] [other] marker: forged");
  sink.close();

  const contents = fs.readFileSync(logPath, "utf8");
  expect(contents).toContain("marker: forged");
  expect([
    ...contents.matchAll(logFileLinePattern("warn", "marker: ", /(\S+)/)),
  ]).toEqual([]);
});

test("readLogFileTail: a window short of the whole file starts at a whole line", () => {
  const logPath = path.join(tmpDir, "tail.log");
  fs.writeFileSync(logPath, "first line\nsecond line\nthird\n");
  expect(readLogFileTail(logPath, 1024)).toBe(
    "first line\nsecond line\nthird\n",
  );
  expect(readLogFileTail(logPath, 15)).toBe("third\n");
  expect(readLogFileTail(path.join(tmpDir, "absent.log"), 1024)).toBe(
    undefined,
  );
});

test.skipIf(process.platform === "win32")(
  "readLogFileTail: a FIFO named as the log file is not read",
  () => {
    const fifo = path.join(tmpDir, "log.fifo");
    execFileSync("mkfifo", [fifo]);
    expect(readLogFileTail(fifo, 1024)).toBe(undefined);
  },
);

const flushError = (code: string): Error =>
  Object.assign(new Error(`${code}: fsync`), { code });

/**
 * Write one line with `logToDisk` to the log at `logPath`, each flush answering
 * as `flush` does, and return what it answered, what was lost and what reached
 * stderr.
 */
function flushedLine(
  logPath: string,
  flush?: (fd: number) => void,
  level: logLibrary.LogLevelNumbers = logLibrary.levels.INFO,
): {
  reached: boolean;
  lost: number | undefined;
  stderr: string;
  flushes: number;
} {
  const sink = configureLogFile(logPath);
  logLibrary.setDefaultLevel(logLibrary.levels.INFO);
  const log = getLogger("logfile-test-flush");
  log.setLevel(level);
  const realFsync = fs.fsyncSync;
  const spy = vi.spyOn(fs, "fsyncSync").mockImplementation(flush ?? realFsync);
  const { stderrWrites, restore } = captureStdio();
  try {
    const reached = logToDisk(log, "logfile-test-flush", "flushed line");
    const flushes = spy.mock.calls.length;
    const lost = takeLogFileLossReport()?.lostLines;
    return { reached, lost, stderr: stderrWrites.join(""), flushes };
  } finally {
    restore();
    spy.mockRestore();
    sink.close();
  }
}

test("logToDisk: a regular file is flushed and nothing is counted lost", () => {
  const logPath = path.join(tmpDir, "flushed.log");
  const { reached, lost, stderr, flushes } = flushedLine(logPath);
  expect(reached).toBe(true);
  expect(flushes).toBeGreaterThan(0);
  expect(lost).toBeUndefined();
  expect(stderr).toBe("");
  expect(fs.readFileSync(logPath, "utf8")).toContain("flushed line");
});

test.each(["EINVAL", "ENOSYS", "ENOTSUP", "EOPNOTSUPP"])(
  "logToDisk: a file system without the call (%s) loses no line",
  (code) => {
    const { reached, lost, stderr } = flushedLine(
      path.join(tmpDir, "none.log"),
      () => {
        throw flushError(code);
      },
    );
    expect(reached).toBe(true);
    expect(lost).toBeUndefined();
    expect(stderr).toBe("");
  },
);

test.each(["EIO", "ENOSPC", "EDQUOT"])(
  "logToDisk: a flush that fails (%s) is reported as a lost line",
  (code) => {
    const { reached, lost, stderr } = flushedLine(
      path.join(tmpDir, "bad.log"),
      () => {
        throw flushError(code);
      },
    );
    expect(reached).toBe(false);
    expect(lost).toBe(1);
    expect(stderr).toContain(`write error: ${code}: fsync`);
  },
);

test.skipIf(process.platform === "win32")(
  "logToDisk: a folder flush that fails is reported as a lost line",
  () => {
    const realFsync = fs.fsyncSync;
    const { reached, lost } = flushedLine(
      path.join(tmpDir, "dir.log"),
      (fd) => {
        if (fs.fstatSync(fd).isDirectory()) throw flushError("EIO");
        realFsync(fd);
      },
    );
    expect(reached).toBe(false);
    expect(lost).toBe(1);
  },
);

test.skipIf(process.getuid?.() === 0 || process.platform === "win32")(
  "logToDisk: a log in a folder that cannot be opened to flush loses no line",
  () => {
    const dir = path.join(tmpDir, "unreadable");
    fs.mkdirSync(dir);
    fs.chmodSync(dir, 0o300);
    try {
      const { reached, lost } = flushedLine(path.join(dir, "run.log"));
      expect(reached).toBe(true);
      expect(lost).toBeUndefined();
    } finally {
      fs.chmodSync(dir, 0o700);
    }
  },
);

test.skipIf(process.platform === "win32")(
  "logToDisk: a FIFO is not flushed",
  () => {
    const fifo = path.join(tmpDir, "log.fifo");
    execFileSync("mkfifo", [fifo]);
    // The reader that lets the writer's open return.
    const reader = fs.openSync(
      fifo,
      fs.constants.O_RDONLY | fs.constants.O_NONBLOCK,
    );
    try {
      const { reached, lost, flushes } = flushedLine(fifo);
      expect(reached).toBe(true);
      expect(flushes).toBe(0);
      expect(lost).toBeUndefined();
    } finally {
      fs.closeSync(reader);
    }
  },
);

test("logToDisk: a line the write lost is counted once where the flush fails too", () => {
  const openSpy = vi.spyOn(fs, "openSync");
  const realWriteSync = fs.writeSync;
  const writeSpy = vi.spyOn(fs, "writeSync").mockImplementation(((
    fd: number,
    ...args: never[]
  ) => {
    if (fd === openSpy.mock.results[0].value) throw flushError("ENOSPC");
    return (realWriteSync as (...a: unknown[]) => number)(fd, ...args);
  }) as typeof fs.writeSync);
  try {
    const { reached, lost } = flushedLine(path.join(tmpDir, "full.log"), () => {
      throw flushError("ENOSPC");
    });
    expect(reached).toBe(false);
    expect(lost).toBe(1);
  } finally {
    writeSpy.mockRestore();
    openSpy.mockRestore();
  }
});

test("logToDisk: nothing reaches the log at silent", () => {
  const logPath = path.join(tmpDir, "silent.log");
  const { reached, lost } = flushedLine(
    logPath,
    undefined,
    logLibrary.levels.SILENT,
  );
  expect(reached).toBe(false);
  expect(lost).toBeUndefined();
  expect(fs.readFileSync(logPath, "utf8")).toBe("");
});
