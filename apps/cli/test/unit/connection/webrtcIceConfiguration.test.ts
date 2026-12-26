import { expect, test } from "vitest";
import { parseIceServers } from "werift";

import { UsageError } from "@alcove/errors/errors";
import { mintRunRelayCredential } from "@alcove/core/relayCredential";

import {
  NO_STUN_URL_WARNING,
  relaysLeftOutWarning,
  PLAINTEXT_SIGNALING_NOTICE,
  WERIFT_BUILT_IN_STUN_URI,
  brokerLocationFromConnection,
  buildPeerConfiguration,
  derivedStunUrls,
  iceServersFromConnection,
  relayCredentialForRun,
  relayCredentialNotice,
  relayCredentialAttemptNotice,
  turnEntryNeedsSecretMessage,
} from "../../../src/connection/webrtc/weriftPeer";

// --- config -> ICE server list ----------------------------------------------

test("configured STUN URIs become a single ICE server entry", () => {
  expect(
    iceServersFromConnection({
      stun: ["stun:stun.example:3478", "stuns:stun.example:5349"],
    }),
  ).toEqual([{ urls: ["stun:stun.example:3478", "stuns:stun.example:5349"] }]);
});

test("each TURN server becomes its own credentialed entry", () => {
  expect(
    iceServersFromConnection({
      turn: [
        {
          url: "turn:relay.example:3478",
          username: "alcove",
          credential: "secret-one",
        },
        {
          url: "turns:relay.example:443?transport=tcp",
          username: "alcove",
          credential: "secret-two",
          credentialType: "hmac-sha1",
        },
      ],
    }),
  ).toEqual([
    {
      urls: "turn:relay.example:3478",
      username: "alcove",
      credential: "secret-one",
    },
    {
      urls: "turns:relay.example:443?transport=tcp",
      username: "alcove",
      credential: "secret-two",
    },
  ]);
});

// --- the invitation's relay -------------------------------------------------

const OWN_TURN = [
  {
    url: "turns:own.example:443?transport=tcp",
    username: "operator",
    credential: "own-secret",
  },
];
const INVITATION_RELAY = {
  turn: [
    "turns:partner.example:443?transport=tcp",
    "turn:partner.example:3478",
  ],
  stun: ["stun:partner.example:3478"],
};
const RUN_CREDENTIAL = {
  username: "1767229200:alcove",
  credential: "bWludGVk",
  expiresAt: new Date("2026-01-01T01:00:00Z"),
};

test("the invitation's relay is listed after the connection's own, the run's credential presented to its urls", () => {
  expect(
    iceServersFromConnection(
      {
        stun: ["stun:own.example:3478"],
        turn: OWN_TURN,
        invitationRelay: INVITATION_RELAY,
      },
      RUN_CREDENTIAL,
    ),
  ).toEqual([
    { urls: ["stun:own.example:3478", ...INVITATION_RELAY.stun] },
    {
      urls: OWN_TURN[0].url,
      username: OWN_TURN[0].username,
      credential: OWN_TURN[0].credential,
    },
    ...INVITATION_RELAY.turn.map((url) => ({
      urls: url,
      username: RUN_CREDENTIAL.username,
      credential: RUN_CREDENTIAL.credential,
    })),
  ]);
});

test("a connection keeps its own TURN where the invitation's relay names none", () => {
  expect(
    iceServersFromConnection({
      turn: OWN_TURN,
      invitationRelay: { stun: INVITATION_RELAY.stun },
    }),
  ).toEqual([
    { urls: INVITATION_RELAY.stun },
    {
      urls: OWN_TURN[0].url,
      username: OWN_TURN[0].username,
      credential: OWN_TURN[0].credential,
    },
  ]);
});

test("the invitation's TURN urls with no minted credential is a fault, not an unauthenticated entry", () => {
  expect(() =>
    iceServersFromConnection({ invitationRelay: INVITATION_RELAY }),
  ).toThrow(/no relay credential was minted/);
});

