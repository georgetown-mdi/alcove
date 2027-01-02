import { describe, expect, test, vi } from "vitest";

import {
  DirectoryListingBoundsError,
  FrameSizeExceededError,
  HostKeyRefusedError,
  TransportOperationStalledError,
  TransportWriteIndeterminateError,
} from "@alcove/errors/errors";
import {
  failureCauseError,
  failureCauseOf,
} from "@alcove/failure-causes/failureCause";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import {
  FILE_HEAD_BYTES,
  attemptDelete,
  endsRunAtOnce,
  failedByLosingItsSession,
  fileRead,
  indeterminateWriteError,
  isReadSizeRefusal,
  putReissueFor,
  reissueDelete,
  reissueDirectPut,
  reissueExclusiveCreate,
  reissueRename,
  renameCutOffTwice,
  sessionLostAgainError,
} from "../src/sftpOperationRecovery.ts";

// What a repeat of an interrupted SFTP operation is taken to mean, case by case
// from docs/spec/SFTP_SESSION_RECOVERY.md, "Re-issuing an operation". Which
// session a repeat runs on, and that the rules never reach a first attempt, are
// each transport's own tests.

const withCode = (code: number | string): Error =>
  Object.assign(new Error(`status ${code}`), { code });

const lost = new Error("the session dropped");

/** An attempt that resolves, or rejects with `failure`. */
const attempt = (failure?: unknown) =>
  vi.fn((): Promise<void> =>
    failure === undefined
      ? Promise.resolve()
      : Promise.reject(failure as Error),
  );

/** Expect `write` to reject as undetermined, over `cause`, naming `path`. */
async function expectUndetermined(
  write: Promise<unknown>,
  cause: unknown,
  path: string,
): Promise<void> {
  const error: unknown = await write.then(
    () => undefined,
    (rejection: unknown) => rejection,
  );
  expect(error).toBeInstanceOf(TransportWriteIndeterminateError);
  expect((error as Error).cause).toBe(cause);
  expect((error as Error).message).toContain(`Destination: ${path}`);
}

describe("a repeat that lost its session too", () => {
  test("names the server's limit, over the repeat's own failure", () => {
    const error = sessionLostAgainError(lost);
    expect(failureCauseOf(error)).toEqual({ kind: "sftp-sessions-cut-off" });
    expect(error).toHaveProperty("cause", lost);
  });

  test.each([
    ["an undetermined write", indeterminateWriteError(lost, "/out/1.json")],
    ["a stall", new TransportOperationStalledError("stalled")],
  ])("%s, which the callers test for, is returned as it is", (_name, error) => {
    expect(sessionLostAgainError(error)).toBe(error);
  });
});

describe("which failure ends the run at once", () => {
  test.each<[string, unknown]>([
    ["an operation cut off twice", sessionLostAgainError(lost)],
    ["a refused host key", new HostKeyRefusedError("refused key")],
    [
      "a refused sign-in",
      failureCauseError({ kind: "sftp-sign-in-refused", username: "a" }),
    ],
    [
      "an unfinished sign-in",
      failureCauseError({ kind: "sftp-sign-in-unfinished", username: "a" }),
    ],
  ])("%s does", (_name, error) => {
    expect(endsRunAtOnce(error)).toBe(true);
  });

  test.each<[string, unknown]>([
    ["a lost session", lost],
    ["a missing file", withCode(2)],
    [
      "a server out of reach",
      failureCauseError({
        kind: "sftp-server-unreachable",
        host: "sftp.example.org",
        port: 22,
        failure: "no-connection",
        code: "ECONNREFUSED",
      }),
    ],
  ])("%s does not", (_name, error) => {
    expect(endsRunAtOnce(error)).toBe(false);
  });
});

