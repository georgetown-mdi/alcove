/// <reference types="@vitest/browser-playwright/context" />

import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { commands } from "vitest/browser";

import { AuthenticationError, causeChainSome } from "@alcove/errors/errors";
import { PARTNER_REFUSED_EXIT_CODE } from "@alcove/cli-contract";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
// @ts-ignore this is really there
import PSI from "@openmined/psi.js/psi_wasm_web";
import { decodeInvitation } from "@alcove/exchange-file/invitation";
import { prepareForExchange } from "@alcove/exchange/exchange";

import { HOST_KEY_MISMATCH_TITLE, failureFor } from "@exchange/runFailure";
import {
  SFTP_RECONNECTING_RUN_NOTICE,
  SFTP_SESSION_PER_POLL_RUN_NOTICE,
  sftpReconnectNotices,
} from "@psi/transport/sftpReconnectNotice";
import {
  acceptorColumnsEditorState,
  acceptorInitialColumnsState,
  acceptorLaunchPayload,
} from "@exchange/acceptorColumnsModel";
import {
  browserSftpHostKeyProbe,
  openSftpRunConnection,
} from "@psi/transport/sftpRunConnection";
import { BROWSER_HOST_KEY_MISMATCH_GUIDANCE } from "@psi/transport/browserSsh/browserHostKeyMismatch";
import { BrowserSftpFolderError } from "@psi/transport/browserSftpFolderError";
import { BrowserSftpTransport } from "@psi/transport/browserSsh/browserSftpTransport";
import { NonExtractableEcdsaP256KeyPair } from "@psi/transport/browserSsh/nonExtractableEcdsaKey";
import { SftpClient } from "@psi/transport/browserSsh/sftp/sftpClient";
import { connectBrowserSsh } from "@psi/transport/browserSsh/browserSshClient";
import { establishBrowserHostKeyTrust } from "@psi/transport/browserSsh/browserHostKeyTrust";
import { generateInvitation } from "@psi/invitation";
import { inviterExchangeDataSpec } from "@psi/authoring/advancedInviteTerms";
import { prepareAcceptorExchange } from "@web/acceptorExchange";
import { runExchangeLifecycle } from "@psi/exchangeLifecycle";
import { webFailureMessage } from "@exchange/webFailureRemedy";
import { withdrawRunWarning } from "@psi/runWarnings";

import {
  BROWSER_CSV,
  BROWSER_IDENTITY,
  BROWSER_PAIRS,
  CLI_PAIRS,
  readBrowserCsv,
} from "../liveWebrtc/browserPeer";
import { CLI_IDENTITY, CLI_PARTY_CSV } from "../liveWebrtc/legTypes";

import type {
  CliSftpPartyOutcome,
  CliSftpPartyRequest,
  CliSftpPartyStart,
} from "../devServer/sftpCliParty";
import type {
  ExchangeResult,
  PreparedExchange,
} from "@alcove/exchange/exchange";
import type {
  RelayForwardedBytes,
  SshTarget,
  SshTargetOptions,
} from "../devServer/sshTargetCommands";
import type { BrowserSftpTransportOptions } from "@psi/transport/browserSsh/browserSftpTransport";
import type { ExchangeFailure } from "@psi/exchangeLifecycle";
import type { GeneratedInvitation } from "@psi/invitation";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import type { InvitationToken } from "@alcove/exchange-file/invitation";
import type { PackedEngine } from "@openmined/psi.js/packed";
import type { PresentedHostKey } from "@alcove/file-sync/sshHostKey";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";

/**
 * A browser party and the built `alcove` program completing one SFTP
 * exchange against a native sshd: the browser through the SFTP relay over
 * its run connection (src/psi/transport/sftpRunConnection.ts) and the web
 * app's exchange lifecycle, the CLI over TCP. Both start in the runner's
 * process (test/devServer/sshTargetCommands.ts). In this project the SSH
 * library takes its WebCrypto path, the one the app ships; under Node it
 * would take its Node one.
 */

declare module "vitest/internal/browser" {
  interface BrowserCommands {
    sshTargetAvailable: () => Promise<boolean>;
    sshPasswordTargetAvailable: () => Promise<boolean>;
    startSshTarget: (options: SshTargetOptions) => Promise<SshTarget>;
    authorizeSshKey: (id: number, line: string) => Promise<void>;
    relayForwardedBytes: (id: number) => Promise<RelayForwardedBytes>;
    stopSshTarget: (id: number) => Promise<void>;
    dropRelayedSessions: (targetId: number, down?: boolean) => Promise<void>;
    sharedDirectoryFiles: (targetId: number) => Promise<Record<string, string>>;
    makeReadOnlyFolder: (id: number, name: string) => Promise<void>;
    requireFreshCliBuild: () => Promise<void>;
    startCliSftpParty: (
      targetId: number,
      request: CliSftpPartyRequest,
    ) => Promise<CliSftpPartyStart>;
    cliSftpPartyOutcome: (id: number) => Promise<CliSftpPartyOutcome>;
    stopCliSftpParty: (id: number) => Promise<void>;
  }
}

// Without an sshd these skip, and the run's prerequisite gate
// (test/requireTestPrerequisites.ts) names it, failing the run in CI.
const sshTest = test.skipIf(!(await commands.sshTargetAvailable()));

/** A whole exchange over polled files, a cold WASM load on each side, and a
 * Node process start for each CLI invocation. */
