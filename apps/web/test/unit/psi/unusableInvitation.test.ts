import { Readable } from "node:stream";

import { describe, expect, test, vi } from "vitest";

import {
  decodeInvitation,
  encodeInvitation,
} from "@alcove/exchange-file/invitation";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { generateInvitation } from "../../../src/psi/invitation.js";
import { partnerReinviteUnreadableParagraphs } from "../../../src/recurring/partnerReinviteModel.js";
import { prepareAcceptedInvitation } from "../../../src/psi/acceptInvitation.js";
import { takePartnerReinvite } from "../../../src/psi/managed/managedReinviteAcceptDriver.js";

import type {
  ConnectionEndpoint,
  SFTPEndpoint,
} from "@alcove/exchange-file/invitation";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

const TERMS = getDefaultLinkageTerms("County Health Dept");
const WEBRTC: ConnectionEndpoint = {
  channel: "webrtc",
  host: "example.org",
  path: "/api/",
};

type Step = { function: string; params?: Record<string, unknown> };

function withStep(step: Step): LinkageTerms {
  const [key, ...keys] = TERMS.linkageKeys;
  const [element, ...elements] = key.elements;
  return {
    ...TERMS,
    linkageKeys: [
      { ...key, elements: [{ ...element, transform: [step] }, ...elements] },
      ...keys,
    ],
  };
}

function opened(
  connectionEndpoint: ConnectionEndpoint,
  linkageTerms: LinkageTerms = TERMS,
): Promise<string> {
  return encodeInvitation({
    version: "1",
    linkageTerms,
    sharedSecret: generateSharedSecret(),
    connectionEndpoint,
  });
}

const ENDPOINTS: Array<[string, ConnectionEndpoint]> = [
  [
    "the SFTP server's address",
    { channel: "sftp", host: "sftp://sftp.example.org" },
  ],
  [
    "the coordination server's address",
    { channel: "webrtc", host: "example.org:9000" },
  ],
  [
    "the coordination server's path",
    { channel: "webrtc", host: "example.org", path: "/api?x" },
  ],
  [
    "the address of a TURN server",
    { ...WEBRTC, relay: { turn: ["turn:relay.example.org:0"] } },
  ],
  [
    "the address of a STUN server",
    { ...WEBRTC, relay: { stun: ["stun:relay.example.org:70000"] } },
  ],
];

const OF_KEY_1 = "in a transform step of linkage key 1";
const STEPS: Array<[string, Step]> = [
  [
    `the input date format ${OF_KEY_1}`,
    { function: "parse_date", params: { inputFormat: "yyyy" } },
  ],
  [
    `the output date format ${OF_KEY_1}`,
    { function: "parse_date", params: { outputFormat: "x" } },
  ],
  [
    `a setting Alcove does not have ${OF_KEY_1}`,
    { function: "trim_whitespace", params: { chars: "x" } },
  ],
  [
    `the start and length of the text to keep ${OF_KEY_1}`,
    { function: "substring", params: { start: 0, length: 4 } },
  ],
  [
    "a transform step of its linkage keys that Alcove cannot run",
    { function: "pad_left" },
  ],
];

const refusalOf = (
  named: string,
  remedy = "Ask your partner for a new invitation.",
) => `This invitation holds a setting no exchange can use: ${named}. ${remedy}`;

const SET_UP_AGAIN =
  "Ask your partner to set up a new exchange and send you its invitation.";

const characterIn = (named: string) =>
  `cannot be used: ${named} holds a control, text-direction, or zero-width ` +
  "character.";

