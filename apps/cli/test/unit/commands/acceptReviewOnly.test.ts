import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";
import { encodeInvitation, UsageError } from "@alcove/core";
import type { ConnectionEndpoint, InvitationToken } from "@alcove/core";

import {
  INVITATION_REVIEW_OUTPUT_VERSION,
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
import { runOnlineBootstrap } from "../../../src/onlineBootstrap";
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

  test("states no secret the token holds", async () => {
    const token = sampleToken(FUTURE(), RELAY_ENDPOINT);
    const run = await review(await encodeInvitation(token));

    expect(run.stdout).not.toContain(token.sharedSecret);
    expect(run.stderr).not.toContain(token.sharedSecret);
    expect(run.stdout).not.toContain("sharedSecret");
    expect(run.stdout).not.toContain("partner-exchange-id");
  });

  test("escapes every string, the schema's refusals of such text aside", () => {
    // Built past the schema, which refuses this text in most of these places,
    // so the review's own escape is shown for every string it copies.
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
    collect(reviewedInvitation(token));

    const fromPartner = strings.filter((text) => text.startsWith("x"));
    // Each of the 31 strings above, the keys of params included.
    expect(fromPartner).toHaveLength(31);
    for (const text of fromPartner) {
      expect(text).not.toMatch(/[\u001b‮]/);
      expect(text).toContain("\\u");
    }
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
      reason: "notBase64Url",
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
