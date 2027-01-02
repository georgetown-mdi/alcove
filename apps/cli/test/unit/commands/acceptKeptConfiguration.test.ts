import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";
import YAML from "yaml";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { KeyFileSchema, serializeKeyFile } from "@alcove/session/keyFile";
import {
  DEDUPLICATE_ACCEPTOR_SETTABLE_SIDE_NOTE,
  DEDUPLICATE_ACCEPTOR_SIDE_NOTE,
} from "@alcove/consent/consentFacts";
import { UsageError } from "@alcove/errors/errors";
import { generateSigningIdentity } from "@alcove/signing/signingIdentity";
import { deriveHistoryVerifier } from "@alcove/session/rotationHistory";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type {
  ConnectionEndpoint,
  InvitationToken,
} from "@alcove/exchange-file/invitation";
import type { KeyFile } from "@alcove/session/keyFile";
import type {
  ServerProvision,
  SFTPConnectionConfig,
} from "@alcove/connection-settings/connection";
import {
  inferMetadata,
  termsStatingDeclaredPayloadSend,
} from "@alcove/linkage-terms/metadata";
import type {
  LinkageTerms,
  Payload,
} from "@alcove/linkage-terms/linkageTermsSchema";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { termsResolvingPayloadReceive } from "@alcove/linkage-terms/recurringTerms";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import { shellWord } from "@alcove/party-files/commandLine";
import { saveSigningIdentity } from "@alcove/party-files/signingIdentityFile";
import { localTimeText } from "@alcove/failure-causes/localTime";

vi.mock("../../../src/util/prompt", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/util/prompt")
  >("../../../src/util/prompt");
  return {
    ...actual,
    promptConfirm: vi.fn(),
    promptConfirmOrClosed: vi.fn(),
    promptFreeText: vi.fn(),
  };
});

// The key file writer, spied on and left writing, so a case can make the
// key write fail after the configuration's records are written.
vi.mock("../../../src/keyFile", async () => {
  const actual = await vi.importActual<typeof import("../../../src/keyFile")>(
    "../../../src/keyFile",
  );
  return { ...actual, saveKeyFile: vi.fn(actual.saveKeyFile) };
});

vi.mock("../../../src/onlineBootstrap", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/onlineBootstrap")
  >("../../../src/onlineBootstrap");
  return { ...actual, runOnlineBootstrap: vi.fn() };
});
vi.mock("../../../src/dataSpec", async () => {
  const actual = await vi.importActual<typeof import("../../../src/dataSpec")>(
    "../../../src/dataSpec",
  );
  return {
    ...actual,
    prepareForOnlineExchange: vi.fn(actual.prepareForOnlineExchange),
  };
});

vi.mock("../../../src/commands/exchange", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/commands/exchange")
  >("../../../src/commands/exchange");
  return { ...actual, runExchangeFromConfiguration: vi.fn() };
});

// The wake call a run sends before its first connection, spied on so a case
// can read the block it is sent from and stop the run there.
vi.mock("../../../src/serverProvision", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/serverProvision")
  >("../../../src/serverProvision");
  return {
    ...actual,
    wakeProvisionedServer: vi.fn(actual.wakeProvisionedServer),
  };
});

import { handler as acceptHandler } from "../../../src/commands/accept";
import { handler as configSetHandler } from "../../../src/commands/configSet";
import { handler as fingerprintHandler } from "../../../src/commands/fingerprint";
import { proposedColumnsPath } from "../../../src/unsentColumns";
import { runExchangeFromConfiguration } from "../../../src/commands/exchange";
import { diffLinkageTerms, saveConfig } from "../../../src/config";
import { unusedAuthentication } from "../../../src/config/unusedSettings";
import { loadKeyFile, saveKeyFile } from "../../../src/keyFile";
import { promptConfirm, promptConfirmOrClosed } from "../../../src/util/prompt";
import { captureProcessExit, runToExit } from "../../exitCapture";
import { fakeVault } from "../../fakeVault";
import {
  FUTURE,
  fillerValue,
  LINKAGE_COLUMNS,
  REPEAT_HEADING,
  sampleTerms,
  sampleToken,
} from "../../invitationDisplayTestSupport";
import { captureStdio } from "../../loggingTestSupport";
import {
  configHomeVariables,
  expectNoSigningFolder,
} from "../../signingEnvironment";
import {
  pathAsDisplayed,
  pathAsShellWord,
  platformAbsolutePath,
} from "../../platformPaths";
import { prepareForOnlineExchange } from "../../../src/dataSpec";
import { runOnlineBootstrap } from "../../../src/onlineBootstrap";
import { WRITE_WITHOUT_RENAMING_NOTICE } from "../../../src/run/notices";
import { wakeProvisionedServer } from "../../../src/serverProvision";
import { startInProcessSftpServer } from "../../sftpServer/inProcessServer";
import type { InProcessSftpServer } from "../../sftpServer/types";

const hostKeyConfirmMock = vi.mocked(promptConfirm);
const promptConfirmMock = vi.mocked(promptConfirmOrClosed);
const runOnlineBootstrapMock = vi.mocked(runOnlineBootstrap);
const saveKeyFileMock = vi.mocked(saveKeyFile);
const runExchangeMock = vi.mocked(runExchangeFromConfiguration);
const prepareMock = vi.mocked(prepareForOnlineExchange);
const wakeMock = vi.mocked(wakeProvisionedServer);

/** The run `alcove exchange` makes, in place of the spy, for a case that
 * follows the kept run past the acceptance. */
async function runTheExchange(): Promise<void> {
  const actual = await vi.importActual<
    typeof import("../../../src/commands/exchange")
  >("../../../src/commands/exchange");
  runExchangeMock.mockImplementation(actual.runExchangeFromConfiguration);
}

/** Stop the run at its wake call, recording the connection it was sent from. */
function stopAtWakeCall(): { connection?: unknown } {
  const seen: { connection?: unknown } = {};
  wakeMock.mockImplementationOnce((connection) => {
    seen.connection = connection;
    return Promise.reject(new Error("stopped at the wake call"));
  });
  return seen;
}

const KEPT_SERVER = { host: "sftp.example.org", path: "/drop" };
const KEPT_SFTP_SERVER = { ...KEPT_SERVER, username: "agency-a" };
const SFTP_ENDPOINT: ConnectionEndpoint = { channel: "sftp", ...KEPT_SERVER };
const PINNED = "A".repeat(43);
const INVITER_FINGERPRINT = "abcdefghijklmnopqrstuvwxyz0123456789-_ABCDE";
const OWN_GROUPING_LINE =
  "several of your records may match a single one of your partner's";
const OFFER_QUESTION =
  "Turn on signed receipts, making your signing key when you accept?";
const TAKE_QUESTION =
  "Accept this invitation and replace your stored shared secret?";

let dir: string;
let isTTY: PropertyDescriptor | undefined;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-accept-kept-take-"));
  isTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", {
    value: true,
    configurable: true,
  });
});

afterEach(() => {
  hostKeyConfirmMock.mockReset();
  promptConfirmMock.mockReset();
  runOnlineBootstrapMock.mockReset();
  saveKeyFileMock.mockClear();
  runExchangeMock.mockReset();
  // Back to the module's own function, dropping a queued refusal.
  prepareMock.mockReset();
  wakeMock.mockReset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  if (isTTY !== undefined) Object.defineProperty(process.stdin, "isTTY", isTTY);
  else delete (process.stdin as { isTTY?: boolean }).isTTY;
  fs.rmSync(dir, { recursive: true, force: true });
});

interface KeptFiles {
  configFile: string;
  keyFile: string;
  config: string;
  key: string | undefined;
  current: KeyFile;
}

/**
 * A kept SFTP configuration, or a webrtc one where `webrtc` is set, whose
 * terms match {@link sampleToken}'s, with `extra` merged into it, and its key
 * file holding `current`; `keyFile: false` writes no key file.
 */
function keptFiles(
  params: {
    extra?: Partial<ExchangeSpec>;
    current?: KeyFile;
    keyFile?: boolean;
    webrtc?: boolean;
  } = {},
): KeptFiles {
  const configFile = path.join(dir, "alcove.yaml");
  const keyFile = path.join(dir, ".alcove.key");
  saveConfig(configFile, {
    connection:
      params.webrtc === true
        ? {
            channel: "webrtc",
            role: "acceptor",
            server: { ...KEPT_SERVER },
          }
        : { channel: "sftp", server: { ...KEPT_SFTP_SERVER } },
    linkageTerms: sampleTerms("Agency B"),
    ...params.extra,
  });
  const current = params.current ?? { sharedSecret: generateSharedSecret() };
  if (params.keyFile !== false)
    fs.writeFileSync(keyFile, serializeKeyFile(current), { mode: 0o600 });
  return {
    configFile,
    keyFile,
    config: fs.readFileSync(configFile, "utf8"),
    key:
      params.keyFile === false ? undefined : fs.readFileSync(keyFile, "utf8"),
    current,
  };
}

/** Make a signing key for `name` in the test folder, and return its path. */
async function signingKeyFor(name: string): Promise<string> {
  const identityFile = path.join(dir, "identity.json");
  saveSigningIdentity(identityFile, await generateSigningIdentity(name));
  return identityFile;
}

function takeToken(overrides: Partial<InvitationToken> = {}): InvitationToken {
  return { ...sampleToken(FUTURE(), SFTP_ENDPOINT), ...overrides };
}

/**
 * Run the handler over `files`, answering the question `answer`, and the
 * offer of a signing key `offerAnswer`: offline, given the input file `run`
 * names, or online where it also names the URL.
 */
async function accept(
  files: KeptFiles,
  token: InvitationToken,
  answer: "yes" | "no" = "yes",
  run?: { url?: string; input: string; output?: string },
  flags: Record<string, unknown> = {},
  offerAnswer: "yes" | "no" = "no",
): Promise<{ exitCalls: unknown[][]; stderr: string }> {
  promptConfirmMock.mockImplementation(async (question) =>
    question === OFFER_QUESTION ? offerAnswer : answer,
  );
  const encoded = await encodeInvitation(token);
  const results = run?.output === undefined ? [] : [run.output];
  const argv = {
    _: [],
    $0: "alcove",
    args:
      run === undefined
        ? [encoded]
        : run.url === undefined
          ? [encoded, run.input, ...results]
          : [run.url, encoded, run.input, ...results],
    "config-file": files.configFile,
    "key-file": files.keyFile,
    "log-level": "info",
    record: false,
    ...flags,
  } as unknown as Arguments;
  const exit = captureProcessExit();
  const stdio = captureStdio();
  let exitCalls: unknown[][];
  try {
    await runToExit(() => acceptHandler(argv));
  } finally {
    exitCalls = [...exit.mock.calls];
    stdio.restore();
    exit.mockRestore();
  }
  return { exitCalls, stderr: stdio.stderrWrites.join("") };
}

function keptConfig(files: KeptFiles): Record<string, unknown> {
  return YAML.parse(fs.readFileSync(files.configFile, "utf8")) as Record<
    string,
    unknown
  >;
}

function storedKey(files: KeptFiles): KeyFile {
  const parsed = loadKeyFile(files.keyFile, { warnOnPermissive: false });
  if (parsed === undefined) throw new Error("expected a key file");
  return parsed;
}

/** Assert neither of `files` changed. */
function expectUnchanged(files: KeptFiles): void {
  expect(fs.readFileSync(files.configFile, "utf8")).toBe(files.config);
  expect(fs.readFileSync(files.keyFile, "utf8")).toBe(files.key);
}

