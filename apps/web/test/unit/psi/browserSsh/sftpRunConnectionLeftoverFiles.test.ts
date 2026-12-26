import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { OtherRunFilesAtEntryError } from "@alcove/errors/errors";

import { failureFor } from "@exchange/runFailure";
import { openSftpRunConnection } from "@psi/transport/sftpRunConnection";

import { transportHolding } from "../../../utils/inMemorySftpTransport";

import type { FileTransportClient } from "@alcove/core/connection/fileSyncConnection";
import type { RunConnection } from "@psi/transport/runConnection";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";

// A browser SFTP run started where another run's files are still in the
// folder, on a server held in memory. The web app has no control that deletes
// them, so its alert states the wait and the deletion on the server.

const DIRECTORY = "/exchange";
const MINUTE_MS = 60_000;
const RETAIN = {
  retainFiles: true,
  locklessRendezvous: true,
  timestampInFilename: true,
};
const ONE = "00000000-0000-4000-8000-000000000001";
const TWO = "00000000-0000-4000-8000-000000000002";
const BY_HAND =
  "check that neither you nor your partner has an exchange running in this " +
  "folder, delete them on the server or ask whoever runs the server to, then " +
  "try again.";
const WAIT =
  "A run that has just stopped can take about a minute to clear its files, " +
  "so wait a minute, then try again. If this happens again, ";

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

function open(
  options: SFTPConnectionConfig["options"] = {},
  path: string | undefined = DIRECTORY,
  {
    signal = ended.signal,
    server = transportHolding(files),
  }: { signal?: AbortSignal; server?: FileTransportClient } = {},
): Promise<RunConnection> {
  const opened = openSftpRunConnection({
    connection: {
      channel: "sftp",
      server: {
        host: "sftp.example.org",
        path,
        username: "ana",
        hostKeyFingerprint: [
          "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s",
        ],
      },
      options: { peerTimeoutMs: 10 * MINUTE_MS, ...options },
    },
    relayUrl: "wss://relay.example.org/sftp",
    password: "typed at the run",
    signal,
    transport: () => server,
  });
  opened.catch(() => {});
  return opened;
}

async function openBoth(): Promise<[RunConnection, RunConnection]> {
  const both = Promise.all([open(), open()]);
  await vi.advanceTimersByTimeAsync(MINUTE_MS);
  return both;
}

async function refusalOf(opened: Promise<unknown>): Promise<unknown> {
  const error = await opened.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(OtherRunFilesAtEntryError);
  return error;
}

/** The hello a run waiting in its folder leaves when its tab closes. */
function leaveHello(id: string, flags: object): string {
  const hello = Buffer.from(JSON.stringify(flags));
  const name = `${id}-hello-${hello.length}.json`;
  files.set(`${DIRECTORY}/${name}`, hello);
  return name;
}

describe("a browser SFTP run started over a stopped run's unread message", () => {
  test.each(["inviter", "acceptor"] as const)(
    "is refused, and the %s's alert says to wait a minute, after which it runs",
    async (seat) => {
      const [one, two] = await openBoth();
      expect(files.size).toBe(0);
      await two.connection.close();
      await one.connection.send("unread");
      const closing = one.connection.close();
      await vi.advanceTimersByTimeAsync(100);

      const [path] = [...files.keys()];
      const failure = failureFor("exchange", await refusalOf(open()), {
        seat,
        channel: "sftp",
      });
      expect(failure).toEqual({
        category: "exchange",
        title: "A file from another run is in the way",
        message:
          "A file from another run is still in the folder /exchange on the " +
          `server: ${path.slice(DIRECTORY.length + 1)}. ${WAIT}` +
          BY_HAND.replace("delete them", "delete it"),
        retry: "offered",
      });

      await vi.advanceTimersByTimeAsync(MINUTE_MS);
      await closing;
      expect(files.size).toBe(0);
      const met = await openBoth();
      expect(new Set(met.map((run) => run.handshakeRole)).size).toBe(2);
    },
  );
});

