import fsp from "node:fs/promises";
import path from "node:path";
import { generateKeyPairSync } from "node:crypto";
import type { AddressInfo } from "node:net";

import ssh2 from "ssh2";
import { FileSyncConnection } from "@alcove/file-sync/fileSyncConnection";
import { HostKeyRefusedError } from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { withCapturedLogs } from "@alcove/untrusted-text/testing/capturedLogs";
import { expect } from "vitest";

import { SSH2SFTPClientAdapter } from "../../src/connection/ssh2SftpAdapter";
import { inProcessOnly } from "../sftpBackendGate";
import { startInProcessSftpServer } from "../sftpServer";
import { waitFor } from "../support";
import { serverAuth } from "../sftpServer/testContext";

// How often a run offers a password the server refuses, by the server's own
// count: once, whatever the reconnect setting, wherever in the run the refusal
// comes, teardown included, and whether the server states it, just closes the
// connection, or changes its host key before answering. A real sshd's drop is
// in droppedSignIn.test.ts. Only the in-process backend counts the passwords and
// can start refusing one it had taken. The whole command against either backend
// is in sftpFailureCauses.test.ts.

const TEST_TIMEOUT_MS = 60_000;

const POLL_INTERVAL_MS = 20;

const failureOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => undefined,
    (error: unknown) => error,
  );

const OFFERED = { username: "usera", credential: "password" } as const;

// The cause of a refused host key is `@alcove/file-sync`'s, which an adapter
// dialed directly is not given.
const ANSWERS = [
  [
    "refuses",
    "refusal",
    { kind: "sftp-sign-in-refused", ...OFFERED },
    "refused the password",
  ],
  [
    "closes the connection on",
    "drop",
    { kind: "sftp-sign-in-unfinished", ...OFFERED },
    "The connection to the SFTP server ended during the sign-in",
  ],
  [
    "changes its host key on",
    "rekey",
    undefined,
    "Host denied (verification failed)",
  ],
] as const;

/** A verifier that pins the first host key it is shown. */
function pinningFirstKey(): (key: Buffer) => boolean {
  let pinned: Buffer | undefined;
  return (key) => (pinned ??= key).equals(key);
}

inProcessOnly.each(ANSWERS)(
  "a run's first connection offers a password the server %s once",
  async (_, how, cause, report) => {
    const srv = await startInProcessSftpServer();
    srv.refuseSignIns(how);
    const adapter = new SSH2SFTPClientAdapter();
    try {
      const { host, port } = srv.handle;
      const options = {
        host,
        port,
        username: "usera",
        password: "wrong-password-value",
        hostVerifier: pinningFirstKey(),
        maxReconnectAttempts: 3,
      };
      const failure = await failureOf(adapter.connect(options));
      expect(String(failure)).toContain(report);
      expect(failureCauseOf(failure)).toEqual(cause);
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
  "a password the server never answers is offered once",
  async () => {
    const srv = await startInProcessSftpServer();
    srv.refuseSignIns("silence");
    const adapter = new SSH2SFTPClientAdapter();
    try {
      const failure = await failureOf(
        adapter.connect({
          host: srv.handle.host,
          port: srv.handle.port,
          username: "usera",
          password: "wrong-password-value",
          readyTimeout: 1_000,
          maxReconnectAttempts: 3,
        }),
      );
      expect(failureCauseOf(failure)).toEqual({
        kind: "sftp-sign-in-unfinished",
        username: "usera",
        credential: "password",
        timedOutMs: 1_000,
      });
      expect(srv.passwordsOffered()).toBe(1);
    } finally {
      await adapter.end().catch(() => {});
      await srv.stop();
    }
  },
  TEST_TIMEOUT_MS,
);

/** An RSA private key cut short, as a damaged key file is: its public half still
 * reads, and signing with it fails. */
function privateKeyThatCannotSign(): string {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs1", format: "der" },
    publicKeyEncoding: { type: "spki", format: "der" },
  });
  const lines = privateKey
    .subarray(0, -40)
    .toString("base64")
    .replace(/.{64}/g, "$&\n");
  const label = "RSA PRIVATE KEY";
  return `-----BEGIN ${label}-----\n${lines}\n-----END ${label}-----\n`;
}

inProcessOnly(
  "a refused password beside a key that cannot sign is offered once",
  async () => {
    const hostKey = ssh2.utils.generateKeyPairSync("ecdsa", { bits: 256 });
    let connections = 0;
    let passwordsOffered = 0;
    const server = new ssh2.Server(
      { hostKeys: [hostKey.private] },
      (client) => {
        connections += 1;
        client.on("error", () => {});
        client.on("authentication", (ctx) => {
          if (ctx.method === "password") passwordsOffered += 1;
          if (ctx.method === "publickey" && !ctx.signature) ctx.accept();
          else ctx.reject(["password", "publickey"]);
        });
      },
    );
    await new Promise<void>((listening) => {
      server.listen(0, "127.0.0.1", () => listening());
    });
    const adapter = new SSH2SFTPClientAdapter();
    try {
      const options = {
        host: "127.0.0.1",
        port: (server.address() as AddressInfo).port,
        username: "usera",
        password: "wrong-password-value",
        privateKey: privateKeyThatCannotSign(),
        maxReconnectAttempts: 3,
      };
      const failure = await failureOf(adapter.connect(options));
      expect(failure).toMatchObject({
        message: expect.stringContaining("Error signing data with key"),
      });
      expect(failureCauseOf(failure)).toBeUndefined();
      expect(await failureOf(adapter.connect(options))).toBe(failure);
      expect({ connections, passwordsOffered }).toEqual({
        connections: 1,
        passwordsOffered: 1,
      });
    } finally {
      await adapter.end().catch(() => {});
      await new Promise<void>((closed) => server.close(() => closed()));
    }
  },
  TEST_TIMEOUT_MS,
);

inProcessOnly.each(ANSWERS)(
  "a reconnection after a lost session offers a password the server %s once",
  async (_, how, cause, report) => {
    const srv = await startInProcessSftpServer();
    const adapter = new SSH2SFTPClientAdapter();
    try {
      const { host, port, usera, remoteRoot } = srv.handle;
      await adapter.connect({
        host,
        port,
        ...serverAuth(usera),
        hostVerifier: pinningFirstKey(),
        maxReconnectAttempts: 3,
      });
      expect(srv.passwordsOffered()).toBe(1);
      srv.refuseSignIns(how);
      srv.sessionControls.dropActiveAfterOps(1);
      const failure = await failureOf(
        (async () => {
          for (;;) await adapter.list(remoteRoot);
        })(),
      );
      expect(String(failure)).toContain(report);
      expect(failureCauseOf(failure)).toEqual(cause);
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

inProcessOnly.each(ANSWERS)(
  "a connection_per_poll run ends at the first poll whose sign-in the server %s",
  async (_, how, cause, report) => {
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
      srv.refuseSignIns(how);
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
      if (how === "rekey") {
        expect(failures[0]).toBeInstanceOf(HostKeyRefusedError);
        expect(failureCauseOf(failures[0])?.kind).toBe("sftp-host-key-changed");
      } else {
        expect(String(failures[0])).toContain(report);
        expect(failureCauseOf(failures[0])).toEqual(cause);
      }
    } finally {
      await run.close().catch(() => {});
      await partner.close().catch(() => {});
      await srv.stop();
    }
  },
  TEST_TIMEOUT_MS,
);
