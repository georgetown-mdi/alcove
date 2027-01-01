import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { expect } from "vitest";
import { FileSyncConnection } from "@alcove/file-sync/fileSyncConnection";
import { sizedControlName } from "@alcove/file-sync/fileSyncNames";
import {
  ConnectionError,
  HostKeyRefusedError,
  TransportOperationStalledError,
  TransportWriteIndeterminateError,
} from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { withCapturedLogs } from "@alcove/untrusted-text/testing/capturedLogs";

import { SSH2SFTPClientAdapter } from "../../src/connection/ssh2SftpAdapter";
import { describeCliRun, startCli } from "../cliProcess";
import { inProcessOnly } from "../sftpBackendGate";
import { startInProcessSftpServer } from "../sftpServer";
import { serverAuth } from "../sftpServer/testContext";
import { waitFor } from "../support";

// A run whose server ends every session after a set time, without
// connection_per_poll: at the last session it may lose it starts to sign in for
// each look at the folder, and goes on
// (docs/spec/SFTP_SESSION_RECOVERY.md, "The switch to a session for each poll").
// A switched run looks at least four times within its inactivity limit, which is
// how these shorten its interval.

const TEST_TIMEOUT_MS = 150_000;
const SESSION_LIFETIME_MS = 1_500;

// One round of the matching rather than one for each key.
const SHORT_RUN = ["--linkage-strategy", "single-pass", "--event-stream"];

const CSV = "first_name,last_name,date_of_birth\n";

const failureOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => undefined,
    (error: unknown) => error,
  );

inProcessOnly(
  "alcove completes an exchange on a server that ends every session, with the partner late",
  async () => {
    const srv = await startInProcessSftpServer();
    const work = await fsp.mkdtemp(path.join(os.tmpdir(), "alcove-limit-"));
    const shared = path.join(srv.handle.backingDir, "limited");
    await fsp.mkdir(shared);
    const { host, port, usera, remoteRoot, hostKeyFingerprint } = srv.handle;
    await fsp.writeFile(
      path.join(work, "credential"),
      serverAuth(usera).password ?? "",
      { mode: 0o600 },
    );
    await fsp.writeFile(
      path.join(work, "one.csv"),
      `${CSV}Bob,Jones,1990-01-02\nAnn,Smith,1991-02-03\n`,
    );
    await fsp.writeFile(
      path.join(work, "two.csv"),
      `${CSV}Bob,Jones,1990-01-02\n`,
    );
    const party = (name: string, args: string[]) =>
      startCli({
        args: [...args, `${name}.csv`, name],
        cwd: work,
        timeoutMs: TEST_TIMEOUT_MS,
        eventStream: true,
      });
    srv.sessionControls.maxLifetimeMs = SESSION_LIFETIME_MS;
    const run = party("one", [
      "--server-host-key-fingerprint",
      hostKeyFingerprint,
      "--server-password",
      `@${path.join(work, "credential")}`,
      "--polling-frequency",
      "1s",
      "--inactivity-timeout",
      "10s",
      ...SHORT_RUN,
      `sftp://${usera.username}@${host}:${port}${remoteRoot}/limited`,
    ]);
    let partner: ReturnType<typeof party> | undefined;
    try {
      // Five sessions lost, which is more than the three a run may lose.
      await Promise.race([
        waitFor(() => srv.sessionControls.handshakeCount() > 5, {
          timeoutMs: 60_000,
          what: "the run signing in after its fifth lost session",
        }),
        run.finished.then((ended) => {
          throw new Error(describeCliRun("run", ended));
        }),
      ]);
      partner = party("two", [
        "--polling-frequency",
        "1s",
        ...SHORT_RUN,
        `file://${shared}`,
      ]);
      const finished = await run.finished;
      expect(finished.exitCode, describeCliRun("run", finished)).toBe(0);
      const other = await partner.finished;
      expect(other.exitCode, describeCliRun("partner", other)).toBe(0);

      const switched = (finished.fd3 ?? "")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter(({ source }) => source === "sessionPerPoll");
      expect(switched).toHaveLength(1);
      expect(switched[0].message).toContain("connection_per_poll");
      expect(finished.stderr.split(String(switched[0].message))).toHaveLength(
        2,
      );
    } finally {
      await run.stop();
      await partner?.stop();
      await srv.stop();
      await fsp.rm(work, { recursive: true, force: true });
    }
  },
  TEST_TIMEOUT_MS,
);

