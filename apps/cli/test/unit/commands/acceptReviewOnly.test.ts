import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";
import { DEMO_SITE_ORIGIN } from "@alcove/core/config/demoSiteLink";
import {
  encodeInvitation,
  MAX_RAW_INVITATION_LENGTH,
} from "@alcove/core/config/invitation";
import { UsageError } from "@alcove/errors/errors";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { WARNING_MESSAGE_MAX_DISPLAY_LENGTH } from "@alcove/untrusted-text/sanitizeForDisplay";
import type {
  ConnectionEndpoint,
  InvitationToken,
  WebRTCEndpoint,
} from "@alcove/core/config/invitation";

import {
  INVITATION_REVIEW_OUTPUT_VERSION,
  type InvitationRefusalReason,
  type InvitationReviewOutput,
} from "@alcove/cli-contract";

vi.mock("../../../src/util/prompt", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/util/prompt")
  >("../../../src/util/prompt");
  return { ...actual, promptConfirmOrClosed: vi.fn(), promptFreeText: vi.fn() };
});
// Every client a run reaches the network through, and the event stream, so
// the mode is shown to construct and call none of them.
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
vi.mock("../../../src/invitationRelayEnrollment", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/invitationRelayEnrollment")
  >("../../../src/invitationRelayEnrollment");
  return { ...actual, enrollAtInvitationRelay: vi.fn() };
});
vi.mock("../../../src/connection/webrtc/websocketRelayDial", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/connection/webrtc/websocketRelayDial")
  >("../../../src/connection/webrtc/websocketRelayDial");
  return { ...actual, webSocketRelayDialsFor: vi.fn() };
});
vi.mock("../../../src/eventStream", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/eventStream")
  >("../../../src/eventStream");
  return { ...actual, openEventStream: vi.fn() };
});

import {
  handler as acceptHandler,
  reviewOnlyInvitation,
} from "../../../src/commands/accept";
import { connectToBroker } from "../../../src/connection/webrtc/brokerClient";
import { webSocketRelayDialsFor } from "../../../src/connection/webrtc/websocketRelayDial";
import { openEventStream } from "../../../src/eventStream";
import { enrollAtInvitationRelay } from "../../../src/invitationRelayEnrollment";
import { reviewedInvitation } from "../../../src/invitationReview";
import {
  INVITATION_TEXT_REFUSAL_TEXT,
  LINK_TRANSCRIPTION_FAULT_TEXT,
} from "../../../src/invitationText";
import { runOnlineBootstrap } from "../../../src/onlineBootstrap";
import { asciiSafeJsonText } from "../../../src/util/jsonLine";
import { promptConfirmOrClosed } from "../../../src/util/prompt";
import { captureProcessExit, runToExit } from "../../exitCapture";
import { FUTURE, sampleToken } from "../../invitationDisplayTestSupport";
import { captureStdio } from "../../loggingTestSupport";
import { encodeRawInvitation } from "../../support";

const RELAY_ENDPOINT: ConnectionEndpoint = {
  channel: "webrtc",
  host: "peer.example.org",
  path: "/psi",
  relay: {
    turn: ["turn:relay.example.org:3478"],
    websocket: "wss://relay.example.org/ws",
    websocketExchangeId: "partner-exchange-id",
  },
};

let dir: string;
let counter = 0;
let isTTY: PropertyDescriptor | undefined;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-accept-review-"));
  // No terminal: the mode asks nothing, so it runs where accept would refuse.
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
  vi.mocked(enrollAtInvitationRelay).mockReset();
  vi.mocked(webSocketRelayDialsFor).mockReset();
  vi.mocked(openEventStream).mockReset();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Write `contents` to a file in the test folder, returning its path. */
function writeInvitationFile(contents: string): string {
  const file = path.join(dir, `invitation-${counter++}.txt`);
  fs.writeFileSync(file, contents);
  return file;
}

/** Every path under the test folder, so a test can show none was added. */
function filesUnder(root: string): string[] {
  return fs
    .readdirSync(root, { recursive: true, encoding: "utf8" })
    .map((entry) => path.join(root, entry))
    .sort();
}

