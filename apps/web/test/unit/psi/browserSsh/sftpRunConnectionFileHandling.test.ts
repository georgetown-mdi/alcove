import { describe, expect, test, vi } from "vitest";

import {
  failureCauseOf,
  failureCauseSentence,
} from "@alcove/failure-causes/failureCause";
import { DEFAULT_PEER_TIMEOUT_MS } from "@alcove/connection-settings/waitDefaults";

import {
  SftpNoSuchFileError,
  SftpPermissionDeniedError,
} from "@psi/transport/browserSsh/sftp/sftpErrors";
import { BrowserSftpFileHandlingMismatchError } from "@psi/transport/browserSftpFileHandlingMismatch";
import { BrowserSftpFolderError } from "@psi/transport/browserSftpFolderError";
import { failureFor } from "@exchange/runFailure";
import { openSftpRunConnection } from "@psi/transport/sftpRunConnection";
import { withRunPeerWait } from "@psi/transport/sftpRunPeerWait";

import type {
  FileInfo,
  FileTransportClient,
} from "@alcove/core/connection/fileSyncConnection";
import type { RunConnection } from "@psi/transport/runConnection";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";

// The browser run over each file handling an invitation can state, on a server
// held in memory. A partner whose hello states another stops the run at the
// hello, with the catalog's file-handling-mismatch cause, and nothing on its
// chain names a configuration key.

const DIRECTORY = "/exchange";
const RETAIN = {
  retainFiles: true,
  locklessRendezvous: true,
  timestampInFilename: true,
};
const PARTNER_ID = "00000000-0000-4000-8000-000000000001";

/** `modified` is when each file was written; one it does not name was written
 * as it is listed. */
function transportHolding(
  files: Map<string, Buffer>,
  modified: ReadonlyMap<string, number> = new Map(),
): FileTransportClient {
  const namesIn = (directory: string): Array<FileInfo> =>
    [...files.entries()]
      .filter(([path]) => path.slice(0, path.lastIndexOf("/")) === directory)
      .map(([path, body]) => ({
        name: path.slice(directory.length + 1),
        modifyTime: modified.get(path) ?? Date.now(),
        size: body.length,
      }));
  return {
    connect: vi.fn(() => Promise.resolve()),
    end: vi.fn(() => Promise.resolve()),
    list: (directory) => Promise.resolve(namesIn(directory)),
    get: (path) => {
      const body = files.get(path);
      return body === undefined
        ? Promise.reject(new Error(`no file at ${path}`))
        : Promise.resolve(body);
    },
    put: (source, destination) => {
      files.set(
        destination,
        Array.isArray(source)
          ? Buffer.concat(source)
          : Buffer.isBuffer(source)
            ? source
            : Buffer.from(String(source)),
      );
      return Promise.resolve();
    },
    delete: (path) => {
      files.delete(path);
      return Promise.resolve();
    },
    safeDelete: (path) => {
      files.delete(path);
      return Promise.resolve();
    },
    rename: (from, to) => {
      const body = files.get(from);
      if (body === undefined)
        return Promise.reject(new Error(`no file at ${from}`));
      files.delete(from);
      files.set(to, body);
      return Promise.resolve();
    },
    createExclusive: (path) => {
      if (files.has(path)) {
        const exists = Object.assign(new Error(`${path} exists`), {
          code: "EEXIST",
        });
        return Promise.reject(exists);
      }
      files.set(path, Buffer.alloc(0));
      return Promise.resolve();
    },
    exists: (path) => Promise.resolve(files.has(path)),
  };
}

/** Open a browser run over `files`, in `folders`, with `options`. */
function openOver(
  files: Map<string, Buffer>,
  folders: Pick<
    SFTPConnectionConfig["server"],
    "path" | "inboundPath" | "outboundPath"
  >,
  options: SFTPConnectionConfig["options"],
  transport: FileTransportClient = transportHolding(files),
): Promise<RunConnection> {
  return openSftpRunConnection({
    connection: {
      channel: "sftp",
      server: {
        host: "sftp.example.org",
        ...folders,
        username: "ana",
        hostKeyFingerprint: [
          "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s",
        ],
      },
      options: { peerTimeoutMs: 5_000, pollIntervalMs: 10, ...options },
    },
    relayUrl: "wss://relay.example.org/sftp",
    password: "typed at the run",
    signal: new AbortController().signal,
    transport: () => transport,
  });
}

const failureOf = (opened: Promise<unknown>): Promise<unknown> =>
  opened.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );

function messagesThrough(error: unknown): string {
  const messages: Array<string> = [];
  for (let at: unknown = error; at instanceof Error; at = at.cause)
    messages.push(at.message);
  return messages.join("\n");
}

