import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import logLibrary from "loglevel";
import type { Arguments } from "yargs";
import YAML from "yaml";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import {
  EXCHANGE_KEYS_VERSION,
  EXCHANGE_RECORD_VERSION,
} from "@alcove/records/exchangeRecord";
import {
  serializeDualSignedRecord,
  SIGNED_RECEIPT_VERSION,
  signReceiptContent,
} from "@alcove/records/signedReceipt";
import {
  generateSigningIdentity,
  signingKeyHandleFromIdentity,
} from "@alcove/signing/signingIdentity";
import { getLogger } from "@alcove/untrusted-text/logger";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedSpans,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { ConnectionEndpoint } from "@alcove/exchange-file/invitation";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ReceiptContent } from "@alcove/records/signedReceipt";
import * as fileUtils from "@alcove/party-files/fileUtils";
import * as identityFile from "@alcove/party-files/signingIdentityFile";

import {
  handler as acceptHandler,
  validateAccept,
} from "../../../src/commands/accept";
import {
  persistExpectedPartnerDeduplicate,
  persistFilledPayloadReceive,
  persistPartnerFingerprint,
  saveConfig,
} from "../../../src/config";
import {
  certificateModeIdentityLocation,
  resolveSigningPersist,
} from "../../../src/commands/exchange";
import { loadConfig } from "../../../src/config/exchangeConfig";
import {
  handler as fingerprintHandler,
  readConfigHints,
} from "../../../src/commands/fingerprint";
import { resolveSigningIdentity } from "../../../src/signingKey";
import {
  buildTemplateData,
  decideOverwrite,
  handler as initHandler,
} from "../../../src/commands/init";
import {
  handler as inviteHandler,
  offlineAbandonNotice,
  validateInvite,
} from "../../../src/commands/invite";
import { provisionConfigAndKey } from "../../../src/commands/provision";
import {
  pinnedFingerprintFrom,
  readVerificationConfig,
  readExchangeRecordFile,
  readSignedRecordFile,
  handler as verifyReceiptHandler,
  readVerifiableArtifact,
  readVerificationKeysFile,
} from "../../../src/commands/verifyReceipt";
import { finalizeBootstrap } from "../../../src/commands/zeroSetup";
import type { CommonBootstrapOptions } from "../../../src/optionDefinitions";
import { saveKeyFile } from "../../../src/keyFile";
import { preflightKeyFilePath } from "../../../src/keyFilePreflight";
import { preflightOutputFolder } from "../../../src/resultFile";
import { readPartnershipConfig } from "../../../src/termsUpdateFiles";
import { configureLogFile } from "../../../src/util/logging";
import {
  captureStdio,
  snapshotDiagnosticSinkAndLevel,
} from "../../loggingTestSupport";
import { answeringTtyStream, withStdin } from "../../stdinStream";
import { setPlatform } from "../../stubPlatform";
import { captureProcessExit, runToExit } from "../../exitCapture";

// Every message these command modules compose about the OPERATOR's own path --
// a refusal, a warning, an informational line, a prompt -- marks that path, so
// the display sink renders it as they typed it instead of escaping every
// separator and handing back a path they cannot copy into a command
// (packages/untrusted-text/src/operatorSuppliedText.ts).
//
// Each case below drives one converted sink and reads the marked spans off what
// it produced: the spans on the error for a refusal, the rendered line for a
// log or prompt sink. The fixture path holds backslashes on every platform --
// native separators on Windows, and one file name spelling them off it, where a
// backslash is a legal filename character -- so the NATIVE-separator case runs
// on Windows alone while every sink is still exercised wherever the suite runs.

const TOKEN = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

const LINKAGE_TERMS = {
  version: "1.0.0",
  identity: "Test Party",
  date: "2025-01-01",
  algorithm: "psi",
  output: { expectsOutput: true, shareWithPartner: false },
  deduplicate: false,
  linkageFields: [{ name: "ssn", type: "ssn" }],
  linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};

const FILEDROP_CONFIG = {
  connection: { channel: "filedrop", path: "/mnt/share/drop" },
  linkageTerms: LINKAGE_TERMS,
};

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-operator-path-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** A path under the fixture directory holding backslashes, its parent created. */
function backslashedPath(name: string): string {
  const full =
    process.platform === "win32"
      ? path.join(dir, "alcove", name)
      : path.join(dir, `C:\\alcove\\${name}`);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  return full;
}

/** The same path as a fragment nobody marked reaches the operator. */
const escaped = (value: string): string => value.replaceAll("\\", "\\\\");

/** The fragments a refusal marks as the operator's own, read off the error. */
function markedFragments(thrown: unknown): string[] {
  const error = thrown as Error;
  return (operatorSuppliedSpans(error, error.message) ?? [])
    .filter((span) => span.operatorSupplied)
    .map((span) => span.text);
}

/**
 * One converted sink: what drives it, and a fragment of the copy it alone
 * writes, so a case that reached some other message fails rather than passing
 * on a path another line named.
 */
interface SinkCase<Outcome> {
  readonly name: string;
  readonly says: readonly string[];
  readonly drive: () => Promise<Outcome>;
}

/** A refusal: the error the driver raised, plus the path it names. */
interface RefusalOutcome {
  readonly filePath: string;
  readonly thrown: unknown;
}

/** A log or prompt line: every line the driver emitted, plus the path. */
interface LineOutcome {
  readonly filePath: string;
  readonly lines: readonly string[];
}

/** Collect every line a logger emits at the levels these sinks use. */
function captureLines(logger: ReturnType<typeof getLogger>): string[] {
  const lines: string[] = [];
  const collect = (...args: unknown[]): void => {
    lines.push(args.map(String).join(" "));
  };
  vi.spyOn(logger, "info").mockImplementation(collect);
  vi.spyOn(logger, "warn").mockImplementation(collect);
  return lines;
}

/** A logger stub for the functions that take one, with the lines it collected. */
function stubLog(): { log: ReturnType<typeof getLogger>; lines: string[] } {
  const lines: string[] = [];
  const collect = (message: string): void => {
    lines.push(message);
  };
  return {
    lines,
    log: { info: collect, warn: collect } as unknown as ReturnType<
      typeof getLogger
    >,
  };
}

/**
 * Assert that the sink the case is about wrote the operator's path as they
 * typed it: the copy it alone writes is there, the path is there unescaped, and
 * no line the drive produced holds the escaped form.
 */
function expectPathAsTyped(
  outcome: LineOutcome,
  says: readonly string[],
): void {
  const text = outcome.lines.join("\n");
  for (const phrase of says) expect(text).toContain(phrase);
  expect(text).toContain(outcome.filePath);
  expect(text).not.toContain(escaped(outcome.filePath));
}

/** Run `act`, returning what it threw. */
async function raised(act: () => unknown): Promise<unknown> {
  try {
    await act();
  } catch (err: unknown) {
    return err;
  }
  throw new Error("the driver raised nothing");
}