test("a run mints a credential only when it lists a TURN url that takes one", async () => {
  const secret = "A".repeat(43);
  const now = new Date("2026-01-01T00:00:00Z");
  const minted = await relayCredentialForRun(
    { invitationRelay: INVITATION_RELAY },
    secret,
    now,
  );
  expect(minted).toEqual(await mintRunRelayCredential(secret, now));
  expect(
    await relayCredentialForRun(
      { turn: OWN_TURN, invitationRelay: INVITATION_RELAY },
      secret,
      now,
    ),
  ).toEqual(minted);
  expect(
    await relayCredentialForRun(
      { turn: OWN_TURN, invitationRelay: { stun: INVITATION_RELAY.stun } },
      secret,
      now,
    ),
  ).toBeUndefined();
  expect(
    await relayCredentialForRun({ turn: OWN_TURN }, secret, now),
  ).toBeUndefined();
  expect(
    await relayCredentialForRun(
      { invitationRelay: INVITATION_RELAY },
      undefined,
      now,
    ),
  ).toBeUndefined();
});

// --- an own turn entry with no username or credential -----------------------

// Bytes 0x00..0x1f, base64url-encoded.
const FIXED_SECRET = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
// Computed outside this code, by OpenSSL 3.0, under the relay key HKDF-derived
// from FIXED_SECRET (packages/core/test/relayCredential.test.ts):
//   printf '%s' 1767229200:alcove \
//     | openssl dgst -sha1 -hmac <FIXED_RELAY_KEY> -binary | openssl base64
const FIXED_RUN_CREDENTIAL = "2G+e9Dny8I6qYzO6gHfnNmkIiYI=";
const FIXED_NOW = new Date("2026-01-01T00:00:00Z");
const URL_ONLY_TURN = [{ url: "turns:minted.example:443?transport=tcp" }];

test("an own turn entry with no username or credential is presented the credential minted from the shared secret", async () => {
  const minted = await relayCredentialForRun(
    { turn: URL_ONLY_TURN },
    FIXED_SECRET,
    FIXED_NOW,
  );
  expect(minted).toEqual({
    username: "1767229200:alcove",
    credential: FIXED_RUN_CREDENTIAL,
    expiresAt: new Date("2026-01-01T01:00:00Z"),
  });
  expect(
    iceServersFromConnection({ turn: [...URL_ONLY_TURN, ...OWN_TURN] }, minted),
  ).toEqual([
    {
      urls: URL_ONLY_TURN[0].url,
      username: "1767229200:alcove",
      credential: FIXED_RUN_CREDENTIAL,
    },
    {
      urls: OWN_TURN[0].url,
      username: OWN_TURN[0].username,
      credential: OWN_TURN[0].credential,
    },
  ]);
});

test("a static turn entry is presented its own credential even when the run mints one", () => {
  expect(iceServersFromConnection({ turn: OWN_TURN }, RUN_CREDENTIAL)).toEqual([
    {
      urls: OWN_TURN[0].url,
      username: OWN_TURN[0].username,
      credential: OWN_TURN[0].credential,
    },
  ]);
});

test("the invitation's TURN urls follow an own url-only entry, one minted credential presented to every one", async () => {
  const connection = {
    turn: URL_ONLY_TURN,
    invitationRelay: { turn: INVITATION_RELAY.turn },
  };
  const minted = await relayCredentialForRun(
    connection,
    FIXED_SECRET,
    FIXED_NOW,
  );
  expect(minted?.credential).toBe(FIXED_RUN_CREDENTIAL);
  expect(iceServersFromConnection(connection, minted)).toEqual(
    [URL_ONLY_TURN[0].url, ...INVITATION_RELAY.turn].map((url) => ({
      urls: url,
      username: "1767229200:alcove",
      credential: FIXED_RUN_CREDENTIAL,
    })),
  );
});

test("a url the invitation and an own entry both name is listed once, with the own entry's credential", () => {
  expect(
    iceServersFromConnection(
      { turn: OWN_TURN, invitationRelay: { turn: [OWN_TURN[0].url] } },
      RUN_CREDENTIAL,
    ),
  ).toEqual([
    {
      urls: OWN_TURN[0].url,
      username: OWN_TURN[0].username,
      credential: OWN_TURN[0].credential,
    },
  ]);
});

