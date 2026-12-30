import { describe, expect, test } from "vitest";

import {
  ConnectionConfigSchema,
  StunUrlSchema,
  isRelayUrlRefusalIssue,
  readRelayUrlValue,
  relayUrlListSchema,
  relayUrlMayHoldCredential,
  safeParseConnectionConfig,
  safeParseConnectionRelayUrls,
  splitRelayUrlValue,
  turnEntryWrittenIndexes,
} from "@alcove/connection-settings/connection";
import {
  ExchangeSpecSchema,
  StoredRecordExchangeSpecSchema,
  parseExchangeSpec,
  parseStoredExchangeSpec,
  safeParseExchangeSpec,
} from "../../src/config/exchangeSpec.ts";
import { decodeInvitation } from "../../src/config/invitation.ts";
import { encodeRawInvitation } from "../utils/rawInvitation.ts";
import { minimalSsnTerms } from "@alcove/linkage-terms/testing/minimalTerms";

import type { InvitationToken } from "../../src/config/invitation.ts";

const terms = { ...minimalSsnTerms, linkageStrategy: "cascade" as const };

function issueMessages(result: {
  success: boolean;
  error?: { issues: Array<{ message: string; path: PropertyKey[] }> };
}): Array<[string, string]> {
  return (result.error?.issues ?? []).map((issue) => [
    issue.path.join("."),
    issue.message,
  ]);
}

const webrtc = (fields: Record<string, unknown>) => ({
  channel: "webrtc",
  server: { host: "signal.example" },
  ...fields,
});

const STUN_PART_REFUSAL =
  "the 2nd stun url in the 1st entry must begin with stun: or stuns:, for " +
  "example stun:stun.example.org:3478";

const EMPTY_PART_REFUSAL =
  "the 2nd stun url in the 1st entry is empty; remove the extra comma";

const nineHosts = Array.from({ length: 9 }, (_, i) => `h${i}.org`).join(",");

describe("splitting a comma-joined relay value", () => {
  test.each([
    ["stun:a.org:3478,b.org", ["stun:a.org:3478", "stun:b.org"]],
    ["stun:a.org:3478,stun:b.org", ["stun:a.org:3478", "stun:b.org"]],
    ["stuns:a.org , b.org:5349", ["stuns:a.org", "stuns:b.org:5349"]],
    ["stun:a.org,stuns:b.org", ["stun:a.org", "stuns:b.org"]],
    ["stun:a.org,,b.org,", ["stun:a.org", "", "stun:b.org", ""]],
    ["stun:a.org, ", ["stun:a.org", ""]],
    [",stun:a.org", ["", "stun:a.org"]],
    ["turn:a.org?transport=tcp,", ["turn:a.org?transport=tcp", ""]],
    [
      "turn:a.org?transport=udp,turn:b.org?transport=tcp",
      ["turn:a.org?transport=udp", "turn:b.org?transport=tcp"],
    ],
    ["turn:1.2.3.4:3478,turn:5.6.7.8", ["turn:1.2.3.4:3478", "turn:5.6.7.8"]],
    ["stun:a.org,http://b.org", ["stun:a.org", "http://b.org"]],
    ["a.org,b.org", ["a.org", "b.org"]],
  ])("%s names %j", (value, urls) => {
    expect(splitRelayUrlValue(value)).toEqual(urls);
  });

  test.each([
    ["stun:a.org", "stun:a.org"],
    ["turn:user:pa,ss@relay.org", "turn:user:pa,ss@relay.org"],
    [",", ","],
    ["turn:a.org?transport=udp,tcp", "turn:a.org?transport=udp,tcp"],
    [
      "turns:r.example:443?transport=tcp,udp",
      "turns:r.example:443?transport=tcp,udp",
    ],
    ["turn:a.org?transport=udp,b.org", "turn:a.org?transport=udp,b.org"],
  ])("%s names one url", (value, url) => {
    expect(splitRelayUrlValue(value)).toEqual([url]);
  });

  test.each([
    "turn:a.org?transport=udp,tcp",
    "turns:r.example:443?transport=tcp,udp",
    "turn:a.org?transport=udp,b.org",
  ])("%s is refused as one url under the refuse rule", (url) => {
    const read = readRelayUrlValue(url, "turn", 0);
    expect(read.joined).toBe(false);
    expect(read.urls).toEqual([]);
    expect(read.refusals.length).toBeGreaterThan(0);
    expect(
      ConnectionConfigSchema.safeParse(
        webrtc({ turn: [{ url, username: "u", credential: "c" }] }),
      ).success,
    ).toBe(false);
  });

  test("a url that is not valid is refused by its position, never its text", () => {
    const read = readRelayUrlValue("stun:a.org,http://SECRETHOST", "stun", 0);
    expect(read.urls).toEqual(["stun:a.org"]);
    expect(read.refusals).toEqual([STUN_PART_REFUSAL]);
    expect(read.refusals.join("\n")).not.toMatch(/SECRET/);
  });

  test("a value named by words keeps an unjoined refusal's own wording", () => {
    expect(readRelayUrlValue("stun:", "stun").refusals).toEqual([
      "the stun url must name a host after stun: or stuns:, for example " +
        "stun:stun.example.org:3478",
    ]);
    expect(
      readRelayUrlValue("stun:a.org,ftp:b", "stun", "this line").refusals,
    ).toEqual([
      "the 2nd stun url in this line must begin with stun: or stuns:, for " +
        "example stun:stun.example.org:3478",
    ]);
  });

  test("an empty part is refused by its position, as a trailing comma leaves", () => {
    expect(readRelayUrlValue("stun:a.org,", "stun", 0)).toEqual({
      urls: ["stun:a.org"],
      refusals: [EMPTY_PART_REFUSAL],
      joined: true,
    });
    expect(readRelayUrlValue(",stun:a.org", "stun", 0).refusals).toEqual([
      "the 1st stun url in the 1st entry is empty; remove the extra comma",
    ]);
  });

  test("a single url schema still refuses a comma", () => {
    expect(StunUrlSchema.safeParse("stun:a.org,b.org").success).toBe(false);
  });
});

