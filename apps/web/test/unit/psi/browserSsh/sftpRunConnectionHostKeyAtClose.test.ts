import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { computeHostKeyFingerprint } from "@alcove/file-sync/sshHostKey";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { isPeerWaitTimeout } from "@alcove/errors/errors";

import { BrowserSftpTransport } from "@psi/transport/browserSsh/browserSftpTransport";
import { BrowserSshHostKeyRefusedError } from "@psi/transport/browserSsh/browserSshErrors";
import { openSftpRunConnection } from "@psi/transport/sftpRunConnection";
import { raiseHostKeyRefusedAtClose } from "@psi/transport/sftpRefusedHostKeyNotice";

import { FakeSftp } from "./fakeSftp";

import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";
import type { SftpRunConnectionOptions } from "@psi/transport/sftpRunConnection";

// A session lost as a browser SFTP run closes, on a server that then presents
// another host key. The transport is the real one, over a server in memory.

const PINNED_KEY = Uint8Array.from([0, 0, 0, 4, 1, 2, 3, 4]);
const OTHER_KEY = Uint8Array.from([0, 0, 0, 4, 9, 9, 9, 9]);

/** One party's way to the server: its sessions, dials, and the key it meets. */
class Line {
  readonly sessions: Array<FakeSftp> = [];
  hostKey = PINNED_KEY;
  dials = 0;
  /** Where the first session is cut off. */
  cuts: FakeSftp["cuts"] = [];

  constructor(private readonly files: Map<string, Uint8Array>) {}

  readonly transport: NonNullable<SftpRunConnectionOptions["transport"]> = (
    options,
  ) =>
    new BrowserSftpTransport({
      ...options,
      reconnectDelayMs: 1,
      dial: async ({ onHostKey }) => {
        this.dials += 1;
        const hostKey = {
          algorithm: "ssh-ed25519",
          blob: this.hostKey.slice(),
        };
        if (!(await onHostKey(hostKey)))
          throw new BrowserSshHostKeyRefusedError();
        return {
          channel: {} as never,
          hostKey,
          close: () => Promise.resolve(),
          dispose: () => {},
        };
      },
      startSftp: () => {
        const session = new FakeSftp(this.files);
        if (this.sessions.length === 0) session.cuts = this.cuts;
        this.sessions.push(session);
        return Promise.resolve(session);
      },
    });
}

let files: Map<string, Uint8Array>;
let ended: AbortController;
let connection: SFTPConnectionConfig;

beforeEach(async () => {
  files = new Map();
  ended = new AbortController();
  connection = {
    channel: "sftp",
    server: {
      host: "sftp.example.org",
      path: "/exchange",
      username: "ana",
      hostKeyFingerprint: [await computeHostKeyFingerprint(PINNED_KEY)],
    },
    options: { pollIntervalMs: 5 },
  };
});
afterEach(() => {
  ended.abort(new Error("the test ended"));
});

const open = (line: Line, more: Partial<SftpRunConnectionOptions> = {}) =>
  openSftpRunConnection({
    connection,
    relayUrl: "wss://relay.example.org/sftp",
    password: "typed at the run",
    signal: ended.signal,
    transport: line.transport,
    ...more,
  } as SftpRunConnectionOptions);

test("a changed key met only in the close is raised with its fingerprint", async () => {
  const line = new Line(files);
  const [run, partner] = await Promise.all([open(line), open(new Line(files))]);
  // A message the partner has not read, whose reading the close waits for.
  await run.connection.send({ last: "message" });
  line.hostKey = OTHER_KEY;
  line.sessions[0].endSession();
  const notices: Array<string> = [];
  const raised = raiseHostKeyRefusedAtClose(run, undefined, (notice) =>
    notices.push(notice),
  );
  await run.connection.close();
  await raised;
  expect(failureCauseOf(await run.refusedHostKey?.())?.kind).toBe(
    "sftp-host-key-changed",
  );
  expect(notices).toEqual([
    expect.stringContaining(await computeHostKeyFingerprint(OTHER_KEY)),
  ]);
  expect(line.dials).toBe(2);
  expect(line.sessions).toHaveLength(1);
  await partner.connection.close();
  expect(await partner.refusedHostKey?.()).toBeUndefined();
});

const RUN_RECORD = {
  interrupted: () => Promise.resolve(undefined),
  began: () => {},
  partnerMet: () => {},
  nothingLeft: () => {},
  opened: () => {},
  earlierClosed: () => Promise.resolve(),
};

test("a changed key met as an open that found no partner closes is raised beside that failure", async () => {
  const line = new Line(files);
  line.cuts = [{ operation: "remove", effect: "done" }];
  const onHostKeyRefusedAtClose = vi.fn();
  const opening = open(line, {
    connection: {
      ...connection,
      options: { pollIntervalMs: 5, peerTimeoutMs: 60 },
    },
    runRecord: RUN_RECORD,
    onHostKeyRefusedAtClose,
  }).catch((error: unknown) => error);
  await vi.waitFor(() => expect(files.size).toBeGreaterThan(0));
  line.hostKey = OTHER_KEY;
  expect(isPeerWaitTimeout(await opening)).toBe(true);
  expect(onHostKeyRefusedAtClose).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining(await computeHostKeyFingerprint(OTHER_KEY)),
  );
  expect(line.dials).toBe(2);
});

test("a key refused at the first connect is the failure alone", async () => {
  const line = new Line(files);
  line.hostKey = OTHER_KEY;
  const onHostKeyRefusedAtClose = vi.fn();
  const failure = await open(line, { onHostKeyRefusedAtClose }).catch(
    (error: unknown) => error,
  );
  expect(failureCauseOf(failure)?.kind).toBe("sftp-host-key-changed");
  expect(onHostKeyRefusedAtClose).not.toHaveBeenCalled();
});