interface ReviewRun {
  exitCodes: unknown[];
  stdout: string;
  stderr: string;
  filesBefore: string[];
  filesAfter: string[];
  argv: Arguments;
}

/** Run `alcove accept --review-only @<file>` over `contents`. */
async function review(
  contents: string,
  extra: Record<string, unknown> = {},
): Promise<ReviewRun> {
  const file = writeInvitationFile(contents);
  const argv = {
    _: [],
    $0: "alcove",
    args: [`@${file}`],
    "review-only": true,
    "config-file": path.join(dir, "alcove.yaml"),
    "key-file": path.join(dir, ".alcove.key"),
    "log-level": "info",
    record: false,
    ...extra,
  } as unknown as Arguments;
  const filesBefore = filesUnder(dir);
  const exit = captureProcessExit();
  const stdio = captureStdio();
  let exitCodes: unknown[];
  try {
    await runToExit(() => acceptHandler(argv));
  } finally {
    exitCodes = exit.mock.calls.map((call) => call[0]);
    stdio.restore();
    exit.mockRestore();
  }
  return {
    exitCodes,
    stdout: stdio.stdoutWrites.join(""),
    stderr: stdio.stderrWrites.join(""),
    filesBefore,
    filesAfter: filesUnder(dir),
    argv,
  };
}

/** The run's one stdout line, parsed, asserting it is the only line and is
 * printable ASCII. */
function outputOf(run: ReviewRun): InvitationReviewOutput {
  expect(run.stdout).toMatch(/^[\x20-\x7e]*\n$/);
  return JSON.parse(run.stdout) as InvitationReviewOutput;
}

function expectNothingWrittenOrDialed(run: ReviewRun): void {
  expect(run.filesAfter).toEqual(run.filesBefore);
  expect(fs.existsSync(run.argv["config-file"] as string)).toBe(false);
  expect(fs.existsSync(run.argv["key-file"] as string)).toBe(false);
  expect(promptConfirmOrClosed).not.toHaveBeenCalled();
  expect(runOnlineBootstrap).not.toHaveBeenCalled();
  expect(connectToBroker).not.toHaveBeenCalled();
  expect(enrollAtInvitationRelay).not.toHaveBeenCalled();
  expect(webSocketRelayDialsFor).not.toHaveBeenCalled();
  expect(openEventStream).not.toHaveBeenCalled();
}