describe("a list read", () => {
  test("refuse: names each url of an entry", () => {
    const schema = relayUrlListSchema("stun");
    expect(schema.parse(["stun:a.org:3478,b.org", "stun:c.org"])).toEqual([
      "stun:a.org:3478",
      "stun:b.org",
      "stun:c.org",
    ]);
    expect(issueMessages(schema.safeParse(["stun:a.org,ftp:b"]))).toEqual([
      ["0", STUN_PART_REFUSAL],
    ]);
  });

  test("refuses an entry with one url that is not valid, whatever its others", () => {
    const schema = relayUrlListSchema("stun");
    expect(
      issueMessages(schema.safeParse(["stun:a.org,ftp:b", "stun:c.org"])),
    ).toEqual([["0", STUN_PART_REFUSAL]]);
    expect(issueMessages(schema.safeParse(["stun:a.org,"]))).toEqual([
      ["0", EMPTY_PART_REFUSAL],
    ]);
  });

  test("with a limit, refuses the first url past it, naming its position and entry", () => {
    const schema = relayUrlListSchema("stun", 8);
    expect(
      schema.parse([`stun:${nineHosts.split(",").slice(0, 8).join(",")}`]),
    ).toHaveLength(8);
    expect(
      issueMessages(
        schema.safeParse([
          "stun:a.org",
          `stun:${nineHosts.split(",").slice(0, 7).join(",")}`,
          "stun:b.org",
        ]),
      ),
    ).toEqual([
      [
        "2",
        "the 9th stun url, in the 3rd entry, is more than the 8 the list " +
          "may hold; remove a url from the list",
      ],
    ]);
    expect(
      relayUrlListSchema("stun").parse([`stun:${nineHosts}`]),
    ).toHaveLength(9);
  });

  test("an unjoined entry is refused with the wording it had", () => {
    expect(
      issueMessages(relayUrlListSchema("stun").safeParse(["stun:a", "stun:"])),
    ).toEqual([
      [
        "1",
        "the 2nd stun url must name a host after stun: or stuns:, for " +
          "example stun:stun.example.org:3478",
      ],
    ]);
  });
});

