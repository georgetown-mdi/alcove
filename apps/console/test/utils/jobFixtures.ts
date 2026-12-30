import { fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { parse as parseYaml } from "yaml";
import { serializeExchangeDocument } from "@alcove/exchange-file/exchangeDocument";

import {
  FINGERPRINT_OUTPUT_VERSION,
  TERMS_UPDATE_OUTPUT_VERSION,
} from "@alcove/cli-contract";
import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";
import { waitFor } from "@alcove/testkit/waitFor";

import {
  composeConfigDocument,
  composeSftpConfigDocument,
} from "@jobs/intentConfig";
import { spawnExchangeJob, spawnZeroSetupJob } from "@jobs/cliDriver";
import { HeldInvitations } from "@jobs/heldInvitations";
import { signingIdentityPath } from "@jobs/signingIdentity";

import { REVIEWED_INVITATION } from "@alcove/testkit/reviewedInvitation";

import type { CliRunControls, JobTerminalState } from "@jobs/cliDriver";
import type {
  JobFiledropAcceptanceIntent,
  JobFiledropExchangeIntent,
  JobFiledropInvitationRequest,
  JobInputFileReference,
  JobSftpAcceptanceIntent,
  JobSftpExchangeIntent,
  JobSftpInvitationRequest,
  JobSignalingServerEndpoint,
  JobWebrtcAcceptanceIntent,
  JobWebrtcExchangeIntent,
  JobWebrtcInvitationRequest,
  JobZeroSetupFiledropIntent,
  JobZeroSetupSftpIntent,
} from "@alcove/console-job-api/intentSchemas";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { JobManager } from "@jobs/jobManager";
import type { JobSftpServerEntry } from "@alcove/console-job-api/sftpConnection";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { RelayLocator } from "@alcove/connection-settings/connection";

/** The stub CLI the driver tests point JOB_CLI_BINARY at. */
export const STUB_CLI_PATH = fileURLToPath(
  new URL("./stubCli.mjs", import.meta.url),
);

/**
 * The token the stub CLI replaces with its own `--config-file` value inside
 * `STUB_FD3_EVENTS`, so a staged message can name the configuration file the
 * driver composed without the test knowing which workdir that was. Paired with
 * `CONFIG_FILE_PLACEHOLDER` in `./stubCli.mjs`, which the stub cannot import
 * (it is spawned as a process, not loaded as a module).
 */
export const STUB_CONFIG_FILE_TOKEN = "__CONFIG_FILE__";

/** The same value as typed, as a message that marks the path spells it. */
export const STUB_CONFIG_FILE_AS_TYPED_TOKEN = "__CONFIG_FILE_AS_TYPED__";

/** The name a stubbed `alcove terms update` reports saving its update to. */
export const STUB_TERMS_UPDATE_FILE = "terms-update-20261210T090503Z.txt";

/** The stdout of `alcove signing fingerprint --json` for `fingerprint`, bound
 * to "Agency A" unless `report` says so. */
export function fingerprintJsonLine(
  fingerprint: string,
  report: { boundIdentity?: string } = {},
): string {
  return `${JSON.stringify({
    version: FINGERPRINT_OUTPUT_VERSION,
    fingerprint,
    boundIdentity: report.boundIdentity ?? "Agency A",
  })}\n`;
}

/** The stdout of `alcove terms update --json` for `update`, naming `updateFile`
 * where given. */
export function termsUpdateJsonLine(
  update: string,
  updateFile?: string,
): string {
  return `${JSON.stringify({
    version: TERMS_UPDATE_OUTPUT_VERSION,
    update,
    ...(updateFile !== undefined ? { updateFile } : {}),
  })}\n`;
}

/** A run's `createdAt` for a test that stages its artifacts, and the stamp the
 * CLI names that run's files with. */
export const TEST_RUN_CREATED_AT = "2026-07-08T14:32:00.000Z";
export const TEST_RUN_STAMP = "2026-07-08T14-32-00-000Z";

/** A base64url shared secret matching the CLI key-file shape (43 chars). */
export const VALID_SHARED_SECRET = "A".repeat(43);

/** A complete, schema-valid linkage-terms document for job intents. */
export function validLinkageTerms(): LinkageTerms {
  return {
    ...getDefaultLinkageTerms("test-org"),
    date: "2026-07-11",
  };
}

/** A valid filedrop job intent; overrides merge over the base. */
export function validIntent(
  overrides: Partial<JobFiledropExchangeIntent> = {},
): JobFiledropExchangeIntent {
  return {
    channel: "filedrop",
    side: "inviter",
    linkageTerms: validLinkageTerms(),
    sharedSecret: VALID_SHARED_SECRET,
    inputCsv: "ssn,last_name,date_of_birth\n111223334,smith,1990-01-01\n",
    ...overrides,
  };
}

/** A static, schema-valid `inputFile` reference for the pure intent-schema tests
 * (no file on disk; the manager tests build a real one). */
export const SAMPLE_INPUT_FILE_REF: JobInputFileReference = {
  name: "input.csv",
};

/** A valid filedrop job intent driven by a mounted `inputFile` reference (no inline
 * `inputCsv`); overrides merge over the base. */
export function validInputFileIntent(
  inputFile: JobInputFileReference = SAMPLE_INPUT_FILE_REF,
  overrides: Partial<JobFiledropExchangeIntent> = {},
): JobFiledropExchangeIntent {
  return {
    channel: "filedrop",
    side: "inviter",
    linkageTerms: validLinkageTerms(),
    sharedSecret: VALID_SHARED_SECRET,
    inputFile,
    ...overrides,
  };
}

/** A would-be remote-name string, used only by the tests that assert a sent
 * `remote` field is rejected as an unknown key (the sftp arm has none). */
export const TEST_SFTP_REMOTE_NAME = "prod_east";

/** A canonical-format host-key fingerprint (43 standard base64 chars). */
export const TEST_HOST_KEY_FINGERPRINT = `SHA256:${"A".repeat(43)}`;

/** A valid sftp job intent (no connection field); overrides merge over it. */
export function validSftpIntent(
  overrides: Partial<JobSftpExchangeIntent> = {},
): JobSftpExchangeIntent {
  return {
    channel: "sftp",
    side: "inviter",
    linkageTerms: validLinkageTerms(),
    sharedSecret: VALID_SHARED_SECRET,
    inputCsv: "ssn,last_name,date_of_birth\n111223334,smith,1990-01-01\n",
    ...overrides,
  };
}

/**
 * `intent` as a create of the configuration the operator opened, after writing
 * the pair that run reads into the working folder `dataRoot`: an `alcove.yaml`
 * stating the intent's settings over `connection`, and a `.alcove.key` holding
 * its secret. The run reads both in place, so the stub CLI's environment is the
 * run's alone; a minted pair's is `alcove invite`'s too.
 *
 * A filedrop intent needs `sharedFolder`; an sftp one connects to `sftpServer`,
 * by default {@link testSftpServerEntry}.
 */
export function openedConfigurationRun<
  T extends JobFiledropExchangeIntent | JobSftpExchangeIntent,
>(
  dataRoot: string,
  intent: T,
  connection: {
    sharedFolder?: string;
    outboundSharedFolder?: string;
    sftpServer?: JobSftpServerEntry;
  } = {},
): T {
  const { sharedFolder, outboundSharedFolder } = connection;
  const identityFile = signingIdentityPath(dataRoot);
  let document: string;
  if (intent.channel === "sftp")
    document = composeSftpConfigDocument(
      intent,
      connection.sftpServer ?? testSftpServerEntry(),
      identityFile,
    );
  else if (sharedFolder !== undefined)
    document = composeConfigDocument(
      intent,
      sharedFolder,
      outboundSharedFolder,
      identityFile,
    );
  else throw new Error("a filedrop run needs the shared folder its file names");
  const { sharedSecret, ...opened } = intent;
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.writeFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), document);
  fs.writeFileSync(
    path.join(dataRoot, JOB_FILE_NAMES.key),
    JSON.stringify({ sharedSecret }),
    { mode: 0o600 },
  );
  return { ...opened, mountedConfigurationOpened: true } as T;
}

