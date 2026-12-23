// The two peer waits a file-sync connection keeps apart, on both channels that
// use it: peer_timeout_ms bounds the partner's arrival at the rendezvous, and
// inactivity_timeout_ms bounds each wait on a partner (or its server) once it
// is present. Each case sets the other budget to the seven-day ceiling, so a
// wait that read the wrong setting would outlast the test's clock. The last
// two blocks cover the send waits through a partner's PSI step, and a server
// that stays unreachable during either wait.

import { afterEach, describe, expect, test, vi } from "vitest";

import { FileSyncConnection } from "../../src/connection/fileSyncConnection.ts";
import { fromEventConnection } from "../../src/connection/messageConnection.ts";
import { ConnectionError } from "../../src/errors.ts";
import {
  MESSAGE_TYPE_OBJECT,
  serializeFileSyncMessage,
} from "../../src/connection/fileSyncFraming.ts";
import { failureCauseOf, markFailureCause } from "../../src/failureCause.ts";
import {
  LOCAL_FAULT_ABORT_REASON,
  sendAbort,
} from "../../src/partnerAbortFrame.ts";
import { MAX_TIMEOUT_SECONDS } from "../../src/config/connection.ts";
import { messageLoopInternals } from "../utils/fileSyncConnectionFixture.ts";
import { makeMockClient } from "../utils/support.ts";

import type { FileTransportClient } from "../../src/connection/fileSyncConnection.ts";
import type { InactivityLimitSource } from "../../src/connection/messageConnection.ts";
import type {
  FileDropConnectionConfig,
  SFTPConnectionConfig,
} from "../../src/config/connection.ts";

const CEILING_MS = MAX_TIMEOUT_SECONDS * 1000;
const BOUND_MS = 60_000;
const DIRECTORY = "/test";

type PeerWaitOptions = { peerTimeoutMs: number; inactivityTimeoutMs: number };

const CHANNELS: Array<{
  channel: "sftp" | "filedrop";
  config: (
    options: PeerWaitOptions,
  ) => SFTPConnectionConfig | FileDropConnectionConfig;
}> = [
  {
    channel: "sftp",
    config: (options) => ({
      channel: "sftp",
      server: { host: "sftp.example.org", path: DIRECTORY },
      options: { ...options, pollIntervalMs: 1_000 },
    }),
  },
  {
    channel: "filedrop",
    config: (options) => ({
      channel: "filedrop",
      path: DIRECTORY,
      options: { ...options, pollIntervalMs: 1_000 },
    }),
  },
];

afterEach(() => {
  vi.useRealTimers();
});

/** Settles to the error a pending wait rejected with, or `undefined` while it
 * is still waiting. */
function track(wait: Promise<unknown>): () => unknown {
  let failure: unknown;
  wait.catch((err: unknown) => {
    failure = err ?? new Error("rejected with no reason");
  });
  return () => failure;
}

async function openConnection(
  client: FileTransportClient,
  config: SFTPConnectionConfig | FileDropConnectionConfig,
): Promise<FileSyncConnection> {
  const conn = new FileSyncConnection(client, { verbose: -1 });
  await conn.open(config);
  return conn;
}

