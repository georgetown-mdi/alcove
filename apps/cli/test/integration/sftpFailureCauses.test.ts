import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { AddressInfo, Socket } from "node:net";

import ssh2 from "ssh2";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { prepareForExchange } from "@alcove/exchange/exchange";
import { ConnectionError } from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { REFUSED_LOOPBACK_PORT } from "@alcove/testkit/refusedPort";

import { saveConfig } from "../../src/config";
import { SSH2SFTPClientAdapter } from "../../src/connection/ssh2SftpAdapter";
import { describeCliRun, startCli } from "../cliProcess";
import {
  ensureNamespace,
  remotePath,
  serverAuth,
  sftpServer,
} from "../sftpServer/testContext";
import { inProcessOnly } from "../sftpBackendGate";
import { startInProcessSftpServer } from "../sftpServer";
import type { FinishedCli } from "../cliProcess";

/**
 * The SFTP failures an operator can put right, each driven as a quick exchange
 * in a process of its own: a sign-in the test server refuses, a server that is
 * not reached, and a folder the test server does not have. What is asserted is
 * what the operator and a supervisor read: stderr's error, the event's `cause`
 * and `nextStep`, and the exit code. A server lost partway, which only the
 * in-process backend can be made to do, is driven through the adapter.
 */

vi.setConfig({ testTimeout: 120_000 });

const RUN_BUDGET_MS = 90_000;
const NS = "sftpfailurecauses";
const WRONG_PASSWORD = "wrong-password-value";
/** What ssh2 raises for a host key this side's verifier refuses. */
const HOST_KEY_REFUSED = "Host denied (verification failed)";
const INPUT = "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n";

const srv = sftpServer();

let work: string;

beforeEach(async () => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-sftp-causes-"));
  fs.writeFileSync(path.join(work, "in.csv"), INPUT);
  await ensureNamespace(srv, NS);
});

afterEach(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

/** Run a quick exchange against the server at `host` and `port`. */
function run({
  host = srv.host,
  port = srv.port,
  hostKeyFingerprint = srv.hostKeyFingerprint,
  password,
  folder = remotePath(srv, NS),
  maxReconnectAttempts = 0,
  extra = [],
}: {
  host?: string;
  port?: number;
  hostKeyFingerprint?: string;
  password?: string;
  folder?: string;
  maxReconnectAttempts?: number;
  extra?: string[];
}): Promise<FinishedCli> {
  const auth = serverAuth(srv.usera);
  const secret = password ?? auth.password;
  const credential = path.join(work, "credential");
  fs.writeFileSync(credential, secret ?? auth.privateKey ?? "", {
    mode: 0o600,
  });
  return startCli({
    args: [
      "--server-host-key-fingerprint",
      hostKeyFingerprint,
      secret === undefined ? "--server-private-key" : "--server-password",
      `@${credential}`,
      "--max-reconnect-attempts",
      String(maxReconnectAttempts),
      "--event-stream",
      ...extra,
      `sftp://${auth.username}@${host}:${port}${folder}`,
      "in.csv",
      "out",
    ],
    cwd: work,
    timeoutMs: RUN_BUDGET_MS,
    eventStream: true,
  }).finished;
}

/** The terminal `error` event, checked against what stderr showed. */
function terminalOf(finished: FinishedCli): Record<string, unknown> {
  const events = (finished.fd3 ?? "")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const terminal = events.at(-1) ?? {};
  expect(terminal.type, describeCliRun("run", finished)).toBe("error");
  expect(terminal.exitCode).toBe(finished.exitCode);
  expect(finished.stderr).toContain(String(terminal.nextStep));
  return terminal;
}

/** The first line of the error, before the cause links and the next step. */
const headlineOf = (terminal: Record<string, unknown>): string =>
  String(terminal.message).split("\n")[0];

/** An endpoint that forwards to the test server and counts its connections,
 * each of which is one dial. After `disconnectSaying`, it answers each new one
 * itself, with that disconnect in place of a key exchange. */
async function countingEndpoint(): Promise<{
  host: string;
  port: number;
  connections: () => number;
  disconnectSaying: (description: string | undefined) => void;
  dropSessions: () => void;
  stop: () => Promise<void>;
}> {
  const sockets: Socket[] = [];
  let connections = 0;
  let disconnect: string | undefined;
  const server = net.createServer((accepted) => {
    connections += 1;
    if (disconnect !== undefined) {
      sockets.push(accepted);
      accepted.on("error", () => {});
      accepted.resume();
      accepted.write("SSH-2.0-test\r\n");
      accepted.write(disconnectPacket(disconnect));
      return;
    }
    const forwarded = net.connect({ host: srv.host, port: srv.port });
    sockets.push(accepted, forwarded);
    accepted.on("error", () => forwarded.destroy());
    forwarded.on("error", () => accepted.destroy());
    accepted.pipe(forwarded);
    forwarded.pipe(accepted);
  });
  await new Promise<void>((listening) => {
    server.listen(0, "127.0.0.1", () => listening());
  });
  return {
    host: "127.0.0.1",
    port: (server.address() as AddressInfo).port,
    connections: () => connections,
    disconnectSaying: (description) => {
      disconnect = description;
    },
    dropSessions: () => {
      for (const socket of sockets) socket.end();
    },
    stop: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((closed) => server.close(() => closed()));
    },
  };
}

