import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";
import {
  encodeInvitation,
  ENDPOINT_TEXT_MESSAGE,
} from "@alcove/core/config/invitation";
import { refuseUnusableInvitation } from "@alcove/core/config/unusableInvitation";
import type {
  ConnectionEndpoint,
  InvitationToken,
  WebRTCEndpoint,
} from "@alcove/core/config/invitation";
import { UsageError } from "@alcove/errors/errors";

vi.mock("../../../src/onlineBootstrap", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/onlineBootstrap")
  >("../../../src/onlineBootstrap");
  return { ...actual, runOnlineBootstrap: vi.fn() };
});

import { handler as acceptHandler } from "../../../src/commands/accept";
import { dialedBrokerHostAndPort } from "../../../src/connection/webrtc/brokerClient";
import { brokerLocationFromConnection } from "../../../src/connection/webrtc/weriftPeer";
import { runOnlineBootstrap } from "../../../src/onlineBootstrap";
import { captureProcessExit, runToExit } from "../../exitCapture";
import { FUTURE, sampleToken } from "../../invitationDisplayTestSupport";
import { captureStdio } from "../../loggingTestSupport";
import { encodeRawInvitation } from "../../support";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-accept-unusable-"));
  fs.writeFileSync(
    path.join(dir, "input.csv"),
    "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,123456789\n",
  );
});
afterEach(() => {
  vi.mocked(runOnlineBootstrap).mockReset();
  fs.rmSync(dir, { recursive: true, force: true });
});

function withEndpoint(endpoint: ConnectionEndpoint): InvitationToken {
  return sampleToken(FUTURE(), endpoint);
}

function withStep(step: {
  function: string;
  params?: Record<string, unknown>;
}): InvitationToken {
  const base = sampleToken(FUTURE());
  const [key, ...keys] = base.linkageTerms.linkageKeys;
  const [element, ...elements] = key!.elements;
  return {
    ...base,
    linkageTerms: {
      ...base.linkageTerms,
      linkageKeys: [
        {
          ...key!,
          elements: [{ ...element!, transform: [step] }, ...elements],
        },
        ...keys,
      ],
    },
  };
}

const UNUSABLE: Array<[string, () => InvitationToken]> = [
  [
    "the SFTP server's address",
    () => withEndpoint({ channel: "sftp", host: "sftp://sftp.example.org" }),
  ],
  [
    "the coordination server's address",
    () => withEndpoint({ channel: "webrtc", host: "peer.example.org:9000" }),
  ],
  [
    "the address of a TURN server",
    () =>
      withEndpoint({
        channel: "webrtc",
        host: "peer.example.org",
        relay: { turn: ["turn:relay.example.org:0"] },
      }),
  ],
  [
    "the input date format in a transform step of linkage key 1",
    () => withStep({ function: "parse_date", params: { inputFormat: "yyyy" } }),
  ],
  [
    "a setting Alcove does not have in a transform step of linkage key 1",
    () => withStep({ function: "trim_whitespace", params: { chars: "x" } }),
  ],
  [
    "the start and length of the text to keep in a transform step of linkage key 1",
    () => withStep({ function: "substring", params: { start: 0, length: 4 } }),
  ],
  [
    "a transform step of its linkage keys that Alcove cannot run",
    () => withStep({ function: "pad_left" }),
  ],
];

const FORMS: Array<[string, (invitation: string) => Record<string, unknown>]> =
  [
    [
      "accept --review-only",
      (invitation) => ({ args: [invitation], "review-only": true }),
    ],
    ["accept with no input file", (invitation) => ({ args: [invitation] })],
    [
      "accept with an input file",
      (invitation) => ({ args: [invitation, path.join(dir, "input.csv")] }),
    ],
    [
      "accept with a server url",
      (invitation) => ({
        args: [
          "sftp://agency-a@sftp.example.org/drop",
          invitation,
          path.join(dir, "input.csv"),
        ],
      }),
    ],
  ];