describe("which rejection is a rename cut off twice", () => {
  test.each<[string, unknown]>([
    ["no code", lost],
    ["a code of this side's own", withCode("ERR_NOT_CONNECTED")],
  ])("a second loss with %s is", (_name, again) => {
    expect(renameCutOffTwice(sessionLostAgainError(again))).toBe(true);
  });

  test.each<[string, unknown]>([
    ...[2, 3, 4].map((code): [string, unknown] => [
      `a second loss once the server had answered status ${code}`,
      sessionLostAgainError(withCode(code)),
    ]),
    ["a first loss", lost],
    ["a refusal", withCode(4)],
    ["a stall", new TransportOperationStalledError("stalled")],
    ["an undetermined write", indeterminateWriteError(lost, "/out/1.json")],
    // A host key refused over the loss ends the run by its own class.
    [
      "an error over a second loss",
      new Error("refused", { cause: sessionLostAgainError(lost) }),
    ],
  ])("%s is not", (_name, error) => {
    expect(renameCutOffTwice(error)).toBe(false);
  });
});

describe("which failure is the loss of the session", () => {
  test.each([
    ["an oversized file", new FrameSizeExceededError("too large")],
    ["an oversized listing", new DirectoryListingBoundsError("too many")],
  ])("%s is final whatever became of the session", (_name, error) => {
    expect(isReadSizeRefusal(error)).toBe(true);
    expect(failedByLosingItsSession(error)).toBe(false);
  });

  test("a stall is not a loss, nor a size refusal", () => {
    const stall = new TransportOperationStalledError("stalled");
    expect(isReadSizeRefusal(stall)).toBe(false);
    expect(failedByLosingItsSession(stall)).toBe(false);
  });

  test("any other failure on a session since gone is a loss, whatever its text", () => {
    for (const error of [
      lost,
      withCode("ERR_NOT_CONNECTED"),
      withCode(4),
      undefined,
    ]) {
      expect(isReadSizeRefusal(error)).toBe(false);
      expect(failedByLosingItsSession(error)).toBe(true);
    }
  });
});

describe("repeating a put", () => {
  test.each([
    ["/remote/temp-3f2b8c1e-5d4a-4b6f-8e7d-9c0a1b2d3e4f.tmp", "verbatim"],
    ["/remote/temp-hello-3f2b8c1e-5d4a-4b6f-8e7d-9c0a1b2d3e4f.tmp", "verbatim"],
    ["temp-3f2b8c1e-5d4a-4b6f-8e7d-9c0a1b2d3e4f.tmp", "verbatim"],
    ["/remote/id-hello-48.json", "ifShort"],
    // A folder named like a temp does not make the file in it one.
    [
      "/temp-3f2b8c1e-5d4a-4b6f-8e7d-9c0a1b2d3e4f.tmp/id-hello-48.json",
      "ifShort",
    ],
  ])("a truncating write to %s repeats %s", (dest, expected) => {
    expect(putReissueFor(dest, undefined)).toBe(expected);
    expect(putReissueFor(dest, { flags: "w" })).toBe(expected);
  });

  test("an append is never repeated, to a temp included", () => {
    for (const dest of [
      "/remote/temp-3f2b8c1e-5d4a-4b6f-8e7d-9c0a1b2d3e4f.tmp",
      "/remote/id-hello-48.json",
    ])
      expect(putReissueFor(dest, { flags: "a" })).toBe("never");
  });

  const dest = "/remote/id-hello-48.json";
  const directPut = (
    run: () => Promise<unknown>,
    size: number | undefined,
    sourceBytes = 48,
  ) =>
    reissueDirectPut(run, lost, {
      dest,
      sourceBytes,
      destinationSize: () => Promise.resolve(size),
    });

  test.each([48, 0])(
    "a destination at the source's %i bytes is the write landed",
    async (bytes) => {
      const run = attempt();
      await expect(directPut(run, bytes, bytes)).resolves.toBeUndefined();
      expect(run).not.toHaveBeenCalled();
    },
  );

  test.each([0, 47])(
    "a destination cut short at %i bytes is written again, once",
    async (bytes) => {
      const run = attempt();
      await directPut(run, bytes);
      expect(run).toHaveBeenCalledTimes(1);
    },
  );

  test("a repeated write that fails rejects with its own error", async () => {
    const refused = withCode(3);
    await expect(directPut(attempt(refused), 0)).rejects.toBe(refused);
  });

  test.each([
    ["absent", undefined],
    ["longer than the source", 49],
  ])("a destination %s leaves the write undetermined", async (_name, size) => {
    const run = attempt();
    await expectUndetermined(directPut(run, size), lost, dest);
    expect(run).not.toHaveBeenCalled();
  });

  test("a size that could not be read leaves the write undetermined", async () => {
    const run = attempt();
    await expectUndetermined(
      reissueDirectPut(run, lost, {
        dest,
        sourceBytes: 48,
        destinationSize: () => Promise.reject(withCode(3)),
      }),
      lost,
      dest,
    );
    expect(run).not.toHaveBeenCalled();
  });
});