describe("accept --review-only: a valid invitation", () => {
  test("prints the review on one line, exits 0, and writes and dials nothing", async () => {
    const token = sampleToken(FUTURE(), RELAY_ENDPOINT);
    const run = await review(await encodeInvitation(token));

    expect(run.exitCodes).toEqual([]);
    const output = outputOf(run);
    expect(output).toEqual({
      version: INVITATION_REVIEW_OUTPUT_VERSION,
      status: "review",
      invitation: reviewedInvitation(token),
      demoSiteLink: false,
    });
    if (output.status !== "review") return;
    expect(output.invitation.linkageTerms.identity).toBe("Inviter Org");
    expect(output.invitation.connectionEndpoint).toEqual({
      channel: "webrtc",
      host: "peer.example.org",
      path: "/psi",
      relay: {
        turn: ["turn:relay.example.org:3478"],
        websocket: "wss://relay.example.org/ws",
      },
    });
    expectNothingWrittenOrDialed(run);
  });

  test.each([
    {
      reason: "legal agreement expired on 2000-01-01",
      terms: {
        legalAgreement: { reference: "DSA-1", expirationDate: "2000-01-01" },
      },
    },
    {
      reason: "neither you nor your partner expects output",
      terms: { output: { expectsOutput: false, shareWithPartner: false } },
    },
  ])("states why every run would be refused: $reason", async (refused) => {
    const base = sampleToken(FUTURE());
    const token: InvitationToken = {
      ...base,
      linkageTerms: { ...base.linkageTerms, ...refused.terms },
    };
    const run = await review(await encodeInvitation(token));

    expect(run.exitCodes).toEqual([]);
    expect(outputOf(run)).toEqual({
      version: INVITATION_REVIEW_OUTPUT_VERSION,
      status: "review",
      invitation: reviewedInvitation(token),
      demoSiteLink: false,
      refusedRuns: { reasons: [refused.reason], settings: [] },
    });
    expectNothingWrittenOrDialed(run);
  });

  test("states whether the invitation was read from a demo-site link", async () => {
    const encoded = await encodeInvitation(sampleToken(FUTURE()));
    const demo = outputOf(
      await review(`Join me:\n${DEMO_SITE_ORIGIN}/accept#${encoded}\n`),
    );
    const other = outputOf(
      await review(`https://app.example.org/accept#${encoded}\n`),
    );

    expect(demo).toMatchObject({ status: "review", demoSiteLink: true });
    expect(other).toMatchObject({ status: "review", demoSiteLink: false });
  });

  test("states no secret the token holds", async () => {
    const token = sampleToken(FUTURE(), RELAY_ENDPOINT);
    const run = await review(await encodeInvitation(token));

    expect(run.stdout).not.toContain(token.sharedSecret);
    expect(run.stderr).not.toContain(token.sharedSecret);
    expect(run.stdout).not.toContain("sharedSecret");
    expect(run.stdout).not.toContain("partner-exchange-id");
  });

  test("states a field name outside ASCII and a param past the display cap as the invitation does", async () => {
    const base = sampleToken(FUTURE());
    const key = base.linkageTerms.linkageKeys[0];
    const name = "Prénom \\ 名";
    // At the schema's pattern bound, escaped for display past the 4096 cap.
    const pattern = `${"Ā".repeat(990)}\\d+`;
    expect(
      redactAndSanitizeForDisplay(pattern, {
        maxLength: WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
      }),
    ).not.toContain("\\d+");
    const token: InvitationToken = {
      ...base,
      linkageTerms: {
        ...base.linkageTerms,
        linkageFields: [{ name, type: "first_name" }],
        linkageKeys: [
          {
            ...key,
            elements: [
              {
                field: name,
                transform: [{ function: "filter_regex", params: { pattern } }],
              },
            ],
          },
        ],
      },
    };
    const run = await review(await encodeRawInvitation(token));

    const output = outputOf(run);
    if (output.status !== "review") throw new Error("not reviewed");
    expect(output.invitation.linkageTerms.linkageFields[0].name).toBe(name);
    const element = output.invitation.linkageTerms.linkageKeys[0].elements[0];
    expect(element.field).toBe(name);
    expect(element.transform?.[0].params).toEqual({ pattern });
  });

  test("copies every string as the token holds it, which the line writes as printable ASCII", () => {
    // Built past the schema, which refuses this text in most of these places,
    // so every string the review copies is shown kept whole.
    const h = "x‮\u001b[31m";
    const base = sampleToken(FUTURE());
    const token: InvitationToken = {
      ...base,
      expires: h,
      inviterSigningFingerprint: h,
      connectionEndpoint: {
        channel: "webrtc",
        host: h,
        path: h,
        relay: { turn: [h], stun: [h], websocket: h, registrar: h },
      },
      linkageTerms: {
        ...base.linkageTerms,
        identity: h,
        date: h,
        linkageFields: [
          {
            name: h,
            type: "first_name",
            constraints: { allowedCharacters: h, exclude: [h] },
          },
        ],
        linkageKeys: [
          {
            name: h,
            elements: [
              {
                field: h,
                name: h,
                transform: [{ function: h, params: { [h]: [h, { [h]: h }] } }],
              },
            ],
            swap: [h, h],
            condition: { missingField: h },
          },
        ],
        payload: {
          send: [{ name: h, description: h }],
          receive: [{ name: h, description: h }],
        },
        legalAgreement: { reference: h, purpose: h, expirationDate: h },
      },
    };
    const strings: string[] = [];
    const collect = (value: unknown): void => {
      if (typeof value === "string") strings.push(value);
      else if (Array.isArray(value)) value.forEach(collect);
      else if (value !== null && typeof value === "object")
        for (const [key, member] of Object.entries(value)) {
          strings.push(key);
          collect(member);
        }
    };
    const review = reviewedInvitation(token);
    collect(review);

    const fromPartner = strings.filter((text) => text.startsWith("x"));
    // Each of the 31 strings above, the keys of params included.
    expect(fromPartner).toEqual(Array.from({ length: 31 }, () => h));
    const line = asciiSafeJsonText(JSON.stringify(review));
    expect(line).toMatch(/^[\x20-\x7e]*$/);
    expect(JSON.parse(line)).toEqual(review);
  });

  test("copies a transform param named __proto__ as a member", () => {
    const base = sampleToken(FUTURE());
    const key = base.linkageTerms.linkageKeys[0];
    const params = JSON.parse('{"__proto__":{"polluted":true}}') as Record<
      string,
      unknown
    >;
    const review = reviewedInvitation({
      ...base,
      linkageTerms: {
        ...base.linkageTerms,
        linkageKeys: [
          {
            ...key,
            elements: [
              { ...key.elements[0], transform: [{ function: "f", params }] },
            ],
          },
        ],
      },
    });

    const copied =
      review.linkageTerms.linkageKeys[0].elements[0].transform?.[0].params;
    expect(Object.getPrototypeOf(copied)).toBe(Object.prototype);
    expect(JSON.stringify(copied)).toBe('{"__proto__":{"polluted":true}}');
  });
});

