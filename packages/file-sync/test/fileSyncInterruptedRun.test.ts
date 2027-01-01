// A run this party started and never closed: the next run in the same folder
// clears its files, ends the run of a partner bound to it, and then meets a
// partner of its own.

import { OtherRunFilesAtEntryError } from "@alcove/errors/errors";
import { describe, expect, test } from "vitest";

import { FileSyncConnection } from "../src/fileSyncConnection.ts";
import { makeMockClient } from "../src/testing/memoryFileTransport.ts";
import {
  renameRejection,
  sessionLostAgainError,
} from "../src/sftpOperationRecovery.ts";

import type { FileSyncOptions } from "@alcove/connection-settings/connection";
import type { FileTransportClient } from "../src/fileSyncConnection.ts";
import type { MockClientOptions } from "../src/testing/memoryFileTransport.ts";

const DIR = "/x";
const STOP = { kexMsg: "abort" };
const RETAIN: FileSyncOptions = {
  retainFiles: true,
  locklessRendezvous: true,
  timestampInFilename: true,
};

type Files = Map<string, Buffer>;

interface Party {
  conn: FileSyncConnection;
  /** Ends the party as a closed page does: no later operation runs. */
  interrupt: () => void;
  /** Ends the party's session for good, as a browser's that dropped: every
   * later operation rejects, and safeDelete does nothing. */
  loseSession: () => void;
  /** The partners the party met, by id. */
  met: string[];
  /** How often its close found nothing left to clear. */
  confirmed: () => number;
}

async function openParty(
  files: Files,
  options: FileSyncOptions = {},
  folders: { path: string } | { inboundPath: string; outboundPath: string } = {
    path: DIR,
  },
  transport: MockClientOptions = {},
): Promise<Party> {
  const { client } = makeMockClient({ files, ...transport });
  let interrupted = false;
  let lost = false;
  const met: string[] = [];
  let confirmed = 0;
  const cut = new Proxy(client, {
    get(target, member) {
      const operation = target[member as keyof FileTransportClient];
      if (typeof operation !== "function") return operation;
      return (...args: never[]) => {
        if (interrupted) return new Promise(() => {});
        if (lost)
          return member === "safeDelete"
            ? Promise.resolve()
            : Promise.reject(new Error("the session was lost"));
        return (operation as (...a: never[]) => unknown).apply(target, args);
      };
    },
  });
  const conn = new FileSyncConnection(cut, {
    pollingFrequency: 5,
    verbose: -1,
    onPartnerMet: (partnerId) => met.push(partnerId),
    onNothingLeftToClear: () => confirmed++,
  });
  await conn.open({
    channel: "filedrop",
    ...folders,
    options: { peerTimeoutMs: 5_000, inactivityTimeoutMs: 300, ...options },
  });
  return {
    conn,
    interrupt: () => (interrupted = true),
    loseSession: () => (lost = true),
    met,
    confirmed: () => confirmed,
  };
}

const names = (files: Files, dir = DIR): string[] =>
  [...files.keys()]
    .filter((path) => path.startsWith(`${dir}/`))
    .map((path) => path.slice(dir.length + 1))
    .sort();

const until = async (condition: () => boolean): Promise<void> => {
  while (!condition()) await new Promise((resolve) => setTimeout(resolve, 2));
};

const received = (conn: FileSyncConnection): Promise<unknown> =>
  new Promise((resolve) => conn.once("data", resolve));

/** `party`'s run as its own record holds it, with the partner it met. */
const interruptedRun = (party: Party) => ({
  id: party.conn.id,
  ...(party.met.length > 0 && { partnerId: party.met[0] }),
  stopMessage: STOP,
});

/** A partner in its key exchange: it answers the stop message with an abort of
 * its own, then closes. Settles with every message it read. */
async function untilStopped(conn: FileSyncConnection): Promise<unknown[]> {
  const got: unknown[] = [];
  const stopped = new Promise<void>((resolve) =>
    conn.on("data", (message) => {
      got.push(message);
      if (JSON.stringify(message) === JSON.stringify(STOP)) resolve();
    }),
  );
  conn.start();
  await stopped;
  await conn.send(STOP);
  await conn.close();
  return got;
}