test("a refused password is offered once, and names the user and never the password", async () => {
  const endpoint = await countingEndpoint();
  const finished = await run({
    host: endpoint.host,
    port: endpoint.port,
    password: WRONG_PASSWORD,
    maxReconnectAttempts: 3,
  }).finally(() => endpoint.stop());
  expect(endpoint.connections(), describeCliRun("run", finished)).toBe(1);
  const { username } = srv.usera;
  const terminal = terminalOf(finished);
  expect(headlineOf(terminal)).toBe(
    `The SFTP server refused the password for user ${username}.`,
  );
  expect(terminal.cause).toEqual({
    kind: "sftp-sign-in-refused",
    username,
    credential: "password",
  });
  expect(terminal.nextStep).toContain("Correct the username or password");
  expect(finished.exitCode).toBe(69);
  expect(finished.stderr).not.toContain(WRONG_PASSWORD);
  expect(finished.fd3).not.toContain(WRONG_PASSWORD);
});

inProcessOnly(
  "a password the server closes the connection on is offered once, and not called refused",
  async () => {
    const own = await startInProcessSftpServer();
    own.refuseSignIns("drop");
    try {
      const { host, port, hostKeyFingerprint, remoteRoot } = own.handle;
      const finished = await run({
        host,
        port,
        hostKeyFingerprint,
        password: WRONG_PASSWORD,
        folder: remoteRoot,
        maxReconnectAttempts: 3,
      });
      expect(own.passwordsOffered(), describeCliRun("run", finished)).toBe(1);
      const terminal = terminalOf(finished);
      expect(headlineOf(terminal)).toBe(
        "The connection to the SFTP server ended during the sign-in for user usera.",
      );
      expect(terminal.cause).toEqual({
        kind: "sftp-sign-in-unfinished",
        username: "usera",
        credential: "password",
      });
      expect(terminal.nextStep).toContain("Check the username and password");
      expect(finished.exitCode).toBe(69);
      expect(finished.stderr).not.toContain(WRONG_PASSWORD);
      expect(finished.fd3).not.toContain(WRONG_PASSWORD);
    } finally {
      await own.stop();
    }
  },
);

const ROW = {
  first_name: "Bob",
  last_name: "Jones",
  date_of_birth: "1990-01-02",
};
const OTHER_PIN = `SHA256:${"A".repeat(43)}`;

/** The configuration an online acceptance keeps, pinning `pin` for the test
 * server. */
