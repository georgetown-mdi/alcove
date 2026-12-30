import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import logLibrary from "loglevel";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { prepareForExchange } from "@alcove/exchange/exchange";
import { deriveHistoryVerifier } from "@alcove/session/rotationHistory";
import { deriveRendezvousPeerId } from "@alcove/webrtc/rendezvous";
import { setDiagnosticSink, setLogLevel } from "@alcove/untrusted-text/logger";
import { withCapturedLogs } from "@alcove/untrusted-text/testing/capturedLogs";

import { ID_TAKEN_MESSAGE } from "../../../src/connection/webrtc/brokerClient";
import { ID_HELD_NOTICE } from "../../../src/connection/webrtc/weriftPeer";
import { loadKeyFile, saveKeyFile } from "../../../src/keyFile";
import { runProtocol } from "../../../src/protocol";
import {
  denyDirectoryWrites,
  restoreDirectoryWrites,
} from "../../directoryWriteAccess";
import { snapshotDiagnosticSinkAndLevel } from "../../loggingTestSupport";
import { startBrokerProcess } from "../../signaling/brokerProcess";
import { firstNameTerms } from "../../support";
import { startRefusingStunServer } from "./refusingStunServer";

import type { KeyFile } from "../../../src/keyFile";
import type { EventStreamEmitter } from "../../../src/eventStream";
import type { BrokerProcess } from "../../signaling/brokerProcess";
import type { RefusingStunServer } from "./refusingStunServer";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { PreparedExchange } from "@alcove/exchange/exchange";
import { fileKeyStore, type KeyStore } from "../../../src/keyStore";

/**
 * The run after one cut between the two saves of a rotation, over WebRTC: two
 * real CLI parties run a whole exchange through `runProtocol`, meeting through
 * the repository's broker, from the key files such a cut leaves. The acceptor,
 * the side that saved first, holds the next secret and the one before it; the
 * inviter holds the one before it alone, and derives its rendezvous id from it
 * (docs/spec/KEY_EXCHANGE.md, "WebRTC rendezvous peer-id derivation").
 */

snapshotDiagnosticSinkAndLevel();

const linkageColumn: Metadata[number] = {
  name: "first_name",
  type: "first_name",
  role: "linkage",
  isPayload: false,
};

function prepared(identity: string, names: string[]): PreparedExchange {
  return prepareForExchange(
    {
      metadata: [linkageColumn],
      linkageTerms: { ...firstNameTerms, identity },
    },
    identity,
    names.map((first_name) => ({ first_name })),
    ["first_name"],
  );
}

const AHEAD_WARNING_START =
  "The last run stopped before your partner saved the new shared secret";
const BEHIND_WARNING_START =
  "Your partner still had the shared secret from before your last run";

let stun: RefusingStunServer;
let broker: BrokerProcess;
let work: string;

beforeAll(async () => {
  stun = await startRefusingStunServer();
  broker = await startBrokerProcess();
}, 60_000);

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-webrtc-heal-"));
});

