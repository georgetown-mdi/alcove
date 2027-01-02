import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import v8 from "node:v8";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import yargs, { type Arguments } from "yargs";

import { PERSISTENCE_LOSS_EXIT_CODE } from "@alcove/cli-contract";

import type { ProtocolConnectionConfig } from "../../../src/protocol";
import YAML from "yaml";
import { assertSharedSecretReadyForHandshake } from "@alcove/session/auth";
import { PLACEHOLDER_SSH_USERNAME } from "@alcove/exchange-file/endpointProducer";
import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { serializeKeyFile } from "@alcove/session/keyFile";
import { normalizeFiledropPath } from "@alcove/file-sync/fileSyncConnection";
import { csvDelimiterRefusal } from "@alcove/csv/csvDelimiter";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import {
  InternalConsistencyError,
  LinkageTermsUnsatisfiableError,
  OperatorConfigError,
  RoundSetLimitError,
  UsageError,
} from "@alcove/errors/errors";
import { prepareForExchange } from "@alcove/exchange/exchange";
import { assertFirstRoundWithinSetMaximum } from "@alcove/exchange/firstRoundCapacity";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { termsAsTheRunStatedThem } from "@alcove/exchange/payloadExchange";
import { generateSigningIdentity } from "@alcove/signing/signingIdentity";
import { deriveHistoryVerifier } from "@alcove/session/rotationHistory";
import {
  camelizeKeys,
  snakeizeKeys,
} from "@alcove/document-schema/camelizeKeys";
import { getLogger } from "@alcove/untrusted-text/logger";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH } from "@alcove/untrusted-text/sanitizeForDisplay";
import { computeTermsHash } from "@alcove/records/exchangeRecord";
import type { InvitationToken } from "@alcove/exchange-file/invitation";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { PreparedExchange } from "@alcove/exchange/exchange";
import {
  loadSigningIdentity,
  saveSigningIdentity,
} from "@alcove/party-files/signingIdentityFile";
import { localTimeText } from "@alcove/failure-causes/localTime";
import {
  announceRetainMode,
  readConfigLinkageSource,
  applyConnectionOverrides,
} from "../../../src/config";
import {
  keyFileFromInvitation,
  loadKeyFile,
  saveInvitedKeyFile,
  saveKeyFile,
} from "../../../src/keyFile";
import { preflightKeyFilePath } from "../../../src/keyFilePreflight";
import { loadInputRows } from "../../../src/inputRows";
import { observePeerAnswer } from "../../../src/connection/sftpPeerIdentification";
import { runProtocol } from "../../../src/protocol";
import { preflightRun } from "../../../src/run/prepare";
import { captureFd3 } from "../../eventStreamTestSupport";
import { printedCommandWords } from "../../printedCommand";
import {
  expectNoSigningFolder,
  withConfigHome,
} from "../../signingEnvironment";
import { buildCli } from "../../../src/cliParser";
import {
  pathAsDisplayed,
  pathAsShellWord,
  platformAbsolutePath,
} from "../../platformPaths";
import {
  assertHostKeyTrustCanBeEstablished,
  establishHostKeyTrust,
} from "../../../src/hostKeyTrust";
import {
  builder,
  handler,
  parseArgs,
  prepareDataset,
  runExchangeFromConfiguration,
  shouldWarnTokenExpiring,
  tokenExpiringAdvisory,
  warnThresholdDaysForPolicy,
  EXPIRY_WARN_THRESHOLD_DIVISOR,
} from "../../../src/commands/exchange";
import { loadConfig } from "../../../src/config/exchangeConfig";
import { PLACEHOLDER_IDENTITY } from "../../../src/partyIdentity";
import { renderConfigTemplate } from "../../../src/configTemplate";
import { streamOf, ttyStream, withStdin } from "../../stdinStream";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";
import { fakeVault, type FakeVault } from "../../fakeVault";
import {
  exitCodeForError,
  nextStepBeneathFailure,
  withExitCode,
} from "../../../src/util/exit";
import { ERROR_CLASS_EXIT_CODES } from "../../exitCodeCases";

const TEST_CONNECTION: ProtocolConnectionConfig = {
  channel: "filedrop",
  path: "/tmp/alcove-test-exchange",
};

const mockState = vi.hoisted(() => ({
  warnings: [] as string[],
  infos: [] as string[],
  errors: [] as string[],
}));

// These tests write configurations and URLs naming folders this machine does
// not have; missingFolders.test.ts drives the check itself.
vi.mock("../../../src/connection/missingFolders", () => ({
  refuseMissingFolders: vi.fn(),
  refuseMissingUrlFolders: vi.fn(),
}));

vi.mock("@alcove/untrusted-text/logger", async (importActual) => {
  const actual =
    await importActual<typeof import("@alcove/untrusted-text/logger")>();
  return {
    ...actual,
    getLogger: (_name: string) => ({
      getLevel: () => actual.getLogger("exchange-test").getLevel(),
      info: (msg: string, ...args: unknown[]) =>
        mockState.infos.push([msg, ...args.map(String)].join(" ")),
      debug: () => {},
      trace: () => {},
      error: (msg: string, ...args: unknown[]) =>
        mockState.errors.push([msg, ...args.map(String)].join(" ")),
      warn: (msg: string, ...args: unknown[]) =>
        mockState.warnings.push([msg, ...args.map(String)].join(" ")),
    }),
  };
});

vi.mock("@alcove/exchange/firstRoundCapacity", async (importActual) => {
  const actual =
    await importActual<typeof import("@alcove/exchange/firstRoundCapacity")>();
  return {
    ...actual,
    // Stub prepareForExchange so the handler tests below reach the post-exchange
    // advisory without the PSI stack or data-shape fragility. loadCSVFile stays
    // real so it consumes the input stream (a mock would leave a dangling
    // createReadStream whose async open races the afterEach cleanup). The shape
    // has the empty linkageFields and linkageKeys the value-constraint sweep
    // (warnOnValueConstraints) reads, so the sweep is a no-op here.
    // A FRESH object per call (not a shared mockReturnValue ref), matching the real
    // prepareForExchange: prepareDataset mutates the returned object (it sets
    // expectedPartnerDeduplicate from the configuration), so a shared ref would
    // leak that field between tests.
    // Spy-wrapped so a test can plant the refusal the check raises on an input
    // whose first round is too large, which the stubbed preparation cannot hold.
    assertFirstRoundWithinSetMaximum: vi.fn(
      actual.assertFirstRoundWithinSetMaximum,
    ),
  };
});

vi.mock("@alcove/session/auth", async (importActual) => {
  const actual = await importActual<typeof import("@alcove/session/auth")>();
  return {
    ...actual,
    assertSharedSecretReadyForHandshake: vi.fn(
      actual.assertSharedSecretReadyForHandshake,
    ),
  };
});

vi.mock("@alcove/exchange/exchange", async (importActual) => {
  const actual =
    await importActual<typeof import("@alcove/exchange/exchange")>();
  const { StandardizedDataset } =
    await import("@alcove/standardization/standardization");
  return {
    ...actual,
    prepareForExchange: vi.fn(
      () =>
        ({
          metadata: [],
          linkageTerms: {
            version: "1.0.0",
            date: "2025-01-01",
            algorithm: "psi",
            linkageStrategy: "cascade",
            output: { expectsOutput: true, shareWithPartner: false },
            deduplicate: false,
            linkageFields: [],
            linkageKeys: [],
          },
          dataset: new StandardizedDataset([], []),
          rawRows: [],
          rowCount: 0,
        }) satisfies PreparedExchange,
    ),
  };
});

// Mock runProtocol so the handler tests drive the exchange outcome (resolve =
// success, reject = failed exchange) deterministically, without opening a real
// connection. protocol.test.ts covers the real runProtocol. The local checks
// the handler runs ahead of it (preflightRun) stay real, spy-wrapped.
vi.mock("../../../src/protocol", async (importActual) => ({
  ...(await importActual<typeof import("../../../src/protocol")>()),
  runProtocol: vi.fn(),
}));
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
vi.mock("../../../src/run/prepare", async (importActual) => {
  const actual =
    await importActual<typeof import("../../../src/run/prepare")>();
  return { ...actual, preflightRun: vi.fn(actual.preflightRun) };
});

// First-use host-key trust is a no-op for the filedrop configs the other handler
// tests use, but live for the sftp one the prepare-before-connect ordering test
// drives; stub it so that test reaches the runProtocol hand-off without probing
// sftp.example.org (hostKeyTrust.test.ts covers the real flow).
// Its non-interactive refusal is stubbed too, since a test run's stdin is not a
// terminal; a test plants the real one where it drives that refusal.
vi.mock("../../../src/hostKeyTrust", () => ({
  establishHostKeyTrust: vi.fn(),
  assertHostKeyTrustCanBeEstablished: vi.fn(),
}));

// The key-file path preflight is spy-WRAPPED so a test can plant its refusal,
// which a key file the config load has already read cannot otherwise reach.
vi.mock("../../../src/keyFilePreflight", async (importActual) => {
  const actual =
    await importActual<typeof import("../../../src/keyFilePreflight")>();
  return {
    ...actual,
    preflightKeyFilePath: vi.fn(actual.preflightKeyFilePath),
  };
});

// The invitation decode and the invited key file's write are spy-WRAPPED so the
// exit-boundary tests can plant an error at each and the ordering tests can see
// when the write happens; every other key-file export, and both steps wherever
// nothing is planted, stays real.
vi.mock("../../../src/keyFile", async (importActual) => {
  const actual = await importActual<typeof import("../../../src/keyFile")>();
  return {
    ...actual,
    keyFileFromInvitation: vi.fn(actual.keyFileFromInvitation),
    saveInvitedKeyFile: vi.fn(actual.saveInvitedKeyFile),
  };
});

// The signing-identity load is spy-WRAPPED for the same reason: the ordering
// test below needs to observe when the handler reaches it, while every test that
// seeds an identity file keeps loading the real one.
vi.mock("@alcove/party-files/signingIdentityFile", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@alcove/party-files/signingIdentityFile")
    >();
  return { ...actual, loadSigningIdentity: vi.fn(actual.loadSigningIdentity) };
});

// The connection overrides run in readExchangeConfig outside any inner catch,
// so they are spy-WRAPPED to plant an error the configuration boundary has to
// classify on its own. The retain-mode notice is spy-WRAPPED to plant an error
// at a step no catch of its own surrounds.
vi.mock("../../../src/config", async (importActual) => {
  const actual = await importActual<typeof import("../../../src/config")>();
  return {
    ...actual,
    announceRetainMode: vi.fn(actual.announceRetainMode),
    applyConnectionOverrides: vi.fn(actual.applyConnectionOverrides),
  };
});

// 43-char base64url tokens satisfying the sharedSecret format constraint.
const TOKEN_A = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const TOKEN_B = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM";

let dir: string;
let configFile: string;
let keyFile: string;

const minimalLinkageTerms = {
  version: "1.0.0",
  identity: "Test Party",
  date: "2025-01-01",
  algorithm: "psi",
  output: { expectsOutput: true, shareWithPartner: false },
  deduplicate: false,
  linkageFields: [{ name: "ssn", type: "ssn" }],
  linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};

// A canonical partner pin: 43 unpadded base64url characters, the shape
// SigningConfigSchema admits, so a certificate-mode config containing it is
// held up by whatever else the run refuses rather than by the pin gate.
const PARTNER_FINGERPRINT = "iWD-ZB69Oz6gOpaX_OoC7sD8ohIZj2lETC9qbl-IbPg";

const minimalSFTPConfig = {
  connection: {
    channel: "sftp",
    server: { host: "sftp.example.org", username: "alice" },
  },
  linkageTerms: minimalLinkageTerms,
};