/** Write a config file the exchange loader parses cleanly. */
function writeFiledropConfig(configFile: string): void {
  fs.writeFileSync(configFile, YAML.stringify(FILEDROP_CONFIG));
}

function sampleSpec(): ExchangeSpec {
  return {
    connection: { channel: "filedrop", path: "/mnt/share" },
    linkageTerms: getDefaultLinkageTerms("Test Party"),
  };
}

// --- refusals ----------------------------------------------------------------

const REFUSALS: readonly SinkCase<RefusalOutcome>[] = [
  {
    name: "exchange: a config file that does not exist",
    says: ["does not exist. If your partner sent you an invitation"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      return {
        filePath,
        thrown: await raised(() =>
          loadConfig({ configFile: filePath, keyFile: backslashedPath("k") }),
        ),
      };
    },
  },
  {
    name: "exchange: a config file that cannot be read",
    says: ["could not be read"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      fs.mkdirSync(filePath);
      return {
        filePath,
        thrown: await raised(() =>
          loadConfig({ configFile: filePath, keyFile: backslashedPath("k") }),
        ),
      };
    },
  },
  {
    name: "exchange: a config file that is not a valid exchange spec",
    says: ["is not a valid exchange spec"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      fs.writeFileSync(filePath, YAML.stringify({ connection: {} }));
      return {
        filePath,
        thrown: await raised(() =>
          loadConfig({ configFile: filePath, keyFile: backslashedPath("k") }),
        ),
      };
    },
  },
  {
    name: "exchange: a malformed key file",
    says: ["is not a key file this version of Alcove can read."],
    drive: async () => {
      const configFile = backslashedPath("alcove.yaml");
      writeFiledropConfig(configFile);
      const filePath = backslashedPath(".alcove.key");
      fs.writeFileSync(filePath, JSON.stringify({ version: "nonsense" }));
      return {
        filePath,
        thrown: await raised(() =>
          loadConfig({ configFile, keyFile: filePath }),
        ),
      };
    },
  },
  {
    name: "exchange: a key file that does not exist",
    says: ["There is no file at "],
    drive: async () => {
      const configFile = backslashedPath("alcove.yaml");
      writeFiledropConfig(configFile);
      const filePath = backslashedPath(".alcove.key");
      return {
        filePath,
        thrown: await raised(() =>
          loadConfig({ configFile, keyFile: filePath }),
        ),
      };
    },
  },
  {
    name: "exchange: a shared secret that has expired",
    says: [" expired "],
    drive: async () => {
      const configFile = backslashedPath("alcove.yaml");
      writeFiledropConfig(configFile);
      const filePath = backslashedPath(".alcove.key");
      saveKeyFile(filePath, {
        sharedSecret: TOKEN,
        expires: "2020-01-01T00:00:00.000Z",
      });
      return {
        filePath,
        thrown: await raised(() =>
          loadConfig({ configFile, keyFile: filePath }),
        ),
      };
    },
  },
  {
    name: "exchange: a signing identity file that is not there",
    says: ["no signing key was found at"],
    drive: async () => {
      const filePath = backslashedPath("identity.json");
      const signing = {
        mode: "certificate" as const,
        identityFile: filePath,
      };
      const configPath = backslashedPath("alcove.yaml");
      return {
        filePath,
        thrown: await raised(() =>
          resolveSigningPersist(
            signing,
            "Test Party",
            configPath,
            undefined,
            certificateModeIdentityLocation(signing, configPath),
          ),
        ),
      };
    },
  },
  {
    name: "init: a file already at the path with no terminal to confirm",
    says: ["refusing to overwrite it without an interactive confirmation"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      fs.writeFileSync(filePath, "");
      return {
        filePath,
        thrown: await raised(() =>
          decideOverwrite(filePath, {
            interactive: false,
            confirm: () => Promise.resolve(false),
          }),
        ),
      };
    },
  },
  {
    name: "provision: a reused config removed since it was reconciled",
    says: ["no longer exists"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      return {
        filePath,
        thrown: await raised(() =>
          provisionConfigAndKey(
            { reuse: () => {} },
            { sharedSecret: TOKEN },
            { configPath: filePath, keyPath: backslashedPath(".alcove.key") },
          ),
        ),
      };
    },
  },
  {
    name: "record verify: a record file that cannot be read",
    says: ["could not be read"],
    drive: async () => {
      const filePath = backslashedPath("record.json");
      fs.mkdirSync(filePath);
      return {
        filePath,
        thrown: await raised(() => readExchangeRecordFile(filePath)),
      };
    },
  },
  {
    name: "record verify: a record file of an unrecognized version",
    says: ["has an unrecognized version"],
    drive: async () => {
      const filePath = backslashedPath("record.json");
      fs.writeFileSync(filePath, JSON.stringify({ version: "alcove/nope" }));
      return {
        filePath,
        thrown: await raised(() => readVerifiableArtifact(filePath)),
      };
    },
  },
  {
    name: "record verify: a record file that is not a valid exchange record",
    says: ["is not a valid exchange record"],
    drive: async () => {
      const filePath = backslashedPath("record.json");
      fs.writeFileSync(
        filePath,
        JSON.stringify({ version: EXCHANGE_RECORD_VERSION }),
      );
      return {
        filePath,
        thrown: await raised(() => readExchangeRecordFile(filePath)),
      };
    },
  },
  {
    name: "record verify: a signed-record file that is not a signed receipt",
    says: ["is not a valid signed receipt"],
    drive: async () => {
      const filePath = backslashedPath("signed.json");
      fs.writeFileSync(
        filePath,
        JSON.stringify({ version: SIGNED_RECEIPT_VERSION }),
      );
      return {
        filePath,
        thrown: await raised(() => readSignedRecordFile(filePath)),
      };
    },
  },
  {
    name: "record verify: a verification-keys file of an unrecognized version",
    says: ["has an unrecognized version"],
    drive: async () => {
      const filePath = backslashedPath("keys.json");
      fs.writeFileSync(filePath, JSON.stringify({ version: "alcove/nope" }));
      return {
        filePath,
        thrown: await raised(() => readVerificationKeysFile(filePath)),
      };
    },
  },
  {
    name: "record verify: a verification-keys file that is not valid",
    says: ["is not valid"],
    drive: async () => {
      const filePath = backslashedPath("keys.json");
      fs.writeFileSync(
        filePath,
        JSON.stringify({ version: EXCHANGE_KEYS_VERSION }),
      );
      return {
        filePath,
        thrown: await raised(() => readVerificationKeysFile(filePath)),
      };
    },
  },
  {
    name: "record verify: a named config file that does not exist",
    says: ["does not exist"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      return {
        filePath,
        thrown: await raised(() => readVerificationConfig(filePath)),
      };
    },
  },
  {
    name: "record verify: a config file that cannot be read",
    says: ["could not be read"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      fs.mkdirSync(filePath);
      return {
        filePath,
        thrown: await raised(() => readVerificationConfig(filePath)),
      };
    },
  },
  {
    name: "fingerprint: a named config file that does not exist",
    says: ["config file", "does not exist"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      return {
        filePath,
        thrown: await raised(() => readConfigHints(filePath, true)),
      };
    },
  },
  {
    name: "fingerprint: a config file that cannot be read",
    says: ["config file", "could not be read"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      fs.mkdirSync(filePath);
      return {
        filePath,
        thrown: await raised(() => readConfigHints(filePath, true)),
      };
    },
  },
  {
    name: "init: an input file it could not read",
    says: ["could not read input file"],
    drive: async () => {
      // A directory at the path: the read fails past the existence check that
      // would otherwise refuse first, and the errno quotes no path of its own.
      const filePath = backslashedPath("input.csv");
      fs.mkdirSync(filePath);
      return {
        filePath,
        thrown: await raised(() => buildTemplateData(filePath, "Test Party")),
      };
    },
  },
  {
    name: "record verify: a pinned fingerprint that is not a fingerprint",
    says: ["signing.partner_fingerprint"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      fs.writeFileSync(
        filePath,
        YAML.stringify({ signing: { partner_fingerprint: "not-a-digest" } }),
      );
      return {
        filePath,
        thrown: await raised(() =>
          pinnedFingerprintFrom(readVerificationConfig(filePath)?.signing),
        ),
      };
    },
  },
];

