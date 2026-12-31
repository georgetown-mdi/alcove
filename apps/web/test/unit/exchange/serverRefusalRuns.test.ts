import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";

import { assembleExchangeSpec } from "@alcove/exchange-file/exchangeFile";
import { computeHostKeyFingerprint } from "@alcove/file-sync/sshHostKey";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  BrowserSshConnectionsRefusedError,
  BrowserSshPasswordRefusedError,
  BrowserSshRelayClosedError,
} from "@psi/transport/browserSsh/browserSshErrors";
import {
  ConfirmedHostKeyMemory,
  openHostedSftpRun,
} from "@exchange/hostedSftpRun";
import {
  createManagedExchange,
  getManagedExchange,
} from "@psi/managed/managedExchangeStore";
import { ManagedExchangeExpiredError } from "@psi/managed/managedExpiry";
import { failureFor } from "@exchange/runFailure";
import { openManagedSftpRunConnection } from "@psi/managed/managedSftpRun";
import { runManagedRerun } from "@psi/managed/managedRun";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import { createFakeIndexedDb } from "../../utils/fakeIndexedDb";
import { transportHolding } from "../../utils/inMemorySftpTransport";

import type * as SftpRunConnection from "@psi/transport/sftpRunConnection";
import type { BrowserSftpTransportOptions } from "@psi/transport/browserSsh/browserSftpTransport";
import type { FileTransportClient } from "@alcove/file-sync/fileSyncConnection";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";
import type { ServerRefusalWait } from "@psi/transport/serverRefusalRetry";

/**
 * The dials of a run in the browser whose server refuses the SFTP relay's
 * address for a while: the run's own code over a server held in memory.
 */

const server = vi.hoisted(() => ({
  dial: undefined as
    ((options: BrowserSftpTransportOptions) => FileTransportClient) | undefined,
}));
vi.mock("@psi/transport/sftpRunConnection", async (importOriginal) => {
  const actual = await importOriginal<typeof SftpRunConnection>();
  return {
    ...actual,
    openSftpRunConnection: (
      options: Parameters<typeof actual.openSftpRunConnection>[0],
    ) => actual.openSftpRunConnection({ ...options, transport: server.dial }),
    browserSftpHostKeyProbe: (
      endpoint: Parameters<typeof actual.browserSftpHostKeyProbe>[0],
    ) =>
      actual.browserSftpHostKeyProbe({ ...endpoint, transport: server.dial }),
  };
});

const DIRECTORY = "/exchange";
const RELAY = "wss://relay.example.org/sftp";
const PASSWORD = "typed at the run";
const realSetTimeout = setTimeout;

function sshString(body: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  return Buffer.concat([length, body]);
}
const ed25519HostKey = (fill: number) =>
  Buffer.concat([
    sshString(Buffer.from("ssh-ed25519")),
    sshString(Buffer.alloc(32, fill)),
  ]);
const HOST_KEY = ed25519HostKey(7);
const OTHER_HOST_KEY = ed25519HostKey(9);

const connection = (hostKeyFingerprint?: string): SFTPConnectionConfig => ({
  channel: "sftp",
  server: {
    host: "sftp.example.org",
    path: DIRECTORY,
    username: "ana",
    ...(hostKeyFingerprint !== undefined && { hostKeyFingerprint }),
  },
  options: { pollIntervalMs: 1_000 },
});

const stated = () => new BrowserSshConnectionsRefusedError();
const unstated = () => new BrowserSshRelayClosedError(4000, "", false);

/** One connection the run made to the relay. */
interface Dial {
  options: BrowserSftpTransportOptions;
  /** Each file operation it asked for, after its connect. */
  operations: Array<string>;
  outcome: "refused" | "key read" | "signed in" | undefined;
}

let files: Map<string, Buffer>;
let dials: Array<Dial>;
/** What each coming dial is refused with, in order; undefined for one the
 * server answers, as it answers every later one. */