test("an own url-only entry with no shared secret is refused even beside the invitation's relay", async () => {
  await expect(
    relayCredentialForRun(
      { turn: URL_ONLY_TURN, invitationRelay: INVITATION_RELAY },
      undefined,
      FIXED_NOW,
    ),
  ).rejects.toThrow(turnEntryNeedsSecretMessage(URL_ONLY_TURN[0].url));
});

test("an own url-only turn entry with no shared secret is refused naming the entry", async () => {
  const run = relayCredentialForRun(
    { turn: [...OWN_TURN, ...URL_ONLY_TURN] },
    undefined,
    FIXED_NOW,
  );
  await expect(run).rejects.toThrow(UsageError);
  await expect(run).rejects.toThrow(
    turnEntryNeedsSecretMessage(URL_ONLY_TURN[0].url),
  );
  expect(turnEntryNeedsSecretMessage(URL_ONLY_TURN[0].url)).toContain(
    "turns:minted.example:443?transport=tcp",
  );
});

test("an own url-only turn entry with no minted credential is a fault, not an unauthenticated entry", () => {
  expect(() => iceServersFromConnection({ turn: URL_ONLY_TURN })).toThrow(
    /no relay credential was minted/,
  );
});

const NOTICE_CREDENTIAL_FACTS =
  "the run's relay credential is derived from the exchange's shared " +
  "secret, valid for 60 minutes, and expires at 2026-01-01T01:00:00.000Z. ";

test("the notice states the credential's facts, then the one relay it is presented to", () => {
  expect(relayCredentialNotice({ turn: URL_ONLY_TURN }, RUN_CREDENTIAL)).toBe(
    NOTICE_CREDENTIAL_FACTS +
      "The run presents it to, and allocates its relay on, your own TURN " +
      "server at turns:minted.example:443?transport=tcp.",
  );
});

test("the notice with an own url-only entry first names the invitation's urls as not contacted", () => {
  expect(
    relayCredentialNotice(
      { turn: URL_ONLY_TURN, invitationRelay: INVITATION_RELAY },
      RUN_CREDENTIAL,
    ),
  ).toBe(
    NOTICE_CREDENTIAL_FACTS +
      "The run presents it to, and allocates its relay on, your own TURN " +
      "server at turns:minted.example:443?transport=tcp. The other urls " +
      "listed, turns:partner.example:443?transport=tcp, " +
      "turn:partner.example:3478, are configured to take the credential, " +
      "and the run does not contact them.",
  );
});

test("the notice with the invitation's urls first presents the credential to the first only", () => {
  const notice = relayCredentialNotice(
    { invitationRelay: INVITATION_RELAY },
    RUN_CREDENTIAL,
  );
  expect(notice).toBe(
    NOTICE_CREDENTIAL_FACTS +
      "The run presents it to, and allocates its relay on, the first TURN " +
      "server your partner's invitation named, at " +
      "turns:partner.example:443?transport=tcp. The other urls listed, " +
      "turn:partner.example:3478, are configured to take the credential, " +
      "and the run does not contact them.",
  );
  expect(notice.match(/presents it to/g)).toHaveLength(1);
});

test("the notice with an own static entry first says the minted credential reaches no relay", () => {
  const notice = relayCredentialNotice(
    {
      turn: [...OWN_TURN, ...URL_ONLY_TURN],
      invitationRelay: INVITATION_RELAY,
    },
    RUN_CREDENTIAL,
  );
  expect(notice).toBe(
    NOTICE_CREDENTIAL_FACTS +
      "The minted credential reaches no relay in this run: the run " +
      "allocates its relay on your own TURN server at " +
      "turns:own.example:443?transport=tcp and presents that entry's own " +
      "credential instead. The other urls listed, " +
      "turns:minted.example:443?transport=tcp, " +
      "turns:partner.example:443?transport=tcp, turn:partner.example:3478, " +
      "are configured to take the minted credential, and the run does not " +
      "contact them.",
  );
  expect(notice).not.toContain("presents it to");
});