/** A valid webrtc job intent naming {@link TEST_SIGNALING_SERVER}; overrides
 * merge over it. */
export function validWebrtcIntent(
  overrides: Partial<JobWebrtcExchangeIntent> = {},
): JobWebrtcExchangeIntent {
  return {
    channel: "webrtc",
    side: "inviter",
    linkageTerms: validLinkageTerms(),
    sharedSecret: VALID_SHARED_SECRET,
    inputCsv: "ssn,last_name,date_of_birth\n111223334,smith,1990-01-01\n",
    signalingServer: TEST_SIGNALING_SERVER,
    ...overrides,
  };
}

/** The mounted input a console invitation's tests name. */
export const TEST_INVITE_INPUT_NAME = "clients.csv";

/** An encoded invitation a console acceptance states. The stub CLI does not
 * decode it, so it is only shaped like one. */
export const TEST_ACCEPTED_INVITATION = "QWNjZXB0ZWQtaW52aXRhdGlvbg";

/** The reference {@link testHeldInvitations} holds
 * {@link TEST_ACCEPTED_INVITATION} under. */
export const TEST_INVITATION_REFERENCE = "00000000-0000-4000-8000-000000000001";

/** Another encoded invitation, held under
 * {@link OTHER_INVITATION_REFERENCE}. */