afterEach(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

afterAll(async () => {
  await broker?.stop();
  await stun?.stop();
});

type Role = "inviter" | "acceptor";

function recordingEmitter(sink: Array<[string, string]>): EventStreamEmitter {
  return new Proxy({} as EventStreamEmitter, {
    get: (_target, name) =>
      name === "warning"
        ? (source: string, message: string) => sink.push([source, message])
        : () => {},
  });
}

/**
 * The key file at `keyFilePath`, whose removal of the previous secret runs
 * with its directory closed to writes. The removal is synchronous, so nothing
 * else the runs write meets the closed directory.
 */
function keyStoreFailingRemoval(keyFilePath: string): KeyStore {
  const store = fileKeyStore(keyFilePath);
  const failing: KeyStore = {
    ...store,
    preflight: () => failing,
    dropPreviousSecret: (sharedSecret) => {
      denyDirectoryWrites(work);
      try {
        return store.dropPreviousSecret(sharedSecret);
      } finally {
        restoreDirectoryWrites(work);
      }
    },
  };
  return failing;
}

/** Run one party on the secrets `keyFile` holds, from the key file at `keyFilePath`. */
function runParty(
  role: Role,
  keyFilePath: string,
  keyFile: KeyFile,
  options: {
    name?: string;
    storeFor?: (keyFilePath: string) => KeyStore;
    peerTimeoutMs?: number;
    emitted?: Array<[string, string]>;
  } = {},
): Promise<unknown> {
  const { name = role, storeFor = fileKeyStore } = options;
  return runProtocol({
    connection: {
      channel: "webrtc",
      server: {
        host: "127.0.0.1",
        port: broker.port,
        path: broker.path,
        key: broker.key,
        secure: false,
      },
      role,
      stun: stun.iceServers.map((server) => String(server.urls)),
      options: {
        peerTimeoutMs: options.peerTimeoutMs ?? 60_000,
        inactivityTimeoutMs: 60_000,
      },
    },
    auth: {
      sharedSecret: keyFile.sharedSecret,
      keyStore: storeFor(keyFilePath),
      previousSharedSecret: keyFile.previousSharedSecret,
      rotationHistory: keyFile.rotationHistory,
    },
    prepared:
      role === "inviter"
        ? prepared("Inviter", ["Bob", "Carol"])
        : prepared("Acceptor", ["Bob", "Dave"]),
    output: path.join(work, `${name}-out`),
    verbosity: -1,
    loggerName: `webrtc-heal-${name}`,
    fileSyncRuntime: { eventStream: recordingEmitter(options.emitted ?? []) },
  });
}

/** Run both parties from the key files given, settling each. */
async function runBoth(
  keyFiles: Record<Role, KeyFile>,
  storeFor: (keyFilePath: string) => KeyStore = fileKeyStore,
): Promise<{
  settled: Record<Role, PromiseSettledResult<unknown>>;
  emitted: Record<Role, Array<[string, string]>>;
  heals: Record<Role, string[]>;
}> {
  const emitted: Record<Role, Array<[string, string]>> = {
    inviter: [],
    acceptor: [],
  };
  const party = (role: Role) => {
    const keyFilePath = path.join(work, `${role}.key`);
    saveKeyFile(keyFilePath, keyFiles[role]);
    return runParty(role, keyFilePath, keyFiles[role], {
      storeFor,
      emitted: emitted[role],
    });
  };
  // The plaintext-signaling warning and the heal's own warning are the run's
  // to print; this file reads the heal from the event stream instead.
  const [[inviter, acceptor]] = await withCapturedLogs(
    () => Promise.allSettled([party("inviter"), party("acceptor")]),
    (level) => level === "WARN" || level === "ERROR",
  );
  const healsOf = (role: Role) =>
    emitted[role]
      .filter(([source]) => source === "rotationHeal")
      .map(([, message]) => message);
  return {
    settled: { inviter, acceptor },
    emitted,
    heals: { inviter: healsOf("inviter"), acceptor: healsOf("acceptor") },
  };
}

function keyFileOf(role: Role): KeyFile {
  return loadKeyFile(path.join(work, `${role}.key`))!;
}

/**
 * Register at the broker under the id `secret` derives for `role`, as a dropped
 * run's socket still is, and return what frees it, in place of the broker's
 * liveness timeout.
 */
async function holdId(secret: string, role: Role): Promise<() => void> {
  const id = await deriveRendezvousPeerId(secret, role);
  const query = new URLSearchParams({
    key: broker.key,
    id,
    token: "dropped-run",
    version: "1.5.5",
  });
  const mount = broker.path.replace(/\/+$/, "");
  const socket = new WebSocket(
    `ws://127.0.0.1:${broker.port}${mount}/peerjs?${query.toString()}`,
  );
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("message", ({ data }) => {
      if (String(data).includes('"OPEN"')) resolve();
      else reject(new Error(`the broker answered ${String(data)}`));
    });
    socket.addEventListener("error", () =>
      reject(new Error("the broker refused the socket")),
    );
  });
  return () => socket.close();
}

test("the run after a cut meets the inviter left on the secret before it, completes, and both report the heal", async () => {
  const before = generateSharedSecret();
  const retired = [{ verifier: await deriveHistoryVerifier(before) }];

  const { settled, heals } = await runBoth({
    acceptor: {
      sharedSecret: generateSharedSecret(),
      previousSharedSecret: before,
      rotationHistory: retired,
    },
    inviter: {
      sharedSecret: before,
      rotationInFlightSince: new Date().toISOString(),
    },
  });

  expect(settled.inviter.status).toBe("fulfilled");
  expect(settled.acceptor.status).toBe("fulfilled");
  expect(heals.acceptor).toHaveLength(1);
  expect(heals.acceptor[0]).toMatch(new RegExp(`^${AHEAD_WARNING_START}`));
  expect(heals.inviter).toHaveLength(1);
  expect(heals.inviter[0]).toMatch(new RegExp(`^${BEHIND_WARNING_START}`));
  const acceptor = keyFileOf("acceptor");
  const inviter = keyFileOf("inviter");
  expect(acceptor.sharedSecret).toBe(inviter.sharedSecret);
  expect(acceptor.sharedSecret).not.toBe(before);
  for (const file of [acceptor, inviter]) {
    expect(file.previousSharedSecret).toBeUndefined();
    expect(file.rotationInFlightSince).toBeUndefined();
    expect(file.rotationHistory).toEqual(retired);
  }
}, 180_000);