describe("accept --review-only: the command-line credential warning", () => {
  const notice =
    "the command line holds a credential as typed in the INVITATION " +
    "argument, which other users of this machine can see while the " +
    "command runs and your shell may keep in its history. Put each value " +
    "in a file of its own and pass its path with a leading @, e.g. " +
    '"@invitation.txt".';

  test("a literal invitation warns on stderr and stdout stays the one review line", async () => {
    const token = sampleToken(FUTURE(), RELAY_ENDPOINT);
    const encoded = await encodeInvitation(token);
    const run = await review("", { args: [encoded] });

    expect(run.exitCodes).toEqual([]);
    expect(run.stderr.split(notice)).toHaveLength(2);
    expect(outputOf(run)).toEqual({
      version: INVITATION_REVIEW_OUTPUT_VERSION,
      status: "review",
      invitation: reviewedInvitation(token),
      demoSiteLink: false,
    });
    expect(run.stdout.split("\n")).toHaveLength(2);
  });

  test("an @file invitation prints no such warning", async () => {
    const run = await review(
      await encodeInvitation(sampleToken(FUTURE(), RELAY_ENDPOINT)),
    );

    expect(run.exitCodes).toEqual([]);
    expect(run.stderr).not.toContain("the command line holds");
    expect(outputOf(run).status).toBe("review");
  });
});

