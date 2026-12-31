import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { openSftpRunConnection } from "@psi/transport/sftpRunConnection";

import { transportHolding } from "../../../utils/inMemorySftpTransport";

import type { FileTransportClient } from "@alcove/file-sync/fileSyncConnection";
import type { SftpRunRecord } from "@psi/transport/sftpRunConnection";

// A browser SFTP run started after a reload or a lost connection cut the run
// before it, on a server held in memory: it clears what that run left, tells a
// partner bound to it to stop, and keeps its own id for the next.

const DIRECTORY = "/exchange";
const MINUTE_MS = 60_000;

let files: Map<string, Buffer>;
let ended: AbortController;

beforeEach(() => {
  vi.useFakeTimers();
  files = new Map();
  ended = new AbortController();
});
afterEach(async () => {
  ended.abort(new Error("the test ended"));
  await vi.runOnlyPendingTimersAsync();
  vi.useRealTimers();
});

type KeptRun = { id: string; partnerId?: string };

/** A record as the page keeps it, over `kept`. */
function recordOver(kept: { run?: KeptRun }): SftpRunRecord {
  return {
    interrupted: () => Promise.resolve(kept.run),
    began: (id) => (kept.run = { id }),
    partnerMet: (id, partnerId) => (kept.run = { id, partnerId }),
    nothingLeft: (id) => {
      if (kept.run?.id === id) kept.run = undefined;
    },
    opened: () => {},
    earlierClosed: () => Promise.resolve(),
  };
}

/** A server whose session ends for good: `cut` as a closed page's does, and
 * `lose` as one that dropped, whose later operations reject but for
 * safeDelete, which does nothing. */
function cuttable(): {
  server: FileTransportClient;
  cut: () => void;
  lose: () => void;
} {
  const inner = transportHolding(files);
  let gone = false;
  let lost = false;
  const server = new Proxy(inner, {
    get: (target, member) => {
      const operation = Reflect.get(target, member) as unknown;
      if (typeof operation !== "function") return operation;
      return (...args: Array<unknown>) => {
        if (gone) return new Promise(() => undefined);
        if (lost && member !== "end")
          return member === "safeDelete"
            ? Promise.resolve()
            : Promise.reject(new Error("the session was lost"));
        return (operation as (...a: Array<unknown>) => unknown).apply(
          target,
          args,
        );
      };
    },
  });
  return { server, cut: () => (gone = true), lose: () => (lost = true) };
}

function open(
  options: {
    runRecord?: SftpRunRecord;
    onPartnerRunEnded?: () => void;
    server?: FileTransportClient;
    signal?: AbortSignal;
  } = {},
) {
  const { server = transportHolding(files), ...rest } = options;
  const opened = openSftpRunConnection({
    connection: {
      channel: "sftp",
      server: {
        host: "sftp.example.org",
        path: DIRECTORY,
        username: "ana",
        hostKeyFingerprint: [
          "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s",
        ],
      },
      options: { peerTimeoutMs: 10 * MINUTE_MS },
    },
    relayUrl: "wss://relay.example.org/sftp",
    password: "typed at the run",
    signal: ended.signal,
    transport: () => server,
    ...rest,
  });
  opened.catch(() => {});
  return opened;
}

describe("a browser SFTP run after a reload cut the one before it", () => {
  test("deletes the earlier run's waiting hello, says nothing, and meets the partner", async () => {
    const kept: { run?: KeptRun } = {};
    const first = cuttable();
    void open({ runRecord: recordOver(kept), server: first.server });
    await vi.advanceTimersByTimeAsync(100);
    first.cut();
    const cutId = kept.run?.id ?? "";
    expect([...files.keys()].join()).toContain(`${cutId}-hello-`);

    const onPartnerRunEnded = vi.fn();
    const resumed = open({ runRecord: recordOver(kept), onPartnerRunEnded });
    await vi.advanceTimersByTimeAsync(100);
    expect([...files.keys()].join()).not.toContain(cutId);
    expect(kept.run?.partnerId).toBeUndefined();
    expect([...files.keys()].join()).toContain(`${kept.run?.id}-hello-`);

    const both = Promise.all([resumed, open()]);
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    const met = await both;
    expect(new Set(met.map((run) => run.handshakeRole)).size).toBe(2);
    expect(kept.run?.partnerId).toBeDefined();
    expect(onPartnerRunEnded).not.toHaveBeenCalled();
  });

  test("ends a bound partner's run as a key exchange abort does, and says so", async () => {
    const kept: { run?: KeptRun } = {};
    const first = cuttable();
    const met = Promise.all([
      open({ runRecord: recordOver(kept), server: first.server }),
      open(),
    ]);
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    const [, partner] = await met;
    first.cut();
    expect(kept.run?.partnerId).toBeDefined();

    const onPartnerRunEnded = vi.fn();
    const read = partner.connection.receive();
    const resumed = open({ runRecord: recordOver(kept), onPartnerRunEnded });
    await vi.advanceTimersByTimeAsync(MINUTE_MS / 2);
    expect(await read).toEqual({ kexMsg: "abort" });
    const closed = partner.connection.close();
    await vi.advanceTimersByTimeAsync(MINUTE_MS / 2);
    await closed;
    expect(onPartnerRunEnded).toHaveBeenCalledOnce();

    const both = Promise.all([resumed, open()]);
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    expect(new Set((await both).map((run) => run.handshakeRole)).size).toBe(2);
  });
});