test("an acceptor still holding the secret before one both saved meets its partner under the current one, reports no heal, and drops it", async () => {
  const current = generateSharedSecret();

  const { settled, heals } = await runBoth({
    acceptor: {
      sharedSecret: current,
      previousSharedSecret: generateSharedSecret(),
    },
    inviter: { sharedSecret: current },
  });

  expect(settled.inviter.status).toBe("fulfilled");
  expect(settled.acceptor.status).toBe("fulfilled");
  expect(heals).toEqual({ inviter: [], acceptor: [] });
  const acceptor = keyFileOf("acceptor");
  expect(acceptor.sharedSecret).toBe(keyFileOf("inviter").sharedSecret);
  expect(acceptor.sharedSecret).not.toBe(current);
  expect(acceptor.previousSharedSecret).toBeUndefined();
}, 180_000);

test.each(["current", "previous"] as const)(
  "an acceptor whose ids the broker still holds from a dropped run completes with an inviter on its %s secret once they are freed",
  async (partnerOn) => {
    const current = generateSharedSecret();
    const previous = generateSharedSecret();
    const releases = await Promise.all(
      [current, previous].map((secret) => holdId(secret, "acceptor")),
    );
    const freed = setTimeout(() => {
      for (const release of releases) release();
    }, 3_000);

    try {
      const { settled } = await runBoth({
        acceptor: { sharedSecret: current, previousSharedSecret: previous },
        inviter: { sharedSecret: partnerOn === "current" ? current : previous },
      });
      expect(settled.inviter.status).toBe("fulfilled");
      expect(settled.acceptor.status).toBe("fulfilled");
      expect(keyFileOf("acceptor").sharedSecret).toBe(
        keyFileOf("inviter").sharedSecret,
      );
    } finally {
      clearTimeout(freed);
      for (const release of releases) release();
    }
  },
  180_000,
);

test("an acceptor refused its ids completes where the key file was written again with the same secrets before they are freed", async () => {
  const current = generateSharedSecret();
  const keyFile = {
    sharedSecret: current,
    previousSharedSecret: generateSharedSecret(),
  };
  const releases = await Promise.all(
    [keyFile.sharedSecret, keyFile.previousSharedSecret].map((secret) =>
      holdId(secret, "acceptor"),
    ),
  );
  const freed = setTimeout(() => {
    saveKeyFile(path.join(work, "acceptor.key"), keyFile);
    for (const release of releases) release();
  }, 2_000);

  try {
    const { settled } = await runBoth({
      acceptor: keyFile,
      inviter: { sharedSecret: current },
    });
    expect(settled.inviter.status).toBe("fulfilled");
    expect(settled.acceptor.status).toBe("fulfilled");
    expect(keyFileOf("acceptor").sharedSecret).toBe(
      keyFileOf("inviter").sharedSecret,
    );
  } finally {
    clearTimeout(freed);
    for (const release of releases) release();
  }
}, 180_000);