const minimalFiledropConfig = {
  connection: { channel: "filedrop", path: "/mnt/share/drop" },
  linkageTerms: minimalLinkageTerms,
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-exchange-test-"));
  configFile = path.join(dir, "alcove.yaml");
  keyFile = path.join(dir, ".alcove.key");
  mockState.warnings.length = 0;
  mockState.errors.length = 0;
  mockState.infos.length = 0;
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function baseOptions() {
  return { configFile, keyFile };
}

// --- builder help overrides --------------------------------------------------

test("builder: exchange's command-specific option help reaches the rendered help", async () => {
  // The describe-override map exchange passes to addCommonBootstrapOptions must
  // actually reach the rendered help. A stale/typo'd key -- or a shared option
  // that stops reading its override -- would silently fall back to the
  // invite/accept URL/write-oriented default, with no other test catching it.
  // Whitespace is normalized so a help line wrapped by yargs still matches.
  const help = (await builder(yargs([])).getHelp()).replace(/\s+/g, " ");
  expect(help).toContain("exchange configuration file");
  expect(help).toContain("overrides connection.server.port in config");
  // The URL/write-oriented defaults must NOT appear: exchange reads a config and
  // has no URL, so their presence would mean an override was dropped.
  expect(help).not.toContain("overrides the port in URL");
  expect(help).not.toContain("where to write alcove.yaml");
});

// --- parseArgs: CLI credential overrides resolved at parse time --------------
// exchange resolves an @path credential flag eagerly in parseArgs, layered on
// AFTER the config-load resolution (resolveExchangeSpecRefs), so an unresolved
// @path credential from the flag never reaches the live SFTP connection. This
// pins that boundary for the three credential siblings the eager resolution
// covers: the server password, the SSH private key, and its passphrase.

test("parseArgs resolves an @path server-password to the file contents", () => {
  const passwordRef = path.join(dir, "sftp-password");
  fs.writeFileSync(passwordRef, "S3cr3tSFTPPassw0rd\n");
  const argv = {
    _: [],
    $0: "alcove",
    input: "data.csv",
    "server-password": `@${passwordRef}`,
  } as unknown as Arguments;
  const args = parseArgs(argv);
  expect(args.serverPassword).toBe("S3cr3tSFTPPassw0rd");
});

test("parseArgs passes a literal server-password through unchanged", () => {
  const argv = {
    _: [],
    $0: "alcove",
    input: "data.csv",
    "server-password": "inline-password",
  } as unknown as Arguments;
  const args = parseArgs(argv);
  expect(args.serverPassword).toBe("inline-password");
});

test.each([
  "server-password",
  "server-private-key",
  "server-private-key-passphrase",
  "server-host-key-fingerprint",
])(
  "parseArgs names --%s and the absolute path of an @path it cannot read",
  (flag) => {
    const argv = {
      _: [],
      $0: "alcove",
      input: "data.csv",
      [flag]: "@no-such-credential-file",
    } as unknown as Arguments;
    expect(() => parseArgs(argv)).toThrow(
      `@no-such-credential-file (${path.resolve("no-such-credential-file")}) in --${flag}`,
    );
  },
);

test("parseArgs resolves an @path server-private-key-passphrase and private key to the file contents", () => {
  const keyRef = path.join(dir, "id_ed25519");
  const passRef = path.join(dir, "passphrase");
  fs.writeFileSync(keyRef, "KEYDATA\n");
  fs.writeFileSync(passRef, "unlock-me\n");
  const argv = {
    _: [],
    $0: "alcove",
    input: "data.csv",
    "server-private-key": `@${keyRef}`,
    "server-private-key-passphrase": `@${passRef}`,
  } as unknown as Arguments;
  const args = parseArgs(argv);
  expect(args.serverPrivateKey).toBe("KEYDATA");
  expect(args.serverPrivateKeyPassphrase).toBe("unlock-me");
});

test("parseArgs passes a literal passphrase through unchanged", () => {
  const argv = {
    _: [],
    $0: "alcove",
    input: "data.csv",
    "server-private-key": "inline-key",
    "server-private-key-passphrase": "inline-pass",
  } as unknown as Arguments;
  const args = parseArgs(argv);
  expect(args.serverPrivateKeyPassphrase).toBe("inline-pass");
});

test.each([
  ["a trailing space", " "],
  ["a trailing CR", "\r"],
])(
  "a --key-file with %s reads and writes the rotated key at one path",
  (_label, padding) => {
    fs.writeFileSync(configFile, YAML.stringify(minimalSFTPConfig));
    saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
    const args = parseArgs({
      _: [],
      $0: "alcove",
      input: "data.csv",
      "key-file": `${keyFile}${padding}`,
    } as unknown as Arguments);
    expect(args.keyFile).toBe(keyFile);
    const result = loadConfig({ configFile, keyFile: args.keyFile });
    expect(result.authentication.sharedSecret).toBe(TOKEN_A);
    expect(
      preflightKeyFilePath(
        result.authentication.keyStore.location,
        getLogger("test"),
      ),
    ).toBe(keyFile);
  },
);

test("parseArgs refuses a --key-file that is only whitespace", () => {
  expect(() =>
    parseArgs({
      _: [],
      $0: "alcove",
      input: "data.csv",
      "key-file": " \r",
    } as unknown as Arguments),
  ).toThrow(UsageError);
});

const placeholderUsernameConfig = {
  ...minimalSFTPConfig,
  connection: {
    channel: "sftp",
    server: { host: "sftp.example.org", username: "REPLACE_WITH_SSH_USERNAME" },
  },
};

const PLACEHOLDER_USERNAME_REFUSAL =
  "The SFTP username is still REPLACE_WITH_SSH_USERNAME. " +
  "Replace it with your account on the SFTP server.";

test("loadConfig refuses the placeholder SSH username in the file before reading the key", () => {
  fs.writeFileSync(configFile, YAML.stringify(placeholderUsernameConfig));
  expect(() => loadConfig(baseOptions())).toThrow(UsageError);
  expect(() => loadConfig(baseOptions())).toThrow(
    new UsageError(PLACEHOLDER_USERNAME_REFUSAL),
  );
});

test("loadConfig refuses the placeholder SSH username passed as --server-username with the same sentence", () => {
  fs.writeFileSync(configFile, YAML.stringify(minimalSFTPConfig));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const options = {
    ...baseOptions(),
    serverUsername: PLACEHOLDER_SSH_USERNAME,
  };
  expect(() => loadConfig(options)).toThrow(UsageError);
  expect(() => loadConfig(options)).toThrow(
    new UsageError(PLACEHOLDER_USERNAME_REFUSAL),
  );
});

test("loadConfig refuses a placeholder in any connection field, naming it", () => {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...minimalSFTPConfig,
      connection: {
        channel: "sftp",
        server: {
          host: "sftp.example.org",
          username: "alice",
          path: "REPLACE_WITH_SHARED_DIRECTORY",
        },
      },
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  expect(() => loadConfig(baseOptions())).toThrow(UsageError);
  expect(() => loadConfig(baseOptions())).toThrow(
    "still has a REPLACE_WITH_... placeholder as connection.server.path. " +
      "Replace it with this exchange's value",
  );
});

test("loadConfig names a shared folder by connection.path", () => {
  fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  expect([...loadConfig(baseOptions()).folderSources]).toEqual([
    [normalizeFiledropPath("/mnt/share/drop"), "connection.path"],
  ]);
});

// The options a split folder pair requires.
const RETAIN_OPTIONS = {
  retain_files: true,
  timestamp_in_filename: true,
  lockless_rendezvous: true,
};

test("loadConfig names each folder of a split pair by its own setting", () => {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...minimalFiledropConfig,
      connection: {
        channel: "filedrop",
        inbound_path: "/mnt/share/in",
        outbound_path: "/mnt/share/out",
        options: RETAIN_OPTIONS,
      },
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const { connection, folderSources } = loadConfig(baseOptions());
  if (connection.channel !== "filedrop") throw new Error("not filedrop");
  expect(
    folderSources.get(normalizeFiledropPath(connection.inboundPath!)),
  ).toBe("connection.inbound_path");
  expect(
    folderSources.get(normalizeFiledropPath(connection.outboundPath!)),
  ).toBe("connection.outbound_path");
});

test("loadConfig names the folder --outbound-path sets by the flag, and the folder read from by connection.path", () => {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...minimalFiledropConfig,
      connection: {
        ...minimalFiledropConfig.connection,
        options: RETAIN_OPTIONS,
      },
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const { connection, folderSources } = loadConfig({
    ...baseOptions(),
    outboundPath: "/mnt/share/out",
  });
  if (connection.channel !== "filedrop") throw new Error("not filedrop");
  expect(
    folderSources.get(normalizeFiledropPath(connection.inboundPath!)),
  ).toBe("connection.path");
  expect(
    folderSources.get(normalizeFiledropPath(connection.outboundPath!)),
  ).toBe("--outbound-path");
});

test("loadConfig refuses sftp_relay on a filedrop connection, naming it once", () => {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...minimalFiledropConfig,
      connection: {
        ...minimalFiledropConfig.connection,
        sftp_relay: "wss://sftp-relay.example.org/sftp",
      },
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  expect(() => loadConfig(baseOptions())).toThrow(UsageError);
  expect(() => loadConfig(baseOptions())).toThrow(
    "is not a valid exchange spec: connection: sftp_relay applies to an " +
      "sftp connection only; remove it",
  );
});

test("loadConfig refuses sftp_relay on a webrtc connection as an sftp-only setting", () => {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection: {
        channel: "webrtc",
        role: "acceptor",
        server: { host: "peers.example.org" },
        sftp_relay: "wss://sftp-relay.example.org/sftp",
      },
      linkage_terms: minimalLinkageTerms,
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  expect(() => loadConfig(baseOptions())).toThrow(UsageError);
  expect(() => loadConfig(baseOptions())).toThrow(
    "is not a valid exchange spec: connection: sftp_relay applies to an " +
      "sftp connection only; remove it",
  );
  expect(() => loadConfig(baseOptions())).not.toThrow(/correct the spelling/);
});

test("loadConfig names a refused connection field once", () => {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...minimalFiledropConfig,
      connection: { channel: "filedrop", path: "relative/drop" },
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  expect(() => loadConfig(baseOptions())).toThrow(
    "does not say where your shared folder is: " +
      'connection.path is "relative/drop", not a full path.',
  );
});

test.each([
  "outbound_payload_consent",
  "disclosed_payload_columns",
  "expected_payload_columns",
  "expectedPayloadColumns",
])(
  "loadConfig refuses a configuration holding %s as an unrecognized key",
  (key) => {
    fs.writeFileSync(
      configFile,
      YAML.stringify({ ...minimalSFTPConfig, [key]: ["notes"] }),
    );
    saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
    expect(() => loadConfig(baseOptions())).toThrow(UsageError);
    expect(() => loadConfig(baseOptions())).toThrow(
      `is not a valid exchange spec: Unrecognized key: "${key}"`,
    );
  },
);

test("loadConfig runs a placeholder username that --server-username replaces", () => {
  fs.writeFileSync(configFile, YAML.stringify(placeholderUsernameConfig));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const result = loadConfig({ ...baseOptions(), serverUsername: "alice" });
  expect(result.connection.channel).toBe("sftp");
});

const MISSING_KEY = `@${platformAbsolutePath("/no/such/id_ed25519")}`;
const MISSING_PASSPHRASE = `@${platformAbsolutePath("/no/such/passphrase")}`;

test.each([
  ["password", "serverPassword", "@missing-password.txt"],
  ["private_key", "serverPrivateKey", MISSING_KEY],
] as const)(
  "loadConfig runs a %s reference it cannot read when a flag replaces it",
  (key, option, reference) => {
    fs.writeFileSync(
      configFile,
      YAML.stringify({
        ...minimalSFTPConfig,
        connection: {
          channel: "sftp",
          server: {
            host: "sftp.example.org",
            username: "alice",
            [key]: reference,
          },
        },
      }),
    );
    saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
    const written = reference.slice(1);
    const absolute = path.isAbsolute(written)
      ? path.resolve(written)
      : path.resolve(dir, written);
    expect(() => loadConfig(baseOptions())).toThrow(
      absolute === written
        ? `cannot read the @-file reference ${reference} in`
        : `cannot read the @-file reference ${reference} (${absolute}) in`,
    );
    const result = loadConfig({ ...baseOptions(), [option]: "replaced" });
    if (result.connection.channel !== "sftp") throw new Error("not sftp");
    expect(
      option === "serverPassword"
        ? result.connection.server.password
        : result.connection.server.privateKey,
    ).toBe("replaced");
  },
);

test("loadConfig still reads the passphrase reference a private-key flag leaves in place", () => {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...minimalSFTPConfig,
      connection: {
        channel: "sftp",
        server: {
          host: "sftp.example.org",
          username: "alice",
          private_key: MISSING_KEY,
          private_key_passphrase: MISSING_PASSPHRASE,
        },
      },
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  expect(() =>
    loadConfig({ ...baseOptions(), serverPrivateKey: "replaced" }),
  ).toThrow(`cannot read the @-file reference ${MISSING_PASSPHRASE}`);
  const result = loadConfig({
    ...baseOptions(),
    serverPrivateKey: "replaced",
    serverPrivateKeyPassphrase: "unlock",
  });
  if (result.connection.channel !== "sftp") throw new Error("not sftp");
  expect(result.connection.server.privateKeyPassphrase).toBe("unlock");
});

test("loadConfig refuses the placeholders an init template holds", () => {
  fs.writeFileSync(
    configFile,
    renderConfigTemplate({ linkageTerms: getDefaultLinkageTerms("Org") }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  expect(() => loadConfig(baseOptions())).toThrow(
    "still has a REPLACE_WITH_... placeholder as connection.server.host",
  );
});

// --- happy path --------------------------------------------------------------

test("returns connection and injects sharedSecret from key file", () => {
  fs.writeFileSync(configFile, YAML.stringify(minimalSFTPConfig));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const result = loadConfig(baseOptions());
  expect(result.connection.channel).toBe("sftp");
  expect(result.authentication.sharedSecret).toBe(TOKEN_A);
  expect(result.authentication.keyStore.location).toBe(keyFile);
});

test("injects expires from key file when present", () => {
  fs.writeFileSync(configFile, YAML.stringify(minimalSFTPConfig));
  saveKeyFile(keyFile, {
    sharedSecret: TOKEN_A,
    expires: "2030-01-01T00:00:00.000Z",
  });
  const result = loadConfig(baseOptions());
  expect(result.authentication.expires).toBe("2030-01-01T00:00:00.000Z");
});

test("a key file still marked from an interrupted key exchange is reported at the next run's start", () => {
  fs.writeFileSync(configFile, YAML.stringify(minimalSFTPConfig));
  saveKeyFile(keyFile, {
    sharedSecret: TOKEN_A,
    rotationInFlightSince: "2026-03-01T12:00:00.000Z",
  });
  const result = loadConfig(baseOptions());
  expect(result.authentication.sharedSecret).toBe(TOKEN_A);
  const isNotice = (line: string): boolean =>
    line.includes("records a key exchange that began at");
  expect(mockState.warnings.filter(isNotice)).toEqual([]);
  const notices = mockState.infos.filter(isNotice);
  expect(notices).toHaveLength(1);
  expect(notices[0]).toContain("2026-03-01T12:00:00.000Z");
  expect(notices[0]).toContain("new invitation");
});

test("a key file with no marker loads without the interrupted-rotation notice", () => {
  fs.writeFileSync(configFile, YAML.stringify(minimalSFTPConfig));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  loadConfig(baseOptions());
  expect(
    [...mockState.warnings, ...mockState.infos].some((line) =>
      line.includes("records a key exchange that began at"),
    ),
  ).toBe(false);
});

test("injects sharedSecret from key file even when a top-level authentication block is present in config", () => {
  // A top-level authentication block in alcove.yaml has no injected fields
  // (those come from the key file); an empty one must not break loading.
  const configWithAuth = {
    ...minimalSFTPConfig,
    authentication: {},
  };
  fs.writeFileSync(configFile, YAML.stringify(configWithAuth));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const result = loadConfig(baseOptions());
  expect(result.authentication.sharedSecret).toBe(TOKEN_A);
});

test("loadConfig refuses a config whose terms hold a rule-set citation as an unrecognized key", () => {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection: { channel: "filedrop", path: "/mnt/share/drop" },
      linkage_terms: {
        ...(snakeizeKeys(getDefaultLinkageTerms("Test Party")) as object),
        linkage_rule_set: {
          field_set: { name: "baseline-pii", version: "1.3.0" },
          key_set: { name: "precision-ranked-rules", version: "2.5.0" },
        },
      },
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  expect(() => loadConfig(baseOptions())).toThrow(UsageError);
  expect(() => loadConfig(baseOptions())).toThrow(
    'Unrecognized key: "linkage_rule_set"',
  );
});

// --- config file errors ------------------------------------------------------

test("throws with ENOENT code when config file is absent", () => {
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  let caught: unknown;
  try {
    loadConfig(baseOptions());
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as Error).message).toMatch("does not exist");
  expect((caught as NodeJS.ErrnoException).code).toBe("ENOENT");
});

test("throws a UsageError on malformed YAML in config file", () => {
  fs.writeFileSync(configFile, ": {invalid yaml{{");
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  // Malformed local config is a usage error (CLI exit 64), not exit 69.
  expect(() => loadConfig(baseOptions())).toThrow(UsageError);
});

// A YAML parse failure embeds a snippet of the offending source in its message,
// which can hold an inline credential; loadConfig must report only the path.
// Mirrors the accept-side guard in accept.test.ts. A syntax error throws a
// YAMLParseError that reproduces the malformed line; an unresolved alias throws
// a plain ReferenceError that echoes the alias name instead -- the path-only
// guard must close both.
test.each([
  [
    "syntax error (tab indentation on a password line)",
    (secret: string) =>
      `connection:\n  channel: sftp\n  server:\n\t  password: ${secret}\n`,
  ],
  [
    "unresolved alias naming the credential",
    (secret: string) =>
      `connection:\n  channel: sftp\n  server:\n    password: *${secret}\n`,
  ],
])(
  "a malformed-YAML config does not echo an inline credential: %s",
  (_, mk) => {
    const SECRET = "S3cr3tSFTPPassw0rd";
    fs.writeFileSync(configFile, mk(SECRET));
    saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
    let caught: unknown;
    try {
      loadConfig(baseOptions());
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(UsageError);
    // Still a usage error pointing the operator at the config path to fix.
    expect((caught as Error).message).toContain(configFile);
    expect((caught as Error).message).toContain("could not be parsed as YAML");
    // The credential must not appear anywhere in the reported message.
    expect((caught as Error).message).not.toContain(SECRET);
  },
);

// divergesFromAgreedTerms (signingIdentityDivergence.ts) reports no divergence
// when termsIdentity is absent or empty, so assertIdentityMatchesAgreedTerms
// lets such a run through. Absent is reachable (terms may omit identity; a run
// that would sign under one is refused earlier by the certificate-mode gate).
// Empty and missing terms are both schema-refused. Pin all three directly, so a
// schema change admitting a blank label -- treated as absence -- fails here.

test("a config with no linkage_terms is refused, not silently accepted", () => {
  fs.writeFileSync(
    configFile,
    YAML.stringify({ connection: minimalFiledropConfig.connection }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  expect(() => loadConfig(baseOptions())).toThrow(UsageError);
  expect(() => loadConfig(baseOptions())).toThrow(
    "is not a valid exchange spec",
  );
});

test("a config with an empty linkage_terms.identity is refused, not silently accepted", () => {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...minimalFiledropConfig,
      linkageTerms: { ...minimalLinkageTerms, identity: "" },
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  expect(() => loadConfig(baseOptions())).toThrow(UsageError);
  expect(() => loadConfig(baseOptions())).toThrow(
    "is not a valid exchange spec",
  );
});

test("a config whose linkage_terms omit the identity loads, holding none", () => {
  // The third shape, and the admissible one: the field is optional, so this
  // config is accepted and its terms have no identity at all -- which is what
  // makes divergesFromAgreedTerms's absent branch reachable rather than dead.
  // Nothing stands a label in it.
  const { identity: _named, ...unnamedTerms } = minimalLinkageTerms;
  fs.writeFileSync(
    configFile,
    YAML.stringify({ ...minimalFiledropConfig, linkageTerms: unnamedTerms }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const loaded = loadConfig(baseOptions());
  expect(loaded.linkageTerms?.identity).toBeUndefined();
});

test("a schema-invalid config renders readably, not as a raw ZodError blob", () => {
  // Well-formed YAML that fails schema validation (bad channel, missing
  // linkageTerms): the embedded detail must be the describeDecodeError one-liner
  // (`<path>: <message>` with an `(and N more)` suffix), not Zod's multi-line
  // JSON dump of every issue.
  fs.writeFileSync(
    configFile,
    YAML.stringify({ connection: { channel: "ftp", server: {} } }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  let message = "";
  try {
    loadConfig(baseOptions());
  } catch (err) {
    message = (err as Error).message;
  }
  // The surrounding UsageError wrapper text is preserved.
  expect(message).toContain("is not a valid exchange spec");
  // The readable `<path>: <message>` form appears, with the multi-issue suffix.
  expect(message).toMatch(/connection\.channel: /);
  expect(message).toContain("(and 1 more)");
  // The raw multi-line ZodError JSON blob does not: no newlines, no JSON keys.
  expect(message).not.toContain("\n");
  expect(message).not.toContain('"code"');
});

test("throws a UsageError at config load when a preserved @path credential file is missing", () => {
  // A saved config keeps the @path reference, not the secret; the reference is
  // resolved when the config loads, before any network activity. A moved or
  // deleted file therefore fails the next exchange here, with a usage error
  // (exit 64) naming the reference -- the documented failure for a stale @path.
  const missing = path.join(dir, "no-such-secret");
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection: {
        channel: "sftp",
        server: {
          host: "sftp.example.org",
          username: "alice",
          password: `@${missing}`,
        },
      },
      linkage_terms: minimalLinkageTerms,
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  expect(() => loadConfig(baseOptions())).toThrow(UsageError);
  expect(() => loadConfig(baseOptions())).toThrow("@-file reference");
  // The missing credential file is reported as a credential-access failure, not
  // re-wrapped as an "invalid exchange spec" (a schema error it is not).
  let message = "";
  try {
    loadConfig(baseOptions());
  } catch (err) {
    message = (err as Error).message;
  }
  expect(message).not.toContain("is not a valid exchange spec");
});

// --- relative paths in the configuration file ---------------------------------

function writeSftpServerConfig(server: Record<string, unknown>): void {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection: {
        channel: "sftp",
        server: { host: "sftp.example.org", username: "alice", ...server },
      },
      linkage_terms: minimalLinkageTerms,
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
}

/** Run `body` with the working directory set to a new empty folder. */
function inOtherWorkingDirectory<T>(body: (cwd: string) => T): T {
  const other = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-exchange-cwd-"));
  const previous = process.cwd();
  process.chdir(other);
  try {
    return body(other);
  } finally {
    process.chdir(previous);
    fs.rmSync(other, { recursive: true, force: true });
  }
}

test("loadConfig reads a relative @path credential from the configuration's folder", () => {
  fs.mkdirSync(path.join(dir, "secrets"));
  fs.writeFileSync(path.join(dir, "secrets", "pw"), "folder-password\n");
  fs.writeFileSync(path.join(dir, "id_ed25519"), "folder-private-key\n");
  writeSftpServerConfig({ password: "@secrets/pw" });
  const result = inOtherWorkingDirectory(() => loadConfig(baseOptions()));
  if (result.connection.channel !== "sftp") throw new Error("not sftp");
  expect(result.connection.server.password).toBe("folder-password");
  writeSftpServerConfig({ private_key: "@id_ed25519" });
  const keyed = inOtherWorkingDirectory(() => loadConfig(baseOptions()));
  if (keyed.connection.channel !== "sftp") throw new Error("not sftp");
  expect(keyed.connection.server.privateKey).toBe("folder-private-key");
});

test("loadConfig names the setting, the path as written, and the absolute path of a missing relative credential file", () => {
  writeSftpServerConfig({ password: "@secrets/pw" });
  const run = () => inOtherWorkingDirectory(() => loadConfig(baseOptions()));
  expect(run).toThrow(UsageError);
  expect(run).toThrow(
    `cannot read the @-file reference @secrets/pw (${path.join(dir, "secrets", "pw")}) in connection.server.password`,
  );
});

test("loadConfig names a relative reference with .. as written and as joined, uncollapsed", () => {
  writeSftpServerConfig({ password: "@gone/../pw" });
  const run = () => inOtherWorkingDirectory(() => loadConfig(baseOptions()));
  expect(run).toThrow(
    `cannot read the @-file reference @gone/../pw (${dir}${path.sep}gone/../pw) in connection.server.password`,
  );
});

test("loadConfig names an empty relative credential file as written and as read", () => {
  fs.writeFileSync(path.join(dir, "pw"), "\n");
  writeSftpServerConfig({ password: "@pw" });
  const run = () => inOtherWorkingDirectory(() => loadConfig(baseOptions()));
  expect(run).toThrow(
    `the @-file reference @pw (${path.join(dir, "pw")}) in connection.server.password resolved to an empty file`,
  );
});

/**
 * Run `body` from the folder `a` beside the folder `b` holding a configuration
 * that writes `password: "@pw"`, with `b/pw` holding the folder's password.
 */
function fromSiblingFolder<T>(body: (a: string, b: string) => T): T {
  const a = path.join(dir, "a");
  const b = path.join(dir, "b");
  fs.mkdirSync(a);
  fs.mkdirSync(b);
  fs.writeFileSync(path.join(b, "pw"), "folder-password\n");
  fs.writeFileSync(
    path.join(b, "alcove.yaml"),
    YAML.stringify({
      connection: {
        channel: "sftp",
        server: {
          host: "sftp.example.org",
          username: "alice",
          password: "@pw",
        },
      },
      linkage_terms: minimalLinkageTerms,
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const previous = process.cwd();
  process.chdir(a);
  try {
    return body(a, b);
  } finally {
    process.chdir(previous);
  }
}

test("loadConfig reads the configuration folder's file and warns once where the working directory holds a different file at a relative path", () => {
  const result = fromSiblingFolder((a) => {
    fs.writeFileSync(path.join(a, "pw"), "cwd-password\n");
    const options = { configFile: "../b/alcove.yaml", keyFile };
    loadConfig(options);
    return loadConfig(options);
  });
  if (result.connection.channel !== "sftp") throw new Error("not sftp");
  expect(result.connection.server.password).toBe("folder-password");
  expect(mockState.errors).toEqual([]);
  const conflicts = mockState.warnings.filter((line) =>
    line.startsWith("connection.server.password in ../b/alcove.yaml"),
  );
  expect(conflicts).toHaveLength(1);
  expect(conflicts[0]).toContain("is written @pw, so this run reads ");
  expect(conflicts[0]).toContain(`b${path.sep}pw, beside the configuration.`);
  expect(conflicts[0]).toContain(
    `Earlier releases read ${path.join(fs.realpathSync(dir), "a", "pw")}, from the working directory.`,
  );
  expect(conflicts[0]).toContain(
    "If you meant that file, write its path in connection.server.password.",
  );
  expect(conflicts[0]).not.toContain("absolute");
});

test("loadConfig does not warn where both readings of a relative path name one file", () => {
  const result = fromSiblingFolder((a, b) => {
    fs.symlinkSync(path.join(b, "pw"), path.join(a, "pw"));
    return loadConfig({ configFile: "../b/alcove.yaml", keyFile });
  });
  if (result.connection.channel !== "sftp") throw new Error("not sftp");
  expect(result.connection.server.password).toBe("folder-password");
  expect(mockState.warnings).toEqual([]);
});

test("loadConfig resolves a relative signing identity against the configuration's folder", () => {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...minimalFiledropConfig,
      signing: { mode: "certificate", identity_file: "identity.json" },
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const result = inOtherWorkingDirectory(() => loadConfig(baseOptions()));
  expect(result.signing?.identityFile).toBe(path.join(dir, "identity.json"));
});

test("loadConfig refuses a relative shared-folder path", () => {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...minimalFiledropConfig,
      connection: { channel: "filedrop", path: "drop" },
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  expect(() => loadConfig(baseOptions())).toThrow(
    'connection.path is "drop", not a full path',
  );
});

// --- key file errors ---------------------------------------------------------

test("throws a UsageError naming the path when key file is absent", () => {
  fs.writeFileSync(configFile, YAML.stringify(minimalSFTPConfig));
  // A missing key file is a usage error (exit 64), like a missing config.
  expect(() => loadConfig(baseOptions())).toThrow(UsageError);
  expect(() => loadConfig(baseOptions())).toThrow(
    `There is no file at ${keyFile}.`,
  );
});

test("throws a UsageError when key file contains invalid JSON", () => {
  fs.writeFileSync(configFile, YAML.stringify(minimalSFTPConfig));
  fs.writeFileSync(keyFile, "not-json");
  expect(() => loadConfig(baseOptions())).toThrow(UsageError);
  expect(() => loadConfig(baseOptions())).toThrow("is not a key file");
});

test("throws a UsageError saying it is no key file when key file fails schema validation", () => {
  fs.writeFileSync(configFile, YAML.stringify(minimalSFTPConfig));
  fs.writeFileSync(keyFile, JSON.stringify({ sharedSecret: "" }));
  expect(() => loadConfig(baseOptions())).toThrow(UsageError);
  expect(() => loadConfig(baseOptions())).toThrow("is not a key file");
});

test("throws a UsageError saying it is no key file when key file token is wrong length", () => {
  fs.writeFileSync(configFile, YAML.stringify(minimalSFTPConfig));
  fs.writeFileSync(keyFile, JSON.stringify({ sharedSecret: "tooshort" }));
  expect(() => loadConfig(baseOptions())).toThrow(UsageError);
  expect(() => loadConfig(baseOptions())).toThrow("is not a key file");
});

// --- CLI overrides -----------------------------------------------------------

test("applies serverPort override to the connection", () => {
  fs.writeFileSync(configFile, YAML.stringify(minimalSFTPConfig));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const result = loadConfig({ ...baseOptions(), serverPort: 2222 });
  if (result.connection.channel !== "sftp") return;
  expect(result.connection.server.port).toBe(2222);
});

test("applies peerTimeout override and converts to milliseconds", () => {
  fs.writeFileSync(configFile, YAML.stringify(minimalSFTPConfig));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const result = loadConfig({ ...baseOptions(), peerTimeout: 60 });
  expect(result.connection.options?.peerTimeoutMs).toBe(60_000);
});

test("an inactivityTimeout override takes precedence over the configured inactivity_timeout_ms", () => {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...minimalSFTPConfig,
      connection: {
        ...minimalSFTPConfig.connection,
        options: { inactivity_timeout_ms: 60_000 },
      },
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  expect(
    loadConfig(baseOptions()).connection.options?.inactivityTimeoutMs,
  ).toBe(60_000);
  const result = loadConfig({ ...baseOptions(), inactivityTimeout: 7200 });
  expect(result.connection.options?.inactivityTimeoutMs).toBe(7_200_000);
});

// --- filedrop channel --------------------------------------------------------

test("filedrop config injects sharedSecret from key file", () => {
  fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const result = loadConfig(baseOptions());
  expect(result.connection.channel).toBe("filedrop");
  expect(result.authentication.sharedSecret).toBe(TOKEN_A);
  expect(result.authentication.keyStore.location).toBe(keyFile);
});

// --- connection_per_poll ignored-warning -------------------------------------
// connection_per_poll is SFTP-only, so a non-sftp config that has it (or a CLI
// --connection-per-poll against one) must draw the ignored-warning rather than
// silently no-op: the persisted case via connection.options, the CLI case via
// the raw flag once applyConnectionOverrides drops it off sftp -- loadConfig
// reads both. The signature `will be ignored ... only supported on sftp`
// distinguishes this from the same-flag wasteful-short-interval advisory.

/** Whether any collected notice is the connection_per_poll ignored-warning. */
function warnedConnectionPerPollIgnored(): boolean {
  return mockState.infos.some(
    (m) =>
      m.includes("--connection-per-poll") &&
      m.includes("will be ignored") &&
      m.includes("only supported on sftp"),
  );
}

test("a persisted connection_per_poll: true in a filedrop config reports it ignored", () => {
  const filedropWithConnPerPoll = {
    connection: {
      channel: "filedrop",
      path: "/mnt/share/drop",
      options: { connection_per_poll: true },
    },
    linkageTerms: minimalLinkageTerms,
  };
  fs.writeFileSync(configFile, YAML.stringify(filedropWithConnPerPoll));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  loadConfig(baseOptions());
  expect(warnedConnectionPerPollIgnored()).toBe(true);
});

test("a CLI --connection-per-poll against a filedrop config reports it ignored", () => {
  // applyConnectionOverrides drops the flag off sftp, so the merged config never
  // has it here; only the raw CLI intent does, and it must still warn.
  fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  loadConfig({ ...baseOptions(), connectionPerPoll: true });
  expect(warnedConnectionPerPollIgnored()).toBe(true);
});

test("a persisted connection_per_poll: true in an sftp config does not warn it is ignored", () => {
  const sftpWithConnPerPoll = {
    connection: {
      channel: "sftp",
      server: { host: "sftp.example.org", username: "alice" },
      options: { connection_per_poll: true, poll_interval_ms: 3_600_000 },
    },
    linkageTerms: minimalLinkageTerms,
  };
  fs.writeFileSync(configFile, YAML.stringify(sftpWithConnPerPoll));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  loadConfig(baseOptions());
  // A long poll interval keeps the short-interval advisory silent too, so no
  // connection_per_poll warning of any kind should appear on its own channel.
  expect(mockState.infos.some((m) => m.includes("--connection-per-poll"))).toBe(
    false,
  );
});

// --- config warnings ---------------------------------------------------------
// These tests exercise the warn-and-strip on the top-level authentication block:
// a line when an injected field (shared_secret/sharedSecret, expires) appears
// in alcove.yaml, the invariant that the key-file value always wins, and that an
// operator-policy (non-injected) field is admitted through. The check runs before
// schema parsing so any token format (valid or not) triggers the line rather
// than a ZodError.

test("shared_secret set in the top-level authentication block does not override the key file token", () => {
  const configWithToken = {
    ...minimalSFTPConfig,
    authentication: { shared_secret: TOKEN_A },
  };
  fs.writeFileSync(configFile, YAML.stringify(configWithToken));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_B });
  const result = loadConfig(baseOptions());
  expect(result.authentication.sharedSecret).toBe(TOKEN_B);
  expect(
    mockState.warnings.some((m) =>
      m.includes("authentication.shared_secret is not used"),
    ),
  ).toBe(true);
});

test("camelCase sharedSecret in the top-level authentication block does not override the key file token", () => {
  // Exercises the camelCase spelling (sharedSecret, as opposed to shared_secret).
  // A user who writes `sharedSecret: foo` directly in alcove.yaml hits this path.
  const configWithCamelToken = {
    ...minimalSFTPConfig,
    authentication: { sharedSecret: TOKEN_A },
  };
  fs.writeFileSync(configFile, YAML.stringify(configWithCamelToken));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_B });
  const result = loadConfig(baseOptions());
  expect(result.authentication.sharedSecret).toBe(TOKEN_B);
  expect(
    mockState.warnings.some((m) =>
      m.includes("authentication.sharedSecret is not used"),
    ),
  ).toBe(true);
});

test("expires set in the top-level authentication block does not override the key file expiry", () => {
  const configWithExpires = {
    ...minimalSFTPConfig,
    authentication: { expires: "2099-01-01T00:00:00.000Z" },
  };
  fs.writeFileSync(configFile, YAML.stringify(configWithExpires));
  saveKeyFile(keyFile, {
    sharedSecret: TOKEN_A,
    expires: "2030-01-01T00:00:00.000Z",
  });
  const result = loadConfig(baseOptions());
  expect(result.authentication.expires).toBe("2030-01-01T00:00:00.000Z");
  expect(
    mockState.warnings.some((m) =>
      m.includes("authentication.expires is not used"),
    ),
  ).toBe(true);
});

test("loadConfig refuses signing.receipt_output as an unrecognized key", () => {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...minimalSFTPConfig,
      signing: { mode: "none", receipt_output: "./receipts/r.json" },
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  expect(() => loadConfig(baseOptions())).toThrow(UsageError);
  expect(() => loadConfig(baseOptions())).toThrow(
    'Unrecognized key: "receipt_output"',
  );
  expect(mockState.warnings).toEqual([]);
});

test("a setting nested under a block, which nothing reads, is refused by name", () => {
  // A misspelling or a newer application's field inside a block: the blocks
  // below the top level strip on parse, and a load that ran on the stripped
  // document would write it back out a line short of what the operator wrote.
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...minimalSFTPConfig,
      linkageTerms: { ...minimalLinkageTerms, deduplicat: true },
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  expect(() => loadConfig(baseOptions())).toThrow(UsageError);
  let message = "";
  try {
    loadConfig(baseOptions());
  } catch (err) {
    message = (err as Error).message;
  }
  expect(message).toContain("is not a valid exchange spec");
  expect(message).toContain("deduplicat");
});

test("a strict block's refusal names the key as the config file writes it", () => {
  // The top level and `authentication` refuse an unknown key through the
  // schema's own wording, over the camelized shape it reads. The operator is
  // reading the snake_case file they wrote, and the line they have to find is
  // the one the refusal names.
  const cases: ReadonlyArray<[string, Record<string, unknown>]> = [
    ["top level", { ...minimalSFTPConfig, zz_probe_key: "held" }],
    [
      "authentication",
      { ...minimalSFTPConfig, authentication: { zz_probe_key: "held" } },
    ],
  ];
  for (const [where, config] of cases) {
    fs.writeFileSync(configFile, YAML.stringify(config));
    saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
    let message = "";
    try {
      loadConfig(baseOptions());
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message, where).toContain("is not a valid exchange spec");
    expect(message, where).toContain('Unrecognized key: "zz_probe_key"');
    expect(message, where).not.toContain("zzProbeKey");
  }
});

test("an authentication block placed under connection is refused, not ignored", () => {
  // A misplaced block: authentication belongs at the top level, and the
  // connection schema has no such field. The load names the line instead of
  // running on a file whose block does nothing, which would leave the operator
  // believing a token-age policy or a secret they wrote was in force.
  const configWithMisplacedAuth = {
    ...minimalSFTPConfig,
    connection: {
      ...minimalSFTPConfig.connection,
      authentication: { shared_secret: TOKEN_A },
    },
  };
  fs.writeFileSync(configFile, YAML.stringify(configWithMisplacedAuth));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_B });
  expect(() => loadConfig(baseOptions())).toThrow(UsageError);
  let message = "";
  try {
    loadConfig(baseOptions());
  } catch (err) {
    message = (err as Error).message;
  }
  expect(message).toContain("is not a valid exchange spec");
  expect(message).toContain("authentication");
  expect(message).not.toContain(TOKEN_A);
});

// --- webrtc channel ----------------------------------------------------------

test("a webrtc config loads, passing its role and server through", () => {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection: {
        channel: "webrtc",
        server: { host: "peers.example.org", port: 9000, secure: false },
        role: "inviter",
      },
      linkageTerms: minimalLinkageTerms,
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const result = loadConfig(baseOptions());
  // The channel allowlist admits webrtc, and the loader hands the connection on
  // whole: the transport reads `role` and the server block to resolve the
  // rendezvous, so a loader that dropped either would strand the exchange.
  expect(result.connection.channel).toBe("webrtc");
  expect(result.connection).toMatchObject({
    role: "inviter",
    server: { host: "peers.example.org", port: 9000, secure: false },
  });
});

test("a webrtc config with no role still loads; the transport refuses it", () => {
  // The role is read at dispatch, not at load: keeping the loader out of it means
  // one refusal, in one place, for a hand-authored config and for a saved one
  // alike (see webRtcDialFrom in run/prepare.ts).
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection: { channel: "webrtc", server: { host: "peers.example.org" } },
      linkageTerms: minimalLinkageTerms,
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  expect(loadConfig(baseOptions()).connection.channel).toBe("webrtc");
});

// --- webrtc ignored-flag reports ---------------------------------------------
// exchange registers the file-sync flags and the whole --server-* set, and
// applyConnectionOverrides drops every one of them on a webrtc config: the
// file-sync options because they are FileSyncOptions fields, the server block
// because it is merged on sftp alone. Each drop is reported by name, so a
// credential typed at a channel that discards it does not look, from the
// terminal, exactly like one that was used.

const minimalWebRTCConfig = {
  connection: {
    channel: "webrtc",
    server: { host: "peers.example.org" },
    role: "acceptor",
  },
  linkageTerms: minimalLinkageTerms,
};

/** The flags reported ignored, read out of the collected lines by name. */
function reportedIgnoredFlags(): string[] {
  return [...mockState.warnings, ...mockState.infos]
    .filter((m) => m.includes("has no effect on the webrtc channel"))
    .map((m) => m.slice(0, m.indexOf(" has no effect")));
}

test("a webrtc config reports every file-sync flag the operator set", () => {
  fs.writeFileSync(configFile, YAML.stringify(minimalWebRTCConfig));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  loadConfig({
    ...baseOptions(),
    locklessRendezvous: true,
    retainFiles: true,
    pollingFrequencyMs: 5_000,
    connectionPerPoll: true,
    peerId: "acceptor-1",
    timestampInFilename: true,
  });
  expect(reportedIgnoredFlags().sort()).toEqual(
    [
      "--connection-per-poll",
      "--lockless-rendezvous",
      "--peer-id",
      "--polling-frequency",
      "--retain-files",
      "--timestamp-in-filename",
    ].sort(),
  );
});

test("a webrtc config reports every --server-* flag the operator set", () => {
  fs.writeFileSync(configFile, YAML.stringify(minimalWebRTCConfig));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  loadConfig({
    ...baseOptions(),
    serverPort: 9000,
    serverUsername: "someone",
    serverPassword: "s3cret",
    serverPrivateKey: "KEYDATA",
    serverPrivateKeyPassphrase: "unlock-me",
    serverKeyboardInteractive: true,
    serverHostKeyFingerprint: "SHA256:" + "A".repeat(42) + "A",
  });
  expect(reportedIgnoredFlags().sort()).toEqual(
    [
      "--server-host-key-fingerprint",
      "--server-keyboard-interactive",
      "--server-password",
      "--server-port",
      "--server-private-key",
      "--server-private-key-passphrase",
      "--server-username",
    ].sort(),
  );
  // Security invariant: the messages name the flag and nothing else, so a
  // credential typed at a channel that discards it is not echoed to the terminal
  // or a --log-file on its way out.
  for (const secret of ["s3cret", "KEYDATA", "unlock-me", "someone"])
    expect(
      [...mockState.warnings, ...mockState.infos].some((m) =>
        m.includes(secret),
      ),
    ).toBe(false);
  expect(mockState.warnings.filter((m) => m.startsWith("--server-"))).toEqual(
    [],
  );
});

test("the webrtc drops are reported in wording that fits a configured exchange", () => {
  // This caller has no URL and is already the command an invite-flavored remedy
  // would send it to, so each report points at the connection block it loaded.
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...minimalWebRTCConfig,
      connection: {
        ...minimalWebRTCConfig.connection,
        server: { host: "peers.example.org", key: "deployment-key" },
      },
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  loadConfig({
    ...baseOptions(),
    serverPort: 9000,
    serverUsername: "someone",
    serverPassword: "s3cret",
  });
  const reports = mockState.infos.filter((m) =>
    m.includes("has no effect on the webrtc channel"),
  );
  const port = reports.find((m) => m.startsWith("--server-port "));
  const username = reports.find((m) => m.startsWith("--server-username "));
  const password = reports.find((m) => m.startsWith("--server-password "));
  expect(port).toContain("`connection.server`");
  expect(username).toContain("`connection.server.key`");
  expect(password).toContain("connection.server.key in the configuration");
  const rendered = reports.join("");
  // No remedy sends this operator to a URL they were never given, or back to
  // the command they are running.
  expect(rendered).not.toContain("ws://");
  expect(rendered).not.toContain("run 'alcove exchange'");
  // The configured key is named as a field, never echoed as a value.
  expect(rendered).not.toContain("deployment-key");
});

test("a webrtc config setting none of them reports nothing", () => {
  fs.writeFileSync(configFile, YAML.stringify(minimalWebRTCConfig));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  loadConfig(baseOptions());
  expect(reportedIgnoredFlags()).toEqual([]);
});

test("a file-sync config reports none of the webrtc drops", () => {
  // The same flags against an sftp config: every one of them is applied there,
  // so the ignored-flag reports stay silent and the operator sees no warning
  // about a flag that took effect.
  fs.writeFileSync(configFile, YAML.stringify(minimalSFTPConfig));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  loadConfig({
    ...baseOptions(),
    serverPort: 2222,
    serverUsername: "someone",
    serverPassword: "s3cret",
    peerId: "acceptor-1",
    timestampInFilename: true,
  });
  expect(
    [...mockState.warnings, ...mockState.infos].filter((m) =>
      m.includes("has no effect"),
    ),
  ).toEqual([]);
});

// --- token_max_age_days and load-time expiry ---------------------------------

test("loadConfig exposes token_max_age_days from the authentication block", () => {
  // End-to-end: a policy field in alcove.yaml reaches result.authentication
  // (camelized), where protocol.ts reads it to stamp the rotated token's expiry.
  const config = {
    ...minimalSFTPConfig,
    authentication: { token_max_age_days: 30 },
  };
  fs.writeFileSync(configFile, YAML.stringify(config));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const result = loadConfig(baseOptions());
  expect(result.authentication.tokenMaxAgeDays).toBe(30);
});

test("loadConfig rejects an unrecognized key in the authentication block", () => {
  // The strict schema fails a misspelled policy key as invalid config (UsageError,
  // exit 64) rather than silently dropping it and disabling the control.
  const config = {
    ...minimalSFTPConfig,
    authentication: { token_max_age_dayss: 30 },
  };
  fs.writeFileSync(configFile, YAML.stringify(config));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  expect(() => loadConfig(baseOptions())).toThrow(UsageError);
  expect(() => loadConfig(baseOptions())).toThrow("not a valid exchange spec");
});

test.skipIf(process.platform === "win32")(
  "loadConfig reports a readable key file as information to a run that saves the next secret, and warns elsewhere",
  () => {
    fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
    saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
    fs.chmodSync(keyFile, 0o644);
    const reported = (lines: string[]): string[] =>
      lines.filter((line) => line.includes("has permissions 0644"));

    loadConfig(baseOptions());
    expect(reported(mockState.warnings)).toHaveLength(1);
    expect(reported(mockState.infos)).toEqual([]);

    mockState.warnings.length = 0;
    loadConfig(baseOptions(), undefined, undefined, { savesNextSecret: true });
    expect(reported(mockState.warnings)).toEqual([]);
    expect(reported(mockState.infos)).toHaveLength(1);
  },
);

test("loadConfig hard-stops an expired token before any exchange", () => {
  // (c) An `expires` in the past aborts at load time with the re-invite step,
  // before any connection or key exchange. UsageError -> exit 64.
  fs.writeFileSync(configFile, YAML.stringify(minimalSFTPConfig));
  saveKeyFile(keyFile, {
    sharedSecret: TOKEN_A,
    expires: "2020-01-01T00:00:00.000Z",
  });
  expect(() => loadConfig(baseOptions())).toThrow(UsageError);
  let thrown: unknown;
  try {
    loadConfig(baseOptions());
  } catch (err) {
    thrown = err;
  }
  expect(failureCauseOf(thrown)).toEqual({
    kind: "shared-secret-unusable",
    problem: "expired",
    expires: "2020-01-01T00:00:00.000Z",
    stage: "before-handshake",
  });
  expect((thrown as Error).message).toBe(
    `the shared secret in ${keyFile} expired ` +
      `${localTimeText("2020-01-01T00:00:00.000Z")}, so no exchange was ` +
      "attempted.",
  );
  // The step is the event's `nextStep` and the line beneath the message.
  const message = nextStepBeneathFailure(thrown) ?? "";
  // The inviting party's key file goes first (the offline invite refuses to
  // overwrite one); the acceptor's is replaced in place by accept. The online
  // forms are not a recovery route -- they abort on a pre-existing configuration
  // file, which is exactly what this recovery reuses.
  expect(message).toContain("one party removes its expired key file and runs");
  expect(message).toContain("'alcove invite'");
  expect(message).toContain(
    "the other runs 'alcove accept INVITATION [INPUT_FILE]', which replaces " +
      "its key file in place",
  );
  expect(message).not.toContain("alcove invite URL");
  expect(message).not.toContain("alcove accept URL");
  expect(message).toContain("Each side's configuration is reused");
  expect(message).toContain("only the secret is replaced");
  // The remedy is stated in full above, so the message needs no reference to a
  // repository path the shipped image does not contain.
  expect(message).not.toContain("docs/CLI.md");
});

test("loadConfig accepts a not-yet-expired token", () => {
  // A future expiry is not a load-time error; the expiring-soon advisory (if any)
  // is decided later, in the handler.
  fs.writeFileSync(configFile, YAML.stringify(minimalSFTPConfig));
  saveKeyFile(keyFile, {
    sharedSecret: TOKEN_A,
    expires: "2099-01-01T00:00:00.000Z",
  });
  const result = loadConfig(baseOptions());
  expect(result.authentication.expires).toBe("2099-01-01T00:00:00.000Z");
});

test("warnThresholdDaysForPolicy is token_max_age_days / 3, undefined without a policy", () => {
  expect(EXPIRY_WARN_THRESHOLD_DIVISOR).toBe(3);
  expect(warnThresholdDaysForPolicy(30)).toBe(10);
  expect(warnThresholdDaysForPolicy(90)).toBe(30);
  // A non-multiple of 3 yields a fractional threshold; the downstream millisecond
  // comparison handles it, so no rounding is applied.
  expect(warnThresholdDaysForPolicy(10)).toBeCloseTo(10 / 3);
  // No policy in force -> no threshold, so checkKeyFileExpiry never reports
  // "expiring-soon" and the advisory is suppressed.
  expect(warnThresholdDaysForPolicy(undefined)).toBeUndefined();
});

test("shouldWarnTokenExpiring suppresses the advisory when rotation refreshed the token", () => {
  // (d) Expiring soon at load, refreshed to "ok" by a successful rotation: the
  // new token has a fresh, farther-out expiry, so the advisory would mislead.
  expect(shouldWarnTokenExpiring("expiring-soon", "ok")).toBe(false);
});

test("shouldWarnTokenExpiring warns when rotation did not refresh the token", () => {
  // (e) Expiring soon at load and still not refreshed after the exchange: warn.
  expect(shouldWarnTokenExpiring("expiring-soon", "expiring-soon")).toBe(true);
  // If time elapsed pushed an un-refreshed token to expired, still warn.
  expect(shouldWarnTokenExpiring("expiring-soon", "expired")).toBe(true);
});

test("shouldWarnTokenExpiring never warns when the token was not expiring soon at load", () => {
  expect(shouldWarnTokenExpiring("ok", "ok")).toBe(false);
  expect(shouldWarnTokenExpiring("ok", "expiring-soon")).toBe(false);
  expect(shouldWarnTokenExpiring("ok", "expired")).toBe(false);
});

// --- tokenExpiringAdvisory (handler re-read path) ----------------------------

// A fixed clock so the expiry windows below are deterministic.
const ADVISORY_NOW = Date.parse("2026-01-01T00:00:00.000Z");

test("tokenExpiringAdvisory is silent when the token was not expiring soon at load", () => {
  expect(
    tokenExpiringAdvisory("ok", keyFile, ADVISORY_NOW, 10, {
      sharedSecret: TOKEN_A,
    }),
  ).toBeUndefined();
});

test("tokenExpiringAdvisory warns with the reloaded expiry when rotation did not refresh the token", () => {
  // (e) Failed exchange: the stored token is unchanged and still expiring soon.
  const msg = tokenExpiringAdvisory(
    "expiring-soon",
    keyFile,
    ADVISORY_NOW,
    10,
    {
      sharedSecret: TOKEN_A,
      expires: "2026-01-05T00:00:00.000Z",
    },
  );
  expect(msg).toContain("expiring soon");
  expect(msg).toContain(
    `(expires ${localTimeText("2026-01-05T00:00:00.000Z")})`,
  );
  // The reworded message no longer over-claims a failed-rotation cause.
  expect(msg).not.toContain("did not complete a successful key rotation");
});

test("tokenExpiringAdvisory is silent when rotation refreshed the token", () => {
  // (d) Successful rotation: the re-read token is now past the threshold (30 days
  // out, threshold 10), so the advisory would mislead and is suppressed.
  expect(
    tokenExpiringAdvisory("expiring-soon", keyFile, ADVISORY_NOW, 10, {
      sharedSecret: TOKEN_A,
      expires: "2026-01-31T00:00:00.000Z",
    }),
  ).toBeUndefined();
});

test("tokenExpiringAdvisory reports a lapsed token as expired, directing to re-invite", () => {
  // The token expired during the exchange (its expires is now in the past) and
  // was not refreshed. The message must not say "run before it expires" -- it
  // already has -- but direct to re-invitation.
  const msg = tokenExpiringAdvisory(
    "expiring-soon",
    keyFile,
    ADVISORY_NOW,
    10,
    {
      sharedSecret: TOKEN_A,
      expires: "2025-12-31T00:00:00.000Z",
    },
  );
  expect(msg).toContain(`expired ${localTimeText("2025-12-31T00:00:00.000Z")}`);
  expect(msg).toContain("Ask your partner for a new invitation");
  expect(msg).not.toContain("Run a successful");
});

test("tokenExpiringAdvisory is silent when the key file is absent after the exchange", () => {
  // Deleted between rotation and the re-read: the post-exchange state cannot be
  // confirmed, so no advisory is emitted (and no false cause asserted).
  expect(
    tokenExpiringAdvisory(
      "expiring-soon",
      keyFile,
      ADVISORY_NOW,
      10,
      undefined,
    ),
  ).toBeUndefined();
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
        input: "x.csv",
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

test("handler: `-` input at an interactive terminal exits 64 (usage), not 69", async () => {
  // openInputSource raises a UsageError for `-` at a TTY with nothing piped; the
  // prepareDataset catch must map that to exit 64 (usage), not collapse it to the
  // default 69 (transport). A valid config and key let the handler reach
  // prepareDataset, where the `-` is resolved.
  fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const exitSpy = captureProcessExit();
  try {
    await withStdin(ttyStream(), () =>
      expect(
        handler({
          _: [],
          $0: "alcove",
          input: "-",
          "config-file": configFile,
          "key-file": keyFile,
          "log-level": "silent",
        } as unknown as Arguments),
      ).rejects.toThrow("exit:64"),
    );
  } finally {
    exitSpy.mockRestore();
  }
});

test("handler: an INPUT_FILE that does not exist exits 66, not 69", async () => {
  // A scheduled run whose upstream extract has not landed yet: the command and
  // its configuration are correct, so the code tells the supervisor to wait for
  // the file rather than to fix the settings or to retry the transport.
  fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const exitSpy = captureProcessExit();
  try {
    await expect(
      handler({
        _: [],
        $0: "alcove",
        input: path.join(dir, "not-yet-landed.csv"),
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
      } as unknown as Arguments),
    ).rejects.toThrow("exit:66");
  } finally {
    exitSpy.mockRestore();
  }
});

test.each([
  {
    planted: "a plain Error",
    code: 64,
    plant: () => new Error("the configuration could not be read"),
  },
  {
    planted: "an InternalConsistencyError",
    code: 70,
    plant: () => new InternalConsistencyError("two derivations disagreed"),
  },
])(
  "handler: a configuration that cannot be loaded exits $code on $planted",
  async ({ plant, code }) => {
    // Loading the configuration touches no transport, so nothing it raises is
    // a transport failure: only a fault in Alcove itself is not the operator's
    // to fix.
    fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
    saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
    vi.mocked(applyConnectionOverrides).mockImplementationOnce(() => {
      throw plant();
    });
    const exitSpy = captureProcessExit();
    try {
      await expect(
        handler({
          _: [],
          $0: "alcove",
          input: path.join(dir, "in.csv"),
          "config-file": configFile,
          "key-file": keyFile,
          "log-level": "silent",
        } as unknown as Arguments),
      ).rejects.toThrow(`exit:${code}`);
    } finally {
      exitSpy.mockRestore();
    }
  },
);

test.each(ERROR_CLASS_EXIT_CODES)(
  "handler: a step outside every named refusal exits $code on $planted",
  async ({ plant, code }) => {
    fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
    saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
    vi.mocked(announceRetainMode).mockClear();
    vi.mocked(announceRetainMode).mockImplementationOnce(() => {
      throw plant();
    });
    await expectExchangeExit(
      {
        _: [],
        $0: "alcove",
        input: path.join(dir, "in.csv"),
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
      } as unknown as Arguments,
      code,
    );
    expect(vi.mocked(announceRetainMode)).toHaveBeenCalledOnce();
  },
);

test("handler: a configuration file that does not exist exits 64", async () => {
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  await expectExchangeExit(
    {
      _: [],
      $0: "alcove",
      input: path.join(dir, "in.csv"),
      "config-file": path.join(dir, "absent.yaml"),
      "key-file": keyFile,
      "log-level": "silent",
    } as unknown as Arguments,
    64,
  );
});

// --- handler: token-expiry advisory emission (wiring) ------------------------
// These drive the handler through to the post-exchange advisory block, with
// runProtocol mocked to control the exchange outcome. They cover the wiring the
// pure-helper unit tests cannot: that the handler captures the exchange error
// rather than exiting immediately, calls the advisory builder, and routes its
// result to log.warn -- on both the failure and success paths.

test("handler warns when an expiring-soon token is not refreshed by a failed exchange", async () => {
  // ~1 day of remaining lifetime; with token_max_age_days 30 the warn threshold is
  // 10 days, so the token is expiring-soon at load. runProtocol rejects, so no
  // rotation refreshes the key file and the advisory must fire before the exit.
  const soon = new Date(Date.now() + 86_400_000).toISOString();
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...minimalFiledropConfig,
      authentication: { token_max_age_days: 30 },
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A, expires: soon });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");

  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockRejectedValueOnce(new Error("exchange failed"));
  const exitSpy = captureProcessExit();
  try {
    await expect(
      handler({
        _: [],
        $0: "alcove",
        input,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
      } as unknown as Arguments),
    ).rejects.toThrow("exit:69");
    expect(mockState.warnings.some((m) => m.includes("is expiring soon"))).toBe(
      true,
    );
  } finally {
    exitSpy.mockRestore();
  }
});

test("handler: a result file the exchange could not write exits 73, not 69", async () => {
  // The costly case docs/WHEN_A_RUN_FAILS.md publishes: the exchange completed, the
  // result did not reach disk, and a supervisor that retries conducts a SECOND
  // exchange with this party's data. runProtocol stamps that error with the persistence-loss
  // code (protocol.test.ts drives the real stamp against a real write failure);
  // what is measured here is the code the COMMAND reports. A boundary that maps
  // every non-usage error to 69 passes every other test here and fails this one.
  fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");

  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockRejectedValueOnce(
    withExitCode(
      new Error("EACCES: permission denied, open 'results.csv'"),
      PERSISTENCE_LOSS_EXIT_CODE,
    ),
  );
  const exitSpy = captureProcessExit();
  try {
    await expect(
      handler({
        _: [],
        $0: "alcove",
        input,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
      } as unknown as Arguments),
    ).rejects.toThrow("exit:73");
  } finally {
    exitSpy.mockRestore();
  }
});

test("handler suppresses the advisory when a successful exchange refreshes the token", async () => {
  // Same expiring-soon token, but runProtocol resolves AND rotates -- the mock
  // rewrites the key file with a fresh, farther-out expiry, as a real rotation
  // would -- so the post-exchange re-read is no longer expiring soon and no
  // advisory fires (and the handler returns without exiting).
  const soon = new Date(Date.now() + 86_400_000).toISOString();
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...minimalFiledropConfig,
      authentication: { token_max_age_days: 30 },
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A, expires: soon });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");

  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockImplementationOnce(async () => {
    saveKeyFile(keyFile, {
      sharedSecret: TOKEN_B,
      expires: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    });
    return { outcome: "completed" };
  });
  const exitSpy = captureProcessExit();
  try {
    await handler({
      _: [],
      $0: "alcove",
      input,
      "config-file": configFile,
      "key-file": keyFile,
      "log-level": "silent",
    } as unknown as Arguments);
    expect(mockState.warnings.some((m) => m.includes("is expiring soon"))).toBe(
      false,
    );
    expect(exitSpy).not.toHaveBeenCalled();
  } finally {
    exitSpy.mockRestore();
  }
});

// --- handler: the CSV field delimiter ----------------------------------------
// The setting and the flag reach one value, which reads the input and writes the
// result. The accepted set and the round trip are @alcove/csv's and
// util/resultCsvDelimiter.test.ts's; what is measured here is the precedence and
// that the resolved value reaches the run.

/** Seed an input separated by `separator` (a pipe unless another is named) and a
 * config holding `configured`, run the handler with `flag`, and return the
 * delimiter runProtocol was handed. */
async function delimiterReachingTheRun(
  configured: string | undefined,
  flag: string | undefined,
  separator = "|",
): Promise<string | undefined> {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...minimalFiledropConfig,
      ...(configured !== undefined ? { csv_delimiter: configured } : {}),
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, `ssn${separator}note\n123456789${separator}hello\n`);

  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
  await handler({
    _: [],
    $0: "alcove",
    input,
    "config-file": configFile,
    "key-file": keyFile,
    "log-level": "silent",
    ...(flag !== undefined ? { "csv-delimiter": flag } : {}),
  } as unknown as Arguments);
  return vi.mocked(runProtocol).mock.calls[0][0].csvDelimiter;
}

test.each([
  { configured: 3_600_000, flag: undefined, source: "configuration" },
  { configured: 3_600_000, flag: "2h", source: "flag" },
  { configured: undefined, flag: "2h", source: "flag" },
  { configured: undefined, flag: undefined, source: "default" },
])(
  "handler: with inactivity_timeout_ms $configured and --inactivity-timeout $flag, the run is told its limit is the $source's",
  async ({ configured, flag, source }) => {
    fs.writeFileSync(
      configFile,
      YAML.stringify({
        ...minimalFiledropConfig,
        connection: {
          ...minimalFiledropConfig.connection,
          ...(configured !== undefined && {
            options: { inactivity_timeout_ms: configured },
          }),
        },
      }),
    );
    saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
    const input = path.join(dir, "in.csv");
    fs.writeFileSync(input, "ssn\n123456789\n");
    vi.mocked(runProtocol).mockReset();
    vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
    await handler({
      _: [],
      $0: "alcove",
      input,
      "config-file": configFile,
      "key-file": keyFile,
      "log-level": "silent",
      ...(flag !== undefined && { "inactivity-timeout": flag }),
    } as unknown as Arguments);
    expect(
      vi.mocked(runProtocol).mock.calls[0]?.[0].fileSyncRuntime
        ?.inactivityTimeoutSetInConfiguration,
    ).toBe(source === "configuration");
  },
);

test.each([
  { given: [], options: [] },
  {
    given: ["--server-password", "x", "--server-port", "2222"],
    options: ["--server-password", "--server-port"],
  },
  { given: ["--retain-files"], options: ["--retain-files"] },
  { given: ["--no-retain-files"], options: ["--retain-files"] },
])(
  "handler: given $given, the run is told which settings came from options",
  async ({ given, options }) => {
    fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
    saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
    const input = path.join(dir, "in.csv");
    fs.writeFileSync(input, "ssn\n123456789\n");
    vi.mocked(runProtocol).mockReset();
    vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
    await builder(yargs([]))
      .command("$0 <input>", "", (parser) => parser, handler as never)
      .parseAsync([
        input,
        "--config-file",
        configFile,
        "--key-file",
        keyFile,
        "--log-level",
        "silent",
        ...given,
      ]);
    expect(
      vi.mocked(runProtocol).mock.calls[0]?.[0].fileSyncRuntime?.settingOptions,
    ).toEqual(new Set(options));
  },
);

test("runExchangeFromConfiguration runs on the configuration's connection with the rows its caller hands it", async () => {
  fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const read = path.join(dir, "read.csv");
  fs.writeFileSync(read, "ssn\n123456789\n");
  const rows = await loadInputRows(read);
  fs.rmSync(read);
  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
  await runExchangeFromConfiguration(
    parseArgs({
      _: [],
      $0: "alcove",
      input: read,
      "config-file": configFile,
      "key-file": keyFile,
      "log-level": "silent",
    } as unknown as Arguments),
    {
      log: getLogger("accept"),
      writePlainLine: () => {},
      eventStream: undefined,
      loggerName: "accept",
      inputRows: rows,
    },
  );
  const call = vi.mocked(runProtocol).mock.calls[0]?.[0];
  expect(call?.connection).toMatchObject(minimalFiledropConfig.connection);
  expect(call?.loggerName).toBe("accept");
});

test("handler: a receive list the run fills is recorded in the configuration it ran from", async () => {
  // The terms exchange fills an unset payload.receive from the partner's
  // declared send set; the recorder the handler hands runProtocol writes it
  // into this configuration, so the next run holds the partner to it.
  await delimiterReachingTheRun("|", undefined);
  const recorder =
    vi.mocked(runProtocol).mock.calls[0][0].recordPayloadReceiveFill;
  expect(recorder).toBeTypeOf("function");
  await recorder?.(["program"]);
  const written = YAML.parse(fs.readFileSync(configFile, "utf8")) as Record<
    string,
    { payload?: unknown }
  >;
  expect(written["linkage_terms"]?.payload).toEqual({
    receive: [{ name: "program" }],
  });
  expect(written["linkageTerms"]).toBeUndefined();
});

/** Run the handler on `stdin` at `--log-level silent` into a `--log-file`,
 * with the terms exchange filling the receive list with `columns` as
 * runProtocol does: record, then the handler's fill notice. Returns the log
 * file. `eventStream` passes `--event-stream`. */
async function logOfFillingRun(
  stdin: ReturnType<typeof streamOf>,
  columns: string[],
  eventStream = false,
): Promise<string> {
  fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn,note\n123456789,hello\n");
  const logFile = path.join(dir, "run.log");
  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockImplementationOnce(async (options) => {
    await options.recordPayloadReceiveFill?.(columns);
    options.payloadReceiveFillNotice?.(columns);
    return { outcome: "completed" };
  });
  await withStdin(stdin, () =>
    handler({
      _: [],
      $0: "alcove",
      input,
      "config-file": configFile,
      "key-file": keyFile,
      "log-level": "silent",
      "log-file": logFile,
      ...(eventStream ? { "event-stream": true } : {}),
    } as unknown as Arguments),
  );
  return fs.readFileSync(logFile, "utf8");
}

test("handler: an unattended fill writes one line naming each column and the configuration, at every log level", async () => {
  const log = await logOfFillingRun(streamOf(""), ["program", "bell\u0007"]);
  const lines = log.split("\n").filter((line) => line.includes("program"));
  expect(lines).toEqual([
    `this run took the payload columns your partner declares it sends you, without asking: "program", "bell\\x07". They were written to ${configFile} as linkage_terms.payload.receive, and later exchanges refuse a partner that sends a different list.`,
  ]);
});

test("handler: an unattended fill emits the line it writes as one payloadReceiveTaken warning on the event stream", async () => {
  const { value: log, lines } = await captureFd3(() =>
    logOfFillingRun(streamOf(""), ["program", "bell\u0007"], true),
  );
  const notice = log.split("\n").find((line) => line.includes("program"));
  expect(
    lines.filter((line) => line["source"] === "payloadReceiveTaken"),
  ).toEqual([
    {
      v: 1,
      type: "warning",
      source: "payloadReceiveTaken",
      message: notice?.replace(configFile, pathAsDisplayed(configFile)),
      columns: ["program", "bell\u0007"],
      columnCount: 2,
    },
  ]);
});

test("handler: an attended fill writes no notice of columns taken without asking", async () => {
  const log = await logOfFillingRun(ttyStream(), ["program"]);
  expect(log).not.toContain("without asking");
});

test("handler: the configuration a fill wrote re-derives the run's agreed-terms hash", async () => {
  // The run hashes this party's terms as it stated them on the wire, receive
  // unset and send stated from the metadata inferred from the input header;
  // record verify later hashes the configuration the fill wrote, stating the
  // send set from that same header.
  await delimiterReachingTheRun("|", undefined);
  const inputHeader = {
    columns: ["ssn", "note"],
    sanitizedColumnPositions: [],
  };
  const statedFromConfig = () => {
    const read = readConfigLinkageSource(configFile);
    if (read.status !== "loaded") throw new Error("no terms read back");
    return termsAsTheRunStatedThem(read.source.linkageTerms, { inputHeader });
  };
  const partnerStated: LinkageTerms = {
    ...getDefaultLinkageTerms("Partner Org"),
    payload: { send: [{ name: "program", description: "enrolled program" }] },
  };
  const onTheWire = statedFromConfig();
  expect(onTheWire.terms.payload?.receive).toBeUndefined();
  const runHash = await computeTermsHash(onTheWire.terms, partnerStated);

  await vi
    .mocked(runProtocol)
    .mock.calls[0][0].recordPayloadReceiveFill?.(["program"]);
  const postFill = statedFromConfig();
  expect(postFill.sendSetUnknown).toBe(false);
  expect(postFill.terms.payload?.receive).toEqual([{ name: "program" }]);
  expect(await computeTermsHash(postFill.terms, partnerStated)).toBe(runHash);
});

test("handler: the configuration's csv_delimiter governs a run with no flag", async () => {
  expect(await delimiterReachingTheRun("|", undefined)).toBe("|");
});

test("handler: --csv-delimiter replaces the configuration's value for that run", async () => {
  expect(await delimiterReachingTheRun(";", "|")).toBe("|");
  // The configuration runs every later exchange and is not rewritten here, so
  // the value it still holds is reported beside the one this run took.
  const reported = mockState.infos.filter((m) => m.includes("--csv-delimiter"));
  expect(reported).toHaveLength(1);
  expect(reported[0]).toContain('--csv-delimiter "|" applies to this run');
  expect(reported[0]).toContain('csv_delimiter (";")');
  expect(reported[0]).toContain(configFile);
});

test("handler: the notice of undeclared columns is given the configuration and the run's delimiter", async () => {
  vi.mocked(preflightRun).mockClear();
  await delimiterReachingTheRun(";", "|");
  expect(vi.mocked(preflightRun).mock.calls[0][0].configuration).toEqual({
    path: configFile,
    csvDelimiter: "|",
  });
});

test("handler: the report over a detect configuration states detection, not a write by the word", async () => {
  // A detect configuration's later runs take the delimiter from the file and
  // write commas, so the report must not promise a write by a word that names no
  // character. The recorded value comes first, before what it does, so the
  // sentence reads in one pass.
  expect(await delimiterReachingTheRun("detect", "|")).toBe("|");
  const reported = mockState.infos.filter((m) => m.includes("--csv-delimiter"));
  expect(reported).toHaveLength(1);
  expect(reported[0]).toContain(
    "follows the csv_delimiter (detect) that file records: it takes the " +
      "delimiter from the file itself and writes commas",
  );
  expect(reported[0]).not.toContain("reads and writes by");
});

test("handler: a flag the configuration agrees with is not reported", async () => {
  expect(await delimiterReachingTheRun("|", "|")).toBe("|");
  expect(mockState.infos.filter((m) => m.includes("--csv-delimiter"))).toEqual(
    [],
  );
});

test("handler: the flag alone governs a configuration that sets none", async () => {
  expect(await delimiterReachingTheRun(undefined, "|")).toBe("|");
  // Nothing to disagree with: a configuration recording no delimiter leaves
  // every later run reading and writing commas.
  expect(mockState.infos.filter((m) => m.includes("--csv-delimiter"))).toEqual(
    [],
  );
});

test("handler: neither one leaves the run with no chosen delimiter, which reads commas", async () => {
  expect(
    await delimiterReachingTheRun(undefined, undefined, ","),
  ).toBeUndefined();
});

test("handler: naming nothing reads commas, so a pipe file refuses and names its separator", async () => {
  // A pipe-separated file is one column under the comma default, which cannot
  // satisfy the terms, so the run refuses before anything is sent.
  const exitSpy = captureProcessExit();
  try {
    await expect(delimiterReachingTheRun(undefined, undefined)).rejects.toThrow(
      "exit:64",
    );
    expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
    const reported = mockState.errors.join("\n");
    expect(reported).toContain(
      'this CSV read as a single column because its fields are separated by "|"',
    );
    expect(reported).toContain('Set the CSV delimiter to "|"');
  } finally {
    exitSpy.mockRestore();
  }
});

test("handler: the configured detect choice reads the file's own delimiter", async () => {
  // The discriminating case for a setting that reached the read: the same
  // pipe-delimited file the refusal above runs, read by detection because the
  // configuration named it, runs through to the exchange.
  expect(await delimiterReachingTheRun("detect", undefined)).toBe("detect");
});

test("handler: the configured delimiter is the only one the input is read by", async () => {
  // The same pipe-delimited file the cases above run, configured to be read by
  // commas: it parses as one column, which cannot satisfy the terms, so the run
  // refuses before anything is sent.
  const exitSpy = captureProcessExit();
  try {
    await expect(delimiterReachingTheRun(",", undefined)).rejects.toThrow(
      "exit:64",
    );
    expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
    // The comma was named here, so the refusal states what the read produced
    // and the remedy, never that no delimiter was named.
    const reported = mockState.errors.join("\n");
    expect(reported).toContain("single column");
    expect(reported).toContain("CSV delimiter");
    expect(reported).not.toContain("no delimiter");
  } finally {
    exitSpy.mockRestore();
  }
});

test("handler: a delimiter outside the accepted set stops the run before anything is sent", async () => {
  fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");
  vi.mocked(runProtocol).mockReset();
  const exitSpy = captureProcessExit();
  try {
    await expect(
      handler({
        _: [],
        $0: "alcove",
        input,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
        "csv-delimiter": "::",
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
  } finally {
    exitSpy.mockRestore();
  }
});

test("handler: a refused delimiter stops the run before an @-file credential is read", async () => {
  // The delimiter is a usage question answerable with nothing open, so it is
  // graded ahead of the @-reference resolution the credential flags take: the
  // password reference here names a file that does not exist, and a run
  // reporting the delimiter instead of the unreadable reference never read it.
  fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");
  const passwordRef = path.join(dir, "absent-sftp-password");
  expect(fs.existsSync(passwordRef)).toBe(false);
  vi.mocked(runProtocol).mockReset();
  const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  const exitSpy = captureProcessExit();
  try {
    await expect(
      handler({
        _: [],
        $0: "alcove",
        input,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
        "csv-delimiter": "::",
        "server-password": `@${passwordRef}`,
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    const reported = errSpy.mock.calls
      .map((call) => String(call[0]))
      .join("\n");
    expect(reported).toContain(`--csv-delimiter: ${csvDelimiterRefusal("::")}`);
    expect(reported).not.toContain(passwordRef);
    expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
  } finally {
    errSpy.mockRestore();
    exitSpy.mockRestore();
  }
});

// --- handler: signing-identity divergence (wiring) ---------------------------
// The comparison itself is unit-tested in exchangeSigning.test.ts; these cover
// the wiring -- that the handler hands the run's terms identity to the signing
// resolver, and that a divergence stops the run ahead of the exchange that would
// hold credentials, terms, and data.

// Seed a certificate-mode config whose identity file is bound to `bound`, and
// return the argv a run of it takes. The config's terms identity is "Test Party".
async function signedExchangeRun(bound: string): Promise<Arguments> {
  const identityFile = path.join(dir, "signing-identity.json");
  saveSigningIdentity(identityFile, await generateSigningIdentity(bound));
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...minimalFiledropConfig,
      signing: { mode: "certificate", identity_file: identityFile },
    }),
  );
  saveKeyFile(keyFile, {
    sharedSecret: TOKEN_A,
    expires: new Date(Date.now() + 365 * 86_400_000).toISOString(),
  });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");
  return {
    _: [],
    $0: "alcove",
    input,
    "config-file": configFile,
    "key-file": keyFile,
    "log-level": "silent",
  } as unknown as Arguments;
}

test("handler exits 64 on a divergent signing identity, before runProtocol", async () => {
  // The call site is the CLI's own (assertIdentityMatchesAgreedTerms, inside
  // resolveSigningPersist), and what is pinned here is that it is reached on the
  // exchange path ahead of the run that holds credentials, terms, and data,
  // and that its remedy reaches the operator through the command's own error
  // sink as a usage error (exit 64) rather than a transport failure.
  const argv = await signedExchangeRun("Someone Else");
  vi.mocked(runProtocol).mockReset();
  const exitSpy = captureProcessExit();
  try {
    await expect(handler(argv)).rejects.toThrow("exit:64");
    expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
    const reported = mockState.errors.join("\n");
    expect(reported).toContain('"Someone Else"');
    expect(reported).toContain('"Test Party"');
    expect(reported).toContain("so your partner would refuse it");
  } finally {
    exitSpy.mockRestore();
  }
});

test.skipIf(process.platform === "win32")(
  "the commands printed for a missing key under --identity, followed in order, leave a key the run signs with",
  async () => {
    const argv = {
      ...(await signedExchangeRun("Someone Else")),
      identity: "Run Name",
    } as Arguments;
    const identityFile = path.join(dir, "signing-identity.json");
    fs.rmSync(identityFile);
    vi.mocked(runProtocol).mockReset();
    vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
    const exitSpy = captureProcessExit();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await expect(handler(argv)).rejects.toThrow("exit:64");
      const words = printedCommandWords(mockState.errors.join("\n"));
      mockState.warnings.length = 0;
      await buildCli(words).parseAsync();
      const warned = mockState.warnings.join("\n");
      expect(warned).toContain(
        'the new signing key is for "Run Name", but linkage_terms.identity ' +
          "in the config is \"Test Party\". Give each 'alcove exchange' " +
          "--identity with the key's name, or set linkage_terms.identity to " +
          "it. A run that does neither is refused.",
      );
      expect(warned).not.toContain("alcove signing fingerprint");
      await handler(argv);
    } finally {
      logSpy.mockRestore();
      exitSpy.mockRestore();
    }
    expect(runProtocol).toHaveBeenCalledOnce();
    expect(
      (await loadSigningIdentity(identityFile))?.certificate.identity,
    ).toBe("Run Name");
  },
);

test.skipIf(process.platform === "win32").each([
  ["a name over 256 characters", `Run Name ${"n".repeat(700)}`],
  ["a name beginning with a dash", "-Dash Name"],
])(
  "the command printed under --identity makes a key for %s, and the next run signs with it",
  async (_label, identity) => {
    const argv = {
      ...(await signedExchangeRun("Someone Else")),
      identity,
    } as Arguments;
    vi.mocked(runProtocol).mockReset();
    vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
    const exitSpy = captureProcessExit();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await expect(handler(argv)).rejects.toThrow("exit:64");
      await buildCli(
        printedCommandWords(mockState.errors.join("\n")),
      ).parseAsync();
      await handler(argv);
    } finally {
      logSpy.mockRestore();
      exitSpy.mockRestore();
    }
    expect(runProtocol).toHaveBeenCalledOnce();
    expect(
      (await loadSigningIdentity(path.join(dir, "signing-identity.json")))
        ?.certificate.identity,
    ).toBe(identity);
  },
);

test.each([
  ["names another file", true],
  ["names none", false],
])(
  "a key made for --identity at an --identity-file, where the configuration %s, signs once the warning is followed",
  async (_label, configurationNamesOne) => {
    const argv = {
      ...(await signedExchangeRun("Test Party")),
      identity: "Run Name",
    } as Arguments;
    const configHome = fs.mkdtempSync(path.join(dir, "config-home-"));
    if (!configurationNamesOne)
      fs.writeFileSync(
        configFile,
        YAML.stringify({
          ...minimalFiledropConfig,
          signing: { mode: "certificate" },
        }),
      );
    const made = path.join(dir, "new key.json");
    const makeKey = (...extra: string[]) =>
      buildCli([
        "signing",
        "fingerprint",
        `--config-file=${configFile}`,
        `--identity-file=${made}`,
        "--identity=Run Name",
        ...extra,
      ]).parseAsync();
    const nameFile = `Set signing.identity_file to ${made}, so that a run uses this key. Give each 'alcove exchange' --identity with the key's name`;
    vi.mocked(runProtocol).mockReset();
    vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
    const exitSpy = captureProcessExit();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await withConfigHome(configHome, async () => {
        await makeKey();
        expect(mockState.warnings.join("\n")).toContain(nameFile);
        await buildCli([
          "config",
          "set",
          `--config-file=${configFile}`,
          `signing.identity_file=${made}`,
        ]).parseAsync();
        await handler(argv);
        mockState.warnings.length = 0;
        await makeKey("--force");
        const again = mockState.warnings.join("\n");
        expect(again).toContain('the new signing key is for "Run Name"');
        expect(again).not.toContain("Set signing.identity_file");
      });
    } finally {
      logSpy.mockRestore();
      exitSpy.mockRestore();
    }
    expect(runProtocol).toHaveBeenCalledOnce();
    expect(vi.mocked(runProtocol).mock.calls[0]?.[0].signing).toMatchObject({
      identityFilePath: made,
      signer: { certificate: { identity: "Run Name" } },
    });
  },
);

test.skipIf(process.platform === "win32")(
  "the command printed for a key of another name replaces the key the configuration names, and the next run signs with it",
  async () => {
    const argv = await signedExchangeRun("Someone Else");
    const identityFile = path.join(dir, "signing-identity.json");
    const configHome = fs.mkdtempSync(path.join(dir, "config home "));
    vi.mocked(runProtocol).mockReset();
    vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
    const exitSpy = captureProcessExit();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await withConfigHome(configHome, async () => {
        await expect(handler(argv)).rejects.toThrow("exit:64");
        await buildCli(
          printedCommandWords(mockState.errors.join("\n")),
        ).parseAsync();
        await handler(argv);
      });
    } finally {
      logSpy.mockRestore();
      exitSpy.mockRestore();
    }
    const replaced = await loadSigningIdentity(identityFile);
    expect(replaced?.certificate.identity).toBe("Test Party");
    expectNoSigningFolder(configHome);
    expect(runProtocol).toHaveBeenCalledOnce();
    expect(vi.mocked(runProtocol).mock.calls[0]?.[0].signing).toMatchObject({
      identityFilePath: identityFile,
      signer: { certificate: replaced?.certificate },
    });
  },
);

test.skipIf(process.platform === "win32")(
  "handler exits 64 on a Windows @path reference, before any write or connection",
  async () => {
    fs.writeFileSync(
      configFile,
      YAML.stringify({
        ...minimalSFTPConfig,
        connection: {
          channel: "sftp",
          server: {
            host: "sftp.example.org",
            username: "alice",
            password: "@C:\\secrets\\pw",
          },
        },
      }),
    );
    saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
    const input = path.join(dir, "in.csv");
    fs.writeFileSync(input, "ssn\n123456789\n");
    const before = fs.readdirSync(dir).sort();
    const keyBefore = fs.readFileSync(keyFile, "utf8");
    vi.mocked(runProtocol).mockReset();
    const exitSpy = captureProcessExit();
    try {
      await expect(
        handler({
          _: [],
          $0: "alcove",
          input,
          "config-file": configFile,
          "key-file": keyFile,
          "log-level": "silent",
        } as unknown as Arguments),
      ).rejects.toThrow("exit:64");
      expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
      expect(mockState.errors.join("\n")).toContain(
        `connection.server.password in ${configFile} is written ` +
          "@C:\\secrets\\pw, which reads as a Windows drive path",
      );
      expect(fs.readdirSync(dir).sort()).toEqual(before);
      expect(fs.readFileSync(keyFile, "utf8")).toBe(keyBefore);
    } finally {
      exitSpy.mockRestore();
    }
  },
);

test("handler runs the exchange when the signing identity matches the terms identity", async () => {
  const argv = await signedExchangeRun("Test Party");
  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
  await handler(argv);
  expect(
    mockState.errors.some((m) => m.includes("linkage_terms.identity")),
  ).toBe(false);
  expect(runProtocol).toHaveBeenCalledOnce();
});

test("handler compares the signing identity against --identity when it is given", async () => {
  // --identity replaces the config's terms identity for the run, so it is the
  // value the partner will verify the certificate against -- and therefore the
  // one a certificate matching the CONFIG's label now diverges from.
  const argv = await signedExchangeRun("Test Party");
  vi.mocked(runProtocol).mockReset();
  const exitSpy = captureProcessExit();
  try {
    await expect(
      handler({ ...argv, identity: "Overridden Party" } as Arguments),
    ).rejects.toThrow("exit:64");
    const reported = mockState.errors.join("\n");
    expect(reported).toContain(
      "signing key is bound to a name other than the one --identity gives, " +
        "so your partner would refuse it. Run this " +
        "command again without --identity: the key is for the name in " +
        'linkage_terms.identity. The signing key is bound to "Test Party"; ' +
        '--identity is "Overridden Party".',
    );
    expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
  } finally {
    exitSpy.mockRestore();
  }
});

test("handler refuses a signing key for neither name with the steps for --identity", async () => {
  const argv = await signedExchangeRun("Someone Else");
  vi.mocked(runProtocol).mockReset();
  const exitSpy = captureProcessExit();
  try {
    await expect(
      handler({ ...argv, identity: "Overridden Party" } as Arguments),
    ).rejects.toThrow("exit:64");
    const reported = mockState.errors.join("\n");
    expect(reported).toContain(
      "Run this command again with --identity giving the name the key is " +
        "bound to, or create a key for the name --identity gives with the " +
        "command below;",
    );
    expect(reported).toContain(
      `--force --identity=${pathAsShellWord("Overridden Party")}`,
    );
    expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
  } finally {
    exitSpy.mockRestore();
  }
  vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
  await handler({ ...argv, identity: "Someone Else" } as Arguments);
  expect(runProtocol).toHaveBeenCalledOnce();
});

test("handler takes the run's identity from the configuration", async () => {
  // The label is the config's when it has one; an empty string is refused by
  // the schema (see the empty-identity config case above) rather than reaching
  // here, and no lookup stands behind either -- partyIdentity.test.ts pins that
  // across the whole CLI source.
  fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
  saveKeyFile(keyFile, {
    sharedSecret: TOKEN_A,
    expires: new Date(Date.now() + 365 * 86_400_000).toISOString(),
  });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");
  vi.mocked(prepareForExchange).mockClear();
  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
  await handler({
    _: [],
    $0: "alcove",
    input,
    "config-file": configFile,
    "key-file": keyFile,
    "log-level": "silent",
  } as unknown as Arguments);
  expect(vi.mocked(prepareForExchange).mock.calls[0][1]).toBe("Test Party");
});

test("handler exits 64 on an --identity still holding the init placeholder", async () => {
  // The optional-identity path refuses this one value rather than reading it as
  // a label or dropping it to absence, and the refusal is a local usage fault:
  // exit 64, decided before the protocol runs, not the top-level printer's 1.
  fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
  saveKeyFile(keyFile, {
    sharedSecret: TOKEN_A,
    expires: new Date(Date.now() + 365 * 86_400_000).toISOString(),
  });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");
  vi.mocked(runProtocol).mockReset();
  const exitSpy = captureProcessExit();
  try {
    await expect(
      handler({
        _: [],
        $0: "alcove",
        input,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
        identity: PLACEHOLDER_IDENTITY,
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    expect(runProtocol).not.toHaveBeenCalled();
  } finally {
    exitSpy.mockRestore();
  }
});

test("handler runs a configuration with no identity, sending none", async () => {
  // `linkage_terms.identity` is optional, so a configuration that names this
  // party nothing runs -- the terms have no identity rather than a label the
  // operator never chose, and nothing is read off the account Alcove runs as.
  const { identity: _dropped, ...unnamedTerms } = minimalLinkageTerms;
  fs.writeFileSync(
    configFile,
    YAML.stringify({ ...minimalFiledropConfig, linkageTerms: unnamedTerms }),
  );
  saveKeyFile(keyFile, {
    sharedSecret: TOKEN_A,
    expires: new Date(Date.now() + 365 * 86_400_000).toISOString(),
  });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");
  vi.mocked(prepareForExchange).mockClear();
  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
  await handler({
    _: [],
    $0: "alcove",
    input,
    "config-file": configFile,
    "key-file": keyFile,
    "log-level": "silent",
  } as unknown as Arguments);
  expect(vi.mocked(prepareForExchange).mock.calls[0][1]).toBeUndefined();
});

test("handler trims a supplied --identity before using it", async () => {
  fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
  saveKeyFile(keyFile, {
    sharedSecret: TOKEN_A,
    expires: new Date(Date.now() + 365 * 86_400_000).toISOString(),
  });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");
  vi.mocked(prepareForExchange).mockClear();
  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
  await handler({
    _: [],
    $0: "alcove",
    input,
    "config-file": configFile,
    "key-file": keyFile,
    "log-level": "silent",
    identity: " Agency A ",
  } as unknown as Arguments);
  expect(vi.mocked(prepareForExchange).mock.calls[0][1]).toBe("Agency A");
});

// --- handler: --invitation provisioning --------------------------------------
// The full decode/write path is unit-tested in keyFile.test.ts; these cover the
// handler wiring.

// A 43-char base64url secret distinct from TOKEN_A/TOKEN_B, to prove the
// provisioned key has the invitation's secret.
const INVITE_SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAg";

// The terms the configurations below state, so the invitation is the one a
// web-composed configuration came from; a webrtc one states the inviting
// side's role to match.
const INVITED_TERMS = {
  ...minimalLinkageTerms,
  linkageStrategy: "cascade",
} as LinkageTerms;

function inviteToken(expires?: string): InvitationToken {
  return {
    version: "1",
    linkageTerms: INVITED_TERMS,
    sharedSecret: INVITE_SECRET,
    expires,
  };
}

test("handler: --invitation provisions the key file when none exists and the exchange proceeds", async () => {
  // No key file at the key path: provisioning writes the composing party's copy
  // (secret and expiry) and the exchange reaches runProtocol, which is mocked to
  // resolve. The written key must have the invitation's secret and expiry.
  const expires = new Date(Date.now() + 3_600_000).toISOString();
  const encoded = await encodeInvitation(inviteToken(expires));
  fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");
  expect(fs.existsSync(keyFile)).toBe(false);

  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
  const exitSpy = captureProcessExit();
  try {
    await handler({
      _: [],
      $0: "alcove",
      input,
      "config-file": configFile,
      "key-file": keyFile,
      invitation: encoded,
      "log-level": "silent",
    } as unknown as Arguments);
    expect(exitSpy).not.toHaveBeenCalled();
    expect(vi.mocked(runProtocol)).toHaveBeenCalledTimes(1);
    const key = loadKeyFile(keyFile);
    expect(key?.sharedSecret).toBe(INVITE_SECRET);
    expect(key?.expires).toBe(expires);
    expect(mockState.infos).toContain(
      `saved the key from the invitation to the key file at ${keyFile}`,
    );
  } finally {
    exitSpy.mockRestore();
  }
});

test("handler: a retry of --invitation over the key it saved runs from the stored key and configuration, writing nothing", async () => {
  const encoded = await encodeInvitation(inviteToken());
  fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
  // The key a failed first run left past its rotation: the next secret, the
  // invitation's verifier in the history, and the invitation it came from.
  const verifier = await deriveHistoryVerifier(INVITE_SECRET);
  saveKeyFile(keyFile, {
    sharedSecret: TOKEN_A,
    rotationHistory: [{ verifier }],
    invitationVerifier: verifier,
  });
  const stored = fs.readFileSync(keyFile, "utf8");
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");

  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockImplementationOnce(async () => {
    expect(fs.readFileSync(keyFile, "utf8")).toBe(stored);
    return { outcome: "completed" };
  });
  vi.mocked(saveInvitedKeyFile).mockClear();
  const exitSpy = captureProcessExit();
  try {
    await handler({
      _: [],
      $0: "alcove",
      input,
      "config-file": configFile,
      "key-file": keyFile,
      invitation: encoded,
      "log-level": "silent",
    } as unknown as Arguments);
    expect(exitSpy).not.toHaveBeenCalled();
    expect(vi.mocked(saveInvitedKeyFile)).not.toHaveBeenCalled();
    const { auth } = vi.mocked(runProtocol).mock.calls[0][0];
    expect(auth?.sharedSecret).toBe(TOKEN_A);
    expect(auth?.invitationVerifier).toBe(verifier);
    expect(auth?.keyFileWrittenThisRun).toBeUndefined();
    expect(
      mockState.infos.filter((line) => line.includes("this invitation")),
    ).toEqual([
      `using the key already saved in the key file at ${keyFile}, which ` +
        "came from this invitation, rather than writing it again",
    ]);
    expect(
      mockState.infos.some((line) => line.startsWith("saved the key")),
    ).toBe(false);
  } finally {
    exitSpy.mockRestore();
  }
});

test("handler: an --invitation given as typed gets the command-line notice naming its @path form, and an @path one none", async () => {
  fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");
  const encoded = await encodeInvitation(inviteToken());
  const invitationFile = path.join(dir, "invitation.txt");
  fs.writeFileSync(invitationFile, encoded);
  const notices = async (invitation: string): Promise<string[]> => {
    fs.rmSync(keyFile, { force: true });
    mockState.warnings.length = 0;
    vi.mocked(runProtocol).mockReset();
    vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
    const exitSpy = captureProcessExit();
    try {
      await handler({
        _: [],
        $0: "alcove",
        input,
        "config-file": configFile,
        "key-file": keyFile,
        invitation,
        "log-level": "silent",
      } as unknown as Arguments);
      expect(exitSpy).not.toHaveBeenCalled();
    } finally {
      exitSpy.mockRestore();
    }
    return mockState.warnings.filter((m) =>
      m.startsWith("the command line holds"),
    );
  };

  expect(await notices(encoded)).toEqual([
    "the command line holds a credential as typed in --invitation, which " +
      "other users of this machine can see while the command runs and your " +
      "shell may keep in its history. Put each value in a file of its own " +
      'and pass its path with a leading @, e.g. --invitation "@invitation.txt".',
  ]);
  expect(await notices(`@${invitationFile}`)).toEqual([]);
});

test("handler: only an --invitation run tells the run its key file was written by this invocation", async () => {
  fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");
  const runWith = async (extra: Record<string, unknown>) => {
    vi.mocked(runProtocol).mockReset();
    vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
    await handler({
      _: [],
      $0: "alcove",
      input,
      "config-file": configFile,
      "key-file": keyFile,
      "log-level": "silent",
      ...extra,
    } as unknown as Arguments);
    return vi.mocked(runProtocol).mock.calls[0][0].auth;
  };

  const invited = await runWith({
    invitation: await encodeInvitation(inviteToken()),
  });
  expect(invited?.keyFileWrittenThisRun).toBe(true);

  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const existing = await runWith({});
  expect(existing?.keyFileWrittenThisRun).toBeUndefined();
});

test("handler: --invitation errors (exit 64) over a key file that records no invitation and leaves it untouched", async () => {
  // A key file this run cannot tie to the invitation is a usage error, never
  // an overwrite. runProtocol must not run.
  const encoded = await encodeInvitation(inviteToken());
  fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
  const existing = JSON.stringify({ sharedSecret: TOKEN_A }) + "\n";
  fs.writeFileSync(keyFile, existing);
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");

  vi.mocked(runProtocol).mockReset();
  const exitSpy = captureProcessExit();
  try {
    await expect(
      handler({
        _: [],
        $0: "alcove",
        input,
        "config-file": configFile,
        "key-file": keyFile,
        invitation: encoded,
        "log-level": "silent",
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
    // The pre-existing key file is byte-for-byte unchanged.
    expect(fs.readFileSync(keyFile, "utf8")).toBe(existing);
  } finally {
    exitSpy.mockRestore();
  }
});

test("handler: --invitation with a malformed code fails closed (exit 64), writing no key file", async () => {
  fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");

  vi.mocked(runProtocol).mockReset();
  const exitSpy = captureProcessExit();
  try {
    await expect(
      handler({
        _: [],
        $0: "alcove",
        input,
        "config-file": configFile,
        "key-file": keyFile,
        invitation: "not-a-valid-invitation",
        "log-level": "silent",
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
    expect(fs.existsSync(keyFile)).toBe(false);
  } finally {
    exitSpy.mockRestore();
  }
});

const WEBRTC_SERVER = { host: "peers.example.org" };

/** Write `config` as the run's configuration. */
function seedConfig(config: Record<string, unknown>): () => void {
  return () => fs.writeFileSync(configFile, YAML.stringify(config));
}

// `says` is a fixed part of the refusal, so a row refused by something other
// than its own check fails.
const LOCALLY_REFUSED_RUNS: Array<{
  name: string;
  seed: () => void;
  says: string;
  input?: string;
}> = [
  ...[
    "outbound_payload_consent",
    "disclosed_payload_columns",
    "expected_payload_columns",
  ].map((key) => ({
    name: `holding ${key}`,
    seed: seedConfig({ ...minimalFiledropConfig, [key]: ["notes"] }),
    says: `Unrecognized key: "${key}"`,
  })),
  {
    name: "that does not exist",
    seed: () => undefined,
    says: "does not exist. If your partner sent you an invitation",
  },
  {
    name: "that is not YAML",
    seed: () => fs.writeFileSync(configFile, "connection: [unclosed\n"),
    says: "could not be parsed as YAML",
  },
  {
    name: "with no linkage_terms",
    seed: seedConfig({ connection: minimalFiledropConfig.connection }),
    says: "is not a valid exchange spec",
  },
  {
    name: "with a placeholder SSH username",
    seed: seedConfig(placeholderUsernameConfig),
    says: "The SFTP username is still REPLACE_WITH_SSH_USERNAME.",
  },
  {
    name: "that signs receipts with no signing identity at its default location",
    seed: seedConfig({
      ...minimalFiledropConfig,
      signing: { mode: "certificate" },
    }),
    says: "no signing key was found at",
  },
  {
    name: "with a placeholder identity",
    seed: seedConfig({
      ...minimalFiledropConfig,
      linkageTerms: {
        ...minimalLinkageTerms,
        identity: "REPLACE_WITH_YOUR_IDENTITY",
      },
    }),
    says: "placeholder as linkage_terms.identity",
  },
  {
    name: "whose signing mode is session-derived",
    seed: seedConfig({
      ...minimalFiledropConfig,
      signing: { mode: "session-derived" },
    }),
    says: 'signing.mode: Invalid option: expected one of "none"|"certificate"',
  },
  {
    name: "whose standardization names an undeclared linkage field",
    seed: seedConfig({
      ...minimalFiledropConfig,
      standardization: [{ output: "dob", input: "ssn" }],
    }),
    says: "standardization.0.output: standardization output",
  },
  {
    name: "whose input file does not exist",
    seed: seedConfig(minimalFiledropConfig),
    says: "missing.csv",
    input: "missing.csv",
  },
  {
    name: "whose webrtc connection has no role",
    seed: seedConfig({
      connection: { channel: "webrtc", server: WEBRTC_SERVER },
      linkageTerms: minimalLinkageTerms,
    }),
    says: "this webrtc connection has no `role`",
  },
  {
    name: "whose webrtc server port is not dialable",
    seed: seedConfig({
      connection: {
        channel: "webrtc",
        role: "inviter",
        server: { ...WEBRTC_SERVER, port: 0 },
      },
      linkageTerms: minimalLinkageTerms,
    }),
    says: "server port (0) is not a dialable port",
  },
  {
    name: "whose webrtc server path could move the signaling socket",
    seed: seedConfig({
      connection: {
        channel: "webrtc",
        role: "inviter",
        server: { ...WEBRTC_SERVER, path: "@evil.example.org/" },
      },
      linkageTerms: minimalLinkageTerms,
    }),
    says: "server `path` could move the signaling socket",
  },
  {
    name: "whose webrtc connection states the retired ice_provision",
    seed: seedConfig({
      connection: {
        channel: "webrtc",
        role: "inviter",
        server: WEBRTC_SERVER,
        ice_provision: { host: "ice.example.org" },
      },
      linkageTerms: minimalLinkageTerms,
    }),
    says: "a webrtc connection has no key ice_provision",
  },
  {
    name: "whose server.provision cannot form its wake call",
    seed: seedConfig({
      connection: {
        ...minimalSFTPConfig.connection,
        server: {
          ...minimalSFTPConfig.connection.server,
          provision: {
            host: "wake.example.org",
            auth: { bearer: "two words" },
          },
        },
      },
      linkageTerms: minimalLinkageTerms,
    }),
    says: "connection.server.provision.auth.bearer is empty or holds a space",
  },
];

test.each(LOCALLY_REFUSED_RUNS)(
  "handler: --invitation on a configuration $name exits as the run without it does and writes no key file",
  async ({ seed, says, input: inputName }) => {
    const input = path.join(dir, inputName ?? "in.csv");
    if (inputName === undefined) fs.writeFileSync(input, "ssn\n123456789\n");
    seed();
    const argv = {
      _: [],
      $0: "alcove",
      input,
      "config-file": configFile,
      "key-file": keyFile,
      "log-level": "silent",
    } as unknown as Arguments;
    const fetch = stubProvisionFetch(200);

    vi.mocked(runProtocol).mockReset();
    vi.mocked(saveInvitedKeyFile).mockClear();
    const exitSpy = captureProcessExit();
    try {
      saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
      await expect(handler(argv)).rejects.toThrow(/^exit:/);
      fs.rmSync(keyFile);
      const [withoutInvitationCode] = exitSpy.mock.calls[0];
      const withoutInvitation = mockState.errors.join("\n");
      expect(withoutInvitation).toContain(says);
      exitSpy.mockClear();
      mockState.errors.length = 0;

      await expect(
        handler({
          ...argv,
          invitation: await encodeInvitation(inviteToken()),
        } as Arguments),
      ).rejects.toThrow(`exit:${withoutInvitationCode}`);
      expect(exitSpy).toHaveBeenCalledExactlyOnceWith(withoutInvitationCode);
      expect(mockState.errors.join("\n")).toBe(withoutInvitation);
      expect(vi.mocked(saveInvitedKeyFile)).not.toHaveBeenCalled();
      expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      expect(fs.existsSync(keyFile)).toBe(false);
    } finally {
      exitSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  },
);

test("handler: --invitation writes the key file owner-only, after every local check and before the wake call", async () => {
  const expires = new Date(Date.now() + 3_600_000).toISOString();
  const argv = provisionedRun(minimalSFTPConfig.connection);
  fs.rmSync(keyFile);
  let atWake: { mode: number; key: unknown } | undefined;
  const fetch = vi.fn(async () => {
    atWake = {
      mode: fs.statSync(keyFile).mode & 0o777,
      key: loadKeyFile(keyFile),
    };
    return new Response(null, { status: 200 });
  });
  vi.stubGlobal("fetch", fetch);
  vi.mocked(preflightRun).mockClear();
  vi.mocked(assertHostKeyTrustCanBeEstablished).mockClear();
  vi.mocked(saveInvitedKeyFile).mockClear();
  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
  const exitSpy = captureProcessExit();
  try {
    await handler({
      ...argv,
      invitation: await encodeInvitation(inviteToken(expires)),
    } as Arguments);
    expect(exitSpy).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(atWake?.key).toEqual({
      sharedSecret: INVITE_SECRET,
      expires,
      invitationVerifier: await deriveHistoryVerifier(INVITE_SECRET),
    });
    if (process.platform !== "win32") expect(atWake?.mode).toBe(0o600);
    const [preflighted] = vi.mocked(preflightRun).mock.invocationCallOrder;
    const [hostKeyChecked] = vi.mocked(assertHostKeyTrustCanBeEstablished).mock
      .invocationCallOrder;
    const [saved] = vi.mocked(saveInvitedKeyFile).mock.invocationCallOrder;
    const [woke] = fetch.mock.invocationCallOrder;
    expect(preflighted).toBeLessThan(saved);
    expect(hostKeyChecked).toBeLessThan(saved);
    expect(saved).toBeLessThan(woke);
  } finally {
    exitSpy.mockRestore();
    vi.unstubAllGlobals();
  }
});

test("handler: without --invitation, a missing key file is refused ahead of a signing fault", async () => {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...minimalFiledropConfig,
      signing: { mode: "certificate" },
    }),
  );
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");
  await expectExchangeExit(
    {
      _: [],
      $0: "alcove",
      input,
      "config-file": configFile,
      "key-file": keyFile,
      "log-level": "silent",
    } as unknown as Arguments,
    64,
  );
  const reported = mockState.errors.join("\n");
  expect(reported).toContain(
    `There is no file at ${keyFile}.\nIf your key file is elsewhere, name it with --key-file; `,
  );
  expect(reported).not.toContain("names no signing key");
});

test("handler: --invitation --event-stream on a webrtc config with no role ends the stream with the refusal and writes no key file", async () => {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection: { channel: "webrtc", server: WEBRTC_SERVER },
      linkageTerms: minimalLinkageTerms,
    }),
  );
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");
  const invitation = await encodeInvitation(inviteToken());
  const { lines } = await captureFd3(() =>
    expectExchangeExit(
      {
        _: [],
        $0: "alcove",
        input,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
        "event-stream": true,
        invitation,
      } as unknown as Arguments,
      64,
    ),
  );
  expect(lines.at(-1)).toMatchObject({
    type: "error",
    category: "exchange",
    message: expect.stringContaining("this webrtc connection has no `role`"),
  });
  expect(fs.existsSync(keyFile)).toBe(false);
});

test("handler: --event-stream on a config with a duplicate credential key names its position on stderr and in the event, never the credential", async () => {
  const SECRET = "S3cr3tSFTPPassw0rd";
  fs.writeFileSync(
    configFile,
    `connection:\n  channel: sftp\n  server:\n    password: ${SECRET}\n    password: ${SECRET}\n`,
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");
  const position =
    "could not be parsed as YAML: a duplicate key at line 5, column 5";
  const { lines } = await captureFd3(() =>
    expectExchangeExit(
      {
        _: [],
        $0: "alcove",
        input,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
        "event-stream": true,
      } as unknown as Arguments,
      64,
    ),
  );
  expect(lines.at(-1)).toMatchObject({
    type: "error",
    category: "config",
    message: expect.stringContaining(position),
  });
  expect(JSON.stringify(lines)).not.toContain(SECRET);
  const reported = mockState.errors.join("\n");
  expect(reported).toContain(position);
  expect(reported).not.toContain(SECRET);
});

// --- handler: the exit code each error boundary reports ----------------------
// Each boundary below routes its caught error through the one exitCodeForError
// (src/util/exit.ts): one error per class it distinguishes, planted at the
// module call the boundary wraps, against the code the table in
// docs/WHEN_A_RUN_FAILS.md states. The other commands' boundaries:
// exitBoundaryMapping.test.ts. These say what a boundary reports for an error
// that reaches it, and nothing about which classes can reach it.

/** Run the handler, asserting it exits with `code` and never reaches the
 * exchange. */
async function expectExchangeExit(
  argv: Arguments,
  code: number,
): Promise<void> {
  vi.mocked(runProtocol).mockReset();
  const exitSpy = captureProcessExit();
  try {
    await expect(handler(argv)).rejects.toThrow(`exit:${code}`);
    expect(exitSpy).toHaveBeenCalledExactlyOnceWith(code);
    expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
  } finally {
    exitSpy.mockRestore();
  }
}

/** Seed a filedrop config, a live key file, and an input file, and return the
 * argv a run of them takes. */
function filedropRun(): Arguments {
  fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
  saveKeyFile(keyFile, {
    sharedSecret: TOKEN_A,
    expires: new Date(Date.now() + 365 * 86_400_000).toISOString(),
  });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");
  return {
    _: [],
    $0: "alcove",
    input,
    "config-file": configFile,
    "key-file": keyFile,
    "log-level": "silent",
  } as unknown as Arguments;
}

test.each(ERROR_CLASS_EXIT_CODES)(
  "handler: --invitation provisioning exits $code on $planted",
  async ({ plant, code }) => {
    fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
    const input = path.join(dir, "in.csv");
    fs.writeFileSync(input, "ssn\n123456789\n");
    vi.mocked(keyFileFromInvitation).mockRejectedValueOnce(plant());
    await expectExchangeExit(
      {
        _: [],
        $0: "alcove",
        input,
        "config-file": configFile,
        "key-file": keyFile,
        invitation: await encodeInvitation(inviteToken()),
        "log-level": "silent",
      } as unknown as Arguments,
      code,
    );
  },
);

test.each(ERROR_CLASS_EXIT_CODES)(
  "handler: the invited key file's write exits $code on $planted",
  async ({ plant, code }) => {
    fs.writeFileSync(configFile, YAML.stringify(minimalFiledropConfig));
    const input = path.join(dir, "in.csv");
    fs.writeFileSync(input, "ssn\n123456789\n");
    vi.mocked(saveInvitedKeyFile).mockImplementationOnce(() => {
      throw plant();
    });
    await expectExchangeExit(
      {
        _: [],
        $0: "alcove",
        input,
        "config-file": configFile,
        "key-file": keyFile,
        invitation: await encodeInvitation(inviteToken()),
        "log-level": "silent",
      } as unknown as Arguments,
      code,
    );
  },
);

test.each(ERROR_CLASS_EXIT_CODES)(
  "handler: the signing-identity load exits $code on $planted",
  async ({ plant, code }) => {
    const argv = await signedExchangeRun("Test Party");
    vi.mocked(loadSigningIdentity).mockRejectedValueOnce(plant());
    await expectExchangeExit(argv, code);
  },
);

test.each(ERROR_CLASS_EXIT_CODES)(
  "handler: the host-key trust step exits $code on $planted",
  async ({ plant, code }) => {
    const argv = filedropRun();
    vi.mocked(establishHostKeyTrust).mockRejectedValueOnce(plant());
    await expectExchangeExit(argv, code);
  },
);

// --- handler: prepare-time guards precede the credential-bearing connect -----

test("handler: the prepare-time guard completes before runProtocol on an sftp config", async () => {
  // The disclosure property the docs state is that every prepare-time guard
  // settles before the run that holds credentials, terms, and data -- that is
  // runProtocol, not the first connection. An sftp config keeps the unpinned
  // first-use host-key path live (stubbed above), which is exactly the shape
  // where a probe can open a socket ahead of the guard, so pin the ordering
  // here rather than over a filedrop config where nothing connects early.
  fs.writeFileSync(configFile, YAML.stringify(minimalSFTPConfig));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");

  vi.mocked(prepareForExchange).mockClear();
  vi.mocked(establishHostKeyTrust).mockClear();
  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
  const exitSpy = captureProcessExit();
  try {
    await handler({
      _: [],
      $0: "alcove",
      input,
      "config-file": configFile,
      "key-file": keyFile,
      "log-level": "silent",
    } as unknown as Arguments);
    expect(exitSpy).not.toHaveBeenCalled();
    // Not an ordering assertion: it establishes that this config took the
    // host-key path at all, so the test is not silently a filedrop equivalent.
    expect(vi.mocked(establishHostKeyTrust)).toHaveBeenCalled();
    // Vitest stamps every mock call with a run-wide sequence number, which is
    // what orders calls on two separate mocks against each other.
    const [guarded] = vi.mocked(prepareForExchange).mock.invocationCallOrder;
    const [ran] = vi.mocked(runProtocol).mock.invocationCallOrder;
    expect(guarded).toBeLessThan(ran);
  } finally {
    exitSpy.mockRestore();
  }
});

/** A signing identity on disk bound to `bound`, for a certificate-mode config
 * whose subject is some other gate: the handler refuses a block naming no
 * identity file from the parsed config alone, ahead of everything in
 * prepareForExchange, so a run meant to reach a gate inside it has to name one. */
async function seedSigningIdentity(bound: string): Promise<string> {
  const identityFile = path.join(dir, "signing-identity.json");
  saveSigningIdentity(identityFile, await generateSigningIdentity(bound));
  return identityFile;
}

test("handler: certificate mode with no partner pin runs as a first contact", async () => {
  // An authenticated exchange presents and reads a certificate at the terms
  // exchange, so a config with no pin on file is a first authenticated contact
  // rather than an unrunnable one: the handler prepares it and runs it, and the
  // pin is adopted inside the run. This drives the REAL prepare rather than the
  // top-of-file stub, so the prepare step's own certificate-mode refusals run.
  // It is also the passing side of the writability pre-flight below: the
  // configuration sits in a writable directory, so the run that will adopt a
  // pin is handed the file it will record it into.
  const actual = await vi.importActual<
    typeof import("@alcove/exchange/exchange")
  >("@alcove/exchange/exchange");
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...minimalSFTPConfig,
      signing: {
        mode: "certificate",
        identityFile: await seedSigningIdentity("Test Party"),
      },
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n223456789\n");

  vi.mocked(prepareForExchange).mockImplementationOnce(
    actual.prepareForExchange,
  );
  vi.mocked(runProtocol).mockReset();
  await handler({
    _: [],
    $0: "alcove",
    input,
    "config-file": configFile,
    "key-file": keyFile,
    "log-level": "silent",
    identity: "Test Party",
  } as unknown as Arguments);
  expect(vi.mocked(runProtocol)).toHaveBeenCalledTimes(1);
  // The run is given the configuration file it was invoked with, which is the
  // only file a freshly adopted pin is ever written into, and no pin of its own.
  const [params] = vi.mocked(runProtocol).mock.calls[0];
  expect(params.signing?.configPath).toBe(configFile);
  expect(params.signing?.partnerFingerprint).toBeUndefined();
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "handler: a first contact into a read-only configuration file exits 64 before connecting (skipped where a file cannot be made read-only for its owner)",
  async () => {
    // The pin's write declines a file this user may not write, even in a
    // writable directory, so the run is refused before it connects.
    fs.writeFileSync(
      configFile,
      YAML.stringify({
        ...minimalSFTPConfig,
        signing: {
          mode: "certificate",
          identityFile: await seedSigningIdentity("Test Party"),
        },
      }),
    );
    fs.chmodSync(configFile, 0o444);
    saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
    const input = path.join(dir, "in.csv");
    fs.writeFileSync(input, "ssn\n123456789\n");

    vi.mocked(runProtocol).mockReset();
    vi.mocked(establishHostKeyTrust).mockClear();
    const exitSpy = captureProcessExit();
    try {
      await expect(
        handler({
          _: [],
          $0: "alcove",
          input,
          "config-file": configFile,
          "key-file": keyFile,
          "log-level": "silent",
          identity: "Test Party",
        } as unknown as Arguments),
      ).rejects.toThrow("exit:64");
      expect(vi.mocked(establishHostKeyTrust)).not.toHaveBeenCalled();
      expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
      expect(mockState.errors.join("\n")).toContain(configFile);
    } finally {
      exitSpy.mockRestore();
      fs.chmodSync(configFile, 0o644);
    }
  },
);

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "handler: a first contact into an unwritable configuration exits 64 before connecting (skipped where a directory cannot be made read-only for its owner)",
  async () => {
    // The deployment shape is the read-only configuration mount: without this
    // refusal the run connects, spends the SFTP credential, presents its terms
    // and certificate, and only then dies at the adoption write. Held ahead of
    // the host-key probe, which is the first step to open a transport.
    const readOnlyDir = path.join(dir, "readonly");
    fs.mkdirSync(readOnlyDir);
    const readOnlyConfig = path.join(readOnlyDir, "alcove.yaml");
    fs.writeFileSync(
      readOnlyConfig,
      YAML.stringify({
        ...minimalSFTPConfig,
        signing: {
          mode: "certificate",
          identityFile: await seedSigningIdentity("Test Party"),
        },
      }),
    );
    fs.chmodSync(readOnlyDir, 0o555);
    saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
    const input = path.join(dir, "in.csv");
    fs.writeFileSync(input, "ssn\n123456789\n");

    vi.mocked(runProtocol).mockReset();
    vi.mocked(establishHostKeyTrust).mockClear();
    const exitSpy = captureProcessExit();
    try {
      await expect(
        handler({
          _: [],
          $0: "alcove",
          input,
          "config-file": readOnlyConfig,
          "key-file": keyFile,
          "log-level": "silent",
          identity: "Test Party",
        } as unknown as Arguments),
      ).rejects.toThrow("exit:64");
      expect(vi.mocked(establishHostKeyTrust)).not.toHaveBeenCalled();
      expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
      const reported = mockState.errors.join("\n");
      expect(reported).toContain(readOnlyConfig);
      expect(reported).toContain("signing.partner_fingerprint");
      expect(reported).toContain(
        "set signing.partner_fingerprint in that file by hand",
      );
      expect(reported).toContain("mount the configuration writable");
    } finally {
      exitSpy.mockRestore();
      // Restore the mode so afterEach can remove the tmp dir.
      fs.chmodSync(readOnlyDir, 0o755);
    }
  },
);

test("handler: certificate mode with an unnamed party exits 64 before runProtocol", async () => {
  // The sibling of the pin gate above: the refusal is the library's alone
  // (assertCertificateModeNamesLocalParty, in prepareForExchange), so this
  // drives the REAL prepare, not the stub. `linkage_terms.identity` is
  // optional, so only the signing configuration makes the terms below
  // unrunnable -- the call site has to be reached ahead of the run that holds
  // credentials, terms, and data, and its remedy has to reach the operator as
  // exit 64.
  const actual = await vi.importActual<
    typeof import("@alcove/exchange/exchange")
  >("@alcove/exchange/exchange");
  const { identity: _named, ...unnamedTerms } = minimalLinkageTerms;
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...minimalSFTPConfig,
      linkageTerms: unnamedTerms,
      signing: {
        mode: "certificate",
        identityFile: await seedSigningIdentity("Test Party"),
        partnerFingerprint: PARTNER_FINGERPRINT,
      },
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");

  vi.mocked(prepareForExchange).mockImplementationOnce(
    actual.prepareForExchange,
  );
  vi.mocked(runProtocol).mockReset();
  const exitSpy = captureProcessExit();
  try {
    await expect(
      handler({
        _: [],
        $0: "alcove",
        input,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
    const reported = mockState.errors.join("\n");
    expect(reported).toContain("linkage_terms.identity");
    expect(reported).toContain("--identity");
  } finally {
    exitSpy.mockRestore();
  }
});

test("handler: an unnamed party that signs nothing runs unchanged", async () => {
  // The other half of the gate, and the property the optional identity exists
  // for: nothing is asked of an unnamed run that configures no receipt. Drives
  // the same real prepare, so the pass is the library's own and not the stub's.
  const actual = await vi.importActual<
    typeof import("@alcove/exchange/exchange")
  >("@alcove/exchange/exchange");
  const { identity: _named, ...unnamedTerms } = minimalLinkageTerms;
  fs.writeFileSync(
    configFile,
    YAML.stringify({ ...minimalSFTPConfig, linkageTerms: unnamedTerms }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n223456789\n");

  vi.mocked(prepareForExchange).mockImplementationOnce(
    actual.prepareForExchange,
  );
  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
  const exitSpy = captureProcessExit();
  try {
    await handler({
      _: [],
      $0: "alcove",
      input,
      "config-file": configFile,
      "key-file": keyFile,
      "log-level": "silent",
    } as unknown as Arguments);
    expect(exitSpy).not.toHaveBeenCalled();
    expect(vi.mocked(runProtocol)).toHaveBeenCalled();
  } finally {
    exitSpy.mockRestore();
  }
});

// --- handler: the local preparation precedes host-key trust ------------------
// An exchange refused from local inputs alone must not have connected to the
// server first: on an unpinned sftp config, the first-use host-key step is what
// would connect. Preparation (its linkage-satisfiability gate), signing
// resolution (a missing or mismatched identity file), and a config-only refusal
// (certificate mode naming no identity) must all run ahead of it -- the tests
// below pin only that STEP order.

/** Write the sftp config, key file, and CSV the two ordering checks drive the
 * handler over; the default CSV satisfies the config's lone ssn key. */
function writeSftpExchangeInputs(csv = "ssn\n123456789\n"): string {
  fs.writeFileSync(configFile, YAML.stringify(minimalSFTPConfig));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, csv);
  return input;
}

test("handler: dataset preparation runs before host-key trust", async () => {
  const input = writeSftpExchangeInputs();

  const steps: string[] = [];
  vi.mocked(establishHostKeyTrust).mockClear();
  vi.mocked(establishHostKeyTrust).mockImplementationOnce(() => {
    steps.push("host-key trust");
    return Promise.resolve();
  });
  const preparation = vi.mocked(prepareForExchange);
  const stubbedPreparation = preparation.getMockImplementation();
  preparation.mockImplementationOnce((...args) => {
    steps.push("preparation");
    return stubbedPreparation!(...args);
  });
  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
  const exitSpy = captureProcessExit();
  try {
    await handler({
      _: [],
      $0: "alcove",
      input,
      "config-file": configFile,
      "key-file": keyFile,
      "log-level": "silent",
    } as unknown as Arguments);
    expect(exitSpy).not.toHaveBeenCalled();
    // Both steps ran, and in this order: an assertion over one call alone would
    // read a silently skipped step as satisfied.
    expect(steps).toEqual(["preparation", "host-key trust"]);
  } finally {
    exitSpy.mockRestore();
  }
});

test("handler: an input that cannot satisfy the agreed terms exits 64 with no host-key probe", async () => {
  // The ordering above is a call order, which a handler that STARTED host-key
  // trust without awaiting it would satisfy just as well -- and then the probe
  // would have connected anyway. So the refusing case is driven too, over the
  // same unpinned sftp config: a CSV that can produce none of the terms' fields
  // must end the run at the refusal, exit 64, with the host-key step -- and so
  // the probe inside it -- never entered.
  const input = writeSftpExchangeInputs("first_name\nAda\n");

  vi.mocked(establishHostKeyTrust).mockClear();
  vi.mocked(runProtocol).mockReset();
  const exitSpy = captureProcessExit();
  try {
    await expect(
      handler({
        _: [],
        $0: "alcove",
        input,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    expect(mockState.errors.join("\n")).toContain(
      "this CSV has no column of type ssn for linkage field ssn, so the one",
    );
    expect(vi.mocked(establishHostKeyTrust)).not.toHaveBeenCalled();
    expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
  } finally {
    exitSpy.mockRestore();
  }
});

test("handler: a first round over the per-set maximum exits 64 with no host-key probe", async () => {
  // Over the same unpinned sftp config: the size check reads only the prepared
  // input, so its refusal ends the run with the host-key step -- and so the
  // probe that contacts the server and writes the pin -- never entered.
  const input = writeSftpExchangeInputs();

  vi.mocked(assertFirstRoundWithinSetMaximum).mockImplementationOnce(() => {
    throw new RoundSetLimitError(
      "first round too large for one file",
      "over-set-maximum",
    );
  });
  vi.mocked(establishHostKeyTrust).mockClear();
  vi.mocked(runProtocol).mockReset();
  const exitSpy = captureProcessExit();
  try {
    await expect(
      handler({
        _: [],
        $0: "alcove",
        input,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    expect(mockState.errors.join("\n")).toContain(
      "first round too large for one file",
    );
    expect(vi.mocked(assertFirstRoundWithinSetMaximum)).toHaveBeenCalled();
    expect(vi.mocked(establishHostKeyTrust)).not.toHaveBeenCalled();
    expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
  } finally {
    exitSpy.mockRestore();
  }
});

test("handler: certificate mode with no identity at the default location exits 64 with no host-key probe and creates nothing", async () => {
  // A configuration naming no identity file signs with the one at its default
  // location; none there is refused as a named path holding none is, before
  // the first-use host-key step, whose probe connects and writes an accepted
  // pin into alcove.yaml. Only `alcove signing fingerprint` creates an identity, so
  // the refusal leaves the signing folder uncreated.
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...minimalSFTPConfig,
      signing: { mode: "certificate", partnerFingerprint: PARTNER_FINGERPRINT },
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");
  const configBytes = fs.readFileSync(configFile, "utf8");
  const listing = fs.readdirSync(dir).sort();
  const signingFolder = path.join(process.env["XDG_CONFIG_HOME"]!, "alcove");

  vi.mocked(establishHostKeyTrust).mockClear();
  vi.mocked(runProtocol).mockReset();
  const exitSpy = captureProcessExit();
  try {
    await expect(
      handler({
        _: [],
        $0: "alcove",
        input,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    expect(mockState.errors.join("\n")).toContain(
      "no signing key was found at " +
        path.join(signingFolder, "alcove-signing-identity.json") +
        ", in your signing folder.",
    );
    expect(vi.mocked(establishHostKeyTrust)).not.toHaveBeenCalled();
    expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
    expect(fs.readFileSync(configFile, "utf8")).toBe(configBytes);
    expect(fs.readdirSync(dir).sort()).toEqual(listing);
    expect(fs.existsSync(signingFolder)).toBe(false);
  } finally {
    exitSpy.mockRestore();
  }
});

test("handler: an identity kept beside the configuration for want of a mount draws no warning, and is named before the run", async () => {
  // In the image with nothing mounted at its signing folder, the identity is
  // the one beside the configuration: the run names it and does not warn.
  const unmounted = path.join(dir, "run-signing");
  const beside = path.join(dir, ".alcove-signing-identity.json");
  saveSigningIdentity(beside, await generateSigningIdentity("Test Party"));
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...minimalSFTPConfig,
      signing: { mode: "certificate", partnerFingerprint: PARTNER_FINGERPRINT },
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");

  let warningsAtTrust: string[] | undefined;
  vi.mocked(establishHostKeyTrust).mockClear();
  vi.mocked(establishHostKeyTrust).mockImplementationOnce(async () => {
    warningsAtTrust = [...mockState.warnings];
  });
  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
  const previous = process.env["ALCOVE_SIGNING_DIR"];
  process.env["ALCOVE_SIGNING_DIR"] = unmounted;
  const exitSpy = captureProcessExit();
  try {
    await handler({
      _: [],
      $0: "alcove",
      input,
      "config-file": configFile,
      "key-file": keyFile,
      "log-level": "silent",
    } as unknown as Arguments);
    expect(exitSpy).not.toHaveBeenCalled();
    expect(warningsAtTrust).toBeDefined();
    expect(
      warningsAtTrust!.filter(
        (line) => line.includes(unmounted) || line.includes(beside),
      ),
    ).toEqual([]);
    expect(mockState.infos).toContain(
      `signing with ${beside} (beside your configuration)`,
    );
    expect(fs.existsSync(unmounted)).toBe(false);
  } finally {
    exitSpy.mockRestore();
    if (previous === undefined) delete process.env["ALCOVE_SIGNING_DIR"];
    else process.env["ALCOVE_SIGNING_DIR"] = previous;
  }
});

test("handler: an identity beside the configuration while the mounted signing folder holds none is warned of before host-key trust", async () => {
  const mounted = fs.mkdtempSync(path.join(dir, "run-signing-"));
  const beside = path.join(dir, ".alcove-signing-identity.json");
  saveSigningIdentity(beside, await generateSigningIdentity("Test Party"));
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...minimalSFTPConfig,
      signing: { mode: "certificate", partnerFingerprint: PARTNER_FINGERPRINT },
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");

  let warningsAtTrust: string[] | undefined;
  vi.mocked(establishHostKeyTrust).mockClear();
  vi.mocked(establishHostKeyTrust).mockImplementationOnce(async () => {
    warningsAtTrust = [...mockState.warnings];
  });
  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
  const previous = process.env["ALCOVE_SIGNING_DIR"];
  process.env["ALCOVE_SIGNING_DIR"] = mounted;
  const exitSpy = captureProcessExit();
  try {
    await handler({
      _: [],
      $0: "alcove",
      input,
      "config-file": configFile,
      "key-file": keyFile,
      "log-level": "silent",
    } as unknown as Arguments);
    expect(exitSpy).not.toHaveBeenCalled();
    expect(warningsAtTrust).toContain(
      `Your signing key is beside your configuration, at ${beside}, not in ` +
        `the signing folder mounted at ${mounted}. Move the file into that ` +
        "folder, renamed to alcove-signing-identity.json.",
    );
  } finally {
    exitSpy.mockRestore();
    if (previous === undefined) delete process.env["ALCOVE_SIGNING_DIR"];
    else process.env["ALCOVE_SIGNING_DIR"] = previous;
  }
});

/** Write the unpinned sftp config, key file, and CSV the two signing-ordering
 * checks drive the handler over: a certificate-mode block naming `identityFile`
 * and pinning a partner, so the identity file is the only thing either check
 * varies. */
function writeSigningExchangeInputs(identityFile: string): string {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...minimalSFTPConfig,
      signing: {
        mode: "certificate",
        identityFile,
        partnerFingerprint: PARTNER_FINGERPRINT,
      },
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");
  return input;
}

test("handler: the signing identity resolves before host-key trust", async () => {
  // Both refusals the resolution has -- an identity file that is not there
  // or will not parse, and one bound to a party other than this run's terms
  // identity -- read this party's own configuration and its own file, so they
  // are settled before the step that connects. The identity seeded here loads
  // and is bound to the terms identity, so both steps run and what is measured
  // is their order.
  const input = writeSigningExchangeInputs(
    await seedSigningIdentity("Test Party"),
  );

  vi.mocked(loadSigningIdentity).mockClear();
  vi.mocked(establishHostKeyTrust).mockClear();
  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
  const exitSpy = captureProcessExit();
  try {
    await handler({
      _: [],
      $0: "alcove",
      input,
      "config-file": configFile,
      "key-file": keyFile,
      "log-level": "silent",
    } as unknown as Arguments);
    expect(exitSpy).not.toHaveBeenCalled();
    // Both steps ran: an order read off one call alone would take a silently
    // skipped step for a satisfied one.
    expect(vi.mocked(loadSigningIdentity)).toHaveBeenCalled();
    expect(vi.mocked(establishHostKeyTrust)).toHaveBeenCalled();
    // Vitest stamps every mock call with a run-wide sequence number, which is
    // what orders calls on two separate mocks against each other.
    const [loaded] = vi.mocked(loadSigningIdentity).mock.invocationCallOrder;
    const [trusted] = vi.mocked(establishHostKeyTrust).mock.invocationCallOrder;
    expect(loaded).toBeLessThan(trusted);
  } finally {
    exitSpy.mockRestore();
  }
});

test("handler: a signing identity missing from its configured path exits 64 with no host-key probe", async () => {
  // The ordering above is a call order, which a handler that STARTED host-key
  // trust without awaiting it would satisfy just as well -- and then the probe
  // would have connected anyway. So the refusing case is driven too, over the
  // same unpinned sftp config: a certificate-mode block whose identity_file
  // names a path holding no identity must end the run at the refusal, exit 64,
  // with the host-key step -- and so the probe inside it -- never entered.
  const input = writeSigningExchangeInputs(
    path.join(dir, "absent-signing-identity.json"),
  );

  vi.mocked(establishHostKeyTrust).mockClear();
  vi.mocked(runProtocol).mockReset();
  const exitSpy = captureProcessExit();
  try {
    await expect(
      handler({
        _: [],
        $0: "alcove",
        input,
        "config-file": configFile,
        "key-file": keyFile,
        "log-level": "silent",
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    expect(mockState.errors.join("\n")).toContain(
      "no signing key was found at",
    );
    expect(vi.mocked(establishHostKeyTrust)).not.toHaveBeenCalled();
    expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
  } finally {
    exitSpy.mockRestore();
  }
});

// --- handler: the server.provision wake call --------------------------------

/** Write a config whose server states a provision block authenticated by a
 * bearer token in a file, plus a key file and a CSV, and return the argv a run
 * of them takes. */
function provisionedRun(
  connection: Record<string, unknown>,
  extra: Record<string, unknown> = {},
  mode?: "start" | "create",
): Arguments {
  const tokenFile = path.join(dir, "provision.token");
  fs.writeFileSync(tokenFile, "wake-token\n");
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection: {
        ...connection,
        server: {
          ...(connection.server as Record<string, unknown>),
          provision: {
            ...(mode !== undefined ? { mode } : {}),
            host: "wake.example.org",
            path: "/start",
            auth: { bearer: `@${tokenFile}` },
          },
        },
      },
      linkageTerms: minimalLinkageTerms,
      ...extra,
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");
  return {
    _: [],
    $0: "alcove",
    input,
    "config-file": configFile,
    "key-file": keyFile,
    "log-level": "silent",
  } as unknown as Arguments;
}

/** Stub the global fetch the wake call sends through, answering `status`. */
function stubProvisionFetch(status: number) {
  const fetch = vi.fn(
    async (_input: URL | RequestInfo, _init?: RequestInit) =>
      new Response(null, { status }),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

test.each([
  [
    "sftp",
    {
      channel: "sftp",
      server: { host: "sftp.example.org", username: "alice" },
    },
  ],
  [
    "webrtc",
    {
      channel: "webrtc",
      role: "acceptor",
      server: { host: "peers.example.org" },
    },
  ],
])(
  "handler: a %s config stating server.provision wakes the server once, after local refusals and before the host-key step",
  async (_, connection) => {
    const argv = provisionedRun(connection);
    const fetch = stubProvisionFetch(200);
    vi.mocked(prepareForExchange).mockClear();
    vi.mocked(observePeerAnswer).mockClear();
    vi.mocked(establishHostKeyTrust).mockClear();
    vi.mocked(runProtocol).mockReset();
    vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
    const exitSpy = captureProcessExit();
    try {
      await handler(argv);
      expect(exitSpy).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenCalledTimes(1);
      const tries = vi.mocked(observePeerAnswer).mock;
      expect(tries.calls.map(([target]) => target)).toEqual(
        connection.channel === "sftp"
          ? [{ host: "sftp.example.org", port: 22 }]
          : [],
      );
      const [url, init] = fetch.mock.calls[0];
      expect(String(url)).toBe("https://wake.example.org/start");
      expect(init?.method).toBe("POST");
      expect(new Headers(init?.headers).get("authorization")).toBe(
        "Bearer wake-token",
      );
      expect(vi.mocked(establishHostKeyTrust)).toHaveBeenCalled();
      const [prepared] = vi.mocked(prepareForExchange).mock.invocationCallOrder;
      const [woke] = fetch.mock.invocationCallOrder;
      const [trusted] = vi.mocked(establishHostKeyTrust).mock
        .invocationCallOrder;
      const [ran] = vi.mocked(runProtocol).mock.invocationCallOrder;
      expect(prepared).toBeLessThan(woke);
      expect(woke).toBeLessThan(trusted);
      for (const tried of tries.invocationCallOrder) {
        expect(woke).toBeLessThan(tried);
        expect(tried).toBeLessThan(trusted);
      }
      expect(trusted).toBeLessThan(ran);
    } finally {
      exitSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  },
);

test("handler: an sftp config stating no server.provision has its port left to the run", async () => {
  const argv = provisionedRun(minimalSFTPConfig.connection);
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection: minimalSFTPConfig.connection,
      linkageTerms: minimalLinkageTerms,
    }),
  );
  const fetch = stubProvisionFetch(200);
  vi.mocked(observePeerAnswer).mockClear();
  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
  const exitSpy = captureProcessExit();
  try {
    await handler(argv);
    expect(exitSpy).not.toHaveBeenCalled();
    expect(vi.mocked(runProtocol)).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
    expect(vi.mocked(observePeerAnswer)).not.toHaveBeenCalled();
  } finally {
    exitSpy.mockRestore();
    vi.unstubAllGlobals();
  }
});

test("handler: the wake call follows the signing-identity load", async () => {
  const identityFile = await seedSigningIdentity("Test Party");
  const argv = provisionedRun(minimalSFTPConfig.connection, {
    signing: {
      mode: "certificate",
      identityFile,
      partnerFingerprint: PARTNER_FINGERPRINT,
    },
  });
  const fetch = stubProvisionFetch(204);
  vi.mocked(loadSigningIdentity).mockClear();
  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
  const exitSpy = captureProcessExit();
  try {
    await handler(argv);
    expect(exitSpy).not.toHaveBeenCalled();
    expect(vi.mocked(loadSigningIdentity)).toHaveBeenCalled();
    const [loaded] = vi.mocked(loadSigningIdentity).mock.invocationCallOrder;
    const [woke] = fetch.mock.invocationCallOrder;
    expect(loaded).toBeLessThan(woke);
  } finally {
    exitSpy.mockRestore();
    vi.unstubAllGlobals();
  }
});

test("handler: a run refused on a local input never sends the wake call", async () => {
  const argv = provisionedRun(minimalSFTPConfig.connection, {
    signing: {
      mode: "certificate",
      identityFile: path.join(dir, "absent-signing-identity.json"),
      partnerFingerprint: PARTNER_FINGERPRINT,
    },
  });
  const fetch = stubProvisionFetch(200);
  try {
    await expectExchangeExit(argv, 64);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

test.each(["sftp", "webrtc"])(
  "handler: a %s config stating a create-mode provision block connects to its static fields without calling the endpoint or reading its token file",
  async (channel) => {
    const argv = provisionedRun(
      channel === "sftp"
        ? {
            channel: "sftp",
            server: { host: "sftp-7.example.org", username: "alice" },
          }
        : {
            channel: "webrtc",
            role: "acceptor",
            server: { host: "peers-7.example.org" },
          },
      {},
      "create",
    );
    fs.rmSync(path.join(dir, "provision.token"));
    const fetch = stubProvisionFetch(200);
    vi.mocked(runProtocol).mockReset();
    vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
    const exitSpy = captureProcessExit();
    try {
      await handler(argv);
      expect(exitSpy).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      expect(vi.mocked(runProtocol)).toHaveBeenCalled();
    } finally {
      exitSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  },
);

test("handler: a config with no provision block sends no wake call", async () => {
  fs.writeFileSync(configFile, YAML.stringify(minimalSFTPConfig));
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");
  const fetch = stubProvisionFetch(200);
  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
  const exitSpy = captureProcessExit();
  try {
    await handler({
      _: [],
      $0: "alcove",
      input,
      "config-file": configFile,
      "key-file": keyFile,
      "log-level": "silent",
    } as unknown as Arguments);
    expect(exitSpy).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(vi.mocked(runProtocol)).toHaveBeenCalled();
  } finally {
    exitSpy.mockRestore();
    vi.unstubAllGlobals();
  }
});

test.each([
  [500, 69, "could not start the server (HTTP 500)"],
  [401, 64, "refused the credentials in connection.server.provision.auth"],
  [404, 64, "refused the request (HTTP 404)"],
  [302, 64, "answered with a redirect (HTTP 302)"],
])(
  "handler: a wake call answered HTTP %s exits %s with no host-key probe",
  async (status, code, fragment) => {
    const argv = provisionedRun(minimalSFTPConfig.connection);
    stubProvisionFetch(status);
    vi.mocked(establishHostKeyTrust).mockClear();
    try {
      await expectExchangeExit(argv, code);
      expect(vi.mocked(establishHostKeyTrust)).not.toHaveBeenCalled();
      const shown = mockState.errors.join("\n");
      expect(shown).toContain(
        "the provisioning endpoint at wake.example.org:443",
      );
      expect(shown).toContain(fragment);
      expect(shown).not.toContain("wake-token");
      expect(shown).not.toContain("/start");
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

test("handler: a wake call that cannot reach the endpoint exits 69 with no host-key probe", async () => {
  const argv = provisionedRun(minimalSFTPConfig.connection);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new TypeError("fetch failed", {
        cause: new Error("getaddrinfo ENOTFOUND wake.example.org"),
      });
    }),
  );
  vi.mocked(establishHostKeyTrust).mockClear();
  try {
    await expectExchangeExit(argv, 69);
    expect(vi.mocked(establishHostKeyTrust)).not.toHaveBeenCalled();
    expect(mockState.errors.join("\n")).toContain(
      "could not reach the provisioning endpoint at wake.example.org:443",
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

// --- handler: local refusals precede the wake call ---------------------------

test("handler: a non-interactive run on an unpinned sftp config exits 64 without sending the wake call", async () => {
  const argv = provisionedRun(minimalSFTPConfig.connection);
  const fetch = stubProvisionFetch(200);
  const actual = await vi.importActual<
    typeof import("../../../src/hostKeyTrust")
  >("../../../src/hostKeyTrust");
  vi.mocked(assertHostKeyTrustCanBeEstablished).mockImplementationOnce(
    actual.assertHostKeyTrustCanBeEstablished,
  );
  try {
    await withStdin(streamOf(""), () => expectExchangeExit(argv, 64));
    expect(fetch).not.toHaveBeenCalled();
    expect(mockState.errors.join("\n")).toContain(
      "No host key is pinned for the SFTP server, and this run cannot ask " +
        "anyone to trust the key the server presents",
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

test("handler: --event-stream with fd 3 not open exits 64 without sending the wake call", async () => {
  const argv = provisionedRun(minimalSFTPConfig.connection);
  const fetch = stubProvisionFetch(200);
  const realFstatSync = fs.fstatSync;
  const fstat = vi.spyOn(fs, "fstatSync").mockImplementation(((
    fd: number,
    ...rest: unknown[]
  ) => {
    if (fd === 3)
      throw Object.assign(new Error("EBADF: bad file descriptor, fstat"), {
        code: "EBADF",
      });
    return (realFstatSync as (...args: unknown[]) => fs.Stats)(fd, ...rest);
  }) as typeof fs.fstatSync);
  try {
    await expectExchangeExit({ ...argv, "event-stream": true }, 64);
    expect(fetch).not.toHaveBeenCalled();
    expect(mockState.errors.join("\n")).toContain(
      "--event-stream was given but file descriptor 3 is not open for writing",
    );
  } finally {
    fstat.mockRestore();
    vi.unstubAllGlobals();
  }
});

test("handler: a shared secret refused before the handshake sends no wake call", async () => {
  const argv = provisionedRun(minimalSFTPConfig.connection);
  const fetch = stubProvisionFetch(200);
  vi.mocked(assertSharedSecretReadyForHandshake).mockImplementationOnce(() => {
    throw new UsageError("shared secret expired at 2020-01-01T00:00:00Z");
  });
  try {
    await expectExchangeExit(argv, 64);
    expect(fetch).not.toHaveBeenCalled();
    expect(mockState.errors.join("\n")).toContain("shared secret expired");
  } finally {
    vi.unstubAllGlobals();
  }
});

test("handler: a key-file path the preflight refuses sends no wake call", async () => {
  const argv = provisionedRun(minimalSFTPConfig.connection);
  const fetch = stubProvisionFetch(200);
  vi.mocked(preflightKeyFilePath).mockImplementationOnce(() => {
    throw new UsageError("key file path is not writable");
  });
  try {
    await expectExchangeExit(argv, 64);
    expect(fetch).not.toHaveBeenCalled();
    expect(mockState.errors.join("\n")).toContain(
      "key file path is not writable",
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

test("handler: a key file folder with no hard links stops only the run that stores an invitation's key", async () => {
  const argv = provisionedRun(minimalSFTPConfig.connection);
  const fetch = stubProvisionFetch(200);
  const linkSpy = vi.spyOn(fs, "linkSync").mockImplementation(() => {
    throw Object.assign(new Error("ENOTSUP: not supported, link"), {
      code: "ENOTSUP",
      syscall: "link",
    });
  });
  try {
    vi.mocked(runProtocol).mockReset();
    vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
    await handler(argv);
    expect(vi.mocked(runProtocol)).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);

    fetch.mockClear();
    fs.rmSync(keyFile);
    const invitation = await encodeInvitation(inviteToken());
    await expectExchangeExit({ ...argv, invitation } as Arguments, 64);
    expect(fetch).not.toHaveBeenCalled();
    expect(mockState.errors.join("\n")).toContain(
      "is on a volume that cannot hold the key file safely",
    );
    expect(fs.existsSync(keyFile)).toBe(false);
  } finally {
    linkSpy.mockRestore();
    vi.unstubAllGlobals();
  }
});

test("handler: an sftp first round over the per-set maximum sends no wake call", async () => {
  const argv = provisionedRun(minimalSFTPConfig.connection);
  const fetch = stubProvisionFetch(200);
  vi.mocked(assertFirstRoundWithinSetMaximum).mockImplementationOnce(() => {
    throw new RoundSetLimitError(
      "first round too large for one file",
      "over-set-maximum",
    );
  });
  try {
    await expectExchangeExit(argv, 64);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("handler: a webrtc first round over the per-set maximum sends no wake call", async () => {
  const argv = provisionedRun({
    channel: "webrtc",
    role: "acceptor",
    server: { host: "peers.example.org" },
  });
  const fetch = stubProvisionFetch(200);
  vi.mocked(assertFirstRoundWithinSetMaximum).mockImplementationOnce(() => {
    throw new RoundSetLimitError(
      "first round over the per-set maximum",
      "over-set-maximum",
    );
  });
  try {
    await expectExchangeExit(argv, 64);
    expect(fetch).not.toHaveBeenCalled();
    expect(mockState.errors.join("\n")).toContain(
      "first round over the per-set maximum",
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

test("handler: a webrtc rendezvous that cannot be resolved sends no wake call", async () => {
  // No role: the rendezvous has no id to register under.
  const argv = provisionedRun({
    channel: "webrtc",
    server: { host: "peers.example.org" },
  });
  const fetch = stubProvisionFetch(200);
  try {
    await expectExchangeExit(argv, 64);
    expect(fetch).not.toHaveBeenCalled();
    expect(mockState.errors.join("\n")).toContain(
      "this webrtc connection has no `role`",
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

test("handler: a local refusal under --event-stream emits its terminal error event", async () => {
  const argv = provisionedRun(minimalSFTPConfig.connection);
  const fetch = stubProvisionFetch(200);
  const lines: string[] = [];
  const realFstatSync = fs.fstatSync;
  const realWriteSync = fs.writeSync;
  const fstat = vi
    .spyOn(fs, "fstatSync")
    .mockImplementation(((fd: number, ...rest: unknown[]) =>
      fd === 3
        ? ({} as fs.Stats)
        : (realFstatSync as (...args: unknown[]) => fs.Stats)(
            fd,
            ...rest,
          )) as typeof fs.fstatSync);
  const write = vi.spyOn(fs, "writeSync").mockImplementation(((
    fd: number,
    buffer: Uint8Array | string,
    ...rest: unknown[]
  ) => {
    if (fd !== 3)
      return (realWriteSync as (...args: unknown[]) => number)(
        fd,
        buffer,
        ...rest,
      );
    const text = Buffer.from(buffer).toString("utf8");
    if (text.length > 0) lines.push(...text.split("\n").filter(Boolean));
    return Buffer.byteLength(text);
  }) as typeof fs.writeSync);
  vi.mocked(assertSharedSecretReadyForHandshake).mockImplementationOnce(() => {
    throw new UsageError("shared secret expired at 2020-01-01T00:00:00Z");
  });
  try {
    await expectExchangeExit({ ...argv, "event-stream": true }, 64);
    expect(fetch).not.toHaveBeenCalled();
    const events = lines.map((line) => JSON.parse(line) as { type: string });
    expect(events.map((event) => event.type)).toEqual(["metrics", "error"]);
    expect(events[1]).toMatchObject({
      category: "exchange",
      message: "shared secret expired at 2020-01-01T00:00:00Z",
    });
  } finally {
    fstat.mockRestore();
    write.mockRestore();
    vi.unstubAllGlobals();
  }
});

// --- prepareDataset: linkage satisfiability pre-flight -----------------------
// The recurring `exchange` path runs a committed config whose CSV is decoupled
// from any CSV seen at accept time, so prepareDataset gates the run against the
// config's linkage terms before preparing the dataset: block when the CSV can
// satisfy no key, warn-and-proceed when it satisfies only some. prepareForExchange
// stays mocked (see the top-of-file mock), so these assert the gate, not the prep.

// ssn key only: a CSV with no ssn-typed column satisfies nothing.
const ssnOnlyTerms: LinkageTerms = {
  version: "1.0.0",
  identity: "Test Party",
  date: "2025-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: false },
  deduplicate: false,
  linkageFields: [{ name: "ssn", type: "ssn" }],
  linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};

// An ssn key plus a last-name+dob key: a CSV with only last_name+dob satisfies
// the latter but not the former.
const ssnAndNameDobTerms: LinkageTerms = {
  ...ssnOnlyTerms,
  linkageFields: [
    { name: "ssn", type: "ssn" },
    { name: "last_name", type: "last_name" },
    { name: "dob", type: "date_of_birth" },
  ],
  linkageKeys: [
    { name: "SSN", elements: [{ field: "ssn" }] },
    { name: "NAME_DOB", elements: [{ field: "last_name" }, { field: "dob" }] },
  ],
};

// The last-name+dob key alone: the terms a last_name+dob CSV satisfies in full,
// for the tests whose subject is the commitment rather than coverage.
const nameDobTerms: LinkageTerms = {
  ...ssnAndNameDobTerms,
  linkageFields: [
    { name: "last_name", type: "last_name" },
    { name: "dob", type: "date_of_birth" },
  ],
  linkageKeys: [
    { name: "NAME_DOB", elements: [{ field: "last_name" }, { field: "dob" }] },
  ],
};

function writeInput(contents: string): string {
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, contents);
  return input;
}

test("prepareDataset: a header the strip emptied names the removal, not the trailing comma", async () => {
  // This seat resolves its metadata from the columns loadInputRows returned, so
  // the same read's changed positions have to travel with them: the operator's
  // header held neither a trailing comma nor a blank cell, and the remedy for a
  // name the removal emptied is a different one. Both committed shapes are
  // driven -- terms in the config (the recurring one, whose linkage grading is
  // handed a column list and would state the header-row causes) and none.
  // U+202E RLO then U+2069 PDI, written as escapes so a fixture about invisible
  // characters is itself readable.
  const input = writeInput("id,\u202e\u2069,city\n1,x,Springfield\n");
  for (const spec of [{}, { linkageTerms: nameDobTerms }]) {
    mockState.warnings.length = 0;
    mockState.infos.length = 0;
    const err = await prepareDataset(
      spec,
      "Test Party",
      input,
      undefined,
      TEST_CONNECTION,
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UsageError);
    const message = (err as Error).message;
    expect(message).toContain("input column 2 has an empty name");
    expect(message).toContain("nothing but invisible control characters");
    expect(message).not.toContain("trailing comma");
    expect(
      mockState.infos.find((line) =>
        line.includes("invisible control characters"),
      ),
    ).toContain("column 2");
  }
});

test("prepareDataset: an input the heap can never hold is refused before the prepare", async () => {
  const input = writeInput("id,dob,city\n1,1990-01-02,Rome\n");
  vi.mocked(prepareForExchange).mockClear();
  const limit = vi.spyOn(v8, "getHeapStatistics").mockReturnValue({
    ...v8.getHeapStatistics(),
    heap_size_limit: 1,
  });
  try {
    const refusal: unknown = await prepareDataset(
      {},
      "Test Party",
      input,
      undefined,
      TEST_CONNECTION,
    ).catch((error: unknown) => error);
    expect(failureCauseOf(refusal)).toMatchObject({
      kind: "memory-shortfall",
      check: "own-input",
    });
  } finally {
    limit.mockRestore();
  }
  expect(vi.mocked(prepareForExchange)).not.toHaveBeenCalled();
});

test("prepareDataset: the read's stripped positions reach prepareForExchange", async () => {
  // The positions travel to both resolutions the run makes, the pre-flight one
  // and the prepare itself: a spec with no metadata block infers it inside
  // prepareForExchange, where a header the removal emptied has to be refused
  // naming the removal rather than the header-row causes. U+202E RLO, written as
  // an escape so a fixture about invisible characters is readable.
  const input = writeInput("id,d\u202eob,city\n1,1990-01-02,Rome\n");
  vi.mocked(prepareForExchange).mockClear();
  await prepareDataset({}, "Test Party", input, undefined, TEST_CONNECTION);
  expect(vi.mocked(prepareForExchange).mock.calls[0][4]).toEqual([2]);
});

test("prepareDataset: refuses (UsageError) naming the field when the CSV satisfies no linkage key", async () => {
  // A first_name-only CSV cannot produce the ssn field the lone key needs, so the
  // run must stop with a usage error rather than reach a silent empty exchange.
  const input = writeInput("first_name\nAda\n");
  const err = await prepareDataset(
    { linkageTerms: ssnOnlyTerms },
    "Test Party",
    input,
    undefined,
    TEST_CONNECTION,
  ).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(UsageError);
  expect((err as Error).message).toMatch(
    /^this CSV has no column of type ssn for linkage field ssn, so /,
  );
});

describe("prepareDataset: a file without a column the configuration sends", () => {
  const sending = (...names: string[]): Metadata => [
    { name: "ssn", type: "ssn", role: "linkage", isPayload: false },
    ...names.map((name) => ({
      name,
      type: "other" as const,
      role: "payload" as const,
      isPayload: true,
    })),
  ];
  const refusal = (metadata: Metadata, input: string): Promise<unknown> =>
    prepareDataset(
      { linkageTerms: ssnOnlyTerms, metadata },
      "Test Party",
      input,
      undefined,
      TEST_CONNECTION,
      undefined,
      undefined,
      false,
      path.join(dir, "alcove.yaml"),
    ).then(
      () => undefined,
      (error: unknown) => error,
    );

  test("is refused naming the file, the columns, and how to stop sending them", async () => {
    const input = writeInput("ssn,city\n123456789,Rome\n");
    const configFile = path.join(dir, "alcove.yaml");
    const one = await refusal(sending("program", "city"), input);
    expect(one).toBeInstanceOf(OperatorConfigError);
    expect(exitCodeForError(one)).toBe(64);
    expect((one as Error).message).toBe(
      `the CSV input ${input} lacks a column you send to your partner: ` +
        "program. Run again with the file that has it. To stop sending it, " +
        "set is_payload: false on its entry in the metadata block of " +
        `${configFile}.`,
    );
    const two = await refusal(sending("program", "notes"), input);
    expect((two as Error).message).toBe(
      `the CSV input ${input} lacks 2 columns you send to your partner: ` +
        "program, notes. Run again with the file that has them. To stop " +
        "sending them, set is_payload: false on their entries in the " +
        `metadata block of ${configFile}.`,
    );
  });

  test("says the separator may be different where the file read as one column", async () => {
    const input = writeInput("ssn\tprogram\n123456789\tNorth\n");
    const error = await refusal(sending("program"), input);
    expect(error).toBeInstanceOf(OperatorConfigError);
    expect(exitCodeForError(error)).toBe(64);
    expect((error as Error).message).toBe(
      `the CSV input ${input} lacks a column you send to your partner: ` +
        "program. This input read as a single column with the delimiter in " +
        "effect, so its fields may be separated by a different character: " +
        "name your file's separator as the CSV delimiter, or name `detect` " +
        "to take it from the file, and run again. Otherwise, run again with " +
        "the file that has it. To stop sending it, set is_payload: false on " +
        "its entry in the metadata block of " +
        `${path.join(dir, "alcove.yaml")}.`,
    );
  });

  test("leaves room for both paths when many long names are missing", async () => {
    const input = writeInput("ssn\tprogram\n123456789\tNorth\n");
    const configFile = path.join(dir, "alcove.yaml");
    const names = Array.from(
      { length: 300 },
      (_, index) => `${index}_${"n".repeat(240)}`,
    );
    const error = (await refusal(sending(...names), input)) as Error;
    expect(error.message).toContain(", and 290 more. ");
    expect(error.message).toContain(`metadata block of ${configFile}.`);
    expect(
      error.message.length - input.length - configFile.length,
    ).toBeLessThanOrEqual(COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH - 200);
  });

  test("is refused for its separator where that is what hid the columns", async () => {
    const error = await refusal(
      sending("program"),
      writeInput("ssn;program\n123456789;North\n"),
    );
    expect(error).toBeInstanceOf(LinkageTermsUnsatisfiableError);
    expect(exitCodeForError(error)).toBe(64);
    expect((error as Error).message).toBe(
      "this CSV read as a single column because its fields are separated by " +
        '";". Set the CSV delimiter to ";", with --csv-delimiter or ' +
        "csv_delimiter in the configuration, and run again.",
    );
  });
});

test("prepareDataset: refuses when only some of the committed keys are satisfiable", async () => {
  // last_name+dob satisfy the NAME_DOB key but not the SSN key. The run would
  // match on fewer keys than the committed terms declare, so it stops before any
  // exchange work rather than proceeding on what is left.
  const input = writeInput("last_name,dob\nLovelace,1815-12-10\n");
  const err = await prepareDataset(
    { linkageTerms: ssnAndNameDobTerms },
    "Test Party",
    input,
    undefined,
    TEST_CONNECTION,
  ).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(UsageError);
  const rendered = sanitizeErrorForDisplay(err);
  expect(rendered).toContain(
    "this CSV has no column of type ssn for linkage field ssn, so 1 of the " +
      "2 agreed linkage keys cannot be produced from this input's columns",
  );
  expect(mockState.warnings).toHaveLength(0);
});

test("prepareDataset: an explicit standardization remap satisfies a field the column type alone would not", async () => {
  // ssn_source does not infer to the ssn type, so without standardization the ssn
  // key is unsatisfiable and the run blocks...
  const input = writeInput("ssn_source\n123456789\n");
  await expect(
    prepareDataset(
      { linkageTerms: ssnOnlyTerms },
      "Test Party",
      input,
      undefined,
      TEST_CONNECTION,
    ),
  ).rejects.toThrow(/has no column of type ssn for linkage field ssn/);

  // ...but a remap binding ssn <- ssn_source makes the field producible, so the
  // same CSV proceeds with no block and no warning. This is the exchange-path
  // wrinkle accept does not have: a committed config can hold a column remap.
  // The remap binds only a `role: linkage` column (matching participation is the
  // explicit linkage role), so the config roles ssn_source linkage while leaving
  // its type non-ssn -- the remap, not the type fallback, is what binds it.
  const prepared = await prepareDataset(
    {
      linkageTerms: ssnOnlyTerms,
      standardization: [{ output: "ssn", input: "ssn_source" }],
      metadata: [
        {
          name: "ssn_source",
          type: "other",
          role: "linkage",
          isPayload: false,
        },
      ],
    },
    "Test Party",
    input,
    undefined,
    TEST_CONNECTION,
  );
  expect(prepared).toBeDefined();
  expect(mockState.warnings).toHaveLength(0);
});

test("prepareDataset: an explicit metadata type satisfies a column whose name does not infer to that type", async () => {
  // patient_number does not infer to the ssn type, so without metadata the ssn key
  // is unsatisfiable and the run blocks...
  const input = writeInput("patient_number\n123456789\n");
  await expect(
    prepareDataset(
      { linkageTerms: ssnOnlyTerms },
      "Test Party",
      input,
      undefined,
      TEST_CONNECTION,
    ),
  ).rejects.toThrow(/has no column of type ssn for linkage field ssn/);

  // ...but the config's explicit metadata types patient_number as ssn, exactly as
  // the exchange will, so the same CSV proceeds with no block and no warning. The
  // check must honor the config's metadata, not name inference alone.
  const prepared = await prepareDataset(
    {
      linkageTerms: ssnOnlyTerms,
      metadata: [
        {
          name: "patient_number",
          type: "ssn",
          role: "linkage",
          isPayload: false,
        },
      ],
    },
    "Test Party",
    input,
    undefined,
    TEST_CONNECTION,
  );
  expect(prepared).toBeDefined();
  expect(mockState.warnings).toHaveLength(0);
});

test("prepareDataset: an explicit metadata type that retypes the column away blocks the silent-empty run", async () => {
  // The column name `ssn` would infer to the ssn type, but the config's metadata
  // retypes it to a non-ssn type, so at exchange time the ssn field produces no
  // values and the key silently collapses to an empty result. Honoring the config's
  // metadata, the guard sees no ssn-typed column and blocks rather than letting that
  // silent-empty run through -- the exact gap name inference alone would miss.
  const input = writeInput("ssn\n123456789\n");
  await expect(
    prepareDataset(
      {
        linkageTerms: ssnOnlyTerms,
        metadata: [
          { name: "ssn", type: "other", role: "payload", isPayload: true },
        ],
      },
      "Test Party",
      input,
      undefined,
      TEST_CONNECTION,
    ),
  ).rejects.toThrow(
    /^linkage field ssn \(ssn\) has no column: the configuration's metadata lists ssn with the type other and the role payload, so /,
  );
});

test("prepareDataset: a field the configuration states no column for is read from the column its name gives", async () => {
  const input = writeInput("ssn,E-mail,notes\n123456789, A@Example.org ,x\n");
  const metadata: Metadata = [
    { name: "ssn", type: "ssn", role: "linkage", isPayload: false },
  ];
  const terms: LinkageTerms = {
    ...ssnOnlyTerms,
    linkageFields: [
      ...ssnOnlyTerms.linkageFields,
      { name: "email", type: "email_address" },
    ],
    linkageKeys: [
      ...ssnOnlyTerms.linkageKeys,
      { name: "EMAIL", elements: [{ field: "email" }] },
    ],
  };
  const spec = { linkageTerms: terms, metadata };
  const stdio = captureStdio();
  vi.mocked(prepareForExchange).mockClear();
  try {
    await prepareDataset(spec, "Test Party", input, undefined, TEST_CONNECTION);
  } finally {
    stdio.restore();
  }
  // The settings the display above was made from are the ones the run takes.
  const [passed, , , , , , , columnSettings] =
    vi.mocked(prepareForExchange).mock.calls[0];
  expect(passed).toBe(spec);
  expect(spec).toEqual({ linkageTerms: terms, metadata });
  expect(columnSettings?.found.metadata).toEqual([
    {
      name: "E-mail",
      type: "email_address",
      role: "linkage",
      isPayload: false,
    },
  ]);
  const shown = stdio.stderrWrites.join("");
  expect(shown).toMatch(/matched on.*: .*[Ee]mail/);
  expect(shown).toMatch(/columns you will send.*: \(none\)/);
});

test.each([
  {
    outcome: "two common ID columns could each be the field's",
    header: "ssn,cin,medicaid_id",
    detail: "nothing states which column of this CSV linkage field member ",
    remedy: "give each common_id field named here an entry",
  },
  {
    outcome: "the file has no column for the field",
    header: "ssn,notes,memo",
    detail: "this CSV has no column of type common_id for linkage field member",
    remedy: "give the column the type common_id and the role linkage",
  },
])(
  "prepareDataset: stops, naming the field and the remedy, where $outcome",
  async ({ header, detail, remedy }) => {
    const refusal = await prepareDataset(
      {
        linkageTerms: {
          ...ssnOnlyTerms,
          linkageFields: [
            ...ssnOnlyTerms.linkageFields,
            { name: "member", type: "common_id" },
          ],
          linkageKeys: [
            ...ssnOnlyTerms.linkageKeys,
            { name: "MEMBER", elements: [{ field: "member" }] },
          ],
        },
        metadata: [
          { name: "ssn", type: "ssn", role: "linkage", isPayload: false },
        ],
      },
      "Test Party",
      writeInput(`${header}\n123456789,A1,B2\n`),
      undefined,
      TEST_CONNECTION,
    ).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(UsageError);
    expect((refusal as Error).message).toContain(detail);
    expect((refusal as Error).message).toContain(remedy);
  },
);

// --- prepareDataset: recurring terms commitment ------------------------------

test("prepareDataset: the config's expectedPartnerDeduplicate is restored onto the run", async () => {
  // The terms-side half of an acceptance's commitment, written into the config by
  // every accept path and restored here so a RECURRING run holds the partner to
  // what the invitation declared. Both booleans, because `false` is the
  // declaration a hostile inviter widens away from by presenting `true`.
  const input = writeInput("last_name,dob\nLovelace,1815-12-10\n");
  for (const declared of [false, true]) {
    const prepared = await prepareDataset(
      {
        linkageTerms: nameDobTerms,
        expectedPartnerDeduplicate: declared,
      },
      "Test Party",
      input,
      undefined,
      TEST_CONNECTION,
    );
    expect(prepared.expectedPartnerDeduplicate).toBe(declared);
  }
});

test("prepareDataset: a config with no declaration binds nothing (the two-config case)", async () => {
  // An exchange both parties authored from their own documents has no
  // declaration between them, so the partner's presented value is unconstrained
  // and the differing pair that makes one of them the "many" side still runs.
  // This party's own linkage_terms.deduplicate is NOT treated as a binding.
  const input = writeInput("last_name,dob\nLovelace,1815-12-10\n");
  const prepared = await prepareDataset(
    { linkageTerms: { ...nameDobTerms, deduplicate: true } },
    "Test Party",
    input,
    undefined,
    TEST_CONNECTION,
  );
  expect(prepared.expectedPartnerDeduplicate).toBeUndefined();
});

test("handler: --server-provision replaces the config's block, its @path bearer read before the call", async () => {
  const argv = provisionedRun(minimalSFTPConfig.connection);
  const flagToken = path.join(dir, "flag.token");
  fs.writeFileSync(flagToken, "flag-token\n");
  const fetch = stubProvisionFetch(200);
  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
  const exitSpy = captureProcessExit();
  try {
    await handler({
      ...argv,
      "server-provision": "https://flag.example.org:8443/wake",
      "server-provision-bearer": `@${flagToken}`,
    } as unknown as Arguments);
    expect(exitSpy).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(String(url)).toBe("https://flag.example.org:8443/wake");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer flag-token",
    );
  } finally {
    exitSpy.mockRestore();
    vi.unstubAllGlobals();
  }
});

// --- key_store: the shared secret kept in Vault ----------------------------
// The service account token is written relative to the configuration's
// folder, which is not the working directory of these runs.

const KEY_STORE_BLOCK = {
  backend: "vault",
  address: "https://vault.example.org:8200",
  path: "alcove/agency-b",
  auth: {
    method: "kubernetes",
    role: "alcove-agency-b",
    service_account_token: "@sa-token",
  },
};

function keyStoreRun(
  blocks: Record<string, unknown> = { key_store: KEY_STORE_BLOCK },
): { argv: Arguments; vault: FakeVault } {
  const tokenFile = path.join(dir, "sa-token");
  fs.writeFileSync(tokenFile, "eyJfake-service-account-token\n");
  fs.writeFileSync(
    configFile,
    YAML.stringify({ ...minimalFiledropConfig, ...blocks }),
  );
  const input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");
  const vault = fakeVault();
  vi.stubGlobal("fetch", vault.fetch);
  return {
    argv: {
      _: [],
      $0: "alcove",
      input,
      "config-file": configFile,
      "key-file": keyFile,
      "log-level": "silent",
    } as unknown as Arguments,
    vault,
  };
}

test.each([
  ["key_store", { key_store: KEY_STORE_BLOCK }],
  ["keyStore", { keyStore: camelizeKeys(KEY_STORE_BLOCK) }],
])(
  "handler: a %s config runs with the secret Vault holds and writes no key file",
  async (_spelling, blocks) => {
    const { argv, vault } = keyStoreRun(blocks);
    vault.seed(serializeKeyFile({ sharedSecret: TOKEN_B }));
    vi.mocked(runProtocol).mockReset();
    vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
    try {
      await handler(argv);
      const auth = vi.mocked(runProtocol).mock.calls[0][0].auth;
      expect(auth?.sharedSecret).toBe(TOKEN_B);
      expect(auth?.keyStore?.kind).toBe("vault");
      expect(fs.existsSync(keyFile)).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

test.each([
  ["key_store", { key_store: KEY_STORE_BLOCK }],
  ["keyStore", { keyStore: camelizeKeys(KEY_STORE_BLOCK) }],
])(
  "handler: a %s config exits 69 where Vault is unreachable, and writes no key file",
  async (_spelling, blocks) => {
    const { argv } = keyStoreRun(blocks);
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    try {
      await expectExchangeExit(argv, 69);
      expect(mockState.errors.join("\n")).toContain("could not reach Vault");
      expect(fs.existsSync(keyFile)).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

test("handler: a config writing the key store block in both spellings exits 64 before Vault is contacted", async () => {
  const { argv, vault } = keyStoreRun({
    key_store: KEY_STORE_BLOCK,
    keyStore: camelizeKeys(KEY_STORE_BLOCK),
  });
  try {
    await expectExchangeExit(argv, 64);
    expect(mockState.errors.join("\n")).toContain(
      'Keys "key_store" and "keyStore" are read as one setting.',
    );
    expect(vault.requests).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("handler: a key_store holding no key exits 64 and names the store, not the key file beside the config", async () => {
  const { argv } = keyStoreRun();
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  try {
    await expectExchangeExit(argv, 64);
    expect(mockState.errors.join("\n")).toContain(
      "the Vault secret secret/alcove/agency-b at https://vault.example.org:8200 holds no key.",
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

test("loadConfig: a key_store config read through the key file is an internal fault", () => {
  keyStoreRun();
  vi.unstubAllGlobals();
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  expect(() => loadConfig({ configFile, keyFile })).toThrow(
    InternalConsistencyError,
  );
});

test("handler: a relative credential read from two files warns once and runs with the configuration folder's file", async () => {
  const { argv, vault } = keyStoreRun();
  fs.mkdirSync(path.join(dir, "secrets"));
  fs.writeFileSync(path.join(dir, "secrets", "pw"), "folder-password\n");
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection: {
        channel: "sftp",
        server: {
          host: "sftp.example.org",
          username: "alice",
          password: "@secrets/pw",
        },
      },
      linkage_terms: minimalLinkageTerms,
      key_store: {
        backend: "vault",
        address: "https://vault.example.org:8200",
        path: "alcove/agency-b",
        auth: {
          method: "kubernetes",
          role: "alcove-agency-b",
          service_account_token: "@sa-token",
        },
      },
    }),
  );
  vault.seed(serializeKeyFile({ sharedSecret: TOKEN_B }));
  const other = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-exchange-cwd-"));
  fs.mkdirSync(path.join(other, "secrets"));
  fs.writeFileSync(path.join(other, "secrets", "pw"), "cwd-password\n");
  const previous = process.cwd();
  process.chdir(other);
  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
  try {
    await handler(argv);
    const connection = vi.mocked(runProtocol).mock.calls[0][0].connection;
    if (connection.channel !== "sftp") throw new Error("not sftp");
    expect(connection.server.password).toBe("folder-password");
    const conflicts = mockState.warnings.filter((line) =>
      line.startsWith(`connection.server.password in ${configFile}`),
    );
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toContain(path.join(dir, "secrets", "pw"));
    expect(conflicts[0]).toContain(
      path.join(fs.realpathSync(other), "secrets", "pw"),
    );
  } finally {
    process.chdir(previous);
    fs.rmSync(other, { recursive: true, force: true });
    vi.unstubAllGlobals();
  }
});

test("loadConfig reads nothing from a server.provision block --server-provision replaces", () => {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection: {
        channel: "sftp",
        server: {
          host: "sftp.example.org",
          username: "alice",
          provision: {
            host: "wake.example.org",
            path: "/start",
            auth: { bearer: "@missing/provision.token" },
          },
        },
      },
      linkage_terms: minimalLinkageTerms,
    }),
  );
  saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  expect(() => loadConfig(baseOptions())).toThrow("missing/provision.token");
  expect(() =>
    loadConfig({
      ...baseOptions(),
      serverProvision: { host: "flag.example.org", path: "/wake" },
    }),
  ).not.toThrow();
});

test("parseArgs names the absolute path of a ~ @path it cannot read", () => {
  const argv = {
    _: [],
    $0: "alcove",
    input: "data.csv",
    "server-password": "@~",
  } as unknown as Arguments;
  expect(() => parseArgs(argv)).toThrow(
    `@~ (${os.homedir()}) in --server-password`,
  );
});

// --- terms every run refuses -------------------------------------------------

const TERMS_EVERY_RUN_REFUSES = [
  {
    reason: "legal agreement expired on 2000-01-01",
    setting: "linkage_terms.legal_agreement.expiration_date",
    change: {
      legalAgreement: { reference: "DSA-1", expirationDate: "2000-01-01" },
    },
  },
  {
    reason: "neither you nor your partner expects output",
    setting: "linkage_terms.output",
    change: { output: { expectsOutput: false, shareWithPartner: false } },
  },
];

/** Replace the terms of the configuration on disk, keeping the rest. */
function rewriteTerms(change: Record<string, unknown>): void {
  const written = YAML.parse(fs.readFileSync(configFile, "utf8")) as Record<
    string,
    unknown
  >;
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...written,
      linkageTerms: { ...minimalLinkageTerms, ...change },
    }),
  );
}

/** Run `work` with standard input a terminal, or not. */
async function withStdinTTY(
  isTTY: boolean,
  work: () => Promise<void>,
): Promise<void> {
  const before = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", {
    value: isTTY,
    configurable: true,
  });
  try {
    await work();
  } finally {
    if (before !== undefined)
      Object.defineProperty(process.stdin, "isTTY", before);
    else Reflect.deleteProperty(process.stdin, "isTTY");
  }
}

describe.each(TERMS_EVERY_RUN_REFUSES)(
  "handler: terms every run refuses: $reason",
  ({ reason, setting, change }) => {
    test.each([
      { from: "a terminal", isTTY: true },
      { from: "a scheduler", isTTY: false },
    ])("from $from exit 64 with what to change", async ({ isTTY }) => {
      const argv = filedropRun();
      rewriteTerms(change);
      const keyBefore = fs.readFileSync(keyFile, "utf8");
      await withStdinTTY(isTTY, () => expectExchangeExit(argv, 64));
      const errors = mockState.errors.join("\n");
      expect(errors).toContain(
        `every exchange under its terms would be refused: ${reason}.`,
      );
      expect(errors).toContain(`a correction to ${setting}:`);
      expect(errors).toContain("alcove terms update");
      expect(fs.readFileSync(keyFile, "utf8")).toBe(keyBefore);
    });

    test("read no key from Vault", async () => {
      const { argv, vault } = keyStoreRun();
      vault.seed(serializeKeyFile({ sharedSecret: TOKEN_B }));
      rewriteTerms(change);
      const fetch = vi.fn(vault.fetch);
      vi.stubGlobal("fetch", fetch);
      try {
        await expectExchangeExit(argv, 64);
        expect(fetch).not.toHaveBeenCalled();
        expect(mockState.errors.join("\n")).toContain(reason);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    test("call no server that starts the shared folder", async () => {
      const argv = provisionedRun(minimalSFTPConfig.connection);
      rewriteTerms(change);
      const fetch = stubProvisionFetch(200);
      try {
        await expectExchangeExit(argv, 64);
        expect(fetch).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    test("with --invitation store no key and ask for a new invitation", async () => {
      const argv = filedropRun();
      rewriteTerms(change);
      fs.rmSync(keyFile);
      await expectExchangeExit(
        { ...argv, invitation: await encodeInvitation(inviteToken()) },
        64,
      );
      expect(fs.existsSync(keyFile)).toBe(false);
      const errors = mockState.errors.join("\n");
      expect(errors).toContain(reason);
      expect(errors).toContain(
        "then set the exchange up from a new invitation",
      );
    });
  },
);

test("handler: terms with an agreement still in force and a result for one party run", async () => {
  const argv = filedropRun();
  rewriteTerms({
    legalAgreement: { reference: "DSA-1", expirationDate: "2999-01-01" },
  });
  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockResolvedValueOnce({ outcome: "completed" });
  await handler(argv);
  expect(vi.mocked(runProtocol)).toHaveBeenCalledTimes(1);
});