let refusals: Array<Error | undefined>;
/** The key each coming dial the server answers presents, in order;
 * {@link HOST_KEY} once they run out. */
let hostKeys: Array<Buffer>;
let waits: Array<ServerRefusalWait>;
/** How many dials the saved exchange's run had made each time it said that
 * the server accepted its sign-in. */
let acceptedAfter: Array<number>;
let ended: AbortController;

type HostVerifier = (blob: Buffer, verify: (ok: boolean) => void) => void;

function dialServer(options: BrowserSftpTransportOptions): FileTransportClient {
  const dial: Dial = { options, operations: [], outcome: undefined };
  dials.push(dial);
  const refusal = refusals.shift();
  const held = transportHolding(files);
  const connect = (connectOptions: Record<string, unknown>): Promise<void> =>
    new Promise((resolve, reject) => {
      if (refusal !== undefined) {
        dial.outcome = "refused";
        reject(refusal);
        return;
      }
      const hostKey = hostKeys.shift() ?? HOST_KEY;
      (connectOptions["hostVerifier"] as HostVerifier)(hostKey, (accepted) => {
        dial.outcome = accepted ? "signed in" : "key read";
        if (accepted) resolve();
        else reject(new Error("the host key was refused"));
      });
    });
  return new Proxy(held, {
    get: (target, name: keyof FileTransportClient) => {
      if (name === "connect") return connect;
      const member: unknown = target[name];
      if (name === "end" || typeof member !== "function") return member;
      return (...args: Array<unknown>) => {
        dial.operations.push(name);
        return (member as (...values: Array<unknown>) => unknown)(...args);
      };
    },
  });
}

// The run loads its SSH client on demand, which no faked time passes for.
beforeAll(async () => {
  await import("@psi/transport/sftpRunConnection");
});

beforeEach(() => {
  files = new Map();
  dials = [];
  refusals = [];
  hostKeys = [];
  waits = [];
  acceptedAfter = [];
  ended = new AbortController();
  server.dial = dialServer;
  vi.stubGlobal("indexedDB", createFakeIndexedDb().factory);
  vi.stubGlobal("localStorage", { removeItem: () => {} });
});