test("the notice names an invitation url escaped, as the allocating relay and as one not contacted", () => {
  expect(
    relayCredentialNotice(
      {
        invitationRelay: {
          turn: [
            "turns:partner.example:443\u001b[2J",
            "turn:other.example:3478\u001b[2J",
          ],
        },
      },
      RUN_CREDENTIAL,
    ),
  ).toBe(
    NOTICE_CREDENTIAL_FACTS +
      "The run presents it to, and allocates its relay on, the first TURN " +
      "server your partner's invitation named, at " +
      "turns:partner.example:443\\x1b[2J. The other urls listed, " +
      "turn:other.example:3478\\x1b[2J, are configured to take the " +
      "credential, and the run does not contact them.",
  );
});

test("a later attempt's credential notice names the wait and the new expiry", () => {
  expect(
    relayCredentialAttemptNotice(RUN_CREDENTIAL, {
      kind: "partner-not-connected",
      waitedMs: 30 * 60_000 + 7,
    }),
  ).toBe(
    "the exchange partner has not connected within 30 minutes, so a new " +
      "connection attempt starts with a new relay credential that expires " +
      "at 2026-01-01T01:00:00.000Z",
  );
  expect(
    relayCredentialAttemptNotice(RUN_CREDENTIAL, {
      kind: "partner-not-connected",
      waitedMs: 60 * 60_000,
    }),
  ).toMatch(/^the exchange partner has not connected within 1 hour,/);
});

test("a wait under a minute is stated in seconds, never as zero", () => {
  const within = (waitedMs: number): string =>
    relayCredentialAttemptNotice(RUN_CREDENTIAL, {
      kind: "partner-not-connected",
      waitedMs,
    });
  expect(within(20_400)).toMatch(/ within 20 seconds, /);
  expect(within(59_999)).toMatch(/ within 59 seconds, /);
  expect(within(60_000)).toMatch(/ within 1 minute, /);
  expect(within(400)).toMatch(/ within 1 second, /);
  expect(within(0)).toMatch(/ within 1 second, /);
});

test("an attempt that follows a lost coordination server connection says so", () => {
  expect(
    relayCredentialAttemptNotice(RUN_CREDENTIAL, { kind: "signaling-dropped" }),
  ).toBe(
    "the connection to the coordination server was lost, so a new " +
      "connection attempt starts with a new relay credential that expires " +
      "at 2026-01-01T01:00:00.000Z",
  );
});

test("an attempt that follows an unopened data channel says so", () => {
  expect(
    relayCredentialAttemptNotice(RUN_CREDENTIAL, {
      kind: "channel-not-opened",
    }),
  ).toBe(
    "the connection to the exchange partner did not open, so a new " +
      "connection attempt starts with a new relay credential that expires " +
      "at 2026-01-01T01:00:00.000Z",
  );
});

test("an attempt that meets a partner's new connection says so rather than naming the wait", () => {
  expect(
    relayCredentialAttemptNotice(RUN_CREDENTIAL, {
      kind: "partner-reconnected",
    }),
  ).toBe(
    "the exchange partner started a new connection, so a new connection " +
      "attempt starts to meet it with a new relay credential that expires " +
      "at 2026-01-01T01:00:00.000Z",
  );
});

test("a connection with neither STUN nor TURN resolves to no servers", () => {
  expect(iceServersFromConnection({})).toEqual([]);
  expect(iceServersFromConnection({ stun: [], turn: [] })).toEqual([]);
});

// --- the configuration the peer connection is built with --------------------

/**
 * The options every configuration contains, whatever its list: werift drops an
 * incoming Binding request with no valid MESSAGE-INTEGRITY only under `sped`,
 * and DTLS 1.2 stays offered for a partner on werift's default options.
 */
const VERIFIED_INCOMING_CHECKS = {
  sped: true,
  dtls: { protocolVersions: ["1.2", "1.3"] },
};

/** A notices sink for {@link buildPeerConfiguration} that keeps each level. */
function recordedNotices() {
  const warnings: Array<string> = [];
  const infos: Array<string> = [];
  return {
    warnings,
    infos,
    notices: {
      warn: (m: string) => warnings.push(m),
      info: (m: string) => infos.push(m),
    },
  };
}

