import fs from "node:fs";
import fsPromises from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";
import YAML from "yaml";
import { endpointFromConnection } from "@alcove/core/config/endpointProducer";
import {
  LOW_POLLING_FREQUENCY_WARN_MS,
  safeParseConnectionConfig,
  SHARED_SECRET_REGEX,
  generateSharedSecret,
} from "@alcove/connection-settings/connection";
import { parseExchangeSpec } from "@alcove/core/config/exchangeSpec";
import {
  inferMetadata,
  inferMetadataForEveryColumn,
} from "@alcove/linkage-terms/metadata";
import { DEFAULT_FILEDROP_POLLING_FREQUENCY_MS } from "@alcove/connection-settings/waitDefaults";
import { COUNT_ONLY_DECLARED_STRATEGY_STATEMENT } from "@alcove/core/consent/consentFacts";
import { summarizeInvitation } from "@alcove/core/consent/invitationSummary";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import {
  ConnectionError,
  InternalConsistencyError,
  PeerAbortError,
  RoundSetLimitError,
  UsageError,
} from "@alcove/errors/errors";
import { inferDateInputFormatFromSource } from "@alcove/standardization/inferDateInputFormat";
import { deriveHistoryVerifier } from "@alcove/core/rotationHistory";
import {
  getDiagnosticSink,
  getLogger,
  setDiagnosticSink,
} from "@alcove/untrusted-text/logger";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { redactUrlCredentials } from "@alcove/connection-settings/urlComponents";
import { CsvRowParseError, CSV_LINE_BYTE_CEILING } from "@alcove/csv/file";
import { minimalPreparedExchange } from "@alcove/core/testing/minimalExchange";
import { INFER_DATE_SCAN_CAP } from "@alcove/standardization/date";
import { operatorSuppliedSpans } from "@alcove/untrusted-text/operatorSuppliedText";
import type {
  ConnectionConfig,
  SFTPConnectionConfig,
  WebRTCConnectionConfig,
} from "@alcove/connection-settings/connection";
import type { ConnectionEndpoint } from "@alcove/core/config/invitation";

import { saveConfig } from "../../src/config";
import { checkFiledropDirectory } from "../../src/connection/localFSClient";
import { brokerLocationFromConnection } from "../../src/connection/webrtc/weriftPeer";
import {
  connectionFromURL,
  inviterConnectionFromURL,
  looksLikeUrl,
  type RunnableConnectionConfig,
} from "../../src/connectionFromUrl";
import {
  parentThroughLink,
  platformAbsolutePath,
  platformFileUrl,
} from "../platformPaths";
import {
  diffConnectionAgainstTarget,
  namesKeptSftpServer,
} from "../../src/reconcile";
import {
  connectionOverridesFrom,
  parseCommonBootstrapArgs,
  warnLowPollingFrequency,
  warnOptionsOverridesIgnoredOffline,
  warnServerOverridesIgnoredOffline,
  warnUnsupportedFileSyncFlags,
  warnUnsupportedWebRTCServerFlags,
} from "../../src/optionDefinitions";
import {
  buildDataSpec,
  metadataListingColumns,
  parseLinkageStrategyFlag,
} from "../../src/dataSpec";
import { loadInputRows, warnSanitizedColumns } from "../../src/inputRows";
import {
  invitationRequiresRetainedFiles,
  withInvitationRetainMode,
} from "@alcove/core/config/invitationFileHandling";
import {
  applyEndpointSplitDirectories,
  isNetworkFolderPath,
  connectionFromEndpoint,
  endpointFoldersRefusal,
  retainModeFlagsOverridden,
  withEndpointSftpRelay,
} from "../../src/invitationEndpoint";
import {
  logOnlineBootstrapOutcome,
  runOnlineBootstrap,
} from "../../src/onlineBootstrap";
import {
  linkageStrategyNote,
  singlePassDisclosureNotice,
} from "../../src/linkageStrategyNote";
import { markNoHealSaveFailure } from "../../src/protocol";
import type { KeyStore } from "../../src/keyStore";
import { openInputSource } from "../../src/util/dataIo";
import { promptConfirm } from "../../src/util/prompt";
import {
  exitCodeForError,
  InputNotFoundError,
  renderFailureForOperator,
  runOrExit,
  withExitCode,
} from "../../src/util/exit";
import { MAX_TIMEOUT_SECONDS } from "../../src/util/flags";
import { openEventStream } from "../../src/eventStream";
import { assertFirstRoundFits } from "../../src/firstRoundFits";
import { configAppearedLateStepShown } from "../../src/failureRemedy";
import {
  assertHostKeyTrustCanBeEstablished,
  establishHostKeyTrust,
} from "../../src/hostKeyTrust";
import { runProtocol } from "../../src/protocol";
import { preflightRun } from "../../src/run/prepare";
import { undeclaredColumnsNotice } from "../../src/run/notices";
import type { RunProtocolOptions } from "../../src/protocol";
import { captureFd3 } from "../eventStreamTestSupport";
import { streamOf, ttyStream, withStdin } from "../stdinStream";
import { captureProcessExit } from "../exitCapture";

const VAULT_SECRET =
  "the Vault secret secret/alcove/agency-b at https://vault.example.org:8200";

/** A Vault store as far as the bootstrap reads one before runProtocol. */
function vaultStoreStub(): KeyStore {
  const store = {
    kind: "vault",
    location: VAULT_SECRET,
    preflight: () => store,
  } as unknown as KeyStore;
  return store;
}

// runOnlineBootstrap's config-persistence tests below drive its wiring without
// opening a connection: runProtocol is mocked so each test chooses whether the
// handshake "succeeds" (the mock invokes writeConfig) before it resolves or
// rejects. saveConfig is left real, so the assertions check the actual file.
// The preflight that raises the undeclared-columns notice stays real,
// spy-wrapped so the ordering test below can place it against the host-key step.
vi.mock("../../src/protocol", async (importActual) => {
  const actual = await importActual<typeof import("../../src/protocol")>();
  return {
    runProtocol: vi.fn(),
    markNoHealSaveFailure: actual.markNoHealSaveFailure,
    isNoHealSaveFailure: actual.isNoHealSaveFailure,
  };
});
vi.mock("../../src/run/prepare", async (importActual) => {
  const actual = await importActual<typeof import("../../src/run/prepare")>();
  return { ...actual, preflightRun: vi.fn(actual.preflightRun) };
});

// The event-stream module stays REAL -- the preflight and the emitter it builds
// are what the fd-3 tests below exercise -- with openEventStream wrapped in a spy
// so one test can compare the emitter it returned against the object the
// bootstrap then handed runProtocol.
vi.mock("../../src/eventStream", async (importActual) => {
  const actual = await importActual<typeof import("../../src/eventStream")>();
  return { ...actual, openEventStream: vi.fn(actual.openEventStream) };
});

// The first-round size check is spy-WRAPPED so the ordering test below can
// plant its refusal, which reaching the real bound would take millions of rows
// to raise.
vi.mock("../../src/firstRoundFits", async (importActual) => {
  const actual =
    await importActual<typeof import("../../src/firstRoundFits")>();
  return {
    ...actual,
    assertFirstRoundFits: vi.fn(actual.assertFirstRoundFits),
  };
});

// The first-use host-key step is spy-WRAPPED for the same reason: the ordering
// test below needs to observe whether the bootstrap reached it, while every
// other test keeps running the real one -- a no-op on the pinned connections
// they supply.
vi.mock("../../src/hostKeyTrust", async (importActual) => {
  const actual = await importActual<typeof import("../../src/hostKeyTrust")>();
  return {
    ...actual,
    assertHostKeyTrustCanBeEstablished: vi.fn(
      actual.assertHostKeyTrustCanBeEstablished,
    ),
    establishHostKeyTrust: vi.fn(actual.establishHostKeyTrust),
  };
});

// The payload-column confirmation's prompt is spy-WRAPPED so a test can answer
// it; every other test never reaches it.
vi.mock("../../src/util/prompt", async (importActual) => {
  const actual = await importActual<typeof import("../../src/util/prompt")>();
  return { ...actual, promptConfirm: vi.fn(actual.promptConfirm) };
});

// runOrExit creates its error logger by name; silence that name so the
// error-path tests below don't print to the console.
getLogger("bootstrap-test").setLevel("silent");

// A persistence the bootstrap loses without losing the exchange moves the REAL
// process.exitCode (that is the contract an unattended supervisor reads), so
// every test here is fenced: the value is snapshotted before each test and put
// back after, and a test that expects a loss asserts the code in its own body,
// before this fires.
let exitCodeBeforeTest: typeof process.exitCode;

beforeEach(() => {
  exitCodeBeforeTest = process.exitCode;
});

afterEach(() => {
  process.exitCode = exitCodeBeforeTest;
});

// --- looksLikeUrl ------------------------------------------------------------

describe("looksLikeUrl", () => {
  test("supported transport schemes are URLs", () => {
    expect(looksLikeUrl("sftp://host/path")).toBe(true);
    expect(looksLikeUrl("ssh://host/path")).toBe(true);
    expect(looksLikeUrl("ws://host/path")).toBe(true);
    expect(looksLikeUrl("wss://host/path")).toBe(true);
    expect(looksLikeUrl("file:///mnt/share")).toBe(true);
  });

  test("files, invitations, and other schemes are not URLs", () => {
    expect(looksLikeUrl("input.csv")).toBe(false);
    expect(looksLikeUrl("./data/input.csv")).toBe(false);
    expect(looksLikeUrl("@invitation.txt")).toBe(false);
    // A base64url invitation, including one beginning with '-'.
    expect(looksLikeUrl("-eyJ2ZXJzaW9uIjoiMSJ9abc")).toBe(false);
    // A Windows drive path must not be mistaken for a URL with scheme "c:".
    expect(looksLikeUrl("C:\\data\\input.csv")).toBe(false);
    expect(looksLikeUrl("https://example.org")).toBe(false);
  });
});

// --- connectionFromURL -------------------------------------------------------

describe("connectionFromURL", () => {
  test("sftp URL maps to an sftp connection", () => {
    const conn = connectionFromURL(new URL("sftp://alice@host:2222/drop"), {});
    expect(conn.channel).toBe("sftp");
    if (conn.channel !== "sftp") return;
    expect(conn.server.host).toBe("host");
    expect(conn.server.port).toBe(2222);
    expect(conn.server.username).toBe("alice");
  });

  test("file URL maps to a filedrop connection", () => {
    const conn = connectionFromURL(platformFileUrl("/mnt/share/drop"), {});
    expect(conn.channel).toBe("filedrop");
    if (conn.channel !== "filedrop") return;
    expect(conn.path).toBe(platformAbsolutePath("/mnt/share/drop"));
  });

  test("a file URL naming no local directory is a usage error", () => {
    // Node maps a file:// URL to a path per platform: a drive-less pathname
    // names no Windows path, and a percent-encoded separator is refused
    // everywhere. The operator typed the URL either way, so the refusal is a
    // usage error naming it rather than an internal failure.
    const url = new URL(
      process.platform === "win32" ? "file:///mnt/share/drop" : "file:///a%2Fb",
    );
    expect(() => connectionFromURL(url, {})).toThrow(UsageError);
    expect(() => connectionFromURL(url, {})).toThrow(/names no directory/);
  });

  test("a webrtc (ws) URL is a usage error", () => {
    // The CLI runs a webrtc exchange, but only from a saved connection: a URL
    // has neither the role each party registers under nor an endpoint an
    // invitation could hand the partner. The refusal names the command that does
    // run one rather than reporting the channel as unsupported.
    expect(() => connectionFromURL(new URL("ws://host/path"), {})).toThrow(
      UsageError,
    );
    expect(() => connectionFromURL(new URL("ws://host/path"), {})).toThrow(
      "alcove exchange",
    );
  });

  test("a bare-host sftp URL leaves the path unset", () => {
    for (const raw of ["sftp://host", "sftp://host/"]) {
      const conn = connectionFromURL(new URL(raw), {});
      expect(conn.channel).toBe("sftp");
      if (conn.channel !== "sftp") return;
      // A trailing "/" must not be pinned as the remote path; the server's default
      // working directory is used instead.
      expect(conn.server.path).toBeUndefined();
    }
  });

  test("an sftp URL with no host is a usage error", () => {
    expect(() => connectionFromURL(new URL("sftp:///drop"), {})).toThrow(
      UsageError,
    );
    expect(() => connectionFromURL(new URL("sftp:///drop"), {})).toThrow(
      /must include a host/,
    );
  });

  test("decodes a percent-encoded path", () => {
    const conn = connectionFromURL(new URL("sftp://host/my%20drop"), {});
    expect(conn.channel).toBe("sftp");
    if (conn.channel !== "sftp") return;
    // The live SFTP layer opens the path literally, so it must be stored decoded:
    // "/my drop", not the raw "/my%20drop" the URL parser keeps.
    expect(conn.server.path).toBe("/my drop");
  });

  test("decodes percent-encoded credentials", () => {
    const conn = connectionFromURL(
      new URL("sftp://us%20er:p%20w@host/drop"),
      {},
    );
    expect(conn.channel).toBe("sftp");
    if (conn.channel !== "sftp") return;
    expect(conn.server.username).toBe("us er");
    expect(conn.server.password).toBe("p w");
  });

  test("decodes a percent-encoded host", () => {
    // sftp:// is a non-special scheme, so the WHATWG parser keeps the host opaque
    // and percent-encoded (an internationalized domain becomes UTF-8 escapes);
    // ssh2 needs the literal host, so it is decoded like the other components.
    const conn = connectionFromURL(new URL("sftp://h%C3%A9st/drop"), {});
    expect(conn.channel).toBe("sftp");
    if (conn.channel !== "sftp") return;
    expect(conn.server.host).toBe("h\u00e9st");
  });

  test("refuses a host that decodes to something other than a bare address", () => {
    expect(() =>
      connectionFromURL(new URL("sftp://my%20server/drop"), {}),
    ).toThrow(UsageError);
  });

  test("an encoded slash in the path is a usage error", () => {
    // Each segment is decoded on its own and may not decode to "/", so an
    // encoded slash cannot add a level or join dot-dot segments the WHATWG
    // parser would otherwise have collapsed.
    for (const url of ["sftp://host/drop%2Fsub", "sftp://host/%2e%2e%2fetc"])
      expect(() => connectionFromURL(new URL(url), {})).toThrow(
        /encoded slash/,
      );
  });

  test("a malformed percent-escape is a redacted usage error", () => {
    // A lone `%` makes decodeURIComponent throw a URIError; it must show up as a
    // UsageError, not an unhandled error.
    expect(() => connectionFromURL(new URL("sftp://host/bad%"), {})).toThrow(
      UsageError,
    );
    // When the malformed component is the password, the message must route through
    // redactUrlCredentials so the secret is never echoed.
    let message = "";
    try {
      connectionFromURL(new URL("sftp://user:secret%@host/drop"), {});
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/malformed percent-encoding/);
    expect(message).not.toContain("secret");
  });

  test("and diffConnectionAgainstTarget agree on an encoded URL", () => {
    // A pre-existing config holds decoded values (a hand-authored alcove.yaml, or
    // a config the decoded builder saved earlier); the accept URL has the same
    // drop percent-encoded. Because the builder decodes, the reconcile compares
    // decoded-vs-decoded and reports a clean match -- no false conflict, and
    // nothing the one-time live exchange (which uses this same target) contradicts.
    const target = connectionFromURL(
      new URL("sftp://us%20er:p%20w@h%C3%A9st/my%20drop"),
      {},
    );
    const existing: SFTPConnectionConfig = {
      channel: "sftp",
      server: {
        host: "h\u00e9st",
        path: "/my drop",
        username: "us er",
        password: "p w",
      },
    };
    const { conflicts, warnings } = diffConnectionAgainstTarget(
      existing,
      target,
    );
    expect(conflicts).toEqual([]);
    expect(warnings).toEqual([]);
  });
});

describe("namesKeptSftpServer", () => {
  const sftp = (host: string, port?: number): SFTPConnectionConfig => ({
    channel: "sftp",
    server: { host, ...(port !== undefined && { port }) },
  });

  test.each([
    { case: "one host and port", kept: sftp("h", 2222), same: true },
    { case: "a host in another case", kept: sftp("H", 2222), same: true },
    { case: "another host", kept: sftp("other", 2222), same: false },
    { case: "another port", kept: sftp("h", 2223), same: false },
    { case: "no port", kept: sftp("h"), same: false },
    {
      case: "a shared folder",
      kept: { channel: "filedrop" as const, path: "/h" },
      same: false,
    },
  ])("$case: $same", ({ kept, same }) => {
    expect(namesKeptSftpServer(kept, sftp("h", 2222))).toBe(same);
  });

  test("a port left out is 22", () => {
    expect(namesKeptSftpServer(sftp("h"), sftp("h", 22))).toBe(true);
    expect(namesKeptSftpServer(sftp("h", 22), sftp("h"))).toBe(true);
  });
});

describe("diffConnectionAgainstTarget", () => {
  test("a differing private-key passphrase warns name-only", () => {
    // The passphrase is a reconcilable override (via connectionOverridesFrom), so
    // a change against a reused config gets the same name-only advisory as its
    // sibling credentials -- never echoing the secret value.
    const target = connectionFromURL(new URL("sftp://host/drop"), {
      server: { privateKey: "@key.pem", privateKeyPassphrase: "@new-pass.txt" },
    });
    const existing: SFTPConnectionConfig = {
      channel: "sftp",
      server: {
        host: "host",
        path: "/drop",
        privateKey: "@key.pem",
        privateKeyPassphrase: "@old-pass.txt",
      },
    };
    const { conflicts, warnings } = diffConnectionAgainstTarget(
      existing,
      target,
    );
    expect(conflicts).toEqual([]);
    expect(warnings).toContain(
      "private key passphrase: differs from the saved value",
    );
    // The advisory names the field only; neither passphrase reference is echoed.
    expect(warnings.join("\n")).not.toContain("new-pass.txt");
    expect(warnings.join("\n")).not.toContain("old-pass.txt");
  });

  test("a differing keyboard-interactive setting warns", () => {
    // keyboard_interactive is a reconcilable override (via connectionOverridesFrom)
    // and a non-secret boolean, so it is compared like the sibling credentials but
    // echoes its values (like port), not name-only. connectionFromURL applies the
    // --server-keyboard-interactive override into the target.
    const target = connectionFromURL(new URL("sftp://host/drop"), {
      server: { password: "@pw.txt", keyboardInteractive: true },
    });
    const existing: SFTPConnectionConfig = {
      channel: "sftp",
      server: { host: "host", path: "/drop", password: "@pw.txt" },
    };
    const { conflicts, warnings } = diffConnectionAgainstTarget(
      existing,
      target,
    );
    expect(conflicts).toEqual([]);
    expect(warnings.some((w) => w.startsWith("keyboard-interactive:"))).toBe(
      true,
    );
  });
});

// --- connectionFromURL + --outbound-path (split directories) -----------------

describe("connectionFromURL", () => {
  test("--outbound-path splits an sftp URL path into inbound/outbound", () => {
    const target = connectionFromURL(new URL("sftp://host/drop-in"), {
      options: { retainFiles: true },
      server: { outboundPath: "/drop-out" },
    });
    expect(target.channel).toBe("sftp");
    if (target.channel !== "sftp") return;
    expect(target.server.inboundPath).toBe("/drop-in");
    expect(target.server.outboundPath).toBe("/drop-out");
    expect(target.server.path).toBeUndefined();
  });

  test("--outbound-path splits a filedrop URL directory", () => {
    const target = connectionFromURL(platformFileUrl("/mnt/share/in"), {
      options: { retainFiles: true },
      server: { outboundPath: platformAbsolutePath("/mnt/share/out") },
    });
    expect(target.channel).toBe("filedrop");
    if (target.channel !== "filedrop") return;
    expect(target.inboundPath).toBe(platformAbsolutePath("/mnt/share/in"));
    expect(target.outboundPath).toBe(platformAbsolutePath("/mnt/share/out"));
    expect(target.path).toBeUndefined();
  });
});

describe("diffConnectionAgainstTarget", () => {
  test("a matching split pair is no conflict", () => {
    const target: RunnableConnectionConfig = {
      channel: "sftp",
      server: { host: "host", inboundPath: "/in", outboundPath: "/out" },
    };
    const existing: SFTPConnectionConfig = {
      channel: "sftp",
      server: { host: "host", inboundPath: "/in", outboundPath: "/out" },
    };
    const { conflicts, warnings } = diffConnectionAgainstTarget(
      existing,
      target,
    );
    expect(conflicts).toEqual([]);
    expect(warnings).toEqual([]);
  });

  test("a differing split half conflicts on that field", () => {
    const target: RunnableConnectionConfig = {
      channel: "sftp",
      server: { host: "host", inboundPath: "/in", outboundPath: "/out" },
    };
    const existing: SFTPConnectionConfig = {
      channel: "sftp",
      server: { host: "host", inboundPath: "/in", outboundPath: "/elsewhere" },
    };
    const { conflicts } = diffConnectionAgainstTarget(existing, target);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].field).toBe("connection.server.outbound_path");
    // Delimited where they are composed: an accept URL's paths are the inviting
    // party's, and a saved config's were copied from that party's endpoint.
    expect(conflicts[0].existing).toBe('"/elsewhere"');
    expect(conflicts[0].incoming).toBe('"/out"');
  });

  test("a shared config against a split target conflicts on both halves, naming the shared path", () => {
    // A shared (single-path) config and a split target describe different
    // topologies; both halves conflict, and the unset existing side names the
    // single shared path the config actually holds rather than a bare "(unset)".
    const target: RunnableConnectionConfig = {
      channel: "filedrop",
      inboundPath: "/mnt/in",
      outboundPath: "/mnt/out",
    };
    const existing: ConnectionConfig = {
      channel: "filedrop",
      path: "/mnt/in",
    };
    const { conflicts } = diffConnectionAgainstTarget(existing, target);
    expect(conflicts.map((c) => c.field)).toEqual([
      "connection.inbound_path",
      "connection.outbound_path",
    ]);
    expect(
      conflicts.every((c) =>
        c.existing.includes('single shared path "/mnt/in"'),
      ),
    ).toBe(true);
  });

  test("a split config against a shared target names the split locator", () => {
    // The reverse cross-topology case: a saved split config reconciled against a
    // shared target (an accept without --outbound-path). The unset existing path
    // names the split pair the config holds rather than a bare "(unset)".
    const target: RunnableConnectionConfig = {
      channel: "filedrop",
      path: "/mnt/shared",
    };
    const existing: ConnectionConfig = {
      channel: "filedrop",
      inboundPath: "/mnt/in",
      outboundPath: "/mnt/out",
    };
    const { conflicts } = diffConnectionAgainstTarget(existing, target);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].field).toBe("connection.path");
    expect(conflicts[0].existing).toContain(
      'split inbound_path "/mnt/in", outbound_path "/mnt/out"',
    );
    expect(conflicts[0].incoming).toBe('"/mnt/shared"');
  });
});

// Each server-block override flag, paired with the option field that holds it,
// so the parametrized test below proves every one is named when set offline.
const OFFLINE_IGNORED_OVERRIDES: ReadonlyArray<{
  flag: string;
  option: Parameters<typeof warnServerOverridesIgnoredOffline>[0];
}> = [
  { flag: "--server-username", option: { serverUsername: "alice" } },
  { flag: "--server-password", option: { serverPassword: "hunter2" } },
  { flag: "--server-private-key", option: { serverPrivateKey: "@key.pem" } },
  {
    flag: "--server-private-key-passphrase",
    option: { serverPrivateKeyPassphrase: "@pass.txt" },
  },
  {
    flag: "--server-keyboard-interactive",
    option: { serverKeyboardInteractive: true },
  },
  { flag: "--server-port", option: { serverPort: 2222 } },
  { flag: "--outbound-path", option: { outboundPath: "/drop/out" } },
];

