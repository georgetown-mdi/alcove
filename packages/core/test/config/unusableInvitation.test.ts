import { describe, expect, test } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import type {
  LinkageTerms,
  TransformStep,
} from "@alcove/linkage-terms/linkageTermsSchema";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  decodeInvitation,
  encodeInvitation,
} from "../../src/config/invitation.ts";
import {
  assertInvitationTermsUsable,
  encodeUsableInvitation,
  refuseUnusableInvitation,
  UnusableInvitationError,
} from "../../src/config/unusableInvitation.ts";
import type {
  ConnectionEndpoint,
  InvitationToken,
} from "../../src/config/invitation.ts";

const AUTHORED = "SEKRITX";

function termsWithSteps(...steps: TransformStep[]): LinkageTerms {
  const terms = getDefaultLinkageTerms("Agency A");
  const [first, second, ...rest] = terms.linkageKeys;
  const [element, ...elements] = second!.elements;
  return {
    ...terms,
    linkageKeys: [
      first!,
      {
        ...second!,
        elements: [{ ...element!, transform: steps }, ...elements],
      },
      ...rest,
    ],
  };
}

function token(
  connectionEndpoint?: ConnectionEndpoint,
  linkageTerms: LinkageTerms = getDefaultLinkageTerms("Agency A"),
): InvitationToken {
  return {
    version: "1",
    linkageTerms,
    sharedSecret: generateSharedSecret(),
    connectionEndpoint,
  };
}

const SFTP_ADDRESS = "the SFTP server's address";
const BROKER_ADDRESS = "the coordination server's address";
const BROKER_PATH = "the coordination server's path";
const TURN = "the address of a TURN server";
const STUN = "the address of a STUN server";
const OF_KEY_2 = "in a transform step of linkage key 2";
const CANNOT_RUN =
  "a transform step of its linkage keys that Alcove cannot run";

const sftp = (fields: object): ConnectionEndpoint => ({
  channel: "sftp",
  host: "sftp.example.org",
  ...fields,
});
const webrtc = (fields: object): ConnectionEndpoint => ({
  channel: "webrtc",
  host: "peers.example.org",
  ...fields,
});

const UNUSABLE: Array<[string, InvitationToken, string]> = [
  [
    "an sftp host as a url",
    token(sftp({ host: `sftp://${AUTHORED}@h` })),
    SFTP_ADDRESS,
  ],
  [
    "an sftp host with a port",
    token(sftp({ host: `${AUTHORED}.example:22` })),
    SFTP_ADDRESS,
  ],
  [
    "a NUL in the sftp folder",
    token(sftp({ path: `/${AUTHORED}\0in` })),
    "the shared folder",
  ],
  [
    "a NUL in one of two sftp folders",
    {
      ...token(sftp({ inboundPath: "/in", outboundPath: `/${AUTHORED}\0` })),
      inviterRetainsFiles: true,
    },
    "a shared folder",
  ],
  [
    "a NUL in a shared folder",
    token({ channel: "filedrop", path: `/${AUTHORED}\0x` }),
    "the shared folder",
  ],
  [
    "a coordination server host with a path",
    token(webrtc({ host: `h/${AUTHORED}` })),
    BROKER_ADDRESS,
  ],
  [
    "an unterminated IPv6 coordination server host",
    token(webrtc({ host: "[::1" })),
    BROKER_ADDRESS,
  ],
  [
    "a coordination server path with no slash",
    token(webrtc({ path: AUTHORED })),
    BROKER_PATH,
  ],
  [
    "a coordination server path with a query",
    token(webrtc({ path: `/p?k=${AUTHORED}` })),
    BROKER_PATH,
  ],
  [
    "a TURN port of 0",
    token(webrtc({ relay: { turn: [`turn:${AUTHORED}.example:0`] } })),
    TURN,
  ],
  [
    "a STUN port above 65535",
    token(webrtc({ relay: { stun: [`stun:${AUTHORED}.example:70000`] } })),
    STUN,
  ],
  ...(
    [
      [
        "a date input format that matches no date",
        { function: "parse_date", params: { inputFormat: `yyyy-${AUTHORED}` } },
        `the input date format ${OF_KEY_2}`,
      ],
      [
        "a date output format that holds no part of a date",
        { function: "parse_date", params: { outputFormat: "x" } },
        `the output date format ${OF_KEY_2}`,
      ],
      [
        "a setting the step does not take",
        { function: "trim_whitespace", params: { [AUTHORED]: 1 } },
        `a setting Alcove does not have ${OF_KEY_2}`,
      ],
      [
        "a substring that reads nothing",
        { function: "substring", params: { start: 0, length: 4 } },
        `the start and length of the text to keep ${OF_KEY_2}`,
      ],
      [
        "a phonetic algorithm Alcove does not have",
        { function: "phonetic", params: { algorithm: AUTHORED } },
        CANNOT_RUN,
      ],
      [
        "a step missing a setting it needs",
        { function: "pad_left" },
        CANNOT_RUN,
      ],
    ] as Array<[string, TransformStep, string]>
  ).map(([label, step, named]): [string, InvitationToken, string] => [
    label,
    token(undefined, termsWithSteps(step)),
    named,
  ]),
];