/** A run of one lost session at most that has lost it, in its message loop. */
async function switchedRun(pollingFrequency: number, stallDeadlineMs?: number) {
  const srv = await startInProcessSftpServer();
  const { host, port, usera, userb, remoteRoot } = srv.handle;
  const connectionFor = (
    party: typeof usera,
    maxReconnectAttempts: number,
  ) => ({
    channel: "sftp" as const,
    server: { host, port, ...serverAuth(party), path: remoteRoot },
    options: {
      inactivityTimeoutMs: 8_000,
      maxReconnectAttempts,
    },
  });
  const partner = new FileSyncConnection(new SSH2SFTPClientAdapter(), {
    verbose: -1,
    pollingFrequency,
  });
  const adapter = new SSH2SFTPClientAdapter({ stallDeadlineMs });
  const run = new FileSyncConnection(adapter, {
    verbose: -1,
    pollingFrequency,
  });
  const failures: unknown[] = [];
  partner.on("error", () => {});
  run.on("error", (error: unknown) => failures.push(error));
  await partner.open(connectionFor(userb, 3));
  await run.open(connectionFor(usera, 1));
  await Promise.all([
    partner.synchronize({ selectVersions: true }),
    run.synchronize({ selectVersions: true }),
  ]);
  run.start();
  srv.sessionControls.dropActiveAfterMs(1);
  await waitFor(() => adapter.switchedToSessionPerPoll(), {
    what: "the run switching at its one lost session",
  });
  return {
    srv,
    partner,
    adapter,
    run,
    failures,
    stop: async () => {
      await run.close().catch(() => {});
      await partner.close().catch(() => {});
      await srv.stop();
    },
  };
}

inProcessOnly(
  "a switched run signs in once for each look and once for each session lost",
  async () => {
    const { srv, partner, adapter, run, failures, stop } =
      await switchedRun(20);
    try {
      srv.sessionControls.resetHandshakeCount();
      srv.sessionControls.requests.reset();
      const lostBefore = adapter.sessionAccounting.losses.partner;
      const delivered: unknown[] = [];
      run.on("data", (message: unknown) => delivered.push(message));
      for (const message of ["one", "two", "three"])
        await partner.send({ message });
      await waitFor(() => delivered.length === 3, { timeoutMs: 30_000 });
      const signIns = srv.sessionControls.handshakeCount();
      const looks =
        srv.sessionControls.requests.read().receivedByOp["OPENDIR"] ?? 0;
      const lost = adapter.sessionAccounting.losses.partner - lostBefore;
      expect(signIns).toBeGreaterThan(1);
      expect(signIns).toBeLessThanOrEqual(looks + lost);
      expect(failures).toEqual([]);
    } finally {
      await stop();
    }
  },
  TEST_TIMEOUT_MS,
);

inProcessOnly.each([
  ["a refused sign-in", "refusal"],
  ["another host key", "rekey"],
] as const)(
  "%s after the switch ends the run with no further sign-in",
  async (_, how) => {
    const { srv, run, failures, stop } = await switchedRun(20);
    try {
      srv.refuseSignIns(how);
      const offeredBefore = srv.passwordsOffered();
      await waitFor(() => failures.length > 0, { timeoutMs: 30_000 });
      const offered = srv.passwordsOffered();
      expect(offered - offeredBefore).toBe(1);
      // Two looks' time at the shortened interval.
      await new Promise((waited) => setTimeout(waited, 4_000));
      await run.close();
      expect(srv.passwordsOffered()).toBe(offered);
      expect(failures.every((failure) => failure === failures[0])).toBe(true);
      if (how === "rekey") {
        expect(failures[0]).toBeInstanceOf(HostKeyRefusedError);
        expect(failureCauseOf(failures[0])?.kind).toBe("sftp-host-key-changed");
      } else
        expect(failureCauseOf(failures[0])?.kind).toBe("sftp-sign-in-refused");
    } finally {
      await stop();
    }
  },
  TEST_TIMEOUT_MS,
);

inProcessOnly.each([
  ["every session ends", "sftp-sessions-cut-off"],
  ["the next sign-in is refused", "sftp-sign-in-refused"],
] as const)(
  "a run ends after one more sign-in where %s from its first hello read on",
  async (_, kind) => {
    const srv = await startInProcessSftpServer();
    const { host, port, usera, remoteRoot, backingDir } = srv.handle;
    const hello = JSON.stringify({
      locklessRendezvous: false,
      retainFiles: false,
    });
    await fsp.writeFile(
      path.join(backingDir, sizedControlName("partner", "hello", hello.length)),
      hello,
    );
    const adapter = new SSH2SFTPClientAdapter();
    const run = new FileSyncConnection(adapter, {
      verbose: -1,
      pollingFrequency: 100,
    });
    run.on("error", () => {});
    try {
      await run.open({
        channel: "sftp",
        server: { host, port, ...serverAuth(usera), path: remoteRoot },
        options: { inactivityTimeoutMs: 60_000, maxReconnectAttempts: 1 },
      });
      const get = adapter.get.bind(adapter);
      let reads = 0;
      adapter.get = (...args) => {
        reads += 1;
        srv.sessionControls.maxOps = 1;
        if (kind === "sftp-sign-in-refused") srv.refuseSignIns();
        return get(...args);
      };
      const offeredBefore = srv.passwordsOffered();
      const [failure] = await withCapturedLogs(() =>
        failureOf(run.synchronize()),
      );
      expect(failureCauseOf(failure)?.kind).toBe(kind);
      expect(reads).toBe(1);
      expect(srv.passwordsOffered() - offeredBefore).toBe(1);
    } finally {
      await run.close().catch(() => {});
      await srv.stop();
    }
  },
  TEST_TIMEOUT_MS,
);

