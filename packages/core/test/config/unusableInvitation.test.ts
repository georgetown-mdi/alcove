import { describe, expect, test } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { camelizeKeys } from "@alcove/document-schema/camelizeKeys";
import type {
  LinkageTerms,
  TransformStep,
} from "@alcove/linkage-terms/linkageTermsSchema";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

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

const A_CHARACTER = "a control, text-direction, or zero-width character";
const ASK = "Ask your partner for a new invitation.";
const CORRECT =
  "Your partner's Alcove would refuse it. Correct this, then make the " +
  "invitation again.";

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

const CHARACTER_FIELDS: Array<
  [string, (text: string) => ConnectionEndpoint, string]
> = [
  ["an sftp host", (text) => sftp({ host: `h${text}.example` }), SFTP_ADDRESS],
  ["an sftp path", (text) => sftp({ path: `/d${text}p` }), "the shared folder"],
  [
    "an sftp inboundPath",
    (text) => sftp({ inboundPath: `/i${text}n`, outboundPath: "/out" }),
    "a shared folder",
  ],
  [
    "an sftp outboundPath",
    (text) => sftp({ inboundPath: "/in", outboundPath: `/o${text}t` }),
    "a shared folder",
  ],
  [
    "a filedrop path",
    (text) => ({ channel: "filedrop", path: `/d${text}p` }),
    "the shared folder",
  ],
  [
    "a filedrop inboundPath",
    (text) => ({
      channel: "filedrop",
      inboundPath: `/i${text}n`,
      outboundPath: "/out",
    }),
    "a shared folder",
  ],
  [
    "a filedrop outboundPath",
    (text) => ({
      channel: "filedrop",
      inboundPath: "/in",
      outboundPath: `/o${text}t`,
    }),
    "a shared folder",
  ],
  [
    "a webrtc host",
    (text) => webrtc({ host: `h${text}.example` }),
    BROKER_ADDRESS,
  ],
  ["a webrtc path", (text) => webrtc({ path: `/a${text}i` }), BROKER_PATH],
  [
    "a TURN url",
    (text) =>
      webrtc({
        relay: { turn: ["turn:a.example", `turn:b${text}.example`] },
      }),
    TURN,
  ],
  [
    "a STUN url",
    (text) => webrtc({ relay: { stun: [`stun:a${text}.example`] } }),
    STUN,
  ],
];

function endpointToken(connectionEndpoint: ConnectionEndpoint) {
  return {
    ...token(connectionEndpoint),
    ...("inboundPath" in connectionEndpoint && { inviterRetainsFiles: true }),
  };
}

const REFUSED_CHARACTERS: Array<[string, string]> = [
  ["U+0000", "\0"],
  ["U+0007", "\u0007"],
  ["U+000A", "\n"],
  ["U+0085", "\u0085"],
  ["U+200B", "\u200b"],
  ["U+200C", "\u200c"],
  ["U+200D", "\u200d"],
  ["U+2060", "\u2060"],
  ["U+FEFF", "\ufeff"],
  ["U+202E", "\u202e"],
  ["U+2066", "\u2066"],
];

describe.each(CHARACTER_FIELDS)(
  "an invitation with %s",
  (_field, endpointWith, named) => {
    const isRelayUrl = named === TURN || named === STUN;
    test.each(
      // The schema already refuses white space inside a relay url.
      REFUSED_CHARACTERS.filter(([, text]) => !isRelayUrl || !/\s/.test(text)),
    )(
      "is refused holding %s, on opening and where it is made",
      async (_name, character) => {
        await expectRefusals(endpointToken(endpointWith(character)), {
          opening: `This invitation cannot be used: ${named} holds ${A_CHARACTER}.`,
          making: `The invitation cannot be used: ${named} holds ${A_CHARACTER}.`,
        });
      },
    );
  },
);

/** The whole message of `unusable`'s refusal on opening and on making, each
 * given without its remedy, quoting none of the invitation. */
async function expectRefusals(
  unusable: InvitationToken,
  { opening, making }: { opening: string; making: string },
): Promise<void> {
  const opened = await decodeInvitation(await encodeInvitation(unusable));
  expect(messageOf(() => refuseUnusableInvitation(opened))).toBe(
    `${opening} ${ASK}`,
  );
  const made: unknown = await encodeUsableInvitation(unusable).catch(
    (error: unknown) => error,
  );
  expect(made).toBeInstanceOf(UnusableInvitationError);
  expect((made as Error).message).toBe(`${making} ${CORRECT}`);
  expect(opening + making).not.toContain(AUTHORED);
}

function messageOf(refuse: () => void): string {
  try {
    refuse();
  } catch (error) {
    if (error instanceof UnusableInvitationError) return error.message;
    throw error;
  }
  throw new Error("not refused");
}

const BOTH_FOLDERS = sftp({
  inboundPath: "/i\u200bn",
  outboundPath: `/${AUTHORED}\u200b`,
});