test("a configured list is passed through verbatim, with nothing logged", () => {
  const { warnings, infos, notices } = recordedNotices();
  const iceServers = [
    { urls: ["stun:stun.example:3478"] },
    { urls: "turn:relay.example:3478", username: "u", credential: "c" },
  ];
  expect(buildPeerConfiguration(iceServers, notices)).toEqual({
    iceServers,
    ...VERIFIED_INCOMING_CHECKS,
  });
  expect(warnings).toEqual([]);
  expect(infos).toEqual([]);
});

test.each([
  ["no list at all", undefined],
  ["an empty list", []],
])("%s warns and leaves the built-in default selected", (_label, servers) => {
  const { warnings, infos, notices } = recordedNotices();
  const configuration = buildPeerConfiguration(servers, notices);
  // An empty list is NOT passed through: to werift an empty `iceServers` and an
  // absent one both mean "use the built-in default", so omitting it keeps the
  // two from looking different when they are not.
  expect(configuration).toEqual(VERIFIED_INCOMING_CHECKS);
  expect(warnings).toEqual([NO_STUN_URL_WARNING]);
  expect(infos).toEqual([]);
});

test("the warning names the default, what it discloses, and how to override", () => {
  // An operator reading one line has to be able to act on it, so this pins the
  // content rather than merely that something was logged. The endpoint it names
  // is the measured one -- what werift actually falls back to is held by the
  // integration suite, and this holds the warning to that value.
  expect(NO_STUN_URL_WARNING).toBe(
    `No stun server is set, so the built-in default (${WERIFT_BUILT_IN_STUN_URI}) ` +
      "learns this host's public address and that a session took place. " +
      "Set stun to use your own.",
  );
  // A `turn` url replaces the default only over UDP, so the line offers `stun`
  // alone as the remedy.
  expect(NO_STUN_URL_WARNING).not.toContain("turn");
});

test.each([
  ["no list at all", undefined],
  ["an empty list", []],
])(
  "%s after allowed_relays emptied the TURN list warns once, naming the setting",
  (_label, servers) => {
    const { warnings, infos, notices } = recordedNotices();
    const leftOut = [
      "turn:relay-a.example.org",
      "turns:relay-b.example.org:443",
    ];
    const configuration = buildPeerConfiguration(servers, notices, leftOut);
    expect(configuration).toEqual(VERIFIED_INCOMING_CHECKS);
    // The line holds the built-in default's disclosure, so it stays a warning.
    expect(warnings).toEqual([relaysLeftOutWarning(leftOut, true)]);
    expect(infos).toEqual([]);
    expect(warnings[0]).not.toBe(NO_STUN_URL_WARNING);
    expect(warnings[0]).not.toContain(NO_STUN_URL_WARNING);
    expect(warnings[0]).toContain(
      `With no \`stun\` url listed, the built-in default (${WERIFT_BUILT_IN_STUN_URI}) ` +
        "will be used to discover this host's public address. That address, " +
        "and the fact of a session, are disclosed to that server; no " +
        "exchange content is. Set `stun` on the connection to use your own " +
        "server instead.",
    );
    expect(warnings[0]).not.toContain("(or `turn`)");
    expect(warnings[0]).toContain("connection.allowed_relays");
    expect(warnings[0]).toContain(
      "lists (relay-a.example.org, relay-b.example.org), so the run",
    );
    expect(warnings[0]).not.toContain("connection.turn");
    expect(warnings[0]).toContain("continues without a relay");
    expect(warnings[0]).toContain("Add the host of a relay");
    expect(warnings[0]).toContain("remove the setting");
  },
);

test("the allowed_relays warning quotes no malformed url and says how to write one", () => {
  const { warnings, notices } = recordedNotices();
  buildPeerConfiguration([], notices, [
    "turn:alice:TURNCREDSECRET:3478",
    "turn:alice:TURNCREDSECRET",
  ]);
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain(
    "lists (a malformed url), so the run continues without a relay. Write " +
      "each url in connection.turn or connection.invitation_relay.turn as " +
      "turn: or turns:, a host, and at most one port from 1 to 65535, for " +
      "example turn:relay.example.org:3478. Add the host",
  );
  expect(warnings[0]).toMatch(/your own server instead\.$/);
  expect(warnings[0]).not.toMatch(/alice|TURNCREDSECRET/);
});

