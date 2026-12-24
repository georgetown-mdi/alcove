import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { FileSyncConnection } from "@alcove/core/connection/fileSyncConnection";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";

import { openSftpRunConnection } from "@psi/transport/sftpRunConnection";

import type { FileTransportClient } from "@alcove/core/connection/fileSyncConnection";

// How long a browser SFTP run waits on a partner in a PSI step: the wait the
// exchange sets, unless the exchange document holds a timeout of its own.

const HOUR_MS = 60 * 60 * 1000;
const STEP_WAIT_MS = 8 * HOUR_MS;

beforeEach(() => {
  vi.spyOn(FileSyncConnection.prototype, "open").mockResolvedValue(undefined);
  vi.spyOn(FileSyncConnection.prototype, "synchronize").mockImplementation(
    function (this: FileSyncConnection) {
      this.handshakeRole = "initiator";
      return Promise.resolve();
    },
  );
  vi.spyOn(FileSyncConnection.prototype, "start").mockImplementation(() => {});
  vi.spyOn(FileSyncConnection.prototype, "close").mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test.each([
  ["no timeout of its own", undefined, STEP_WAIT_MS],
  ["a timeout of 90 seconds", 90_000, 90_000],
])(
  "an exchange with %s ends a silent partner's step after the right wait, stating it",
  async (_, inactivityTimeoutMs, waitedMs) => {
    vi.useFakeTimers();
    const { connection } = await openSftpRunConnection({
      connection: {
        channel: "sftp",
        server: { host: "sftp.example.org", username: "ana" },
        options: { inactivityTimeoutMs },
      },
      relayUrl: "wss://relay.example.org/sftp",
      password: "typed at the run",
      signal: new AbortController().signal,
      transport: () =>
        ({ end: () => Promise.resolve() }) as FileTransportClient,
    });
    connection.setPartnerStepWait?.(STEP_WAIT_MS);
    let failure: unknown;
    connection.receive().catch((error: unknown) => {
      failure = error;
    });
    await vi.advanceTimersByTimeAsync(waitedMs - 1);
    expect(failure).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(failureCauseOf(failure)).toEqual({
      kind: "partner-stopped-responding",
      silentMs: waitedMs,
    });
  },
);