test.each([
  { side: "acceptor", secrets: "two secrets", previous: true },
  { side: "acceptor", secrets: "one secret", previous: false },
  { side: "inviter", secrets: "one secret", previous: false },
] as const)(
  "a second $side run on $secrets, refused while the first rotated, ends with the refusal: it meets no partner on the secret the first replaced, and leaves the key file as the first saved it",
  async ({ side, previous }) => {
    const partner = side === "acceptor" ? "inviter" : "acceptor";
    const current = generateSharedSecret();
    const replaced = previous ? generateSharedSecret() : current;
    const loaded: KeyFile = {
      sharedSecret: current,
      ...(previous && { previousSharedSecret: replaced }),
    };
    const keyFilePath = path.join(work, `${side}.key`);
    const holderKeyFilePath = path.join(work, "holder.key");
    saveKeyFile(keyFilePath, loaded);
    saveKeyFile(path.join(work, `${partner}.key`), { sharedSecret: current });
    saveKeyFile(holderKeyFilePath, { sharedSecret: replaced });
    let refusals = 0;
    setDiagnosticSink((_method, _prefix, args) => {
      if (args.join(" ").includes("still holds this party's peer id"))
        refusals += 1;
    });
    setLogLevel(logLibrary.levels.DEBUG);

    const first = runParty(side, keyFilePath, loaded, { name: "first" });
    first.catch(() => {});
    const secrets = new Set([current, replaced]);
    for (const secret of secrets)
      await vi.waitFor(
        async () => {
          const release = await holdId(secret, side).catch(() => undefined);
          release?.();
          expect(release).toBeUndefined();
        },
        { timeout: 20_000, interval: 500 },
      );
    refusals = 0;
    const emitted: Array<[string, string]> = [];
    const second = runParty(side, keyFilePath, loaded, {
      name: "second",
      emitted,
    });
    second.catch(() => {});
    await vi.waitFor(
      () => expect(refusals).toBeGreaterThanOrEqual(secrets.size),
      { timeout: 20_000, interval: 50 },
    );

    await Promise.all([
      first,
      runParty(partner, path.join(work, `${partner}.key`), {
        sharedSecret: current,
      }),
    ]);
    const saved = fs.readFileSync(keyFilePath, "utf8");
    const [holderOutcome, secondOutcome] = await Promise.allSettled([
      runParty(
        partner,
        holderKeyFilePath,
        { sharedSecret: replaced },
        { name: "holder", peerTimeoutMs: 20_000 },
      ),
      second,
    ]);

    expect(secondOutcome.status).toBe("rejected");
    expect(
      ((secondOutcome as PromiseRejectedResult).reason as Error).message,
    ).toBe(ID_TAKEN_MESSAGE);
    expect(emitted).toEqual([["coordinationIdHeld", ID_HELD_NOTICE]]);
    expect(holderOutcome.status).toBe("rejected");
    expect(fs.readFileSync(keyFilePath, "utf8")).toBe(saved);
    expect(keyFileOf("acceptor").sharedSecret).toBe(
      keyFileOf("inviter").sharedSecret,
    );
    expect(keyFileOf("acceptor").previousSharedSecret).toBeUndefined();
    expect(loadKeyFile(holderKeyFilePath)!.sharedSecret).toBe(replaced);
  },
  180_000,
);

test.skipIf(process.getuid?.() === 0)(
  "an acceptor that could not remove the secret before finishes its run with a notice and no abort, and its next run removes it",
  async () => {
    const before = generateSharedSecret();

    const failed = await runBoth(
      {
        acceptor: { sharedSecret: before },
        inviter: { sharedSecret: before },
      },
      keyStoreFailingRemoval,
    );

    expect(failed.settled.inviter.status).toBe("fulfilled");
    expect(failed.settled.acceptor.status).toBe("fulfilled");
    expect(failed.emitted.inviter).toEqual([]);
    expect(failed.emitted.acceptor.map(([source]) => source)).toEqual([
      "previousSecretKept",
    ]);
    expect(fs.existsSync(path.join(work, "acceptor-out"))).toBe(true);
    const kept = keyFileOf("acceptor");
    expect(kept.previousSharedSecret).toBe(before);
    expect(kept.sharedSecret).toBe(keyFileOf("inviter").sharedSecret);

    // `runProtocol` can return before its broker socket has closed, which a
    // command-line process waits out before it exits. The next run registers
    // the same acceptor id again, so it starts on a broker holding none.
    await broker.stop();
    broker = await startBrokerProcess();

    const next = await runBoth({
      acceptor: kept,
      inviter: keyFileOf("inviter"),
    });

    expect(next.settled.inviter.status).toBe("fulfilled");
    expect(next.settled.acceptor.status).toBe("fulfilled");
    expect(next.emitted).toEqual({ inviter: [], acceptor: [] });
    const acceptor = keyFileOf("acceptor");
    expect(acceptor.previousSharedSecret).toBeUndefined();
    expect(acceptor.sharedSecret).not.toBe(kept.sharedSecret);
    expect(acceptor.sharedSecret).toBe(keyFileOf("inviter").sharedSecret);
  },
  180_000,
);