describe("repeating a delete", () => {
  test.each([2, "ENOENT"])(
    "a file already gone (code %s) is the first delete landed",
    async (code) => {
      await expect(
        reissueDelete(attempt(withCode(code))),
      ).resolves.toBeUndefined();
    },
  );

  test.each([3, 4])("status %i propagates unchanged", async (code) => {
    const refused = withCode(code);
    await expect(reissueDelete(attempt(refused))).rejects.toBe(refused);
  });

  test("runs the delete once", async () => {
    const run = attempt();
    await reissueDelete(run);
    expect(run).toHaveBeenCalledTimes(1);
  });

  const bytes = (length: number, first = 4) =>
    new Uint8Array(length).fill(7).fill(first, 0, 1);
  const checked = (
    run: () => Promise<void>,
    read: Uint8Array,
    there: Uint8Array | Error,
  ) =>
    reissueDelete(run, {
      head: fileRead("/remote/id-48.json", read).head,
      readHead: () =>
        there instanceof Error
          ? Promise.reject(there)
          : Promise.resolve(there.subarray(0, FILE_HEAD_BYTES)),
    });

  test.each([200, FILE_HEAD_BYTES, 16, 0])(
    "the file that was read, of %i bytes, is deleted",
    async (length) => {
      const run = attempt();
      await checked(run, bytes(length), bytes(length));
      expect(run).toHaveBeenCalledTimes(1);
    },
  );

  test.each([
    ["the partner's next message", bytes(200), bytes(200, 5)],
    ["a short next message", bytes(16), bytes(16, 5)],
    ["a file still being written", bytes(200), bytes(3)],
    ["a file still empty", bytes(200), bytes(0)],
    ["a longer file with the same start", bytes(16), bytes(17)],
    ["a file where an empty one was read", bytes(0), bytes(16)],
  ])("%s under the name stays, and the delete is done", async (...files) => {
    const run = attempt();
    const [, read, there] = files;
    await expect(checked(run, read, there)).resolves.toBeUndefined();
    expect(run).not.toHaveBeenCalled();
  });

  test.each([2, "ENOENT"])(
    "a file gone when its start is read (code %s) is the first delete landed",
    async (code) => {
      const run = attempt();
      await expect(
        checked(run, bytes(200), withCode(code)),
      ).resolves.toBeUndefined();
      expect(run).not.toHaveBeenCalled();
    },
  );

  test("a file gone once its start was read is done too", async () => {
    await expect(
      checked(attempt(withCode(2)), bytes(200), bytes(200)),
    ).resolves.toBeUndefined();
  });

  test.each([
    ["refused", withCode(3)],
    ["cut off", lost],
    ["stalled", new TransportOperationStalledError("stalled")],
  ])(
    "a read of the start that is %s rejects, and nothing is deleted",
    async (_name, failure) => {
      const run = attempt();
      await expect(checked(run, bytes(200), failure)).rejects.toBe(failure);
      expect(run).not.toHaveBeenCalled();
    },
  );
});