describe.each(FORMS)("alcove %s", (_form, argsFor) => {
  test.each(UNUSABLE)(
    "refuses an invitation holding %s and writes nothing",
    async (named, token) => {
      const reviews = "review-only" in argsFor("");
      const argv = {
        _: [],
        $0: "alcove",
        ...argsFor(await encodeInvitation(token())),
        ...(!reviews && { "consent-to-terms": true, identity: "Agency B" }),
        "config-file": path.join(dir, "alcove.yaml"),
        "key-file": path.join(dir, ".alcove.key"),
        "log-level": "info",
        record: false,
      } as unknown as Arguments;
      const exit = captureProcessExit();
      const stdio = captureStdio();
      let exits: unknown[];
      try {
        await runToExit(() => acceptHandler(argv));
      } finally {
        exits = exit.mock.calls.map(([code]) => code);
        stdio.restore();
        exit.mockRestore();
      }

      expect(exits).toEqual([64]);
      expect(stdio.stderrWrites.join("")).toContain(
        `This invitation holds a setting no exchange can use: ${named}. Ask ` +
          "your partner for a new invitation.",
      );
      const stdout = stdio.stdoutWrites.join("");
      if (reviews)
        expect(JSON.parse(stdout)).toMatchObject({
          status: "refused",
          reason: "unusableSetting",
        });
      else expect(stdout).toBe("");
      expect(fs.readdirSync(dir)).toEqual(["input.csv"]);
      expect(runOnlineBootstrap).not.toHaveBeenCalled();
    },
  );
});

test.each<[string, ConnectionEndpoint]>([
  ["host", { channel: "sftp", host: "sftp\u200b.example.org" }],
  ["path", { channel: "sftp", host: "sftp.example.org", path: "/dr\u200bop" }],
  ["path", { channel: "sftp", host: "sftp.example.org", path: "/dr\u202eop" }],
  ["path", { channel: "filedrop", path: "/srv/drop\nin" }],
])(
  "an offline accept of an endpoint whose %s holds a refused character writes nothing (%#)",
  async (field, endpoint) => {
    const exit = captureProcessExit();
    const stdio = captureStdio();
    let exits: unknown[];
    try {
      const invitation = await encodeRawInvitation(withEndpoint(endpoint));
      await runToExit(() =>
        acceptHandler({
          _: [],
          $0: "alcove",
          args: [invitation],
          "consent-to-terms": true,
          identity: "Agency B",
          "config-file": path.join(dir, "alcove.yaml"),
          "key-file": path.join(dir, ".alcove.key"),
          "log-level": "info",
          record: false,
        } as unknown as Arguments),
      );
    } finally {
      exits = exit.mock.calls.map(([code]) => code);
      stdio.restore();
      exit.mockRestore();
    }
    expect(exits).toEqual([64]);
    expect(stdio.stderrWrites.join("")).toContain(
      `invalid invitation: connectionEndpoint.${field}: ${ENDPOINT_TEXT_MESSAGE}`,
    );
    expect(fs.readdirSync(dir)).toEqual(["input.csv"]);
  },
);

// `accept` has no refusal of its own for a coordination server the dial
// refuses, so every such endpoint is one an opened invitation is refused for.
test("no invitation that opens names a coordination server the dial refuses", () => {
  const linkageTerms = {
    ...sampleToken(FUTURE()).linkageTerms,
    linkageKeys: [],
  };
  const passes = (check: () => void): boolean => {
    try {
      check();
      return true;
    } catch (error) {
      if (error instanceof UsageError) return false;
      throw error;
    }
  };
  let refusedByDial = 0;
  const onlyTheDialRefuses: WebRTCEndpoint[] = [];
  const judge = (host: string, endpointPath: string): void => {
    const connectionEndpoint: WebRTCEndpoint = {
      channel: "webrtc",
      host,
      path: endpointPath,
    };
    const dials = passes(() =>
      dialedBrokerHostAndPort(
        brokerLocationFromConnection({ host, path: endpointPath }, () => {}),
      ),
    );
    if (dials) return;
    refusedByDial++;
    if (
      passes(() =>
        refuseUnusableInvitation({ connectionEndpoint, linkageTerms }),
      )
    )
      onlyTheDialRefuses.push(connectionEndpoint);
  };
  for (let unit = 0; unit <= 0xffff; unit++) {
    const character = String.fromCharCode(unit);
    for (const host of [
      character,
      `${character}peer.example.org`,
      `peer${character}example.org`,
      `peer.example.org${character}`,
    ])
      judge(host, "/");
    for (const endpointPath of [
      character,
      `${character}/p`,
      `/p${character}q`,
      `/p${character}`,
    ])
      judge("peer.example.org", endpointPath);
  }
  for (const host of [
    "[::1",
    "::1",
    "2001:db8::1",
    "[fe80::1%25eth0]",
    "peer.example.org:9000",
    "1.2.3.4.5",
    "256.1.1.1",
    "xn--",
    ".",
  ])
    judge(host, "/");
  expect(refusedByDial).toBeGreaterThan(0xffff);
  expect(onlyTheDialRefuses).toEqual([]);
}, 60_000);