describe("the connection block", () => {
  const connection = webrtc({
    stun: ["stun:a.org:3478,b.org"],
    turn: [
      {
        url: "turns:t1.org:443?transport=tcp,turns:t2.org:443",
        username: "alice",
        credential: "pw",
      },
      { provider: "cloudflare", keyId: "key", apiToken: "token" },
    ],
    invitationRelay: { stun: ["stun:c.org,d.org"], turn: ["turn:e.org,f.org"] },
  });

  test("names each url as its own entry, a turn entry keeping its credential", () => {
    const parsed = ConnectionConfigSchema.parse(connection);
    expect(parsed).toMatchObject({
      stun: ["stun:a.org:3478", "stun:b.org"],
      turn: [
        {
          url: "turns:t1.org:443?transport=tcp",
          username: "alice",
          credential: "pw",
        },
        { url: "turns:t2.org:443", username: "alice", credential: "pw" },
        { provider: "cloudflare" },
      ],
      invitationRelay: {
        stun: ["stun:c.org", "stun:d.org"],
        turn: ["turn:e.org", "turn:f.org"],
      },
    });
  });

  test("an exchange file reads it with no key reported dropped", () => {
    expect(
      parseExchangeSpec({ connection, linkage_terms: terms }).connection,
    ).toMatchObject({ stun: ["stun:a.org:3478", "stun:b.org"] });
  });

  test("refuses a url that is not valid, naming it by position", () => {
    const bad = webrtc({
      stun: ["stun:ok.org"],
      turn: [
        { url: "turn:ok.org" },
        { url: "turn:a.org,ftp:b", username: "u", credential: "c" },
      ],
    });
    expect(issueMessages(ConnectionConfigSchema.safeParse(bad))).toEqual([
      [
        "turn.1.url",
        "the 2nd turn url in the 2nd entry must begin with turn: or turns:, " +
          "for example turns:relay.example.org:443?transport=tcp",
      ],
    ]);
  });

  test("an unjoined turn entry is refused with the wording it had", () => {
    const bad = webrtc({ turn: [{ url: "turn:ok.org" }, { url: "turn:" }] });
    expect(issueMessages(ConnectionConfigSchema.safeParse(bad))).toEqual([
      [
        "turn.1.url",
        "the 2nd turn url must name a host after turn: or turns:, for " +
          "example turns:relay.example.org:443?transport=tcp",
      ],
    ]);
  });

  test("marks a single bad turn url as a relay url refusal, holding none of its text", () => {
    const result = safeParseConnectionConfig(
      webrtc({ turn: [{ url: "turn:" }] }),
    );
    expect(result.success).toBe(false);
    const issues = result.error?.issues ?? [];
    expect(issues).toHaveLength(1);
    expect(isRelayUrlRefusalIssue(issues[0]!)).toBe(true);
    expect(issues[0]!.message).toBe(
      "the 1st turn url must name a host after turn: or turns:, for " +
        "example turns:relay.example.org:443?transport=tcp",
    );
  });

  test("refuses a turn entry naming one url and a trailing comma, naming the empty part", () => {
    const bad = webrtc({
      turn: [{ url: "turn:a.org,", username: "u", credential: "c" }],
    });
    expect(issueMessages(ConnectionConfigSchema.safeParse(bad))).toEqual([
      [
        "turn.0.url",
        "the 2nd turn url in the 1st entry is empty; remove the extra comma",
      ],
    ]);
  });

  test("a split turn entry's other refusals name the entry", () => {
    const bad = webrtc({ turn: [{ url: "turn:a.org,b.org", username: "u" }] });
    expect(issueMessages(ConnectionConfigSchema.safeParse(bad))).toEqual([
      [
        "turn.0",
        expect.stringContaining("sets username and credential together"),
      ],
    ]);
  });
});

describe("the written entry each turn entry is read from", () => {
  const written = [
    { url: "turn:a.org,turn:b.org", username: "u", credential: "c" },
    { url: "turn:c.org,d.org,turn:e.org", username: "u", credential: "c" },
    { url: "turn:f.org", username: "u", credential: "c" },
    { provider: "cloudflare", key_id: "k", api_token: "@./token.txt" },
  ];

  test("names one written entry for each entry the saved file reads", () => {
    const parsed = parseExchangeSpec({
      connection: webrtc({ turn: written }),
      linkage_terms: terms,
    }).connection as { turn: Array<{ url?: string }> };
    expect(turnEntryWrittenIndexes(written)).toEqual([0, 0, 1, 1, 1, 2, 3]);
    expect(parsed.turn.map((entry) => entry.url)).toEqual([
      "turn:a.org",
      "turn:b.org",
      "turn:c.org",
      "turn:d.org",
      "turn:e.org",
      "turn:f.org",
      undefined,
    ]);
  });
});