function saveKeptConfiguration(pin: string): void {
  const { linkageTerms, metadata } = prepareForExchange(
    {},
    "Ana",
    [ROW],
    Object.keys(ROW),
  );
  saveConfig(path.join(work, "alcove.yaml"), {
    connection: {
      channel: "sftp",
      server: {
        host: srv.host,
        port: srv.port,
        username: srv.usera.username,
        hostKeyFingerprint: pin,
        path: remotePath(srv, NS),
      },
    },
    linkageTerms,
    metadata,
  });
}

/** Run an online `alcove invite` or `alcove accept` against the test server. */
async function runOnline(
  command: "invite" | "accept",
  { pin, password }: { pin?: string; password?: string },
): Promise<FinishedCli> {
  const auth = serverAuth(srv.usera);
  const secret = password ?? auth.password;
  const credential = path.join(work, "credential");
  fs.writeFileSync(credential, secret ?? auth.privateKey ?? "", {
    mode: 0o600,
  });
  const { linkageTerms } = prepareForExchange(
    {},
    "Ben",
    [ROW],
    Object.keys(ROW),
  );
  return startCli({
    args: [
      command,
      ...(pin === undefined ? [] : ["--server-host-key-fingerprint", pin]),
      secret === undefined ? "--server-private-key" : "--server-password",
      `@${credential}`,
      "--max-reconnect-attempts",
      "0",
      "--identity",
      "Ana",
      "--event-stream",
      ...(command === "accept" ? ["--consent-to-terms"] : []),
      `sftp://${auth.username}@${srv.host}:${srv.port}${remotePath(srv, NS)}`,
      ...(command === "accept"
        ? [
            await encodeInvitation({
              version: "1",
              linkageTerms,
              sharedSecret: "A".repeat(43),
              expires: new Date(Date.now() + 3_600_000).toISOString(),
            }),
          ]
        : []),
      "in.csv",
      "out",
    ],
    cwd: work,
    timeoutMs: RUN_BUDGET_MS,
    eventStream: true,
  }).finished;
}

test.each(["invite", "accept"] as const)(
  "an online alcove %s with a refused password is told what to pass",
  async (command) => {
    const finished = await runOnline(command, {
      pin: srv.hostKeyFingerprint,
      password: WRONG_PASSWORD,
    });
    const terminal = terminalOf(finished);
    expect(terminal.cause).toMatchObject({ kind: "sftp-sign-in-refused" });
    expect(terminal.nextStep).toContain(
      "(--server-username, --server-password or the server address)",
    );
    expect(terminal.nextStep).not.toContain("connection.server");
    expect(finished.stderr).not.toContain(WRONG_PASSWORD);
  },
);

test.each<{
  run: string;
  command: "invite" | "accept";
  kept?: string;
  pin?: string;
  step: string;
}>([
  {
    run: "online invite",
    command: "invite",
    pin: OTHER_PIN,
    step:
      "pass the new fingerprint as --server-host-key-fingerprint (beside or " +
      "in place of the old one), or leave that option out and run again",
  },
  {
    run: "online acceptance using its configuration's pin",
    command: "accept",
    kept: OTHER_PIN,
    step:
      "add the new fingerprint to connection.server.host_key_fingerprint " +
      "(beside or in place of the old one), or remove that field and run again",
  },
  {
    run: "online acceptance passing a key over its configuration's pin",
    command: "accept",
    kept: OTHER_PIN,
    pin: OTHER_PIN,
    step:
      "pass the new fingerprint as --server-host-key-fingerprint (beside or " +
      "in place of the old one), then run again.",
  },
])(
  "a changed host key on an $run names where the pin came from",
  async ({ command, kept, pin, step }) => {
    if (kept !== undefined) saveKeptConfiguration(kept);
    const terminal = terminalOf(await runOnline(command, { pin }));
    expect(terminal.cause).toMatchObject({ kind: "sftp-host-key-changed" });
    expect(terminal.nextStep).toContain(step);
  },
);