export const OTHER_ACCEPTED_INVITATION = "T3RoZXItaW52aXRhdGlvbg";

/** The reference {@link testHeldInvitations} holds
 * {@link OTHER_ACCEPTED_INVITATION} under. */
export const OTHER_INVITATION_REFERENCE =
  "00000000-0000-4000-8000-000000000002";

/** A console's held invitations as a review on its start page leaves them:
 * {@link TEST_ACCEPTED_INVITATION} and {@link OTHER_ACCEPTED_INVITATION}
 * under their fixed references, for a manager test's acceptances to name. */
export function testHeldInvitations(): HeldInvitations {
  const references = [TEST_INVITATION_REFERENCE, OTHER_INVITATION_REFERENCE];
  const held = new HeldInvitations(() => references.shift() ?? randomUUID());
  for (const text of [TEST_ACCEPTED_INVITATION, OTHER_ACCEPTED_INVITATION])
    holdTestInvitation(held, text);
  return held;
}

/** Hold `text` in `held` as a review would, returning its reference. */
export function holdTestInvitation(
  held: HeldInvitations,
  text: string,
): string {
  return held.hold({
    invitationText: text,
    review: REVIEWED_INVITATION,
    demoSiteLink: false,
  });
}

/** A valid webrtc acceptance of {@link TEST_ACCEPTED_INVITATION} over
 * {@link TEST_INVITE_INPUT_NAME}; overrides merge over it. */
export function validWebrtcAcceptanceIntent(
  overrides: Partial<JobWebrtcAcceptanceIntent> = {},
): JobWebrtcAcceptanceIntent {
  return {
    channel: "webrtc",
    side: "acceptor",
    invitationReference: TEST_INVITATION_REFERENCE,
    identity: "Accepting Org",
    inputFile: { name: TEST_INVITE_INPUT_NAME },
    ...overrides,
  };
}

/** A valid sftp acceptance of {@link TEST_ACCEPTED_INVITATION} over
 * {@link TEST_INVITE_INPUT_NAME}; overrides merge over it. */
export function validSftpAcceptanceIntent(
  overrides: Partial<JobSftpAcceptanceIntent> = {},
): JobSftpAcceptanceIntent {
  return {
    channel: "sftp",
    side: "acceptor",
    invitationReference: TEST_INVITATION_REFERENCE,
    identity: "Accepting Org",
    inputFile: { name: TEST_INVITE_INPUT_NAME },
    ...overrides,
  };
}

/** A valid filedrop acceptance of {@link TEST_ACCEPTED_INVITATION} over
 * {@link TEST_INVITE_INPUT_NAME}; overrides merge over it. */
export function validFiledropAcceptanceIntent(
  overrides: Partial<JobFiledropAcceptanceIntent> = {},
): JobFiledropAcceptanceIntent {
  return {
    channel: "filedrop",
    side: "acceptor",
    invitationReference: TEST_INVITATION_REFERENCE,
    identity: "Accepting Org",
    inputFile: { name: TEST_INVITE_INPUT_NAME },
    ...overrides,
  };
}