test.each<[string, InvitationToken, string, string | undefined]>([
  [
    "two folders, named once",
    endpointToken(BOTH_FOLDERS),
    `a shared folder holds ${A_CHARACTER}`,
    undefined,
  ],
  [
    "a folder and the server's address",
    token(sftp({ host: "h\u200b.example", path: "/d\u202ep" })),
    `${SFTP_ADDRESS} and the shared folder each hold ${A_CHARACTER}`,
    undefined,
  ],
  [
    "a TURN url whose port cannot be dialed either",
    token(webrtc({ relay: { turn: ["turn:h\u200b.example:0"] } })),
    `${TURN} holds ${A_CHARACTER}`,
    undefined,
  ],
  [
    "a folder, beside a server address no exchange can use",
    token(sftp({ host: `${AUTHORED}.example:22`, path: "/d\u200bp" })),
    `the shared folder holds ${A_CHARACTER}`,
    `a setting no exchange can use: ${SFTP_ADDRESS}`,
  ],
  [
    "one TURN url, beside another whose port cannot be dialed",
    token(
      webrtc({
        relay: { turn: ["turn:h\u200b.example", `turn:${AUTHORED}.example:0`] },
      }),
    ),
    `${TURN} holds ${A_CHARACTER}`,
    `a setting no exchange can use: ${TURN}`,
  ],
  [
    "a folder, beside a transform step",
    token(
      sftp({ path: "/d\u200bp" }),
      termsWithSteps({ function: "pad_left" }),
    ),
    `the shared folder holds ${A_CHARACTER}`,
    `a setting no exchange can use: ${CANNOT_RUN}`,
  ],
])(
  "a character in %s is stated, with any other reason after it",
  async (_label, unusable, characters, settings) => {
    await expectRefusals(unusable, {
      opening:
        `This invitation cannot be used: ${characters}.` +
        (settings === undefined ? "" : ` It also holds ${settings}.`),
      making:
        `The invitation cannot be used: ${characters}.` +
        (settings === undefined ? "" : ` It would also hold ${settings}.`),
    });
  },
);

const IGNORED = { function: "trim_whitespace", params: { fillChar: "x" } };

describe("a step setting Alcove ignores", () => {
  const opened = `This invitation holds a setting no exchange can use: a setting Alcove does not have ${OF_KEY_2}.`;
  const made =
    "The invitation would hold a setting no exchange can use: " +
    `a setting Alcove does not have (fill_char) ${OF_KEY_2}.`;

  test("is named as the file spells it only where the invitation is made", async () => {
    await expectRefusals(token(undefined, termsWithSteps(IGNORED)), {
      opening: opened,
      making: made,
    });
  });

  test("takes the app's next step where it is all that is refused", () => {
    const terms = termsWithSteps(IGNORED);
    expect(() =>
      refuseUnusableInvitation(token(undefined, terms), "Go on."),
    ).toThrow(`${opened} Go on.`);
    expect(() => assertInvitationTermsUsable(terms, "Go on.")).toThrow(
      `${made} Go on.`,
    );
  });

  test("keeps the usual next step beside any other refusal", () => {
    const terms = termsWithSteps(IGNORED, { function: "pad_left" });
    const both = termsWithSteps(IGNORED, {
      function: "substring",
      params: { start: 0, length: 4 },
    });
    expect(() => assertInvitationTermsUsable(both, "Go on.")).toThrow(CORRECT);
    expect(() =>
      refuseUnusableInvitation(token(sftp({ host: "a/b" }), terms), "Go on."),
    ).toThrow(ASK);
  });

  test("names three settings of a step, then how many more", () => {
    const terms = termsWithSteps({
      function: "trim_whitespace",
      params: { a: 1, b: 2, c: 3, d: 4, e: 5 },
    });
    expect(() => assertInvitationTermsUsable(terms)).toThrow(
      "(a, b, c, and 2 more)",
    );
  });

  test.each([
    "Length",
    "LENGTH",
    "Output_Format",
    "fill_char",
    "use_a_prefix",
    "a_b_c",
    "fill__char",
  ])("shows the setting %s as the file writes it", (written) => {
    const terms = termsWithSteps({
      function: "trim_whitespace",
      params: camelizeKeys({ [written]: 1 }) as Record<string, number>,
    });
    expect(() => assertInvitationTermsUsable(terms)).toThrow(`(${written})`);
  });

  test.each([
    ["letters", "n"],
    ["characters the display escapes", "\u00e9"],
  ])(
    "leaves its next step whole beside three long names of %s on each of three keys",
    (_label, character) => {
      const names = ["a", "b", "c"].map(
        (first) => first + character.repeat(254),
      );
      const step = {
        function: "trim_whitespace",
        params: Object.fromEntries(names.map((name) => [name, 1])),
      };
      const terms = getDefaultLinkageTerms("Agency A");
      const linkageKeys = terms.linkageKeys.map((key) => ({
        ...key,
        elements: key.elements.map((element) => ({
          ...element,
          transform: [step],
        })),
      }));
      const remedy = "r".repeat(240);
      let shown = "";
      try {
        assertInvitationTermsUsable({ ...terms, linkageKeys }, remedy);
      } catch (error) {
        shown = sanitizeErrorForDisplay(error);
      }
      expect(shown).toContain(
        `; and ${linkageKeys.length - 3} more. ${remedy}`,
      );
    },
  );
});

describe("an invitation holding a setting no exchange can use", () => {
  test.each(UNUSABLE)(
    "%s is refused on opening and where it is made, naming it and quoting none of the invitation",
    async (_label, unusable, named) => {
      await expectRefusals(unusable, {
        opening: `This invitation holds a setting no exchange can use: ${named}.`,
        making: `The invitation would hold a setting no exchange can use: ${named}.`,
      });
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
    "an sftp folder with an accented letter",
    sftp({ path: "/d\u00e9p\u00f4t" }),
  ],
  [
    "an sftp folder with a right-to-left mark",
    sftp({ path: "/\u05d0\u200f/in" }),
  ],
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