const CASES: Array<[string, () => Promise<string>]> = [
  ...ENDPOINTS.map(([named, endpoint]): [string, () => Promise<string>] => [
    refusalOf(named),
    () => opened(endpoint),
  ]),
  ...STEPS.map(([named, step]): [string, () => Promise<string>] => [
    refusalOf(
      named,
      step.params !== undefined && "chars" in step.params
        ? SET_UP_AGAIN
        : undefined,
    ),
    () => opened(WEBRTC, withStep(step)),
  ]),
  [
    `This invitation ${characterIn("the shared folder")} Ask your partner for ` +
      "a new invitation.",
    () =>
      opened({
        channel: "sftp",
        host: "sftp.example.org",
        path: "/dr\u200b\u202eop",
      }),
  ],
  [
    `This invitation ${characterIn("the SFTP server's address")} It also holds ` +
      "a setting no exchange can use: a transform step of its linkage keys " +
      "that Alcove cannot run. Ask your partner for a new invitation.",
    () =>
      opened(
        { channel: "sftp", host: "sftp\u200b.example.org" },
        withStep({ function: "pad_left" }),
      ),
  ],
];

describe.each(CASES)("an invitation refused as: %s", (refusal, encode) => {
  test("is refused on opening, before the review", async () => {
    await expect(
      prepareAcceptedInvitation(await encode(), { profile: "hosted" }),
    ).rejects.toThrow(refusal);
  });

  test("is refused in a saved exchange, which is neither read nor written", async () => {
    const deps = {
      decode: decodeInvitation,
      withLock: vi.fn(),
      readRecord: vi.fn(),
      persist: vi.fn(),
      registerRelayKey: vi.fn(),
      now: () => Date.now(),
      refuseDemoSiteLinks: () => false,
    };
    const result = await takePartnerReinvite(
      "saved",
      await encode(),
      undefined,
      deps,
    );
    if (result.kind !== "unreadable") throw new Error(result.kind);
    expect(partnerReinviteUnreadableParagraphs(result)).toEqual([refusal]);
    expect(deps.withLock).not.toHaveBeenCalled();
    expect(deps.readRecord).not.toHaveBeenCalled();
    expect(deps.persist).not.toHaveBeenCalled();
  });
});

function make(
  linkageTerms: LinkageTerms,
  connectionEndpoint?: SFTPEndpoint,
): Promise<unknown> {
  return generateInvitation({
    allowedRelays: undefined,
    inviterName: "County Health Dept",
    file: Readable.from(
      "ssn,ssn4,first_name,last_name,dob,phone,email,zip,state,county," +
        "street_number\n123456789,6789,Alice,Smith,1990-01-02,3125550142," +
        "alice@example.org,60614,IL,Cook County,123\n",
    ),
    linkageTerms,
    location: {
      origin: "https://example.org",
      signaling: {
        host: "example.org",
        port: 443,
        path: "/api/",
        secure: true,
      },
    },
    connectionEndpoint,
  });
}

describe("an invitation its partner would refuse is not made", () => {
  test("holding terms no exchange can use, whichever check refuses them", async () => {
    await expect(make(TERMS)).resolves.toBeDefined();
    for (const [named, step] of STEPS)
      await expect(make(withStep(step)), named).rejects.toThrow();
  });

  test.each([
    STEPS[1],
    [
      `a setting Alcove does not have (chars) ${OF_KEY_1}`,
      STEPS[2][1],
    ] as const,
  ])("holding %s, which the refusal names", async (named, step) => {
    await expect(make(withStep(step))).rejects.toThrow(
      `The invitation would hold a setting no exchange can use: ${named}. ` +
        "Your partner's Alcove would refuse it.",
    );
  });

  test("holding an SFTP server's address no exchange can use", async () => {
    await expect(
      make(TERMS, { channel: "sftp", host: "sftp://sftp.example.org" }),
    ).rejects.toThrow(
      "no exchange can use: the SFTP server's address. Your partner's Alcove " +
        "would refuse it.",
    );
  });

  test("holding a zero-width character in its shared folder", async () => {
    await expect(
      make(TERMS, {
        channel: "sftp",
        host: "sftp.example.org",
        path: "/dr\u200bop",
      }),
    ).rejects.toThrow(
      `The invitation ${characterIn("the shared folder")} Your partner's ` +
        "Alcove would refuse it.",
    );
  });
});
