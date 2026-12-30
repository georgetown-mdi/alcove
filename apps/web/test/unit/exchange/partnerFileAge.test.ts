import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { assembleExchangeSpec } from "@alcove/exchange-file/exchangeFile";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  ConfirmedHostKeyMemory,
  openHostedSftpRun,
} from "@exchange/hostedSftpRun";
import { PARTNER_FILE_TOO_OLD_RUN_NOTICE } from "@psi/runWarnings";
import { createManagedExchange } from "@psi/managed/managedExchangeStore";
import { failureFor } from "@exchange/runFailure";
import { openManagedSftpRunConnection } from "@psi/managed/managedSftpRun";
import { openSftpRunConnection } from "@psi/transport/sftpRunConnection";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import { createFakeIndexedDb } from "../../utils/fakeIndexedDb";
import { transportHolding } from "../../utils/inMemorySftpTransport";

import type * as SftpRunConnection from "@psi/transport/sftpRunConnection";
import type { FileTransportClient } from "@alcove/file-sync/fileSyncConnection";
import type { RunConnection } from "@psi/transport/runConnection";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";

/**
 * How old a partner's waiting file each browser SFTP run meets where the
 * exchange files are kept: a first accept the youngest whatever its age, a saved
 * exchange's run only one inside its age limit. Both parties share a server
 * held in memory.
 */

const server = vi.hoisted(() => ({
  transport: undefined as FileTransportClient | undefined,
}));
vi.mock("@psi/transport/sftpRunConnection", async (importOriginal) => {
  const actual = await importOriginal<typeof SftpRunConnection>();
  return {
    ...actual,
    openSftpRunConnection: (
      options: Parameters<typeof actual.openSftpRunConnection>[0],
    ) =>
      actual.openSftpRunConnection({
        ...options,
        transport: () => {
          if (server.transport === undefined)
            throw new Error("the test set no server");
          return server.transport;
        },
      }),
  };
});

const DIRECTORY = "/exchange";
const RELAY = "wss://relay.example.org/sftp";
const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
const CONNECTION: SFTPConnectionConfig = {
  channel: "sftp",
  server: {
    host: "sftp.example.org",
    path: DIRECTORY,
    username: "ana",
    hostKeyFingerprint: "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s",
  },
  options: {
    retainFiles: true,
    locklessRendezvous: true,
    timestampInFilename: true,
    pollIntervalMs: 10,
  },
};

let files: Map<string, Buffer>;
let modified: Map<string, number>;
let ended: AbortController;

beforeEach(() => {
  files = new Map();
  modified = new Map();
  ended = new AbortController();
  server.transport = transportHolding(files, modified);
  vi.stubGlobal("indexedDB", createFakeIndexedDb().factory);
  vi.stubGlobal("localStorage", { removeItem: () => {} });
});

afterEach(() => {
  ended.abort(new Error("the test ended"));
  vi.unstubAllGlobals();
});

function openPartner(ignoreFilesOlderThanMs?: number): Promise<RunConnection> {
  const opened = openSftpRunConnection({
    connection: {
      ...CONNECTION,
      options: {
        ...CONNECTION.options,
        ...(ignoreFilesOlderThanMs !== undefined && { ignoreFilesOlderThanMs }),
      },
    },
    relayUrl: RELAY,
    password: "partner",
    signal: ended.signal,
  });
  opened.catch(() => {});
  return opened;
}

/** The first file of a partner nobody has answered, written `ageMs` ago. */
function leaveHello(id: string, ageMs: number): void {
  const hello = Buffer.from(
    JSON.stringify({ locklessRendezvous: true, retainFiles: true }),
  );
  const path = `${DIRECTORY}/${id}-hello-${hello.length}.json`;
  files.set(path, hello);
  modified.set(path, Date.now() - ageMs);
}

function openHosted(
  notices: Array<string>,
  accepting?: boolean,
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
    {
      basis: {},
      expires: new Date(Date.now() + TWO_HOURS_MS).toISOString(),
    },
    {
      signal: ended.signal,
      onRunNotice: (message) => notices.push(message),
      ...(accepting !== undefined && { accepting }),
    },
  );
  opened.catch(() => {});
  return opened;
}