describe.each(CHANNELS)("on $channel", ({ config }) => {
  test("an absent partner fails at peer_timeout_ms while the silence budget is long", async () => {
    vi.useFakeTimers();
    const { client } = makeMockClient();
    const conn = await openConnection(
      client,
      config({ peerTimeoutMs: BOUND_MS, inactivityTimeoutMs: CEILING_MS }),
    );
    const failure = track(conn.synchronize());

    await vi.advanceTimersByTimeAsync(BOUND_MS - 2_000);
    expect(failure()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(String(failure())).toMatch(
      /Your partner did not arrive in the shared folder.* within 1 minute\./,
    );
    await conn.close();
  });

  test("a present partner going silent fails at inactivity_timeout_ms while the arrival wait is long", async () => {
    vi.useFakeTimers();
    const { client, files } = makeMockClient();
    const conn = await openConnection(
      client,
      config({ peerTimeoutMs: CEILING_MS, inactivityTimeoutMs: BOUND_MS }),
    );
    // The state a completed rendezvous leaves: a partner, and a message this
    // side sent that the partner never consumes.
    conn.peerId = "stub-peer";
    const sentName = `${conn.id}-99.json`;
    files.set(`${DIRECTORY}/${sentName}`, Buffer.from("{}"));
    messageLoopInternals(conn).lastSentFile = sentName;
    const failure = track(conn.send({ next: true }));

    await vi.advanceTimersByTimeAsync(BOUND_MS - 2_000);
    expect(failure()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(String(failure())).toMatch(/timed out/);
    files.delete(`${DIRECTORY}/${sentName}`);
    await conn.close();
  });

  test("a transport operation left unanswered fails at inactivity_timeout_ms while the arrival wait is long", async () => {
    vi.useFakeTimers();
    const { client } = makeMockClient();
    const conn = await openConnection(
      client,
      config({ peerTimeoutMs: CEILING_MS, inactivityTimeoutMs: BOUND_MS }),
    );
    conn.peerId = "stub-peer";
    client.put = () => new Promise<void>(() => {});
    const failure = track(conn.send({ first: true }));

    await vi.advanceTimersByTimeAsync(BOUND_MS - 1);
    expect(failure()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(String(failure())).toContain(
      `${BOUND_MS} ms (the limit inactivity_timeout_ms sets)`,
    );
  });
});

describe("each timeout failure ends with the guidance the caller supplied", () => {
  const INACTIVITY_TIMEOUT_GUIDANCE = "Raise that limit if the partner is slow";

  async function openGuided(
    client: FileTransportClient,
    options: PeerWaitOptions & {
      locklessRendezvous?: boolean;
      retainFiles?: boolean;
      timestampInFilename?: boolean;
    },
  ): Promise<FileSyncConnection> {
    const conn = new FileSyncConnection(client, {
      verbose: -1,
      inactivityTimeoutGuidance: () => INACTIVITY_TIMEOUT_GUIDANCE,
    });
    await conn.open({
      channel: "filedrop",
      path: DIRECTORY,
      options: { ...options, pollIntervalMs: 1_000 },
    });
    return conn;
  }

  async function arrivalFailure(locklessRendezvous: boolean): Promise<unknown> {
    vi.useFakeTimers();
    const { client } = makeMockClient();
    const conn = await openGuided(client, {
      peerTimeoutMs: BOUND_MS,
      inactivityTimeoutMs: CEILING_MS,
      locklessRendezvous,
    });
    const failure = track(conn.synchronize());
    await vi.advanceTimersByTimeAsync(BOUND_MS + 2_000);
    await conn.close();
    return failure();
  }

  test.each([
    ["lock", false],
    ["lockless", true],
  ])(
    "an arrival timeout on the %s rendezvous is the partner-never-arrived sentence alone",
    async (_, lockless) => {
      const err = await arrivalFailure(lockless);
      expect(failureCauseOf(err)).toEqual({
        kind: "partner-never-arrived",
        channel: "filedrop",
        waitedMs: BOUND_MS,
      });
      expect((err as Error).message).toBe(
        "Your partner did not arrive in the shared folder within 1 minute.",
      );
    },
  );

  test("a transport operation timeout names inactivity_timeout_ms", async () => {
    vi.useFakeTimers();
    const { client } = makeMockClient();
    const conn = await openGuided(client, {
      peerTimeoutMs: CEILING_MS,
      inactivityTimeoutMs: BOUND_MS,
    });
    conn.peerId = "stub-peer";
    client.put = () => new Promise<void>(() => {});
    const failure = track(conn.send({ first: true }));
    await vi.advanceTimersByTimeAsync(BOUND_MS);
    expect(String(failure())).toContain(
      `stopped waiting for it. ${INACTIVITY_TIMEOUT_GUIDANCE}`,
    );
  });

  test("a wait for the partner to consume a message names inactivity_timeout_ms", async () => {
    vi.useFakeTimers();
    const { client, files } = makeMockClient();
    const conn = await openGuided(client, {
      peerTimeoutMs: CEILING_MS,
      inactivityTimeoutMs: BOUND_MS,
    });
    conn.peerId = "stub-peer";
    const sentName = `${conn.id}-99.json`;
    files.set(`${DIRECTORY}/${sentName}`, Buffer.from("{}"));
    messageLoopInternals(conn).lastSentFile = sentName;
    const failure = track(conn.send({ next: true }));
    await vi.advanceTimersByTimeAsync(BOUND_MS + 2_000);
    expect(String(failure())).toContain(
      `to be consumed (the limit inactivity_timeout_ms sets). ${INACTIVITY_TIMEOUT_GUIDANCE}`,
    );
    files.delete(`${DIRECTORY}/${sentName}`);
    await conn.close();
  });

  test("a wait for the partner's acknowledgement names inactivity_timeout_ms", async () => {
    vi.useFakeTimers();
    const { client } = makeMockClient();
    const conn = await openGuided(client, {
      peerTimeoutMs: CEILING_MS,
      inactivityTimeoutMs: BOUND_MS,
      retainFiles: true,
      timestampInFilename: true,
      locklessRendezvous: true,
    });
    conn.peerId = "stub-peer";
    const loop = messageLoopInternals(conn) as { seq?: number };
    loop.seq = 1;
    messageLoopInternals(conn).lastSentFile = `${conn.id}-000.json`;
    const failure = track(conn.send({ next: true }));
    await vi.advanceTimersByTimeAsync(BOUND_MS + 2_000);
    expect(String(failure())).toMatch(
      new RegExp(
        `timed out waiting for ack .*\\. ${INACTIVITY_TIMEOUT_GUIDANCE}$`,
      ),
    );
    await conn.close();
  });
});

describe("a send's wait on a partner that may be in a PSI step", () => {
  const HOUR_MS = 60 * 60 * 1000;
  const STEP_WAIT_MS = 8 * HOUR_MS;
  const POLL_MS = 60_000;

  const MODES = {
    delete: {},
    retain: {
      retainFiles: true,
      timestampInFilename: true,
      locklessRendezvous: true,
    },
  } as const;

  // A connection past the rendezvous whose last message the partner has not
  // taken (delete mode) or acknowledged (retain mode).
  async function waitingSend(
    mode: keyof typeof MODES,
    options: {
      inactivityTimeoutMs?: number;
      guidance?: (limit: InactivityLimitSource) => string;
      stepWaitMs?: number | undefined;
      send?: (conn: FileSyncConnection) => Promise<unknown>;
    },
  ): Promise<{ failure: () => unknown; conn: FileSyncConnection }> {
    vi.useFakeTimers();
    const { client, files } = makeMockClient();
    const conn = new FileSyncConnection(client, {
      verbose: -1,
      inactivityTimeoutGuidance: options.guidance,
    });
    await conn.open({
      channel: "filedrop",
      path: DIRECTORY,
      options: {
        ...MODES[mode],
        pollIntervalMs: POLL_MS,
        inactivityTimeoutMs: options.inactivityTimeoutMs,
      },
    });
    conn.peerId = "stub-peer";
    conn.setPartnerStepWait(STEP_WAIT_MS);
    if ("stepWaitMs" in options) conn.setPartnerStepWait(options.stepWaitMs);
    if (mode === "retain")
      (messageLoopInternals(conn) as { seq?: number }).seq = 1;
    const sentName = `${conn.id}-99.json`;
    files.set(`${DIRECTORY}/${sentName}`, Buffer.from("{}"));
    messageLoopInternals(conn).lastSentFile = sentName;
    const send = options.send ?? ((c) => c.send({ next: true }));
    return { failure: track(send(conn)), conn };
  }

  async function expectEndsAt(
    failure: () => unknown,
    boundMs: number,
  ): Promise<void> {
    await vi.advanceTimersByTimeAsync(boundMs - POLL_MS);
    expect(failure()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(3 * POLL_MS);
    expect(failure()).toBeDefined();
  }

  describe.each(["delete", "retain"] as const)("in %s mode", (mode) => {
    test("a silent partner ends the send at the set wait, with the time waited", async () => {
      const { failure } = await waitingSend(mode, {});
      await expectEndsAt(failure, STEP_WAIT_MS);
      expect(failureCauseOf(failure())).toEqual({
        kind: "partner-stopped-responding",
        silentMs: STEP_WAIT_MS,
      });
    });

    test("the caller's guidance is told the record counts set the wait", async () => {
      const { failure } = await waitingSend(mode, {
        guidance: (limit) => `guidance for ${limit}`,
      });
      await expectEndsAt(failure, STEP_WAIT_MS);
      expect(String(failure())).toMatch(
        /timed out waiting for .* \(8 hours, the wait set from the two parties' record counts\)\. guidance for record counts$/,
      );
    });

    test.each([BOUND_MS * 10, 12 * HOUR_MS])(
      "an inactivity_timeout_ms of %i is used as given",
      async (inactivityTimeoutMs) => {
        const { failure } = await waitingSend(mode, {
          inactivityTimeoutMs,
          guidance: (limit) => `guidance for ${limit}`,
        });
        await expectEndsAt(failure, inactivityTimeoutMs);
        expect(String(failure())).toMatch(
          /\(the limit inactivity_timeout_ms sets\)\. guidance for setting$/,
        );
      },
    );

    test.each([
      ["a wait of the default hour", HOUR_MS],
      ["a cleared wait", undefined],
    ])("%s keeps the one-hour default", async (_, stepWaitMs) => {
      const { failure } = await waitingSend(mode, { stepWaitMs });
      await expectEndsAt(failure, HOUR_MS);
    });

    test("an abort sent while the longer wait is set waits the one-hour default", async () => {
      let returned = false;
      await waitingSend(mode, {
        send: async (conn) => {
          const messages = fromEventConnection(conn, {
            inactivityTimeoutMs: HOUR_MS,
            inactivityTimeoutIsDefault: true,
          });
          messages.setPartnerStepWait?.(STEP_WAIT_MS);
          await sendAbort(messages, [LOCAL_FAULT_ABORT_REASON]);
          returned = true;
        },
      });
      await vi.advanceTimersByTimeAsync(HOUR_MS - POLL_MS);
      expect(returned).toBe(false);
      await vi.advanceTimersByTimeAsync(3 * POLL_MS);
      expect(returned).toBe(true);
    });
  });

  test("a single file operation keeps the one-hour default", async () => {
    vi.useFakeTimers();
    const { client } = makeMockClient();
    const conn = new FileSyncConnection(client, { verbose: -1 });
    await conn.open({ channel: "filedrop", path: DIRECTORY });
    conn.peerId = "stub-peer";
    conn.setPartnerStepWait(STEP_WAIT_MS);
    client.put = () => new Promise<void>(() => {});
    const failure = track(conn.send({ first: true }));
    await vi.advanceTimersByTimeAsync(HOUR_MS - 1);
    expect(failure()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(String(failure())).toContain(
      `${HOUR_MS} ms (the limit inactivity_timeout_ms sets)`,
    );
  });
});

describe("a server that stays unreachable between poll cycles", () => {
  const MINUTE_MS = 60_000;
  const HOUR_MS = 60 * MINUTE_MS;
  const STEP_WAIT_MS = 8 * HOUR_MS;
  const DIAL_FAILURE = markFailureCause(new Error("connect ECONNREFUSED"), {
    kind: "sftp-server-not-ssh",
    answer: "closed-unanswered",
  });

  // A started connection-per-poll connection, told of a long PSI step, whose
  // cycle-start reconnections resolve as `reachable` answers.
  async function startPolling(
    reachable: () => boolean,
    options: {
      inactivityTimeoutMs?: number;
      messageWaitMs?: number;
      pollIntervalMs?: number;
    } = {},
  ): Promise<{
    conn: FileSyncConnection;
    messages: ReturnType<typeof fromEventConnection>;
    files: Map<string, Buffer>;
  }> {
    vi.useFakeTimers();
    const { client, files } = makeMockClient();
    client.ensureConnected = async () => reachable();
    client.releaseForIdle = async () => {};
    client.lastReconnectFailure = () => DIAL_FAILURE;
    const conn = await openConnection(client, {
      channel: "sftp",
      server: { host: "sftp.example.org", path: DIRECTORY },
      options: {
        pollIntervalMs: options.pollIntervalMs ?? MINUTE_MS,
        inactivityTimeoutMs: options.inactivityTimeoutMs,
      },
    });
    conn.peerId = "stub-peer";
    const messages = fromEventConnection(conn, {
      inactivityTimeoutMs: options.messageWaitMs ?? HOUR_MS,
      inactivityTimeoutIsDefault: options.messageWaitMs === undefined,
    });
    messages.setPartnerStepWait?.(STEP_WAIT_MS);
    return { conn, messages, files };
  }

  function expectUnreachable(failure: unknown, waited: string): void {
    expect(failure).toBeInstanceOf(ConnectionError);
    expect((failure as ConnectionError).kind).toBe("transport");
    expect((failure as ConnectionError).message).toContain(
      `The server could not be reached for ${waited} (the limit ` +
        "inactivity_timeout_ms sets): every attempt to reconnect",
    );
    expect((failure as ConnectionError).cause).toBe(DIAL_FAILURE);
    expect(failureCauseOf(failure)).toEqual({
      kind: "sftp-server-not-ssh",
      answer: "closed-unanswered",
    });
  }

  test("ends a parked receive at the unlengthened budget", async () => {
    const { conn, messages } = await startPolling(() => false);
    const failure = track(messages.receive());
    conn.start();
    await vi.advanceTimersByTimeAsync(HOUR_MS - MINUTE_MS);
    expect(failure()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2 * MINUTE_MS);
    expectUnreachable(failure(), "1 hour");
  });

  test("ends a parked send at the unlengthened budget", async () => {
    const { conn, messages, files } = await startPolling(() => false);
    const sentName = `${conn.id}-99.json`;
    files.set(`${DIRECTORY}/${sentName}`, Buffer.from("{}"));
    messageLoopInternals(conn).lastSentFile = sentName;
    const failure = track(messages.send({ next: true }));
    conn.start();
    await vi.advanceTimersByTimeAsync(HOUR_MS - MINUTE_MS);
    expect(failure()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2 * MINUTE_MS);
    expectUnreachable(failure(), "1 hour");
  });

  test("a reconnection that succeeds restarts the count", async () => {
    let up = false;
    const { conn, messages } = await startPolling(() => up);
    const failure = track(messages.receive());
    conn.start();
    await vi.advanceTimersByTimeAsync(50 * MINUTE_MS);
    up = true;
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    up = false;
    await vi.advanceTimersByTimeAsync(HOUR_MS);
    expect(failure()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2 * MINUTE_MS);
    expectUnreachable(failure(), "1 hour");
  });

  describe.each(["receive", "send"] as const)(
    "that nothing waited on for three hours",
    (wait) => {
      async function parkAfterStreak(up: () => boolean) {
        const { conn, messages, files } = await startPolling(up);
        const errors: unknown[] = [];
        conn.on("error", (err) => errors.push(err));
        conn.start();
        await vi.advanceTimersByTimeAsync(3 * HOUR_MS);
        expect(errors).toEqual([]);
        const sentPath = `${DIRECTORY}/${conn.id}-99.json`;
        if (wait === "receive") {
          const received = messages.receive();
          return {
            files,
            sentPath,
            parked: received,
            failure: track(received),
          };
        }
        files.set(sentPath, Buffer.from("{}"));
        messageLoopInternals(conn).lastSentFile = `${conn.id}-99.json`;
        const sent = messages.send({ next: true });
        return { files, sentPath, parked: sent, failure: track(sent) };
      }

      test(`gives a ${wait} parked after it the whole budget`, async () => {
        const { failure } = await parkAfterStreak(() => false);
        await vi.advanceTimersByTimeAsync(HOUR_MS - MINUTE_MS);
        expect(failure()).toBeUndefined();
        await vi.advanceTimersByTimeAsync(2 * MINUTE_MS);
        expectUnreachable(failure(), "1 hour");
      });

      test(`lets the ${wait} finish once the server is back`, async () => {
        let up = false;
        const { files, sentPath, parked, failure } = await parkAfterStreak(
          () => up,
        );
        await vi.advanceTimersByTimeAsync(50 * MINUTE_MS);
        up = true;
        await vi.advanceTimersByTimeAsync(2 * HOUR_MS);
        expect(failure()).toBeUndefined();
        const message = serializeFileSyncMessage(
          MESSAGE_TYPE_OBJECT,
          0,
          Buffer.from('{"n":1}'),
        );
        if (wait === "receive")
          files.set(`${DIRECTORY}/stub-peer-${message.length}.json`, message);
        else files.delete(sentPath);
        await vi.advanceTimersByTimeAsync(2 * MINUTE_MS);
        expect(await parked).toEqual(wait === "receive" ? { n: 1 } : undefined);
      });
    },
  );

  test("one failed reconnection does not end the run at a poll interval over the budget", async () => {
    const answers = [false];
    const { conn, messages } = await startPolling(
      () => answers.shift() ?? true,
      { pollIntervalMs: 2 * HOUR_MS },
    );
    const failure = track(messages.receive());
    conn.start();
    await vi.advanceTimersByTimeAsync(5 * HOUR_MS);
    expect(answers).toEqual([]);
    expect(failure()).toBeUndefined();
  });

  test.each([
    [10 * MINUTE_MS, "10 minutes"],
    [12 * HOUR_MS, "12 hours"],
  ])(
    "an inactivity_timeout_ms of %i is the limit where set",
    async (inactivityTimeoutMs, waited) => {
      const { conn, messages } = await startPolling(() => false, {
        inactivityTimeoutMs,
        messageWaitMs: CEILING_MS,
      });
      const failure = track(messages.receive());
      conn.start();
      await vi.advanceTimersByTimeAsync(inactivityTimeoutMs - MINUTE_MS);
      expect(failure()).toBeUndefined();
      await vi.advanceTimersByTimeAsync(2 * MINUTE_MS);
      expectUnreachable(failure(), waited);
    },
  );
});