describe("alcove accept over a kept configuration and its key file", () => {
  test("a matching invitation replaces the secret and writes only the records the confirmation names", async () => {
    const files = keptFiles();
    const token = takeToken();
    const { exitCalls, stderr } = await accept(files, token);
    expect(exitCalls).toEqual([]);
    expect(promptConfirmMock).toHaveBeenCalledWith(TAKE_QUESTION);
    const surface = stderr.slice(0, stderr.indexOf("took this invitation"));
    expect(surface).toContain(
      `takes this invitation into the configuration at ${files.configFile}:`,
    );
    expect(surface).toContain(
      `shared secret: the one stored in ${files.keyFile} is replaced`,
    );
    expect(surface).toContain(
      `the new secret expires: ${localTimeText(token.expires!)}`,
    );
    expect(surface).toContain("expected_partner_deduplicate: set to false");

    const key = storedKey(files);
    expect(key.sharedSecret).toBe(token.sharedSecret);
    expect(key.expires).toBe(token.expires);
    expect(key.rotationHistory).toEqual([
      { verifier: await deriveHistoryVerifier(files.current.sharedSecret) },
    ]);
    // The one record the confirmation named, and nothing else.
    expect(keptConfig(files)).toEqual({
      ...(YAML.parse(files.config) as Record<string, unknown>),
      expected_partner_deduplicate: false,
    });
    expect(stderr).toContain(
      `took this invitation into the configuration at ${files.configFile}: ` +
        `replaced the shared secret in ${files.keyFile} with the ` +
        `invitation's, which expires ${localTimeText(token.expires!)}`,
    );
    expect(stderr).toContain(
      "Run 'alcove exchange' before the new secret expires.",
    );
    expect(stderr).not.toContain("the configuration keeps its own");
  });

  test("a taken invitation with no expiry is reported as not expiring", async () => {
    const files = keptFiles();
    const { exitCalls, stderr } = await accept(
      files,
      takeToken({ expires: undefined }),
    );
    expect(exitCalls).toEqual([]);
    expect(storedKey(files).expires).toBeUndefined();
    expect(stderr).toContain("invitation's, which does not expire;");
    expect(stderr).toContain("Run 'alcove exchange' to use the new secret.");
    expect(stderr).not.toContain("before the new secret expires");
  });

  test.each([
    ["taken alone", false],
    ["taken and run", true],
  ])(
    "a malformed shared secret and expiry the file states are warned of once and kept, the invitation %s",
    async (_what, runs) => {
      const files = keptFiles();
      const lines =
        "authentication:\n" +
        "  shared_secret: hunter2-not-a-secret # kept by hand\n" +
        "  expires: hunter2-not-a-date\n";
      fs.appendFileSync(files.configFile, lines);
      const token = takeToken();
      if (runs) {
        await runTheExchange();
        stopAtWakeCall();
      }
      const { exitCalls, stderr } = await accept(
        files,
        token,
        "yes",
        runs
          ? { url: "sftp://sftp.example.org/drop", input: inputFile() }
          : undefined,
      );
      if (runs) expect(stderr).toContain("stopped at the wake call");
      else expect(exitCalls).toEqual([]);
      const warnings = unusedAuthentication(
        [
          { key: "shared_secret", written: "shared_secret" },
          { key: "expires", written: "expires" },
        ],
        "file",
      );
      for (const { message } of warnings)
        expect(stderr.split(message)).toHaveLength(2);
      expect(stderr).not.toContain("hunter2");
      expect(fs.readFileSync(files.configFile, "utf8")).toContain(lines);
      expect(storedKey(files).sharedSecret).toBe(token.sharedSecret);
    },
  );

  test("with no --key-file, the secret goes into the key file beside the configuration, not the working directory's", async () => {
    const files = keptFiles();
    const other = fs.realpathSync(
      fs.mkdtempSync(path.join(tmpdir(), "alcove-accept-kept-cwd-")),
    );
    const unrelatedKey = path.join(other, ".alcove.key");
    const unrelated = serializeKeyFile({
      sharedSecret: generateSharedSecret(),
    });
    fs.writeFileSync(unrelatedKey, unrelated, { mode: 0o600 });
    const token = takeToken();
    const previous = process.cwd();
    process.chdir(other);
    let result: Awaited<ReturnType<typeof accept>>;
    try {
      result = await accept(files, token, "yes", undefined, {
        "key-file": undefined,
      });
    } finally {
      process.chdir(previous);
    }
    try {
      expect(result.exitCalls).toEqual([]);
      expect(result.stderr).toContain(
        `shared secret: the one stored in ${files.keyFile} is replaced`,
      );
      expect(result.stderr).toContain(
        `this run uses the key file ${files.keyFile}, beside the ` +
          `configuration file ${files.configFile}. Earlier releases used ` +
          `${unrelatedKey}, a different key file in the working directory.`,
      );
      expect(storedKey(files).sharedSecret).toBe(token.sharedSecret);
      expect(fs.readFileSync(unrelatedKey, "utf8")).toBe(unrelated);
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  test("--retain-files is reported as governed by a reused configuration, which stays as it is", async () => {
    const files = keptFiles({ keyFile: false });
    const { exitCalls, stderr } = await accept(
      files,
      takeToken({ inviterRetainsFiles: true }),
      "yes",
      undefined,
      { "retain-files": true },
    );
    expect(exitCalls).toEqual([]);
    expect(stderr).toContain(
      "--retain-files has no effect on this acceptance: it keeps your " +
        "existing configuration, so that file's connection.options.retain_files " +
        "governs. To change it, run 'alcove config set " +
        "connection.options.retain_files=true' or edit the file.",
    );
    expect(stderr).not.toContain("Set it under connection.options");
    expect(keptConfig(files)["connection"]).toEqual(
      (YAML.parse(files.config) as Record<string, unknown>)["connection"],
    );
  });

  test("--retain-files over a kept webrtc configuration is reported as having no files to keep, not sent to config set", async () => {
    const files = keptFiles({ keyFile: false, webrtc: true });
    const { exitCalls, stderr } = await accept(
      files,
      takeToken({
        connectionEndpoint: { channel: "webrtc", ...KEPT_SERVER },
      }),
      "yes",
      undefined,
      { "retain-files": true },
    );
    expect(exitCalls).toEqual([]);
    expect(stderr).toContain(
      "--retain-files has no effect on this acceptance: a webrtc exchange " +
        "has no exchange files to keep.",
    );
    expect(stderr).not.toContain("alcove config set");
  });

  test("a secret bound by token_max_age_days earlier than the invitation's expiry takes that bound", async () => {
    const files = keptFiles({
      extra: { authentication: { tokenMaxAgeDays: 1 } },
    });
    const far = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const before = Date.now();
    await accept(files, takeToken({ expires: far }));
    const expires = Date.parse(storedKey(files).expires ?? "");
    expect(expires).toBeGreaterThanOrEqual(before + 86_400_000);
    expect(expires).toBeLessThan(Date.parse(far));
  });

  test("a first key keeps the invitation's expiry as it is, whatever token_max_age_days is set", async () => {
    const files = keptFiles({
      keyFile: false,
      extra: { authentication: { tokenMaxAgeDays: 1 } },
    });
    const token = takeToken({
      expires: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    });
    const { exitCalls } = await accept(files, token);
    expect(exitCalls).toEqual([]);
    expect(storedKey(files)).toMatchObject({
      sharedSecret: token.sharedSecret,
      expires: token.expires,
    });
  });

  test("an invitation whose terms differ is refused, naming the difference, and writes nothing", async () => {
    const terms = sampleTerms("Agency B");
    terms.algorithm = "psi-c";
    const files = keptFiles({ extra: { linkageTerms: terms } });
    const { exitCalls, stderr } = await accept(files, takeToken());
    expect(exitCalls).toEqual([[64]]);
    expect(stderr).toContain("algorithm");
    expect(stderr).toContain(
      "This invitation is not taken into it or its key. Check with your " +
        "partner that they sent it.",
    );
    expect(promptConfirmMock).not.toHaveBeenCalled();
    expectUnchanged(files);
  });

  /** {@link sampleTerms} with `names`, settings Alcove ignores, on each
   * transform step of the linkage keys `onKey` picks by position. */
  function termsWithIgnoredSetting(
    names: string[] = ["fillChar"],
    onKey: (index: number) => boolean = (index) => index === 1,
  ): LinkageTerms {
    const terms = sampleTerms("Agency B");
    const ignored = Object.fromEntries(names.map((name) => [name, "x"]));
    const linkageKeys = terms.linkageKeys.map((key, index) =>
      !onKey(index)
        ? key
        : {
            ...key,
            elements: key.elements.map((element) =>
              element.transform === undefined
                ? element
                : {
                    ...element,
                    transform: element.transform.map((step) => ({
                      ...step,
                      params: { ...step.params, ...ignored },
                    })),
                  },
            ),
          },
    );
    return { ...terms, linkageKeys };
  }

  const DELETE_STEP =
    "Delete every setting Alcove does not have, and any params line left " +
    "empty, from linkage_terms in this file, then retry with the same " +
    "invitation.";
  const DELETE_IGNORED =
    `${DELETE_STEP} The file holds a setting Alcove does not have ` +
    "(fill_char) in a transform step of linkage key 2.";

  test("a step shared by many linkage keys is listed in part, with the step to take and the differences whole", async () => {
    const terms = termsWithIgnoredSetting(["fillChar"], () => true);
    const keys = terms.linkageKeys.filter(({ elements }) =>
      elements.some((element) => element.transform !== undefined),
    ).length;
    expect(keys).toBeGreaterThan(10);
    const files = keptFiles({ extra: { linkageTerms: terms } });
    const { exitCalls, stderr } = await accept(files, takeToken());
    expect(exitCalls).toEqual([[64]]);
    expect(stderr).toContain(DELETE_STEP);
    expect(stderr).toContain(`; and ${keys - 3} more. The differences:`);
    expect(stderr).toContain("  - linkage_keys: existing");
  });

  test("three long setting names on a step leave the step to take whole", async () => {
    const names = ["a", "b", "c"].map((letter) => letter.repeat(255));
    const files = keptFiles({
      extra: { linkageTerms: termsWithIgnoredSetting(names) },
    });
    const { exitCalls, stderr } = await accept(files, takeToken());
    expect(exitCalls).toEqual([[64]]);
    expect(stderr).toContain(DELETE_STEP);
    expect(stderr).toContain(
      `(${"a".repeat(26)}...[truncated], ${"b".repeat(26)}...[truncated], `,
    );
    expect(stderr).toContain("  - linkage_keys: existing");
  });

  test.each([
    ["beside its key file", true],
    ["with no key file", false],
  ])(
    "a configuration %s that differs only in an ignored step setting is told to delete it",
    async (_label, keyFile) => {
      const files = keptFiles({
        extra: { linkageTerms: termsWithIgnoredSetting() },
        keyFile,
      });
      const { exitCalls, stderr } = await accept(files, takeToken());
      expect(exitCalls).toEqual([[64]]);
      expect(stderr).toContain(DELETE_IGNORED);
      expect(stderr).not.toContain("is not taken into it");
      expect(fs.readFileSync(files.configFile, "utf8")).toBe(files.config);
    },
  );

  test("an ignored step setting under terms of another date is told to delete it, the dates named once", async () => {
    const files = keptFiles({
      extra: {
        linkageTerms: { ...termsWithIgnoredSetting(), date: "2020-01-01" },
      },
    });
    const { exitCalls, stderr } = await accept(files, takeToken());
    expect(exitCalls).toEqual([[64]]);
    expect(stderr).toContain(DELETE_IGNORED);
    expect(stderr.split("linkage-terms date (2020-01-01)")).toHaveLength(2);
    expectUnchanged(files);
  });

  test("an ignored step setting beside another difference keeps the usual next step", async () => {
    const terms = termsWithIgnoredSetting();
    terms.algorithm = "psi-c";
    const files = keptFiles({ extra: { linkageTerms: terms } });
    const { exitCalls, stderr } = await accept(files, takeToken());
    expect(exitCalls).toEqual([[64]]);
    expect(stderr).not.toContain("Delete every setting");
    expect(stderr).toContain("This invitation is not taken into it");
    expectUnchanged(files);
  });

  test("an ignored step setting beside a difference only the run refuses keeps the usual next step", async () => {
    // The configuration records the partner's deduplicate as true; the
    // invitation declares false.
    const files = keptFiles({
      extra: {
        linkageTerms: termsWithIgnoredSetting(),
        expectedPartnerDeduplicate: true,
      },
    });
    const { exitCalls, stderr } = await accept(files, takeToken());
    expect(exitCalls).toEqual([[64]]);
    expect(stderr).toContain("expected_partner_deduplicate: existing true");
    expect(stderr).not.toContain("Delete every setting");
    expect(stderr).toContain("This invitation is not taken into it");
    expectUnchanged(files);
  });

  test.each([
    ["beside its key file", true],
    ["with no key file", false],
  ])(
    "an ignored step setting in a configuration %s, beside a URL naming another server, keeps the usual next step",
    async (_label, keyFile) => {
      const files = keptFiles({
        extra: { linkageTerms: termsWithIgnoredSetting() },
        keyFile,
      });
      const { exitCalls, stderr } = await accept(files, takeToken(), "yes", {
        url: "sftp://other.example.org/drop",
        input: inputFile(),
      });
      expect(exitCalls).toEqual([[64]]);
      expect(stderr).toContain("other.example.org");
      expect(stderr).toContain("linkage_keys: existing");
      expect(stderr).not.toContain("Delete every setting");
      expect(stderr).not.toContain("is not taken into it");
      expect(fs.readFileSync(files.configFile, "utf8")).toBe(files.config);
    },
  );

  test("an invitation the configuration's runs would meet as a terms change is refused and writes nothing", async () => {
    // The configuration records the partner's deduplicate as true; the
    // invitation declares false.
    const files = keptFiles({ extra: { expectedPartnerDeduplicate: true } });
    const { exitCalls, stderr } = await accept(files, takeToken());
    expect(exitCalls).toEqual([[64]]);
    expect(stderr).toContain(
      "this invitation's terms differ from the configuration",
    );
    expect(promptConfirmMock).not.toHaveBeenCalled();
    expectUnchanged(files);
  });

  test("a different server, folder and relay are reported, and the configuration keeps its own", async () => {
    const files = keptFiles();
    const { exitCalls, stderr } = await accept(
      files,
      takeToken({
        connectionEndpoint: {
          channel: "sftp",
          host: "other.example.org",
          path: "/elsewhere",
          relayUrl: "wss://relay.example.org/sftp",
        },
      }),
    );
    expect(exitCalls).toEqual([]);
    const surface = stderr.slice(0, stderr.indexOf("took this invitation"));
    expect(surface).toContain(
      "the invitation names a different SFTP server, other.example.org; " +
        "your configuration keeps sftp.example.org",
    );
    expect(surface).toContain(
      "the invitation names a different folder, /elsewhere; your " +
        "configuration keeps /drop",
    );
    expect(surface).toContain(
      "the invitation names a different SFTP relay, " +
        "wss://relay.example.org/sftp; your configuration keeps (none)",
    );
    expect(stderr).toContain(
      "the configuration keeps its own SFTP server, folder, and SFTP relay, " +
        "which this invitation names differently.",
    );
    const connection = keptConfig(files)["connection"];
    expect(connection).toEqual(
      (YAML.parse(files.config) as Record<string, unknown>)["connection"],
    );
  });

  test("a fingerprint differing from the pin is named before consent, and written with the secret", async () => {
    const files = keptFiles({
      extra: { signing: { mode: "none", partnerFingerprint: PINNED } },
    });
    const token = takeToken({ inviterSigningFingerprint: INVITER_FINGERPRINT });
    const { stderr } = await accept(files, token);
    const surface = stderr.slice(0, stderr.indexOf("took this invitation"));
    expect(surface).toContain(PINNED);
    expect(surface).toContain(INVITER_FINGERPRINT);
    expect(promptConfirmMock).toHaveBeenCalledWith(TAKE_QUESTION);
    expect(keptConfig(files)["signing"]).toEqual({
      mode: "none",
      partner_fingerprint: INVITER_FINGERPRINT,
    });
    expect(storedKey(files).sharedSecret).toBe(token.sharedSecret);
    expect(stderr).toContain("replacing the fingerprint pinned there");
  });

  test("a fingerprint where the configuration pins none is named before consent", async () => {
    const files = keptFiles();
    const { stderr } = await accept(
      files,
      takeToken({ inviterSigningFingerprint: INVITER_FINGERPRINT }),
    );
    const surface = stderr.slice(0, stderr.indexOf("took this invitation"));
    expect(surface).toContain(
      "signing.partner_fingerprint: set to the invitation's, " +
        INVITER_FINGERPRINT,
    );
    expect(keptConfig(files)["signing"]).toEqual({
      mode: "none",
      partner_fingerprint: INVITER_FINGERPRINT,
    });
  });

  test("declining writes nothing", async () => {
    const files = keptFiles({
      extra: { signing: { mode: "none", partnerFingerprint: PINNED } },
    });
    const { exitCalls, stderr } = await accept(
      files,
      takeToken({ inviterSigningFingerprint: INVITER_FINGERPRINT }),
      "no",
    );
    expect(exitCalls).toEqual([]);
    expect(stderr).toContain("invitation declined; no files were written");
    expectUnchanged(files);
  });

  test("an invitation holding the stored secret is refused as in use and writes nothing", async () => {
    const files = keptFiles();
    const { exitCalls, stderr } = await accept(
      files,
      takeToken({ sharedSecret: files.current.sharedSecret }),
    );
    expect(exitCalls).toEqual([[64]]);
    expect(stderr).toContain("already hold this invitation's secret");
    expect(promptConfirmMock).not.toHaveBeenCalled();
    expectUnchanged(files);
  });

  test("an invitation whose secret the history holds is refused as used before and writes nothing", async () => {
    const replayed = generateSharedSecret();
    const files = keptFiles({
      current: {
        sharedSecret: generateSharedSecret(),
        rotationHistory: [{ verifier: await deriveHistoryVerifier(replayed) }],
      },
    });
    const { exitCalls, stderr } = await accept(
      files,
      takeToken({ sharedSecret: replayed }),
    );
    expect(exitCalls).toEqual([[64]]);
    expect(stderr).toContain("this invitation was used with");
    expect(promptConfirmMock).not.toHaveBeenCalled();
    expectUnchanged(files);
  });

  test("a taken invitation, accepted again, is refused as in use", async () => {
    const files = keptFiles();
    const token = takeToken();
    await accept(files, token);
    const taken = {
      ...files,
      config: fs.readFileSync(files.configFile, "utf8"),
      key: fs.readFileSync(files.keyFile, "utf8"),
    };
    promptConfirmMock.mockReset();
    const { exitCalls } = await accept(taken, token);
    expect(exitCalls).toEqual([[64]]);
    expectUnchanged(taken);
  });

  test("an invitation whose inviter keeps the exchange files is taken, turning on the retain mode the confirmation names", async () => {
    const files = keptFiles();
    const token = takeToken({ inviterRetainsFiles: true });
    const { exitCalls, stderr } = await accept(files, token);
    expect(exitCalls).toEqual([]);
    expect(promptConfirmMock).toHaveBeenCalledWith(TAKE_QUESTION);
    const surface = stderr.slice(0, stderr.indexOf("took this invitation"));
    for (const setting of [
      "retain_files",
      "lockless_rendezvous",
      "timestamp_in_filename",
    ])
      expect(surface).toContain(
        `connection.options.${setting}: set to true, as this invitation ` +
          "requires\n",
      );
    const before = YAML.parse(files.config) as Record<string, unknown>;
    expect(keptConfig(files)).toEqual({
      ...before,
      connection: {
        ...(before["connection"] as Record<string, unknown>),
        options: {
          retain_files: true,
          lockless_rendezvous: true,
          timestamp_in_filename: true,
        },
      },
      expected_partner_deduplicate: false,
    });
    expect(storedKey(files).sharedSecret).toBe(token.sharedSecret);
    expect(stderr).toContain(
      "set connection.options.retain_files, " +
        "connection.options.lockless_rendezvous, and " +
        "connection.options.timestamp_in_filename to true, as this " +
        "invitation requires.",
    );
    expect(stderr).not.toContain("Check with your partner that they sent it");
  });

  test("a retain-files invitation lists only the retain settings the configuration does not already set", async () => {
    const files = keptFiles({
      extra: {
        connection: {
          channel: "sftp",
          server: { ...KEPT_SFTP_SERVER },
          options: { locklessRendezvous: true, timestampInFilename: true },
        },
      },
    });
    const { exitCalls, stderr } = await accept(
      files,
      takeToken({ inviterRetainsFiles: true }),
    );
    expect(exitCalls).toEqual([]);
    const surface = stderr.slice(0, stderr.indexOf("took this invitation"));
    expect(surface).toContain("connection.options.retain_files: set to true");
    expect(surface).not.toContain("connection.options.lockless_rendezvous");
    expect(surface).not.toContain("connection.options.timestamp_in_filename");
    expect(
      (keptConfig(files)["connection"] as Record<string, unknown>)["options"],
    ).toEqual({
      retain_files: true,
      lockless_rendezvous: true,
      timestamp_in_filename: true,
    });
  });

  test("declining a retain-files invitation leaves the retain mode as it was", async () => {
    const files = keptFiles();
    const { exitCalls } = await accept(
      files,
      takeToken({ inviterRetainsFiles: true }),
      "no",
    );
    expect(exitCalls).toEqual([]);
    expectUnchanged(files);
  });

  test("an invitation on another channel is refused and writes nothing", async () => {
    const files = keptFiles();
    const { exitCalls, stderr } = await accept(
      files,
      takeToken({
        connectionEndpoint: { channel: "filedrop", path: "exchange" },
      }),
    );
    expect(exitCalls).toEqual([[64]]);
    expect(stderr).toContain("names a filedrop connection");
    expectUnchanged(files);
  });

  test("a key write that fails writes the configuration back as it was", async () => {
    const files = keptFiles();
    saveKeyFileMock.mockImplementationOnce(() => {
      throw new Error("disk full");
    });
    const { exitCalls, stderr } = await accept(
      files,
      takeToken({ inviterSigningFingerprint: INVITER_FINGERPRINT }),
    );
    expect(exitCalls).toHaveLength(1);
    expect(exitCalls[0]).not.toEqual([0]);
    expect(stderr).toContain("disk full");
    expect(stderr).not.toContain("took this invitation");
    expectUnchanged(files);
  });

  test("a configuration that cannot be written back after a failed key write is named, with what to do", async () => {
    const files = keptFiles();
    saveKeyFileMock.mockImplementationOnce(() => {
      fs.rmSync(files.configFile);
      fs.mkdirSync(files.configFile);
      throw new Error("disk full");
    });
    const { exitCalls, stderr } = await accept(files, takeToken());
    expect(exitCalls).toHaveLength(1);
    expect(exitCalls[0]).not.toEqual([0]);
    expect(stderr).toContain("disk full");
    expect(stderr).toContain(
      `could not write the configuration at ${files.configFile} back as it was (`,
    );
    expect(stderr).toContain(
      "so it may hold records of this invitation while its key holds the " +
        "secret it replaced. Accept the invitation again to finish taking it " +
        "in, before running 'alcove exchange'.",
    );
    expect(fs.readFileSync(files.keyFile, "utf8")).toBe(files.key);
  });

  /** Move the kept configuration into a `managed` folder at `mode`, linked to
   * from where it was, returning the file the link names. */
  function linkKeptConfiguration(files: KeptFiles, mode: number): string {
    const managed = path.join(dir, "managed");
    fs.mkdirSync(managed);
    const target = path.join(managed, "alcove.yaml");
    fs.renameSync(files.configFile, target);
    fs.chmodSync(target, mode);
    fs.symlinkSync(target, files.configFile);
    return target;
  }

  test.skipIf(process.platform === "win32")(
    "a linked configuration takes the records through the link, which stays, at the linked file's mode",
    async () => {
      const files = keptFiles();
      const target = linkKeptConfiguration(files, 0o640);
      const { exitCalls } = await accept(
        files,
        takeToken({ inviterSigningFingerprint: INVITER_FINGERPRINT }),
      );
      expect(exitCalls).toEqual([]);
      expect(fs.lstatSync(files.configFile).isSymbolicLink()).toBe(true);
      expect(fs.statSync(target).mode & 0o777).toBe(0o640);
      expect(keptConfig(files)).toMatchObject({
        expected_partner_deduplicate: false,
        signing: { partner_fingerprint: INVITER_FINGERPRINT },
      });
    },
  );

  test.skipIf(process.platform === "win32")(
    "a key write that fails writes a linked configuration back through the link",
    async () => {
      const files = keptFiles();
      const target = linkKeptConfiguration(files, 0o640);
      saveKeyFileMock.mockImplementationOnce(() => {
        throw new Error("disk full");
      });
      const { exitCalls } = await accept(
        files,
        takeToken({ inviterSigningFingerprint: INVITER_FINGERPRINT }),
      );
      expect(exitCalls).toHaveLength(1);
      expect(exitCalls[0]).not.toEqual([0]);
      expect(fs.lstatSync(files.configFile).isSymbolicLink()).toBe(true);
      expect(fs.statSync(target).mode & 0o777).toBe(0o640);
      expectUnchanged(files);
    },
  );

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a configuration it may not write is declined, naming it, and nothing changes (skipped as root)",
    async () => {
      const files = keptFiles();
      fs.chmodSync(files.configFile, 0o444);
      const { exitCalls, stderr } = await accept(files, takeToken());
      expect(exitCalls).toEqual([[64]]);
      expect(stderr).toContain(
        `config file ${files.configFile} could not be written (permission denied, EACCES)`,
      );
      expectUnchanged(files);
    },
  );

  test("the invitation's own server and folder text is escaped on the confirmation", async () => {
    const files = keptFiles();
    const { stderr } = await accept(
      files,
      takeToken({
        connectionEndpoint: {
          channel: "sftp",
          ...KEPT_SERVER,
          path: "/dr\u0430op\u200f",
        },
      }),
    );
    expect(stderr).toContain("the invitation names a different folder");
    expect(stderr).not.toContain("\u0430");
    expect(stderr).not.toContain("\u200f");
  });

  function inputFile(): string {
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,223456789\n",
    );
    return input;
  }

  test("an online acceptance over a kept key file takes the invitation, then runs the exchange from what it wrote", async () => {
    const files = keptFiles();
    const input = inputFile();
    const token = takeToken();
    let keyAtRun: string | undefined;
    runExchangeMock.mockImplementation(() => {
      keyAtRun = storedKey(files).sharedSecret;
      return Promise.resolve();
    });
    const { exitCalls, stderr } = await accept(files, token, "yes", {
      url: "sftp://sftp.example.org/drop",
      input,
    });
    expect(exitCalls).toEqual([]);
    expect(promptConfirmMock).toHaveBeenCalledWith(
      "Accept this invitation, replace your stored shared secret, and run " +
        "the exchange now?",
    );
    const surface = stderr.slice(0, stderr.indexOf("took this invitation"));
    expect(surface).toContain(
      `takes this invitation into the configuration at ${files.configFile}, ` +
        "then runs the exchange from it at once:",
    );
    expect(surface).toContain(
      "Decline to leave the configuration and its key as they are and " +
        "connect to nothing.",
    );
    expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
    expect(runExchangeMock).toHaveBeenCalledTimes(1);
    const [args, context] = runExchangeMock.mock.calls[0] ?? [];
    expect(args).toMatchObject({
      configFile: files.configFile,
      keyFile: files.keyFile,
      input,
      sweepExchangeFiles: false,
    });
    expect(context).not.toHaveProperty("connection");
    expect(context?.inputRows?.columns).toEqual([
      "first_name",
      "last_name",
      "dob",
      "ssn",
    ]);
    expect(keyAtRun).toBe(token.sharedSecret);
    expect(stderr).not.toContain("Run 'alcove exchange'");
  });

  test("an exchange that fails after the take reports the files written and names alcove exchange", async () => {
    const files = keptFiles();
    const token = takeToken();
    runExchangeMock.mockRejectedValue(new Error("partner unreachable"));
    const { exitCalls, stderr } = await accept(files, token, "yes", {
      url: "sftp://sftp.example.org/drop",
      input: inputFile(),
    });
    expect(exitCalls).toEqual([[69]]);
    expect(stderr).toContain("partner unreachable");
    expect(stderr).toContain(
      `this acceptance wrote the invitation into the configuration at ` +
        `${files.configFile} and the key in ${files.keyFile} before the ` +
        "exchange began. To run the exchange again, use 'alcove exchange' " +
        "with your input file, not 'alcove accept'.",
    );
    expect(storedKey(files).sharedSecret).toBe(token.sharedSecret);
  });

  test("declining an online take writes nothing and runs nothing", async () => {
    const files = keptFiles();
    const { exitCalls } = await accept(files, takeToken(), "no", {
      url: "sftp://sftp.example.org/drop",
      input: inputFile(),
    });
    expect(exitCalls).toEqual([]);
    expect(runExchangeMock).not.toHaveBeenCalled();
    expectUnchanged(files);
  });

  test("an online kept run given --server-provision sends the wake call with the credential file's contents, not its reference", async () => {
    const files = keptFiles();
    const bearerFile = path.join(dir, "wake-bearer");
    fs.writeFileSync(bearerFile, "wake-bearer-value");
    await runTheExchange();
    const seen = stopAtWakeCall();
    const { exitCalls, stderr } = await accept(
      files,
      takeToken(),
      "yes",
      { url: "sftp://sftp.example.org/drop", input: inputFile() },
      {
        "server-provision": "https://wake.example.org/start",
        "server-provision-bearer": `@${bearerFile}`,
      },
    );
    expect(exitCalls).toHaveLength(1);
    expect(stderr).toContain("stopped at the wake call");
    expect(seen.connection).toMatchObject({
      channel: "sftp",
      server: {
        provision: {
          host: "wake.example.org",
          path: "/start",
          auth: { bearer: "wake-bearer-value" },
        },
      },
    });
  });

  test("a --csv-delimiter differing from the kept csv_delimiter is reported once on a kept run", async () => {
    const files = keptFiles({ extra: { csvDelimiter: ";" } });
    await runTheExchange();
    stopAtWakeCall();
    const { stderr } = await accept(
      files,
      takeToken(),
      "yes",
      { url: "sftp://sftp.example.org/drop", input: inputFile() },
      { "csv-delimiter": "," },
    );
    expect(stderr).toContain("stopped at the wake call");
    expect(
      stderr.split("applies to this run; every later exchange").length,
    ).toBe(2);
  });

  const KEPT_WAKE = {
    host: "wake.example.org",
    path: "/kept",
    auth: { bearer: "kept-bearer-value" },
  };

  test("an online kept run wakes the server through the configuration's own server.provision block", async () => {
    const files = keptFiles({
      extra: {
        connection: {
          channel: "sftp",
          server: { ...KEPT_SFTP_SERVER, provision: KEPT_WAKE },
        },
      },
    });
    await runTheExchange();
    const seen = stopAtWakeCall();
    const { stderr } = await accept(files, takeToken(), "yes", {
      url: "sftp://sftp.example.org/drop",
      input: inputFile(),
    });
    expect(stderr).toContain("stopped at the wake call");
    expect(seen.connection).toMatchObject({
      channel: "sftp",
      server: { provision: KEPT_WAKE },
    });
  });

  test("--server-provision replaces the configuration's own block on an online kept run, as on alcove exchange", async () => {
    const files = keptFiles({
      extra: {
        connection: {
          channel: "sftp",
          server: { ...KEPT_SFTP_SERVER, provision: KEPT_WAKE },
        },
      },
    });
    await runTheExchange();
    const seen = stopAtWakeCall();
    await accept(
      files,
      takeToken(),
      "yes",
      { url: "sftp://sftp.example.org/drop", input: inputFile() },
      {
        "server-provision": "https://wake.example.org/flag",
        "server-provision-bearer": "flag-bearer-value",
      },
    );
    expect(seen.connection).toMatchObject({
      server: {
        provision: {
          host: "wake.example.org",
          path: "/flag",
          auth: { bearer: "flag-bearer-value" },
        },
      },
    });
  });

  test("an online kept run uses the retain mode the take wrote, with the configuration's other connection options", async () => {
    const files = keptFiles({
      extra: {
        connection: {
          channel: "sftp",
          server: { ...KEPT_SFTP_SERVER },
          options: { pollIntervalMs: 4321 },
        },
      },
    });
    await runTheExchange();
    const seen = stopAtWakeCall();
    await accept(files, takeToken({ inviterRetainsFiles: true }), "yes", {
      url: "sftp://sftp.example.org/drop",
      input: inputFile(),
    });
    expect(seen.connection).toMatchObject({
      options: {
        pollIntervalMs: 4321,
        retainFiles: true,
        locklessRendezvous: true,
        timestampInFilename: true,
      },
    });
  });

  test.each([
    {
      differs: "channel",
      url: (): string => `file://${dir}`,
      line: "channel: specified filedrop, saved sftp",
    },
    {
      differs: "port",
      url: (): string => "sftp://sftp.example.org:2222/drop",
      line: "port: specified 2222, saved unset",
    },
  ])(
    "a URL naming another $differs than the kept connection is reported, and the run dials the kept connection",
    async ({ url, line }) => {
      const files = keptFiles();
      await runTheExchange();
      const seen = stopAtWakeCall();
      const { stderr } = await accept(files, takeToken(), "yes", {
        url: url(),
        input: inputFile(),
      });
      expect(stderr).toContain(
        "the exchange runs on the saved connection instead",
      );
      expect(stderr).toContain(`  - ${line}`);
      expect(seen.connection).toMatchObject({
        channel: "sftp",
        server: KEPT_SFTP_SERVER,
      });
      expect(
        (seen.connection as { server: { port?: number } }).server.port,
      ).toBeUndefined();
    },
  );

  test("an online kept run applies the sign-in and connection flags to the configuration's connection, sign-in read from their files", async () => {
    const files = keptFiles();
    const passwordFile = path.join(dir, "server-password");
    fs.writeFileSync(passwordFile, "flag-password-value");
    await runTheExchange();
    const seen = stopAtWakeCall();
    const { stderr } = await accept(
      files,
      takeToken(),
      "yes",
      { url: "sftp://sftp.example.org/drop", input: inputFile() },
      {
        "server-password": `@${passwordFile}`,
        "polling-frequency": "9s",
      },
    );
    expect(seen.connection).toMatchObject({
      server: { ...KEPT_SERVER, password: "flag-password-value" },
      options: { pollIntervalMs: 9000 },
    });
    expect(stderr).not.toContain("has no effect on this acceptance");
    const written = fs.readFileSync(files.configFile, "utf8");
    expect(written).not.toContain("flag-password-value");
    expect(written).not.toContain("9000");
  });

  describe("an online kept run against an SFTP server", () => {
    const NS = "kept-take";
    let srv: InProcessSftpServer;

    beforeEach(async () => {
      srv = await startInProcessSftpServer();
      fs.mkdirSync(path.join(srv.handle.backingDir, NS), { recursive: true });
    });

    afterEach(async () => {
      await srv.stop();
    });

    /**
     * A kept configuration for the server, pinning `pin` where given, with
     * `connection` and `server` merged into its connection block.
     */
    function keptForServer(
      pin: string | string[] | undefined,
      params: {
        keyFile?: boolean;
        connection?: Partial<SFTPConnectionConfig>;
        server?: Partial<SFTPConnectionConfig["server"]>;
      } = {},
    ): KeptFiles {
      const { host, port, usera, remoteRoot } = srv.handle;
      const passwordFile = path.join(dir, "sftp-password");
      fs.writeFileSync(passwordFile, usera.password ?? "");
      return keptFiles({
        ...(params.keyFile !== undefined && { keyFile: params.keyFile }),
        extra: {
          connection: {
            channel: "sftp",
            ...params.connection,
            server: {
              host,
              port,
              username: usera.username,
              password: `@${passwordFile}`,
              path: `${remoteRoot}/${NS}`,
              ...(pin !== undefined && { hostKeyFingerprint: pin }),
              ...params.server,
            },
          },
        },
      });
    }

    function serverToken(): InvitationToken {
      const { host, port, remoteRoot } = srv.handle;
      return takeToken({
        connectionEndpoint: {
          channel: "sftp",
          host,
          port,
          path: `${remoteRoot}/${NS}`,
        },
      });
    }

    function serverUrl(): string {
      const { host, port, usera, remoteRoot } = srv.handle;
      return `sftp://${usera.username}@${host}:${port}${remoteRoot}/${NS}`;
    }

    const OTHER_PIN = `SHA256:${"A".repeat(43)}`;

    test.each([
      { form: "at a terminal", unattended: false },
      { form: "under --consent-to-terms", unattended: true },
    ])(
      "$form, a server presenting the pinned key is connected to with no first-use prompt",
      async ({ unattended }) => {
        if (unattended)
          Object.defineProperty(process.stdin, "isTTY", {
            value: false,
            configurable: true,
          });
        const files = keptForServer(srv.handle.hostKeyFingerprint);
        await runTheExchange();
        const { stderr } = await accept(
          files,
          serverToken(),
          "yes",
          { url: serverUrl(), input: inputFile() },
          {
            "peer-timeout": "1s",
            // The sftp default of 5 s would outlast the wait for the partner.
            "polling-frequency": "250ms",
            ...(unattended ? { "consent-to-terms": true } : {}),
          },
        );
        await srv.acceptedConnectionsClosed();
        expect(hostKeyConfirmMock).not.toHaveBeenCalled();
        expect(stderr).not.toContain("no host_key_fingerprint is pinned");
        expect(stderr).not.toContain("which does not match");
        expect(srv.authenticationEvents()).toBeGreaterThan(0);
        // The take's one record, and no host-key write by the run.
        expect(keptConfig(files)).toEqual({
          ...(YAML.parse(files.config) as Record<string, unknown>),
          expected_partner_deduplicate: false,
        });
      },
      30_000,
    );

    test.each([
      { form: "at a terminal", unattended: false },
      { form: "under --consent-to-terms", unattended: true },
    ])(
      "$form, a server presenting another key is refused as a mismatch and the pin is unchanged",
      async ({ unattended }) => {
        if (unattended)
          Object.defineProperty(process.stdin, "isTTY", {
            value: false,
            configurable: true,
          });
        const files = keptForServer(OTHER_PIN);
        await runTheExchange();
        const { exitCalls, stderr } = await accept(
          files,
          serverToken(),
          "yes",
          { url: serverUrl(), input: inputFile() },
          unattended ? { "consent-to-terms": true } : {},
        );
        await srv.acceptedConnectionsClosed();
        expect(exitCalls).toEqual([[77]]);
        expect(stderr).toContain(
          `the server presented a host key with fingerprint ` +
            `${srv.handle.hostKeyFingerprint}, which does not match the ` +
            "pinned fingerprint.",
        );
        expect(hostKeyConfirmMock).not.toHaveBeenCalled();
        expect(srv.authenticationEvents()).toBe(0);
        expect(
          (keptConfig(files)["connection"] as { server: object }).server,
        ).toMatchObject({ host_key_fingerprint: OTHER_PIN });
      },
      30_000,
    );

    describe("a first acceptance, with no key stored yet", () => {
      const FORMS = [
        { form: "at a terminal", unattended: false },
        { form: "with no terminal", unattended: true },
      ];

      /** Accept `serverToken` over `files` with the run left to connect. */
      async function acceptFirst(
        files: KeptFiles,
        unattended: boolean,
        flags: Record<string, unknown> = {},
      ): ReturnType<typeof accept> {
        if (unattended)
          Object.defineProperty(process.stdin, "isTTY", {
            value: false,
            configurable: true,
          });
        const actual = await vi.importActual<
          typeof import("../../../src/onlineBootstrap")
        >("../../../src/onlineBootstrap");
        runOnlineBootstrapMock.mockImplementation(actual.runOnlineBootstrap);
        const result = await accept(
          files,
          serverToken(),
          "yes",
          { url: serverUrl(), input: inputFile() },
          {
            "server-password": `@${path.join(dir, "sftp-password")}`,
            "peer-timeout": "1s",
            "polling-frequency": "250ms",
            ...(unattended ? { "consent-to-terms": true } : {}),
            ...flags,
          },
        );
        await srv.acceptedConnectionsClosed();
        return result;
      }

      function expectNothingWritten(files: KeptFiles): void {
        expect(fs.readFileSync(files.configFile, "utf8")).toBe(files.config);
        expect(fs.existsSync(files.keyFile)).toBe(false);
      }

      test.each(FORMS)(
        "$form, a server presenting the pinned key is connected to with no question",
        async ({ unattended }) => {
          const files = keptForServer(srv.handle.hostKeyFingerprint, {
            keyFile: false,
          });
          const { stderr } = await acceptFirst(files, unattended);
          expect(hostKeyConfirmMock).not.toHaveBeenCalled();
          expect(stderr).not.toContain("No host key is pinned");
          expect(srv.authenticationEvents()).toBeGreaterThan(0);
          expectNothingWritten(files);
        },
        30_000,
      );

      test.each(FORMS)(
        "$form, a server presenting another key is refused as alcove exchange refuses it",
        async ({ unattended }) => {
          hostKeyConfirmMock.mockResolvedValue(true);
          const files = keptForServer(OTHER_PIN, { keyFile: false });
          const { exitCalls, stderr } = await acceptFirst(files, unattended);
          expect(exitCalls).toEqual([[77]]);
          expect(stderr).toContain(
            `the server presented a host key with fingerprint ` +
              `${srv.handle.hostKeyFingerprint}, which does not match the ` +
              "pinned fingerprint.",
          );
          expect(stderr).toContain(
            "add the new fingerprint to " +
              "connection.server.host_key_fingerprint",
          );
          expect(stderr).not.toContain("pass the new fingerprint as");
          expect(hostKeyConfirmMock).not.toHaveBeenCalled();
          expect(srv.authenticationEvents()).toBe(0);
          expectNothingWritten(files);
        },
        30_000,
      );

      test.each([
        { place: "port", kept: "sftp" },
        { place: "channel", kept: "filedrop" },
      ])(
        "a kept configuration on another $place has its pin left alone, and a confirmed key is trusted for the run",
        async ({ kept }) => {
          hostKeyConfirmMock.mockResolvedValue(true);
          const files =
            kept === "sftp"
              ? keptForServer(OTHER_PIN, {
                  keyFile: false,
                  server: { port: srv.handle.port === 2222 ? 2223 : 2222 },
                })
              : keptFiles({
                  keyFile: false,
                  extra: {
                    connection: {
                      channel: "filedrop",
                      path: platformAbsolutePath("/mnt/share"),
                    },
                  },
                });
          fs.writeFileSync(
            path.join(dir, "sftp-password"),
            srv.handle.usera.password ?? "",
          );
          const { stderr } = await acceptFirst(files, false);
          expect(hostKeyConfirmMock).toHaveBeenCalledTimes(1);
          expect(stderr).toContain(
            `the configuration at ${files.configFile} pins no key for this ` +
              "host and port",
          );
          expect(stderr).toContain(
            `for this exchange only; it is not saved in the configuration at ` +
              `${files.configFile}.`,
          );
          expect(srv.authenticationEvents()).toBeGreaterThan(0);
          expectNothingWritten(files);
        },
        30_000,
      );

      test("with no terminal, a kept configuration on another port is refused before contact with the steps for this run", async () => {
        const files = keptForServer(OTHER_PIN, {
          keyFile: false,
          server: { port: srv.handle.port === 2222 ? 2223 : 2222 },
        });
        const { exitCalls, stderr } = await acceptFirst(files, true);
        expect(exitCalls).toEqual([[64]]);
        expect(stderr).toContain("No host key is pinned");
        expect(stderr).toContain("--server-host-key-fingerprint");
        expect(hostKeyConfirmMock).not.toHaveBeenCalled();
        expect(srv.authenticationEvents()).toBe(0);
        expectNothingWritten(files);
      }, 30_000);

      test.each(FORMS)(
        "$form, --server-host-key-fingerprint sets the pin for the run and the file keeps its own",
        async ({ unattended }) => {
          const files = keptForServer(OTHER_PIN, { keyFile: false });
          await acceptFirst(files, unattended, {
            "server-host-key-fingerprint": srv.handle.hostKeyFingerprint,
          });
          expect(hostKeyConfirmMock).not.toHaveBeenCalled();
          expect(srv.authenticationEvents()).toBeGreaterThan(0);
          expectNothingWritten(files);
        },
        30_000,
      );

      test.each(FORMS)(
        "$form, a server presenting a key other than the flag's is refused",
        async ({ unattended }) => {
          const files = keptForServer(srv.handle.hostKeyFingerprint, {
            keyFile: false,
          });
          const { exitCalls, stderr } = await acceptFirst(files, unattended, {
            "server-host-key-fingerprint": OTHER_PIN,
          });
          expect(exitCalls).toEqual([[77]]);
          expect(stderr).toContain(
            "pass the new fingerprint as --server-host-key-fingerprint " +
              "(beside or in place of the old one), then run again.",
          );
          expect(hostKeyConfirmMock).not.toHaveBeenCalled();
          expect(srv.authenticationEvents()).toBe(0);
          expectNothingWritten(files);
        },
        30_000,
      );

      describe("the kept server.provision block", () => {
        const BEARER = "kept-bearer-value";

        /** The start-mode block, its bearer token in a file beside the
         * configuration. */
        function keptWake(): ServerProvision {
          const bearerFile = path.join(dir, "wake-bearer");
          fs.writeFileSync(bearerFile, `${BEARER}\n`);
          return {
            host: "wake.example.org",
            path: "/kept",
            auth: { bearer: `@${bearerFile}` },
          };
        }

        /** Answer the wake call with `status`, recording each call and
         * whether the server or the host-key question came before it. */
        function answerWakeCall(status: number) {
          const calls: {
            url: string;
            authorization: string | null;
            beforeConnecting: boolean;
          }[] = [];
          vi.stubGlobal(
            "fetch",
            vi.fn((url: URL | RequestInfo, init?: RequestInit) => {
              calls.push({
                url: String(url),
                authorization: new Headers(init?.headers).get("authorization"),
                beforeConnecting:
                  srv.authenticationEvents() === 0 &&
                  hostKeyConfirmMock.mock.calls.length === 0,
              });
              return Promise.resolve(new Response(null, { status }));
            }),
          );
          return calls;
        }

        const KEPT_CALL = {
          url: "https://wake.example.org/kept",
          authorization: `Bearer ${BEARER}`,
          beforeConnecting: true,
        };

        test.each([
          { pin: "pinned", pinned: true },
          { pin: "unpinned", pinned: false },
        ])(
          "the endpoint is called once, before connecting to a server whose key is $pin",
          async ({ pinned }) => {
            hostKeyConfirmMock.mockResolvedValue(true);
            const files = keptForServer(
              pinned ? srv.handle.hostKeyFingerprint : undefined,
              { keyFile: false, server: { provision: keptWake() } },
            );
            expect(files.config).toContain("@wake-bearer");
            const calls = answerWakeCall(200);
            const { stderr } = await acceptFirst(files, false);
            expect(calls).toEqual([KEPT_CALL]);
            expect(hostKeyConfirmMock).toHaveBeenCalledTimes(pinned ? 0 : 1);
            expect(srv.authenticationEvents()).toBeGreaterThan(0);
            expect(stderr).not.toContain(BEARER);
            expect(fs.readFileSync(files.configFile, "utf8")).not.toContain(
              BEARER,
            );
          },
          30_000,
        );

        test("an endpoint that does not start the server stops the run before it connects", async () => {
          const files = keptForServer(srv.handle.hostKeyFingerprint, {
            keyFile: false,
            server: { provision: keptWake() },
          });
          const calls = answerWakeCall(500);
          const { exitCalls } = await acceptFirst(files, false);
          expect(exitCalls).toEqual([[69]]);
          expect(calls).toEqual([KEPT_CALL]);
          expect(srv.authenticationEvents()).toBe(0);
          expectNothingWritten(files);
        }, 30_000);

        test("a block that cannot form the request is refused as a usage error before the question", async () => {
          const files = keptForServer(srv.handle.hostKeyFingerprint, {
            keyFile: false,
            server: { provision: { host: "wake_server.example.org" } },
          });
          const calls = answerWakeCall(200);
          const { exitCalls, stderr } = await acceptFirst(files, false);
          expect(exitCalls).toEqual([[64]]);
          expect(stderr).toContain("connection.server.provision.host holds");
          expect(promptConfirmMock).not.toHaveBeenCalled();
          expect(calls).toEqual([]);
          expect(srv.authenticationEvents()).toBe(0);
          expectNothingWritten(files);
        }, 30_000);

        test("--server-provision replaces the block, whose credential is not read", async () => {
          const files = keptForServer(srv.handle.hostKeyFingerprint, {
            keyFile: false,
            server: {
              provision: {
                host: "wake.example.org",
                auth: { bearer: "@no-such-bearer" },
              },
            },
          });
          const flagBearerFile = path.join(dir, "flag-bearer");
          fs.writeFileSync(flagBearerFile, "flag-bearer-value");
          const calls = answerWakeCall(200);
          await acceptFirst(files, false, {
            "server-provision": "https://flag.example.org/start",
            "server-provision-bearer": `@${flagBearerFile}`,
          });
          expect(calls).toEqual([
            {
              url: "https://flag.example.org/start",
              authorization: "Bearer flag-bearer-value",
              beforeConnecting: true,
            },
          ]);
          expect(srv.authenticationEvents()).toBeGreaterThan(0);
          expectNothingWritten(files);
        }, 30_000);

        test("on another port, the endpoint is not called and its credential is not read", async () => {
          hostKeyConfirmMock.mockResolvedValue(true);
          const files = keptForServer(OTHER_PIN, {
            keyFile: false,
            server: {
              port: srv.handle.port === 2222 ? 2223 : 2222,
              provision: {
                host: "wake.example.org",
                auth: { bearer: "@no-such-bearer" },
              },
            },
          });
          const calls = answerWakeCall(200);
          await acceptFirst(files, false);
          expect(srv.authenticationEvents()).toBeGreaterThan(0);
          expect(calls).toEqual([]);
          expectNothingWritten(files);
        }, 30_000);

        test("a configuration on another host is refused and the endpoint is not called", async () => {
          const files = keptForServer(srv.handle.hostKeyFingerprint, {
            keyFile: false,
            server: { host: "other.example.org", provision: keptWake() },
          });
          const calls = answerWakeCall(200);
          const { exitCalls, stderr } = await acceptFirst(files, false);
          expect(exitCalls).toEqual([[64]]);
          expect(stderr).toContain("connection.server.host");
          expect(calls).toEqual([]);
          expect(srv.authenticationEvents()).toBe(0);
        });

        test("declining the acceptance calls nothing", async () => {
          const files = keptForServer(srv.handle.hostKeyFingerprint, {
            keyFile: false,
            server: { provision: keptWake() },
          });
          const calls = answerWakeCall(200);
          await accept(files, serverToken(), "no", {
            url: serverUrl(),
            input: inputFile(),
          });
          expect(promptConfirmMock).toHaveBeenCalledTimes(1);
          expect(calls).toEqual([]);
          expectNothingWritten(files);
        });
      });

      describe("--server-host-key-fingerprint against the kept pin", () => {
        const THIRD_PIN = `SHA256:${"E".repeat(43)}`;
        const DIFFERS =
          "--server-host-key-fingerprint gives a host key that differs from " +
          "the one in the configuration at ";

        /** Accept over a configuration pinning `kept`, giving `flag`. */
        async function acceptGiving(
          kept: string | string[] | undefined,
          flag: string | string[] | undefined,
          server: Partial<SFTPConnectionConfig["server"]> = {},
        ): Promise<{ files: KeptFiles; stderr: string }> {
          runOnlineBootstrapMock.mockResolvedValue({ outcome: "completed" });
          const files = keptForServer(kept, { keyFile: false, server });
          const { exitCalls, stderr } = await accept(
            files,
            serverToken(),
            "yes",
            { url: serverUrl(), input: inputFile() },
            flag === undefined ? {} : { "server-host-key-fingerprint": flag },
          );
          expect(exitCalls).toEqual([]);
          expectNothingWritten(files);
          return { files, stderr };
        }

        test.each([
          {
            form: "a key",
            kept: OTHER_PIN,
            flag: THIRD_PIN,
            value: THIRD_PIN,
          },
          {
            form: "one key among those given",
            kept: OTHER_PIN,
            flag: [OTHER_PIN, THIRD_PIN],
            value: `[${OTHER_PIN},${THIRD_PIN}]`,
          },
        ])(
          "$form the file does not pin is stated once, with the command that changes the file's",
          async ({ kept, flag, value }) => {
            expect(YAML.parse(value)).toEqual(flag);
            const { files, stderr } = await acceptGiving(kept, flag);
            expect(stderr.split(DIFFERS)).toHaveLength(2);
            expect(stderr).toContain(
              `${DIFFERS}${files.configFile}. This run uses the flag's, and ` +
                "the file is unchanged: later runs check the key in the " +
                "file. To have them check the flag's, run this once this " +
                "acceptance finishes:\n" +
                `  alcove config set --config-file=${pathAsShellWord(files.configFile)} ` +
                `connection.server.host_key_fingerprint=${shellWord(value)}\n`,
            );
          },
        );

        test("a pin the file reads by @path is compared by the key it holds", async () => {
          const pinFile = path.join(dir, "server-pin");
          fs.writeFileSync(pinFile, `${OTHER_PIN}\n`);
          const same = await acceptGiving(`@${pinFile}`, OTHER_PIN);
          expect(same.stderr).not.toContain(DIFFERS);
          const other = await acceptGiving(`@${pinFile}`, THIRD_PIN);
          expect(other.stderr).toContain(DIFFERS);
        });

        const otherPort = (): Partial<SFTPConnectionConfig["server"]> => ({
          port: srv.handle.port === 2222 ? 2223 : 2222,
        });
        test.each([
          { form: "the same key", kept: OTHER_PIN, flag: OTHER_PIN },
          {
            form: "a key the file lists",
            kept: [OTHER_PIN, THIRD_PIN],
            flag: THIRD_PIN,
          },
          { form: "no flag", kept: OTHER_PIN, flag: undefined },
          { form: "a file pinning no key", kept: undefined, flag: THIRD_PIN },
          {
            form: "a file whose pin cannot be read",
            kept: "@no-such-pin",
            flag: THIRD_PIN,
          },
          {
            form: "a file on another port",
            kept: OTHER_PIN,
            flag: THIRD_PIN,
            server: otherPort,
          },
        ])("$form prints no such line", async ({ kept, flag, server }) => {
          const { stderr } = await acceptGiving(kept, flag, server?.());
          expect(stderr).not.toContain(DIFFERS);
        });
      });

      test("a configuration naming the server and pinning no key takes the confirmed one", async () => {
        hostKeyConfirmMock.mockResolvedValue(true);
        const files = keptForServer(undefined, { keyFile: false });
        await acceptFirst(files, false);
        expect(hostKeyConfirmMock).toHaveBeenCalledTimes(1);
        const before = YAML.parse(files.config) as {
          connection: { server: object };
        };
        expect(keptConfig(files)).toEqual({
          ...before,
          connection: {
            ...before.connection,
            server: {
              ...before.connection.server,
              host_key_fingerprint: srv.handle.hostKeyFingerprint,
            },
          },
        });
      }, 30_000);

      test("the run takes the kept options, provider options and pin list, with a flag over an option, and states retain mode and writing without renaming before the question", async () => {
        const pinFile = path.join(dir, "server-pin");
        fs.writeFileSync(pinFile, `${srv.handle.hostKeyFingerprint}\n`);
        const optionFile = path.join(dir, "vendor-option");
        fs.writeFileSync(optionFile, "from-file\n");
        const files = keptForServer([OTHER_PIN, `@${pinFile}`], {
          keyFile: false,
          connection: {
            options: {
              peerTimeoutMs: 7000,
              serverConnectTimeoutMs: 9000,
              retainFiles: true,
              locklessRendezvous: true,
              timestampInFilename: true,
              writeWithoutRenaming: true,
            },
            providerOptions: { label: `@${optionFile}` },
          },
        });
        // Saved relative to the configuration's folder, where the run reads
        // them.
        expect(files.config).toContain("@server-pin");
        expect(files.config).toContain("@vendor-option");
        runOnlineBootstrapMock.mockResolvedValue({ outcome: "completed" });
        const { exitCalls, stderr } = await accept(
          files,
          serverToken(),
          "yes",
          { url: serverUrl(), input: inputFile() },
          {
            "server-password": `@${path.join(dir, "sftp-password")}`,
            "peer-timeout": "1s",
          },
        );
        expect(exitCalls).toEqual([]);
        expect(runOnlineBootstrapMock.mock.calls[0]?.[0]).toMatchObject({
          namesKeptServer: true,
          writeWithoutRenamingNoticeShown: true,
          connection: {
            options: {
              peerTimeoutMs: 1000,
              serverConnectTimeoutMs: 9000,
              retainFiles: true,
            },
            providerOptions: { label: "from-file" },
            server: {
              hostKeyFingerprint: [OTHER_PIN, srv.handle.hostKeyFingerprint],
            },
          },
        });
        for (const notice of [
          "retain mode is enabled",
          WRITE_WITHOUT_RENAMING_NOTICE,
        ]) {
          const shown = stderr.indexOf(notice);
          expect(shown).toBeGreaterThan(-1);
          expect(shown).toBeLessThan(stderr.indexOf(REPEAT_HEADING));
        }
      });

      test("the write-without-renaming notice is shown once, before the question, and not again by the run", async () => {
        const files = keptForServer(srv.handle.hostKeyFingerprint, {
          keyFile: false,
          connection: { options: { writeWithoutRenaming: true } },
        });
        const { stderr } = await acceptFirst(files, false);
        expect(srv.authenticationEvents()).toBeGreaterThan(0);
        expect(stderr.split(WRITE_WITHOUT_RENAMING_NOTICE)).toHaveLength(2);
        expect(stderr.indexOf(WRITE_WITHOUT_RENAMING_NOTICE)).toBeLessThan(
          stderr.indexOf(REPEAT_HEADING),
        );
      }, 30_000);

      test("--no-run stops the same whether or not the kept @path references can be read", async () => {
        const pinFile = path.join(dir, "server-pin");
        const optionFile = path.join(dir, "vendor-option");
        fs.writeFileSync(pinFile, `${srv.handle.hostKeyFingerprint}\n`);
        fs.writeFileSync(optionFile, "from-file\n");
        const files = keptForServer(`@${pinFile}`, {
          keyFile: false,
          connection: { providerOptions: { label: `@${optionFile}` } },
        });
        const token = serverToken();
        const stopped = async () => {
          const { exitCalls, stderr } = await accept(
            files,
            token,
            "yes",
            { url: serverUrl(), input: inputFile() },
            { run: false },
          );
          const outcome = {
            exitCalls,
            stderr: stderr.replace(/^\[?\d{4}-\d\d-\d\dT[\d:.]+Z\]?/gm, ""),
            config: fs.readFileSync(files.configFile, "utf8"),
            secret: storedKey(files).sharedSecret,
          };
          fs.writeFileSync(files.configFile, files.config);
          fs.rmSync(files.keyFile);
          return outcome;
        };
        const readable = await stopped();
        expect(readable.exitCalls).toEqual([]);
        expect(readable.secret).toBe(token.sharedSecret);
        fs.rmSync(pinFile);
        fs.rmSync(optionFile);
        expect(await stopped()).toEqual(readable);
        expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
        expect(srv.authenticationEvents()).toBe(0);
      });

      test.each([
        {
          field: "connection.options.peer_id",
          connection: {
            options: {
              peerId: "REPLACE_WITH_PEER_ID",
              timestampInFilename: true,
            },
          },
        },
        {
          field: "connection.provider_options.label",
          connection: { providerOptions: { label: "REPLACE_WITH_LABEL" } },
        },
      ])(
        "a placeholder kept as $field is refused before the question and before any contact",
        async ({ field, connection }) => {
          const files = keptForServer(srv.handle.hostKeyFingerprint, {
            keyFile: false,
            connection,
          });
          const { exitCalls, stderr } = await acceptFirst(files, false);
          expect(exitCalls).toEqual([[64]]);
          expect(stderr).toContain(
            `config file ${files.configFile} still has a REPLACE_WITH_... ` +
              `placeholder as ${field}.`,
          );
          expect(promptConfirmMock).not.toHaveBeenCalled();
          expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
          expect(srv.authenticationEvents()).toBe(0);
          expectNothingWritten(files);
        },
      );

      test("on another port, the kept options apply and the provider options are neither read nor used", async () => {
        const files = keptForServer("@no-such-pin", {
          keyFile: false,
          server: { port: srv.handle.port === 2222 ? 2223 : 2222 },
          connection: {
            options: { serverConnectTimeoutMs: 9000 },
            providerOptions: { label: "@no-such-option" },
          },
        });
        runOnlineBootstrapMock.mockResolvedValue({ outcome: "completed" });
        const { exitCalls } = await accept(files, serverToken(), "yes", {
          url: serverUrl(),
          input: inputFile(),
        });
        expect(exitCalls).toEqual([]);
        const params = runOnlineBootstrapMock.mock.calls[0]?.[0];
        expect(params?.namesKeptServer).toBe(false);
        const connection = params?.connection as SFTPConnectionConfig;
        expect(connection.options?.serverConnectTimeoutMs).toBe(9000);
        expect(connection.providerOptions).toBeUndefined();
        expect(connection.server.hostKeyFingerprint).toBeUndefined();
      });
    });
  });

  test.each([
    { form: "online", webrtc: false },
    { form: "offline webrtc", webrtc: true },
  ])(
    "an $form kept run whose input the preparation refuses stops before the consent prompt and writes nothing",
    async ({ webrtc }) => {
      const files = keptFiles({ webrtc });
      prepareMock.mockImplementationOnce(() => {
        throw new UsageError("the preparation refuses this input.");
      });
      const { exitCalls, stderr } = await accept(
        files,
        takeToken(
          webrtc
            ? { connectionEndpoint: { channel: "webrtc", ...KEPT_SERVER } }
            : {},
        ),
        "yes",
        webrtc
          ? { input: inputFile() }
          : { url: "sftp://sftp.example.org/drop", input: inputFile() },
      );
      expect(exitCalls).toEqual([[64]]);
      expect(stderr).toContain("the preparation refuses this input.");
      expect(promptConfirmMock).not.toHaveBeenCalled();
      expect(runExchangeMock).not.toHaveBeenCalled();
      expectUnchanged(files);
    },
  );

  test.each([
    { form: "online", webrtc: false },
    { form: "offline webrtc", webrtc: true },
  ])(
    "an $form kept run names the input without a column the configuration sends, and writes nothing",
    async ({ webrtc }) => {
      const files = keptFiles({
        webrtc,
        extra: {
          metadata: [
            ...inferMetadata(["first_name", "last_name", "dob", "ssn"], []),
            {
              name: "program",
              type: "other",
              role: "payload",
              isPayload: true,
            },
          ],
        },
      });
      const input = inputFile();
      const { exitCalls, stderr } = await accept(
        files,
        takeToken(
          webrtc
            ? { connectionEndpoint: { channel: "webrtc", ...KEPT_SERVER } }
            : {},
        ),
        "yes",
        webrtc ? { input } : { url: "sftp://sftp.example.org/drop", input },
      );
      expect(exitCalls).toEqual([[64]]);
      expect(stderr).toContain(
        `the CSV input ${input} lacks a column you send to your partner: ` +
          "program. Run again with the file that has it. To stop sending it, " +
          "set is_payload: false on its entry in the metadata block of " +
          `${files.configFile}.`,
      );
      expect(promptConfirmMock).not.toHaveBeenCalled();
      expectUnchanged(files);
    },
  );

  test("a kept run over a file that read as one column says the separator may be different", async () => {
    const files = keptFiles({
      extra: {
        metadata: [
          ...inferMetadata(["first_name", "last_name", "dob", "ssn"], []),
          { name: "program", type: "other", role: "payload", isPayload: true },
        ],
      },
    });
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name\tlast_name\tdob\tssn\tprogram\n" +
        "Alice\tSmith\t1990-01-02\t223456789\tNorth\n",
    );
    const { exitCalls, stderr } = await accept(files, takeToken(), "yes", {
      url: "sftp://sftp.example.org/drop",
      input,
    });
    expect(exitCalls).toEqual([[64]]);
    // The linkage check runs before the sent-column check, and refuses first.
    expect(stderr).toContain("this CSV has no column ssn");
    expect(stderr).toContain(
      "This input read as a single column with the delimiter in effect, so " +
        "its fields may be separated by a different character.\nTo fix: set " +
        "the CSV delimiter to your file's separator, or to `detect` to take " +
        "it from the file, with --csv-delimiter or csv_delimiter in the " +
        "configuration, and run again.",
    );
    expect(stderr).not.toContain("ename the column");
    expect(promptConfirmMock).not.toHaveBeenCalled();
    expectUnchanged(files);
  });

  test("an offline webrtc acceptance with an input takes the invitation, then runs from the kept configuration's own connection", async () => {
    const files = keptFiles({ webrtc: true });
    const token = takeToken({
      connectionEndpoint: { channel: "webrtc", ...KEPT_SERVER },
    });
    const input = inputFile();
    const { exitCalls } = await accept(files, token, "yes", { input });
    expect(exitCalls).toEqual([]);
    expect(promptConfirmMock).toHaveBeenCalledWith(
      "Accept this invitation, replace your stored shared secret, and run " +
        "the exchange now?",
    );
    expect(storedKey(files).sharedSecret).toBe(token.sharedSecret);
    expect(runExchangeMock).toHaveBeenCalledTimes(1);
    const [args, context] = runExchangeMock.mock.calls[0] ?? [];
    expect(args).toMatchObject({ configFile: files.configFile, input });
    expect(context).not.toHaveProperty("connection");
  });

  test("a new webrtc invitation keeps the relay the configuration sets, so an acceptor who turned one on after a failed run still has it", async () => {
    const turn = [
      {
        url: "turn:relay.agency-b.example:3478",
        username: "agency-b",
        credential: "relay-credential",
      },
    ];
    const files = keptFiles({
      webrtc: true,
      extra: {
        connection: {
          channel: "webrtc",
          role: "acceptor",
          server: { ...KEPT_SERVER },
          turn,
        },
      },
    });
    const token = takeToken({
      connectionEndpoint: { channel: "webrtc", ...KEPT_SERVER },
    });
    const { exitCalls } = await accept(files, token);
    expect(exitCalls).toEqual([]);
    expect(storedKey(files).sharedSecret).toBe(token.sharedSecret);
    expect(keptConfig(files).connection).toMatchObject({ turn });
  });

  test("an offline webrtc acceptance with an input over a kept configuration with no key file writes one, then runs", async () => {
    const files = keptFiles({ webrtc: true, keyFile: false });
    const token = takeToken({
      connectionEndpoint: { channel: "webrtc", ...KEPT_SERVER },
    });
    const input = inputFile();
    let keyAtRun: string | undefined;
    runExchangeMock.mockImplementation(() => {
      keyAtRun = storedKey(files).sharedSecret;
      return Promise.resolve();
    });
    const { exitCalls, stderr } = await accept(files, token, "yes", { input });
    expect(exitCalls).toEqual([]);
    expect(promptConfirmMock).toHaveBeenCalledWith(
      "Accept this invitation and run the exchange now?",
    );
    expect(keyAtRun).toBe(token.sharedSecret);
    expect(runExchangeMock).toHaveBeenCalledTimes(1);
    expect(stderr).not.toContain("so it writes the key file and stops");
  });

  describe("a kept run, as alcove exchange runs it", () => {
    const online = (input: string): { url: string; input: string } => ({
      url: "sftp://sftp.example.org/drop",
      input,
    });
    const webrtcToken = (): InvitationToken =>
      takeToken({ connectionEndpoint: { channel: "webrtc", ...KEPT_SERVER } });

    /** What was printed before the question was answered. */
    function surfaceOf(stderr: string): string {
      const end = stderr.indexOf("took this invitation");
      expect(end).toBeGreaterThan(-1);
      return stderr.slice(0, end);
    }

    test.each([
      { inviter: "on", inviterDeduplicate: true },
      { inviter: "off", inviterDeduplicate: false },
    ])(
      "with the inviter's grouping $inviter, the kept configuration's own grouping is stated before consent",
      async ({ inviterDeduplicate }) => {
        const files = keptFiles({
          extra: {
            linkageTerms: { ...sampleTerms("Agency B"), deduplicate: true },
          },
        });
        const token = takeToken({
          linkageTerms: {
            ...sampleTerms("Inviter Org"),
            deduplicate: inviterDeduplicate,
          },
        });
        const { exitCalls, stderr } = await accept(
          files,
          token,
          "yes",
          online(inputFile()),
        );
        expect(exitCalls).toEqual([]);
        const surface = surfaceOf(stderr);
        expect(surface).toContain(OWN_GROUPING_LINE);
        expect(surface).not.toContain(DEDUPLICATE_ACCEPTOR_SIDE_NOTE);
        if (inviterDeduplicate)
          expect(surface).toContain(DEDUPLICATE_ACCEPTOR_SETTABLE_SIDE_NOTE);
      },
    );

    test("the first online run states the kept configuration's own grouping before consent", async () => {
      const files = keptFiles({
        extra: {
          linkageTerms: { ...sampleTerms("Agency B"), deduplicate: true },
        },
        keyFile: false,
      });
      runOnlineBootstrapMock.mockResolvedValue({
        outcome: "completed",
        configWriteError: undefined,
      });
      const { exitCalls, stderr } = await accept(
        files,
        takeToken(),
        "yes",
        online(inputFile()),
      );
      expect(exitCalls).toEqual([]);
      const surface = stderr.slice(0, stderr.indexOf(REPEAT_HEADING));
      expect(surface).toContain(OWN_GROUPING_LINE);
      expect(
        runOnlineBootstrapMock.mock.calls[0]?.[0].prepared.linkageTerms
          .deduplicate,
      ).toBe(true);
    });

    test.each([
      { form: "online", run: online, webrtc: false, token: takeToken },
      {
        form: "offline webrtc",
        run: (input: string) => ({ input }),
        webrtc: true,
        token: () =>
          takeToken({
            connectionEndpoint: { channel: "webrtc", ...KEPT_SERVER },
          }),
      },
    ])(
      "an $form acceptance whose kept grouping the invitation's terms cannot hold is refused, and nothing is written",
      async ({ run, webrtc, token }) => {
        const soleReceiver = { expectsOutput: true, shareWithPartner: false };
        const files = keptFiles({
          extra: {
            linkageTerms: { ...sampleTerms("Agency B"), deduplicate: true },
          },
          keyFile: false,
          webrtc,
        });
        const { exitCalls, stderr } = await accept(
          files,
          {
            ...token(),
            linkageTerms: {
              ...sampleTerms("Inviter Org"),
              output: soleReceiver,
            },
          },
          "yes",
          run(inputFile()),
        );
        expect(exitCalls).toEqual([[64]]);
        expect(stderr).toContain("clear your own deduplicate setting");
        expect(promptConfirmMock).not.toHaveBeenCalled();
        expect(fs.readFileSync(files.configFile, "utf8")).toBe(files.config);
        expect(fs.existsSync(files.keyFile)).toBe(false);
      },
    );

    test("the kept retain mode and write-without-renaming are stated before consent, and not again", async () => {
      const files = keptFiles({
        extra: {
          connection: {
            channel: "sftp",
            server: { ...KEPT_SFTP_SERVER },
            options: {
              retainFiles: true,
              locklessRendezvous: true,
              timestampInFilename: true,
              writeWithoutRenaming: true,
            },
          },
        },
      });
      await runTheExchange();
      stopAtWakeCall();
      const { stderr } = await accept(
        files,
        takeToken(),
        "yes",
        online(inputFile()),
      );
      expect(stderr).toContain("stopped at the wake call");
      const surface = surfaceOf(stderr);
      for (const line of [
        "retain mode is enabled, with lockless_rendezvous and timestamp_in_filename",
        "without a rename: yes (write_without_renaming)",
        "Writing without renaming is only safe",
        "What this exchange sends and matches on:",
      ]) {
        expect(surface).toContain(line);
        expect(stderr.split(line)).toHaveLength(2);
      }
    });

    test("the kept run's disclosure and retain-mode notice come before the repeated facts, and the take block after them", async () => {
      const files = keptFiles({
        extra: {
          connection: {
            channel: "sftp",
            server: { ...KEPT_SFTP_SERVER },
            options: {
              retainFiles: true,
              locklessRendezvous: true,
              timestampInFilename: true,
            },
          },
        },
      });
      await runTheExchange();
      stopAtWakeCall();
      const { stderr } = await accept(
        files,
        takeToken(),
        "yes",
        online(inputFile()),
      );
      const surface = surfaceOf(stderr);
      const repeated = surface.indexOf(
        "Before you accept, repeated from above:",
      );
      const take = surface.indexOf(
        "Nothing else in the configuration changes.",
      );
      expect(repeated).toBeGreaterThan(-1);
      for (const line of [
        "What this exchange sends and matches on:",
        "retain mode is enabled, with lockless_rendezvous",
      ]) {
        const at = surface.indexOf(line);
        expect(at).toBeGreaterThan(-1);
        expect(at).toBeLessThan(repeated);
      }
      expect(take).toBeGreaterThan(repeated);
    });

    test.each([
      {
        writes: "the partner pin",
        signs: true,
        line: "signing.partner_fingerprint: set by the exchange to the fingerprint your partner presents at first contact",
      },
      {
        writes: "the receive list",
        signs: false,
        line: "linkage_terms.payload.receive: set by the exchange to the columns your partner sends",
      },
      {
        writes: "the columns",
        signs: false,
        line: "metadata: the columns the exchange matches on, added if it finds matches, so later runs use the same ones",
      },
      {
        writes: "the cleaning",
        signs: false,
        line: "standardization: how it cleans those columns, usually added at the same time",
      },
    ])(
      "the run's write of $writes is named before consent",
      async ({ signs, line }) => {
        const files = keptFiles({
          extra: signs
            ? {
                signing: {
                  mode: "certificate",
                  identityFile: await signingKeyFor("Agency B"),
                },
              }
            : {},
        });
        const { stderr } = await accept(
          files,
          takeToken(),
          "yes",
          online(inputFile()),
        );
        expect(surfaceOf(stderr)).toContain(line);
      },
    );

    test.each([
      {
        when: "the file has its columns",
        receives: true,
        listed: true,
        line: "standardization: how the exchange cleans the columns it matches on, usually added if it finds matches, so later runs clean them the same way",
      },
      {
        when: "the file has its columns and this party receives no result",
        receives: false,
        listed: true,
        line: "standardization: how the exchange cleans the columns it matches on, usually added once it completes, so later runs clean them the same way",
      },
      {
        when: "this party receives no result",
        receives: false,
        listed: false,
        line: "metadata: the columns the exchange matches on, added once it completes, so later runs use the same ones",
      },
    ])("what the run saves is named where $when", async (row) => {
      const output = {
        expectsOutput: row.receives,
        shareWithPartner: true,
      };
      const files = keptFiles({
        extra: {
          linkageTerms: { ...sampleTerms("Agency B"), output },
          ...(row.listed && {
            metadata: inferMetadata(
              ["first_name", "last_name", "dob", "ssn"],
              [],
            ),
          }),
        },
      });
      const { stderr } = await accept(
        files,
        takeToken({
          linkageTerms: {
            ...sampleTerms("Inviter Org"),
            output: {
              expectsOutput: output.shareWithPartner,
              shareWithPartner: output.expectsOutput,
            },
          },
        }),
        "yes",
        online(inputFile()),
      );
      const surface = surfaceOf(stderr);
      expect(surface).toContain(row.line);
      expect(surface.includes("  metadata: ")).toBe(!row.listed);
    });

    test.each([
      {
        writes: "the partner pin",
        line: "signing.partner_fingerprint: set by the exchange to the fingerprint your partner presents at first contact",
      },
      {
        writes: "the receive list",
        line: "linkage_terms.payload.receive: set by the exchange to the columns your partner sends",
      },
      {
        writes: "the columns",
        line: "metadata: the columns the exchange matches on, added if it finds matches, so later runs use the same ones",
      },
      {
        writes: "the cleaning",
        line: "standardization: how it cleans those columns, usually added at the same time",
      },
    ])(
      "a webrtc run with no key to take names the run's write of $writes before consent",
      async ({ line }) => {
        const files = keptFiles({
          webrtc: true,
          keyFile: false,
          extra: {
            signing: {
              mode: "certificate",
              identityFile: await signingKeyFor("Agency B"),
            },
          },
        });
        const { exitCalls, stderr } = await accept(
          files,
          webrtcToken(),
          "yes",
          { input: inputFile() },
        );
        expect(exitCalls).toEqual([]);
        expect(runExchangeMock).toHaveBeenCalledTimes(1);
        const end = stderr.indexOf("reused the existing configuration");
        expect(end).toBeGreaterThan(-1);
        const surface = stderr.slice(0, end);
        expect(surface).toContain(
          `The exchange this acceptance runs writes into the configuration at ${files.configFile}:`,
        );
        expect(surface).toContain(line);
      },
    );

    const SAVED_COLUMNS_LINE =
      "  metadata: the columns the exchange matches on, added if it finds " +
      "matches, so later runs use the same ones";
    test.each<{
      states: string;
      listed: boolean | string[];
      cleaned: boolean;
      send?: string[];
      lines: string[];
    }>([
      {
        states: "neither block",
        listed: false,
        cleaned: false,
        lines: [
          SAVED_COLUMNS_LINE,
          "  standardization: how it cleans those columns, usually added at " +
            "the same time",
        ],
      },
      {
        states: "the columns",
        listed: true,
        cleaned: false,
        lines: [
          "  standardization: how the exchange cleans the columns it matches " +
            "on, usually added if it finds matches, so later runs clean " +
            "them the same way",
        ],
      },
      {
        states: "the cleaning",
        listed: false,
        cleaned: true,
        lines: [SAVED_COLUMNS_LINE],
      },
      { states: "both blocks", listed: true, cleaned: true, lines: [] },
      {
        states: "both blocks without a column it finds by name",
        listed: ["first_name", "last_name", "dob"],
        cleaned: true,
        lines: [
          "  metadata: each column the exchange finds by its name, usually " +
            "added if it finds matches, so later runs use the same ones",
          "  standardization: how it cleans each column it finds by its name, " +
            "usually added at the same time",
        ],
      },
      {
        states: "the columns without one it finds by name",
        listed: ["first_name", "last_name", "dob"],
        cleaned: false,
        lines: [
          "  metadata: each column the exchange finds by its name, usually " +
            "added if it finds matches, so later runs use the same ones",
          "  standardization: how the exchange cleans the columns it matches " +
            "on, usually added if it finds matches, so later runs clean " +
            "them the same way",
        ],
      },
      {
        states: "neither block, and a column to send that it does not send",
        listed: false,
        cleaned: false,
        send: ["first_name"],
        lines: [],
      },
    ])(
      "an online run names the blocks it saves before the question, with a stored key and without: $states stated",
      async ({ listed, cleaned, send, lines }) => {
        const metadata = inferMetadata(
          Array.isArray(listed)
            ? listed
            : ["first_name", "last_name", "dob", "ssn"],
          [],
        );
        const linkageTerms: LinkageTerms = {
          ...sampleTerms("Agency B"),
          ...(send !== undefined && {
            payload: { send: send.map((name) => ({ name })), receive: [] },
          }),
        };
        for (const keyFile of [true, false]) {
          const files = keptFiles({
            keyFile,
            extra: {
              linkageTerms,
              ...(listed !== false && { metadata }),
              ...(cleaned && {
                standardization: getDefaultStandardization(
                  metadata,
                  linkageTerms,
                  { dateInputFormat: "YYYY-MM-DD" },
                ),
              }),
            },
          });
          const { exitCalls, stderr } = await accept(
            files,
            takeToken(
              send === undefined
                ? {}
                : {
                    linkageTerms: {
                      ...sampleTerms("Inviter Org"),
                      payload: { send: [], receive: [] },
                    },
                  },
            ),
            "no",
            online(inputFile()),
          );
          expect(exitCalls).toEqual([]);
          expect(stderr).toContain("invitation declined");
          expect(
            stderr
              .split("\n")
              .filter((line) => /^ {2}(metadata|standardization): /.test(line)),
          ).toEqual(lines);
          if (!keyFile && send === undefined)
            expect(stderr).toContain(
              `The exchange this acceptance runs writes into the configuration at ${files.configFile}:`,
            );
          fs.rmSync(files.keyFile, { force: true });
        }
      },
    );

    test("a run that pins nothing names no pin, and a take that stops names no run writes", async () => {
      const files = keptFiles();
      const { stderr } = await accept(
        files,
        takeToken(),
        "yes",
        online(inputFile()),
      );
      expect(surfaceOf(stderr)).not.toContain("signing.partner_fingerprint");
      const stopped = keptFiles();
      const { stderr: stoppedErr } = await accept(
        stopped,
        takeToken(),
        "yes",
        online(inputFile()),
        { run: false },
      );
      expect(stoppedErr).not.toContain("set by the exchange");
    });

    test.each([
      { flag: "--retain-files", value: true, kept: false, announced: true },
      { flag: "--no-retain-files", value: false, kept: true, announced: false },
    ])(
      "$flag is applied to the run's connection, as on alcove exchange",
      async ({ value, kept, announced }) => {
        const files = keptFiles({
          extra: {
            connection: {
              channel: "sftp",
              server: { ...KEPT_SFTP_SERVER },
              ...(kept && {
                options: {
                  retainFiles: true,
                  locklessRendezvous: true,
                  timestampInFilename: true,
                },
              }),
            },
          },
        });
        await runTheExchange();
        const seen = stopAtWakeCall();
        const { stderr } = await accept(
          files,
          takeToken(),
          "yes",
          online(inputFile()),
          { "retain-files": value },
        );
        expect(stderr).toContain("stopped at the wake call");
        expect(seen.connection).toMatchObject({
          options: { retainFiles: value },
        });
        expect(stderr.includes("retain mode is enabled")).toBe(announced);
        expect(stderr).not.toContain("has no effect on this acceptance");
        expect(keptConfig(files)["connection"]).toEqual(
          (YAML.parse(files.config) as Record<string, unknown>)["connection"],
        );
      },
    );

    test("--identity is applied to the run, with no notice that it has no effect", async () => {
      const files = keptFiles();
      const { stderr } = await accept(
        files,
        takeToken(),
        "yes",
        online(inputFile()),
        { identity: "Agency B, Data Office" },
      );
      expect(stderr).not.toContain('--identity "Agency B, Data Office"');
      const [args] = runExchangeMock.mock.calls[0] ?? [];
      expect(args).toMatchObject({ identity: "Agency B, Data Office" });
    });

    test("--outbound-path is applied to an online run's connection", async () => {
      const files = keptFiles();
      await runTheExchange();
      const seen = stopAtWakeCall();
      const { stderr } = await accept(
        files,
        takeToken(),
        "yes",
        online(inputFile()),
        { "outbound-path": "/drop/out", "retain-files": true },
      );
      expect(stderr).toContain("stopped at the wake call");
      expect(seen.connection).toMatchObject({
        server: { inboundPath: "/drop", outboundPath: "/drop/out" },
      });
    });

    test("the exchange-only flags are applied to the run", async () => {
      const files = keptFiles();
      const { exitCalls } = await accept(
        files,
        takeToken(),
        "yes",
        online(inputFile()),
        {
          "include-matching-key": true,
          "sweep-exchange-files": true,
          "force-retain-sweep": true,
        },
      );
      expect(exitCalls).toEqual([]);
      const [args] = runExchangeMock.mock.calls[0] ?? [];
      expect(args).toMatchObject({
        includeMatchingKey: true,
        sweepExchangeFiles: true,
        forceRetainSweep: true,
      });
    });

    test("--force-retain-sweep alone is refused before consent, as on alcove exchange", async () => {
      const files = keptFiles();
      const { exitCalls, stderr } = await accept(
        files,
        takeToken(),
        "yes",
        online(inputFile()),
        { "force-retain-sweep": true },
      );
      expect(exitCalls).toEqual([[64]]);
      expect(stderr).toContain("--force-retain-sweep requires");
      expect(promptConfirmMock).not.toHaveBeenCalled();
      expectUnchanged(files);
    });

    test("a kept take that stops names its connection and exchange-only flags as having no effect", async () => {
      const files = keptFiles();
      const { exitCalls, stderr } = await accept(
        files,
        takeToken(),
        "yes",
        online(inputFile()),
        {
          run: false,
          "polling-frequency": "9s",
          "no-include-matching-key": true,
          "include-matching-key": false,
          "sweep-exchange-files": true,
        },
      );
      expect(exitCalls).toEqual([]);
      expect(runExchangeMock).not.toHaveBeenCalled();
      expect(stderr).toContain(
        "--polling-frequency, --no-include-matching-key, " +
          "--sweep-exchange-files have no effect on this acceptance, which " +
          "runs no exchange.",
      );
      expect(stderr).not.toContain("differ from the saved configuration");
    });

    test("an exchange-only flag on an offline acceptance that runs nothing is named as having no effect", async () => {
      const files = keptFiles();
      const { stderr } = await accept(files, takeToken(), "yes", undefined, {
        "include-matching-key": true,
      });
      expect(stderr).toContain(
        "--include-matching-key has no effect on this acceptance, which " +
          "runs no exchange.",
      );
    });

    test("an offline webrtc run reports flags the channel ignores with alcove exchange's lines, once each", async () => {
      const files = keptFiles({ webrtc: true });
      const { exitCalls, stderr } = await accept(
        files,
        webrtcToken(),
        "yes",
        { input: inputFile() },
        {
          "polling-frequency": "9s",
          "server-port": 2222,
          "outbound-path": "/drop/out",
        },
      );
      expect(exitCalls).toEqual([]);
      expect(runExchangeMock).toHaveBeenCalledTimes(1);
      for (const line of [
        "--polling-frequency has no effect on the webrtc channel and will be " +
          "ignored; it is only supported on sftp and filedrop",
        "--server-port has no effect on the webrtc channel and will be " +
          "ignored; the coordination server's port is part of " +
          "`connection.server` in the configuration this exchange runs.",
        "--outbound-path has no effect on the webrtc channel and will be " +
          "ignored; it is only supported on sftp and filedrop",
      ])
        expect(stderr.split(line)).toHaveLength(2);
      expect(stderr).not.toContain("no effect on an offline invite/accept");
      const [args, context] = runExchangeMock.mock.calls[0] ?? [];
      expect(args).toMatchObject({
        pollingFrequencyMs: 9000,
        serverPort: 2222,
      });
      expect(args?.outboundPath).toBeUndefined();
      expect(context).toMatchObject({ noticesShownBeforeRun: true });
    });

    test("with no host-key pin and no terminal, the run is refused before the take is written, and the fingerprint flag lets it run", async () => {
      Object.defineProperty(process.stdin, "isTTY", {
        value: false,
        configurable: true,
      });
      const files = keptFiles();
      const refused = await accept(
        files,
        takeToken(),
        "yes",
        online(inputFile()),
        { "consent-to-terms": true },
      );
      expect(refused.exitCalls).toEqual([[64]]);
      expect(refused.stderr).toContain(
        "No host key is pinned for the SFTP server",
      );
      expect(refused.stderr).toContain("--server-host-key-fingerprint");
      expectUnchanged(files);

      await runTheExchange();
      const seen = stopAtWakeCall();
      const fingerprint = `SHA256:${PINNED}`;
      const { stderr } = await accept(
        files,
        takeToken(),
        "yes",
        online(inputFile()),
        {
          "consent-to-terms": true,
          "server-host-key-fingerprint": fingerprint,
        },
      );
      expect(stderr).toContain("stopped at the wake call");
      expect(seen.connection).toMatchObject({
        server: { hostKeyFingerprint: fingerprint },
      });
      expect(fs.readFileSync(files.configFile, "utf8")).not.toContain(
        fingerprint,
      );
    });
  });

  describe("a first online run over a kept configuration, with no key stored yet", () => {
    /** Accept over `files`, returning what the run was given. */
    async function runGiven(
      files: KeptFiles,
      flags: Record<string, unknown> = {},
    ) {
      runOnlineBootstrapMock.mockClear();
      runOnlineBootstrapMock.mockResolvedValue({ outcome: "completed" });
      const { exitCalls, stderr } = await accept(
        files,
        takeToken(),
        "yes",
        { url: "sftp://sftp.example.org/drop", input: inputFile() },
        flags,
      );
      expect(exitCalls, stderr).toEqual([]);
      expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
      return { given: runOnlineBootstrapMock.mock.calls[0][0], stderr };
    }

    test("the key it saves is bound by the kept token_max_age_days", async () => {
      const bound = keptFiles({
        keyFile: false,
        extra: { authentication: { tokenMaxAgeDays: 30 } },
      });
      expect((await runGiven(bound)).given.tokenMaxAgeDays).toBe(30);
      const unbound = keptFiles({ keyFile: false });
      expect((await runGiven(unbound)).given.tokenMaxAgeDays).toBeUndefined();
    });

    test("the matching key is in the result where the flag asks for it, and only there", async () => {
      const files = keptFiles({ keyFile: false });
      const included = async (flags: Record<string, unknown>) =>
        (await runGiven(files, flags)).given.prepared.includeMatchingKey;
      expect(await included({ "include-matching-key": true })).toBe(true);
      expect(await included({ "include-matching-key": false })).toBe(false);
      expect(await included({})).toBeUndefined();
    });

    test("it may ask questions at a terminal, and not under --consent-to-terms", async () => {
      const files = keptFiles({ keyFile: false });
      const attended = { "consent-to-terms": false };
      const unattended = { "consent-to-terms": true };
      expect((await runGiven(files, attended)).given.interactive).toBe(true);
      expect((await runGiven(files, unattended)).given.interactive).toBe(false);
    });

    test("it is given the signing key path as the kept configuration writes it", async () => {
      const identityFile = await signingKeyFor("Agency B");
      const files = keptFiles({
        keyFile: false,
        extra: { signing: { mode: "certificate", identityFile } },
      });
      const { signing } = keptConfig(files) as {
        signing: { identity_file: string };
      };
      expect((await runGiven(files)).given.keptIdentityFile).toBe(
        signing.identity_file,
      );
    });

    test("--folder-path is reported as having no effect", async () => {
      const files = keptFiles({ keyFile: false });
      const { stderr } = await runGiven(files, {
        "folder-path": platformAbsolutePath("/mnt/share"),
      });
      expect(stderr).toContain("--folder-path has no effect");
      expect((await runGiven(files)).stderr).not.toContain("--folder-path");
    });

    test.each([
      { kept: false, flag: true, differs: true },
      { kept: true, flag: false, differs: true },
      { kept: true, flag: true, differs: false },
      { kept: false, flag: false, differs: false },
      { kept: true, flag: undefined, differs: false },
    ])(
      "with deduplicate $kept in the file, --deduplicate $flag is reported as having no effect: $differs",
      async ({ kept, flag, differs }) => {
        const files = keptFiles({
          keyFile: false,
          extra: {
            linkageTerms: { ...sampleTerms("Agency B"), deduplicate: kept },
          },
        });
        const { given, stderr } = await runGiven(
          files,
          flag === undefined ? {} : { deduplicate: flag },
        );
        expect(given.prepared.linkageTerms.deduplicate).toBe(kept);
        expect(
          stderr.includes(
            "--deduplicate has no effect on this acceptance: it keeps the " +
              `configuration at ${files.configFile}, whose ` +
              "linkage_terms.deduplicate governs. Change it there.",
          ),
        ).toBe(differs);
        expect(stderr.includes("--deduplicate")).toBe(differs);
      },
    );
  });

  test.each([
    { form: "a first online run", webrtc: false, url: true, keyFile: false },
    { form: "a kept webrtc run", webrtc: true, url: false, keyFile: true },
  ])(
    "$form refuses exchange-only flags it cannot honor before the question, writing nothing",
    async ({ webrtc, url, keyFile }) => {
      const run = {
        ...(url && { url: "sftp://sftp.example.org/drop" }),
        input: inputFile(),
      };
      const endpoint: Partial<InvitationToken> = webrtc
        ? { connectionEndpoint: { channel: "webrtc", ...KEPT_SERVER } }
        : {};
      const files = keptFiles({ webrtc, keyFile });
      const sweep = await accept(files, takeToken(endpoint), "yes", run, {
        "force-retain-sweep": true,
      });
      expect(sweep.exitCalls).toEqual([[64]]);
      expect(sweep.stderr).toContain("--force-retain-sweep requires");

      const singlePass = (identity: string): LinkageTerms => ({
        ...sampleTerms(identity),
        linkageStrategy: "single-pass",
      });
      const onePass = keptFiles({
        webrtc,
        keyFile,
        extra: { linkageTerms: singlePass("Agency B") },
      });
      const matchingKey = await accept(
        onePass,
        takeToken({ ...endpoint, linkageTerms: singlePass("Inviter Org") }),
        "yes",
        run,
        { "include-matching-key": true },
      );
      expect(matchingKey.exitCalls).toEqual([[64]]);
      expect(matchingKey.stderr).toContain(
        "--include-matching-key is set on an exchange that tries all keys at once",
      );

      expect(promptConfirmMock).not.toHaveBeenCalled();
      expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
      expect(runExchangeMock).not.toHaveBeenCalled();
      expect(fs.readFileSync(onePass.configFile, "utf8")).toBe(onePass.config);
      expect(fs.existsSync(onePass.keyFile)).toBe(keyFile);
    },
  );

  test("a key file with no configuration beside it is refused as before", async () => {
    const files = keptFiles();
    fs.rmSync(files.configFile);
    const { exitCalls, stderr } = await accept(files, takeToken());
    expect(exitCalls).toEqual([[64]]);
    expect(stderr).toContain(
      `refusing to overwrite existing file: ${files.keyFile}`,
    );
    expect(fs.readFileSync(files.keyFile, "utf8")).toBe(files.key);
    expect(fs.existsSync(files.configFile)).toBe(false);
  });

  test("the refusal names a key file in a folder spelled with backslashes as it was given", async () => {
    const files = keptFiles();
    fs.rmSync(files.configFile);
    const folder =
      process.platform === "win32"
        ? path.join(dir, "keys")
        : path.join(dir, "C:\\keys");
    fs.mkdirSync(folder, { recursive: true });
    const keyFile = path.join(folder, ".alcove.key");
    fs.writeFileSync(keyFile, files.key!, { mode: 0o600 });
    const { exitCalls, stderr } = await accept(
      { ...files, keyFile },
      takeToken(),
    );
    expect(exitCalls).toEqual([[64]]);
    expect(stderr).toContain(`refusing to overwrite existing file: ${keyFile}`);
  });

  describe("an invitation whose inviter signs receipts, taken where this party does not", () => {
    const SIGN_TOO_LINE =
      "signing.mode: your partner signs receipts, so the " +
      "exchange is refused until you sign too: turn signed receipts on with " +
      "'alcove config set signing.mode=certificate', which makes your " +
      "signing key if you have none";
    const SIGN_TOO_NOTE =
      "your partner signs receipts and the exchange is refused until you " +
      "sign too, but no signing key of yours was found, so the existing " +
      "configuration at ";
    const signTooCommands = (files: KeptFiles): string =>
      `${files.configFile} does not sign. To turn signed receipts on, ` +
      "making your signing key, run:\n" +
      `  alcove config set --config-file=${pathAsShellWord(files.configFile)} ` +
      "signing.mode=certificate\n" +
      `  alcove exchange --config-file=${pathAsShellWord(files.configFile)} INPUT_FILE`;
    const signingToken = (overrides: Partial<InvitationToken> = {}) =>
      takeToken({
        inviterSigningFingerprint: INVITER_FINGERPRINT,
        ...overrides,
      });

    test.each([
      {
        form: "online",
        webrtc: false,
        flags: {},
        run: (input: string) => ({
          url: "sftp://sftp.example.org/drop",
          input,
        }),
        token: (): InvitationToken => signingToken(),
      },
      {
        form: "online under --consent-to-terms",
        webrtc: false,
        flags: { "consent-to-terms": true },
        run: (input: string) => ({
          url: "sftp://sftp.example.org/drop",
          input,
        }),
        token: (): InvitationToken => signingToken(),
      },
      {
        form: "offline webrtc",
        webrtc: true,
        flags: {},
        run: (input: string) => ({ input }),
        token: (): InvitationToken =>
          signingToken({
            connectionEndpoint: { channel: "webrtc", ...KEPT_SERVER },
          }),
      },
      {
        form: "offline webrtc under --consent-to-terms",
        webrtc: true,
        flags: { "consent-to-terms": true },
        run: (input: string) => ({ input }),
        token: (): InvitationToken =>
          signingToken({
            connectionEndpoint: { channel: "webrtc", ...KEPT_SERVER },
          }),
      },
    ])(
      "a $form take writes the secret and the pin, says so on the confirmation, and stops before the run",
      async ({ webrtc, flags, run, token: makeToken }) => {
        const files = keptFiles({ webrtc });
        const token = makeToken();
        const { exitCalls, stderr } = await accept(
          files,
          token,
          "yes",
          run(inputFile()),
          flags,
        );
        expect(exitCalls).toEqual([]);
        const surface = stderr.slice(0, stderr.indexOf("took this invitation"));
        expect(surface).toContain(SIGN_TOO_LINE);
        expect(surface.split(INVITER_FINGERPRINT)).toHaveLength(2);
        if (flags["consent-to-terms"] === true)
          expect(promptConfirmMock).not.toHaveBeenCalled();
        else expect(promptConfirmMock).toHaveBeenCalledWith(TAKE_QUESTION);
        expect(runExchangeMock).not.toHaveBeenCalled();
        expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
        expect(storedKey(files).sharedSecret).toBe(token.sharedSecret);
        expect(keptConfig(files)["signing"]).toEqual({
          mode: "none",
          partner_fingerprint: INVITER_FINGERPRINT,
        });
        expect(stderr).toContain(
          `this acceptance did not run the exchange: ${SIGN_TOO_NOTE}` +
            signTooCommands(files),
        );
      },
    );

    test("a take given no input file says the partner signs without claiming a stop", async () => {
      const files = keptFiles();
      const { stderr } = await accept(files, signingToken());
      expect(stderr).toContain(SIGN_TOO_LINE);
      expect(stderr).toContain(`${SIGN_TOO_NOTE}${signTooCommands(files)}`);
      expect(stderr).not.toContain("did not run the exchange");
    });

    test("yes to the offer makes the key at the path the configuration names, turns signing on, and runs", async () => {
      const identityFile = path.join(dir, "named-identity.json");
      const files = keptFiles({
        extra: { signing: { mode: "none", identityFile } },
      });
      const { exitCalls, stderr } = await accept(
        files,
        signingToken(),
        "yes",
        { url: "sftp://sftp.example.org/drop", input: inputFile() },
        {},
        "yes",
      );
      expect(exitCalls).toEqual([]);
      expect(promptConfirmMock).toHaveBeenCalledTimes(2);
      expect(stderr).toContain(`You have no signing key at ${identityFile}.`);
      expect(stderr).toContain(`Made your signing key at ${identityFile}`);
      expect(stderr).toContain(
        "signing.mode: set to certificate, with signing.identity_file " +
          "named-identity.json; accepting makes your signing key there",
      );
      expect(stderr).not.toContain(SIGN_TOO_LINE);
      expect(fs.existsSync(identityFile)).toBe(true);
      expect(keptConfig(files)["signing"]).toEqual({
        mode: "certificate",
        identity_file: path.basename(identityFile),
        partner_fingerprint: INVITER_FINGERPRINT,
      });
      expect(runExchangeMock).toHaveBeenCalledTimes(1);
    });

    test("a kept key path inside the kept shared folder is offered with a line saying the partner could read the key", async () => {
      const shared = path.join(fs.realpathSync(dir), "exchange");
      fs.mkdirSync(shared);
      const identityFile = path.join(shared, "named-identity.json");
      const files = keptFiles({
        keyFile: false,
        extra: {
          connection: { channel: "filedrop", path: shared },
          signing: { mode: "none", identityFile },
        },
      });
      const { exitCalls, stderr } = await accept(
        files,
        signingToken({
          connectionEndpoint: { channel: "filedrop", path: shared },
        }),
        "yes",
        undefined,
        {},
        "yes",
      );
      expect(exitCalls).toEqual([]);
      expect(promptConfirmMock).toHaveBeenCalledTimes(2);
      expect(stderr).toContain(
        "That place is inside the shared folder, so anyone who can read that " +
          "folder, your partner included, could read your signing key and " +
          "sign as you.",
      );
      expect(fs.existsSync(identityFile)).toBe(true);
    });

    test("no, after the line saying a kept key path is inside the shared folder: every step printed names another path", async () => {
      const shared = path.join(fs.realpathSync(dir), "exchange");
      fs.mkdirSync(shared);
      const identityFile = path.join(shared, "named-identity.json");
      const files = keptFiles({
        keyFile: false,
        extra: {
          connection: { channel: "filedrop", path: shared },
          signing: { mode: "none", identityFile },
        },
      });
      const { exitCalls, stderr } = await accept(
        files,
        signingToken({
          connectionEndpoint: { channel: "filedrop", path: shared },
        }),
        "yes",
        undefined,
        {},
        "no",
      );
      expect(exitCalls).toEqual([]);
      expect(stderr).toContain("That place is inside the shared folder,");
      expect(stderr).toContain(
        "turn signed receipts on with 'alcove config set " +
          "signing.identity_file=PATH signing.mode=certificate'",
      );
      expect(stderr).toContain(
        "making your signing key in another place, replace PATH with that " +
          "place and run:\n" +
          `  alcove config set --config-file=${pathAsShellWord(files.configFile)} ` +
          "signing.identity_file=PATH signing.mode=certificate\n",
      );
      expect(stderr.split("signing.mode=certificate")).toHaveLength(
        stderr.split("signing.identity_file=PATH signing.mode=certificate")
          .length,
      );
      expect(fs.existsSync(identityFile)).toBe(false);
    });

    test("yes to the offer, then declining the take, changes nothing and makes no key", async () => {
      const identityFile = path.join(dir, "named-identity.json");
      const files = keptFiles({
        extra: { signing: { mode: "none", identityFile } },
      });
      await accept(files, signingToken(), "no", undefined, {}, "yes");
      expect(fs.existsSync(identityFile)).toBe(false);
      expectUnchanged(files);
    });

    /** Put the default signing folder under a folder of the test's own. */
    function ownConfigHome(): string {
      const configHome = fs.mkdtempSync(path.join(dir, "config-home-"));
      for (const [name, value] of Object.entries(
        configHomeVariables(configHome),
      ))
        vi.stubEnv(name, value);
      return configHome;
    }

    /** Take an invitation into a kept file-drop configuration and its key, and
     * run with `--outbound-path` naming `outbound`, answering yes. */
    async function acceptWritingTo(outbound: string) {
      const shared = path.join(fs.realpathSync(dir), "a");
      fs.mkdirSync(shared);
      return accept(
        keptFiles({
          extra: { connection: { channel: "filedrop", path: shared } },
        }),
        signingToken({
          connectionEndpoint: { channel: "filedrop", path: "a" },
        }),
        "yes",
        { url: pathToFileURL(shared).href, input: inputFile() },
        { "outbound-path": outbound, "retain-files": true },
        "yes",
      );
    }

    test("a key beside the kept configuration, inside the folder --outbound-path names, is not offered", async () => {
      vi.stubEnv("ALCOVE_SIGNING_DIR", path.join(dir, "run-signing"));
      const outbound = fs.realpathSync(dir);
      const { exitCalls, stderr } = await acceptWritingTo(outbound);
      expect(exitCalls).toEqual([]);
      expect(promptConfirmMock).not.toHaveBeenCalledWith(OFFER_QUESTION);
      expect(stderr).toContain(
        "That folder is, or is inside, the shared folder, where your partner",
      );
      expect(fs.readdirSync(dir)).not.toContain(
        ".alcove-signing-identity.json",
      );
    });

    test("a signing folder inside the folder --outbound-path names is offered over a kept configuration with the line saying so", async () => {
      const configHome = fs.realpathSync(ownConfigHome());
      const { exitCalls, stderr } = await acceptWritingTo(configHome);
      expect(exitCalls).toEqual([]);
      expect(promptConfirmMock).toHaveBeenCalledWith(OFFER_QUESTION);
      expect(stderr).toContain(
        "That place is inside the shared folder, so anyone",
      );
      expect(stderr).toContain("Made your signing key at ");
      expect(runExchangeMock).toHaveBeenCalledTimes(1);
    });

    test("a kept configuration inside the folder the invitation names, sharing another, is not offered a key", async () => {
      vi.stubEnv("ALCOVE_SIGNING_DIR", path.join(dir, "run-signing"));
      const own = fs.realpathSync(dir);
      const shared = path.join(own, "other");
      fs.mkdirSync(shared);
      const { exitCalls, stderr } = await accept(
        keptFiles({
          extra: { connection: { channel: "filedrop", path: shared } },
        }),
        signingToken({
          connectionEndpoint: { channel: "filedrop", path: own },
        }),
        "yes",
        undefined,
        {},
        "yes",
      );
      expect(exitCalls).toEqual([]);
      expect(promptConfirmMock).not.toHaveBeenCalledWith(OFFER_QUESTION);
      expect(stderr).toContain(
        "That folder is, or is inside, the shared folder, ",
      );
    });

    test("the take summary says accepting makes the key at the default location", async () => {
      const configHome = ownConfigHome();
      const files = keptFiles();
      const { stderr } = await accept(
        files,
        signingToken(),
        "no",
        undefined,
        {},
        "yes",
      );
      expect(stderr).toContain(
        "signing.mode: set to certificate, signing with your signing " +
          `key at ${path.join(configHome, "alcove", "alcove-signing-identity.json")}; ` +
          "accepting makes your signing key there",
      );
      expectUnchanged(files);
      expectNoSigningFolder(configHome);
    });

    test.each([
      { writing: "a take into the stored key", keyFile: true },
      { writing: "the first key", keyFile: false },
    ])(
      "a written setting reached through a YAML anchor is refused with no signing key made ($writing)",
      async ({ keyFile }) => {
        const configHome = ownConfigHome();
        const files = keptFiles({ keyFile });
        fs.appendFileSync(
          files.configFile,
          "signing: &s\n  mode: none\nabout:\n  copy: *s\n",
        );
        const config = fs.readFileSync(files.configFile, "utf8");
        const { exitCalls, stderr } = await accept(
          files,
          signingToken(),
          "yes",
          undefined,
          {},
          "yes",
        );
        expect(exitCalls).toEqual([[64]]);
        expect(stderr).toContain(
          "uses a YAML anchor, alias, or merge key for signing.",
        );
        expectNoSigningFolder(configHome);
        expect(fs.readFileSync(files.configFile, "utf8")).toBe(config);
        expect(
          fs.existsSync(files.keyFile)
            ? fs.readFileSync(files.keyFile, "utf8")
            : undefined,
        ).toBe(files.key);
      },
    );

    test("a kept key path under an unmounted signing folder is not offered, and the reason names the setting", async () => {
      const folder = path.join(fs.realpathSync(dir), "run-signing");
      vi.stubEnv("ALCOVE_SIGNING_DIR", folder);
      const files = keptFiles({
        extra: {
          signing: {
            mode: "none",
            identityFile: path.join(folder, "id.json"),
          },
        },
      });
      const { exitCalls, stderr } = await accept(
        files,
        signingToken(),
        "yes",
        undefined,
        {},
        "yes",
      );
      expect(exitCalls).toEqual([]);
      expect(promptConfirmMock.mock.calls).toEqual([[TAKE_QUESTION]]);
      expect(stderr).toContain(
        "Signed receipts are not offered: your signing key would be " +
          "written at ",
      );
      expect(stderr).toContain(
        "or name a path in a folder that is mounted with signing.identity_file.",
      );
      expect(stderr).not.toContain("alcove signing fingerprint");
      expect(stderr).toContain(
        " signing.identity_file=PATH signing.mode=certificate\n",
      );
      expect(fs.existsSync(folder)).toBe(false);
    });

    test("a kept configuration that signs is taken and runs, with no line about signing", async () => {
      const files = keptFiles({
        extra: {
          signing: {
            mode: "certificate",
            identityFile: await signingKeyFor("Agency B"),
          },
        },
      });
      const { exitCalls, stderr } = await accept(files, signingToken(), "yes", {
        url: "sftp://sftp.example.org/drop",
        input: inputFile(),
      });
      expect(exitCalls).toEqual([]);
      expect(runExchangeMock).toHaveBeenCalledTimes(1);
      expect(stderr).not.toContain("signs receipts");
      expect(keptConfig(files)["signing"]).toMatchObject({
        mode: "certificate",
        partner_fingerprint: INVITER_FINGERPRINT,
      });
    });

    test("--identity-file turns signing on in the take, names it on the confirmation, and runs", async () => {
      const identityFile = path.join(dir, "signing-identity.json");
      saveSigningIdentity(
        identityFile,
        await generateSigningIdentity("Agency B"),
      );
      const files = keptFiles();
      const { exitCalls, stderr } = await accept(
        files,
        signingToken(),
        "yes",
        { url: "sftp://sftp.example.org/drop", input: inputFile() },
        { "identity-file": identityFile },
      );
      expect(exitCalls).toEqual([]);
      const surface = stderr.slice(0, stderr.indexOf("took this invitation"));
      expect(surface).toContain(
        "  signing.mode: set to certificate, with signing.identity_file " +
          path.basename(identityFile),
      );
      expect(surface).not.toContain("signs receipts");
      expect(runExchangeMock).toHaveBeenCalledTimes(1);
      expect(keptConfig(files)["signing"]).toEqual({
        mode: "certificate",
        partner_fingerprint: INVITER_FINGERPRINT,
        identity_file: path.basename(identityFile),
      });
    });

    test.each([
      { setting: "retention_disposition", webrtc: false, keyFile: false },
      { setting: "retention_disposition", webrtc: false, keyFile: true },
      { setting: "retention_disposition", webrtc: true, keyFile: false },
      { setting: "retention_disposition", webrtc: true, keyFile: true },
      { setting: "connection.server.username", webrtc: false, keyFile: true },
      { setting: "connection.server.host", webrtc: true, keyFile: false },
      { setting: "connection.server.host", webrtc: true, keyFile: true },
    ])(
      "a kept file whose $setting is a placeholder is refused where the acceptance would run it (webrtc: $webrtc, stored key: $keyFile), and nothing is written",
      async ({ setting, webrtc, keyFile }) => {
        const extra: Partial<ExchangeSpec> =
          setting === "retention_disposition"
            ? { retentionDisposition: "REPLACE_WITH_NOTE" }
            : webrtc
              ? {
                  connection: {
                    channel: "webrtc",
                    server: { ...KEPT_SERVER, host: "REPLACE_WITH_HOST" },
                  },
                }
              : {
                  connection: {
                    channel: "sftp",
                    server: {
                      ...KEPT_SERVER,
                      username: "REPLACE_WITH_SSH_USERNAME",
                    },
                  },
                };
        const files = keptFiles({ extra, webrtc, keyFile });
        const input = inputFile();
        const { exitCalls, stderr } = await accept(
          files,
          webrtc
            ? takeToken({
                connectionEndpoint: { channel: "webrtc", ...KEPT_SERVER },
              })
            : takeToken(),
          "yes",
          webrtc ? { input } : { url: "sftp://sftp.example.org/drop", input },
        );
        expect(exitCalls).toEqual([[64]]);
        expect(stderr).toContain(
          setting === "connection.server.username"
            ? "The SFTP username is still REPLACE_WITH_SSH_USERNAME."
            : `still has a REPLACE_WITH_... placeholder as ${setting}.`,
        );
        expect(promptConfirmMock).not.toHaveBeenCalled();
        expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
        expect(runExchangeMock).not.toHaveBeenCalled();
        expect(fs.readFileSync(files.configFile, "utf8")).toBe(files.config);
        expect(fs.existsSync(files.keyFile)).toBe(keyFile);
        if (keyFile) expectUnchanged(files);
      },
    );

    test("a kept credential file holding a placeholder is refused where the acceptance would run it, without its content, and nothing is written", async () => {
      const passwordFile = path.join(dir, "sftp-password");
      fs.writeFileSync(passwordFile, "REPLACE_WITH_SFTP_PASSWORD\n", {
        mode: 0o600,
      });
      const files = keptFiles({
        extra: {
          connection: {
            channel: "sftp",
            server: { ...KEPT_SFTP_SERVER, password: `@${passwordFile}` },
          },
        },
      });
      const { exitCalls, stderr } = await accept(files, takeToken(), "yes", {
        url: "sftp://sftp.example.org/drop",
        input: inputFile(),
      });
      expect(exitCalls).toEqual([[64]]);
      expect(stderr).toContain(
        `config file ${files.configFile} still has a REPLACE_WITH_... ` +
          "placeholder as connection.server.password.",
      );
      expect(stderr).not.toContain("REPLACE_WITH_SFTP_PASSWORD");
      expect(promptConfirmMock).not.toHaveBeenCalled();
      expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
      expect(runExchangeMock).not.toHaveBeenCalled();
      expectUnchanged(files);
    });

    test.each([
      { form: "an online acceptance", webrtc: false, keyFile: false },
      {
        form: "an online acceptance over a stored key",
        webrtc: false,
        keyFile: true,
      },
      { form: "an offline webrtc acceptance", webrtc: true, keyFile: false },
      {
        form: "an offline webrtc acceptance over a stored key",
        webrtc: true,
        keyFile: true,
      },
    ])(
      "$form that would run a kept session-derived file is refused, and nothing is written",
      async ({ webrtc, keyFile }) => {
        const files = keptFiles({
          extra: { signing: { mode: "session-derived" as never } },
          webrtc,
          keyFile,
        });
        const input = inputFile();
        const { exitCalls, stderr } = await accept(
          files,
          webrtc
            ? takeToken({
                connectionEndpoint: { channel: "webrtc", ...KEPT_SERVER },
              })
            : takeToken(),
          "yes",
          webrtc ? { input } : { url: "sftp://sftp.example.org/drop", input },
        );
        expect(exitCalls).toEqual([[64]]);
        expect(stderr).toContain(
          'signing.mode: Invalid option: expected one of "none"|"certificate"',
        );
        expect(promptConfirmMock).not.toHaveBeenCalled();
        expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
        expect(runExchangeMock).not.toHaveBeenCalled();
        expect(fs.readFileSync(files.configFile, "utf8")).toBe(files.config);
        expect(fs.existsSync(files.keyFile)).toBe(keyFile);
        if (keyFile) expectUnchanged(files);
      },
    );

    test.each([
      { identity: "--identity-file names", flag: true, named: true },
      { identity: "the kept file names", flag: false, named: true },
      { identity: "at the default location", flag: false, named: false },
    ])(
      "a first online run signs with the identity $identity",
      async ({ flag, named }) => {
        const identityFile = named
          ? path.join(dir, "signing-identity.json")
          : path.join(dir, "alcove", "alcove-signing-identity.json");
        if (!named) {
          fs.mkdirSync(path.dirname(identityFile), { mode: 0o700 });
          for (const [name, value] of Object.entries(configHomeVariables(dir)))
            vi.stubEnv(name, value);
        }
        saveSigningIdentity(
          identityFile,
          await generateSigningIdentity("Agency B"),
        );
        const files = keptFiles({
          extra: {
            signing: {
              mode: "none",
              ...(named && !flag && { identityFile }),
            },
          },
          keyFile: false,
        });
        runOnlineBootstrapMock.mockResolvedValue({
          outcome: "completed",
          configWriteError: undefined,
        });
        const { exitCalls } = await accept(
          files,
          signingToken(),
          "yes",
          { url: "sftp://sftp.example.org/drop", input: inputFile() },
          flag ? { "identity-file": identityFile } : {},
        );
        expect(exitCalls).toEqual([]);
        expect(
          runOnlineBootstrapMock.mock.calls[0]?.[0].acceptorSigning?.persist,
        ).toMatchObject({ identityFilePath: identityFile });
      },
    );

    test("a first online run whose output folder is a file is refused before the pin or a signing key is written", async () => {
      for (const [name, value] of Object.entries(configHomeVariables(dir)))
        vi.stubEnv(name, value);
      const files = keptFiles({ keyFile: false });
      const output = path.join(dir, "results.csv");
      fs.writeFileSync(output, "");
      const input = inputFile();
      const before = fs.readdirSync(dir).sort();
      const { exitCalls, stderr } = await accept(
        files,
        signingToken(),
        "yes",
        { url: "sftp://sftp.example.org/drop", input, output },
        {},
        "yes",
      );
      expect(promptConfirmMock).toHaveBeenCalledWith(OFFER_QUESTION);
      expect(exitCalls).toEqual([[64]]);
      expect(stderr).toContain("is a file, not a folder");
      expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
      expect(fs.readFileSync(files.configFile, "utf8")).toBe(files.config);
      expect(fs.readdirSync(dir).sort()).toEqual(before);
    });

    test("--identity-file named with a .. through a missing folder is read where it resolves", async () => {
      const identityFile = path.join(dir, "signing-identity.json");
      saveSigningIdentity(
        identityFile,
        await generateSigningIdentity("Agency B"),
      );
      const files = keptFiles();
      const { exitCalls, stderr } = await accept(
        files,
        signingToken(),
        "yes",
        { url: "sftp://sftp.example.org/drop", input: inputFile() },
        {
          "identity-file": `${dir}${path.sep}gone${path.sep}..${path.sep}signing-identity.json`,
        },
      );
      expect(exitCalls).toEqual([]);
      expect(stderr).not.toContain("no signing key file is at");
      expect(runExchangeMock).toHaveBeenCalledTimes(1);
      expect(fs.existsSync(path.join(dir, "gone"))).toBe(false);
    });

    test("a missing --identity-file named through a missing folder is refused naming where it resolves", async () => {
      const files = keptFiles();
      const named = `${dir}${path.sep}gone${path.sep}..${path.sep}absent.json`;
      const { exitCalls, stderr } = await accept(
        files,
        signingToken(),
        "yes",
        { url: "sftp://sftp.example.org/drop", input: inputFile() },
        { "identity-file": named },
      );
      expect(exitCalls).toEqual([[64]]);
      expect(stderr).toContain(
        `no signing key file is at ${named} (which resolves to ` +
          `${path.join(fs.realpathSync(dir), "absent.json")}), the path --identity-file names`,
      );
      expect(runExchangeMock).not.toHaveBeenCalled();
    });

    /**
     * Kept files whose configuration states `signing.identity_file:
     * signing-identity.json` against its own folder, `dir`, with an identity
     * there, and the working directory moved to `dir/elsewhere`; the returned
     * function moves it back.
     */
    async function keptRelativeIdentity(): Promise<{
      files: KeptFiles;
      restore: () => void;
    }> {
      saveSigningIdentity(
        path.join(dir, "signing-identity.json"),
        await generateSigningIdentity("Agency B"),
      );
      const previous = process.cwd();
      process.chdir(dir);
      let files: KeptFiles;
      try {
        files = keptFiles({
          extra: {
            signing: { mode: "none", identityFile: "signing-identity.json" },
          },
        });
      } finally {
        process.chdir(previous);
      }
      const elsewhere = path.join(dir, "elsewhere");
      fs.mkdirSync(elsewhere);
      process.chdir(elsewhere);
      return { files, restore: () => process.chdir(previous) };
    }

    test("--identity-file naming the file the kept configuration states, from another folder, is accepted, and the stated spelling stays", async () => {
      const { files, restore } = await keptRelativeIdentity();
      const token = signingToken();
      let result: Awaited<ReturnType<typeof accept>>;
      try {
        result = await accept(
          files,
          token,
          "yes",
          { url: "sftp://sftp.example.org/drop", input: inputFile() },
          { "identity-file": "../signing-identity.json" },
        );
      } finally {
        restore();
      }
      const { exitCalls, stderr } = result;
      expect(exitCalls).toEqual([]);
      const surface = stderr.slice(0, stderr.indexOf("took this invitation"));
      expect(surface).toContain(
        "  signing.mode: set to certificate, with signing.identity_file signing-identity.json",
      );
      expect(stderr).not.toContain("has no effect");
      expect(runExchangeMock).toHaveBeenCalledTimes(1);
      expect(storedKey(files).sharedSecret).toBe(token.sharedSecret);
      expect(keptConfig(files)["signing"]).toEqual({
        mode: "certificate",
        partner_fingerprint: INVITER_FINGERPRINT,
        identity_file: "signing-identity.json",
      });
    });

    test("--identity-file naming the kept configuration's path as written, from another folder, names another file and has no effect", async () => {
      const { files, restore } = await keptRelativeIdentity();
      saveSigningIdentity(
        path.join(dir, "elsewhere", "signing-identity.json"),
        await generateSigningIdentity("Agency B"),
      );
      let result: Awaited<ReturnType<typeof accept>>;
      try {
        result = await accept(
          files,
          signingToken(),
          "yes",
          { url: "sftp://sftp.example.org/drop", input: inputFile() },
          { "identity-file": "signing-identity.json" },
        );
      } finally {
        restore();
      }
      expect(result.exitCalls).toEqual([]);
      expect(result.stderr).toContain(
        "--identity-file has no effect on this acceptance",
      );
      expect(keptConfig(files)["signing"]).toMatchObject({
        identity_file: "signing-identity.json",
      });
    });

    /**
     * {@link keptRelativeIdentity} with a different identity at the stated
     * name in the working directory, which earlier releases read.
     */
    async function keptConflictingIdentity(): Promise<{
      files: KeptFiles;
      restore: () => void;
    }> {
      const kept = await keptRelativeIdentity();
      saveSigningIdentity(
        path.join(dir, "elsewhere", "signing-identity.json"),
        await generateSigningIdentity("Agency B"),
      );
      return kept;
    }

    const conflictWarning = (files: KeptFiles): string =>
      `signing.identity_file in ${files.configFile} is written ` +
      "signing-identity.json, so this run reads " +
      `${path.join(dir, "signing-identity.json")}, beside the configuration. ` +
      "Earlier releases read " +
      `${path.join(fs.realpathSync(dir), "elsewhere", "signing-identity.json")}, ` +
      "from the working directory.";

    test("--identity-file turning signing on warns of the identity file's two readings before anything is written, and a declined take writes nothing", async () => {
      const { files, restore } = await keptConflictingIdentity();
      let result: Awaited<ReturnType<typeof accept>>;
      try {
        result = await accept(
          files,
          signingToken(),
          "no",
          { url: "sftp://sftp.example.org/drop", input: inputFile() },
          { "identity-file": "../signing-identity.json" },
        );
      } finally {
        restore();
      }
      expect(promptConfirmMock).toHaveBeenCalledOnce();
      expect(result.stderr).toContain(conflictWarning(files));
      expectUnchanged(files);
      expect(saveKeyFileMock).not.toHaveBeenCalled();
      expect(runExchangeMock).not.toHaveBeenCalled();
    });

    test("--identity-file turning signing on warns of the identity file's two readings ahead of the take, and runs", async () => {
      const { files, restore } = await keptConflictingIdentity();
      let result: Awaited<ReturnType<typeof accept>>;
      try {
        result = await accept(
          files,
          signingToken(),
          "yes",
          { url: "sftp://sftp.example.org/drop", input: inputFile() },
          { "identity-file": "../signing-identity.json" },
        );
      } finally {
        restore();
      }
      const { exitCalls, stderr } = result;
      expect(exitCalls).toEqual([]);
      const warnedAt = stderr.indexOf(conflictWarning(files));
      expect(warnedAt).toBeGreaterThanOrEqual(0);
      expect(warnedAt).toBeLessThan(stderr.indexOf("took this invitation"));
      expect(runExchangeMock).toHaveBeenCalledTimes(1);
      expect(keptConfig(files)["signing"]).toMatchObject({
        mode: "certificate",
        identity_file: "signing-identity.json",
      });
    });

    test("a kept run whose credential reference cannot be read stops the take before anything is written", async () => {
      const { files, restore } = await keptConflictingIdentity();
      const doc = YAML.parse(files.config) as {
        connection: { server: Record<string, unknown> };
      };
      doc.connection.server["password"] = "@missing/pw";
      fs.writeFileSync(files.configFile, YAML.stringify(doc));
      files.config = fs.readFileSync(files.configFile, "utf8");
      let result: Awaited<ReturnType<typeof accept>>;
      try {
        result = await accept(
          files,
          signingToken(),
          "yes",
          { url: "sftp://sftp.example.org/drop", input: inputFile() },
          { "identity-file": "../signing-identity.json" },
        );
      } finally {
        restore();
      }
      expect(result.exitCalls).toEqual([[64]]);
      expect(result.stderr).toContain(
        "there is no file at the path given for connection.server.password. " +
          "Check that path, then run again. A relative path starts at " +
          `${pathAsDisplayed(dir)}.`,
      );
      expectUnchanged(files);
      expect(saveKeyFileMock).not.toHaveBeenCalled();
      expect(runExchangeMock).not.toHaveBeenCalled();
    });

    test("the commands to copy quote a configuration and key file path holding a space", async () => {
      const files = keptFiles();
      const folder = path.join(dir, "my files");
      const keyFolder = path.join(dir, "my keys");
      fs.mkdirSync(folder);
      fs.mkdirSync(keyFolder);
      const configFile = path.join(folder, "alcove.yaml");
      const keyFile = path.join(keyFolder, ".alcove.key");
      fs.renameSync(files.configFile, configFile);
      fs.renameSync(files.keyFile, keyFile);
      const { stderr } = await accept(
        { ...files, configFile, keyFile },
        signingToken(),
      );
      expect(stderr).toContain(
        "making your signing key, run:\n" +
          `  alcove config set --config-file=${pathAsShellWord(configFile)} ` +
          "signing.mode=certificate\n" +
          `  alcove exchange --config-file=${pathAsShellWord(configFile)} ` +
          `--key-file=${pathAsShellWord(keyFile)} INPUT_FILE`,
      );
    });

    test("an invitation stating no fingerprint runs from a kept configuration that does not sign", async () => {
      const files = keptFiles();
      const { exitCalls, stderr } = await accept(files, takeToken(), "yes", {
        url: "sftp://sftp.example.org/drop",
        input: inputFile(),
      });
      expect(exitCalls).toEqual([]);
      expect(runExchangeMock).toHaveBeenCalledTimes(1);
      expect(stderr).not.toContain("signs receipts");
    });
  });
});