test("the allowed_relays warning escapes the hosts it lists", () => {
  const { warnings, notices } = recordedNotices();
  buildPeerConfiguration([], notices, ["turn:relay\x1b.example.org"]);
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("(relay\\x1b.example.org)");
});

test("an emptied TURN list beside a stun url logs once at info, without the built-in default's disclosure", () => {
  const { warnings, infos, notices } = recordedNotices();
  const iceServers = [{ urls: ["stun:stun.example:3478"] }];
  const leftOut = ["turn:relay.example.org"];
  expect(buildPeerConfiguration(iceServers, notices, leftOut)).toEqual({
    iceServers,
    ...VERIFIED_INCOMING_CHECKS,
  });
  expect(warnings).toEqual([]);
  expect(infos).toEqual([relaysLeftOutWarning(leftOut)]);
  expect(infos[0]).toContain("connection.allowed_relays");
  expect(infos[0]).not.toContain(WERIFT_BUILT_IN_STUN_URI);
  expect(infos[0]).not.toContain("public address");
});

test("a list that keeps a TURN url logs nothing though allowed_relays left another out", () => {
  const { warnings, infos, notices } = recordedNotices();
  const iceServers = [
    { urls: ["stun:stun.example:3478"] },
    { urls: "turn:relay.example:3478", username: "u", credential: "c" },
  ];
  expect(
    buildPeerConfiguration(iceServers, notices, ["turn:relay.example.org"]),
  ).toEqual({ iceServers, ...VERIFIED_INCOMING_CHECKS });
  expect(warnings).toEqual([]);
  expect(infos).toEqual([]);
});

// --- what the run hands werift ----------------------------------------------

test("a run hands werift the first STUN url and the first TURN url of its list, and werift's parser keeps those alone", () => {
  const configuration = buildPeerConfiguration(
    iceServersFromConnection(
      {
        stun: ["stun:own-first.example:3478", "stun:own-second.example:3478"],
        turn: [
          {
            url: "turn:own-first.example:3478",
            username: "first-user",
            credential: "first-secret",
          },
          {
            url: "turn:own-second.example:3478",
            username: "second-user",
            credential: "second-secret",
          },
        ],
        invitationRelay: {
          turn: ["turn:partner-first.example:3478"],
          stun: ["stun:partner-first.example:3478"],
        },
      },
      RUN_CREDENTIAL,
    ),
  );

  expect(configuration.iceServers).toEqual([
    { urls: ["stun:own-first.example:3478"] },
    {
      urls: "turn:own-first.example:3478",
      username: "first-user",
      credential: "first-secret",
    },
  ]);
  const options = parseIceServers(configuration.iceServers ?? []);
  expect(options.stunServers).toEqual([["own-first.example", 3478]]);
  expect(options.turnServers).toEqual([
    {
      address: ["own-first.example", 3478],
      username: "first-user",
      password: "first-secret",
      transport: undefined,
      urls: ["turn:own-first.example:3478"],
    },
  ]);
});

test("a run hands werift the invitation's first TURN url when the connection names no TURN of its own", () => {
  const configuration = buildPeerConfiguration(
    iceServersFromConnection(
      {
        invitationRelay: {
          turn: [
            "turn:partner-first.example:3478",
            "turn:partner-second.example:3478",
          ],
          stun: [
            "stun:partner-first.example:3478",
            "stun:partner-second.example:3478",
          ],
        },
      },
      RUN_CREDENTIAL,
    ),
  );

  expect(configuration.iceServers).toEqual([
    { urls: ["stun:partner-first.example:3478"] },
    {
      urls: "turn:partner-first.example:3478",
      username: RUN_CREDENTIAL.username,
      credential: RUN_CREDENTIAL.credential,
    },
  ]);
  const options = parseIceServers(configuration.iceServers ?? []);
  expect(options.stunServers).toEqual([["partner-first.example", 3478]]);
  expect(options.turnServers).toEqual([
    {
      address: ["partner-first.example", 3478],
      username: RUN_CREDENTIAL.username,
      password: RUN_CREDENTIAL.credential,
      transport: undefined,
      urls: ["turn:partner-first.example:3478"],
    },
  ]);
});

