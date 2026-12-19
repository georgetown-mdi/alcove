import { describe, expect, test } from "vitest";

import {
  ConnectionConfigSchema,
  StoredConnectionConfigSchema,
  StunUrlSchema,
  readRelayUrlValue,
  relayUrlListSchema,
  relayUrlsLeftOut,
  splitRelayUrlValue,
  turnEntryWrittenIndexes,
} from "../../src/config/connection";
import {
  ExchangeSpecSchema,
  parseExchangeSpec,
  parseStoredExchangeSpec,
  safeParseExchangeSpec,
  safeParseStoredExchangeSpec,
} from "../../src/config/exchangeSpec";
import {
  decodeInvitation,
  decodeStoredInvitation,
} from "../../src/config/invitation";
import { encodeRawInvitation, minimalSsnTerms } from "../utils/support";

import type { InvitationToken } from "../../src/config/invitation";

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

describe("splitting a comma-joined relay value", () => {
  test.each([
    ["stun:a.org:3478,b.org", ["stun:a.org:3478", "stun:b.org"]],
    ["stun:a.org:3478,stun:b.org", ["stun:a.org:3478", "stun:b.org"]],
    ["stuns:a.org , b.org:5349", ["stuns:a.org", "stuns:b.org:5349"]],
    ["stun:a.org,stuns:b.org", ["stun:a.org", "stuns:b.org"]],
    ["stun:a.org,,b.org,", ["stun:a.org", "stun:b.org"]],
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
    ["stun:a.org, ", "stun:a.org"],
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

  test("leave-out: keeps an entry's valid urls, and refuses an entry with none", () => {
    const schema = relayUrlListSchema("stun", "leave-out");
    expect(schema.parse(["stun:a.org,ftp:b", "stun:c.org"])).toEqual([
      "stun:a.org",
      "stun:c.org",
    ]);
    expect(schema.safeParse(["ftp:a,ftp:b"]).success).toBe(false);
    expect(schema.safeParse(["ftp:a"]).success).toBe(false);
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
    { url: "turn:c.org,ftp:d,turn:e.org", username: "u", credential: "c" },
    { url: "turn:f.org", username: "u", credential: "c" },
    { provider: "cloudflare", key_id: "k", api_token: "@./token.txt" },
  ];

  test("names one written entry for each entry the saved file reads", () => {
    const parsed = parseStoredExchangeSpec({
      connection: webrtc({ turn: written }),
      linkage_terms: terms,
    }).connection as { turn: Array<{ url?: string }> };
    expect(turnEntryWrittenIndexes(written)).toEqual([0, 0, 1, 1, 2, 3]);
    expect(parsed.turn.map((entry) => entry.url)).toEqual([
      "turn:a.org",
      "turn:b.org",
      "turn:c.org",
      "turn:e.org",
      "turn:f.org",
      undefined,
    ]);
  });
});

describe("a saved file", () => {
  const document = {
    connection: webrtc({
      stun: ["stun:a.org,ftp:b"],
      turn: [{ url: "turn:t.org,stun:u.org", username: "u", credential: "c" }],
      invitation_relay: { stun: ["stun:c.org,stun:"] },
    }),
    linkage_terms: terms,
  };

  test("leaves out each url that is not valid, and names it", () => {
    expect(parseStoredExchangeSpec(document).connection).toMatchObject({
      stun: ["stun:a.org"],
      turn: [{ url: "turn:t.org", username: "u", credential: "c" }],
      invitationRelay: { stun: ["stun:c.org"] },
    });
    expect(relayUrlsLeftOut(document)).toEqual([
      { setting: "connection.stun", refusal: STUN_PART_REFUSAL },
      {
        setting: "connection.turn",
        refusal:
          "the 2nd turn url in the 1st entry must begin with turn: or " +
          "turns:, for example turns:relay.example.org:443?transport=tcp",
      },
      {
        setting: "connection.invitation_relay.stun",
        refusal:
          "the 2nd stun url in the 1st entry must name a host after stun: " +
          "or stuns:, for example stun:stun.example.org:3478",
      },
    ]);
    expect(() => parseExchangeSpec(document)).toThrow();
  });

  test("refuses an entry with no valid url left, and names none left out", () => {
    const none = {
      connection: webrtc({ stun: ["ftp:a,ftp:b"] }),
      linkage_terms: terms,
    };
    expect(() => parseStoredExchangeSpec(none)).toThrow(
      /the 1st stun url in the 1st entry must begin/,
    );
    expect(relayUrlsLeftOut(none)).toEqual([]);
  });

  test("a file holding no comma-joined entry names none", () => {
    expect(
      relayUrlsLeftOut({ connection: webrtc({ stun: ["stun:a.org"] }) }),
    ).toEqual([]);
    expect(relayUrlsLeftOut({ connection: { channel: "sftp" } })).toEqual([]);
    expect(relayUrlsLeftOut(null)).toEqual([]);
  });

  test("leaves out the urls of an invitation relay entry past the eighth, and names them", () => {
    const nine = Array.from({ length: 9 }, (_, i) => `h${i}.org`).join(",");
    const over = {
      connection: webrtc({ invitation_relay: { stun: [`stun:${nine}`] } }),
      linkage_terms: terms,
    };
    const stored = safeParseStoredExchangeSpec(over);
    expect(stored.success).toBe(true);
    expect(stored.data?.connection).toMatchObject({
      invitationRelay: {
        stun: Array.from({ length: 8 }, (_, i) => `stun:h${i}.org`),
      },
    });
    expect(relayUrlsLeftOut(over)).toEqual([
      {
        setting: "connection.invitation_relay.stun",
        refusal:
          "the 9th stun url, in the 1st entry, is more than the 8 a relay " +
          "locator holds",
      },
    ]);
    expect(safeParseExchangeSpec(over).success).toBe(false);
  });

  test("counts the urls of the entries before a single url past the eighth", () => {
    const seven = Array.from({ length: 7 }, (_, i) => `h${i}.org`).join(",");
    const over = {
      connection: webrtc({
        invitation_relay: {
          stun: [`stun:${seven}`, "stun:x.org", "stun:y.org"],
        },
      }),
      linkage_terms: terms,
    };
    expect(safeParseStoredExchangeSpec(over).data?.connection).toMatchObject({
      invitationRelay: {
        stun: [
          ...Array.from({ length: 7 }, (_, i) => `stun:h${i}.org`),
          "stun:x.org",
        ],
      },
    });
    expect(relayUrlsLeftOut(over).map(({ refusal }) => refusal)).toEqual([
      "the 9th stun url, in the 3rd entry, is more than the 8 a relay " +
        "locator holds",
    ]);
  });

  test("a connection's own stun list has no limit to leave urls out of", () => {
    const nine = Array.from({ length: 9 }, (_, i) => `h${i}.org`).join(",");
    const own = {
      connection: webrtc({ stun: [`stun:${nine}`] }),
      linkage_terms: terms,
    };
    expect(relayUrlsLeftOut(own)).toEqual([]);
  });

  test("the stored connection schema reads the same way", () => {
    expect(
      StoredConnectionConfigSchema.parse(webrtc({ stun: ["stun:a,ftp:b"] })),
    ).toMatchObject({ stun: ["stun:a"] });
    expect(
      ExchangeSpecSchema.safeParse({
        connection: webrtc({ stun: ["stun:a,ftp:b"] }),
        linkageTerms: terms,
      }).success,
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

  test("a stored invitation leaves it out instead", async () => {
    const encoded = await encodeRawInvitation(token(["stun:a.org,ftp:b"]));
    expect(
      (await decodeStoredInvitation(encoded)).connectionEndpoint,
    ).toMatchObject({ relay: { stun: ["stun:a.org"] } });
  });

  test("refuses more urls than a locator holds once split", async () => {
    const nine = Array.from({ length: 9 }, (_, i) => `h${i}.org`).join(",");
    await expect(
      decodeInvitation(await encodeRawInvitation(token([`stun:${nine}`]))),
    ).rejects.toThrow("a relay locator's stun list must not exceed 8 urls");
  });

  test("a stored invitation keeps the first eight urls of an entry", async () => {
    const nine = Array.from({ length: 9 }, (_, i) => `h${i}.org`).join(",");
    const decoded = await decodeStoredInvitation(
      await encodeRawInvitation(token([`stun:${nine}`])),
    );
    expect(decoded.connectionEndpoint).toMatchObject({
      relay: {
        stun: Array.from({ length: 8 }, (_, i) => `stun:h${i}.org`),
      },
    });
  });
});