async function exchangesOneMessage(
  a: FileSyncConnection,
  b: FileSyncConnection,
): Promise<void> {
  await Promise.all([a.synchronize(), b.synchronize()]);
  const got = received(b);
  b.start();
  await a.send({ from: "a" });
  expect(await got).toEqual({ from: "a" });
}

describe("delete mode", () => {
  test("a hello nobody met is deleted, and the next run meets a partner", async () => {
    const files: Files = new Map([[`${DIR}/notes.txt`, Buffer.from("kept")]]);
    const first = await openParty(files);
    first.conn.synchronize().catch(() => {});
    await until(() => names(files).some((name) => name.includes("-hello-")));
    first.interrupt();

    const second = await openParty(files);
    expect(await second.conn.clearInterruptedRun(interruptedRun(first))).toBe(
      "cleared",
    );
    expect(names(files)).toEqual(["notes.txt"]);
    await exchangesOneMessage(second.conn, (await openParty(files)).conn);
  });

  test("a run that left nothing is cleared without a write", async () => {
    const files: Files = new Map();
    const ops: string[] = [];
    const second = await openParty(files, {}, undefined, { ops });
    expect(
      await second.conn.clearInterruptedRun({
        id: "gone",
        stopMessage: STOP,
      }),
    ).toBe("cleared");
    expect(ops).toEqual([]);
  });

  test("a hello that cannot be deleted ends the clearing with the error", async () => {
    const files: Files = new Map();
    const first = await openParty(files);
    first.conn.synchronize().catch(() => {});
    await until(() => names(files).some((name) => name.includes("-hello-")));
    first.interrupt();
    const second = await openParty(files, {}, undefined, {
      deleteBehavior: "throw",
    });
    await expect(
      second.conn.clearInterruptedRun(interruptedRun(first)),
    ).rejects.toThrow("delete not supported");
  });

  test("a stop message whose rename is cut off twice ends the clearing with the server's limit", async () => {
    const files: Files = new Map();
    const first = await openParty(files);
    first.conn.synchronize().catch(() => {});
    await until(() => names(files).some((name) => name.includes("-hello-")));
    first.interrupt();
    const partner = await openParty(files);
    await partner.conn.synchronize();
    const cutOff = sessionLostAgainError(new Error("the session dropped"));
    const second = await openParty(files, {}, undefined, {
      renameError: renameRejection(cutOff, `${DIR}/stop.json`) as Error,
    });
    await expect(
      second.conn.clearInterruptedRun(interruptedRun(first)),
    ).rejects.toBe(cutOff);
    await partner.conn.close();
  });

  // The partner that joined a waiting hello has written its own and waits for
  // the interrupted run to read it.
  test("a partner that joined is sent the stop message, then a new run meets it", async () => {
    const files: Files = new Map();
    const first = await openParty(files);
    first.conn.synchronize().catch(() => {});
    await until(() => names(files).some((name) => name.includes("-hello-")));
    first.interrupt();
    const partner = await openParty(files);
    await partner.conn.synchronize();
    const got = received(partner.conn).then(async (message) => {
      await partner.conn.close();
      return message;
    });
    partner.conn.start();

    const second = await openParty(files);
    expect(await second.conn.clearInterruptedRun(interruptedRun(first))).toBe(
      "partner-stopped",
    );
    expect(await got).toEqual(STOP);
    expect(names(files)).toEqual([]);
    await exchangesOneMessage(second.conn, (await openParty(files)).conn);
  });

  test("messages neither side read do not outlive a run stopped mid-exchange", async () => {
    const files: Files = new Map();
    const first = await openParty(files);
    const partner = await openParty(files);
    await Promise.all([first.conn.synchronize(), partner.conn.synchronize()]);
    await first.conn.send({ unread: true });
    first.interrupt();
    await partner.conn.send({ alsoUnread: true });

    const second = await openParty(files);
    const clearing = second.conn.clearInterruptedRun(interruptedRun(first));
    await until(
      () =>
        names(files).filter((name) => name.startsWith(first.conn.id)).length ===
          1 && names(files).includes(`${first.conn.id}-28.json`),
    );
    const got = received(partner.conn);
    partner.conn.start();
    expect(await got).toEqual(STOP);
    await partner.conn.close();
    expect(await clearing).toBe("partner-stopped");
    expect(names(files)).toEqual([]);
  });

  test("a stop message nobody reads is deleted once the wait ends", async () => {
    const files: Files = new Map();
    const second = await openParty(files, { inactivityTimeoutMs: 40 });
    expect(
      await second.conn.clearInterruptedRun({
        id: "gone",
        partnerId: "partner",
        stopMessage: STOP,
      }),
    ).toBe("cleared");
    expect(names(files)).toEqual([]);
  });

  test("a partner that came back while nobody waited is met after the wait", async () => {
    const files: Files = new Map();
    const partner = await openParty(files);
    const met = partner.conn.synchronize();
    await until(() => names(files).some((name) => name.includes("-hello-")));
    const second = await openParty(files, { inactivityTimeoutMs: 40 });
    expect(
      await second.conn.clearInterruptedRun({
        id: "gone",
        partnerId: "partner",
        stopMessage: STOP,
      }),
    ).toBe("cleared");
    await Promise.all([second.conn.synchronize(), met]);
    expect(second.conn.peerId).toBe(partner.conn.id);
  });

  test("closing during the wait removes the stop message", async () => {
    const files: Files = new Map();
    const second = await openParty(files, { inactivityTimeoutMs: 5_000 });
    const clearing = second.conn.clearInterruptedRun({
      id: "gone",
      partnerId: "partner",
      stopMessage: STOP,
    });
    const refused = expect(clearing).rejects.toThrow("connection closed");
    await until(() => names(files).length === 1);
    await second.conn.close();
    await refused;
    expect(names(files)).toEqual([]);
  });
});