describe("a re-invite after a completed run, into a kept configuration whose payload the run or the first acceptance left unstated", () => {
  const PROGRAM: Metadata[number] = {
    name: "program",
    type: "other",
    role: "payload",
    isPayload: true,
  };
  const columns = inferMetadata(LINKAGE_COLUMNS, []);

  /**
   * The configuration a first acceptance writes for an inviter whose terms
   * state `inviterPayload`, and the invitation that inviter makes once both
   * parties' terms went through a completed run, which fills each unset
   * `payload.receive`.
   */
  function afterCompletedRun(params: {
    metadata: Metadata | undefined;
    inviterPayload: Payload | undefined;
    webrtc: boolean;
  }): { files: KeptFiles; token: InvitationToken } {
    const { metadata, inviterPayload, webrtc } = params;
    const inviter: LinkageTerms = {
      ...sampleTerms("Inviter Org"),
      ...(inviterPayload !== undefined && { payload: inviterPayload }),
    };
    const acceptor = deriveAcceptedLinkageTerms(inviter, "Agency B");
    const sent = termsStatingDeclaredPayloadSend(acceptor, metadata ?? []);
    return {
      files: keptFiles({
        webrtc,
        extra: {
          linkageTerms: termsResolvingPayloadReceive(acceptor, inviter),
          ...(metadata !== undefined && { metadata }),
        },
      }),
      token: takeToken({
        linkageTerms: termsResolvingPayloadReceive(inviter, sent),
        ...(webrtc && {
          connectionEndpoint: { channel: "webrtc", ...KEPT_SERVER },
        }),
      }),
    };
  }

  describe.each([{ webrtc: false }, { webrtc: true }])(
    "webrtc: $webrtc",
    ({ webrtc }) => {
      test.each<{
        name: string;
        metadata: Metadata | undefined;
        inviterPayload: Payload | undefined;
      }>([
        {
          name: "neither party sends a column",
          metadata: columns,
          inviterPayload: { send: [] },
        },
        {
          name: "neither sends one, the configuration holding no metadata",
          metadata: undefined,
          inviterPayload: { send: [] },
        },
        {
          name: "this party's metadata sends one",
          metadata: [...columns, PROGRAM],
          inviterPayload: { send: [{ name: "county" }] },
        },
        {
          name: "the inviter's configuration states no payload",
          metadata: columns,
          inviterPayload: undefined,
        },
      ])(
        "is taken where $name, and leaves the terms as they were",
        async ({ metadata, inviterPayload }) => {
          const { files, token } = afterCompletedRun({
            metadata,
            inviterPayload,
            webrtc,
          });
          const { exitCalls, stderr } = await accept(files, token);
          expect(exitCalls, stderr).toEqual([]);
          expect(promptConfirmMock).toHaveBeenCalledWith(TAKE_QUESTION);
          expect(storedKey(files).sharedSecret).toBe(token.sharedSecret);
          expect(keptConfig(files)).toEqual({
            ...(YAML.parse(files.config) as Record<string, unknown>),
            expected_partner_deduplicate: false,
          });
        },
      );
    },
  );

  test.each([
    { cleaning: "stated", standardization: true },
    { cleaning: "unstated", standardization: false },
  ])(
    "a run takes the column its metadata does not name from the input, writing none of it: cleaning $cleaning",
    async ({ standardization }) => {
      const stated = columns.filter(({ name }) => name !== "dob");
      const files = keptFiles({
        extra: {
          metadata: stated,
          ...(standardization && {
            standardization: getDefaultStandardization(
              stated,
              sampleTerms("Agency B"),
            ),
          }),
        },
      });
      const input = path.join(dir, "input.csv");
      fs.writeFileSync(
        input,
        `${LINKAGE_COLUMNS.join(",")}\n` +
          `${LINKAGE_COLUMNS.map(fillerValue).join(",")}\n`,
      );
      const { exitCalls, stderr } = await accept(files, takeToken(), "yes", {
        url: "sftp://sftp.example.org/drop",
        input,
      });
      expect(exitCalls, stderr).toEqual([]);
      expect(runExchangeMock).toHaveBeenCalledTimes(1);
      expect(stderr).toMatch(/matched on.*: .*date of birth \(dob\)/i);
      const { metadata, standardization: cleaning } = YAML.parse(
        files.config,
      ) as Record<string, unknown>;
      expect(keptConfig(files)).toMatchObject({ metadata });
      expect(keptConfig(files).standardization).toEqual(cleaning);
    },
  );

  describe("a kept configuration whose stated payload.send differs from what its metadata sends", () => {
    const stale = (webrtc = false) =>
      keptFiles({
        webrtc,
        extra: {
          linkageTerms: {
            ...sampleTerms("Agency B"),
            payload: { send: [{ name: "county" }], receive: [] },
          },
          metadata: [...columns, PROGRAM],
        },
      });
    const asking = (name: string) =>
      takeToken({
        linkageTerms: {
          ...sampleTerms("Inviter Org"),
          payload: { send: [], receive: [{ name }] },
        },
      });

    test("is taken where the invitation asks for the stated column, and an acceptance that would run stops for it", async () => {
      const files = stale();
      const input = path.join(dir, "input.csv");
      fs.writeFileSync(
        input,
        `${LINKAGE_COLUMNS.join(",")},county,program\n` +
          `${LINKAGE_COLUMNS.map(fillerValue).join(",")},a,b\n`,
      );
      const token = asking("county");
      const { exitCalls, stderr } = await accept(files, token, "yes", {
        url: "sftp://sftp.example.org/drop",
        input,
      });
      expect(exitCalls, stderr).toEqual([]);
      expect(stderr).toContain(
        " does not send these:\n" +
          "  - county\n" +
          "If you agreed to send it, add the lines in " +
          `${proposedColumnsPath(files.configFile)} to ${files.configFile}, ` +
          "each part " +
          "where its note says. Your partner's run also refuses a column it does not request, and that configuration " +
          "sends these:\n" +
          "  - program\n" +
          "Set is_payload: false on each of these, then run 'alcove " +
          "exchange' with your input file at the agreed time.",
      );
      expect(storedKey(files).sharedSecret).toBe(token.sharedSecret);
      expect(runExchangeMock).not.toHaveBeenCalled();
    });

    test("is taken without a run, naming every column to correct", async () => {
      const files = stale();
      const { exitCalls, stderr } = await accept(files, asking("county"));
      expect(exitCalls, stderr).toEqual([]);
      expect(stderr).toContain(
        " does not send:\n  - county\nIf you agreed to send it, run 'alcove " +
          "exchange' with your input file. Before it connects, that run " +
          "writes the lines to add, then goes on without waiting: stop it, " +
          "add the lines, and run it again. Your partner's run refuses an " +
          "exchange that does not send the columns it requests. Your " +
          "partner's run also refuses a column " +
          "it does not request, and that configuration sends these:\n" +
          "  - program\nSet is_payload: false on each of these before you " +
          "run it again.\n",
      );
    });

    test("names no column to stop sending where the metadata sends only requested ones", async () => {
      const edited = keptFiles({
        extra: {
          linkageTerms: {
            ...sampleTerms("Agency B"),
            payload: { send: [{ name: "county" }], receive: [] },
          },
          metadata: columns,
        },
      });
      const after = await accept(edited, asking("county"));
      expect(after.exitCalls, after.stderr).toEqual([]);
      expect(after.stderr).toContain(" does not send:\n  - county\n");
      expect(after.stderr).not.toContain("is_payload: false");
    });
  });

  test("declined, it writes nothing", async () => {
    const { files, token } = afterCompletedRun({
      metadata: columns,
      inviterPayload: { send: [] },
      webrtc: false,
    });
    await accept(files, token, "no");
    expect(promptConfirmMock).toHaveBeenCalledWith(TAKE_QUESTION);
    expectUnchanged(files);
  });

  test.each<{
    name: string;
    kept: Payload | undefined;
    metadata: Metadata | undefined;
    invitation: Payload;
    line: string;
  }>([
    {
      name: "asks for a column the metadata does not send",
      kept: { receive: [] },
      metadata: columns,
      invitation: { send: [], receive: [{ name: "program" }] },
      line: 'existing send=[] vs required send=["program"]',
    },
    {
      name: "asks for a column more than the metadata sends",
      kept: { receive: [] },
      metadata: [...columns, PROGRAM],
      invitation: {
        send: [],
        receive: [{ name: "program" }, { name: "county" }],
      },
      line: 'existing send=["program"] vs required send=["program","county"]',
    },
    {
      name: "asks for none where the metadata sends one",
      kept: { receive: [] },
      metadata: [...columns, PROGRAM],
      invitation: { send: [], receive: [] },
      line: 'existing send=["program"] vs required send=[]',
    },
    {
      name: "asks for a column where the configuration holds no metadata",
      kept: { receive: [] },
      metadata: undefined,
      invitation: { send: [], receive: [{ name: "program" }] },
      line: 'existing send=(unset) vs required send=["program"]',
    },
    {
      name: "asks for other columns than a stated send, the metadata sending none",
      kept: { send: [{ name: "county" }], receive: [] },
      metadata: columns,
      invitation: { send: [], receive: [{ name: "program" }] },
      line: 'existing send=[] vs required send=["program"]',
    },
    {
      name: "asks for neither the stated column nor the one the metadata sends",
      kept: { send: [{ name: "county" }], receive: [] },
      metadata: [...columns, PROGRAM],
      invitation: { send: [], receive: [{ name: "town" }] },
      line: 'existing send=["program"] vs required send=["town"]',
    },
    {
      name: "asks for other columns than a stated send, the configuration holding no metadata",
      kept: { send: [{ name: "county" }], receive: [] },
      metadata: undefined,
      invitation: { send: [], receive: [{ name: "program" }] },
      line: 'existing send=["county"] vs required send=["program"]',
    },
    {
      name: "states no columns where the configuration holds the partner to one",
      kept: { send: [], receive: [{ name: "county" }] },
      metadata: columns,
      invitation: { receive: [] },
      line: 'existing receive=["county"] vs required receive=(unset)',
    },
    {
      name: "states an empty list where the configuration states no payload",
      kept: undefined,
      metadata: columns,
      invitation: { send: [] },
      line: "existing receive=(unset) vs required receive=[]",
    },
    {
      name: "requests nothing and sends other columns than the configuration records, where the metadata sends one",
      kept: { receive: [{ name: "county" }] },
      metadata: [...columns, PROGRAM],
      invitation: { send: [{ name: "town" }] },
      line: 'existing receive=["county"] vs required receive=["town"]',
    },
    {
      name: "asks for exactly what the metadata sends and sends other columns than the configuration records",
      kept: { receive: [{ name: "county" }] },
      metadata: [...columns, PROGRAM],
      invitation: { send: [{ name: "town" }], receive: [{ name: "program" }] },
      line: 'existing receive=["county"] vs required receive=["town"]',
    },
    {
      name: "sends a column the configuration records none of",
      kept: { receive: [] },
      metadata: columns,
      invitation: { send: [{ name: "county" }], receive: [] },
      line: 'existing receive=[] vs required receive=["county"]',
    },
  ])(
    "is refused, writing nothing, where it $name",
    async ({ kept, metadata, invitation, line }) => {
      const files = keptFiles({
        extra: {
          linkageTerms: {
            ...sampleTerms("Agency B"),
            ...(kept !== undefined && { payload: kept }),
          },
          ...(metadata !== undefined && { metadata }),
        },
      });
      const { exitCalls, stderr } = await accept(
        files,
        takeToken({
          linkageTerms: { ...sampleTerms("Inviter Org"), payload: invitation },
        }),
      );
      expect(exitCalls).toEqual([[64]]);
      expect(stderr).toMatch(/^ {2}- payload: (.*)$/m);
      expect(/^ {2}- payload: (.*)$/m.exec(stderr)?.[1]).toBe(line);
      expect(promptConfirmMock).not.toHaveBeenCalled();
      expectUnchanged(files);
    },
  );
});