test("a port nothing listens on names the server", async () => {
  const terminal = terminalOf(
    await run({ host: "127.0.0.1", port: REFUSED_LOOPBACK_PORT }),
  );
  expect(headlineOf(terminal)).toBe(
    `The SFTP server at 127.0.0.1 port ${REFUSED_LOOPBACK_PORT} could not ` +
      "be reached (ECONNREFUSED).",
  );
  expect(terminal.cause).toEqual({
    kind: "sftp-server-unreachable",
    host: "127.0.0.1",
    port: REFUSED_LOOPBACK_PORT,
    failure: "no-connection",
    code: "ECONNREFUSED",
  });
  expect(terminal.exitCode).toBe(69);
});

test("a host name that does not resolve names the host", async () => {
  // RFC 6761 reserves .invalid, which no resolver answers with an address.
  const host = "sftp.alcove-test.invalid";
  const terminal = terminalOf(await run({ host }));
  expect(terminal.cause).toMatchObject({
    kind: "sftp-server-unreachable",
    host,
    failure: "name-not-resolved",
  });
  expect(terminal.exitCode).toBe(69);
});

test("a server that accepts and stays silent past the connect timeout names the server", async () => {
  const accepted: Socket[] = [];
  const silent = net.createServer((socket) => {
    accepted.push(socket);
    socket.on("error", () => {});
  });
  await new Promise<void>((listening) => {
    silent.listen(0, "127.0.0.1", () => listening());
  });
  const { port } = silent.address() as AddressInfo;
  try {
    const terminal = terminalOf(
      await run({
        host: "127.0.0.1",
        port,
        extra: ["--connection-timeout", "2s"],
      }),
    );
    expect(headlineOf(terminal)).toBe(
      `The SFTP server at 127.0.0.1 port ${port} did not complete the ` +
        "connection within 2 seconds.",
    );
    expect(terminal.cause).toEqual({
      kind: "sftp-server-unreachable",
      host: "127.0.0.1",
      port,
      failure: "no-answer",
      timedOutMs: 2000,
    });
    expect(terminal.exitCode).toBe(69);
  } finally {
    for (const socket of accepted) socket.destroy();
    await new Promise<void>((closed) => silent.close(() => closed()));
  }
});

/** An unencrypted SSH_MSG_DISCONNECT (RFC 4253 section 11.1) described as
 * `description`. */
function disconnectPacket(description: string): Buffer {
  const text = Buffer.from(description);
  const payload = Buffer.alloc(9 + text.length + 4);
  payload.writeUInt8(1, 0);
  payload.writeUInt32BE(2, 1);
  payload.writeUInt32BE(text.length, 5);
  text.copy(payload, 9);
  const padding = 4 + ((8 - ((payload.length + 9) % 8)) % 8);
  const head = Buffer.alloc(5);
  head.writeUInt32BE(1 + payload.length + padding, 0);
  head.writeUInt8(padding, 4);
  return Buffer.concat([head, payload, Buffer.alloc(padding)]);
}

test.each(
  [
    "All configured authentication methods failed",
    "Timed out while waiting for handshake",
    HOST_KEY_REFUSED,
  ].flatMap((text) => [text, `closing: ${text}`]),
)(
  "a server that disconnects before the key exchange saying '%s' is tried again and names no cause",
  async (description) => {
    let connections = 0;
    const server = net.createServer((socket) => {
      connections += 1;
      socket.on("error", () => {});
      socket.resume();
      socket.write("SSH-2.0-test\r\n");
      socket.write(disconnectPacket(description));
    });
    await new Promise<void>((listening) => {
      server.listen(0, "127.0.0.1", () => listening());
    });
    const { port } = server.address() as AddressInfo;
    try {
      const finished = await run({
        host: "127.0.0.1",
        port,
        maxReconnectAttempts: 1,
      });
      expect(connections, describeCliRun("run", finished)).toBe(2);
      const events = (finished.fd3 ?? "").trim().split("\n");
      const terminal = JSON.parse(events.at(-1) ?? "{}");
      expect(terminal, describeCliRun("run", finished)).toMatchObject({
        type: "error",
        exitCode: 69,
        message: `getConnection: ${description}`,
      });
      expect(terminal).not.toHaveProperty("cause");
      expect(terminal).not.toHaveProperty("nextStep");
    } finally {
      await new Promise<void>((closed) => server.close(() => closed()));
    }
  },
);