describe("the attempts at a delete", () => {
  const path = "/remote/id-48.json";
  const read = () => fileRead(path, new Uint8Array(200).fill(4));
  const headThere = (first: number) =>
    vi.fn(() => Promise.resolve(new Uint8Array(FILE_HEAD_BYTES).fill(first)));

  test("a file read is held as a copy of its start alone", () => {
    const data = new Uint8Array(1_000).fill(4);
    const { head } = fileRead(path, data);
    data.fill(5);
    expect(head).toEqual(new Uint8Array(FILE_HEAD_BYTES).fill(4));
    expect(head.buffer.byteLength).toBe(FILE_HEAD_BYTES);
  });

  test("a file this side did not read is deleted on each attempt, unchecked", async () => {
    const readHead = headThere(4);
    const run = attempt(lost);
    for (let attempts = 0; attempts < 2; attempts++)
      await expect(attemptDelete(run, undefined, readHead)).rejects.toBe(lost);
    expect(run).toHaveBeenCalledTimes(2);
    expect(readHead).not.toHaveBeenCalled();
  });

  test("the first attempt checks nothing, and a missing file rejects", async () => {
    const readHead = headThere(5);
    const missing = withCode(2);
    await expect(
      attemptDelete(attempt(missing), read(), readHead),
    ).rejects.toBe(missing);
    expect(readHead).not.toHaveBeenCalled();
  });

  test("each attempt after a failed one checks the file, one cut off at its check included", async () => {
    const file = read();
    const cut = attempt(lost);
    await expect(attemptDelete(cut, file, headThere(4))).rejects.toBe(lost);
    await expect(
      attemptDelete(cut, file, () => Promise.reject(lost)),
    ).rejects.toBe(lost);
    expect(cut).toHaveBeenCalledTimes(1);

    const run = attempt();
    await attemptDelete(run, file, headThere(5));
    expect(run).not.toHaveBeenCalled();
  });

  test("a delete that went through leaves the next one a first attempt", async () => {
    const file = read();
    await expect(attemptDelete(attempt(lost), file, headThere(4))).rejects.toBe(
      lost,
    );
    await attemptDelete(attempt(), file, headThere(4));
    const readHead = headThere(4);
    await attemptDelete(attempt(), file, readHead);
    expect(readHead).not.toHaveBeenCalled();
  });
});

describe("repeating an exclusive create", () => {
  test("a file already there is the first create landed", async () => {
    await expect(
      reissueExclusiveCreate(attempt(withCode("EEXIST"))),
    ).resolves.toBeUndefined();
  });

  // Status 4 alone does not say that the file is there: the transport resolves
  // that before it reports EEXIST.
  test.each([2, 3, 4])("status %i propagates unchanged", async (code) => {
    const refused = withCode(code);
    await expect(reissueExclusiveCreate(attempt(refused))).rejects.toBe(
      refused,
    );
  });
});

