import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { pathInFolder } from "@alcove/cli-contract/config-paths";
import { normalizeFiledropPath } from "@alcove/file-sync/fileSyncConnection";

import { keyFilePathOf, type KeyStore } from "./keyStore";
import type { ProtocolConnectionConfig } from "./protocol";
import { runArtifactFolder } from "./resultFile";
import {
  LOG_FILE_SEARCH_BYTES,
  logFileLinePattern,
  readLogFileTail,
} from "./util/logging";

// The line a run logs just before it sends its payload, so that one killed
// after that leaves something saying that data may have gone out, and the line
// that answers it. Contract: docs/spec/EXCHANGE_RECORD.md, A run that is
// killed.

const ABOUT_TO_SEND = "about to send data to the partner at ";
const RECORD_WRITTEN =
  "exchange record written for the run that was about to send at ";
const NOT_SENT =
  "no exchange record is needed for the run that was about to send at ";

const TIME = String.raw`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z`;

function exchangeLocation(connection: ProtocolConnectionConfig): unknown[] {
  switch (connection.channel) {
    case "filedrop":
      return [
        connection.path,
        connection.inboundPath,
        connection.outboundPath,
      ].map((folder) =>
        folder === undefined
          ? null
          : path.resolve(normalizeFiledropPath(folder)),
      );
    case "sftp": {
      const { host, port, path: folder } = connection.server;
      const { inboundPath, outboundPath } = connection.server;
      return [host, port, folder, inboundPath, outboundPath];
    }
    case "webrtc":
      return [connection.server.host, connection.server.port];
  }
}

function shortDigest(parts: unknown[]): string {
  return createHash("sha256")
    .update(JSON.stringify(parts))
    .digest("hex")
    .slice(0, 12);
}

/**
 * What tells one exchange's lines from another's in a log both write: a digest
 * of where the key is kept and where the parties meet. It covers no party name
 * and no account name.
 */
export function exchangeLogId(
  keyStore: KeyStore | undefined,
  connection: ProtocolConnectionConfig,
): string {
  const keyFilePath = keyFilePathOf(keyStore);
  return shortDigest([
    keyStore?.kind,
    keyFilePath === undefined ? keyStore?.location : path.resolve(keyFilePath),
    connection.channel,
    ...exchangeLocation(connection),
  ]);
}

/** One run's lines about its payload; each is a no-op before the first. */
export interface SendLog {
  aboutToSend(): void;
  recordWritten(): void;
  notSent(): void;
}

/**
 * The lines of a run of the exchange `exchangeId`, or of a run that writes no
 * record where it is `undefined`: that run's one line names no exchange, so
 * no later run reports it.
 */
export function sendLog(
  exchangeId: string | undefined,
  writeLine: (line: string) => void,
): SendLog {
  let run: string | undefined;
  const answer = (text: string) => () => {
    if (run !== undefined) writeLine(text + run);
  };
  return {
    aboutToSend() {
      const at = new Date().toISOString();
      if (exchangeId !== undefined) run = `${at} (exchange ${exchangeId})`;
      writeLine(
        ABOUT_TO_SEND + (run ?? `${at}, with no exchange record (--no-record)`),
      );
    },
    recordWritten: answer(RECORD_WRITTEN),
    notSent: answer(NOT_SENT),
  };
}

/**
 * When the last run of `exchangeId` that `logFile` holds was about to send,
 * where no line after it answers it; `undefined` too where the file cannot be
 * read.
 */
export function unfinishedRunInLog(
  logFile: string,
  exchangeId: string,
): string | undefined {
  const lines = readLogFileTail(logFile, LOG_FILE_SEARCH_BYTES)?.matchAll(
    logFileLinePattern(
      "info",
      "",
      new RegExp(
        `(${ABOUT_TO_SEND}|${RECORD_WRITTEN}|${NOT_SENT})(${TIME}) ` +
          String.raw`\(exchange ${exchangeId}\)`,
      ),
    ),
  );
  let unanswered: string | undefined;
  for (const [, text, at] of lines ?? [])
    if (text === ABOUT_TO_SEND) unanswered = at;
    else if (at === unanswered) unanswered = undefined;
  return unanswered;
}

/** What a run says of an earlier one that may have sent at `startedAt`. */
export function unfinishedRunNotice(startedAt: string | undefined): string {
  const at = startedAt === undefined ? "" : ` at ${startedAt}`;
  return (
    `An earlier run may have sent your data to your partner${at}, and no ` +
    "exchange record of it was saved. If that run is still going, it saves " +
    "its record when it ends. If not, and you keep an account of what you " +
    "disclose, add that run to it."
  );
}

/**
 * Where an earlier version saved a note in place of the log line: beside the
 * key file, else in the folder the exchange record goes to.
 */
export function earlierVersionNotePath(run: {
  keyStore: KeyStore | undefined;
  output: string | undefined;
  connection: ProtocolConnectionConfig;
  identity: string | undefined;
}): string {
  const { keyStore, output, connection, identity } = run;
  const keyFilePath = keyFilePathOf(keyStore);
  if (keyFilePath !== undefined) return `${keyFilePath}.unfinished-run.txt`;
  const name = shortDigest(
    keyStore !== undefined
      ? [keyStore.kind, keyStore.location]
      : [connection.channel, ...exchangeLocation(connection), identity],
  );
  return pathInFolder(
    runArtifactFolder(output),
    `alcove-unfinished-run-${name}.txt`,
  );
}

/** The note at `notePath` and the time it states, or `undefined` for none. */
export function readEarlierVersionNote(
  notePath: string,
): { startedAt?: string } | undefined {
  let fd: number;
  try {
    // Non-blocking, so a FIFO at this path does not hold the run.
    fd = fs.openSync(
      notePath,
      fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0),
    );
  } catch {
    return isRegularFile(notePath) ? {} : undefined;
  }
  try {
    if (!fs.fstatSync(fd).isFile()) return undefined;
    const startedAt = new RegExp(`^About to send at: (${TIME})\\r?$`, "m").exec(
      fs.readFileSync(fd, "utf8"),
    )?.[1];
    return { startedAt };
  } catch {
    return {};
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // Best-effort: the read result does not depend on the close.
    }
  }
}

function isRegularFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}
