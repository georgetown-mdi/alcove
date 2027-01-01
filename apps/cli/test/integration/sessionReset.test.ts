import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";
import {
  HostKeyRefusedError,
  TransportWriteIndeterminateError,
  UsageError,
} from "@alcove/errors/errors";
import { FILE_HEAD_BYTES } from "@alcove/file-sync/sftpOperationRecovery";
import { withCapturedLogs } from "@alcove/untrusted-text/testing/capturedLogs";

import { SSH2SFTPClientAdapter } from "../../src/connection/ssh2SftpAdapter";
import { startInProcessSftpServer } from "../sftpServer";
import type { InProcessSftpServer } from "../sftpServer/types";
import { inProcessOnly } from "../sftpBackendGate";
import { connectParty, type ConnectedParty } from "../sftpServer/connectParty";
import {
  startResettingRelay,
  type ResettingRelay,
} from "../sftpServer/resettingRelay";
import { sftpServer } from "../sftpServer/testContext";
import { waitFor } from "../support";

// A connection reset (TCP RST) under an operation, where
// inflightDropRecovery.test.ts closes it: ssh2 reports the two differently
// (docs/spec/SFTP_SESSION_RECOVERY.md, "What is re-dialed, and what stays
// terminal"). The reset is made in a TCP relay in front of the suite's server,
// at a point the file system shows, so the in-process server and a native sshd
// are driven the same way.

vi.setConfig({ testTimeout: 60_000 });

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface RelayedParty extends ConnectedParty {
  relay: ResettingRelay;
}

interface PartyOptions {
  ephemeralSessions?: boolean;
  maxReconnectAttempts?: number;
}

async function connectThroughRelay(
  { ephemeralSessions = false, maxReconnectAttempts = 3 }: PartyOptions = {},
  server = sftpServer(),
): Promise<RelayedParty> {
  const relay = await startResettingRelay(server);
  cleanups.push(relay.stop);
  const party = await connectParty(relay.handle, {
    dirPrefix: "session-reset-",
    adapter: new SSH2SFTPClientAdapter({ verbosity: -1, ephemeralSessions }),
    maxReconnectAttempts,
    quietOpen: true,
  });
  cleanups.push(party.stop);
  expect(relay.connections()).toBe(1);
  return { ...party, relay };
}

const quietly = <T>(run: () => Promise<T>): Promise<T> =>
  withCapturedLogs(run, () => true).then(([result]) => result);

const failureOf = (run: () => Promise<unknown>): Promise<unknown> =>
  quietly(() =>
    run().then(
      () => undefined,
      (error: unknown) => error,
    ),
  );

/** The one reset happened, cost one connection, and left none open beside it. */
function expectOneReconnect({ adapter, relay }: RelayedParty): void {
  expect(relay.resetPending()).toBe(false);
  expect(relay.connections()).toBe(2);
  expect(relay.openConnections()).toBe(1);
  expect(adapter.midExchangeReconnectCount).toBe(1);
  expect(adapter.connectRetryCount).toBe(0);
}

const WRITE = { flags: "w", encoding: null } as const;
const READ_CAP = { maxBytes: 64 * 1024 * 1024 };

const message = (seq: number, bytes = 200): Buffer =>
  Buffer.concat([Buffer.of(1, 0, 0, seq), Buffer.alloc(bytes, 7)]);

// No two nearby blocks are alike, so a block lost or misplaced shows.
const LARGE = Buffer.from(
  Uint8Array.from({ length: 4 * 1024 * 1024 }, (_, index) => index % 251),
);
const FINAL_NAME = "own-204.json";
const TEMP_NAME = "temp-3b1f5d0e-6a4c-4f2e-9d8b-7c6a5e4f3d2c.tmp";

const sizeOf = (file: string): number | undefined =>
  fs.statSync(file, { throwIfNoEntry: false })?.size;