async function openSaved(
  notices: Array<string>,
  peerWaitTimeoutMs: number,
): Promise<RunConnection> {
  const record = await createManagedExchange({
    label: "Riverbend over SFTP",
    exchangeFile: assembleExchangeSpec({
      connection: CONNECTION,
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "acceptor",
    sharedSecret: generateSharedSecret(),
    sftpRelayUrl: RELAY,
  });
  return openManagedSftpRunConnection(runnableManagedExchangeOrRefuse(record), {
    signal: ended.signal,
    given: { credential: { password: "given at the run" }, givenFor: record },
    peerWaitTimeoutMs,
    onRunNotice: (message) => notices.push(message),
  });
}

async function expectMet(
  one: RunConnection,
  two: RunConnection,
): Promise<void> {
  await one.connection.send("from one");
  expect(await two.connection.receive()).toBe("from one");
  await Promise.all([one.connection.close(), two.connection.close()]);
}

describe("a partner's waiting file older than an hour, where the files are kept", () => {
  test("is met by a first accept, with no notice", async () => {
    const partner = openPartner();
    await vi.waitFor(() => expect(files.size).toBe(1));
    for (const path of files.keys())
      modified.set(path, Date.now() - TWO_HOURS_MS);

    const notices: Array<string> = [];
    await expectMet(await openHosted(notices, true), await partner);
    expect(notices).toEqual([]);
  });

  test("is not taken by a saved exchange's run, which says so at once and meets a new one", async () => {
    leaveHello("earlier-run", TWO_HOURS_MS);
    const notices: Array<string> = [];
    let settled = false;
    const run = openSaved(notices, 20_000);
    run.then(
      () => (settled = true),
      () => (settled = true),
    );
    await vi.waitFor(() =>
      expect(notices).toEqual([PARTNER_FILE_TOO_OLD_RUN_NOTICE]),
    );
    expect(settled).toBe(false);

    const partner = openPartner();
    await expectMet(await run, await partner);
    expect(notices).toHaveLength(1);
  });

  test("draws no notice where a live file sits beside the old one", async () => {
    leaveHello("earlier-run", TWO_HOURS_MS);
    const partner = openPartner();
    await vi.waitFor(() => expect(files.size).toBe(2));

    const notices: Array<string> = [];
    await expectMet(await openSaved(notices, 20_000), await partner);
    expect(notices).toEqual([]);
  });

  test("leaves a saved exchange's run with no partner at the end of its wait", async () => {
    leaveHello("earlier-run", TWO_HOURS_MS);
    const error = await openSaved([], 300).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(failureCauseOf(error)).toMatchObject({
      kind: "partner-never-arrived",
      ignoredHello: { windowMs: 60 * 60 * 1000 },
    });
  });

  test("is passed over by a first accept that finds a younger one, with no notice", async () => {
    leaveHello("earlier-run", 20 * 60 * 1000);
    const partner = openPartner(15 * 60 * 1000);
    await vi.waitFor(() => expect(files.size).toBe(2));

    const notices: Array<string> = [];
    await expectMet(await openHosted(notices, true), await partner);
    expect(notices).toEqual([]);
  });

  test("ends a first accept that meets the younger of two leftovers, naming that file", async () => {
    leaveHello("younger", TWO_HOURS_MS);
    leaveHello("older", 2 * TWO_HOURS_MS);
    const error = openHosted([], true).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    await vi.waitFor(() =>
      expect([...files.keys()].some((path) => path.endsWith("-ack.json"))).toBe(
        true,
      ),
    );
    // An eighth of the hour this run waits, and not yet the whole of it.
    const clock = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.now() + 10 * 60 * 1000);
    const failure = failureFor("exchange", await error, { seat: "acceptor" });
    clock.mockRestore();
    expect(failure.reportedCause).toContain("never answered");
    expect(failure.reportedCause).toContain("younger-hello-");
    expect([...files.keys()].sort()).toEqual([
      expect.stringContaining("/older-hello-"),
      expect.stringContaining("/younger-hello-"),
    ]);
  });

  test("draws the notice on a first accept that finds two such files of one time, since it cannot tell which is waiting", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    leaveHello("one", TWO_HOURS_MS);
    leaveHello("two", TWO_HOURS_MS);
    now.mockRestore();
    const notices: Array<string> = [];
    void openHosted(notices, true);
    await vi.waitFor(() =>
      expect(notices).toEqual([PARTNER_FILE_TOO_OLD_RUN_NOTICE]),
    );
  });

  test("draws the notice on the inviter's run", async () => {
    leaveHello("earlier-run", TWO_HOURS_MS);
    const notices: Array<string> = [];
    void openHosted(notices);
    await vi.waitFor(() =>
      expect(notices).toEqual([PARTNER_FILE_TOO_OLD_RUN_NOTICE]),
    );
  });
});