test.each([
  [
    "only TURN urls",
    [
      { urls: "turn:a.example:3478", username: "u", credential: "c" },
      { urls: "turn:b.example:3478", username: "u", credential: "c" },
    ],
    [
      { urls: "turn:a.example:3478", username: "u", credential: "c" },
      { urls: ["stun:a.example:3478"] },
    ],
  ],
  [
    "only STUN urls, as a string and a list",
    [{ urls: "stun:a.example:3478" }, { urls: ["stun:b.example:3478"] }],
    [{ urls: "stun:a.example:3478" }],
  ],
  [
    "a TURN url before the STUN url",
    [
      { urls: "turn:a.example:3478", username: "u", credential: "c" },
      { urls: ["stun:b.example:3478", "stun:c.example:3478"] },
    ],
    [
      { urls: "turn:a.example:3478", username: "u", credential: "c" },
      { urls: ["stun:b.example:3478"] },
    ],
  ],
])(
  "a list holding %s is cut to the first of each kind, in list order",
  (_label, servers, handed) => {
    expect(buildPeerConfiguration(servers).iceServers).toEqual(handed);
  },
);

// --- a STUN url derived from the run's TURN url -----------------------------

test.each([
  ["a port given", "turn:relay.example:3479", "stun:relay.example:3479"],
  ["no port", "turn:relay.example", "stun:relay.example:3478"],
  [
    "transport=udp",
    "turn:relay.example:3479?transport=udp",
    "stun:relay.example:3479",
  ],
  ["an IPv6 host", "turn:[2001:db8::1]:3479", "stun:[2001:db8::1]:3479"],
])(
  "a turn-only list over UDP with %s lists the derived stun url, with no credential and no warning",
  (_label, turnUrl, stunUrl) => {
    const { warnings, infos, notices } = recordedNotices();
    const turn = { urls: turnUrl, username: "u", credential: "c" };
    const configuration = buildPeerConfiguration([turn], notices);
    expect(configuration).toEqual({
      iceServers: [turn, { urls: [stunUrl] }],
      ...VERIFIED_INCOMING_CHECKS,
    });
    expect(warnings).toEqual([]);
    expect(infos).toEqual([]);
    const options = parseIceServers(configuration.iceServers ?? []);
    expect(options.stunServers).toHaveLength(1);
    expect(`stun:${options.stunServers[0]?.join(":")}`).toBe(
      stunUrl.replace(/[[\]]/g, ""),
    );
  },
);

test.each([
  ["a turns: url", "turns:relay.example:443"],
  ["a turns: url over tcp", "turns:relay.example:443?transport=tcp"],
  ["a turn: url over tcp", "turn:relay.example:3478?transport=tcp"],
])(
  "a turn-only list holding %s derives no stun url and warns",
  (_label, turnUrl) => {
    const { warnings, infos, notices } = recordedNotices();
    const turn = { urls: turnUrl, username: "u", credential: "c" };
    expect(buildPeerConfiguration([turn], notices)).toEqual({
      iceServers: [turn],
      ...VERIFIED_INCOMING_CHECKS,
    });
    expect(warnings).toEqual([NO_STUN_URL_WARNING]);
    expect(infos).toEqual([]);
  },
);

test("a list holding a stun url is handed on unchanged, with no derived url and no warning", () => {
  const { warnings, infos, notices } = recordedNotices();
  const iceServers = [
    { urls: "turn:relay.example:3478", username: "u", credential: "c" },
    { urls: ["stuns:stun.example:5349"] },
  ];
  expect(buildPeerConfiguration(iceServers, notices)).toEqual({
    iceServers,
    ...VERIFIED_INCOMING_CHECKS,
  });
  expect(warnings).toEqual([]);
  expect(infos).toEqual([]);
});

