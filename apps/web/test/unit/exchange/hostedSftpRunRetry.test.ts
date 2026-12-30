import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { FileSyncConnection } from "@alcove/file-sync/fileSyncConnection";

import {
  ConfirmedHostKeyMemory,
  openHostedSftpRun,
} from "@exchange/hostedSftpRun";
import { keptSftpRunRecord } from "@exchange/pendingInvitation";
import { openSftpRunConnection } from "@psi/transport/sftpRunConnection";

import { transportHolding } from "../../utils/inMemorySftpTransport";

import type * as SftpRunConnection from "@psi/transport/sftpRunConnection";
import type { FileTransportClient } from "@alcove/file-sync/fileSyncConnection";
import type { RunConnection } from "@psi/transport/runConnection";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";

/**
 * A retry of a hosted SFTP run started while the failed run's connection is
 * still closing, which a page offers since it shows a failure before the close
 * ends. Both parties share a server held in memory.
 */

const server = vi.hoisted(() => ({
  dial: undefined as (() => FileTransportClient) | undefined,
}));
vi.mock("@psi/transport/sftpRunConnection", async (importOriginal) => {
  const actual = await importOriginal<typeof SftpRunConnection>();
  return {
    ...actual,
    openSftpRunConnection: (
      options: Parameters<typeof actual.openSftpRunConnection>[0],
    ) => actual.openSftpRunConnection({ ...options, transport: server.dial }),
  };
});

const RELAY = "wss://relay.example.org/sftp";
const CONNECTION: SFTPConnectionConfig = {
  channel: "sftp",
  server: {
    host: "sftp.example.org",
    path: "/exchange",
    username: "ana",
    hostKeyFingerprint: "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s",
  },
  options: { pollIntervalMs: 10 },
};

let files: Map<string, Buffer>;
let dials: number;
let notices: Array<string>;
let ended: AbortController;
let nextInvitation = 1;

beforeEach(() => {
  files = new Map();
  dials = 0;
  notices = [];
  ended = new AbortController();
  server.dial = () => {
    dials++;
    return transportHolding(files);
  };
});
afterEach(() => {
  ended.abort(new Error("the test ended"));
});

function openHosted(
  encoded: string,
  signal: AbortSignal = ended.signal,
): Promise<RunConnection> {
  const opened = openHostedSftpRun(
    {
      connection: CONNECTION,
      relayUrl: RELAY,
      signIn: { method: "password", password: "typed at the run" },
      dropSignIn: () => {},
      dropTypedSignIn: () => {},
      dropSignedInWith: () => {},
      confirmPresentedKey: () => Promise.resolve(false),
      onServerRefusalWait: () => {},
      confirmedKeys: new ConfirmedHostKeyMemory(),
    },
    { basis: {}, expires: undefined },
    {
      signal,
      onRunNotice: (message) => notices.push(message),
      runRecord: keptSftpRunRecord(encoded),
    },
  );
  opened.catch(() => {});
  return opened;
}

const aWhile = () => new Promise((resolve) => setTimeout(resolve, 150));

/** A run that met a partner and is closing: its close waits for the partner to
 * read its last message, until `partnerReads`. */
async function closingRun() {
  const encoded = `invitation-${nextInvitation++}`;
  const partner = new FileSyncConnection(transportHolding(files), {
    verbose: -1,
  });
  await partner.open(CONNECTION);
  const [run] = await Promise.all([openHosted(encoded), partner.synchronize()]);
  await run.connection.send("the last message");
  const closed = Promise.resolve(run.connection.close());
  return { encoded, closed, partner, partnerReads: () => partner.start() };
}

describe("a retry started while the failed run is closing", () => {
  test("opens no session until that close has settled, and does not take the closing run for an interrupted one", async () => {
    const { encoded, closed, partner, partnerReads } = await closingRun();
    const id = keptSftpRunRecord(encoded).interrupted()?.id;
    expect(id).toBeDefined();
    const before = [...files.keys()];

    const retried = openHosted(encoded);
    await aWhile();
    expect(dials).toBe(1);
    expect([...files.keys()]).toEqual(before);

    partnerReads();
    await closed;
    await partner.close();
    const next = openSftpRunConnection({
      connection: CONNECTION,
      relayUrl: RELAY,
      password: "partner",
      signal: ended.signal,
    });
    const [own, theirs] = await Promise.all([retried, next]);
    expect(notices).toEqual([]);
    expect(keptSftpRunRecord(encoded).interrupted()?.id).not.toBe(id);
    await own.connection.send("from the retry");
    expect(await theirs.connection.receive()).toBe("from the retry");
  });

  test("can be cancelled during that wait", async () => {
    const { encoded, closed, partnerReads } = await closingRun();
    const cancel = new AbortController();
    const retried = openHosted(encoded, cancel.signal);
    await aWhile();
    cancel.abort(new Error("cancelled at the page"));
    await expect(retried).rejects.toThrow("cancelled at the page");
    expect(dials).toBe(1);
    partnerReads();
    await closed;
  });
});
