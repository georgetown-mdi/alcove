// A run this party started and never closed: the next run in the same folder
// clears its files, ends the run of a partner bound to it, and then meets a
// partner of its own.

import { describe, expect, test } from "vitest";

import { FileSyncConnection } from "../src/fileSyncConnection.ts";
import { makeMockClient } from "../src/testing/memoryFileTransport.ts";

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
  const cut = new Proxy(client, {
    get(target, member) {
      const operation = target[member as keyof FileTransportClient];
      if (typeof operation !== "function") return operation;
      return (...args: never[]) =>
        interrupted
          ? new Promise(() => {})
          : (operation as (...a: never[]) => unknown).apply(target, args);
    },
  });
  const conn = new FileSyncConnection(cut, {
    pollingFrequency: 5,
    verbose: -1,
  });
  await conn.open({
    channel: "filedrop",
    ...folders,
    options: { peerTimeoutMs: 5_000, inactivityTimeoutMs: 300, ...options },
  });
  return { conn, interrupt: () => (interrupted = true) };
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

const interruptedRun = (party: Party, partnerArrived: boolean) => ({
  id: party.conn.id,
  partnerArrived,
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
    void first.conn.synchronize();
    await until(() => names(files).some((name) => name.includes("-hello-")));
    first.interrupt();

    const second = await openParty(files);
    expect(
      await second.conn.clearInterruptedRun(interruptedRun(first, false)),
    ).toBe("cleared");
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
        partnerArrived: false,
        stopMessage: STOP,
      }),
    ).toBe("cleared");
    expect(ops).toEqual([]);
  });

  test("a hello that cannot be deleted ends the clearing with the error", async () => {
    const files: Files = new Map();
    const first = await openParty(files);
    void first.conn.synchronize();
    await until(() => names(files).some((name) => name.includes("-hello-")));
    first.interrupt();
    const second = await openParty(files, {}, undefined, {
      deleteBehavior: "throw",
    });
    await expect(
      second.conn.clearInterruptedRun(interruptedRun(first, false)),
    ).rejects.toThrow("delete not supported");
  });

  // The partner that joined a waiting hello has written its own and waits for
  // the interrupted run to read it.
  test("a partner that joined is sent the stop message, then a new run meets it", async () => {
    const files: Files = new Map();
    const first = await openParty(files);
    void first.conn.synchronize();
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
    expect(
      await second.conn.clearInterruptedRun(interruptedRun(first, false)),
    ).toBe("partner-stopped");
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
    const clearing = second.conn.clearInterruptedRun(
      interruptedRun(first, true),
    );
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
        partnerArrived: true,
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
        partnerArrived: true,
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
      partnerArrived: true,
      stopMessage: STOP,
    });
    const refused = expect(clearing).rejects.toThrow("connection closed");
    await until(() => names(files).length === 1);
    await second.conn.close();
    await refused;
    expect(names(files)).toEqual([]);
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
      void first.conn.synchronize();
      await until(() => [...files.keys()].some((p) => p.includes("-hello-")));
      first.interrupt();
      const left = [...files.keys()];

      const second = await openParty(files, RETAIN, a, noDelete);
      expect(
        await second.conn.clearInterruptedRun(interruptedRun(first, false)),
      ).toBe("cleared");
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
      expect(
        await second.conn.clearInterruptedRun(interruptedRun(first, true)),
      ).toBe("partner-stopped");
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
    void first.conn.synchronize();
    await until(() => names(files).some((name) => name.includes("-hello-")));
    first.interrupt();
    const partner = await openParty(files, RETAIN);
    const met = partner.conn.synchronize();
    await until(() => names(files).some((name) => name.endsWith("-ack.json")));

    const second = await openParty(files, RETAIN);
    const stopped = met.then(() => untilStopped(partner.conn));
    expect(
      await second.conn.clearInterruptedRun(interruptedRun(first, false)),
    ).toBe("partner-stopped");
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
    expect(
      await second.conn.clearInterruptedRun(interruptedRun(first, true)),
    ).toBe("cleared");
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
  await expect(
    a.conn.clearInterruptedRun(interruptedRun(b, false)),
  ).rejects.toThrow("already synchronized");
});
