import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { AddressInfo, Socket } from "node:net";

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ConnectionError } from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { REFUSED_LOOPBACK_PORT } from "@alcove/testkit/refusedPort";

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
  password,
  folder = remotePath(srv, NS),
  extra = [],
}: {
  host?: string;
  port?: number;
  password?: string;
  folder?: string;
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
      srv.hostKeyFingerprint,
      secret === undefined ? "--server-private-key" : "--server-password",
      `@${credential}`,
      "--max-reconnect-attempts",
      "0",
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

test("a refused password names the user, and never the password", async () => {
  const finished = await run({ password: WRONG_PASSWORD });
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