/** The `alcove.yaml` the stub's `accept` writes: a webrtc acceptor's
 * connection to `server`, naming `relay` as the invitation's, or the
 * `connection` block given, as `alcove accept` writes it from an sftp or
 * filedrop endpoint (camelCase keys, unchecked). */
export function acceptedConfigDocument({
  server = TEST_SIGNALING_SERVER,
  relay,
  connection,
  linkageTerms = validLinkageTerms(),
  inviterSigningFingerprint,
}: {
  server?: JobSignalingServerEndpoint;
  relay?: RelayLocator;
  connection?: Record<string, unknown>;
  /** The invitation's terms. */
  linkageTerms?: LinkageTerms;
  /** The fingerprint the invitation stated, which `alcove accept` pins under
   * an unsigned block. */
  inviterSigningFingerprint?: string;
} = {}): string {
  return serializeExchangeDocument({
    linkageTerms: { ...linkageTerms, identity: "Accepting Org" },
    expectedPartnerDeduplicate: false,
    ...(inviterSigningFingerprint !== undefined
      ? {
          signing: {
            mode: "none",
            partnerFingerprint: inviterSigningFingerprint,
          },
        }
      : {}),
    connection: (connection as ExchangeSpec["connection"] | undefined) ?? {
      channel: "webrtc",
      server: {
        host: server.host,
        ...(server.port !== undefined ? { port: server.port } : {}),
        path: server.path,
      },
      role: "acceptor",
      ...(relay !== undefined ? { invitationRelay: relay } : {}),
    },
  });
}

/** What an accepted configuration states as its password for the stub to put
 * the `--server-password` it is given in its place. */
export const STUB_ACCEPT_SERVER_PASSWORD = "@stub-server-password";

/** The stub CLI environment for an `accept` that writes
 * {@link acceptedConfigDocument} and a key file holding `sharedSecret`. */
export function acceptStubEnv(
  options: Parameters<typeof acceptedConfigDocument>[0] & {
    sharedSecret?: string;
  } = {},
): Record<string, string> {
  const { sharedSecret = VALID_SHARED_SECRET, ...document } = options;
  return {
    STUB_ACCEPT_CONFIG: acceptedConfigDocument(document),
    STUB_ACCEPT_KEY: JSON.stringify({ sharedSecret }),
  };
}

/** A valid `POST /api/jobs/invitation` body naming
 * {@link TEST_SIGNALING_SERVER} and {@link TEST_INVITE_INPUT_NAME}; overrides
 * merge over it. */
export function validWebrtcInvitationRequest(
  overrides: Partial<JobWebrtcInvitationRequest> = {},
): JobWebrtcInvitationRequest {
  return {
    channel: "webrtc",
    side: "inviter",
    linkageTerms: validLinkageTerms(),
    inputFile: { name: TEST_INVITE_INPUT_NAME },
    signalingServer: TEST_SIGNALING_SERVER,
    lifetimeSeconds: 3600,
    ...overrides,
  };
}

/** {@link validWebrtcInvitationRequest} for an sftp invitation. */
export function sftpInvitationRequest(
  overrides: Partial<JobSftpInvitationRequest> = {},
): JobSftpInvitationRequest {
  const { signalingServer: _server, ...base } = validWebrtcInvitationRequest();
  return { ...base, channel: "sftp", ...overrides };
}

/** {@link validWebrtcInvitationRequest} for a filedrop invitation. */
export function filedropInvitationRequest(
  overrides: Partial<JobFiledropInvitationRequest> = {},
): JobFiledropInvitationRequest {
  const { signalingServer: _server, ...base } = validWebrtcInvitationRequest();
  return { ...base, channel: "filedrop", ...overrides };
}

/** A directory holding {@link TEST_INVITE_INPUT_NAME}, for a manager's
 * `jobInputDir`. */
export function inviteInputDir(scratchDir: (label: string) => string): string {
  const dir = scratchDir("invite-input");
  fs.writeFileSync(
    path.join(dir, TEST_INVITE_INPUT_NAME),
    "ssn,last_name,date_of_birth\n111223334,smith,1990-01-01\n",
  );
  return dir;
}

/**
 * The stub CLI environment for an `invite` that mints: a token holding
 * `sharedSecret` and the key file `alcove invite` writes beside it.
 */
