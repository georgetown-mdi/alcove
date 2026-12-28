// What a run says when the server it had connected to cannot be reached again:
// core's account of the loss, and never the sentence for a first connection.

import { describe, expect, test, vi } from "vitest";
import { ConnectionError } from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";

import { SSH2SFTPClientAdapter } from "../../../src/connection/ssh2SftpAdapter";
import { failureRemedy } from "../../../src/failureRemedy";
import {
  captureAdapterLog,
  ephemeralClient,
  installClient,
  wrapperMethods,
} from "./ssh2SftpAdapterFixtures";

const SERVER = {
  host: "sftp.example.org",
  username: "ana",
  password: "password-value",
  readyTimeout: 30_000,
};

// The rejections as the installed ssh2 raises them.
const DIAL_FAILURES: Array<[string, () => Error]> = [
  [
    "refused connection",
    () =>
      Object.assign(new Error("connect ECONNREFUSED"), {
        code: "ECONNREFUSED",
      }),
  ],
  [
    "connect timeout",
    () => new Error("getConnection: Timed out while waiting for handshake"),
  ],
  [
    "refused sign-in",
    () =>
      new Error("getConnection: All configured authentication methods failed"),
  ],
];

const LOST =
  "The server could not be reached for 1 second: every attempt to " +
  "reconnect in that time failed. Check that the server is running and can " +
  "be reached, and that the account can still sign in.";

/** An adapter whose dials take `rejection` from `connect` on, once `connected`
 * says whether the first of them succeeded. */
async function adapterMeeting(
  rejection: Error,
  { connected, ephemeral }: { connected: boolean; ephemeral: boolean },
): Promise<SSH2SFTPClientAdapter> {
  const { client, connect, state } = ephemeralClient(wrapperMethods());
  const adapter = new SSH2SFTPClientAdapter({ ephemeralSessions: ephemeral });
  captureAdapterLog(adapter);
  installClient(adapter, client);
  if (connected) {
    await adapter.connect({ ...SERVER, maxReconnectAttempts: 1 });
    state.live = false;
  }
  connect.mockRejectedValue(rejection);
  return adapter;
}

describe.each(DIAL_FAILURES)("a %s", (_, rejection) => {
  test("on the first connection is named by its own cause", async () => {
    const raw = rejection();
    const adapter = await adapterMeeting(raw, {
      connected: false,
      ephemeral: false,
    });
    const failure = await adapter
      .connect({ ...SERVER, maxReconnectAttempts: 0 })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(failureCauseOf(failure)?.kind).toMatch(
      /^sftp-(server-unreachable|sign-in-refused)$/,
    );
    expect(failure).toMatchObject({ cause: raw });
  });

  test("on a reconnect between operations ends the run with core's account", async () => {
    vi.useFakeTimers();
    try {
      const raw = rejection();
      const adapter = await adapterMeeting(raw, {
        connected: true,
        ephemeral: false,
      });
      const listing = adapter.list("/exchange").then(
        () => undefined,
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(1_000);
      const failure = await listing;
      expect(failure).toBeInstanceOf(ConnectionError);
      expect(failure).toMatchObject({
        message: LOST,
        kind: "transport",
        cause: raw,
      });
      expect((failure as { code?: unknown }).code).toBe(
        (raw as { code?: unknown }).code,
      );
      expect(failureCauseOf(failure)).toBeUndefined();
      expect(failureRemedy(failure)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  test("at a poll cycle's start is handed to core with no cause of its own", async () => {
    vi.useFakeTimers();
    try {
      const raw = rejection();
      const adapter = await adapterMeeting(raw, {
        connected: true,
        ephemeral: true,
      });
      const cycle = adapter.ensureConnected();
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(cycle).resolves.toBe(false);
      expect(adapter.lastReconnectFailure()).toBe(raw);
      expect(failureCauseOf(raw)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

test("a reconnect that fails once teardown has begun is not reported as a lost server", async () => {
  const raw = new Error(
    "getConnection: All configured authentication methods failed",
  );
  const adapter = await adapterMeeting(raw, {
    connected: true,
    ephemeral: false,
  });
  adapter.beginTeardown();
  await expect(adapter.list("/exchange")).rejects.not.toThrow(
    "every attempt to reconnect",
  );
});