describe("a browser SFTP run whose partner handles the files differently", () => {
  test.each([
    [
      "keeps every file",
      { locklessRendezvous: true, retainFiles: true },
      "retain-files",
    ],
    [
      "meets without the lock",
      { locklessRendezvous: true, retainFiles: false },
      "lockless-rendezvous",
    ],
  ] as const)(
    "a partner hello that %s fails with the catalog's sentence, naming no configuration key",
    async (_, flags, setting) => {
      const hello = Buffer.from(JSON.stringify(flags));
      const files = new Map<string, Buffer>([
        [`${DIRECTORY}/${PARTNER_ID}-hello-${hello.length}.json`, hello],
      ]);
      const failure = await failureOf(openOver(files, { path: DIRECTORY }, {}));

      expect(failure).toBeInstanceOf(BrowserSftpFileHandlingMismatchError);
      const cause = {
        kind: "file-handling-mismatch",
        setting,
        thisSideOn: false,
      } as const;
      expect(failureCauseOf(failure)).toEqual(cause);
      const messages = messagesThrough(failure);
      expect(messages).toBe(failureCauseSentence(cause));
      expect(messages).not.toMatch(/retain_files|lockless_rendezvous/);
    },
  );

  test("a partner that deletes the files stops a run that keeps them, with this side named", async () => {
    const hello = Buffer.from(
      JSON.stringify({ locklessRendezvous: true, retainFiles: false }),
    );
    const files = new Map([
      [`${DIRECTORY}/${PARTNER_ID}-hello-${hello.length}.json`, hello],
    ]);
    const failure = await failureOf(
      openOver(files, { path: DIRECTORY }, RETAIN),
    );
    expect(failure).toBeInstanceOf(BrowserSftpFileHandlingMismatchError);
    expect(failureCauseOf(failure)).toEqual({
      kind: "file-handling-mismatch",
      setting: "retain-files",
      thisSideOn: true,
    });
  });
});

describe("a browser SFTP run whose files are kept", () => {
  /** One run of both sides: each sends its own text and returns what it
   * received. */
  async function runBoth(
    files: Map<string, Buffer>,
    [first, second]: [
      Parameters<typeof openOver>[1],
      Parameters<typeof openOver>[1],
    ],
    [firstText, secondText]: [string, string],
  ): Promise<[unknown, unknown]> {
    const [one, two] = await Promise.all([
      openOver(files, first, RETAIN),
      openOver(files, second, RETAIN),
    ]);
    await Promise.all([
      one.connection.send(firstText),
      two.connection.send(secondText),
    ]);
    const received = await Promise.all([
      one.connection.receive(),
      two.connection.receive(),
    ]);
    await Promise.all([one.connection.close(), two.connection.close()]);
    return received;
  }

  test.each([
    ["one folder", { path: DIRECTORY }, { path: DIRECTORY }],
    [
      "separate folders",
      { inboundPath: "/a-to-b", outboundPath: "/b-to-a" },
      { inboundPath: "/b-to-a", outboundPath: "/a-to-b" },
    ],
  ] as const)(
    "a second run in %s reads none of the first run's files and leaves them as they were",
    async (_, first, second) => {
      const files = new Map<string, Buffer>();
      expect(
        await runBoth(files, [first, second], ["one, run 1", "two, run 1"]),
      ).toEqual(["two, run 1", "one, run 1"]);
      const kept = new Map(files);
      expect(kept.size).toBeGreaterThan(0);

      expect(
        await runBoth(files, [first, second], ["one, run 2", "two, run 2"]),
      ).toEqual(["two, run 2", "one, run 2"]);
      for (const [path, body] of kept) expect(files.get(path)).toEqual(body);
      expect(files.size).toBeGreaterThan(kept.size);
    },
  );
});

describe("a browser SFTP run that found only an older file of the partner's", () => {
  const MESSAGE =
    "A file from your partner is in the folder, but it is older than this " +
    "run accepts, so it was taken for an earlier exchange's. Ask your " +
    "partner to start their run again, then try again.";

  async function runOverOlderHello(): Promise<unknown> {
    const hello = Buffer.from(JSON.stringify(RETAIN));
    const path = `${DIRECTORY}/${PARTNER_ID}-hello-${hello.length}.json`;
    const files = new Map([[path, hello]]);
    return failureOf(
      openOver(
        files,
        { path: DIRECTORY },
        { ...RETAIN, peerTimeoutMs: 100 },
        transportHolding(files, new Map([[path, Date.now() - 60_000]])),
      ),
    );
  }

  test.each(["inviter", "acceptor"] as const)(
    "says so in the %s's alert, with a retry",
    async (seat) => {
      const error = await runOverOlderHello();
      expect(failureCauseOf(error)).toMatchObject({
        kind: "partner-never-arrived",
        ignoredHello: { windowMs: 100 },
      });
      const failure = failureFor("exchange", error, { seat });
      expect(failure).toMatchObject({
        title: "Your partner's file was too old for this run",
        message: MESSAGE,
        retry: "offered",
      });
      expect(failure.partnerNoShow).toBeUndefined();
      expect(failure.reportedCause).toBeUndefined();
    },
  );

  test("leaves a run that found no file of the partner's its own alert", async () => {
    const error = await failureOf(
      openOver(
        new Map(),
        { path: DIRECTORY },
        { ...RETAIN, peerTimeoutMs: 100 },
      ),
    );
    expect(failureCauseOf(error)?.kind).toBe("partner-never-arrived");
    expect(failureFor("exchange", error, { seat: "inviter" })).toMatchObject({
      partnerNoShow: true,
    });
  });
});

