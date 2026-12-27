import net from "node:net";
import type { AddressInfo } from "node:net";

import { afterEach, expect, test, vi } from "vitest";
import {
  ConnectionError,
  InternalConsistencyError,
  UsageError,
} from "@alcove/errors/errors";
import {
  PROVISION_ASK_PAUSE_MS,
  PROVISION_WAIT_LIMIT_MS,
} from "@alcove/core/config/serverProvision";
import { FileSyncConnection } from "@alcove/core/connection/fileSyncConnection";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type {
  ConnectionConfig,
  SFTPConnectionConfig,
} from "@alcove/connection-settings/connection";

import {
  startModeProvisionAsRead,
  wakeServerThrough,
  wakeProvisionedServer,
} from "../../src/serverProvision";
import { SSH2SFTPClientAdapter } from "../../src/connection/ssh2SftpAdapter";
import { observePeerAnswer } from "../../src/connection/sftpPeerIdentification";
import { exitCodeForError } from "../../src/util/exit";
import { serverAuth } from "../sftpServer/testContext";
import { startInProcessSftpServer } from "../sftpServer/inProcessServer";
import type { PeerAnswer } from "../../src/connection/sftpPeerIdentification";

// The tries of the SFTP port reach the network unless a case answers for them.
vi.mock("../../src/connection/sftpPeerIdentification", async (importActual) => {
  const actual =
    await importActual<
      typeof import("../../src/connection/sftpPeerIdentification")
    >();
  return { ...actual, observePeerAnswer: vi.fn(actual.observePeerAnswer) };
});

const observeMock = vi.mocked(observePeerAnswer);

/** Stub the global fetch the wake call sends through, answering `status`. */
function stubProvisionFetch(status: number) {
  const fetch = vi.fn(
    async (_input: URL | RequestInfo, _init?: RequestInit) =>
      new Response(null, { status }),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  observeMock.mockReset();
});

function sftpConnectionWithProvision(host: string): ConnectionConfig {
  return {
    channel: "sftp",
    server: {
      host: "sftp.example.org",
      provision: { host, path: "/start" },
    },
  };
}

function mockLog() {
  return { info: vi.fn() };
}

test("a refused host produces no log line", async () => {
  // "127.1" is a shortened IPv4 form the URL parser would rewrite to
  // "127.0.0.1", which provisionRequest refuses before a request is ever
  // built -- the same refusal callProvisionEndpoint raises internally.
  const log = mockLog();
  await expect(
    wakeProvisionedServer(sftpConnectionWithProvision("127.1"), log),
  ).rejects.toBeInstanceOf(UsageError);
  expect(log.info).not.toHaveBeenCalled();
});

test("a valid provision block logs the wait and its limit before sending the request", async () => {
  const log = mockLog();
  const fetch = stubProvisionFetch(200);
  observeMock.mockResolvedValueOnce({ kind: "identified" });
  await wakeProvisionedServer(
    sftpConnectionWithProvision("wake.example.org"),
    log,
  );
  expect(log.info).toHaveBeenCalledTimes(1);
  expect(log.info.mock.calls[0][0]).toContain(
    "starting the server through the provisioning endpoint at wake.example.org:443, and waiting up to 11 minutes for it to be up",
  );
  const [logged] = log.info.mock.invocationCallOrder;
  const [sent] = fetch.mock.invocationCallOrder;
  expect(logged).toBeLessThan(sent);
});

test("a server that never comes up is said once to be waited for, then exits 69", async () => {
  vi.useFakeTimers();
  const log = mockLog();
  const fetch = stubProvisionFetch(503);
  const outcome = wakeProvisionedServer(
    sftpConnectionWithProvision("wake.example.org"),
    log,
  ).then(
    () => undefined,
    (err: unknown) => err,
  );
  await vi.advanceTimersByTimeAsync(PROVISION_WAIT_LIMIT_MS);
  const err = await outcome;
  expect(exitCodeForError(err)).toBe(69);
  expect((err as Error).message).toContain("then run the command again");
  expect(fetch.mock.calls.length).toBeGreaterThan(2);
  expect(log.info).toHaveBeenCalledTimes(2);
  expect(log.info.mock.calls[1][0]).toBe(
    "the server is not up yet (HTTP 503); asking again until it is, or until " +
      "the 11 minutes are over",
  );
});