describe("delete mode, beside files that are not the partner's", () => {
  const THIRD = "5b0c52f1-6f1c-4d29-9d4b-0f0f4f6c1a11";
  const foreign = [
    "report-2026.json",
    "9d5a7c3e-1b7e-4a55-8f0e-6a8f5b1f2c33-48.json",
    `${THIRD}-hello-48.json`,
    `${THIRD}-77.json`,
    `${THIRD}-other-lock.json`,
    `${THIRD}-joining.json`,
  ];
  const place = (files: Files) =>
    foreign.forEach((name) => files.set(`${DIR}/${name}`, Buffer.from("x")));
  const foreignLeft = [...foreign].sort();

  async function bound(files: Files, partnerAlsoSent = true) {
    const first = await openParty(files);
    const partner = await openParty(files);
    await Promise.all([first.conn.synchronize(), partner.conn.synchronize()]);
    first.interrupt();
    if (partnerAlsoSent) await partner.conn.send({ unread: true });
    place(files);
    return { first, partner };
  }

  test("a bound partner is stopped and only its messages and this party's files go", async () => {
    const files: Files = new Map();
    const { first, partner } = await bound(files);
    const stopped = untilStopped(partner.conn);
    const second = await openParty(files);
    expect(await second.conn.clearInterruptedRun(interruptedRun(first))).toBe(
      "partner-stopped",
    );
    await stopped;
    expect(names(files)).toEqual(foreignLeft);
  });

  test("a partner nothing names is stopped, and nothing of anyone else's goes", async () => {
    const files: Files = new Map();
    const { first, partner } = await bound(files, false);
    // A message of the interrupted run's is all that is left to tell that it
    // had met someone.
    for (const name of names(files))
      if (!foreign.includes(name)) files.delete(`${DIR}/${name}`);
    files.set(`${DIR}/${first.conn.id}-9.json`, Buffer.from("x"));
    files.set(`${DIR}/other-hello-48.json`, Buffer.from("x"));
    const got = received(partner.conn);
    partner.conn.start();
    const second = await openParty(files);
    expect(
      await second.conn.clearInterruptedRun({
        id: first.conn.id,
        stopMessage: STOP,
      }),
    ).toBe("partner-stopped");
    expect(await got).toEqual(STOP);
    expect(names(files)).toEqual([...foreign, "other-hello-48.json"].sort());
  });

  test("a hello nobody met is deleted alone", async () => {
    const files: Files = new Map();
    const first = await openParty(files);
    first.conn.synchronize().catch(() => {});
    await until(() => names(files).some((name) => name.includes("-hello-")));
    first.interrupt();
    place(files);
    files.set(`${DIR}/other-hello-48.json`, Buffer.from("x"));
    const second = await openParty(files);
    expect(await second.conn.clearInterruptedRun(interruptedRun(first))).toBe(
      "cleared",
    );
    expect(names(files)).toEqual([...foreign, "other-hello-48.json"].sort());
  });
});