describe("a saved file", () => {
  test("refuses each entry with a url that is not valid, naming the setting and the url's position", () => {
    const document = {
      connection: webrtc({
        stun: ["stun:a.org,ftp:b"],
        turn: [
          { url: "turn:t.org,stun:u.org", username: "u", credential: "c" },
        ],
        invitation_relay: { stun: ["stun:c.org,"] },
      }),
      linkage_terms: terms,
    };
    expect(issueMessages(safeParseExchangeSpec(document))).toEqual([
      ["connection.stun.0", STUN_PART_REFUSAL],
      [
        "connection.turn.0.url",
        "the 2nd turn url in the 1st entry must begin with turn: or " +
          "turns:, for example turns:relay.example.org:443?transport=tcp",
      ],
      ["connection.invitationRelay.stun.0", EMPTY_PART_REFUSAL],
    ]);
    expect(() => parseExchangeSpec(document)).toThrow(STUN_PART_REFUSAL);
  });

  test("refuses an invitation relay list past the eighth url, naming the url and its entry", () => {
    const over = {
      connection: webrtc({ invitation_relay: { stun: [`stun:${nineHosts}`] } }),
      linkage_terms: terms,
    };
    expect(issueMessages(safeParseExchangeSpec(over))).toEqual([
      [
        "connection.invitationRelay.stun.0",
        "the 9th stun url, in the 1st entry, is more than the 8 the list " +
          "may hold; remove a url from the list",
      ],
    ]);
  });

  test("marks each relay url refusal, and no other issue", () => {
    const document = {
      connection: webrtc({
        stun: ["stun:a.org,ftp:b"],
        turn: [
          { url: "turn:t.org,", username: "u", credential: "c" },
          { url: "turn:a.org,b.org", username: "u" },
        ],
        invitation_relay: { stun: [`stun:${nineHosts}`] },
      }),
      linkage_terms: terms,
      zz_unread: true,
    };
    const result = safeParseExchangeSpec(document);
    expect(result.success).toBe(false);
    const marked = (result.error?.issues ?? [])
      .filter((issue) => isRelayUrlRefusalIssue(issue))
      .map((issue) => issue.path.join("."));
    expect(marked).toEqual([
      "connection.stun.0",
      "connection.turn.0.url",
      "connection.invitationRelay.stun.0",
    ]);
    expect(result.error?.issues.length).toBeGreaterThan(marked.length);
    const relayUrls = safeParseConnectionRelayUrls({
      turn: [{ url: "turn:a.org,ftp:b" }],
    });
    expect(relayUrls.error?.issues.every(isRelayUrlRefusalIssue)).toBe(true);
  });

  test("a connection's own stun list has no limit on its urls", () => {
    const own = {
      connection: webrtc({ stun: [`stun:${nineHosts}`] }),
      linkage_terms: terms,
    };
    expect(parseExchangeSpec(own).connection).toMatchObject({
      stun: nineHosts.split(",").map((host) => `stun:${host}`),
    });
  });
});

describe("a web record's stored exchange file", () => {
  const stored = (connection: Record<string, unknown>) => ({
    connection: {
      channel: "webrtc",
      server: { host: "signal.example" },
      ...connection,
    },
    linkageTerms: terms,
  });

  test.each([
    ["stun", { stun: ["stun:ok.org,b.org", "stun:a.org,"] }],
    [
      "turn",
      {
        turn: [
          { url: "turn:ok.org,b.org" },
          { url: "turn:a.org:3478,", username: "u", credential: "c" },
          { provider: "cloudflare", keyId: "key", apiToken: "token" },
        ],
      },
    ],
    ["invitation relay stun", { invitationRelay: { stun: ["stun:a.org,"] } }],
    [
      "invitation relay turn",
      { invitationRelay: { turn: [`turn:${nineHosts}`] } },
    ],
  ])(
    "keeps a %s list holding a refused url exactly as stored, which a new file's read refuses",
    (_name, connection) => {
      const document = stored(connection);
      expect(StoredRecordExchangeSpecSchema.parse(document).connection).toEqual(
        document.connection,
      );
      expect(parseStoredExchangeSpec(document).connection).toEqual(
        document.connection,
      );
      const strict = ExchangeSpecSchema.safeParse(document);
      expect(strict.success).toBe(false);
      expect(strict.error?.issues.every(isRelayUrlRefusalIssue)).toBe(true);
      expect(safeParseConnectionRelayUrls(document.connection).success).toBe(
        false,
      );
    },
  );

  test("splits a list every url of which reads, as a new file's read does", () => {
    const document = stored({
      stun: ["stun:a.org:3478,b.org"],
      turn: [{ url: "turn:t.org,u.org" }],
      invitationRelay: { stun: ["stun:c.org,d.org"] },
    });
    expect(StoredRecordExchangeSpecSchema.parse(document)).toEqual(
      ExchangeSpecSchema.parse(document),
    );
  });

  test("refuses every other fault of a list it keeps", () => {
    expect(
      issueMessages(
        StoredRecordExchangeSpecSchema.safeParse(
          stored({ turn: [{ url: "turn:a.org,", username: "u" }] }),
        ),
      ),
    ).toEqual([
      [
        "connection.turn.0",
        expect.stringContaining("sets username and credential together"),
      ],
    ]);
    expect(
      StoredRecordExchangeSpecSchema.safeParse(
        stored({ invitationRelay: { stun: ["stun:a.org,"], extra: true } }),
      ).success,
    ).toBe(false);
    expect(
      StoredRecordExchangeSpecSchema.safeParse(
        stored({ stun: ["stun:a.org,"], unknownKey: true }),
      ).success,
    ).toBe(false);
  });
});