describe("a browser SFTP run whose tab closed while it waited, in separate folders", () => {
  const FOLDERS = { inboundPath: "/from-partner", outboundPath: "/to-partner" };
  const SWAPPED = { inboundPath: "/to-partner", outboundPath: "/from-partner" };
  const HELLO = Buffer.from(
    JSON.stringify({ locklessRendezvous: true, retainFiles: true }),
  );
  const LEFTOVER = `${PARTNER_ID}-hello-${HELLO.length}.json`;

  const leftFor = (ageMs: number) => {
    const path = `/to-partner/${LEFTOVER}`;
    const files = new Map([[path, HELLO]]);
    return {
      files,
      transport: transportHolding(files, new Map([[path, Date.now() - ageMs]])),
    };
  };

  test.each(["inviter", "acceptor"] as const)(
    "is refused within the age, and the %s's alert names the file, the age and a retry",
    async (seat) => {
      const { files, transport } = leftFor(1_000);
      const error = await failureOf(
        openOver(
          files,
          FOLDERS,
          { ...RETAIN, ignoreFilesOlderThanMs: 3_600_000 },
          transport,
        ),
      );
      const failure = failureFor("exchange", error, { seat });
      expect(failure).toMatchObject({
        title: "A file from an earlier attempt is in the way",
        message:
          "A file from an earlier attempt that did not finish is still in " +
          `the folder /to-partner on the server: ${LEFTOVER}. Try again once ` +
          "it is more than 1 hour old, or delete it on the server and try " +
          "again.",
        retry: "offered",
      });
      expect(failure.reportedCause).toBeUndefined();
    },
  );

  test("meets the partner once the file is past the age on both sides", async () => {
    const { files, transport } = leftFor(60_000);
    const [one, two] = await Promise.all([
      openOver(files, FOLDERS, RETAIN, transport),
      openOver(files, SWAPPED, RETAIN, transport),
    ]);
    await one.connection.send("from one");
    expect(await two.connection.receive()).toBe("from one");
    await Promise.all([one.connection.close(), two.connection.close()]);
    expect(files.get(`/to-partner/${LEFTOVER}`)).toEqual(HELLO);
  });
});

describe("a run whose wait for the partner is shortened", () => {
  const connection = (
    options: SFTPConnectionConfig["options"],
  ): SFTPConnectionConfig => ({
    channel: "sftp",
    server: { host: "sftp.example.org", username: "ana" },
    options,
  });

  test.each([
    ["the default wait", {}, DEFAULT_PEER_TIMEOUT_MS],
    ["the connection's own wait", { peerTimeoutMs: 9_000 }, 9_000],
    [
      "the connection's own age",
      { peerTimeoutMs: 9_000, ignoreFilesOlderThanMs: "infinite" },
      "infinite",
    ],
  ] as const)(
    "takes %s as the age of an earlier exchange's files where they are kept",
    (_, own, age) => {
      expect(
        withRunPeerWait(connection({ ...RETAIN, ...own }), 50).options,
      ).toEqual({ ...RETAIN, peerTimeoutMs: 50, ignoreFilesOlderThanMs: age });
    },
  );

  test("takes a wait longer than the connection's own as the age", () => {
    expect(
      withRunPeerWait(connection({ ...RETAIN, peerTimeoutMs: 50 }), 9_000)
        .options,
    ).toEqual({
      ...RETAIN,
      peerTimeoutMs: 9_000,
      ignoreFilesOlderThanMs: 9_000,
    });
  });

  test("sets no age where the files are deleted", () => {
    expect(withRunPeerWait(connection({}), 50).options).toEqual({
      peerTimeoutMs: 50,
    });
  });

  test("meets a partner that began waiting longer ago than the run waits", async () => {
    const hello = Buffer.from(
      JSON.stringify({ locklessRendezvous: true, retainFiles: false }),
    );
    const path = `${DIRECTORY}/${PARTNER_ID}-hello-${hello.length}.json`;
    const files = new Map([[path, hello]]);
    const failure = await failureOf(
      openOver(
        files,
        { path: DIRECTORY },
        withRunPeerWait(connection(RETAIN), 1_000).options,
        transportHolding(files, new Map([[path, Date.now() - 60_000]])),
      ),
    );
    expect(failure).toBeInstanceOf(BrowserSftpFileHandlingMismatchError);
  });
});