for (const { flag, option } of OFFLINE_IGNORED_OVERRIDES)
  test(`warnServerOverridesIgnoredOffline: warns naming ${flag} when set`, () => {
    const warnings: string[] = [];
    warnServerOverridesIgnoredOffline(option, {
      info: (m) => warnings.push(m),
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(flag);
    expect(warnings[0]).toContain("no effect on an offline invite/accept");
  });

describe("warnServerOverridesIgnoredOffline", () => {
  test("one warning names every set flag", () => {
    const warnings: string[] = [];
    warnServerOverridesIgnoredOffline(
      { serverUsername: "alice", serverPort: 2222, outboundPath: "/drop/out" },
      { info: (m) => warnings.push(m) },
    );
    // A single warning rather than one per flag, so the operator sees the whole
    // ignored set at once.
    expect(warnings).toEqual([
      "--server-username, --server-port, --outbound-path have no effect on " +
        "an offline invite/accept. Set them in the written configuration's " +
        "connection block before 'alcove exchange'.",
    ]);
  });

  test("stays silent when no override is set", () => {
    const warnings: string[] = [];
    warnServerOverridesIgnoredOffline({}, { info: (m) => warnings.push(m) });
    expect(warnings).toEqual([]);
  });

  test("--no-server-keyboard-interactive (false) is not reported as ignored", () => {
    // The gate is `=== true`, not `!== undefined`: the negated form arrives as
    // `false`, which equals the default (a no-op), so it must NOT be listed as an
    // ignored override. This pins that gate as an executable check rather than
    // only a code comment (a `!== undefined` regression would list it and fail).
    const warnings: string[] = [];
    warnServerOverridesIgnoredOffline(
      { serverKeyboardInteractive: false },
      { info: (m) => warnings.push(m) },
    );
    expect(warnings).toEqual([]);
  });
});

// Each connection-OPTIONS override flag, paired with the option field that
// holds it, so the parametrized test below proves every one is named when set
// offline. Covers both the SharedOptions timeouts/reconnect bound and the
// FileSyncOptions toggles -- the offline placeholder has no `options` block on
// any channel, so the warning is not gated by channel.
const OFFLINE_IGNORED_OPTIONS_OVERRIDES: ReadonlyArray<{
  flag: string;
  option: Parameters<typeof warnOptionsOverridesIgnoredOffline>[0];
}> = [
  { flag: "--connection-timeout", option: { connectionTimeout: 30 } },
  { flag: "--peer-timeout", option: { peerTimeout: 60 } },
  { flag: "--inactivity-timeout", option: { inactivityTimeout: 7200 } },
  { flag: "--polling-frequency", option: { pollingFrequencyMs: 100 } },
  { flag: "--max-reconnect-attempts", option: { maxReconnectAttempts: 5 } },
  { flag: "--lockless-rendezvous", option: { locklessRendezvous: true } },
  { flag: "--peer-id", option: { peerId: "party-a" } },
  { flag: "--timestamp-in-filename", option: { timestampInFilename: true } },
  { flag: "--retain-files", option: { retainFiles: true } },
];

for (const { flag, option } of OFFLINE_IGNORED_OPTIONS_OVERRIDES)
  test(`warnOptionsOverridesIgnoredOffline: warns naming ${flag} when set`, () => {
    const warnings: string[] = [];
    warnOptionsOverridesIgnoredOffline(option, {
      info: (m) => warnings.push(m),
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(flag);
    expect(warnings[0]).toContain("no effect on an offline invite/accept");
    // The remedy points at connection.options, distinct from the server-override
    // warning's "set the connection details in that block" remedy.
    expect(warnings[0]).toContain("connection.options");
  });

describe("warnOptionsOverridesIgnoredOffline", () => {
  test("one warning names every set flag", () => {
    const warnings: string[] = [];
    warnOptionsOverridesIgnoredOffline(
      { connectionTimeout: 30, retainFiles: true, peerId: "party-a" },
      { info: (m) => warnings.push(m) },
    );
    // A single warning rather than one per flag, so the operator sees the whole
    // ignored set at once.
    expect(warnings).toEqual([
      "--connection-timeout, --peer-id, --retain-files have no effect on an " +
        "offline invite/accept. Set them under connection.options in the " +
        "written configuration before 'alcove exchange'.",
    ]);
  });

  test("stays silent when no override is set", () => {
    const warnings: string[] = [];
    warnOptionsOverridesIgnoredOffline({}, { info: (m) => warnings.push(m) });
    expect(warnings).toEqual([]);
  });

  test("a negated boolean toggle (--no-*) does not warn", () => {
    // yargs sets the negated form (--no-retain-files etc.) to `false`, the default
    // a fresh placeholder already holds, so it is not an override that could have
    // done something: the toggles gate on `=== true`, not presence. Mirrors
    // warnUnsupportedFileSyncFlags's `=== true` gate on the same toggles.
    const warnings: string[] = [];
    warnOptionsOverridesIgnoredOffline(
      {
        locklessRendezvous: false,
        retainFiles: false,
        timestampInFilename: false,
      },
      { info: (m) => warnings.push(m) },
    );
    expect(warnings).toEqual([]);
  });
});

// --- connectionOverridesFrom (--polling-frequency) ---------------------------

describe("connectionOverridesFrom", () => {
  test("maps pollingFrequencyMs to the pollIntervalMs override verbatim", () => {
    // The parsed field is already in milliseconds, so it feeds the connection's
    // pollIntervalMs with no scaling (unlike peerTimeout, which is seconds * 1000).
    const overrides = connectionOverridesFrom({ pollingFrequencyMs: 100 });
    expect(overrides.options?.pollIntervalMs).toBe(100);
  });

  test("an absent --polling-frequency leaves pollIntervalMs unset", () => {
    const overrides = connectionOverridesFrom({});
    expect(overrides.options?.pollIntervalMs).toBeUndefined();
  });

  test("maps serverKeyboardInteractive into the server sub-group", () => {
    const overrides = connectionOverridesFrom({
      serverKeyboardInteractive: true,
    });
    expect(overrides.server?.keyboardInteractive).toBe(true);
  });
});

// --- warnLowPollingFrequency -------------------------------------------------

describe("warnLowPollingFrequency", () => {
  test("warns below the 1s threshold on sftp", () => {
    const warnings: string[] = [];
    warnLowPollingFrequency("sftp", 100, { info: (m) => warnings.push(m) });
    expect(warnings).toHaveLength(1);
    // Names the setting, echoes the operator's own value, and states the anti-flood risk.
    expect(warnings[0]).toContain("poll interval");
    expect(warnings[0]).toContain("100ms");
    expect(warnings[0]).toContain("anti-flood");
  });

  test("silent on filedrop, which has no server and a sub-second default", () => {
    const warnings: string[] = [];
    warnLowPollingFrequency("filedrop", 100, { info: (m) => warnings.push(m) });
    expect(warnings).toEqual([]);
    expect(DEFAULT_FILEDROP_POLLING_FREQUENCY_MS).toBeLessThan(
      LOW_POLLING_FREQUENCY_WARN_MS,
    );
  });

  test("silent at exactly the 1s threshold", () => {
    // The threshold is inclusive of "safe": exactly 1000ms does not warn, so a
    // conservative value emits nothing.
    const warnings: string[] = [];
    warnLowPollingFrequency("sftp", 1000, { info: (m) => warnings.push(m) });
    expect(warnings).toEqual([]);
  });

  test("silent above the threshold and when the flag is absent", () => {
    const warnings: string[] = [];
    warnLowPollingFrequency("sftp", 5000, { info: (m) => warnings.push(m) });
    warnLowPollingFrequency("sftp", undefined, {
      info: (m) => warnings.push(m),
    });
    expect(warnings).toEqual([]);
  });

  test("silent on a non-file-sync (or unresolved) channel even with a low value", () => {
    // The poll override is dropped off the file-sync channels, so the anti-flood
    // advisory would be misleading; warnUnsupportedFileSyncFlags reports it ignored
    // there instead. An undefined channel (unresolved URL scheme) no-ops the same way.
    const warnings: string[] = [];
    warnLowPollingFrequency("webrtc", 100, { info: (m) => warnings.push(m) });
    warnLowPollingFrequency(undefined, 100, { info: (m) => warnings.push(m) });
    expect(warnings).toEqual([]);
  });
});

// --- redactUrlCredentials ----------------------------------------------------

describe("redactUrlCredentials", () => {
  test("strips an embedded password and username", () => {
    const redacted = redactUrlCredentials(
      new URL("sftp://alice:s3cr3t@host:2222/drop"),
    );
    expect(redacted).not.toContain("s3cr3t");
    expect(redacted).not.toContain("alice");
    expect(redacted).toContain("host");
    expect(redacted).toContain("2222");
    expect(redacted).toContain("/drop");
  });

  test("a credential-free URL is unchanged", () => {
    const redacted = redactUrlCredentials(new URL("sftp://host:2222/drop"));
    expect(redacted).toBe("sftp://host:2222/drop");
  });
});

// --- runOrExit ---------------------------------------------------------------

describe("runOrExit", () => {
  test("a UsageError exits 64", async () => {
    const exit = captureProcessExit();
    await expect(
      runOrExit("bootstrap-test", async () => {
        throw new UsageError("bad usage");
      }),
    ).rejects.toThrow("exit:64");
    expect(exit).toHaveBeenCalledWith(64);
    exit.mockRestore();
  });

  test("a non-UsageError keeps its annotated exit code (not collapsed to 69)", async () => {
    const exit = captureProcessExit();
    await expect(
      runOrExit("bootstrap-test", async () => {
        // A distinctive code (not 69) proves the annotated rung is preserved, so
        // a missing input file keeps its own exit code instead of becoming 69.
        throw withExitCode(new Error("input file not found"), 66);
      }),
    ).rejects.toThrow("exit:66");
    expect(exit).toHaveBeenCalledWith(66);
    exit.mockRestore();
  });

  test("an error without an exitCode defaults to 69", async () => {
    const exit = captureProcessExit();
    await expect(
      runOrExit("bootstrap-test", async () => {
        throw new Error("transport failure");
      }),
    ).rejects.toThrow("exit:69");
    expect(exit).toHaveBeenCalledWith(69);
    exit.mockRestore();
  });

  test("a rejected body (e.g. a stdin/prompt error) ends the run with its code", async () => {
    const exit = captureProcessExit();
    // A readline rejection mid-prompt is just a rejected promise inside the body;
    // runOrExit maps it to an exit rather than letting it crash unhandled.
    await expect(
      runOrExit("bootstrap-test", async () => {
        await Promise.reject(new Error("stdin closed"));
      }),
    ).rejects.toThrow("exit:69");
    expect(exit).toHaveBeenCalledWith(69);
    exit.mockRestore();
  });
});

describe("parseCommonBootstrapArgs", () => {
  test("--server-provision credential files are read at parsing, the block keeping the references", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-provision-"));
    try {
      const passwordFile = path.join(dir, "wake.password");
      fs.writeFileSync(passwordFile, "wake-password\n");
      const parsed = parseCommonBootstrapArgs({
        _: [],
        $0: "alcove",
        "server-provision": "https://wake.example.org/start",
        "server-provision-username": "operator",
        "server-provision-password": `@${passwordFile}`,
      } as unknown as Arguments);
      expect(parsed.serverProvision?.auth).toEqual({
        username: "operator",
        password: `@${passwordFile}`,
      });
      expect(parsed.serverProvisionRead).toEqual({
        host: "wake.example.org",
        path: "/start",
        auth: { username: "operator", password: "wake-password" },
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test.each([
    ["missing", "cannot read the @-file reference"],
    ["empty", "resolved to an empty file"],
  ])(
    "a %s --server-provision-bearer file is a usage error at parsing",
    (kind, message) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-provision-"));
      try {
        const tokenFile = path.join(dir, "wake.token");
        if (kind === "empty") fs.writeFileSync(tokenFile, "\n");
        const parse = () =>
          parseCommonBootstrapArgs({
            _: [],
            $0: "alcove",
            "server-provision": "https://wake.example.org/start",
            "server-provision-bearer": `@${tokenFile}`,
          } as unknown as Arguments);
        expect(parse).toThrow(UsageError);
        expect(parse).toThrow(message);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  test.each([
    ["a space", "wake token"],
    ["a line break", "wake\ntoken"],
    ["a non-ASCII character", "wake-tok\u00e9n"],
  ])(
    "a --server-provision-bearer file holding %s is refused at parsing without its value",
    (_what, token) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-provision-"));
      try {
        const tokenFile = path.join(dir, "provision.txt");
        fs.writeFileSync(tokenFile, token);
        const error = parseError({
          "server-provision-bearer": `@${tokenFile}`,
        });
        expect(error).toBeInstanceOf(UsageError);
        expect(error.message).toContain("--server-provision-bearer");
        expect(String(error.stack)).not.toContain(token);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  test("a --server-provision-username holding a colon is refused at parsing without its value", () => {
    const error = parseError({
      "server-provision-username": "opera:tor",
      "server-provision-password": "wake-password",
    });
    expect(error).toBeInstanceOf(UsageError);
    expect(error.message).toContain("--server-provision-username");
    expect(String(error.stack)).not.toContain("opera:tor");
    expect(String(error.stack)).not.toContain("wake-password");
  });

  /** What parsing these credential flags beside `--server-provision` throws. */
  function parseError(credential: Record<string, string>): Error {
    try {
      parseCommonBootstrapArgs({
        _: [],
        $0: "alcove",
        "server-provision": "https://wake.example.org/start",
        ...credential,
      } as unknown as Arguments);
    } catch (error) {
      return error as Error;
    }
    throw new Error("expected the credential to be refused");
  }

  test("an unrecognized log-level is a usage error", () => {
    // Routed through runOrExit by the handlers, so a UsageError exits 64 via the
    // consistent error path rather than yargs's noisier top-level catch.
    expect(() =>
      parseCommonBootstrapArgs({
        _: [],
        $0: "alcove",
        "log-level": "bogus",
      } as unknown as Arguments),
    ).toThrow(UsageError);
  });

  test("a repeated number flag is a usage error naming the flag", () => {
    // yargs collects `--server-port 2222 --server-port 2223` into an array; the
    // shared singleValue accessor rejects it before the array reaches the
    // connection overrides as if it were a scalar port.
    expect(() =>
      parseCommonBootstrapArgs({
        _: [],
        $0: "alcove",
        "server-port": [2222, 2223],
      } as unknown as Arguments),
    ).toThrow(UsageError);
    expect(() =>
      parseCommonBootstrapArgs({
        _: [],
        $0: "alcove",
        "server-port": [2222, 2223],
      } as unknown as Arguments),
    ).toThrow("--server-port may be given only once");
  });

  test("a repeated string flag is a usage error naming the flag", () => {
    // A repeated --log-level reaches .toLowerCase(); rejecting the array first
    // avoids the raw TypeError that would otherwise show up as a confusing exit 69.
    expect(() =>
      parseCommonBootstrapArgs({
        _: [],
        $0: "alcove",
        "log-level": ["info", "debug"],
      } as unknown as Arguments),
    ).toThrow("--log-level may be given only once");
  });

  test("--outbound-path is read as a string", () => {
    const parsed = parseCommonBootstrapArgs({
      _: [],
      $0: "alcove",
      "outbound-path": "/mnt/share/to-partner",
    } as unknown as Arguments);
    expect(parsed.outboundPath).toBe("/mnt/share/to-partner");
  });

  test("a repeated --outbound-path is a usage error", () => {
    expect(() =>
      parseCommonBootstrapArgs({
        _: [],
        $0: "alcove",
        "outbound-path": ["/a", "/b"],
      } as unknown as Arguments),
    ).toThrow("--outbound-path may be given only once");
  });

  test("human-readable timeouts parse to whole seconds", () => {
    // The flags accept the shared duration syntax; the parsed value stays in the
    // seconds the connection overrides (and core, after applyConnectionOverrides
    // scales to ms) expect, so only the input form changed.
    const parsed = parseCommonBootstrapArgs({
      _: [],
      $0: "alcove",
      "connection-timeout": "2m",
      "peer-timeout": "30s",
      "inactivity-timeout": "2h",
    } as unknown as Arguments);
    expect(parsed.connectionTimeout).toBe(120);
    expect(parsed.peerTimeout).toBe(30);
    expect(parsed.inactivityTimeout).toBe(7200);
  });

  test("an absent --inactivity-timeout leaves the field unset", () => {
    const parsed = parseCommonBootstrapArgs({
      _: [],
      $0: "alcove",
    } as unknown as Arguments);
    expect(parsed.inactivityTimeout).toBeUndefined();
    expect(connectionOverridesFrom(parsed).options?.inactivityTimeout).toBe(
      undefined,
    );
  });

  test("--inactivity-timeout reaches the connection overrides in seconds", () => {
    const parsed = parseCommonBootstrapArgs({
      _: [],
      $0: "alcove",
      "inactivity-timeout": "90m",
    } as unknown as Arguments);
    expect(connectionOverridesFrom(parsed).options?.inactivityTimeout).toBe(
      5400,
    );
  });

  test("a bare-integer, zero, malformed or repeated --inactivity-timeout is a flag-named usage error", () => {
    for (const [value, fragment] of [
      ["30", "30s"],
      ["0s", "--inactivity-timeout"],
      ["soon", "--inactivity-timeout"],
      [["1h", "2h"], "--inactivity-timeout may be given only once"],
    ] as const) {
      const parse = () =>
        parseCommonBootstrapArgs({
          _: [],
          $0: "alcove",
          "inactivity-timeout": value,
        } as unknown as Arguments);
      expect(parse).toThrow(UsageError);
      expect(parse).toThrow(fragment);
    }
  });

  test("--ignore-files-older-than reads a duration in seconds, or infinite", () => {
    const window = (value: unknown) =>
      parseCommonBootstrapArgs({
        _: [],
        $0: "alcove",
        "ignore-files-older-than": value,
      } as unknown as Arguments).ignoreFilesOlderThan;
    expect(window("2h")).toBe(7200);
    expect(window("infinite")).toBe("infinite");
    expect(window(undefined)).toBeUndefined();
    expect(
      connectionOverridesFrom(
        parseCommonBootstrapArgs({
          _: [],
          $0: "alcove",
          "ignore-files-older-than": "90m",
        } as unknown as Arguments),
      ).options?.ignoreFilesOlderThan,
    ).toBe(5400);
    for (const [value, fragment] of [
      ["0s", "--ignore-files-older-than"],
      ["25d", "--ignore-files-older-than must not exceed 2147483s"],
      ["never", "--ignore-files-older-than"],
      [["1h", "2h"], "--ignore-files-older-than may be given only once"],
    ] as const) {
      expect(() => window(value)).toThrow(UsageError);
      expect(() => window(value)).toThrow(fragment);
    }
  });

  test("a bare-integer timeout is rejected with the suffixed equivalent", () => {
    expect(() =>
      parseCommonBootstrapArgs({
        _: [],
        $0: "alcove",
        "peer-timeout": "30",
      } as unknown as Arguments),
    ).toThrow(UsageError);
    expect(() =>
      parseCommonBootstrapArgs({
        _: [],
        $0: "alcove",
        "peer-timeout": "30",
      } as unknown as Arguments),
    ).toThrow("30s");
  });

  test("a malformed timeout is a flag-named usage error", () => {
    expect(() =>
      parseCommonBootstrapArgs({
        _: [],
        $0: "alcove",
        "connection-timeout": "soon",
      } as unknown as Arguments),
    ).toThrow("--connection-timeout");
  });

  test("a connection-/peer-timeout above the ceiling is rejected before any side effect", () => {
    // parseCommonBootstrapArgs is the pure parse step every bootstrap command runs
    // before it opens a connection or writes anything, so a rejection here is a
    // rejection before any side effect.
    const justOver = `${MAX_TIMEOUT_SECONDS + 1}s`;
    for (const flag of [
      "connection-timeout",
      "peer-timeout",
      "inactivity-timeout",
    ] as const) {
      const parse = () =>
        parseCommonBootstrapArgs({
          _: [],
          $0: "alcove",
          [flag]: justOver,
        } as unknown as Arguments);
      // Assert the throw first, so a regression that fails to reject shows up as a
      // clear "did not throw" rather than the message assertions failing on "".
      expect(parse).toThrow(UsageError);
      expect(parse).toThrow(`--${flag}`);
      expect(parse).toThrow("must not exceed");
      expect(parse).toThrow("about 24 days");
    }
  });

  test("a negative max-reconnect-attempts is a flag-named usage error", () => {
    // Wiring coverage for the single parse site: the value flows through
    // nonNegativeIntFlag here, so an invalid count is rejected at parse (exit 64),
    // before any setup, rather than deferred to the later merged-options
    // re-validation. A revert of this site to a bare `singleValue(...) as number`
    // turns this red, which the helper's isolation tests would not catch.
    const parse = () =>
      parseCommonBootstrapArgs({
        _: [],
        $0: "alcove",
        "max-reconnect-attempts": -1,
      } as unknown as Arguments);
    expect(parse).toThrow(UsageError);
    expect(parse).toThrow("--max-reconnect-attempts");
  });

  test("a non-numeric server-port is a flag-named usage error", () => {
    // yargs type:"number" coerces a non-numeric token (e.g. "abc") to NaN with no
    // validation of its own; nonNegativeIntFlag catches it here, at parse (exit 64),
    // before any connection attempt, rather than letting it reach server.port as an
    // opaque NaN.
    const parse = () =>
      parseCommonBootstrapArgs({
        _: [],
        $0: "alcove",
        "server-port": Number.NaN,
      } as unknown as Arguments);
    expect(parse).toThrow(UsageError);
    expect(parse).toThrow("--server-port");
  });

  test("an out-of-range server-port is a flag-named usage error", () => {
    // The flag refuses what core's server.port schema refuses, 0 included, so
    // none of these reaches the connection config as a later validation error.
    for (const bad of [-5, 0, 2.5, 65536]) {
      const parse = () =>
        parseCommonBootstrapArgs({
          _: [],
          $0: "alcove",
          "server-port": bad,
        } as unknown as Arguments);
      expect(parse).toThrow(UsageError);
      expect(parse).toThrow("--server-port must be from 1 to 65535");
    }
  });

  test("server-port at 1 and at 65535 is accepted", () => {
    for (const port of [1, 65535])
      expect(
        parseCommonBootstrapArgs({
          _: [],
          $0: "alcove",
          "server-port": port,
        } as unknown as Arguments).serverPort,
      ).toBe(port);
  });

  test("a connection-/peer-timeout at the ceiling is accepted", () => {
    const parsed = parseCommonBootstrapArgs({
      _: [],
      $0: "alcove",
      "connection-timeout": `${MAX_TIMEOUT_SECONDS}s`,
      "peer-timeout": `${MAX_TIMEOUT_SECONDS}s`,
      "inactivity-timeout": `${MAX_TIMEOUT_SECONDS}s`,
    } as unknown as Arguments);
    expect(parsed.connectionTimeout).toBe(MAX_TIMEOUT_SECONDS);
    expect(parsed.peerTimeout).toBe(MAX_TIMEOUT_SECONDS);
    expect(parsed.inactivityTimeout).toBe(MAX_TIMEOUT_SECONDS);
  });
});

// --- warnUnsupportedFileSyncFlags --------------------------------------------

describe("warnUnsupportedFileSyncFlags", () => {
  test("file-sync channels never warn", () => {
    // sftp and filedrop support every flag, so none warns even when all are set --
    // the predicate is the channel.
    for (const channel of ["sftp", "filedrop"] as const) {
      const log = collectInfo();
      warnUnsupportedFileSyncFlags(
        channel,
        {
          locklessRendezvous: true,
          retainFiles: true,
          pollingFrequencyMs: 100,
        },
        log,
      );
      expect(log.messages).toHaveLength(0);
    }
  });

  test("a non-file-sync channel warns only for the flags set", () => {
    const onlyLockless = collectInfo();
    warnUnsupportedFileSyncFlags(
      "webrtc",
      { locklessRendezvous: true },
      onlyLockless,
    );
    expect(onlyLockless.messages).toEqual([
      "--lockless-rendezvous has no effect on the webrtc channel and will be " +
        "ignored; it is only supported on sftp and filedrop",
    ]);

    const onlyRetain = collectInfo();
    warnUnsupportedFileSyncFlags("webrtc", { retainFiles: true }, onlyRetain);
    expect(onlyRetain.messages).toEqual([
      "--retain-files has no effect on the webrtc channel and will be ignored; " +
        "it is only supported on sftp and filedrop",
    ]);

    // --polling-frequency is a number override (gated on presence, not `=== true`),
    // reported ignored on a non-file-sync channel like its sibling toggles.
    const onlyPolling = collectInfo();
    warnUnsupportedFileSyncFlags(
      "webrtc",
      { pollingFrequencyMs: 100 },
      onlyPolling,
    );
    expect(onlyPolling.messages).toEqual([
      "--polling-frequency has no effect on the webrtc channel and will be " +
        "ignored; it is only supported on sftp and filedrop",
    ]);

    const all = collectInfo();
    warnUnsupportedFileSyncFlags(
      "webrtc",
      { locklessRendezvous: true, retainFiles: true, pollingFrequencyMs: 100 },
      all,
    );
    expect(all.messages).toHaveLength(3);

    const neither = collectInfo();
    warnUnsupportedFileSyncFlags("webrtc", {}, neither);
    expect(neither.messages).toHaveLength(0);
  });

  test("the filename toggles are reported too, by name only", () => {
    // peer_id and timestamp_in_filename are FileSyncOptions fields, applied on
    // sftp and filedrop alone, so both are dropped on a webrtc connection exactly
    // as the three above are.
    const both = collectInfo();
    warnUnsupportedFileSyncFlags(
      "webrtc",
      { peerId: "party-a", timestampInFilename: true },
      both,
    );
    expect(both.messages).toHaveLength(2);
    expect(both.messages[0]).toContain("--peer-id");
    expect(both.messages[1]).toContain("--timestamp-in-filename");
    // --peer-id's value is operator-supplied free text reaching the terminal and
    // any --log-file, so the message names the flag alone.
    expect(both.messages.join("")).not.toContain("party-a");

    // The negated boolean form asks for the default, not for a dropped setting.
    const negated = collectInfo();
    warnUnsupportedFileSyncFlags(
      "webrtc",
      { timestampInFilename: false },
      negated,
    );
    expect(negated.messages).toHaveLength(0);

    for (const channel of ["sftp", "filedrop"] as const) {
      const log = collectInfo();
      warnUnsupportedFileSyncFlags(
        channel,
        { peerId: "party-a", timestampInFilename: true },
        log,
      );
      expect(log.messages).toHaveLength(0);
    }
  });
});

// --- warnUnsupportedWebRTCServerFlags ----------------------------------------

function collectInfo(): { info: (m: string) => void; messages: string[] } {
  const messages: string[] = [];
  return { info: (m: string) => messages.push(m), messages };
}

describe("warnUnsupportedWebRTCServerFlags", () => {
  test("webrtc logs once per flag set", () => {
    const both = collectInfo();
    warnUnsupportedWebRTCServerFlags(
      "webrtc",
      { serverPort: 9000, serverUsername: "alice" },
      both,
      "url",
    );
    expect(both.messages).toHaveLength(2);
    expect(both.messages[0]).toContain("--server-port");
    expect(both.messages[1]).toContain("--server-username");
    // Flag names only -- the message is static apart from them, so an override
    // value never reaches the terminal or a --log-file.
    expect(both.messages.join("")).not.toContain("alice");
    expect(both.messages.join("")).not.toContain("9000");

    const onlyPort = collectInfo();
    warnUnsupportedWebRTCServerFlags(
      "webrtc",
      { serverPort: 9000 },
      onlyPort,
      "url",
    );
    expect(onlyPort.messages).toHaveLength(1);

    const neither = collectInfo();
    warnUnsupportedWebRTCServerFlags("webrtc", {}, neither, "url");
    expect(neither.messages).toHaveLength(0);
  });

  test("each remedy points at the connection the caller has", () => {
    // The two flags holding a remedy of their own are the two that can point at
    // the wrong thing: a caller running a configuration has no URL to be told its
    // port comes from, and telling it to author a config and run 'alcove
    // exchange' is the command it already is.
    const fromUrl = collectInfo();
    warnUnsupportedWebRTCServerFlags(
      "webrtc",
      { serverPort: 9000, serverUsername: "alice" },
      fromUrl,
      "url",
    );
    expect(fromUrl.messages[0]).toContain("ws:// or wss:// URL");
    expect(fromUrl.messages[1]).toContain("alcove exchange");

    const fromConfiguration = collectInfo();
    warnUnsupportedWebRTCServerFlags(
      "webrtc",
      { serverPort: 9000, serverUsername: "alice" },
      fromConfiguration,
      "configuration",
    );
    expect(fromConfiguration.messages[0]).toContain("`connection.server`");
    expect(fromConfiguration.messages[1]).toContain("`connection.server.key`");
    // Neither remedy sends a caller already running a configuration to a URL it
    // was not given, or back to the command it is.
    const rendered = fromConfiguration.messages.join("");
    expect(rendered).not.toContain("ws://");
    expect(rendered).not.toContain("alcove exchange'");
  });

  test("every dropped credential flag is reported, by name only", () => {
    // A credential typed at a channel that discards it is the drop most worth
    // reporting: from the terminal it looks exactly like one that was used. The
    // values below are the secrets themselves, so the same pass that checks each
    // flag is named checks that no value rode along with it.
    const secrets = {
      serverPassword: "hunter2",
      serverPrivateKey: "/keys/id_ed25519",
      serverPrivateKeyPassphrase: "open-sesame",
      serverKeyboardInteractive: true,
      serverHostKeyFingerprint: `SHA256:${"A".repeat(43)}`,
    } as const;
    const log = collectInfo();
    warnUnsupportedWebRTCServerFlags("webrtc", secrets, log, "url");
    expect(log.messages).toHaveLength(5);
    for (const flag of [
      "--server-password",
      "--server-private-key",
      "--server-private-key-passphrase",
      "--server-keyboard-interactive",
      "--server-host-key-fingerprint",
    ])
      expect(log.messages.some((m) => m.startsWith(`${flag} `))).toBe(true);
    const rendered = log.messages.join("");
    for (const value of Object.values(secrets))
      if (typeof value === "string") expect(rendered).not.toContain(value);

    // The negated boolean form asks for the default, not for a dropped setting.
    const negated = collectInfo();
    warnUnsupportedWebRTCServerFlags(
      "webrtc",
      { serverKeyboardInteractive: false },
      negated,
      "url",
    );
    expect(negated.messages).toHaveLength(0);
  });

  test("the credential line names where the coordination server's key is set", () => {
    const fromConfiguration = collectInfo();
    warnUnsupportedWebRTCServerFlags(
      "webrtc",
      { serverPassword: "hunter2" },
      fromConfiguration,
      "configuration",
    );
    expect(fromConfiguration.messages).toEqual([
      "--server-password has no effect on the webrtc channel and is ignored. " +
        "A coordination server's API key is set as connection.server.key in " +
        "the configuration.",
    ]);

    const fromUrl = collectInfo();
    warnUnsupportedWebRTCServerFlags(
      "webrtc",
      { serverPassword: "hunter2" },
      fromUrl,
      "url",
    );
    expect(fromUrl.messages).toEqual([
      "--server-password has no effect on the webrtc channel and is ignored. " +
        "For a coordination server that needs a key, author `channel: " +
        "webrtc` (with `server.key`) in alcove.yaml and run 'alcove exchange'.",
    ]);
  });

  test("the file-sync channels log nothing", () => {
    // Every one of these is applied on sftp, and the messages' wording (a
    // coordination server and its API key) fits no other channel.
    for (const channel of ["sftp", "filedrop"] as const) {
      const log = collectInfo();
      warnUnsupportedWebRTCServerFlags(
        channel,
        {
          serverPort: 9000,
          serverUsername: "alice",
          serverPassword: "hunter2",
          serverPrivateKey: "/keys/id_ed25519",
          serverPrivateKeyPassphrase: "open-sesame",
          serverKeyboardInteractive: true,
          serverHostKeyFingerprint: `SHA256:${"A".repeat(43)}`,
        },
        log,
        "url",
      );
      expect(log.messages).toHaveLength(0);
    }
  });
});

describe("runOrExit", () => {
  test("a successful body does not exit", async () => {
    const exit = captureProcessExit();
    let ran = false;
    await runOrExit("bootstrap-test", async () => {
      ran = true;
    });
    expect(ran).toBe(true);
    expect(exit).not.toHaveBeenCalled();
    exit.mockRestore();
  });

  test("shows a sanitized cause chain in the CLI failure output", async () => {
    // A transport failure wraps the raw fs/ssh2 error as its cause, and the
    // partner-chosen path in that cause can hold control/ANSI/newline bytes. The
    // failure output must show the cause (observability) with those bytes
    // neutralized, never reaching the terminal raw.
    // Spy before setLevel: loglevel binds console.error by reference when the
    // logger's methods are (re)built, so the spy must be in place first.
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    getLogger("cause-chain-render-test").setLevel("error");
    const exit = captureProcessExit();
    try {
      const hostileCause = new Error(
        "ENOENT: no such file or directory, open '/drop/\x1b[31mEVIL\nFAKE.json'",
      );
      await expect(
        runOrExit("cause-chain-render-test", async () => {
          throw new Error("transport failed", { cause: hostileCause });
        }),
      ).rejects.toThrow("exit:69");
      const output = errSpy.mock.calls.map((c) => c.join(" ")).join("\n");
      expect(output).toContain("transport failed");
      expect(output).toContain("caused by:");
      expect(output).toContain("\\x1b[31mEVIL\\x0aFAKE.json");
      expect(output).not.toContain("\x1b");
      expect(exit).toHaveBeenCalledWith(69);
    } finally {
      errSpy.mockRestore();
      exit.mockRestore();
    }
  });
});

// --- connectionFromEndpoint --------------------------------------------------

describe("connectionFromEndpoint", () => {
  test("no endpoint yields a marked sftp placeholder", () => {
    const { connection, seeded } = connectionFromEndpoint(undefined);
    expect(seeded).toBe(false);
    expect(connection.channel).toBe("sftp");
    if (connection.channel !== "sftp") return;
    expect(connection.server.host).toMatch(/REPLACE_WITH/);
    expect(connection.server.username).toMatch(/REPLACE_WITH/);
  });

  test("an sftp endpoint seeds the locator, marks credentials", () => {
    const endpoint: ConnectionEndpoint = {
      channel: "sftp",
      host: "sftp.example.org",
      port: 2222,
      path: "/exchanges/drop",
    };
    const { connection, seeded } = connectionFromEndpoint(endpoint);
    expect(seeded).toBe(true);
    expect(connection.channel).toBe("sftp");
    if (connection.channel !== "sftp") return;
    expect(connection.server.host).toBe("sftp.example.org");
    expect(connection.server.port).toBe(2222);
    expect(connection.server.path).toBe("/exchanges/drop");
    // The endpoint never holds credentials; the username is a fill-in marker.
    expect(connection.server.username).toMatch(/REPLACE_WITH/);
    expect(connection.server.password).toBeUndefined();
  });

  test("a filedrop endpoint seeds the shared path", () => {
    const endpoint: ConnectionEndpoint = {
      channel: "filedrop",
      path: "/mnt/share/drop",
    };
    const { connection, seeded } = connectionFromEndpoint(endpoint);
    expect(seeded).toBe(true);
    expect(connection.channel).toBe("filedrop");
    if (connection.channel !== "filedrop") return;
    expect(connection.path).toBe("/mnt/share/drop");
  });

  test("a webrtc endpoint seeds the signaling locator", () => {
    const endpoint: ConnectionEndpoint = {
      channel: "webrtc",
      host: "peer.example.org",
      path: "/psi",
    };
    const { connection, seeded } = connectionFromEndpoint(endpoint);
    expect(seeded).toBe(true);
    expect(connection.channel).toBe("webrtc");
    if (connection.channel !== "webrtc") return;
    expect(connection.server.host).toBe("peer.example.org");
    expect(connection.server.path).toBe("/psi");
    expect(connection).not.toHaveProperty("invitationRelay");
  });

  test("a webrtc endpoint's relay is kept as invitationRelay, not as this party's turn or stun", () => {
    const relay = {
      turn: ["turns:relay.example.org:443?transport=tcp"],
      stun: ["stun:relay.example.org:3478"],
    };
    const { connection } = connectionFromEndpoint({
      channel: "webrtc",
      host: "peer.example.org",
      relay,
    });
    expect(connection).toMatchObject({ invitationRelay: relay });
    expect(connection).not.toHaveProperty("turn");
    expect(connection).not.toHaveProperty("stun");
  });

  test("a split sftp endpoint mirror-swaps the inbound/outbound pair", () => {
    // The endpoint holds the INVITER's own pair; the acceptor reads where the
    // inviter writes (inviter outbound -> acceptor inbound) and vice versa, so the
    // partners start as mirror images.
    const endpoint: ConnectionEndpoint = {
      channel: "sftp",
      host: "sftp.example.org",
      port: 2222,
      inboundPath: "/exchange/inviter-in",
      outboundPath: "/exchange/inviter-out",
    };
    const { connection, seeded } = connectionFromEndpoint(endpoint);
    expect(seeded).toBe(true);
    expect(connection.channel).toBe("sftp");
    if (connection.channel !== "sftp") return;
    expect(connection.server.host).toBe("sftp.example.org");
    expect(connection.server.port).toBe(2222);
    expect(connection.server.inboundPath).toBe("/exchange/inviter-out");
    expect(connection.server.outboundPath).toBe("/exchange/inviter-in");
    // The single shared `path` form is not used in split mode.
    expect(connection.server.path).toBeUndefined();
    expect(connection.server.username).toMatch(/REPLACE_WITH/);
    // Split mode requires retain mode (which implies lockless + timestamped names),
    // seeded so the written config is a runnable starting point.
    expect(connection.options?.retainFiles).toBe(true);
    expect(connection.options?.locklessRendezvous).toBe(true);
    expect(connection.options?.timestampInFilename).toBe(true);
  });

  test("a split filedrop endpoint mirror-swaps the inbound/outbound pair", () => {
    const endpoint: ConnectionEndpoint = {
      channel: "filedrop",
      inboundPath: "/mnt/share/from-inviter",
      outboundPath: "/mnt/share/to-inviter",
    };
    const { connection, seeded } = connectionFromEndpoint(endpoint);
    expect(seeded).toBe(true);
    expect(connection.channel).toBe("filedrop");
    if (connection.channel !== "filedrop") return;
    expect(connection.inboundPath).toBe("/mnt/share/to-inviter");
    expect(connection.outboundPath).toBe("/mnt/share/from-inviter");
    expect(connection.path).toBeUndefined();
    expect(connection.options?.retainFiles).toBe(true);
    expect(connection.options?.locklessRendezvous).toBe(true);
    expect(connection.options?.timestampInFilename).toBe(true);
  });
});

describe("connectionFromEndpoint", () => {
  test.each(["sftp", "filedrop"] as const)(
    "the swapped %s split config validates against the connection schema",
    (channel) => {
      // The seeded split config must be a coherent ConnectionConfig the operator
      // can run after filling credentials -- in particular the retain-mode trio
      // makes the split-directory requirement pass. Filling the sftp credential
      // placeholder is the only edit a runnable config still needs.
      const endpoint: ConnectionEndpoint =
        channel === "sftp"
          ? {
              channel: "sftp",
              host: "sftp.example.org",
              inboundPath: "/exchange/in",
              outboundPath: "/exchange/out",
            }
          : {
              channel: "filedrop",
              inboundPath: "/mnt/share/in",
              outboundPath: "/mnt/share/out",
            };
      const { connection } = connectionFromEndpoint(endpoint);
      const parsed = safeParseConnectionConfig(connection);
      expect(parsed.success).toBe(true);
    },
  );
});

describe("connectionFromEndpoint", () => {
  test("throws on a filedrop endpoint naming no directory", () => {
    // The endpoint schema forbids a filedrop endpoint with neither a path nor a
    // split pair, but `path` is optional in the type, so a caller that bypasses
    // decode can construct one. The guard fails clearly at the swap site rather
    // than letting an undefined path show up as an opaque downstream schema error.
    expect(() => connectionFromEndpoint({ channel: "filedrop" })).toThrow(
      /neither a path nor a split/,
    );
  });
});

// --- applyEndpointSplitDirectories (online accept merge) ---------------------

describe("applyEndpointSplitDirectories", () => {
  test("throws on an endpoint naming only one directory", () => {
    // The endpoint schema rejects a half pair, but both halves are optional in
    // the type, so a caller that bypasses decode can construct one.
    const urlConnection = connectionFromURL(new URL("sftp://host/drop"), {});
    expect(() =>
      applyEndpointSplitDirectories(urlConnection, {
        channel: "filedrop",
        inboundPath: "/mnt/inviter-in",
      }),
    ).toThrow(/names only one of inbound_path and outbound_path/);
  });

  test("grafts a split sftp endpoint onto a URL naming its server, keeping the URL's credentials", () => {
    // The acceptor's URL holds the credentials; the endpoint holds the
    // inviter's split pair. The merged connection signs in with the URL's
    // credentials, but reads/writes the mirror-swapped directories (inviter
    // outbound -> acceptor inbound) the endpoint conveys.
    const urlConnection = connectionFromURL(
      new URL("sftp://alice:secret@reach-host:2200/ignored-url-path"),
      {},
    );
    const endpoint: ConnectionEndpoint = {
      channel: "sftp",
      host: "reach-host",
      port: 2200,
      inboundPath: "/exchange/inviter-in",
      outboundPath: "/exchange/inviter-out",
    };
    const { connection, endpointDirectories } = applyEndpointSplitDirectories(
      urlConnection,
      endpoint,
    );
    expect(endpointDirectories).toEqual({
      inboundPath: "/exchange/inviter-out",
      outboundPath: "/exchange/inviter-in",
    });
    if (connection.channel !== "sftp") throw new Error("expected sftp");
    // Credentials are the URL's, never the endpoint's.
    expect(connection.server.host).toBe("reach-host");
    expect(connection.server.port).toBe(2200);
    expect(connection.server.username).toBe("alice");
    expect(connection.server.password).toBe("secret");
    // Mirror-swapped pair from the endpoint; the URL's single path is dropped.
    expect(connection.server.inboundPath).toBe("/exchange/inviter-out");
    expect(connection.server.outboundPath).toBe("/exchange/inviter-in");
    expect(connection.server.path).toBeUndefined();
    // The retain trio a split exchange requires is seeded.
    expect(connection.options?.retainFiles).toBe(true);
    expect(connection.options?.locklessRendezvous).toBe(true);
    expect(connection.options?.timestampInFilename).toBe(true);
  });

  test("grafts a split filedrop endpoint onto a filedrop URL whose folder holds both", () => {
    const urlConnection = connectionFromURL(platformFileUrl("/mnt/share"), {});
    const endpoint: ConnectionEndpoint = {
      channel: "filedrop",
      inboundPath: platformAbsolutePath("/mnt/share/from-inviter"),
      outboundPath: platformAbsolutePath("/mnt/share/to-inviter"),
    };
    const { connection, endpointDirectories } = applyEndpointSplitDirectories(
      urlConnection,
      endpoint,
    );
    expect(endpointDirectories).toEqual({
      inboundPath: platformAbsolutePath("/mnt/share/to-inviter"),
      outboundPath: platformAbsolutePath("/mnt/share/from-inviter"),
    });
    if (connection.channel !== "filedrop") throw new Error("expected filedrop");
    expect(connection.inboundPath).toBe(
      platformAbsolutePath("/mnt/share/to-inviter"),
    );
    expect(connection.outboundPath).toBe(
      platformAbsolutePath("/mnt/share/from-inviter"),
    );
    expect(connection.path).toBeUndefined();
    expect(connection.options?.retainFiles).toBe(true);
  });

  test("preserves URL-derived options under the retain trio", () => {
    // A --connection-timeout set on the URL connection must survive the merge:
    // the retain trio is layered over the existing options, not substituted for it.
    const urlConnection = connectionFromURL(new URL("sftp://host/in"), {
      options: { connectionTimeout: 45 },
    });
    const endpoint: ConnectionEndpoint = {
      channel: "sftp",
      host: "host",
      inboundPath: "/a",
      outboundPath: "/b",
    };
    const { connection } = applyEndpointSplitDirectories(
      urlConnection,
      endpoint,
    );
    expect(connection.options?.serverConnectTimeoutMs).toBe(45_000);
    expect(connection.options?.retainFiles).toBe(true);
  });

  test("a non-split endpoint is a no-op", () => {
    const urlConnection = connectionFromURL(new URL("sftp://host/drop"), {});
    const endpoint: ConnectionEndpoint = {
      channel: "sftp",
      host: "inviter-host",
      path: "/inviter/drop",
    };
    const { connection, endpointDirectories } = applyEndpointSplitDirectories(
      urlConnection,
      endpoint,
    );
    expect(endpointDirectories).toBeUndefined();
    expect(connection).toBe(urlConnection);
  });
});

describe("applyEndpointSplitDirectories", () => {
  test.each([
    ["no endpoint", undefined],
    [
      "a webrtc endpoint",
      { channel: "webrtc", host: "peer.example.org", path: "/psi" },
    ],
  ] as const)("%s leaves the URL connection unchanged", (_label, endpoint) => {
    const urlConnection = connectionFromURL(new URL("sftp://host/drop"), {});
    const { connection, endpointDirectories } = applyEndpointSplitDirectories(
      urlConnection,
      endpoint,
    );
    expect(endpointDirectories).toBeUndefined();
    expect(connection).toBe(urlConnection);
  });
});

describe("applyEndpointSplitDirectories", () => {
  const sftpSplit = (host: string, port?: number): ConnectionEndpoint => ({
    channel: "sftp",
    host,
    ...(port !== undefined ? { port } : {}),
    inboundPath: "/exchange/inviter-in",
    outboundPath: "/exchange/inviter-out",
  });
  const filedropSplit = (
    inboundPath: string,
    outboundPath: string,
  ): ConnectionEndpoint => ({ channel: "filedrop", inboundPath, outboundPath });

  test.each([
    [
      "an sftp URL naming another host",
      "sftp://alice@reach-host/in",
      sftpSplit("inviter-host"),
    ],
    [
      "an sftp URL naming another port",
      "sftp://alice@inviter-host:2200/in",
      sftpSplit("inviter-host", 22),
    ],
    [
      "a file URL, for an sftp pair",
      platformFileUrl("/mnt/share").href,
      sftpSplit("inviter-host"),
    ],
    [
      "an sftp URL, for a filedrop pair",
      "sftp://alice@inviter-host/in",
      filedropSplit(platformAbsolutePath("/in"), platformAbsolutePath("/out")),
    ],
    [
      "a file URL, for a filedrop pair of folder names",
      platformFileUrl("/mnt/share").href,
      filedropSplit("to-agency-a", "to-agency-b"),
    ],
    [
      "a file URL, for a filedrop pair half folder name",
      platformFileUrl("/mnt/share").href,
      filedropSplit(platformAbsolutePath("/mnt/share/in"), "relative/out"),
    ],
    [
      "a file URL, for a filedrop pair outside its folder",
      platformFileUrl("/mnt/share").href,
      filedropSplit(
        platformAbsolutePath("/mnt/share/in"),
        platformAbsolutePath("/mnt/elsewhere"),
      ),
    ],
    [
      "a file URL, for a filedrop pair leaving its folder by ..",
      platformFileUrl("/mnt/share").href,
      filedropSplit(
        platformAbsolutePath("/mnt/share/in"),
        `${platformAbsolutePath("/mnt/share")}${path.sep}..${path.sep}out`,
      ),
    ],
    [
      "a file URL, for a filedrop pair in a sibling whose name it begins",
      platformFileUrl("/mnt/share").href,
      filedropSplit(
        platformAbsolutePath("/mnt/share/in"),
        platformAbsolutePath("/mnt/share-out"),
      ),
    ],
  ] as const)("%s keeps the URL's directory", (_label, url, endpoint) => {
    const urlConnection = connectionFromURL(new URL(url), {});
    const merged = applyEndpointSplitDirectories(urlConnection, endpoint);
    const pair = endpoint as { inboundPath?: string; outboundPath?: string };
    expect(merged).toEqual({
      connection: urlConnection,
      endpointPairNotAdopted: {
        inboundPath: pair.outboundPath,
        outboundPath: pair.inboundPath,
      },
    });
  });

  describe.skipIf(process.platform === "win32")(
    "on a POSIX file URL, whatever the working directory",
    () => {
      let share: string;
      let previousCwd: string;
      beforeEach(() => {
        previousCwd = process.cwd();
        share = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-split-cwd-"));
        fs.mkdirSync(path.join(share, "sub"));
      });
      afterEach(() => {
        process.chdir(previousCwd);
        fs.rmSync(share, { recursive: true, force: true });
      });
      const workingDirectories = [
        ["the URL's folder", () => share],
        ["a folder inside it", () => path.join(share, "sub")],
        ["the root", () => "/"],
      ] as const;

      describe.each(workingDirectories)("in %s", (_cwdLabel, cwd) => {
        test.each([
          ["\\\\host\\share\\in", "\\\\host\\share\\out"],
          ["C:\\share\\in", "C:\\share\\out"],
          ["C:\\share\\in", "\\\\host\\share\\out"],
        ])("does not take the pair %s and %s", (inboundPath, outboundPath) => {
          process.chdir(cwd());
          const urlConnection = connectionFromURL(pathToFileURL(share), {});
          const merged = applyEndpointSplitDirectories(
            urlConnection,
            filedropSplit(inboundPath, outboundPath),
          );
          expect(merged.connection).toEqual(urlConnection);
          expect(merged.endpointDirectories).toBeUndefined();
          expect(merged.endpointPairNotAdopted).toEqual({
            inboundPath: outboundPath,
            outboundPath: inboundPath,
          });
        });

        test("takes a pair of absolute paths inside the folder", () => {
          process.chdir(cwd());
          const merged = applyEndpointSplitDirectories(
            connectionFromURL(pathToFileURL(share), {}),
            filedropSplit(path.join(share, "in"), path.join(share, "out")),
          );
          expect(merged.endpointPairNotAdopted).toBeUndefined();
          expect(merged.endpointDirectories).toEqual({
            inboundPath: path.join(share, "out"),
            outboundPath: path.join(share, "in"),
          });
        });
      });
    },
  );

  test("an sftp URL naming the invitation's host in another case adopts its pair", () => {
    const merged = applyEndpointSplitDirectories(
      connectionFromURL(new URL("sftp://alice@inviter-host:2200/in"), {}),
      sftpSplit("Inviter-HOST", 2200),
    );
    expect(merged.endpointPairNotAdopted).toBeUndefined();
    expect(merged.endpointDirectories).toEqual({
      inboundPath: "/exchange/inviter-out",
      outboundPath: "/exchange/inviter-in",
    });
  });

  test.each([
    [
      "the same host and port",
      "sftp://alice@inviter-host:2200/in",
      sftpSplit("inviter-host", 2200),
    ],
    [
      "no port, against port 22",
      "sftp://alice@inviter-host/in",
      sftpSplit("inviter-host", 22),
    ],
    [
      "port 22, against no port",
      "sftp://alice@inviter-host:22/in",
      sftpSplit("inviter-host"),
    ],
  ] as const)(
    "an sftp URL naming the invitation's server by %s adopts its pair",
    (_label, url, endpoint) => {
      const merged = applyEndpointSplitDirectories(
        connectionFromURL(new URL(url), {}),
        endpoint,
      );
      expect(merged.endpointPairNotAdopted).toBeUndefined();
      expect(merged.endpointDirectories).toEqual({
        inboundPath: "/exchange/inviter-out",
        outboundPath: "/exchange/inviter-in",
      });
    },
  );

  test("a file URL adopts a filedrop pair whose one folder is its own", () => {
    const share = platformAbsolutePath("/mnt/share");
    const merged = applyEndpointSplitDirectories(
      connectionFromURL(platformFileUrl("/mnt/share"), {}),
      filedropSplit(share, platformAbsolutePath("/mnt/share/out")),
    );
    expect(merged.endpointDirectories).toEqual({
      inboundPath: platformAbsolutePath("/mnt/share/out"),
      outboundPath: share,
    });
  });
});

describe("withInvitationRetainMode", () => {
  const RETAIN = {
    retainFiles: true,
    locklessRendezvous: true,
    timestampInFilename: true,
  };
  const single: ConnectionEndpoint = {
    channel: "sftp",
    host: "inviter-host",
    path: "/drop",
  };
  const split: ConnectionEndpoint = {
    channel: "sftp",
    host: "inviter-host",
    inboundPath: "/in",
    outboundPath: "/out",
  };

  test.each([
    [new URL("sftp://alice@host/drop")],
    [platformFileUrl("/mnt/share")],
  ])("merges the retain trio over %s's options where declared", (url) => {
    const connection = connectionFromURL(url, {
      options: { connectionTimeout: 45 },
    });
    expect(
      withInvitationRetainMode(connection, {
        connectionEndpoint: single,
        inviterRetainsFiles: true,
      }).options,
    ).toEqual({ ...connection.options, ...RETAIN });
  });

  test("merges it where only the split pair requires it", () => {
    const connection = connectionFromURL(new URL("sftp://alice@host/drop"), {});
    expect(
      withInvitationRetainMode(connection, { connectionEndpoint: split })
        .options,
    ).toEqual(RETAIN);
  });

  test.each([
    ["nothing declared", { connectionEndpoint: single }],
    [
      "delete mode declared",
      { connectionEndpoint: single, inviterRetainsFiles: false },
    ],
    ["no endpoint and nothing declared", {}],
  ] as const)("leaves the connection unchanged with %s", (_label, token) => {
    const connection = connectionFromURL(new URL("sftp://alice@host/drop"), {});
    expect(withInvitationRetainMode(connection, token)).toBe(connection);
  });

  test("leaves a webrtc connection unchanged", () => {
    const connection = connectionFromEndpoint({
      channel: "webrtc",
      host: "peer.example.org",
      path: "/psi",
    }).connection;
    expect(
      withInvitationRetainMode(connection, { inviterRetainsFiles: true }),
    ).toBe(connection);
  });

  test.each([
    [{ connectionEndpoint: single }],
    [{ connectionEndpoint: single, inviterRetainsFiles: true }],
    [{ connectionEndpoint: single, inviterRetainsFiles: false }],
    [{ connectionEndpoint: split }],
    [{ connectionEndpoint: split, inviterRetainsFiles: true }],
    [{ inviterRetainsFiles: true }],
    [{}],
  ] as const)(
    "invitationRequiresRetainedFiles agrees with the consent display for %j",
    (token) => {
      expect(invitationRequiresRetainedFiles(token)).toBe(
        summarizeInvitation({
          linkageTerms: getDefaultLinkageTerms("Inviter Org"),
          ...token,
        }).disclosesRetainedFiles,
      );
    },
  );

  describe("retainModeFlagsOverridden", () => {
    const sftp = (): ConnectionConfig =>
      connectionFromURL(new URL("sftp://alice@host/drop"), {});
    const ALL_OFF = {
      retainFiles: false,
      locklessRendezvous: false,
      timestampInFilename: false,
    };

    test("names each --no- flag the invitation's retain mode turns back on", () => {
      expect(
        retainModeFlagsOverridden(
          sftp(),
          { connectionEndpoint: single, inviterRetainsFiles: true },
          ALL_OFF,
        ),
      ).toEqual([
        "--no-lockless-rendezvous",
        "--no-timestamp-in-filename",
        "--no-retain-files",
      ]);
      expect(
        retainModeFlagsOverridden(
          connectionFromURL(platformFileUrl("/mnt/share"), {}),
          { connectionEndpoint: split },
          { retainFiles: false },
        ),
      ).toEqual(["--no-retain-files"]);
    });

    test.each([
      [
        "no flag was passed",
        sftp,
        { connectionEndpoint: single, inviterRetainsFiles: true },
        {},
      ],
      [
        "the flags were passed on",
        sftp,
        { connectionEndpoint: single, inviterRetainsFiles: true },
        { retainFiles: true, locklessRendezvous: true },
      ],
      [
        "the invitation keeps nothing",
        sftp,
        { connectionEndpoint: single },
        ALL_OFF,
      ],
      [
        "the connection is webrtc",
        () =>
          connectionFromEndpoint({
            channel: "webrtc",
            host: "peer.example.org",
            path: "/psi",
          }).connection,
        { inviterRetainsFiles: true },
        ALL_OFF,
      ],
    ] as const)("names none where %s", (_label, connection, token, flags) => {
      expect(retainModeFlagsOverridden(connection(), token, flags)).toEqual([]);
    });
  });
});

describe("withEndpointSftpRelay", () => {
  test("keeps the relay of an invitation naming its host in another case", () => {
    const connection = connectionFromURL(
      new URL("sftp://alice@sftp.example.org/drop"),
      {},
    );
    expect(
      withEndpointSftpRelay(connection, {
        channel: "sftp",
        host: "SFTP.Example.org",
        path: "/drop",
        relayUrl: "wss://relay.example.org/sftp",
      }),
    ).toEqual({ ...connection, sftpRelay: "wss://relay.example.org/sftp" });
  });
});

describe("endpointFoldersRefusal", () => {
  const OWN_FOLDERS_ARGUMENTS =
    "--outbound-path=<YOUR PATH TO THE FOLDER YOU WRITE TO> --retain-files " +
    "file://<YOUR PATH TO THE FOLDER YOU READ FROM>";
  const OWN_FOLDERS_STEP = `Run again with your own folders: ${OWN_FOLDERS_ARGUMENTS}`;
  const DEADLINE_MS = 30_000;

  function folderPair(): {
    dir: string;
    inboundPath: string;
    outboundPath: string;
  } {
    const dir = fs.mkdtempSync(
      path.join(os.tmpdir(), "alcove-endpoint-folders-"),
    );
    return {
      dir,
      inboundPath: path.join(dir, "from-inviter"),
      outboundPath: path.join(dir, "to-inviter"),
    };
  }

  function refusalOf(
    directories: Parameters<typeof endpointFoldersRefusal>[0],
    runs = true,
  ): Promise<Error | undefined> {
    return endpointFoldersRefusal(directories, DEADLINE_MS, runs);
  }

  test("passes when both folders are on this computer", async () => {
    const { dir, inboundPath, outboundPath } = folderPair();
    try {
      fs.mkdirSync(inboundPath);
      fs.mkdirSync(outboundPath);
      await expect(
        refusalOf({ inboundPath, outboundPath }),
      ).resolves.toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test.each(["inbound", "outbound"] as const)(
    "a missing %s folder exits 66, naming both folders and both steps",
    async (missing) => {
      const { dir, inboundPath, outboundPath } = folderPair();
      try {
        fs.mkdirSync(missing === "inbound" ? outboundPath : inboundPath);
        const absent = missing === "inbound" ? inboundPath : outboundPath;
        const refusal = await refusalOf({ inboundPath, outboundPath });
        expect(refusal).toBeInstanceOf(InputNotFoundError);
        expect(exitCodeForError(refusal)).toBe(66);
        expect(refusal?.message).toBe(
          `this invitation names "${inboundPath}" as the folder you read ` +
            `from and "${outboundPath}" as the folder you write to, and on ` +
            `this computer "${absent}" does not exist. ${OWN_FOLDERS_STEP}, ` +
            "or mount the shared folder at that path and run again.",
        );
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  test("names both when neither folder is on this computer", async () => {
    const { dir, inboundPath, outboundPath } = folderPair();
    try {
      const refusal = await refusalOf({ inboundPath, outboundPath });
      expect(refusal?.message).toContain(
        `on this computer "${inboundPath}" does not exist and ` +
          `"${outboundPath}" does not exist. ${OWN_FOLDERS_STEP}, or mount ` +
          "the shared folders at those paths and run again.",
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a file where a folder is named exits 64", async () => {
    const { dir, inboundPath, outboundPath } = folderPair();
    try {
      fs.mkdirSync(inboundPath);
      fs.writeFileSync(outboundPath, "");
      const refusal = await refusalOf({ inboundPath, outboundPath });
      expect(refusal).toBeInstanceOf(UsageError);
      expect(exitCodeForError(refusal)).toBe(64);
      expect(refusal?.message).toContain(
        `on this computer "${outboundPath}" does not name a folder. ` +
          `${OWN_FOLDERS_STEP}.`,
      );
      expect(refusal?.message.endsWith(`${OWN_FOLDERS_STEP}.`)).toBe(true);
      expect(refusal?.message).not.toContain("mount");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("for an acceptance that does not run", () => {
    test("one missing folder: steps before alcove exchange, mounting at that path", async () => {
      const { dir, inboundPath, outboundPath } = folderPair();
      try {
        fs.mkdirSync(inboundPath);
        const refusal = await refusalOf({ inboundPath, outboundPath }, false);
        expect(refusal).toBeInstanceOf(InputNotFoundError);
        expect(refusal?.message).toBe(
          `this invitation names "${inboundPath}" as the folder you read ` +
            `from and "${outboundPath}" as the folder you write to, and on ` +
            `this computer "${outboundPath}" does not exist. Before running ` +
            "'alcove exchange', mount the shared folder at that path, or " +
            "edit the configuration's connection block to name your own " +
            "folders.",
        );
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    test("two missing folders: steps before alcove exchange, mounting at those paths", async () => {
      const { dir, inboundPath, outboundPath } = folderPair();
      try {
        const refusal = await refusalOf({ inboundPath, outboundPath }, false);
        expect(refusal).toBeInstanceOf(InputNotFoundError);
        expect(refusal?.message).toBe(
          `this invitation names "${inboundPath}" as the folder you read ` +
            `from and "${outboundPath}" as the folder you write to, and on ` +
            `this computer "${inboundPath}" does not exist and ` +
            `"${outboundPath}" does not exist. Before running 'alcove ` +
            "exchange', mount the shared folders at those paths, or edit " +
            "the configuration's connection block to name your own folders.",
        );
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    test("a path that names a file: only the configuration edit", async () => {
      const { dir, inboundPath, outboundPath } = folderPair();
      try {
        fs.mkdirSync(inboundPath);
        fs.writeFileSync(outboundPath, "");
        const refusal = await refusalOf({ inboundPath, outboundPath }, false);
        expect(refusal).toBeInstanceOf(UsageError);
        expect(refusal?.message).toBe(
          `this invitation names "${inboundPath}" as the folder you read ` +
            `from and "${outboundPath}" as the folder you write to, and on ` +
            `this computer "${outboundPath}" does not name a folder. Before ` +
            "running 'alcove exchange', edit the configuration's connection " +
            "block to name your own folders.",
        );
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  test("a check that never settles is left to the run after the deadline", async () => {
    const { dir, inboundPath, outboundPath } = folderPair();
    const access = vi
      .spyOn(fsPromises, "access")
      .mockReturnValue(new Promise<void>(() => undefined));
    vi.useFakeTimers();
    try {
      let settled = false;
      const checked = refusalOf({ inboundPath, outboundPath }).then(
        (refusal) => {
          settled = true;
          return refusal;
        },
      );
      await vi.advanceTimersByTimeAsync(DEADLINE_MS - 1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      await expect(checked).resolves.toBeUndefined();
      expect(access.mock.calls.map(([target]) => target)).toEqual([
        inboundPath,
        outboundPath,
      ]);
    } finally {
      vi.useRealTimers();
      access.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a path beneath a file gives the exit code the run's folder check gives", async () => {
    const { dir, inboundPath, outboundPath } = folderPair();
    try {
      fs.mkdirSync(inboundPath);
      fs.writeFileSync(outboundPath, "");
      const beneath = path.join(outboundPath, "below");
      const runRefusal = await checkFiledropDirectory(beneath).then(
        () => undefined,
        (error: unknown) => error,
      );
      const acceptRefusal = await refusalOf({
        inboundPath,
        outboundPath: beneath,
      });
      expect(exitCodeForError(runRefusal)).toBe(64);
      expect(exitCodeForError(acceptRefusal)).toBe(
        exitCodeForError(runRefusal),
      );
      expect(acceptRefusal?.message).toContain(
        `on this computer "${beneath}" does not name a folder.`,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test.each([
    [
      "forward slashes",
      "//partner.example/share/in",
      "//partner.example/share/out",
    ],
    [
      "backslashes",
      "\\\\partner.example\\share\\in",
      "\\\\partner.example\\share\\out",
    ],
    [
      "mixed separators",
      "/\\partner.example\\share\\in",
      "\\/partner.example/share/out",
    ],
  ])(
    "a pair written as network paths with %s is not opened",
    async (_form, inboundPath, outboundPath) => {
      const access = vi.spyOn(fsPromises, "access");
      const stat = vi.spyOn(fsPromises, "stat");
      try {
        await expect(
          refusalOf({ inboundPath, outboundPath }),
        ).resolves.toBeUndefined();
        expect(access).not.toHaveBeenCalled();
        expect(stat).not.toHaveBeenCalled();
      } finally {
        access.mockRestore();
        stat.mockRestore();
      }
    },
  );

  test("a local folder beside a network path is still checked", async () => {
    const { dir, inboundPath } = folderPair();
    const access = vi.spyOn(fsPromises, "access");
    try {
      const refusal = await refusalOf({
        inboundPath,
        outboundPath: "//partner.example/share/out",
      });
      expect(exitCodeForError(refusal)).toBe(66);
      expect(refusal?.message).toContain(
        `on this computer "${inboundPath}" does not exist. ${OWN_FOLDERS_STEP}`,
      );
      expect(access.mock.calls.map(([target]) => target)).toEqual([
        inboundPath,
      ]);
    } finally {
      access.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("isNetworkFolderPath", () => {
  test.each([
    ["//host/share", true],
    ["\\\\host\\share", true],
    ["/\\host\\share", true],
    ["\\/host/share", true],
    ["/srv/share", false],
    ["/srv//share", false],
    ["C:\\share", false],
    ["C:/share", false],
  ])("%s -> %s", (folderPath, expected) => {
    expect(isNetworkFolderPath(folderPath)).toBe(expected);
  });
});

// --- inviterConnectionFromURL ------------------------------------------------

describe("inviterConnectionFromURL", () => {
  test("a file-sync URL is built exactly as connectionFromURL builds it", () => {
    for (const url of [
      new URL("sftp://alice@host:2222/drop"),
      platformFileUrl("/mnt/share/drop"),
    ])
      expect(inviterConnectionFromURL(url, {})).toEqual(
        connectionFromURL(url, {}),
      );
  });

  test("a wss URL maps to the coordination server's location", () => {
    const conn = inviterConnectionFromURL(
      new URL("wss://peers.example.org:8443/psi"),
      {},
    );
    expect(conn).toEqual({
      channel: "webrtc",
      server: { host: "peers.example.org", port: 8443, path: "/psi" },
    });
  });

  test("a ws URL records the plaintext choice", () => {
    // `secure` is the one thing a wss: URL leaves unset -- the config default is
    // already TLS -- while ws: has to say so, since the socket is otherwise built
    // over TLS and reaches nothing.
    const conn = inviterConnectionFromURL(
      new URL("ws://127.0.0.1:9000/psi"),
      {},
    );
    if (conn.channel !== "webrtc") throw new Error("expected webrtc");
    expect(conn.server.secure).toBe(false);
    expect(
      inviterConnectionFromURL(new URL("wss://peers.example.org/psi"), {})
        .channel,
    ).toBe("webrtc");
  });

  test("a bare-host webrtc URL leaves the port unset but names the mount point", () => {
    // The port default lives in the broker-location resolution (443/80), so
    // pinning it here would restate one place's answer in another; the scheme's
    // own default port is normalized away by the URL parser before it is read.
    // The PATH is different: this connection's locator is minted onto an
    // invitation a partner's own client resolves, and an absent path is resolved
    // to that client's default rather than to this one's, so the resolved mount
    // point is recorded here instead of being left to be re-derived.
    for (const raw of [
      "wss://peers.example.org",
      "wss://peers.example.org/",
      "wss://peers.example.org:443/",
    ]) {
      const conn = inviterConnectionFromURL(new URL(raw), {});
      if (conn.channel !== "webrtc") throw new Error("expected webrtc");
      expect(conn.server.port).toBeUndefined();
      expect(conn.server.path).toBe("/");
    }
  });

  test("refuses pre-mint every shape the dial would refuse", () => {
    // The invitation is minted from this connection and printed before anything
    // is dialed, so a shape the dial rejects must fail HERE -- otherwise the run
    // discloses a live token and only then reports the URL unusable. Percent
    // encoding is what moves these past the userinfo/query/fragment checks: the
    // parser leaves `%3F` in the path, and decoding it yields a delimiter that
    // could move the signaling socket.
    for (const raw of [
      "wss://peers.example.org/psi%3Fkey=private",
      "wss://peers.example.org/psi%23fragment",
      "wss://peers.example.org/psi%40elsewhere.example.org",
      "wss://peers.example.org/psi%5Celsewhere",
      "wss://peers.example.org/psi%20space",
    ]) {
      expect(() => inviterConnectionFromURL(new URL(raw), {})).toThrow(
        UsageError,
      );
      expect(() => inviterConnectionFromURL(new URL(raw), {})).toThrow(
        /could move the signaling socket/,
      );
    }
    // Port 0 is a legal port number the connection schema admits and nothing
    // listens on; the same refusal, from the same resolution.
    expect(() =>
      inviterConnectionFromURL(new URL("wss://peers.example.org:0/psi"), {}),
    ).toThrow(/not a dialable port/);
  });

  test("a plaintext webrtc URL raises no dial-time advisory at mint", () => {
    // The connection resolves through the broker-location guard here, which
    // logs a line on a plaintext socket through the transport's own logger.
    // That line belongs to the run that dials; the inviting command names the
    // endpoint's own plaintext limitation itself, so a copy at mint would
    // double-report it. The spy is on the transport logger the guard's default
    // callback writes to, which is what makes this a silence that was measured
    // rather than assumed.
    const transportLog = getLogger("webrtc");
    const infoSpy = vi.spyOn(transportLog, "info");
    try {
      const conn = inviterConnectionFromURL(
        new URL("ws://127.0.0.1:9000/psi"),
        {},
      );
      if (conn.channel !== "webrtc") throw new Error("expected webrtc");
      expect(conn.server.secure).toBe(false);
      expect(infoSpy).not.toHaveBeenCalled();
      // The same guard, called the way the dial calls it, does log it -- so the
      // silence above is the callback this builder passes, not a guard that never
      // speaks.
      brokerLocationFromConnection(conn.server);
      expect(infoSpy).toHaveBeenCalled();
    } finally {
      infoSpy.mockRestore();
    }
  });

  test("a webrtc URL holding anything past the location is refused", () => {
    // Each of these has no field in the connection this builds, so accepting the
    // URL would drop the operator's own input silently.
    for (const raw of [
      "wss://someone@peers.example.org/psi",
      "wss://someone:secret@peers.example.org/psi",
      "wss://peers.example.org/psi?key=private",
      "wss://peers.example.org/psi#fragment",
    ]) {
      expect(() => inviterConnectionFromURL(new URL(raw), {})).toThrow(
        UsageError,
      );
      expect(() => inviterConnectionFromURL(new URL(raw), {})).toThrow(
        /host, port, and path/,
      );
    }
  });

  test("the parser itself makes a host-less webrtc URL unreachable", () => {
    // Why the builder has no empty-host guard where the sftp branch does:
    // ws:/wss: are SPECIAL schemes, so the parse either fails outright or takes
    // the first path segment as the host. Asserted against the parser rather than
    // read off its documentation.
    expect(() => new URL("wss://")).toThrow();
    expect(new URL("wss:///psi").hostname).toBe("psi");
    const conn = inviterConnectionFromURL(new URL("wss:///psi"), {});
    if (conn.channel !== "webrtc") throw new Error("expected webrtc");
    expect(conn.server.host).toBe("psi");
  });

  test("the parser never hands the builder an empty webrtc pathname", () => {
    // The mint reads `pathname` unconditionally, on the assumption that a special
    // scheme always yields at least "/". Measured against the parser, not read off
    // it: an empty value would be recorded as a mount point no broker resolves,
    // and would then be refused by the broker-location guard.
    for (const raw of [
      "wss://peers.example.org",
      "wss://peers.example.org:8443",
      "wss:///psi",
      "ws://127.0.0.1:9000",
    ])
      expect(new URL(raw).pathname).not.toBe("");
  });

  test("the shared timeouts apply on webrtc, the file-sync options do not", () => {
    // peer_timeout maps the invite's --accept-timeout onto the rendezvous wait;
    // the poll interval belongs to a channel that polls, and webrtc does not.
    const conn = inviterConnectionFromURL(
      new URL("wss://peers.example.org/psi"),
      {
        options: { peerTimeout: 900, pollIntervalMs: 5_000 },
      },
    );
    expect(conn.options).toEqual({ peerTimeoutMs: 900_000 });
  });

  test("--outbound-path on a webrtc URL is refused, not dropped", () => {
    // A split directory has no meaning on a channel with no directory at all.
    expect(() =>
      inviterConnectionFromURL(new URL("wss://peers.example.org/psi"), {
        options: { retainFiles: true },
        server: { outboundPath: "/out" },
      }),
    ).toThrow(/only supported on the sftp and filedrop channels/);
  });
});

// --- endpointFromConnection --------------------------------------------------

/** {@link endpointFromConnection} over a connection a test built from a URL. */
function endpointOf(connection: ConnectionConfig): ConnectionEndpoint {
  if (connection.channel !== "sftp" && connection.channel !== "webrtc")
    throw new Error(`expected sftp or webrtc, got ${connection.channel}`);
  return endpointFromConnection(connection);
}

describe("endpointFromConnection", () => {
  test("an sftp connection emits the host/port/path locator", () => {
    const connection = connectionFromURL(
      new URL("sftp://sftp.example.org:2222/exchanges/drop"),
      {},
    );
    const endpoint = endpointOf(connection);
    expect(endpoint).toEqual({
      channel: "sftp",
      host: "sftp.example.org",
      port: 2222,
      path: "/exchanges/drop",
    });
  });

  test("a bare-host sftp connection emits no path", () => {
    // A bare host (no remote path) leaves `path` unset rather than encoding "" or
    // "/"; the endpoint schema requires a non-empty path when present.
    const endpoint = endpointOf(
      connectionFromURL(new URL("sftp://sftp.example.org"), {}),
    );
    expect(endpoint).toEqual({ channel: "sftp", host: "sftp.example.org" });
  });

  test("no credential rides along on the emitted endpoint", () => {
    // The inviter's connection holds credentials (username/private key/
    // passphrase); the endpoint must hold only the public locator. This is the
    // producer side of the invitation's no-credentials invariant. password is
    // omitted here since it is mutually exclusive with privateKey.
    const connection = connectionFromURL(new URL("sftp://host:2200/drop"), {
      server: {
        username: "alice",
        privateKey: "@/home/alice/.ssh/id_ed25519",
        privateKeyPassphrase: "hunter2",
      },
    });
    const endpoint = endpointOf(connection);
    expect(Object.keys(endpoint).sort()).toEqual([
      "channel",
      "host",
      "path",
      "port",
    ]);
    // Strongest leak check: none of the secret values appear anywhere in the
    // serialized endpoint (the path the invitation actually encodes).
    const serialized = JSON.stringify(endpoint);
    expect(serialized).not.toContain("alice");
    expect(serialized).not.toContain("hunter2");
    expect(serialized).not.toContain("id_ed25519");
  });

  test("an sftp provision block stays behind on the emitted endpoint", () => {
    const endpoint = endpointFromConnection({
      channel: "sftp",
      server: {
        host: "sftp.example.org",
        path: "/drop",
        provision: {
          host: "provision.example.org",
          path: "/wake",
          auth: { username: "waker", password: "wakesecret" },
        },
      },
    });
    expect(endpoint).toEqual({
      channel: "sftp",
      host: "sftp.example.org",
      path: "/drop",
    });
  });

  test("a port the endpoint schema rejects (0) is dropped", () => {
    // The URL parse refuses port 0; a connection built some other way that still
    // holds it gets no port in its endpoint rather than a locator the partner
    // could not dial.
    expect(() => connectionFromURL(new URL("sftp://host:0/drop"), {})).toThrow(
      /port must be from 1 to 65535/,
    );
    const connection: SFTPConnectionConfig = {
      channel: "sftp",
      server: { host: "host", port: 0, path: "/drop" },
    };
    const endpoint = endpointFromConnection(connection);
    if (endpoint.channel !== "sftp") throw new Error("expected sftp endpoint");
    expect(endpoint.port).toBeUndefined();
  });
});

describe("endpointFromConnection", () => {
  test("a split sftp connection emits the inbound/outbound pair VERBATIM", () => {
    // --outbound-path splits the URL path (inbound) from a separate outbound
    // directory; the endpoint holds the inviter's own pair unswapped, since the
    // mirror swap is the acceptor's job (connectionFromEndpoint).
    const connection = connectionFromURL(new URL("sftp://host/inviter-in"), {
      options: { retainFiles: true },
      server: { outboundPath: "/inviter-out" },
    });
    const endpoint = endpointOf(connection);
    if (endpoint.channel !== "sftp") throw new Error("expected sftp");
    expect(endpoint.inboundPath).toBe("/inviter-in");
    expect(endpoint.outboundPath).toBe("/inviter-out");
    expect(endpoint.path).toBeUndefined();
  });
});

describe("endpointFromConnection", () => {
  test("-> connectionFromEndpoint round-trips a split pair mirror-swapped", () => {
    // End-to-end producer -> consumer: the inviter emits its pair verbatim, and the
    // acceptor's single swap site lands the inviter's outbound on the acceptor's
    // inbound.
    const connection = connectionFromURL(new URL("sftp://host/inviter-in"), {
      options: { retainFiles: true },
      server: { outboundPath: "/inviter-out" },
    });
    const endpoint = endpointOf(connection);
    const { connection: seeded } = connectionFromEndpoint(endpoint);
    if (seeded.channel !== "sftp") throw new Error("expected sftp");
    expect(seeded.server.inboundPath).toBe("/inviter-out");
    expect(seeded.server.outboundPath).toBe("/inviter-in");
  });

  test("a webrtc connection emits the signaling locator", () => {
    const endpoint = endpointOf(
      inviterConnectionFromURL(new URL("wss://peers.example.org:8443/psi"), {}),
    );
    expect(endpoint).toEqual({
      channel: "webrtc",
      host: "peers.example.org",
      port: 8443,
      path: "/psi",
    });
  });

  test("nothing but the webrtc locator survives the emit", () => {
    // The producer side of the no-credentials invariant on this channel: a
    // hand-authored connection holding the broker API key, a TURN relay's
    // credential, a provisioning endpoint's secret, and the plaintext scheme
    // emits the locator alone -- the url of
    // the turn entry whose credential is minted from the shared secret, and
    // nothing of the entry holding a static one.
    // `secure` is dropped with them -- the endpoint schema has no field for it --
    // which is why an acceptor seeded from one resolves TLS.
    const endpoint = endpointFromConnection({
      channel: "webrtc",
      server: {
        host: "peers.example.org",
        port: 8443,
        path: "/psi",
        username: "alice",
        key: "broker-api-key",
        secure: false,
        provision: {
          host: "provision.example.org",
          path: "/wake",
          auth: { bearer: "topsecret" },
        },
      },
      role: "inviter",
      turn: [
        {
          url: "turns:relay.example.org:443",
          username: "alcove",
          credential: "relaysecret",
        },
        { url: "turns:minted.example.org:443" },
      ],
    });
    expect(Object.keys(endpoint).sort()).toEqual([
      "channel",
      "host",
      "path",
      "port",
      "relay",
    ]);
    expect(endpoint).toMatchObject({
      relay: { turn: ["turns:minted.example.org:443"] },
    });
    const serialized = JSON.stringify(endpoint);
    for (const leak of [
      "alice",
      "broker-api-key",
      "topsecret",
      "provision",
      "relaysecret",
      "relay.example.org",
      "alcove",
      "secure",
      "role",
    ])
      expect(serialized).not.toContain(leak);
  });

  test("webrtc values the endpoint schema rejects are dropped", () => {
    // Port 0 and an empty path are both connection-permits / endpoint-rejects
    // shapes: emitting either would fail the whole invite at encode with an opaque
    // schema error, and neither is a locator a partner could dial.
    const endpoint = endpointFromConnection({
      channel: "webrtc",
      server: { host: "peers.example.org", port: 0, path: "" },
    });
    expect(endpoint).toEqual({ channel: "webrtc", host: "peers.example.org" });
  });

  test("-> connectionFromEndpoint round-trips a webrtc locator", () => {
    // End-to-end producer -> consumer: the acceptor's seeded connection names the
    // inviter's own coordination server rather than any hard-coded default, and
    // has no credential field to fill in (this channel authenticates from the
    // shared secret).
    const endpoint = endpointOf(
      inviterConnectionFromURL(new URL("wss://peers.example.org:8443/psi"), {}),
    );
    const { connection: seeded, seeded: wasSeeded } =
      connectionFromEndpoint(endpoint);
    expect(wasSeeded).toBe(true);
    expect(seeded).toEqual({
      channel: "webrtc",
      server: { host: "peers.example.org", port: 8443, path: "/psi" },
    });
  });

  test("an over-long webrtc host is a clean usage error", () => {
    expect(() =>
      endpointFromConnection({
        channel: "webrtc",
        server: { host: "a".repeat(257) },
      }),
    ).toThrow(/host is too long/);
    expect(() =>
      endpointFromConnection({
        channel: "webrtc",
        server: { host: "peers.example.org", path: `/${"p".repeat(4097)}` },
      }),
    ).toThrow(/path is too long/);
  });

  test("an over-long host is a clean usage error, not an opaque encode failure", () => {
    // The connection schema bounds host only by non-emptiness; the endpoint caps it
    // at MAX_ENDPOINT_HOST_LENGTH. A degenerate over-long host is rejected here with
    // a field-named UsageError rather than left to throw a ZodError at encode.
    const connection = connectionFromURL(
      new URL(`sftp://${"a".repeat(257)}/drop`),
      {},
    );
    expect(() => endpointOf(connection)).toThrow(UsageError);
    expect(() => endpointOf(connection)).toThrow(/host is too long/);
  });

  test("an over-long path is a clean usage error", () => {
    const connection = connectionFromURL(
      new URL(`sftp://host/${"p".repeat(4097)}`),
      {},
    );
    expect(() => endpointOf(connection)).toThrow(UsageError);
    expect(() => endpointOf(connection)).toThrow(/path is too long/);
  });

  test("an over-long split outbound_path is a clean usage error", () => {
    // The split pair is bounded too; --outbound-path supplies the outbound half.
    const connection = connectionFromURL(new URL("sftp://host/inviter-in"), {
      options: { retainFiles: true },
      server: { outboundPath: `/${"o".repeat(4097)}` },
    });
    expect(() => endpointOf(connection)).toThrow(/outbound_path/);
  });

  test("a host at the length limit is accepted", () => {
    // Boundary: exactly MAX_ENDPOINT_HOST_LENGTH characters is within bounds, so the
    // guard rejects only what the endpoint schema would, never a hair short of it.
    const host = "a".repeat(256);
    const endpoint = endpointOf(
      connectionFromURL(new URL(`sftp://${host}/drop`), {}),
    );
    if (endpoint.channel !== "sftp") throw new Error("expected sftp");
    expect(endpoint.host).toBe(host);
  });
});

// --- generateSharedSecret -------------------------------------------------------

describe("generateSharedSecret", () => {
  test("matches the shared secret format and is non-deterministic", () => {
    const a = generateSharedSecret();
    const b = generateSharedSecret();
    expect(a).toMatch(SHARED_SECRET_REGEX);
    expect(b).toMatch(SHARED_SECRET_REGEX);
    expect(a).not.toBe(b);
  });
});

// --- buildDataSpec -----------------------------------------------------------

const COLUMNS = ["first_name", "last_name", "dob", "ssn"];
const ROWS = {
  rawRows: [
    {
      first_name: "Alice",
      last_name: "Smith",
      dob: "1990-01-02",
      ssn: "123456789",
    },
  ],
  columns: COLUMNS,
  sanitizedColumnPositions: [],
};

describe("buildDataSpec", () => {
  test("infers linkage terms, metadata, and standardization from input (invite)", () => {
    const dataSpec = buildDataSpec({
      identity: "Agency A",
      rows: ROWS,
    });
    expect(dataSpec.linkageTerms.identity).toBe("Agency A");
    expect(dataSpec.linkageTerms.linkageKeys.length).toBeGreaterThan(0);
    expect(dataSpec.metadata).toBeDefined();
    expect(dataSpec.standardization).toBeDefined();
  });

  test("without input rows, the spec is just the supplied terms (accept)", () => {
    const dataSpec = buildDataSpec({
      identity: "Agency B",
      rows: ROWS,
    });
    // Reuse the inferred terms as a stand-in for an invitation's terms.
    const termsOnly = buildDataSpec({
      terms: dataSpec.linkageTerms,
      identity: "Agency B",
    });
    expect(termsOnly.linkageTerms).toEqual(dataSpec.linkageTerms);
    expect(termsOnly.metadata).toBeUndefined();
    expect(termsOnly.standardization).toBeUndefined();
  });

  test("neither terms nor input rows is refused rather than yielding an empty spec", () => {
    // Neither CLI path can reach this (offline invite always has input, accept
    // always has the invitation's terms), so the guard exists for a direct
    // caller: a spec with no linkage terms would otherwise reach the exchange as
    // terms nobody authored.
    expect(() => buildDataSpec({ identity: "Agency A" })).toThrow(
      /requires either terms or input rows/,
    );
  });

  test("supplied terms plus input infer metadata and standardization (accept)", () => {
    const inferred = buildDataSpec({
      identity: "Agency C",
      rows: ROWS,
    });
    const dataSpec = buildDataSpec({
      terms: inferred.linkageTerms,
      identity: "Agency C",
      rows: ROWS,
    });
    expect(dataSpec.linkageTerms).toEqual(inferred.linkageTerms);
    expect(dataSpec.metadata).toBeDefined();
    expect(dataSpec.standardization).toBeDefined();
  });
});

// --- runOnlineBootstrap: config persisted at handshake success ---------------

/** Minimal valid params for runOnlineBootstrap; runProtocol is mocked, so the
 *  connection/prepared/key fields are never exercised against a real transport.
 */
function onlineBootstrapParams(
  configPath: string,
): Parameters<typeof runOnlineBootstrap>[0] {
  const dataSpec = buildDataSpec({ identity: "Agency A", rows: ROWS });
  const connection: RunnableConnectionConfig = {
    channel: "filedrop",
    path: "/tmp/alcove-drop",
  };
  return {
    connection,
    dataSpec,
    prepared: minimalPreparedExchange({
      metadata: dataSpec.metadata ?? [],
      linkageTerms: dataSpec.linkageTerms,
    }),
    sharedSecret: generateSharedSecret(),
    expires: undefined,
    keyPath: path.join(path.dirname(configPath), ".alcove.key"),
    configPath,
    output: undefined,
    verbosity: -1,
    loggerName: "bootstrap-test",
    writePlainLine: () => {},
  };
}

/** The options object a mocked runProtocol call received. */
function optionsArg(callArgs: unknown[]): RunProtocolOptions {
  return callArgs[0] as RunProtocolOptions;
}

/** runProtocol's onlineSetup.writeConfig, which every caller here supplies. */
function writeConfigArg(callArgs: unknown[]): () => void | Promise<void> {
  const hook = optionsArg(callArgs).onlineSetup?.writeConfig;
  expect(hook).toBeTypeOf("function");
  return hook as () => void | Promise<void>;
}

/** runProtocol's FileSyncRuntimeOptions, which every caller here supplies. */
function runtimeOptionsArg(callArgs: unknown[]): {
  eventStream?: unknown;
  onOutputComplete?: (context: {
    observedReceivedPayloadColumns: string[];
  }) => void | Promise<void>;
} {
  const runtime = optionsArg(callArgs).fileSyncRuntime;
  expect(runtime).toBeDefined();
  return runtime as {
    eventStream?: unknown;
    onOutputComplete?: (context: {
      observedReceivedPayloadColumns: string[];
    }) => void | Promise<void>;
  };
}

describe("runOnlineBootstrap", () => {
  test("saves the first rotated key with an exclusive create, recording the invitation it came from", async () => {
    vi.mocked(runProtocol).mockImplementation((async () => ({})) as never);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    try {
      const params = onlineBootstrapParams(path.join(dir, "alcove.yaml"));
      await runOnlineBootstrap(params).catch(() => undefined);
      const auth = vi.mocked(runProtocol).mock.lastCall?.[0].auth;
      expect(auth?.saveKeyFileExclusively).toBe(true);
      expect(auth?.invitationVerifier).toBe(
        await deriveHistoryVerifier(params.sharedSecret),
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test.each([true, undefined])(
    "hands the run whether to meet a lone partner of any age: %s",
    async (meetLonePartnerOfAnyAge) => {
      vi.mocked(runProtocol).mockImplementation((async () => ({})) as never);
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
      try {
        await runOnlineBootstrap({
          ...onlineBootstrapParams(path.join(dir, "alcove.yaml")),
          meetLonePartnerOfAnyAge,
        }).catch(() => undefined);
        expect(
          vi.mocked(runProtocol).mock.lastCall?.[0].fileSyncRuntime
            ?.meetLonePartnerOfAnyAge,
        ).toBe(meetLonePartnerOfAnyAge);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  test("saves into the store it is given rather than the key file", async () => {
    vi.mocked(runProtocol).mockImplementation((async () => ({})) as never);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const keyStore = vaultStoreStub();
    try {
      await runOnlineBootstrap({
        ...onlineBootstrapParams(path.join(dir, "alcove.yaml")),
        keyStore,
      }).catch(() => undefined);
      const auth = vi.mocked(runProtocol).mock.lastCall?.[0].auth;
      expect(auth?.keyStore).toBe(keyStore);
      expect(auth?.saveKeyFileExclusively).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("writes the config from the hook even when the exchange then fails", async () => {
    // Handshake succeeds (runProtocol invokes writeConfig -> saveConfig), then
    // the data exchange fails. The config must already be on disk so the
    // recurring-exchange setup is recoverable without re-inviting.
    vi.mocked(runProtocol).mockImplementation((async (
      ...callArgs: unknown[]
    ) => {
      const writeConfig = writeConfigArg(callArgs);
      await writeConfig();
      throw new Error("data exchange failed");
    }) as never);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    try {
      await expect(
        runOnlineBootstrap(onlineBootstrapParams(configPath)),
      ).rejects.toThrow("data exchange failed");
      expect(fs.existsSync(configPath)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("does not write the config when the handshake fails", async () => {
    // The handshake fails before acceptance, so runProtocol never invokes the
    // hook. No config must be written -- preserving the "declined or unreachable
    // partner leaves no config behind" guarantee.
    vi.mocked(runProtocol).mockImplementation((async () => {
      throw new Error("partner declined the invitation");
    }) as never);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    try {
      await expect(
        runOnlineBootstrap(onlineBootstrapParams(configPath)),
      ).rejects.toThrow("partner declined");
      expect(fs.existsSync(configPath)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // Both messages below name the operator's own configuration and key paths, so
  // each marks the path it names and the sink shows it as they typed it rather
  // than escaping every separator (packages/untrusted-text/src/operatorSuppliedText.ts).
  // The fixture path holds backslashes off Windows too, where a backslash is a
  // legal filename character, so the doubling a missed mark causes is visible
  // wherever the suite runs. The rest of this cluster's sinks are driven in
  // test/unit/operatorPathMarks.test.ts.

  /** A path under `dir` holding backslashes, its parent created. */
  function backslashedPath(dir: string, name: string): string {
    const full =
      process.platform === "win32"
        ? path.join(dir, "alcove", name)
        : path.join(dir, `C:\\alcove\\${name}`);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    return full;
  }

  test("marks the path in the refusal to overwrite a config that appeared late", async () => {
    // The re-gate immediately before the write: a file lands at the config path
    // between the pre-network check and the acceptance hook.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = backslashedPath(dir, "alcove.yaml");
    vi.mocked(runProtocol).mockImplementation((async (
      ...callArgs: unknown[]
    ) => {
      const writeConfig = writeConfigArg(callArgs);
      fs.writeFileSync(configPath, "");
      await writeConfig();
    }) as never);

    try {
      const thrown = await runOnlineBootstrap(
        onlineBootstrapParams(configPath),
      ).then(
        () => undefined,
        (err: unknown) => err,
      );
      expect((thrown as Error).message).toContain("refusing to overwrite");
      const spans = operatorSuppliedSpans(
        thrown as Error,
        (thrown as Error).message,
      );
      expect(
        (spans ?? [])
          .filter((span) => span.operatorSupplied)
          .map((span) => span.text),
      ).toContain(configPath);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the refusal of a config that appeared late and the completion summary state the same step for the same file", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    vi.mocked(runProtocol).mockImplementation((async (
      ...callArgs: unknown[]
    ) => {
      fs.writeFileSync(configPath, "operator: file\n");
      try {
        await writeConfigArg(callArgs)();
        return {};
      } catch (err) {
        return { configWriteError: err };
      }
    }) as never);
    try {
      const params = onlineBootstrapParams(configPath);
      const { configWriteError } = await runOnlineBootstrap(params);
      const step = configAppearedLateStepShown(configPath);
      expect(step).toBe(
        `Move the file at ${configPath} elsewhere, then recreate ` +
          `${configPath} to match your connection and linkage settings and ` +
          "run 'alcove exchange'.",
      );
      const refusal = sanitizeErrorForDisplay(configWriteError);
      expect(refusal).toBe(
        `refusing to overwrite ${configPath}: a file appeared there after ` +
          `the initial conflict check. The rotated key was saved. ${step}`,
      );

      const log = {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      } as unknown as ReturnType<typeof getLogger>;
      logOnlineBootstrapOutcome(log, {
        outcome: "completed",
        configFile: configPath,
        keyFile: params.keyPath,
        configWriteError,
      });
      const summary = String(vi.mocked(log.error).mock.calls[0]?.[0]);
      expect(summary).toBe(
        `exchange complete and the rotated key was saved to ${params.keyPath}, ` +
          `but a file appeared at ${configPath} after the initial conflict ` +
          `check, so the configuration was not written. ${step} Keep the key ` +
          "file private.",
      );
      for (const message of [refusal, summary])
        expect(message).not.toMatch(/delete/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("names both written paths as the operator typed them when the exchange then fails", async () => {
    // Handshake and both writes succeeded, then the exchange failed: the note
    // telling the operator to retry with 'alcove exchange' names the two files
    // they would look for.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = backslashedPath(dir, "alcove.yaml");
    vi.mocked(runProtocol).mockImplementation((async (
      ...callArgs: unknown[]
    ) => {
      const writeConfig = writeConfigArg(callArgs);
      await writeConfig();
      throw new Error("data exchange failed");
    }) as never);

    const params = onlineBootstrapParams(configPath);
    const errors: string[] = [];
    const errorSink = vi
      .spyOn(getLogger(params.loggerName), "error")
      .mockImplementation((...args: unknown[]) => {
        errors.push(args.map(String).join(" "));
      });
    try {
      await expect(runOnlineBootstrap(params)).rejects.toThrow(
        "data exchange failed",
      );
      const line = errors.find((entry) => entry.includes("are on disk"));
      expect(line).toContain(configPath);
      expect(line).toContain(params.keyPath);
      expect(line).not.toContain(configPath.replaceAll("\\", "\\\\"));
    } finally {
      errorSink.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test.each([
    [
      "an initiator told its partner could not save the rotated secret",
      "Your partner could not save the new shared secret, so the exchange stopped.",
    ],
    [
      "a responder whose own save of the rotated secret failed",
      "the next shared secret could not be saved: Your partner may already hold the rotated token.",
    ],
  ])("logs no recovery note and fails 77 for %s", async (_label, message) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    vi.mocked(runProtocol).mockImplementation((async (
      ...callArgs: unknown[]
    ) => {
      const writeConfig = writeConfigArg(callArgs);
      await writeConfig();
      throw markNoHealSaveFailure(withExitCode(new Error(message), 77));
    }) as never);

    const params = onlineBootstrapParams(configPath);
    const errors: string[] = [];
    const errorSink = vi
      .spyOn(getLogger(params.loggerName), "error")
      .mockImplementation((...args: unknown[]) => {
        errors.push(args.map(String).join(" "));
      });
    try {
      const thrown = await runOnlineBootstrap(params).then(
        () => undefined,
        (err: unknown) => err,
      );
      expect((thrown as Error).message).toBe(message);
      expect(exitCodeForError(thrown)).toBe(77);
      expect(errors.filter((entry) => entry.includes("are on disk"))).toEqual(
        [],
      );
    } finally {
      errorSink.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("still logs the recovery note for an ordinary failure after the handshake", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    vi.mocked(runProtocol).mockImplementation((async (
      ...callArgs: unknown[]
    ) => {
      const writeConfig = writeConfigArg(callArgs);
      await writeConfig();
      throw withExitCode(new Error("data exchange failed"), 77);
    }) as never);

    const params = onlineBootstrapParams(configPath);
    const errors: string[] = [];
    const errorSink = vi
      .spyOn(getLogger(params.loggerName), "error")
      .mockImplementation((...args: unknown[]) => {
        errors.push(args.map(String).join(" "));
      });
    try {
      await expect(runOnlineBootstrap(params)).rejects.toThrow(
        "data exchange failed",
      );
      const notes = errors.filter((entry) => entry.includes("are on disk"));
      expect(notes).toHaveLength(1);
      expect(notes[0]).toContain(
        "retry with 'alcove exchange' to recover without re-inviting.",
      );
      expect(notes[0]).not.toContain("Your partner ended the exchange");
    } finally {
      errorSink.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // A check that refuses on one side only can end the partner's run before
  // its configuration step, so a run that wrote or kept its configuration and
  // then reads the partner's abort names both steps rather than promising
  // that a retry recovers.
  test.each([
    ["an inviter", "bare", undefined, false],
    ["an inviter", "behind a transport wrap", undefined, false],
    ["an acceptor", "bare", false, false],
    ["an acceptor", "behind a transport wrap", true, false],
    ["an acceptor keeping its configuration", "bare", false, true],
  ] as const)(
    "%s told of its partner's abort after its configuration step names both steps (abort %s)",
    async (_label, shape, expectedPartnerDeduplicate, reuseExistingConfig) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
      const configPath = path.join(dir, "alcove.yaml");
      const base = onlineBootstrapParams(configPath);
      if (reuseExistingConfig)
        saveConfig(configPath, {
          connection: base.connection,
          ...base.dataSpec,
        });
      vi.mocked(runProtocol).mockImplementation((async (
        ...callArgs: unknown[]
      ) => {
        const writeConfig = writeConfigArg(callArgs);
        await writeConfig();
        const abort = new PeerAbortError();
        throw shape === "bare"
          ? abort
          : new ConnectionError("receive failed", "transport", {
              cause: abort,
            });
      }) as never);

      const params = {
        ...base,
        ...(expectedPartnerDeduplicate === undefined
          ? {}
          : { expectedPartnerDeduplicate }),
        ...(reuseExistingConfig ? { reuseExistingConfig } : {}),
      };
      const errors: string[] = [];
      const errorSink = vi
        .spyOn(getLogger(params.loggerName), "error")
        .mockImplementation((...args: unknown[]) => {
          errors.push(args.map(String).join(" "));
        });
      const startOver =
        expectedPartnerDeduplicate === undefined
          ? `delete ${params.keyPath}, then run 'alcove invite' without a URL to make a new invitation from ${configPath}.`
          : `run 'alcove accept' on the new invitation your partner sends, which replaces the key at ${params.keyPath} in place.`;
      try {
        await expect(runOnlineBootstrap(params)).rejects.toBeInstanceOf(
          shape === "bare" ? PeerAbortError : ConnectionError,
        );
        expect(errors).toEqual([
          `Your partner ended the exchange after the terms were exchanged. ` +
            `The configuration at ${configPath} and the rotated key at ` +
            `${params.keyPath} are on disk. If your partner's run says to ` +
            `start again from a new invitation, ${startOver} Otherwise, ` +
            `retry with 'alcove exchange'.`,
        ]);
      } finally {
        errorSink.mockRestore();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  test("passes a webrtc connection through to the exchange and the saved config", async () => {
    // The inviter's own webrtc connection reaches runProtocol unchanged (role
    // included -- without it the dial refuses) and is what the hook persists, so
    // the recurring `alcove exchange` this bootstrap sets up meets the same
    // coordination server the invitation named.
    const connection: WebRTCConnectionConfig = {
      channel: "webrtc",
      server: { host: "peers.example.org", port: 8443, path: "/psi" },
      role: "inviter",
      options: { peerTimeoutMs: 900_000 },
    };
    vi.mocked(runProtocol).mockImplementation((async (
      ...callArgs: unknown[]
    ) => {
      await writeConfigArg(callArgs)();
      return {};
    }) as never);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    try {
      await runOnlineBootstrap({
        ...onlineBootstrapParams(configPath),
        connection,
      });
      expect(vi.mocked(runProtocol).mock.lastCall?.[0].connection).toEqual(
        connection,
      );
      // Reloaded through the schema, which materializes its own option defaults,
      // so the assertion is on what this bootstrap wrote rather than on those.
      const saved = parseExchangeSpec(
        YAML.parse(fs.readFileSync(configPath, "utf8")),
      );
      expect(saved.connection).toMatchObject({
        channel: "webrtc",
        server: connection.server,
        role: "inviter",
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("spends a run-only peer budget on the run and writes none of it", async () => {
    // The online inviter's --accept-timeout: a window for one operator waiting at
    // a rendezvous, which must bound the run it was typed for and nothing after
    // it. The config this same call writes is what every later unattended
    // `alcove exchange` reads, so putting the budget into it would hand those
    // runs a peer timeout nobody chose for them.
    vi.mocked(runProtocol).mockImplementation((async (
      ...callArgs: unknown[]
    ) => {
      await writeConfigArg(callArgs)();
      return {};
    }) as never);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    try {
      await runOnlineBootstrap({
        ...onlineBootstrapParams(configPath),
        runOnlyPeerTimeoutSeconds: 900,
      });
      const ran = vi.mocked(runProtocol).mock.lastCall?.[0]
        .connection as ConnectionConfig;
      expect(ran.options?.peerTimeoutMs).toBe(900_000);
      // Read raw rather than through parseExchangeSpec, which materializes the
      // schema's own defaults and so cannot tell an absent field from a written
      // one.
      const saved = YAML.parse(fs.readFileSync(configPath, "utf8")) as {
        connection: { options?: Record<string, unknown> };
      };
      expect(saved.connection.options?.["peer_timeout_ms"]).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("leaves a connection's own peer budget on both the run and the config", async () => {
    // The budget the operator put on the connection is not the run-only one: it is
    // theirs to keep, so it reaches the exchange and the saved config alike, and
    // the run-only value layered over it changes only what this run waits on.
    vi.mocked(runProtocol).mockImplementation((async (
      ...callArgs: unknown[]
    ) => {
      await writeConfigArg(callArgs)();
      return {};
    }) as never);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    const params = onlineBootstrapParams(configPath);
    try {
      await runOnlineBootstrap({
        ...params,
        connection: {
          ...params.connection,
          options: { peerTimeoutMs: 60_000 },
        },
        runOnlyPeerTimeoutSeconds: 900,
      });
      const ran = vi.mocked(runProtocol).mock.lastCall?.[0]
        .connection as ConnectionConfig;
      expect(ran.options?.peerTimeoutMs).toBe(900_000);
      const saved = YAML.parse(fs.readFileSync(configPath, "utf8")) as {
        connection: { options?: Record<string, unknown> };
      };
      expect(saved.connection.options?.["peer_timeout_ms"]).toBe(60_000);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("returns the config-write error when the hook fails but the exchange succeeds", async () => {
    // The hook (saveConfig) failed at acceptance, but the exchange still
    // succeeded, so runProtocol resolves with configWriteError set.
    // runOnlineBootstrap must forward it as configWriteError so the caller can
    // avoid claiming the config was saved.
    const writeError = new Error("disk full while writing config");
    vi.mocked(runProtocol).mockImplementation((async () => ({
      configWriteError: writeError,
    })) as never);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    try {
      const { configWriteError } = await runOnlineBootstrap(
        onlineBootstrapParams(configPath),
      );
      expect(configWriteError).toBe(writeError);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("reports no config-write error on a clean run", async () => {
    // runProtocol resolves with no configWriteError (the hook succeeded), so
    // runOnlineBootstrap reports a clean outcome.
    vi.mocked(runProtocol).mockImplementation((async () => ({})) as never);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    try {
      const { configWriteError } = await runOnlineBootstrap(
        onlineBootstrapParams(configPath),
      );
      expect(configWriteError).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// --- runOnlineBootstrap: the receive list a run fills --------------------------

/** Mock runProtocol as a successful exchange, in its real order: invoke the
 *  writeConfig hook, run `betweenStages`, then, where `filled` is given,
 *  hand the receive-list recorder the partner's declared send set as the terms
 *  exchange does. */
function mockSuccessfulExchange(
  filled: string[] | undefined,
  betweenStages?: () => void,
): void {
  vi.mocked(runProtocol).mockImplementation((async (...callArgs: unknown[]) => {
    const writeConfig = optionsArg(callArgs).onlineSetup?.writeConfig as
      (() => void | Promise<void>) | undefined;
    await writeConfig?.();
    betweenStages?.();
    if (filled !== undefined)
      await optionsArg(callArgs).recordPayloadReceiveFill?.(filled);
    return {};
  }) as never);
}

describe("runOnlineBootstrap", () => {
  test("records a filled receive list into the configuration it wrote", async () => {
    // The online inviter's terms leave payload.receive unset, so the terms
    // exchange fills it from the acceptor's declared send set, and the config
    // the acceptance hook wrote records it for every later run.
    mockSuccessfulExchange(["dob", "zip"]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    try {
      await runOnlineBootstrap(onlineBootstrapParams(configPath));
      const written = YAML.parse(fs.readFileSync(configPath, "utf8"));
      expect(written.linkage_terms.payload.receive).toEqual([
        { name: "dob" },
        { name: "zip" },
      ]);
      expect(
        parseExchangeSpec(written).linkageTerms.payload?.receive,
      ).toHaveLength(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("records a filled receive list into a reused configuration", async () => {
    mockSuccessfulExchange(["dob"]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    saveConfig(configPath, {
      connection: { channel: "filedrop", path: "/tmp/alcove-drop" },
      linkageTerms: getDefaultLinkageTerms("Inviting Org"),
    });
    try {
      await runOnlineBootstrap({
        ...onlineBootstrapParams(configPath),
        reuseExistingConfig: true,
      });
      const written = YAML.parse(fs.readFileSync(configPath, "utf8"));
      expect(written.linkage_terms.payload.receive).toEqual([{ name: "dob" }]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("asks before a fill only when the operator is there to answer", async () => {
    const asksBy: Array<[boolean | undefined, boolean]> = [];
    for (const interactive of [undefined, false, true]) {
      vi.mocked(runProtocol).mockImplementationOnce((async (
        ...callArgs: unknown[]
      ) => {
        asksBy.push([
          interactive,
          optionsArg(callArgs).onPayloadReceiveFill !== undefined,
        ]);
        return {};
      }) as never);
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
      try {
        await runOnlineBootstrap({
          ...onlineBootstrapParams(path.join(dir, "alcove.yaml")),
          ...(interactive !== undefined ? { interactive } : {}),
        });
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    expect(asksBy).toEqual([
      [undefined, false],
      [false, false],
      [true, true],
    ]);
  });

  test("an unattended fill writes its notice through the command's unfiltered writer, naming the configuration", async () => {
    const written: Array<[boolean | undefined, string[]]> = [];
    for (const interactive of [undefined, true]) {
      const lines: string[] = [];
      vi.mocked(runProtocol).mockImplementationOnce((async (
        ...callArgs: unknown[]
      ) => {
        optionsArg(callArgs).payloadReceiveFillNotice?.(["dob"]);
        return {};
      }) as never);
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
      const configPath = path.join(dir, "alcove.yaml");
      try {
        await runOnlineBootstrap({
          ...onlineBootstrapParams(configPath),
          ...(interactive !== undefined ? { interactive } : {}),
          writePlainLine: (line) => lines.push(line),
        });
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      expect(lines.every((line) => line.includes(configPath))).toBe(true);
      written.push([interactive, lines]);
    }
    expect(
      written.map(([interactive, lines]) => [interactive, lines.length]),
    ).toEqual([
      [undefined, 1],
      [true, 0],
    ]);
  });

  test("stops the run when the filled receive list cannot be recorded", async () => {
    // The fill is recorded before any key or payload moves, so a run that
    // cannot record it stops there rather than receiving under a list the
    // next run does not hold.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    mockSuccessfulExchange(["dob", "zip"], () => {
      fs.rmSync(configPath);
      fs.mkdirSync(configPath);
    });
    try {
      await expect(
        runOnlineBootstrap(onlineBootstrapParams(configPath)),
      ).rejects.toThrow(
        /could not record in the configuration the payload columns your partner declares it sends you, so it stopped before any data moved/,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("runOnlineBootstrap, when the acceptance hook wrote no configuration", () => {
  test("stops the run at the fill rather than recording nothing", async () => {
    // The acceptance hook's write fails (a file appeared at the path during
    // the handshake), which runProtocol records and continues past. A run
    // that then fills a receive list has nowhere to record it, so it stops
    // before any data moves instead of holding the partner to a list no later
    // run reads.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    const recorded: unknown[] = [];
    vi.mocked(runProtocol).mockImplementation((async (
      ...callArgs: unknown[]
    ) => {
      fs.writeFileSync(configPath, "operator: file\n");
      const writeConfig = optionsArg(callArgs).onlineSetup?.writeConfig as
        (() => void | Promise<void>) | undefined;
      try {
        await writeConfig?.();
      } catch (err) {
        recorded.push(err);
      }
      await optionsArg(callArgs).recordPayloadReceiveFill?.(["dob"]);
      return {};
    }) as never);
    try {
      await expect(
        runOnlineBootstrap(onlineBootstrapParams(configPath)),
      ).rejects.toThrow(
        /could not be recorded as linkage_terms\.payload\.receive, because .* was not written, so the run stopped before any data moved/,
      );
      expect(recorded).toHaveLength(1);
      expect(fs.readFileSync(configPath, "utf8")).toBe("operator: file\n");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** Write the pre-existing config every reuse-refresh test below starts from: a
 *  loadable exchange config (so a recurring run's parseExchangeSpec reload is what
 *  the assertions read), plus a hand-authored comment. The surgical write must
 *  leave the operator's comment and every other key alone. */
function writeReusedConfig(configPath: string): void {
  saveConfig(configPath, {
    connection: { channel: "filedrop", path: "/tmp/alcove-drop" },
    linkageTerms: getDefaultLinkageTerms("Acceptor Org"),
  });
  fs.appendFileSync(configPath, "# operator note\n");
}

describe("runOnlineBootstrap", () => {
  test("hands runProtocol the emitter it opened itself, not the flag", async () => {
    // The other side of the fusion the warning above depends on: this bootstrap
    // opens the stream because it reports persistence it loses from outside
    // runProtocol's frame, and runProtocol must then reuse that emitter so both
    // sources ride one channel. Forwarding params.eventStream instead would still
    // produce a working stream -- a second one, from a second preflight -- so
    // object IDENTITY is what pins it, not the presence of a stream.
    mockSuccessfulExchange(undefined);
    vi.mocked(openEventStream).mockClear();
    vi.mocked(runProtocol).mockClear();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    try {
      const { lines } = await captureFd3(() =>
        runOnlineBootstrap({
          ...onlineBootstrapParams(configPath),
          eventStream: true,
        }),
      );
      // The bootstrap opened exactly one stream, from the flag it was given.
      expect(vi.mocked(openEventStream).mock.calls).toEqual([[true]]);
      const emitter = vi.mocked(openEventStream).mock.results[0];
      expect(emitter.type).toBe("return");
      expect(emitter.value).toBeDefined();
      // ...and that very object is what runProtocol received.
      const runtime = runtimeOptionsArg(vi.mocked(runProtocol).mock.calls[0]);
      expect(runtime.eventStream).toBe(emitter.value);
      // A clean run loses no persistence, so the stream holds nothing of the
      // bootstrap's own here (runProtocol, which owns the run's events, is mocked).
      expect(lines).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("persists the acceptance's declared deduplicate into the fresh config", async () => {
    // Known before the exchange (the consent surface stated it), so it rides the
    // acceptance hook's first write. Without it a config born of an ONLINE
    // acceptance runs its later recurring exchanges with nothing to hold the
    // partner's presented cardinality to.
    for (const declared of [false, true]) {
      mockSuccessfulExchange(undefined);
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
      const configPath = path.join(dir, "alcove.yaml");
      try {
        await runOnlineBootstrap({
          ...onlineBootstrapParams(configPath),
          expectedPartnerDeduplicate: declared,
        });
        const reloaded = parseExchangeSpec(
          YAML.parse(fs.readFileSync(configPath, "utf8")),
        );
        expect(reloaded.expectedPartnerDeduplicate).toBe(declared);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test("writes no declaration for a party that accepted none", async () => {
    // The online INVITER accepted no invitation, so its fresh config has no
    // binding at all -- an absent field, not a `false` that would refuse a partner
    // legitimately running as the "many" side.
    mockSuccessfulExchange(undefined);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    try {
      await runOnlineBootstrap(onlineBootstrapParams(configPath));
      const raw = fs.readFileSync(configPath, "utf8");
      expect(raw).not.toContain("expected_partner_deduplicate");
      expect(
        parseExchangeSpec(YAML.parse(raw)).expectedPartnerDeduplicate,
      ).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("refreshes a stale declaration surgically on a reused config", async () => {
    // The reuse path writes no fresh config, so the declaration this acceptance
    // consented to reaches the kept config only through the surgical write. A prior
    // acceptance's `true` left standing would refuse the honest partner now
    // presenting `false`; the operator's comment and other keys survive the write.
    mockSuccessfulExchange(undefined);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    writeReusedConfig(configPath);
    fs.appendFileSync(configPath, "expected_partner_deduplicate: true\n");
    try {
      await runOnlineBootstrap({
        ...onlineBootstrapParams(configPath),
        reuseExistingConfig: true,
        expectedPartnerDeduplicate: false,
      });
      const raw = fs.readFileSync(configPath, "utf8");
      expect(raw).toContain("# operator note");
      const reloaded = parseExchangeSpec(YAML.parse(raw));
      expect(reloaded.expectedPartnerDeduplicate).toBe(false);
      expect(reloaded.connection).toEqual({
        channel: "filedrop",
        path: "/tmp/alcove-drop",
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("runOnlineBootstrap", () => {
  test("leaves a reused config's record alone for a caller that owns none", async () => {
    // A caller with no declaration of its own -- the online inviter -- must not
    // have the record its config holds rewritten by the reuse refresh.
    mockSuccessfulExchange(undefined);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    writeReusedConfig(configPath);
    fs.appendFileSync(configPath, "expected_partner_deduplicate: true\n");
    const before = fs.readFileSync(configPath, "utf8");
    try {
      await runOnlineBootstrap({
        ...onlineBootstrapParams(configPath),
        reuseExistingConfig: true,
      });
      expect(fs.readFileSync(configPath, "utf8")).toBe(before);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("keeps a failed reuse-path record refresh non-fatal and reported", async () => {
    // The kept config stands whatever happens to the surgical refresh: here the
    // config path is a directory, so the refresh's read throws. The completed
    // exchange is not undone -- nothing rethrows and no configWriteError is
    // reported (that channel is for the fresh-config write) -- and the failure
    // is reported. getLogger("bootstrap-test") is silenced above, so the warn
    // does not print.
    mockSuccessfulExchange(undefined);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    fs.mkdirSync(configPath);
    const warn = vi.spyOn(getLogger("bootstrap-test"), "warn");
    try {
      const { configWriteError } = await runOnlineBootstrap({
        ...onlineBootstrapParams(configPath),
        reuseExistingConfig: true,
        expectedPartnerDeduplicate: true,
      });
      expect(configWriteError).toBeUndefined();
      expect(fs.statSync(configPath).isDirectory()).toBe(true);
      const warned = warn.mock.calls.map((call) => String(call[0]));
      expect(
        warned.filter((m) => m.includes("recording the duplicate matching")),
      ).toHaveLength(1);
    } finally {
      warn.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("reports a lost reuse-path refresh on fd 3 and in the exit code", async () => {
    // The unattended half of the surgical refresh: the kept configuration
    // stands, the exchange completed and must not be re-run, but the consent
    // record the operator just consented to is not in it. The failure puts a
    // `warning` on the machine-interface stream, and the run has the
    // persistence-loss exit code rather than a clean 0.
    mockSuccessfulExchange(undefined);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    fs.mkdirSync(configPath); // a directory: the refresh's read throws
    try {
      const { value, lines } = await captureFd3(() =>
        runOnlineBootstrap({
          ...onlineBootstrapParams(configPath),
          eventStream: true,
          reuseExistingConfig: true,
          expectedPartnerDeduplicate: true,
        }),
      );
      expect(value.configWriteError).toBeUndefined();
      expect(process.exitCode).toBe(73);
      const messages = lines.map((l) => String(l.message));
      expect(lines.map((l) => l.type)).toEqual(["warning"]);
      expect(lines.map((l) => l.source)).toEqual(["persistenceLoss"]);
      expect(
        messages.filter((m) => m.includes("recording the duplicate matching")),
      ).toHaveLength(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("runOnlineBootstrap", () => {
  test("persists an @path credential as the reference while connecting with the resolved value", async () => {
    // The invite/accept persistence path: the connection has an @path
    // server-password. saveConfig (in the hook) must write the @path, never the
    // secret, while runProtocol receives the resolved value to actually connect.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const pwFile = path.join(dir, "pw");
    fs.writeFileSync(pwFile, "s3cret\n");
    const configPath = path.join(dir, "alcove.yaml");

    let connectionPassedToRunProtocol: SFTPConnectionConfig | undefined;
    vi.mocked(runProtocol).mockImplementation((async (
      ...callArgs: unknown[]
    ) => {
      connectionPassedToRunProtocol = optionsArg(callArgs)
        .connection as SFTPConnectionConfig;
      const writeConfig = optionsArg(callArgs).onlineSetup?.writeConfig as
        (() => void | Promise<void>) | undefined;
      await writeConfig?.();
      return {};
    }) as never);

    try {
      const params = onlineBootstrapParams(configPath);
      const connection: SFTPConnectionConfig = {
        channel: "sftp",
        server: {
          host: "sftp.example.org",
          password: `@${pwFile}`,
          // Pinned (as if established out-of-band or on a prior first-use run), so
          // runOnlineBootstrap's first-use host-key step is a no-op and this test
          // exercises only credential resolution.
          hostKeyFingerprint: "SHA256:" + "A".repeat(43),
        },
      };
      await runOnlineBootstrap({ ...params, connection });

      // runProtocol connected with the resolved secret.
      expect(connectionPassedToRunProtocol?.server.password).toBe("s3cret");

      // The persisted config records the @path reference, not the secret. (Read
      // the value back through the YAML parser rather than as a raw substring: the
      // serializer may line-wrap a long quoted scalar, so a substring check on the
      // file text is brittle across temp-path lengths.)
      const written = fs.readFileSync(configPath, "utf8");
      expect(written).not.toContain("s3cret");
      const parsed = YAML.parse(written) as {
        connection: SFTPConnectionConfig;
      };
      expect(parsed.connection.server.password).toBe(
        `@${path.basename(pwFile)}`,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("connects with credentials the caller already read, without reading the file again", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const pwFile = path.join(dir, "pw");
    const configPath = path.join(dir, "alcove.yaml");

    let connectionPassedToRunProtocol: SFTPConnectionConfig | undefined;
    vi.mocked(runProtocol).mockImplementation((async (
      ...callArgs: unknown[]
    ) => {
      connectionPassedToRunProtocol = optionsArg(callArgs)
        .connection as SFTPConnectionConfig;
      const writeConfig = optionsArg(callArgs).onlineSetup?.writeConfig as
        (() => void | Promise<void>) | undefined;
      await writeConfig?.();
      return {};
    }) as never);

    try {
      const params = onlineBootstrapParams(configPath);
      const connection: SFTPConnectionConfig = {
        channel: "sftp",
        server: {
          host: "sftp.example.org",
          password: `@${pwFile}`,
          hostKeyFingerprint: "SHA256:" + "A".repeat(43),
        },
      };
      await runOnlineBootstrap({
        ...params,
        connection,
        credentials: { password: "already-read" },
      });

      expect(connectionPassedToRunProtocol?.server.password).toBe(
        "already-read",
      );
      const parsed = YAML.parse(fs.readFileSync(configPath, "utf8")) as {
        connection: SFTPConnectionConfig;
      };
      expect(parsed.connection.server.password).toBe(
        `@${path.basename(pwFile)}`,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("persists an @path private-key passphrase as the reference while connecting with the resolved value", async () => {
    // The encrypted-key end-to-end path: the connection has an @path private
    // key and its @path passphrase. saveConfig (in the hook) must write both @path
    // references, never the resolved secrets, while runProtocol receives the
    // resolved passphrase to actually unlock the key.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const keyFile = path.join(dir, "id_ed25519");
    const passFile = path.join(dir, "passphrase");
    fs.writeFileSync(keyFile, "KEYDATA\n");
    fs.writeFileSync(passFile, "unlock-me\n");
    const configPath = path.join(dir, "alcove.yaml");

    let connectionPassedToRunProtocol: SFTPConnectionConfig | undefined;
    vi.mocked(runProtocol).mockImplementation((async (
      ...callArgs: unknown[]
    ) => {
      connectionPassedToRunProtocol = optionsArg(callArgs)
        .connection as SFTPConnectionConfig;
      const writeConfig = optionsArg(callArgs).onlineSetup?.writeConfig as
        (() => void | Promise<void>) | undefined;
      await writeConfig?.();
      return {};
    }) as never);

    try {
      const params = onlineBootstrapParams(configPath);
      const connection: SFTPConnectionConfig = {
        channel: "sftp",
        server: {
          host: "sftp.example.org",
          privateKey: `@${keyFile}`,
          privateKeyPassphrase: `@${passFile}`,
          // Pinned so runOnlineBootstrap's first-use host-key step is a no-op and
          // this test exercises only credential resolution.
          hostKeyFingerprint: "SHA256:" + "A".repeat(43),
        },
      };
      await runOnlineBootstrap({ ...params, connection });

      // runProtocol connected with the resolved secrets.
      expect(connectionPassedToRunProtocol?.server.privateKey).toBe("KEYDATA");
      expect(connectionPassedToRunProtocol?.server.privateKeyPassphrase).toBe(
        "unlock-me",
      );

      // The persisted config records the @path references, not the secrets. On
      // disk the key is snake_case (private_key_passphrase), so read it as a raw
      // record rather than the camelCase SFTPConnectionConfig shape.
      const written = fs.readFileSync(configPath, "utf8");
      expect(written).not.toContain("unlock-me");
      expect(written).not.toContain("KEYDATA");
      const parsed = YAML.parse(written) as {
        connection: { server: Record<string, unknown> };
      };
      expect(parsed.connection.server.private_key).toBe(
        `@${path.basename(keyFile)}`,
      );
      expect(parsed.connection.server.private_key_passphrase).toBe(
        `@${path.basename(passFile)}`,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("refuses a credential @path naming a missing file before the host-key step", async () => {
    // An invite or accept refused from purely local input must not have contacted
    // the server first -- the first-use host-key step is what would, since its
    // probe opens a real transport. A `--server-password @path` naming a missing
    // file is decided from this party's own filesystem, so the credential is read
    // (though applied later) before that step, and the run ends at the refusal --
    // a UsageError, mapped to exit 64 -- with the host-key step never entered.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    const connection: SFTPConnectionConfig = {
      channel: "sftp",
      server: {
        host: "sftp.example.org",
        password: `@${path.join(dir, "absent-password")}`,
      },
    };
    vi.mocked(establishHostKeyTrust).mockClear();
    vi.mocked(runProtocol).mockReset();
    try {
      await expect(
        runOnlineBootstrap({
          ...onlineBootstrapParams(configPath),
          connection,
        }),
      ).rejects.toThrow(UsageError);
      expect(vi.mocked(establishHostKeyTrust)).not.toHaveBeenCalled();
      expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
      expect(fs.existsSync(configPath)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("refuses a first round over the per-set maximum before the host-key step", async () => {
    // Decided from this party's own input, so settled before the step whose
    // first-use probe contacts the server, on an unpinned connection.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    const connection: SFTPConnectionConfig = {
      channel: "sftp",
      server: { host: "sftp.example.org" },
    };
    const refusal = new RoundSetLimitError(
      "first round too large for one file",
      "over-set-maximum",
    );
    vi.mocked(assertFirstRoundFits).mockImplementationOnce(() => {
      throw refusal;
    });
    vi.mocked(establishHostKeyTrust).mockClear();
    vi.mocked(runProtocol).mockReset();
    try {
      await expect(
        runOnlineBootstrap({
          ...onlineBootstrapParams(configPath),
          connection,
        }),
      ).rejects.toBe(refusal);
      expect(vi.mocked(establishHostKeyTrust)).not.toHaveBeenCalled();
      expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
      expect(fs.existsSync(configPath)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("dials the connection the host-key step pinned", async () => {
    // The other half of reading the credential files early: the connection handed
    // to runProtocol is still cloned AFTER the host-key step, so the pin that step
    // writes onto the original is what the real open() enforces. A clone taken at
    // the read instead would hold the resolved credential and no pin, and dial an
    // unverified server -- so the run driven here supplies both.
    const FP = "SHA256:" + "D".repeat(43);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    const pwFile = path.join(dir, "pw");
    fs.writeFileSync(pwFile, "s3cret\n");
    const connection: SFTPConnectionConfig = {
      channel: "sftp",
      server: { host: "sftp.example.org", password: `@${pwFile}` },
    };

    // Stands in for the interactive terminal the first-use step prompts at.
    vi.mocked(assertHostKeyTrustCanBeEstablished).mockImplementationOnce(
      () => {},
    );
    vi.mocked(establishHostKeyTrust).mockImplementationOnce((async (
      conn: SFTPConnectionConfig,
    ) => {
      conn.server.hostKeyFingerprint = FP;
    }) as never);
    let connectionPassedToRunProtocol: SFTPConnectionConfig | undefined;
    vi.mocked(runProtocol).mockImplementation((async (
      ...callArgs: unknown[]
    ) => {
      connectionPassedToRunProtocol = optionsArg(callArgs)
        .connection as SFTPConnectionConfig;
      await writeConfigArg(callArgs)();
      return {};
    }) as never);

    try {
      await runOnlineBootstrap({
        ...onlineBootstrapParams(configPath),
        connection,
      });
      expect(connectionPassedToRunProtocol?.server.hostKeyFingerprint).toBe(FP);
      // And the credential read before that step still reached the same object.
      expect(connectionPassedToRunProtocol?.server.password).toBe("s3cret");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test.each([
    {
      keeps: "no configuration",
      params: {},
      persistence: (configPath: string) => ({
        mode: "save-with-config",
        configPath,
      }),
    },
    {
      keeps: "a configuration naming the server",
      params: { reuseExistingConfig: true, namesKeptServer: true },
      persistence: (configPath: string) => ({ mode: "write-now", configPath }),
    },
    {
      keeps: "a configuration naming another server",
      params: { reuseExistingConfig: true, namesKeptServer: false },
      persistence: (configPath: string) => ({
        mode: "ephemeral",
        keptConfigPath: configPath,
      }),
    },
    {
      keeps: "a configuration not said to name the server",
      params: { reuseExistingConfig: true },
      persistence: (configPath: string) => ({
        mode: "ephemeral",
        keptConfigPath: configPath,
      }),
    },
  ])(
    "a run keeping $keeps saves a first-use pin accordingly",
    async ({ params, persistence }) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
      const configPath = path.join(dir, "alcove.yaml");
      const stopped = new Error("stopped at the host-key step");
      vi.mocked(assertHostKeyTrustCanBeEstablished).mockImplementationOnce(
        () => {},
      );
      vi.mocked(establishHostKeyTrust).mockClear();
      vi.mocked(establishHostKeyTrust).mockRejectedValueOnce(stopped);
      try {
        await expect(
          runOnlineBootstrap({
            ...onlineBootstrapParams(configPath),
            connection: {
              channel: "sftp",
              server: { host: "sftp.example.org" },
            },
            ...params,
          }),
        ).rejects.toBe(stopped);
        expect(
          vi.mocked(establishHostKeyTrust).mock.calls[0]?.[1].persistence,
        ).toEqual(persistence(configPath));
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  test("names undeclared columns once, before the host-key step", async () => {
    // The host-key step's first-use probe opens a transport to the server, so
    // the notice must already be on stderr and fd 3 when it starts, and
    // runProtocol must be told so, or its own pass would raise it again.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    const base = onlineBootstrapParams(configPath);
    const undeclaredColumns = ["notes"];
    const notice = undeclaredColumnsNotice({
      ...base.prepared,
      undeclaredColumns,
    });
    const connection: SFTPConnectionConfig = {
      channel: "sftp",
      server: { host: "sftp.example.org" },
    };
    let noticeEventsAtHostKeyStep: number | undefined;
    vi.mocked(preflightRun).mockClear();
    vi.mocked(establishHostKeyTrust).mockClear();
    vi.mocked(assertHostKeyTrustCanBeEstablished).mockImplementationOnce(
      () => {},
    );
    vi.mocked(establishHostKeyTrust).mockImplementationOnce((async () => {
      noticeEventsAtHostKeyStep = vi
        .mocked(fs.writeSync)
        .mock.calls.filter(
          ([fd, buffer]) =>
            fd === 3 && String(buffer).includes('"undeclaredColumns"'),
        ).length;
    }) as never);
    mockSuccessfulExchange(undefined);
    vi.mocked(runProtocol).mockClear();
    try {
      const { lines } = await captureFd3(() =>
        runOnlineBootstrap({
          ...base,
          connection,
          prepared: { ...base.prepared, undeclaredColumns },
          eventStream: true,
        }),
      );
      expect(notice).toBeDefined();
      expect(vi.mocked(preflightRun)).toHaveBeenCalledTimes(1);
      await expect(
        vi.mocked(preflightRun).mock.results[0].value,
      ).resolves.toMatchObject({ undeclaredColumnsWarned: true });
      expect(vi.mocked(establishHostKeyTrust)).toHaveBeenCalledTimes(1);
      const [warned] = vi.mocked(preflightRun).mock.invocationCallOrder;
      const [trusted] = vi.mocked(establishHostKeyTrust).mock
        .invocationCallOrder;
      expect(warned).toBeLessThan(trusted);
      expect(noticeEventsAtHostKeyStep).toBe(1);
      expect(
        lines.filter(
          (l) => l.type === "warning" && l.source === "undeclaredColumns",
        ),
      ).toEqual([expect.objectContaining({ message: notice })]);
      expect(
        optionsArg(vi.mocked(runProtocol).mock.calls[0])
          .undeclaredColumnsWarned,
      ).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // A recovery note must point the user at `alcove exchange` only when the config
  // is actually on disk. These tests spy on the (silenced) named logger that
  // runOnlineBootstrap resolves internally via getLogger(loggerName).
  const RECOVERY_NOTE = "retry with 'alcove exchange'";

  test("notes the config is on disk when the exchange fails after the config was written", async () => {
    // Hook writes the config (real saveConfig), then the exchange fails. The user
    // must be told the config + key are on disk so they retry with
    // `alcove exchange` rather than re-inviting.
    vi.mocked(runProtocol).mockImplementation((async (
      ...callArgs: unknown[]
    ) => {
      const writeConfig = writeConfigArg(callArgs);
      await writeConfig();
      throw new Error("data exchange failed");
    }) as never);

    const log = getLogger("bootstrap-recovery-test");
    log.setLevel("silent");
    const errorSpy = vi.spyOn(log, "error");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    try {
      await expect(
        runOnlineBootstrap({
          ...onlineBootstrapParams(configPath),
          loggerName: "bootstrap-recovery-test",
        }),
      ).rejects.toThrow("data exchange failed");
      expect(fs.existsSync(configPath)).toBe(true);
      expect(
        errorSpy.mock.calls.some(
          (c) => typeof c[0] === "string" && c[0].includes(RECOVERY_NOTE),
        ),
      ).toBe(true);
    } finally {
      errorSpy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("does not log a config-on-disk note when the handshake fails", async () => {
    // The handshake fails before the hook runs, so the config is not on disk; no
    // recovery note must claim otherwise.
    vi.mocked(runProtocol).mockImplementation((async () => {
      throw new Error("partner declined the invitation");
    }) as never);

    const log = getLogger("bootstrap-recovery-test");
    log.setLevel("silent");
    const errorSpy = vi.spyOn(log, "error");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    try {
      await expect(
        runOnlineBootstrap({
          ...onlineBootstrapParams(configPath),
          loggerName: "bootstrap-recovery-test",
        }),
      ).rejects.toThrow("partner declined");
      expect(fs.existsSync(configPath)).toBe(false);
      expect(
        errorSpy.mock.calls.some(
          (c) => typeof c[0] === "string" && c[0].includes(RECOVERY_NOTE),
        ),
      ).toBe(false);
    } finally {
      errorSpy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("with reuseExistingConfig does not log a recovery note when the handshake fails before the key is saved", async () => {
    // Reuse keeps a pre-existing config (on disk), but a pre-handshake failure
    // (declined, expired, unreachable) never reaches the hook, so runProtocol never
    // saves the rotated key. The recovery note must not fire: `alcove exchange`
    // would fail on the missing key. This guards the keyPersisted gate -- before
    // it, `reuseExistingConfig` alone fired the note regardless of the key.
    vi.mocked(runProtocol).mockImplementation((async () => {
      throw new Error("partner declined the invitation");
    }) as never);

    const log = getLogger("bootstrap-recovery-test");
    log.setLevel("silent");
    const errorSpy = vi.spyOn(log, "error");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    try {
      fs.writeFileSync(configPath, "channel: filedrop\npath: /mnt/share\n");
      await expect(
        runOnlineBootstrap({
          ...onlineBootstrapParams(configPath),
          loggerName: "bootstrap-recovery-test",
          reuseExistingConfig: true,
        }),
      ).rejects.toThrow("partner declined");
      expect(
        errorSpy.mock.calls.some(
          (c) => typeof c[0] === "string" && c[0].includes(RECOVERY_NOTE),
        ),
      ).toBe(false);
    } finally {
      errorSpy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("with reuseExistingConfig logs the recovery note when the exchange fails after the handshake", async () => {
    // The complement of the test above: the handshake succeeds (hook reached, so
    // the rotated key is saved) and the reused config is on disk, then the exchange
    // fails. Both files are present, so the note must point at `alcove exchange`.
    vi.mocked(runProtocol).mockImplementation((async (
      ...callArgs: unknown[]
    ) => {
      const writeConfig = writeConfigArg(callArgs);
      await writeConfig();
      throw new Error("data exchange failed");
    }) as never);

    const log = getLogger("bootstrap-recovery-test");
    log.setLevel("silent");
    const errorSpy = vi.spyOn(log, "error");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    try {
      fs.writeFileSync(configPath, "channel: filedrop\npath: /mnt/share\n");
      await expect(
        runOnlineBootstrap({
          ...onlineBootstrapParams(configPath),
          loggerName: "bootstrap-recovery-test",
          reuseExistingConfig: true,
        }),
      ).rejects.toThrow("data exchange failed");
      expect(
        errorSpy.mock.calls.some(
          (c) => typeof c[0] === "string" && c[0].includes(RECOVERY_NOTE),
        ),
      ).toBe(true);
    } finally {
      errorSpy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  /**
   * The rendered refusal an interactive online run's payload-column
   * confirmation returns when the operator declines, for a configuration that
   * `reuseExistingConfig` keeps or one the run writes.
   */
  async function declinedPayloadFillMessage(
    reuseExistingConfig: boolean,
  ): Promise<string> {
    vi.mocked(promptConfirm).mockResolvedValue(false);
    let message: string | undefined;
    vi.mocked(runProtocol).mockImplementation((async (
      ...callArgs: unknown[]
    ) => {
      const confirm = optionsArg(callArgs).onPayloadReceiveFill;
      expect(confirm).toBeTypeOf("function");
      const answer = await confirm!(["notes"]);
      expect(answer.accepted).toBe(false);
      if (!answer.accepted) message = renderFailureForOperator(answer.refusal);
      throw new Error("declined the payload columns");
    }) as never);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    try {
      fs.writeFileSync(configPath, "channel: filedrop\npath: /mnt/share\n");
      await expect(
        runOnlineBootstrap({
          ...onlineBootstrapParams(configPath),
          interactive: true,
          reuseExistingConfig,
        }),
      ).rejects.toThrow("declined the payload columns");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    expect(message).toBeDefined();
    return message!;
  }

  test("a declined payload-column confirmation on a kept configuration advises running again", async () => {
    const message = await declinedPayloadFillMessage(true);
    expect(message).toContain(
      "\nRun the exchange again to be asked again, or ask your partner about the columns.",
    );
    expect(message).not.toContain("no configuration was written");
  });

  test("a declined payload-column confirmation on a configuration the run writes says none was written", async () => {
    const message = await declinedPayloadFillMessage(false);
    expect(message).toContain(", and no configuration was written.\n");
    expect(message).toContain("\nAsk your partner about the columns.");
    expect(message).not.toContain("Run the exchange again");
  });

  /**
   * The lines `runOnlineBootstrap` logs at error level for a run whose
   * runProtocol rejects with `failure`, after invoking the hook when
   * `reachHook` is set.
   */
  async function errorLinesAfterFailure(params: {
    failure: Error;
    reachHook: boolean;
    reuseExistingConfig: boolean;
    keyStore?: KeyStore;
  }): Promise<{
    lines: string[];
    configPath: string;
    keyPath: string;
    onlineSetup: RunProtocolOptions["onlineSetup"];
  }> {
    let onlineSetup: RunProtocolOptions["onlineSetup"];
    vi.mocked(runProtocol).mockImplementation((async (
      ...callArgs: unknown[]
    ) => {
      onlineSetup = optionsArg(callArgs).onlineSetup;
      if (params.reachHook) await writeConfigArg(callArgs)();
      throw params.failure;
    }) as never);
    const log = getLogger("bootstrap-recovery-test");
    log.setLevel("silent");
    const lines: string[] = [];
    const errorSpy = vi
      .spyOn(log, "error")
      .mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(" "));
      });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    const bootstrapParams = {
      ...onlineBootstrapParams(configPath),
      loggerName: "bootstrap-recovery-test",
      reuseExistingConfig: params.reuseExistingConfig,
      ...(params.keyStore !== undefined ? { keyStore: params.keyStore } : {}),
    };
    try {
      if (params.reuseExistingConfig)
        fs.writeFileSync(configPath, "channel: filedrop\npath: /mnt/share\n");
      await expect(runOnlineBootstrap(bootstrapParams)).rejects.toBe(
        params.failure,
      );
      return {
        lines,
        configPath,
        keyPath: bootstrapParams.keyPath,
        onlineSetup,
      };
    } finally {
      errorSpy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // runProtocol states the step for a run that saved its key file and stopped
  // before the hook, from the configuration this passes it
  // (protocol.test.ts, "an online setup cut between its key-file save and its
  // configuration step"); the bootstrap adds no line of its own.
  test.each([false, true])(
    "a run with reuseExistingConfig %s that ends before its hook passes runProtocol its configuration and logs nothing itself",
    async (reuseExistingConfig) => {
      const { lines, configPath, onlineSetup } = await errorLinesAfterFailure({
        failure: new Error("the exchange directory went away"),
        reachHook: false,
        reuseExistingConfig,
      });
      expect(onlineSetup).toEqual({
        configPath,
        kept: reuseExistingConfig,
        writeConfig: expect.any(Function),
      });
      expect(lines).toEqual([]);
    },
  );

  test("a run that reached the hook keeps the retry note", async () => {
    const { lines, configPath, keyPath } = await errorLinesAfterFailure({
      failure: new Error("data exchange failed"),
      reachHook: true,
      reuseExistingConfig: false,
    });
    expect(lines).toEqual([
      `the configuration at ${configPath} and the rotated key at ${keyPath} ` +
        `are on disk; retry with 'alcove exchange' to recover without ` +
        `re-inviting.`,
    ]);
  });

  test("a run that reached the hook with its key in Vault names the secret in the retry note", async () => {
    const { lines, configPath } = await errorLinesAfterFailure({
      failure: new Error("data exchange failed"),
      reachHook: true,
      reuseExistingConfig: true,
      keyStore: vaultStoreStub(),
    });
    expect(lines).toEqual([
      `the configuration at ${configPath} and the rotated key in ` +
        `${VAULT_SECRET} are saved; retry with 'alcove exchange' to recover ` +
        `without re-inviting.`,
    ]);
  });

  test("resolves interrupted, with the recovery note, when a signal cuts the run short after the handshake", async () => {
    vi.mocked(runProtocol).mockImplementation((async (
      ...callArgs: unknown[]
    ) => {
      const writeConfig = writeConfigArg(callArgs);
      await writeConfig();
      return { outcome: "interrupted" };
    }) as never);

    const log = getLogger("bootstrap-recovery-test");
    log.setLevel("silent");
    const errorSpy = vi.spyOn(log, "error");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    try {
      const result = await runOnlineBootstrap({
        ...onlineBootstrapParams(configPath),
        loggerName: "bootstrap-recovery-test",
      });
      expect(result).toEqual({ outcome: "interrupted" });
      expect(fs.existsSync(configPath)).toBe(true);
      expect(
        errorSpy.mock.calls.some(
          (c) => typeof c[0] === "string" && c[0].includes(RECOVERY_NOTE),
        ),
      ).toBe(true);
    } finally {
      errorSpy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// --- logOnlineBootstrapOutcome ----------------------------------------------

describe("logOnlineBootstrapOutcome", () => {
  test("an interrupted run reports nothing", () => {
    const log = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    } as unknown as ReturnType<typeof getLogger>;
    logOnlineBootstrapOutcome(log, {
      outcome: "interrupted",
      configFile: "/tmp/alcove.yaml",
      keyFile: "/tmp/.alcove.key",
    });
    expect(log.info).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
  });

  test("a clean run reports both files saved", () => {
    const log = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    } as unknown as ReturnType<typeof getLogger>;
    logOnlineBootstrapOutcome(log, {
      outcome: "completed",
      configFile: "alcove.yaml",
      keyFile: ".alcove.key",
    });
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledTimes(1);
    expect(vi.mocked(log.info).mock.calls[0][0]).toContain(
      "saved config to alcove.yaml",
    );
  });

  test("a config-write failure logs at error level and does not claim the config was saved", () => {
    const log = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    } as unknown as ReturnType<typeof getLogger>;
    const exitCodeBefore = process.exitCode;
    logOnlineBootstrapOutcome(log, {
      outcome: "completed",
      configFile: "alcove.yaml",
      keyFile: ".alcove.key",
      configWriteError: new Error("permission denied"),
    });
    // The summary moves no process state: the exit code that keeps a wrapper
    // gating on exit status from reading a rotated key with no configuration as a
    // completed setup is set where the write failed, not here.
    expect(process.exitCode).toBe(exitCodeBefore);
    expect(log.info).not.toHaveBeenCalled();
    // Logged at error level (not warn) so it stays visible at --log-level=error,
    // where the underlying hook error it references is also shown.
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.error).toHaveBeenCalledTimes(1);
    const msg = vi.mocked(log.error).mock.calls[0][0] as string;
    // The rotated key is still reported saved; the config is reported NOT written.
    expect(msg).toContain("rotated key was saved to .alcove.key");
    expect(msg).toContain("could not be written to alcove.yaml");
    expect(msg).not.toContain("saved config to");
  });

  test("a reused config reports the existing config and the rotated key", () => {
    const log = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    } as unknown as ReturnType<typeof getLogger>;
    logOnlineBootstrapOutcome(log, {
      outcome: "completed",
      configFile: "alcove.yaml",
      keyFile: ".alcove.key",
      reuseExistingConfig: true,
    });
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledTimes(1);
    const msg = vi.mocked(log.info).mock.calls[0][0] as string;
    expect(msg).toContain("reused the existing configuration");
    expect(msg).toContain("rotated key");
  });

  test("a reused config whose key went to Vault names the secret, not the key file", () => {
    const log = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    } as unknown as ReturnType<typeof getLogger>;
    logOnlineBootstrapOutcome(log, {
      outcome: "completed",
      configFile: "alcove.yaml",
      keyFile: ".alcove.key",
      keyStore: vaultStoreStub(),
      reuseExistingConfig: true,
    });
    const msg = vi.mocked(log.info).mock.calls[0][0] as string;
    expect(msg).toContain(`saved the rotated key in ${VAULT_SECRET}.`);
    expect(msg).not.toContain(".alcove.key");
    expect(msg).not.toContain("key file");
  });
});

// --- runOnlineBootstrap: reuse + write-time re-gate --------------------------

describe("runOnlineBootstrap", () => {
  test("with reuseExistingConfig keeps the existing config and reports no write error", async () => {
    // The hook is a no-op when reusing: the pre-existing config is left as-is and
    // only the rotated key (saved by runProtocol) lands.
    vi.mocked(runProtocol).mockImplementation((async (
      ...callArgs: unknown[]
    ) => {
      const writeConfig = writeConfigArg(callArgs);
      await writeConfig();
      return {};
    }) as never);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    try {
      const existing = "channel: filedrop\npath: /mnt/share\n# user-authored\n";
      fs.writeFileSync(configPath, existing);
      const { configWriteError } = await runOnlineBootstrap({
        ...onlineBootstrapParams(configPath),
        reuseExistingConfig: true,
      });
      expect(configWriteError).toBeUndefined();
      // The user's config is untouched: reuse never rewrites it.
      expect(fs.readFileSync(configPath, "utf8")).toBe(existing);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("re-gates the config write: a config appearing after the check is not silently overwritten", async () => {
    // Emulate runProtocol's hook handling: a hook failure is captured as
    // configWriteError (non-fatal), not propagated -- the same contract the
    // real runProtocol upholds.
    vi.mocked(runProtocol).mockImplementation((async (
      ...callArgs: unknown[]
    ) => {
      const writeConfig = writeConfigArg(callArgs);
      try {
        await writeConfig();
        return {};
      } catch (err) {
        return { configWriteError: err };
      }
    }) as never);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    try {
      // A config "appears" between the pre-network conflict check and the write.
      const existing = "channel: filedrop\npath: /mnt/share\n# pre-existing\n";
      fs.writeFileSync(configPath, existing);
      // reuseExistingConfig is NOT set: this is the write-fresh path, so the hook
      // must detect the appeared file and refuse rather than overwrite it.
      const { configWriteError } = await runOnlineBootstrap(
        onlineBootstrapParams(configPath),
      );
      expect(configWriteError).toBeInstanceOf(UsageError);
      // The pre-existing file is left untouched -- not silently overwritten.
      expect(fs.readFileSync(configPath, "utf8")).toBe(existing);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("refuses a config that appears after its re-gate, leaving it as it was", async () => {
    vi.mocked(runProtocol).mockImplementation((async (
      ...callArgs: unknown[]
    ) => {
      const writeConfig = writeConfigArg(callArgs);
      try {
        await writeConfig();
        return {};
      } catch (err) {
        return { configWriteError: err };
      }
    }) as never);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const configPath = path.join(dir, "alcove.yaml");
    const existing = "channel: filedrop\npath: /mnt/share\n# pre-existing\n";
    fs.writeFileSync(configPath, existing);
    const realLstat = fs.lstatSync;
    const spy = vi.spyOn(fs, "lstatSync").mockImplementation(((
      target: fs.PathLike,
      options?: fs.StatSyncOptions,
    ) => {
      if (target === configPath)
        throw Object.assign(new Error("ENOENT: no such file or directory"), {
          code: "ENOENT",
        });
      return realLstat(target, options);
    }) as typeof fs.lstatSync);
    try {
      const { configWriteError } = await runOnlineBootstrap(
        onlineBootstrapParams(configPath),
      );
      expect(configWriteError).toBeInstanceOf(UsageError);
      expect((configWriteError as Error).message).toContain(
        "refusing to overwrite",
      );
      expect(fs.readFileSync(configPath, "utf8")).toBe(existing);
    } finally {
      spy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// --- diffConnectionAgainstTarget ---------------------------------------------
// These compare a saved config against the connection the live exchange will
// actually use (a built RunnableConnectionConfig, as connectionFromURL would
// produce), so the diff's verdict matches the live connection field for field.
// URL-specific parsing (port truthiness, path "/", percent-encoding) lives in
// connectionFromURL and is tested above.

describe("diffConnectionAgainstTarget", () => {
  test("an agreeing sftp config has no conflicts or warnings", () => {
    const existing: ConnectionConfig = {
      channel: "sftp",
      server: {
        host: "host",
        port: 2222,
        path: "/drop",
        username: "alice",
        password: "s3cr3t",
      },
    };
    const target: RunnableConnectionConfig = {
      channel: "sftp",
      server: {
        host: "host",
        port: 2222,
        path: "/drop",
        username: "alice",
        password: "s3cr3t",
      },
    };
    const r = diffConnectionAgainstTarget(existing, target);
    expect(r.conflicts).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  test("a host mismatch is a conflict (which drop)", () => {
    const existing: ConnectionConfig = {
      channel: "sftp",
      server: { host: "other-host" },
    };
    const target: RunnableConnectionConfig = {
      channel: "sftp",
      server: { host: "host", path: "/drop" },
    };
    const r = diffConnectionAgainstTarget(existing, target);
    expect(r.conflicts.map((d) => d.field)).toContain("connection.server.host");
  });

  test("host comparison is case-insensitive (same endpoint)", () => {
    // DNS is case-insensitive, and the live connection uses the host as-is, so a
    // case-only difference must not abort.
    const existing: ConnectionConfig = {
      channel: "sftp",
      server: { host: "host.example.com" },
    };
    const target: RunnableConnectionConfig = {
      channel: "sftp",
      server: { host: "Host.Example.COM" },
    };
    const r = diffConnectionAgainstTarget(existing, target);
    expect(r.conflicts).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  test("an sftp path mismatch is a conflict (which drop)", () => {
    const existing: ConnectionConfig = {
      channel: "sftp",
      server: { host: "host", path: "/old" },
    };
    const target: RunnableConnectionConfig = {
      channel: "sftp",
      server: { host: "host", path: "/new" },
    };
    const r = diffConnectionAgainstTarget(existing, target);
    expect(r.conflicts.map((d) => d.field)).toContain("connection.server.path");
  });

  test("a trailing-slash-only path difference is not a conflict", () => {
    // FileSyncConnection strips a single trailing slash, so /drop and /drop/ are
    // the same directory at runtime.
    const existing: ConnectionConfig = {
      channel: "sftp",
      server: { host: "host", path: "/drop" },
    };
    const target: RunnableConnectionConfig = {
      channel: "sftp",
      server: { host: "host", path: "/drop/" },
    };
    const r = diffConnectionAgainstTarget(existing, target);
    expect(r.conflicts).toEqual([]);
  });

  describe("an @path credential", () => {
    const folder = path.join(os.tmpdir(), "alcove-reconcile-folder");
    const configFile = path.join(folder, "alcove.yaml");
    const withPassword = (password: string): ConnectionConfig => ({
      channel: "sftp",
      server: { host: "host", password },
    });
    const targetWithPassword = (
      password: string,
    ): RunnableConnectionConfig => ({
      channel: "sftp",
      server: { host: "host", password },
    });

    test("names one file written relative to the config's folder and absolute on the command line", () => {
      const r = diffConnectionAgainstTarget(
        withPassword("@secrets/pw"),
        targetWithPassword(`@${path.join(folder, "secrets", "pw")}`),
        configFile,
      );
      expect(r.warnings).toEqual([]);
    });

    test("names one file where the command line reaches it through a linked folder", () => {
      const real = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-diff-real-"));
      const linkParent = fs.mkdtempSync(
        path.join(os.tmpdir(), "alcove-diff-link-"),
      );
      const linked = path.join(linkParent, "folder");
      fs.symlinkSync(real, linked);
      fs.writeFileSync(path.join(real, "pw"), "x");
      try {
        const r = diffConnectionAgainstTarget(
          withPassword("@pw"),
          targetWithPassword(`@${path.join(linked, "pw")}`),
          path.join(real, "alcove.yaml"),
        );
        expect(r.warnings).toEqual([]);
      } finally {
        fs.rmSync(real, { recursive: true, force: true });
        fs.rmSync(linkParent, { recursive: true, force: true });
      }
    });

    test("is judged by the file where the command line goes through a link and a ..", () => {
      const base = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), "alcove-diff-dots-")),
      );
      const cwd = process.cwd();
      try {
        fs.mkdirSync(path.join(base, "e", "sub"), { recursive: true });
        fs.mkdirSync(path.join(base, "w2"));
        fs.writeFileSync(path.join(base, "e", "pw"), "x");
        fs.writeFileSync(path.join(base, "w2", "pw"), "x");
        const target = path.join(base, "e", "sub");
        const link = path.join(base, "w2", "link");
        fs.symlinkSync(target, link);
        const opened = parentThroughLink(link, target);
        const other =
          opened === path.join(base, "e")
            ? path.join(base, "w2")
            : path.join(base, "e");
        process.chdir(path.join(base, "w2"));
        const configPath = path.join(base, "cfg", "alcove.yaml");
        expect(
          diffConnectionAgainstTarget(
            withPassword(`@${path.join(opened, "pw")}`),
            targetWithPassword("@link/../pw"),
            configPath,
          ).warnings,
        ).toEqual([]);
        expect(
          diffConnectionAgainstTarget(
            withPassword(`@${path.join(other, "pw")}`),
            targetWithPassword("@link/../pw"),
            configPath,
          ).warnings,
        ).toEqual(["password: differs from the saved value"]);
      } finally {
        process.chdir(cwd);
        fs.rmSync(base, { recursive: true, force: true });
      }
    });

    test("differs where the same relative text names a file under each folder", () => {
      const r = diffConnectionAgainstTarget(
        withPassword("@secrets/pw"),
        targetWithPassword("@secrets/pw"),
        configFile,
      );
      expect(r.warnings).toEqual(["password: differs from the saved value"]);
    });

    test("is the same where both are written relative and the working directory is the config's folder", () => {
      const r = diffConnectionAgainstTarget(
        withPassword("@secrets/pw"),
        targetWithPassword("@secrets/pw"),
        path.join(process.cwd(), "alcove.yaml"),
      );
      expect(r.warnings).toEqual([]);
    });
  });

  test("a path the target omits is not flagged", () => {
    const existing: ConnectionConfig = {
      channel: "sftp",
      server: { host: "host", path: "/drop" },
    };
    const target: RunnableConnectionConfig = {
      channel: "sftp",
      server: { host: "host" },
    };
    const r = diffConnectionAgainstTarget(existing, target);
    expect(r.conflicts).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  test("a differing port warns (how you reach), not conflicts", () => {
    const existing: ConnectionConfig = {
      channel: "sftp",
      server: { host: "host", port: 22 },
    };
    const target: RunnableConnectionConfig = {
      channel: "sftp",
      server: { host: "host", port: 2222 },
    };
    const r = diffConnectionAgainstTarget(existing, target);
    expect(r.conflicts).toEqual([]);
    expect(r.warnings.some((w) => w.includes("2222"))).toBe(true);
  });

  test("a target port equal to the config is silent", () => {
    const existing: ConnectionConfig = {
      channel: "sftp",
      server: { host: "host", port: 2222 },
    };
    const target: RunnableConnectionConfig = {
      channel: "sftp",
      server: { host: "host", port: 2222 },
    };
    const r = diffConnectionAgainstTarget(existing, target);
    expect(r.warnings).toEqual([]);
  });

  test("the default port 22 against an unset config is silent", () => {
    // An unset config port means the SFTP default (22), so a target restating 22
    // is not a divergence and must not warn.
    const existing: ConnectionConfig = {
      channel: "sftp",
      server: { host: "host" },
    };
    const target: RunnableConnectionConfig = {
      channel: "sftp",
      server: { host: "host", port: 22 },
    };
    const r = diffConnectionAgainstTarget(existing, target);
    expect(r.conflicts).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  test("a non-default port against an unset config warns", () => {
    const existing: ConnectionConfig = {
      channel: "sftp",
      server: { host: "host" },
    };
    const target: RunnableConnectionConfig = {
      channel: "sftp",
      server: { host: "host", port: 2222 },
    };
    const r = diffConnectionAgainstTarget(existing, target);
    expect(r.warnings.some((w) => w.includes("2222"))).toBe(true);
  });

  test("credentials the target omits are not flagged", () => {
    const existing: ConnectionConfig = {
      channel: "sftp",
      server: { host: "host", username: "alice", password: "s3cr3t" },
    };
    const target: RunnableConnectionConfig = {
      channel: "sftp",
      server: { host: "host" },
    };
    const r = diffConnectionAgainstTarget(existing, target);
    expect(r.conflicts).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  test("differing credentials warn without echoing the value", () => {
    const existing: ConnectionConfig = {
      channel: "sftp",
      server: { host: "host", username: "bob", password: "saved-secret" },
    };
    const target: RunnableConnectionConfig = {
      channel: "sftp",
      server: { host: "host", username: "alice", password: "new-secret" },
    };
    const r = diffConnectionAgainstTarget(existing, target);
    expect(r.conflicts).toEqual([]);
    const joined = r.warnings.join(" | ");
    expect(joined).toContain("username");
    expect(joined).toContain("password");
    // No credential value -- saved or specified -- is ever echoed in a warning.
    expect(joined).not.toContain("saved-secret");
    expect(joined).not.toContain("new-secret");
    expect(joined).not.toContain("alice");
  });

  test("a differing private key warns without echoing it", () => {
    const existing: ConnectionConfig = {
      channel: "sftp",
      server: { host: "host", privateKey: "saved-key" },
    };
    const target: RunnableConnectionConfig = {
      channel: "sftp",
      server: { host: "host", privateKey: "new-key" },
    };
    const joined = diffConnectionAgainstTarget(existing, target).warnings.join(
      " | ",
    );
    expect(joined).toContain("private key");
    expect(joined).not.toContain("saved-key");
    expect(joined).not.toContain("new-key");
  });

  test("a channel mismatch warns and compares nothing else (file-sync)", () => {
    // file:// vs sftp:// is a legitimate different way of reaching the same drop;
    // it warns and short-circuits the per-channel fields rather than aborting.
    const existing: ConnectionConfig = {
      channel: "filedrop",
      path: "/mnt/share",
    };
    const target: RunnableConnectionConfig = {
      channel: "sftp",
      server: { host: "host", path: "/drop" },
    };
    const r = diffConnectionAgainstTarget(existing, target);
    expect(r.conflicts).toEqual([]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain("channel");
  });

  test("a filedrop path mismatch is a conflict", () => {
    const existing: ConnectionConfig = {
      channel: "filedrop",
      path: "/mnt/other",
    };
    const target: RunnableConnectionConfig = {
      channel: "filedrop",
      path: "/mnt/share/drop",
    };
    const r = diffConnectionAgainstTarget(existing, target);
    expect(r.conflicts.map((d) => d.field)).toContain("connection.path");
  });

  test("a filedrop trailing-slash-only difference is not a conflict", () => {
    const existing: ConnectionConfig = {
      channel: "filedrop",
      path: "/mnt/share",
    };
    const target: RunnableConnectionConfig = {
      channel: "filedrop",
      path: "/mnt/share/",
    };
    const r = diffConnectionAgainstTarget(existing, target);
    expect(r.conflicts).toEqual([]);
  });

  test("a filedrop path differing only by multiple trailing slashes is not a conflict", () => {
    // FileSyncConnection.open strips ALL trailing slashes from a filedrop path, so
    // "/drop//" and "/drop" are the same drop -- the diff must not over-abort.
    const existing: ConnectionConfig = {
      channel: "filedrop",
      path: "/mnt/share",
    };
    const target: RunnableConnectionConfig = {
      channel: "filedrop",
      path: "/mnt/share//",
    };
    const r = diffConnectionAgainstTarget(existing, target);
    expect(r.conflicts).toEqual([]);
  });

  test("a filedrop path differing only by backslashes is not a conflict", () => {
    // FileSyncConnection.open folds backslashes to forward slashes on a filedrop
    // path, so "C:\\drop" and "C:/drop" are the same drop to the live connection.
    const existing: ConnectionConfig = {
      channel: "filedrop",
      path: "C:\\share\\drop",
    };
    const target: RunnableConnectionConfig = {
      channel: "filedrop",
      path: "C:/share/drop",
    };
    const r = diffConnectionAgainstTarget(existing, target);
    expect(r.conflicts).toEqual([]);
  });
});

// --- loadInputRows -----------------------------------------------------------

describe("loadInputRows", () => {
  test("a CSV piped via `-` yields the same rows as the equivalent file (invite path)", async () => {
    // invite reads its input through loadInputRows with allowStdin enabled; a CSV
    // piped through stdin must parse to the same rows and columns as the file.
    const csv = "first_name,last_name,dob\nAlice,Smith,1990-01-02\n";
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-loadrows-"));
    try {
      const file = path.join(dir, "in.csv");
      fs.writeFileSync(file, csv);
      const fromFile = await loadInputRows(file, { allowStdin: true });
      const fromStdin = await withStdin(streamOf(csv), () =>
        loadInputRows("-", { allowStdin: true }),
      );
      expect(fromStdin).toEqual(fromFile);
      expect(fromStdin.columns).toEqual(["first_name", "last_name", "dob"]);
      expect(fromStdin.rawRows).toEqual([
        { first_name: "Alice", last_name: "Smith", dob: "1990-01-02" },
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a dataset with no data rows refuses, from a file or stdin", async () => {
    // An empty file and a header-only one are both well-formed CSV: the parser
    // reports nothing and every stage downstream accepts the empty set, so the run
    // would exchange nothing, write a result indistinguishable from a real
    // non-match, and exit 0. The loader refuses instead, as a usage error (exit 64)
    // naming the input, and identically whether the bytes came from a file or a
    // pipe.
    const dir = fs.mkdtempSync(
      path.join(os.tmpdir(), "alcove-loadrows-empty-"),
    );
    try {
      const empty = path.join(dir, "empty.csv");
      fs.writeFileSync(empty, "");
      const headerOnly = path.join(dir, "header-only.csv");
      fs.writeFileSync(headerOnly, "first_name,last_name,dob\n");

      await expect(
        loadInputRows(empty, { allowStdin: true }),
      ).rejects.toBeInstanceOf(UsageError);
      await expect(
        loadInputRows(headerOnly, { allowStdin: true }),
      ).rejects.toThrow(
        new RegExp(`${headerOnly.replace(/\\/g, "\\\\")} has no data rows`),
      );
      await expect(
        withStdin(streamOf("first_name,last_name,dob\n"), () =>
          loadInputRows("-", { allowStdin: true }),
        ),
      ).rejects.toThrow(/stdin has no data rows/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a row-level parse fault refuses before any exchange work", async () => {
    // The unattended shape: one unterminated quote in an upstream export collapses
    // the file to a handful of rows, which every stage downstream would accept. The
    // core loader refuses it, and the refusal is a usage error here too, so the
    // invite / accept / exchange / zero-setup paths that share this loader all exit
    // 64 rather than exchanging a truncated dataset.
    const dir = fs.mkdtempSync(
      path.join(os.tmpdir(), "alcove-loadrows-fault-"),
    );
    try {
      const file = path.join(dir, "in.csv");
      fs.writeFileSync(
        file,
        'first_name,dob\n"Alice,1990-01-02\nBob,1985-12-31\nCarol,1979-05-06\n',
      );
      await expect(
        loadInputRows(file, { allowStdin: true }),
      ).rejects.toBeInstanceOf(CsvRowParseError);
      await expect(
        loadInputRows(file, { allowStdin: true }),
      ).rejects.toBeInstanceOf(UsageError);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("`-` is rejected as a usage error when stdin is disallowed (accept path)", async () => {
    // accept passes allowStdin: false because it reads its y/N confirmation from
    // stdin; `-` must be a clear usage error naming a file path, never a silent
    // decline. The default is also stdin-disabled.
    await expect(
      loadInputRows("-", { allowStdin: false }),
    ).rejects.toBeInstanceOf(UsageError);
    await expect(loadInputRows("-", { allowStdin: false })).rejects.toThrow(
      /file path/,
    );
    await expect(loadInputRows("-")).rejects.toThrow(/stdin/);
  });

  test("`-` at an interactive terminal is rejected (invite path inherits the TTY guard)", async () => {
    // invite allows stdin, but a `-` typed at a prompt with nothing piped would
    // hang on an EOF that never arrives; the shared guard rejects it up front.
    await withStdin(ttyStream(), async () => {
      await expect(
        loadInputRows("-", { allowStdin: true }),
      ).rejects.toBeInstanceOf(UsageError);
      await expect(loadInputRows("-", { allowStdin: true })).rejects.toThrow(
        /pipe/,
      );
    });
  });

  test("a tab inside a header name is removed and reported too", async () => {
    // The class the loader strips is the one a linkage terms name may not hold, so
    // a header the operator's own export wrote with a tab in it never reaches the
    // terms schema as a name it refuses. A column of control characters alone
    // comes back unnamed, the same consequence the bidi half already had.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-loadrows-c0-"));
    const logged: Array<string> = [];
    const previousSink = getDiagnosticSink();
    const log = getLogger("input");
    const previousLevel = log.getLevel();
    let rows: Awaited<ReturnType<typeof loadInputRows>> | undefined;
    let onlyControls: Awaited<ReturnType<typeof loadInputRows>> | undefined;
    try {
      // A tab and an escape, written as escapes so a fixture about invisible
      // characters is readable.
      const tabbed = path.join(dir, "tabbed.csv");
      fs.writeFileSync(
        tabbed,
        "id,date\u0009of\u0009birth,city\n1,1990-01-02,Rome\n",
      );
      const controlsOnly = path.join(dir, "controls-only.csv");
      fs.writeFileSync(controlsOnly, "id,\u0009\u001b,city\n1,x,Rome\n");
      setDiagnosticSink((_method, _prefix, args) => {
        logged.push(args.map((arg) => String(arg)).join(" "));
      });
      log.setLevel("info");
      rows = await loadInputRows(tabbed, { allowStdin: true });
      onlyControls = await loadInputRows(controlsOnly, { allowStdin: true });
    } finally {
      setDiagnosticSink(previousSink);
      log.setLevel(previousLevel);
      fs.rmSync(dir, { recursive: true, force: true });
    }

    expect(rows?.columns).toEqual(["id", "dateofbirth", "city"]);
    expect(rows?.sanitizedColumnPositions).toEqual([2]);
    expect(onlyControls?.columns).toEqual(["id", "", "city"]);
    expect(onlyControls?.sanitizedColumnPositions).toEqual([2]);
    const line = logged.find((entry) =>
      entry.includes("invisible control characters"),
    );
    expect(line).toContain("column 2");
    expect(line).not.toContain("date");
  });

  test("a bidi-stripped header is reported by position, never by name", async () => {
    // The web intake seats show the operator which column positions the parse
    // changed; the CLI operator is told the same through the shared loader, so no
    // seat runs on a name that differs from the file's header with no notice. The
    // header itself stays out of the line: printing it would put the removed
    // characters back into the diagnostic. A clean header logs nothing.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-loadrows-bidi-"));
    const logged: Array<string> = [];
    const levels: Array<string> = [];
    const previousSink = getDiagnosticSink();
    const log = getLogger("input");
    const previousLevel = log.getLevel();
    let clean: Array<string> = [];
    try {
      // U+202E RLO inside the dob header, written as an escape so a fixture about
      // invisible characters is readable.
      const stripped = path.join(dir, "stripped.csv");
      fs.writeFileSync(stripped, "id,d\u202eob,city\n1,1990-01-02,Rome\n");
      const plainHeader = path.join(dir, "plain.csv");
      fs.writeFileSync(plainHeader, "id,dob,city\n1,1990-01-02,Rome\n");
      setDiagnosticSink((method, _prefix, args) => {
        levels.push(method);
        logged.push(args.map((arg) => String(arg)).join(" "));
      });
      log.setLevel("info");
      const rows = await loadInputRows(stripped, { allowStdin: true });
      expect(rows.columns).toEqual(["id", "dob", "city"]);
      const before = logged.length;
      await loadInputRows(plainHeader, { allowStdin: true });
      clean = logged.slice(before);
    } finally {
      setDiagnosticSink(previousSink);
      log.setLevel(previousLevel);
      fs.rmSync(dir, { recursive: true, force: true });
    }

    const line = logged.find((entry) =>
      entry.includes("invisible control characters"),
    );
    expect(line).toBeDefined();
    expect(levels[logged.indexOf(line as string)]).toBe("info");
    expect(line).toContain("column 2");
    expect(line).not.toContain("dob");
    expect(line).not.toContain("\u202e");
    expect(clean).toEqual([]);
  });

  test("a header that collides after the strip is warned by position, and the parser numbers the later column", async () => {
    // Driven through the real parser: `name,na<RLO>me` strips to two `name`
    // columns, which PapaParse renames to `name` and `name_1`. The warn line must
    // not tell the operator the name kept is the rest of the header -- the later
    // column's name is in neither the file nor the line -- so it states the
    // numbering instead.
    const dir = fs.mkdtempSync(
      path.join(os.tmpdir(), "alcove-loadrows-clash-"),
    );
    const logged: Array<string> = [];
    const previousSink = getDiagnosticSink();
    const log = getLogger("input");
    const previousLevel = log.getLevel();
    let columns: Array<string> = [];
    let positions: Array<number> = [];
    try {
      const clash = path.join(dir, "clash.csv");
      fs.writeFileSync(clash, "name,na\u202eme\n alice,bob\n");
      setDiagnosticSink((_method, _prefix, args) => {
        logged.push(args.map((arg) => String(arg)).join(" "));
      });
      log.setLevel("info");
      const rows = await loadInputRows(clash, { allowStdin: true });
      columns = rows.columns;
      positions = rows.sanitizedColumnPositions;
    } finally {
      setDiagnosticSink(previousSink);
      log.setLevel(previousLevel);
      fs.rmSync(dir, { recursive: true, force: true });
    }

    expect(columns).toEqual(["name", "name_1"]);
    expect(positions).toEqual([2]);
    const line = logged.find((entry) =>
      entry.includes("invisible control characters"),
    );
    expect(line).toContain("column 2");
    expect(line).toContain("two columns with the same name");
    expect(line).toContain("the later one was numbered");
    expect(line).not.toContain("rest of the header");
  });
});

test("the strip warning bounds the removal to the names this read derives", () => {
  // The read reaches the names it takes from the header and nothing else: a
  // name declared outside the header is not this read's to change, and the name
  // shape is what refuses one holding these characters, so the line claims no
  // more than the derived names and names that refusal.
  const logged: Array<string> = [];
  const previousSink = getDiagnosticSink();
  const log = getLogger("input");
  const previousLevel = log.getLevel();
  try {
    setDiagnosticSink((_method, _prefix, args) => {
      logged.push(args.map((arg) => String(arg)).join(" "));
    });
    log.setLevel("info");
    warnSanitizedColumns([2]);
  } finally {
    setDiagnosticSink(previousSink);
    log.setLevel(previousLevel);
  }

  const line = logged.find((entry) =>
    entry.includes("invisible control characters"),
  );
  expect(line).toContain(
    "gone from every name this read takes from the header",
  );
  expect(line).toContain("does not change a name declared outside the header");
  expect(line).toContain(
    "a linkage terms name or a metadata column name that holds these " +
      "characters is refused when the document is read",
  );
  expect(line).not.toContain("and sent to your partner");
  expect(line).not.toContain("from any name this exchange sends your partner");
});

test("the strip warning names the class, not what the header held", () => {
  // The positions are the only thing the line reports about the file. A header
  // that lost a tab and no text-direction character produces this same line, so
  // the clause naming those characters must name the class the read removes
  // rather than assert one of them was in the operator's header. The
  // standardization names are outside the shape, so the refusal the line points
  // at is scoped to the fields that hold it.
  const logged: Array<string> = [];
  const previousSink = getDiagnosticSink();
  const log = getLogger("input");
  const previousLevel = log.getLevel();
  try {
    setDiagnosticSink((_method, _prefix, args) => {
      logged.push(args.map((arg) => String(arg)).join(" "));
    });
    log.setLevel("info");
    warnSanitizedColumns([2]);
  } finally {
    setDiagnosticSink(previousSink);
    log.setLevel(previousLevel);
  }

  const line = logged.find((entry) =>
    entry.includes("invisible control characters"),
  );
  expect(line).toContain(
    "invisible control characters, a class that includes the " +
      "text-direction ones",
  );
  expect(line).not.toContain("text-direction ones among them");
  expect(line).toContain(
    "a standardization input or output name is not held to that rule",
  );
});

test("the strip warning names no configuration to rewrite", () => {
  // loadInputRows serves every CLI read: `alcove accept`, whose declared names
  // are the partner's invitation, and a zero-setup run with no configuration at
  // all. A remedy naming this operator's configuration would address the wrong
  // party on both, so the line states the consequence and stops.
  const logged: Array<string> = [];
  const previousSink = getDiagnosticSink();
  const log = getLogger("input");
  const previousLevel = log.getLevel();
  try {
    setDiagnosticSink((_method, _prefix, args) => {
      logged.push(args.map((arg) => String(arg)).join(" "));
    });
    log.setLevel("info");
    warnSanitizedColumns([1, 3]);
  } finally {
    setDiagnosticSink(previousSink);
    log.setLevel(previousLevel);
  }

  const line = logged.find((entry) =>
    entry.includes("invisible control characters"),
  );
  expect(line).toBeDefined();
  expect(line).not.toContain("configuration");
  expect(line).not.toContain("rewrite");
  expect(line).not.toContain("invitation");
});

test("the empty-name refusal blames the removal when the strip emptied the name", async () => {
  // Driven through the real parser and the real refusal: a header made only of
  // control characters strips to the empty name inferMetadata refuses, and
  // the operator's header was neither a trailing comma nor a blank cell, so the
  // stated cause and remedy must not be those. The strip warning lands ahead of it.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-loadrows-empty-"));
  const logged: Array<string> = [];
  const previousSink = getDiagnosticSink();
  const log = getLogger("input");
  const previousLevel = log.getLevel();
  let message = "";
  let thrown: unknown;
  try {
    // U+202E RLO then U+2069 PDI, written as escapes so a fixture about
    // invisible characters is readable.
    const onlyControls = path.join(dir, "only-controls.csv");
    fs.writeFileSync(onlyControls, "id,\u202e\u2069,city\n1,x,Rome\n");
    setDiagnosticSink((_method, _prefix, args) => {
      logged.push(args.map((arg) => String(arg)).join(" "));
    });
    log.setLevel("info");
    const rows = await loadInputRows(onlyControls, { allowStdin: true });
    expect(rows.sanitizedColumnPositions).toEqual([2]);
    try {
      buildDataSpec({ identity: "Org", rows });
    } catch (err) {
      thrown = err;
      message = err instanceof Error ? err.message : String(err);
    }
  } finally {
    setDiagnosticSink(previousSink);
    log.setLevel(previousLevel);
    fs.rmSync(dir, { recursive: true, force: true });
  }

  expect(thrown).toBeInstanceOf(UsageError);
  expect(message).toContain("input column 2 has an empty name");
  expect(message).toContain("invisible control characters");
  expect(message).not.toContain("trailing delimiter");
  expect(
    logged.some((entry) => entry.includes("invisible control characters")),
  ).toBe(true);
});

test("the empty-name refusal keeps the blank-cell cause for a blank header cell", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-loadrows-blank-"));
  let message = "";
  try {
    const blank = path.join(dir, "blank.csv");
    fs.writeFileSync(blank, "id,,city\n1,x,Rome\n");
    const rows = await loadInputRows(blank, { allowStdin: true });
    expect(rows.sanitizedColumnPositions).toEqual([]);
    try {
      buildDataSpec({ identity: "Org", rows });
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  expect(message).toContain("input column 2 has an empty name");
  expect(message).toContain("trailing delimiter");
  expect(message).not.toContain("invisible control characters");
});

// --- init's bounded inference read (inferDateInputFormatFromSource) -----------

// A column set where date_of_birth joins a satisfiable default linkage key (a
// name + DOB combination), so the inferred terms include a date_of_birth field
// and its parse_date pipeline -- the path whose date format the bounded sample
// must reproduce. The dob column is a fixed YYYY-MM-DD date.
const INFER_COLUMNS = ["first_name", "last_name", "dob", "member_id"];

/** Build a CSV with `rows` data rows over {@link INFER_COLUMNS}. */
function csvWithRows(rows: number): string {
  const body = Array.from(
    { length: rows },
    (_v, i) =>
      `First${i},Last${i},1990-01-${String((i % 28) + 1).padStart(2, "0")},${i}`,
  ).join("\n");
  return `${INFER_COLUMNS.join(",")}\n${body}\n`;
}

/** The parse_date input format a standardization inferred for the dob column. */
function dobInputFormat(dataSpec: ReturnType<typeof buildDataSpec>): unknown {
  const step = (dataSpec.standardization ?? [])
    .flatMap((s) => s.steps ?? [])
    .find((s) => s.function === "parse_date");
  return (step?.params as { inputFormat?: unknown } | undefined)?.inputFormat;
}

/** Reproduce init's inference: read only the header + a bounded DOB sample via
 * the shared core helper, then author the data spec from the header with the
 * pre-inferred format -- exactly what `buildTemplateData` does. */
async function inferInitDataSpec(
  input: string,
  opts: { allowStdin?: boolean } = {},
) {
  const inferred = await inferDateInputFormatFromSource(
    openInputSource(input, opts),
  );
  const dataSpec = buildDataSpec({
    identity: "Org",
    rows: {
      rawRows: [],
      columns: inferred.columns,
      sanitizedColumnPositions: inferred.sanitizedColumnPositions,
    },
    ...(inferred.dateInputFormat !== undefined
      ? { dateInputFormat: inferred.dateInputFormat }
      : {}),
  });
  return { inferred, dataSpec };
}

describe("inferDateInputFormatFromSource", () => {
  test("the init path infers the same metadata, fields, standardization, and dob format as a full read", async () => {
    // The divergence guard the issue makes critical: init's lighter read must
    // author terms byte-identical to what invite/accept derive from a full read of
    // the same file. Pin all four inferred outputs by comparing the two dataSpecs.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-infer-"));
    try {
      const file = path.join(dir, "in.csv");
      fs.writeFileSync(file, csvWithRows(40));
      const full = buildDataSpec({
        identity: "Org",
        rows: await loadInputRows(file),
      });
      const { dataSpec: light } = await inferInitDataSpec(file);
      expect(light.metadata).toEqual(full.metadata);
      expect(light.linkageTerms).toEqual(full.linkageTerms);
      expect(light.standardization).toEqual(full.standardization);
      expect(dobInputFormat(light)).toBe("YYYY-MM-DD");
      expect(dobInputFormat(light)).toBe(dobInputFormat(full));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("reads a bounded DOB sample, so a file far larger than the scan cap still yields the header and format", async () => {
    // A file with more dob rows than the inference cap: the full read returns every
    // row, while the helper reads only the header plus a sample bounded at
    // INFER_DATE_SCAN_CAP, so init's memory does not scale with the file yet the
    // inferred format is unchanged.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bounded-"));
    try {
      const file = path.join(dir, "in.csv");
      const rowCount = INFER_DATE_SCAN_CAP + 500;
      fs.writeFileSync(file, csvWithRows(rowCount));
      const full = await loadInputRows(file);
      expect(full.rawRows).toHaveLength(rowCount);

      const { inferred } = await inferInitDataSpec(file);
      expect(inferred.columns).toEqual(INFER_COLUMNS);
      expect(inferred.dobColumn).toBe("dob");
      expect(inferred.dateInputFormat).toBe("YYYY-MM-DD");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a file with no dob column yields no format and infers the same terms as a full read", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-nodob-"));
    try {
      const file = path.join(dir, "in.csv");
      fs.writeFileSync(file, "first_name,last_name,member_id\nAlice,Smith,1\n");
      const { inferred, dataSpec: light } = await inferInitDataSpec(file);
      expect(inferred.columns).toEqual([
        "first_name",
        "last_name",
        "member_id",
      ]);
      // No DOB column to sample, so no format is inferred.
      expect(inferred.dobColumn).toBeUndefined();
      expect(inferred.dateInputFormat).toBeUndefined();
      // Inference over it still matches a full read (no date format to infer).
      const full = buildDataSpec({
        identity: "Org",
        rows: await loadInputRows(file),
      });
      expect(light).toEqual(full);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a header larger than the read buffer is read whole, matching the full read", async () => {
    // A header longer than fs.createReadStream's 64 KiB read buffer spans multiple
    // stream reads, so the bounded read must not commit to the first (empty-field)
    // chunk -- otherwise init reads an empty header and silently infers nothing
    // while the full read infers correctly. Compare the header both paths recover.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bighdr-"));
    try {
      const cols = Array.from({ length: 8000 }, (_v, i) =>
        i === 4000 ? "dob" : `column_${i}`,
      );
      expect(Buffer.byteLength(cols.join(","))).toBeGreaterThan(64 * 1024);
      const row = cols.map((c) => (c === "dob" ? "1990-01-02" : "x")).join(",");
      const file = path.join(dir, "in.csv");
      fs.writeFileSync(file, `${cols.join(",")}\n${row}\n`);

      const full = await loadInputRows(file);
      const { inferred } = await inferInitDataSpec(file);
      expect(inferred.columns).toEqual(full.columns);
      expect(inferred.columns).toHaveLength(8000);
      // The DOB sample was still taken from the (now correctly read) header.
      expect(inferred.dobColumn).toBe("dob");
      expect(inferred.dateInputFormat).toBe("YYYY-MM-DD");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a `-` CSV from stdin infers the same as the file", async () => {
    // init reads its input with allowStdin enabled; the bounded read must work over
    // a non-rewindable stdin stream in a single pass, matching the file path.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-infer-stdin-"));
    try {
      const file = path.join(dir, "in.csv");
      fs.writeFileSync(file, csvWithRows(10));
      const fromFile = await inferDateInputFormatFromSource(
        openInputSource(file, { allowStdin: true }),
      );
      const fromStdin = await withStdin(streamOf(csvWithRows(10)), () =>
        inferDateInputFormatFromSource(
          openInputSource("-", { allowStdin: true }),
        ),
      );
      expect(fromStdin).toEqual(fromFile);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a no-newline input fails fast rather than buffering the span", async () => {
    // init's bounded read applies the byte ceiling end to end: a pathological local
    // CSV with no row terminator (one giant line) aborts with an operator-readable
    // error instead of consuming memory proportional to the span. Exercised over
    // stdin to match init's allowStdin path, with a span just over the default
    // ceiling so init -- which passes no explicit ceiling -- still trips it.
    const giant = "x".repeat(CSV_LINE_BYTE_CEILING + 1024);
    await withStdin(streamOf(giant), async () => {
      await expect(
        inferDateInputFormatFromSource(
          openInputSource("-", { allowStdin: true }),
        ),
      ).rejects.toThrow(/single-line limit/);
    });
  });
});

// --- linkage strategy selection ----------------------------------------------

describe("parseLinkageStrategyFlag", () => {
  test("absent selection is undefined (terms keep the cascade default)", () => {
    expect(
      parseLinkageStrategyFlag({ _: [], $0: "alcove" } as unknown as Arguments),
    ).toBeUndefined();
  });

  test("each valid value parses to itself", () => {
    for (const value of ["cascade", "single-pass"] as const)
      expect(
        parseLinkageStrategyFlag({
          _: [],
          $0: "alcove",
          "linkage-strategy": value,
        } as unknown as Arguments),
      ).toBe(value);
  });

  test("an unknown value is a usage error (exit 64 via runOrExit)", () => {
    // Routed through runOrExit by the invite handler, so a UsageError exits 64 on
    // the consistent error path, like the other bad enum flags (--log-level).
    const parse = () =>
      parseLinkageStrategyFlag({
        _: [],
        $0: "alcove",
        "linkage-strategy": "complete",
      } as unknown as Arguments);
    expect(parse).toThrow(UsageError);
    expect(parse).toThrow("unrecognized linkage-strategy: complete");
    expect(parse).toThrow("cascade or single-pass");
  });

  test("a repeated flag is rejected before the enum check", () => {
    // yargs collects a repeated --linkage-strategy into an array; singleValue
    // rejects it with a flag-named usage error rather than letting the array reach
    // the enum parse.
    expect(() =>
      parseLinkageStrategyFlag({
        _: [],
        $0: "alcove",
        "linkage-strategy": ["cascade", "single-pass"],
      } as unknown as Arguments),
    ).toThrow("--linkage-strategy may be given only once");
  });
});

// A one-row input whose columns infer to default linkage fields, so buildDataSpec
// authors a full default terms set to apply the strategy onto.
const STRATEGY_ROWS = {
  rawRows: [
    {
      first_name: "Alice",
      last_name: "Smith",
      dob: "1990-01-02",
      ssn: "123456789",
    },
  ],
  columns: ["first_name", "last_name", "dob", "ssn"],
  sanitizedColumnPositions: [],
};

describe("buildDataSpec", () => {
  test("--linkage-strategy single-pass authors single-pass terms", () => {
    const dataSpec = buildDataSpec({
      identity: "tester",
      rows: STRATEGY_ROWS,
      linkageStrategy: "single-pass",
    });
    expect(dataSpec.linkageTerms.linkageStrategy).toBe("single-pass");
  });

  test("omitting the selection authors cascade (unchanged from today)", () => {
    const dataSpec = buildDataSpec({
      identity: "tester",
      rows: STRATEGY_ROWS,
    });
    expect(dataSpec.linkageTerms.linkageStrategy).toBe("cascade");
  });

  test("a supplied terms object (accept's path) ignores the selection", () => {
    // accept derives its terms from the invitation, which already has the
    // agreed strategy; the selection must not override the partner's choice.
    const terms = {
      ...getDefaultLinkageTerms("inviter"),
      linkageStrategy: "single-pass" as const,
    };
    const dataSpec = buildDataSpec({
      terms,
      identity: "acceptor",
      rows: STRATEGY_ROWS,
      linkageStrategy: "cascade",
    });
    expect(dataSpec.linkageTerms.linkageStrategy).toBe("single-pass");
  });
});

describe("singlePassDisclosureNotice", () => {
  test("names the disclosure tradeoff and the operator-facing doc", () => {
    const note = singlePassDisclosureNotice();
    // The same plain words the web acceptance surface states the disclosure in.
    expect(note).toContain(
      "sends the other everything it prepared for every linkage key at once",
    );
    expect(note).toContain("how much your partner can observe while it runs");
    expect(note).toContain("consented disclosure tradeoff");
    // Links the operator-facing reference, not the internal design note.
    expect(note).toContain("docs/EXCHANGE_REFERENCE.md");
    expect(note).not.toContain("one-sided-disclosure");
  });
});

describe("linkageStrategyNote", () => {
  test.each([
    ["psi", "single-pass", singlePassDisclosureNotice()],
    ["psi-c", "single-pass", COUNT_ONLY_DECLARED_STRATEGY_STATEMENT],
    ["psi", "cascade", undefined],
    ["psi-c", "cascade", undefined],
  ] as const)(
    "on %s terms declaring %s is the note for the run the terms make",
    (algorithm, linkageStrategy, note) => {
      expect(linkageStrategyNote({ algorithm, linkageStrategy })).toBe(note);
    },
  );
});

// --- the server.provision wake call ------------------------------------------

describe("runOnlineBootstrap: the server.provision wake call", () => {
  const FP = "SHA256:" + "W".repeat(43);

  /** A directory holding a bearer token file, and the params of a run whose
   * connection states a start-mode block authenticated by it, the token read
   * as argument parsing reads it. */
  function provisionedBootstrap(connection: ConnectionConfig): {
    dir: string;
    tokenFile: string;
    params: Parameters<typeof runOnlineBootstrap>[0];
  } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bootstrap-"));
    const tokenFile = path.join(dir, "wake.token");
    fs.writeFileSync(tokenFile, "wake-token\n");
    if (connection.channel === "filedrop")
      throw new Error("expected a channel with a server");
    const withProvision = {
      ...connection,
      server: {
        ...connection.server,
        provision: {
          host: "wake.example.org",
          path: "/start",
          auth: { bearer: `@${tokenFile}` },
        },
      },
    } as Parameters<typeof runOnlineBootstrap>[0]["connection"];
    return {
      dir,
      tokenFile,
      params: {
        ...onlineBootstrapParams(path.join(dir, "alcove.yaml")),
        connection: withProvision,
        provision: {
          host: "wake.example.org",
          path: "/start",
          auth: { bearer: "wake-token" },
        },
      },
    };
  }

  function stubProvisionFetch(status: number) {
    const fetch = vi.fn(
      async (_input: URL | RequestInfo, _init?: RequestInit) =>
        new Response(null, { status }),
    );
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test.each([
    [
      "sftp",
      {
        channel: "sftp",
        server: { host: "sftp.example.org", hostKeyFingerprint: FP },
      } as ConnectionConfig,
    ],
    [
      "webrtc",
      {
        channel: "webrtc",
        role: "inviter",
        server: { host: "peers.example.org" },
      } as ConnectionConfig,
    ],
  ])(
    "a %s connection wakes its server once, after the local refusals and before the host-key step, and saves the reference",
    async (_, connection) => {
      const { dir, tokenFile, params } = provisionedBootstrap(connection);
      const fetch = stubProvisionFetch(200);
      vi.mocked(preflightRun).mockClear();
      vi.mocked(establishHostKeyTrust).mockClear();
      vi.mocked(runProtocol).mockClear();
      mockSuccessfulExchange(undefined);
      try {
        await runOnlineBootstrap(params);
        expect(fetch).toHaveBeenCalledTimes(1);
        const [url, init] = fetch.mock.calls[0];
        expect(String(url)).toBe("https://wake.example.org/start");
        expect(init?.method).toBe("POST");
        expect(new Headers(init?.headers).get("authorization")).toBe(
          "Bearer wake-token",
        );
        const [preflighted] = vi.mocked(preflightRun).mock.invocationCallOrder;
        const [woke] = fetch.mock.invocationCallOrder;
        const [trusted] = vi.mocked(establishHostKeyTrust).mock
          .invocationCallOrder;
        const [ran] = vi.mocked(runProtocol).mock.invocationCallOrder;
        expect(preflighted).toBeLessThan(woke);
        expect(woke).toBeLessThan(trusted);
        expect(trusted).toBeLessThan(ran);
        const raw = fs.readFileSync(params.configPath, "utf8");
        expect(YAML.parse(raw).connection.server.provision).toEqual({
          host: "wake.example.org",
          path: "/start",
          auth: { bearer: `@${path.basename(tokenFile)}` },
        });
        expect(raw).not.toContain("wake-token\n");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  test.each([
    [503, 69, ConnectionError],
    [401, 64, UsageError],
  ])(
    "a wake call answered HTTP %s rejects with exit %s before the host-key step, writing nothing",
    async (status, code, errorClass) => {
      const { dir, params } = provisionedBootstrap({
        channel: "sftp",
        server: { host: "sftp.example.org", hostKeyFingerprint: FP },
      });
      stubProvisionFetch(status);
      vi.mocked(establishHostKeyTrust).mockClear();
      vi.mocked(runProtocol).mockClear();
      try {
        const err = await runOnlineBootstrap(params).then(
          () => undefined,
          (e: unknown) => e,
        );
        expect(err).toBeInstanceOf(errorClass);
        expect(exitCodeForError(err)).toBe(code);
        expect(String((err as Error).message)).toContain(
          "the provisioning endpoint at wake.example.org:443",
        );
        expect(vi.mocked(establishHostKeyTrust)).not.toHaveBeenCalled();
        expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
        expect(fs.existsSync(params.configPath)).toBe(false);
        expect(fs.existsSync(params.keyPath)).toBe(false);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  test("a non-interactive run on an unpinned sftp server is refused without the wake call", async () => {
    const { dir, params } = provisionedBootstrap({
      channel: "sftp",
      server: { host: "sftp.example.org" },
    });
    const fetch = stubProvisionFetch(200);
    try {
      await expect(
        withStdin(streamOf(""), () => runOnlineBootstrap(params)),
      ).rejects.toThrow(
        "No host key is pinned for the SFTP server, and this run cannot ask " +
          "anyone to trust the key the server presents",
      );
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an expired shared secret is refused without the wake call", async () => {
    const { dir, params } = provisionedBootstrap({
      channel: "sftp",
      server: { host: "sftp.example.org", hostKeyFingerprint: FP },
    });
    const fetch = stubProvisionFetch(200);
    vi.mocked(preflightRun).mockClear();
    try {
      const run = runOnlineBootstrap({
        ...params,
        expires: new Date(Date.now() - 60_000).toISOString(),
      });
      await expect(run).rejects.toThrow();
      const refused = vi.mocked(preflightRun).mock.results[0].value;
      await expect(refused).rejects.toBe(await run.catch((e: unknown) => e));
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a block stated with no read credentials is refused without the wake call", async () => {
    const { dir, params } = provisionedBootstrap({
      channel: "sftp",
      server: { host: "sftp.example.org", hostKeyFingerprint: FP },
    });
    const fetch = stubProvisionFetch(200);
    vi.mocked(preflightRun).mockClear();
    try {
      await expect(
        runOnlineBootstrap({ ...params, provision: undefined }),
      ).rejects.toBeInstanceOf(InternalConsistencyError);
      expect(fetch).not.toHaveBeenCalled();
      expect(vi.mocked(preflightRun)).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("metadataListingColumns", () => {
  const columns = [
    "client_id",
    "first_name",
    "dob",
    "case_manager",
    "referral_id",
    "notes",
  ];
  const everyColumn = inferMetadataForEveryColumn(columns, []);

  test("with no named column, is inference's metadata", () => {
    expect(metadataListingColumns(everyColumn, [])).toEqual(
      inferMetadata(columns, []),
    );
  });

  test("lists each named column inference leaves out, unsent, and changes nothing else", () => {
    const listing = metadataListingColumns(everyColumn, [
      "case_manager",
      "dob",
      "client_id",
      "referral_id",
      "absent",
    ]);
    const inferred = inferMetadata(columns, []);
    const byName = new Map(listing.map((column) => [column.name, column]));
    // A column inference leaves out keeps its inferred type, as a payload
    // that is not sent.
    expect(byName.get("case_manager")).toEqual({
      name: "case_manager",
      type: "other",
      role: "payload",
      isPayload: false,
    });
    expect(byName.get("referral_id")).toEqual({
      name: "referral_id",
      type: "identifier",
      role: "payload",
      isPayload: false,
    });
    // A column inference declares is inference's, as is every other, so the
    // columns sent are inference's; a name the header lacks adds nothing,
    // and header order holds.
    for (const name of ["dob", "client_id", "first_name"])
      expect(byName.get(name)).toEqual(
        inferred.find((column) => column.name === name),
      );
    expect(listing.map((column) => column.name)).toEqual([
      "client_id",
      "first_name",
      "dob",
      "case_manager",
      "referral_id",
    ]);
  });
});
