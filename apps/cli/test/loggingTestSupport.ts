import { afterEach, beforeEach, vi } from "vitest";
import logLibrary from "loglevel";
import type { Arguments } from "yargs";
import {
  withCapturedLogs,
  type LogEntry,
} from "@alcove/untrusted-text/testing/capturedLogs";
import {
  getDiagnosticSink,
  setDiagnosticSink,
  setLogLevel,
  type DiagnosticSink,
} from "@alcove/untrusted-text/logger";

/**
 * Register beforeEach/afterEach hooks that snapshot the library's diagnostic
 * sink and every logger's level, then restore them after each test. The
 * snapshot covers the whole loglevel registry, not just the root level, because
 * `configureLogging` sets each already-existing logger directly
 * (`setLogLevel`), so restoring only the root would leave a `silent` case's
 * level on named loggers for the rest of the file.
 * @internal test-only
 */
export function snapshotDiagnosticSinkAndLevel(): void {
  let originalSink: DiagnosticSink | undefined;
  let originalLevel: number;
  let originalLoggerLevels: Array<[string | symbol, number]>;

  beforeEach(() => {
    originalSink = getDiagnosticSink();
    originalLevel = logLibrary.getLevel();
    // Reflect.ownKeys, matching the library's sweep: a symbol-named logger is
    // invisible to string enumeration, so its level would never be restored.
    const registry = logLibrary.getLoggers() as Record<
      string | symbol,
      logLibrary.Logger
    >;
    originalLoggerLevels = Reflect.ownKeys(registry).map((name) => [
      name,
      registry[name].getLevel(),
    ]);
  });

  afterEach(() => {
    setDiagnosticSink(originalSink);
    logLibrary.setLevel(
      originalLevel as Parameters<typeof logLibrary.setLevel>[0],
    );
    for (const [name, level] of originalLoggerLevels)
      logLibrary
        .getLogger(name)
        .setLevel(level as Parameters<typeof logLibrary.setLevel>[0], false);
  });
}

/**
 * Spy on `process.stdout.write` and `process.stderr.write`, collecting every
 * chunk written to each into an array so nothing leaks into the test runner's own
 * streams. `restore()` removes both spies. Mirrors what a real run writes to each
 * descriptor, letting a test assert stdout purity against stderr diagnostics.
 * @internal test-only
 */
export function captureStdio(): {
  stdoutWrites: string[];
  stderrWrites: string[];
  restore: () => void;
} {
  const stdoutWrites: string[] = [];
  const stderrWrites: string[] = [];
  const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(((
    chunk: string | Uint8Array,
  ) => {
    stdoutWrites.push(String(chunk));
    return true;
  }) as typeof process.stdout.write);
  const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(((
    chunk: string | Uint8Array,
  ) => {
    stderrWrites.push(String(chunk));
    return true;
  }) as typeof process.stderr.write);
  return {
    stdoutWrites,
    stderrWrites,
    restore: () => {
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
    },
  };
}

/**
 * Build a minimal parsed-args object (yargs `Arguments`) with only the fields a
 * handler reads, spreading `extra` over the required `_`/`$0` scaffolding.
 * @internal test-only
 */
export function argv(extra: Record<string, unknown>): Arguments {
  return { _: [], $0: "alcove", ...extra } as unknown as Arguments;
}

/**
 * Run `fn` with every logger at info, the CLI's default level, and return what
 * it logged at info and above. A `getLoggerForVerbosity` logger is never more
 * verbose than the root, which a suite leaves at loglevel's warn default, so
 * `withCapturedLogs` alone never sees an info line. Each logger's own level is
 * restored afterwards.
 * @internal test-only
 */
export async function withInfoLevelLogs<T>(
  fn: () => Promise<T>,
): Promise<[T, LogEntry[]]> {
  const previousLevel = logLibrary.getLevel();
  const registry = logLibrary.getLoggers() as Record<
    string | symbol,
    logLibrary.Logger
  >;
  const previousLoggerLevels = Reflect.ownKeys(registry).map(
    (name) => [name, registry[name].getLevel()] as const,
  );
  setLogLevel(logLibrary.levels.INFO);
  try {
    return await withCapturedLogs(
      fn,
      (level) => level === "INFO" || level === "WARN" || level === "ERROR",
    );
  } finally {
    setLogLevel(previousLevel);
    for (const [name, level] of previousLoggerLevels)
      logLibrary.getLogger(name).setLevel(level, false);
  }
}