test("a connection stating no provision block is a no-op", async () => {
  const log = mockLog();
  await wakeProvisionedServer({ channel: "filedrop" }, log);
  expect(log.info).not.toHaveBeenCalled();
});

function withMode(
  connection: ConnectionConfig,
  mode: "start" | "create",
): ConnectionConfig {
  if (connection.channel === "filedrop") return connection;
  const provision = connection.server.provision;
  if (provision === undefined) return connection;
  return {
    ...connection,
    server: { ...connection.server, provision: { ...provision, mode } },
  } as ConnectionConfig;
}

test("a create-mode block sends no wake call", async () => {
  const log = mockLog();
  const fetch = stubProvisionFetch(200);
  await wakeProvisionedServer(
    withMode(sftpConnectionWithProvision("create.example.org"), "create"),
    log,
  );
  expect(fetch).not.toHaveBeenCalled();
  expect(log.info).not.toHaveBeenCalled();
});

test("startModeProvisionAsRead takes the read block for a start-mode connection only", () => {
  const read = {
    host: "wake.example.org",
    path: "/start",
    auth: { bearer: "wake-token" },
  };
  const connection = sftpConnectionWithProvision("wake.example.org");
  expect(startModeProvisionAsRead(connection, read)).toBe(read);
  expect(
    startModeProvisionAsRead(withMode(connection, "create"), read),
  ).toBeUndefined();
  expect(
    startModeProvisionAsRead({ channel: "filedrop" }, undefined),
  ).toBeUndefined();
  expect(() => startModeProvisionAsRead(connection, undefined)).toThrow(
    InternalConsistencyError,
  );
});

test("wakeServerThrough sends nothing for a connection stating no start-mode block", async () => {
  const log = mockLog();
  const fetch = stubProvisionFetch(200);
  await wakeServerThrough(
    undefined,
    { channel: "sftp", server: { host: "sftp.example.org" } },
    log,
  );
  expect(observeMock).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(log.info).not.toHaveBeenCalled();
});

// --- the SFTP port, after the 2xx answer --------------------------------------

/** A clock only the pauses, the start service and the port tries move. */
function fakeWait() {
  const clock = { ms: 0 };
  const sleep = vi.fn(async (ms: number) => {
    clock.ms += ms;
  });
  return { clock, sleep, options: { now: () => clock.ms, sleep } };
}

/** The rejection of `run`, or `undefined` where it resolves. */
async function rejectionOf(run: Promise<unknown>): Promise<unknown> {
  return run.then(
    () => undefined,
    (err: unknown) => err,
  );
}

