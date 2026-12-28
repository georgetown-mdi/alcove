import { expect } from "vitest";

import { SSH2SFTPClientAdapter } from "../../src/connection/ssh2SftpAdapter";
import { inProcessOnly } from "../sftpBackendGate";
import { startInProcessSftpServer } from "../sftpServer";
import { serverAuth } from "../sftpServer/testContext";

// A host key this side's verifier refuses ends the run at that dial, wherever
// in the run it comes, and no sign-in is sent. Only the in-process backend
// counts the sign-in requests it receives. That a server cannot bring this
// ending about with ssh2's words for it is in sftpFailureCauses.test.ts.

const TEST_TIMEOUT_MS = 60_000;

const HOST_KEY_REFUSED = "Host denied (verification failed)";

inProcessOnly.each([
  ["a first connection", { connected: false, ephemeralSessions: false }],
  [
    "a reconnection after a lost session",
    { connected: true, ephemeralSessions: false },
  ],
  [
    "the start of a connection_per_poll cycle",
    { connected: true, ephemeralSessions: true },
  ],
])(
  "a refused host key at %s is dialed once and offered no sign-in",
  async (_, { connected, ephemeralSessions }) => {
    const srv = await startInProcessSftpServer();
    const adapter = new SSH2SFTPClientAdapter({ ephemeralSessions });
    let accepting = connected;
    let dials = 0;
    const { host, port, usera, remoteRoot } = srv.handle;
    const connect = (): Promise<void> =>
      adapter.connect({
        host,
        port,
        ...serverAuth(usera),
        maxReconnectAttempts: 3,
        hostVerifier: (_key: Buffer, verify: (permitted: boolean) => void) => {
          dials += 1;
          setTimeout(() => verify(accepting), 1);
        },
      });
    try {
      if (connected) {
        await connect();
        if (ephemeralSessions) await adapter.releaseForIdle();
        else srv.sessionControls.dropActiveAfterOps(1);
      }
      accepting = false;
      const dialsBefore = dials;
      const signInsBefore = srv.authenticationEvents();
      await expect(
        !connected
          ? connect()
          : ephemeralSessions
            ? adapter.ensureConnected()
            : (async () => {
                for (;;) await adapter.list(remoteRoot);
              })(),
      ).rejects.toThrow(`getConnection: ${HOST_KEY_REFUSED}`);
      expect(dials - dialsBefore).toBe(1);
      expect(srv.authenticationEvents()).toBe(signInsBefore);
    } finally {
      await adapter.end().catch(() => {});
      await srv.stop();
    }
  },
  TEST_TIMEOUT_MS,
);