describe("a browser SFTP run whose folder cannot be used", () => {
  const FOLDERS = { inboundPath: "/from-partner", outboundPath: "/to-partner" };

  test.each([
    ["inbound", "/from-partner"],
    ["outbound", "/to-partner"],
  ])("a missing %s folder is named", async (_, missing) => {
    const transport = transportHolding(new Map());
    const list = transport.list.bind(transport);
    transport.list = (path) =>
      path === missing
        ? Promise.reject(
            new SftpNoSuchFileError("No such file", { name: "listing", path }),
          )
        : list(path);
    const failure = await failureOf(
      openOver(new Map(), FOLDERS, RETAIN, transport),
    );
    expect(failure).toBeInstanceOf(BrowserSftpFolderError);
    expect(failure).toMatchObject({ problem: "missing", folder: missing });
    expect(failureCauseOf(failure)).toEqual({
      kind: "folder-missing",
      path: missing,
      code: "ENOENT",
    });
  });

  test("a folder the account cannot list is named", async () => {
    const transport = transportHolding(new Map());
    transport.list = (path) =>
      Promise.reject(
        new SftpPermissionDeniedError("Permission denied", {
          name: "listing",
          path,
        }),
      );
    expect(
      await failureOf(openOver(new Map(), FOLDERS, RETAIN, transport)),
    ).toMatchObject({ problem: "not-readable", folder: "/from-partner" });
  });

  test.each([
    ["the outbound folder", FOLDERS, RETAIN, "/to-partner"],
    ["the one folder", { path: DIRECTORY }, {}, DIRECTORY],
    ["the account's home directory", {}, {}, ""],
    ["the server's root", { path: "/" }, {}, "/"],
    [
      "the outbound folder, writing without renaming",
      FOLDERS,
      { ...RETAIN, writeWithoutRenaming: true },
      "/to-partner",
    ],
    [
      "the one folder, writing without renaming under a set name",
      { path: DIRECTORY },
      { writeWithoutRenaming: true, peerId: "county-clerk" },
      DIRECTORY,
    ],
  ])("a refused write names %s", async (_, folders, options, folder) => {
    const transport = transportHolding(new Map());
    transport.put = (_source, destination) =>
      Promise.reject(
        new SftpPermissionDeniedError("Permission denied", {
          name: "open",
          path: destination,
        }),
      );
    const failure = await failureOf(
      openOver(new Map(), folders, options, transport),
    );
    expect(failure).toBeInstanceOf(BrowserSftpFolderError);
    expect(failure).toMatchObject({ problem: "not-writable", folder });
  });

  test("a refused joining sentinel names the folder, writing without renaming", async () => {
    const hello = Buffer.from(
      JSON.stringify({ locklessRendezvous: false, retainFiles: false }),
    );
    const files = new Map([
      [`${DIRECTORY}/${PARTNER_ID}-hello-${hello.length}.json`, hello],
    ]);
    const transport = transportHolding(files);
    transport.put = (_source, destination) =>
      Promise.reject(
        new SftpPermissionDeniedError("Permission denied", {
          name: "open",
          path: destination,
        }),
      );
    const failure = await failureOf(
      openOver(
        files,
        { path: DIRECTORY },
        { writeWithoutRenaming: true },
        transport,
      ),
    );
    expect(failure).toBeInstanceOf(BrowserSftpFolderError);
    expect(failure).toMatchObject({
      problem: "not-writable",
      folder: DIRECTORY,
    });
  });

  test("a partner file the account cannot read is not reported as the folder", async () => {
    // The partner's hello has the same shape of name as this run's own.

    const hello = Buffer.from(JSON.stringify(RETAIN));
    const files = new Map([
      [`/from-partner/${PARTNER_ID}-hello-${hello.length}.json`, hello],
    ]);
    const transport = transportHolding(files);
    transport.get = (path) =>
      Promise.reject(
        new SftpPermissionDeniedError("Permission denied", {
          name: "open",
          path,
        }),
      );
    const failure = await failureOf(
      openOver(files, FOLDERS, { ...RETAIN, peerTimeoutMs: 200 }, transport),
    );
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(BrowserSftpFolderError);
  });
});
