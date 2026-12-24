import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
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

  test("a kept webrtc configuration exempts the endpoint's coordination server from the dial check, as accept does", async () => {
    const folder = keptFolder({
      extra: {
        connection: {
          channel: "webrtc",
          server: { host: "peer.example.org", path: "/psi" },
        },
      },
    });
    const run = await review(
      folder,
      sampleToken(FUTURE(), {
        channel: "webrtc",
        host: "peer.example.org:9000",
        path: "/psi",
      }),
    );
    expect(keptConfigurationOf(run).keptSettings).toEqual([
      {
        setting: "coordinationServer",
        invitation: "peer.example.org:9000/psi",
        kept: "peer.example.org/psi",
      },
    ]);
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

  test("a kept session-derived signing mode is refused, and reviewed where accepting turns signing on", async () => {
    const identityFile = path.join(dir, "signing-identity.json");
    saveSigningIdentity(
      identityFile,
      await generateSigningIdentity("Agency B"),
    );
    const folder = keptFolder({
      extra: { signing: { mode: "session-derived", identityFile } },
      keyFile: false,
    });
    const before = snapshot();
    const token = sampleToken(FUTURE(), SFTP_ENDPOINT);

    const refused = await review(folder, token);
    expect(refused.exitCodes).toEqual([64]);
    expect(outputOf(refused)).toMatchObject({
      status: "refused",
      reason: "keptConfiguration",
    });
    expect(refused.stderr).toContain('"session-derived" is not built');

    const signing = await review(folder, {
      ...token,
      inviterSigningFingerprint: INVITER_FINGERPRINT,
    });
    expect(keptConfigurationOf(signing).setsCertificateSigning).toEqual({
      identityFile: path.basename(identityFile),
    });
    expect(snapshot()).toEqual(before);
    expectNothingAskedOrDialed();
  });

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
    const key = base.linkageTerms.linkageKeys[0];
    const failsTerms: InvitationToken = {
      ...base,
      linkageTerms: {
        ...base.linkageTerms,
        linkageKeys: [
          {
            ...key,
            elements: [
              { ...key.elements[0], transform: [{ function: "pad_left" }] },
            ],
          },
        ],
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
    expect(termsReviewed.stderr).toContain("pad_left");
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
