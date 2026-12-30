import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { openSftpRunConnection } from "@psi/transport/sftpRunConnection";

import { transportHolding } from "../../../utils/inMemorySftpTransport";

import type { FileTransportClient } from "@alcove/file-sync/fileSyncConnection";
import type { SftpRunRecord } from "@psi/transport/sftpRunConnection";

// A browser SFTP run started after a reload cut the run before it, on a server
// held in memory: it clears what that run left, tells a partner bound to it to
// stop, and keeps its own id for the next.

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

type KeptRun = { id: string; partnerArrived: boolean };

/** A record as the page keeps it, over `kept`. */
function recordOver(kept: { run?: KeptRun }): SftpRunRecord {
  return {
    interrupted: () => kept.run,
    began: (id) => (kept.run = { id, partnerArrived: false }),
    partnerArrived: (id) => (kept.run = { id, partnerArrived: true }),
  };
}

/** A server whose session ends for good, as a closed page's does. */
function cuttable(): { server: FileTransportClient; cut: () => void } {
  const inner = transportHolding(files);
  let gone = false;
  const server = new Proxy(inner, {
    get: (target, member) => {
      const operation = Reflect.get(target, member) as unknown;
      if (typeof operation !== "function") return operation;
      return (...args: Array<unknown>) =>
        gone
          ? new Promise(() => undefined)
          : (operation as (...a: Array<unknown>) => unknown).apply(
              target,
              args,
            );
    },
  });
  return { server, cut: () => (gone = true) };
}

function open(
  options: {
    runRecord?: SftpRunRecord;
    onPartnerRunEnded?: () => void;
    server?: FileTransportClient;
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
    expect(kept.run?.partnerArrived).toBe(false);
    expect([...files.keys()].join()).toContain(`${kept.run?.id}-hello-`);

    const both = Promise.all([resumed, open()]);
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    const met = await both;
    expect(new Set(met.map((run) => run.handshakeRole)).size).toBe(2);
    expect(kept.run?.partnerArrived).toBe(true);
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
    expect(kept.run?.partnerArrived).toBe(true);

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
