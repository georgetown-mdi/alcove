import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import type {
  RelayLocator,
  WebRTCConnectionConfig,
} from "@alcove/connection-settings/connection";
import { encodeInvitation } from "@alcove/core/config/invitation";
import { serializeKeyFile } from "@alcove/core/config/keyFile";
import { generateSigningIdentity } from "@alcove/core/records/signingIdentity";
import { inferMetadataForEveryColumn } from "@alcove/linkage-terms/metadata";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import type {
  ConnectionEndpoint,
  InvitationToken,
} from "@alcove/core/config/invitation";
import type { KeyFile } from "@alcove/core/config/keyFile";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

import {
  INVITATION_REVIEW_OUTPUT_VERSION,
  type InvitationReviewOutput,
  type ReviewedKeptConfiguration,
} from "@alcove/cli-contract";
import { saveSigningIdentity } from "@alcove/party-files/signingIdentityFile";

vi.mock("../../../src/util/prompt", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/util/prompt")
  >("../../../src/util/prompt");
  return { ...actual, promptConfirmOrClosed: vi.fn(), promptFreeText: vi.fn() };
});
vi.mock("../../../src/onlineBootstrap", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/onlineBootstrap")
  >("../../../src/onlineBootstrap");
  return { ...actual, runOnlineBootstrap: vi.fn() };
});
vi.mock("../../../src/connection/webrtc/brokerClient", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/connection/webrtc/brokerClient")
  >("../../../src/connection/webrtc/brokerClient");
  return { ...actual, connectToBroker: vi.fn() };
});
vi.mock("../../../src/eventStream", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/eventStream")
  >("../../../src/eventStream");
  return { ...actual, openEventStream: vi.fn() };
});

import { handler as acceptHandler } from "../../../src/commands/accept";
import { connectToBroker } from "../../../src/connection/webrtc/brokerClient";
import { saveConfig } from "../../../src/config";
import { openEventStream } from "../../../src/eventStream";
import { reviewedInvitation } from "../../../src/invitationReview";
import { runOnlineBootstrap } from "../../../src/onlineBootstrap";
import { promptConfirmOrClosed } from "../../../src/util/prompt";
import { captureProcessExit, runToExit } from "../../exitCapture";
import {
  FUTURE,
  LINKAGE_COLUMNS,
  sampleTerms,
  sampleToken,
} from "../../invitationDisplayTestSupport";
import { captureStdio } from "../../loggingTestSupport";
import { configHomeVariables } from "../../signingEnvironment";

const KEPT_SERVER = { host: "sftp.example.org", path: "/drop" };
const SFTP_ENDPOINT: ConnectionEndpoint = { channel: "sftp", ...KEPT_SERVER };
const PINNED = "A".repeat(43);
const INVITER_FINGERPRINT = "abcdefghijklmnopqrstuvwxyz0123456789-_ABCDE";
const ALLOWED_TURN = "turn:relay.example.org:3478";
const OTHER_TURN = "turn:other.example.net:3478";

let dir: string;
let isTTY: PropertyDescriptor | undefined;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-review-kept-"));
  isTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", {
    value: false,
    configurable: true,
  });
});

