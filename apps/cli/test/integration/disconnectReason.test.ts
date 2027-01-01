import fsp from "node:fs/promises";
import path from "node:path";

import { afterEach, expect, vi } from "vitest";
import { TransportWriteIndeterminateError } from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { withCapturedLogs } from "@alcove/untrusted-text/testing/capturedLogs";

import { renderFailureForOperator } from "../../src/util/exit";
import { startInProcessSftpServer } from "../sftpServer";
import type { InProcessSftpServer } from "../sftpServer/types";
import { inProcessOnly } from "../sftpBackendGate";
import { connectParty, type ConnectedParty } from "../sftpServer/connectParty";
import { waitFor } from "../support";

// ssh2 puts the reason number of a server's SSH_MSG_DISCONNECT in the `code` of
// the error it raises, the field an SFTP status arrives in. Reason 2, a protocol
// error, is SSH_FX_NO_SUCH_FILE there, and reason 4 is SSH_FX_FAILURE. A session
// ended with either is a lost session and no answer about a file. Only the
// in-process server can be told to give a reason.

vi.setConfig({ testTimeout: 60_000 });

const PROTOCOL_ERROR = 2;
const RESERVED = 4;

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface Party extends ConnectedParty {
  srv: InProcessSftpServer;
  file: string;
  remoteFile: string;
}

/** A party that has read a message of the partner's. */
async function partyWithMessage(maxReconnectAttempts?: number): Promise<Party> {
  const srv = await startInProcessSftpServer();
  cleanups.push(() => srv.stop());
  const party = await connectParty(srv.handle, {
    dirPrefix: "disconnect-reason-",
    quietOpen: true,
    maxReconnectAttempts,
  });
  cleanups.push(party.stop);
  const file = path.join(party.localDir, "partner-204.json");
  const remoteFile = `${party.remote}/partner-204.json`;
  await fsp.writeFile(file, Buffer.alloc(200, 7));
  await party.adapter.get(remoteFile, { maxBytes: 1024 });
  return { ...party, srv, file, remoteFile };
}

/** Hold the next request of `op` unserved, then end its session for `reason`. */
async function disconnectAt(
  { srv }: Party,
  op: "OPEN" | "REMOVE" | "RENAME",
  reason: number,
): Promise<void> {
  srv.inject.withholdOn = op;
  srv.sessionControls.requests.reset();
  await waitFor(
    () => (srv.sessionControls.requests.read().receivedByOp[op] ?? 0) > 0,
    { intervalMs: 1, what: `the ${op} request` },
  );
  srv.inject.withholdOn = null;
  srv.disconnectOpenConnections(reason);
}

const failureOf = (run: Promise<unknown>): Promise<unknown> =>
  run.then(
    () => undefined,
    (error: unknown) => error,
  );

const quietly = <T>(run: () => Promise<T>): Promise<T> =>
  withCapturedLogs(run, () => true).then(([result]) => result);

const isThere = (file: string): Promise<boolean> =>
  fsp.access(file).then(
    () => true,
    () => false,
  );

inProcessOnly(
  "a first delete cut off by a disconnect with reason 2 is repeated",
  async () => {
    const party = await partyWithMessage();
    await quietly(async () => {
      const deleting = party.adapter.delete(party.remoteFile);
      await disconnectAt(party, "REMOVE", PROTOCOL_ERROR);
      await deleting;
    });
    expect(party.adapter.midExchangeReconnectCount).toBe(1);
    expect(await isThere(party.file)).toBe(false);
  },
);

inProcessOnly.for([
  { cut: "the check before a repeated delete", ops: ["REMOVE", "OPEN"] },
  { cut: "a repeated delete", ops: ["REMOVE", "REMOVE"] },
] as const)(
  "$cut, cut off by a disconnect with reason 2, does not count as a file gone",
  async ({ ops }) => {
    const party = await partyWithMessage();
    const failure = await quietly(async () => {
      const deleting = failureOf(party.adapter.delete(party.remoteFile));
      for (const op of ops) await disconnectAt(party, op, PROTOCOL_ERROR);
      return deleting;
    });
    expect(failure).toBeInstanceOf(Error);
    expect(failureCauseOf(failure)).toEqual({ kind: "sftp-sessions-cut-off" });
    // The server's reason is the cause's, which the operator is shown beneath.
    expect(renderFailureForOperator(failure)).toMatch(
      /\ncaused by: .*PROTOCOL_ERROR/,
    );
    expect(failure).not.toHaveProperty("code");
    expect((failure as Error).cause).not.toHaveProperty("code");
    expect(await isThere(party.file)).toBe(true);

    await quietly(() => party.adapter.delete(party.remoteFile));
    expect(await isThere(party.file)).toBe(false);
  },
);

inProcessOnly(
  "a rename and its repeat, each cut off by a disconnect with reason 2, are undetermined",
  async () => {
    const party = await partyWithMessage();
    const failure = await quietly(async () => {
      const renaming = failureOf(
        party.adapter.rename(party.remoteFile, `${party.remote}/renamed.json`),
      );
      for (const op of ["RENAME", "RENAME"] as const)
        await disconnectAt(party, op, PROTOCOL_ERROR);
      return renaming;
    });
    expect(failure).toBeInstanceOf(TransportWriteIndeterminateError);
    const rendered = renderFailureForOperator(failure);
    expect(rendered).toMatch(/\ncaused by: .*keeps ending the connection/);
    expect(rendered).toMatch(/\ncaused by: .*PROTOCOL_ERROR/);
  },
);

inProcessOnly(
  "a reconnect ended by a disconnect with reason 2 does not count as a file gone",
  async () => {
    const party = await partyWithMessage(1);
    const { sessionControls } = party.srv;
    const failure = await quietly(async () => {
      sessionControls.withholdSubsystemOpen = true;
      const deleting = failureOf(party.adapter.delete(party.remoteFile));
      await disconnectAt(party, "REMOVE", PROTOCOL_ERROR);
      for (const dial of [1, 2]) {
        await waitFor(
          () => sessionControls.withheldSubsystemOpenCount() === dial,
          { what: `dial ${dial}` },
        );
        party.srv.disconnectOpenConnections(PROTOCOL_ERROR);
      }
      return deleting;
    });
    sessionControls.withholdSubsystemOpen = false;
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain("PROTOCOL_ERROR");
    expect(failure).not.toHaveProperty("code");
    expect(await isThere(party.file)).toBe(true);
  },
);

inProcessOnly(
  "a rename cut off by a disconnect with reason 4 is not retried on the lost session",
  async () => {
    const party = await partyWithMessage();
    await quietly(async () => {
      const renaming = party.adapter.rename(
        party.remoteFile,
        `${party.remote}/renamed.json`,
      );
      await disconnectAt(party, "RENAME", RESERVED);
      await renaming;
    });
    expect(party.adapter.transportRetryCount).toBe(0);
    expect(party.adapter.midExchangeReconnectCount).toBe(1);
    expect(await isThere(path.join(party.localDir, "renamed.json"))).toBe(true);
  },
);
