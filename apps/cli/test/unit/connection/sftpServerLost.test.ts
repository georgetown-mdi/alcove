// What a run says when the server it had connected to cannot be reached again:
// `@alcove/file-sync`'s account of the loss, and never the sentence for a first
// connection. A sign-in the server refused or did not finish is named by its
// own cause on every dial, and ends them.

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

/** A dial the installed ssh2 rejects: ssh2-sftp-client's rejection, and the
 * events ssh2 raised before it. */
interface FailedDial {
  rejection: Error;
  handshake?: true;
  /** Runs before the rejection, once the events have been raised. */
  before?: () => void;
  level?: string;
  /** The reason number ssh2 raises a server's disconnect with. */
  disconnectReason?: number;
}

const signInRefused = (): FailedDial => ({
  rejection: new Error(
    "getConnection: All configured authentication methods failed",
  ),
  handshake: true,
  level: "client-authentication",
});

/** A server's disconnect in ssh2's own words for a refused sign-in, which ssh2
 * raises with the reason number as its `code`. */
const disconnected = (): FailedDial => ({
  rejection: signInRefused().rejection,
  handshake: true,
  disconnectReason: 2,
});

const signInTimedOut = (): FailedDial => ({
  rejection: new Error("getConnection: Timed out while waiting for handshake"),
  handshake: true,
  level: "client-timeout",
});

const DIAL_FAILURES: Array<[string, () => FailedDial]> = [
  [
    "refused connection",
    () => ({
      rejection: Object.assign(new Error("connect ECONNREFUSED"), {
        code: "ECONNREFUSED",
      }),
      level: "client-socket",
    }),
  ],
  [
    "connect timeout",
    () => ({
      rejection: new Error(
        "getConnection: Timed out while waiting for handshake",
      ),
      level: "client-timeout",
    }),
  ],
];

const LOST =
  "The server could not be reached for 1 second: every attempt to " +
  "reconnect in that time failed. Check that the server is running and can " +
  "be reached, and that the account can still sign in.";

/** An adapter whose dials fail as `dial`, once `connected` says whether the
 * first of them succeeded. */
async function adapterMeeting(
  dial: FailedDial,
  { connected, ephemeral }: { connected: boolean; ephemeral: boolean },
) {
  const { client, connect, state, rawClient } =
    ephemeralClient(wrapperMethods());
  rawClient.on("error", () => {});
  const adapter = new SSH2SFTPClientAdapter({ ephemeralSessions: ephemeral });
  captureAdapterLog(adapter);
  installClient(adapter, client);
  if (connected) {
    await adapter.connect({ ...SERVER, maxReconnectAttempts: 1 });
    state.live = false;
  }
  connect.mockImplementation(async () => {
    if (dial.handshake) rawClient.emit("handshake");
    rawClient.emit(
      "error",
      Object.assign(new Error(dial.rejection.message), {
        ...(dial.level !== undefined && { level: dial.level }),
        ...(dial.disconnectReason !== undefined && {
          code: dial.disconnectReason,
        }),
      }),
    );
    dial.before?.();
    throw dial.rejection;
  });
  return { adapter, connect };
}

describe.each(DIAL_FAILURES)("a %s", (_, failedDial) => {
  test("on the first connection is named by its own cause", async () => {
    const dial = failedDial();
    const raw = dial.rejection;
    const { adapter } = await adapterMeeting(dial, {
      connected: false,
      ephemeral: false,
    });
    const failure = await adapter
      .connect({ ...SERVER, maxReconnectAttempts: 0 })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(failureCauseOf(failure)?.kind).toBe("sftp-server-unreachable");
    expect(failure).toMatchObject({ cause: raw });
  });

  test("on a reconnect between operations ends the run with the library's account", async () => {
    vi.useFakeTimers();
    try {
      const dial = failedDial();
      const raw = dial.rejection;
      const { adapter } = await adapterMeeting(dial, {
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

  test("at a poll cycle's start is handed to the library with no cause of its own", async () => {
    vi.useFakeTimers();
    try {
      const dial = failedDial();
      const raw = dial.rejection;
      const { adapter } = await adapterMeeting(dial, {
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
  const { adapter } = await adapterMeeting(signInRefused(), {
    connected: true,
    ephemeral: false,
  });
  adapter.beginTeardown();
  await expect(adapter.list("/exchange")).rejects.not.toThrow(
    "every attempt to reconnect",
  );
});

test("a poll cycle's sign-in this side's own close cut short skips the cycle", async () => {
  const dial = disconnected();
  const { adapter } = await adapterMeeting(dial, {
    connected: true,
    ephemeral: true,
  });
  dial.before = () =>
    (
      adapter as unknown as { session: { beginClose(): void } }
    ).session.beginClose();
  await expect(adapter.ensureConnected()).resolves.toBe(false);
});

describe.each([
  ["refused", signInRefused, { kind: "sftp-sign-in-refused" }],
  [
    "dropped",
    disconnected,
    { kind: "sftp-sign-in-unfinished" },
    "the server disconnected: protocol error",
  ],
  [
    "unanswered",
    signInTimedOut,
    { kind: "sftp-sign-in-unfinished", timedOutMs: SERVER.readyTimeout },
  ],
])("a %s sign-in", (_, failedDial, cause, inPlaceOfServerText?: string) => {
  test.each([
    ["a first connection", { connected: false, ephemeral: false }, 0],
    [
      "a reconnect between operations",
      { connected: true, ephemeral: false },
      1,
    ],
    ["a poll cycle's start", { connected: true, ephemeral: true }, 1],
  ])("on %s is named and ends every later dial", async (__, when, before) => {
    const dial = failedDial();
    const { adapter, connect } = await adapterMeeting(dial, when);
    const attempt = (): Promise<unknown> =>
      (when.ephemeral
        ? adapter.ensureConnected()
        : when.connected
          ? adapter.list("/exchange")
          : adapter.connect({ ...SERVER, maxReconnectAttempts: 3 })
      ).then(
        () => undefined,
        (error: unknown) => error,
      );
    const failure = await attempt();
    expect(failureCauseOf(failure)).toEqual({
      ...cause,
      username: "ana",
      credential: "password",
    });
    expect(failure).toMatchObject({
      cause:
        inPlaceOfServerText === undefined
          ? dial.rejection
          : { message: inPlaceOfServerText },
    });
    expect(connect).toHaveBeenCalledTimes(before + 1);

    expect(await attempt()).toBeInstanceOf(Error);
    adapter.beginTeardown();
    expect(await attempt()).toBeInstanceOf(Error);
    expect(connect).toHaveBeenCalledTimes(before + 1);
  });
});

describe("ssh2's words for a refused sign-in", () => {
  test("in a disconnect before the key exchange are tried again", async () => {
    vi.useFakeTimers();
    try {
      const { adapter, connect } = await adapterMeeting(
        { ...disconnected(), handshake: undefined },
        { connected: false, ephemeral: false },
      );
      const connecting = adapter
        .connect({ ...SERVER, maxReconnectAttempts: 1 })
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      await vi.advanceTimersByTimeAsync(1_000);
      expect(failureCauseOf(await connecting)).toBeUndefined();
      expect(connect).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test("are not needed to end the attempts", async () => {
    const { adapter, connect } = await adapterMeeting(
      { ...signInRefused(), rejection: new Error("try again later") },
      { connected: false, ephemeral: false },
    );
    await expect(
      adapter.connect({ ...SERVER, maxReconnectAttempts: 3 }),
    ).rejects.toThrow("refused the password for user ana");
    expect(connect).toHaveBeenCalledTimes(1);
  });
});