// The partner writes its own abort once its message before is read, which can
// be after the clearing has seen its last file go.
describe("delete mode, the stopped partner's abort landing after the clearing", () => {
  const THIRD = "5b0c52f1-6f1c-4d29-9d4b-0f0f4f6c1a11";

  /** A new run whose clearing stopped the partner before it wrote its abort. */
  async function clearedBeforeTheAbort(
    files: Files,
    secondTransport: MockClientOptions = {},
  ) {
    const first = await openParty(files, { peerId: "first" });
    const partner = await openParty(files, { peerId: "partner" });
    await Promise.all([first.conn.synchronize(), partner.conn.synchronize()]);
    first.interrupt();
    const read = received(partner.conn);
    partner.conn.start();
    const second = await openParty(
      files,
      { peerId: "new-run" },
      undefined,
      secondTransport,
    );
    expect(await second.conn.clearInterruptedRun(interruptedRun(first))).toBe(
      "partner-stopped",
    );
    expect(await read).toEqual(STOP);
    expect(names(files)).toEqual([]);
    return { partner, second };
  }
  const abortOf = (partner: Party) => `${partner.conn.id}-28.json`;

  test("before the entry check, it is deleted and the run meets its next partner", async () => {
    const files: Files = new Map();
    const { partner, second } = await clearedBeforeTheAbort(files);
    await partner.conn.send(STOP);
    expect(names(files)).toEqual([abortOf(partner)]);

    const next = await openParty(files);
    const exchanged = second.conn.synchronize();
    await until(() => names(files).some((name) => name.includes("-hello-")));
    expect(names(files)).not.toContain(abortOf(partner));
    await partner.conn.close();
    await Promise.all([exchanged, next.conn.synchronize()]);
    expect(second.met).toEqual([next.conn.id]);
  });

  test("after the entry check, it is deleted while the run waits for its next partner", async () => {
    const files: Files = new Map();
    const { partner, second } = await clearedBeforeTheAbort(files);
    const met = second.conn.synchronize();
    await until(() => names(files).some((name) => name.includes("-hello-")));
    await partner.conn.send(STOP);
    files.set(`${DIR}/${THIRD}-28.json`, Buffer.from("x"));
    await until(() => !names(files).includes(abortOf(partner)));
    expect(names(files)).toContain(`${THIRD}-28.json`);
    files.delete(`${DIR}/${THIRD}-28.json`);
    await partner.conn.close();
    await Promise.all([met, (await openParty(files)).conn.synchronize()]);
  });

  test("a message of a third party's is refused as another run's, and nothing is deleted", async () => {
    const files: Files = new Map();
    const { partner, second } = await clearedBeforeTheAbort(files);
    await partner.conn.send(STOP);
    files.set(`${DIR}/${THIRD}-28.json`, Buffer.from("x"));
    const refusal = await second.conn.synchronize().catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(OtherRunFilesAtEntryError);
    expect((refusal as OtherRunFilesAtEntryError).fileNames).toEqual([
      `${THIRD}-28.json`,
    ]);
    expect(names(files)).toEqual([`${THIRD}-28.json`, abortOf(partner)].sort());
  });

  test("once the partner's id returns with a hello, a message of it is refused as another run's", async () => {
    const files: Files = new Map();
    const { partner, second } = await clearedBeforeTheAbort(files);
    await partner.conn.send(STOP);
    files.set(`${DIR}/partner-hello-48.json`, Buffer.from("x"));
    await expect(second.conn.synchronize()).rejects.toThrow(
      OtherRunFilesAtEntryError,
    );
    expect(names(files)).toContain(abortOf(partner));
  });

  test.each(["before", "after"])(
    "a partner returning under its id %s the entry check is met, and its message read",
    async (when) => {
      const files: Files = new Map();
      const { partner, second } = await clearedBeforeTheAbort(files);
      await partner.conn.close();
      const returning = await openParty(files, { peerId: "partner" });
      const [earlier, later] =
        when === "before" ? [returning, second] : [second, returning];
      const waiting = earlier.conn.synchronize();
      await until(() => names(files).some((name) => name.includes("-hello-")));
      await Promise.all([waiting, later.conn.synchronize()]);
      await returning.conn.send({ from: "returning" });
      const got = received(second.conn);
      second.conn.start();
      expect(await got).toEqual({ from: "returning" });
    },
  );

  // The returning partner starts at the same instant, wins the lock, and sends,
  // all between two listings of the new run's.
  test("a returning partner's message first listed beside its hello is read", async () => {
    const files: Files = new Map();
    let racing = false;
    const { partner, second } = await clearedBeforeTheAbort(files, {
      listScript: (listing) =>
        racing && !listing.some(({ name }) => /^partner-\d+\.json$/.test(name))
          ? listing.filter(({ name }) => !name.startsWith("partner-"))
          : listing,
    });
    await partner.conn.close();
    racing = true;
    const met = second.conn.synchronize();
    await until(() => names(files).some((name) => name.includes("-hello-")));
    const returning = await openParty(files, { peerId: "partner" }, undefined, {
      listScript: (listing, call) => (call === 0 ? [] : listing),
    });
    await returning.conn.synchronize();
    await returning.conn.send({ from: "returning" });
    await met;
    const got = received(second.conn);
    second.conn.start();
    expect(await got).toEqual({ from: "returning" });
  });
});

