import {
  describe,
  expect,
  onTestFinished,
  test,
  vi,
  beforeEach,
  afterEach,
  type MockInstance,
} from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import v8 from "node:v8";
import type { Readable } from "node:stream";
import yargs, { type Arguments } from "yargs";
import YAML from "yaml";
import { MAX_NAME_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";
import { disclosedColumnNames } from "@alcove/linkage-terms/metadata";
import { CONSENT_FACTS } from "@alcove/consent/consentFacts";
import { RoundSetLimitError, UsageError } from "@alcove/errors/errors";
import { prepareForExchange } from "@alcove/exchange/exchange";
import { assertFirstRoundWithinSetMaximum } from "@alcove/exchange/firstRoundCapacity";
import { getLogger } from "@alcove/untrusted-text/logger";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type {
  ConnectionConfig,
  FileDropConnectionConfig,
  SFTPConnectionConfig,
} from "@alcove/connection-settings/connection";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type {
  ExchangeBootstrapResult,
  PreparedExchange,
} from "@alcove/exchange/exchange";
import {
  PERSISTENCE_LOSS_EXIT_CODE,
  UNAVAILABLE_EXIT_CODE,
} from "@alcove/cli-contract";
import { failureCauseError } from "@alcove/failure-causes/failureCause";

import {
  builder,
  channelFromURL,
  createConnection,
  handler,
  existingFilesIgnoredWarning,
  QUICK_EXCHANGE_TRUST_NOTICE,
  QUICK_EXCHANGE_WEBRTC_REFUSED,
  resolvePositionals,
} from "../../../src/commands/zeroSetup";
import { BARE_INVOCATION_SUMMARY } from "../../../src/usageHints";
import { isNetworkFolderPath } from "../../../src/networkFolder";
import { channelForScheme } from "../../../src/connectionFromUrl";
import type { ConnectionOverrideOptions } from "../../../src/optionDefinitions";
import {
  applyConnectionCredentials,
  readConnectionCredentials,
} from "../../../src/util/atSignRefs";
import { redactUrlCredentials } from "@alcove/connection-settings/urlComponents";
import { PLACEHOLDER_IDENTITY } from "../../../src/partyIdentity";
import { observePeerAnswer } from "../../../src/connection/sftpPeerIdentification";
import { runProtocol } from "../../../src/protocol";
import type { ResultDelivery } from "../../../src/exchangeOutcome";
import type { RunProtocolOptions } from "../../../src/protocol";
import {
  reportRunMemory,
  warnUndeclaredColumns,
} from "../../../src/run/prepare";
import { captureFd3 } from "../../eventStreamTestSupport";
import {
  assertHostKeyTrustCanBeEstablished,
  establishHostKeyTrust,
} from "../../../src/hostKeyTrust";
import { answeringTtyStream, streamOf, withStdin } from "../../stdinStream";
import { captureProcessExit } from "../../exitCapture";
import { ERROR_CLASS_EXIT_CODES } from "../../exitCodeCases";
import { withExitCode } from "../../../src/util/exit";
import { announceRetainMode } from "../../../src/config";
import { captureStdio } from "../../loggingTestSupport";
import {
  pathAsDisplayed,
  platformAbsolutePath,
  platformFileUrl,
  platformLocalhostFileUrl,
} from "../../platformPaths";
import { setPlatform } from "../../stubPlatform";

// The handler hands the resolved connection to runProtocol; mock it so the
// happy path can be driven to that hand-off without opening a transport.
// Hoisted above the imports by vitest. Only runProtocol is stubbed -- the
// refusal messages the handler raises are the module's real constants, so an
// assertion here matches what the operator actually sees, not a copy of it.
vi.mock("../../../src/protocol", async (importActual) => {
  const actual = await importActual<typeof import("../../../src/protocol")>();
  return { ...actual, runProtocol: vi.fn() };
});
// The wake call's tries of the SFTP port, which reach no server here.
vi.mock(
  "../../../src/connection/sftpPeerIdentification",
  async (importActual) => ({
    ...(await importActual<
      typeof import("../../../src/connection/sftpPeerIdentification")
    >()),
    observePeerAnswer: vi.fn(async () => ({ kind: "identified" })),
  }),
);
// The undeclared-columns notice and the memory check stay real, spy-wrapped so
// the ordering tests below can place them against the host-key step and the
// first-round count.
vi.mock("../../../src/run/prepare", async (importActual) => {
  const actual =
    await importActual<typeof import("../../../src/run/prepare")>();
  return {
    ...actual,
    warnUndeclaredColumns: vi.fn(actual.warnUndeclaredColumns),
    reportRunMemory: vi.fn(actual.reportRunMemory),
  };
});

// First-use host-key trust runs in the connect path before runProtocol; stub it
// out (its own behavior is covered in hostKeyTrust.test.ts) so the handler tests
// reach the runProtocol hand-off without a real probe over the fake URL, and
// assert the handler wires it with the right persistence mode.
vi.mock("../../../src/hostKeyTrust", () => ({
  assertHostKeyTrustCanBeEstablished: vi.fn(),
  establishHostKeyTrust: vi.fn(),
}));

// The dataset preparation is spy-WRAPPED rather than replaced: the ordering test
// below needs to observe when the handler reaches it, while every test in the
// file -- the refusal the ordering pair's second half drives included -- keeps
// running the real prepare behind it.
vi.mock("@alcove/exchange/exchange", async (importActual) => {
  const actual =
    await importActual<typeof import("@alcove/exchange/exchange")>();
  return {
    ...actual,
    prepareForExchange: vi.fn(actual.prepareForExchange),
  };
});

vi.mock("@alcove/exchange/firstRoundCapacity", async (importActual) => {
  const actual =
    await importActual<typeof import("@alcove/exchange/firstRoundCapacity")>();
  return {
    ...actual,
    assertFirstRoundWithinSetMaximum: vi.fn(
      actual.assertFirstRoundWithinSetMaximum,
    ),
  };
});

// The retain-mode notice is spy-WRAPPED to plant an error at a step no catch of
// its own surrounds.
vi.mock("../../../src/config", async (importActual) => {
  const actual = await importActual<typeof import("../../../src/config")>();
  return { ...actual, announceRetainMode: vi.fn(actual.announceRetainMode) };
});

let existsSyncSpy: MockInstance;

beforeEach(() => {
  existsSyncSpy = vi.spyOn(fs, "existsSync");
});

afterEach(() => {
  existsSyncSpy.mockRestore();
});

/** The options object a mocked runProtocol call received. */
function optionsArg(callArgs: unknown[]): RunProtocolOptions {
  return callArgs[0] as RunProtocolOptions;
}

/** runProtocol's FileSyncRuntimeOptions, which zero-setup always supplies. */
function runtimeOptionsArg(callArgs: unknown[]): {
  eventStream?: unknown;
  onOutputComplete?: (context: {
    bootstrap?: ExchangeBootstrapResult;
    result: ResultDelivery;
  }) => void | Promise<void>;
} {
  const runtime = optionsArg(callArgs).fileSyncRuntime;
  expect(runtime).toBeDefined();
  return runtime as {
    eventStream?: unknown;
    onOutputComplete?: (context: {
      bootstrap?: ExchangeBootstrapResult;
      result: ResultDelivery;
    }) => void | Promise<void>;
  };
}

/** Drive the completed-exchange half of runProtocol's contract from the mock:
 *  hand the receive-list recorder, then the fill notice, the partner's
 *  declared send set where `filled` is given, as the terms exchange does,
 *  invoke the caller's
 *  pre-terminal onOutputComplete hook, then resolve the way the real function
 *  does. The zero-setup `--save` persistence rides that hook, so a mock that
 *  resolves without calling it drives a run that saves nothing -- which is what
 *  the placement test below turns on. */
async function driveCompletedExchange(
  callArgs: unknown[],
  bootstrap: ExchangeBootstrapResult | undefined,
  filled?: string[],
): Promise<unknown> {
  if (filled !== undefined) {
    await optionsArg(callArgs).recordPayloadReceiveFill?.(filled);
    optionsArg(callArgs).payloadReceiveFillNotice?.(filled);
  }
  await runtimeOptionsArg(callArgs).onOutputComplete?.({
    bootstrap,
    result: { kind: "stdout", matchedRows: 1 },
  });
  // The bootstrap outcome reaches the caller through the hook alone, so the
  // resolved result contains only what RunProtocolResult declares.
  return {};
}

// --- builder help overrides --------------------------------------------------

test("builder: zero-setup's --save-scoped config/key help reaches the rendered help", async () => {
  // zero-setup overrides only the config/key file describes (they are written
  // only under --save); a dropped override would fall back to the unqualified
  // shared default. Whitespace is normalized so a wrapped help line still
  // matches.
  const help = (await builder(yargs([])).getHelp()).replace(/\s+/g, " ");
  expect(help).toContain("where to write alcove.yaml when --save is given");
  expect(help).toContain("where to write the key file when --save is given");
  // zero-setup keeps the shared URL wording for server-*, so the default text
  // remains (it did not override those).
  expect(help).toContain("overrides the port in URL");
});

// --- channelFromURL ----------------------------------------------------------

test("sftp: maps to sftp channel", () => {
  expect(channelFromURL(new URL("sftp://example.org/path"))).toBe("sftp");
});

test("ssh: maps to sftp channel", () => {
  expect(channelFromURL(new URL("ssh://example.org/path"))).toBe("sftp");
});

test("ws: maps to webrtc channel", () => {
  expect(channelFromURL(new URL("ws://example.org/path"))).toBe("webrtc");
});

test("wss: maps to webrtc channel", () => {
  expect(channelFromURL(new URL("wss://example.org/path"))).toBe("webrtc");
});

test("file: maps to filedrop channel", () => {
  expect(channelFromURL(new URL("file:///mnt/share/drop"))).toBe("filedrop");
});

test("unsupported URL scheme throws a UsageError", () => {
  expect(() => channelFromURL(new URL("https://example.org/path"))).toThrow(
    UsageError,
  );
  expect(() => channelFromURL(new URL("https://example.org/path"))).toThrow(
    "unsupported URL scheme",
  );
});

test("channelForScheme maps each supported scheme and nothing else", () => {
  expect(channelForScheme("ssh:")).toBe("sftp");
  expect(channelForScheme("wss:")).toBe("webrtc");
  expect(channelForScheme("file:")).toBe("filedrop");
  expect(channelForScheme("https:")).toBe(undefined);
});

// --- resolvePositionals ------------------------------------------------------

test("two positionals return server URL and input path", () => {
  const result = resolvePositionals(["sftp://host/data", "input.csv"]);
  expect(result.server.hostname).toBe("host");
  expect(result.input).toBe("input.csv");
  expect(result.output).toBeUndefined();
});

test("three positionals return server URL, input, and output", () => {
  const result = resolvePositionals([
    "sftp://host/data",
    "input.csv",
    "out.csv",
  ]);
  expect(result.input).toBe("input.csv");
  expect(result.output).toBe("out.csv");
});

test("server URL credentials are preserved in the returned URL", () => {
  const result = resolvePositionals([
    "sftp://alice:secret@host:2222/path",
    "input.csv",
  ]);
  expect(result.server.username).toBe("alice");
  expect(result.server.port).toBe("2222");
});

test("single positional that is a file throws hint to use exchange subcommand", () => {
  existsSyncSpy.mockReturnValue(true);
  expect(() => resolvePositionals(["input.csv"])).toThrow("alcove exchange");
});

test("single positional that is not a file throws input-not-specified error", () => {
  existsSyncSpy.mockReturnValue(false);
  expect(() => resolvePositionals(["./not-a-url"])).toThrow(
    "input file not specified",
  );
});

test("invalid server URL with two positionals throws a parse error", () => {
  expect(() => resolvePositionals(["./not-a-url", "input.csv"])).toThrow(
    "unable to parse server URL",
  );
});

test("a positional past OUTPUT_FOLDER is refused without echoing any", () => {
  let message = "";
  try {
    resolvePositionals([
      "sftp://user:pwDISTINCT7@host/data",
      "input.csv",
      "out",
      "extra",
    ]);
  } catch (error) {
    expect(error).toBeInstanceOf(UsageError);
    message = (error as Error).message;
  }
  expect(message).toBe(
    "too many arguments for alcove; usage: alcove [options] URL INPUT_FILE " +
      "[OUTPUT_FOLDER]",
  );
});

const TYPED_PATH_REFUSAL =
  "the first argument is a Windows path, not a server URL; name a " +
  "folder as a file:// URL, e.g. file:///C:/share/drop";

test.each(["C:/share/drop", "C:\\share\\drop", "d:/drop"])(
  "a Windows drive path %s in the URL slot is refused naming the file:// form",
  (drivePath) => {
    onTestFinished(setPlatform("linux"));
    existsSyncSpy.mockReturnValue(false);
    expect(() => resolvePositionals([drivePath, "input.csv"])).toThrow(
      new UsageError(TYPED_PATH_REFUSAL),
    );
  },
);

test.each([
  "C:\\share\\drop",
  "\\\\server\\share\\drop",
  "//server/share/drop",
])(
  "on Windows the path %s in the URL slot names both file:// forms",
  (typed) => {
    onTestFinished(setPlatform("win32"));
    existsSyncSpy.mockReturnValue(false);
    expect(() => resolvePositionals([typed, "input.csv"])).toThrow(
      new UsageError(`${TYPED_PATH_REFUSAL} or file://server/share/drop`),
    );
  },
);

test("off Windows a typed network path is an unparsable URL", () => {
  onTestFinished(setPlatform("linux"));
  existsSyncSpy.mockReturnValue(false);
  expect(() => resolvePositionals(["\\\\server\\share", "input.csv"])).toThrow(
    "unable to parse server URL",
  );
});

test("a mistyped command name is refused, naming the command it is closest to", () => {
  existsSyncSpy.mockReturnValue(false);
  expect(() => resolvePositionals(["exchnage", "input.csv"])).toThrow(
    "'exchnage' is not an alcove command; did you mean 'alcove exchange'?",
  );
  expect(() => resolvePositionals(["exchnage", "input.csv"])).toThrow(
    UsageError,
  );
});

test("a word that is neither a command nor a URL is refused as such", () => {
  existsSyncSpy.mockReturnValue(false);
  expect(() => resolvePositionals(["frobnicate", "input.csv"])).toThrow(
    "'frobnicate' is not an alcove command or a server URL",
  );
});

test("a word naming an existing file is not taken for a mistyped command", () => {
  existsSyncSpy.mockReturnValue(true);
  expect(() => resolvePositionals(["exchnage"])).toThrow(
    "did you mean 'alcove exchange INPUT_FILE'?",
  );
});

test("a quick exchange beside saved files names what it uses and the command that reads them", () => {
  expect(existingFilesIgnoredWarning(["alcove.yaml"])).toBe(
    "Not using the existing file alcove.yaml: this quick exchange takes its " +
      "terms from the input file and sends every column whose name " +
      "Alcove does not recognize. To run with your saved configuration, use " +
      "'alcove exchange'.",
  );
  expect(existingFilesIgnoredWarning(["alcove.yaml", "alcove.key"])).toMatch(
    /^Not using the existing files alcove\.yaml, alcove\.key: /,
  );
});

test("a URL scheme a quick exchange cannot use is refused, naming the ones it can", () => {
  expect(() => resolvePositionals(["http://host/path", "input.csv"])).toThrow(
    "unsupported URL scheme: http:; a quick exchange takes sftp://, ssh://, or file://",
  );
});

test("an http or https address is refused, naming the online invitation", () => {
  for (const address of ["http://host/path", "https://host/path"]) {
    expect(() => resolvePositionals([address, "input.csv"])).toThrow(
      "run 'alcove invite --identity NAME WEB_APP_ADDRESS INPUT_FILE'",
    );
  }
  expect(() => resolvePositionals(["ftp://host/path", "input.csv"])).toThrow(
    /^unsupported URL scheme: ftp:; a quick exchange takes sftp:\/\/, ssh:\/\/, or file:\/\/$/,
  );
});

test("the quick exchange's webrtc refusal names the online invitation and the partner's command", () => {
  expect(QUICK_EXCHANGE_WEBRTC_REFUSED).toContain(
    "run 'alcove invite --identity NAME wss://SERVER INPUT_FILE'",
  );
  expect(QUICK_EXCHANGE_WEBRTC_REFUSED).toContain("'alcove accept'");
});

test("a malformed credential-bearing server URL does not echo the credential", () => {
  // A typo the WHATWG parser rejects (here, a bad port) on a credentialed URL
  // reaches the parse-error site. The operator-facing render must contain neither
  // the password nor the username -- not via the message, and not via the parse
  // error's enumerable `input` property on the attached cause. Assert at the
  // render boundary (sanitizeErrorForDisplay, the sole path exitWithError uses)
  // so both are covered end to end.
  let err: unknown;
  try {
    resolvePositionals(["sftp://alice:s3cr3t@host:99999999/drop", "input.csv"]);
  } catch (caught) {
    err = caught;
  }
  expect(err).toBeInstanceOf(Error);
  expect((err as Error).message).toContain("unable to parse server URL");
  const rendered = sanitizeErrorForDisplay(err);
  expect(rendered).not.toContain("s3cr3t");
  expect(rendered).not.toContain("alice");
});

// --- createConnection --------------------------------------------------------

const baseOptions: ConnectionOverrideOptions = {};

test("createConnection filedrop: channel and path are set", () => {
  const result = createConnection(
    platformFileUrl("/mnt/share/drop"),
    baseOptions,
  );
  expect(result.channel).toBe("filedrop");
  if (result.channel !== "filedrop") return;
  expect(result.path).toBe(platformAbsolutePath("/mnt/share/drop"));
});

describe("createConnection filedrop: a URL naming a server", () => {
  let restore = (): void => {};
  afterEach(() => restore());

  test.each(["linux", "darwin"] as const)(
    "on %s is refused, naming the three-slash form and the redacted URL",
    (platform) => {
      restore = setPlatform(platform);
      // The WHATWG parser rejects `file://user:pass@host`, so the redacted URL
      // is the URL itself; this pins the echoed form, not the redaction.
      const server = new URL("file://host/mnt/share");
      expect(() => createConnection(server, baseOptions)).toThrow(UsageError);
      expect(() => createConnection(server, baseOptions)).toThrow(
        "three slashes",
      );
      expect(() => createConnection(server, baseOptions)).toThrow(
        `got: ${redactUrlCredentials(server)}`,
      );
    },
  );

  test.each([
    ["file://server/share/drop", "\\\\server\\share\\drop"],
    ["file://Server/Share/My%20Drop", "\\\\server\\Share\\My Drop"],
    ["file://server/share", "\\\\server\\share"],
  ])("on Windows %s is the network path %s", (url, folder) => {
    restore = setPlatform("win32");
    const { server } = resolvePositionals([url, "input.csv"]);
    const result = createConnection(server, baseOptions);
    expect(result).toMatchObject({ channel: "filedrop", path: folder });
    expect(isNetworkFolderPath(folder)).toBe(true);
  });

  test.each([
    "file://server",
    "file://server/",
    "file://server///",
    "file://server/share/..",
  ])("on Windows %s, which names no share, is refused", (url) => {
    restore = setPlatform("win32");
    expect(() => createConnection(new URL(url), baseOptions)).toThrow(
      UsageError,
    );
    expect(() => createConnection(new URL(url), baseOptions)).toThrow(
      "a file:// URL that names a server must also name a share, e.g. " +
        "file://server/share/drop",
    );
  });

  test("on Windows a URL naming no drive or server is refused naming both forms", () => {
    restore = setPlatform("win32");
    expect(() =>
      createConnection(new URL("file:///mnt/share"), baseOptions),
    ).toThrow("e.g. file:///C:/share/drop or file://server/share/drop");
  });
});

test("createConnection refuses a webrtc URL, naming what does run one", () => {
  // ws:// resolves to the webrtc channel, which the CLI runs -- but only from a
  // saved connection, not from a URL (see connectionFromUrl.ts). That is invalid
  // caller input (exit 64), not a transport failure, and the message says which
  // command does run one rather than reporting the channel as unsupported.
  expect(() =>
    createConnection(new URL("ws://example.org/path"), baseOptions),
  ).toThrow(UsageError);
  expect(() =>
    createConnection(new URL("ws://example.org/path"), baseOptions),
  ).toThrow("alcove exchange");
});

test("createConnection filedrop: file://localhost/path is accepted", () => {
  const result = createConnection(
    platformLocalhostFileUrl("/mnt/share/drop"),
    baseOptions,
  );
  expect(result.channel).toBe("filedrop");
  if (result.channel !== "filedrop") return;
  expect(result.path).toBe(platformAbsolutePath("/mnt/share/drop"));
});

test("createConnection filedrop: peerTimeout is converted to ms", () => {
  const result = createConnection(platformFileUrl("/mnt/share/drop"), {
    ...baseOptions,
    peerTimeout: 60,
  });
  expect(result.options?.peerTimeoutMs).toBe(60_000);
});

test("createConnection filedrop: inactivityTimeout is converted to ms", () => {
  const result = createConnection(platformFileUrl("/mnt/share/drop"), {
    ...baseOptions,
    inactivityTimeout: 7200,
  });
  expect(result.options?.inactivityTimeoutMs).toBe(7_200_000);
});
test("createConnection filedrop: connectionTimeout is converted to ms", () => {
  const result = createConnection(platformFileUrl("/mnt/share/drop"), {
    ...baseOptions,
    connectionTimeout: 10,
  });
  expect(result.options?.serverConnectTimeoutMs).toBe(10_000);
});

// --- authentication invariant ------------------------------------------------
// The handler passes authentication: null to runProtocol to explicitly opt out
// of authentication. These tests guard against createConnection inadvertently setting
// authentication, which would require the handler to override it.

test("createConnection filedrop never produces a config with authentication set", () => {
  const result = createConnection(
    platformFileUrl("/mnt/share/drop"),
    baseOptions,
  );
  expect(
    (result as unknown as Record<string, unknown>).authentication,
  ).toBeUndefined();
});

test("createConnection sftp never produces a config with authentication set", () => {
  const result = createConnection(new URL("sftp://host/path"), baseOptions);
  expect(
    (result as unknown as Record<string, unknown>).authentication,
  ).toBeUndefined();
});

// --- createConnection: @path credentials are preserved for persistence -------
// createConnection builds the connection that --save persists, so it must keep
// an @path credential ref as-is (the secret is read only at the live-use
// boundary, liveConnection). A literal credential is kept literal.

/** The connection a caller connects with: its credentials read, then applied. */
function liveConnection(connection: ConnectionConfig): ConnectionConfig {
  return applyConnectionCredentials(
    connection,
    readConnectionCredentials(connection),
  );
}

test("createConnection sftp keeps an @path server-password as the reference, not the file contents", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerocred-"));
  try {
    const pwFile = path.join(dir, "pw");
    fs.writeFileSync(pwFile, "s3cret\n");
    const result = createConnection(new URL("sftp://host/path"), {
      ...baseOptions,
      serverPassword: `@${pwFile}`,
    }) as SFTPConnectionConfig;
    // Persisted form: the @path survives verbatim.
    expect(result.server.password).toBe(`@${pwFile}`);
    // Live form: liveConnection reads the file.
    expect(
      (liveConnection(result) as SFTPConnectionConfig).server.password,
    ).toBe("s3cret");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("createConnection sftp keeps an @path server-private-key as the reference", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerocred-"));
  try {
    const keyFile = path.join(dir, "id_rsa");
    fs.writeFileSync(keyFile, "KEYDATA\n");
    const result = createConnection(new URL("sftp://host/path"), {
      ...baseOptions,
      serverPrivateKey: `@${keyFile}`,
    }) as SFTPConnectionConfig;
    expect(result.server.privateKey).toBe(`@${keyFile}`);
    expect(
      (liveConnection(result) as SFTPConnectionConfig).server.privateKey,
    ).toBe("KEYDATA");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("createConnection sftp keeps an @path server-private-key-passphrase as the reference", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerocred-"));
  try {
    const keyFile = path.join(dir, "id_rsa");
    const passFile = path.join(dir, "passphrase");
    fs.writeFileSync(keyFile, "KEYDATA\n");
    fs.writeFileSync(passFile, "unlock-me\n");
    // The passphrase requires a private key, so both are supplied; the @path of
    // each survives verbatim for persistence and is read only at live use.
    const result = createConnection(new URL("sftp://host/path"), {
      ...baseOptions,
      serverPrivateKey: `@${keyFile}`,
      serverPrivateKeyPassphrase: `@${passFile}`,
    }) as SFTPConnectionConfig;
    expect(result.server.privateKey).toBe(`@${keyFile}`);
    expect(result.server.privateKeyPassphrase).toBe(`@${passFile}`);
    const live = liveConnection(result) as SFTPConnectionConfig;
    expect(live.server.privateKey).toBe("KEYDATA");
    expect(live.server.privateKeyPassphrase).toBe("unlock-me");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("createConnection sftp persists a literal server-password unchanged", () => {
  const result = createConnection(new URL("sftp://host/path"), {
    ...baseOptions,
    serverPassword: "literal-pw",
  }) as SFTPConnectionConfig;
  expect(result.server.password).toBe("literal-pw");
  expect((liveConnection(result) as SFTPConnectionConfig).server.password).toBe(
    "literal-pw",
  );
});

// --- handler: repeated single-value flag -------------------------------------

test("handler: a repeated single-value flag exits 64 naming the flag", async () => {
  // parseArgs reads every option before the logger exists; a repeated flag
  // (here --server-port, a number) raises a UsageError that the handler reports
  // on stderr and maps to exit 64, rather than letting the array reach the
  // connection overrides as if it were a scalar port.
  const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  const exitSpy = captureProcessExit();
  try {
    await expect(
      handler({
        _: [],
        $0: "alcove",
        "server-port": [2222, 2223],
        "log-level": "silent",
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    expect(errSpy).toHaveBeenCalledWith("--server-port may be given only once");
  } finally {
    errSpy.mockRestore();
    exitSpy.mockRestore();
  }
});

// --- handler: the identity this party puts in the terms ----------------------

/** The linkage terms the handler handed runProtocol for this run. */
async function termsFromZeroSetupRun(
  dir: string,
  identity: string | undefined,
  csv = "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
): Promise<LinkageTerms> {
  const input = path.join(dir, "input.csv");
  fs.writeFileSync(input, csv);
  let prepared: PreparedExchange | undefined;
  vi.mocked(runProtocol).mockImplementation((async (...callArgs: unknown[]) => {
    prepared = optionsArg(callArgs).prepared;
    return driveCompletedExchange(callArgs, { partnerSaveIntent: false });
  }) as never);

  await handler({
    _: ["sftp://userb@localhost:2222/drop", input],
    $0: "alcove",
    "config-file": path.join(dir, "alcove.yaml"),
    "key-file": path.join(dir, ".alcove.key"),
    ...(identity !== undefined ? { identity } : {}),
    record: false,
    "log-level": "silent",
  } as unknown as Arguments);

  if (prepared === undefined)
    throw new Error("the run never reached runProtocol");
  return prepared.linkageTerms;
}

test("handler: no --identity asks nothing and sends no identity, and an empty one is refused", async () => {
  // The quick path's whole property: a run given no label completes without a
  // question and without a stand-in. The terms have no `identity` key at all --
  // not the account Alcove runs as, not an empty string -- so a partner reads
  // this party as one that named itself none.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zeroidentity-"));
  const exitSpy = captureProcessExit();
  try {
    const terms = await termsFromZeroSetupRun(dir, undefined);
    expect(terms.identity).toBeUndefined();
    expect("identity" in terms).toBe(false);
    vi.mocked(runProtocol).mockClear();
    for (const blank of ["", "   "])
      await expect(termsFromZeroSetupRun(dir, blank)).rejects.toThrow(
        "exit:64",
      );
    expect(runProtocol).not.toHaveBeenCalled();
  } finally {
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: an --identity still holding the init placeholder exits 64", async () => {
  // This path may run unnamed, but not under the template's placeholder: treated
  // as a label it would send the words asking for a name, and treated as absence
  // it would silently unname a run whose operator typed a value believing it
  // named them. It stops before the connection is opened.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zeroidentity-"));
  const exitSpy = captureProcessExit();
  vi.mocked(runProtocol).mockClear();
  try {
    await expect(
      termsFromZeroSetupRun(dir, `  ${PLACEHOLDER_IDENTITY}  `),
    ).rejects.toThrow("exit:64");
    expect(runProtocol).not.toHaveBeenCalled();
  } finally {
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: a file with ZIP, state and county columns runs the geography rules", async () => {
  // The same keys and fields the web app's direct exchange previews
  // for this header (apps/web/test/unit/console/directExchangeModel.test.ts),
  // so the two parties of a CLI-to-browser quick exchange present equal terms.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerogeo-"));
  const exitSpy = captureProcessExit();
  try {
    const terms = await termsFromZeroSetupRun(
      dir,
      "Tester",
      "first_name,last_name,date_of_birth,zip,state,county\n" +
        "Bob,Jones,1990-01-02,20001,Maryland,Montgomery County\n",
    );
    expect(terms.linkageKeys.map((key) => key.name)).toStrictEqual([
      "LN + FN + DOB + ZIP5",
      "LN + FN + DOB + ZIP3",
      "ZIP5 + soundex(LN) + FN + DOB",
      "ZIP5 + LN + FN + DOB +/-1 year",
      "LN + FN + DOB + STATE",
      "LN + FN + DOB + COUNTY",
      "LN + FN + DOB",
      "swap(LN, FN) + DOB",
      "split(LN) + FN + DOB",
      "LN + FN + YOB + MOB + ZIP5",
    ]);
    expect(terms.linkageFields).toStrictEqual([
      {
        name: "first_name",
        type: "first_name",
        constraints: { affixesAllowed: false, allowedCharacters: "A-Z " },
      },
      {
        name: "last_name",
        type: "last_name",
        constraints: { affixesAllowed: false, allowedCharacters: "A-Z " },
      },
      { name: "date_of_birth", type: "date_of_birth" },
      { name: "zip_code", type: "zip_code" },
      { name: "state", type: "state" },
      { name: "county", type: "county" },
    ]);
    expect(terms).not.toHaveProperty("linkageRuleSet");
  } finally {
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: a file with house number and ZIP columns runs the street number rule", async () => {
  // The same keys and fields the web app's direct exchange previews
  // for this header (apps/web/test/unit/console/directExchangeModel.test.ts),
  // so the two parties of a CLI-to-browser quick exchange present equal terms.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerostreet-"));
  const exitSpy = captureProcessExit();
  try {
    const terms = await termsFromZeroSetupRun(
      dir,
      "Tester",
      "first_name,last_name,date_of_birth,house_number,zip\n" +
        "Bob,Jones,1990-01-02,123,20001\n",
    );
    expect(terms.linkageKeys.map((key) => key.name)).toStrictEqual([
      "LN + FN + DOB + street number + ZIP5",
      "LN + FN + DOB + ZIP5",
      "LN + FN + DOB + ZIP3",
      "ZIP5 + soundex(LN) + FN + DOB",
      "ZIP5 + LN + FN + DOB +/-1 year",
      "LN + FN + DOB",
      "swap(LN, FN) + DOB",
      "split(LN) + FN + DOB",
      "LN + FN + YOB + MOB + ZIP5",
    ]);
    expect(terms.linkageFields).toStrictEqual([
      {
        name: "first_name",
        type: "first_name",
        constraints: { affixesAllowed: false, allowedCharacters: "A-Z " },
      },
      {
        name: "last_name",
        type: "last_name",
        constraints: { affixesAllowed: false, allowedCharacters: "A-Z " },
      },
      { name: "date_of_birth", type: "date_of_birth" },
      { name: "zip_code", type: "zip_code" },
      { name: "street_number", type: "street_number" },
    ]);
    expect(terms).not.toHaveProperty("linkageRuleSet");
  } finally {
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: street name, unit and city columns leave the terms as a file without them has", async () => {
  // No built-in key reads these types, so a partner whose file lacks them
  // presents the same terms.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zeroaddress-"));
  const exitSpy = captureProcessExit();
  try {
    const withAddress = await termsFromZeroSetupRun(
      dir,
      "Tester",
      "first_name,last_name,date_of_birth,street_name,apt,city,zip\n" +
        "Bob,Jones,1990-01-02,Main St,4B,Baltimore,21201\n",
    );
    const withoutAddress = await termsFromZeroSetupRun(
      dir,
      "Tester",
      "first_name,last_name,date_of_birth,zip\n" +
        "Bob,Jones,1990-01-02,21201\n",
    );
    expect(withAddress.linkageKeys).toStrictEqual(withoutAddress.linkageKeys);
    expect(withAddress.linkageFields).toStrictEqual(
      withoutAddress.linkageFields,
    );
  } finally {
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: a supplied --identity rides into the terms, trimmed", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zeroidentity-"));
  const exitSpy = captureProcessExit();
  try {
    const terms = await termsFromZeroSetupRun(dir, "  Jane Smith, Agency A  ");
    expect(terms.identity).toBe("Jane Smith, Agency A");
  } finally {
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- handler: @path credential is resolved for the live exchange -------------

test("handler hands the resolved credential to the exchange while persisting nothing here", async () => {
  // The boundary the persistence change turns on: the handler must connect with
  // the resolved secret (liveConnection) even though createConnection -- the
  // form --save would persist -- still holds the @path. runProtocol is mocked
  // to capture the connection it receives; process.exit is trapped so an
  // unexpected failure shows as a thrown test error rather than killing the run.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerohandler-"));
  const exitSpy = captureProcessExit();
  try {
    const pwFile = path.join(dir, "pw");
    fs.writeFileSync(pwFile, "s3cret\n");
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
    );

    let connToRunProtocol: SFTPConnectionConfig | undefined;
    vi.mocked(runProtocol).mockImplementation((async (
      ...callArgs: unknown[]
    ) => {
      connToRunProtocol = optionsArg(callArgs)
        .connection as SFTPConnectionConfig;
      // bootstrap present but no secret and no partner intent: finalizeBootstrap
      // (save === false) only logs the recurring-exchange hint, writing nothing.
      return driveCompletedExchange(callArgs, { partnerSaveIntent: false });
    }) as never);

    await handler({
      _: ["sftp://userb@localhost:2222/drop", input],
      $0: "alcove",
      "server-password": `@${pwFile}`,
      "config-file": path.join(dir, "alcove.yaml"),
      "key-file": path.join(dir, ".alcove.key"),
      identity: "Tester",
      record: false,
      "log-level": "silent",
    } as unknown as Arguments);

    expect(connToRunProtocol?.channel).toBe("sftp");
    expect(connToRunProtocol?.server.password).toBe("s3cret");
    // No --save, so nothing is written here.
    expect(fs.existsSync(path.join(dir, "alcove.yaml"))).toBe(false);
    // The handler wires first-use host-key trust on the unsaved (ephemeral) path:
    // it prompts on a TTY and fails closed otherwise (covered in hostKeyTrust.test.ts).
    expect(vi.mocked(establishHostKeyTrust)).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "sftp" }),
      expect.objectContaining({ persistence: { mode: "ephemeral" } }),
    );
  } finally {
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: a result file the exchange could not write exits 73, not 69", async () => {
  // The zero-setup half of the published contract (docs/WHEN_A_RUN_FAILS.md, Exit
  // codes): a retried zero-setup run conducts a second exchange, re-sending this party's
  // data, so the code that says "do not re-run" has to survive this boundary.
  // runProtocol stamps the error at the failed result write (protocol.test.ts
  // drives the real stamp); measured here is what the COMMAND reports. A boundary
  // mapping every non-usage error to 69 fails only this.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zeroexit-"));
  const exitSpy = captureProcessExit();
  try {
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
    );
    vi.mocked(runProtocol).mockRejectedValueOnce(
      withExitCode(
        new Error("EACCES: permission denied, open 'results.csv'"),
        PERSISTENCE_LOSS_EXIT_CODE,
      ),
    );

    await expect(
      handler({
        _: ["sftp://userb@localhost:2222/drop", input],
        $0: "alcove",
        "config-file": path.join(dir, "alcove.yaml"),
        "key-file": path.join(dir, ".alcove.key"),
        identity: "Tester",
        record: false,
        "log-level": "silent",
      } as unknown as Arguments),
    ).rejects.toThrow("exit:73");
  } finally {
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a server the first-use key check does not reach is answered with the command line's own settings", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerokey-"));
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  try {
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
    );
    vi.mocked(establishHostKeyTrust).mockRejectedValueOnce(
      withExitCode(
        new Error("the server's key was not read", {
          cause: failureCauseError({
            kind: "sftp-server-unreachable",
            host: "localhost",
            port: 2222,
            failure: "no-connection",
            code: "ECONNREFUSED",
          }),
        }),
        UNAVAILABLE_EXIT_CODE,
      ),
    );
    await expect(
      handler({
        _: ["sftp://userb@localhost:2222/drop", input],
        $0: "alcove",
        "config-file": path.join(dir, "alcove.yaml"),
        "key-file": path.join(dir, ".alcove.key"),
        identity: "Tester",
        record: false,
      } as unknown as Arguments),
    ).rejects.toThrow("exit:69");
    const stderr = stdio.stderrWrites.join("");
    expect(stderr).toContain(
      "Check the host and port in the server address you gave",
    );
    expect(stderr).not.toContain("connection.server");
  } finally {
    stdio.restore();
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler with --save persists the first-use pin into the written config", async () => {
  // The save-with-config path: establishHostKeyTrust mutates the ORIGINAL
  // connection in memory (emulated by the mock here), and the handler must pass
  // that mutated object into buildSaveSpec -> saveConfig so the confirmed pin
  // lands on disk. Guards the buildSaveSpec(connection) object choice against a
  // refactor that would persist the unmutated clone and silently re-prompt every
  // run.
  const FP = "SHA256:" + "C".repeat(43);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerosave-"));
  const exitSpy = captureProcessExit();
  try {
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
    );
    const configFile = path.join(dir, "alcove.yaml");

    // Emulate just the real establishHostKeyTrust mutation (its own behavior is
    // covered in hostKeyTrust.test.ts); the persistence wiring is what's tested.
    vi.mocked(establishHostKeyTrust).mockImplementationOnce((async (
      conn: SFTPConnectionConfig,
    ) => {
      conn.server.hostKeyFingerprint = FP;
    }) as never);
    // --save with no partner save-intent: finalizeBootstrap writes the config
    // alone (no shared secret, no key file).
    vi.mocked(runProtocol).mockImplementationOnce((async (
      ...callArgs: unknown[]
    ) =>
      driveCompletedExchange(callArgs, { partnerSaveIntent: false })) as never);

    await handler({
      _: ["sftp://userb@localhost:2222/drop", input],
      $0: "alcove",
      save: true,
      "config-file": configFile,
      "key-file": path.join(dir, ".alcove.key"),
      identity: "Tester",
      record: false,
      "log-level": "silent",
    } as unknown as Arguments);

    expect(vi.mocked(establishHostKeyTrust)).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "sftp" }),
      expect.objectContaining({
        persistence: { mode: "save-with-config", configPath: configFile },
      }),
    );
    // The mutated connection flowed through buildSaveSpec -> saveConfig.
    expect(fs.readFileSync(configFile, "utf8")).toContain(FP);
  } finally {
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- handler: the receive list a --save run fills ----------------------------

/** Drive an unattended zero-setup run at `--log-level silent` under
 * `--event-stream` whose terms exchange fills the receive list from the
 * partner's declared send set, and report whether a recorder was passed, the
 * saved configuration's linkage terms, if one was written, what reached
 * stderr, and the `payloadReceiveTaken` events on fd 3. */
async function filledReceiveFromRun(options: { save: boolean }): Promise<{
  recorderPassed: boolean;
  savedTerms: Record<string, unknown> | undefined;
  configFile: string;
  stderr: string;
  takenEvents: Array<Record<string, unknown>>;
}> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerofill-"));
  const configFile = path.join(dir, "alcove.yaml");
  const exitSpy = captureProcessExit();
  let recorderPassed = false;
  const stdio = captureStdio();
  try {
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
    );
    vi.mocked(runProtocol).mockImplementationOnce((async (
      ...callArgs: unknown[]
    ) => {
      recorderPassed =
        optionsArg(callArgs).recordPayloadReceiveFill !== undefined;
      return driveCompletedExchange(callArgs, { partnerSaveIntent: false }, [
        "program",
      ]);
    }) as never);

    const { lines } = await captureFd3(() =>
      withStdin(streamOf(""), () =>
        handler({
          _: ["sftp://userb@localhost:2222/drop", input],
          $0: "alcove",
          save: options.save,
          "event-stream": true,
          "config-file": configFile,
          "key-file": path.join(dir, ".alcove.key"),
          identity: "Tester",
          record: false,
          "log-level": "silent",
        } as unknown as Arguments),
      ),
    );
    const savedTerms = fs.existsSync(configFile)
      ? (YAML.parse(fs.readFileSync(configFile, "utf8"))
          .linkage_terms as Record<string, unknown>)
      : undefined;
    return {
      recorderPassed,
      savedTerms,
      configFile,
      stderr: stdio.stderrWrites.join(""),
      takenEvents: lines.filter(
        (line) => line["source"] === "payloadReceiveTaken",
      ),
    };
  } finally {
    stdio.restore();
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("handler with --save records the filled receive list in the saved terms, and an unattended run names it at every log level and on the event stream", async () => {
  const { recorderPassed, savedTerms, configFile, stderr, takenEvents } =
    await filledReceiveFromRun({ save: true });
  const notice = `this run took the payload columns your partner declares it sends you, without asking: "program". They were written to ${configFile} as linkage_terms.payload.receive, and later exchanges refuse a partner that sends a different list.`;
  expect(recorderPassed).toBe(true);
  expect(savedTerms?.["payload"]).toEqual({ receive: [{ name: "program" }] });
  expect(stderr.split("\n").filter((line) => line.includes("program"))).toEqual(
    [notice],
  );
  expect(takenEvents).toEqual([
    {
      v: 1,
      type: "warning",
      source: "payloadReceiveTaken",
      message: notice.replace(configFile, pathAsDisplayed(configFile)),
      columns: ["program"],
      columnCount: 1,
    },
  ]);
});

test("handler without --save writes no receive list, and an unattended run says so at every log level and on the event stream", async () => {
  const { savedTerms, stderr, takenEvents } = await filledReceiveFromRun({
    save: false,
  });
  const notice =
    'this run took the payload columns your partner declares it sends you, without asking: "program". They were not written to any configuration.';
  expect(savedTerms).toBeUndefined();
  expect(stderr.split("\n").filter((line) => line.includes("program"))).toEqual(
    [notice],
  );
  expect(takenEvents).toEqual([
    {
      v: 1,
      type: "warning",
      source: "payloadReceiveTaken",
      message: notice,
      columns: ["program"],
      columnCount: 1,
    },
  ]);
});

// --- handler: the question before a one-off run takes the partner's columns --

/** Drive a zero-setup run on `stdin`, without --save unless `save`, whose
 * terms exchange offers the partner's declared send set to the question the
 * handler passed, ending the run on a decline as the library does. Reports
 * whether it asked, the prompt output, and the files the run left beside its
 * input. */
async function oneOffRunConfirming(
  stdin: Readable,
  save = false,
  consentToTerms = false,
): Promise<{
  asked: boolean;
  stderr: string;
  outcome: PromiseSettledResult<void>;
  written: string[];
}> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zeroconfirm-"));
  const exitSpy = captureProcessExit();
  let asked = false;
  try {
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
    );
    vi.mocked(runProtocol).mockImplementationOnce((async (
      ...callArgs: unknown[]
    ) => {
      const confirm = optionsArg(callArgs).onPayloadReceiveFill;
      if (confirm !== undefined) {
        asked = true;
        const answer = await confirm(["program"]);
        if (!answer.accepted) throw answer.refusal;
      }
      return driveCompletedExchange(callArgs, { partnerSaveIntent: false }, [
        "program",
      ]);
    }) as never);
    const stdio = captureStdio();
    let outcome: PromiseSettledResult<void>;
    try {
      [outcome] = await Promise.allSettled([
        withStdin(stdin, () =>
          handler({
            _: ["sftp://userb@localhost:2222/drop", input],
            $0: "alcove",
            "config-file": path.join(dir, "alcove.yaml"),
            "key-file": path.join(dir, ".alcove.key"),
            identity: "Tester",
            record: false,
            save,
            "consent-to-terms": consentToTerms,
            "log-level": "silent",
          } as unknown as Arguments),
        ),
      ]);
    } finally {
      stdio.restore();
    }
    return {
      asked,
      stderr: stdio.stderrWrites.join(""),
      outcome,
      written: fs.readdirSync(dir).filter((name) => name !== "input.csv"),
    };
  } finally {
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("handler without --save at a terminal asks before taking the partner's columns, and a yes continues", async () => {
  const { asked, stderr, outcome, written } = await oneOffRunConfirming(
    answeringTtyStream("y"),
  );
  expect(asked).toBe(true);
  expect(stderr).toContain(
    "\n\nColumns your partner sends you that your terms do not list:\n",
  );
  expect(stderr).toContain("program");
  expect(stderr).not.toContain("alcove.yaml");
  expect(stderr).not.toContain("without asking");
  expect(outcome.status).toBe("fulfilled");
  expect(written).toEqual([]);
});

test("handler without --save at a terminal ends the run on a no, exit 64, writing nothing", async () => {
  const { asked, outcome, written } = await oneOffRunConfirming(
    answeringTtyStream("n"),
  );
  expect(asked).toBe(true);
  expect(outcome.status).toBe("rejected");
  expect(((outcome as PromiseRejectedResult).reason as Error).message).toBe(
    "exit:64",
  );
  expect(written).toEqual([]);
});

test("handler with --save at a terminal asks to record the columns in the configuration it saves when the exchange completes, and a no records nothing", async () => {
  const { asked, stderr, outcome, written } = await oneOffRunConfirming(
    answeringTtyStream("n"),
    true,
  );
  expect(asked).toBe(true);
  expect(stderr).toContain(
    "\n\nColumns your partner sends you that your terms do not list:\n",
  );
  expect(stderr).toContain("in the configuration this run saves to");
  expect(stderr).toContain("when the exchange completes");
  expect(outcome.status).toBe("rejected");
  expect(written).not.toContain("alcove.yaml");
});

test("handler without --save and no terminal takes the partner's columns without asking", async () => {
  const { asked, stderr, outcome, written } = await oneOffRunConfirming(
    streamOf(""),
  );
  expect(asked).toBe(false);
  expect(stderr).toContain("They were not written to any configuration.");
  expect(outcome.status).toBe("fulfilled");
  expect(written).toEqual([]);
});

test("handler with --consent-to-terms at a terminal does not ask, takes the partner's columns, and writes the notice", async () => {
  vi.mocked(establishHostKeyTrust).mockClear();
  const { asked, stderr, outcome, written } = await oneOffRunConfirming(
    answeringTtyStream("n"),
    false,
    true,
  );
  expect(asked).toBe(false);
  expect(stderr).not.toContain("[y/N]");
  expect(
    stderr.split("\n").filter((line) => line.includes('"program"')),
  ).toEqual([
    'this run took the payload columns your partner declares it sends you, without asking: "program". They were not written to any configuration.',
  ]);
  expect(outcome.status).toBe("fulfilled");
  expect(written).toEqual([]);
  expect(vi.mocked(establishHostKeyTrust)).toHaveBeenCalledOnce();
});

test("handler with --save and --consent-to-terms at a terminal records the columns in the saved configuration without asking", async () => {
  const { asked, stderr, outcome, written } = await oneOffRunConfirming(
    answeringTtyStream("n"),
    true,
    true,
  );
  expect(asked).toBe(false);
  expect(stderr).toContain("this run took the payload columns");
  expect(stderr).toContain(" as linkage_terms.payload.receive");
  expect(outcome.status).toBe("fulfilled");
  expect(written).toContain("alcove.yaml");
});

// --- handler: the dataset preparation precedes host-key trust ----------------
// A zero-setup run refused from its own input alone must not have connected to
// the server first; on an sftp URL, host-key trust is the step that would
// connect. The two checks below pin the order of prepare then host-key trust
// (both stub establishHostKeyTrust) -- that the probe is what host-key trust
// opens is hostKeyTrust.test.ts's.

test("handler: the dataset is prepared before host-key trust", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zeroprepare-"));
  const exitSpy = captureProcessExit();
  try {
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
    );
    vi.mocked(prepareForExchange).mockClear();
    vi.mocked(establishHostKeyTrust).mockClear();
    vi.mocked(runProtocol).mockImplementationOnce((async (
      ...callArgs: unknown[]
    ) =>
      driveCompletedExchange(callArgs, { partnerSaveIntent: false })) as never);

    await handler({
      _: ["sftp://userb@localhost:2222/drop", input],
      $0: "alcove",
      "config-file": path.join(dir, "alcove.yaml"),
      "key-file": path.join(dir, ".alcove.key"),
      identity: "Tester",
      record: false,
      "log-level": "silent",
    } as unknown as Arguments);

    // Both steps ran: an order read off one call alone would take a silently
    // skipped step for a satisfied one. The host-key assertion doubles as the
    // check that this URL took the sftp path at all.
    expect(vi.mocked(prepareForExchange)).toHaveBeenCalled();
    expect(vi.mocked(establishHostKeyTrust)).toHaveBeenCalled();
    // Vitest stamps every mock call with a run-wide sequence number, which is
    // what orders calls on two separate mocks against each other.
    const [prepared] = vi.mocked(prepareForExchange).mock.invocationCallOrder;
    const [trusted] = vi.mocked(establishHostKeyTrust).mock.invocationCallOrder;
    expect(prepared).toBeLessThan(trusted);
  } finally {
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: a quick exchange declares every column, so no undeclared-columns notice is raised", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerodirect-"));
  const exitSpy = captureProcessExit();
  try {
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,date_of_birth,ssn,notes,case_id,household_id\n" +
        "Bob,Jones,1990-01-02,223456789,x,c1,h1\n",
    );
    vi.mocked(prepareForExchange).mockClear();
    vi.mocked(warnUndeclaredColumns).mockClear();
    vi.mocked(runProtocol).mockClear();
    vi.mocked(runProtocol).mockImplementationOnce((async (
      ...callArgs: unknown[]
    ) =>
      driveCompletedExchange(callArgs, { partnerSaveIntent: false })) as never);

    const { lines } = await captureFd3(() =>
      handler({
        _: ["sftp://userb@localhost:2222/drop", input],
        $0: "alcove",
        "event-stream": true,
        "config-file": path.join(dir, "alcove.yaml"),
        "key-file": path.join(dir, ".alcove.key"),
        identity: "Tester",
        record: false,
        "log-level": "silent",
      } as unknown as Arguments),
    );

    expect(vi.mocked(prepareForExchange)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(prepareForExchange).mock.calls[0][5]).toBe("direct");
    const prepared = vi.mocked(prepareForExchange).mock.results[0]
      .value as PreparedExchange;
    expect(prepared.undeclaredColumns).toEqual([]);
    expect(disclosedColumnNames(prepared.metadata)).toEqual(["notes"]);
    expect(vi.mocked(warnUndeclaredColumns)).not.toHaveBeenCalled();
    expect(
      optionsArg(vi.mocked(runProtocol).mock.calls[0]).undeclaredColumnsWarned,
    ).toBeUndefined();
    expect(
      lines.filter(
        (l) => l.type === "warning" && l.source === "undeclaredColumns",
      ),
    ).toEqual([]);
  } finally {
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: a first round over the per-set maximum exits 64 with no host-key probe", async () => {
  // The size check reads only the prepared input, so its refusal ends the run
  // over the same sftp URL with the host-key step never entered. The refusal
  // is planted: reaching the real bound takes millions of rows.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerofirstround-"));
  const exitSpy = captureProcessExit();
  try {
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
    );
    vi.mocked(assertFirstRoundWithinSetMaximum).mockImplementationOnce(() => {
      throw new RoundSetLimitError(
        "first round too large for one file",
        "over-set-maximum",
      );
    });
    vi.mocked(establishHostKeyTrust).mockClear();
    vi.mocked(runProtocol).mockClear();

    const { value: raised, lines } = await captureFd3(() =>
      handler({
        _: ["sftp://userb@localhost:2222/drop", input],
        $0: "alcove",
        "event-stream": true,
        "config-file": path.join(dir, "alcove.yaml"),
        "key-file": path.join(dir, ".alcove.key"),
        identity: "Tester",
        record: false,
        "log-level": "silent",
      } as unknown as Arguments).then(
        () => undefined,
        (err: unknown) => err,
      ),
    );
    expect(raised).toMatchObject({ message: "exit:64" });
    expect(vi.mocked(assertFirstRoundWithinSetMaximum)).toHaveBeenCalled();
    expect(vi.mocked(establishHostKeyTrust)).not.toHaveBeenCalled();
    expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
    // The refusal ends the machine-interface stream with its terminal error.
    expect(lines.filter((l) => l.type === "error")).toEqual([
      expect.objectContaining({
        message: expect.stringContaining("first round too large for one file"),
      }),
    ]);
    expect(lines.at(-1)?.type).toBe("error");
  } finally {
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: an OUTPUT naming a file exits 64 with no host-key probe or run", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerooutput-"));
  const exitSpy = captureProcessExit();
  try {
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
    );
    const output = path.join(dir, "not-a-folder");
    fs.writeFileSync(output, "");
    vi.mocked(establishHostKeyTrust).mockClear();
    vi.mocked(runProtocol).mockClear();

    const raised = await handler({
      _: ["sftp://userb@localhost:2222/drop", input, output],
      $0: "alcove",
      "config-file": path.join(dir, "alcove.yaml"),
      "key-file": path.join(dir, ".alcove.key"),
      identity: "Tester",
      record: false,
      "log-level": "silent",
    } as unknown as Arguments).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(raised).toMatchObject({ message: "exit:64" });
    expect(vi.mocked(establishHostKeyTrust)).not.toHaveBeenCalled();
    expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
  } finally {
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: the memory check is decided before the first-round count", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zeromemory-"));
  const exitSpy = captureProcessExit();
  try {
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
    );
    const args = {
      _: ["sftp://userb@localhost:2222/drop", input],
      $0: "alcove",
      "config-file": path.join(dir, "alcove.yaml"),
      "key-file": path.join(dir, ".alcove.key"),
      identity: "Tester",
      record: false,
      "log-level": "silent",
    } as unknown as Arguments;
    const memory = vi.mocked(reportRunMemory);
    const count = vi.mocked(assertFirstRoundWithinSetMaximum);
    memory.mockClear();
    count.mockClear();
    vi.mocked(runProtocol).mockImplementationOnce((async (
      ...callArgs: unknown[]
    ) =>
      driveCompletedExchange(callArgs, { partnerSaveIntent: false })) as never);
    await handler(args);
    expect(memory).toHaveBeenCalledTimes(1);
    expect(count).toHaveBeenCalledTimes(1);
    expect(memory.mock.invocationCallOrder[0]).toBeLessThan(
      count.mock.invocationCallOrder[0],
    );

    // An input file the heap can never hold is refused before it is read, and
    // ends the event stream with its cause.
    memory.mockClear();
    const limit = vi.spyOn(v8, "getHeapStatistics").mockReturnValue({
      ...v8.getHeapStatistics(),
      heap_size_limit: 1,
    });
    try {
      const { value: refused, lines: refusal } = await captureFd3(() =>
        handler({ ...args, "event-stream": true } as Arguments).then(
          () => undefined,
          (err: unknown) => err,
        ),
      );
      expect(refused).toMatchObject({ message: "exit:64" });
      expect(refusal.at(-1)).toMatchObject({
        type: "error",
        cause: { kind: "memory-shortfall", check: "own-input", records: 1 },
      });
    } finally {
      limit.mockRestore();
    }
    expect(memory).not.toHaveBeenCalled();
  } finally {
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: an input the prepare refuses exits 64 with no host-key probe", async () => {
  // The ordering above is a call order, which a handler that STARTED host-key
  // trust without awaiting it would satisfy just as well -- and then the probe
  // would have connected anyway. So the refusing case is driven too, over the
  // same sftp URL: a header with an empty column name is refused from this
  // party's own file, and must end the run there, exit 64, with the host-key
  // step -- and so the probe inside it -- never entered.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerorefusal-"));
  const stderrChunks: string[] = [];
  const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(((
    chunk: string | Uint8Array,
  ) => {
    stderrChunks.push(String(chunk));
    return true;
  }) as never);
  const exitSpy = captureProcessExit();
  try {
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,,date_of_birth\nBob,Jones,x,1990-01-02\n",
    );
    vi.mocked(establishHostKeyTrust).mockClear();
    vi.mocked(runProtocol).mockClear();

    await expect(
      handler({
        _: ["sftp://userb@localhost:2222/drop", input],
        $0: "alcove",
        "config-file": path.join(dir, "alcove.yaml"),
        "key-file": path.join(dir, ".alcove.key"),
        identity: "Tester",
        record: false,
        "log-level": "error",
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    expect(stderrChunks.join("")).toContain("input column 3 has an empty name");
    expect(vi.mocked(establishHostKeyTrust)).not.toHaveBeenCalled();
    expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
  } finally {
    getLogger("alcove").setLevel("silent");
    stderrSpy.mockRestore();
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: a header the strip emptied names the removal, not the header row", async () => {
  // The zero-setup run resolves its metadata from the columns its own read
  // returned, so that read's changed positions travel with them: the operator's
  // header held neither a trailing comma nor a blank cell, and the remedy for a
  // name the removal emptied is a different one.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerobidi-"));
  const stderrChunks: string[] = [];
  const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(((
    chunk: string | Uint8Array,
  ) => {
    stderrChunks.push(String(chunk));
    return true;
  }) as never);
  const exitSpy = captureProcessExit();
  try {
    const input = path.join(dir, "input.csv");
    // U+202E RLO then U+2069 PDI, written as escapes so a fixture about
    // invisible characters is itself readable.
    fs.writeFileSync(input, "id,\u202e\u2069,city\n1,x,Springfield\n");

    await expect(
      handler({
        _: [platformLocalhostFileUrl("/drop").href, input],
        $0: "alcove",
        "config-file": path.join(dir, "alcove.yaml"),
        "key-file": path.join(dir, ".alcove.key"),
        identity: "Tester",
        record: false,
        "log-level": "error",
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    const stderr = stderrChunks.join("");
    expect(stderr).toContain("input column 2 has an empty name");
    expect(stderr).toContain("nothing but invisible control characters");
    expect(stderr).not.toContain("trailing delimiter");
  } finally {
    getLogger("alcove").setLevel("silent");
    stderrSpy.mockRestore();
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: a pipe file read with no named delimiter names the remedy", async () => {
  // A zero-setup run derives its terms from the columns its own read returned,
  // so a pipe-separated file read by the comma default gives one mashed column
  // and terms declaring no linkage key -- a different refusal from the one a
  // configured run with declared terms reaches, owing the same remedy.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerodelim-"));
  const stderrChunks: string[] = [];
  const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(((
    chunk: string | Uint8Array,
  ) => {
    stderrChunks.push(String(chunk));
    return true;
  }) as never);
  const exitSpy = captureProcessExit();
  try {
    const input = path.join(dir, "input.psv");
    fs.writeFileSync(input, "id|dob|zip\n1|1990-01-02|20001\n");

    await expect(
      handler({
        _: [platformLocalhostFileUrl("/drop").href, input],
        $0: "alcove",
        "config-file": path.join(dir, "alcove.yaml"),
        "key-file": path.join(dir, ".alcove.key"),
        identity: "Tester",
        record: false,
        "log-level": "error",
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    const stderr = stderrChunks.join("");
    expect(stderr).toContain(
      'This input read as a single column because its fields are separated by "|": ' +
        'set the CSV delimiter to "|", or to `detect`, and run again. ' +
        "Nothing was sent.",
    );
    expect(stderr).not.toContain("agreed");
  } finally {
    getLogger("alcove").setLevel("silent");
    stderrSpy.mockRestore();
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: an over-long non-key header is refused with a remedy a quick exchange can apply", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerolongname-"));
  const stderrChunks: string[] = [];
  const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(((
    chunk: string | Uint8Array,
  ) => {
    stderrChunks.push(String(chunk));
    return true;
  }) as never);
  const exitSpy = captureProcessExit();
  try {
    const input = path.join(dir, "input.csv");
    const overlong = "n".repeat(MAX_NAME_LENGTH + 1);
    fs.writeFileSync(input, `first_name,dob,${overlong}\nBob,1990-01-02,x\n`);

    await expect(
      handler({
        _: [platformLocalhostFileUrl("/drop").href, input],
        $0: "alcove",
        "config-file": path.join(dir, "alcove.yaml"),
        "key-file": path.join(dir, ".alcove.key"),
        identity: "Tester",
        record: false,
        "log-level": "error",
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    const stderr = stderrChunks.join("");
    expect(stderr).toContain(`${MAX_NAME_LENGTH}-character limit`);
    expect(stderr).toContain(
      "Shorten the column name, or run with a configuration " +
        "('alcove init URL INPUT_FILE') whose metadata does not transmit it.",
    );
    expect(stderr).not.toContain("is_payload: false");
  } finally {
    getLogger("alcove").setLevel("silent");
    stderrSpy.mockRestore();
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: a credential @path naming a missing file exits 64 with no host-key probe", async () => {
  // The same invariant over the other local refusal the connect path holds: a
  // `--server-password @path` whose file is not there is decided from this
  // party's own filesystem, so it must end the run before the host-key step --
  // whose probe opens a real transport -- is entered. The credential values are
  // therefore read ahead of that step even though they are applied after it.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerocred-"));
  const stderrChunks: string[] = [];
  const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(((
    chunk: string | Uint8Array,
  ) => {
    stderrChunks.push(String(chunk));
    return true;
  }) as never);
  const exitSpy = captureProcessExit();
  try {
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
    );
    vi.mocked(establishHostKeyTrust).mockClear();
    vi.mocked(runProtocol).mockClear();

    await expect(
      handler({
        _: ["sftp://userb@localhost:2222/drop", input],
        $0: "alcove",
        "server-password": `@${path.join(dir, "absent-password")}`,
        "config-file": path.join(dir, "alcove.yaml"),
        "key-file": path.join(dir, ".alcove.key"),
        identity: "Tester",
        record: false,
        "log-level": "error",
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    expect(stderrChunks.join("")).toContain("cannot read the @-file reference");
    expect(vi.mocked(establishHostKeyTrust)).not.toHaveBeenCalled();
    expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
  } finally {
    getLogger("alcove").setLevel("silent");
    stderrSpy.mockRestore();
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- handler: the pre-run disclosure -----------------------------------------
// A zero-setup run infers its terms and metadata from the input file it is
// pointed at, so what it transmits is decided by that file rather than by
// anything the operator wrote down. The display is their only account of it,
// and it is owed to them before the run can reach the server.

/** Drive a zero-setup run over `csv` on an sftp URL, at a log level that drops
 * every ordinary diagnostic, and collect what reached the operator: everything
 * the run wrote to stderr, and the part of it already written when the
 * host-key step -- the first thing that contacts the server -- was entered. */
async function zeroSetupRunOutput(
  csv: string,
  extraArgs: Record<string, unknown> = {},
): Promise<{ stderr: string; atFirstContact: string; contacted: boolean }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerodisclose-"));
  const stderrChunks: string[] = [];
  const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(((
    chunk: string | Uint8Array,
  ) => {
    stderrChunks.push(String(chunk));
    return true;
  }) as never);
  const exitSpy = captureProcessExit();
  let atFirstContact = "";
  let contacted = false;
  try {
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(input, csv);
    vi.mocked(establishHostKeyTrust).mockImplementationOnce((async () => {
      contacted = true;
      atFirstContact = stderrChunks.join("");
    }) as never);
    vi.mocked(runProtocol).mockImplementationOnce((async (
      ...callArgs: unknown[]
    ) =>
      driveCompletedExchange(callArgs, { partnerSaveIntent: false })) as never);

    await handler({
      _: ["sftp://userb@localhost:2222/drop", input],
      $0: "alcove",
      "config-file": path.join(dir, "alcove.yaml"),
      "key-file": path.join(dir, ".alcove.key"),
      identity: "Tester",
      record: false,
      "log-level": "silent",
      ...extraArgs,
    } as unknown as Arguments);
    return { stderr: stderrChunks.join(""), atFirstContact, contacted };
  } finally {
    stderrSpy.mockRestore();
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** A CSV whose `notes` column inference marks as sent and whose `id` column it
 * holds back: a zero-setup run has no metadata of its own, so the inferred set
 * is the set it transmits. */
const CSV_WITH_TRANSMITTED_COLUMN =
  "first_name,last_name,date_of_birth,id,notes\nBob,Jones,1990-01-02,1,x\n";

test("handler: the run states what it transmits and what it matches on", async () => {
  const { stderr } = await zeroSetupRunOutput(CSV_WITH_TRANSMITTED_COLUMN);

  expect(stderr).toContain("What this exchange sends and matches on:");
  // The column the inference marks as sent, which is the point of the
  // display: an operator who did not mean to send `notes` learns it here.
  expect(stderr).toContain("columns you will send");
  expect(stderr).toContain("- notes");
  expect(stderr).not.toContain("- id");
  expect(stderr).toContain("held back (enforced): id");
  expect(stderr).toContain("you will receive the result");
  expect(stderr).toContain("your partner will receive the result");
  expect(stderr).toContain("PSI algorithm");
  expect(stderr).toContain(": psi");
  expect(stderr).toContain("How keys are tried");
  expect(stderr).toContain(": One key at a time (cascade)");
  expect(stderr).toContain("duplicate matches");
  expect(stderr).toContain("matched on");
  expect(stderr).toContain("linkage keys");
  // The run was quieted to the level that drops every ordinary diagnostic, so
  // the trust notice is absent -- which is what makes the lines above a
  // surface a raised --log-level cannot suppress rather than one that
  // happened to print.
  expect(stderr).not.toContain(QUICK_EXCHANGE_TRUST_NOTICE);
});

test("handler: the trust notice prints once, after the display and before the server is contacted", async () => {
  const { stderr, atFirstContact, contacted } = await zeroSetupRunOutput(
    CSV_WITH_TRANSMITTED_COLUMN,
    { "log-level": "warn" },
  );
  expect(contacted).toBe(true);
  expect(stderr.split(QUICK_EXCHANGE_TRUST_NOTICE)).toHaveLength(2);
  expect(QUICK_EXCHANGE_TRUST_NOTICE).toContain(
    "can read the columns you send",
  );
  expect(atFirstContact.indexOf(QUICK_EXCHANGE_TRUST_NOTICE)).toBeGreaterThan(
    atFirstContact.indexOf("What this exchange sends and matches on."),
  );
  expect(atFirstContact).not.toContain("WARNING:");
});

test("handler: a usage fault in the positionals exits 64 without the trust notice", async () => {
  const printed: string[] = [];
  const errSpy = vi
    .spyOn(console, "error")
    .mockImplementation((...args: unknown[]) => {
      printed.push(args.map(String).join(" "));
    });
  const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(((
    chunk: string | Uint8Array,
  ) => {
    printed.push(String(chunk));
    return true;
  }) as never);
  const exitSpy = captureProcessExit();
  try {
    for (const positionals of [[], ["exchnage", "input.csv"]]) {
      await expect(
        handler({ _: positionals, $0: "alcove" } as unknown as Arguments),
      ).rejects.toThrow("exit:64");
    }
  } finally {
    errSpy.mockRestore();
    stderrSpy.mockRestore();
    exitSpy.mockRestore();
  }
  const output = printed.join("\n");
  expect(output).toContain(BARE_INVOCATION_SUMMARY);
  expect(output).toContain("did you mean 'alcove exchange'?");
  expect(output).not.toContain(QUICK_EXCHANGE_TRUST_NOTICE);
});

test("handler: a run transmitting no column of its own says so", async () => {
  // Every column here is one Alcove recognizes and matches on, so the run
  // sends its partner nothing beyond the fact of a match. The display states
  // that rather than printing an empty list.
  const { stderr } = await zeroSetupRunOutput(
    "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
  );

  expect(stderr).toContain("columns you will send");
  expect(stderr).toContain("(none) - only matched records");
  expect(stderr).not.toContain("- diagnosis");
});

test("handler: the display lists every column that is neither a linkage key nor an id column, and holds back each id column", async () => {
  const { stderr } = await zeroSetupRunOutput(
    "first_name,last_name,date_of_birth,ssn,diagnosis,case_id,household_id\n" +
      "Bob,Jones,1990-01-02,223456789,x,c1,h1\n",
  );
  expect(stderr).toContain("held back (enforced): case_id, household_id");

  const lines = stderr.split(/\r?\n/);
  const labelIndex = lines.findIndex((line) =>
    line.includes("columns you will send"),
  );
  expect(labelIndex).toBeGreaterThanOrEqual(0);
  const sent: string[] = [];
  for (const line of lines.slice(labelIndex + 1)) {
    const listed = /^ {4}- (.*)$/.exec(line);
    if (listed === null) break;
    sent.push(listed[1]);
  }
  expect(sent).toEqual(["diagnosis"]);
});

test.each([
  "id",
  "identifier",
  "case_id",
  "Client ID",
  "ClientID",
  "PersonID",
  "PersonalID",
  "MRN",
  "PatientID",
  "RecordID",
  "MemberID",
  "case_number",
  "record_no",
  "RecordNo",
])(
  "handler: a quick exchange holds back an id column %j and a second id column, and sends an unrecognized one",
  async (name) => {
    // A record number gives way to the named id column after it.
    const recordNumber = ["case_number", "record_no", "RecordNo"].includes(
      name,
    );
    const { stderr } = await zeroSetupRunOutput(
      `${name},first_name,last_name,date_of_birth,notes,household_id\n` +
        "1,Bob,Jones,1990-01-02,x,h1\n",
    );
    const lines = stderr.split(/\r?\n/);
    const labelIndex = lines.findIndex((line) =>
      line.includes("columns you will send"),
    );
    const sent: string[] = [];
    for (const line of lines.slice(labelIndex + 1)) {
      const listed = /^ {4}- (.*)$/.exec(line);
      if (listed === null) break;
      sent.push(listed[1]);
    }
    expect(sent).toEqual(["notes"]);
    expect(stderr).toContain(`held back (enforced): ${name}, household_id`);
    expect(stderr).toContain(
      recordNumber
        ? "record identifier: household_id, the first id column in your " +
            "file that is not a record number"
        : `record identifier: ${name}, the first id column in your file`,
    );
  },
);

test("handler: the whole display reaches the operator before the server is contacted", async () => {
  // The disclosure is worth nothing after the fact, and on an sftp URL the
  // host-key step is what opens a socket first. So the display is read off
  // stderr from inside that step: every line of it, down to the last, has to
  // be there already.
  const { atFirstContact, contacted } = await zeroSetupRunOutput(
    CSV_WITH_TRANSMITTED_COLUMN,
  );

  // A display read from a step that never ran would be an empty string passing
  // no assertion at all, so pin that this URL took the host-key path.
  expect(contacted).toBe(true);
  expect(atFirstContact).toContain("What this exchange sends and matches on:");
  expect(atFirstContact).toContain("- notes");
  // The keys are the last block the display renders, so their presence is what
  // establishes that it finished rather than started.
  expect(atFirstContact).toContain("linkage keys");
});

test("handler: the first-use pin reaches the connection the exchange dials", async () => {
  // The other half of reading the credential files early: the connection handed
  // to runProtocol is still cloned AFTER the host-key step, so the pin that step
  // writes onto the original is what the real open() enforces. A clone taken at
  // the read instead would hold the resolved credential and no pin, and dial an
  // unverified server -- so the run driven here supplies both.
  const FP = "SHA256:" + "D".repeat(43);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zeropin-"));
  const exitSpy = captureProcessExit();
  try {
    const pwFile = path.join(dir, "pw");
    fs.writeFileSync(pwFile, "s3cret\n");
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
    );

    vi.mocked(establishHostKeyTrust).mockImplementationOnce((async (
      conn: SFTPConnectionConfig,
    ) => {
      conn.server.hostKeyFingerprint = FP;
    }) as never);
    let connToRunProtocol: SFTPConnectionConfig | undefined;
    vi.mocked(runProtocol).mockImplementationOnce((async (
      ...callArgs: unknown[]
    ) => {
      connToRunProtocol = optionsArg(callArgs)
        .connection as SFTPConnectionConfig;
      return driveCompletedExchange(callArgs, { partnerSaveIntent: false });
    }) as never);

    await handler({
      _: ["sftp://userb@localhost:2222/drop", input],
      $0: "alcove",
      "server-password": `@${pwFile}`,
      "config-file": path.join(dir, "alcove.yaml"),
      "key-file": path.join(dir, ".alcove.key"),
      identity: "Tester",
      record: false,
      "log-level": "silent",
    } as unknown as Arguments);

    expect(connToRunProtocol?.server.hostKeyFingerprint).toBe(FP);
    // And the credential read before that step still reached the same object.
    expect(connToRunProtocol?.server.password).toBe("s3cret");
  } finally {
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- linkage strategy selection ----------------------------------------------

test("handler: an unrecognized --linkage-strategy exits 64, naming the valid values", async () => {
  // parseArgs validates the enum (parseLinkageStrategyFlag) before the logger
  // exists, so an unknown value is a clean usage error (exit 64) reported on
  // stderr, the same classification invite gives it.
  const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  const exitSpy = captureProcessExit();
  try {
    await expect(
      handler({
        _: [],
        $0: "alcove",
        "linkage-strategy": "complete",
        "log-level": "silent",
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    expect(errSpy).toHaveBeenCalledWith(
      '--linkage-strategy must be cascade or single-pass, not "complete"',
    );
  } finally {
    errSpy.mockRestore();
    exitSpy.mockRestore();
  }
});

test("handler --save: the selected strategy flows into the saved config (single-pass, vs cascade by default)", async () => {
  // The selection rides into the terms zero-setup authors from its input and so
  // into the --save spec; omitting it leaves the cascade default. Drive the
  // handler to completion with runProtocol mocked and read the written config.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerostrategy-"));
  const exitSpy = captureProcessExit();
  vi.mocked(runProtocol).mockImplementation((async (...callArgs: unknown[]) =>
    driveCompletedExchange(callArgs, { partnerSaveIntent: false })) as never);
  try {
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
    );
    const runSave = async (
      configFile: string,
      strategy?: string,
    ): Promise<string> => {
      await handler({
        _: ["sftp://userb@localhost:2222/drop", input],
        $0: "alcove",
        save: true,
        ...(strategy !== undefined && { "linkage-strategy": strategy }),
        "config-file": configFile,
        "key-file": path.join(dir, path.basename(configFile) + ".key"),
        identity: "Tester",
        record: false,
        "log-level": "silent",
      } as unknown as Arguments);
      return fs.readFileSync(configFile, "utf8");
    };

    expect(await runSave(path.join(dir, "sp.yaml"), "single-pass")).toContain(
      "linkage_strategy: single-pass",
    );
    // Omitting the flag is unchanged from before it existed: cascade.
    expect(await runSave(path.join(dir, "def.yaml"))).toContain(
      "linkage_strategy: cascade",
    );
  } finally {
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: zero-setup states the single-pass disclosure tradeoff", async () => {
  // A zero-setup party reads no accept-side consent prompt, so the pre-run
  // display is where the tradeoff reaches them -- the config-content test above
  // would still pass if it never did. Driven at the level that drops every
  // ordinary diagnostic, since the display prints at all of them.
  const { stderr } = await zeroSetupRunOutput(
    "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
    { "linkage-strategy": "single-pass" },
  );

  expect(stderr).toContain(": All keys at once (single-pass)");
  expect(stderr).toContain("consented disclosure tradeoff");
});

// --- this party's own deduplicate --------------------------------------------

/** The linkage terms the handler handed runProtocol, for a run whose flags the
 * caller supplies. The presented terms are what the partner meets at the terms
 * exchange, so a selection that does not reach them does not reach the run. */
async function termsFromZeroSetupFlags(
  dir: string,
  flags: Record<string, unknown>,
): Promise<LinkageTerms> {
  const input = path.join(dir, "input.csv");
  fs.writeFileSync(
    input,
    "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
  );
  let prepared: PreparedExchange | undefined;
  vi.mocked(runProtocol).mockImplementation((async (...callArgs: unknown[]) => {
    prepared = optionsArg(callArgs).prepared;
    return driveCompletedExchange(callArgs, { partnerSaveIntent: false });
  }) as never);

  await handler({
    _: ["sftp://userb@localhost:2222/drop", input],
    $0: "alcove",
    "config-file": path.join(dir, "alcove.yaml"),
    "key-file": path.join(dir, ".alcove.key"),
    identity: "Tester",
    record: false,
    "log-level": "silent",
    ...flags,
  } as unknown as Arguments);

  if (prepared === undefined)
    throw new Error("the run never reached runProtocol");
  return prepared.linkageTerms;
}

test("handler: --deduplicate reaches the terms this party presents", async () => {
  // The flag is this party's own side of the matching cardinality, applied over
  // the terms inferred from the input file; the partner meets it at the terms
  // exchange, where resolveLinkageCardinality reads the pair.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerodedup-"));
  const exitSpy = captureProcessExit();
  try {
    expect(
      (await termsFromZeroSetupFlags(dir, { deduplicate: true })).deduplicate,
    ).toBe(true);
  } finally {
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: omitting --deduplicate leaves the closed default", async () => {
  // A party that leaves the flag off runs exactly what it ran before the flag
  // existed: the false the inferred terms declare.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerodedupdef-"));
  const exitSpy = captureProcessExit();
  try {
    expect((await termsFromZeroSetupFlags(dir, {})).deduplicate).toBe(false);
    expect(
      (await termsFromZeroSetupFlags(dir, { deduplicate: false })).deduplicate,
    ).toBe(false);
  } finally {
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: --deduplicate rides single-pass, which matches every pair", async () => {
  // The strategy matches this party's own declaration whatever the partner
  // declares beside it, so the selection is applied here rather than held for a
  // pair only the terms exchange resolves.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerodedupsp-"));
  const exitSpy = captureProcessExit();
  try {
    const terms = await termsFromZeroSetupFlags(dir, {
      deduplicate: true,
      "linkage-strategy": "single-pass",
    });
    expect(terms.deduplicate).toBe(true);
    expect(terms.linkageStrategy).toBe("single-pass");
  } finally {
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler --save: the selection flows into the saved config", async () => {
  // Graduation: the config a --save run writes is the one a later recurring
  // `alcove exchange` loads, so the setting the operator prototyped under must
  // be in it rather than re-declared by hand.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerodedupsave-"));
  const exitSpy = captureProcessExit();
  vi.mocked(runProtocol).mockImplementation((async (...callArgs: unknown[]) =>
    driveCompletedExchange(callArgs, { partnerSaveIntent: false })) as never);
  try {
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
    );
    const runSave = async (
      configFile: string,
      deduplicate: boolean,
    ): Promise<string> => {
      await handler({
        _: ["sftp://userb@localhost:2222/drop", input],
        $0: "alcove",
        save: true,
        deduplicate,
        "config-file": configFile,
        "key-file": path.join(dir, path.basename(configFile) + ".key"),
        identity: "Tester",
        record: false,
        "log-level": "silent",
      } as unknown as Arguments);
      return fs.readFileSync(configFile, "utf8");
    };

    expect(await runSave(path.join(dir, "dedup.yaml"), true)).toContain(
      "deduplicate: true",
    );
    expect(await runSave(path.join(dir, "plain.yaml"), false)).toContain(
      "deduplicate: false",
    );
  } finally {
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("handler: a zero-setup retain run states no consent fact about the retained files", async () => {
  // The coupling the retainedFiles consent note rests on: it tells a reader
  // "what you send stays encrypted there", true only on the authenticated
  // accept paths that render it. This path takes --retain-files too but runs
  // its PSI frames over the bare transport with no encryption to promise, so it
  // must render no consent fact at all -- wiring one in here should trip this
  // test, prompting the note's claim to be re-examined.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zeroretain-"));
  const stderrChunks: string[] = [];
  const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(((
    chunk: string | Uint8Array,
  ) => {
    stderrChunks.push(String(chunk));
    return true;
  }) as typeof process.stderr.write);
  const exitSpy = captureProcessExit();
  getLogger("alcove").setLevel("info");
  let ran: FileDropConnectionConfig | undefined;
  vi.mocked(runProtocol).mockImplementation((async (...callArgs: unknown[]) => {
    ran = optionsArg(callArgs).connection as FileDropConnectionConfig;
    return driveCompletedExchange(callArgs, { partnerSaveIntent: false });
  }) as never);
  try {
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
    );
    const drop = path.join(dir, "drop");
    fs.mkdirSync(drop);
    await handler({
      _: [`file://${drop}`, input],
      $0: "alcove",
      "retain-files": true,
      "config-file": path.join(dir, "alcove.yaml"),
      "key-file": path.join(dir, ".alcove.key"),
      identity: "Tester",
      record: false,
      "log-level": "info",
    } as unknown as Arguments);
    // The run is the retain one the note would be about: the flag reached the
    // connection (with the trio it implies), so the silence below is the
    // rendering's rather than a run that never entered retain mode.
    expect(ran?.options?.retainFiles).toBe(true);
    const emitted = stderrChunks.join("");
    expect(emitted).not.toContain(CONSENT_FACTS.retainedFiles.note);
    // A fragment as well as the whole sentence: a surface that wrapped or
    // re-flowed the copy would still contain this clause, and the whole-string
    // assertion alone would pass over it.
    expect(emitted).not.toContain("What you send stays encrypted there");
    expect(emitted).not.toContain("exchange files (enforced)");
  } finally {
    getLogger("alcove").setLevel("silent");
    stderrSpy.mockRestore();
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- handler: webrtc is refused for the reason it cannot work ----------------

test("handler refuses a webrtc URL by naming the online invitation, before any warning", async () => {
  // The two parties find each other at ids derived from a shared secret, which
  // a quick exchange lacks. The refusal comes before an ignored-flag warning
  // and before any file is read or written.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerowebrtc-"));
  vi.mocked(runProtocol).mockClear();
  const stderrChunks: string[] = [];
  const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(((
    chunk: string | Uint8Array,
  ) => {
    stderrChunks.push(String(chunk));
    return true;
  }) as never);
  const exitSpy = captureProcessExit();
  getLogger("alcove").setLevel("info");
  try {
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
    );
    await expect(
      handler({
        _: ["wss://peers.example.org/", input],
        $0: "alcove",
        "retain-files": true,
        "config-file": path.join(dir, "alcove.yaml"),
        "key-file": path.join(dir, ".alcove.key"),
        identity: "Tester",
        record: false,
        "log-level": "info",
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    const reported = stderrChunks.join("");
    expect(reported).toContain(
      "alcove invite --identity NAME wss://SERVER INPUT_FILE",
    );
    expect(reported).toContain("alcove accept");
    expect(reported).not.toContain("has no effect");
    // Nothing was attempted: no exchange, and no config or key reserved.
    expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(dir, "alcove.yaml"))).toBe(false);
  } finally {
    getLogger("alcove").setLevel("silent");
    stderrSpy.mockRestore();
    exitSpy.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- handler --save: a lost save is a persistence loss, not a failed run -----

/** A 43-character base64url token satisfying the sharedSecret format, standing
 *  in for the secret the initiator generates in-band when both parties save. */
const SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

/** The fixture the save-failure tests share: a temp directory holding an
 *  input CSV, plus the process spies each test reads. `configFile` and
 *  `keyFile` are ordinary paths; the `unwritable*` pair sits under a dangling
 *  symlink, treated as absent by the conflict gate (`lstat` reports ENOENT)
 *  but fails the write that follows -- a real fault, not a stubbed writer. */
function saveFailureFixture(): {
  dir: string;
  input: string;
  configFile: string;
  unwritableConfigFile: string;
  keyFile: string;
  unwritableKeyFile: string;
  stderr: () => string;
  exitSpy: MockInstance;
  restore: () => void;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zeroloss-"));
  const input = path.join(dir, "input.csv");
  fs.writeFileSync(
    input,
    "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
  );
  const unreachable = path.join(dir, "unreachable");
  fs.symlinkSync(path.join(dir, "gone"), unreachable);
  const stderrChunks: string[] = [];
  const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(((
    chunk: string | Uint8Array,
  ) => {
    stderrChunks.push(String(chunk));
    return true;
  }) as typeof process.stderr.write);
  const exitSpy = captureProcessExit();
  const previousExitCode = process.exitCode;
  process.exitCode = undefined;
  vi.mocked(runProtocol).mockClear();
  return {
    dir,
    input,
    configFile: path.join(dir, "alcove.yaml"),
    unwritableConfigFile: path.join(unreachable, "alcove.yaml"),
    keyFile: path.join(dir, ".alcove.key"),
    unwritableKeyFile: path.join(unreachable, ".alcove.key"),
    stderr: () => stderrChunks.join(""),
    exitSpy,
    restore: () => {
      process.exitCode = previousExitCode;
      getLogger("alcove").setLevel("silent");
      stderrSpy.mockRestore();
      exitSpy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("handler --save: an existing configuration and key file are refused up front, naming alcove exchange as the command that uses it", async () => {
  const f = saveFailureFixture();
  getLogger("alcove").setLevel("error");
  fs.writeFileSync(f.configFile, "preexisting: true\n");
  fs.writeFileSync(f.keyFile, "preexisting key\n");
  try {
    await expect(
      handler({
        _: ["sftp://userb@localhost:2222/drop", f.input],
        $0: "alcove",
        save: true,
        "config-file": f.configFile,
        "key-file": f.keyFile,
        identity: "Tester",
        record: false,
        "log-level": "error",
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    expect(f.stderr()).toContain(
      "or pass --config-file / --key-file to write elsewhere. To run the " +
        "exchange the existing files set up, run 'alcove exchange'",
    );
    expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
    expect(fs.readFileSync(f.configFile, "utf8")).toBe("preexisting: true\n");
  } finally {
    f.restore();
  }
});

test.skipIf(process.platform === "win32")(
  "handler --save: a credential reference in a Windows drive form the saved configuration could not keep is refused before the exchange, writing nothing",
  async () => {
    const f = saveFailureFixture();
    getLogger("alcove").setLevel("error");
    const previous = process.cwd();
    process.chdir(f.dir);
    try {
      await expect(
        handler({
          _: ["sftp://userb@localhost:2222/drop", f.input],
          $0: "alcove",
          save: true,
          "server-password": "@C:\\pw",
          "config-file": f.configFile,
          "key-file": f.keyFile,
          identity: "Tester",
          record: false,
          "log-level": "error",
        } as unknown as Arguments),
      ).rejects.toThrow("exit:64");
      expect(f.stderr()).toContain("--server-password is @C:\\pw, ");
      expect(f.stderr()).toContain("Nothing was written.");
      expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
      expect(fs.existsSync(f.configFile)).toBe(false);
      expect(fs.existsSync(f.keyFile)).toBe(false);
    } finally {
      process.chdir(previous);
      f.restore();
    }
  },
);

/** Assert that `message` names `localPath` as typed, its separators single. */
function expectPathAsTyped(message: string, localPath: string): void {
  expect(message).toContain(localPath);
  const escaped = pathAsDisplayed(localPath);
  if (escaped !== localPath) expect(message).not.toContain(escaped);
}

test("handler --save: a save that cannot reach disk warns on fd 3 and exits 73, not 69", async () => {
  // The exchange completed and its results are written; only the local
  // config/key write failed. That is the persistence-loss class, and a
  // supervisor reading the transport-failure code would retry -- which for a
  // zero-setup run means conducting a SECOND exchange and re-sending this
  // party's records. Both machine channels send it: the warning names what is
  // missing, the exit code says do not re-run.
  const f = saveFailureFixture();
  getLogger("alcove").setLevel("error");
  vi.mocked(runProtocol).mockImplementation((async (...callArgs: unknown[]) =>
    driveCompletedExchange(
      callArgs,
      { partnerSaveIntent: true, sharedSecret: SECRET },
      ["program"],
    )) as never);
  try {
    const { lines } = await captureFd3(() =>
      handler({
        _: ["sftp://userb@localhost:2222/drop", f.input],
        $0: "alcove",
        save: true,
        "event-stream": true,
        "config-file": f.unwritableConfigFile,
        "key-file": f.keyFile,
        identity: "Tester",
        record: false,
        "log-level": "error",
      } as unknown as Arguments),
    );
    // Read before restore() puts the process exit code back.
    const exitCode = process.exitCode;
    const stderr = f.stderr();
    expect(exitCode).toBe(PERSISTENCE_LOSS_EXIT_CODE);
    // The run itself did not fail, so no error boundary exited it: 69 and 64
    // both reach the process through exitWithError.
    expect(f.exitSpy).not.toHaveBeenCalled();
    expect(lines.map((l) => l.type)).toEqual(["warning", "warning"]);
    expect(lines.map((l) => l.source)).toEqual([
      "payloadReceiveTaken",
      "persistenceLoss",
    ]);
    const loss = String(lines[1].message);
    // Both artifacts this branch was asked to write are named, and the operator
    // is steered to invite rather than to a re-run.
    expectPathAsTyped(loss, f.unwritableConfigFile);
    expectPathAsTyped(loss, f.keyFile);
    expect(loss).toContain("do not re-run");
    // The cause stays on the human log: the emitter escapes its message exactly
    // once, so pre-rendered error text would reach a supervisor double-escaped.
    expect(loss).not.toContain("ENOENT");
    expect(stderr).toContain("ENOENT");
    // Nothing was half-written at the key path either.
    expect(fs.existsSync(f.keyFile)).toBe(false);
    // The unattended fill notice outlives --log-level error and says the
    // columns it took were recorded nowhere.
    expect(stderr).toContain(
      'without asking: "program". They were not written to any configuration.',
    );
    expect(String(lines[0].message)).toContain(
      'without asking: "program". They were not written to any configuration.',
    );
    // The run's own events and this loss ride one stream: runProtocol received
    // the emitter this command opened, not the raw flag.
    expect(
      typeof runtimeOptionsArg(vi.mocked(runProtocol).mock.calls[0])
        .eventStream,
    ).toBe("object");
  } finally {
    f.restore();
  }
});

test("handler --save: a failed key save whose rollback also fails names the config as written, not lost", async () => {
  // The both-saved corner where the two files end in DIFFERENT states: config
  // written, key file failed, and the rollback of that config failed too, so
  // the config stays on disk -- a notice reporting it as unsaved would misstate
  // what persisted. The key-write failure is real (the dangling-symlink path);
  // its rollback is stubbed, since no portable filesystem state makes a removal
  // fail right after the same write succeeds.
  const f = saveFailureFixture();
  getLogger("alcove").setLevel("error");
  const realRmSync = fs.rmSync;
  const rmSpy = vi.spyOn(fs, "rmSync").mockImplementation(((
    target: fs.PathLike,
    options?: fs.RmOptions,
  ) => {
    if (target === f.configFile)
      throw Object.assign(new Error("EACCES: permission denied, unlink"), {
        code: "EACCES",
      });
    return realRmSync(target, options);
  }) as typeof fs.rmSync);
  vi.mocked(runProtocol).mockImplementation((async (...callArgs: unknown[]) =>
    driveCompletedExchange(
      callArgs,
      { partnerSaveIntent: true, sharedSecret: SECRET },
      ["program"],
    )) as never);
  try {
    const { lines } = await captureFd3(() =>
      handler({
        _: ["sftp://userb@localhost:2222/drop", f.input],
        $0: "alcove",
        save: true,
        "event-stream": true,
        "config-file": f.configFile,
        "key-file": f.unwritableKeyFile,
        identity: "Tester",
        record: false,
        "log-level": "error",
      } as unknown as Arguments),
    );
    const exitCode = process.exitCode;
    const stderr = f.stderr();
    expect(exitCode).toBe(PERSISTENCE_LOSS_EXIT_CODE);
    expect(f.exitSpy).not.toHaveBeenCalled();
    expect(lines.map((l) => l.source)).toEqual([
      "payloadReceiveTaken",
      "persistenceLoss",
    ]);
    expect(String(lines[0].message)).toContain(
      `without asking: "program". They were written to ${pathAsDisplayed(f.configFile)} as linkage_terms.payload.receive`,
    );
    // The claim made about each file, against what is actually on disk.
    const notice = String(lines[1].message);
    expect(notice).toContain(
      `the key file at ${f.unwritableKeyFile} did not reach disk`,
    );
    expect(notice).toContain(
      `the configuration at ${f.configFile} was written and could not be ` +
        "removed",
    );
    expect(fs.existsSync(f.configFile)).toBe(true);
    expect(fs.existsSync(f.unwritableKeyFile)).toBe(false);
    expect(stderr).toContain(
      `without asking: "program". They were written to ${f.configFile} as linkage_terms.payload.receive`,
    );
    // Still the same class of loss: no re-run, and the cause stays on the human
    // log rather than reaching the supervisor double-escaped.
    expect(notice).toContain("Do not re-run");
    expect(notice).not.toContain("ENOENT");
    expect(stderr).toContain("ENOENT");
  } finally {
    rmSpy.mockRestore();
    f.restore();
  }
});

test("handler --save: a config that appeared after the pre-flight is the same loss, not a usage error", async () => {
  // The other way the save fails: the up-front conflict gate passed, and a file
  // materialized at the config path in the window before the post-exchange
  // write. It stays a refusal to clobber -- but the exchange behind it
  // completed, so there is nothing about the invocation for the operator to
  // correct and exit 64 would invite the re-run 73 exists to prevent.
  const f = saveFailureFixture();
  getLogger("alcove").setLevel("error");
  vi.mocked(runProtocol).mockImplementation((async (...callArgs: unknown[]) => {
    fs.writeFileSync(f.configFile, "preexisting: true\n");
    return driveCompletedExchange(callArgs, { partnerSaveIntent: false });
  }) as never);
  try {
    const { lines } = await captureFd3(() =>
      handler({
        _: ["sftp://userb@localhost:2222/drop", f.input],
        $0: "alcove",
        save: true,
        "event-stream": true,
        "config-file": f.configFile,
        "key-file": f.keyFile,
        identity: "Tester",
        record: false,
        "log-level": "error",
      } as unknown as Arguments),
    );
    const exitCode = process.exitCode;
    const stderr = f.stderr();
    expect(exitCode).toBe(PERSISTENCE_LOSS_EXIT_CODE);
    expect(f.exitSpy).not.toHaveBeenCalled();
    expect(lines.map((l) => l.type)).toEqual(["warning"]);
    // The partner declined to save, so only the config was due; the notice must
    // not claim a key file that was never going to be written.
    expectPathAsTyped(String(lines[0].message), f.configFile);
    // Both forms: on Windows a notice naming the escaped path would slip past
    // an assertion made only against the raw one.
    expect(String(lines[0].message)).not.toContain(pathAsDisplayed(f.keyFile));
    expect(String(lines[0].message)).not.toContain(f.keyFile);
    // The conflicting file is named on the human log and left exactly as it was.
    expect(stderr).toContain("refusing to overwrite");
    expect(fs.readFileSync(f.configFile, "utf8")).toBe("preexisting: true\n");
  } finally {
    f.restore();
  }
});

test("handler --save: a completed exchange holding no bootstrap result reports the loss rather than saving in silence", async () => {
  // The hook's internal-contradiction branch: runProtocol drove the
  // completed-exchange hook -- so the exchange finished and its results are
  // written -- yet handed it no bootstrap result, though this command always
  // passes a boolean --save intent. There is nothing to provision from, so a
  // silent skip must not exit clean with nothing on disk; this takes the same
  // persistence-loss report as a failed write.
  const f = saveFailureFixture();
  getLogger("alcove").setLevel("error");
  vi.mocked(runProtocol).mockImplementation((async (...callArgs: unknown[]) =>
    driveCompletedExchange(callArgs, undefined)) as never);
  try {
    const { lines } = await captureFd3(() =>
      handler({
        _: ["sftp://userb@localhost:2222/drop", f.input],
        $0: "alcove",
        save: true,
        "event-stream": true,
        "config-file": f.configFile,
        "key-file": f.keyFile,
        identity: "Tester",
        record: false,
        "log-level": "error",
      } as unknown as Arguments),
    );
    const exitCode = process.exitCode;
    const stderr = f.stderr();
    expect(exitCode).toBe(PERSISTENCE_LOSS_EXIT_CODE);
    expect(f.exitSpy).not.toHaveBeenCalled();
    expect(lines.map((l) => l.type)).toEqual(["warning"]);
    const notice = String(lines[0].message);
    expectPathAsTyped(notice, f.configFile);
    expect(notice).toContain("do not re-run");
    // Operator-facing and well-formed: the absent result reaches the notice as
    // neither an interpolated hole nor the internal wording, both of which stay
    // on the human log with the rest of the cause.
    expect(notice).not.toContain("undefined");
    expect(notice).not.toContain("internal error");
    expect(stderr).toContain("internal error");
    // Nothing was provisioned from the contradiction.
    expect(fs.existsSync(f.configFile)).toBe(false);
    expect(fs.existsSync(f.keyFile)).toBe(false);
  } finally {
    f.restore();
  }
});

test("handler --save: the save rides the pre-terminal hook, not the return from runProtocol", async () => {
  // WHERE the save happens is the contract, not just that it happens: run
  // after runProtocol returns, it would land behind the run's terminal event,
  // which the stream spec forbids -- a supervisor that stops reading there
  // would miss it. So a runProtocol that completes but never invokes the hook
  // must leave nothing on disk. This is the one test the hook's invocation is
  // visible to; every other --save test would pass just as well on either path.
  const f = saveFailureFixture();
  vi.mocked(runProtocol).mockImplementation((async () => ({})) as never);
  try {
    await handler({
      _: ["sftp://userb@localhost:2222/drop", f.input],
      $0: "alcove",
      save: true,
      "config-file": f.configFile,
      "key-file": f.keyFile,
      identity: "Tester",
      record: false,
      "log-level": "silent",
    } as unknown as Arguments);
    expect(fs.existsSync(f.configFile)).toBe(false);
    // The hook was offered to runProtocol; it simply was not called.
    expect(
      runtimeOptionsArg(vi.mocked(runProtocol).mock.calls[0]).onOutputComplete,
    ).toBeTypeOf("function");
  } finally {
    f.restore();
  }
});

// --- handler: --server-provision -----------------------------------------------

/** A zero-setup run over sftp stating a start-mode endpoint whose bearer token
 * is in a file, with its input written, and the argv it takes. */
function provisionedZeroSetupRun(dir: string, save = false): Arguments {
  const tokenFile = path.join(dir, "wake.token");
  fs.writeFileSync(tokenFile, "wake-token\n");
  const input = path.join(dir, "input.csv");
  fs.writeFileSync(
    input,
    "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
  );
  return {
    _: ["sftp://userb@localhost:2222/drop", input],
    $0: "alcove",
    "server-provision": "https://wake.example.org/start",
    "server-provision-bearer": `@${tokenFile}`,
    ...(save ? { save: true } : {}),
    "config-file": path.join(dir, "alcove.yaml"),
    "key-file": path.join(dir, ".alcove.key"),
    record: false,
    "log-level": "silent",
  } as unknown as Arguments;
}

function stubZeroSetupProvisionFetch(status: number) {
  const fetch = vi.fn(
    async (_input: URL | RequestInfo, _init?: RequestInit) =>
      new Response(null, { status }),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

test("handler: --server-provision wakes the server once, after the dataset is prepared and before the host-key step, and --save keeps the reference", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerowake-"));
  const exitSpy = captureProcessExit();
  const fetch = stubZeroSetupProvisionFetch(200);
  try {
    const argv = provisionedZeroSetupRun(dir, true);
    vi.mocked(prepareForExchange).mockClear();
    vi.mocked(observePeerAnswer).mockClear();
    vi.mocked(establishHostKeyTrust).mockClear();
    vi.mocked(runProtocol).mockClear();
    vi.mocked(runProtocol).mockImplementationOnce((async (
      ...callArgs: unknown[]
    ) =>
      driveCompletedExchange(callArgs, { partnerSaveIntent: false })) as never);

    await handler(argv);

    expect(exitSpy).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(String(url)).toBe("https://wake.example.org/start");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer wake-token",
    );
    const [prepared] = vi.mocked(prepareForExchange).mock.invocationCallOrder;
    const [woke] = fetch.mock.invocationCallOrder;
    const [trusted] = vi.mocked(establishHostKeyTrust).mock.invocationCallOrder;
    const [ran] = vi.mocked(runProtocol).mock.invocationCallOrder;
    const [tried] = vi.mocked(observePeerAnswer).mock.invocationCallOrder;
    expect(vi.mocked(observePeerAnswer)).toHaveBeenCalledExactlyOnceWith(
      { host: "localhost", port: 2222 },
      expect.any(Number),
    );
    expect(prepared).toBeLessThan(woke);
    expect(woke).toBeLessThan(tried);
    expect(tried).toBeLessThan(trusted);
    expect(trusted).toBeLessThan(ran);
    const saved = fs.readFileSync(path.join(dir, "alcove.yaml"), "utf8");
    expect(YAML.parse(saved).connection.server.provision).toEqual({
      host: "wake.example.org",
      path: "/start",
      auth: { bearer: "@wake.token" },
    });
    expect(saved).not.toContain("wake-token\n");
  } finally {
    exitSpy.mockRestore();
    vi.unstubAllGlobals();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test.each([
  [500, 69],
  [401, 64],
])(
  "handler: a wake call answered HTTP %s exits %s with no host-key probe",
  async (status, code) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerowake-"));
    const exitSpy = captureProcessExit();
    stubZeroSetupProvisionFetch(status);
    try {
      vi.mocked(establishHostKeyTrust).mockClear();
      vi.mocked(runProtocol).mockClear();
      await expect(handler(provisionedZeroSetupRun(dir))).rejects.toThrow(
        `exit:${code}`,
      );
      expect(vi.mocked(establishHostKeyTrust)).not.toHaveBeenCalled();
      expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
    } finally {
      exitSpy.mockRestore();
      vi.unstubAllGlobals();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("handler: a non-interactive run on an unpinned sftp server exits 64 without the wake call", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerowake-"));
  const exitSpy = captureProcessExit();
  const fetch = stubZeroSetupProvisionFetch(200);
  const actual = await vi.importActual<
    typeof import("../../../src/hostKeyTrust")
  >("../../../src/hostKeyTrust");
  vi.mocked(assertHostKeyTrustCanBeEstablished).mockImplementationOnce(
    actual.assertHostKeyTrustCanBeEstablished,
  );
  try {
    await expect(
      withStdin(streamOf(""), () => handler(provisionedZeroSetupRun(dir))),
    ).rejects.toThrow("exit:64");
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    exitSpy.mockRestore();
    vi.unstubAllGlobals();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test.each(["missing", "empty"])(
  "handler: a %s --server-provision-bearer file exits 64 at argument parsing, before the dataset is read",
  async (kind) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zerowake-"));
    const exitSpy = captureProcessExit();
    const fetch = stubZeroSetupProvisionFetch(200);
    const stdio = captureStdio();
    try {
      const argv = provisionedZeroSetupRun(dir, true);
      const tokenFile = path.join(dir, "wake.token");
      if (kind === "missing") fs.rmSync(tokenFile);
      else fs.writeFileSync(tokenFile, "");
      vi.mocked(prepareForExchange).mockClear();
      vi.mocked(runProtocol).mockClear();
      await expect(handler(argv)).rejects.toThrow("exit:64");
      expect(stdio.stdoutWrites.join("")).toBe("");
      expect(vi.mocked(prepareForExchange)).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
      expect(fs.existsSync(path.join(dir, "alcove.yaml"))).toBe(false);
    } finally {
      stdio.restore();
      exitSpy.mockRestore();
      vi.unstubAllGlobals();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);

test.each(ERROR_CLASS_EXIT_CODES)(
  "handler: a step outside every named refusal exits $code on $planted",
  async ({ plant, code }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-zeroexit-"));
    const exitSpy = captureProcessExit();
    try {
      const input = path.join(dir, "input.csv");
      fs.writeFileSync(
        input,
        "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
      );
      vi.mocked(runProtocol).mockClear();
      vi.mocked(announceRetainMode).mockClear();
      vi.mocked(announceRetainMode).mockImplementationOnce(() => {
        throw plant();
      });
      await expect(
        handler({
          _: ["sftp://userb@localhost:2222/drop", input],
          $0: "alcove",
          "config-file": path.join(dir, "alcove.yaml"),
          "key-file": path.join(dir, ".alcove.key"),
          record: false,
          "log-level": "silent",
        } as unknown as Arguments),
      ).rejects.toThrow(`exit:${code}`);
      expect(exitSpy).toHaveBeenCalledExactlyOnceWith(code);
      expect(vi.mocked(announceRetainMode)).toHaveBeenCalledOnce();
      expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
    } finally {
      exitSpy.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);
