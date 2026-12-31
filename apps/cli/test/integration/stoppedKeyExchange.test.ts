import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";

import { KEY_EXCHANGE_ABORT } from "@alcove/connection/keyExchangeAbort";
import { fromEventConnection } from "@alcove/connection/messageConnection";
import { FileSyncConnection } from "@alcove/file-sync/fileSyncConnection";
import {
  NEW_INVITATION_REMEDY,
  authenticateConnection,
} from "@alcove/session/auth";
import { withCapturedLogs } from "@alcove/untrusted-text/testing/capturedLogs";

import { LocalFSClient } from "../../src/connection/localFSClient";
import { buildErrorEvent } from "../../src/eventStream";
import { saveKeyFile } from "../../src/keyFile";
import { fileKeyStore } from "../../src/keyStore";
import {
  runProtocol,
  type ProtocolConnectionConfig,
  type RunProtocolOptions,
} from "../../src/protocol";
import {
  ensureNamespace,
  remotePath,
  serverAuth,
  sftpServer,
} from "../sftpServer/testContext";
import { preparedFor } from "../support";

// What a run says when its partner's side ends the key exchange, or leaves an
// unencrypted message after it, as a partner that starts again does
// (docs/spec/FILE_SYNC_RUN.md, Clearing an interrupted run): over SFTP to run
// again, and on a failed check, or as the inviting side, to ask for a new
// invitation.

const srv = sftpServer();
const SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const OTHER_SECRET = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA";
const OPTIONS = {
  pollIntervalMs: 20,
  peerTimeoutMs: 20_000,
  inactivityTimeoutMs: 20_000,
};

const HAPPENED =
  "A message in the exchange folder ended this run before the two sides had " +
  "verified each other, as can happen when your partner starts their run again.";
const NOT_ACCEPTED =
  "This run read a message in the exchange folder that it could not accept, " +
  "as can happen when your partner starts their run again.";
/** The time, level and logger name a captured line starts with. */
const LOG_PREFIX = /^(?:\[[^\]]*\] )+/;
const FAILS_THE_SAME_WAY = "A retry with this key file fails the same way.";