describe("repeating a rename", () => {
  const fromPath = "/remote/temp-hello.tmp";
  const toPath = "/remote/id-hello-48.json";

  type Answer = boolean | Error;
  /** A rename repeat over a server giving these existence answers. */
  function rename(failure: unknown, destination: Answer, source: Answer) {
    const run = attempt(failure);
    const exists = vi.fn((path: string): Promise<boolean> => {
      const answer = path === toPath ? destination : source;
      return answer instanceof Error
        ? Promise.reject(answer)
        : Promise.resolve(answer);
    });
    return {
      run,
      exists,
      outcome: reissueRename(run, { fromPath, toPath, exists }),
    };
  }

  test("a repeat that succeeds asks nothing", async () => {
    const { run, exists, outcome } = rename(undefined, false, false);
    await outcome;
    expect(run).toHaveBeenCalledTimes(1);
    expect(exists).not.toHaveBeenCalled();
  });

  test.each([2, "ENOENT", 4])(
    "code %s over a present destination is the first rename landed",
    async (code) => {
      const { exists, outcome } = rename(withCode(code), true, false);
      await expect(outcome).resolves.toBeUndefined();
      expect(exists.mock.calls).toEqual([[toPath]]);
    },
  );

  test("a source still there shows the rename did not land", async () => {
    const missing = withCode(2);
    const { exists, outcome } = rename(missing, false, true);
    await expect(outcome).rejects.toBe(missing);
    expect(exists.mock.calls).toEqual([[toPath], [fromPath]]);
  });

  test.each([2, "ENOENT"])(
    "code %s with source and destination both gone is undetermined",
    async (code) => {
      const missing = withCode(code);
      await expectUndetermined(
        rename(missing, false, false).outcome,
        missing,
        toPath,
      );
    },
  );

  test("a source that could not be checked leaves it undetermined", async () => {
    const missing = withCode(2);
    await expectUndetermined(
      rename(missing, false, lost).outcome,
      missing,
      toPath,
    );
  });

  test("a destination that could not be checked leaves it undetermined, with no second check", async () => {
    const missing = withCode(2);
    const { exists, outcome } = rename(missing, lost, true);
    await expectUndetermined(outcome, missing, toPath);
    expect(exists.mock.calls).toEqual([[toPath]]);
  });

  test("the generic failure over an absent destination propagates unchanged", async () => {
    const refused = withCode(4);
    const { exists, outcome } = rename(refused, false, false);
    await expect(outcome).rejects.toBe(refused);
    expect(exists.mock.calls).toEqual([[toPath]]);
  });

  test("the generic failure over a destination that could not be checked is undetermined", async () => {
    const refused = withCode(4);
    const { exists, outcome } = rename(refused, lost, true);
    await expectUndetermined(outcome, refused, toPath);
    expect(exists.mock.calls).toEqual([[toPath]]);
  });

  test("any other failure propagates without a check", async () => {
    for (const failure of [withCode(3), lost]) {
      const { exists, outcome } = rename(failure, true, false);
      await expect(outcome).rejects.toBe(failure);
      expect(exists).not.toHaveBeenCalled();
    }
  });
});

// A fragment holding a literal backslash, which every pass of the display
// escape doubles, and a control character, which one pass renders.
const HOSTILE_FRAGMENT = "/remote/a\\b\u001b[31m-ack.json";
const ESCAPED_ONCE = "/remote/a\\\\b\\x1b[31m-ack.json";
const ESCAPED_TWICE = "/remote/a\\\\\\\\b\\\\x1b[31m-ack.json";

describe("the undetermined write", () => {
  test("leads with the sentence to act on and trails the destination", () => {
    const err = indeterminateWriteError(
      new Error("_rename: No such file or directory"),
      "/remote/id-hello-48.json",
    );
    expect(err).toBeInstanceOf(TransportWriteIndeterminateError);
    expect(err.message).toBe(
      "the file may or may not have reached the partner: the operation was " +
        "cut off before the server answered and could not be confirmed " +
        "afterwards. " +
        "Destination: /remote/id-hello-48.json",
    );
  });

  test("holds the re-issue's own error only as the cause", () => {
    const cause = new Error("_rename: No such file or directory");
    const err = indeterminateWriteError(cause, "/remote/id-hello-48.json");
    expect(err.cause).toBe(cause);
    expect(err.message).not.toContain("_rename");
  });

  test("composes the destination RAW, escaped once at the sink", () => {
    // Altitude: an Error, so the partner-derived destination goes in unescaped
    // and the display sink escapes the rendered chain once.
    const err = indeterminateWriteError(new Error("torn"), HOSTILE_FRAGMENT);
    expect(err.message).toContain(`Destination: ${HOSTILE_FRAGMENT}`);
    const rendered = sanitizeErrorForDisplay(err);
    expect(rendered).toContain(ESCAPED_ONCE);
    expect(rendered).not.toContain(ESCAPED_TWICE);
    expect(rendered).not.toContain("\u001b");
  });
});