describe("accept --review-only: a refused invitation", () => {
  async function refusedRun(contents: string): Promise<ReviewRun> {
    const run = await review(contents);
    expect(run.exitCodes).toEqual([64]);
    expectNothingWrittenOrDialed(run);
    return run;
  }

  test("a bad checksum prints its reason and exits 64", async () => {
    const encoded = await encodeInvitation(sampleToken(FUTURE()));
    const last = encoded.at(-1) === "A" ? "B" : "A";
    const run = await refusedRun(encoded.slice(0, -1) + last);

    expect(outputOf(run)).toEqual({
      version: INVITATION_REVIEW_OUTPUT_VERSION,
      status: "refused",
      reason: "checksumMismatch",
    });
    expect(run.stderr).toContain("invitation checksum mismatch");
  });

  test("a damaged invitation read from a link prints the cutOffLink reason", async () => {
    const encoded = await encodeInvitation(sampleToken(FUTURE()));
    const run = await refusedRun(
      `https://app.example.org/accept#${encoded.slice(0, -3)}\n`,
    );

    expect(outputOf(run)).toEqual({
      version: INVITATION_REVIEW_OUTPUT_VERSION,
      status: "refused",
      reason: "cutOffLink",
    });
    expect(run.stderr).toContain(LINK_TRANSCRIPTION_FAULT_TEXT);
  });

  test("a file holding only whitespace prints the empty reason", async () => {
    const run = await refusedRun(" \n\t\n");

    expect(outputOf(run)).toMatchObject({ status: "refused", reason: "empty" });
  });

  test("a token the schema refuses prints its reason and exits 64", async () => {
    const token = sampleToken(FUTURE());
    const run = await refusedRun(
      await encodeRawInvitation({
        ...token,
        linkageTerms: { ...token.linkageTerms, algorithm: "not-an-algorithm" },
      }),
    );

    expect(outputOf(run)).toEqual({
      version: INVITATION_REVIEW_OUTPUT_VERSION,
      status: "refused",
      reason: "schema",
    });
    expect(run.stdout).not.toContain(token.sharedSecret);
    expect(run.stderr).not.toContain(token.sharedSecret);
  });

  test("an expired invitation prints its reason and exits 64", async () => {
    // Past the encoder, which refuses an expiry already passed.
    const run = await refusedRun(
      await encodeRawInvitation(sampleToken("2000-01-01T00:00:00.000Z")),
    );

    expect(outputOf(run)).toMatchObject({
      status: "refused",
      reason: "expired",
    });
  });

  test("terms whose exchange cannot run print their reason and exit 64", async () => {
    const base = sampleToken(FUTURE());
    const key = base.linkageTerms.linkageKeys[0];
    const run = await refusedRun(
      await encodeInvitation({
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
      }),
    );

    expect(outputOf(run)).toMatchObject({ status: "refused", reason: "terms" });
  });

  test("terms whose mirrored form fails the schema print the terms reason and exit 64", async () => {
    const base = sampleToken(FUTURE());
    const run = await refusedRun(
      await encodeInvitation({
        ...base,
        linkageTerms: {
          ...base.linkageTerms,
          output: { expectsOutput: true, shareWithPartner: false },
          payload: { send: [{ name: "col" }] },
        },
      }),
    );

    expect(outputOf(run)).toMatchObject({ status: "refused", reason: "terms" });
  });

  test("a file holding no invitation prints its reason and none of its text", async () => {
    const run = await refusedRun(
      "Dear partner,\nThe quarterly meeting moves to Tuesday.\nRegards\n",
    );

    expect(outputOf(run)).toEqual({
      version: INVITATION_REVIEW_OUTPUT_VERSION,
      status: "refused",
      reason: "noLink",
    });
    for (const text of ["partner", "quarterly", "Tuesday", "Regards"]) {
      expect(run.stdout).not.toContain(text);
      expect(run.stderr).not.toContain(text);
    }
  });

  test("a file that cannot be read prints its reason and exits 64", async () => {
    const run = await review("", { args: [`@${path.join(dir, "absent")}`] });

    expect(run.exitCodes).toEqual([64]);
    expect(outputOf(run)).toMatchObject({
      status: "refused",
      reason: "unreadable",
    });
  });
});

/** A text core's readInvitationText refuses, by the reader's refusal and the
 * reason the review line gives it. */
const READER_REFUSED_TEXTS: Array<{
  refusal: keyof typeof INVITATION_TEXT_REFUSAL_TEXT;
  reason: InvitationRefusalReason;
  /** The INVITATION positional, given the contents' file path. */
  invitation: (file: string) => string;
  contents: () => Promise<string>;
}> = [
  {
    refusal: "empty",
    reason: "empty",
    // The reader's own refusal of a blank text, given as the argument: an
    // @-file holding only whitespace is refused before the reader runs.
    invitation: () => " \n\t\n",
    contents: () => Promise.resolve(""),
  },
  {
    refusal: "tooLong",
    reason: "tooLong",
    invitation: (file) => `@${file}`,
    contents: () => Promise.resolve("a".repeat(MAX_RAW_INVITATION_LENGTH + 1)),
  },
  {
    refusal: "noLink",
    reason: "noLink",
    invitation: (file) => `@${file}`,
    contents: () => Promise.resolve("Dear partner,\nSee you Tuesday.\n"),
  },
  {
    refusal: "cutOffLink",
    reason: "cutOffLink",
    invitation: (file) => `@${file}`,
    contents: () => Promise.resolve("https://app.example.org/accept#\n"),
  },
  {
    refusal: "differentLinks",
    reason: "differentLinks",
    invitation: (file) => `@${file}`,
    contents: async () => {
      const first = await encodeInvitation(sampleToken(FUTURE()));
      const second = await encodeInvitation(sampleToken(FUTURE()));
      return (
        `https://app.example.org/accept#${first}\n\n` +
        `https://app.example.org/accept#${second}\n`
      );
    },
  },
];