describe.each([
  { mode: "one session held", ephemeralSessions: false },
  { mode: "a session per poll", ephemeralSessions: true },
])("a reset with $mode", ({ ephemeralSessions }) => {
  const connect = (): Promise<RelayedParty> =>
    connectThroughRelay({ ephemeralSessions });

  test.each(["before the request", "before the reply"])(
    "%s of an exists is recovered",
    async (moment) => {
      for (const there of [true, false]) {
        const party = await connect();
        if (there) fs.writeFileSync(path.join(party.localDir, "a"), "a");
        if (moment === "before the request") party.relay.resetBeforeRequest();
        else party.relay.resetBeforeReply(() => true);
        expect(
          await quietly(() => party.adapter.exists(`${party.remote}/a`)),
        ).toBe(there);
        expectOneReconnect(party);
      }
    },
  );

  test.each([
    { moment: "before the request", pieces: 0 },
    { moment: "before the first reply", pieces: 1 },
    { moment: "in the middle of the file", pieces: 20 },
  ])("$moment of a get is recovered", async ({ pieces }) => {
    const party = await connect();
    fs.writeFileSync(path.join(party.localDir, "a"), LARGE);
    let seen = 0;
    if (pieces === 0) party.relay.resetBeforeRequest();
    else party.relay.resetBeforeReply(() => ++seen === pieces);
    const read = await quietly(() =>
      party.adapter.get(`${party.remote}/a`, READ_CAP),
    );
    expect(read.equals(LARGE)).toBe(true);
    expectOneReconnect(party);
  });

  test("before the server had a delete removes the message that was read", async () => {
    const party = await connect();
    const file = path.join(party.localDir, "partner-204.json");
    const remoteFile = `${party.remote}/partner-204.json`;
    fs.writeFileSync(file, message(4));
    await party.adapter.get(remoteFile, READ_CAP);
    party.relay.resetBeforeRequest();
    await quietly(() => party.adapter.delete(remoteFile));
    expectOneReconnect(party);
    expect(fs.existsSync(file)).toBe(false);
  });

  test("after a delete leaves the partner's next message of the same name", async () => {
    const party = await connect();
    const file = path.join(party.localDir, "partner-204.json");
    const remoteFile = `${party.remote}/partner-204.json`;
    fs.writeFileSync(file, message(4));
    await party.adapter.get(remoteFile, READ_CAP);
    party.relay.resetBeforeReply(() => {
      if (fs.existsSync(file)) return false;
      fs.writeFileSync(file, message(5));
      return true;
    });
    await quietly(() => party.adapter.delete(remoteFile));
    expectOneReconnect(party);
    expect(fs.readFileSync(file)).toEqual(message(5));
    expect(message(4).subarray(0, FILE_HEAD_BYTES)).not.toEqual(
      message(5).subarray(0, FILE_HEAD_BYTES),
    );
  });

  test("before the server had a rename moves the file", async () => {
    const party = await connect();
    const [from, to] = [TEMP_NAME, FINAL_NAME];
    fs.writeFileSync(path.join(party.localDir, from), message(4));
    party.relay.resetBeforeRequest();
    await quietly(() =>
      party.adapter.rename(`${party.remote}/${from}`, `${party.remote}/${to}`),
    );
    expectOneReconnect(party);
    expect(fs.readdirSync(party.localDir)).toEqual([to]);
  });

  test.each([
    { then: "is done where the file is still there", taken: false },
    { then: "is undetermined where the partner took it", taken: true },
  ])("after a rename $then", async ({ taken }) => {
    const party = await connect();
    const from = path.join(party.localDir, TEMP_NAME);
    const to = path.join(party.localDir, FINAL_NAME);
    fs.writeFileSync(from, message(4));
    party.relay.resetBeforeReply(() => {
      if (!fs.existsSync(to)) return false;
      if (taken) fs.rmSync(to);
      return true;
    });
    const failure = await failureOf(() =>
      party.adapter.rename(
        `${party.remote}/${TEMP_NAME}`,
        `${party.remote}/${FINAL_NAME}`,
      ),
    );
    expectOneReconnect(party);
    if (taken) expect(failure).toBeInstanceOf(TransportWriteIndeterminateError);
    else expect(failure).toBeUndefined();
    expect(fs.readdirSync(party.localDir)).toEqual(taken ? [] : [FINAL_NAME]);
  });

  test.each([
    { name: TEMP_NAME, moment: "before the server had it" },
    { name: TEMP_NAME, moment: "part way" },
    { name: TEMP_NAME, moment: "with every byte written" },
    { name: FINAL_NAME, moment: "part way" },
    { name: FINAL_NAME, moment: "with every byte written" },
  ])("$moment, a put to $name ends complete", async ({ name, moment }) => {
    const party = await connect();
    const file = path.join(party.localDir, name);
    if (moment === "before the server had it") party.relay.resetBeforeRequest();
    else
      party.relay.resetBeforeReply(() => {
        const size = sizeOf(file) ?? 0;
        return moment === "part way"
          ? size > 0 && size < LARGE.length
          : size === LARGE.length;
      });
    await quietly(() =>
      party.adapter.put(LARGE, `${party.remote}/${name}`, WRITE),
    );
    expectOneReconnect(party);
    expect(fs.readFileSync(file).equals(LARGE)).toBe(true);
  });

  test("a put the partner took after the reset is undetermined, not repeated", async () => {
    const party = await connect();
    const file = path.join(party.localDir, FINAL_NAME);
    party.relay.resetBeforeReply(() => {
      if (sizeOf(file) !== LARGE.length) return false;
      fs.rmSync(file);
      return true;
    });
    const failure = await failureOf(() =>
      party.adapter.put(LARGE, `${party.remote}/${FINAL_NAME}`, WRITE),
    );
    expectOneReconnect(party);
    expect(failure).toBeInstanceOf(TransportWriteIndeterminateError);
    expect(fs.existsSync(file)).toBe(false);
  });

  test("during a list or an exclusive create is recovered", async () => {
    const listing = await connect();
    fs.writeFileSync(path.join(listing.localDir, "a"), "a");
    listing.relay.resetBeforeReply(() => true);
    const entries = await quietly(() => listing.adapter.list(listing.remote));
    expect(entries.map(({ name }) => name)).toEqual(["a"]);
    expectOneReconnect(listing);

    const creating = await connect();
    const file = path.join(creating.localDir, "lock");
    creating.relay.resetBeforeReply(() => fs.existsSync(file));
    await quietly(() =>
      creating.adapter.createExclusive(`${creating.remote}/lock`),
    );
    expectOneReconnect(creating);
  });

  // A cleanup delete never reconnects, so whatever follows it has to, a poll's
  // own reconnect included.
  test("under a cleanup delete leaves the next operation to reconnect", async () => {
    for (const next of ["exists", "ensureConnected"] as const) {
      const party = await connect();
      const { adapter, relay, remote } = party;
      relay.resetBeforeReply(() => true);
      await quietly(async () => {
        await adapter.safeDelete(`${remote}/a`);
        if (next === "ensureConnected") await adapter.ensureConnected();
        expect(await adapter.exists(`${remote}/a`)).toBe(false);
      });
      expectOneReconnect(party);
    }
  });

  test("under several operations at once costs one reconnect", async () => {
    const party = await connect();
    const names = Array.from({ length: 8 }, (_, index) => `m-${index}`);
    for (const name of names)
      fs.writeFileSync(path.join(party.localDir, name), name);
    party.relay.resetBeforeReply(() => true);
    const { adapter, remote } = party;
    await quietly(() =>
      Promise.all([
        ...names.map((name) => adapter.delete(`${remote}/${name}`)),
        adapter.exists(`${remote}/none`),
        adapter.list(remote),
      ]),
    );
    expectOneReconnect(party);
    expect(fs.readdirSync(party.localDir)).toEqual([]);
  });

  test("of both parties loses no message and delivers none twice", async () => {
    const receiver = await connectThroughRelay({
      ephemeralSessions,
      maxReconnectAttempts: 10,
    });
    const relay = await startResettingRelay(sftpServer());
    cleanups.push(relay.stop);
    const sender = await connectParty(relay.handle, {
      dirPrefix: "session-reset-unused-",
      adapter: new SSH2SFTPClientAdapter({ verbosity: -1, ephemeralSessions }),
      maxReconnectAttempts: 10,
      quietOpen: true,
      remote: receiver.remote,
    });
    cleanups.push(sender.stop);
    await quietly(() =>
      Promise.all([receiver.conn.synchronize(), sender.conn.synchronize()]),
    );

    const received: unknown[] = [];
    receiver.conn.on("data", (data: unknown) => received.push(data));
    /** Run one of `setUp` ahead of each call of `operation`, in turn. */
    const resetDuring = (
      adapter: SSH2SFTPClientAdapter,
      operation: "get" | "put" | "delete" | "rename",
      setUp: Array<(remoteFile: string) => void>,
    ): void => {
      const run = adapter[operation].bind(adapter) as (
        ...args: unknown[]
      ) => Promise<never>;
      (adapter as unknown as Record<string, unknown>)[operation] = (
        ...args: unknown[]
      ) => {
        setUp.shift()?.(args[operation === "put" ? 1 : 0] as string);
        return run(...args);
      };
    };
    const isGone = (remoteFile: string) => () =>
      !fs.existsSync(
        path.join(receiver.localDir, path.posix.basename(remoteFile)),
      );
    resetDuring(receiver.adapter, "get", [
      () => receiver.relay.resetBeforeReply(() => true),
    ]);
    resetDuring(receiver.adapter, "delete", [
      (remoteFile) => receiver.relay.resetBeforeReply(isGone(remoteFile)),
      () => receiver.relay.resetBeforeRequest(),
    ]);
    resetDuring(sender.adapter, "put", [
      () => relay.resetBeforeReply(() => true),
    ]);
    resetDuring(sender.adapter, "rename", [
      () => relay.resetBeforeRequest(),
      () => relay.resetBeforeRequest(),
    ]);

    const numbers = [1, 2, 3, 4];
    await quietly(async () => {
      receiver.conn.start();
      for (const number of numbers) await sender.conn.send({ number });
      await waitFor(() => received.length >= numbers.length, {
        timeoutMs: 30_000,
        what: "every message",
      });
      // The last message's delete follows its delivery.
      await waitFor(() => receiver.adapter.midExchangeReconnectCount >= 3, {
        timeoutMs: 30_000,
        what: "the receiver's third reconnect",
      });
    });
    receiver.conn.stop();
    expect(received).toEqual(numbers.map((number) => ({ number })));
    expect(receiver.adapter.midExchangeReconnectCount).toBe(3);
    expect(sender.adapter.midExchangeReconnectCount).toBe(3);
  });
});