describe("alcove accept over a kept configuration every run would refuse", () => {
  const URL_FORM = "sftp://sftp.example.org/drop";
  const FORMS = [
    {
      form: "offline",
      runs: false,
      webrtc: false,
      url: undefined,
      input: false,
      flags: {},
    },
    {
      form: "offline webrtc, run",
      runs: true,
      webrtc: true,
      url: undefined,
      input: true,
      flags: {},
    },
    {
      form: "offline webrtc, --no-run",
      runs: false,
      webrtc: true,
      url: undefined,
      input: true,
      flags: { run: false },
    },
    {
      form: "URL, run",
      runs: true,
      webrtc: false,
      url: URL_FORM,
      input: true,
      flags: {},
    },
    {
      form: "URL, --no-run",
      runs: false,
      webrtc: false,
      url: URL_FORM,
      input: true,
      flags: { run: false },
    },
  ].flatMap((form) => [
    { ...form, stored: "no key stored", keyFile: false },
    { ...form, stored: "a key stored", keyFile: true },
  ]);
  type Form = (typeof FORMS)[number];
  const RUN_FORMS = FORMS.filter(({ runs }) => runs);
  const FILES_ONLY_FORMS = FORMS.filter(({ runs }) => !runs);

  const RECEIVES: LinkageTerms["output"] = {
    expectsOutput: true,
    shareWithPartner: false,
  };
  const SHARES: LinkageTerms["output"] = {
    expectsOutput: false,
    shareWithPartner: true,
  };

  function acceptAs(
    {
      webrtc,
      url,
      input,
      flags,
    }: Omit<Form, "flags"> & {
      flags: Record<string, unknown>;
    },
    files: KeptFiles,
    inviterTerms: Partial<LinkageTerms> = {},
    invitation: Partial<InvitationToken> = {},
    output?: string,
  ): ReturnType<typeof accept> {
    const csv = path.join(dir, "input.csv");
    fs.writeFileSync(
      csv,
      `${LINKAGE_COLUMNS.join(",")},county,program\n` +
        "JOHN,SMITH,1990-01-15,531247869,Kent,housing\n",
    );
    const token = takeToken(
      webrtc
        ? {
            connectionEndpoint: { channel: "webrtc", ...KEPT_SERVER },
            ...invitation,
          }
        : invitation,
    );
    runOnlineBootstrapMock.mockResolvedValue({
      outcome: "completed",
      configWriteError: undefined,
    });
    return accept(
      files,
      { ...token, linkageTerms: { ...token.linkageTerms, ...inviterTerms } },
      "yes",
      input
        ? {
            ...(url !== undefined && { url }),
            input: csv,
            ...(output !== undefined && { output }),
          }
        : undefined,
      flags,
    );
  }

  function expectNothingWrittenOrAsked(files: KeptFiles): void {
    expect(promptConfirmMock).not.toHaveBeenCalled();
    expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
    expect(runExchangeMock).not.toHaveBeenCalled();
    expect(fs.readFileSync(files.configFile, "utf8")).toBe(files.config);
    if (files.key === undefined)
      expect(fs.existsSync(files.keyFile)).toBe(false);
    else expectUnchanged(files);
  }

  /** The acceptance asked once, ran nothing, changed no linkage terms, and
   * stored the invitation's secret. */
  function expectFilesOnlyAccept(files: KeptFiles): void {
    expect(promptConfirmMock).toHaveBeenCalledTimes(1);
    expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
    expect(runExchangeMock).not.toHaveBeenCalled();
    expect(keptConfig(files)["linkage_terms"]).toEqual(
      (YAML.parse(files.config) as Record<string, unknown>)["linkage_terms"],
    );
    expect(storedKey(files).invitationVerifier).toBeDefined();
    expect(fs.readFileSync(files.keyFile, "utf8")).not.toBe(files.key);
  }

  test.each(FORMS)(
    "$form, $stored: a kept output that mirrors the invitation's is accepted",
    async (form) => {
      const files = keptFiles({
        extra: {
          linkageTerms: { ...sampleTerms("Agency B"), output: SHARES },
        },
        webrtc: form.webrtc,
        keyFile: form.keyFile,
      });
      const { exitCalls, stderr } = await acceptAs(form, files, {
        output: RECEIVES,
      });
      expect(exitCalls, stderr).toEqual([]);
      expect(promptConfirmMock).toHaveBeenCalledTimes(1);
    },
  );

  test.each(FILES_ONLY_FORMS)(
    "$form, $stored: a kept output that conflicts is accepted with a warning naming the edit, before the question and after the files",
    async (form) => {
      const files = keptFiles({
        extra: {
          linkageTerms: { ...sampleTerms("Agency B"), output: RECEIVES },
        },
        webrtc: form.webrtc,
        keyFile: form.keyFile,
      });
      const { exitCalls, stderr } = await acceptAs(form, files, {
        output: RECEIVES,
      });
      expect(exitCalls, stderr).toEqual([]);
      const warning =
        `the configuration at ${files.configFile} and this ` +
        "invitation do not agree on who gets the result, so every exchange " +
        "from this file would be refused. Before you run 'alcove exchange', " +
        "change each setting below in the file to the value required:\n" +
        "  - linkage_terms.output.expects_output: existing true vs required " +
        "false\n" +
        "  - linkage_terms.output.share_with_partner: existing false vs " +
        "required true";
      expect(stderr.split(warning)).toHaveLength(3);
      expect(stderr).not.toContain("matches the invitation");
      expectFilesOnlyAccept(files);
    },
  );

  test.each(RUN_FORMS)(
    "$form, $stored: a kept output that conflicts is refused, naming the file, both values and the edit",
    async (form) => {
      const files = keptFiles({
        extra: {
          linkageTerms: { ...sampleTerms("Agency B"), output: RECEIVES },
        },
        webrtc: form.webrtc,
        keyFile: form.keyFile,
      });
      const { exitCalls, stderr } = await acceptAs(form, files, {
        output: RECEIVES,
      });
      expect(exitCalls).toEqual([[64]]);
      expect(stderr).toContain(
        `the configuration file at ${files.configFile} disagrees with the ` +
          "invitation. They do not agree on who gets the result, so every " +
          "exchange from this file would be refused.",
      );
      expect(stderr).toContain(
        "change each setting below in the file to the value required, then " +
          `retry with ${form.url === undefined ? "the same invitation" : "the same URL and invitation"}.`,
      );
      expect(stderr).toContain(
        "  - linkage_terms.output.expects_output: existing true vs required " +
          "false\n" +
          "  - linkage_terms.output.share_with_partner: existing false vs " +
          "required true",
      );
      expect(stderr.includes("This invitation is not taken into it")).toBe(
        form.keyFile,
      );
      expectNothingWrittenOrAsked(files);
    },
  );

  describe("a kept configuration whose metadata sends other columns than its payload.send lists", () => {
    const PROGRAM = [{ name: "program" }];
    const COUNTY = [{ name: "county" }];
    const sending = (names: Payload["send"]): Metadata => [
      ...inferMetadata(LINKAGE_COLUMNS, []),
      ...(names ?? []).map(({ name }) => ({
        name,
        type: "other" as const,
        role: "payload" as const,
        isPayload: true,
      })),
    ];
    const keptSending = (
      form: Form,
      send: Payload["send"],
      metadata: Metadata | undefined,
    ): KeptFiles =>
      keptFiles({
        extra: {
          linkageTerms: {
            ...sampleTerms("Agency B"),
            payload: { send, receive: [] },
          },
          ...(metadata !== undefined && { metadata }),
        },
        webrtc: form.webrtc,
        keyFile: form.keyFile,
      });

    test.each(
      FORMS.flatMap((form) => [
        {
          ...form,
          name: "one of the two columns it sends",
          send: PROGRAM,
          sent: [...PROGRAM, ...COUNTY],
          line: 'send=["program","county"] vs required send=["program"]',
        },
        {
          ...form,
          name: "none, where it sends one",
          send: [],
          sent: PROGRAM,
          line: 'send=["program"] vs required send=[]',
        },
      ]),
    )(
      "$form, $stored: refuses an invitation asking for the listed columns, $name, naming the metadata as the edit",
      async ({ name: _name, send, sent, line, ...form }) => {
        const files = keptSending(form, send, sending(sent));
        const { exitCalls, stderr } = await acceptAs(form, files, {
          payload: { send: [], receive: send },
        });
        expect(exitCalls).toEqual([[64]]);
        expect(stderr).toContain(`  - payload: existing ${line}\n`);
        expect(stderr).toContain(
          `${form.keyFile ? "resolve" : "Resolve"} the differences below`,
        );
        expect(stderr).toContain(
          "Set the file's metadata (is_payload) to send exactly the required " +
            "columns",
        );
        expectNothingWrittenOrAsked(files);

        const edited = keptSending(form, send, sending(send));
        const after = await acceptAs(form, edited, {
          payload: { send: [], receive: send },
        });
        expect(after.exitCalls, after.stderr).toEqual([]);
      },
    );

    test.each(
      FORMS.flatMap((form) => [
        { ...form, name: "another column", send: COUNTY, sent: PROGRAM },
        { ...form, name: "no column", send: [], sent: PROGRAM },
        {
          ...form,
          name: "a column more",
          send: [...PROGRAM, ...COUNTY],
          sent: PROGRAM,
        },
        { ...form, name: "a column it does not send", send: COUNTY, sent: [] },
        {
          ...form,
          name: "a column, with no metadata",
          send: COUNTY,
          sent: undefined,
        },
      ]),
    )(
      "$form, $stored: takes an invitation asking for what the metadata sends, the list naming $name",
      async ({ name: _name, send, sent, ...form }) => {
        const files = keptSending(
          form,
          send,
          sent === undefined ? undefined : sending(sent),
        );
        const { exitCalls, stderr } = await acceptAs(form, files, {
          payload: { send: [], receive: sent ?? [] },
        });
        expect(exitCalls, stderr).toEqual([]);
        expect(promptConfirmMock).toHaveBeenCalledTimes(1);
        expect(stderr).not.toContain("does not send");
        expect(
          runExchangeMock.mock.calls.length +
            runOnlineBootstrapMock.mock.calls.length,
        ).toBe(form.runs ? 1 : 0);
        expect(keptConfig(files)["linkage_terms"]).toEqual(
          (YAML.parse(files.config) as Record<string, unknown>)[
            "linkage_terms"
          ],
        );
      },
    );

    test.each(FORMS)(
      "$form, $stored: refuses an invitation requesting no list where only the listed columns differ, naming the list as the edit",
      async (form) => {
        const files = keptSending(form, PROGRAM, sending(PROGRAM));
        const inviterTerms = { payload: { send: [] } };
        const { exitCalls, stderr } = await acceptAs(form, files, inviterTerms);
        expect(exitCalls).toEqual([[64]]);
        expect(stderr).toContain(
          "Remove linkage_terms.payload.send from the file",
        );
        expectNothingWrittenOrAsked(files);

        const edited = keptSending(form, undefined, sending(PROGRAM));
        const after = await acceptAs(form, edited, inviterTerms);
        expect(after.exitCalls, after.stderr).toEqual([]);
      },
    );
  });

  describe("the step a refusal over the columns sent gives clears it", () => {
    const METADATA_STEP =
      "Set the file's metadata (is_payload) to send exactly the required " +
      "columns: linkage_terms.payload.send does not decide which are sent.";
    const NONE_STEP =
      "Set the file's metadata (is_payload) to send no column: a count-only " +
      "exchange sends no data columns.";
    const LIST_STEP =
      "Remove linkage_terms.payload.send from the file: an exchange does not " +
      "need it.";
    // The refusals of count-only terms made outside the comparison, each naming
    // an edit to the columns sent.
    const COUNT_ONLY_METADATA_REFUSAL =
      "Clear the payload marking on those columns";
    const COUNT_ONLY_LIST_REFUSAL =
      "Remove the payload send and receive columns";

    interface Pair {
      kept: string | undefined;
      /** The columns the metadata sends; undefined for no metadata block. */
      sent: string | undefined;
      asked: string | undefined;
      output: string;
      keptOutput: LinkageTerms["output"];
      inviterOutput: LinkageTerms["output"];
      /** Where the two sides' algorithms differ. */
      algorithms?: Record<"kept" | "invited", LinkageTerms["algorithm"]>;
    }
    // A count-only exchange takes one linkage key.
    const ONE_KEY = sampleTerms("Agency B").linkageKeys.slice(0, 1);
    const columnsOf = (letters: string): Array<{ name: string }> =>
      [...letters].map((letter) => ({
        name: letter === "p" ? "program" : "county",
      }));
    const metadataSending = (names: Array<{ name: string }>): Metadata => [
      ...inferMetadata(LINKAGE_COLUMNS, []),
      ...["program", "county"].map((name) => ({
        name,
        type: "other" as const,
        role: "payload" as const,
        isPayload: names.some((sent) => sent.name === name),
      })),
    ];
    const keptSpec = ({ kept, sent, keptOutput, algorithms }: Pair) => ({
      linkageTerms: {
        ...sampleTerms("Agency B"),
        ...(algorithms !== undefined && {
          algorithm: algorithms.kept,
          linkageKeys: ONE_KEY,
        }),
        output: keptOutput,
        payload: {
          ...(kept !== undefined && { send: columnsOf(kept) }),
          receive: [],
        },
      },
      ...(sent !== undefined && {
        metadata: metadataSending(columnsOf(sent)),
      }),
    });
    const inviterTerms = ({ asked, inviterOutput, algorithms }: Pair) => ({
      ...(algorithms !== undefined && {
        algorithm: algorithms.invited,
        linkageKeys: ONE_KEY,
      }),
      output: inviterOutput,
      payload: {
        send: [],
        ...(asked !== undefined && { receive: columnsOf(asked) }),
      },
    });

    const BOTH = sampleTerms("Agency B").output;
    const LISTS = [undefined, "", "p", "c", "pc", "cp"];
    // A party that receives no result cannot ask for columns, and count-only
    // terms list none.
    const refused = [
      {
        output: "both receive",
        keptOutput: BOTH,
        inviterOutput: BOTH,
        asks: LISTS,
      },
      {
        output: "the inviter receives none",
        keptOutput: RECEIVES,
        inviterOutput: SHARES,
        asks: [undefined, ""],
      },
      {
        output: "the inviter receives none, the configuration sharing",
        keptOutput: BOTH,
        inviterOutput: SHARES,
        asks: [undefined, ""],
      },
      {
        output: "count-only against a configuration that is not",
        keptOutput: BOTH,
        inviterOutput: BOTH,
        asks: [undefined, ""],
        algorithms: { kept: "psi", invited: "psi-c" } as const,
      },
      {
        output: "not count-only against a configuration that is",
        keptOutput: BOTH,
        inviterOutput: BOTH,
        lists: [undefined, ""],
        asks: LISTS,
        algorithms: { kept: "psi-c", invited: "psi" } as const,
      },
    ]
      .flatMap(({ asks, lists = LISTS, ...output }) =>
        lists.flatMap((kept) =>
          [undefined, "", "p", "pc"].flatMap((sent) =>
            asks.map((asked): Pair => ({ ...output, kept, sent, asked })),
          ),
        ),
      )
      .filter((pair) => {
        const { linkageTerms, metadata } = keptSpec(pair);
        return (
          diffLinkageTerms(
            linkageTerms,
            deriveAcceptedLinkageTerms(
              { ...sampleTerms("Inviter Org"), ...inviterTerms(pair) },
              "Agency B",
            ),
            metadata,
          ).conflicts.length > 0
        );
      });

    test("the table holds refused pairs under each output", () => {
      const count = (named: string) =>
        refused.filter(({ output }) => output === named).length;
      expect({
        bothReceive: count("both receive"),
        inviterReceivesNone: count("the inviter receives none"),
        configurationShares: count(
          "the inviter receives none, the configuration sharing",
        ),
        toCountOnly: count("count-only against a configuration that is not"),
        fromCountOnly: count("not count-only against a configuration that is"),
      }).toEqual({
        bothReceive: 101,
        inviterReceivesNone: 36,
        configurationShares: 36,
        toCountOnly: 48,
        fromCountOnly: 48,
      });
    });

    const acceptPair = (
      pair: Pair,
    ): { files: KeptFiles; accepted: ReturnType<typeof accept> } => {
      const files = keptFiles({ extra: keptSpec(pair) });
      const token = takeToken();
      return {
        files,
        accepted: accept(files, {
          ...token,
          linkageTerms: { ...token.linkageTerms, ...inviterTerms(pair) },
        }),
      };
    };

    test.each(refused)(
      "$output: listed $kept, sent $sent, asked for $asked",
      async (pair) => {
        const refusedStep = async (refusedPair: Pair) => {
          const { files, accepted } = acceptPair(refusedPair);
          const { exitCalls, stderr } = await accepted;
          expect(exitCalls).toEqual([[64]]);
          expectNothingWrittenOrAsked(files);
          expect(stderr).not.toMatch(/\S {2,}\S/);
          return {
            stderr,
            editsMetadata:
              stderr.includes(METADATA_STEP) || stderr.includes(NONE_STEP),
            removesList: stderr.includes(LIST_STEP),
          };
        };
        const expectTaken = async (edited: Pair) => {
          const { files, accepted } = acceptPair(edited);
          const { exitCalls, stderr } = await accepted;
          expect(exitCalls, stderr).toEqual([]);
          expect(storedKey(files).invitationVerifier).toBeDefined();
          expect(fs.readFileSync(files.keyFile, "utf8")).not.toBe(files.key);
        };

        let current = pair;
        let step = await refusedStep(current);
        if (pair.algorithms !== undefined) {
          const { kept, invited } = pair.algorithms;
          expect(step.stderr).toContain(
            `  - algorithm: existing "${kept}" vs required "${invited}"`,
          );
          current = { ...pair, algorithms: { kept: invited, invited } };
          if (!step.editsMetadata && !step.removesList) {
            const { exitCalls } = await acceptPair(current).accepted;
            if (exitCalls.length === 0) return expectTaken(current);
            step = await refusedStep(current);
            step.editsMetadata ||= step.stderr.includes(
              COUNT_ONLY_METADATA_REFUSAL,
            );
            step.removesList ||= step.stderr.includes(COUNT_ONLY_LIST_REFUSAL);
          }
        }
        const { stderr, editsMetadata, removesList } = step;
        expect(editsMetadata || removesList, stderr).toBe(true);
        await expectTaken({
          ...current,
          ...(editsMetadata && { sent: current.asked ?? "" }),
          ...(removesList && { kept: undefined }),
        });
        // Neither step is given where the other alone clears the refusal.
        if (!editsMetadata || !removesList) return;
        for (const one of [
          { ...current, sent: current.asked ?? "" },
          { ...current, kept: undefined },
        ])
          expect((await acceptPair(one).accepted).exitCalls).toEqual([[64]]);
      },
    );
  });

  test("a kept output that conflicts beside another term is listed with it", async () => {
    const files = keptFiles({
      extra: {
        linkageTerms: {
          ...sampleTerms("Agency B"),
          linkageStrategy: "single-pass",
          output: RECEIVES,
        },
      },
      keyFile: false,
    });
    const { exitCalls, stderr } = await accept(files, takeToken());
    expect(exitCalls).toEqual([[64]]);
    expect(stderr).toContain("  - linkage_strategy: existing");
    expect(stderr).toContain(
      "  - linkage_terms.output.share_with_partner: existing false vs " +
        "required true",
    );
    expectNothingWrittenOrAsked(files);
  });

  test("a kept deduplicate the required output cannot hold is listed with it beside another term", async () => {
    const files = keptFiles({
      extra: {
        linkageTerms: {
          ...sampleTerms("Agency B"),
          linkageKeys: sampleTerms("Agency B").linkageKeys.slice(1),
          output: RECEIVES,
          deduplicate: true,
        },
      },
      keyFile: false,
    });
    const token = takeToken();
    const { exitCalls, stderr } = await accept(files, {
      ...token,
      linkageTerms: { ...token.linkageTerms, output: RECEIVES },
    });
    expect(exitCalls).toEqual([[64]]);
    expect(stderr).toContain("  - linkage_keys: existing");
    expect(stderr).toContain(
      "  - linkage_terms.output.expects_output: existing true vs required " +
        "false",
    );
    expect(stderr).toContain(
      "  - linkage_terms.deduplicate: existing true vs required false",
    );
    expectNothingWrittenOrAsked(files);
  });

  // With no key stored the acceptance rewrites the record itself, so files
  // alone are written with a warning over the output.
  test.each(FORMS.filter(({ runs, keyFile }) => runs || keyFile))(
    "$form, $stored: a conflicting output and partner deduplicate are both named, and editing both is accepted",
    async (form) => {
      const kept = (
        output: LinkageTerms["output"],
        expectedPartnerDeduplicate: boolean,
      ): KeptFiles =>
        keptFiles({
          extra: {
            linkageTerms: { ...sampleTerms("Agency B"), output },
            expectedPartnerDeduplicate,
          },
          webrtc: form.webrtc,
          keyFile: form.keyFile,
        });
      const files = kept(RECEIVES, true);
      const { exitCalls, stderr } = await acceptAs(form, files, {
        output: RECEIVES,
      });
      expect(exitCalls).toEqual([[64]]);
      expect(stderr).toContain(
        "change each setting below in the file to the value required, then " +
          "retry with ",
      );
      expect(stderr).toContain(
        "  - linkage_terms.output.share_with_partner: existing false vs " +
          "required true",
      );
      // Without a stored key the acceptance rewrites the record itself.
      expect(
        stderr.includes(
          "  - expected_partner_deduplicate: existing true vs required false",
        ),
      ).toBe(form.keyFile);
      expectNothingWrittenOrAsked(files);

      const edited = await acceptAs(form, kept(SHARES, false), {
        output: RECEIVES,
      });
      expect(edited.exitCalls, edited.stderr).toEqual([]);
    },
  );

  const BASE = sampleTerms("Agency B");
  const AGREEMENT = { reference: "DSA-1", expirationDate: "2999-01-01" };

  test.each<{ field: string; kept: Partial<LinkageTerms> }>([
    { field: "algorithm", kept: { algorithm: "psi-c" } },
    { field: "linkage_strategy", kept: { linkageStrategy: "single-pass" } },
    {
      field: "linkage_fields",
      kept: {
        linkageFields: [
          ...BASE.linkageFields,
          { name: "extra_field", type: "phone_number" },
        ],
      },
    },
    { field: "linkage_keys", kept: { linkageKeys: BASE.linkageKeys.slice(1) } },
    { field: "legal_agreement", kept: { legalAgreement: AGREEMENT } },
    { field: "payload", kept: { payload: { send: [{ name: "notes" }] } } },
  ])(
    "a take states a $field difference once, beside the partner deduplicate",
    async ({ field, kept }) => {
      const files = keptFiles({
        extra: {
          linkageTerms: { ...BASE, ...kept },
          expectedPartnerDeduplicate: true,
        },
      });
      const { exitCalls, stderr } = await accept(files, {
        ...takeToken(),
        ...(field === "payload" && {
          linkageTerms: {
            ...sampleTerms("Inviter Org"),
            payload: { receive: [{ name: "other" }] },
          },
        }),
      });
      expect(exitCalls).toEqual([[64]]);
      const lines = stderr
        .split("\n")
        .filter((line) => line.startsWith("  - "));
      expect(lines, stderr).toEqual([
        expect.stringContaining(`  - ${field}: existing`),
        "  - expected_partner_deduplicate: existing true vs required false",
      ]);
      expectUnchanged(files);
    },
  );

  const EXPIRED = { reference: "DSA-1", expirationDate: "2000-01-01" };

  const ANOTHER_REFERENCE = {
    keptTerms: "name another reference",
    kept: { legalAgreement: { ...EXPIRED, reference: "DSA-2" } },
  };

  test.each([
    ...RUN_FORMS.flatMap((form) =>
      [
        { keptTerms: "match it", kept: { legalAgreement: EXPIRED } },
        ANOTHER_REFERENCE,
        {
          keptTerms: "conflict over the output",
          kept: { legalAgreement: EXPIRED, output: RECEIVES },
        },
      ].map((terms) => ({ ...form, ...terms })),
    ),
    ...FILES_ONLY_FORMS.map((form) => ({ ...form, ...ANOTHER_REFERENCE })),
  ])(
    "$form, $stored: an invitation whose agreement has expired is refused where the kept terms $keptTerms",
    async (form) => {
      const files = keptFiles({
        extra: { linkageTerms: { ...BASE, ...form.kept } },
        webrtc: form.webrtc,
        keyFile: form.keyFile,
      });
      const { exitCalls, stderr } = await acceptAs(form, files, {
        legalAgreement: EXPIRED,
      });
      expect(exitCalls).toEqual([[64]]);
      expect(stderr).toContain(
        "every exchange under this invitation would be refused: legal " +
          "agreement expired on 2000-01-01. No edit to the configuration at " +
          `${files.configFile} changes that, so nothing was ` +
          "changed. Ask your partner to correct this and send a new invitation.",
      );
      expect(stderr).not.toContain("  - ");
      expectNothingWrittenOrAsked(files);
    },
  );

  test.each(FILES_ONLY_FORMS)(
    "$form, $stored: an invitation whose agreement has expired is accepted with a warning, and a conflicting output is named beside it",
    async (form) => {
      for (const { output, conflicts } of [
        { output: BASE.output, conflicts: false },
        { output: RECEIVES, conflicts: true },
      ]) {
        promptConfirmMock.mockClear();
        const files = keptFiles({
          extra: { linkageTerms: { ...BASE, legalAgreement: EXPIRED, output } },
          webrtc: form.webrtc,
          keyFile: form.keyFile,
        });
        const { exitCalls, stderr } = await acceptAs(form, files, {
          legalAgreement: EXPIRED,
        });
        expect(exitCalls, stderr).toEqual([]);
        expect(stderr).toContain(
          "every exchange under this invitation would be refused: legal " +
            "agreement expired on 2000-01-01. Before you run 'alcove " +
            "exchange', ask your partner to correct this and send a terms " +
            "update or a new invitation.",
        );
        expect(
          stderr.includes("  - linkage_terms.output.share_with_partner"),
        ).toBe(conflicts);
        expectFilesOnlyAccept(files);
        fs.rmSync(files.keyFile);
      }
    },
  );

  test.each(FORMS)(
    "$form, $stored: an agreement that has not expired is accepted",
    async (form) => {
      const files = keptFiles({
        extra: { linkageTerms: { ...BASE, legalAgreement: AGREEMENT } },
        webrtc: form.webrtc,
        keyFile: form.keyFile,
      });
      const { exitCalls, stderr } = await acceptAs(form, files, {
        legalAgreement: AGREEMENT,
      });
      expect(exitCalls, stderr).toEqual([]);
      expect(stderr).not.toContain("would be refused");
    },
  );

  const NEITHER: LinkageTerms["output"] = {
    expectsOutput: false,
    shareWithPartner: false,
  };

  test.each(
    FILES_ONLY_FORMS.flatMap((form) => [
      { ...form, keptOutput: "mirrors it", output: NEITHER },
      { ...form, keptOutput: "differs from it", output: RECEIVES },
    ]),
  )(
    "$form, $stored: an invitation under which neither party expects output is accepted with a warning where the kept output $keptOutput",
    async (form) => {
      const files = keptFiles({
        extra: {
          linkageTerms: { ...sampleTerms("Agency B"), output: form.output },
        },
        webrtc: form.webrtc,
        keyFile: form.keyFile,
      });
      const { exitCalls, stderr } = await acceptAs(form, files, {
        output: NEITHER,
      });
      expect(exitCalls, stderr).toEqual([]);
      expect(stderr).toContain(
        "every exchange under this invitation would be refused: neither you " +
          "nor your partner expects output. Before you run 'alcove exchange'",
      );
      expect(stderr).not.toContain("linkage_terms.output");
      expectFilesOnlyAccept(files);
    },
  );

  test.each(
    RUN_FORMS.flatMap((form) => [
      { ...form, keptOutput: "mirrors it", output: NEITHER },
      { ...form, keptOutput: "differs from it", output: RECEIVES },
    ]),
  )(
    "$form, $stored: an invitation under which neither party expects output is refused where the kept output $keptOutput",
    async (form) => {
      const files = keptFiles({
        extra: {
          linkageTerms: { ...sampleTerms("Agency B"), output: form.output },
        },
        webrtc: form.webrtc,
        keyFile: form.keyFile,
      });
      const { exitCalls, stderr } = await acceptAs(form, files, {
        output: NEITHER,
      });
      expect(exitCalls).toEqual([[64]]);
      expect(stderr).toContain(
        "every exchange under this invitation would be refused: neither you " +
          "nor your partner expects output. No edit to the configuration at " +
          `${files.configFile} changes that, so nothing was ` +
          "changed. Ask your partner to correct this and send a new invitation.",
      );
      expect(stderr).not.toContain("linkage_terms.output");
      expectNothingWrittenOrAsked(files);
    },
  );

  test.each(FORMS)(
    "$form, $stored: a signing key for another name is refused, naming both",
    async (form) => {
      const files = keptFiles({
        extra: {
          signing: {
            mode: "certificate",
            identityFile: await signingKeyFor("Agency Z"),
          },
        },
        webrtc: form.webrtc,
        keyFile: form.keyFile,
      });
      const { exitCalls, stderr } = await acceptAs(form, files);
      expect(exitCalls, stderr).toEqual([[64]]);
      expect(stderr).toContain(
        'is bound to the name "Agency Z", but your name in these terms is ' +
          '"Agency B"',
      );
      expectNothingWrittenOrAsked(files);
    },
  );

  test.each(FORMS)(
    "$form, $stored: a signing key file that does not load is refused",
    async (form) => {
      const identityFile = path.join(dir, "identity.json");
      fs.writeFileSync(identityFile, "{}", { mode: 0o600 });
      const files = keptFiles({
        extra: { signing: { mode: "certificate", identityFile } },
        webrtc: form.webrtc,
        keyFile: form.keyFile,
      });
      const { exitCalls, stderr } = await acceptAs(form, files);
      expect(exitCalls, stderr).toEqual([[64]]);
      expect(stderr).toContain(identityFile);
      expectNothingWrittenOrAsked(files);
    },
  );

  test.each(FORMS)(
    "$form, $stored: a signing key for this party's name is accepted",
    async (form) => {
      const files = keptFiles({
        extra: {
          signing: {
            mode: "certificate",
            identityFile: await signingKeyFor("Agency B"),
          },
        },
        webrtc: form.webrtc,
        keyFile: form.keyFile,
      });
      const { exitCalls, stderr } = await acceptAs(form, files);
      expect(exitCalls, stderr).toEqual([]);
      expect(promptConfirmMock).toHaveBeenCalledTimes(1);
    },
  );

  test.each(FORMS.filter(({ runs, keyFile }) => !runs || keyFile))(
    "$form, $stored: the signing key is compared with --identity where it is given",
    async (form) => {
      const files = keptFiles({
        extra: {
          signing: {
            mode: "certificate",
            identityFile: await signingKeyFor("Agency Z"),
          },
        },
        webrtc: form.webrtc,
        keyFile: form.keyFile,
      });
      const named = (identity: string) => ({
        ...form,
        flags: { ...form.flags, identity },
      });
      const refused = await acceptAs(named("Agency Y"), files);
      expect(refused.exitCalls, refused.stderr).toEqual([[64]]);
      expect(refused.stderr).toContain(
        'The signing key is bound to "Agency Z"; ' +
          '--identity is "Agency Y".',
      );
      expectNothingWrittenOrAsked(files);
      const { exitCalls, stderr } = await acceptAs(named("Agency Z"), files);
      expect(exitCalls, stderr).toEqual([]);
      expect(promptConfirmMock).toHaveBeenCalledTimes(1);
      expect(stderr).not.toContain('--identity "Agency Z" has no effect');
      expect(
        stderr.includes(
          '--identity "Agency Z" is used here only to check your signing ' +
            "key. The existing configuration file keeps its own " +
            'linkage_terms.identity ("Agency B"), which names you in the ' +
            "terms this acceptance agrees to, and in every exchange you run " +
            "from the file without --identity. Edit linkage_terms.identity " +
            `in ${files.configFile} to change it.`,
        ),
      ).toBe(!form.runs);
    },
  );

  test("a run over the URL's connection, no key stored, signs for the kept name and says --identity has no effect", async () => {
    const files = keptFiles({
      extra: {
        signing: {
          mode: "certificate",
          identityFile: await signingKeyFor("Agency B"),
        },
      },
      keyFile: false,
    });
    const form = FORMS.find((each) => each.form === "URL, run")!;
    const { exitCalls, stderr } = await acceptAs(
      { ...form, flags: { identity: "Agency Y" } },
      files,
    );
    expect(exitCalls, stderr).toEqual([]);
    expect(runOnlineBootstrapMock).toHaveBeenCalledTimes(1);
    expect(stderr).toContain('--identity "Agency Y" has no effect on an ');
  });

  test("a signing key for another name than --identity is refused with steps that pass", async () => {
    const identityFile = await signingKeyFor("Agency Z");
    const files = keptFiles({
      extra: { signing: { mode: "certificate", identityFile } },
    });
    const as = (identity: string | undefined) =>
      accept(files, takeToken(), "yes", undefined, { identity });
    const refused = await as("Agency Y");
    expect(refused.exitCalls).toEqual([[64]]);
    expect(refused.stderr).toContain(
      "this exchange signs receipts (signing.mode: certificate), but the " +
        "signing key is bound to a name other than the one --identity gives, " +
        "so your partner would refuse it. Run this " +
        "command again with --identity giving the name the key is bound to, " +
        "or create a key for the name --identity gives with the command " +
        "below; a new key changes your fingerprint, so your partner " +
        "must pin the new one. Where linkage_terms.identity is another name, " +
        "give each 'alcove exchange' the same --identity.",
    );
    expect(refused.stderr).toContain(
      `alcove signing fingerprint --config-file=${pathAsShellWord(files.configFile)} ` +
        `--force --identity=${pathAsShellWord("Agency Y")}`,
    );
    const print = vi.spyOn(console, "log").mockImplementation(() => {});
    await fingerprintHandler({
      _: [],
      $0: "alcove",
      "config-file": files.configFile,
      force: true,
      identity: "Agency Y",
      "log-level": "silent",
    });
    print.mockRestore();
    const { exitCalls, stderr } = await as("Agency Y");
    expect(exitCalls, stderr).toEqual([]);
  });

  test("a signing key for the kept name is refused beside another --identity, and taken without it", async () => {
    const files = keptFiles({
      extra: {
        signing: {
          mode: "certificate",
          identityFile: await signingKeyFor("Agency B"),
        },
      },
    });
    const as = (identity: string | undefined) =>
      accept(files, takeToken(), "yes", undefined, { identity });
    const refused = await as("Agency Y");
    expect(refused.exitCalls).toEqual([[64]]);
    expect(refused.stderr).toContain(
      "so your partner would refuse it. Run this command again without " +
        "--identity: the key is for the name in linkage_terms.identity. The " +
        "signing key is " +
        'bound to "Agency B"; --identity is "Agency Y".',
    );
    const { exitCalls, stderr } = await as(undefined);
    expect(exitCalls, stderr).toEqual([]);
  });

  test("a signing key for a name terms cannot hold is refused naming --identity", async () => {
    const files = keptFiles({
      extra: {
        signing: {
          mode: "certificate",
          identityFile: await signingKeyFor("Agency\u202eZ"),
        },
      },
    });
    const { exitCalls, stderr } = await accept(
      files,
      takeToken(),
      "yes",
      undefined,
      { identity: "Agency Y" },
    );
    expect(exitCalls).toEqual([[64]]);
    expect(stderr).toContain("is bound to a name linkage terms cannot hold (");
    expect(stderr).toContain(
      "Create a key for the name --identity gives with the command below; a " +
        "new key changes your fingerprint, so your partner must pin the new " +
        'one. --identity is "Agency Y".',
    );
  });

  test("with no signing key there to check, --identity is reported as having no effect", async () => {
    const files = keptFiles({
      extra: {
        signing: {
          mode: "certificate",
          identityFile: path.join(dir, "absent.json"),
        },
      },
    });
    const { exitCalls, stderr } = await accept(
      files,
      takeToken(),
      "yes",
      undefined,
      { identity: "Agency Y" },
    );
    expect(exitCalls, stderr).toEqual([]);
    expect(stderr).toContain('--identity "Agency Y" has no effect on an ');
  });

  test.each(FORMS)(
    "$form, $stored: a missing signing key is refused only where the acceptance runs",
    async (form) => {
      const identityFile = path.join(dir, "absent.json");
      const files = keptFiles({
        extra: { signing: { mode: "certificate", identityFile } },
        webrtc: form.webrtc,
        keyFile: form.keyFile,
      });
      const { exitCalls, stderr } = await acceptAs(form, files);
      if (!form.runs) {
        expect(exitCalls, stderr).toEqual([]);
        return;
      }
      expect(exitCalls, stderr).toEqual([[64]]);
      expect(stderr).toContain(identityFile);
      expectNothingWrittenOrAsked(files);
    },
  );

  /** Put `contents` at the default signing location, as a key for the name
   * it gives, as text that is no key, or, undefined, as nothing. */
  async function defaultKey(
    contents: { name: string } | string | undefined,
  ): Promise<void> {
    const configHome = path.join(dir, "config-home");
    const folder = path.join(configHome, "alcove");
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    for (const [name, value] of Object.entries(configHomeVariables(configHome)))
      vi.stubEnv(name, value);
    const file = path.join(folder, "alcove-signing-identity.json");
    if (typeof contents === "string")
      fs.writeFileSync(file, contents, { mode: 0o600 });
    else if (contents !== undefined)
      saveSigningIdentity(file, await generateSigningIdentity(contents.name));
  }
  const REPLACED_KEYS = [
    { replaced: "for another name", contents: { name: "Agency Z" } },
    { replaced: "unreadable", contents: "{}" },
    { replaced: "missing", contents: undefined },
  ];

  test.each(
    FORMS.flatMap((form) => REPLACED_KEYS.map((key) => ({ ...form, ...key }))),
  )(
    "$form, $stored: --identity-file is accepted in place of a default key that is $replaced",
    async ({ contents, ...form }) => {
      await defaultKey(contents);
      const files = keptFiles({
        extra: { signing: { mode: "certificate" } },
        webrtc: form.webrtc,
        keyFile: form.keyFile,
      });
      const flags = {
        ...form.flags,
        "identity-file": await signingKeyFor("Agency B"),
      };
      const { exitCalls, stderr } = await acceptAs(
        { ...form, flags },
        files,
        {},
        { inviterSigningFingerprint: INVITER_FINGERPRINT },
      );
      expect(exitCalls, stderr).toEqual([]);
      expect(promptConfirmMock).toHaveBeenCalledTimes(1);
      const [bootstrap] = runOnlineBootstrapMock.mock.calls[0] ?? [];
      if (bootstrap !== undefined)
        expect(bootstrap.acceptorSigning?.persist).toMatchObject({
          identityFilePath: path.join(dir, "identity.json"),
        });
      else
        expect(keptConfig(files)["signing"]).toEqual({
          mode: "certificate",
          identity_file: "identity.json",
          partner_fingerprint: INVITER_FINGERPRINT,
        });
    },
  );

  test.each(
    FORMS.flatMap((form) => [
      { ...form, named: "for another name", states: '"Agency Z"' },
      { ...form, named: "unreadable", states: "identity.json" },
      { ...form, named: "missing", states: "no signing key file is at" },
    ]),
  )(
    "$form, $stored: an --identity-file key that is $named is refused, whatever key it replaces",
    async ({ named, states, ...form }) => {
      await defaultKey({ name: "Agency B" });
      const identityFile = path.join(dir, "identity.json");
      if (named === "for another name") await signingKeyFor("Agency Z");
      if (named === "unreadable")
        fs.writeFileSync(identityFile, "{}", { mode: 0o600 });
      const files = keptFiles({
        extra: { signing: { mode: "certificate" } },
        webrtc: form.webrtc,
        keyFile: form.keyFile,
      });
      const { exitCalls, stderr } = await acceptAs(
        { ...form, flags: { ...form.flags, "identity-file": identityFile } },
        files,
        {},
        { inviterSigningFingerprint: INVITER_FINGERPRINT },
      );
      expect(exitCalls, stderr).toEqual([[64]]);
      expect(stderr).toContain(states);
      expectNothingWrittenOrAsked(files);
    },
  );

  test.each(FORMS)(
    "$form, $stored: the kept key for another name is refused where --identity-file has no effect",
    async (form) => {
      await defaultKey({ name: "Agency Z" });
      const files = keptFiles({
        extra: { signing: { mode: "certificate" } },
        webrtc: form.webrtc,
        keyFile: form.keyFile,
      });
      const flags = {
        ...form.flags,
        "identity-file": await signingKeyFor("Agency B"),
      };
      const { exitCalls, stderr } = await acceptAs({ ...form, flags }, files);
      expect(exitCalls, stderr).toEqual([[64]]);
      expect(stderr).toContain("--identity-file has no effect");
      expect(stderr).toContain('"Agency Z"');
      expectNothingWrittenOrAsked(files);
    },
  );

  // With no key stored, the online form runs its own handshake, not the kept
  // file's exchange.
  const KEPT_RUN_FORMS = RUN_FORMS.filter(
    ({ webrtc, keyFile }) => webrtc || keyFile,
  );

  test.each(KEPT_RUN_FORMS)(
    "$form, $stored: the signing key is compared with the name --identity gives the run",
    async (form) => {
      const files = keptFiles({
        extra: {
          signing: {
            mode: "certificate",
            identityFile: await signingKeyFor("Agency B"),
          },
        },
        webrtc: form.webrtc,
        keyFile: form.keyFile,
      });
      const { exitCalls, stderr } = await acceptAs(
        { ...form, flags: { identity: "Agency Q" } },
        files,
      );
      expect(exitCalls, stderr).toEqual([[64]]);
      expect(stderr).toContain(
        "Run this command again without --identity: the key is for the name " +
          "in linkage_terms.identity. The signing key is bound to " +
          '"Agency B"; --identity is "Agency Q".',
      );
      expectNothingWrittenOrAsked(files);
    },
  );

  const TAKEN_KEYS = [
    { taken: "--identity-file, turning signing on", flag: true, signs: false },
    {
      taken: "--identity-file, over one that signs",
      flag: true,
      signs: true,
    },
    { taken: "a key found, turning signing on", flag: false, signs: false },
  ];

  test.each(
    FORMS.flatMap((form) =>
      TAKEN_KEYS.map((key) => ({
        ...form,
        ...key,
        // The one form that runs without reading the kept file's exchange.
        forKeptName: form.form === "URL, run" && !form.keyFile,
      })),
    ),
  )(
    "$form, $stored: the key of $taken is compared as the kept one is",
    async ({ flag, signs, forKeptName, ...form }) => {
      const as = async (identity: string, keyName: string) => {
        await defaultKey(flag ? { name: "Agency B" } : { name: keyName });
        const files = keptFiles({
          extra: signs ? { signing: { mode: "certificate" } } : {},
          webrtc: form.webrtc,
          keyFile: form.keyFile,
        });
        const identityFile = await signingKeyFor(keyName);
        const result = await acceptAs(
          {
            ...form,
            flags: {
              ...form.flags,
              identity,
              ...(flag && { "identity-file": identityFile }),
            },
          },
          files,
          {},
          { inviterSigningFingerprint: INVITER_FINGERPRINT },
        );
        return { files, ...result };
      };

      const forKept = await as("Agency Y", "Agency B");
      if (forKeptName) {
        expect(forKept.exitCalls, forKept.stderr).toEqual([]);
        expect(forKept.stderr).toContain(
          '--identity "Agency Y" has no effect on an ',
        );
        fs.rmSync(forKept.files.configFile);
        fs.rmSync(forKept.files.keyFile, { force: true });
        promptConfirmMock.mockClear();
        runOnlineBootstrapMock.mockClear();
      } else {
        expect(forKept.exitCalls, forKept.stderr).toEqual([[64]]);
        expect(forKept.stderr).toContain(
          "Run this command again without --identity: the key is for the name " +
            "in linkage_terms.identity. The signing key is bound to " +
            '"Agency B"; --identity is "Agency Y".',
        );
        expectNothingWrittenOrAsked(forKept.files);
      }

      const forFlag = await as("Agency Z", "Agency Z");
      if (forKeptName) {
        expect(forFlag.exitCalls, forFlag.stderr).toEqual([[64]]);
        expect(forFlag.stderr).toContain('is bound to the name "Agency Z"');
        expectNothingWrittenOrAsked(forFlag.files);
        return;
      }
      expect(forFlag.exitCalls, forFlag.stderr).toEqual([]);
      expect(promptConfirmMock).toHaveBeenCalledTimes(1);
      expect(forFlag.stderr).not.toContain("has no effect");
      expect(
        forFlag.stderr.includes(
          '--identity "Agency Z" is used here only to check your signing key.',
        ),
      ).toBe(!form.runs);
      expect(keptConfig(forFlag.files)["signing"]).toMatchObject({
        mode: "certificate",
        ...(flag && { identity_file: "identity.json" }),
      });
      if (form.runs)
        expect(JSON.stringify(runExchangeMock.mock.calls[0])).toContain(
          '"identity":"Agency Z"',
        );
    },
  );

  test("a run is refused beside an --identity the key it offers to make is not for", async () => {
    await defaultKey(undefined);
    const files = keptFiles();
    const csv = path.join(dir, "input.csv");
    fs.writeFileSync(
      csv,
      `${LINKAGE_COLUMNS.join(",")}\nJOHN,SMITH,1990-01-15,531247869\n`,
    );
    const { exitCalls, stderr } = await accept(
      files,
      takeToken({ inviterSigningFingerprint: INVITER_FINGERPRINT }),
      "yes",
      { url: URL_FORM, input: csv },
      { identity: "Agency Q" },
      "yes",
    );
    expect(exitCalls, stderr).toEqual([[64]]);
    expect(stderr).toContain(
      '--identity names you "Agency Q" for this run, but the signing key ' +
        'this acceptance signs with is for "Agency B"',
    );
    expect(runExchangeMock).not.toHaveBeenCalled();
    expectUnchanged(files);
  });

  /** Make a key as `alcove signing fingerprint` given `flags` does. */
  async function makeKey(flags: Record<string, unknown>): Promise<void> {
    const print = vi.spyOn(console, "log").mockImplementation(() => {});
    await fingerprintHandler({
      _: [],
      $0: "alcove",
      identity: "Agency Y",
      "log-level": "silent",
      ...flags,
    });
    print.mockRestore();
  }

  // Where the key is for another name, and what the invitation and the kept
  // file say of signing, for each way a run or a stop reads the key.
  const WRONG_KEYS = FORMS.filter(
    ({ form, keyFile }) =>
      (form === "offline" && keyFile) || form === "URL, run",
  ).flatMap((form) =>
    [
      { signs: true, stated: true },
      { signs: false, stated: true },
      { signs: true, stated: false },
    ].flatMap((signing) =>
      (["the flag", "the configuration", "both", "neither"] as const)
        // The flag has no effect where the invitation states no fingerprint.
        .filter(
          (namedBy) =>
            signing.stated ||
            namedBy === "the configuration" ||
            namedBy === "neither",
        )
        .flatMap((namedBy) =>
          [undefined, "Agency Y"].map((identity) => ({
            ...form,
            ...signing,
            namedBy,
            identity,
          })),
        ),
    ),
  );

  test.each(WRONG_KEYS)(
    "$form, $stored, signs $signs, fingerprint stated $stated: the steps for a key named by $namedBy, --identity $identity, end in a taken acceptance",
    async ({ signs, stated, namedBy, identity, ...form }) => {
      const byConfiguration =
        namedBy === "the configuration" || namedBy === "both";
      const byFlag = namedBy === "the flag" || namedBy === "both";
      const setUp = async () => {
        // A key an earlier acceptance of this test stored.
        fs.rmSync(path.join(dir, ".alcove.key"), { force: true });
        await defaultKey({ name: "Agency Z" });
        const identityFile = await signingKeyFor("Agency Z");
        const files = keptFiles({
          extra:
            signs || byConfiguration
              ? {
                  signing: {
                    mode: signs ? "certificate" : "none",
                    ...(byConfiguration && { identityFile }),
                  },
                }
              : {},
          keyFile: form.keyFile,
        });
        return { files, identityFile };
      };
      const as = (files: KeptFiles, flags: Record<string, unknown>) =>
        acceptAs(
          { ...form, flags: { ...form.flags, ...flags } },
          files,
          {},
          stated ? { inviterSigningFingerprint: INVITER_FINGERPRINT } : {},
        );
      const keysAt = (identityFile: string) =>
        [
          identityFile,
          path.join(
            dir,
            "config-home",
            "alcove",
            "alcove-signing-identity.json",
          ),
        ].map((file) => fs.readFileSync(file, "utf8"));

      // The key as a full path, since the setting is read from the folder of
      // the configuration.
      const keptSigning = (files: KeptFiles) => {
        const signing = keptConfig(files)["signing"] as Record<string, string>;
        return {
          mode: signing["mode"],
          key:
            signing["identity_file"] &&
            path.resolve(dir, signing["identity_file"]),
        };
      };

      const first = await setUp();
      const flags = {
        ...(identity !== undefined && { identity }),
        ...(byFlag && { "identity-file": first.identityFile }),
      };
      const before = keysAt(first.identityFile);
      const refused = await as(first.files, flags);
      expect(refused.exitCalls, refused.stderr).toEqual([[64]]);
      expectNothingWrittenOrAsked(first.files);

      const forced = refused.stderr.includes("--force");
      if (forced) {
        expect(byConfiguration).toBe(true);
        // Without --config-file the command would replace the default key.
        expect(refused.stderr.split("\n")).toContain(
          `  alcove signing fingerprint --config-file=${pathAsShellWord(first.files.configFile)} ` +
            `--force --identity=${pathAsShellWord("Agency Y")}`,
        );
        expect(refused.stderr).toContain(
          "a new key changes your fingerprint, so your partner must pin",
        );
        await makeKey({
          "config-file": first.files.configFile,
          force: true,
          identity,
        });
        const taken = await as(first.files, flags);
        expect(taken.exitCalls, taken.stderr).toEqual([]);
        expect(keysAt(first.identityFile)[1]).toBe(before[1]);
        expect(keptSigning(first.files)).toEqual({
          mode: "certificate",
          key: first.identityFile,
        });
      } else {
        const [, word = ""] =
          /^\s*alcove signing fingerprint --identity-file PATH --identity=(.+)$/m.exec(
            refused.stderr,
          ) ?? [];
        // Every name here holds a space, so the printed argument is quoted.
        const name = word.slice(1, -1);
        expect(word, refused.stderr).toBe(pathAsShellWord(name));
        const [, namedIn] =
          /name that path in (--identity-file|signing\.identity_file)\b/.exec(
            refused.stderr,
          ) ?? [];
        const another = path.join(dir, "another.json");
        await makeKey({ "identity-file": another, identity: name });
        if (namedIn === "signing.identity_file")
          await configSetHandler({
            _: [],
            $0: "alcove",
            settings: [`signing.identity_file=${another}`],
            "config-file": first.files.configFile,
            "log-level": "silent",
          });
        else expect(namedIn, refused.stderr).toBe("--identity-file");
        // The flag has no effect where the configuration names another key.
        if (byConfiguration)
          expect(refused.stderr).not.toContain("in --identity-file");
        const { "identity-file": _dropped, ...withoutFlag } = flags;
        const taken = await as(first.files, {
          ...(refused.stderr.includes(
            "run this command again without --identity-file",
          )
            ? withoutFlag
            : flags),
          ...(namedIn === "--identity-file" && { "identity-file": another }),
        });
        expect(taken.exitCalls, taken.stderr).toEqual([]);
        expect(keysAt(first.identityFile)).toEqual(before);
        expect(keptSigning(first.files)).toEqual({
          mode: "certificate",
          key: another,
        });
      }

      // The other step the refusal gives: the name the key is bound to.
      const again = await setUp();
      const renames = /set linkage_terms\.identity/i.test(refused.stderr);
      if (renames)
        fs.writeFileSync(
          again.files.configFile,
          again.files.config.replace("Agency B", "Agency Z"),
        );
      else
        expect(refused.stderr).toContain(
          "Run this command again with --identity giving the name",
        );
      const taken = await as(again.files, {
        ...flags,
        ...(!renames && { identity: "Agency Z" }),
      });
      expect(taken.exitCalls, taken.stderr).toEqual([]);
    },
  );

  test.each(["the flag", "neither"] as const)(
    "with no configuration to keep, the steps for a key named by %s end in an acceptance",
    async (namedBy) => {
      await defaultKey({ name: "Agency Z" });
      const identityFile = await signingKeyFor("Agency Z");
      const files = keptFiles();
      const as = (flags: Record<string, unknown>) => {
        fs.rmSync(files.configFile, { force: true });
        fs.rmSync(files.keyFile, { force: true });
        return accept(
          files,
          takeToken({ inviterSigningFingerprint: INVITER_FINGERPRINT }),
          "yes",
          undefined,
          { identity: "Agency Y", ...flags },
        );
      };
      const named =
        namedBy === "the flag" ? { "identity-file": identityFile } : {};
      const refused = await as(named);
      expect(refused.exitCalls, refused.stderr).toEqual([[64]]);
      expect(refused.stderr).toContain("name that path in --identity-file");
      expect(refused.stderr).toContain(
        `alcove signing fingerprint --identity-file PATH --identity=${pathAsShellWord("Agency Y")}`,
      );
      const another = path.join(dir, "another.json");
      await makeKey({ "identity-file": another });
      const made = await as({ "identity-file": another });
      expect(made.exitCalls, made.stderr).toEqual([]);
      const renamed = await as({ ...named, identity: "Agency Z" });
      expect(renamed.exitCalls, renamed.stderr).toEqual([]);
    },
  );

  test.each(KEPT_RUN_FORMS)(
    "$form, $stored: a pin the run would write through a YAML anchor is refused",
    async (form) => {
      const files = keptFiles({
        extra: {
          signing: {
            mode: "certificate",
            identityFile: await signingKeyFor("Agency B"),
          },
        },
        webrtc: form.webrtc,
        keyFile: form.keyFile,
      });
      files.config = files.config.replace("signing:\n", "signing: &signing\n");
      expect(files.config).toContain("&signing");
      fs.writeFileSync(files.configFile, files.config);
      const { exitCalls, stderr } = await acceptAs(form, files);
      expect(exitCalls, stderr).toEqual([[64]]);
      expect(stderr).toContain(
        "uses a YAML anchor, alias, or merge key for " +
          "signing.partner_fingerprint",
      );
      expectNothingWrittenOrAsked(files);
    },
  );

  test
    .skipIf(process.platform === "win32" || process.getuid?.() === 0)
    .each(KEPT_RUN_FORMS)(
    "$form, $stored: a pin the run could not write into the configuration is refused",
    async (form) => {
      const files = keptFiles({
        extra: {
          signing: {
            mode: "certificate",
            identityFile: await signingKeyFor("Agency B"),
          },
        },
        webrtc: form.webrtc,
        keyFile: form.keyFile,
      });
      fs.chmodSync(files.configFile, 0o400);
      const { exitCalls, stderr } = await acceptAs(form, files);
      expect(exitCalls, stderr).not.toEqual([]);
      expect(stderr).toContain("signing.partner_fingerprint");
      expectNothingWrittenOrAsked(files);
    },
  );

  test.each(KEPT_RUN_FORMS)(
    "$form, $stored: an output naming a file is refused after the question, with nothing written",
    async (form) => {
      const files = keptFiles({ webrtc: form.webrtc, keyFile: form.keyFile });
      const output = path.join(dir, "results.csv");
      fs.writeFileSync(output, "");
      const { exitCalls, stderr } = await acceptAs(form, files, {}, {}, output);
      expect(exitCalls, stderr).toEqual([[64]]);
      expect(stderr).toContain(`${output} is a file, not a folder`);
      expect(runExchangeMock).not.toHaveBeenCalled();
      expect(fs.readFileSync(files.configFile, "utf8")).toBe(files.config);
      if (form.keyFile) expectUnchanged(files);
      else expect(fs.existsSync(files.keyFile)).toBe(false);
    },
  );

  test.each(KEPT_RUN_FORMS.filter(({ webrtc }) => webrtc))(
    "$form, $stored: a webrtc connection with no role is refused",
    async (form) => {
      const files = keptFiles({
        extra: { connection: { channel: "webrtc", server: KEPT_SERVER } },
        keyFile: form.keyFile,
      });
      const { exitCalls, stderr } = await acceptAs(form, files);
      expect(exitCalls, stderr).toEqual([[64]]);
      expect(stderr).toContain("this webrtc connection has no `role`");
      expectNothingWrittenOrAsked(files);
    },
  );
});