// The folder's writer decides how many files there are, and what a delete
// finds. 100 ms is the wait for the partner here, so 200 ms is the bound in
// delete mode.
describe("a clearing that outlasts its bound fails, whatever is in the folder", () => {
  const BOUND = { inactivityTimeoutMs: 100 };
  const TOO_LONG =
    /took longer than 1 second, so this run stopped\. Try again\. If this happens again, remove the files the earlier run left in the folder\.$/;
  const MANY = Array.from({ length: 600 }, (_, index) => index + 100);
  const placeAll = (files: Files, wanted: string[]) =>
    wanted.forEach((name) => files.set(`${DIR}/${name}`, Buffer.from("x")));

  test("a hello replaced before each delete", async () => {
    const files: Files = new Map([
      [`${DIR}/own-hello-1.json`, Buffer.from("x")],
    ]);
    let deletes = 0;
    const second = await openParty(files, BOUND, undefined, {
      deleteBehavior: "throw",
      onDelete: (path) => {
        files.delete(path);
        placeAll(files, [`own-hello-${++deletes + 1}.json`]);
      },
    });
    await expect(
      second.conn.clearInterruptedRun({ id: "own", stopMessage: STOP }),
    ).rejects.toThrow(TOO_LONG);
    // One a poll, which is 5 ms.
    expect(deletes).toBeLessThanOrEqual(41);
  });

  test("messages of the partner's to acknowledge in retain mode", async () => {
    const files: Files = new Map();
    placeAll(files, [
      "own-hello-48.json",
      "partner-own-hello-48-ack.json",
      ...MANY.map((n) => `partner-20261229T000000-${n}-1.json`),
    ]);
    const second = await openParty(files, { ...RETAIN, ...BOUND }, undefined, {
      writeDelayMs: 5,
    });
    await expect(
      second.conn.clearInterruptedRun({ id: "own", stopMessage: STOP }),
    ).rejects.toThrow(TOO_LONG);
    const acks = names(files).filter((name) => name.startsWith("own-partner-"));
    expect(acks.length).toBeGreaterThan(0);
    // Each is a write and a rename of 5 ms.
    expect(acks.length).toBeLessThanOrEqual(11);
    expect(names(files).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  test.each([
    ["the interrupted run's", "own"],
    ["the partner's", "partner"],
  ])("messages of %s to delete in delete mode", async (_, writer) => {
    const files: Files = new Map();
    placeAll(
      files,
      MANY.map((n) => `${writer}-${n}.json`),
    );
    const second = await openParty(files, BOUND, undefined, {
      deleteDelayMs: 5,
    });
    const refused = expect(
      second.conn.clearInterruptedRun({
        id: "own",
        partnerId: "partner",
        stopMessage: STOP,
      }),
    ).rejects.toThrow(TOO_LONG);
    if (writer === "partner") {
      await until(() => files.has(`${DIR}/own-28.json`));
      files.delete(`${DIR}/own-28.json`);
    }
    await refused;
    const deleted = MANY.length - names(files).length;
    expect(deleted).toBeGreaterThan(0);
    expect(deleted).toBeLessThanOrEqual(41);
  });

  test("messages of the stopped partner's that land after the clearing", async () => {
    const files: Files = new Map();
    const second = await openParty(files, { peerTimeoutMs: 400 }, undefined, {
      deleteDelayMs: 5,
    });
    const clearing = second.conn.clearInterruptedRun({
      id: "own",
      partnerId: "partner",
      stopMessage: STOP,
    });
    await until(() => files.has(`${DIR}/own-28.json`));
    files.delete(`${DIR}/own-28.json`);
    expect(await clearing).toBe("partner-stopped");
    placeAll(
      files,
      MANY.map((n) => `partner-${n}.json`),
    );
    await expect(second.conn.synchronize()).rejects.toThrow(
      "Your partner did not arrive",
    );
    const deleted = MANY.length - names(files).length;
    expect(deleted).toBeGreaterThan(0);
    expect(deleted).toBeLessThanOrEqual(81);
  });
});

// A partner that joined deletes the waiting hello and leaves its own, which
// names nobody, so a stranger's hello standing alone reads the same.
test("in delete mode, with no partner recorded, the only other party with a hello is taken as the partner", async () => {
  const files: Files = new Map();
  for (const name of [
    "third-hello-48.json",
    "third-77.json",
    "fourth-77.json",
    "own-9.json",
  ])
    files.set(`${DIR}/${name}`, Buffer.from("x"));
  const second = await openParty(files, { inactivityTimeoutMs: 40 });
  const clearing = second.conn.clearInterruptedRun({
    id: "own",
    stopMessage: STOP,
  });
  await until(() => files.has(`${DIR}/own-28.json`));
  files.delete(`${DIR}/own-28.json`);
  expect(await clearing).toBe("partner-stopped");
  expect(names(files)).toEqual(["fourth-77.json", "third-hello-48.json"]);
});

describe("what a close knows of its own files", () => {
  const waiting = async (files: Files, options: FileSyncOptions = {}) => {
    const party = await openParty(files, options);
    party.conn.synchronize().catch(() => {});
    await until(() => names(files).some((name) => name.includes("-hello-")));
    return party;
  };
  const both = async (files: Files, options: FileSyncOptions = {}) => {
    const a = await openParty(files, options);
    const b = await openParty(files, options);
    await Promise.all([a.conn.synchronize(), b.conn.synchronize()]);
    expect(a.met).toEqual([b.conn.id]);
    return { a, b };
  };

  test.each([
    ["delete", {}],
    ["retain", RETAIN],
  ])("a stopped wait leaves nothing (%s mode)", async (_, options) => {
    const files: Files = new Map();
    const party = await waiting(files, options);
    await party.conn.close();
    expect(party.confirmed()).toBe(1);
    expect(names(files)).toEqual([]);
  });

  test.each([
    ["delete", {}],
    ["retain", RETAIN],
  ])(
    "a wait whose session was lost keeps its hello, and the next run clears it (%s mode)",
    async (_, options) => {
      const files: Files = new Map();
      const party = await waiting(files, options);
      party.loseSession();
      await party.conn.close();
      expect(party.confirmed()).toBe(0);
      expect(names(files).join()).toContain(`${party.conn.id}-hello-`);

      const second = await openParty(files, options);
      expect(await second.conn.clearInterruptedRun(interruptedRun(party))).toBe(
        "cleared",
      );
      const partner = await openParty(files, options);
      await exchangesOneMessage(second.conn, partner.conn);
      expect(second.met).toEqual([partner.conn.id]);
    },
  );

  test("a met run that closes over a live session leaves nothing in delete mode", async () => {
    const { a } = await both(new Map());
    await a.conn.close();
    expect(a.confirmed()).toBe(1);
  });

  test("in delete mode, a partner nobody told whose message is unread is left for the next run to stop", async () => {
    const files: Files = new Map();
    const { a, b } = await both(files);
    await b.conn.send({ unread: true });
    await a.conn.close();
    expect(a.confirmed()).toBe(0);
    expect(names(files)).toHaveLength(1);

    const stopped = untilStopped(b.conn);
    const second = await openParty(files);
    expect(await second.conn.clearInterruptedRun(interruptedRun(a))).toBe(
      "partner-stopped",
    );
    await stopped;
    await exchangesOneMessage(second.conn, (await openParty(files)).conn);
  });

  test("in delete mode, a partner that was told is not left for the next run", async () => {
    const files: Files = new Map();
    const { a, b } = await both(files);
    await b.conn.send({ unread: true });
    await a.conn.send(STOP);
    b.conn.start();
    await a.conn.close();
    expect(a.confirmed()).toBe(1);
  });

  test("a met run whose session was lost is not cleared by its close", async () => {
    const files: Files = new Map();
    const { a, b } = await both(files);
    await a.conn.send({ unread: true });
    a.loseSession();
    await a.conn.close();
    expect(a.confirmed()).toBe(0);
    const stopped = untilStopped(b.conn);
    const second = await openParty(files);
    expect(await second.conn.clearInterruptedRun(interruptedRun(a))).toBe(
      "partner-stopped",
    );
    await stopped;
    expect(names(files)).toEqual([]);
  });

  test("a retain-mode run is cleared by its close only once its partner was told", async () => {
    const told = await both(new Map(), RETAIN);
    await told.a.conn.send(STOP);
    await told.a.conn.close();
    expect(told.a.confirmed()).toBe(1);

    const untold = await both(new Map(), RETAIN);
    await untold.a.conn.close();
    expect(untold.a.confirmed()).toBe(0);
  });

  test("a file the close could not delete is not taken for cleared", async () => {
    const files: Files = new Map();
    const party = await openParty(files, {}, undefined, {
      safeDeleteBehavior: "noop",
    });
    party.conn.synchronize().catch(() => {});
    await until(() => names(files).some((name) => name.includes("-hello-")));
    await party.conn.close();
    expect(party.confirmed()).toBe(0);
  });

  test("a write that outlasts the close is not taken for cleared", async () => {
    const party = await openParty(
      new Map(),
      { inactivityTimeoutMs: 30 },
      undefined,
      { hangWrite: true },
    );
    party.conn.synchronize().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 60));
    await party.conn.close();
    expect(party.confirmed()).toBe(0);
  });
});

describe("retain mode", () => {
  const SPLIT_A = { inboundPath: "/b-to-a", outboundPath: "/a-to-b" };
  const SPLIT_B = { inboundPath: "/a-to-b", outboundPath: "/b-to-a" };
  const layouts = [
    { layout: "one folder", a: { path: DIR }, b: { path: DIR } },
    { layout: "separate folders", a: SPLIT_A, b: SPLIT_B },
  ];

  test.each(layouts)(
    "a hello nobody answered is set aside undeleted, and the next run meets a partner ($layout)",
    async ({ a, b }) => {
      const files: Files = new Map();
      const noDelete: MockClientOptions = { deleteBehavior: "throw" };
      const first = await openParty(files, RETAIN, a, noDelete);
      first.conn.synchronize().catch(() => {});
      await until(() => [...files.keys()].some((p) => p.includes("-hello-")));
      first.interrupt();
      const left = [...files.keys()];

      const second = await openParty(files, RETAIN, a, noDelete);
      expect(await second.conn.clearInterruptedRun(interruptedRun(first))).toBe(
        "cleared",
      );
      expect([...files.keys()]).toEqual(expect.arrayContaining(left));
      await exchangesOneMessage(
        second.conn,
        (await openParty(files, RETAIN, b, noDelete)).conn,
      );
    },
  );

  test.each(
    layouts.flatMap((layout) => [
      { ...layout, sent: 0, partnerSent: 0 },
      { ...layout, sent: 0, partnerSent: 1 },
      { ...layout, sent: 2, partnerSent: 1 },
    ]),
  )(
    "a partner that answered and sent $partnerSent ends on the stop message after $sent message(s), and a new run meets it ($layout)",
    async ({ a, b, sent, partnerSent }) => {
      const files: Files = new Map();
      const first = await openParty(files, RETAIN, a);
      const partner = await openParty(files, RETAIN, b);
      await Promise.all([first.conn.synchronize(), partner.conn.synchronize()]);
      if (partnerSent > 0) await partner.conn.send({ unacknowledged: true });
      const stopped = untilStopped(partner.conn);
      for (let index = 0; index < sent; index++)
        await first.conn.send({ index });
      first.interrupt();

      const second = await openParty(files, RETAIN, a);
      expect(await second.conn.clearInterruptedRun(interruptedRun(first))).toBe(
        "partner-stopped",
      );
      expect(await stopped).toHaveLength(sent + 1);
      await exchangesOneMessage(
        second.conn,
        (await openParty(files, RETAIN, b)).conn,
      );
    },
  );

  // The partner acknowledged the hello and waits for its own to be.
  test("a partner still waiting for its hello to be answered is sent the stop message", async () => {
    const files: Files = new Map();
    const first = await openParty(files, RETAIN);
    first.conn.synchronize().catch(() => {});
    await until(() => names(files).some((name) => name.includes("-hello-")));
    first.interrupt();
    const partner = await openParty(files, RETAIN);
    const met = partner.conn.synchronize();
    await until(() => names(files).some((name) => name.endsWith("-ack.json")));

    const second = await openParty(files, RETAIN);
    const stopped = met.then(() => untilStopped(partner.conn));
    expect(await second.conn.clearInterruptedRun(interruptedRun(first))).toBe(
      "partner-stopped",
    );
    expect(await stopped).toEqual([STOP]);
  });

  test("a partner that never reads the stop message is waited for no longer than the bound", async () => {
    const files: Files = new Map();
    const first = await openParty(files, RETAIN);
    const partner = await openParty(files, RETAIN);
    await Promise.all([first.conn.synchronize(), partner.conn.synchronize()]);
    first.interrupt();
    partner.interrupt();

    const second = await openParty(files, {
      ...RETAIN,
      inactivityTimeoutMs: 40,
    });
    expect(await second.conn.clearInterruptedRun(interruptedRun(first))).toBe(
      "cleared",
    );
    await exchangesOneMessage(
      second.conn,
      (await openParty(files, RETAIN)).conn,
    );
  });
});

test("an interrupted run is cleared only before the rendezvous", async () => {
  const files: Files = new Map();
  const a = await openParty(files);
  const b = await openParty(files);
  await Promise.all([a.conn.synchronize(), b.conn.synchronize()]);
  await expect(a.conn.clearInterruptedRun(interruptedRun(b))).rejects.toThrow(
    "already synchronized",
  );
});