describe("an invitation holding a setting no exchange can use", () => {
  test.each(UNUSABLE)(
    "%s is refused on opening, naming it and quoting none of the invitation",
    async (_label, unusable, named) => {
      const opened = await decodeInvitation(await encodeInvitation(unusable));
      let refusal: unknown;
      try {
        refuseUnusableInvitation(opened);
      } catch (error) {
        refusal = error;
      }
      expect(refusal).toBeInstanceOf(UnusableInvitationError);
      expect((refusal as Error).message).toBe(
        `This invitation holds a setting no exchange can use: ${named}. Ask ` +
          "your partner for a new invitation.",
      );
      expect((refusal as Error).message).not.toContain(AUTHORED);
    },
  );

  test.each(UNUSABLE)(
    "%s is refused where it is made",
    async (_label, unusable, named) => {
      await expect(encodeUsableInvitation(unusable)).rejects.toThrow(
        `The invitation would hold a setting no exchange can use: ${named}. ` +
          "Your partner's Alcove would refuse it. Correct this, then make the " +
          "invitation again.",
      );
    },
  );

  test("names three settings, then how many more", () => {
    const unusable = token(
      webrtc({
        host: "a/b",
        path: "x",
        relay: { turn: ["turn:h.example:0"], stun: ["stun:h.example:0"] },
      }),
      termsWithSteps({ function: "pad_left" }),
    );
    expect(() => refuseUnusableInvitation(unusable)).toThrow(
      "This invitation holds settings no exchange can use: " +
        `${BROKER_ADDRESS}; ${BROKER_PATH}; ${TURN}; and 2 more. Ask your ` +
        "partner for a new invitation.",
    );
  });
});

test("unusable terms alone are refused before an invitation is made", () => {
  expect(() =>
    assertInvitationTermsUsable(termsWithSteps({ function: "pad_left" })),
  ).toThrow(CANNOT_RUN);
  expect(() =>
    assertInvitationTermsUsable(getDefaultLinkageTerms("Agency A")),
  ).not.toThrow();
});

test.each<[string, ConnectionEndpoint | undefined]>([
  ["no endpoint", undefined],
  [
    "an sftp endpoint with an IPv6 host",
    sftp({ host: "2001:db8::1", port: 2222 }),
  ],
  ["an sftp endpoint with a relative folder", sftp({ path: "drop/in" })],
  [
    "a shared folder with a space",
    { channel: "filedrop", path: "/srv/my drop" },
  ],
  [
    "a shared folder with a line break",
    { channel: "filedrop", path: "/srv/drop\nin" },
  ],
  ["an sftp folder with a line break", sftp({ path: "/drop\r\nin" })],
  [
    "a webrtc endpoint with relays",
    webrtc({
      host: "[2001:db8::1]",
      port: 8443,
      path: "/api/",
      relay: {
        turn: ["turns:relay.example.org:443?transport=tcp"],
        stun: ["stun:relay.example.org"],
        websocket: "wss://relay.example.org/ws",
      },
    }),
  ],
])("%s with the default terms is made and opened", async (_label, endpoint) => {
  const opened = await decodeInvitation(
    await encodeUsableInvitation(token(endpoint)),
  );
  expect(() => refuseUnusableInvitation(opened)).not.toThrow();
});