for (const { name, says, drive } of REFUSALS)
  test(`${name} names the path as the operator typed it`, async () => {
    const { thrown, filePath } = await drive();

    expect(thrown).toBeInstanceOf(Error);
    expect(markedFragments(thrown)).toEqual([filePath]);
    const rendered = sanitizeErrorForDisplay(thrown);
    // The refusal under test is the one that fired, so a case cannot pass on
    // some other message that happens to name the same path.
    for (const phrase of says) expect(rendered).toContain(phrase);
    expect(rendered).toContain(filePath);
    expect(rendered).not.toContain(escaped(filePath));
  });

// A config read whose fs message names the path a second time, unmarked: a file
// standing where a directory of the path should be (ENOTDIR off Windows, which
// reports ENOENT instead). Each reader states the system's words and the errno
// code.
const CONFIG_READERS: ReadonlyArray<[string, (filePath: string) => unknown]> = [
  [
    "exchange",
    (filePath) =>
      loadConfig({ configFile: filePath, keyFile: backslashedPath("k") }),
  ],
  ["signing fingerprint", (filePath) => readConfigHints(filePath, true)],
  ["record verify", (filePath) => readVerificationConfig(filePath)],
];

for (const [command, read] of CONFIG_READERS)
  test.skipIf(process.platform === "win32")(
    `${command}: a config read failure names the path once, with the errno code`,
    async () => {
      const notADirectory = backslashedPath("not-a-directory");
      fs.writeFileSync(notADirectory, "");
      const filePath = path.join(notADirectory, "alcove.yaml");

      const thrown = await raised(() => read(filePath));

      expect(markedFragments(thrown)).toEqual([filePath]);
      expect((thrown as Error).message.split(filePath)).toHaveLength(2);
      const rendered = sanitizeErrorForDisplay(thrown);
      expect(rendered).toContain(
        `${filePath} could not be read (not a directory, ENOTDIR)`,
      );
      expect(rendered).not.toContain(escaped(filePath));
    },
  );

// The in-place edit reads the same file, and fails the same way: a directory
// standing where the file should be reads as EISDIR, whose fs message ("EISDIR:
// illegal operation on a directory, read") would not mark the path at all.
test("an in-place config edit that cannot read the file names the path once, with the system's words and the errno code", async () => {
  const filePath = backslashedPath("a-directory");
  fs.mkdirSync(filePath);

  const thrown = await raised(() =>
    persistExpectedPartnerDeduplicate(filePath, true),
  );

  expect(markedFragments(thrown)).toEqual([filePath]);
  expect((thrown as Error).message.split(filePath)).toHaveLength(2);
  const rendered = sanitizeErrorForDisplay(thrown);
  expect(rendered).toContain(
    `${filePath} could not be read (illegal operation on a directory, EISDIR)`,
  );
  expect(rendered).not.toContain(escaped(filePath));
  expect(rendered).not.toContain("EISDIR:");
});

// --- log and prompt lines ----------------------------------------------------

const LINES: readonly SinkCase<LineOutcome>[] = [
  {
    name: "exchange: the spec it loaded",
    says: ["loaded exchange spec from"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      writeFiledropConfig(filePath);
      const keyFile = backslashedPath(".alcove.key");
      saveKeyFile(keyFile, { sharedSecret: TOKEN });
      const lines = captureLines(getLogger("exchange"));
      loadConfig({ configFile: filePath, keyFile });
      return { filePath, lines };
    },
  },
  {
    name: "fingerprint: an existing identity --force could not read",
    says: ["--force"],
    drive: async () => {
      const filePath = backslashedPath("identity.json");
      fs.writeFileSync(filePath, "{ not json");
      const { log, lines } = stubLog();
      await resolveSigningIdentity({
        identityPath: filePath,
        identityArg: "Test Party",
        force: true,
        log,
      });
      return { filePath, lines };
    },
  },
  {
    name: "invite: the key file that withdraws an offline invitation",
    says: ["To withdraw this invitation"],
    drive: async () => {
      const filePath = backslashedPath(".alcove.key");
      return { filePath, lines: [offlineAbandonNotice(filePath)] };
    },
  },
  {
    name: "zero-setup: the config and key file both parties saved",
    says: ["established a shared secret with your partner"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      const { log, lines } = stubLog();
      finalizeBootstrap({
        save: true,
        bootstrap: { sharedSecret: TOKEN, partnerSaveIntent: true },
        spec: sampleSpec(),
        configFile: filePath,
        keyFile: backslashedPath(".alcove.key"),
        log,
      });
      return { filePath, lines };
    },
  },
  {
    name: "zero-setup: the config saved with no shared secret",
    says: ["your partner did not also choose to save"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      const { log, lines } = stubLog();
      finalizeBootstrap({
        save: true,
        bootstrap: { partnerSaveIntent: false },
        spec: sampleSpec(),
        configFile: filePath,
        keyFile: backslashedPath(".alcove.key"),
        log,
      });
      return { filePath, lines };
    },
  },
];

for (const { name, says, drive } of LINES)
  test(`${name} names the path as the operator typed it`, async () => {
    expectPathAsTyped(await drive(), says);
  });

// --- sinks a command drive reaches -------------------------------------------

// The sinks above sit behind an exported step; the ones below are written where
// the command runs, so each case drives the command itself and reads the lines
// it put on stderr -- where every diagnostic and every prompt goes, stdout being
// reserved for a command's result.

snapshotDiagnosticSinkAndLevel();

const LINKAGE_COLUMNS = ["first_name", "last_name", "dob", "ssn"];
const SAMPLE_CSV = `${LINKAGE_COLUMNS.join(",")}\nAlice,Smith,1990-01-02,223456789\n`;
const FUTURE = (): string => new Date(Date.now() + 3_600_000).toISOString();