describe("accept --review-only: a text the reader refuses", () => {
  test.each(READER_REFUSED_TEXTS)(
    "$refusal prints the $reason reason alone and exits 64",
    async ({ refusal, reason, invitation, contents }) => {
      const file = writeInvitationFile(await contents());
      const run = await review("", { args: [invitation(file)] });

      expect(run.exitCodes).toEqual([64]);
      expect(outputOf(run)).toEqual({
        version: INVITATION_REVIEW_OUTPUT_VERSION,
        status: "refused",
        reason,
      });
      expect(run.stderr).toContain(
        `invalid invitation: ${INVITATION_TEXT_REFUSAL_TEXT[refusal]}`,
      );
      expectNothingWrittenOrDialed(run);
    },
  );
});

/** WebRTC endpoints whose coordination server the dial refuses. */
const BROKER_REFUSED_ENDPOINTS: WebRTCEndpoint[] = [
  { channel: "webrtc", host: "peer.example.org/evil", path: "/psi" },
  { channel: "webrtc", host: "peer example", path: "/psi" },
  { channel: "webrtc", host: "user:SEKRITX@peer.example.org", path: "/psi" },
  { channel: "webrtc", host: "peer.example.org", path: "no-slash?x#y" },
  { channel: "webrtc", host: "peer.example.org", path: "/psi?key=SEKRITX" },
];

describe("accept --review-only: a coordination server the dial refuses", () => {
  test.each(BROKER_REFUSED_ENDPOINTS)(
    "host $host, path $path prints the brokerLocation reason alone and exits 64",
    async (endpoint) => {
      const run = await review(
        await encodeInvitation(sampleToken(FUTURE(), endpoint)),
      );

      expect(run.exitCodes).toEqual([64]);
      expect(outputOf(run)).toEqual({
        version: INVITATION_REVIEW_OUTPUT_VERSION,
        status: "refused",
        reason: "brokerLocation",
      });
      expect(run.stdout).not.toContain("SEKRITX");
      expectNothingWrittenOrDialed(run);
    },
  );
});

