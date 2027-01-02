import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import v8 from "node:v8";

import { afterEach, describe, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";
import logLibrary from "loglevel";
import YAML from "yaml";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import {
  CONNECTION_BLOCK_DOC_URL,
  CONNECTION_BLOCK_NOTICE,
} from "@alcove/exchange-file/connectionGuidance";
import { decodeInvitation } from "@alcove/exchange-file/invitation";
import { MAX_NAME_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";
import {
  disclosedColumnNames,
  inferMetadata,
} from "@alcove/linkage-terms/metadata";
import {
  DEFAULT_PEER_TIMEOUT_MS,
  DEFAULT_SFTP_POLLING_FREQUENCY_MS,
} from "@alcove/connection-settings/waitDefaults";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import {
  ConnectionError,
  LinkageTermsUnsatisfiableError,
  OperatorConfigError,
  UsageError,
} from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { deriveHistoryVerifier } from "@alcove/session/rotationHistory";
import { getLogger } from "@alcove/untrusted-text/logger";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { Algorithm } from "@alcove/linkage-terms/algorithm";
import {
  type ConnectionConfig,
  MAX_TIMEOUT_SECONDS,
} from "@alcove/connection-settings/connection";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import { localTimeText } from "@alcove/failure-causes/localTime";

// These tests write configurations and URLs naming folders this machine does
// not have; missingFolders.test.ts drives the check itself.
vi.mock("../../../src/connection/missingFolders", () => ({
  refuseMissingFolders: vi.fn(),
  refuseMissingUrlFolders: vi.fn(),
}));

// Wrap inferMetadata as a passthrough spy: header inference discloses only
// short alias names, so the over-long-name refusal at the mint is reached by
// substituting the inferred metadata for one call.
vi.mock("@alcove/linkage-terms/metadata", async () => {
  const actual = await vi.importActual<
    typeof import("@alcove/linkage-terms/metadata")
  >("@alcove/linkage-terms/metadata");
  return {
    ...actual,
    inferMetadata: vi.fn(actual.inferMetadata),
  };
});

// Mock only runOnlineBootstrap, so the online-handler wiring can be asserted
// without opening a connection or running a real exchange; every other
// onlineBootstrap export (logOnlineBootstrapOutcome among them) is the genuine
// implementation.
vi.mock("../../../src/onlineBootstrap", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/onlineBootstrap")
  >("../../../src/onlineBootstrap");
  return { ...actual, runOnlineBootstrap: vi.fn() };
});

// Wrap readInviteConfigSource as a PASSTHROUGH spy, leaving every other config
// export (saveConfig included) genuine: each test below reads its real config
// file, and only the algorithm-gate case replaces the read for one call --
// AlgorithmSchema admits exactly the implemented pair today, so only this
// substitution reaches the gate at all, for the member added to the enum ahead
// of its run path.
vi.mock("../../../src/config", async () => {
  const actual = await vi.importActual<typeof import("../../../src/config")>(
    "../../../src/config",
  );
  return {
    ...actual,
    readInviteConfigSource: vi.fn(actual.readInviteConfigSource),
  };
});

import {
  folderNameFlag,
  handler as inviteHandler,
  type InvitationFolderNames,
  invitationExpiryNotice,
  offlineAbandonNotice,
  onlineInvitationTimes,
  onlineWaitInvalidationNotice,
  persistedPeerBudgetNotice,
  resolveInvitePositionals,
  validateInvite,
  webAppAcceptLink,
} from "../../../src/commands/invite";
import { mintedInvitation } from "../../mintedInvitation";
import { readInviteConfigSource, saveConfig } from "../../../src/config";
import { DEFAULT_WEBRTC_INACTIVITY_TIMEOUT_MS } from "../../../src/connection/webrtc/webrtcMessageConnection";
import {
  DEFAULT_CHANNEL_OPEN_TIMEOUT_MS,
  DEFAULT_RENDEZVOUS_TIMEOUT_MS,
} from "../../../src/connection/webrtc/weriftPeer";
import { connectionFromEndpoint } from "../../../src/invitationEndpoint";
import { runOnlineBootstrap } from "../../../src/onlineBootstrap";
import { captureProcessExit, runToExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";
import {
  pathAsDisplayed,
  platformAbsolutePath,
  platformFileUrl,
} from "../../platformPaths";
import { setPlatform } from "../../stubPlatform";
import {
  configuredIdentityRequired,
  configuredIdentityStillPlaceholder,
  IDENTITY_REQUIRED,
  PLACEHOLDER_IDENTITY,
} from "../../../src/partyIdentity";
import type { CommonBootstrapOptions } from "../../../src/optionDefinitions";
import { exitCodeForError, InputNotFoundError } from "../../../src/util/exit";

const silentLog = getLogger("invite-test");
silentLog.setLevel("silent");

let optionsCounter = 0;
// Minimal options pointing config/key at fresh, non-existent temp paths so the
// conflict gate passes and validateInvite reaches the step under test. The
// identity is part of that minimum: every run mints terms holding one, and a
// run without it stops at the identity gate before the step under test.
function testOptions(
  overrides: Partial<CommonBootstrapOptions> = {},
): CommonBootstrapOptions {
  const id = `${process.pid}-${optionsCounter++}`;
  return {
    configFile: path.join(tmpdir(), `alcove-invite-test-${id}.yaml`),
    keyFile: path.join(tmpdir(), `alcove-invite-test-${id}.key`),
    identity: "Agency A",
    record: false,
    eventStream: false,
    logLevel: logLibrary.levels.SILENT,
    verbosity: 0,
    ...overrides,
  };
}

// --- offline vs online dispatch ----------------------------------------------

test("no positionals dispatches offline with no input file", () => {
  const r = resolveInvitePositionals([]);
  expect(r.mode).toBe("offline");
  if (r.mode !== "offline") return;
  expect(r.input).toBeUndefined();
});

test("a positional past the last each form takes is a usage error", () => {
  const usage =
    "too many arguments for alcove invite; usage: alcove invite --identity " +
    "IDENTITY [INPUT_FILE] (offline), or alcove invite --identity IDENTITY " +
    "URL INPUT_FILE [OUTPUT_FOLDER] (online)";
  expect(() => resolveInvitePositionals(["input.csv", "results.csv"])).toThrow(
    usage,
  );
  expect(() =>
    resolveInvitePositionals(["sftp://h/drop", "input.csv", "out", "extra"]),
  ).toThrow(usage);
  expect(
    resolveInvitePositionals(["sftp://h/drop", "input.csv", "out"]).mode,
  ).toBe("online");
});

test("a lone input file dispatches offline", () => {
  const r = resolveInvitePositionals(["input.csv"]);
  expect(r.mode).toBe("offline");
  if (r.mode !== "offline") return;
  expect(r.input).toBe("input.csv");
});

test("a leading URL dispatches online with input and output", () => {
  const r = resolveInvitePositionals([
    "sftp://host/drop",
    "input.csv",
    "out.csv",
  ]);
  expect(r.mode).toBe("online");
  if (r.mode !== "online") return;
  expect(r.url.hostname).toBe("host");
  expect(r.input).toBe("input.csv");
  expect(r.output).toBe("out.csv");
});

test("an online invitation without an input file is a usage error", () => {
  expect(() => resolveInvitePositionals(["sftp://host/drop"])).toThrow(
    UsageError,
  );
  expect(() => resolveInvitePositionals(["sftp://host/drop"])).toThrow(
    "requires an input file",
  );
});

test("a `-`-leading positional is kept as the offline input file", () => {
  // The unknown-option check rejects only `--`-prefixed tokens, so a single-`-`
  // positional (an unusual input path, or `-` for stdin) reaches the resolver
  // unchanged.
  const r = resolveInvitePositionals(["-not-a-flag.csv"]);
  expect(r.mode).toBe("offline");
  if (r.mode !== "offline") return;
  expect(r.input).toBe("-not-a-flag.csv");
});

// --- validateInvite (the no-commit phase) ------------------------------------

test("validateInvite: an unusable URL is rejected with no side effect", async () => {
  // A ws:/wss: URL names where the coordination server is and nothing else;
  // an API key or user on it would otherwise be dropped silently and show up
  // only as the broker's own rejection mid-run, so it is refused where it was
  // typed. Online dispatch validates the URL before reading input or minting a
  // token, so this aborts before the caller can disclose anything: checked
  // second, the (nonexistent) input file's exit-69 read error would show instead.
  for (const raw of [
    "wss://someone@peers.example.org/psi",
    "wss://peers.example.org/psi?key=private",
  ])
    await expect(
      validateInvite({
        resolved: { mode: "online", url: new URL(raw), input: "input.csv" },
        options: testOptions(),
        acceptTimeout: 900,
        log: silentLog,
      }),
    ).rejects.toBeInstanceOf(UsageError);
});

test("validateInvite: offline rejects a missing input file as not found", async () => {
  await expect(
    validateInvite({
      resolved: { mode: "offline", input: "/nonexistent/alcove-input.csv" },
      options: testOptions(),
      acceptTimeout: 900,
      log: silentLog,
    }),
  ).rejects.toBeInstanceOf(InputNotFoundError);
});

test("validateInvite: a missing input that is a URL is not repeated", async () => {
  // A mistyped scheme is not a server URL, so it arrives as the input path.
  const resolvedCases = [
    { mode: "offline", input: "sfpt://alice:hunter2@host.example/drop" },
    {
      mode: "online",
      url: new URL("sftp://bob@host.example/drop"),
      input: "sfpt://alice:hunter2@host.example/drop",
    },
  ] as const;
  for (const resolved of resolvedCases) {
    let thrown: unknown;
    try {
      await validateInvite({
        resolved,
        options: testOptions(),
        acceptTimeout: 900,
        log: silentLog,
      });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(InputNotFoundError);
    const rendered = sanitizeErrorForDisplay(thrown);
    expect(rendered).toBe(
      "The input given is not the name of a file Alcove can read. Name a " +
        "file on this computer.",
    );
    expect(rendered).not.toContain("alice");
    expect(rendered).not.toContain("hunter2");
  }
});

test("validateInvite: offline requires an input file", async () => {
  await expect(
    validateInvite({
      resolved: { mode: "offline" },
      options: testOptions(),
      acceptTimeout: 900,
      log: silentLog,
    }),
  ).rejects.toBeInstanceOf(UsageError);
});

test("validateInvite: a missing or blank --identity is refused", async () => {
  // testOptions points the config at a path that does not exist, so this is the
  // authoring path: the terms come from the input and nothing but the flag can
  // name this party. The refusal lands ahead of that (nonexistent) input file
  // and ahead of the token whose terms would hold the label. The blank cases
  // are the scripted `--identity "$ORG"` with ORG unset -- nothing for Alcove
  // to stand in, so they refuse exactly as the absent flag does.
  for (const identity of [undefined, "", "   "])
    await expect(
      validateInvite({
        resolved: { mode: "offline", input: "/nonexistent/alcove-input.csv" },
        options: testOptions({ identity }),
        acceptTimeout: 900,
        log: silentLog,
      }),
    ).rejects.toThrow(IDENTITY_REQUIRED);
});

test("validateInvite: a non-positive accept-timeout is rejected", async () => {
  await expect(
    validateInvite({
      resolved: {
        mode: "online",
        url: new URL("sftp://host/drop"),
        input: "input.csv",
      },
      options: testOptions(),
      acceptTimeout: 0,
      log: silentLog,
    }),
  ).rejects.toBeInstanceOf(UsageError);
});

test("validateInvite: an online OUTPUT naming a regular file exits 64 and writes nothing to stdout", async () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-output-"));
  const output = path.join(dir, "results.csv");
  fs.writeFileSync(output, "");
  const stdout = vi
    .spyOn(process.stdout, "write")
    .mockImplementation(() => true);
  let thrown: unknown;
  try {
    await validateInvite({
      resolved: {
        mode: "online",
        url: new URL("sftp://host/drop"),
        input: "input.csv",
        output,
      },
      options: testOptions(),
      acceptTimeout: 900,
      log: silentLog,
    });
  } catch (err) {
    thrown = err;
  } finally {
    const written = stdout.mock.calls.length;
    stdout.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
    expect(written).toBe(0);
  }
  expect(thrown).toBeInstanceOf(UsageError);
  expect(exitCodeForError(thrown)).toBe(64);
});

// --- onlineWaitInvalidationNotice --------------------------------------------

const ONE_HOUR = 3_600;
const PAST_THE_CAP = 60 * 86_400;

test.each([
  [
    "neither option",
    undefined,
    undefined,
    ONE_HOUR,
    ONE_HOUR,
    "default-lifetime",
  ],
  [
    "--accept-timeout alone, shorter than an hour",
    900,
    undefined,
    900,
    900,
    "accept-timeout",
  ],
  [
    "--accept-timeout alone, longer than an hour",
    7_200,
    undefined,
    7_200,
    7_200,
    "accept-timeout",
  ],
  ["--expires-in alone", undefined, 7_200, 7_200, 7_200, "expires-in"],
  ["both, the wait shorter", 900, 7_200, 7_200, 900, "accept-timeout"],
  ["both, the wait longer", 7_200, 900, 900, 900, "expires-in"],
  [
    "--expires-in past the longest timer",
    undefined,
    PAST_THE_CAP,
    PAST_THE_CAP,
    MAX_TIMEOUT_SECONDS,
    "longest-wait",
  ],
])(
  "onlineInvitationTimes: %s",
  (_, acceptTimeout, expiresIn, lifetimeSeconds, waitSeconds, waitEnd) => {
    expect(onlineInvitationTimes(acceptTimeout, expiresIn)).toEqual({
      lifetimeSeconds,
      waitSeconds,
      waitEnd,
    });
  },
);

test("onlineWaitInvalidationNotice: states the expiry alone where the command waits until it", () => {
  const expires = "2026-07-08T19:32:00.000Z";
  expect(
    onlineWaitInvalidationNotice(
      onlineInvitationTimes(undefined, undefined),
      expires,
    ),
  ).toBe(
    `Your partner can accept until ${localTimeText(expires)}, while this ` +
      "command waits. If this command stops first, run 'alcove invite' again " +
      "for a new invitation.",
  );
});

test("onlineWaitInvalidationNotice: tells a shorter wait from the expiry the partner is shown", () => {
  const expires = "2026-07-08T19:32:00.000Z";
  expect(
    onlineWaitInvalidationNotice(onlineInvitationTimes(900, ONE_HOUR), expires),
  ).toBe(
    "Your partner can accept only while this command waits: up to 15 " +
      "minutes (--accept-timeout). The expiry they are shown, " +
      `${localTimeText(expires)}, does not extend that. If this command ` +
      "stops first, run 'alcove invite' again for a new invitation.",
  );
});

test("onlineWaitInvalidationNotice: an expiry past the longest timer names the wait's own limit", () => {
  const notice = onlineWaitInvalidationNotice(
    onlineInvitationTimes(undefined, PAST_THE_CAP),
    "2026-07-08T19:32:00.000Z",
  );
  expect(notice).toContain("up to about 24 days, the longest it can wait.");
  expect(notice).not.toContain("--accept-timeout");
});

// --- offlineAbandonNotice ----------------------------------------------------

test.each([
  {
    store: "a key file",
    inKeyStore: false,
    location: "/tmp/agency-a/.alcove.key",
    deletes: "delete the key file (/tmp/agency-a/.alcove.key)",
  },
  {
    store: "a Vault secret",
    inKeyStore: true,
    location: "the Vault secret secret/alcove/agency-a",
    deletes:
      "delete the current version of the Vault secret " +
      "secret/alcove/agency-a",
  },
])(
  "offlineAbandonNotice: says what withdrawing does, and does not do, with the key in $store",
  ({ inKeyStore, location, deletes }) => {
    expect(offlineAbandonNotice(location, inKeyStore)).toBe(
      `To withdraw this invitation before it expires, ${deletes} and leave ` +
        "the configuration file in place. Nobody can then use the " +
        "invitation with you. If your partner has already accepted, ask " +
        "them to delete their key too: it stays usable on their side until " +
        "the invitation expires.",
    );
  },
);

// --- pre-existing config/key on the online path ------------------------------

// 43-char base64url token satisfying the key-file format constraint.
const KEY_TOKEN = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0))
    fs.rmSync(d, { recursive: true, force: true });
});

/** A scratch directory with a small valid CSV; config/key default to fresh
 *  (non-existent) paths inside it so each test can occupy just what it needs. */
function onlineFixture(): { input: string; options: CommonBootstrapOptions } {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-online-"));
  tmpDirs.push(dir);
  const input = path.join(dir, "input.csv");
  fs.writeFileSync(
    input,
    "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,223456789\n",
  );
  return {
    input,
    options: testOptions({
      configFile: path.join(dir, "alcove.yaml"),
      keyFile: path.join(dir, ".alcove.key"),
    }),
  };
}

test("validateInvite: online aborts on a pre-existing key file and leaves it untouched", async () => {
  const { input, options } = onlineFixture();
  const existing = JSON.stringify({ sharedSecret: KEY_TOKEN });
  fs.writeFileSync(options.keyFile, existing);
  await expect(
    validateInvite({
      resolved: { mode: "online", url: new URL("sftp://host/drop"), input },
      options,
      acceptTimeout: 900,
      log: silentLog,
    }),
  ).rejects.toThrow(options.keyFile);
  expect(fs.readFileSync(options.keyFile, "utf8")).toBe(existing);
});

test("validateInvite: an input whose exchange the heap can never hold is refused online, where the exchange follows, and not offline", async () => {
  const { input, options } = onlineFixture();
  // Under what one record takes in an exchange. An offline invite weighs nothing.
  const limit = vi.spyOn(v8, "getHeapStatistics").mockReturnValue({
    ...v8.getHeapStatistics(),
    heap_size_limit: 1,
  });
  try {
    const refusal: unknown = await validateInvite({
      resolved: { mode: "online", url: new URL("sftp://host/drop"), input },
      options,
      acceptTimeout: 900,
      log: silentLog,
    }).catch((error: unknown) => error);
    expect(failureCauseOf(refusal)).toMatchObject({
      kind: "memory-shortfall",
      check: "own-input",
    });
    await expect(
      validateInvite({
        resolved: { mode: "offline", input },
        options,
        acceptTimeout: 900,
        log: silentLog,
      }),
    ).resolves.toBeDefined();
  } finally {
    limit.mockRestore();
  }
});

test("validateInvite: online still aborts on a pre-existing config file", async () => {
  const { input, options } = onlineFixture();
  fs.writeFileSync(options.configFile, "channel: filedrop\npath: /mnt/share\n");
  // A pre-existing config remains a hard conflict for invite (reusing it as the
  // terms source is a separate task); the config gate runs before the input read.
  await expect(
    validateInvite({
      resolved: { mode: "online", url: new URL("sftp://host/drop"), input },
      options,
      acceptTimeout: 900,
      log: silentLog,
    }),
  ).rejects.toThrow(options.configFile);
});

test("validateInvite: the online refusal of an existing configuration and key file names the offline invite that makes a new invitation from the configuration", async () => {
  const { input, options } = onlineFixture();
  fs.writeFileSync(options.configFile, "channel: filedrop\npath: /mnt/share\n");
  fs.writeFileSync(
    options.keyFile,
    JSON.stringify({ sharedSecret: KEY_TOKEN }),
  );
  await expect(
    validateInvite({
      resolved: { mode: "online", url: new URL("sftp://host/drop"), input },
      options,
      acceptTimeout: 900,
      log: silentLog,
    }),
  ).rejects.toThrow(
    "to write elsewhere. To make a new invitation from the existing " +
      "configuration, run 'alcove invite' without a URL, after removing its " +
      "key file",
  );
});

// --- connection_per_poll ignored on a non-sftp online URL --------------------
// A file:// URL resolves to filedrop, which holds no session, so an online invite
// with --connection-per-poll must warn it is ignored rather than silently
// drop it. connectionFromURL applies the override only on sftp, so on filedrop
// the raw flag is the sole carrier of the operator's intent; validateInvite reads
// it and warns. On sftp the mode is valid, so the ignored-warning stays silent.

test("validateInvite: online file:// URL with --connection-per-poll warns it is ignored", async () => {
  const { input, options } = onlineFixture();
  const dir = path.dirname(input);
  const log = getLogger("invite-cpp-filedrop-test");
  log.setLevel("silent");
  const infoSpy = vi.spyOn(log, "info");
  await validateInvite({
    resolved: { mode: "online", url: new URL(`file://${dir}`), input },
    options: { ...options, connectionPerPoll: true },
    acceptTimeout: 900,
    log,
  });
  expect(
    infoSpy.mock.calls.some(
      (c) =>
        typeof c[0] === "string" &&
        c[0].includes("--connection-per-poll") &&
        c[0].includes("will be ignored") &&
        c[0].includes("only supported on sftp"),
    ),
  ).toBe(true);
  infoSpy.mockRestore();
});

test("validateInvite: online sftp URL with --connection-per-poll does not warn it is ignored", async () => {
  const { input, options } = onlineFixture();
  const log = getLogger("invite-cpp-sftp-test");
  log.setLevel("silent");
  const infoSpy = vi.spyOn(log, "info");
  await validateInvite({
    resolved: { mode: "online", url: new URL("sftp://host/drop"), input },
    // A long poll interval keeps the wasteful-short-interval advisory silent too,
    // so no connection_per_poll warning of any kind should appear on its channel.
    options: {
      ...options,
      connectionPerPoll: true,
      pollingFrequencyMs: 3_600_000,
    },
    acceptTimeout: 900,
    log,
  });
  expect(
    infoSpy.mock.calls.some(
      (c) => typeof c[0] === "string" && c[0].includes("--connection-per-poll"),
    ),
  ).toBe(false);
  infoSpy.mockRestore();
});

// --- online invite emits a connection endpoint -------------------------------

test("validateInvite: online sftp emits a credential-free endpoint the acceptor seeds from", async () => {
  const { input, options } = onlineFixture();
  const ready = await validateInvite({
    resolved: {
      mode: "online",
      url: new URL("sftp://sftp.example.org:2222/exchanges/drop"),
      input,
    },
    // Credentials supplied via overrides: they reach the live connection but must
    // never reach the emitted endpoint.
    options: { ...options, serverUsername: "alice", serverPassword: "hunter2" },
    acceptTimeout: 900,
    log: silentLog,
  });
  const token = await decodeInvitation(
    (await mintedInvitation(ready)).invitation,
  );
  expect(token.connectionEndpoint).toEqual({
    channel: "sftp",
    host: "sftp.example.org",
    port: 2222,
    path: "/exchanges/drop",
  });
  // No credential material rode along (the strongest form of the invariant).
  expect(JSON.stringify(token.connectionEndpoint)).not.toContain("hunter2");
  expect(JSON.stringify(token.connectionEndpoint)).not.toContain("alice");
  // The acceptor seeds its connection block from the embedded endpoint, marking
  // the credential field for replacement (the same path web invitations exercise).
  const { connection, seeded } = connectionFromEndpoint(
    token.connectionEndpoint,
  );
  expect(seeded).toBe(true);
  if (connection.channel !== "sftp") throw new Error("expected sftp");
  expect(connection.server.host).toBe("sftp.example.org");
  expect(connection.server.path).toBe("/exchanges/drop");
  expect(connection.server.username).toMatch(/REPLACE_WITH/);
  expect(connection.server.password).toBeUndefined();
});

test("validateInvite: online webrtc emits the coordination server as a credential-free endpoint", async () => {
  const { input, options } = onlineFixture();
  const ready = await validateInvite({
    resolved: {
      mode: "online",
      // A self-hosted coordination server on its own port and mount point: the
      // locator no printed hint could convey, and the reason this endpoint is
      // emitted at all.
      url: new URL("wss://peers.example.org:8443/psi"),
      input,
    },
    // Credential-shaped overrides: they are file-sync flags this channel has no
    // use for, and must not appear on the endpoint under any name.
    options: { ...options, serverUsername: "alice", serverPassword: "hunter2" },
    acceptTimeout: 900,
    log: silentLog,
  });
  const token = await decodeInvitation(
    (await mintedInvitation(ready)).invitation,
  );
  expect(token.connectionEndpoint).toEqual({
    channel: "webrtc",
    host: "peers.example.org",
    port: 8443,
    path: "/psi",
  });
  // Nothing but the locator rode along -- no credential, and no ICE or scheme
  // field the endpoint has no place for.
  const encodedEndpoint = JSON.stringify(token.connectionEndpoint);
  for (const leak of ["hunter2", "alice", "key", "secure", "turn", "stun"])
    expect(encodedEndpoint).not.toContain(leak);
  // The acceptor seeds its connection block from the embedded endpoint and
  // stamps the complementary role, which no invitation can hold.
  const { connection, seeded } = connectionFromEndpoint(
    token.connectionEndpoint,
  );
  expect(seeded).toBe(true);
  if (connection.channel !== "webrtc") throw new Error("expected webrtc");
  expect(connection.server).toEqual({
    host: "peers.example.org",
    port: 8443,
    path: "/psi",
  });
  expect(connection.role).toBeUndefined();
});

test("validateInvite: the online webrtc connection takes the inviter end of the rendezvous", async () => {
  // The URL has no role, so the invitation's own side is stamped by the
  // command that mints it; without one `alcove exchange` refuses to dial.
  const { input, options } = onlineFixture();
  const ready = await validateInvite({
    resolved: {
      mode: "online",
      url: new URL("wss://peers.example.org/psi"),
      input,
    },
    options,
    acceptTimeout: 900,
    log: silentLog,
  });
  if (ready.mode !== "online") throw new Error("expected online mode");
  if (ready.connection.channel !== "webrtc") throw new Error("expected webrtc");
  expect(ready.connection.role).toBe("inviter");
  // --accept-timeout bounds this run's rendezvous wait, but not through the
  // connection the bootstrap persists: that budget is applied to the live
  // connection alone, so nothing here writes it into the saved config.
  expect(ready.connection.options?.peerTimeoutMs).toBeUndefined();
  // A default-scheme port is normalized away by the URL parser, and `secure`
  // stays unset so the connection's TLS default stands.
  expect(ready.connection.server.port).toBeUndefined();
  expect(ready.connection.server.secure).toBeUndefined();
});