const sampleTerms = (identity: string): LinkageTerms =>
  getDefaultLinkageTerms(identity, inferMetadata(LINKAGE_COLUMNS, []));

/** An input CSV under the fixture directory, at an ordinary path. */
function writeInput(): string {
  const input = path.join(dir, "input.csv");
  fs.writeFileSync(input, SAMPLE_CSV);
  return input;
}

/** An invitation the acceptor can decode, optionally seeding a connection. */
async function encodedInvitation(
  connectionEndpoint?: ConnectionEndpoint,
): Promise<string> {
  return encodeInvitation({
    version: "1",
    linkageTerms: sampleTerms("Inviter Org"),
    sharedSecret: generateSharedSecret(),
    expires: FUTURE(),
    connectionEndpoint,
  });
}

/** Options naming fresh config and key paths, as the bootstrap commands take. */
function bootstrapOptions(
  overrides: Partial<CommonBootstrapOptions> = {},
): CommonBootstrapOptions {
  return {
    configFile: path.join(dir, "alcove.yaml"),
    keyFile: path.join(dir, ".alcove.key"),
    identity: "Agency B",
    record: false,
    eventStream: false,
    logLevel: logLibrary.levels.SILENT,
    verbosity: 0,
    ...overrides,
  };
}

/** A silent logger of its own, so a drive's warnings reach the spy alone. */
function silentLogger(name: string): ReturnType<typeof getLogger> {
  const log = getLogger(name);
  log.setLevel("silent");
  return log;
}

/** Run a command, returning every line it wrote where the operator reads. */
async function stderrLinesOf(act: () => Promise<void>): Promise<string[]> {
  const exit = captureProcessExit();
  const stdout = vi.spyOn(console, "log").mockImplementation(() => {});
  const stdio = captureStdio();
  try {
    await runToExit(act);
  } finally {
    stdio.restore();
    stdout.mockRestore();
    exit.mockRestore();
  }
  return stdio.stderrWrites.join("").split("\n");
}

/** The argv a command handler reads, with the lines it emits kept. */
function argvOf(overrides: Record<string, unknown>): Arguments {
  return {
    _: [],
    $0: "alcove",
    "log-level": "info",
    record: false,
    ...overrides,
  } as unknown as Arguments;
}

const COMMAND_LINES: readonly SinkCase<LineOutcome>[] = [
  {
    name: "accept: a pre-existing config that is not valid YAML",
    says: ["is not valid YAML"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      fs.writeFileSync(filePath, "a:\n\tb: 1\n");
      const invitation = await encodedInvitation();
      const thrown = await raised(() =>
        validateAccept({
          resolved: { mode: "offline", invitation },
          options: bootstrapOptions({ configFile: filePath }),
          log: silentLogger("accept-marks-yaml"),
        }),
      );
      return { filePath, lines: [sanitizeErrorForDisplay(thrown)] };
    },
  },
  {
    name: "accept: a pre-existing config that cannot be read",
    says: ["could not be read (illegal operation on a directory, EISDIR)"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      fs.mkdirSync(filePath);
      const invitation = await encodedInvitation();
      const thrown = await raised(() =>
        validateAccept({
          resolved: { mode: "offline", invitation },
          options: bootstrapOptions({ configFile: filePath }),
          log: silentLogger("accept-marks-unreadable"),
        }),
      );
      return { filePath, lines: [sanitizeErrorForDisplay(thrown)] };
    },
  },
  {
    name: "accept: a pre-existing config that is not a valid exchange spec",
    says: ["could not be parsed to compare against"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      fs.writeFileSync(filePath, YAML.stringify({ connection: {} }));
      const invitation = await encodedInvitation();
      const thrown = await raised(() =>
        validateAccept({
          resolved: { mode: "offline", invitation },
          options: bootstrapOptions({ configFile: filePath }),
          log: silentLogger("accept-marks-spec"),
        }),
      );
      return { filePath, lines: [sanitizeErrorForDisplay(thrown)] };
    },
  },
  {
    name: "accept: a kept config the invitation agrees with",
    says: ["matches the invitation"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      saveConfig(filePath, {
        connection: { channel: "filedrop", path: "/mnt/share" },
        linkageTerms: sampleTerms("Acceptor Org"),
      });
      const log = silentLogger("accept-marks-kept");
      const info = vi.spyOn(log, "info");
      await validateAccept({
        resolved: { mode: "offline", invitation: await encodedInvitation() },
        options: bootstrapOptions({ configFile: filePath }),
        log,
      });
      return {
        filePath,
        lines: info.mock.calls.map((call) => String(call[0])),
      };
    },
  },
  {
    name: "accept: a kept config whose connection differs from the URL's",
    says: [
      "they apply to this exchange only",
      "the connection differences above",
    ],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      saveConfig(filePath, {
        connection: {
          channel: "sftp",
          server: { host: "host", port: 2222 },
        },
        linkageTerms: sampleTerms("Acceptor Org"),
      });
      const log = silentLogger("accept-marks-connection");
      const lines: string[] = [];
      vi.spyOn(log, "warn").mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(" "));
      });
      vi.spyOn(log, "info").mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(" "));
      });
      await validateAccept({
        resolved: {
          mode: "online",
          url: new URL("sftp://host:2223"),
          invitation: await encodedInvitation(),
          input: writeInput(),
        },
        options: bootstrapOptions({ configFile: filePath }),
        log,
      });
      return { filePath, lines };
    },
  },
  {
    name: "accept: the config it reused",
    says: ["reused the existing configuration at"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      saveConfig(filePath, {
        connection: { channel: "filedrop", path: "/mnt/share" },
        linkageTerms: sampleTerms("Acceptor Org"),
      });
      const invitation = await encodedInvitation();
      const input = writeInput();
      const lines = await stderrLinesOf(() =>
        acceptHandler(
          argvOf({
            identity: "Agency B",
            args: [invitation, input],
            "consent-to-terms": true,
            "config-file": filePath,
            "key-file": path.join(dir, ".alcove.key"),
          }),
        ),
      );
      return { filePath, lines };
    },
  },
  {
    name: "accept: the config and key file it wrote with no endpoint to seed",
    says: ["fill in the connection block before"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      fs.rmSync(filePath, { force: true });
      const invitation = await encodedInvitation();
      const input = writeInput();
      const lines = await stderrLinesOf(() =>
        acceptHandler(
          argvOf({
            identity: "Agency B",
            args: [invitation, input],
            "consent-to-terms": true,
            "config-file": filePath,
            "key-file": backslashedPath(".alcove.key"),
          }),
        ),
      );
      return { filePath, lines };
    },
  },
  {
    name: "accept: the key file it wrote",
    says: ["wrote key file to"],
    drive: async () => {
      const filePath = backslashedPath(".alcove.key");
      const invitation = await encodedInvitation();
      const input = writeInput();
      const lines = await stderrLinesOf(() =>
        acceptHandler(
          argvOf({
            identity: "Agency B",
            args: [invitation, input],
            "consent-to-terms": true,
            "config-file": backslashedPath("alcove.yaml"),
            "key-file": filePath,
          }),
        ),
      );
      return { filePath, lines };
    },
  },
  {
    name: "accept: the config it seeded from a webrtc endpoint",
    says: ["it needs no credentials of your own"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      // No input file: an acceptance that names one runs the exchange through
      // the endpoint instead of writing a configuration to run later.
      const invitation = await encodedInvitation({
        channel: "webrtc",
        host: "peers.example.org",
        path: "/psi",
      });
      const lines = await stderrLinesOf(() =>
        acceptHandler(
          argvOf({
            identity: "Agency B",
            args: [invitation],
            "consent-to-terms": true,
            "config-file": filePath,
            "key-file": path.join(dir, ".alcove.key"),
          }),
        ),
      );
      return { filePath, lines };
    },
  },
  {
    name: "accept: the config it seeded from an sftp endpoint",
    says: ["review it and add your own credentials"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      const invitation = await encodedInvitation({
        channel: "sftp",
        host: "sftp.example.org",
        path: "/drop",
      });
      const input = writeInput();
      const lines = await stderrLinesOf(() =>
        acceptHandler(
          argvOf({
            identity: "Agency B",
            args: [invitation, input],
            "consent-to-terms": true,
            "config-file": filePath,
            "key-file": path.join(dir, ".alcove.key"),
          }),
        ),
      );
      return { filePath, lines };
    },
  },
];