export async function inviteStubEnv(
  sharedSecret = VALID_SHARED_SECRET,
): Promise<Record<string, string>> {
  const expires = new Date(Date.now() + 3_600_000).toISOString();
  const token = await encodeInvitation({
    version: "1",
    linkageTerms: validLinkageTerms(),
    sharedSecret,
    expires,
    connectionEndpoint: {
      channel: "webrtc",
      host: TEST_SIGNALING_SERVER.host,
      path: TEST_SIGNALING_SERVER.path,
    },
  });
  return {
    STUB_INVITE_TOKEN: token,
    STUB_INVITE_KEY: JSON.stringify({ version: 1, sharedSecret, expires }),
  };
}

/** The coordination server address the webrtc tests author. */
export const TEST_SIGNALING_ADDRESS = "wss://peers.test/psi";

/** The server {@link TEST_SIGNALING_ADDRESS} names, as an invitation names
 * it. */
export const TEST_SIGNALING_SERVER = { host: "peers.test", path: "/psi/" };

/** A sample SFTP server entry (an @path credential, a pinned fingerprint) for the
 * compose/argv tests that take an entry directly. */
export function testSftpServerEntry(): JobSftpServerEntry {
  return {
    host: "sftp.example.org",
    port: 2222,
    username: "linkage",
    path: "/exchange",
    password: "@/etc/alcove/prod-east-password",
    hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
  };
}

/** The same entry with a SPLIT remote directory (separate inbound and outbound
 * folders) in place of the single shared `path`. */
export function testSplitSftpServerEntry(): JobSftpServerEntry {
  const { path: _shared, ...rest } = testSftpServerEntry();
  return {
    ...rest,
    inboundPath: "/exchange/in",
    outboundPath: "/exchange/out",
  };
}

/** A valid filedrop zero-setup intent (no shared secret, no linkage terms);
 * overrides merge over the base. */
export function validZeroSetupIntent(
  overrides: Partial<JobZeroSetupFiledropIntent> = {},
): JobZeroSetupFiledropIntent {
  return {
    mode: "zeroSetup",
    channel: "filedrop",
    inputCsv: "ssn,last_name,date_of_birth\n111223334,smith,1990-01-01\n",
    ...overrides,
  };
}

/** A valid sftp zero-setup intent (no connection field, no secret/terms);
 * overrides merge over it. */
export function validZeroSetupSftpIntent(
  overrides: Partial<JobZeroSetupSftpIntent> = {},
): JobZeroSetupSftpIntent {
  return {
    mode: "zeroSetup",
    channel: "sftp",
    inputCsv: "ssn,last_name,date_of_birth\n111223334,smith,1990-01-01\n",
    ...overrides,
  };
}

/**
 * Text well past one file-stream read (64 KiB), made of distinct numbered lines
 * so a dropped, repeated, or reordered chunk changes it.
 */
export function multiChunkText(linePrefix: string): string {
  const text = Array.from(
    { length: 20_000 },
    (_, index) => `${linePrefix} line ${index} of the file\n`,
  ).join("");
  if (text.length <= 256 * 1024)
    throw new Error("multiChunkText is not larger than several reads");
  return text;
}

/** Read a response body chunk by chunk, as a download client receives it. */
export async function readBodyChunks(
  response: Response,
): Promise<Array<Uint8Array>> {
  const reader = response.body!.getReader();
  const chunks: Array<Uint8Array> = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return chunks;
    chunks.push(value);
  }
}

/**
 * The composed alcove.yaml's `connection.server` block, read as data.
 *
 * Parsed rather than string-matched because the emitter folds a long scalar
 * across lines: a credential ref rooted under a long TMPDIR -- macOS hands out
 * `/var/folders/<...>/T`, where these fixtures put their temp dirs -- is written
 * with a line break mid-path, so `toContain(ref)` fails on a config that is in
 * fact correct. Parsing also makes the assertion exact, where a substring match
 * would accept the value appearing anywhere under any key. Assertions that a
 * secret does NOT appear should stay on the raw text, where a leak anywhere in
 * the file is what matters.
 */