describe("a browser SFTP run that keeps its files, started while a stopped run is deleting its hello", () => {
  test("is told to wait a minute, after which it meets its partner", async () => {
    const options = { ...RETAIN, ignoreFilesOlderThanMs: "infinite" as const };
    const server = transportHolding(files);
    let answer = () => {};
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });

    const stop = new AbortController();
    const stopped = open(options, DIRECTORY, {
      signal: stop.signal,
      server: {
        ...server,
        safeDelete: (path) => answered.then(() => server.safeDelete(path)),
      },
    });
    await vi.advanceTimersByTimeAsync(100);
    stop.abort(new Error("stopped"));
    await vi.advanceTimersByTimeAsync(100);
    const [stoppedHello] = [...files.keys()];

    // The partner's hello is written, and its next listing is slow, so it has
    // not yet answered the stopped run's hello.
    const partner = open(options, DIRECTORY, {
      server: {
        ...server,
        list: (directory) =>
          files.size < 2
            ? server.list(directory)
            : answered.then(() => server.list(directory)),
      },
    });
    await vi.advanceTimersByTimeAsync(100);
    const names = [...files.keys()].map((path) =>
      path.slice(DIRECTORY.length + 1),
    );
    expect(names).toHaveLength(2);
    const failure = failureFor("exchange", await refusalOf(open(options)));
    expect(failure.message).toBe(
      "Files from another run are still in the folder /exchange on the " +
        `server: ${names.join(", ")}. ${WAIT}${BY_HAND}`,
    );

    answer();
    await expect(stopped).rejects.toThrow("stopped");
    expect(files.has(stoppedHello)).toBe(false);
    const both = Promise.all([partner, open(options)]);
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    const met = await both;
    expect(new Set(met.map((run) => run.handshakeRole)).size).toBe(2);
  });
});

describe("a browser SFTP run over files no run is left to clear", () => {
  test("lists a hello beside the refused file, since a run over that hello alone would take it for the partner's", async () => {
    const hello = leaveHello(ONE, {
      locklessRendezvous: false,
      retainFiles: false,
    });
    const lock = `${ONE}-${TWO}-lock.json`;
    files.set(`${DIRECTORY}/${lock}`, Buffer.alloc(0));
    const failure = failureFor("exchange", await refusalOf(open()));
    expect(failure.message).toBe(
      "Files from another run are still in the folder /exchange on the " +
        `server: ${lock}, ${hello}. ${WAIT}${BY_HAND}`,
    );
  });

  test("states the same steps over two waiting runs' files", async () => {
    const flags = { locklessRendezvous: false, retainFiles: false };
    const names = [leaveHello(ONE, flags), leaveHello(TWO, flags)];
    const failure = failureFor("exchange", await refusalOf(open()));
    expect(failure.message).toBe(
      "Files from another run are still in the folder /exchange on the " +
        `server: ${names.join(", ")}. ${WAIT}${BY_HAND}`,
    );
  });

  test.each([
    [
      3_600_000,
      "try again once they are more than 1 hour old. To run sooner, ",
    ],
    ["infinite", ""],
  ] as const)(
    "where the files are kept and ignored past %s, states what clears them",
    async (ignoreFilesOlderThanMs, step) => {
      const names = [leaveHello(ONE, RETAIN), leaveHello(TWO, RETAIN)];
      const failure = failureFor(
        "exchange",
        await refusalOf(open({ ...RETAIN, ignoreFilesOlderThanMs })),
      );
      expect(failure.message).toBe(
        "Files from another run are still in the folder /exchange on the " +
          `server: ${names.join(", ")}. ${WAIT}${step}${BY_HAND}`,
      );
      expect(failure.reportedCause).toBeUndefined();
    },
  );

  test("counts the files past the sixth, and names the account's home folder", async () => {
    for (let n = 0; n < 8; n++)
      files.set(`/${ONE}-${n}.json`, Buffer.from("x"));
    const failure = failureFor("exchange", await refusalOf(open({}, "")));
    expect(failure.message).toContain(
      "still in the account's home folder on the server: ",
    );
    expect(failure.message).toContain(`${ONE}-5.json and 2 more. `);
    expect(failure.message).not.toContain(`${ONE}-6.json`);
  });
});
