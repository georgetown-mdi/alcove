import logLibrary from "loglevel";

/** @internal */
export type LogEntry = { level: string; message: string };

const captures: Array<{
  filter: (level: string) => boolean;
  logs: LogEntry[];
}> = [];

let interceptorInstalled = false;

/** Installs the loglevel `methodFactory` interceptor that backs
 * `withCapturedLogs`, idempotently. `withCapturedLogs` calls this on its
 * first use, so a standalone caller needs it only to close the
 * creation-order gap noted on `withCapturedLogs`: call it from test setup
 * before any named logger is constructed. loglevel binds a logger's
 * methods from the factory live at `getLogger` time, so installing here
 * first is what lets a later-created logger bind to capture regardless of
 * creation order. */
export function installCapturedLogsInterceptor(): void {
  if (interceptorInstalled) return;
  interceptorInstalled = true;
  // Snapshot the current factory here, not at module load, so any third-party
  // wrappers installed before the interceptor is materialized are included.
  const rootFactory = logLibrary.methodFactory;
  logLibrary.methodFactory = (methodName, level, loggerName) => {
    const original = rootFactory(methodName, level, loggerName);
    return (...args: unknown[]) => {
      const levelName = methodName.toUpperCase();
      const message = args.join(" ");
      // Suppress from normal output only when every active capture claims this
      // message; if any capture's filter does not match, the message passes through
      // so that concurrent captures cannot affect each other's observable output.
      let allMatch = captures.length > 0;
      for (const entry of captures) {
        if (entry.filter(levelName)) {
          entry.logs.push({ level: levelName, message });
        } else {
          allMatch = false;
        }
      }
      if (!allMatch) original(...args);
    };
  };
  logLibrary.setLevel(logLibrary.getLevel());
}

/** Intercepts log output during `fn` and returns it alongside the function
 * result. By default only `WARN` messages are captured; pass `levelFilter`
 * to change which levels are collected. A message is suppressed from
 * normal output only when every concurrent capture's filter claims it;
 * otherwise it passes through unchanged, so concurrent calls do not affect
 * each other's observable output. If `fn` rejects, captured logs are
 * discarded and the rejection propagates.
 *
 * Limitations: messages below loglevel's current threshold never reach
 * `methodFactory` (loglevel assigns `noop` directly) and are not captured.
 * A `getLoggerForVerbosity` logger never sets a level more verbose than
 * the current root, so a `.debug()` line at `verbose: 1` is captured only
 * once the root itself is raised (e.g. `logLibrary.setLevel("trace")`)
 * before the logger is constructed -- driven in capturedLogs.test.ts. A
 * named logger created before {@link installCapturedLogsInterceptor} runs
 * bypasses capture; call it from test setup, ahead of any logger, to
 * close that gap (the CLI integration suite does). A diagnostic sink
 * installed via `setDiagnosticSink` (the CLI's stderr / `--log-file`
 * routing) is consulted downstream of this interceptor, so while one is
 * active, output routes to it and is not captured here -- do not pair
 * `withCapturedLogs` with a command handler that installs a sink; call the
 * underlying function directly instead, as the integration suite does. */
export function withCapturedLogs<T>(
  fn: () => Promise<T>,
  levelFilter?: (level: string) => boolean,
): Promise<[T, LogEntry[]]>;

export function withCapturedLogs<T>(
  fn: () => T,
  levelFilter?: (level: string) => boolean,
): [T, LogEntry[]];

export function withCapturedLogs<T>(
  fn: () => T | Promise<T>,
  levelFilter?: (level: string) => boolean,
): [T, LogEntry[]] | Promise<[T, LogEntry[]]> {
  installCapturedLogsInterceptor();
  const logs: LogEntry[] = [];
  const entry = {
    filter: levelFilter ?? ((level: string) => level === "WARN"),
    logs,
  };
  captures.push(entry);

  const cleanup = () => {
    const idx = captures.indexOf(entry);
    if (idx !== -1) captures.splice(idx, 1);
  };

  try {
    const result = fn();
    if (result instanceof Promise) {
      return result.then((r): [T, LogEntry[]] => [r, logs]).finally(cleanup);
    }
    cleanup();
    return [result, logs];
  } catch (e) {
    cleanup();
    throw e;
  }
}