inProcessOnly.each([[1], [3]])(
  "a file that outlasts every session ends a run allowed %i lost sessions with the cause that names the server's limit",
  async (maxReconnectAttempts) => {
    const srv = await startInProcessSftpServer();
    const adapter = new SSH2SFTPClientAdapter();
    const { host, port, usera, remoteRoot, backingDir } = srv.handle;
    await fsp.writeFile(path.join(backingDir, "large"), Buffer.alloc(1 << 20));
    try {
      await adapter.connect({
        host,
        port,
        ...serverAuth(usera),
        maxReconnectAttempts,
      });
      // A read of the file takes more requests than any one session is given.
      srv.sessionControls.maxOps = 4;
      const signInsBefore = srv.sessionControls.handshakeCount();
      const [failure] = await withCapturedLogs(() =>
        failureOf(adapter.get(`${remoteRoot}/large`, { maxBytes: 1 << 21 })),
      );
      expect(failureCauseOf(failure)).toEqual({
        kind: "sftp-sessions-cut-off",
      });
      expect(String(failure)).not.toContain("connection-per-poll");
      expect(srv.sessionControls.handshakeCount() - signInsBefore).toBe(1);
    } finally {
      await adapter.end().catch(() => {});
      await srv.stop();
    }
  },
  TEST_TIMEOUT_MS,
);

inProcessOnly(
  "a message whose rename is cut off twice is unconfirmed, and its number is not used again",
  async () => {
    const { srv, run, stop } = await switchedRun(20);
    const tear = srv.sessionControls.renameTear;
    try {
      // The first rename does nothing; the repeat lands, and the message is
      // taken before its reply.
      tear.tearBeforeRenameLands = true;
      tear.tearAfterRenameLands = true;
      tear.consumeDestinationAtTear = true;
      const [failure] = await withCapturedLogs(() =>
        failureOf(run.send({ message: "one" })),
      );
      expect(tear.tearAfterRenameLands).toBe(false);
      expect(failure).toBeInstanceOf(TransportWriteIndeterminateError);
      expect(failureCauseOf(failure)).toEqual({
        kind: "message-write-unconfirmed",
        failure: "rename-unconfirmed",
      });
      const unconfirmed = (failure as Error).cause as Error;
      expect(failureCauseOf(unconfirmed.cause)).toEqual({
        kind: "sftp-sessions-cut-off",
      });
      expect(
        failureCauseOf(await failureOf(run.send({ message: "two" }))),
      ).toEqual({
        kind: "message-write-unconfirmed",
        failure: "sequence-spent",
        seq: 0,
      });
    } finally {
      tear.reset();
      await stop();
    }
  },
  TEST_TIMEOUT_MS,
);

inProcessOnly(
  "a message whose rename is cut off twice over lines held open ends as a stall, and its number is not used again",
  async () => {
    const { srv, adapter, run, stop } = await switchedRun(20, 700);
    const { renameTear: tear } = srv.sessionControls;
    try {
      srv.sessionControls.withholdCloseOnDisconnect = true;
      const released = adapter.releasedBoundaryCount;
      await waitFor(() => adapter.releasedBoundaryCount > released, {
        what: "the run letting its session go",
      });
      tear.tearBeforeRenameLands = true;
      tear.tearAfterRenameLands = true;
      tear.consumeDestinationAtTear = true;
      const [failure] = await withCapturedLogs(() =>
        failureOf(run.send({ message: "one" })),
      );
      expect(tear.tearAfterRenameLands).toBe(false);
      expect(failure).toBeInstanceOf(TransportOperationStalledError);

      srv.sessionControls.stopWithholdingCloses();
      expect(
        failureCauseOf(await failureOf(run.send({ message: "two" }))),
      ).toEqual({
        kind: "message-write-unconfirmed",
        failure: "sequence-spent",
        seq: 0,
      });
    } finally {
      tear.reset();
      srv.sessionControls.stopWithholdingCloses();
      await stop();
    }
  },
  TEST_TIMEOUT_MS,
);

inProcessOnly(
  "a message whose rename is cut off by a server then out of reach names the server, and its number is not used again",
  async () => {
    const { srv, run, stop } = await switchedRun(20);
    try {
      srv.inject.withholdOn = "RENAME";
      const received = srv.inject.renamesReceived;
      const [failure] = await withCapturedLogs(async () => {
        const sending = failureOf(run.send({ message: "one" }));
        await waitFor(() => srv.inject.renamesReceived > received, {
          what: "the rename request",
        });
        await srv.stop();
        return sending;
      });
      expect(failure).toBeInstanceOf(ConnectionError);
      expect(String(failure)).toContain("The server could not be reached");
      expect(
        failureCauseOf(await failureOf(run.send({ message: "two" }))),
      ).toEqual({
        kind: "message-write-unconfirmed",
        failure: "sequence-spent",
        seq: 0,
      });
    } finally {
      await stop();
    }
  },
  TEST_TIMEOUT_MS,
);
