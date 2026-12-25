import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { pathInFolder } from "@alcove/cli-contract/config-paths";
import { normalizeFiledropPath } from "@alcove/core/connection/fileSyncConnection";
import { redactAndDisplayPartyIdentity } from "@alcove/core/records/partyIdentityDisplay";
import { writeFileOwnerOnly } from "@alcove/party-files/fileUtils";
import type { getLogger } from "@alcove/untrusted-text/logger";
import { operatorSuppliedText } from "@alcove/untrusted-text/operatorSuppliedText";
import {
  redactAndRenderOperatorSuppliedText,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { keyFilePathOf, type KeyStore } from "./keyStore";
import type { ProtocolConnectionConfig } from "./protocol";
import { runArtifactFolder } from "./resultFile";

// The note a run saves just before it sends its payload, so that a process
// killed after that leaves something saying that data may have gone out.
// Contract: docs/spec/EXCHANGE_RECORD.md, A run that is killed.

const STARTED_LABEL = "About to send at: ";
const STARTED_LINE = new RegExp(
  `^${STARTED_LABEL}(\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?Z)\\r?$`,
  "m",
);

/** The note of the runs that keep their key in the file at `keyFilePath`. */
export function unfinishedRunNoteBesideKeyFile(keyFilePath: string): string {
  return `${keyFilePath}.unfinished-run.txt`;
}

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

/**
 * Where a run saves its note: beside the key file where it has one, else in
 * the folder its exchange record goes to, under a name derived from the
 * exchange, so that a later run of the same exchange finds it and a run of
 * another exchange in that folder does not.
 */
export function unfinishedRunNotePath(run: {
  keyStore: KeyStore | undefined;
  output: string | undefined;
  connection: ProtocolConnectionConfig;
  identity: string | undefined;
}): string {
  const { keyStore, output, connection, identity } = run;
  const keyFilePath = keyFilePathOf(keyStore);
  if (keyFilePath !== undefined)
    return unfinishedRunNoteBesideKeyFile(keyFilePath);
  const exchange =
    keyStore !== undefined
      ? [keyStore.kind, keyStore.location]
      : [connection.channel, ...exchangeLocation(connection), identity];
  const name = createHash("sha256")
    .update(JSON.stringify(exchange))
    .digest("hex")
    .slice(0, 12);
  return pathInFolder(
    runArtifactFolder(output),
    `alcove-unfinished-run-${name}.txt`,
  );
}

/** The text of the note of a run that is about to send at `startedAt`. */
export function unfinishedRunNoteText(
  startedAt: string,
  partnerIdentity: string | undefined,
): string {
  return `A run of Alcove may have sent your data to your partner, and its exchange record was not saved.

${STARTED_LABEL}${startedAt}
Partner, by the name they gave: ${redactAndDisplayPartyIdentity(partnerIdentity)}

A run saves this file just before it starts sending, and removes it once its
exchange record is saved. If no run is going, the run that saved this file
stopped before then, or finished and could not save its record. Some, all, or
none of your data may have reached your partner.

What to do:
- If that run is still going, leave this file in place.
- If not, and you keep an account of what you disclose, add that run to it.
  Your partner can tell you whether they received anything.
- You can run the exchange again, unless that run ended with exit code 73:
  that exchange finished, and your partner has your data. You can delete this
  file once you have read it.
`;
}

/** A note a run left. */
export interface UnfinishedRunNote {
  path: string;
  /** When that run was about to send, where the note still says. */
  startedAt?: string;
}

// False too where the folder cannot be searched, so that nothing says a note
// is there.
function isFileThere(notePath: string): boolean {
  try {
    return !fs.statSync(notePath).isDirectory();
  } catch {
    return false;
  }
}

/** The note at `notePath`, or `undefined` where there is none. */
export function readUnfinishedRunNote(
  notePath: string,
): UnfinishedRunNote | undefined {
  let text: string;
  try {
    text = fs.readFileSync(notePath, "utf8");
  } catch {
    return isFileThere(notePath) ? { path: notePath } : undefined;
  }
  const startedAt = STARTED_LINE.exec(text)?.[1];
  return { path: notePath, ...(startedAt !== undefined && { startedAt }) };
}

/**
 * What the next run (`run`) or `alcove check` (`check`) says of a note an
 * earlier run left.
 */
export function unfinishedRunNotice(
  note: UnfinishedRunNote,
  reader: "run" | "check",
): string {
  const at = note.startedAt === undefined ? "" : ` at ${note.startedAt}`;
  const location = redactAndRenderOperatorSuppliedText(
    operatorSuppliedText(note.path),
  );
  return (
    `An earlier run may have sent your data to your partner${at}, and no ` +
    "exchange record of it was saved. If that run is still going, it saves " +
    "its record when it ends. If not, and you keep an account of what you " +
    `disclose, add that run to it. Its note is at ${location}, ` +
    (reader === "run"
      ? "and this run's own note replaces it when this run starts sending."
      : "and the next run reports it and then replaces it.")
  );
}

/** One run's own note: saved before its payload, removed after its record. */
export interface OwnUnfinishedRunNote {
  /** Save the note. A failure warns, and the run goes on. */
  save(partnerIdentity: string | undefined): void;
  /** Remove the note if it still holds what this run saved. A failure warns. */
  remove(): void;
}

/** The note a run saves at `notePath`. */
export function ownUnfinishedRunNote(
  notePath: string,
  log: ReturnType<typeof getLogger>,
): OwnUnfinishedRunNote {
  const location = redactAndRenderOperatorSuppliedText(
    operatorSuppliedText(notePath),
  );
  let savedText: string | undefined;
  return {
    save(partnerIdentity) {
      try {
        const text = unfinishedRunNoteText(
          new Date().toISOString(),
          partnerIdentity,
        );
        // Set first: the write can fail with the file already in place.
        savedText = text;
        writeFileOwnerOnly(notePath, text);
      } catch (err) {
        // A note that cannot be read back may be an earlier run's.
        try {
          if (fs.readFileSync(notePath, "utf8") !== savedText)
            savedText = undefined;
        } catch {
          savedText = undefined;
        }
        log.warn(
          `the note that this run is about to send data could not be saved ` +
            `to ${location} (${sanitizeErrorForDisplay(err)}). The run goes ` +
            "on. If it is killed before it ends, there may be no file saying " +
            "that data may have gone out.",
        );
      }
    },
    remove() {
      if (savedText === undefined) return;
      try {
        // Another run of this exchange saves its own note under this name.
        if (fs.readFileSync(notePath, "utf8") === savedText)
          fs.rmSync(notePath, { force: true });
        savedText = undefined;
      } catch (err) {
        // Nothing, or a folder, at this path leaves no note to delete.
        if (!isFileThere(notePath)) return;
        log.warn(
          `this run's note at ${location} could not be removed ` +
            `(${sanitizeErrorForDisplay(err)}). Delete it: this run ended, ` +
            "and the next run would report that its record was not saved.",
        );
      }
    },
  };
}
