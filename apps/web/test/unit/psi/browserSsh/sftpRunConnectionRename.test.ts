import { describe, expect, test, vi } from "vitest";

import { WRITE_WITHOUT_RENAMING_KEY } from "@alcove/connection-settings/connection";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";

import {
  SftpFailureError,
  SftpSessionClosedError,
} from "@psi/transport/browserSsh/sftp/sftpErrors";
import { failureFor } from "@exchange/runFailure";
import { openSftpRunConnection } from "@psi/transport/sftpRunConnection";

import type { FileTransportClient } from "@alcove/file-sync/fileSyncConnection";

// The browser run's first rename is its hello file's, into an empty shared
// directory. Whatever stops that rename, the message the run fails with is
// one a browser user can act on: it names no configuration key, which the
// web app offers no way to set.

function transportWhoseRenameFails(error: Error): FileTransportClient {
  return {
    connect: vi.fn(() => Promise.resolve()),
    end: vi.fn(() => Promise.resolve()),
    list: () => Promise.resolve([]),
    get: () => Promise.reject(new Error("no file to read")),
    put: () => Promise.resolve(),
    delete: () => Promise.resolve(),
    safeDelete: () => Promise.resolve(),
    rename: () => Promise.reject(error),
    createExclusive: () => Promise.resolve(),
    exists: () => Promise.resolve(false),
  };
}

async function openFailingRename(error: Error): Promise<unknown> {
  return openSftpRunConnection({
    connection: {
      channel: "sftp",
      server: {
        host: "sftp.example.org",
        username: "ana",
        hostKeyFingerprint: [
          "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s",
        ],
      },
      options: { peerTimeoutMs: 1_000 },
    },
    relayUrl: "wss://relay.example.org/sftp",
    password: "typed at the run",
    signal: new AbortController().signal,
    transport: () => transportWhoseRenameFails(error),
  }).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
}

function messagesThrough(error: unknown): string {
  const messages: Array<string> = [];
  for (let at: unknown = error; at instanceof Error; at = at.cause)
    messages.push(at.message);
  return messages.join("\n");
}

describe("a browser SFTP run whose hello rename fails", () => {
  test("a session that ends during the rename names no configuration key", async () => {
    const failure = await openFailingRename(new SftpSessionClosedError());
    expect(failure).toBeInstanceOf(Error);
    expect(messagesThrough(failure)).toContain("The SFTP session has ended");
    expect(messagesThrough(failure)).not.toContain(WRITE_WITHOUT_RENAMING_KEY);
  });

  test("a rename the server refuses names no configuration key, and asks for renames to be allowed", async () => {
    const failure = await openFailingRename(
      new SftpFailureError("", { name: "rename", path: "/hello.json" }),
    );
    expect(failure).toBeInstanceOf(Error);
    expect(failureCauseOf(failure)).toEqual({ kind: "rename-refused" });
    const content = failureFor("exchange", failure, { channel: "sftp" });
    expect(content.title).toBe("An exchange file could not be renamed");
    expect(content.message).toBe(
      "A file this side wrote under a temporary name could not be renamed " +
        "into place, so the server may not allow renames. If the server does " +
        "not allow renames, ask its administrator to let this account rename " +
        "files in the exchange directory, then try again.",
    );
    expect(content.reportedCause).toMatch(
      /^the rename failed .*\ncaused by: renamed to: /,
    );
    expect(messagesThrough(failure)).not.toContain(WRITE_WITHOUT_RENAMING_KEY);
  });
});