describe("a browser SFTP run whose session dropped", () => {
  /** Meet a partner and pass it one message. */
  async function exchanges(resumed: ReturnType<typeof open>): Promise<void> {
    const both = Promise.all([resumed, open()]);
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    const [own, partner] = await both;
    expect(new Set([own.handshakeRole, partner.handshakeRole]).size).toBe(2);
    const read = partner.connection.receive();
    await own.connection.send({ from: "the inviter" });
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    expect(await read).toEqual({ from: "the inviter" });
  }

  for (const [name, next] of [
    ["a retry on its page", "retry"],
    ["a reload after a retry that dropped too", "reload"],
  ] as const) {
    test(`leaves its hello, which ${name} clears before it meets a partner`, async () => {
      const kept: { run?: KeptRun } = {};
      const left: Array<string> = [];
      for (let drops = next === "retry" ? 1 : 2; drops > 0; drops--) {
        const dropped = cuttable();
        const run = open({
          runRecord: recordOver(kept),
          server: dropped.server,
        });
        await vi.advanceTimersByTimeAsync(100);
        dropped.lose();
        await vi.advanceTimersByTimeAsync(MINUTE_MS);
        await expect(run).rejects.toThrow("the session was lost");
        left.push(kept.run?.id ?? "nothing kept");
        expect([...files.keys()].join()).toContain(`${left.at(-1)}-hello-`);
      }
      const onPartnerRunEnded = vi.fn();
      const resumed = open({ runRecord: recordOver(kept), onPartnerRunEnded });
      await vi.advanceTimersByTimeAsync(100);
      for (const id of left) expect([...files.keys()].join()).not.toContain(id);
      await exchanges(resumed);
      expect(onPartnerRunEnded).not.toHaveBeenCalled();
    });

    test(`leaves a bound partner, whose run ${name} ends`, async () => {
      const kept: { run?: KeptRun } = {};
      const first = cuttable();
      const met = Promise.all([
        open({ runRecord: recordOver(kept), server: first.server }),
        open(),
      ]);
      await vi.advanceTimersByTimeAsync(MINUTE_MS);
      const [own, partner] = await met;
      first.lose();
      const closing = own.connection.close();
      await vi.advanceTimersByTimeAsync(MINUTE_MS);
      await closing;
      expect(kept.run?.partnerId).toBeDefined();
      if (next === "reload") {
        // Dropped before it cleared anything, so the first run stays recorded.
        const refused = cuttable();
        refused.lose();
        const run = open({
          runRecord: recordOver(kept),
          server: refused.server,
        });
        await vi.advanceTimersByTimeAsync(MINUTE_MS);
        await expect(run).rejects.toThrow("the session was lost");
        expect(kept.run?.partnerId).toBeDefined();
      }

      const onPartnerRunEnded = vi.fn();
      const read = partner.connection.receive();
      const resumed = open({ runRecord: recordOver(kept), onPartnerRunEnded });
      await vi.advanceTimersByTimeAsync(MINUTE_MS / 2);
      expect(await read).toEqual({ kexMsg: "abort" });
      const closed = partner.connection.close();
      await vi.advanceTimersByTimeAsync(MINUTE_MS / 2);
      await closed;
      expect(onPartnerRunEnded).toHaveBeenCalledOnce();
      await exchanges(resumed);
    });
  }

  test("records and starts nothing where it is cancelled while its record is read", async () => {
    const stop = new AbortController();
    let answer = (): void => undefined;
    const began = vi.fn();
    const interrupted = vi.fn(
      () =>
        new Promise<undefined>((resolve) => {
          answer = () => resolve(undefined);
        }),
    );
    const run = open({
      runRecord: { ...recordOver({}), interrupted, began },
      signal: stop.signal,
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(interrupted).toHaveBeenCalledOnce();
    stop.abort(new Error("stopped"));
    answer();
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    await expect(run).rejects.toThrow("stopped");
    expect(began).not.toHaveBeenCalled();
    expect([...files.keys()]).toEqual([]);
  });

  test("is forgotten where the operator stopped it over a live session", async () => {
    const kept: { run?: KeptRun } = {};
    const stop = new AbortController();
    const run = open({ runRecord: recordOver(kept), signal: stop.signal });
    await vi.advanceTimersByTimeAsync(100);
    expect(kept.run).toBeDefined();
    stop.abort(new Error("stopped"));
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    await expect(run).rejects.toThrow("stopped");
    expect(kept.run).toBeUndefined();
    expect([...files.keys()]).toEqual([]);
  });
});