describe("alcove accept over a kept configuration naming a key_store", () => {
  function keyInVault(
    files: KeptFiles,
    vault: ReturnType<typeof fakeVault>,
  ): void {
    const tokenFile = path.join(dir, "sa-token");
    fs.writeFileSync(tokenFile, "eyJfake-service-account-token\n");
    const doc = YAML.parse(files.config) as Record<string, unknown>;
    fs.writeFileSync(
      files.configFile,
      YAML.stringify({
        ...doc,
        key_store: {
          backend: "vault",
          address: "https://vault.example.org:8200",
          path: "alcove/agency-b",
          auth: {
            method: "kubernetes",
            role: "alcove-agency-b",
            service_account_token: `@${tokenFile}`,
          },
        },
      }),
    );
    files.config = fs.readFileSync(files.configFile, "utf8");
    vi.stubGlobal("fetch", vault.fetch);
  }

  test("a matching invitation replaces the secret in the store and writes no key file", async () => {
    const files = keptFiles({ keyFile: false });
    const vault = fakeVault();
    vault.seed(serializeKeyFile(files.current));
    keyInVault(files, vault);
    const token = takeToken();
    const { exitCalls, stderr } = await accept(files, token);
    expect(exitCalls).toEqual([]);
    expect(stderr).toContain(
      "shared secret: the one stored in the Vault secret " +
        "secret/alcove/agency-b at https://vault.example.org:8200 is replaced",
    );
    const stored = KeyFileSchema.parse(JSON.parse(vault.stored() ?? "null"));
    expect(stored.sharedSecret).toBe(token.sharedSecret);
    expect(stored.rotationHistory).toEqual([
      { verifier: await deriveHistoryVerifier(files.current.sharedSecret) },
    ]);
    expect(fs.existsSync(files.keyFile)).toBe(false);
  });

  test("a relative credential read from two files warns once, naming the configuration folder's file, and the acceptance runs", async () => {
    const files = keptFiles({ keyFile: false });
    const vault = fakeVault();
    vault.seed(serializeKeyFile(files.current));
    keyInVault(files, vault);
    const doc = YAML.parse(files.config) as {
      connection: { server: Record<string, unknown> };
    };
    doc.connection.server["password"] = "@secrets/pw";
    fs.writeFileSync(files.configFile, YAML.stringify(doc));
    fs.mkdirSync(path.join(dir, "secrets"));
    fs.writeFileSync(path.join(dir, "secrets", "pw"), "folder-password\n");
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,223456789\n",
    );
    const other = fs.mkdtempSync(path.join(tmpdir(), "alcove-accept-cwd-"));
    fs.mkdirSync(path.join(other, "secrets"));
    fs.writeFileSync(path.join(other, "secrets", "pw"), "cwd-password\n");
    const previous = process.cwd();
    process.chdir(other);
    try {
      const { exitCalls, stderr } = await accept(files, takeToken(), "yes", {
        url: "sftp://sftp.example.org/drop",
        input,
      });
      expect(exitCalls).toEqual([]);
      const warning =
        `connection.server.password in ${files.configFile} is written ` +
        "@secrets/pw, so this run reads " +
        `${path.join(dir, "secrets", "pw")}, beside the configuration. ` +
        "Earlier releases read " +
        `${path.join(fs.realpathSync(other), "secrets", "pw")}, from the ` +
        "working directory.";
      expect(stderr.split(warning)).toHaveLength(2);
      expect(runExchangeMock).toHaveBeenCalledTimes(1);
    } finally {
      process.chdir(previous);
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  test("an online acceptance that stops for a requested column it does not send takes the invitation into the store and runs nothing", async () => {
    const files = keptFiles({
      keyFile: false,
      extra: {
        linkageTerms: {
          ...sampleTerms("Agency B"),
          payload: { send: [{ name: "case_manager" }] },
        },
      },
    });
    const vault = fakeVault();
    vault.seed(serializeKeyFile(files.current));
    keyInVault(files, vault);
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,dob,ssn,case_manager\nAlice,Smith,1990-01-02,223456789,x\n",
    );
    const base = takeToken();
    const token = {
      ...base,
      linkageTerms: {
        ...base.linkageTerms,
        payload: { receive: [{ name: "case_manager" }] },
      },
    };
    const { exitCalls } = await accept(files, token, "yes", {
      url: "sftp://sftp.example.org/drop",
      input,
    });
    expect(exitCalls).toEqual([]);
    expect(promptConfirmMock).toHaveBeenCalledWith(TAKE_QUESTION);
    const stored = KeyFileSchema.parse(JSON.parse(vault.stored() ?? "null"));
    expect(stored.sharedSecret).toBe(token.sharedSecret);
    expect(fs.existsSync(files.keyFile)).toBe(false);
    expect(runOnlineBootstrapMock).not.toHaveBeenCalled();
    expect(runExchangeMock).not.toHaveBeenCalled();
  });

  test("an online take into the store whose exchange fails names the store as where the key was written", async () => {
    const files = keptFiles({ keyFile: false });
    const vault = fakeVault();
    vault.seed(serializeKeyFile(files.current));
    keyInVault(files, vault);
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,223456789\n",
    );
    runExchangeMock.mockRejectedValue(new Error("partner unreachable"));
    const { exitCalls, stderr } = await accept(files, takeToken(), "yes", {
      url: "sftp://sftp.example.org/drop",
      input,
    });
    expect(exitCalls).toEqual([[69]]);
    expect(stderr).toContain(
      "and the key in the Vault secret secret/alcove/agency-b at " +
        "https://vault.example.org:8200 before the exchange began.",
    );
    expect(fs.existsSync(files.keyFile)).toBe(false);
  });

  test("an offline webrtc acceptance with an input over an empty store saves the secret there, then runs the exchange from it", async () => {
    const files = keptFiles({ keyFile: false, webrtc: true });
    const vault = fakeVault();
    keyInVault(files, vault);
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,223456789\n",
    );
    const token = takeToken({
      connectionEndpoint: { channel: "webrtc", ...KEPT_SERVER },
    });
    let storedAtRun: string | undefined;
    runExchangeMock.mockImplementation(async () => {
      storedAtRun = vault.stored();
    });
    const { exitCalls, stderr } = await accept(files, token, "yes", { input });
    expect(exitCalls).toEqual([]);
    expect(promptConfirmMock).toHaveBeenCalledWith(
      "Accept this invitation and run the exchange now?",
    );
    expect(runExchangeMock).toHaveBeenCalledTimes(1);
    expect(
      KeyFileSchema.parse(JSON.parse(storedAtRun ?? "null")).sharedSecret,
    ).toBe(token.sharedSecret);
    expect(fs.existsSync(files.keyFile)).toBe(false);
    expect(stderr).toContain(
      "saved the shared secret in the Vault secret secret/alcove/agency-b " +
        "at https://vault.example.org:8200.",
    );
    expect(stderr).not.toContain("holds no key yet");
  });

  test("a first online run over an empty store saves its key there, and says so", async () => {
    const files = keptFiles({ keyFile: false });
    const vault = fakeVault();
    keyInVault(files, vault);
    const input = path.join(dir, "input.csv");
    fs.writeFileSync(
      input,
      "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,223456789\n",
    );
    const rotated = { sharedSecret: generateSharedSecret() };
    runOnlineBootstrapMock.mockImplementation(async ({ keyStore }) => {
      await keyStore?.save(rotated);
      return { outcome: "completed" };
    });
    const { exitCalls, stderr } = await accept(files, takeToken(), "yes", {
      url: "sftp://sftp.example.org/drop",
      input,
    });
    expect(exitCalls, stderr).toEqual([]);
    expect(
      KeyFileSchema.parse(JSON.parse(vault.stored() ?? "null")).sharedSecret,
    ).toBe(rotated.sharedSecret);
    expect(stderr).toContain(
      "saved the rotated key in the Vault secret secret/alcove/agency-b at " +
        "https://vault.example.org:8200.",
    );
    expect(stderr).not.toContain(files.keyFile);
  });

  test.each([
    { form: "offline", webrtc: false, url: undefined, input: false },
    { form: "offline webrtc, run", webrtc: true, url: undefined, input: true },
    {
      form: "URL, run",
      webrtc: false,
      url: "sftp://sftp.example.org/drop",
      input: true,
    },
  ])(
    "$form: a signing key for another name is refused, and the stored secret and the configuration stay as they were",
    async ({ webrtc, url, input }) => {
      const files = keptFiles({
        keyFile: false,
        webrtc,
        extra: {
          signing: {
            mode: "certificate",
            identityFile: await signingKeyFor("Agency Z"),
          },
        },
      });
      const vault = fakeVault();
      vault.seed(serializeKeyFile(files.current));
      keyInVault(files, vault);
      const before = vault.stored();
      const csv = path.join(dir, "input.csv");
      fs.writeFileSync(
        csv,
        "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,223456789\n",
      );
      const { exitCalls, stderr } = await accept(
        files,
        takeToken(
          webrtc
            ? { connectionEndpoint: { channel: "webrtc", ...KEPT_SERVER } }
            : {},
        ),
        "yes",
        input ? { ...(url !== undefined && { url }), input: csv } : undefined,
      );
      expect(exitCalls, stderr).toEqual([[64]]);
      expect(stderr).toContain(
        'is bound to the name "Agency Z", but your name in these terms is ' +
          '"Agency B"',
      );
      expect(vault.stored()).toBe(before);
      expect(fs.readFileSync(files.configFile, "utf8")).toBe(files.config);
      expect(fs.existsSync(files.keyFile)).toBe(false);
      expect(promptConfirmMock).not.toHaveBeenCalled();
      expect(runExchangeMock).not.toHaveBeenCalled();
    },
  );

  test("a replayed invitation is refused and writes nothing to the store", async () => {
    const files = keptFiles({ keyFile: false });
    const vault = fakeVault();
    vault.seed(serializeKeyFile(files.current));
    keyInVault(files, vault);
    const before = vault.stored();
    const { exitCalls } = await accept(
      files,
      takeToken({ sharedSecret: files.current.sharedSecret }),
    );
    expect(exitCalls).toEqual([[64]]);
    expect(vault.stored()).toBe(before);
    expect(vault.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "POST /v1/auth/kubernetes/login",
      "GET /v1/secret/data/alcove/agency-b",
    ]);
  });
});