for (const { name, says, drive } of COMMAND_LINES)
  test(`${name} names the path as the operator typed it`, async () => {
    expectPathAsTyped(await drive(), says);
  });

/** A signed receipt between two parties, written under the fixture dir. */
async function writeSignedRecord(filePath: string): Promise<void> {
  const content: ReceiptContent = {
    termsHash: "dGVybXNIYXNo",
    initiatorToResponderPayload: "aTJyUGF5bG9hZA",
    responderToInitiatorPayload: "cjJpUGF5bG9hZA",
    binder: "YmluZGVy",
  };
  const initiator = await generateSigningIdentity("Party A");
  const responder = await generateSigningIdentity("Party B");
  fs.writeFileSync(
    filePath,
    serializeDualSignedRecord({
      version: SIGNED_RECEIPT_VERSION,
      content,
      initiator: {
        certificate: initiator.certificate,
        signature: await signReceiptContent(
          await signingKeyHandleFromIdentity(initiator),
          content,
          "initiator",
        ),
      },
      responder: {
        certificate: responder.certificate,
        signature: await signReceiptContent(
          await signingKeyHandleFromIdentity(responder),
          content,
          "responder",
        ),
      },
    }),
  );
}

/** Verify a signed receipt against a config naming `identityFile`. */
async function verifyReceiptWithConfiguredIdentity(
  identityFile: string,
): Promise<string[]> {
  const configFile = path.join(dir, "alcove.yaml");
  fs.writeFileSync(
    configFile,
    YAML.stringify({ signing: { identity_file: identityFile } }),
  );
  const record = path.join(dir, "receipt.json");
  await writeSignedRecord(record);
  return await stderrLinesOf(() =>
    verifyReceiptHandler(argvOf({ record, "config-file": configFile })),
  );
}