/** Both are ahead of any sign-in, so the dial is tried again. */
const RESETS_WHILE_DIALING = [
  { at: "before the server answers", afterBytes: 0 },
  { at: "in the key exchange", afterBytes: 100 },
];

test.each(RESETS_WHILE_DIALING)(
  "a reconnect reset $at is one failed attempt",
  async ({ afterBytes }) => {
    const party = await connectThroughRelay({ maxReconnectAttempts: 2 });
    party.relay.resetBeforeReply(() => true);
    party.relay.resetNextConnections(2, afterBytes);
    expect(await quietly(() => party.adapter.exists(`${party.remote}/a`))).toBe(
      false,
    );
    expect(party.relay.connections()).toBe(1 + 3);
    expect(party.relay.openConnections()).toBe(1);
    expect(party.adapter.midExchangeReconnectCount).toBe(1);
    expect(party.adapter.connectRetryCount).toBe(2);
  },
);

test.each(RESETS_WHILE_DIALING)(
  "reconnects that are all reset $at end at the limit",
  async ({ afterBytes }) => {
    const party = await connectThroughRelay({ maxReconnectAttempts: 2 });
    party.relay.resetBeforeReply(() => true);
    party.relay.resetNextConnections(1000, afterBytes);
    const failure = await failureOf(() =>
      party.adapter.exists(`${party.remote}/a`),
    );
    expect(failure).toBeInstanceOf(Error);
    // The one connection past the limit is no dial: it reads what answers at
    // the address and offers no credential (sftpPeerIdentification.ts).
    expect(party.relay.connections()).toBe(1 + 3 + 1);
    await waitFor(() => party.relay.openConnections() === 0);
    expect(party.adapter.midExchangeReconnectCount).toBe(1);
    expect(party.adapter.connectRetryCount).toBe(2);
  },
);