inProcessOnly.each([
  ["a reconnection after a lost session", false],
  ["the start of a connection_per_poll cycle", true],
])(
  "a disconnect in ssh2's words for a refused host key is tried again at %s",
  async (_, ephemeralSessions) => {
    const endpoint = await countingEndpoint();
    const adapter = new SSH2SFTPClientAdapter({ ephemeralSessions });
    const folder = remotePath(srv, NS);
    try {
      await adapter.connect({
        host: endpoint.host,
        port: endpoint.port,
        ...serverAuth(srv.usera),
        maxReconnectAttempts: 2,
      });
      endpoint.disconnectSaying(HOST_KEY_REFUSED);
      if (ephemeralSessions) {
        await adapter.releaseForIdle();
        expect(await adapter.ensureConnected()).toBe(false);
      } else {
        endpoint.dropSessions();
        await expect(adapter.list(folder)).rejects.toThrow(HOST_KEY_REFUSED);
      }
      expect(endpoint.connections()).toBe(1 + 3);

      endpoint.disconnectSaying(undefined);
      if (ephemeralSessions) {
        expect(await adapter.ensureConnected()).toBe(true);
        await adapter.list(folder);
      }
    } finally {
      await adapter.end().catch(() => {});
      await endpoint.stop();
    }
  },
);

test("a refused key names the user and that a key was offered", async () => {
  const { host, port } = srv;
  const { username } = srv.usera;
  const adapter = new SSH2SFTPClientAdapter();
  const { private: privateKey } = ssh2.utils.generateKeyPairSync("ed25519");
  try {
    const failure = await adapter
      .connect({ host, port, username, privateKey, maxReconnectAttempts: 0 })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(failureCauseOf(failure)).toEqual({
      kind: "sftp-sign-in-refused",
      username,
      credential: "key",
    });
  } finally {
    await adapter.end().catch(() => {});
  }
});

inProcessOnly(
  "a server that goes away after the run had connected is stated as lost, with no first connection's cause",
  async () => {
    const own = await startInProcessSftpServer();
    const adapter = new SSH2SFTPClientAdapter();
    let running = true;
    try {
      const { host, port, usera, remoteRoot } = own.handle;
      await adapter.connect({
        host,
        port,
        ...serverAuth(usera),
        readyTimeout: 5_000,
        maxReconnectAttempts: 1,
      });
      await adapter.list(remoteRoot);
      await own.stop();
      running = false;
      const failure = await adapter.list(remoteRoot).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(ConnectionError);
      expect((failure as Error).message).toMatch(
        /^The server could not be reached for \d+ seconds?: every attempt to reconnect in that time failed\. Check that the server is running/,
      );
      expect((failure as Error).cause).toMatchObject({ code: "ECONNREFUSED" });
      expect(failureCauseOf(failure)).toBeUndefined();
    } finally {
      await adapter.end().catch(() => {});
      if (running) await own.stop();
    }
  },
);

test("a folder the server does not have is named", async () => {
  const folder = `${remotePath(srv, NS)}/no-such-folder`;
  const terminal = terminalOf(await run({ folder }));
  expect(headlineOf(terminal)).toBe(
    `The folder ${folder} does not exist on the SFTP server.`,
  );
  expect(terminal.cause).toEqual({ kind: "sftp-folder-missing", path: folder });
  expect(terminal.nextStep).toContain("which folder to use");
  expect(terminal.exitCode).toBe(69);
});
