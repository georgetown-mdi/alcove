import { describe, expect, test, vi } from "vitest";

import {
  failureCauseOf,
  failureCauseSentence,
} from "@alcove/failure-causes/failureCause";

import { BrowserSftpFileHandlingMismatchError } from "@psi/transport/browserSftpFileHandlingMismatch";
import { openSftpRunConnection } from "@psi/transport/sftpRunConnection";

import type {
  FileInfo,
  FileTransportClient,
} from "@alcove/core/connection/fileSyncConnection";

// A partner whose hello states a file handling other than this browser's
// (delete mode with the lock rendezvous) stops the run at the hello, with the
// catalog's file-handling-mismatch cause, and nothing on its chain names a
// configuration key.

const DIRECTORY = "/exchange";
const PARTNER_ID = "00000000-0000-4000-8000-000000000001";

function transportHolding(files: Map<string, Buffer>): FileTransportClient {
  const namesIn = (directory: string): Array<FileInfo> =>
    [...files.entries()]
      .filter(([path]) => path.startsWith(`${directory}/`))
      .map(([path, body]) => ({
        name: path.slice(directory.length + 1),
        modifyTime: 0,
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
        Buffer.isBuffer(source) ? source : Buffer.from(String(source)),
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
      const failure = await openSftpRunConnection({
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
          options: { peerTimeoutMs: 5_000 },
        },
        relayUrl: "wss://relay.example.org/sftp",
        password: "typed at the run",
        signal: new AbortController().signal,
        transport: () => transportHolding(files),
      }).then(
        () => undefined,
        (thrown: unknown) => thrown,
      );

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
});