test("validateInvite: a plaintext webrtc invite warns that the endpoint cannot hold the scheme", async () => {
  // An endpoint has no `secure` field, so an acceptor seeded from this one
  // dials TLS and meets nobody; the operator is told while they can still act.
  const { input, options } = onlineFixture();
  const log = getLogger("invite-ws-plaintext-test");
  log.setLevel("silent");
  const warnSpy = vi.spyOn(log, "warn");
  const ready = await validateInvite({
    resolved: {
      mode: "online",
      url: new URL("ws://127.0.0.1:9000/psi"),
      input,
    },
    options,
    acceptTimeout: 900,
    log,
  });
  expect(
    warnSpy.mock.calls.some(
      (c) => typeof c[0] === "string" && c[0].includes("secure: false"),
    ),
  ).toBe(true);
  // The plaintext choice is kept on this party's own connection (where the dial
  // warns about it in turn); only the invitation cannot express it.
  if (ready.mode !== "online") throw new Error("expected online mode");
  if (ready.connection.channel !== "webrtc") throw new Error("expected webrtc");
  expect(ready.connection.server.secure).toBe(false);
  const token = await decodeInvitation(
    (await mintedInvitation(ready)).invitation,
  );
  expect(token.connectionEndpoint).toEqual({
    channel: "webrtc",
    host: "127.0.0.1",
    port: 9000,
    path: "/psi",
  });
  warnSpy.mockRestore();
});

test("validateInvite: a webrtc invite declares no retain mode and reports the flag ignored", async () => {
  // retain_files is a file-sync setting the webrtc channel does not have, and
  // the invitation schema refuses the declaration beside a webrtc endpoint, so
  // the flag must neither reach the token nor be dropped silently.
  const { input, options } = onlineFixture();
  const log = getLogger("invite-ws-retain-test");
  log.setLevel("silent");
  const infoSpy = vi.spyOn(log, "info");
  const ready = await validateInvite({
    resolved: {
      mode: "online",
      url: new URL("wss://peers.example.org/psi"),
      input,
    },
    options: { ...options, retainFiles: true },
    acceptTimeout: 900,
    log,
  });
  const token = await decodeInvitation(
    (await mintedInvitation(ready)).invitation,
  );
  expect(token.inviterRetainsFiles).toBeUndefined();
  expect(
    infoSpy.mock.calls.some(
      (c) => typeof c[0] === "string" && c[0].includes("--retain-files"),
    ),
  ).toBe(true);
  infoSpy.mockRestore();
});

test("validateInvite: a bare-host webrtc URL still emits a mount point on the endpoint", async () => {
  // The partner's client resolves an endpoint that names no path to its own
  // default, which is not this one's -- the browser app mounts its broker at
  // /api/ while the CLI dials /. Emitting the resolved value is what keeps a
  // bare-host invitation meeting the partner instead of silently waiting out
  // the accept-timeout at a different socket.
  const { input, options } = onlineFixture();
  const ready = await validateInvite({
    resolved: {
      mode: "online",
      url: new URL("wss://peers.example.org"),
      input,
    },
    options,
    acceptTimeout: 900,
    log: silentLog,
  });
  const token = await decodeInvitation(
    (await mintedInvitation(ready)).invitation,
  );
  expect(token.connectionEndpoint).toEqual({
    channel: "webrtc",
    host: "peers.example.org",
    path: "/",
  });
});

test("validateInvite: a webrtc URL the dial would refuse fails before the token exists", async () => {
  // The branch's own ordering invariant: everything fallible runs before the
  // token reaches stdout. A percent-encoded delimiter survives the
  // userinfo/query/fragment refusal and lands in the path, and port 0 is a legal
  // port nothing listens on; both are refused when the broker location is
  // resolved, so both must be resolved HERE rather than inside the exchange.
  const { input, options } = onlineFixture();
  for (const raw of [
    "wss://peers.example.org/psi%3Fkey=private",
    "wss://peers.example.org/psi%40elsewhere.example.org",
    "wss://peers.example.org:0/psi",
  ])
    await expect(
      validateInvite({
        resolved: { mode: "online", url: new URL(raw), input },
        options,
        acceptTimeout: 900,
        log: silentLog,
      }),
    ).rejects.toBeInstanceOf(UsageError);
});

