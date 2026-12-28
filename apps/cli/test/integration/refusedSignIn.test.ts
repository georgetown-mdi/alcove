import fsp from "node:fs/promises";
import path from "node:path";

import { FileSyncConnection } from "@alcove/core/connection/fileSyncConnection";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { withCapturedLogs } from "@alcove/untrusted-text/testing/capturedLogs";
import { expect } from "vitest";

import { SSH2SFTPClientAdapter } from "../../src/connection/ssh2SftpAdapter";
import { inProcessOnly } from "../sftpBackendGate";
import { startInProcessSftpServer } from "../sftpServer";
import { waitFor } from "../support";
import { serverAuth } from "../sftpServer/testContext";

// How often a run offers a password the server refuses, by the server's own
// count: once, whatever the reconnect setting and wherever in the run the
// refusal comes, teardown included. Only the in-process backend counts the
// passwords and can start refusing one it had taken. The whole command against
// either backend is in sftpFailureCauses.test.ts.

const TEST_TIMEOUT_MS = 60_000;

const POLL_INTERVAL_MS = 20;

const failureOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => undefined,
    (error: unknown) => error,
  );

const REFUSED = {
  kind: "sftp-sign-in-refused",
  username: "usera",
  credential: "password",
};

inProcessOnly(
  "a run's first connection offers a refused password once",
  async () => {
    const srv = await startInProcessSftpServer();
    const adapter = new SSH2SFTPClientAdapter();
    try {
      const { host, port } = srv.handle;
      const options = {
        host,
        port,
        username: "usera",
        password: "wrong-password-value",
        maxReconnectAttempts: 3,
      };
      const failure = await failureOf(adapter.connect(options));
      expect(failureCauseOf(failure)).toEqual(REFUSED);
      expect(adapter.connectRetryCount).toBe(0);
      expect(await failureOf(adapter.connect(options))).toBe(failure);
      expect(srv.passwordsOffered()).toBe(1);
    } finally {
      await adapter.end().catch(() => {});
      await srv.stop();
    }
  },
  TEST_TIMEOUT_MS,
);

inProcessOnly(
  "a reconnection after a lost session offers a refused password once",
  async () => {
    const srv = await startInProcessSftpServer();
    const adapter = new SSH2SFTPClientAdapter();
    try {
      const { host, port, usera, remoteRoot } = srv.handle;
      await adapter.connect({
        host,
        port,
        ...serverAuth(usera),
        maxReconnectAttempts: 3,
      });
      expect(srv.passwordsOffered()).toBe(1);
      srv.refuseSignIns();
      srv.sessionControls.dropActiveAfterOps(1);
      const failure = await failureOf(
        (async () => {
          for (;;) await adapter.list(remoteRoot);
        })(),
      );
      expect(failureCauseOf(failure)).toEqual(REFUSED);
      expect(srv.passwordsOffered()).toBe(2);

      expect(await failureOf(adapter.list(remoteRoot))).toBeInstanceOf(Error);
      adapter.beginTeardown();
      expect(await failureOf(adapter.list(remoteRoot))).toBeInstanceOf(Error);
      expect(srv.passwordsOffered()).toBe(2);
    } finally {
      await adapter.end().catch(() => {});
      await srv.stop();
    }
  },
  TEST_TIMEOUT_MS,
);

inProcessOnly(
  "a connection_per_poll run ends at the first poll whose sign-in is refused",
  async () => {
    const srv = await startInProcessSftpServer();
    const dir = await fsp.mkdtemp(
      path.join(srv.handle.backingDir, "refused-sign-in-"),
    );
    const { host, port, usera, userb } = srv.handle;
    const connectionFor = (party: typeof usera) => ({
      channel: "sftp" as const,
      server: {
        host,
        port,
        ...serverAuth(party),
        path: `${srv.handle.remoteRoot}/${path.basename(dir)}`,
      },
    });
    const partner = new FileSyncConnection(new SSH2SFTPClientAdapter(), {
      verbose: -1,
      pollingFrequency: POLL_INTERVAL_MS,
    });
    const run = new FileSyncConnection(
      new SSH2SFTPClientAdapter({ ephemeralSessions: true }),
      { verbose: -1, pollingFrequency: POLL_INTERVAL_MS },
    );
    const failures: unknown[] = [];
    partner.on("error", () => {});
    run.on("error", (error: unknown) => failures.push(error));
    try {
      await partner.open(connectionFor(userb));
      await run.open(connectionFor(usera));
      await Promise.all([partner.synchronize(), run.synchronize()]);
      srv.sessionControls.resetHandshakeCount();
      run.start();
      await waitFor(() => srv.sessionControls.handshakeCount() >= 2, {
        timeoutMs: 20_000,
      });
      srv.refuseSignIns();
      const offeredBefore = srv.passwordsOffered();
      await waitFor(() => failures.length > 0, { timeoutMs: 20_000 });
      const offered = srv.passwordsOffered();
      expect(offered - offeredBefore).toBe(1);

      await new Promise((waited) => setTimeout(waited, 10 * POLL_INTERVAL_MS));
      await withCapturedLogs(
        () => run.close(),
        () => true,
      );
      expect(srv.passwordsOffered()).toBe(offered);
      expect(failures).toHaveLength(1);
      expect(failureCauseOf(failures[0])).toEqual(REFUSED);
    } finally {
      await run.close().catch(() => {});
      await partner.close().catch(() => {});
      await srv.stop();
    }
  },
  TEST_TIMEOUT_MS,
);