const MORE_COMMAND_LINES: readonly SinkCase<LineOutcome>[] = [
  {
    name: "fingerprint: an identity file created and removed under it",
    says: ["is being created and removed concurrently"],
    drive: async () => {
      // Every exclusive create loses to a file that is gone when it is read:
      // the condition the retry bound answers.
      const filePath = backslashedPath("identity.json");
      vi.spyOn(identityFile, "saveSigningIdentity").mockImplementation((p) => {
        throw new fileUtils.FileExistsError(p);
      });
      vi.spyOn(identityFile, "loadSigningIdentity").mockResolvedValue(
        undefined,
      );
      const thrown = await raised(() =>
        resolveSigningIdentity({
          identityPath: filePath,
          identityArg: "Test Party",
          force: false,
          log: stubLog().log,
        }),
      );
      return { filePath, lines: [sanitizeErrorForDisplay(thrown)] };
    },
  },
  {
    name: "fingerprint: the identity file it wrote",
    says: ["signing key"],
    drive: async () => {
      const filePath = backslashedPath("identity.json");
      const lines = await stderrLinesOf(() =>
        fingerprintHandler(
          argvOf({
            "identity-file": filePath,
            identity: "Test Party",
            force: false,
          }),
        ),
      );
      return { filePath, lines };
    },
  },
  {
    name: "invite: a --linkage-strategy the config's own terms override",
    says: ["Edit linkage_strategy in"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      saveConfig(filePath, {
        connection: { channel: "filedrop", path: "/mnt/share" },
        linkageTerms: sampleTerms("Agency A"),
      });
      const { log, lines } = stubLog();
      await validateInvite({
        resolved: { mode: "offline", input: writeInput() },
        options: bootstrapOptions({
          identity: "Agency A",
          configFile: filePath,
          keyFile: path.join(dir, ".alcove.key"),
        }),
        acceptTimeout: 900,
        linkageStrategy: "single-pass",
        log,
      });
      return { filePath, lines };
    },
  },
  {
    name: "invite: the config an input is checked against",
    says: ["checking the input file"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      saveConfig(filePath, {
        connection: { channel: "filedrop", path: "/mnt/share" },
        linkageTerms: sampleTerms("Agency A"),
      });
      const { log, lines } = stubLog();
      await validateInvite({
        resolved: { mode: "offline", input: writeInput() },
        options: bootstrapOptions({
          identity: "Agency A",
          configFile: filePath,
          keyFile: path.join(dir, ".alcove.key"),
        }),
        acceptTimeout: 900,
        log,
      });
      return { filePath, lines };
    },
  },
  {
    name: "invite: the config the terms come from with no input named",
    says: ["deriving the invitation's linkage terms from it."],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      saveConfig(filePath, {
        connection: { channel: "filedrop", path: "/mnt/share" },
        linkageTerms: sampleTerms("Agency A"),
      });
      const { log, lines } = stubLog();
      await validateInvite({
        resolved: { mode: "offline", input: undefined },
        options: bootstrapOptions({
          identity: "Agency A",
          configFile: filePath,
          keyFile: path.join(dir, ".alcove.key"),
        }),
        acceptTimeout: 900,
        log,
      });
      return { filePath, lines };
    },
  },
  {
    name: "invite: the config and key file an offline mint wrote",
    says: ["wrote config to", "fill in the connection block in"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      const input = writeInput();
      const lines = await stderrLinesOf(() =>
        inviteHandler(
          argvOf({
            identity: "Agency A",
            args: [input],
            "config-file": filePath,
            "key-file": backslashedPath(".alcove.key"),
          }),
        ),
      );
      return { filePath, lines };
    },
  },
  {
    name: "invite: a kept config whose payload.send the mint rewrote",
    says: ["linkage_terms.payload.send in", "rewritten to match"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      saveConfig(filePath, {
        connection: { channel: "filedrop", path: "/mnt/share" },
        linkageTerms: {
          ...sampleTerms("Agency A"),
          payload: { send: [{ name: "secret" }] },
        },
        metadata: [
          ...inferMetadata(LINKAGE_COLUMNS, []),
          { name: "notes", type: "other", role: "payload", isPayload: true },
        ],
      });
      const lines = await stderrLinesOf(() =>
        inviteHandler(
          argvOf({
            identity: "Agency A",
            args: [],
            "config-file": filePath,
            "key-file": backslashedPath(".alcove.key"),
          }),
        ),
      );
      return { filePath, lines };
    },
  },
  {
    name: "invite: the key file an offline mint wrote beside a kept config",
    says: ["derived the invitation's linkage terms from"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      saveConfig(filePath, {
        connection: { channel: "filedrop", path: "/mnt/share" },
        linkageTerms: sampleTerms("Agency A"),
      });
      const input = writeInput();
      const lines = await stderrLinesOf(() =>
        inviteHandler(
          argvOf({
            identity: "Agency A",
            args: [input],
            "config-file": filePath,
            "key-file": backslashedPath(".alcove.key"),
          }),
        ),
      );
      return { filePath, lines };
    },
  },
  {
    name: "init: the file it left alone at the prompt",
    says: ["Overwrite", "left the existing file at"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      fs.writeFileSync(filePath, "");
      const lines = await stderrLinesOf(() =>
        withStdin(answeringTtyStream("n"), () =>
          initHandler(argvOf({ "config-file": filePath })),
        ),
      );
      return { filePath, lines };
    },
  },
  {
    name: "init: the template it wrote",
    says: ["wrote a configuration template to"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      const lines = await stderrLinesOf(() =>
        initHandler(argvOf({ "config-file": filePath })),
      );
      return { filePath, lines };
    },
  },
  {
    name: "record verify: a --config-file that does not exist",
    says: ["config file", "does not exist"],
    drive: async () => {
      const filePath = backslashedPath("alcove.yaml");
      const record = path.join(dir, "receipt.json");
      await writeSignedRecord(record);
      const lines = await stderrLinesOf(() =>
        verifyReceiptHandler(argvOf({ record, "config-file": filePath })),
      );
      return { filePath, lines };
    },
  },
  {
    name: "record verify: an --identity-file that does not exist",
    says: ["signing key file", "does not exist"],
    drive: async () => {
      const filePath = backslashedPath("identity.json");
      const record = path.join(dir, "receipt.json");
      await writeSignedRecord(record);
      const lines = await stderrLinesOf(() =>
        verifyReceiptHandler(argvOf({ record, "identity-file": filePath })),
      );
      return { filePath, lines };
    },
  },
  {
    name: "record verify: a configured signing identity that does not exist",
    says: ["named by the configuration's signing.identity_file", "anchors no"],
    drive: async () => {
      const filePath = backslashedPath("identity.json");
      return {
        filePath,
        lines: await verifyReceiptWithConfiguredIdentity(filePath),
      };
    },
  },
  {
    name: "record verify: a configured signing identity it could not read",
    says: ["could not be read, so it anchors"],
    drive: async () => {
      const filePath = backslashedPath("identity.json");
      fs.writeFileSync(filePath, "{ not json");
      return {
        filePath,
        lines: await verifyReceiptWithConfiguredIdentity(filePath),
      };
    },
  },
  {
    name: "record verify: a signed receipt named beside --signed-record",
    says: ["is already a signed receipt"],
    drive: async () => {
      const filePath = backslashedPath("receipt.json");
      await writeSignedRecord(filePath);
      const lines = await stderrLinesOf(() =>
        verifyReceiptHandler(
          argvOf({ record: filePath, "signed-record": filePath }),
        ),
      );
      return { filePath, lines };
    },
  },
  {
    name: "record verify: a signed receipt named beside --keys",
    says: ["which commits to no data"],
    drive: async () => {
      const filePath = backslashedPath("receipt.json");
      await writeSignedRecord(filePath);
      const lines = await stderrLinesOf(() =>
        verifyReceiptHandler(
          argvOf({
            record: filePath,
            keys: path.join(dir, "keys.json"),
            "input-file": path.join(dir, "input.csv"),
            "result-file": path.join(dir, "result.csv"),
          }),
        ),
      );
      return { filePath, lines };
    },
  },
];

for (const { name, says, drive } of MORE_COMMAND_LINES)
  test(`${name} names the path as the operator typed it`, async () => {
    expectPathAsTyped(await drive(), says);
  });

// --- a marker in the path, at a log sink -------------------------------------

// The two warnings about the configured signing identity compose the path ahead
// of the guidance that tells the operator what it cost them, and the log sink's
// private-key strip fails closed from a BEGIN marker to the end of the argument
// it is redacting. Marking the path redacts it where it is composed, so a
// marker the operator spelled in their own path is confined to the path and the
// guidance behind it still arrives.

const DANGLING_MARKER = "-----BEGIN OPENSSH PRIVATE KEY-----";
const REDACTED = "[redacted private key]";

const MARKER_IN_PATH: readonly SinkCase<LineOutcome>[] = [
  {
    name: "record verify: a configured signing identity that does not exist",
    says: ["named by the configuration's signing.identity_file"],
    drive: async () => {
      const filePath = backslashedPath(`${DANGLING_MARKER}identity.json`);
      return {
        filePath,
        lines: await verifyReceiptWithConfiguredIdentity(filePath),
      };
    },
  },
  {
    name: "record verify: a configured signing identity it could not read",
    says: ["could not be read, so it anchors"],
    drive: async () => {
      const filePath = backslashedPath(`${DANGLING_MARKER}identity.json`);
      fs.writeFileSync(filePath, "{ not json");
      return {
        filePath,
        lines: await verifyReceiptWithConfiguredIdentity(filePath),
      };
    },
  },
];

for (const { name, says, drive } of MARKER_IN_PATH)
  test(`${name} keeps its guidance behind a marker in the path`, async () => {
    const { lines } = await drive();
    const text = lines.join("\n");

    expect(text).toContain(REDACTED);
    expect(text).not.toContain("OPENSSH");
    for (const phrase of says) expect(text).toContain(phrase);
  });

const INIT_WRITE_FAILURES: readonly SinkCase<LineOutcome>[] = [
  {
    name: "init: a template path it could not write",
    says: ["could not write"],
    drive: async () => {
      // A write that fails where no earlier check could have seen it: the path
      // held nothing when the overwrite decision was taken.
      const filePath = backslashedPath("alcove.yaml");
      vi.spyOn(fileUtils, "writeFileOwnerOnly").mockImplementationOnce(() => {
        throw new Error("EROFS: read-only file system");
      });
      const lines = await stderrLinesOf(() =>
        initHandler(argvOf({ "config-file": filePath })),
      );
      return { filePath, lines };
    },
  },
  {
    name: "init: a file that appeared after the overwrite check",
    says: ["a file appeared at"],
    drive: async () => {
      // The write finds a file the overwrite decision did not: nothing was at
      // the path when that decision was taken.
      const filePath = backslashedPath("alcove.yaml");
      vi.spyOn(fileUtils, "writeFileOwnerOnly").mockImplementationOnce(() => {
        throw new fileUtils.FileExistsError(filePath);
      });
      const lines = await stderrLinesOf(() =>
        initHandler(argvOf({ "config-file": filePath })),
      );
      return { filePath, lines };
    },
  },
];