const EXCHANGE_TEST_TIMEOUT_MS = 180_000;

// A native sshd takes a password on Linux only, so the password run skips
// elsewhere.
const passwordTest = test.skipIf(
  !(await commands.sshPasswordTargetAvailable()),
);

const TEST_PASSWORD = "example-test-password";

const INVITATION_RELAY_URL = "wss://sftp-relay.example.org/sftp";

beforeAll(() => commands.requireFreshCliBuild());

/** The CLI party's peer wait (test/devServer/sftpCliParty.ts). */
const CLI_PEER_TIMEOUT_MS = 120_000;

const WRONG_PIN = `SHA256:${"A".repeat(43)}`;

const cleanups: Array<() => Promise<void>> = [];
let signatures: number;

beforeEach(() => {
  signatures = 0;
  const sign = crypto.subtle.sign.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, "sign").mockImplementation((...args) => {
    signatures += 1;
    return sign(...args);
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface BrowserParty {
  target: SshTarget;
  key: NonExtractableEcdsaP256KeyPair;
}

async function browserParty(
  options: Omit<SshTargetOptions, "origin"> = {},
): Promise<BrowserParty> {
  const target = await commands.startSshTarget({
    origin: location.origin,
    ...options,
  });
  cleanups.push(() => commands.stopSshTarget(target.id));
  const key = await NonExtractableEcdsaP256KeyPair.generate();
  await commands.authorizeSshKey(target.id, await key.authorizedKeysLine());
  return { target, key };
}

function serverFingerprint(target: SshTarget): string {
  const fingerprint = target.hostKeyFingerprints.ed25519;
  if (fingerprint === undefined)
    throw new Error("the target started with no ed25519 host key");
  return fingerprint;
}

/** The exchange's connection to the target, pinned to its ed25519 key
 * unless `pin` says otherwise; `null` sets no pin. */
function sftpConnection(
  target: SshTarget,
  pin: string | null = serverFingerprint(target),
): SFTPConnectionConfig {
  const hostKeyFingerprint = pin ?? undefined;
  return {
    channel: "sftp",
    server: {
      host: target.serverHost,
      port: target.serverPort,
      username: target.username,
      path: target.remoteRoot,
      ...(hostKeyFingerprint !== undefined && { hostKeyFingerprint }),
    },
    options: {
      pollIntervalMs: 200,
      peerTimeoutMs: 120_000,
      inactivityTimeoutMs: 120_000,
    },
  };
}

async function startCliParty(
  target: SshTarget,
  request: Omit<CliSftpPartyRequest, "remotePath">,
): Promise<CliSftpPartyStart> {
  const started = await commands.startCliSftpParty(target.id, {
    ...request,
    remotePath: target.remoteRoot,
  });
  cleanups.push(() => commands.stopCliSftpParty(started.id));
  return started;
}

/** What the browser party's run reported. */
interface BrowserOutcome {
  result?: ExchangeResult;
  rotatedSecret?: string;
  failure?: ExchangeFailure;
  warnings: Array<string>;
  /** Every line raised about a reconnect, and those still shown at the end. */
  reconnectNotices: { raised: Array<string>; shown: Array<string> };
  handshakeRole?: HandshakeRole;
  observedHostKey?: PresentedHostKey;
}

/** Run the browser party's half through the app's exchange lifecycle over
 * its SFTP run connection, as a page's driver would. */
async function runBrowserParty(
  party: BrowserParty,
  setup: {
    sharedSecret: string;
    expires?: string;
    prepared: PreparedExchange;
    password?: string;
    psi?: () => Promise<PackedEngine>;
    fileOptions?: SFTPConnectionConfig["options"];
    transport?: (options: BrowserSftpTransportOptions) => BrowserSftpTransport;
  },
): Promise<BrowserOutcome> {
  const outcome: BrowserOutcome = {
    warnings: [],
    reconnectNotices: { raised: [], shown: [] },
  };
  const { reconnectNotices } = outcome;
  const connection = sftpConnection(party.target);
  await runExchangeLifecycle({
    acquire: async ({ signal }) => {
      const run = await openSftpRunConnection({
        connection: {
          ...connection,
          options: { ...connection.options, ...setup.fileOptions },
        },
        onReconnect: sftpReconnectNotices(
          (message) => {
            reconnectNotices.raised.push(message);
            reconnectNotices.shown.push(message);
          },
          (message) => {
            reconnectNotices.shown = withdrawRunWarning(
              reconnectNotices.shown,
              message,
            );
          },
        ),
        ...(setup.transport !== undefined && { transport: setup.transport }),
        relayUrl: party.target.relayUrl,
        ...(setup.password === undefined
          ? { key: party.key }
          : { password: setup.password }),
        signal,
      });
      outcome.handshakeRole = run.handshakeRole;
      outcome.observedHostKey = run.observedHostKey;
      return {
        ...run,
        psi: setup.psi?.() ?? (PSI() as Promise<PackedEngine>),
        prepared: setup.prepared,
      };
    },
    sharedSecret: setup.sharedSecret,
    ...(setup.expires !== undefined && { expires: setup.expires }),
    signal: new AbortController().signal,
    generateOutput: (result) => {
      outcome.result = result;
      return { kind: "withheld" };
    },
    onStages: () => {},
    onStage: () => {},
    onResult: (_outputs, completion) => {
      outcome.rotatedSecret = completion.rotatedSecret;
    },
    onError: (failure) => {
      outcome.failure = failure;
    },
    onWarning: (message) => outcome.warnings.push(message),
  });
  return outcome;
}

/** The browser party's invitation to an exchange on `target`, naming
 * `relayUrl` where given. */
function inviteAsBrowser(
  target: SshTarget,
  relayUrl?: string,
): Promise<GeneratedInvitation> {
  return generateInvitation({
    allowedRelays: undefined,
    inviterName: BROWSER_IDENTITY,
    file: new File([BROWSER_CSV], "input.csv", { type: "text/csv" }),
    location: { origin: window.location.origin, signaling: undefined },
    connectionEndpoint: {
      channel: "sftp",
      host: target.serverHost,
      port: target.serverPort,
      path: target.remoteRoot,
      ...(relayUrl !== undefined && { relayUrl }),
    },
  });
}

function inviterPrepared(minted: GeneratedInvitation): PreparedExchange {
  return prepareForExchange(
    inviterExchangeDataSpec(minted.linkageTerms, {
      metadata: minted.metadata,
      standardization: minted.standardization,
      includeOwnColumns: minted.includeOwnColumns,
    }),
    BROWSER_IDENTITY,
    minted.rawRows,
    minted.columns,
  );
}

/** The browser party's half of an exchange it accepts, on its own CSV with
 * the columns as the confirm-columns step seeds them. */
async function acceptorPrepared(
  token: InvitationToken,
): Promise<PreparedExchange> {
  const { rawRows, columns } = await readBrowserCsv(BROWSER_CSV);
  const { edits } = acceptorLaunchPayload(
    acceptorColumnsEditorState(
      acceptorInitialColumnsState(columns),
      token.linkageTerms,
      rawRows,
    ),
  );
  return prepareAcceptorExchange({
    linkageTerms: token.linkageTerms,
    acceptorName: BROWSER_IDENTITY,
    edits,
    rawRows,
    columns,
    deduplicate: false,
  });
}

function matchedPairs(result: ExchangeResult | undefined) {
  if (result?.associationTable === undefined) return [];
  const [own, partner] = result.associationTable;
  return own
    .map((row, index): [number, number] => [row, partner[index]])
    .sort((a, b) => a[0] - b[0]);
}

/** A failure's message and those of its causes. */
function reportedChain(error: unknown): string {
  const messages: Array<string> = [];
  causeChainSome(error, (link) => {
    messages.push(String(link));
    return false;
  });
  return messages.join("\ncaused by: ");
}

/** Both parties linked the same rows from their own sides, the browser read
 * the CLI's identity and the server key it pinned, and both stored the same
 * next secret in place of the invitation's. */
function expectBothPartiesLinked(
  browser: BrowserOutcome,
  cli: CliSftpPartyOutcome,
  target: SshTarget,
  invitationSecret: string,
): void {
  if (browser.failure !== undefined)
    throw new Error(
      `the browser party failed: ${reportedChain(browser.failure.error)}\n` +
        `CLI party output:\n${cli.output}`,
    );
  expect(cli, cli.output).toMatchObject({
    exitCode: 0,
    killedOnDeadline: false,
  });
  expect(browser.result?.partnerTerms.identity).toBe(CLI_IDENTITY);
  expect(matchedPairs(browser.result)).toEqual(BROWSER_PAIRS);
  expect(cli.pairs).toEqual(CLI_PAIRS);
  expect(browser.rotatedSecret).toBe(cli.nextSecret);
  expect(browser.rotatedSecret).not.toBe(invitationSecret);
  expect(browser.handshakeRole).toBeDefined();
  expect(browser.observedHostKey).toEqual({
    fingerprint: serverFingerprint(target),
    keyType: "ssh-ed25519",
  });
  expect(browser.warnings).toEqual([]);
}

describe("a browser party and the CLI complete one SFTP exchange", () => {
  sshTest(
    "the CLI invites and the browser accepts",
    async () => {
      const party = await browserParty();
      const cli = await startCliParty(party.target, { seat: "inviter" });
      const token = await decodeInvitation(cli.invitation ?? "");

      const browser = await runBrowserParty(party, {
        sharedSecret: token.sharedSecret,
        ...(token.expires !== undefined && { expires: token.expires }),
        prepared: await acceptorPrepared(token),
      });
      expectBothPartiesLinked(
        browser,
        await commands.cliSftpPartyOutcome(cli.id),
        party.target,
        token.sharedSecret,
      );
    },
    EXCHANGE_TEST_TIMEOUT_MS,
  );

  sshTest(
    "the browser invites and the CLI accepts",
    async () => {
      const party = await browserParty();
      const { target } = party;
      const minted = await inviteAsBrowser(target);
      const cli = await startCliParty(target, {
        seat: "acceptor",
        invitation: minted.encoded,
      });
      // The CLI's own accept wrote the server the invitation names.
      expect(cli.acceptedConnection).toContain("channel: sftp");
      expect(cli.acceptedConnection).toContain(`port: ${target.serverPort}`);

      const browser = await runBrowserParty(party, {
        sharedSecret: minted.sharedSecret,
        expires: minted.expires,
        prepared: inviterPrepared(minted),
      });
      expectBothPartiesLinked(
        browser,
        await commands.cliSftpPartyOutcome(cli.id),
        target,
        minted.sharedSecret,
      );
    },
    EXCHANGE_TEST_TIMEOUT_MS,
  );

  // The hosted inviter's run: a password typed at the run, and a version-2
  // invitation naming the party's relay, which the CLI accepts and writes to
  // its configuration as sftp_relay without dialing it. A token takes only a
  // wss: relay url and the suites' relay serves
  // ws:, so the token names a stand-in the browser does not dial.
  passwordTest(
    "the browser invites by password, naming its relay, and the CLI accepts",
    async () => {
      const target = await commands.startSshTarget({
        origin: location.origin,
        password: TEST_PASSWORD,
      });
      cleanups.push(() => commands.stopSshTarget(target.id));
      const party = {
        target,
        key: await NonExtractableEcdsaP256KeyPair.generate(),
      };
      const minted = await inviteAsBrowser(target, INVITATION_RELAY_URL);
      const token = await decodeInvitation(minted.encoded);
      expect(token.version).toBe("2");
      expect(token.connectionEndpoint).toMatchObject({
        channel: "sftp",
        relayUrl: INVITATION_RELAY_URL,
      });
      const cli = await startCliParty(target, {
        seat: "acceptor",
        invitation: minted.encoded,
      });
      expect(cli.acceptedConnection).toContain("channel: sftp");
      expect(cli.acceptedConnection).toContain(
        `sftp_relay: ${INVITATION_RELAY_URL}`,
      );

      const browser = await runBrowserParty(party, {
        sharedSecret: minted.sharedSecret,
        expires: minted.expires,
        prepared: inviterPrepared(minted),
        password: TEST_PASSWORD,
      });
      expectBothPartiesLinked(
        browser,
        await commands.cliSftpPartyOutcome(cli.id),
        target,
        minted.sharedSecret,
      );
    },
    EXCHANGE_TEST_TIMEOUT_MS,
  );
});

/** A `close` counts only where it ends the write of a file. */
type SftpRequest = "write" | "close" | "rename" | "read" | "readdir" | "remove";

/** One drop of a run's connection: at a request of its kind, before the server
 * has it, or once the server has carried it out and before the browser reads
 * the reply. */
interface PlannedDrop {
  request: SftpRequest;
  carriedOut: boolean;
}

/** The requests a session answers before it is dropped, so that no drop falls
 * on the one repeat of an operation the drop before it cut off. */
const REQUESTS_BETWEEN_DROPS = 12;

/**
 * A transport whose connection to the server the relay's side cuts at each of
 * `plan`, in the order the run makes the requests. A drop at a read, a listing
 * or a delete waits until no file is being written beside it: the partner could
 * take that file before the browser is back, which leaves its write
 * undetermined. Each session answers `between` requests first.
 */
function transportCutAt(
  target: SshTarget,
  plan: ReadonlyArray<PlannedDrop>,
  between = REQUESTS_BETWEEN_DROPS,
) {
  const waiting = [...plan];
  let writing = 0;
  const transport = (options: BrowserSftpTransportOptions) => {
    const made = new BrowserSftpTransport({
      ...options,
      reconnectDelayMs: 10,
      startSftp: async (channel) => {
        const sftp = await SftpClient.start(channel);
        let answered = 0;
        let dropping: Promise<unknown> | undefined;
        const cutting =
          <TArgs extends Array<unknown>, TReply>(
            request: SftpRequest | undefined,
            send: (...args: TArgs) => Promise<TReply>,
          ) =>
          async (...args: TArgs): Promise<TReply> => {
            await dropping;
            const beside = ["read", "readdir", "remove"].includes(
              request ?? "",
            );
            const at =
              answered < between || (beside && writing > 0)
                ? -1
                : waiting.findIndex((drop) => drop.request === request);
            if (at === -1) {
              const reply = await send(...args);
              answered += 1;
              return reply;
            }
            const [drop] = waiting.splice(at, 1);
            const carriedOut = drop.carriedOut ? send(...args) : undefined;
            dropping = Promise.resolve(carriedOut)
              .then(() => commands.dropRelayedSessions(target.id))
              .then(() => sftp.ended);
            const ending = await dropping;
            if (drop.carriedOut) throw ending;
            return send(...args);
          };
        const written = new WeakSet<Uint8Array>();
        const write = cutting("write", sftp.write.bind(sftp));
        const close = cutting(undefined, sftp.close.bind(sftp));
        const closeWritten = cutting("close", sftp.close.bind(sftp));
        sftp.open = cutting(undefined, sftp.open.bind(sftp));
        sftp.write = (handle, offset, data) => {
          written.add(handle);
          return write(handle, offset, data);
        };
        sftp.close = (handle) =>
          written.has(handle) ? closeWritten(handle) : close(handle);
        sftp.rename = cutting("rename", sftp.rename.bind(sftp));
        sftp.read = cutting("read", sftp.read.bind(sftp));
        sftp.readdir = cutting("readdir", sftp.readdir.bind(sftp));
        sftp.remove = cutting("remove", sftp.remove.bind(sftp));
        return sftp;
      },
    });
    const put = made.put.bind(made);
    const rename = made.rename.bind(made);
    const countWrite = <T>(work: Promise<T>): Promise<T> => {
      writing += 1;
      return work.finally(() => (writing -= 1));
    };
    made.put = (...args) => countWrite(put(...args));
    made.rename = (...args) => countWrite(rename(...args));
    return made;
  };
  return { transport, waiting };
}

describe("an exchange whose connection drops during a run", () => {
  const cutAt = (
    request: SftpRequest,
    ...effects: Array<"before" | "after">
  ): Array<PlannedDrop> =>
    effects.map((effect) => ({ request, carriedOut: effect === "after" }));
  const read = [
    ...cutAt("read", "before", "after"),
    ...cutAt("readdir", "before", "after"),
  ];
  const deleted = cutAt("remove", "before", "after");
  const written = [
    ...cutAt("write", "before", "after"),
    ...cutAt("close", "after"),
    ...cutAt("rename", "before"),
  ];

  const handlings = [
    {
      name: "with its files deleted",
      plan: [...written, ...read, ...deleted],
      fileOptions: {},
      cliHandling: {},
    },
    {
      name: "with its files kept",
      // A file the partner keeps shows that a rename cut off had been made.
      plan: [...written, ...cutAt("rename", "after"), ...read],
      fileOptions: {
        retainFiles: true,
        locklessRendezvous: true,
        timestampInFilename: true,
      },
      cliHandling: { fileHandling: "kept-files" },
    },
    {
      name: "with its files written without renaming",
      // A whole file at its final name can be read and removed by the partner
      // before the browser is back, which leaves the write undetermined.
      plan: [...cutAt("write", "before", "before"), ...read, ...deleted],
      fileOptions: { writeWithoutRenaming: true },
      cliHandling: {},
    },
  ] as const;

  for (const { name, plan, fileOptions, cliHandling } of handlings)
    sshTest(
      `completes ${name}, cut as it writes, reads, lists and deletes`,
      async () => {
        const party = await browserParty({ captureRelayBytes: true });
        const { target } = party;
        const cli = await startCliParty(target, {
          seat: "inviter",
          ...cliHandling,
        });
        const token = await decodeInvitation(cli.invitation ?? "");
        const { transport, waiting } = transportCutAt(target, plan);

        const browser = await runBrowserParty(party, {
          sharedSecret: token.sharedSecret,
          ...(token.expires !== undefined && { expires: token.expires }),
          prepared: await acceptorPrepared(token),
          fileOptions: { ...fileOptions, maxReconnectAttempts: plan.length },
          transport,
        });
        expectBothPartiesLinked(
          browser,
          await commands.cliSftpPartyOutcome(cli.id),
          target,
          token.sharedSecret,
        );
        expect(waiting, "the drops the run never reached").toEqual([]);
        expect(browser.reconnectNotices.shown).toEqual([]);
        expect(new Set(browser.reconnectNotices.raised)).toEqual(
          new Set([SFTP_RECONNECTING_RUN_NOTICE]),
        );

        const left = Object.keys(
          await commands.sharedDirectoryFiles(target.id),
        );
        if ("fileHandling" in cliHandling) {
          expect(left).not.toEqual([]);
          expect(left.filter((file) => file.endsWith(".tmp"))).toEqual([]);
        } else expect(left).toEqual([]);
      },
      EXCHANGE_TEST_TIMEOUT_MS,
    );
});

describe("an exchange whose session is let go between polls", () => {
  /** What one run dialed, and whether each dial reached its sign-in. */
  interface Dialed {
    dials: Array<{ relayUrl: string; signedIn: boolean }>;
    transport: (options: BrowserSftpTransportOptions) => BrowserSftpTransport;
  }

  /** A transport that notes its dials, each made to `relayFor(its number)`. */
  const watched = (relayFor?: (dial: number) => string): Dialed => {
    const dials: Dialed["dials"] = [];
    return {
      dials,
      transport: (options) =>
        new BrowserSftpTransport({
          ...options,
          dial: (dialOptions) => {
            const relayUrl = relayFor?.(dials.length) ?? dialOptions.relayUrl;
            const dialed = { relayUrl, signedIn: false };
            dials.push(dialed);
            return connectBrowserSsh({
              ...dialOptions,
              relayUrl,
              onSigningIn: (value) => {
                dialed.signedIn = true;
                dialOptions.onSigningIn?.(value);
              },
            });
          },
        }),
    };
  };

  const fileOptions = { connectionPerPoll: true };

  for (const seat of ["accepts", "invites"] as const)
    sshTest(
      `completes as the browser ${seat}, with a session for each poll`,
      async () => {
        const party = await browserParty();
        const { target } = party;
        const minted =
          seat === "invites" ? await inviteAsBrowser(target) : undefined;
        const cli = await startCliParty(
          target,
          minted === undefined
            ? { seat: "inviter" }
            : { seat: "acceptor", invitation: minted.encoded },
        );
        const token = await decodeInvitation(
          minted?.encoded ?? cli.invitation ?? "",
        );
        const { dials, transport } = watched();

        const browser = await runBrowserParty(party, {
          sharedSecret: token.sharedSecret,
          ...(token.expires !== undefined && { expires: token.expires }),
          prepared:
            minted === undefined
              ? await acceptorPrepared(token)
              : inviterPrepared(minted),
          fileOptions,
          transport,
        });
        expectBothPartiesLinked(
          browser,
          await commands.cliSftpPartyOutcome(cli.id),
          target,
          token.sharedSecret,
        );
        expect(dials.length).toBeGreaterThan(3);
        expect(browser.reconnectNotices.raised).toEqual([]);
        expect(await commands.sharedDirectoryFiles(target.id)).toEqual({});
      },
      EXCHANGE_TEST_TIMEOUT_MS,
    );

  sshTest(
    "completes over more drops than max_reconnect_attempts, in its wait for the partner and in its polls",
    async () => {
      const party = await browserParty({ captureRelayBytes: true });
      const { target } = party;
      const minted = await inviteAsBrowser(target);
      const { transport, waiting } = transportCutAt(
        target,
        (
          ["readdir", "readdir", "readdir", "readdir", "read", "read"] as const
        ).map((request) => ({ request, carriedOut: false })),
        // One whole listing, so that no drop falls on a listing's repeat.
        3,
      );
      const running = runBrowserParty(party, {
        sharedSecret: minted.sharedSecret,
        expires: minted.expires,
        prepared: inviterPrepared(minted),
        fileOptions: { ...fileOptions, maxReconnectAttempts: 1 },
        transport,
      });
      // The wait for the partner holds one session, and lists the folder in it.
      await vi.waitFor(
        () =>
          expect(waiting.map(({ request }) => request)).not.toContain(
            "readdir",
          ),
        { timeout: 60_000 },
      );
      const cli = await startCliParty(target, {
        seat: "acceptor",
        invitation: minted.encoded,
      });
      const browser = await running;
      expectBothPartiesLinked(
        browser,
        await commands.cliSftpPartyOutcome(cli.id),
        target,
        minted.sharedSecret,
      );
      expect(waiting, "the drops the run never reached").toEqual([]);
      expect(browser.reconnectNotices.raised).toHaveLength(6);
      expect(browser.reconnectNotices.shown).toEqual([]);
      expect(await commands.sharedDirectoryFiles(target.id)).toEqual({});
    },
    EXCHANGE_TEST_TIMEOUT_MS,
  );

  sshTest(
    "ends at a poll that meets another host key, which is offered no sign-in",
    async () => {
      const party = await browserParty();
      const other = await browserParty();
      const cli = await startCliParty(party.target, { seat: "inviter" });
      const token = await decodeInvitation(cli.invitation ?? "");
      const { dials, transport } = watched(
        (dial) => (dial < 2 ? party : other).target.relayUrl,
      );

      const browser = await runBrowserParty(party, {
        sharedSecret: token.sharedSecret,
        ...(token.expires !== undefined && { expires: token.expires }),
        prepared: await acceptorPrepared(token),
        fileOptions,
        transport,
      });
      expect(browser.result).toBeUndefined();
      expect(failureCauseOf(browser.failure?.error)?.kind).toBe(
        "sftp-host-key-changed",
      );
      expect(dials).toEqual([
        { relayUrl: party.target.relayUrl, signedIn: true },
        { relayUrl: party.target.relayUrl, signedIn: true },
        { relayUrl: other.target.relayUrl, signedIn: false },
      ]);
    },
    EXCHANGE_TEST_TIMEOUT_MS,
  );
});

/** The record values of both parties' input files, minus the header row, of
 * five characters or more so a chance match in the captured bytes is out of
 * reach. */
function recordValues(): Array<string> {
  return [BROWSER_CSV, CLI_PARTY_CSV]
    .flatMap((csv) => csv.trim().split("\n").slice(1))
    .flatMap((row) => row.split(","))
    .filter((value) => value.length >= 5);
}

describe("an exchange on a server that ends every session after a set time", () => {
  const SESSION_LIFETIME_MS = 1_500;

  /** A transport whose every session ends that long after it starts. */
  const limited = (target: SshTarget) => {
    const sessions = { started: 0 };
    return {
      sessions,
      transport: (options: BrowserSftpTransportOptions) =>
        new BrowserSftpTransport({
          ...options,
          startSftp: async (channel) => {
            const sftp = await SftpClient.start(channel);
            sessions.started += 1;
            const limit = setTimeout(
              () => void commands.dropRelayedSessions(target.id),
              SESSION_LIFETIME_MS,
            );
            void sftp.ended.then(() => clearTimeout(limit));
            return sftp;
          },
        }),
    };
  };

  sshTest(
    "completes with the partner late, and says once that it signs in for each look",
    async () => {
      const party = await browserParty({ captureRelayBytes: true });
      const { target } = party;
      const minted = await inviteAsBrowser(target);
      const { sessions, transport } = limited(target);
      const running = runBrowserParty(party, {
        sharedSecret: minted.sharedSecret,
        expires: minted.expires,
        prepared: inviterPrepared(minted),
        // A switched run looks at least four times within this limit.
        fileOptions: { inactivityTimeoutMs: 8_000 },
        transport,
      });
      // Five sessions lost, which is more than the three a run may lose.
      await Promise.race([
        vi.waitFor(() => expect(sessions.started).toBeGreaterThan(5), {
          timeout: 30_000,
        }),
        running.then(({ failure }) => {
          throw new Error(
            `the browser party ended: ${reportedChain(failure?.error)}`,
          );
        }),
      ]);
      const cli = await startCliParty(target, {
        seat: "acceptor",
        invitation: minted.encoded,
      });
      const browser = await running;
      expectBothPartiesLinked(
        browser,
        await commands.cliSftpPartyOutcome(cli.id),
        target,
        minted.sharedSecret,
      );
      expect(browser.reconnectNotices.shown).toEqual([
        SFTP_SESSION_PER_POLL_RUN_NOTICE,
      ]);
      expect(
        browser.reconnectNotices.raised.filter(
          (line) => line !== SFTP_RECONNECTING_RUN_NOTICE,
        ),
      ).toEqual([SFTP_SESSION_PER_POLL_RUN_NOTICE]);
    },
    EXCHANGE_TEST_TIMEOUT_MS,
  );
});

describe("what the SFTP relay forwards during a browser run", () => {
  sshTest(
    "holds no plaintext of the exchange's records or files",
    async () => {
      const party = await browserParty({ captureRelayBytes: true });
      const cli = await startCliParty(party.target, { seat: "inviter" });
      const token = await decodeInvitation(cli.invitation ?? "");

      const browser = await runBrowserParty(party, {
        sharedSecret: token.sharedSecret,
        ...(token.expires !== undefined && { expires: token.expires }),
        prepared: await acceptorPrepared(token),
      });
      expectBothPartiesLinked(
        browser,
        await commands.cliSftpPartyOutcome(cli.id),
        party.target,
        token.sharedSecret,
      );

      const captured = await commands.relayForwardedBytes(party.target.id);
      // atob gives one character per byte, so an ASCII plaintext is searched
      // for as the bytes it encodes.
      const toServer = atob(captured.towardServer);
      const fromServer = atob(captured.fromServer);

      // The capture saw the run: both sides' SSH identification strings are
      // the only plaintext SSH sends, so a capture without them saw nothing.
      expect(toServer).toContain("SSH-2.0-");
      expect(fromServer).toContain("SSH-2.0-");
      expect(toServer.length).toBeGreaterThan(10_000);
      expect(fromServer.length).toBeGreaterThan(10_000);

      const plaintexts = [
        ...recordValues(),
        party.target.remoteRoot,
        "-hello-",
      ];
      for (const plaintext of plaintexts) {
        expect(
          toServer.includes(plaintext),
          `toward the server: ${plaintext}`,
        ).toBe(false);
        expect(
          fromServer.includes(plaintext),
          `from the server: ${plaintext}`,
        ).toBe(false);
      }
    },
    EXCHANGE_TEST_TIMEOUT_MS,
  );
});

describe("a browser party that fails after authentication", () => {
  sshTest(
    "marks the exchange aborted, so the CLI partner stops at once rather than at its peer timeout",
    async () => {
      const party = await browserParty();
      const { target } = party;
      const minted = await inviteAsBrowser(target);
      const cli = await startCliParty(target, {
        seat: "acceptor",
        invitation: minted.encoded,
      });

      const started = Date.now();
      const browser = await runBrowserParty(party, {
        sharedSecret: minted.sharedSecret,
        expires: minted.expires,
        prepared: inviterPrepared(minted),
        // The library load is awaited only once the key exchange is done, so
        // its failure is a fault past authentication.
        psi: () => {
          const failed = Promise.reject(
            new Error("the PSI library did not load"),
          );
          failed.catch(() => {});
          return failed;
        },
      });
      expect(browser.failure).toBeDefined();
      expect(browser.result).toBeUndefined();

      const outcome = await commands.cliSftpPartyOutcome(cli.id);
      expect(outcome, outcome.output).toMatchObject({
        exitCode: PARTNER_REFUSED_EXIT_CODE,
        killedOnDeadline: false,
      });
      expect(outcome.pairs).toBeNull();
      expect(Date.now() - started).toBeLessThan(CLI_PEER_TIMEOUT_MS);
    },
    EXCHANGE_TEST_TIMEOUT_MS,
  );

  sshTest(
    "marks the exchange aborted as the accepting party too, so the inviting CLI stops at once",
    async () => {
      const party = await browserParty();
      const cli = await startCliParty(party.target, { seat: "inviter" });
      const token = await decodeInvitation(cli.invitation ?? "");

      const started = Date.now();
      const browser = await runBrowserParty(party, {
        sharedSecret: token.sharedSecret,
        ...(token.expires !== undefined && { expires: token.expires }),
        prepared: await acceptorPrepared(token),
        psi: () => {
          const failed = Promise.reject(
            new Error("the PSI library did not load"),
          );
          failed.catch(() => {});
          return failed;
        },
      });
      expect(browser.failure).toBeDefined();
      expect(browser.result).toBeUndefined();

      const outcome = await commands.cliSftpPartyOutcome(cli.id);
      expect(outcome, outcome.output).toMatchObject({
        exitCode: PARTNER_REFUSED_EXIT_CODE,
        killedOnDeadline: false,
      });
      expect(outcome.pairs).toBeNull();
      expect(Date.now() - started).toBeLessThan(CLI_PEER_TIMEOUT_MS);
    },
    EXCHANGE_TEST_TIMEOUT_MS,
  );
});

/** Every rejection the page reports as unhandled while `work` runs, and for
 * half a second after it settles. */
async function unhandledRejectionsDuring(
  work: () => Promise<unknown>,
): Promise<Array<unknown>> {
  const unhandled: Array<unknown> = [];
  const onUnhandled = (event: PromiseRejectionEvent) => {
    unhandled.push(event.reason);
    event.preventDefault();
  };
  window.addEventListener("unhandledrejection", onUnhandled);
  try {
    await work();
    await new Promise((resolve) => setTimeout(resolve, 500));
    return unhandled;
  } finally {
    window.removeEventListener("unhandledrejection", onUnhandled);
  }
}

describe("opening the run connection", () => {
  sshTest(
    "an abort mid-handshake rejects with its reason and leaves no unhandled rejection",
    async () => {
      const { target, key } = await browserParty();
      const controller = new AbortController();
      const reason = new Error("stopped");
      const counted = vi.mocked(crypto.subtle.sign).getMockImplementation()!;
      vi.mocked(crypto.subtle.sign).mockImplementation((...args) => {
        controller.abort(reason);
        return counted(...args);
      });
      let failure: unknown;
      const unhandled = await unhandledRejectionsDuring(async () => {
        failure = await openSftpRunConnection({
          connection: sftpConnection(target),
          relayUrl: target.relayUrl,
          key,
          signal: controller.signal,
        }).then(
          () => undefined,
          (error: unknown) => error,
        );
      });
      expect(failure).toBe(reason);
      expect(signatures).toBe(1);
      expect(unhandled).toEqual([]);
    },
  );

  sshTest(
    "an abort while waiting for the partner rejects with its reason and leaves no unhandled rejection",
    async () => {
      const { target, key } = await browserParty();
      const controller = new AbortController();
      const reason = new Error("stopped");
      // The party's hello is in place once the write naming it returns, and
      // the party then waits for its partner's.
      const abortOnceHelloWritten = (
        options: BrowserSftpTransportOptions,
      ): BrowserSftpTransport => {
        const transport = new BrowserSftpTransport(options);
        const put = transport.put.bind(transport);
        const rename = transport.rename.bind(transport);
        const isHello = (path: string) => /-hello-\d+\.json$/.test(path);
        transport.put = async (src, dest, putOptions) => {
          await put(src, dest, putOptions);
          if (isHello(dest)) controller.abort(reason);
        };
        transport.rename = async (from, to) => {
          await rename(from, to);
          if (isHello(to)) controller.abort(reason);
        };
        return transport;
      };
      let failure: unknown;
      const unhandled = await unhandledRejectionsDuring(async () => {
        failure = await openSftpRunConnection({
          connection: sftpConnection(target),
          relayUrl: target.relayUrl,
          key,
          signal: controller.signal,
          transport: abortOnceHelloWritten,
        }).then(
          () => undefined,
          (error: unknown) => error,
        );
      });
      expect(failure).toBe(reason);
      expect(signatures).toBe(1);
      expect(unhandled).toEqual([]);
    },
  );

  sshTest(
    "a server key matching no pin is refused with the browser's recovery step, which both seats' alerts show",
    async () => {
      const { target, key } = await browserParty();
      let failure: ExchangeFailure | undefined;
      await runExchangeLifecycle({
        acquire: ({ signal }) =>
          openSftpRunConnection({
            connection: sftpConnection(target, WRONG_PIN),
            relayUrl: target.relayUrl,
            key,
            signal,
          }).then(() => {
            throw new Error("the run connection opened against a wrong pin");
          }),
        sharedSecret: "unused",
        signal: new AbortController().signal,
        generateOutput: () => ({ kind: "withheld" }),
        onStages: () => {},
        onStage: () => {},
        onResult: () => {},
        onError: (reported) => {
          failure = reported;
        },
      });
      expect(failure?.category).toBe("security");
      expect(failure?.error).toBeInstanceOf(AuthenticationError);
      expect(failureCauseOf(failure?.error)?.kind).toBe(
        "sftp-host-key-changed",
      );
      expect(webFailureMessage(failure?.error)).not.toContain(
        "host_key_fingerprint",
      );
      expect(signatures).toBe(0);

      for (const seat of ["inviter", "acceptor"] as const) {
        const alert = failureFor("security", failure?.error, { seat });
        expect(alert.message, seat).toContain(
          BROWSER_HOST_KEY_MISMATCH_GUIDANCE,
        );
        expect(alert.title, seat).toBe(HOST_KEY_MISMATCH_TITLE);
        expect(alert.changeSftpConnection, seat).toBe(true);
        expect(alert.message, seat).not.toContain("fresh invitation");
      }
    },
  );

  sshTest(
    "names the folder the server does not have, and the one the account cannot write to",
    async () => {
      const { target, key } = await browserParty();
      await commands.makeReadOnlyFolder(target.id, "read-only");
      const openIn = (name: string): Promise<unknown> => {
        const connection = sftpConnection(target);
        return openSftpRunConnection({
          connection: {
            ...connection,
            server: {
              ...connection.server,
              path: `${target.remoteRoot}/${name}`,
            },
          },
          relayUrl: target.relayUrl,
          key,
          signal: new AbortController().signal,
        }).then(
          () => undefined,
          (error: unknown) => error,
        );
      };

      const missing = await openIn("absent");
      expect(missing).toBeInstanceOf(BrowserSftpFolderError);
      expect(missing).toMatchObject({
        problem: "missing",
        folder: `${target.remoteRoot}/absent`,
      });
      const refused = await openIn("read-only");
      expect(refused).toBeInstanceOf(BrowserSftpFolderError);
      expect(refused).toMatchObject({
        problem: "not-writable",
        folder: `${target.remoteRoot}/read-only`,
      });
    },
  );

  sshTest(
    "first use probes the server's key through the relay and pins it on the operator's yes",
    async () => {
      const { target } = await browserParty();
      let shown: PresentedHostKey | undefined;
      const trust = await establishBrowserHostKeyTrust(
        sftpConnection(target, null),
        { attended: true },
        {
          probe: browserSftpHostKeyProbe({ relayUrl: target.relayUrl }),
          confirmPresentedKey: (presented) => {
            shown = presented;
            return Promise.resolve(true);
          },
        },
      );
      expect(shown).toEqual({
        fingerprint: serverFingerprint(target),
        keyType: "ssh-ed25519",
      });
      expect(trust.newPin).toBe(serverFingerprint(target));
      expect(signatures).toBe(0);
    },
  );
});