describe("an invitation", () => {
  const token = (stun: string[], turn?: string[]): InvitationToken => ({
    version: "1",
    linkageTerms: terms,
    sharedSecret: "A".repeat(43),
    connectionEndpoint: {
      channel: "webrtc",
      host: "signal.example",
      relay: { stun, ...(turn !== undefined ? { turn } : {}) },
    },
  });

  test("names each url of a comma-joined entry", async () => {
    const decoded = await decodeInvitation(
      await encodeRawInvitation(
        token(["stun:a.org:3478,b.org"], ["turn:t.org,u.org:3478"]),
      ),
    );
    expect(decoded.connectionEndpoint).toMatchObject({
      relay: {
        stun: ["stun:a.org:3478", "stun:b.org"],
        turn: ["turn:t.org", "turn:u.org:3478"],
      },
    });
  });

  test("refuses one url that is not valid, naming it and none of its text", async () => {
    const encoded = await encodeRawInvitation(
      token(["stun:a.org,http://SECRETHOST"]),
    );
    const refusal = decodeInvitation(encoded);
    await expect(refusal).rejects.toThrow(STUN_PART_REFUSAL);
    await expect(refusal).rejects.not.toThrow(/SECRET/);
  });

  test("refuses an empty part, naming its position", async () => {
    await expect(
      decodeInvitation(await encodeRawInvitation(token(["stun:a.org,"]))),
    ).rejects.toThrow(EMPTY_PART_REFUSAL);
  });

  test("refuses more urls than a locator holds once split", async () => {
    await expect(
      decodeInvitation(await encodeRawInvitation(token([`stun:${nineHosts}`]))),
    ).rejects.toThrow(
      "the 9th stun url, in the 1st entry, is more than the 8 the list may " +
        "hold; remove a url from the list",
    );
  });
});

describe("relayUrlMayHoldCredential", () => {
  test.each([
    "turn:user:secret@relay.example.org",
    "stun:user@relay.example.org",
    "https://user:secret@relay.example.org",
    "turn:user:se?cret@relay.example.org",
    "turn:relay.example.org?credential=secret",
    "turn:relay.example.org?transport=udp&credential=secret",
    "stun:relay.example.org?credential=secret",
    "turn:a.example.org, turn:b.example.org?credential=secret",
    "turn:a.example.org?credential=se,cret",
    "turn:relay.example.org?secret",
    "turn:relay.example.org?transport=udp;credential=secret",
    "turn:relay.example.org?transport=udp#credential=secret",
    "turn:relay.example.org?transport=udp&transport=secret",
    "turn:relay.example.org#credential=secret",
    "turn:relay.example.org;credential=secret",
    "turn:relay.example.org/transport=secret",
    "password=secret",
    "credential=secret, turn:relay.example.org",
  ])("%s may", (value) => {
    expect(relayUrlMayHoldCredential(value)).toBe(true);
  });

  test.each([
    "turns:relay.example.org:443?transport=tcp",
    "turn:relay.example.org?transport=udp,tcp",
    "turn:relay.example.org?transport=sctp",
    "stun:relay.example.org?transport=udp",
    "turn:a.example.org,turn:b.example.org,",
    "turn:a.example.org?transport=udp,turn:b.example.org?transport=tcp",
    "turn:a.example.org?transport=udp,b.example.org:3478",
    "https://relay.example.org",
    "turn:relay.example.org:99999",
    "",
  ])("%s may not", (value) => {
    expect(relayUrlMayHoldCredential(value)).toBe(false);
  });
});