test("handler: a webrtc URL the dial would refuse prints no invitation", async () => {
  // The end-to-end half of the ordering invariant above: the refusal is an
  // exit-64 usage error, and stdout -- which holds the invitation and nothing
  // else -- stays empty. A check on validateInvite alone could not see a token
  // printed by the handler around it.
  const { input, options } = onlineFixture();
  const exit = captureProcessExit();
  const stdio = captureStdio();
  try {
    await expect(
      inviteHandler({
        _: [],
        $0: "alcove",
        identity: "Agency A",
        args: ["wss://peers.example.org/psi%3Fkey=private", input],
        "config-file": options.configFile,
        "key-file": options.keyFile,
        "log-level": "silent",
        record: false,
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    expect(exit).toHaveBeenCalledWith(64);
    expect(stdio.stdoutWrites.join("")).toBe("");
    expect(fs.existsSync(options.keyFile)).toBe(false);
  } finally {
    stdio.restore();
    exit.mockRestore();
  }
});

test("validateInvite: a webrtc invite reports every dropped --server-* flag", async () => {
  // The credential flags matter most here: the server block is merged on sftp
  // alone, so each is parsed and discarded, and from the terminal that looks
  // exactly like one that was used.
  const { input, options } = onlineFixture();
  const log = getLogger("invite-ws-credential-flags-test");
  log.setLevel("silent");
  const infoSpy = vi.spyOn(log, "info");
  const secrets = {
    serverPassword: "hunter2",
    serverPrivateKey: "/keys/id_ed25519",
    serverPrivateKeyPassphrase: "open-sesame",
    serverKeyboardInteractive: true,
    serverHostKeyFingerprint: `SHA256:${"A".repeat(43)}`,
  };
  const ready = await validateInvite({
    resolved: {
      mode: "online",
      url: new URL("wss://peers.example.org:8443/psi"),
      input,
    },
    options: { ...options, ...secrets },
    acceptTimeout: 900,
    log,
  });
  const notices = infoSpy.mock.calls.map((c) => String(c[0]));
  for (const flag of [
    "--server-password",
    "--server-private-key",
    "--server-private-key-passphrase",
    "--server-keyboard-interactive",
    "--server-host-key-fingerprint",
  ])
    expect(notices.some((m) => m.startsWith(`${flag} `))).toBe(true);
  // Reported by name: none of the values reaches the terminal or a --log-file.
  const rendered = notices.join("");
  for (const value of Object.values(secrets))
    if (typeof value === "string") expect(rendered).not.toContain(value);
  // Nor does any of them reach the connection this party runs, the endpoint the
  // partner seeds from, or the encoded token around it.
  if (ready.mode !== "online") throw new Error("expected online mode");
  if (ready.connection.channel !== "webrtc") throw new Error("expected webrtc");
  expect(ready.connection.server).toEqual({
    host: "peers.example.org",
    port: 8443,
    path: "/psi",
  });
  const token = await decodeInvitation(
    (await mintedInvitation(ready)).invitation,
  );
  const decodedToken = JSON.stringify(token);
  for (const value of Object.values(secrets))
    if (typeof value === "string") expect(decodedToken).not.toContain(value);
  infoSpy.mockRestore();
});

test("validateInvite: a webrtc invite reports the dropped filename toggles", async () => {
  // peer_id and timestamp_in_filename name outgoing exchange FILES; a channel
  // with no directory writes none, so applyConnectionOverrides drops both.
  const { input, options } = onlineFixture();
  const log = getLogger("invite-ws-filename-flags-test");
  log.setLevel("silent");
  const infoSpy = vi.spyOn(log, "info");
  const ready = await validateInvite({
    resolved: {
      mode: "online",
      url: new URL("wss://peers.example.org/psi"),
      input,
    },
    options: { ...options, peerId: "party-a", timestampInFilename: true },
    acceptTimeout: 900,
    log,
  });
  const lines = infoSpy.mock.calls.map((c) => String(c[0]));
  expect(lines.some((m) => m.startsWith("--peer-id "))).toBe(true);
  expect(lines.some((m) => m.startsWith("--timestamp-in-filename "))).toBe(
    true,
  );
  expect(lines.join("")).not.toContain("party-a");
  if (ready.mode !== "online") throw new Error("expected online mode");
  // Both toggles dropped and no accept-only budget merged in, so this webrtc
  // connection reaches the saved config with no options block at all.
  expect(ready.connection.options).toBeUndefined();
});

test("validateInvite: a webrtc invite reports --server-port/--server-username ignored", async () => {
  // The server block is merged on sftp alone, so both are dropped on this
  // channel: the port the partner is handed comes from the URL, and the
  // username never lands anywhere at all.
  const { input, options } = onlineFixture();
  const log = getLogger("invite-ws-server-flags-test");
  log.setLevel("silent");
  const infoSpy = vi.spyOn(log, "info");
  const ready = await validateInvite({
    resolved: {
      mode: "online",
      url: new URL("wss://peers.example.org:8443/psi"),
      input,
    },
    options: { ...options, serverPort: 9999, serverUsername: "alice" },
    acceptTimeout: 900,
    log,
  });
  const notices = infoSpy.mock.calls.map((c) => String(c[0]));
  expect(notices.some((m) => m.includes("--server-port"))).toBe(true);
  expect(notices.some((m) => m.includes("--server-username"))).toBe(true);
  // Flag names only: these lines reach the terminal and any --log-file, so no
  // override value rides along on one.
  expect(notices.some((m) => m.includes("alice"))).toBe(false);
  if (ready.mode !== "online") throw new Error("expected online mode");
  if (ready.connection.channel !== "webrtc") throw new Error("expected webrtc");
  expect(ready.connection.server.port).toBe(8443);
  expect(ready.connection.server.username).toBeUndefined();
  // Nor does either reach the endpoint the acceptor seeds its own block from.
  const token = await decodeInvitation(
    (await mintedInvitation(ready)).invitation,
  );
  expect(token.connectionEndpoint).toEqual({
    channel: "webrtc",
    host: "peers.example.org",
    port: 8443,
    path: "/psi",
  });
  infoSpy.mockRestore();
});

// --- --peer-timeout on the online path ---------------------------------------

// --accept-timeout is this run's peer budget on this path unconditionally, so a
// --peer-timeout typed alongside it does not bound this invitation's wait. It is
// not discarded: the saved configuration keeps it for the runs that follow, and
// persistedPeerBudgetNotice states that once the file is written.

test("validateInvite: online states which timeout bounds this wait", async () => {
  const { input, options } = onlineFixture();
  const log = getLogger("invite-peer-timeout-superseded-test");
  log.setLevel("silent");
  const warnSpy = vi.spyOn(log, "warn");
  const infoSpy = vi.spyOn(log, "info");
  const ready = await validateInvite({
    resolved: { mode: "online", url: new URL("sftp://host/drop"), input },
    options: { ...options, peerTimeout: 60 },
    acceptTimeout: 900,
    log,
  });
  const isSuperseded = (m: string): boolean => m.startsWith("--peer-timeout ");
  expect(
    warnSpy.mock.calls.map((c) => String(c[0])).filter(isSuperseded),
  ).toEqual([]);
  expect(
    infoSpy.mock.calls.map((c) => String(c[0])).filter(isSuperseded),
  ).toEqual([
    "--peer-timeout does not bound this online invitation: " +
      "--accept-timeout (900s) is how long this run waits for your partner " +
      "to accept.",
  ]);
  // The value is still what this invite persists: the operator's own 60s,
  // never the 900s accept window.
  if (ready.mode !== "online") throw new Error("expected online mode");
  expect(ready.connection.options?.peerTimeoutMs).toBe(60_000);
  warnSpy.mockRestore();
  infoSpy.mockRestore();
});

test.each([
  [
    "neither option",
    undefined,
    undefined,
    "this run waits for your partner to accept until the invitation expires. " +
      "Pass --accept-timeout to set that wait.",
  ],
  [
    "--accept-timeout alone",
    7_200,
    undefined,
    "--accept-timeout (7200s) is how long this run waits for your partner to " +
      "accept.",
  ],
  [
    "--expires-in alone",
    undefined,
    7_200,
    "this run waits for your partner to accept until the invitation expires, " +
      "which --expires-in (7200s) sets.",
  ],
  [
    "an --accept-timeout past --expires-in",
    7_200,
    1_200,
    "this run waits for your partner to accept until the invitation expires, " +
      "which --expires-in (1200s) sets.",
  ],
  [
    "an --expires-in past the longest timer",
    undefined,
    PAST_THE_CAP,
    "this run waits about 24 days for your partner to accept, the longest it " +
      "can wait.",
  ],
])(
  "validateInvite: online --peer-timeout with %s names what ends the wait",
  async (_, acceptTimeout, expiresInSeconds, bound) => {
    const { input, options } = onlineFixture();
    const log = getLogger("invite-peer-timeout-bound-test");
    log.setLevel("silent");
    const infoSpy = vi.spyOn(log, "info");
    await validateInvite({
      resolved: { mode: "online", url: new URL("sftp://host/drop"), input },
      options: { ...options, peerTimeout: 60 },
      acceptTimeout,
      expiresInSeconds,
      log,
    });
    expect(
      infoSpy.mock.calls
        .map((c) => String(c[0]))
        .filter((m) => m.startsWith("--peer-timeout ")),
    ).toEqual([
      `--peer-timeout does not bound this online invitation: ${bound}`,
    ]);
    infoSpy.mockRestore();
  },
);

test("validateInvite: online without --peer-timeout says nothing about it", async () => {
  const { input, options } = onlineFixture();
  const log = getLogger("invite-peer-timeout-quiet-test");
  log.setLevel("silent");
  const warnSpy = vi.spyOn(log, "warn");
  const infoSpy = vi.spyOn(log, "info");
  await validateInvite({
    resolved: { mode: "online", url: new URL("sftp://host/drop"), input },
    options,
    acceptTimeout: 900,
    log,
  });
  const lines = [...warnSpy.mock.calls, ...infoSpy.mock.calls].map((c) =>
    String(c[0]),
  );
  expect(lines.some((m) => m.includes("--peer-timeout"))).toBe(false);
  warnSpy.mockRestore();
  infoSpy.mockRestore();
});

test("validateInvite: offline --peer-timeout keeps its own ignored-offline warning", async () => {
  // Offline the flag is dropped for a different reason and has a different
  // remedy (the written placeholder's connection.options block), so the online
  // supersession must not displace or duplicate that diagnostic.
  const { input, options } = onlineFixture();
  const log = getLogger("invite-peer-timeout-offline-test");
  log.setLevel("silent");
  const infoSpy = vi.spyOn(log, "info");
  await validateInvite({
    resolved: { mode: "offline", input },
    options: { ...options, peerTimeout: 60 },
    acceptTimeout: 900,
    log,
  });
  const lines = infoSpy.mock.calls.map((c) => String(c[0]));
  expect(lines.some((m) => m.startsWith("--peer-timeout has no effect"))).toBe(
    true,
  );
  expect(lines.some((m) => m.includes("online invitation"))).toBe(false);
  infoSpy.mockRestore();
});

/** A millisecond constant as the whole-seconds figure a notice prints it as,
 *  anchored at its leading digit so one figure cannot be matched inside a
 *  longer one. */
function secondsFigure(milliseconds: number): RegExp {
  return new RegExp(`\\b${milliseconds / 1000}s`);
}

const WAIT_OF_900S = onlineInvitationTimes(900, undefined);

test("persistedPeerBudgetNotice: names the file-sync default when no budget was written", () => {
  // The absent-field case is the one an operator cannot read off the saved file,
  // so the notice names both what bounded this run and what bounds the next one.
  for (const channel of ["sftp", "filedrop"] as const) {
    const notice = persistedPeerBudgetNotice(undefined, WAIT_OF_900S, channel);
    expect(notice).toContain("no connection.options.peer_timeout_ms");
    expect(notice).toContain("--accept-timeout (900s)");
    expect(notice).toContain(`(${DEFAULT_PEER_TIMEOUT_MS / 1000}s)`);
    expect(notice).toContain("--peer-timeout");
  }
});

test("persistedPeerBudgetNotice: names the webrtc transport's own arrival default", () => {
  // The webrtc channel does not fall to the file-sync hour: an unset
  // peer_timeout_ms leaves the transport's rendezvous budget in place, a
  // different number. Naming the file-sync figure here would tell the operator
  // to expect an hour at a rendezvous that gives up after ten minutes. The
  // channel-open and silence budgets are not arrival waits, so neither is named.
  const notice = persistedPeerBudgetNotice(undefined, WAIT_OF_900S, "webrtc");
  expect(notice).toContain("no connection.options.peer_timeout_ms");
  expect(notice).toMatch(secondsFigure(DEFAULT_RENDEZVOUS_TIMEOUT_MS));
  expect(notice).not.toMatch(secondsFigure(DEFAULT_CHANNEL_OPEN_TIMEOUT_MS));
  expect(notice).not.toMatch(
    secondsFigure(DEFAULT_WEBRTC_INACTIVITY_TIMEOUT_MS),
  );
  expect(notice).not.toContain("file-sync");
});

test("persistedPeerBudgetNotice: cites the reference for a channel with no named default", () => {
  // A channel added to the union without a default named here must not inherit
  // another transport's figure: the fallback states where the answer is written
  // down rather than quoting a number that would be wrong.
  const notice = persistedPeerBudgetNotice(
    undefined,
    WAIT_OF_900S,
    "quic" as ConnectionConfig["channel"],
  );
  expect(notice).toContain("docs/EXCHANGE_REFERENCE.md");
  expect(notice).not.toMatch(secondsFigure(DEFAULT_PEER_TIMEOUT_MS));
  expect(notice).not.toMatch(secondsFigure(DEFAULT_RENDEZVOUS_TIMEOUT_MS));
});

test("persistedPeerBudgetNotice: names the recorded budget when one was written", () => {
  const notice = persistedPeerBudgetNotice(60, WAIT_OF_900S, "sftp");
  expect(notice).toContain("connection.options.peer_timeout_ms as 60000 (60s)");
  expect(notice).toContain("--accept-timeout (900s) bounded this run alone");
  // The value that was written, not the accept window, is what a later run gets.
  expect(notice).not.toContain(`${DEFAULT_PEER_TIMEOUT_MS / 1000}s`);
});

test.each([
  ["neither option", undefined, undefined, "the invitation's expiry"],
  ["--accept-timeout alone", 900, undefined, "--accept-timeout (900s)"],
  ["--expires-in alone", undefined, 7_200, "the invitation's expiry"],
  [
    "an --accept-timeout past --expires-in",
    7_200,
    1_200,
    "the invitation's expiry",
  ],
  [
    "an --expires-in past the longest timer",
    undefined,
    PAST_THE_CAP,
    "the longest this command can wait (about 24 days)",
  ],
])(
  "persistedPeerBudgetNotice: with %s, names what ended this run's wait",
  (_, acceptTimeout, expiresIn, bound) => {
    const times = onlineInvitationTimes(acceptTimeout, expiresIn);
    expect(persistedPeerBudgetNotice(undefined, times, "sftp")).toContain(
      `: ${bound} bounded this run alone, so a later`,
    );
    expect(persistedPeerBudgetNotice(60, times, "sftp")).toContain(
      `. ${bound.charAt(0).toUpperCase()}${bound.slice(1)} bounded this run ` +
        "alone.",
    );
  },
);

test("validateInvite: online states the disclosed columns in the token and its terms' payload.send", async () => {
  // An input with non-linkage columns: `id` infers as the row identifier, which
  // is not transmitted, and `notes` is not recognized and so is left out; the
  // name/dob/ssn linkage columns are not transmitted. The token and its terms
  // state exactly that empty set, so the acceptor's mirrored payload.receive
  // holds what the payload step transmits.
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-disc-"));
  tmpDirs.push(dir);
  const input = path.join(dir, "input.csv");
  fs.writeFileSync(
    input,
    "first_name,last_name,dob,ssn,notes,id\n" +
      "Alice,Smith,1990-01-02,223456789,vip,M001\n",
  );
  const ready = await validateInvite({
    resolved: { mode: "online", url: new URL("sftp://host/drop"), input },
    options: testOptions(),
    acceptTimeout: 900,
    log: silentLog,
  });
  const token = await decodeInvitation(
    (await mintedInvitation(ready)).invitation,
  );
  expect(token.linkageTerms.payload?.send?.map(({ name }) => name)).toEqual(
    disclosedColumnNames(
      inferMetadata(
        ["first_name", "last_name", "dob", "ssn", "notes", "id"],
        [],
      ),
    ),
  );
  expect(token.linkageTerms.payload?.send).toEqual([]);
  expect(
    deriveAcceptedLinkageTerms(token.linkageTerms, "Agency B").payload?.receive,
  ).toEqual([]);
  if (ready.mode !== "online") throw new Error("expected online mode");
  expect(ready.dataSpec.linkageTerms).toEqual(token.linkageTerms);
});

test("validateInvite: offline infer-from-input states the disclosed columns in the terms it saves", async () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-disc-off-"));
  tmpDirs.push(dir);
  const input = path.join(dir, "input.csv");
  fs.writeFileSync(
    input,
    "first_name,last_name,dob,ssn,notes,id\n" +
      "Alice,Smith,1990-01-02,223456789,vip,M001\n",
  );
  const ready = await validateInvite({
    resolved: { mode: "offline", input },
    options: testOptions({ configFile: path.join(dir, "alcove.yaml") }),
    acceptTimeout: 900,
    log: silentLog,
  });
  const token = await decodeInvitation(
    (await mintedInvitation(ready)).invitation,
  );
  expect(token.linkageTerms.payload?.send).toEqual([]);
  if (ready.mode !== "offline") throw new Error("expected offline mode");
  expect(ready.dataSpec.linkageTerms).toEqual(token.linkageTerms);
});

test("validateInvite: an all-linkage input states an empty send set", async () => {
  // onlineFixture's CSV is first_name,last_name,dob,ssn -- all linkage columns, so
  // nothing is disclosed. The metadata is known (inferred from the input), so
  // payload.send is stated as the EMPTY set, which the acceptor mirrors as
  // receiving nothing.
  const { input, options } = onlineFixture();
  const ready = await validateInvite({
    resolved: { mode: "online", url: new URL("sftp://host/drop"), input },
    options,
    acceptTimeout: 900,
    log: silentLog,
  });
  const token = await decodeInvitation(
    (await mintedInvitation(ready)).invitation,
  );
  expect(token.linkageTerms.payload?.send).toEqual([]);
});

// --- an over-long column name ------------------------------------------------

/** A scratch directory holding an input whose last column is the given name, plus
 *  fresh (non-existent) config/key paths inside it, so a refusal can be checked to
 *  have written neither. */
function fixtureWithTrailingColumn(name: string): {
  input: string;
  options: CommonBootstrapOptions;
} {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-name-"));
  tmpDirs.push(dir);
  const input = path.join(dir, "input.csv");
  fs.writeFileSync(
    input,
    `first_name,last_name,dob,ssn,${name}\n` +
      "Alice,Smith,1990-01-02,223456789,vip\n",
  );
  return {
    input,
    options: testOptions({
      configFile: path.join(dir, "alcove.yaml"),
      keyFile: path.join(dir, ".alcove.key"),
    }),
  };
}

/** A column name one character past the length ceiling. */
const OVERLONG_COLUMN = "n".repeat(MAX_NAME_LENGTH + 1);

test("validateInvite: an over-long unrecognized column is not sent, so it does not stop the mint", async () => {
  // Inference sends only the columns it recognizes, so an unrecognized header
  // is never disclosed and its length costs the invitation nothing.
  const { input, options } = fixtureWithTrailingColumn(OVERLONG_COLUMN);
  const ready = await validateInvite({
    resolved: { mode: "offline", input },
    options,
    acceptTimeout: 900,
    log: silentLog,
  });
  const token = await decodeInvitation(
    (await mintedInvitation(ready)).invitation,
  );
  expect(token.linkageTerms.payload?.send).toEqual([]);
});

/** Make every inference in the next mint also disclose a column of `name`. */
function inferDisclosingColumn(name: string): void {
  const actual = vi.mocked(inferMetadata).getMockImplementation();
  if (actual === undefined) throw new Error("inferMetadata is not wrapped");
  vi.mocked(inferMetadata).mockImplementation((columns, positions) => [
    ...actual(columns, positions),
    { name, type: "other", role: "payload", isPayload: true },
  ]);
}

describe.each([
  { mode: "online" as const, url: new URL("sftp://host/drop") },
  { mode: "offline" as const },
])("validateInvite: $mode refuses an over-long disclosed column", (target) => {
  afterEach(() => {
    vi.mocked(inferMetadata).mockRestore();
  });

  test("by position, before the key file is written", async () => {
    const { input, options } = fixtureWithTrailingColumn(OVERLONG_COLUMN);
    inferDisclosingColumn(OVERLONG_COLUMN);
    const refusal = validateInvite({
      resolved: { ...target, input },
      options,
      acceptTimeout: 900,
      log: silentLog,
    });
    await expect(refusal).rejects.toThrow(UsageError);
    await expect(refusal).rejects.toThrow(
      /metadata column 5 .* is sent to the partner, but its name is longer/,
    );
    expect(fs.existsSync(options.keyFile)).toBe(false);
  });
});

// --- linkage strategy selection ----------------------------------------------

test("validateInvite: --linkage-strategy single-pass authors single-pass terms and notes the disclosure", async () => {
  const { input, options } = onlineFixture();
  const log = getLogger("invite-strategy-test");
  log.setLevel("silent");
  const infoSpy = vi.spyOn(log, "info");
  try {
    const ready = await validateInvite({
      resolved: { mode: "online", url: new URL("sftp://host/drop"), input },
      options,
      acceptTimeout: 900,
      linkageStrategy: "single-pass",
      log,
    });
    // The selection flows into the authored terms the invitation holds, so the
    // mandatory-consistency check sees single-pass on both sides.
    const token = await decodeInvitation(
      (await mintedInvitation(ready)).invitation,
    );
    expect(token.linkageTerms.linkageStrategy).toBe("single-pass");
    // The disclosure tradeoff is shown at the point of selection.
    const info = infoSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(info).toContain("consented disclosure tradeoff");
    expect(info).toContain("docs/EXCHANGE_REFERENCE.md");
  } finally {
    infoSpy.mockRestore();
  }
});

test("validateInvite: omitting --linkage-strategy authors cascade with no disclosure note", async () => {
  // The default is unchanged from before the flag existed: cascade, and no note.
  const { input, options } = onlineFixture();
  const log = getLogger("invite-strategy-default-test");
  log.setLevel("silent");
  const infoSpy = vi.spyOn(log, "info");
  try {
    const ready = await validateInvite({
      resolved: { mode: "online", url: new URL("sftp://host/drop"), input },
      options,
      acceptTimeout: 900,
      log,
    });
    const token = await decodeInvitation(
      (await mintedInvitation(ready)).invitation,
    );
    expect(token.linkageTerms.linkageStrategy).toBe("cascade");
    const info = infoSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(info).not.toContain("consented disclosure tradeoff");
  } finally {
    infoSpy.mockRestore();
  }
});

test("validateInvite: offline infer-from-input also applies the selected single-pass strategy and notes the disclosure", async () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-sp-offline-"));
  tmpDirs.push(dir);
  const input = writeCsv(dir, "first_name,last_name,dob,ssn");
  const log = getLogger("invite-strategy-offline-test");
  log.setLevel("silent");
  const infoSpy = vi.spyOn(log, "info");
  try {
    const ready = await validateInvite({
      resolved: { mode: "offline", input },
      options: testOptions({
        configFile: path.join(dir, "alcove.yaml"),
        keyFile: path.join(dir, ".alcove.key"),
      }),
      acceptTimeout: 900,
      linkageStrategy: "single-pass",
      log,
    });
    expect(ready.mode).toBe("offline");
    const token = await decodeInvitation(
      (await mintedInvitation(ready)).invitation,
    );
    expect(token.linkageTerms.linkageStrategy).toBe("single-pass");
    // The offline-infer path emits the same disclosure note as the online path;
    // assert it fired so deleting the note from this branch is caught here, not
    // only by the online test.
    const info = infoSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(info).toContain("consented disclosure tradeoff");
  } finally {
    infoSpy.mockRestore();
  }
});

test("validateInvite: --linkage-strategy is warned-ignored when terms come from a config", async () => {
  // Config-as-source: the config is authoritative, so the flag must not silently
  // override its linkage_strategy. The flag is named as ignored and the minted
  // terms keep the config's strategy.
  const terms = defaultTerms();
  const { dir, configPath, keyPath } = withConfig(terms);
  const log = getLogger("invite-strategy-config-test");
  log.setLevel("silent");
  const warnSpy = vi.spyOn(log, "warn");
  try {
    const ready = await validateInvite({
      resolved: { mode: "offline" },
      options: testOptions({ configFile: configPath, keyFile: keyPath }),
      acceptTimeout: 900,
      linkageStrategy: "single-pass",
      log,
    });
    expect(ready.mode).toBe("offlineFromConfig");
    const token = await decodeInvitation(
      (await mintedInvitation(ready)).invitation,
    );
    // cascade: the config's strategy, not the ignored flag's single-pass.
    expect(token.linkageTerms.linkageStrategy).toBe("cascade");
    const warn = warnSpy.mock.calls.map((c) => String(c[0])).join("\n");
    // The warning names what was requested and what the config uses instead, so
    // an operator who wanted single-pass sees they did not get it.
    expect(warn).toContain("--linkage-strategy single-pass has no effect");
    expect(warn).toContain("linkage_strategy (cascade) is used instead");
  } finally {
    warnSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInvite: a config's single-pass strategy is preserved when no flag is passed, with no warning", async () => {
  // The reverse of the warn case: a config that selects single-pass is honored
  // verbatim when the operator passes no flag, and the ignore-warning stays quiet.
  const terms: LinkageTerms = {
    ...defaultTerms(),
    linkageStrategy: "single-pass",
  };
  const { dir, configPath, keyPath } = withConfig(terms);
  const log = getLogger("invite-strategy-config-keep-test");
  log.setLevel("silent");
  const warnSpy = vi.spyOn(log, "warn");
  try {
    const ready = await validateInvite({
      resolved: { mode: "offline" },
      options: testOptions({ configFile: configPath, keyFile: keyPath }),
      acceptTimeout: 900,
      log,
    });
    expect(ready.mode).toBe("offlineFromConfig");
    const token = await decodeInvitation(
      (await mintedInvitation(ready)).invitation,
    );
    expect(token.linkageTerms.linkageStrategy).toBe("single-pass");
    // Keyed to this flag: the same path reports every other flag the config is
    // authoritative for, and one of those firing is not this one staying quiet.
    const warn = warnSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(warn).not.toContain("--linkage-strategy");
  } finally {
    warnSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- the invitation's retain-mode declaration --------------------------------

test("validateInvite: an online retain-mode invite declares it on the token", async () => {
  // The consent gap this closes: without the declaration a partner accepts, and
  // consents, with nothing telling them the exchange leaves a permanent
  // transcript. Read from the post-override connection, so --retain-files is
  // reflected the way --server-port already is on the endpoint beside it.
  const { input, options } = onlineFixture();
  const ready = await validateInvite({
    resolved: {
      mode: "online",
      url: new URL("sftp://sftp.example.org/exchanges/drop"),
      input,
    },
    options: { ...options, retainFiles: true },
    acceptTimeout: 900,
    log: silentLog,
  });
  const token = await decodeInvitation(
    (await mintedInvitation(ready)).invitation,
  );
  expect(token.inviterRetainsFiles).toBe(true);
});

test("validateInvite: an online delete-mode invite declares nothing", async () => {
  // The negative is not the mirror declaration: a run killed outright, or one
  // that fails after the handshake, leaves files behind in either mode, so the
  // ordinary invite states nothing rather than a cleanup it cannot promise.
  const { input, options } = onlineFixture();
  const ready = await validateInvite({
    resolved: {
      mode: "online",
      url: new URL("sftp://sftp.example.org/exchanges/drop"),
      input,
    },
    options,
    acceptTimeout: 900,
    log: silentLog,
  });
  const token = await decodeInvitation(
    (await mintedInvitation(ready)).invitation,
  );
  expect(token.inviterRetainsFiles).toBeUndefined();
});

test("validateInvite: a retain-mode config declares it on the token", async () => {
  // The path a real retain exchange takes: retain mode needs a hand-authored
  // config (it implies the lockless rendezvous and timestamped filenames), so an
  // invite minted from one is where the disclosure has to land.
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-retain-"));
  tmpDirs.push(dir);
  const configPath = path.join(dir, "alcove.yaml");
  saveConfig(configPath, {
    connection: {
      channel: "filedrop",
      path: "/mnt/share",
      options: {
        retainFiles: true,
        locklessRendezvous: true,
        timestampInFilename: true,
      },
    },
    linkageTerms: defaultTerms(),
  });
  const ready = await validateInvite({
    resolved: { mode: "offline" },
    options: testOptions({
      configFile: configPath,
      keyFile: path.join(dir, ".alcove.key"),
    }),
    acceptTimeout: 900,
    log: silentLog,
  });
  expect(ready.mode).toBe("offlineFromConfig");
  const token = await decodeInvitation(
    (await mintedInvitation(ready)).invitation,
  );
  expect(token.inviterRetainsFiles).toBe(true);
});

test.each([
  ["a complete block", { channel: "filedrop", path: "/mnt/share" }, true],
  [
    "a block holding a placeholder",
    {
      channel: "sftp",
      server: { host: "REPLACE_WITH_HOST", username: "alcove" },
    },
    false,
  ],
  ["no block", undefined, false],
])(
  "validateInvite: %s in the configuration is reported as filled in or not",
  async (_label, connection, filledIn) => {
    const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-filled-"));
    tmpDirs.push(dir);
    const configPath = path.join(dir, "alcove.yaml");
    fs.writeFileSync(
      configPath,
      YAML.stringify({
        ...(connection !== undefined && { connection }),
        linkage_terms: defaultTerms(),
      }),
    );
    const ready = await validateInvite({
      resolved: { mode: "offline" },
      options: testOptions({
        configFile: configPath,
        keyFile: path.join(dir, ".alcove.key"),
      }),
      acceptTimeout: 900,
      log: silentLog,
    });
    expect(ready).toMatchObject({
      mode: "offlineFromConfig",
      connectionFilledIn: filledIn,
    });
  },
);

// --- the endpoint of a complete sftp or filedrop configuration ---------------

const RETAIN_TRIO = {
  retain_files: true,
  lockless_rendezvous: true,
  timestamp_in_filename: true,
};

/**
 * An offline invite from a configuration holding `connection` (written raw,
 * snake_case, so a block the schema refuses still reaches the file), with the
 * folder names given; the decoded token and the log lines it wrote.
 */
async function inviteFromConnection(
  connection: Record<string, unknown>,
  folderNames?: InvitationFolderNames,
): Promise<{
  token: Awaited<ReturnType<typeof decodeInvitation>>;
  warnings: string[];
  infos: string[];
}> {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-endpoint-"));
  tmpDirs.push(dir);
  const configPath = path.join(dir, "alcove.yaml");
  fs.writeFileSync(
    configPath,
    YAML.stringify({ connection, linkage_terms: defaultTerms() }),
  );
  const log = getLogger(`invite-endpoint-test-${optionsCounter++}`);
  log.setLevel("silent");
  const warnSpy = vi.spyOn(log, "warn");
  const infoSpy = vi.spyOn(log, "info");
  const ready = await validateInvite({
    resolved: { mode: "offline" },
    options: testOptions({
      configFile: configPath,
      keyFile: path.join(dir, ".alcove.key"),
    }),
    acceptTimeout: 900,
    folderNames,
    log,
  });
  expect(ready.mode).toBe("offlineFromConfig");
  return {
    token: await decodeInvitation((await mintedInvitation(ready)).invitation),
    warnings: warnSpy.mock.calls.map((call) => String(call[0])),
    infos: infoSpy.mock.calls.map((call) => String(call[0])),
  };
}

test("validateInvite: a complete sftp config names its server and shared directory, never a credential", async () => {
  const { token } = await inviteFromConnection({
    channel: "sftp",
    server: {
      host: "sftp.example.org",
      port: 2222,
      path: "/exchanges/agency-b",
      username: "agency-a",
      password: "@/run/secrets/sftp-password",
      host_key_fingerprint: `SHA256:${"A".repeat(43)}`,
    },
  });
  expect(token.connectionEndpoint).toEqual({
    channel: "sftp",
    host: "sftp.example.org",
    port: 2222,
    path: "/exchanges/agency-b",
  });
  expect(token.inviterRetainsFiles).toBeUndefined();
});

test("validateInvite: a complete sftp config with a split pair names it verbatim and declares retain mode", async () => {
  const { token } = await inviteFromConnection({
    channel: "sftp",
    server: {
      host: "sftp.example.org",
      inbound_path: "/exchanges/to-a",
      outbound_path: "/exchanges/to-b",
      username: "agency-a",
    },
    options: RETAIN_TRIO,
  });
  expect(token.connectionEndpoint).toEqual({
    channel: "sftp",
    host: "sftp.example.org",
    inboundPath: "/exchanges/to-a",
    outboundPath: "/exchanges/to-b",
  });
  expect(token.inviterRetainsFiles).toBe(true);
});

test("validateInvite: a complete filedrop config names the shared folder by the last part of its path", async () => {
  const { token, infos } = await inviteFromConnection({
    channel: "filedrop",
    path: "/mnt/shares/agency-exchange",
  });
  expect(token.connectionEndpoint).toEqual({
    channel: "filedrop",
    path: "agency-exchange",
  });
  expect(token.inviterRetainsFiles).toBeUndefined();
  expect(
    infos.some((line) =>
      line.includes('names the shared folder "agency-exchange"'),
    ),
  ).toBe(true);
});

test("validateInvite: --folder-name gives the shared folder the inviter's name in place of its path", async () => {
  const { token, warnings } = await inviteFromConnection(
    { channel: "filedrop", path: "/rendezvous" },
    { folderName: "Agency exchange" },
  );
  expect(token.connectionEndpoint).toEqual({
    channel: "filedrop",
    path: "Agency exchange",
  });
  expect(warnings.filter((line) => line.includes("folder-name"))).toEqual([]);
});

test("validateInvite: a complete filedrop split config names both folders and declares retain mode", async () => {
  // The mint-only schema requires the declaration beside a split endpoint, so
  // this mint passing is the check that the two agree.
  const named = await inviteFromConnection({
    channel: "filedrop",
    inbound_path: "/mnt/share/in",
    outbound_path: "/mnt/share/out",
    options: RETAIN_TRIO,
  });
  expect(named.token.connectionEndpoint).toEqual({
    channel: "filedrop",
    inboundPath: "in",
    outboundPath: "out",
  });
  expect(named.token.inviterRetainsFiles).toBe(true);

  const chosen = await inviteFromConnection(
    {
      channel: "filedrop",
      inbound_path: "/mnt/share/in",
      outbound_path: "/mnt/share/out",
      options: RETAIN_TRIO,
    },
    { folderName: "to-agency-a", outboundFolderName: "to-agency-b" },
  );
  expect(chosen.token.connectionEndpoint).toEqual({
    channel: "filedrop",
    inboundPath: "to-agency-a",
    outboundPath: "to-agency-b",
  });
});

test("validateInvite: a split filedrop config whose two folders end alike is refused naming both flags", async () => {
  const connection = {
    channel: "filedrop",
    inbound_path: "/mnt/in/alcove",
    outbound_path: "/mnt/out/alcove",
    options: RETAIN_TRIO,
  };
  const refusal = inviteFromConnection(connection);
  await expect(refusal).rejects.toBeInstanceOf(UsageError);
  await expect(refusal).rejects.toThrow(
    /--folder-name=NAME and --outbound-folder-name=NAME/,
  );
  const { token } = await inviteFromConnection(connection, {
    outboundFolderName: "alcove-out",
  });
  expect(token.connectionEndpoint).toEqual({
    channel: "filedrop",
    inboundPath: "alcove",
    outboundPath: "alcove-out",
  });
});

test("validateInvite: a filedrop config at the filesystem root needs --folder-name", async () => {
  const connection = { channel: "filedrop", path: "/" };
  await expect(inviteFromConnection(connection)).rejects.toThrow(
    /connection\.path has no folder name.*--folder-name=NAME/,
  );
  const { token } = await inviteFromConnection(connection, {
    folderName: "drop",
  });
  expect(token.connectionEndpoint).toEqual({
    channel: "filedrop",
    path: "drop",
  });
});

test("validateInvite: a filedrop config at a Windows drive root is refused as the filesystem root is", async () => {
  const rootRefusal = await inviteFromConnection({
    channel: "filedrop",
    path: "/",
  }).catch((error: unknown) => error);
  expect(rootRefusal).toBeInstanceOf(UsageError);
  for (const driveRoot of ["C:\\", "C:/"]) {
    const refusal = await inviteFromConnection({
      channel: "filedrop",
      path: driveRoot,
    }).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(UsageError);
    expect((refusal as UsageError).message).toBe(
      (rootRefusal as UsageError).message,
    );
  }
});

test("validateInvite: a complete split config without retain mode is refused before the mint", async () => {
  for (const connection of [
    {
      channel: "filedrop",
      inbound_path: "/mnt/share/in",
      outbound_path: "/mnt/share/out",
    },
    {
      channel: "sftp",
      server: {
        host: "sftp.example.org",
        inbound_path: "/exchanges/in",
        outbound_path: "/exchanges/out",
        username: "agency-a",
      },
    },
  ])
    await expect(inviteFromConnection(connection)).rejects.toThrow(
      /retain_files/,
    );
});

test("validateInvite: a placeholder username or credential beside complete endpoint fields names the endpoint", async () => {
  const placeholderUsername = await inviteFromConnection({
    channel: "sftp",
    server: {
      host: "sftp.example.org",
      port: 2222,
      path: "/exchanges/agency-b",
      username: "REPLACE_WITH_SSH_USERNAME",
    },
  });
  expect(placeholderUsername.token.connectionEndpoint).toEqual({
    channel: "sftp",
    host: "sftp.example.org",
    port: 2222,
    path: "/exchanges/agency-b",
  });

  for (const credential of [
    { password: "REPLACE_WITH_SSH_PASSWORD" },
    { private_key: "@/REPLACE_WITH_KEY_FILE" },
    {
      private_key: "@/run/secrets/key",
      private_key_passphrase: "REPLACE_WITH_PASSPHRASE",
    },
  ]) {
    const { token } = await inviteFromConnection({
      channel: "sftp",
      server: {
        host: "sftp.example.org",
        inbound_path: "/exchanges/to-a",
        outbound_path: "/exchanges/to-b",
        username: "REPLACE_WITH_SSH_USERNAME",
        ...credential,
      },
      options: RETAIN_TRIO,
    });
    expect(token.connectionEndpoint).toEqual({
      channel: "sftp",
      host: "sftp.example.org",
      inboundPath: "/exchanges/to-a",
      outboundPath: "/exchanges/to-b",
    });
  }
});

test("validateInvite: a placeholder the schema rejects outside the endpoint fields mints with no endpoint", async () => {
  const placeholderFingerprint = {
    channel: "sftp",
    server: {
      host: "sftp.example.org",
      path: "/exchanges/agency-b",
      username: "agency-a",
      host_key_fingerprint: "REPLACE_WITH_FP",
    },
  };
  const { token } = await inviteFromConnection(placeholderFingerprint);
  expect(token.connectionEndpoint).toBeUndefined();

  // The same invalid value with no placeholder in it is still refused.
  await expect(
    inviteFromConnection({
      ...placeholderFingerprint,
      server: {
        ...placeholderFingerprint.server,
        host_key_fingerprint: "not-a-fingerprint",
      },
    }),
  ).rejects.toThrow(UsageError);
});

test("validateInvite: a placeholder sftp or filedrop block names no endpoint", async () => {
  for (const connection of [
    {
      channel: "sftp",
      server: {
        host: "REPLACE_WITH_SFTP_HOST",
        username: "REPLACE_WITH_SSH_USERNAME",
        path: "REPLACE_WITH_SHARED_DIRECTORY",
      },
    },
    // A complete username does not make up for a placeholder host or path.
    {
      channel: "sftp",
      server: { host: "REPLACE_WITH_SFTP_HOST", username: "agency-a" },
    },
    {
      channel: "sftp",
      server: {
        host: "sftp.example.org",
        path: "REPLACE_WITH_SHARED_DIRECTORY",
        username: "agency-a",
      },
    },
    {
      channel: "sftp",
      server: {
        host: "sftp.example.org",
        inbound_path: "/exchanges/to-a",
        outbound_path: "/REPLACE_WITH_SHARED_DIRECTORY",
        username: "agency-a",
      },
      options: RETAIN_TRIO,
    },
    { channel: "filedrop", path: "/REPLACE_WITH_SHARED_DIRECTORY" },
    // A placeholder block is not validated, so a split without retain mode
    // still mints, as before any endpoint was named.
    {
      channel: "filedrop",
      inbound_path: "/REPLACE_WITH_SHARED_DIRECTORY/in",
      outbound_path: "/mnt/out",
    },
  ]) {
    const { token, infos } = await inviteFromConnection(connection, {
      folderName: "drop",
    });
    expect(token.connectionEndpoint).toBeUndefined();
    expect(
      infos.some((line) => line.startsWith("--folder-name applies only")),
    ).toBe(true);
  }
});

test("validateInvite: --outbound-folder-name on a single-path filedrop config is reported ignored", async () => {
  const { token, infos } = await inviteFromConnection(
    { channel: "filedrop", path: "/mnt/share" },
    { outboundFolderName: "out" },
  );
  expect(token.connectionEndpoint).toEqual({
    channel: "filedrop",
    path: "share",
  });
  expect(
    infos.some((line) =>
      line.startsWith("--outbound-folder-name applies only to a filedrop"),
    ),
  ).toBe(true);
});

test("validateInvite: a folder name on a webrtc config or an invite from the input is reported ignored", async () => {
  const webrtc = await inviteFromConnection(
    { channel: "webrtc", server: { host: "peers.example.org", path: "/" } },
    { folderName: "drop", outboundFolderName: "out" },
  );
  expect(webrtc.token.connectionEndpoint?.channel).toBe("webrtc");
  expect(
    webrtc.infos.filter((line) => line.includes("folder-name")),
  ).toHaveLength(2);

  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-input-"));
  tmpDirs.push(dir);
  const input = path.join(dir, "input.csv");
  fs.writeFileSync(
    input,
    "first_name,last_name,dob\nAda,Lovelace,1815-12-10\n",
  );
  const log = getLogger("invite-folder-name-input-test");
  log.setLevel("silent");
  const infoSpy = vi.spyOn(log, "info");
  await validateInvite({
    resolved: { mode: "offline", input },
    options: testOptions({
      configFile: path.join(dir, "alcove.yaml"),
      keyFile: path.join(dir, ".alcove.key"),
    }),
    acceptTimeout: 900,
    folderNames: { folderName: "drop" },
    log,
  });
  expect(
    infoSpy.mock.calls.some((call) =>
      String(call[0]).startsWith("--folder-name applies only"),
    ),
  ).toBe(true);
});

describe("folderNameFlag", () => {
  const argvWith = (value: unknown): Arguments =>
    ({ _: [], $0: "alcove", "folder-name": value }) as unknown as Arguments;

  test("absent is undefined, and a folder name is taken trimmed", () => {
    expect(folderNameFlag(argvWith(undefined), "folder-name")).toBeUndefined();
    expect(folderNameFlag(argvWith("  Agency drop "), "folder-name")).toBe(
      "Agency drop",
    );
  });

  test.each([
    ["a path", "/mnt/share"],
    ["a relative path", "share/in"],
    ["a Windows path", "C:\\share"],
    ["the parent folder", ".."],
    ["an empty value", "  "],
    ["a control character", "drop\u0007"],
    ["an over-long name", "a".repeat(256)],
  ])("%s is refused naming the flag", (_label, value) => {
    expect(() => folderNameFlag(argvWith(value), "folder-name")).toThrow(
      /^--folder-name takes a single folder name/,
    );
  });

  test("a repeated flag is refused", () => {
    expect(() =>
      folderNameFlag(argvWith(["one", "two"]), "folder-name"),
    ).toThrow(UsageError);
  });
});

test("handler: --folder-name reaches the invitation an offline invite prints", async () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-folder-"));
  tmpDirs.push(dir);
  const configPath = path.join(dir, "alcove.yaml");
  const keyPath = path.join(dir, ".alcove.key");
  fs.writeFileSync(
    configPath,
    YAML.stringify({
      connection: { channel: "filedrop", path: "/rendezvous" },
      linkage_terms: defaultTerms(),
    }),
  );
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  const exit = captureProcessExit();
  const stdio = captureStdio();
  try {
    await inviteHandler({
      _: [],
      $0: "alcove",
      args: [],
      "folder-name": "Agency exchange",
      "config-file": configPath,
      "key-file": keyPath,
      "log-level": "silent",
      record: false,
    } as unknown as Arguments);
    expect(exit).not.toHaveBeenCalled();
    const token = await decodeInvitation(String(logSpy.mock.calls[0]?.[0]));
    expect(token.connectionEndpoint).toEqual({
      channel: "filedrop",
      path: "Agency exchange",
    });
    expect(
      JSON.parse(fs.readFileSync(keyPath, "utf8")).invitationVerifier,
    ).toBe(await deriveHistoryVerifier(token.sharedSecret));
  } finally {
    stdio.restore();
    logSpy.mockRestore();
    exit.mockRestore();
  }
});

test("validateInvite: a webrtc config declares nothing, whatever its options say", async () => {
  // Config-as-source mint reads the connection block without validating it, so
  // this pairing mints without ever reaching the endpoint-paired refusal (which
  // only fires for a webrtc endpoint already on the token) or any other check --
  // ConnectionConfigSchema does not forbid retain_files under webrtc; only the
  // WebRTCConnectionConfig.options type does, at Alcove's own authoring sites.
  // The file is hand-written raw (not through saveConfig) to reach this case.
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-webrtc-"));
  tmpDirs.push(dir);
  const configPath = path.join(dir, "alcove.yaml");
  fs.writeFileSync(
    configPath,
    YAML.stringify({
      connection: {
        channel: "webrtc",
        server: { host: "peer.example" },
        options: { retain_files: true },
      },
      linkage_terms: defaultTerms(),
    }),
  );
  const ready = await validateInvite({
    resolved: { mode: "offline" },
    options: testOptions({
      configFile: configPath,
      keyFile: path.join(dir, ".alcove.key"),
    }),
    acceptTimeout: 900,
    log: silentLog,
  });
  expect(ready.mode).toBe("offlineFromConfig");
  const token = await decodeInvitation(
    (await mintedInvitation(ready)).invitation,
  );
  expect(token.inviterRetainsFiles).toBeUndefined();
});

test("validateInvite: a config without retain mode declares nothing", async () => {
  const { dir, configPath, keyPath } = withConfig(defaultTerms());
  try {
    const ready = await validateInvite({
      resolved: { mode: "offline" },
      options: testOptions({ configFile: configPath, keyFile: keyPath }),
      acceptTimeout: 900,
      log: silentLog,
    });
    const token = await decodeInvitation(
      (await mintedInvitation(ready)).invitation,
    );
    expect(token.inviterRetainsFiles).toBeUndefined();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInvite: the offline-infer path declares nothing, even under --retain-files", async () => {
  // This path writes a placeholder connection block the operator still has to
  // fill in, and the connection-options overrides are warned-ignored on it, so
  // there is no settled mode to declare. Declaring the flag's value here would
  // state a mode the eventual exchange need not run in.
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-infer-"));
  tmpDirs.push(dir);
  const input = writeCsv(dir, "first_name,last_name,dob,ssn");
  const ready = await validateInvite({
    resolved: { mode: "offline", input },
    options: testOptions({
      configFile: path.join(dir, "alcove.yaml"),
      keyFile: path.join(dir, ".alcove.key"),
      retainFiles: true,
    }),
    acceptTimeout: 900,
    log: silentLog,
  });
  expect(ready.mode).toBe("offline");
  const token = await decodeInvitation(
    (await mintedInvitation(ready)).invitation,
  );
  expect(token.inviterRetainsFiles).toBeUndefined();
});

/** An online invite over `url`, with the warnings and notices it logged. */
async function onlineInvite(
  url: URL,
  extra: {
    options?: Partial<CommonBootstrapOptions>;
    folderNames?: { folderName?: string; outboundFolderName?: string };
  } = {},
) {
  const { input, options } = onlineFixture();
  const log = getLogger(`invite-online-folder-test-${optionsCounter++}`);
  log.setLevel("silent");
  const warnSpy = vi.spyOn(log, "warn");
  const infoSpy = vi.spyOn(log, "info");
  const ready = await validateInvite({
    resolved: { mode: "online", url, input },
    options: { ...options, ...extra.options },
    acceptTimeout: 900,
    ...(extra.folderNames !== undefined
      ? { folderNames: extra.folderNames }
      : {}),
    log,
  });
  return {
    ready,
    token: await decodeInvitation((await mintedInvitation(ready)).invitation),
    warnings: warnSpy.mock.calls.map((call) => String(call[0])),
    infos: infoSpy.mock.calls.map((call) => String(call[0])),
  };
}

test("validateInvite: online over a network share URL on Windows discloses the folder's name alone", async () => {
  const restore = setPlatform("win32");
  try {
    const { ready, token } = await onlineInvite(
      new URL("file://fileserver.invalid/agencyshare/drop"),
    );
    expect(token.connectionEndpoint).toEqual({
      channel: "filedrop",
      path: "drop",
    });
    const disclosed = JSON.stringify(token);
    expect(disclosed).not.toContain("fileserver");
    expect(disclosed).not.toContain("agencyshare");
    if (ready.mode !== "online" || ready.connection.channel !== "filedrop")
      throw new Error("expected an online filedrop invite");
    expect(ready.connection.path).toBe(
      "\\\\fileserver.invalid\\agencyshare\\drop",
    );
  } finally {
    restore();
  }
});

test("validateInvite: online filedrop names the shared folder by the last part of its path", async () => {
  const { ready, token, infos } = await onlineInvite(
    platformFileUrl("/mnt/share/drop"),
  );
  expect(token.connectionEndpoint).toEqual({
    channel: "filedrop",
    path: "drop",
  });
  expect(infos.some((line) => line.includes('shared folder "drop"'))).toBe(
    true,
  );
  // The inviter's own run still uses its full path.
  if (ready.mode !== "online" || ready.connection.channel !== "filedrop")
    throw new Error("expected an online filedrop invite");
  expect(ready.connection.path).toBe(platformAbsolutePath("/mnt/share/drop"));

  const named = await onlineInvite(platformFileUrl("/mnt/share/drop"), {
    folderNames: { folderName: "Agency exchange" },
  });
  expect(named.token.connectionEndpoint).toEqual({
    channel: "filedrop",
    path: "Agency exchange",
  });
  expect(named.warnings.filter((line) => line.includes("folder-name"))).toEqual(
    [],
  );
});

test("validateInvite: an online filedrop split pair names both folders, never their paths", async () => {
  const split = {
    outboundPath: platformAbsolutePath("/mnt/share/to-agency-b"),
    retainFiles: true,
  };
  const { token } = await onlineInvite(
    platformFileUrl("/mnt/share/to-agency-a"),
    { options: split },
  );
  expect(token.connectionEndpoint).toEqual({
    channel: "filedrop",
    inboundPath: "to-agency-a",
    outboundPath: "to-agency-b",
  });
  expect(token.inviterRetainsFiles).toBe(true);

  const named = await onlineInvite(platformFileUrl("/mnt/in/alcove"), {
    options: {
      ...split,
      outboundPath: platformAbsolutePath("/mnt/out/alcove"),
    },
    folderNames: { folderName: "from-a", outboundFolderName: "to-a" },
  });
  expect(named.token.connectionEndpoint).toEqual({
    channel: "filedrop",
    inboundPath: "from-a",
    outboundPath: "to-a",
  });
});

test("validateInvite: online filedrop refusals name the URL and --outbound-path", async () => {
  await expect(onlineInvite(platformFileUrl("/"))).rejects.toThrow(
    /^the URL's path has no folder name.*--folder-name=NAME/,
  );
  await expect(
    onlineInvite(platformFileUrl("/mnt/in/alcove"), {
      options: {
        outboundPath: platformAbsolutePath("/mnt/out/alcove"),
        retainFiles: true,
      },
    }),
  ).rejects.toThrow(/--folder-name=NAME and --outbound-folder-name=NAME/);
});

test("validateInvite: a folder name on an online sftp or single-folder invite is reported ignored", async () => {
  const sftp = await onlineInvite(new URL("sftp://host/drop"), {
    folderNames: { folderName: "drop", outboundFolderName: "out" },
  });
  expect(sftp.token.connectionEndpoint).toEqual({
    channel: "sftp",
    host: "host",
    path: "/drop",
  });
  expect(
    sftp.infos.filter((line) => line.includes("folder-name applies only")),
  ).toHaveLength(2);

  const single = await onlineInvite(platformFileUrl("/mnt/share"), {
    folderNames: { outboundFolderName: "out" },
  });
  expect(single.token.connectionEndpoint).toEqual({
    channel: "filedrop",
    path: "share",
  });
  expect(
    single.infos.some((line) =>
      line.startsWith("--outbound-folder-name applies only to a filedrop"),
    ),
  ).toBe(true);
});

test("validateInvite: a split online invite emits the pair verbatim, acceptor mirror-swaps", async () => {
  // --outbound-path makes the connection split (URL path = inbound, override =
  // outbound). The endpoint holds the inviter's pair unswapped; the acceptor's
  // connectionFromEndpoint lands the inviter's outbound on the acceptor's inbound,
  // making the two parties mirror images.
  const { input, options } = onlineFixture();
  const ready = await validateInvite({
    resolved: { mode: "online", url: new URL("sftp://host/inviter-in"), input },
    options: { ...options, outboundPath: "/inviter-out", retainFiles: true },
    acceptTimeout: 900,
    log: silentLog,
  });
  const token = await decodeInvitation(
    (await mintedInvitation(ready)).invitation,
  );
  if (token.connectionEndpoint?.channel !== "sftp")
    throw new Error("expected sftp endpoint");
  // Verbatim at emit: no pre-swap.
  expect(token.connectionEndpoint.inboundPath).toBe("/inviter-in");
  expect(token.connectionEndpoint.outboundPath).toBe("/inviter-out");
  // Swapped at the acceptor.
  const { connection } = connectionFromEndpoint(token.connectionEndpoint);
  if (connection.channel !== "sftp") throw new Error("expected sftp");
  expect(connection.server.inboundPath).toBe("/inviter-out");
  expect(connection.server.outboundPath).toBe("/inviter-in");
});

test("validateInvite: an offline invitation has no endpoint (field stays optional)", async () => {
  // Only the online producer emits an endpoint; an offline invitation omits it
  // and still encodes/decodes cleanly, so no regression for tokens minted
  // elsewhere (the field is optional).
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-noendpoint-"));
  tmpDirs.push(dir);
  const input = writeCsv(dir, "first_name,last_name,dob,ssn");
  const ready = await validateInvite({
    resolved: { mode: "offline", input },
    options: testOptions({
      configFile: path.join(dir, "alcove.yaml"),
      keyFile: path.join(dir, ".alcove.key"),
    }),
    acceptTimeout: 900,
    log: silentLog,
  });
  const token = await decodeInvitation(
    (await mintedInvitation(ready)).invitation,
  );
  expect(token.connectionEndpoint).toBeUndefined();
});

// --- validateInvite: offline, config as the linkage-terms source -------------

// Terms an inviter's config would hold after being generated from an input
// with first/last name, dob, and ssn columns: passing that metadata drops the
// default keys (and the ssn4 field) the input cannot satisfy, so the terms
// reference exactly firstName, lastName, dateOfBirth, and ssn.
function defaultTerms(): LinkageTerms {
  return getDefaultLinkageTerms(
    "Agency A",
    inferMetadata(["first_name", "last_name", "dob", "ssn"], []),
  );
}

// Metadata for the {@link defaultTerms} input plus a `notes` column declared as
// sent to the partner.
function metadataSendingNotes(): Metadata {
  return [
    ...inferMetadata(["first_name", "last_name", "dob", "ssn"], []),
    { name: "notes", type: "other", role: "payload", isPayload: true },
  ];
}

// A pre-existing config holding `terms` (and optionally an explicit
// `standardization` and/or `metadata`) is written to a temp dir; the helper
// returns the paths so a test can point its options at them. The connection is a
// placeholder -- invite does not use it.
function withConfig(
  terms: LinkageTerms,
  standardization?: Standardization,
  metadata?: Metadata,
): { dir: string; configPath: string; keyPath: string } {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-cfg-"));
  const configPath = path.join(dir, "alcove.yaml");
  saveConfig(configPath, {
    connection: { channel: "filedrop", path: "/mnt/share" },
    linkageTerms: terms,
    ...(standardization !== undefined && { standardization }),
    ...(metadata !== undefined && { metadata }),
  });
  return { dir, configPath, keyPath: path.join(dir, ".alcove.key") };
}

// A count-only config in exactly the shape the specification admits: the default
// terms narrowed to one linkage key, which is the only one of the five count-only
// rules the defaults break (they are already cascade, non-deduplicating, and have
// no payload). The declared linkage fields are left alone -- a declared field no
// key references is admitted.
function countOnlyTerms(): LinkageTerms {
  const terms = defaultTerms();
  return {
    ...terms,
    algorithm: "psi-c",
    linkageKeys: terms.linkageKeys.slice(0, 1),
  };
}

function writeCsv(dir: string, header: string): string {
  const p = path.join(dir, "input.csv");
  fs.writeFileSync(p, `${header}\nAlice,Smith,1990-01-02,223456789\n`);
  return p;
}

test("validateInvite: derives terms from a config when no input file is given", async () => {
  const terms = defaultTerms();
  const { dir, configPath, keyPath } = withConfig(terms);
  try {
    const ready = await validateInvite({
      resolved: { mode: "offline" },
      options: testOptions({ configFile: configPath, keyFile: keyPath }),
      acceptTimeout: 900,
      log: silentLog,
    });
    expect(ready.mode).toBe("offlineFromConfig");
    if (ready.mode !== "offlineFromConfig") return;
    expect(ready.configPath).toBe(configPath);
    expect(ready.linkageTerms).toEqual(terms);
    // The minted invitation holds the config's terms, not inferred ones.
    const token = await decodeInvitation(
      (await mintedInvitation(ready)).invitation,
    );
    expect(token.linkageTerms).toEqual(terms);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInvite: a reused config supplies the identity, so no flag is needed", async () => {
  // The label this invitation holds is the config's, chosen when that file was
  // authored, so there is nothing here for the operator to name -- and demanding
  // it would refuse a re-invite over terms they already settled. A blank value
  // is the same case as no flag (the scripted `--identity "$ORG"` with ORG
  // unset): nothing was named, and nothing is reported.
  const terms = getDefaultLinkageTerms(
    "Agency Config",
    inferMetadata(["first_name", "last_name", "dob", "ssn"], []),
  );
  const log = getLogger("invite-identity-from-config-test");
  log.setLevel("silent");
  const warnSpy = vi.spyOn(log, "warn");
  for (const identity of [undefined, "   "]) {
    const { dir, configPath, keyPath } = withConfig(terms);
    try {
      const ready = await validateInvite({
        resolved: { mode: "offline" },
        options: testOptions({
          configFile: configPath,
          keyFile: keyPath,
          identity,
        }),
        acceptTimeout: 900,
        log,
      });
      expect(ready.mode).toBe("offlineFromConfig");
      if (ready.mode !== "offlineFromConfig") return;
      expect(ready.linkageTerms.identity).toBe("Agency Config");
      const token = await decodeInvitation(
        (await mintedInvitation(ready)).invitation,
      );
      expect(token.linkageTerms.identity).toBe("Agency Config");
      expect(
        warnSpy.mock.calls
          .map((call) => String(call[0]))
          .filter((message) => message.includes("--identity")),
      ).toEqual([]);
    } finally {
      warnSpy.mockClear();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  warnSpy.mockRestore();
});

test("validateInvite: --identity over a reused config is reported, not applied", async () => {
  // The flag cannot silently re-label terms the config is authoritative for, and
  // dropping it silently would leave the operator reading their own value in the
  // invitation. Named as ignored, like --linkage-strategy on the same path.
  const terms = getDefaultLinkageTerms(
    "Agency Config",
    inferMetadata(["first_name", "last_name", "dob", "ssn"], []),
  );
  const { dir, configPath, keyPath } = withConfig(terms);
  const log = getLogger("invite-identity-ignored-test");
  log.setLevel("silent");
  const warnSpy = vi.spyOn(log, "warn");
  try {
    const ready = await validateInvite({
      resolved: { mode: "offline" },
      options: testOptions({
        configFile: configPath,
        keyFile: keyPath,
        identity: "Agency Flag",
      }),
      acceptTimeout: 900,
      log,
    });
    expect(ready.mode).toBe("offlineFromConfig");
    if (ready.mode !== "offlineFromConfig") return;
    // The token the partner reads holds the config's label, not the flag's.
    expect(ready.linkageTerms.identity).toBe("Agency Config");
    const token = await decodeInvitation(
      (await mintedInvitation(ready)).invitation,
    );
    expect(token.linkageTerms.identity).toBe("Agency Config");
    const ignored = warnSpy.mock.calls
      .map((call) => String(call[0]))
      .filter((message) => message.includes("--identity"));
    expect(ignored).toHaveLength(1);
    expect(ignored[0]).toContain(
      "has no effect when the linkage terms come from an existing " +
        "configuration file",
    );
    expect(ignored[0]).toContain('"Agency Flag"');
    expect(ignored[0]).toContain('"Agency Config"');
    // The config path is the operator's own, so the warning shows it as typed.
    expect(ignored[0]).toContain(configPath);
  } finally {
    warnSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- the CSV field delimiter on a config-as-source mint ----------------------
// A mint given no flag reads its input by the config's csv_delimiter, so the
// check made at mint time reads the CSV the way the exchange that config
// governs will; a flag reads this run instead and reports what that config
// still holds. The accepted set and the round trip are the library's own.

/** A config holding `csvDelimiter` (or none) beside a pipe-delimited input: the
 *  shape a party whose source system exports pipes runs. */
function withDelimiterConfig(csvDelimiter: string | undefined): {
  dir: string;
  configPath: string;
  keyPath: string;
  input: string;
} {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-delim-"));
  const configPath = path.join(dir, "alcove.yaml");
  saveConfig(configPath, {
    connection: { channel: "filedrop", path: "/mnt/share" },
    linkageTerms: defaultTerms(),
    ...(csvDelimiter !== undefined && { csvDelimiter }),
  });
  const input = path.join(dir, "input.csv");
  fs.writeFileSync(
    input,
    "first_name|last_name|dob|ssn\nAlice|Smith|1990-01-02|223456789\n",
  );
  return { dir, configPath, keyPath: path.join(dir, ".alcove.key"), input };
}

test("validateInvite: the config's csv_delimiter reads the input its terms are checked against", async () => {
  const log = getLogger("invite-delimiter-config-test");
  log.setLevel("silent");
  const pipes = withDelimiterConfig("|");
  try {
    const ready = await validateInvite({
      resolved: { mode: "offline", input: pipes.input },
      options: testOptions({
        configFile: pipes.configPath,
        keyFile: pipes.keyPath,
      }),
      acceptTimeout: 900,
      log,
    });
    expect(ready.mode).toBe("offlineFromConfig");
  } finally {
    fs.rmSync(pipes.dir, { recursive: true, force: true });
  }
  // The discriminating case: the same file under a config that reads commas
  // parses as one column, which satisfies no linkage key, so the mint refuses.
  // A read that ignored the config would take the file's own delimiter and mint
  // an invitation the exchange this config governs then refuses to run.
  const commas = withDelimiterConfig(",");
  try {
    await expect(
      validateInvite({
        resolved: { mode: "offline", input: commas.input },
        options: testOptions({
          configFile: commas.configPath,
          keyFile: commas.keyPath,
        }),
        acceptTimeout: 900,
        log,
      }),
    ).rejects.toThrow('its fields are separated by "|"');
  } finally {
    fs.rmSync(commas.dir, { recursive: true, force: true });
  }
});

test("validateInvite: --csv-delimiter reads this mint's input over the config's value", async () => {
  // The flag governs the run it is given on, here and on every other command.
  // The config persists unchanged, so the delimiter every exchange run from it
  // takes is reported beside the one this run used. The mint succeeding is
  // what shows the flag's pipe read, not the config's semicolon, reached the
  // input: a semicolon read of this file parses as one column and refuses.
  const { dir, configPath, keyPath, input } = withDelimiterConfig(";");
  const log = getLogger("invite-delimiter-flag-test");
  log.setLevel("silent");
  const infoSpy = vi.spyOn(log, "info");
  try {
    const ready = await validateInvite({
      resolved: { mode: "offline", input },
      options: testOptions({ configFile: configPath, keyFile: keyPath }),
      acceptTimeout: 900,
      csvDelimiter: "|",
      log,
    });
    expect(ready.mode).toBe("offlineFromConfig");
    const reported = infoSpy.mock.calls
      .map((call) => String(call[0]))
      .filter((message) => message.includes("--csv-delimiter"));
    expect(reported).toHaveLength(1);
    expect(reported[0]).toContain('--csv-delimiter "|" applies to this run');
    expect(reported[0]).toContain('csv_delimiter (";")');
    expect(reported[0]).toContain(configPath);
  } finally {
    infoSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInvite: a --csv-delimiter the config already records is not reported", async () => {
  const { dir, configPath, keyPath, input } = withDelimiterConfig("|");
  const log = getLogger("invite-delimiter-match-test");
  log.setLevel("silent");
  const infoSpy = vi.spyOn(log, "info");
  try {
    await validateInvite({
      resolved: { mode: "offline", input },
      options: testOptions({ configFile: configPath, keyFile: keyPath }),
      acceptTimeout: 900,
      csvDelimiter: "|",
      log,
    });
    expect(
      infoSpy.mock.calls
        .map((call) => String(call[0]))
        .filter((message) => message.includes("--csv-delimiter")),
    ).toEqual([]);
  } finally {
    infoSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInvite: a config still holding the init placeholder is refused, minting nothing", async () => {
  // The template's identity is a well-formed label every schema accepts, so an
  // operator who fills in the connection block and passes over this field would
  // otherwise mint an invitation -- and a partnership every later run sends --
  // naming their party the words asking for the name.
  const { dir, configPath, keyPath } = withConfig(
    getDefaultLinkageTerms(
      PLACEHOLDER_IDENTITY,
      inferMetadata(["first_name", "last_name", "dob", "ssn"], []),
    ),
  );
  const log = getLogger("invite-identity-placeholder-test");
  log.setLevel("silent");
  try {
    for (const identity of [undefined, "Agency Flag"]) {
      await expect(
        validateInvite({
          resolved: { mode: "offline" },
          options: testOptions({
            configFile: configPath,
            keyFile: keyPath,
            ...(identity !== undefined && { identity }),
          }),
          acceptTimeout: 900,
          log,
        }),
      ).rejects.toThrow(configuredIdentityStillPlaceholder(configPath));
    }
    expect(fs.existsSync(keyPath)).toBe(false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInvite: a config holding no identity is refused, flag or not", async () => {
  // Inviting authors a partnership the partner reads a name off, and this path
  // persists the configuration unchanged -- so a label given for this one
  // invocation would name the partnership in the invitation and nowhere after
  // it. Refuse, naming the field to set, whether or not --identity was typed.
  const named = getDefaultLinkageTerms(
    "Agency Config",
    inferMetadata(["first_name", "last_name", "dob", "ssn"], []),
  );
  const { identity: _dropped, ...unnamed } = named;
  const { dir, configPath, keyPath } = withConfig(unnamed as LinkageTerms);
  const log = getLogger("invite-identity-absent-test");
  log.setLevel("silent");
  try {
    for (const identity of [undefined, "Agency Flag"]) {
      await expect(
        validateInvite({
          resolved: { mode: "offline" },
          options: testOptions({
            configFile: configPath,
            keyFile: keyPath,
            ...(identity !== undefined && { identity }),
          }),
          acceptTimeout: 900,
          log,
        }),
      ).rejects.toThrow(configuredIdentityRequired(configPath));
    }
    // The refusal lands before anything is written: no key file, and the config
    // is the one the fixture wrote.
    expect(fs.existsSync(keyPath)).toBe(false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInvite: --identity over a reused config redacts a planted key marker", async () => {
  // A label containing a private-key BEGIN marker must not survive to the log
  // sink, whose dangling-marker redaction would otherwise swallow the rest of
  // the line -- the config label, path, and remedy -- behind it.
  const terms = getDefaultLinkageTerms(
    "Agency Config",
    inferMetadata(["first_name", "last_name", "dob", "ssn"], []),
  );
  const { dir, configPath, keyPath } = withConfig(terms);
  const log = getLogger("invite-identity-key-marker-test");
  log.setLevel("silent");
  const warnSpy = vi.spyOn(log, "warn");
  try {
    const ready = await validateInvite({
      resolved: { mode: "offline" },
      options: testOptions({
        configFile: configPath,
        keyFile: keyPath,
        identity: "-----BEGIN OPENSSH PRIVATE KEY-----",
      }),
      acceptTimeout: 900,
      log,
    });
    expect(ready.mode).toBe("offlineFromConfig");
    const ignored = warnSpy.mock.calls
      .map((call) => String(call[0]))
      .filter((message) => message.includes("--identity"));
    expect(ignored).toHaveLength(1);
    expect(ignored[0]).toContain("[redacted private key]");
    expect(ignored[0]).not.toContain("BEGIN OPENSSH PRIVATE KEY");
    // The config path is the operator's own, so the warning shows it as typed.
    expect(ignored[0]).toContain(configPath);
    expect(ignored[0]).toMatch(/to change it\.$/);
  } finally {
    warnSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInvite: config-as-source states the metadata's disclosed columns as payload.send", async () => {
  // A config with an explicit metadata block and no payload.send: the token's
  // terms state the disclosed set, and the handler is given it to write into
  // the reused config.
  const terms = defaultTerms();
  const metadata = metadataSendingNotes();
  const { dir, configPath, keyPath } = withConfig(terms, undefined, metadata);
  try {
    const ready = await validateInvite({
      resolved: { mode: "offline" },
      options: testOptions({ configFile: configPath, keyFile: keyPath }),
      acceptTimeout: 900,
      log: silentLog,
    });
    expect(ready.mode).toBe("offlineFromConfig");
    if (ready.mode !== "offlineFromConfig") return;
    const token = await decodeInvitation(
      (await mintedInvitation(ready)).invitation,
    );
    expect(token.linkageTerms.payload?.send?.map(({ name }) => name)).toEqual(
      disclosedColumnNames(metadata),
    );
    expect(token.linkageTerms.payload?.send).toEqual([{ name: "notes" }]);
    expect(ready.linkageTerms).toEqual(token.linkageTerms);
    expect(ready.statedPayloadSend).toEqual([{ name: "notes" }]);
    expect(ready.payloadSendReplaced).toBe(false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInvite: config-as-source with no metadata block states no send set", async () => {
  // Without a metadata block the transmitted set is unknown at mint.
  const terms = defaultTerms();
  const { dir, configPath, keyPath } = withConfig(terms);
  try {
    const ready = await validateInvite({
      resolved: { mode: "offline" },
      options: testOptions({ configFile: configPath, keyFile: keyPath }),
      acceptTimeout: 900,
      log: silentLog,
    });
    expect(ready.mode).toBe("offlineFromConfig");
    if (ready.mode !== "offlineFromConfig") return;
    expect(ready.statedPayloadSend).toBeUndefined();
    const token = await decodeInvitation(
      (await mintedInvitation(ready)).invitation,
    );
    expect(token.linkageTerms.payload?.send).toBeUndefined();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInvite: a config plus an agreeing input file succeeds from the config", async () => {
  const terms = defaultTerms();
  const { dir, configPath, keyPath } = withConfig(terms);
  try {
    const input = writeCsv(dir, "first_name,last_name,dob,ssn");
    const ready = await validateInvite({
      resolved: { mode: "offline", input },
      options: testOptions({ configFile: configPath, keyFile: keyPath }),
      acceptTimeout: 900,
      log: silentLog,
    });
    expect(ready.mode).toBe("offlineFromConfig");
    if (ready.mode !== "offlineFromConfig") return;
    expect(ready.linkageTerms).toEqual(terms);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- The mint-boundary linkage gate ------------------------------------------

// Two keys over two fields, so a CSV missing one column leaves an enumeration
// small enough to read whole (the default terms declare more keys than the cause
// chain renders).
function twoKeyTerms(): LinkageTerms {
  return {
    ...defaultTerms(),
    linkageFields: [
      { name: "dob", type: "date_of_birth" },
      { name: "ssn", type: "ssn" },
    ],
    linkageKeys: [
      { name: "DOB", elements: [{ field: "dob" }] },
      { name: "SSN", elements: [{ field: "ssn" }] },
    ],
  };
}

// One key whose own cleaning is self-defeating: its field resolves to a present
// column, so the field-coverage verdict passes, and the key still produces
// nothing for any record.
function deadKeyTerms(): LinkageTerms {
  return {
    ...defaultTerms(),
    linkageFields: [{ name: "dob", type: "date_of_birth" }],
    linkageKeys: [
      {
        name: "DOB",
        elements: [
          {
            field: "dob",
            transform: [
              { function: "parse_date", params: { inputFormat: "MM/DD" } },
            ],
          },
        ],
      },
    ],
  };
}

// The mint refusal rendered the way the CLI's error boundary renders it
// (`sanitizeErrorForDisplay` in `runOrExit`): the names sit on cause links, which
// the error's own `.message` does not hold.
async function mintRefusal(params: {
  terms: LinkageTerms;
  header: string;
}): Promise<{ rendered: string; configPath: string; dir: string }> {
  const { dir, configPath, keyPath } = withConfig(params.terms);
  const input = writeCsv(dir, params.header);
  let thrown: unknown;
  try {
    await validateInvite({
      resolved: { mode: "offline", input },
      options: testOptions({ configFile: configPath, keyFile: keyPath }),
      acceptTimeout: 900,
      log: silentLog,
    });
  } catch (err) {
    thrown = err;
  }
  expect(thrown).toBeInstanceOf(LinkageTermsUnsatisfiableError);
  // A UsageError subclass, so the CLI's error->exit boundary reports exit 64.
  expect(thrown).toBeInstanceOf(UsageError);
  return { rendered: sanitizeErrorForDisplay(thrown), configPath, dir };
}

test("validateInvite: a config plus a disagreeing input is refused before minting", async () => {
  const { rendered, configPath, dir } = await mintRefusal({
    terms: twoKeyTerms(),
    header: "dob,notes,memo,comment",
  });
  try {
    expect(rendered).toContain(
      "this CSV has no column of type ssn for linkage field ssn, so 1 of the " +
        "2 linkage keys cannot be produced from this input's columns",
    );
    // The mint holds nobody to these terms yet, so the shared fragment counts the
    // keys without calling them agreed.
    expect(rendered).not.toContain("agreed linkage key");
    // The mint points at the operator's own authoring, naming the file the
    // terms came from: there is no partner to renegotiate with until this
    // invitation is sent.
    expect(rendered).toContain(
      "To fix: provide a CSV that covers the required field types, then generate the " +
        `invitation again; these terms come from ${pathAsDisplayed(configPath)}.`,
    );
    expect(rendered).not.toContain("ask your partner");
    expect(rendered).not.toContain("re-establish the exchange");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInvite: a config whose metadata lacks a field's column takes it from the input by name", async () => {
  const terms = twoKeyTerms();
  const { dir, configPath, keyPath } = withConfig(terms, undefined, [
    { name: "dob", type: "date_of_birth", role: "linkage", isPayload: false },
  ]);
  const before = fs.readFileSync(configPath, "utf8");
  try {
    await expect(
      validateInvite({
        resolved: {
          mode: "offline",
          input: writeCsv(dir, "notes,memo,dob,ssn"),
        },
        options: testOptions({ configFile: configPath, keyFile: keyPath }),
        acceptTimeout: 900,
        log: silentLog,
      }),
    ).resolves.toBeDefined();
    expect(fs.readFileSync(configPath, "utf8")).toBe(before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInvite: a config whose key cleaning drops every record is refused before minting", async () => {
  // The column the key needs is present, so the field-coverage verdict passes;
  // the key is still self-defeating, and an invitation holding it would mint,
  // reach a partner, and then be refused by this party's own `alcove exchange`.
  const { rendered, configPath, dir } = await mintRefusal({
    terms: deadKeyTerms(),
    header: "first_name,last_name,dob,ssn",
  });
  try {
    expect(rendered).toContain(
      "the cleaning declared for the one linkage key drops every record",
    );
    expect(rendered).toContain("linkage key that drops every record: DOB");
    // The remedy is terms-side only: no column is missing, so nothing asks for a
    // different CSV.
    expect(rendered).toContain(
      "To fix: correct the cleaning steps those keys declare, then generate the " +
        `invitation again; these terms come from ${pathAsDisplayed(configPath)}.`,
    );
    expect(rendered).not.toContain("provide a CSV");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInvite: a config declaring no linkage key never reaches the mint gate", async () => {
  // The third blocking shape the mint gate grades. A configuration cannot hold
  // it: the terms schema floors linkageKeys at one entry, so the config parse
  // refuses the document before the gate sees it. The gate still grades the shape
  // (it consumes the library's whole verdict), which is what keeps a terms
  // document reaching it by some other route from minting vacuously.
  const { dir, configPath, keyPath } = withConfig({
    ...twoKeyTerms(),
    linkageKeys: [],
  });
  try {
    const input = writeCsv(dir, "first_name,last_name,dob,ssn");
    const promise = validateInvite({
      resolved: { mode: "offline", input },
      options: testOptions({ configFile: configPath, keyFile: keyPath }),
      acceptTimeout: 900,
      log: silentLog,
    });
    await expect(promise).rejects.toThrow(/linkage_keys/);
    await expect(promise).rejects.not.toBeInstanceOf(
      LinkageTermsUnsatisfiableError,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: an offline invitation inferred from an input with no linkage column exits 64 with the online path's refusal", async () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-keyless-"));
  const input = path.join(dir, "input.csv");
  fs.writeFileSync(input, "color,count\nred,1\n");
  const configFile = path.join(dir, "alcove.yaml");
  const keyFile = path.join(dir, ".alcove.key");
  const exit = captureProcessExit();
  const stdio = captureStdio();
  const printed = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    await expect(
      inviteHandler({
        _: [],
        $0: "alcove",
        identity: "Agency A",
        args: [input],
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "info",
        record: false,
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    const stderr = stdio.stderrWrites.join("");
    expect(stderr).toContain(
      "the input file's linkage terms declare no linkage key, so this " +
        "exchange has nothing to match on",
    );
    expect(stderr).toContain(
      "To fix: provide a CSV that covers the required field types, then " +
        "generate the invitation again; these terms are derived from the " +
        `CSV input ${pathAsDisplayed(input)}.`,
    );
    expect(stderr).not.toContain("too_small");
    expect(printed).not.toHaveBeenCalled();
    expect(fs.existsSync(configFile)).toBe(false);
    expect(fs.existsSync(keyFile)).toBe(false);
  } finally {
    printed.mockRestore();
    stdio.restore();
    exit.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInvite: a config whose payload.send names other columns states the metadata's columns", async () => {
  // The metadata block sends `notes` and gates `secret` off (role: ignored),
  // while the hand-authored payload.send lists `secret`. The invitation states
  // what the metadata sends, and the handler is given it to write over the
  // file's payload.send.
  const terms: LinkageTerms = {
    ...defaultTerms(),
    payload: { send: [{ name: "secret" }] },
  };
  const metadata: Metadata = [
    ...metadataSendingNotes(),
    { name: "secret", type: "other", role: "ignored", isPayload: true },
  ];
  const { dir, configPath, keyPath } = withConfig(terms, undefined, metadata);
  try {
    const ready = await validateInvite({
      resolved: { mode: "offline" },
      options: testOptions({ configFile: configPath, keyFile: keyPath }),
      acceptTimeout: 900,
      log: silentLog,
    });
    expect(ready.mode).toBe("offlineFromConfig");
    if (ready.mode !== "offlineFromConfig") return;
    const token = await decodeInvitation(
      (await mintedInvitation(ready)).invitation,
    );
    expect(token.linkageTerms.payload?.send).toEqual([{ name: "notes" }]);
    expect(ready.statedPayloadSend).toEqual([{ name: "notes" }]);
    expect(ready.payloadSendReplaced).toBe(true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInvite: a config's explicit standardization lets an otherwise-unsatisfying input pass", async () => {
  // Without the ssn4 keys: an authored standardization derives no ssn4 field,
  // and this one maps only ssn.
  const allKeys = defaultTerms();
  const terms: LinkageTerms = {
    ...allKeys,
    linkageFields: allKeys.linkageFields.filter((f) => f.name !== "ssn4"),
    linkageKeys: allKeys.linkageKeys.filter(
      (k) => !k.elements.some((e) => e.field === "ssn4"),
    ),
  };
  // The config maps tax_id -> ssn explicitly; the input has tax_id (inferred
  // as an identifier, not ssn) rather than an ssn column, so without the
  // standardization the ssn field would be unsatisfiable. The remap binds only a
  // `role: linkage` column (matching participation is the explicit linkage role),
  // so the config roles tax_id linkage while leaving its type non-ssn -- the
  // remap, not the type fallback, is what binds it.
  const metadata: Metadata = [
    {
      name: "first_name",
      type: "first_name",
      role: "linkage",
      isPayload: false,
    },
    { name: "last_name", type: "last_name", role: "linkage", isPayload: false },
    { name: "dob", type: "date_of_birth", role: "linkage", isPayload: false },
    { name: "tax_id", type: "identifier", role: "linkage", isPayload: false },
  ];
  const { dir, configPath, keyPath } = withConfig(
    terms,
    [
      {
        output: "ssn",
        input: "tax_id",
        steps: [{ function: "trim_whitespace" }],
      },
    ],
    metadata,
  );
  try {
    const input = writeCsv(dir, "first_name,last_name,dob,tax_id");
    const ready = await validateInvite({
      resolved: { mode: "offline", input },
      options: testOptions({ configFile: configPath, keyFile: keyPath }),
      acceptTimeout: 900,
      log: silentLog,
    });
    expect(ready.mode).toBe("offlineFromConfig");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInvite: offline config-source refuses a standardization that contradicts its terms, before minting", async () => {
  // The mint-boundary counterpart of the exchange-time fail-closed check: a config
  // whose authored standardization names an output that is no declared linkage
  // field must be refused BEFORE the token is disclosed, so `invite` never mints a
  // token the config's own `alcove exchange` would then reject (exit 64). No input
  // is passed, so this exercises the check in isolation from the input-satisfiability
  // gate.
  const terms = defaultTerms();
  const { dir, configPath, keyPath } = withConfig(terms, [
    { output: "definitely_not_a_field_xyz", input: "first_name" },
  ]);
  try {
    const invite = () =>
      validateInvite({
        resolved: { mode: "offline" },
        options: testOptions({ configFile: configPath, keyFile: keyPath }),
        acceptTimeout: 900,
        log: silentLog,
      });
    await expect(invite()).rejects.toThrow(UsageError);
    // The refusal names the offending output, so the operator can fix the config.
    await expect(invite()).rejects.toThrow(/definitely_not_a_field_xyz/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test.each([
  { shape: "one key", edit: (terms: LinkageTerms) => terms },
  {
    shape: "two keys under single-pass",
    edit: (terms: LinkageTerms): LinkageTerms => ({
      ...terms,
      linkageStrategy: "single-pass",
      linkageKeys: defaultTerms().linkageKeys.slice(0, 2),
    }),
  },
])(
  "validateInvite: offline config-source mints a conforming psi-c config over $shape",
  async ({ edit }) => {
    // The mint boundary mirrors the run: the exchange conducts a count-only run, so a
    // config in the count-only SHAPE (no deduplication, no payload, no candidate
    // set) reaches a token rather than the algorithm gate. What the shape rules
    // refuse instead is covered by the cases below. No input is passed, so this
    // exercises the mint-boundary checks in isolation.
    const terms: LinkageTerms = edit(countOnlyTerms());
    const { dir, configPath, keyPath } = withConfig(terms);
    try {
      const minted = await validateInvite({
        resolved: { mode: "offline" },
        options: testOptions({ configFile: configPath, keyFile: keyPath }),
        acceptTimeout: 900,
        log: silentLog,
      });
      if (minted.mode !== "offlineFromConfig")
        throw new Error(`expected an offline config mint, got ${minted.mode}`);
      expect(minted.linkageTerms.algorithm).toBe("psi-c");
      expect(minted.linkageTerms.linkageKeys).toEqual(terms.linkageKeys);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("validateInvite: offline config-source refuses an algorithm with no run path before minting", async () => {
  // The mint-boundary counterpart of the exchange-time gate: an algorithm no run
  // path honors is refused BEFORE the token is disclosed, so `invite` never mints
  // an invitation the config's own `alcove exchange` would then refuse (exit 64).
  // The terms reach the mint past the config parse (see the module mock at the top
  // of this file), which is the shape a member added to AlgorithmSchema ahead of
  // its run path takes at this boundary.
  const { dir, configPath, keyPath } = withConfig(defaultTerms());
  const configSource = readInviteConfigSource(configPath);
  if (configSource === undefined) throw new Error("the config was not read");
  vi.mocked(readInviteConfigSource).mockReturnValueOnce({
    ...configSource,
    linkageSource: () => ({
      linkageTerms: { ...defaultTerms(), algorithm: "psi-x" as Algorithm },
      retainsFiles: false,
    }),
  });
  try {
    let thrown: unknown;
    try {
      await validateInvite({
        resolved: { mode: "offline" },
        options: testOptions({ configFile: configPath, keyFile: keyPath }),
        acceptTimeout: 900,
        log: silentLog,
      });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(UsageError);
    // Named by what this build runs, not by the value handed to it: the algorithm
    // can be adopted from a partner's document, so the message states only the
    // fixed enum literals.
    expect(String(thrown)).toMatch(/does not run/);
    expect(String(thrown)).not.toMatch(/psi-x/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// The count-only shape refusals at the CLI's authoring boundary. The two
// rules the terms alone state are refused as the config's linkage terms are
// read (the shared schema), which is before the token is minted and is where
// the operator meets them; the third reads this party's own metadata, which no
// linkage-terms document states, so it is refused at the mint boundary itself.
test.each([
  {
    rule: "deduplicate: true",
    edit: (terms: LinkageTerms): LinkageTerms => ({
      ...terms,
      deduplicate: true,
    }),
    expected: /set deduplicate to false/,
  },
  {
    rule: "a payload column",
    edit: (terms: LinkageTerms): LinkageTerms => ({
      ...terms,
      payload: { send: [{ name: "notes" }] },
    }),
    expected: /must declare no payload columns/,
  },
])(
  "validateInvite: offline config-source refuses a count-only config declaring $rule",
  async ({ edit, expected }) => {
    const { dir, configPath, keyPath } = withConfig(edit(countOnlyTerms()));
    try {
      const invite = () =>
        validateInvite({
          resolved: { mode: "offline" },
          options: testOptions({ configFile: configPath, keyFile: keyPath }),
          acceptTimeout: 900,
          log: silentLog,
        });
      await expect(invite()).rejects.toBeInstanceOf(UsageError);
      // The rule broken, not the generic "psi-c is not implemented yet": the
      // operator is told what to change about the document in front of them.
      await expect(invite()).rejects.toThrow(expected);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("validateInvite: offline config-source refuses a count-only config whose metadata sends a column", async () => {
  // The one count-only rule the terms cannot state: this party's own metadata
  // marks `notes` for transmission, which a count-only exchange makes no room
  // for. Refused before the token is minted, and ahead of the algorithm gate, so
  // the operator is told which marking to clear rather than only that the
  // algorithm is not runnable yet.
  const metadata = metadataSendingNotes();
  expect(disclosedColumnNames(metadata)).toEqual(["notes"]);
  const { dir, configPath, keyPath } = withConfig(
    countOnlyTerms(),
    undefined,
    metadata,
  );
  try {
    const invite = () =>
      validateInvite({
        resolved: { mode: "offline" },
        options: testOptions({ configFile: configPath, keyFile: keyPath }),
        acceptTimeout: 900,
        log: silentLog,
      });
    await expect(invite()).rejects.toBeInstanceOf(UsageError);
    await expect(invite()).rejects.toThrow(/sends no data columns/);
    // Named by the rule, not by the column: the same refusal is composed on the
    // accept side beside a partner's document.
    await expect(invite()).rejects.not.toThrow(/notes/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInvite: an explicit empty payload pair still names the count-only rule, not the generic disclosure one", async () => {
  // The shape rules permit an explicit `payload: {send: [], receive: []}`, so
  // this document passes the terms-shape refine; the operator must still see
  // the count-only rule's own message here, not a generic disclosure one.
  const metadata = metadataSendingNotes();
  expect(disclosedColumnNames(metadata)).toEqual(["notes"]);
  const terms: LinkageTerms = {
    ...countOnlyTerms(),
    payload: { send: [], receive: [] },
  };
  const { dir, configPath, keyPath } = withConfig(terms, undefined, metadata);
  try {
    const invite = () =>
      validateInvite({
        resolved: { mode: "offline" },
        options: testOptions({ configFile: configPath, keyFile: keyPath }),
        acceptTimeout: 900,
        log: silentLog,
      });
    await expect(invite()).rejects.toBeInstanceOf(UsageError);
    await expect(invite()).rejects.toThrow(/sends no data columns/);
    await expect(invite()).rejects.not.toThrow(
      /payload\.send must name exactly/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInvite: a psi config with the same metadata and shape still mints", async () => {
  // The narrowing claim at this boundary: every refusal above reads the
  // algorithm first, so the identical document under `psi` is untouched.
  const metadata = metadataSendingNotes();
  const { dir, configPath, keyPath } = withConfig(
    { ...defaultTerms(), deduplicate: false },
    undefined,
    metadata,
  );
  try {
    const ready = await validateInvite({
      resolved: { mode: "offline" },
      options: testOptions({ configFile: configPath, keyFile: keyPath }),
      acceptTimeout: 900,
      log: silentLog,
    });
    expect(ready.mode).toBe("offlineFromConfig");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test.each(["cascade", "single-pass"] as const)(
  "validateInvite: offline config-source mints a deduplicating %s term",
  async (linkageStrategy) => {
    // Both strategies match a deduplicating cardinality, so both mint; a
    // strategy that stopped matching would be refused here BEFORE the token is
    // disclosed, never minting an invitation the config's own `alcove
    // exchange` would then reject (exit 64). Acceptance derives its own
    // deduplicate as false, so the accepted pair is the one-sided one both
    // strategies run (linkageCardinality.test.ts covers it end to end).
    const terms: LinkageTerms = {
      ...defaultTerms(),
      deduplicate: true,
      linkageStrategy,
    };
    const { dir, configPath, keyPath } = withConfig(terms);
    try {
      const ready = await validateInvite({
        resolved: { mode: "offline" },
        options: testOptions({ configFile: configPath, keyFile: keyPath }),
        acceptTimeout: 900,
        log: silentLog,
      });
      expect(ready.mode).toBe("offlineFromConfig");
      if (ready.mode !== "offlineFromConfig") throw new Error("unreachable");
      expect(ready.linkageTerms.deduplicate).toBe(true);
      expect(ready.linkageTerms.linkageStrategy).toBe(linkageStrategy);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("validateInvite: offline config-source refuses a fan-out standardization before minting", async () => {
  // The mint-boundary counterpart of the count-only standardization fan-out
  // refusal (the terms state no width for a split in a party's own cleaning):
  // a config whose hand-authored standardization declares `split_on` must be
  // refused BEFORE the token is disclosed, not left for the
  // config's own `alcove exchange` to reject later (exit 64). An
  // OperatorConfigError, since a standardization is only this party's own
  // authoring.
  const terms = countOnlyTerms();
  const { dir, configPath, keyPath } = withConfig(terms, [
    {
      output: "last_name",
      input: "last_name",
      steps: [{ function: "split_on", params: { delimiter: "-" } }],
    },
  ]);
  try {
    const invite = () =>
      validateInvite({
        resolved: { mode: "offline" },
        options: testOptions({ configFile: configPath, keyFile: keyPath }),
        acceptTimeout: 900,
        log: silentLog,
      });
    await expect(invite()).rejects.toBeInstanceOf(OperatorConfigError);
    await expect(invite()).rejects.toThrow(/count-only/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInvite: offline config-source mints a count-only fan-out element transform", async () => {
  // The second authoring surface only this config-as-source path can hold: a
  // linkage key whose element transform declares `split_on`. The terms declare
  // its width, so a count-only exchange runs it and the mint admits it.
  const base = countOnlyTerms();
  const [firstKey, ...restKeys] = base.linkageKeys;
  const terms: LinkageTerms = {
    ...base,
    linkageKeys: [
      {
        ...firstKey,
        elements: firstKey.elements.map((element, i) =>
          i === 0
            ? {
                ...element,
                transform: [
                  { function: "split_on", params: { delimiter: "-" } },
                ],
              }
            : element,
        ),
      },
      ...restKeys,
    ],
  };
  const { dir, configPath, keyPath } = withConfig(terms);
  try {
    const ready = await validateInvite({
      resolved: { mode: "offline" },
      options: testOptions({ configFile: configPath, keyFile: keyPath }),
      acceptTimeout: 900,
      log: silentLog,
    });
    expect(ready.mode).toBe("offlineFromConfig");
    if (ready.mode !== "offlineFromConfig") throw new Error("unreachable");
    expect(ready.linkageTerms.algorithm).toBe("psi-c");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

for (const linkageStrategy of ["cascade", "single-pass"] as const) {
  test(`validateInvite: offline config-source mints a fan-out under ${linkageStrategy}`, async () => {
    // The admitted half of the same gate, and the path an operator is sent to:
    // the web editor authors no fan-out, so a config is where one is written,
    // and the mint must accept it rather than refuse it under either linkage
    // strategy. Both authoring surfaces at once -- the config's own
    // standardization and a key's element transform.
    const base = defaultTerms();
    const [firstKey, ...restKeys] = base.linkageKeys;
    const terms: LinkageTerms = {
      ...base,
      linkageStrategy,
      linkageKeys: [
        {
          ...firstKey,
          elements: firstKey.elements.map((element, i) =>
            i === 0
              ? {
                  ...element,
                  transform: [
                    { function: "split_on", params: { delimiter: " " } },
                  ],
                }
              : element,
          ),
        },
        ...restKeys,
      ],
    };
    const { dir, configPath, keyPath } = withConfig(terms, [
      {
        output: "last_name",
        input: "last_name",
        steps: [{ function: "split_on", params: { delimiter: " " } }],
      },
    ]);
    try {
      await expect(
        validateInvite({
          resolved: { mode: "offline" },
          options: testOptions({ configFile: configPath, keyFile: keyPath }),
          acceptTimeout: 900,
          log: silentLog,
        }),
      ).resolves.toBeDefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("validateInvite: offline config-source refuses a standardization step it cannot build", async () => {
  // The mint-boundary compile refusal, the sibling of the fan-out one above: a
  // step whose factory refuses its parameters is built nowhere until the run,
  // so a config holding one must be refused BEFORE the token is disclosed.
  const terms = defaultTerms();
  const { dir, configPath, keyPath } = withConfig(terms, [
    {
      output: "last_name",
      input: "last_name",
      steps: [{ function: "pad_left", params: {} }],
    },
  ]);
  try {
    const invite = () =>
      validateInvite({
        resolved: { mode: "offline" },
        options: testOptions({ configFile: configPath, keyFile: keyPath }),
        acceptTimeout: 900,
        log: silentLog,
      });
    await expect(invite()).rejects.toBeInstanceOf(UsageError);
    await expect(invite()).rejects.toThrow(
      /standardization\.0\.steps\.0\.params: this step cannot run/,
    );
    await expect(invite()).rejects.toThrow(/pad_left/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInvite: offline config-source refuses an element transform it cannot build", async () => {
  // The second authoring surface, refused at the same boundary. A plain
  // UsageError, not an OperatorConfigError, for the same reason the fan-out
  // element arm is: an acceptor adopts element transforms verbatim from the
  // partner's invitation.
  const base = defaultTerms();
  const [firstKey, ...restKeys] = base.linkageKeys;
  const terms: LinkageTerms = {
    ...base,
    linkageKeys: [
      {
        ...firstKey,
        elements: firstKey.elements.map((element, i) =>
          i === 0
            ? { ...element, transform: [{ function: "pad_left", params: {} }] }
            : element,
        ),
      },
      ...restKeys,
    ],
  };
  const { dir, configPath, keyPath } = withConfig(terms);
  try {
    const invite = () =>
      validateInvite({
        resolved: { mode: "offline" },
        options: testOptions({ configFile: configPath, keyFile: keyPath }),
        acceptTimeout: 900,
        log: silentLog,
      });
    await expect(invite()).rejects.toBeInstanceOf(UsageError);
    await expect(invite()).rejects.not.toBeInstanceOf(OperatorConfigError);
    await expect(invite()).rejects.toThrow(
      /a transform step cannot be built from the parameters/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInvite: a config's explicit metadata lets an otherwise-unsatisfying input pass", async () => {
  const terms = defaultTerms();
  // The config's metadata types tax_id as ssn; the input has tax_id, which
  // name inference would type as an identifier (not ssn). Without honoring the
  // config metadata the ssn field would look unsatisfiable and invite would
  // refuse, even though the exchange (which uses the metadata) can produce it.
  const metadata: Metadata = [
    {
      name: "first_name",
      type: "first_name",
      role: "linkage",
      isPayload: false,
    },
    { name: "last_name", type: "last_name", role: "linkage", isPayload: false },
    { name: "dob", type: "date_of_birth", role: "linkage", isPayload: false },
    { name: "tax_id", type: "ssn", role: "linkage", isPayload: false },
  ];
  const { dir, configPath, keyPath } = withConfig(terms, undefined, metadata);
  try {
    const input = writeCsv(dir, "first_name,last_name,dob,tax_id");
    const ready = await validateInvite({
      resolved: { mode: "offline", input },
      options: testOptions({ configFile: configPath, keyFile: keyPath }),
      acceptTimeout: 900,
      log: silentLog,
    });
    expect(ready.mode).toBe("offlineFromConfig");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInvite: config-sourced invite still refuses a pre-existing key file", async () => {
  const terms = defaultTerms();
  const { dir, configPath, keyPath } = withConfig(terms);
  try {
    fs.writeFileSync(
      keyPath,
      JSON.stringify({
        sharedSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      }),
    );
    await expect(
      validateInvite({
        resolved: { mode: "offline" },
        options: testOptions({ configFile: configPath, keyFile: keyPath }),
        acceptTimeout: 900,
        log: silentLog,
      }),
    ).rejects.toBeInstanceOf(UsageError);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInvite: with no config and an input file, terms are inferred and written", async () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-infer-"));
  try {
    const input = writeCsv(dir, "first_name,last_name,dob,ssn");
    const ready = await validateInvite({
      resolved: { mode: "offline", input },
      // Fresh, non-existent config/key paths: the input-only inference path.
      options: testOptions(),
      acceptTimeout: 900,
      log: silentLog,
    });
    expect(ready.mode).toBe("offline");
    if (ready.mode !== "offline") return;
    expect(ready.dataSpec.linkageTerms.identity).toBeTypeOf("string");
    expect(ready.dataSpec.metadata).toBeDefined();
    expect(ready.dataSpec.standardization).toBeDefined();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- validateInvite: offline connection-override warning ---------------------

test("validateInvite: offline warns that a --server-* override is ignored", async () => {
  // The offline path writes a placeholder connection block, so a --server-*
  // override cannot take effect; it must be shown rather than silently dropped.
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-override-"));
  tmpDirs.push(dir);
  const input = writeCsv(dir, "first_name,last_name,dob,ssn");
  const log = getLogger("invite-offline-override-warn");
  log.setLevel("warn");
  const infoSpy = vi.spyOn(log, "info");
  await validateInvite({
    resolved: { mode: "offline", input },
    options: testOptions({
      configFile: path.join(dir, "alcove.yaml"),
      keyFile: path.join(dir, ".alcove.key"),
      serverUsername: "alice",
    }),
    acceptTimeout: 900,
    log,
  });
  expect(
    infoSpy.mock.calls.some(
      (c) =>
        typeof c[0] === "string" &&
        c[0].includes("--server-username") &&
        c[0].includes("no effect on an offline invite/accept"),
    ),
  ).toBe(true);
  infoSpy.mockRestore();
});

test("validateInvite: online does not warn about a --server-* override (it is applied)", async () => {
  // The online path builds the connection from the URL through
  // applyConnectionOverrides, so the override takes effect and no ignored-override
  // warning is emitted.
  const { input, options } = onlineFixture();
  const log = getLogger("invite-online-override-nowarn");
  log.setLevel("warn");
  const infoSpy = vi.spyOn(log, "info");
  const ready = await validateInvite({
    resolved: { mode: "online", url: new URL("sftp://host/drop"), input },
    options: { ...options, serverUsername: "alice" },
    acceptTimeout: 900,
    log,
  });
  expect(ready.mode).toBe("online");
  if (ready.mode !== "online") return;
  if (ready.connection.channel !== "sftp") throw new Error("expected sftp");
  expect(ready.connection.server.username).toBe("alice");
  expect(
    infoSpy.mock.calls.some(
      (c) =>
        typeof c[0] === "string" &&
        c[0].includes("no effect on an offline invite/accept"),
    ),
  ).toBe(false);
  infoSpy.mockRestore();
});

test("validateInvite: offline warns that a connection-options override is ignored", async () => {
  // The offline path writes a placeholder connection block with no `options`
  // block, so a --peer-timeout (or any connection-options) override cannot take
  // effect; it must be shown, with a remedy distinct from the server warning's
  // -- pointing at connection.options.
  const dir = fs.mkdtempSync(
    path.join(tmpdir(), "alcove-invite-opt-override-"),
  );
  tmpDirs.push(dir);
  const input = writeCsv(dir, "first_name,last_name,dob,ssn");
  const log = getLogger("invite-offline-opt-override-warn");
  log.setLevel("warn");
  const infoSpy = vi.spyOn(log, "info");
  await validateInvite({
    resolved: { mode: "offline", input },
    options: testOptions({
      configFile: path.join(dir, "alcove.yaml"),
      keyFile: path.join(dir, ".alcove.key"),
      peerTimeout: 60,
    }),
    acceptTimeout: 900,
    log,
  });
  expect(
    infoSpy.mock.calls.some(
      (c) =>
        typeof c[0] === "string" &&
        c[0].includes("--peer-timeout") &&
        c[0].includes("connection.options"),
    ),
  ).toBe(true);
  infoSpy.mockRestore();
});

test("validateInvite: offline does not warn about connection.options when no options flag is set", async () => {
  // No connection-options flag is set, so the connection.options warning must
  // stay silent. acceptTimeout is a separate param, NOT a --peer-timeout
  // override: it feeds peerTimeout only on the online path (via the override
  // bag's `extra`), so an offline invite that sets it must not warn spuriously
  // about a dropped --peer-timeout.
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-no-opt-"));
  tmpDirs.push(dir);
  const input = writeCsv(dir, "first_name,last_name,dob,ssn");
  const log = getLogger("invite-offline-no-opt-warn");
  log.setLevel("warn");
  const infoSpy = vi.spyOn(log, "info");
  await validateInvite({
    resolved: { mode: "offline", input },
    options: testOptions({
      configFile: path.join(dir, "alcove.yaml"),
      keyFile: path.join(dir, ".alcove.key"),
    }),
    acceptTimeout: 900,
    log,
  });
  expect(
    infoSpy.mock.calls.some(
      (c) => typeof c[0] === "string" && c[0].includes("connection.options"),
    ),
  ).toBe(false);
  infoSpy.mockRestore();
});

test("validateInvite: online does not warn about a connection-options override (it is applied)", async () => {
  // The online path builds the connection from the URL through
  // applyConnectionOverrides, so a connection-options override takes effect and
  // no ignored-override warning is emitted.
  const { input, options } = onlineFixture();
  const log = getLogger("invite-online-opt-override-nowarn");
  log.setLevel("warn");
  const infoSpy = vi.spyOn(log, "info");
  const ready = await validateInvite({
    resolved: { mode: "online", url: new URL("sftp://host/drop"), input },
    options: { ...options, maxReconnectAttempts: 5 },
    acceptTimeout: 900,
    log,
  });
  expect(ready.mode).toBe("online");
  if (ready.mode !== "online") return;
  expect(ready.connection.options?.maxReconnectAttempts).toBe(5);
  expect(
    infoSpy.mock.calls.some(
      (c) => typeof c[0] === "string" && c[0].includes("connection.options"),
    ),
  ).toBe(false);
  infoSpy.mockRestore();
});

// --- validateInvite: --expires-in override -----------------------------------

test("validateInvite: --expires-in sets the token's expiry to the override", async () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-expires-"));
  tmpDirs.push(dir);
  const input = writeCsv(dir, "first_name,last_name,dob,ssn");
  const before = Date.now();
  const ready = await validateInvite({
    resolved: { mode: "offline", input },
    options: testOptions({
      configFile: path.join(dir, "alcove.yaml"),
      keyFile: path.join(dir, ".alcove.key"),
    }),
    acceptTimeout: 900,
    expiresInSeconds: 7_200,
    log: silentLog,
  });
  const after = Date.now();
  const token = await decodeInvitation(
    (await mintedInvitation(ready)).invitation,
  );
  expect(token.expires).toBeDefined();
  if (token.expires === undefined) return;
  // The expiry is two hours past the moment the token was minted, which lies in
  // [before, after]; bound it on both sides rather than assert an exact value.
  const twoHours = 2 * 60 * 60 * 1000;
  const expiresMs = new Date(token.expires).getTime();
  expect(expiresMs).toBeGreaterThanOrEqual(before + twoHours);
  expect(expiresMs).toBeLessThanOrEqual(after + twoHours);
});

test("validateInvite: omitting --expires-in keeps the one-hour default", async () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-default-"));
  tmpDirs.push(dir);
  const input = writeCsv(dir, "first_name,last_name,dob,ssn");
  const before = Date.now();
  const ready = await validateInvite({
    resolved: { mode: "offline", input },
    options: testOptions({
      configFile: path.join(dir, "alcove.yaml"),
      keyFile: path.join(dir, ".alcove.key"),
    }),
    acceptTimeout: 900,
    log: silentLog,
  });
  const after = Date.now();
  const token = await decodeInvitation(
    (await mintedInvitation(ready)).invitation,
  );
  expect(token.expires).toBeDefined();
  if (token.expires === undefined) return;
  const oneHour = 60 * 60 * 1000;
  const expiresMs = new Date(token.expires).getTime();
  expect(expiresMs).toBeGreaterThanOrEqual(before + oneHour);
  expect(expiresMs).toBeLessThanOrEqual(after + oneHour);
});

test.each([
  [
    "366d",
    "--expires-in must not exceed 365d (the maximum invitation lifetime); got 366d",
  ],
  ["0m", "--expires-in"],
  ["30", "30s"],
])(
  "handler: --expires-in %s is refused with exit 64 before any token is minted",
  async (value, expected) => {
    const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-expires-"));
    tmpDirs.push(dir);
    const input = writeCsv(dir, "first_name,last_name,dob,ssn");
    const stdio = captureStdio();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const exit = captureProcessExit();
    try {
      await expect(
        inviteHandler({
          _: [],
          $0: "alcove",
          identity: "Agency A",
          args: [input],
          "config-file": path.join(dir, "alcove.yaml"),
          "key-file": path.join(dir, ".alcove.key"),
          "log-level": "info",
          "expires-in": value,
          record: false,
        } as unknown as Arguments),
      ).rejects.toThrow("exit:64");
      expect(exit).toHaveBeenCalledWith(64);
      expect(stdio.stderrWrites.join("")).toContain(expected);
      expect(fs.existsSync(path.join(dir, ".alcove.key"))).toBe(false);
    } finally {
      stdio.restore();
      logSpy.mockRestore();
      exit.mockRestore();
    }
  },
);

test("validateInvite: an --expires-in at the one-year maximum is accepted", async () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-max-"));
  tmpDirs.push(dir);
  const input = writeCsv(dir, "first_name,last_name,dob,ssn");
  const before = Date.now();
  const ready = await validateInvite({
    resolved: { mode: "offline", input },
    options: testOptions({
      configFile: path.join(dir, "alcove.yaml"),
      keyFile: path.join(dir, ".alcove.key"),
    }),
    acceptTimeout: 900,
    expiresInSeconds: 365 * 86_400,
    log: silentLog,
  });
  const after = Date.now();
  const token = await decodeInvitation(
    (await mintedInvitation(ready)).invitation,
  );
  expect(token.expires).toBeDefined();
  if (token.expires === undefined) return;
  const oneYear = 365 * 24 * 60 * 60 * 1000;
  const expiresMs = new Date(token.expires).getTime();
  expect(expiresMs).toBeGreaterThanOrEqual(before + oneYear);
  expect(expiresMs).toBeLessThanOrEqual(after + oneYear);
});

test("validateInvite: --expires-in applies on the offlineFromConfig path", async () => {
  const terms = defaultTerms();
  const { dir, configPath, keyPath } = withConfig(terms);
  try {
    const before = Date.now();
    const ready = await validateInvite({
      resolved: { mode: "offline" },
      options: testOptions({ configFile: configPath, keyFile: keyPath }),
      acceptTimeout: 900,
      expiresInSeconds: 7_200,
      log: silentLog,
    });
    const after = Date.now();
    expect(ready.mode).toBe("offlineFromConfig");
    const token = await decodeInvitation(
      (await mintedInvitation(ready)).invitation,
    );
    expect(token.expires).toBeDefined();
    if (token.expires === undefined) return;
    const twoHours = 2 * 60 * 60 * 1000;
    const expiresMs = new Date(token.expires).getTime();
    expect(expiresMs).toBeGreaterThanOrEqual(before + twoHours);
    expect(expiresMs).toBeLessThanOrEqual(after + twoHours);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validateInvite: online says the wait ends at an --expires-in shorter than --accept-timeout", async () => {
  const { input, options } = onlineFixture();
  const log = getLogger("invite-lifetime-warn-test");
  log.setLevel("silent");
  const infoSpy = vi.spyOn(log, "info");
  await validateInvite({
    resolved: { mode: "online", url: new URL("sftp://host/drop"), input },
    options,
    acceptTimeout: 900,
    expiresInSeconds: 300,
    log,
  });
  expect(
    infoSpy.mock.calls.some(
      (c) =>
        typeof c[0] === "string" &&
        c[0].includes("--accept-timeout (900s)") &&
        c[0].includes("--expires-in (300s)") &&
        c[0].includes("stops waiting when the invitation expires"),
    ),
  ).toBe(true);
  infoSpy.mockRestore();
});

// --- handler: repeated single-value flag -------------------------------------

test("handler: a repeated --accept-timeout is rejected (exit 64) before validation runs", async () => {
  // `alcove invite --accept-timeout 60 --accept-timeout 120`: the handler
  // reads accept-timeout via singleValue before
  // resolveInvitePositionals/validateInvite, so the repeat fails with a clean
  // usage error (exit 64) instead of reaching the `acceptTimeout <= 0` /
  // `acceptTimeout > lifetimeSeconds` comparisons with an array operand. A
  // valid input file is present, so the guard alone stops the mint, print, and write.
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-dup-"));
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  const exit = captureProcessExit();
  try {
    const input = writeCsv(dir, "first_name,last_name,dob,ssn");
    const configFile = path.join(dir, "alcove.yaml");
    const keyFile = path.join(dir, ".alcove.key");
    await expect(
      inviteHandler({
        _: [],
        $0: "alcove",
        identity: "Agency A",
        args: [input],
        "accept-timeout": [60, 120],
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
        record: false,
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    // Assert before restoring the spies: mockRestore clears the recorded calls.
    expect(exit).toHaveBeenCalledWith(64);
    // No invitation token reached stdout and neither file was written, so
    // validateInvite (and the commit that follows it) never ran.
    expect(logSpy).not.toHaveBeenCalled();
    expect(fs.existsSync(configFile)).toBe(false);
    expect(fs.existsSync(keyFile)).toBe(false);
  } finally {
    logSpy.mockRestore();
    exit.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: a bare-integer --accept-timeout is rejected (exit 64) before any side effect", async () => {
  // `alcove invite --accept-timeout 60`: the value migrated to the duration
  // syntax, so a bare number is no longer accepted. The handler parses it (via
  // durationFlagSeconds) before resolveInvitePositionals/validateInvite, so the
  // rejection fires before the offline commit would mint and print the token and
  // write both files -- exactly the no-side-effect guarantee asserted below.
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-bare-"));
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  const exit = captureProcessExit();
  try {
    const input = writeCsv(dir, "first_name,last_name,dob,ssn");
    const configFile = path.join(dir, "alcove.yaml");
    const keyFile = path.join(dir, ".alcove.key");
    await expect(
      inviteHandler({
        _: [],
        $0: "alcove",
        identity: "Agency A",
        args: [input],
        "accept-timeout": "60",
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
        record: false,
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    expect(exit).toHaveBeenCalledWith(64);
    expect(logSpy).not.toHaveBeenCalled();
    expect(fs.existsSync(configFile)).toBe(false);
    expect(fs.existsSync(keyFile)).toBe(false);
  } finally {
    logSpy.mockRestore();
    exit.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: an --accept-timeout above the ceiling is rejected (exit 64) before any side effect", async () => {
  // `alcove invite --accept-timeout 25d`: the value is well-formed but past the
  // ceiling, so durationFlagSeconds (with MAX_TIMEOUT_SECONDS) rejects it
  // (exit 64) before resolveInvitePositionals/validateInvite -- so the offline
  // commit never mints or prints the token or writes either file, exactly as the
  // bare-integer case above. The flag-named, max-stating message content is
  // asserted at the shared boundary (cli.test.ts).
  const overCeiling = "25d";
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-cap-"));
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  const exit = captureProcessExit();
  try {
    const input = writeCsv(dir, "first_name,last_name,dob,ssn");
    const configFile = path.join(dir, "alcove.yaml");
    const keyFile = path.join(dir, ".alcove.key");
    await expect(
      inviteHandler({
        _: [],
        $0: "alcove",
        identity: "Agency A",
        args: [input],
        "accept-timeout": overCeiling,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
        record: false,
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    expect(exit).toHaveBeenCalledWith(64);
    expect(logSpy).not.toHaveBeenCalled();
    expect(fs.existsSync(configFile)).toBe(false);
    expect(fs.existsSync(keyFile)).toBe(false);
  } finally {
    logSpy.mockRestore();
    exit.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: an unrecognized --linkage-strategy is rejected (exit 64) before any side effect", async () => {
  // The handler validates the enum (parseLinkageStrategyFlag) inside runOrExit
  // before resolveInvitePositionals/validateInvite, so a bad value is a clean
  // usage error (exit 64) and no token reaches stdout and no files are written --
  // pinning the wiring symmetrically with the --accept-timeout guards above (the
  // parser itself is unit-tested in bootstrap.test.ts).
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-strat-"));
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  const exit = captureProcessExit();
  try {
    const input = writeCsv(dir, "first_name,last_name,dob,ssn");
    const configFile = path.join(dir, "alcove.yaml");
    const keyFile = path.join(dir, ".alcove.key");
    await expect(
      inviteHandler({
        _: [],
        $0: "alcove",
        identity: "Agency A",
        args: [input],
        "linkage-strategy": "complete",
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
        record: false,
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    expect(exit).toHaveBeenCalledWith(64);
    expect(logSpy).not.toHaveBeenCalled();
    expect(fs.existsSync(configFile)).toBe(false);
    expect(fs.existsSync(keyFile)).toBe(false);
  } finally {
    logSpy.mockRestore();
    exit.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: a mistyped --flag exits 64 naming it, before any side effect", async () => {
  // invite sets unknown-options-as-args, so a mistyped --server-usernam lands in
  // the positionals; it must be rejected before any conflict gate, input read, or
  // token mint, not absorbed as an input path.
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-unknown-"));
  const input = writeCsv(dir, "first_name,last_name,dob,ssn");
  const configFile = path.join(dir, "alcove.yaml");
  const keyFile = path.join(dir, ".alcove.key");
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  const exit = captureProcessExit();
  // The run is read at the level an operator would see the rejection at: the
  // handler applies --log-level to every logger, so `silent` drops this message
  // like any other, and a logger method spied before the run is replaced by the
  // one the level installs.
  const { stderrWrites, restore } = captureStdio();
  try {
    await expect(
      inviteHandler({
        _: [],
        $0: "alcove",
        identity: "Agency A",
        args: ["--server-usernam", "u", input],
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "error",
        record: false,
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    expect(exit).toHaveBeenCalledWith(64);
    expect(stderrWrites.join("")).toContain("--server-usernam");
    expect(logSpy).not.toHaveBeenCalled();
    expect(fs.existsSync(configFile)).toBe(false);
    expect(fs.existsSync(keyFile)).toBe(false);
  } finally {
    restore();
    logSpy.mockRestore();
    exit.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- handler: offline-from-config writes the stated payload.send ------------

/** Run the offline invite handler on the config at `configPath`, expecting no
 *  usage-error exit, and return the config's text afterwards with the warnings
 *  the run wrote to stderr. */
async function inviteFromConfigWithWarnings(
  configPath: string,
  keyPath: string,
): Promise<{ raw: string; warnings: string }> {
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  const exit = captureProcessExit();
  const stdio = captureStdio();
  try {
    await inviteHandler({
      _: [],
      $0: "alcove",
      identity: "Agency A",
      args: [],
      "config-file": configPath,
      "key-file": keyPath,
      "log-level": "warn",
      record: false,
    } as unknown as Arguments);
    expect(exit).not.toHaveBeenCalledWith(64);
    expect(fs.existsSync(keyPath)).toBe(true);
    return {
      raw: fs.readFileSync(configPath, "utf8"),
      warnings: stdio.stderrWrites.join(""),
    };
  } finally {
    stdio.restore();
    logSpy.mockRestore();
    exit.mockRestore();
  }
}

/** {@link inviteFromConfigWithWarnings}, returning the config's text alone. */
async function inviteFromConfig(
  configPath: string,
  keyPath: string,
): Promise<string> {
  return (await inviteFromConfigWithWarnings(configPath, keyPath)).raw;
}

/** The distinctive clause of the warning a mint logs when it replaces a
 *  present payload.send. */
const REPLACED_SEND_CLAUSE = "named other columns than its metadata sends";

function payloadSendOf(configText: string): unknown {
  const parsed = YAML.parse(configText) as {
    linkage_terms: { payload?: { send?: unknown } };
  };
  return parsed.linkage_terms.payload?.send;
}

test("handler: offline-from-config writes the stated payload.send into the reused config, keeping comments", async () => {
  const { dir, configPath, keyPath } = withConfig(
    defaultTerms(),
    undefined,
    metadataSendingNotes(),
  );
  try {
    fs.writeFileSync(
      configPath,
      "# operator-authored note\n" + fs.readFileSync(configPath, "utf8"),
    );
    const { raw, warnings } = await inviteFromConfigWithWarnings(
      configPath,
      keyPath,
    );
    expect(raw).toContain("# operator-authored note");
    expect(payloadSendOf(raw)).toEqual([{ name: "notes" }]);
    // Filling an unset payload.send replaces nothing the operator wrote.
    expect(warnings).not.toContain(REPLACED_SEND_CLAUSE);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: offline-from-config rewrites a payload.send naming other columns and warns", async () => {
  const { dir, configPath, keyPath } = withConfig(
    { ...defaultTerms(), payload: { send: [{ name: "secret" }] } },
    undefined,
    [
      ...metadataSendingNotes(),
      { name: "secret", type: "other", role: "ignored", isPayload: true },
    ],
  );
  try {
    const { raw, warnings } = await inviteFromConfigWithWarnings(
      configPath,
      keyPath,
    );
    expect(payloadSendOf(raw)).toEqual([{ name: "notes" }]);
    expect(warnings).toContain(
      `linkage_terms.payload.send in ${configPath} ${REPLACED_SEND_CLAUSE}`,
    );
    expect(warnings).toContain("change is_payload or role");
    expect(warnings).toContain("generate the invitation again");
    expect(warnings.split(REPLACED_SEND_CLAUSE)).toHaveLength(2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === "win32")(
  "handler: offline-from-config writes the send set through a linked config, keeping the link and the linked file's mode",
  async () => {
    const { dir, configPath, keyPath } = withConfig(
      defaultTerms(),
      undefined,
      metadataSendingNotes(),
    );
    try {
      const target = path.join(dir, "managed.yaml");
      fs.renameSync(configPath, target);
      fs.chmodSync(target, 0o640);
      fs.symlinkSync(target, configPath);
      const raw = await inviteFromConfig(configPath, keyPath);
      expect(payloadSendOf(raw)).toEqual([{ name: "notes" }]);
      expect(fs.lstatSync(configPath).isSymbolicLink()).toBe(true);
      expect(fs.statSync(target).mode & 0o777).toBe(0o640);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "handler: offline-from-config declines a config it may not write, naming it, and writes no key file (skipped as root)",
  async () => {
    const { dir, configPath, keyPath } = withConfig(
      defaultTerms(),
      undefined,
      metadataSendingNotes(),
    );
    const before = fs.readFileSync(configPath, "utf8");
    fs.chmodSync(configPath, 0o444);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const exit = captureProcessExit();
    const stdio = captureStdio();
    try {
      await expect(
        inviteHandler({
          _: [],
          $0: "alcove",
          identity: "Agency A",
          args: [],
          "config-file": configPath,
          "key-file": keyPath,
          "log-level": "warn",
          record: false,
        } as unknown as Arguments),
      ).rejects.toThrow("exit:64");
      expect(stdio.stderrWrites.join("")).toContain(
        `config file ${configPath} could not be written (permission denied, EACCES)`,
      );
      expect(fs.readFileSync(configPath, "utf8")).toBe(before);
      expect(fs.existsSync(keyPath)).toBe(false);
    } finally {
      stdio.restore();
      logSpy.mockRestore();
      exit.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("handler: offline-from-config leaves a config already stating the send set byte-identical", async () => {
  const { dir, configPath, keyPath } = withConfig(
    { ...defaultTerms(), payload: { send: [{ name: "notes" }] } },
    undefined,
    metadataSendingNotes(),
  );
  try {
    const before = fs.readFileSync(configPath, "utf8");
    expect(await inviteFromConfig(configPath, keyPath)).toBe(before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: offline-from-config with no metadata block leaves the config unchanged", async () => {
  const { dir, configPath, keyPath } = withConfig(defaultTerms());
  try {
    const before = fs.readFileSync(configPath, "utf8");
    expect(await inviteFromConfig(configPath, keyPath)).toBe(before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test.each([
  {
    shape: "does not share output with the partner",
    terms: (): LinkageTerms => {
      const terms = defaultTerms();
      return { ...terms, output: { ...terms.output, shareWithPartner: false } };
    },
    metadata: metadataSendingNotes,
  },
  {
    shape: "is count-only",
    terms: countOnlyTerms,
    metadata: (): Metadata =>
      inferMetadata(["first_name", "last_name", "dob", "ssn"], []),
  },
])(
  "handler: offline-from-config states no send set for terms that $shape",
  async ({ terms, metadata }) => {
    const { dir, configPath, keyPath } = withConfig(
      terms(),
      undefined,
      metadata(),
    );
    try {
      const before = fs.readFileSync(configPath, "utf8");
      const ready = await validateInvite({
        resolved: { mode: "offline" },
        options: testOptions({ configFile: configPath, keyFile: keyPath }),
        acceptTimeout: 900,
        log: silentLog,
      });
      const token = await decodeInvitation(
        (await mintedInvitation(ready)).invitation,
      );
      expect(token.linkageTerms.payload?.send).toBeUndefined();
      expect(await inviteFromConfig(configPath, keyPath)).toBe(before);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("handler: an offline invitation's placeholder connection has no role", async () => {
  // `role` is a WebRTC-only field: the placeholder block an offline invite writes
  // is sftp, so the stamp `alcove invite` applies must leave it alone rather
  // than write a field that channel's schema does not define.
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-role-"));
  const configFile = path.join(dir, "alcove.yaml");
  const keyFile = path.join(dir, ".alcove.key");
  const input = path.join(dir, "input.csv");
  fs.writeFileSync(
    input,
    "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,223456789\n",
  );
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  const exit = captureProcessExit();
  try {
    await inviteHandler({
      _: [],
      $0: "alcove",
      identity: "Agency A",
      args: [input],
      "config-file": configFile,
      "key-file": keyFile,
      "log-level": "silent",
      record: false,
    } as unknown as Arguments);
    expect(exit).not.toHaveBeenCalledWith(64);
    // Read the connection block itself: `metadata` has a `role` of its own
    // (the column's linkage/payload role), so a whole-file search would confuse
    // the two.
    const written = YAML.parse(fs.readFileSync(configFile, "utf8")) as {
      connection: Record<string, unknown>;
    };
    expect(written.connection["channel"]).toBe("sftp");
    expect(Object.keys(written.connection)).not.toContain("role");
  } finally {
    logSpy.mockRestore();
    exit.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: the offline notice and the written config point at the block", async () => {
  // The durable path's only guidance: an offline invite writes an SFTP
  // placeholder, so both the notice and the file itself have to say where the
  // block for each channel is and that the tuning exists, or the operator never
  // learns filedrop, webrtc, or poll_interval_ms are available.
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-guidance-"));
  tmpDirs.push(dir);
  const configFile = path.join(dir, "alcove.yaml");
  const keyFile = path.join(dir, ".alcove.key");
  const input = writeCsv(dir, "first_name,last_name,dob,ssn");
  const exit = captureProcessExit();
  const stdio = captureStdio();
  try {
    await inviteHandler({
      _: [],
      $0: "alcove",
      identity: "Agency A",
      args: [input],
      "config-file": configFile,
      "key-file": keyFile,
      "log-level": "info",
      record: false,
    } as unknown as Arguments);
    const stderr = stdio.stderrWrites.join("");
    expect(exit).not.toHaveBeenCalledWith(64);
    expect(stderr).toContain("fill in the connection block");
    expect(stderr).toContain(CONNECTION_BLOCK_NOTICE);
    const raw = fs.readFileSync(configFile, "utf8");
    expect(raw).toContain(CONNECTION_BLOCK_DOC_URL);
    expect(raw).toContain(
      `#   poll_interval_ms: ${DEFAULT_SFTP_POLLING_FREQUENCY_MS}`,
    );
  } finally {
    stdio.restore();
    exit.mockRestore();
  }
});

test("handler: offline infer-from-input writes the stated payload.send into the fresh config", async () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-infer-"));
  const configFile = path.join(dir, "alcove.yaml");
  const keyFile = path.join(dir, ".alcove.key");
  const input = path.join(dir, "input.csv");
  fs.writeFileSync(
    input,
    "first_name,last_name,dob,ssn,id\nAlice,Smith,1990-01-02,223456789,1\n",
  );
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  const exit = captureProcessExit();
  try {
    await inviteHandler({
      _: [],
      $0: "alcove",
      identity: "Agency A",
      args: [input],
      "config-file": configFile,
      "key-file": keyFile,
      "log-level": "silent",
      record: false,
    } as unknown as Arguments);
    expect(exit).not.toHaveBeenCalledWith(64);
    expect(fs.existsSync(configFile)).toBe(true);
    expect(payloadSendOf(fs.readFileSync(configFile, "utf8"))).toEqual([]);
  } finally {
    logSpy.mockRestore();
    exit.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- handler: the invitation stays off the diagnostic routing ----------------

test("handler: the invitation reaches stdout and never a diagnostic line", async () => {
  // The invitation encodes the setup shared secret, and every diagnostic line
  // goes through the process-wide sink an operator can point at a file with
  // --log-file, while the accept template names the invitation by placeholder
  // -- so a template interpolating it would put the secret wherever that
  // routing leads. Driven through the real handler at the noisiest level, so
  // this covers every line the run emits, not just today's printInvitation.
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-secret-"));
  const input = writeCsv(dir, "first_name,last_name,dob,ssn");
  const configFile = path.join(dir, "alcove.yaml");
  const keyFile = path.join(dir, ".alcove.key");
  const { stderrWrites, restore } = captureStdio();
  const printed: string[] = [];
  const logSpy = vi.spyOn(console, "log").mockImplementation((...args) => {
    printed.push(args.map(String).join(" "));
  });
  const exit = captureProcessExit();
  try {
    await inviteHandler({
      _: [],
      $0: "alcove",
      identity: "Agency A",
      args: [input],
      "config-file": configFile,
      "key-file": keyFile,
      "log-level": "debug",
      record: false,
    } as unknown as Arguments);
    expect(exit).not.toHaveBeenCalledWith(64);

    // The stdout emission holds the invitation and nothing else, so it is what
    // the operator copies and what a redirect captures.
    expect(printed).toHaveLength(1);
    const invitation = printed[0];
    const token = await decodeInvitation(invitation);
    expect(token.sharedSecret).toMatch(/^[A-Za-z0-9_-]+$/);

    const diagnostics = stderrWrites.join("");
    expect(diagnostics).not.toContain(invitation);
    // The secret itself, not only the whole encoding: a later line holding the
    // token's fields rather than its string form would pass the check above.
    expect(diagnostics).not.toContain(token.sharedSecret);
    // The partner still learns what to run -- with the invitation named rather
    // than included, and with the identity accepting requires named where they
    // meet the command.
    expect(diagnostics).toContain(
      "alcove accept --identity <YOUR NAME, YOUR ORGANIZATION> " +
        '"@<INVITATION FILE>" <INPUT_FILE>\n' +
        "after saving the invitation printed above in <INVITATION FILE>.",
    );
  } finally {
    restore();
    logSpy.mockRestore();
    exit.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- handler: the exit status a failed config write leaves behind -----------

test("handler: online invite whose config write failed keeps exit 73 and says so", async () => {
  // A wrapper gating on exit status must not read a rotated key with no
  // configuration as a completed setup. The persistence-loss code (73) is set
  // where the write failed (runProtocol's hook), mocked here via
  // runOnlineBootstrap; the handler must pass it through untouched rather than
  // have its own summary overwrite it. --log-level error is the level both the
  // summary and the underlying error it points back to are shown at.
  const { input, options } = onlineFixture();
  const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
  runOnlineBootstrapMock.mockImplementation(async () => {
    process.exitCode = 73;
    return {
      outcome: "completed",
      configWriteError: new Error("permission denied"),
    };
  });
  const exit = captureProcessExit();
  const stdio = captureStdio();
  const previousExitCode = process.exitCode;
  process.exitCode = undefined;
  try {
    await inviteHandler({
      _: [],
      $0: "alcove",
      identity: "Agency A",
      args: ["sftp://host/drop", input],
      "config-file": options.configFile,
      "key-file": options.keyFile,
      "log-level": "error",
      record: false,
    } as unknown as Arguments);
    // Read before the finally block restores the exit code and the stdio spies.
    const exitCode = process.exitCode;
    const stderr = stdio.stderrWrites.join("");
    expect(exit).not.toHaveBeenCalled();
    expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
    expect(exitCode).toBe(73);
    // The operator is told which half landed, at error level: the key is saved,
    // the config is not.
    expect(stderr).toContain("[ERROR] [invite] ");
    expect(stderr).toContain(`could not be written to ${options.configFile}`);
    expect(stderr).toContain(`rotated key was saved to ${options.keyFile}`);
  } finally {
    process.exitCode = previousExitCode;
    stdio.restore();
    exit.mockRestore();
    runOnlineBootstrapMock.mockReset();
  }
});

test("handler: a clean config write leaves the exchange's own exit 73 in place", async () => {
  // The exchange completed but could not write an audit artifact, so runProtocol
  // left the persistence-loss code behind; the config write that followed then
  // succeeded. The outcome summary moves no process state, so the run an
  // unattended supervisor sees still reports the lost record rather than a clean
  // 0. runOnlineBootstrap stands in for that exchange, setting the exit code the
  // way runProtocol does and reporting a written config.
  const { input, options } = onlineFixture();
  const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
  runOnlineBootstrapMock.mockImplementation(async () => {
    process.exitCode = 73;
    return { outcome: "completed", configWriteError: undefined };
  });
  const exit = captureProcessExit();
  const stdio = captureStdio();
  const previousExitCode = process.exitCode;
  process.exitCode = undefined;
  try {
    await inviteHandler({
      _: [],
      $0: "alcove",
      identity: "Agency A",
      args: ["sftp://host/drop", input],
      "config-file": options.configFile,
      "key-file": options.keyFile,
      "log-level": "info",
      record: true,
    } as unknown as Arguments);
    // Read before the finally block restores the exit code and the stdio spies.
    const exitCode = process.exitCode;
    const stderr = stdio.stderrWrites.join("");
    expect(exit).not.toHaveBeenCalled();
    expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
    expect(exitCode).toBe(73);
    // The setup summary is still reported; only the clean exit code is withheld.
    expect(stderr).toContain(`saved config to ${options.configFile}`);
  } finally {
    process.exitCode = previousExitCode;
    stdio.restore();
    exit.mockRestore();
    runOnlineBootstrapMock.mockReset();
  }
});

test("handler: an interrupted online invite prints no completion line", async () => {
  const { input, options } = onlineFixture();
  const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
  runOnlineBootstrapMock.mockResolvedValue({ outcome: "interrupted" });
  const exit = captureProcessExit();
  const stdio = captureStdio();
  try {
    await inviteHandler({
      _: [],
      $0: "alcove",
      identity: "Agency A",
      args: ["sftp://host/drop", input],
      "config-file": options.configFile,
      "key-file": options.keyFile,
      "log-level": "info",
      record: true,
    } as unknown as Arguments);
    const stderr = stdio.stderrWrites.join("");
    expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
    expect(stderr).not.toContain("exchange complete");
    expect(stderr).not.toContain("saved config");
    expect(stderr).not.toContain("rotated key");
    expect(stderr).not.toContain("the saved configuration records");
  } finally {
    stdio.restore();
    exit.mockRestore();
    runOnlineBootstrapMock.mockReset();
  }
});

/** A bootstrap whose server is up and, over webrtc, whose registration is
 * accepted, so the invitation is printed, and whose exchange completes. */
const announceAndComplete: typeof runOnlineBootstrap = async (params) => {
  await params.issueInvitation?.();
  params.onSignalingRegistered?.();
  return { outcome: "completed" };
};

test("handler: online hands the accept budget to the run and reports what was saved", async () => {
  // The two ends of the split, at the boundary where they part: the accept
  // timeout reaches the bootstrap as this run's budget alone, and the summary
  // states the budget the configuration on disk holds so the operator learns
  // it without opening the file.
  const { input, options } = onlineFixture();
  const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
  runOnlineBootstrapMock.mockImplementation(async () => ({
    outcome: "completed",
  }));
  const exit = captureProcessExit();
  const stdio = captureStdio();
  try {
    await inviteHandler({
      _: [],
      $0: "alcove",
      identity: "Agency A",
      args: ["sftp://host/drop", input],
      "config-file": options.configFile,
      "key-file": options.keyFile,
      "accept-timeout": "300s",
      "log-level": "info",
      record: false,
    } as unknown as Arguments);
    const stderr = stdio.stderrWrites.join("");
    expect(exit).not.toHaveBeenCalled();
    const params = runOnlineBootstrapMock.mock.lastCall?.[0];
    expect(await params?.issueInvitation?.()).toMatchObject({
      waitSeconds: 300,
      waitEnd: "accept-timeout",
    });
    // Nothing wrote the same budget into the connection that bootstrap
    // persists.
    expect(params?.connection.options?.peerTimeoutMs).toBeUndefined();
    expect(stderr).toContain(
      persistedPeerBudgetNotice(
        undefined,
        onlineInvitationTimes(300, undefined),
        "sftp",
      ),
    );
  } finally {
    stdio.restore();
    exit.mockRestore();
    runOnlineBootstrapMock.mockReset();
  }
});

test("handler: a webrtc online invite reports the webrtc peer-budget defaults, not the file-sync ones", async () => {
  // The call site that picks the notice's channel reads
  // ready.connection.channel; the sibling test above exercises it only over
  // sftp://, so a regression hard-coding that channel there would still pass
  // the suite while telling a webrtc operator to expect the file-sync hour at
  // a rendezvous that gives up after ten minutes.
  const { input, options } = onlineFixture();
  const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
  runOnlineBootstrapMock.mockImplementation(async () => ({
    outcome: "completed",
  }));
  const exit = captureProcessExit();
  const stdio = captureStdio();
  try {
    await inviteHandler({
      _: [],
      $0: "alcove",
      identity: "Agency A",
      args: ["wss://peers.example.org/psi", input],
      "config-file": options.configFile,
      "key-file": options.keyFile,
      "log-level": "info",
      record: false,
    } as unknown as Arguments);
    const stderr = stdio.stderrWrites.join("");
    expect(exit).not.toHaveBeenCalled();
    expect(stderr).toMatch(secondsFigure(DEFAULT_RENDEZVOUS_TIMEOUT_MS));
    expect(stderr).not.toContain("file-sync");
  } finally {
    stdio.restore();
    exit.mockRestore();
    runOnlineBootstrapMock.mockReset();
  }
});

test("handler: a failed config write reports no saved peer budget", async () => {
  // Nothing was written, so the summary that names what the file holds must
  // not run at all: the accurate report is the write failure the outcome line
  // already states.
  const { input, options } = onlineFixture();
  const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
  runOnlineBootstrapMock.mockImplementation(async () => ({
    outcome: "completed",
    configWriteError: new Error("permission denied"),
  }));
  const exit = captureProcessExit();
  const stdio = captureStdio();
  try {
    await inviteHandler({
      _: [],
      $0: "alcove",
      identity: "Agency A",
      args: ["sftp://host/drop", input],
      "config-file": options.configFile,
      "key-file": options.keyFile,
      "log-level": "info",
      record: false,
    } as unknown as Arguments);
    const stderr = stdio.stderrWrites.join("");
    expect(exit).not.toHaveBeenCalled();
    expect(stderr).not.toContain("connection.options.peer_timeout_ms");
  } finally {
    stdio.restore();
    exit.mockRestore();
    runOnlineBootstrapMock.mockReset();
  }
});

test("handler: a failed config write with --peer-timeout claims no saved budget", async () => {
  // The --peer-timeout line prints long before the write can fail, so it names
  // no saved field, and the summary that would assert the file holds the value
  // does not run: nothing claims a write that never happened.
  const { input, options } = onlineFixture();
  const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
  runOnlineBootstrapMock.mockImplementation(async () => ({
    outcome: "completed",
    configWriteError: new Error("permission denied"),
  }));
  const exit = captureProcessExit();
  const stdio = captureStdio();
  try {
    await inviteHandler({
      _: [],
      $0: "alcove",
      identity: "Agency A",
      args: ["sftp://host/drop", input],
      "config-file": options.configFile,
      "key-file": options.keyFile,
      "peer-timeout": "60s",
      "log-level": "info",
      record: false,
    } as unknown as Arguments);
    const stderr = stdio.stderrWrites.join("");
    expect(exit).not.toHaveBeenCalled();
    expect(stderr).toContain("--peer-timeout does not bound this online");
    expect(stderr).not.toContain("peer_timeout_ms");
    expect(fs.existsSync(options.configFile)).toBe(false);
  } finally {
    stdio.restore();
    exit.mockRestore();
    runOnlineBootstrapMock.mockReset();
  }
});

test("handler: a webrtc online invite tells the partner to accept, with no URL and no second command", async () => {
  // The partner types no coordination server: the invitation's endpoint holds
  // it, so their accept writes the connection block and dials it in that one
  // command, while this one waits. Echoing the inviter's URL here would invite
  // the partner to retype a locator they already hold, on a command that
  // refuses it.
  const { input, options } = onlineFixture();
  const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
  runOnlineBootstrapMock.mockImplementation(announceAndComplete);
  const exit = captureProcessExit();
  const stdio = captureStdio();
  try {
    await inviteHandler({
      _: [],
      $0: "alcove",
      identity: "Agency A",
      args: ["wss://peers.example.org/psi", input],
      "config-file": options.configFile,
      "key-file": options.keyFile,
      "log-level": "info",
      record: false,
    } as unknown as Arguments);
    const stderr = stdio.stderrWrites.join("");
    expect(exit).not.toHaveBeenCalled();
    expect(stderr).toContain("accepts and runs the exchange with:");
    expect(stderr).toContain(
      'A partner who uses the web app instead pastes the invitation under "Have an invitation?"',
    );
    expect(stderr).toContain(
      "alcove accept --identity <YOUR NAME, YOUR ORGANIZATION> " +
        '"@<INVITATION FILE>" <INPUT_FILE>\n' +
        "run while this command is still waiting, after saving the " +
        "invitation printed above in <INVITATION FILE>.",
    );
    // Matched on the template's own indented command line, so the peer-budget
    // notice's prose mention of the command does not stand in for it.
    expect(stderr).not.toContain("\n  alcove exchange");
    expect(stderr).not.toContain("wss://peers.example.org");
  } finally {
    stdio.restore();
    exit.mockRestore();
    runOnlineBootstrapMock.mockReset();
  }
});

test("handler: the server-URL accept template names the identity too", async () => {
  // The third of the three templates, and the one a file-sync partner reads.
  // Accepting requires a label Alcove invents for nobody, so a template that
  // named the server and the invitation but not the identity would hand the
  // partner a command that stops -- the same refusal the other two templates
  // are pinned against.
  const { input, options } = onlineFixture();
  const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
  runOnlineBootstrapMock.mockImplementation(announceAndComplete);
  const exit = captureProcessExit();
  const stdio = captureStdio();
  try {
    await inviteHandler({
      _: [],
      $0: "alcove",
      identity: "Agency A",
      args: ["sftp://host/drop", input],
      "config-file": options.configFile,
      "key-file": options.keyFile,
      "log-level": "info",
      record: false,
    } as unknown as Arguments);
    const stderr = stdio.stderrWrites.join("");
    expect(exit).not.toHaveBeenCalled();
    expect(stderr).toContain(
      "alcove accept --identity <YOUR NAME, YOUR ORGANIZATION> " +
        'sftp://host/drop "@<INVITATION FILE>" <INPUT_FILE>\n' +
        "after saving the invitation printed above in <INVITATION FILE>.",
    );
  } finally {
    stdio.restore();
    exit.mockRestore();
    runOnlineBootstrapMock.mockReset();
  }
});

test("handler: a web app invite prints the accept link for either partner", async () => {
  // A partner invited through the web app's address may accept in a browser,
  // which opens the link, or on the command line, which takes the same link.
  const { input, options } = onlineFixture();
  vi.stubGlobal("fetch", () =>
    Promise.resolve(
      new Response(
        JSON.stringify({ signaling_server: "wss://signal.example.org/api/" }),
      ),
    ),
  );
  const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
  runOnlineBootstrapMock.mockImplementation(announceAndComplete);
  const exit = captureProcessExit();
  const stdio = captureStdio();
  const printed: string[] = [];
  const logSpy = vi.spyOn(console, "log").mockImplementation((...args) => {
    printed.push(args.map(String).join(" "));
  });
  try {
    await inviteHandler({
      _: [],
      $0: "alcove",
      identity: "Agency A",
      args: ["https://app.example.org/", input],
      "config-file": options.configFile,
      "key-file": options.keyFile,
      "log-level": "info",
      record: false,
    } as unknown as Arguments);
    expect(exit).not.toHaveBeenCalled();
    expect(printed).toHaveLength(1);
    const prefix = "https://app.example.org/accept#";
    expect(printed[0].startsWith(prefix)).toBe(true);
    const encoded = printed[0].slice(prefix.length);
    const token = await decodeInvitation(encoded);
    const stderr = stdio.stderrWrites.join("");
    expect(stderr).toContain("Send your partner the link printed above.");
    expect(stderr).toContain(
      "after saving the link printed above in <INVITATION FILE>.",
    );
    expect(stderr).not.toContain("after '#'");
    expect(stderr).toContain(
      "alcove accept --identity <YOUR NAME, YOUR ORGANIZATION> " +
        '"@<INVITATION FILE>" <INPUT_FILE>',
    );
    expect(stderr).not.toContain(encoded);
    expect(stderr).not.toContain(token.sharedSecret);
    expect(token.connectionEndpoint).toMatchObject({
      host: "signal.example.org",
      path: "/api/",
    });
  } finally {
    stdio.restore();
    logSpy.mockRestore();
    exit.mockRestore();
    runOnlineBootstrapMock.mockReset();
    vi.unstubAllGlobals();
  }
});

describe("handler: when an online invitation is printed", () => {
  async function runInvite(
    url: string,
    bootstrap: typeof runOnlineBootstrap,
  ): Promise<{ printed: Array<string>; stderr: string; exitCode: unknown }> {
    const { input, options } = onlineFixture();
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    runOnlineBootstrapMock.mockImplementation(bootstrap);
    const exit = captureProcessExit();
    const stdio = captureStdio();
    const printed: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...args) => {
      printed.push(args.map(String).join(" "));
    });
    try {
      await runToExit(() =>
        inviteHandler({
          _: [],
          $0: "alcove",
          identity: "Agency A",
          args: [url, input],
          "config-file": options.configFile,
          "key-file": options.keyFile,
          "log-level": "info",
          record: false,
        } as unknown as Arguments),
      );
      return {
        printed,
        stderr: stdio.stderrWrites.join(""),
        exitCode: exit.mock.calls[0]?.[0],
      };
    } finally {
      stdio.restore();
      logSpy.mockRestore();
      exit.mockRestore();
      runOnlineBootstrapMock.mockReset();
    }
  }

  test("over webrtc, nothing is printed when the coordination server never accepts the registration", async () => {
    const { printed, stderr, exitCode } = await runInvite(
      "wss://peers.example.org/psi",
      async () => {
        throw new ConnectionError(
          "the connection to the coordination server failed",
          "transport",
        );
      },
    );
    expect(printed).toEqual([]);
    expect(stderr).not.toContain("Send this invitation");
    expect(stderr).not.toContain("waiting for the partner to accept");
    expect(exitCode).toBe(69);
  });

  test("over webrtc, the invitation is printed when the registration is accepted, before the wait ends", async () => {
    let printedAtRegistration: number | undefined;
    const { printed } = await runInvite(
      "wss://peers.example.org/psi",
      async (params) => {
        expect(params.onSignalingRegistered).toBeDefined();
        await params.issueInvitation?.();
        const before = vi.mocked(console.log).mock.calls.length;
        params.onSignalingRegistered?.();
        printedAtRegistration =
          vi.mocked(console.log).mock.calls.length - before;
        return { outcome: "completed" };
      },
    );
    expect(printedAtRegistration).toBe(1);
    expect(printed).toHaveLength(1);
  });

  test("over a file-sync channel, the invitation is printed before connecting", async () => {
    let printedBeforeConnecting: number | undefined;
    await runInvite("sftp://host/drop", async (params) => {
      expect(params.onSignalingRegistered).toBeUndefined();
      await params.issueInvitation?.();
      printedBeforeConnecting = vi.mocked(console.log).mock.calls.length;
      return { outcome: "completed" };
    });
    expect(printedBeforeConnecting).toBe(1);
  });
});

test("webAppAcceptLink: the invitation rides in the accept route's fragment", () => {
  expect(webAppAcceptLink("http://localhost:3000", "abc")).toBe(
    "http://localhost:3000/accept#abc",
  );
});

test("handler: an online file-drop accept template names the partner's folder by placeholder", async () => {
  // The partner mounts the shared folder at a path of their own; echoing this
  // party's mount would hand them a path that does not exist on their side.
  const { input, options } = onlineFixture();
  const drop = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-drop-"));
  tmpDirs.push(drop);
  const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
  runOnlineBootstrapMock.mockImplementation(announceAndComplete);
  const exit = captureProcessExit();
  const stdio = captureStdio();
  try {
    await inviteHandler({
      _: [],
      $0: "alcove",
      identity: "Agency A",
      args: [`file://${drop}`, input],
      "config-file": options.configFile,
      "key-file": options.keyFile,
      "log-level": "info",
      record: false,
    } as unknown as Arguments);
    const stderr = stdio.stderrWrites.join("");
    expect(exit).not.toHaveBeenCalled();
    expect(stderr).toContain(
      "alcove accept --identity <YOUR NAME, YOUR ORGANIZATION> " +
        'file://<YOUR PATH TO THE SHARED FOLDER> "@<INVITATION FILE>" <INPUT_FILE>',
    );
    expect(stderr).not.toContain(
      `alcove accept --identity <YOUR NAME, YOUR ORGANIZATION> file://${drop}`,
    );
  } finally {
    stdio.restore();
    exit.mockRestore();
    runOnlineBootstrapMock.mockReset();
  }
});

test("invitationExpiryNotice: states local time, the instant, the time left, and the flag", () => {
  const now = new Date("2026-10-02T18:32:26Z");
  const notice = invitationExpiryNotice("2026-10-02T19:32:26Z", {
    expiresInGiven: false,
    now,
    timeZone: "America/New_York",
  });
  expect(notice).toContain("3:32");
  expect(notice).toContain("EDT");
  expect(notice).toContain("(2026-10-02T19:32:26Z)");
  expect(notice).toContain("in 1 hour");
  expect(notice).toContain("--expires-in 2d");
  const given = invitationExpiryNotice("2026-10-04T18:32:26Z", {
    expiresInGiven: true,
    now,
    timeZone: "UTC",
  });
  expect(given).toContain("in 2 days");
  expect(given).not.toContain("--expires-in");
  expect(
    invitationExpiryNotice("2026-10-02T20:02:26Z", {
      expiresInGiven: true,
      now,
    }),
  ).toContain("in 90 minutes");
});

test("handler: an offline invite states the expiry with the --expires-in hint", async () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-expiry-"));
  tmpDirs.push(dir);
  const input = writeCsv(dir, "first_name,last_name,dob,ssn");
  const stdio = captureStdio();
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  const exit = captureProcessExit();
  try {
    await inviteHandler({
      _: [],
      $0: "alcove",
      identity: "Agency A",
      args: [input],
      "config-file": path.join(dir, "alcove.yaml"),
      "key-file": path.join(dir, ".alcove.key"),
      "log-level": "info",
      record: false,
    } as unknown as Arguments);
    expect(exit).not.toHaveBeenCalled();
    const stderr = stdio.stderrWrites.join("");
    expect(stderr).toContain(
      "in 1 hour; if your partner needs longer to accept, pass --expires-in",
    );
  } finally {
    stdio.restore();
    logSpy.mockRestore();
    exit.mockRestore();
  }
});

// --- kept configuration in a read-only directory -------------------------------

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "handler: an invite from a config in a read-only directory writes no key, and the rerun succeeds",
  async () => {
    const root = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-ro-"));
    const confDir = path.join(root, "conf");
    fs.mkdirSync(confDir);
    const configFile = path.join(confDir, "alcove.yaml");
    const keyFile = path.join(root, ".alcove.key");
    saveConfig(configFile, {
      connection: { channel: "filedrop", path: "/mnt/share" },
      linkageTerms: getDefaultLinkageTerms(
        "Inviter Org",
        inferMetadata(["first_name", "last_name", "dob", "ssn"], []),
      ),
      metadata: metadataSendingNotes(),
    });
    const invite = () =>
      inviteHandler({
        _: [],
        $0: "alcove",
        args: [],
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
        record: false,
      } as unknown as Arguments);
    const exitSpy = captureProcessExit();
    const stdio = captureStdio();
    const printed = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      fs.chmodSync(confDir, 0o555);
      try {
        await expect(invite()).rejects.toThrow("exit:64");
      } finally {
        fs.chmodSync(confDir, 0o755);
      }
      expect(fs.existsSync(keyFile)).toBe(false);
      expect(printed).not.toHaveBeenCalled();
      exitSpy.mockClear();
      await invite();
      expect(exitSpy).not.toHaveBeenCalled();
      expect(fs.existsSync(keyFile)).toBe(true);
      expect(printed).toHaveBeenCalledTimes(1);
      expect(payloadSendOf(fs.readFileSync(configFile, "utf8"))).toEqual([
        { name: "notes" },
      ]);
    } finally {
      printed.mockRestore();
      stdio.restore();
      exitSpy.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

// --- offline files the filesystem refuses ------------------------------------

test
  .skipIf(process.platform === "win32" || process.getuid?.() === 0)
  .each(["config", "key"] as const)(
  "handler: an offline invite whose %s file the filesystem refuses exits 64",
  async (refused) => {
    // A permission fault on this machine is a local correction, not a
    // transport failure: the command boundary reports it as a usage error
    // naming the path, and no invitation is printed.
    const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-refused-"));
    const input = writeCsv(dir, "first_name,last_name,dob,ssn");
    const readOnlyDir = path.join(dir, "read-only");
    fs.mkdirSync(readOnlyDir);
    fs.chmodSync(readOnlyDir, 0o555);
    const target = {
      config: path.join(refused === "config" ? readOnlyDir : dir, "a.yaml"),
      key: path.join(refused === "key" ? readOnlyDir : dir, "a.key"),
    };
    const exit = captureProcessExit();
    const { stderrWrites, restore } = captureStdio();
    const printed = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await expect(
        inviteHandler({
          _: [],
          $0: "alcove",
          identity: "Agency A",
          args: [input],
          "config-file": target.config,
          "key-file": target.key,
          "log-level": "error",
          record: false,
        } as unknown as Arguments),
      ).rejects.toThrow("exit:64");
      restore();
      expect(exit).toHaveBeenCalledExactlyOnceWith(64);
      expect(stderrWrites.join("")).toContain(
        "could not write the configuration and key file for this invitation",
      );
      expect(stderrWrites.join("")).toContain("EACCES");
      expect(printed).not.toHaveBeenCalled();
      expect(fs.existsSync(target.config)).toBe(false);
      expect(fs.existsSync(target.key)).toBe(false);
    } finally {
      restore();
      printed.mockRestore();
      exit.mockRestore();
      fs.chmodSync(readOnlyDir, 0o755);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);

// --- --server-provision --------------------------------------------------------

const WAKE_PROVISION = {
  host: "wake.example.org",
  path: "/start",
  auth: { bearer: `@${platformAbsolutePath("/run/secrets/wake.token")}` },
};

test.each(["sftp://host/drop", "wss://peers.example.org/psi"])(
  "validateInvite: online from %s carries --server-provision into the connection the run wakes and saves",
  async (raw) => {
    const { input, options } = onlineFixture();
    const ready = await validateInvite({
      resolved: { mode: "online", url: new URL(raw), input },
      options: { ...options, serverProvision: WAKE_PROVISION },
      acceptTimeout: 900,
      log: silentLog,
    });
    expect(ready.mode).toBe("online");
    if (ready.mode !== "online") return;
    if (ready.connection.channel === "filedrop")
      throw new Error("expected a channel with a server");
    expect(ready.connection.server.provision).toEqual(WAKE_PROVISION);
  },
);

test("validateInvite: online from a file:// URL refuses --server-provision", async () => {
  const { input, options } = onlineFixture();
  await expect(
    validateInvite({
      resolved: {
        mode: "online",
        url: platformFileUrl("/mnt/share/drop"),
        input,
      },
      options: { ...options, serverProvision: WAKE_PROVISION },
      acceptTimeout: 900,
      log: silentLog,
    }),
  ).rejects.toThrow("--server-provision is only supported on the sftp");
});

test("validateInvite: offline warns that --server-provision is ignored", async () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-provision-"));
  tmpDirs.push(dir);
  const input = writeCsv(dir, "first_name,last_name,dob,ssn");
  const log = getLogger("invite-offline-provision-warn");
  log.setLevel("warn");
  const infoSpy = vi.spyOn(log, "info");
  try {
    await validateInvite({
      resolved: { mode: "offline", input },
      options: testOptions({
        configFile: path.join(dir, "alcove.yaml"),
        keyFile: path.join(dir, ".alcove.key"),
        serverProvision: WAKE_PROVISION,
      }),
      acceptTimeout: 900,
      log,
    });
    const reported = infoSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(reported).toContain(
      "--server-provision has no effect on an offline invite/accept",
    );
    expect(reported).not.toContain("wake.token");
  } finally {
    infoSpy.mockRestore();
  }
});

describe("handler: the --server-provision credential file on an online invite", () => {
  function provisionedInviteArgv(
    options: CommonBootstrapOptions,
    input: string,
    tokenFile: string,
  ): Arguments {
    return {
      _: [],
      $0: "alcove",
      identity: "Agency A",
      args: ["sftp://host/drop", input],
      "server-provision": "https://wake.example.org/start",
      "server-provision-bearer": `@${tokenFile}`,
      "config-file": options.configFile,
      "key-file": options.keyFile,
      "log-level": "silent",
      record: false,
    } as unknown as Arguments;
  }

  test.each(["missing", "empty", "unsendable"])(
    "a %s bearer file exits 64 before the invitation is printed",
    async (kind) => {
      const { input, options } = onlineFixture();
      const tokenFile = path.join(path.dirname(input), "wake.token");
      if (kind === "empty") fs.writeFileSync(tokenFile, "");
      if (kind === "unsendable") fs.writeFileSync(tokenFile, "wake token");
      const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
      runOnlineBootstrapMock.mockResolvedValue({
        outcome: "completed",
        configWriteError: undefined,
      });
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      const exit = captureProcessExit();
      const stdio = captureStdio();
      try {
        await expect(
          inviteHandler(provisionedInviteArgv(options, input, tokenFile)),
        ).rejects.toThrow("exit:64");
        expect(exit).toHaveBeenCalledWith(64);
        expect(logSpy).not.toHaveBeenCalled();
        expect(stdio.stdoutWrites.join("")).toBe("");
        expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
        expect(fs.existsSync(options.keyFile)).toBe(false);
        expect(fs.existsSync(options.configFile)).toBe(false);
      } finally {
        stdio.restore();
        exit.mockRestore();
        logSpy.mockRestore();
        runOnlineBootstrapMock.mockReset();
      }
    },
  );

  test("a server that does not start leaves no invitation printed", async () => {
    const { input, options } = onlineFixture();
    const tokenFile = path.join(path.dirname(input), "wake.token");
    fs.writeFileSync(tokenFile, "wake-token\n");
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    runOnlineBootstrapMock.mockRejectedValue(
      new ConnectionError("the server is not up", "transport"),
    );
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const exit = captureProcessExit();
    try {
      await expect(
        inviteHandler(provisionedInviteArgv(options, input, tokenFile)),
      ).rejects.toThrow("exit:69");
      expect(logSpy).not.toHaveBeenCalled();
    } finally {
      exit.mockRestore();
      logSpy.mockRestore();
      runOnlineBootstrapMock.mockReset();
    }
  });

  test("over webrtc, the invitation still waits for the coordination server's answer", async () => {
    const { input, options } = onlineFixture();
    const tokenFile = path.join(path.dirname(input), "wake.token");
    fs.writeFileSync(tokenFile, "wake-token\n");
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    runOnlineBootstrapMock.mockImplementation(async (params) => {
      await params.issueInvitation?.();
      expect(params.onSignalingRegistered).toBeDefined();
      return { outcome: "completed" };
    });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const exit = captureProcessExit();
    try {
      await inviteHandler({
        ...provisionedInviteArgv(options, input, tokenFile),
        args: ["wss://peers.example.org/psi", input],
      });
      expect(exit).not.toHaveBeenCalled();
      expect(logSpy).not.toHaveBeenCalled();
    } finally {
      exit.mockRestore();
      logSpy.mockRestore();
      runOnlineBootstrapMock.mockReset();
    }
  });

  test("a readable bearer file reaches the wake call read and the saved connection as the reference, and the invitation is printed once the server is up", async () => {
    const { input, options } = onlineFixture();
    const tokenFile = path.join(path.dirname(input), "wake.token");
    fs.writeFileSync(tokenFile, "wake-token\n");
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    const printed: string[] = [];
    let printedBeforeServerUp: number | undefined;
    runOnlineBootstrapMock.mockImplementation(async (params) => {
      printedBeforeServerUp = printed.length;
      await params.issueInvitation?.();
      return { outcome: "completed" };
    });
    const logSpy = vi.spyOn(console, "log").mockImplementation((...args) => {
      printed.push(args.map(String).join(" "));
    });
    const exit = captureProcessExit();
    try {
      await inviteHandler(provisionedInviteArgv(options, input, tokenFile));
      expect(exit).not.toHaveBeenCalled();
      expect(printedBeforeServerUp).toBe(0);
      expect(printed).toHaveLength(1);
      expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
      const passed = runOnlineBootstrapMock.mock.calls[0][0];
      expect(passed.provision).toEqual({
        host: "wake.example.org",
        path: "/start",
        auth: { bearer: "wake-token" },
      });
      if (passed.connection.channel !== "sftp")
        throw new Error("expected sftp");
      expect(passed.connection.server.provision?.auth).toEqual({
        bearer: `@${tokenFile}`,
      });
    } finally {
      exit.mockRestore();
      logSpy.mockRestore();
      runOnlineBootstrapMock.mockReset();
    }
  });
});

describe("handler: an @path connection credential on an online invite", () => {
  function credentialInviteArgv(
    options: CommonBootstrapOptions,
    input: string,
    url: string,
    flags: Record<string, string>,
  ): Arguments {
    return {
      _: [],
      $0: "alcove",
      identity: "Agency A",
      args: [url, input],
      "config-file": options.configFile,
      "key-file": options.keyFile,
      "log-level": "silent",
      record: false,
      ...flags,
    } as unknown as Arguments;
  }

  test.each([
    ["server-password", "missing"],
    ["server-password", "empty"],
    ["server-private-key", "missing"],
    ["server-private-key-passphrase", "empty"],
  ])(
    "a %s file that is %s exits 64 naming it, before the invitation is printed",
    async (flag, kind) => {
      const { input, options } = onlineFixture();
      const secretFile = path.join(path.dirname(input), "credential.secret");
      if (kind === "empty") fs.writeFileSync(secretFile, "");
      const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
      runOnlineBootstrapMock.mockResolvedValue({
        outcome: "completed",
        configWriteError: undefined,
      });
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      const exit = captureProcessExit();
      const stdio = captureStdio();
      try {
        await expect(
          inviteHandler(
            credentialInviteArgv(options, input, "sftp://host/drop", {
              // A passphrase is refused without a key to decrypt.
              ...(flag === "server-private-key-passphrase"
                ? { "server-private-key": "literal-key" }
                : {}),
              [flag]: `@${secretFile}`,
              "log-level": "error",
            }),
          ),
        ).rejects.toThrow("exit:64");
        expect(exit).toHaveBeenCalledWith(64);
        expect(stdio.stderrWrites.join("")).toContain(
          kind === "empty"
            ? "credential.secret in the SFTP "
            : "there is no file at the path given for the SFTP ",
        );
        expect(logSpy).not.toHaveBeenCalled();
        expect(stdio.stdoutWrites.join("")).toBe("");
        expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
        expect(fs.existsSync(options.keyFile)).toBe(false);
        expect(fs.existsSync(options.configFile)).toBe(false);
      } finally {
        stdio.restore();
        exit.mockRestore();
        logSpy.mockRestore();
        runOnlineBootstrapMock.mockReset();
      }
    },
  );

  test.skipIf(process.platform === "win32")(
    "a password reference in a Windows drive form the saved configuration could not keep exits 64 naming the flag, before the invitation is printed",
    async () => {
      const { input, options } = onlineFixture();
      const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      const exit = captureProcessExit();
      const stdio = captureStdio();
      const previous = process.cwd();
      process.chdir(path.dirname(options.configFile));
      try {
        await expect(
          inviteHandler(
            credentialInviteArgv(options, input, "sftp://host/drop", {
              "server-password": "@C:\\pw",
              "log-level": "error",
            }),
          ),
        ).rejects.toThrow("exit:64");
        expect(stdio.stderrWrites.join("")).toContain(
          "--server-password is @C:\\pw, ",
        );
        expect(stdio.stderrWrites.join("")).toContain("Nothing was written.");
        expect(logSpy).not.toHaveBeenCalled();
        expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
        expect(fs.existsSync(options.keyFile)).toBe(false);
        expect(fs.existsSync(options.configFile)).toBe(false);
      } finally {
        process.chdir(previous);
        stdio.restore();
        exit.mockRestore();
        logSpy.mockRestore();
        runOnlineBootstrapMock.mockReset();
      }
    },
  );

  test("a readable password file is read once, held aside, and the saved connection keeps the reference", async () => {
    const { input, options } = onlineFixture();
    const passwordFile = path.join(path.dirname(input), "server.password");
    fs.writeFileSync(passwordFile, "file-password\n");
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    runOnlineBootstrapMock.mockImplementation(announceAndComplete);
    const printed: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...args) => {
      printed.push(args.map(String).join(" "));
    });
    const exit = captureProcessExit();
    try {
      await inviteHandler(
        credentialInviteArgv(options, input, "sftp://host/drop", {
          "server-password": `@${passwordFile}`,
        }),
      );
      expect(exit).not.toHaveBeenCalled();
      expect(printed).toHaveLength(1);
      const passed = runOnlineBootstrapMock.mock.calls[0][0];
      expect(passed.credentials).toEqual({ password: "file-password" });
      if (passed.connection.channel !== "sftp")
        throw new Error("expected sftp");
      expect(passed.connection.server.password).toBe(`@${passwordFile}`);
    } finally {
      exit.mockRestore();
      logSpy.mockRestore();
      runOnlineBootstrapMock.mockReset();
    }
  });

  test("a literal password is passed through as the value read", async () => {
    const { input, options } = onlineFixture();
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    runOnlineBootstrapMock.mockResolvedValue({
      outcome: "completed",
      configWriteError: undefined,
    });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const exit = captureProcessExit();
    try {
      await inviteHandler(
        credentialInviteArgv(options, input, "sftp://host/drop", {
          "server-password": "literal-password",
        }),
      );
      expect(exit).not.toHaveBeenCalled();
      const passed = runOnlineBootstrapMock.mock.calls[0][0];
      expect(passed.credentials).toEqual({ password: "literal-password" });
      if (passed.connection.channel !== "sftp")
        throw new Error("expected sftp");
      expect(passed.connection.server.password).toBe("literal-password");
    } finally {
      exit.mockRestore();
      logSpy.mockRestore();
      runOnlineBootstrapMock.mockReset();
    }
  });

  test("a webrtc invitation, which drops the credential flag, reads no file", async () => {
    const { input, options } = onlineFixture();
    const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
    runOnlineBootstrapMock.mockResolvedValue({
      outcome: "completed",
      configWriteError: undefined,
    });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const exit = captureProcessExit();
    try {
      await inviteHandler(
        credentialInviteArgv(options, input, "wss://peers.example.org/psi", {
          "server-password": `@${path.join(path.dirname(input), "absent")}`,
        }),
      );
      expect(exit).not.toHaveBeenCalled();
      expect(runOnlineBootstrapMock.mock.calls[0][0].credentials).toEqual({});
    } finally {
      exit.mockRestore();
      logSpy.mockRestore();
      runOnlineBootstrapMock.mockReset();
    }
  });
});

// --- offline, from a configuration: one read, refusals in a fixed order ------

/** Writes `document` as a configuration in a new folder and gives its options. */
function optionsForConfigDocument(
  document: Record<string, unknown>,
): CommonBootstrapOptions {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-order-"));
  tmpDirs.push(dir);
  const configFile = path.join(dir, "alcove.yaml");
  fs.writeFileSync(configFile, YAML.stringify(document));
  return testOptions({ configFile, keyFile: path.join(dir, ".alcove.key") });
}

const BAD_BLOCKS = {
  linkageTerms: { linkage_terms: { version: 7 } },
  keyStore: { key_store: { type: "none-such" } },
  signing: { signing: { mode: "none-such" } },
  absentIdentity: {
    signing: { mode: "certificate", identity_file: "absent-identity.json" },
  },
  driveIdentity: {
    signing: { mode: "certificate", identity_file: "C:\\identity.json" },
  },
  webrtc: {
    connection: { channel: "webrtc", server: { host: "h", port: "x" } },
  },
  provisionedSftp: {
    connection: {
      channel: "sftp",
      server: { username: "a", provision: { mode: "none-such" } },
    },
  },
  splitFiledrop: {
    connection: {
      channel: "filedrop",
      inbound_path: "/mnt/in",
      outbound_path: "/mnt/out",
    },
  },
} as const;

const REFUSALS = {
  linkageTerms: /has invalid linkage_terms: /,
  keyStore: /has an invalid key_store block: key_store/,
  signing: /has an invalid signing block: signing/,
  absentIdentity: /absent-identity\.json/,
  driveIdentity: /signing\.identity_file/,
  webrtc: /has an invalid webrtc connection block: connection/,
  provisionedSftp: /has an invalid sftp connection block: connection/,
  splitFiledrop: /has an invalid filedrop connection block: connection/,
} as const;

test.each([
  ["linkageTerms", "keyStore"],
  ["linkageTerms", "signing"],
  ["linkageTerms", "webrtc"],
  ["keyStore", "signing"],
  ["keyStore", "webrtc"],
  ["signing", "webrtc"],
  ["signing", "provisionedSftp"],
  ["signing", "splitFiledrop"],
  ["webrtc", "absentIdentity"],
  ["provisionedSftp", "absentIdentity"],
  ["absentIdentity", "splitFiledrop"],
] as const)(
  "validateInvite: a configuration whose %s and %s are both bad is refused for the first",
  async (first, second) => {
    await expect(
      validateInvite({
        resolved: { mode: "offline" },
        options: optionsForConfigDocument({
          linkage_terms: defaultTerms(),
          ...BAD_BLOCKS[second],
          ...BAD_BLOCKS[first],
        }),
        acceptTimeout: 900,
        log: silentLog,
      }),
    ).rejects.toThrow(REFUSALS[first]);
  },
);

// A drive path is refused by its form only where the system has no drives.
test.skipIf(process.platform === "win32")(
  "validateInvite: a signing identity path this system cannot read is refused before a bad connection",
  async () => {
    await expect(
      validateInvite({
        resolved: { mode: "offline" },
        options: optionsForConfigDocument({
          linkage_terms: defaultTerms(),
          ...BAD_BLOCKS.driveIdentity,
          ...BAD_BLOCKS.webrtc,
        }),
        acceptTimeout: 900,
        log: silentLog,
      }),
    ).rejects.toThrow(REFUSALS.driveIdentity);
  },
);

test.each([
  ["webrtc", { channel: "webrtc", server: { host: "peers.example.org" } }],
  [
    "sftp",
    {
      channel: "sftp",
      server: { host: "sftp.example.org", path: "/drop", username: "a" },
    },
  ],
  ["filedrop", { channel: "filedrop", path: "/mnt/share" }],
])(
  "validateInvite: an invite from a %s configuration reads the file once",
  async (_channel, connection) => {
    const options = optionsForConfigDocument({
      connection,
      linkage_terms: defaultTerms(),
    });
    const readSpy = vi.spyOn(fs, "readFileSync");
    try {
      await validateInvite({
        resolved: { mode: "offline" },
        options,
        acceptTimeout: 900,
        log: silentLog,
      });
      expect(
        readSpy.mock.calls.filter(([file]) => file === options.configFile),
      ).toHaveLength(1);
    } finally {
      readSpy.mockRestore();
    }
  },
);

// --- the order of the endpoint notices ---------------------------------------

test.each([
  {
    mode: "online",
    resolved: (input: string) => ({
      mode: "online" as const,
      url: platformFileUrl("/mnt/share"),
      input,
    }),
    document: undefined,
    expected: [
      "--sftp-relay applies",
      "--outbound-folder-name applies",
      "the invitation names the shared folder",
    ],
  },
  {
    mode: "offline from a configuration",
    resolved: () => ({ mode: "offline" as const }),
    document: { connection: { channel: "filedrop", path: "/mnt/share" } },
    expected: [
      "--sftp-relay applies",
      "--outbound-folder-name applies",
      "the invitation names the shared folder",
    ],
  },
  {
    mode: "offline from the input",
    resolved: (input: string) => ({ mode: "offline" as const, input }),
    document: undefined,
    expected: ["--outbound-folder-name applies", "--sftp-relay applies"],
  },
])(
  "validateInvite: $mode, the relay and folder notices keep their order",
  async ({ resolved, document, expected }) => {
    const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-notices-"));
    tmpDirs.push(dir);
    const log = getLogger(`invite-notice-order-test-${optionsCounter++}`);
    log.setLevel("silent");
    const infoSpy = vi.spyOn(log, "info");
    await validateInvite({
      resolved: resolved(writeCsv(dir, "first_name,last_name,dob,ssn")),
      options:
        document === undefined
          ? testOptions()
          : optionsForConfigDocument({
              ...document,
              linkage_terms: defaultTerms(),
            }),
      acceptTimeout: 900,
      folderNames: { outboundFolderName: "out" },
      sftpRelay: "wss://sftp-relay.example.org/sftp",
      log,
    });
    const infos = infoSpy.mock.calls.map((call) => String(call[0]));
    const starts = [
      "--sftp-relay applies",
      "--outbound-folder-name applies",
      "the invitation names the shared folder",
    ];
    expect(
      infos.flatMap(
        (line) => starts.find((start) => line.startsWith(start)) ?? [],
      ),
    ).toEqual(expected);
  },
);