/** A loopback listener that `answer`s each connection, and counts them. */
async function listenOn(port: number, answer: (socket: net.Socket) => void) {
  const sockets: net.Socket[] = [];
  const server = net.createServer((socket) => {
    sockets.push(socket);
    socket.on("error", () => {});
    answer(socket);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return {
    port: (server.address() as AddressInfo).port,
    connections: () => sockets.length,
    stop: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function sftpOnLoopback(port: number): SFTPConnectionConfig {
  return {
    channel: "sftp",
    server: {
      host: "127.0.0.1",
      port,
      provision: { host: "wake.example.org", path: "/start" },
    },
  };
}

test("a port that opens after the 2xx answer is waited for, said once, on one call to the service", async () => {
  const released = await listenOn(0, () => {});
  await released.stop();
  const fetch = stubProvisionFetch(200);
  const log = mockLog();
  const { clock, sleep, options } = fakeWait();
  const started: Awaited<ReturnType<typeof listenOn>>[] = [];
  sleep.mockImplementation(async (ms) => {
    clock.ms += ms;
    // Refused twice, then a front that accepts and closes, then the server.
    if (sleep.mock.calls.length === 2)
      started.push(await listenOn(released.port, (socket) => socket.end()));
    if (sleep.mock.calls.length === 3) {
      await started[0].stop();
      started.push(
        await listenOn(released.port, (socket) => {
          socket.write("SSH-2.0-test\r\n");
        }),
      );
    }
  });
  try {
    await wakeProvisionedServer(sftpOnLoopback(released.port), log, options);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sleep.mock.calls).toEqual([
      [PROVISION_ASK_PAUSE_MS],
      [PROVISION_ASK_PAUSE_MS],
      [PROVISION_ASK_PAUSE_MS],
    ]);
    expect(started.map((server) => server.connections())).toEqual([1, 1]);
    expect(log.info).toHaveBeenCalledTimes(2);
    expect(log.info.mock.calls[1][0]).toBe(
      "the SFTP server does not accept connections yet (connection refused); " +
        "trying again until it does, or until the 11 minutes are over",
    );
  } finally {
    for (const server of started) await server.stop();
  }
});

test("a port that never opens exits 69 at the limit counted from the first call to the service", async () => {
  const { clock, options } = fakeWait();
  const spentAsking = 5 * 60_000;
  vi.stubGlobal("fetch", async () => {
    clock.ms += spentAsking;
    return new Response(null, { status: 200 });
  });
  const budgets: number[] = [];
  observeMock.mockImplementation(async (_target, budgetMs) => {
    budgets.push(budgetMs);
    clock.ms += budgetMs;
    return { kind: "unobserved" };
  });
  const err = await rejectionOf(
    wakeProvisionedServer(
      sftpConnectionWithProvision("wake.example.org"),
      mockLog(),
      options,
    ),
  );
  expect(clock.ms).toBeGreaterThan(
    PROVISION_WAIT_LIMIT_MS - PROVISION_ASK_PAUSE_MS - 1,
  );
  expect(clock.ms).toBeLessThanOrEqual(PROVISION_WAIT_LIMIT_MS);
  expect(budgets[0]).toBe(30_000);
  expect(err).toBeInstanceOf(ConnectionError);
  expect(exitCodeForError(err)).toBe(69);
  expect((err as Error).message).toBe(
    "the SFTP server did not accept connections within 11 minutes (last " +
      "try: no answer). Check that the server is starting and that its host " +
      "and port are right, then run the command again.",
  );
  expect(sanitizeErrorForDisplay(err)).toContain(
    "configured endpoint: sftp.example.org:22",
  );
});

/** A start service that answers 2xx with `leftMs` of the limit left. */
function answerJustBeforeTheLimit(clock: { ms: number }, leftMs: number) {
  vi.stubGlobal("fetch", async () => {
    clock.ms = PROVISION_WAIT_LIMIT_MS - leftMs;
    return new Response(null, { status: 200 });
  });
}

test("a 2xx answer just before the limit goes on to the run where the server is up", async () => {
  const { clock, sleep, options } = fakeWait();
  answerJustBeforeTheLimit(clock, 5);
  // A server that takes longer to identify itself than the limit leaves.
  observeMock.mockImplementationOnce(async (_target, budgetMs) => {
    clock.ms += Math.min(200, budgetMs);
    return budgetMs < 200 ? { kind: "unobserved" } : { kind: "identified" };
  });
  await wakeProvisionedServer(
    sftpConnectionWithProvision("wake.example.org"),
    mockLog(),
    options,
  );
  expect(observeMock).toHaveBeenCalledExactlyOnceWith(
    { host: "sftp.example.org", port: 22 },
    30_000,
  );
  expect(sleep).not.toHaveBeenCalled();
});

test("a 2xx answer just before the limit with a refused port exits 69 after one try", async () => {
  const { clock, sleep, options } = fakeWait();
  answerJustBeforeTheLimit(clock, PROVISION_ASK_PAUSE_MS - 1);
  observeMock.mockResolvedValue({ kind: "unobserved", code: "ECONNREFUSED" });
  const err = await rejectionOf(
    wakeProvisionedServer(
      sftpConnectionWithProvision("wake.example.org"),
      mockLog(),
      options,
    ),
  );
  expect(exitCodeForError(err)).toBe(69);
  expect((err as Error).message).toContain("(last try: connection refused)");
  expect(observeMock).toHaveBeenCalledTimes(1);
  expect(sleep).not.toHaveBeenCalled();
});

test("a later try waits no longer than the time left", async () => {
  const { clock, options } = fakeWait();
  answerJustBeforeTheLimit(clock, PROVISION_ASK_PAUSE_MS + 1_000);
  observeMock
    .mockResolvedValueOnce({ kind: "unobserved", code: "ECONNREFUSED" })
    .mockResolvedValueOnce({ kind: "identified" });
  await wakeProvisionedServer(
    sftpConnectionWithProvision("wake.example.org"),
    mockLog(),
    options,
  );
  expect(observeMock.mock.calls.map(([, budgetMs]) => budgetMs)).toEqual([
    30_000, 1_000,
  ]);
});

test("one try waits no longer than the connection timeout the run is given", async () => {
  stubProvisionFetch(200);
  observeMock.mockResolvedValueOnce({ kind: "identified" });
  const connection = sftpOnLoopback(2200);
  await wakeProvisionedServer(
    { ...connection, options: { serverConnectTimeoutMs: 4_000 } },
    mockLog(),
    fakeWait().options,
  );
  expect(observeMock).toHaveBeenCalledExactlyOnceWith(
    { host: "127.0.0.1", port: 2200 },
    4_000,
  );
});

test.each([
  ["connection refused", { kind: "unobserved", code: "ECONNREFUSED" }],
  ["no answer", { kind: "unobserved" }],
  ["no connection", { kind: "unobserved", code: "ETIMEDOUT" }],
  ["no connection", { kind: "unobserved", code: "EHOSTUNREACH" }],
  ["no connection", { kind: "unobserved", code: "ENETUNREACH" }],
  ["no connection", { kind: "unobserved", code: "EHOSTDOWN" }],
  [
    "the server's host name did not resolve",
    { kind: "unobserved", code: "ENOTFOUND" },
  ],
  [
    "the server's host name did not resolve",
    { kind: "unobserved", code: "EAI_AGAIN" },
  ],
  ["connection closed before an answer", { kind: "closed-unanswered" }],
] as [string, PeerAnswer][])(
  "a try that meets %s is made again (%o)",
  async (met, answer) => {
    stubProvisionFetch(200);
    observeMock
      .mockResolvedValueOnce(answer)
      .mockResolvedValueOnce({ kind: "identified" });
    const log = mockLog();
    const { sleep, options } = fakeWait();
    await wakeProvisionedServer(
      sftpConnectionWithProvision("wake.example.org"),
      log,
      options,
    );
    expect(observeMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(log.info.mock.calls[1][0]).toContain(`yet (${met});`);
  },
);

test.each([
  { kind: "identified" },
  { kind: "connections-refused" },
  { kind: "non-ssh", shape: "http", excerpt: "HTTP/1.0 403 Forbidden" },
  { kind: "unobserved", code: "EACCES" },
] as PeerAnswer[])(
  "a first try that meets $kind leaves the rest to the run's own connection",
  async (answer) => {
    stubProvisionFetch(200);
    observeMock.mockResolvedValueOnce(answer);
    const { sleep, options } = fakeWait();
    await wakeProvisionedServer(
      sftpConnectionWithProvision("wake.example.org"),
      mockLog(),
      options,
    );
    expect(observeMock).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  },
);

test("a webrtc connection's 2xx answer ends the wait", async () => {
  const fetch = stubProvisionFetch(200);
  await wakeProvisionedServer(
    {
      channel: "webrtc",
      role: "inviter",
      server: {
        host: "peers.example.org",
        provision: { host: "wake.example.org", path: "/start" },
      },
    },
    mockLog(),
  );
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(observeMock).not.toHaveBeenCalled();
});

test.each([
  [
    "a refused sign-in",
    { password: "not-the-password" },
    /authentication methods failed/,
  ],
  [
    "a wrong server key",
    { hostKeyFingerprint: `SHA256:${"A".repeat(43)}` },
    /SFTP host-key verification failed/,
  ],
])("%s ends the run and is not waited out", async (_, wrong, refusal) => {
  const server = await startInProcessSftpServer();
  const fetch = stubProvisionFetch(200);
  const { handle } = server;
  const connection: SFTPConnectionConfig = {
    channel: "sftp",
    server: {
      host: handle.host,
      port: handle.port,
      ...serverAuth(handle.usera),
      path: handle.remoteRoot,
      provision: { host: "wake.example.org", path: "/start" },
      ...wrong,
    },
    options: { maxReconnectAttempts: 0 },
  };
  const { sleep, options } = fakeWait();
  const transport = new FileSyncConnection(new SSH2SFTPClientAdapter(), {
    verbose: -1,
  });
  transport.on("error", () => {});
  try {
    await wakeProvisionedServer(connection, mockLog(), options);
    const err = await rejectionOf(transport.open(connection));
    expect(sanitizeErrorForDisplay(err)).toMatch(refusal);
    expect(sleep).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(observeMock).toHaveBeenCalledTimes(1);
  } finally {
    await transport.close().catch(() => {});
    await server.stop();
  }
});