for (const { name, says, drive } of INIT_WRITE_FAILURES)
  test(`${name} names the path as the operator typed it`, async () => {
    expectPathAsTyped(await drive(), says);
  });

// --- a file or folder that cannot be read or written -------------------------
//
// The system's own message repeats the path, and where nobody marked it, the
// repeat doubles each backslash and escapes each accented letter. Each refusal
// names the path once, as typed, with the error code after it.

const FAILED_ON = "once";

/** The system's own error for `call` on `target`, as Node words it. */
function systemError(
  code: string,
  syscall: string,
  target?: string,
): NodeJS.ErrnoException {
  const on = target === undefined ? "" : ` '${target}'`;
  return Object.assign(
    new Error(`${code}: the code in words, ${syscall}${on}`),
    { code, syscall, ...(target !== undefined && { path: target }) },
  );
}

type FailingCall =
  | "readFileSync"
  | "statSync"
  | "lstatSync"
  | "mkdirSync"
  | "openSync"
  | "closeSync"
  | "rmSync";

/** Fail the next `call` on a path holding {@link FAILED_ON}, or the next call
 * at all where it takes a descriptor. */
function failNext(call: FailingCall, code: string, syscall: string): void {
  const real = fs[call] as (...args: unknown[]) => unknown;
  let failed = false;
  vi.spyOn(fs, call).mockImplementation(((...args: unknown[]) => {
    const [target] = args;
    const named = typeof target === "string" ? target : undefined;
    if (!failed && (named === undefined || named.includes(FAILED_ON))) {
      failed = true;
      throw systemError(code, syscall, named);
    }
    return real(...args);
  }) as never);
}

interface PathOnceCase {
  readonly name: string;
  /** The message around the path, which stands at `PATH`. */
  readonly says: string;
  readonly drive: (target: string) => unknown;
}

const quietLog = () => stubLog().log;

/** A configuration file at `target` that holds `text`. */
function configHolding(target: string, text: string): string {
  fs.writeFileSync(target, text);
  return target;
}

const FILLABLE_CONFIG = "linkage_terms:\n  identity: A\n";
const PINNABLE_CONFIG = "signing:\n  mode: certificate\n";
const PIN = "WiJHb37O9YMHrcF0R6g0UXgzAjW60jWYVSTgqA326yg";

const NO_CODE = "whoami returned an empty string";

/** Fail the next rewrite of a configuration with an error that has no code and
 * names no file. */
function failWriteWithoutCode(): void {
  vi.spyOn(fileUtils, "writeFileInPlace").mockImplementationOnce(() => {
    throw new Error(NO_CODE);
  });
}

const PATH_ONCE: readonly PathOnceCase[] = [
  {
    name: "signing key file: a read",
    says: "signing key file at PATH could not be read (permission denied, EACCES)",
    drive: (target) => {
      failNext("readFileSync", "EACCES", "open");
      return identityFile.loadSigningCertificate(target);
    },
  },
  {
    name: "output folder: a check",
    says: "the output folder PATH cannot be checked (i/o error, EIO). Make the folder reachable, or name another folder as the output.",
    drive: (target) => {
      failNext("statSync", "EIO", "stat");
      preflightOutputFolder(target, quietLog());
    },
  },
  {
    name: "output folder: its creation",
    says: "the output folder PATH cannot be created (read-only file system, EROFS). Create the folder, or name an existing writable folder as the output.",
    drive: (target) => {
      failNext("mkdirSync", "EROFS", "mkdir");
      preflightOutputFolder(target, quietLog());
    },
  },
  {
    name: "output folder: a write",
    says: "the output folder PATH is not writable (permission denied, EACCES). Restore write access to it",
    drive: (target) => {
      fs.mkdirSync(target);
      failNext("openSync", "EACCES", "open");
      preflightOutputFolder(target, quietLog());
    },
  },
  {
    name: "output folder: a probe file left behind",
    says: "the output folder PATH was checked for write access, but the check could not remove its probe file .alcove-write-probe-",
    drive: (target) => {
      fs.mkdirSync(target);
      failNext("rmSync", "EBUSY", "rm");
      preflightOutputFolder(target, quietLog());
    },
  },
  {
    name: "output folder: a full disk and a probe file left behind",
    says: "the output folder PATH is not writable (no space left on device, ENOSPC), and the check could not remove its probe file .alcove-write-probe-",
    drive: (target) => {
      fs.mkdirSync(target);
      // Only the Linux check reports a probe it cannot close.
      onTestFinished(setPlatform("linux"));
      failNext("closeSync", "ENOSPC", "close");
      failNext("rmSync", "EBUSY", "rm");
      preflightOutputFolder(target, quietLog());
    },
  },
  {
    name: "payload columns not recorded: a configuration it could not read",
    says: "caused by: config file PATH could not be read (permission denied, EACCES)",
    drive: (target) => {
      failNext("readFileSync", "EACCES", "open");
      persistFilledPayloadReceive(target, ["program"]);
    },
  },
  {
    name: "payload columns not recorded: a configuration that no longer parses",
    says: "caused by: config file PATH",
    drive: (target) =>
      persistFilledPayloadReceive(configHolding(target, "a: ["), ["program"]),
  },
  {
    name: "payload columns not recorded: a configuration with no linkage terms",
    says: "caused by: config file PATH holds no linkage_terms mapping.",
    drive: (target) =>
      persistFilledPayloadReceive(configHolding(target, "a: 1\n"), ["program"]),
  },
  {
    name: "payload columns not recorded: a configuration it could not write",
    says: "caused by: config file PATH could not be written (read-only file system, EROFS)",
    drive: (target) => {
      configHolding(target, FILLABLE_CONFIG);
      failNext("openSync", "EROFS", "open");
      persistFilledPayloadReceive(target, ["program"]);
    },
  },
  {
    name: "payload columns not recorded: a payload that is no mapping",
    says: "caused by: config file PATH was left unchanged: linkage_terms.payload is not a block of settings. Remove it, or write its settings on indented lines below it, then run again.",
    drive: (target) =>
      persistFilledPayloadReceive(
        configHolding(target, `${FILLABLE_CONFIG}  payload: yes\n`),
        ["program"],
      ),
  },
  {
    name: "payload columns not recorded: a write that failed without a code",
    says: `caused by: config file PATH could not be written: ${NO_CODE}`,
    drive: (target) => {
      configHolding(target, FILLABLE_CONFIG);
      failWriteWithoutCode();
      persistFilledPayloadReceive(target, ["program"]);
    },
  },
  {
    name: "partner fingerprint not recorded: a write that failed without a code",
    says: `the fingerprint could not be recorded: config file PATH could not be written: ${NO_CODE}, so the run stops here.`,
    drive: (target) => {
      configHolding(target, PINNABLE_CONFIG);
      failWriteWithoutCode();
      persistPartnerFingerprint(target, PIN);
    },
  },
  {
    name: "partner fingerprint not recorded: a configuration it could not write",
    says: "the fingerprint could not be recorded in PATH (read-only file system, EROFS), so the run stops here.",
    drive: (target) => {
      configHolding(target, PINNABLE_CONFIG);
      failNext("openSync", "EROFS", "open");
      persistPartnerFingerprint(target, PIN);
    },
  },
  {
    name: "record verify: a file it could not read",
    says: "record file PATH could not be read (permission denied, EACCES)",
    drive: (target) => {
      failNext("readFileSync", "EACCES", "open");
      readExchangeRecordFile(target);
    },
  },
  {
    name: "terms update: a configuration it could not read",
    says: "config file PATH could not be read (permission denied, EACCES)",
    drive: (target) => {
      configHolding(target, FILLABLE_CONFIG);
      failNext("readFileSync", "EACCES", "open");
      readPartnershipConfig(target, { warn: () => {} });
    },
  },
  {
    name: "key file preflight: a path it could not check",
    says: "key file path PATH cannot be checked (i/o error, EIO). Make the path reachable",
    drive: (target) => {
      failNext("lstatSync", "EIO", "lstat");
      preflightKeyFilePath(target, quietLog());
    },
  },
  {
    name: "key file preflight: a folder it could not check",
    says: "key file parent directory PATH is not accessible (permission denied, EACCES). Make the directory reachable",
    drive: (target) => {
      failNext("statSync", "EACCES", "stat");
      preflightKeyFilePath(path.join(target, "k"), quietLog());
    },
  },
  {
    name: "key file preflight: a folder it could not create",
    says: "key file parent directory PATH cannot be created (read-only file system, EROFS). Create the directory",
    drive: (target) => {
      failNext("mkdirSync", "EROFS", "mkdir");
      preflightKeyFilePath(path.join(target, "k"), quietLog());
    },
  },
  {
    name: "key file preflight: a folder it could not write in",
    says: "key file parent directory PATH is not writable (no space left on device, ENOSPC). Restore write access",
    drive: (target) => {
      fs.mkdirSync(target);
      failNext("openSync", "ENOSPC", "open");
      preflightKeyFilePath(path.join(target, "k"), quietLog());
    },
  },
  {
    name: "log file: a file it could not open",
    says: "could not open log file PATH (permission denied, EACCES)",
    drive: (target) => {
      failNext("openSync", "EACCES", "open");
      configureLogFile(target);
    },
  },
];