export function composedServer(composed: string): Record<string, unknown> {
  const parsed = parseYaml(composed) as {
    connection?: { server?: Record<string, unknown> };
  };
  const server = parsed.connection?.server;
  if (server === undefined)
    throw new Error("composed alcove.yaml has no connection.server");
  return server;
}

/** The `connection` block of a composed `alcove.yaml`, for the filedrop channel's
 * assertions (which hold their directories at the top level rather than under a
 * `server` block). */
export function composedConnection(composed: string): Record<string, unknown> {
  const parsed = parseYaml(composed) as {
    connection?: Record<string, unknown>;
  };
  const connection = parsed.connection;
  if (connection === undefined)
    throw new Error("composed alcove.yaml has no connection");
  return connection;
}

/** How long {@link awaitJobTerminalState} waits for a spawned child to exit by
 * default. The stub exits in milliseconds; a caller driving the real built CLI,
 * whose startup dominates, passes a longer bound. */
const DEFAULT_TERMINAL_TIMEOUT_MS = 5_000;

/** The connection portion of a filedrop zero-setup argv, shared by the argv
 * builder's own unit tests and the interop suite that hands the same argv to
 * the real CLI parser. A directory that does not exist is by design: every
 * case fails at the input file, before the CLI opens a transport, so no case
 * can reach a network or a rendezvous. */
export const RENDEZVOUS_URL = "file:///srv/jobs/abc/rendezvous";

/** The wait for a spawned child's terminal state in the argv-capture tests:
 * generous next to the stub's near-instant exit, and (for the interop suite)
 * the real built CLI's cold start. */
export const CHILD_EXIT_TIMEOUT_MS = 60_000;

/**
 * Await the terminal state of a job spawned through a `cliDriver` entry point.
 *
 * `spawn` is handed the driver's `onTerminal` callback and is expected to start
 * the child synchronously; the promise resolves once the driver reconciles the
 * exit. Past `timeoutMs` the wait fails rather than hanging the suite.
 */
export async function awaitJobTerminalState(
  spawn: (onTerminal: (state: JobTerminalState) => void) => void,
  timeoutMs: number = DEFAULT_TERMINAL_TIMEOUT_MS,
): Promise<JobTerminalState> {
  // A wrapper object, not a bare local: the terminal is set from the driver's
  // callback, which TypeScript's control-flow analysis would otherwise narrow a
  // local `null` past, making the poll condition always true.
  const terminalRef: { current: JobTerminalState | null } = { current: null };
  spawn((state) => {
    terminalRef.current = state;
  });
  await waitFor(() => terminalRef.current !== null, {
    timeoutMs,
    message: "the child did not exit",
  });
  return terminalRef.current!;
}

/**
 * Resolve once job `id` has exited with a success. A run that ended otherwise
 * fails naming its outcome and last events, so does a record that left the
 * manager, and so does a run still going after `timeoutMs`.
 */
export async function awaitJobSucceeded(
  manager: Pick<JobManager, "getJob">,
  id: string,
  timeoutMs: number,
): Promise<void> {
  await waitFor(
    () => {
      const terminal = manager.getJob(id)?.terminal;
      return terminal !== undefined && terminal !== null;
    },
    {
      timeoutMs,
      intervalMs: 25,
      message: "the console run reached no terminal event",
    },
  );
  const record = manager.getJob(id);
  if (record?.terminal == null) throw new Error("the job left the slot");
  if (record.terminal.outcome !== "succeeded")
    throw new Error(
      `the console run ended ${record.terminal.outcome}: ` +
        JSON.stringify(record.events.slice(-3)),
    );
}

/**
 * Resolve once `condition` holds of a job's child -- its exit, or the slot its
 * exit frees -- checking every 10 ms until the test's own timeout aborts
 * `signal`. It sets no deadline of its own: a child's spawn and start-up are
 * CPU work that load stretches past any fixed poll, and the child ends either
 * way, on its own or on the kill a discard sends.
 */