afterEach(async () => {
  ended.abort(new Error("the test ended"));
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(10_000);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function onServerRefusalWait(wait: ServerRefusalWait | undefined): void {
  if (wait !== undefined) waits.push(wait);
}

/** Fake the clock of the run about to open; what a test stores beforehand is
 * stored on the real one, which the fake database steps by. */
function fakeClock(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
}

/** `answerAfterMs` is how long the person takes over the server's key. */
function openHosted(
  pin?: string,
  { expiresInMs = 3_600_000, answerAfterMs = 0 } = {},
) {
  fakeClock();
  const confirmPresentedKey = vi.fn(async () => {
    if (answerAfterMs > 0)
      await new Promise((resolve) => setTimeout(resolve, answerAfterMs));
    return true;
  });
  const opened = openHostedSftpRun(
    {
      connection: connection(pin),
      relayUrl: RELAY,
      signIn: { method: "password", password: PASSWORD },
      dropSignIn: () => {},
      dropTypedSignIn: () => {},
      dropSignedInWith: () => {},
      confirmPresentedKey,
      onServerRefusalWait,
      confirmedKeys: new ConfirmedHostKeyMemory(),
    },
    { basis: {}, expires: new Date(Date.now() + expiresInMs).toISOString() },
    { signal: ended.signal, onRunNotice: () => {} },
  ).then(
    () => undefined,
    (error: unknown) => error,
  );
  return { opened, confirmPresentedKey };
}

function saveExchange({ pin, expires }: { pin?: string; expires?: string }) {
  return createManagedExchange({
    label: "Riverbend over SFTP",
    exchangeFile: assembleExchangeSpec({
      connection: connection(pin),
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "acceptor",
    sharedSecret: generateSharedSecret(),
    sftpRelayUrl: RELAY,
    ...(expires !== undefined && { expires }),
  });
}

async function openSaved(
  attended: boolean,
  { expiresInMs = 3_600_000, answerAfterMs = 0 } = {},
) {
  const asksAboutKey = answerAfterMs > 0;
  const record = await saveExchange({
    pin: asksAboutKey ? undefined : await computeHostKeyFingerprint(HOST_KEY),
  });
  fakeClock();
  const opened = openManagedSftpRunConnection(
    {
      ...runnableManagedExchangeOrRefuse(record),
      expires: new Date(Date.now() + expiresInMs).toISOString(),
    },
    {
      signal: ended.signal,
      given: {
        credential: { password: PASSWORD },
        givenFor: record,
        onAccepted: () => acceptedAfter.push(dials.length),
      },
      onRunNotice: () => {},
      ...(attended && { onServerRefusalWait }),
      ...(asksAboutKey && {
        confirmPresentedKey: () =>
          new Promise<boolean>((resolve) =>
            setTimeout(() => resolve(true), answerAfterMs),
          ),
      }),
    },
  ).then(
    () => undefined,
    (error: unknown) => error,
  );
  return { opened };
}

const outcomes = () => dials.map(({ outcome }) => outcome);

/** Pass the run's time a second at a step until `done`. A real pause at each
 * step lets the run's key and hash work, which no faked time passes for, settle. */
async function passTimeUntil(done: () => boolean): Promise<void> {
  const deadline = performance.now() + 8_000;
  while (!done() && performance.now() < deadline) {
    await vi.advanceTimersByTimeAsync(1_000);
    await new Promise((resolve) => realSetTimeout(resolve, 1));
  }
  expect(done()).toBe(true);
}

/** The error a run ends with, once its time has passed. */
async function endOf(opened: Promise<unknown>): Promise<unknown> {
  let settled = false;
  void opened.then(() => (settled = true));
  await passTimeUntil(() => settled);
  return opened;
}

const untilSignedIn = () => passTimeUntil(() => files.size > 0);

/** Every dial but the last touched no file, so what the run wrote it wrote
 * once, over the one connection that signed in. */
function expectOnlyTheLastDialUsedTheServer(): void {
  for (const dial of dials.slice(0, -1)) expect(dial.operations).toEqual([]);
  expect(dials.at(-1)?.outcome).toBe("signed in");
  expect(files.size).toBe(1);
}

describe("a one-off run the server refuses", () => {
  test("is dialed again at the key check and at the sign-in, asks about the key once, and writes nothing before it signs in", async () => {
    refusals = [stated(), unstated(), undefined, stated()];
    const { confirmPresentedKey } = openHosted();
    await untilSignedIn();

    expect(outcomes()).toEqual([
      "refused",
      "refused",
      "key read",
      "refused",
      "signed in",
    ]);
    expect(waits.map(({ refusal, retry }) => [refusal, retry])).toEqual([
      ["stated", 1],
      ["unstated", 2],
      ["stated", 3],
    ]);
    expect(confirmPresentedKey).toHaveBeenCalledTimes(1);
    expectOnlyTheLastDialUsedTheServer();
  });

  test("signs in with the password typed at the start, on every dial", async () => {
    refusals = [stated(), stated()];
    openHosted(await computeHostKeyFingerprint(HOST_KEY));
    await untilSignedIn();

    expect(outcomes()).toEqual(["refused", "refused", "signed in"]);
    for (const { options } of dials)
      expect(options).toMatchObject({ password: PASSWORD, relayUrl: RELAY });
    expectOnlyTheLastDialUsedTheServer();
  });

  test.each<[string, () => Error, string]>([
    [
      "in its own line",
      stated,
      "The refused address is the SFTP relay's, which this page connects " +
        "through. This page tried again 4 times.",
    ],
    ["with no word", unstated, "This page tried again 4 times."],
  ])(
    "%s to the end shows its alert, which says it was tried again",
    async (_name, refusal, ending) => {
      refusals = Array.from({ length: 9 }, refusal);
      const { opened } = openHosted();
      const failure = failureFor("exchange", await endOf(opened));
      expect(failure.message.endsWith(ending)).toBe(true);
      expect(dials).toHaveLength(5);
      expect(files.size).toBe(0);
    },
  );

  test("ends with the refusal's own alert when the person stops it", async () => {
    refusals = [stated()];
    const { opened } = openHosted();
    await vi.waitFor(() => expect(waits).toHaveLength(1));
    waits[0].stop();

    const failure = failureFor("exchange", await opened);
    expect(failure.title).toBe("The SFTP server is refusing connections");
    expect(failure.message).not.toContain("tried again");
    await vi.advanceTimersByTimeAsync(121_000);
    expect(dials).toHaveLength(1);
  });
});

describe("a one-off run whose invitation expires before it signs in", () => {
  const STATED =
    "The SFTP server is refusing connections from the SFTP relay for a short " +
    "time, usually after failed sign-ins.";
  const UNSTATED =
    "The SFTP server dropped the SFTP relay's connection before answering. " +
    "It may be refusing connections for a short time, usually after failed " +
    "sign-ins.";
  const INVITER_STEP =
    "Choose Start over with a fresh invitation and send your partner the new " +
    "invitation.";
  const ACCEPTOR_STEP =
    "Ask your partner for a new invitation, then choose Start over with a " +
    "fresh invitation to accept it.";

  test.each([
    [
      "inviter",
      stated,
      `${STATED} Your invitation expires before this page can try again. ${INVITER_STEP}`,
    ],
    [
      "acceptor",
      unstated,
      `${UNSTATED} This invitation expires before this page can try again. ${ACCEPTOR_STEP}`,
    ],
  ] as const)(
    "ends the %s's run at a refusal it cannot wait out",
    async (seat, refusal, message) => {
      refusals = [refusal()];
      const { opened } = openHosted(await computeHostKeyFingerprint(HOST_KEY), {
        expiresInMs: 10_000,
      });
      const error = await opened;
      await vi.advanceTimersByTimeAsync(121_000);

      expect(outcomes()).toEqual(["refused"]);
      expect(waits).toEqual([]);
      expect(files.size).toBe(0);
      expect(failureFor("exchange", error, { seat })).toEqual({
        category: "config",
        title: "The invitation expires before another try",
        message,
        settingsCannotResolve: true,
        retry: "withheld",
      });
    },
  );

  test.each([
    [
      "inviter",
      "Your invitation expired before this page signed in to the SFTP " +
        `server. ${INVITER_STEP}`,
    ],
    [
      "acceptor",
      "This invitation expired before this page signed in to the SFTP " +
        `server. ${ACCEPTOR_STEP}`,
    ],
  ] as const)(
    "does not sign in after an answer about the key that came too late (%s)",
    async (seat, message) => {
      const { opened } = openHosted(undefined, {
        expiresInMs: 10_000,
        answerAfterMs: 20_000,
      });
      const error = await endOf(opened);

      expect(outcomes()).toEqual(["key read"]);
      expect(files.size).toBe(0);
      expect(failureFor("exchange", error, { seat })).toEqual({
        category: "config",
        title: "The invitation has expired",
        message,
        settingsCannotResolve: true,
        retry: "withheld",
      });
    },
  );
});

describe("a saved exchange's run the server refuses", () => {
  test.each<[string, () => Error, string]>([
    ["in its own line", stated, "sftp-connections-refused"],
    ["with no word", unstated, "transport"],
  ])(
    "%s too close to its secret's expiry records the refusal and is dialed no more",
    async (_name, refusal, failureKind) => {
      vi.stubGlobal("navigator", {
        locks: {
          request: (
            _lock: string,
            _options: unknown,
            critical: (lock: object) => Promise<unknown>,
          ) => critical({}),
        },
      });
      const record = await saveExchange({
        pin: await computeHostKeyFingerprint(HOST_KEY),
        expires: new Date(Date.now() + 10_000).toISOString(),
      });
      const refused = refusal();
      refusals = [refused];

      await expect(
        runManagedRerun(record, {
          acquireInput: () => Promise.resolve("rows"),
          handshake: (_input, _beginKeyExchange, read) =>
            openManagedSftpRunConnection(read, {
              signal: ended.signal,
              given: { credential: { password: PASSWORD }, givenFor: read },
              onRunNotice: () => {},
              onServerRefusalWait,
            }),
          dataExchange: () => Promise.reject(new Error("no data moves")),
        }),
      ).rejects.toBe(refused);

      expect(outcomes()).toEqual(["refused"]);
      expect(waits).toEqual([]);
      const stored = await getManagedExchange(record.id);
      expect(stored?.recentRuns).toMatchObject([
        { outcome: "failed", failureKind },
      ]);
    },
  );

  test.each([
    ["at its page, on the first dial", true, []],
    ["at its page, on a retry", true, [stated()]],
    ["on its schedule", false, []],
  ])(
    "does not sign in %s to a server whose key is not the pinned one",
    async (_name, attended, refused) => {
      refusals = [...refused];
      hostKeys = [OTHER_HOST_KEY];
      const { opened } = await openSaved(attended);
      expect(await endOf(opened)).toBeInstanceOf(Error);

      expect(outcomes()).toEqual([...refused.map(() => "refused"), "key read"]);
      expect(files.size).toBe(0);
    },
  );

  test.each([
    ["at its page", true],
    ["on its schedule", false],
  ])(
    "says the sign-in was accepted %s only once the server has accepted it",
    async (_name, attended) => {
      refusals = [new BrowserSshPasswordRefusedError("ana")];
      const refused = await openSaved(attended);
      expect(await endOf(refused.opened)).toBeInstanceOf(
        BrowserSshPasswordRefusedError,
      );
      expect(acceptedAfter).toEqual([]);
      vi.useRealTimers();

      refusals = attended ? [stated()] : [];
      dials = [];
      await openSaved(attended);
      await untilSignedIn();
      expect(outcomes().at(-1)).toBe("signed in");
      expect(acceptedAfter).toEqual([dials.length]);
    },
  );

  test("does not sign in where a retry meets another key than the one just trusted", async () => {
    refusals = [undefined, stated()];
    hostKeys = [HOST_KEY, OTHER_HOST_KEY];
    const { opened } = await openSaved(true, { answerAfterMs: 1 });
    expect(await endOf(opened)).toBeInstanceOf(Error);

    expect(outcomes()).toEqual(["key read", "refused", "key read"]);
    expect(files.size).toBe(0);
  });

  test("does not sign in after an answer about the key that came too late", async () => {
    const { opened } = await openSaved(true, {
      expiresInMs: 10_000,
      answerAfterMs: 20_000,
    });
    const error = await endOf(opened);

    expect(error).toBeInstanceOf(ManagedExchangeExpiredError);
    expect(outcomes()).toEqual(["key read"]);
    expect(files.size).toBe(0);
  });

  test("is dialed again when a person started it, and writes nothing before it signs in", async () => {
    refusals = [stated(), unstated()];
    await openSaved(true);
    await untilSignedIn();

    expect(outcomes()).toEqual(["refused", "refused", "signed in"]);
    expectOnlyTheLastDialUsedTheServer();
  });

  test("ends at its one dial when a schedule started it", async () => {
    const refusal = stated();
    refusals = [refusal];
    const { opened } = await openSaved(false);

    expect(await endOf(opened)).toBe(refusal);
    await vi.advanceTimersByTimeAsync(121_000);
    expect(dials).toHaveLength(1);
  });
});