describe("accept --review-only refuses what accept refuses before its prompt", () => {
  const key = sampleToken(FUTURE()).linkageTerms.linkageKeys[0];
  // The five above, and two hosts that pass the delimiter refusal and fail the
  // address parse.
  const refusedBrokerEndpoints: WebRTCEndpoint[] = [
    ...BROKER_REFUSED_ENDPOINTS,
    { channel: "webrtc", host: "peer.example.org:9000" },
    { channel: "webrtc", host: "[::1" },
  ];
  const cases: Array<{
    label: string;
    refused: boolean;
    /** The INVITATION positional, given the contents' file path. */
    invitation: (file: string) => string;
    contents: () => Promise<string>;
  }> = [
    ...[
      ["a webrtc invitation", "peer.example.org", "/psi"],
      ["a webrtc invitation naming an IPv6 host", "[2001:db8::1]", "/"],
    ].map(([label, host, endpointPath]) => ({
      label,
      refused: false,
      invitation: (file: string) => `@${file}`,
      contents: () =>
        encodeInvitation(
          sampleToken(FUTURE(), {
            channel: "webrtc",
            host,
            path: endpointPath,
          }),
        ),
    })),
    {
      label: "an SFTP invitation",
      refused: false,
      invitation: (file) => `@${file}`,
      contents: () =>
        encodeInvitation(
          sampleToken(FUTURE(), {
            channel: "sftp",
            host: "sftp.example.org",
            path: "/exchange",
          }),
        ),
    },
    ...refusedBrokerEndpoints.map((endpoint) => ({
      label: `webrtc host ${endpoint.host}, path ${endpoint.path ?? "(none)"}`,
      refused: true,
      invitation: (file: string) => `@${file}`,
      contents: () => encodeInvitation(sampleToken(FUTURE(), endpoint)),
    })),
    {
      label: "an unreadable file",
      refused: true,
      invitation: (file) => `@${file}.absent`,
      contents: () => Promise.resolve(""),
    },
    ...READER_REFUSED_TEXTS.map(({ refusal, invitation, contents }) => ({
      label: `a text the reader refuses as ${refusal}`,
      refused: true,
      invitation,
      contents,
    })),
    {
      label: "a bad checksum",
      refused: true,
      invitation: (file) => `@${file}`,
      contents: async () => {
        const encoded = await encodeInvitation(sampleToken(FUTURE()));
        return encoded.slice(0, -1) + (encoded.at(-1) === "A" ? "B" : "A");
      },
    },
    {
      label: "a token the schema refuses",
      refused: true,
      invitation: (file) => `@${file}`,
      contents: () => {
        const token = sampleToken(FUTURE());
        return encodeRawInvitation({
          ...token,
          linkageTerms: {
            ...token.linkageTerms,
            algorithm: "not-an-algorithm",
          },
        });
      },
    },
    {
      label: "an expired invitation",
      refused: true,
      invitation: (file) => `@${file}`,
      contents: () =>
        encodeRawInvitation(sampleToken("2000-01-01T00:00:00.000Z")),
    },
    {
      label: "a transform step that cannot be built",
      refused: true,
      invitation: (file) => `@${file}`,
      contents: () => {
        const base = sampleToken(FUTURE());
        return encodeInvitation({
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
        });
      },
    },
    {
      label: "terms whose mirrored form fails the schema",
      refused: true,
      invitation: (file) => `@${file}`,
      contents: () => {
        const base = sampleToken(FUTURE());
        return encodeInvitation({
          ...base,
          linkageTerms: {
            ...base.linkageTerms,
            output: { expectsOutput: true, shareWithPartner: false },
            payload: { send: [{ name: "col" }] },
          },
        });
      },
    },
  ];

  /** Accept the invitation at a terminal, declining at the question, and
   * report whether the question was reached and what the run exited with. */
  async function acceptAtTerminal(
    invitation: string,
  ): Promise<{ prompted: boolean; exitCodes: unknown[] }> {
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      configurable: true,
    });
    vi.mocked(promptConfirmOrClosed).mockReset().mockResolvedValue("no");
    const exit = captureProcessExit();
    const stdio = captureStdio();
    try {
      await runToExit(() =>
        acceptHandler({
          _: [],
          $0: "alcove",
          args: [invitation],
          identity: "Agency B",
          "config-file": path.join(dir, "alcove.yaml"),
          "key-file": path.join(dir, ".alcove.key"),
          "log-level": "error",
          record: false,
        } as unknown as Arguments),
      );
      return {
        prompted: vi.mocked(promptConfirmOrClosed).mock.calls.length > 0,
        exitCodes: exit.mock.calls.map((call) => call[0]),
      };
    } finally {
      stdio.restore();
      exit.mockRestore();
      Object.defineProperty(process.stdin, "isTTY", {
        value: false,
        configurable: true,
      });
      vi.mocked(promptConfirmOrClosed).mockReset();
    }
  }

  test.each(cases)("$label", async ({ refused, invitation, contents }) => {
    const file = writeInvitationFile(await contents());
    const accepted = await acceptAtTerminal(invitation(file));
    expect(fs.existsSync(path.join(dir, "alcove.yaml"))).toBe(false);
    const reviewed = await review("", { args: [invitation(file)] });

    expect(accepted.prompted).toBe(!refused);
    expect(outputOf(reviewed).status).toBe(refused ? "refused" : "review");
    expect(reviewed.exitCodes).toEqual(accepted.exitCodes);
  });
});

describe("reviewOnlyInvitation", () => {
  test("takes the invitation alone", () => {
    expect(reviewOnlyInvitation(["@invitation.txt"], false)).toBe(
      "@invitation.txt",
    );
  });

  test.each([
    { label: "no invitation", positionals: [] },
    { label: "a URL", positionals: ["sftp://host/drop", "@invitation.txt"] },
    { label: "an input file", positionals: ["@invitation.txt", "input.csv"] },
  ])("refuses $label", ({ positionals }) => {
    expect(() => reviewOnlyInvitation(positionals, false)).toThrow(UsageError);
  });

  test("refuses --consent-to-terms", () => {
    expect(() => reviewOnlyInvitation(["@invitation.txt"], true)).toThrow(
      /--consent-to-terms/,
    );
  });
});