export async function awaitChildSettled(
  condition: () => boolean,
  signal: AbortSignal,
): Promise<void> {
  while (!condition()) {
    signal.throwIfAborted();
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/**
 * Resolve once a manager-held job record has emitted its terminal event. Past
 * `timeoutMs` the wait fails rather than hanging the suite.
 */
export async function awaitTerminalEmitted(
  record: { readonly terminalEmitted: boolean },
  timeoutMs: number = DEFAULT_TERMINAL_TIMEOUT_MS,
): Promise<void> {
  await waitFor(() => record.terminalEmitted, {
    timeoutMs,
    message: "timed out waiting for terminal",
  });
}

/**
 * The {@link captureZeroSetupArgv} counterpart for the exchange invocation: spawn
 * the stub CLI through {@link spawnExchangeJob} and return the exact argv the
 * driver invoked it with.
 */
export async function captureExchangeArgv(args: {
  workdir: string;
  eventStream: boolean;
  runControls?: CliRunControls;
  timeoutMs?: number;
}): Promise<Array<string>> {
  const { workdir } = args;
  const argvFile = path.join(workdir, "argv.json");
  await awaitJobTerminalState(
    (onTerminal) =>
      spawnExchangeJob({
        binaryPath: STUB_CLI_PATH,
        configPath: path.join(workdir, "alcove.yaml"),
        keyPath: path.join(workdir, ".alcove.key"),
        inputPath: path.join(workdir, "input.csv"),
        workdir,
        eventStream: args.eventStream,
        runControls: args.runControls ?? {
          sweepExchangeFiles: false,
          logFilePath: undefined,
        },
        extraEnv: { STUB_ARGV_FILE: argvFile, STUB_EXIT_CODE: "0" },
        handlers: {
          onEvent: () => undefined,
          onDegraded: () => undefined,
          onTerminal,
        },
      }),
    args.timeoutMs,
  );
  return (JSON.parse(fs.readFileSync(argvFile, "utf8")) as Array<string>).slice(
    2,
  );
}

/**
 * Spawn the stub CLI through {@link spawnZeroSetupJob} and return the exact argv
 * the driver invoked it with, read back from the stub's `STUB_ARGV_FILE` once the
 * child has exited -- so a test asserts the driven argv rather than a
 * hand-written one.
 *
 * `workdir` is the caller's scratch directory: the child's cwd, the home of the
 * input/output/record paths and of the argv file, and the caller's to remove.
 */
export async function captureZeroSetupArgv(args: {
  workdir: string;
  connectionArgs: Array<string>;
  optionArgs?: Array<string>;
  eventStream: boolean;
  identity?: string;
  linkageStrategy?: "cascade" | "single-pass";
  deduplicate?: boolean;
  csvDelimiter?: string;
  allowedBlankColumns?: Array<string>;
  /** The run's diagnostic/recovery controls; defaults to neither, the shape
   * every caller predating them drives. */
  runControls?: CliRunControls;
  timeoutMs?: number;
}): Promise<Array<string>> {
  const { workdir } = args;
  const argvFile = path.join(workdir, "argv.json");
  await awaitJobTerminalState(
    (onTerminal) =>
      spawnZeroSetupJob({
        binaryPath: STUB_CLI_PATH,
        connectionArgs: args.connectionArgs,
        optionArgs: args.optionArgs ?? [],
        inputPath: path.join(workdir, "input.csv"),
        workdir,
        eventStream: args.eventStream,
        runControls: args.runControls ?? {
          sweepExchangeFiles: false,
          logFilePath: undefined,
        },
        ...(args.identity !== undefined ? { identity: args.identity } : {}),
        ...(args.linkageStrategy !== undefined
          ? { linkageStrategy: args.linkageStrategy }
          : {}),
        ...(args.deduplicate !== undefined
          ? { deduplicate: args.deduplicate }
          : {}),
        ...(args.csvDelimiter !== undefined
          ? { csvDelimiter: args.csvDelimiter }
          : {}),
        ...(args.allowedBlankColumns !== undefined
          ? { allowedBlankColumns: args.allowedBlankColumns }
          : {}),
        extraEnv: { STUB_ARGV_FILE: argvFile, STUB_EXIT_CODE: "0" },
        handlers: {
          onEvent: () => undefined,
          onDegraded: () => undefined,
          onTerminal,
        },
      }),
    args.timeoutMs,
  );
  // argv[0] is node, argv[1] the CLI entry; the driven arguments follow.
  return (JSON.parse(fs.readFileSync(argvFile, "utf8")) as Array<string>).slice(
    2,
  );
}