let work: string;
let caseNumber = 0;

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-stopped-kex-"));
});
afterEach(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

async function folderFor(
  channel: "sftp" | "filedrop",
): Promise<{ local: string; connection: ProtocolConnectionConfig }> {
  if (channel === "filedrop") {
    const local = fs.mkdtempSync(path.join(work, "drop-"));
    return {
      local,
      connection: { channel, path: local, options: OPTIONS },
    };
  }
  const namespace = `stopped-kex-${process.pid}-${caseNumber++}`;
  return {
    local: await ensureNamespace(srv, namespace),
    connection: {
      channel,
      server: {
        host: srv.host,
        port: srv.port,
        path: remotePath(srv, namespace),
        ...serverAuth(srv.usera),
      },
      options: OPTIONS,
    },
  };
}

/** The error lines a run prints whose partner, once met, does `then`, and
 * whether its `error` event says that the partner may have started again. */
async function errorsOfRunWhosePartner(
  then: (partner: FileSyncConnection) => Promise<unknown>,
  channel: "sftp" | "filedrop",
  onlineSetup?: { accepting: boolean },
): Promise<{ lines: string[]; mayHaveRestarted: true | undefined }> {
  const { local, connection } = await folderFor(channel);
  const partner = new FileSyncConnection(new LocalFSClient(), {
    verbose: -1,
    pollingFrequency: 20,
  });
  const partnerRun = (async () => {
    await partner.open({ channel: "filedrop", path: local });
    await partner.synchronize();
    partner.start();
    await then(partner).catch(() => {});
  })();
  const keyFile = path.join(work, "own.key");
  if (onlineSetup === undefined) saveKeyFile(keyFile, { sharedSecret: SECRET });
  const online: Pick<RunProtocolOptions, "onlineSetup"> =
    onlineSetup === undefined
      ? {}
      : {
          onlineSetup: {
            ...onlineSetup,
            kept: false,
            configPath: path.join(work, "alcove.yaml"),
            writeConfig: () => {},
          },
        };
  try {
    const [[result], logs] = await withCapturedLogs(
      () =>
        Promise.allSettled([
          runProtocol({
            connection,
            auth: {
              sharedSecret: SECRET,
              keyStore: fileKeyStore(keyFile),
              ...(onlineSetup !== undefined && {
                saveKeyFileExclusively: true,
              }),
            },
            prepared: preparedFor("Party A", [{ first_name: "Bob" }]),
            output: path.join(work, "out"),
            verbosity: -1,
            loggerName: "stopped-kex",
            ...online,
          }),
          partnerRun,
        ]),
      (level) => level === "WARN" || level === "ERROR",
    );
    if (result.status !== "rejected") throw new Error("the run completed");
    const event = buildErrorEvent(result.reason, "run");
    expect(event.category).toBe("security");
    return {
      lines: logs.map((line) => line.message.replace(LOG_PREFIX, "")),
      mayHaveRestarted: event.partnerMayHaveRestarted,
    };
  } finally {
    await partner.close().catch(() => {});
  }
}

const startsAgain = (partner: FileSyncConnection): Promise<void> =>
  partner.send(KEY_EXCHANGE_ABORT);

/** Completes the key exchange, then starts again. */
const startsAgainOnceVerified = async (
  partner: FileSyncConnection,
): Promise<void> => {
  await authenticateConnection(
    fromEventConnection(partner, { inactivityTimeoutMs: 20_000 }),
    { sharedSecret: SECRET },
    partner.handshakeRole!,
    true,
    { history: [] },
  );
  await startsAgain(partner);
};

const holdsAnotherSecret = (partner: FileSyncConnection): Promise<unknown> =>
  authenticateConnection(
    fromEventConnection(partner, { inactivityTimeoutMs: 20_000 }),
    { sharedSecret: OTHER_SECRET },
    partner.handshakeRole!,
    true,
    { history: [] },
  );

test.each([
  [
    "from a key file, says to run again with it",
    undefined,
    `${HAPPENED} Run the same command again, with the same key file. If that ` +
      `run ends the same way, start over. ${NEW_INVITATION_REMEDY}`,
  ],
  [
    "of an online accept, says to run again with the same invitation",
    { accepting: true },
    `${HAPPENED} Run the same command again, with the same invitation. If ` +
      `that run ends the same way, start over. ${NEW_INVITATION_REMEDY}`,
  ],
])(
  "an SFTP run %s where its partner starts again",
  async (_name, onlineSetup, line) => {
    expect(
      await errorsOfRunWhosePartner(startsAgain, "sftp", onlineSetup),
    ).toEqual({ lines: [line], mayHaveRestarted: true });
  },
);

test.each([
  [
    "from a key file, says to run again with it",
    undefined,
    `${NOT_ACCEPTED} Run the same command again, with the same key file. If ` +
      `that run ends the same way, start over. ${NEW_INVITATION_REMEDY}`,
  ],
  [
    "of an online accept, says to run again with the same invitation",
    { accepting: true },
    `${NOT_ACCEPTED} Run the same command again, with the same invitation. If ` +
      `that run ends the same way, start over. ${NEW_INVITATION_REMEDY}`,
  ],
])(
  "an SFTP run %s where its partner starts again after the key exchange",
  async (_name, onlineSetup, line) => {
    expect(
      await errorsOfRunWhosePartner(
        startsAgainOnceVerified,
        "sftp",
        onlineSetup,
      ),
    ).toEqual({ lines: [line], mayHaveRestarted: true });
  },
);

test.each([
  ["an online invite over SFTP", "sftp", { accepting: false }],
  ["a shared-folder run", "filedrop", undefined],
] as const)(
  "%s whose partner starts again after the key exchange does not say to run again",
  async (_name, channel, onlineSetup) => {
    const { lines, mayHaveRestarted } = await errorsOfRunWhosePartner(
      startsAgainOnceVerified,
      channel,
      onlineSetup,
    );
    expect(lines.join()).not.toContain(NOT_ACCEPTED);
    expect(lines.join()).not.toContain("Run the same command again");
    expect(mayHaveRestarted).toBeUndefined();
  },
);

test("an online invite over SFTP that the same message ends does not say to run again", async () => {
  const { lines, mayHaveRestarted } = await errorsOfRunWhosePartner(
    startsAgain,
    "sftp",
    { accepting: false },
  );
  const [line, ...others] = lines;
  expect(others).toEqual([]);
  expect(mayHaveRestarted).toBeUndefined();
  expect(line).toContain(FAILS_THE_SAME_WAY);
  expect(line).not.toContain(HAPPENED);
});

test("an SFTP run whose partner holds another secret does not say to run again", async () => {
  const { lines, mayHaveRestarted } = await errorsOfRunWhosePartner(
    holdsAnotherSecret,
    "sftp",
  );
  const [line, ...others] = lines;
  expect(others).toEqual([]);
  expect(mayHaveRestarted).toBeUndefined();
  expect(line).toContain(FAILS_THE_SAME_WAY);
  expect(line).not.toContain("Run the same command again");
});

test("a shared-folder run the same message ends does not say to run again", async () => {
  const { lines, mayHaveRestarted } = await errorsOfRunWhosePartner(
    startsAgain,
    "filedrop",
  );
  const [line, ...others] = lines;
  expect(others).toEqual([]);
  expect(mayHaveRestarted).toBeUndefined();
  expect(line).toContain(FAILS_THE_SAME_WAY);
});