const TYPED_NAMES: ReadonlyArray<[string, string]> = [
  ["a backslash", `${FAILED_ON}\\b`],
  ["an accented letter", `${FAILED_ON}-\u00e9`],
];

/** An access-list refusal of an owner-only write, in the writer's words. */
function accessListRefusal(target: string): Error {
  const message = messageWithOperatorText`Could not clear extended ACLs on ${operatorSuppliedText(target)}; inspect them`;
  return keepOperatorSuppliedText(new Error(message.text), message);
}

/** Assert that `rendered` holds `says` with `target` in it, and names the
 * target nowhere else, in any spelling. */
function expectNamedOnce(rendered: string, says: string, target: string): void {
  expect(rendered).toContain(says.replace("PATH", () => target));
  expect(rendered.split(FAILED_ON)).toHaveLength(2);
  expect(rendered).not.toContain("the code in words");
}

describe.each(TYPED_NAMES)("on a path with %s", (_label, name) => {
  test.each(PATH_ONCE)(
    "$name names the path once, as typed",
    async ({ says, drive }) => {
      const target = path.join(dir, name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const thrown = await raised(() => drive(target));
      vi.restoreAllMocks();
      expectNamedOnce(sanitizeErrorForDisplay(thrown), says, target);
    },
  );

  test.each([
    {
      failure: "a system error",
      says: "could not write PATH (read-only file system, EROFS)",
      raise: (target: string) =>
        systemError("EROFS", "open", `${target}.tmp.1`),
    },
    {
      failure: "an access list that could not be cleared",
      says: "Could not clear extended ACLs on PATH; inspect them",
      raise: accessListRefusal,
    },
    {
      failure: "a program that did not start",
      says: "could not write PATH: spawnSync whoami ENOENT",
      raise: () =>
        Object.assign(new Error("spawnSync whoami ENOENT"), {
          code: "ENOENT",
          syscall: "spawnSync whoami",
        }),
    },
  ])(
    "init: a template stopped by $failure names the path once, as typed",
    async ({ says, raise }) => {
      const target = path.join(dir, name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      vi.spyOn(fileUtils, "writeFileOwnerOnly").mockImplementationOnce(() => {
        throw raise(target);
      });
      const lines = await stderrLinesOf(() =>
        initHandler(argvOf({ "config-file": target })),
      );
      expectNamedOnce(lines.join("\n"), says, target);
    },
  );
});

test("init: a one-letter path that occurs in an unrelated message is still named", async () => {
  vi.spyOn(fileUtils, "writeFileOwnerOnly").mockImplementationOnce(() => {
    throw new Error(NO_CODE);
  });
  const lines = await stderrLinesOf(() =>
    initHandler(argvOf({ "config-file": "a" })),
  );
  expect(lines.join("\n")).toContain(`could not write a: ${NO_CODE}`);
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "key file preflight: a folder it could not list names the path once, as typed (skipped as root)",
  async () => {
    const target = path.join(dir, `${FAILED_ON}\\b`);
    fs.mkdirSync(target);
    fs.chmodSync(target, 0o300);
    const thrown = await raised(() =>
      preflightKeyFilePath(path.join(target, "k"), quietLog()),
    );
    fs.chmodSync(target, 0o700);
    expectNamedOnce(
      sanitizeErrorForDisplay(thrown),
      "key file parent directory PATH is not readable (permission denied, EACCES). Restore read permission",
      target,
    );
  },
);

test.skipIf(process.platform === "win32")(
  "payload columns not recorded: a linked configuration it could not write names the link and its file once each",
  async () => {
    const link = path.join(dir, `${FAILED_ON}\\link`);
    const target = path.join(fs.realpathSync(dir), "real\\alcove.yaml");
    fs.writeFileSync(target, FILLABLE_CONFIG);
    fs.symlinkSync(target, link);
    vi.spyOn(fileUtils, "writeFileInPlace").mockImplementationOnce(() => {
      throw systemError("EROFS", "open", `${target}.tmp.1`);
    });
    const rendered = sanitizeErrorForDisplay(
      await raised(() => persistFilledPayloadReceive(link, ["program"])),
    );
    expect(rendered).toContain(
      `caused by: config file ${link}, a link to ${target}, could not be written (read-only file system, EROFS)`,
    );
    expect(rendered.split(FAILED_ON)).toHaveLength(2);
    expect(rendered.split("real")).toHaveLength(2);
  },
);