test("sessions reset one after another end at the limit", async () => {
  const party = await connectThroughRelay({ maxReconnectAttempts: 2 });
  const exists = () => party.adapter.exists(`${party.remote}/a`);
  for (let lost = 1; lost <= 2; lost += 1) {
    party.relay.resetBeforeReply(() => true);
    expect(await quietly(exists)).toBe(false);
  }
  party.relay.resetBeforeReply(() => true);
  const failure = await failureOf(exists);
  expect(failure).toBeInstanceOf(UsageError);
  expect((failure as Error).message).toContain("max_reconnect_attempts=2");
  expect(party.relay.connections()).toBe(1 + 2);
});

async function ownServer(): Promise<InProcessSftpServer> {
  const server = await startInProcessSftpServer();
  cleanups.push(() => server.stop());
  return server;
}

inProcessOnly(
  "a sign-in refused on the reconnect after a reset ends the run at once",
  async () => {
    const server = await ownServer();
    const party = await connectThroughRelay({}, server.handle);
    server.refuseSignIns();
    const offered = server.passwordsOffered();
    party.relay.resetBeforeReply(() => true);
    const exists = () => party.adapter.exists(`${party.remote}/a`);
    const failure = await failureOf(exists);
    expect((failure as Error).message).toContain("refused the password");
    expect(await failureOf(exists)).toBeInstanceOf(Error);
    expect(party.relay.connections()).toBe(2);
    expect(server.passwordsOffered()).toBe(offered + 1);
  },
);

inProcessOnly(
  "another host key on the reconnect after a reset ends the run at once",
  async () => {
    const party = await connectThroughRelay({}, (await ownServer()).handle);
    const other = await ownServer();
    party.relay.forwardTo(other.handle);
    party.relay.resetBeforeReply(() => true);
    const exists = () => party.adapter.exists(`${party.remote}/a`);
    const failure = await failureOf(exists);
    expect(failure).toBeInstanceOf(HostKeyRefusedError);
    expect(await failureOf(exists)).toBe(failure);
    expect(party.relay.connections()).toBe(2);
    await other.acceptedConnectionsClosed();
    expect(other.authenticationEvents()).toBe(0);
  },
);