afterEach(() => {
  if (isTTY !== undefined) Object.defineProperty(process.stdin, "isTTY", isTTY);
  else Reflect.deleteProperty(process.stdin, "isTTY");
  vi.mocked(promptConfirmOrClosed).mockReset();
  vi.mocked(runOnlineBootstrap).mockReset();
  vi.mocked(connectToBroker).mockReset();
  vi.mocked(openEventStream).mockReset();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

interface KeptFolder {
  configFile: string;
  keyFile: string;
}

/** A kept configuration whose terms match {@link sampleToken}'s, over SFTP
 * unless `connection` names another, with `extra` merged in, and a key file
 * holding a secret unless `keyFile` is false. */
function keptFolder(
  params: {
    extra?: Partial<ExchangeSpec>;
    keyFile?: boolean;
    current?: KeyFile;
  } = {},
): KeptFolder {
  const configFile = path.join(dir, "alcove.yaml");
  const keyFile = path.join(dir, ".alcove.key");
  saveConfig(configFile, {
    connection: { channel: "sftp", server: { ...KEPT_SERVER } },
    linkageTerms: sampleTerms("Agency B"),
    ...params.extra,
  });
  if (params.keyFile !== false)
    fs.writeFileSync(
      keyFile,
      serializeKeyFile(
        params.current ?? { sharedSecret: generateSharedSecret() },
      ),
      { mode: 0o600 },
    );
  return { configFile, keyFile };
}

/** Every file under the test folder with its bytes. */
function snapshot(): Record<string, string> {
  return Object.fromEntries(
    fs
      .readdirSync(dir, { recursive: true, encoding: "utf8" })
      .sort()
      .map((entry) => [entry, fs.readFileSync(path.join(dir, entry), "utf8")]),
  );
}

interface ReviewRun {
  exitCodes: unknown[];
  stdout: string;
  stderr: string;
}

/** Run `alcove accept --review-only` over `token` with the folder's paths, or
 * `alcove accept` with `flags` in place of `--review-only`. */
async function review(
  folder: KeptFolder,
  token: InvitationToken,
  flags: Record<string, unknown> = { "review-only": true },
): Promise<ReviewRun> {
  const invitationFile = path.join(
    fs.mkdtempSync(path.join(tmpdir(), "alcove-review-kept-invitation-")),
    "invitation.txt",
  );
  fs.writeFileSync(invitationFile, await encodeInvitation(token));
  const argv = {
    _: [],
    $0: "alcove",
    args: [`@${invitationFile}`],
    ...flags,
    "config-file": folder.configFile,
    "key-file": folder.keyFile,
    "log-level": "info",
    record: false,
  } as unknown as Arguments;
  const exit = captureProcessExit();
  const stdio = captureStdio();
  let exitCodes: unknown[];
  try {
    await runToExit(() => acceptHandler(argv));
  } finally {
    exitCodes = exit.mock.calls.map((call) => call[0]);
    stdio.restore();
    exit.mockRestore();
    fs.rmSync(path.dirname(invitationFile), { recursive: true, force: true });
  }
  return {
    exitCodes,
    stdout: stdio.stdoutWrites.join(""),
    stderr: stdio.stderrWrites.join(""),
  };
}

/** The lines on stderr without their log times, to compare two runs. */
function untimed(run: ReviewRun): string {
  return run.stderr.replace(/^\[[0-9T:.-]+Z\] /gm, "");
}

function outputOf(run: ReviewRun): InvitationReviewOutput {
  expect(run.stdout).toMatch(/^[\x20-\x7e]*\n$/);
  return JSON.parse(run.stdout) as InvitationReviewOutput;
}

function keptConfigurationOf(run: ReviewRun): ReviewedKeptConfiguration {
  expect(run.exitCodes, run.stderr).toEqual([]);
  const output = outputOf(run);
  if (output.status !== "review" || output.keptConfiguration === undefined)
    throw new Error(
      `expected a review over a kept configuration: ${run.stdout}`,
    );
  return output.keptConfiguration;
}

function expectNothingAskedOrDialed(): void {
  expect(promptConfirmOrClosed).not.toHaveBeenCalled();
  expect(runOnlineBootstrap).not.toHaveBeenCalled();
  expect(connectToBroker).not.toHaveBeenCalled();
  expect(openEventStream).not.toHaveBeenCalled();
}

describe("accept --review-only over a kept configuration", () => {
  test("states each write accepting would make and the settings that govern, and changes no file", async () => {
    const metadata = inferMetadataForEveryColumn(
      [...LINKAGE_COLUMNS, "visit_count"],
      [],
    );
    const sent = metadata.map((column) =>
      column.name === "visit_count"
        ? { ...column, role: "payload" as const, isPayload: true }
        : column,
    );
    const folder = keptFolder({
      extra: {
        signing: { mode: "none", partnerFingerprint: PINNED },
        metadata: sent,
      },
    });
    const before = snapshot();
    const token: InvitationToken = {
      ...sampleToken(FUTURE(), {
        channel: "sftp",
        host: "other.example.org",
        path: "/elsewhere",
      }),
      inviterSigningFingerprint: INVITER_FINGERPRINT,
      inviterRetainsFiles: true,
    };

    const run = await review(folder, token);

    const output = outputOf(run);
    expect(output).toMatchObject({
      version: INVITATION_REVIEW_OUTPUT_VERSION,
      status: "review",
      invitation: reviewedInvitation(token),
      demoSiteLink: false,
    });
    expect(keptConfigurationOf(run)).toEqual({
      secret: "replaced",
      secretExpires: token.expires,
      partnerPinReplaced: { pinned: PINNED, invitation: INVITER_FINGERPRINT },
      recordsPartnerDeduplicate: false,
      retainModeSettings: [
        "retain_files",
        "lockless_rendezvous",
        "timestamp_in_filename",
      ],
      keptSettings: [
        {
          setting: "sftpServer",
          invitation: "other.example.org",
          kept: "sftp.example.org",
        },
        { setting: "folder", invitation: "/elsewhere", kept: "/drop" },
      ],
      columnsSent: ["visit_count"],
      signing: { mode: "none" },
    });
    expect(snapshot()).toEqual(before);
    expectNothingAskedOrDialed();
  });

  test("a kept webrtc configuration's allowed relays mark each relay the invitation names", async () => {
    const folder = keptFolder({
      extra: {
        connection: {
          channel: "webrtc",
          server: { host: "peer.example.org", path: "/psi" },
          allowedRelays: ["relay.example.org:3478"],
        },
        expectedPartnerDeduplicate: false,
      },
    });
    const before = snapshot();
    const token = sampleToken(FUTURE(), {
      channel: "webrtc",
      host: "peer.example.org",
      path: "/psi",
      relay: { turn: [ALLOWED_TURN, OTHER_TURN] },
    });

    const kept = keptConfigurationOf(await review(folder, token));

    expect(kept.invitationRelay).toBe("set");
    expect(kept.allowedRelays).toEqual(["relay.example.org:3478"]);
    expect(kept.relayAllowances).toEqual([
      { kind: "turn", url: ALLOWED_TURN, allowed: true },
      { kind: "turn", url: OTHER_TURN, allowed: false },
    ]);
    expect(kept.recordsPartnerDeduplicate).toBeUndefined();
    expect(kept.keptSettings).toEqual([]);
    expect(snapshot()).toEqual(before);
  });

  const OWN_TURN = "turn:own.example.org:3478";
  const OWN_WEBSOCKET = "wss://own.example.org/relay";
  const PARTNER_WEBSOCKET = "wss://partner.example.net/relay";
  const TOKEN = "provider-api-token-0123456789";
  const PROVIDER = {
    provider: "cloudflare" as const,
    keyId: "0123456789abcdef0123456789abcdef",
    apiToken: TOKEN,
  };
  const own = { url: OWN_TURN, username: "user", credential: "turn-password" };

  test.each<{
    runs: string;
    kept: Partial<WebRTCConnectionConfig>;
    relay?: RelayLocator;
    expected: ReviewedKeptConfiguration["runRelays"];
  }>([
    {
      runs: "no relay where neither side names one",
      kept: {},
      expected: [],
    },
    {
      runs: "the partner's first TURN server and WebSocket relay where the file names none",
      kept: {},
      relay: { turn: [ALLOWED_TURN, OTHER_TURN], websocket: PARTNER_WEBSOCKET },
      expected: [
        { kind: "turn", namedBy: "invitation", url: ALLOWED_TURN },
        { kind: "websocket", namedBy: "invitation", url: PARTNER_WEBSOCKET },
      ],
    },
    {
      runs: "the file's own first TURN server, then either WebSocket relay",
      kept: { turn: [own], websocketRelay: OWN_WEBSOCKET },
      relay: { turn: [ALLOWED_TURN], websocket: PARTNER_WEBSOCKET },
      expected: [
        { kind: "turn", namedBy: "configuration", url: OWN_TURN },
        { kind: "websocket", namedBy: "configuration", url: OWN_WEBSOCKET },
        { kind: "websocket", namedBy: "invitation", url: PARTNER_WEBSOCKET },
      ],
    },
    {
      runs: "the relays each side names",
      kept: { turn: [own], websocketRelay: OWN_WEBSOCKET },
      relay: { turn: [OWN_TURN], websocket: OWN_WEBSOCKET },
      expected: [
        { kind: "turn", namedBy: "both", url: OWN_TURN },
        { kind: "websocket", namedBy: "both", url: OWN_WEBSOCKET },
      ],
    },
    {
      runs: "the file's own provider, by its name alone",
      kept: { turn: [PROVIDER] },
      relay: { turn: [ALLOWED_TURN] },
      expected: [
        {
          kind: "turnProvider",
          namedBy: "configuration",
          provider: "cloudflare",
        },
      ],
    },
    {
      runs: "the partner's where the file's allowed relays leave its own out",
      kept: {
        turn: [PROVIDER, own],
        allowedRelays: ["relay.example.org:3478"],
      },
      relay: { turn: [OTHER_TURN, ALLOWED_TURN], websocket: PARTNER_WEBSOCKET },
      expected: [{ kind: "turn", namedBy: "invitation", url: ALLOWED_TURN }],
    },
    {
      runs: "none where the file's allowed relays leave out every one",
      kept: { turn: [own], allowedRelays: [] },
      relay: { turn: [ALLOWED_TURN] },
      expected: [],
    },
    {
      runs: "not one the file records from an earlier invitation",
      kept: { invitationRelay: { turn: [OTHER_TURN] } },
      expected: [],
    },
  ])(
    "states the relays the run uses: $runs",
    async ({ kept, relay, expected }) => {
      const folder = keptFolder({
        extra: {
          connection: {
            channel: "webrtc",
            server: { host: "peer.example.org", path: "/psi" },
            ...kept,
          },
        },
      });
      const run = await review(
        folder,
        sampleToken(FUTURE(), {
          channel: "webrtc",
          host: "peer.example.org",
          path: "/psi",
          ...(relay !== undefined && { relay }),
        }),
      );
      expect(keptConfigurationOf(run).runRelays).toEqual(expected);
      for (const secret of [TOKEN, PROVIDER.keyId, "turn-password"])
        expect(run.stdout).not.toContain(secret);
    },
  );

  test("an endpoint no exchange can use is refused, as accept refuses it, and no file changes", async () => {
    const folder = keptFolder();
    const before = snapshot();
    const token = sampleToken(FUTURE(), {
      channel: "sftp",
      host: "sftp://sftp.example.org",
    });
    const run = await review(folder, token);
    const accepted = await review(folder, token, { "consent-to-terms": true });

    expect(run.exitCodes).toEqual([64]);
    expect(outputOf(run)).toMatchObject({ reason: "unusableSetting" });
    expect(run.stderr).toContain("the SFTP server's address");
    expect(untimed(run)).toBe(untimed(accepted));
    expect(snapshot()).toEqual(before);
  });

  test("with no key stored, accepting stores the first secret and writes the first pin", async () => {
    const folder = keptFolder({ keyFile: false });
    const before = snapshot();
    const token: InvitationToken = {
      ...sampleToken(FUTURE(), SFTP_ENDPOINT),
      inviterSigningFingerprint: INVITER_FINGERPRINT,
    };

    const kept = keptConfigurationOf(await review(folder, token));

    expect(kept.secret).toBe("stored");
    expect(kept.secretExpires).toBeUndefined();
    expect(kept.partnerPinWritten).toBe(INVITER_FINGERPRINT);
    expect(kept.partnerPinReplaced).toBeUndefined();
    expect(snapshot()).toEqual(before);
    expect(fs.existsSync(folder.keyFile)).toBe(false);
  });

  test("an invitation whose terms differ is refused as accept refuses it, and no file changes", async () => {
    const terms = sampleTerms("Agency B");
    terms.algorithm = "psi-c";
    const folder = keptFolder({ extra: { linkageTerms: terms } });
    const before = snapshot();

    const run = await review(folder, sampleToken(FUTURE(), SFTP_ENDPOINT));

    expect(run.exitCodes).toEqual([64]);
    expect(outputOf(run)).toEqual({
      version: INVITATION_REVIEW_OUTPUT_VERSION,
      status: "refused",
      reason: "keptConfiguration",
    });
    expect(run.stderr).toContain("algorithm");
    expect(run.stderr).toContain(
      "This invitation is not taken into it or its key.",
    );
    expect(snapshot()).toEqual(before);
    expectNothingAskedOrDialed();
  });

  test.each([
    { stored: "no key stored", keyFile: false },
    { stored: "a key stored", keyFile: true },
  ])(
    "with $stored, a kept output that does not mirror the invitation's is reviewed with the settings to change",
    async ({ keyFile }) => {
      const base = sampleToken(FUTURE(), SFTP_ENDPOINT);
      const token: InvitationToken = {
        ...base,
        linkageTerms: {
          ...base.linkageTerms,
          output: { expectsOutput: true, shareWithPartner: false },
        },
      };
      const keptWith = (output: LinkageTerms["output"]) =>
        keptFolder({
          extra: { linkageTerms: { ...sampleTerms("Agency B"), output } },
          keyFile,
        });

      const working = await review(
        keptWith({ expectsOutput: false, shareWithPartner: true }),
        token,
      );
      expect(keptConfigurationOf(working).secret).toBe(
        keyFile ? "replaced" : "stored",
      );
      expect(outputOf(working)).not.toHaveProperty("refusedRuns");

      const conflicting = keptWith({
        expectsOutput: true,
        shareWithPartner: true,
      });
      const before = snapshot();
      const reviewed = await review(conflicting, token);

      expect(reviewed.exitCodes).toEqual([]);
      expect(keptConfigurationOf(reviewed)).toEqual({
        ...keptConfigurationOf(working),
        ...(keyFile && { secretExpires: expect.any(String) }),
      });
      expect(outputOf(reviewed)).toMatchObject({
        status: "review",
        refusedRuns: {
          reasons: [],
          settings: [
            {
              setting: "linkage_terms.output.expects_output",
              kept: "true",
              required: "false",
            },
          ],
        },
      });
      expect(snapshot()).toEqual(before);
      expectNothingAskedOrDialed();
    },
  );

  test.each([
    { stored: "no key stored", keyFile: false },
    { stored: "a key stored", keyFile: true },
  ])(
    "with $stored, an invitation every run refuses is reviewed with the reason",
    async ({ keyFile }) => {
      const base = sampleToken(FUTURE(), SFTP_ENDPOINT);
      for (const { terms, reasons } of [
        {
          terms: { output: { expectsOutput: false, shareWithPartner: false } },
          reasons: ["neither you nor your partner expects output"],
        },
        {
          terms: {
            legalAgreement: {
              reference: "DSA-1",
              expirationDate: "2000-01-01",
            },
          },
          reasons: ["legal agreement expired on 2000-01-01"],
        },
      ]) {
        const folder = keptFolder({
          extra: { linkageTerms: { ...sampleTerms("Agency B"), ...terms } },
          keyFile,
        });
        const before = snapshot();
        const reviewed = await review(folder, {
          ...base,
          linkageTerms: { ...base.linkageTerms, ...terms },
        });

        expect(reviewed.exitCodes).toEqual([]);
        expect(outputOf(reviewed)).toMatchObject({
          status: "review",
          keptConfiguration: { secret: keyFile ? "replaced" : "stored" },
          refusedRuns: { reasons, settings: [] },
        });
        expect(snapshot()).toEqual(before);
      }
      expectNothingAskedOrDialed();
    },
  );

  test("a kept grouping the invitation's terms cannot hold is refused as accept refuses it", async () => {
    const folder = keptFolder({
      extra: {
        linkageTerms: { ...sampleTerms("Agency B"), deduplicate: true },
      },
      keyFile: false,
    });
    const before = snapshot();
    const token = sampleToken(FUTURE(), SFTP_ENDPOINT);

    const run = await review(folder, {
      ...token,
      linkageTerms: {
        ...token.linkageTerms,
        output: { expectsOutput: true, shareWithPartner: false },
      },
    });

    expect(run.exitCodes).toEqual([64]);
    expect(outputOf(run)).toEqual({
      version: INVITATION_REVIEW_OUTPUT_VERSION,
      status: "refused",
      reason: "keptConfiguration",
    });
    expect(run.stderr).toContain("clear your own deduplicate setting");
    expect(snapshot()).toEqual(before);
    expectNothingAskedOrDialed();
  });

  test("an invitation failing the signing identity and the terms checks is refused for the first as accept refuses it", async () => {
    const identityFile = path.join(dir, "signing-identity.json");
    saveSigningIdentity(
      identityFile,
      await generateSigningIdentity("Agency Z"),
    );
    const folder = keptFolder({
      extra: { signing: { mode: "none", identityFile } },
    });
    const before = snapshot();
    const base = sampleToken(FUTURE(), SFTP_ENDPOINT);
    const failsTerms: InvitationToken = {
      ...base,
      linkageTerms: {
        ...base.linkageTerms,
        output: { expectsOutput: true, shareWithPartner: false },
        payload: { send: [{ name: "col" }] },
      },
    };
    const failsBoth: InvitationToken = {
      ...failsTerms,
      inviterSigningFingerprint: INVITER_FINGERPRINT,
    };
    const accepting = { "consent-to-terms": true };
    const wrongName = 'is bound to the name "Agency Z"';

    const termsReviewed = await review(folder, failsTerms);
    const termsAccepted = await review(folder, failsTerms, accepting);
    const bothReviewed = await review(folder, failsBoth);
    const bothAccepted = await review(folder, failsBoth, accepting);

    expect(outputOf(termsReviewed)).toMatchObject({ reason: "terms" });
    expect(untimed(termsReviewed)).toBe(untimed(termsAccepted));
    expect(outputOf(bothReviewed)).toMatchObject({
      status: "refused",
      reason: "keptConfiguration",
    });
    expect(bothReviewed.stderr).toContain(wrongName);
    expect(bothReviewed.stderr).not.toContain("pad_left");
    expect(untimed(bothReviewed)).toBe(untimed(bothAccepted));
    for (const run of [
      termsReviewed,
      termsAccepted,
      bothReviewed,
      bothAccepted,
    ])
      expect(run.exitCodes).toEqual([64]);
    expect(snapshot()).toEqual(before);
    expectNothingAskedOrDialed();
  });

  test.each([
    { stored: "no key stored", keyFile: false },
    { stored: "a key stored", keyFile: true },
  ])(
    "with $stored, a kept signing key for another name is refused as accept refuses it",
    async ({ keyFile }) => {
      const identityFile = path.join(dir, "identity.json");
      saveSigningIdentity(
        identityFile,
        await generateSigningIdentity("Agency Z"),
      );
      const folder = keptFolder({
        extra: { signing: { mode: "certificate", identityFile } },
        keyFile,
      });
      const before = snapshot();
      const token = sampleToken(FUTURE(), SFTP_ENDPOINT);

      const run = await review(folder, token);
      const accepted = await review(folder, token, {
        "consent-to-terms": true,
      });

      expect(run.exitCodes).toEqual([64]);
      expect(outputOf(run)).toMatchObject({
        status: "refused",
        reason: "keptConfiguration",
      });
      const refusal =
        'The signing key is bound to "Agency Z"; linkage_terms.identity is ' +
        '"Agency B".';
      expect(run.stderr).toContain(refusal);
      expect(accepted.exitCodes).toEqual([64]);
      expect(accepted.stderr).toContain(refusal);
      const named = await review(folder, token, {
        "review-only": true,
        identity: "Agency Z",
      });
      expect(named.exitCodes, named.stderr).toEqual([]);
      expect(named.stderr).not.toContain("has no effect");
      const otherwise = await review(folder, token, {
        "review-only": true,
        identity: "Agency Y",
      });
      expect(otherwise.exitCodes).toEqual([64]);
      expect(outputOf(otherwise)).toMatchObject({
        status: "refused",
        reason: "keptConfiguration",
      });
      expect(otherwise.stderr).toContain(
        "Run this command again with --identity giving the name the key is " +
          "bound to",
      );
      expect(otherwise.stderr).toContain(
        'The signing key is bound to "Agency Z"; --identity is "Agency Y".',
      );
      expect(snapshot()).toEqual(before);
      expectNothingAskedOrDialed();
    },
  );

  test.each(
    [
      { replaced: "for another name", contents: "Agency Z" },
      { replaced: "missing", contents: undefined },
    ].flatMap((key) => [
      { ...key, named: "for this party", name: "Agency B" },
      { ...key, named: "for another name", name: "Agency Y" },
    ]),
  )(
    "--identity-file naming a key $named, in place of a default key that is $replaced, is reviewed as accept takes it",
    async ({ contents, name }) => {
      const configHome = path.join(dir, "config-home");
      for (const [variable, value] of Object.entries(
        configHomeVariables(configHome),
      ))
        vi.stubEnv(variable, value);
      const defaults = path.join(configHome, "alcove");
      fs.mkdirSync(defaults, { recursive: true, mode: 0o700 });
      if (contents !== undefined)
        saveSigningIdentity(
          path.join(defaults, "alcove-signing-identity.json"),
          await generateSigningIdentity(contents),
        );
      const identityFile = path.join(dir, "identity.json");
      saveSigningIdentity(identityFile, await generateSigningIdentity(name));
      const folder = keptFolder({
        extra: { signing: { mode: "certificate" } },
      });
      const files = [folder.configFile, folder.keyFile];
      const contentsOf = () =>
        files.map((file) => fs.readFileSync(file, "utf8"));
      const before = contentsOf();
      const token = {
        ...sampleToken(FUTURE(), SFTP_ENDPOINT),
        inviterSigningFingerprint: INVITER_FINGERPRINT,
      };
      const flags = { "identity-file": identityFile };

      const reviewed = await review(folder, token, {
        "review-only": true,
        ...flags,
      });
      expect(contentsOf()).toEqual(before);
      const accepted = await review(folder, token, {
        "consent-to-terms": true,
        ...flags,
      });

      expect(accepted.exitCodes).toEqual(reviewed.exitCodes);
      if (name === "Agency B") {
        expect(keptConfigurationOf(reviewed).setsCertificateSigning).toEqual({
          identityFile: "identity.json",
          fingerprint: expect.any(String),
        });
        expect(fs.readFileSync(folder.configFile, "utf8")).toContain(
          "identity_file: identity.json",
        );
      } else {
        expect(reviewed.exitCodes).toEqual([64]);
        expect(outputOf(reviewed)).toMatchObject({
          status: "refused",
          reason: "keptConfiguration",
        });
        expect(reviewed.stderr).toContain('is bound to the name "Agency Y"');
        expect(accepted.stderr).toContain('is bound to the name "Agency Y"');
        expect(contentsOf()).toEqual(before);
      }
    },
  );

  test("--identity-file is compared with --identity where it is given", async () => {
    const identityFile = path.join(dir, "identity.json");
    saveSigningIdentity(
      identityFile,
      await generateSigningIdentity("Agency Z"),
    );
    const folder = keptFolder({ extra: { signing: { mode: "certificate" } } });
    const token = {
      ...sampleToken(FUTURE(), SFTP_ENDPOINT),
      inviterSigningFingerprint: INVITER_FINGERPRINT,
    };
    const as = (identity: string) =>
      review(folder, token, {
        "review-only": true,
        "identity-file": identityFile,
        identity,
      });
    const named = await as("Agency Z");
    expect(named.exitCodes, named.stderr).toEqual([]);
    expect(keptConfigurationOf(named).setsCertificateSigning).toMatchObject({
      identityFile: "identity.json",
    });
    const otherwise = await as("Agency Y");
    expect(otherwise.exitCodes).toEqual([64]);
    expect(outputOf(otherwise)).toMatchObject({
      status: "refused",
      reason: "keptConfiguration",
    });
    expect(otherwise.stderr).toContain(
      'The signing key is bound to "Agency Z"; --identity is "Agency Y".',
    );
  });

  test("an invitation holding the stored secret is refused as in use", async () => {
    const token = sampleToken(FUTURE(), SFTP_ENDPOINT);
    const folder = keptFolder({
      current: { sharedSecret: token.sharedSecret },
    });
    const before = snapshot();

    const run = await review(folder, token);

    expect(run.exitCodes).toEqual([64]);
    expect(outputOf(run)).toMatchObject({
      status: "refused",
      reason: "keptConfiguration",
    });
    expect(run.stderr).toContain("already hold this invitation's secret");
    expect(snapshot()).toEqual(before);
  });

  test("with no configuration at --config-file, the line is the invitation's review alone", async () => {
    const folder = {
      configFile: path.join(dir, "alcove.yaml"),
      keyFile: path.join(dir, ".alcove.key"),
    };
    const token = sampleToken(FUTURE(), SFTP_ENDPOINT);

    const run = await review(folder, token);

    expect(run.exitCodes).toEqual([]);
    expect(outputOf(run)).toEqual({
      version: INVITATION_REVIEW_OUTPUT_VERSION,
      status: "review",
      invitation: reviewedInvitation(token),
      demoSiteLink: false,
    });
    expect(snapshot()).toEqual({});
  });
});
