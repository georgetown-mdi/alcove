import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";
import { encodeInvitation } from "@alcove/core/config/invitation";
import type {
  ConnectionEndpoint,
  InvitationToken,
} from "@alcove/core/config/invitation";

vi.mock("../../../src/onlineBootstrap", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/onlineBootstrap")
  >("../../../src/onlineBootstrap");
  return { ...actual, runOnlineBootstrap: vi.fn() };
});

import { handler as acceptHandler } from "../../../src/commands/accept";
import { runOnlineBootstrap } from "../../../src/onlineBootstrap";
import { captureProcessExit, runToExit } from "../../exitCapture";
import { FUTURE, sampleToken } from "../../invitationDisplayTestSupport";
import { captureStdio } from "../../loggingTestSupport";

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
    "the shared folder",
    () =>
      withEndpoint({
        channel: "sftp",
        host: "sftp.example.org",
        path: "/drop\nin",
      }),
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