test("a stun url is derived from the TURN url the run keeps, not from a later one", () => {
  const { warnings, notices } = recordedNotices();
  const first = {
    urls: "turns:relay.example:443?transport=tcp",
    username: "u",
    credential: "c",
  };
  expect(
    buildPeerConfiguration(
      [
        first,
        { urls: "turn:other.example:3478", username: "u", credential: "c" },
      ],
      notices,
    ).iceServers,
  ).toEqual([first]);
  expect(warnings).toEqual([NO_STUN_URL_WARNING]);
});

test("a TCP TURN url kept beside one allowed_relays left out warns once, of the built-in default", () => {
  const { warnings, infos, notices } = recordedNotices();
  buildPeerConfiguration(
    [
      {
        urls: "turns:relay.example:443?transport=tcp",
        username: "u",
        credential: "c",
      },
    ],
    notices,
    ["turn:left-out.example:3478"],
  );
  expect(warnings).toEqual([NO_STUN_URL_WARNING]);
  expect(infos).toEqual([]);
});

test("each UDP turn url derives one stun url, in list order, without its credential", () => {
  const derived = derivedStunUrls([
    { urls: "turns:tls.example:443", username: "u", credential: "c" },
    {
      urls: ["turn:a.example:3478?transport=tcp", "turn:B.example."],
      username: "u",
      credential: "c",
    },
    { urls: "turn:a.example", username: "u", credential: "c" },
    { urls: "turn:a.example:3478?transport=udp", username: "u2" },
    { urls: "stun:stun.example:3478" },
  ]);
  expect(derived).toEqual(["stun:b.example.:3478", "stun:a.example:3478"]);
  for (const url of derived) {
    expect(url).not.toContain("u@");
    expect(url).not.toContain("?");
  }
});

// --- plaintext signaling ----------------------------------------------------

test("a plaintext broker is logged and still resolves to a dialable location", () => {
  const warnings: Array<string> = [];
  const location = brokerLocationFromConnection(
    { host: "127.0.0.1", port: 9000, secure: false },
    (message) => warnings.push(message),
  );
  // Plaintext is the operator's own choice, and a broker on the same machine
  // is what it is for, so the location is still returned whole.
  expect(location).toEqual({
    host: "127.0.0.1",
    port: 9000,
    path: "/",
    key: "peerjs",
    secure: false,
  });
  expect(warnings).toEqual([PLAINTEXT_SIGNALING_NOTICE]);
});

test.each([
  ["secure: true", true],
  ["an omitted secure", undefined],
])("%s resolves to TLS with no warning", (_label, secure) => {
  const warnings: Array<string> = [];
  const location = brokerLocationFromConnection(
    { host: "peers.example.org", ...(secure !== undefined && { secure }) },
    (message) => warnings.push(message),
  );
  expect(location.secure).toBe(true);
  expect(warnings).toEqual([]);
});

test("a connection refused for shape warns about nothing", () => {
  // The refusal is the whole outcome: nothing will be dialed, so a warning about
  // the socket's scheme would only compete with the line the operator acts on.
  const warnings: Array<string> = [];
  expect(() =>
    brokerLocationFromConnection(
      { host: "broker.example@attacker.example", secure: false },
      (message) => warnings.push(message),
    ),
  ).toThrow(UsageError);
  expect(warnings).toEqual([]);
});

test("the plaintext line names what is disclosed, the remedy, and the legitimate use", () => {
  expect(PLAINTEXT_SIGNALING_NOTICE).toContain("`secure: false`");
  expect(PLAINTEXT_SIGNALING_NOTICE).toContain("ws:");
  expect(PLAINTEXT_SIGNALING_NOTICE).toContain("rendezvous ids");
  expect(PLAINTEXT_SIGNALING_NOTICE).toContain("session descriptions");
  expect(PLAINTEXT_SIGNALING_NOTICE).toContain("candidate addresses");
  expect(PLAINTEXT_SIGNALING_NOTICE).toContain("TLS");
  expect(PLAINTEXT_SIGNALING_NOTICE).toContain("the default");
  expect(PLAINTEXT_SIGNALING_NOTICE).toContain("same machine");
  // It states what is disclosed, not what is not.
  expect(PLAINTEXT_SIGNALING_NOTICE).not.toContain("No exchange content");
  expect(PLAINTEXT_SIGNALING_NOTICE).not.toContain("end to end");
});
