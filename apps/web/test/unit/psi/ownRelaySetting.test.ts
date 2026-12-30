import { afterEach, describe, expect, test, vi } from "vitest";

import {
  generateSharedSecret,
  relayUrlListSchema,
} from "@alcove/connection-settings/connection";
import { deriveRelayExchangeId } from "@alcove/relay/relayCredential";

import {
  MAX_RELAY_URLS,
  OwnRelaySchema,
  StoredOwnRelaySchema,
  ownRelayForInvitation,
  ownRelayRead,
  ownRelayUrlProblem,
  parseRelayUrlLines,
  parseWebSocketRelayUrl,
  relayForRun,
  webSocketRelaysForRun,
} from "@psi/transport/ownRelaySetting";
import { relayPlanForRun } from "@psi/transport/runRelayPlan";
import { webRemedyForCause } from "@exchange/webFailureRemedy";

import type { OwnRelay } from "@psi/transport/ownRelaySetting";
import type { RelayLocator } from "@psi/transport/rendezvous";

const OWN: RelayLocator = {
  turn: ["turns:relay.example.org:443?transport=tcp"],
  stun: ["stun:stun.example.org:3478"],
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("an exchange's own relay", () => {
  test("holds urls and nothing else", () => {
    expect(OwnRelaySchema.safeParse(OWN).success).toBe(true);
    expect(
      OwnRelaySchema.safeParse({ ...OWN, credential: "not-a-real-credential" })
        .success,
    ).toBe(false);
  });

  test("refuses a url outside the grammar, and a relay naming none", () => {
    expect(
      OwnRelaySchema.safeParse({ turn: ["turn:"], stun: [] }).success,
    ).toBe(false);
    expect(
      OwnRelaySchema.safeParse({
        ...OWN,
        websocket: "ws://wsrelay.example.org",
      }).success,
    ).toBe(false);
    expect(OwnRelaySchema.safeParse({ turn: [], stun: [] }).success).toBe(
      false,
    );
  });

  test("an entry joining urls with commas names each", () => {
    const relay = {
      turn: ["turn:t.org,u.org:3478"],
      stun: ["stun:a.org:3478,b.org"],
    };
    const split = {
      turn: ["turn:t.org", "turn:u.org:3478"],
      stun: ["stun:a.org:3478", "stun:b.org"],
    };
    expect(OwnRelaySchema.parse(relay)).toEqual(split);
  });

  test("refuses a joined entry with a url that is not valid, naming the url by position", () => {
    const relay = { turn: [], stun: ["stun:a.org:3478,ftp:SECRET.org"] };
    const result = OwnRelaySchema.safeParse(relay);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.message)).toEqual([
      "the 2nd stun url in the 1st entry must begin with stun: or stuns:, " +
        "for example stun:stun.example.org:3478",
    ]);
    expect(JSON.stringify(result.error?.issues)).not.toContain("SECRET");
  });

  test("refuses an empty part of a joined entry", () => {
    const result = OwnRelaySchema.safeParse({
      turn: [],
      stun: ["stun:a.org,"],
    });
    expect(result.error?.issues.map((issue) => issue.message)).toEqual([
      "the 2nd stun url in the 1st entry is empty; remove the extra comma",
    ]);
  });

  test("refuses an entry joining more urls than a list holds, naming the first past it", () => {
    const nine = Array.from({ length: 9 }, (_, i) => `h${i}.org`).join(",");
    const result = OwnRelaySchema.safeParse({
      turn: [],
      stun: [`stun:${nine}`],
    });
    expect(result.error?.issues.map((issue) => issue.message)).toEqual([
      `the ${MAX_RELAY_URLS + 1}th stun url, in the 1st entry, is more than ` +
        `the ${MAX_RELAY_URLS} the list may hold; remove a url from the list`,
    ]);
  });

  test("a stored relay keeps a list holding a refused url as stored, and splits one that reads", () => {
    const nine = Array.from({ length: 9 }, (_, i) => `h${i}.org`).join(",");
    const stored = {
      turn: ["turn:t.org,u.org:3478"],
      stun: ["stun:a.org:3478,ftp:SECRET.org", "stun:c.org"],
    };
    expect(StoredOwnRelaySchema.parse(stored)).toEqual({
      turn: ["turn:t.org", "turn:u.org:3478"],
      stun: stored.stun,
    });
    expect(
      StoredOwnRelaySchema.parse({ turn: [`turn:${nine}`], stun: [] }),
    ).toEqual({ turn: [`turn:${nine}`], stun: [] });
    expect(
      StoredOwnRelaySchema.safeParse({ turn: [], stun: [], username: "u" })
        .success,
    ).toBe(false);
  });

  test("names the first url a save of its Connection settings refuses, TURN first", () => {
    expect(ownRelayUrlProblem(OWN as OwnRelay)).toBeUndefined();
    expect(
      ownRelayUrlProblem({
        turn: ["turn:t.org", "turn:a.org,"],
        stun: ["stun:a.org:3478,ftp:SECRET.org"],
      }),
    ).toEqual({
      kind: "turn",
      problem: {
        line: 2,
        message:
          "the 2nd turn url in this line is empty; remove the extra comma",
      },
    });
    const nine = Array.from({ length: 9 }, (_, i) => `h${i}.org`).join(",");
    expect(ownRelayUrlProblem({ turn: [], stun: [`stun:${nine}`] })).toEqual({
      kind: "stun",
      problem: { message: `enter at most ${MAX_RELAY_URLS} urls` },
    });
  });

  test("names the entry of a stored list the url grammar refuses that shows no refused line", () => {
    expect(
      ownRelayUrlProblem({ turn: ["turns:a.org:443", ""], stun: [] }),
    ).toEqual({
      kind: "turn",
      problem: {
        message: "stored entry 2 is blank; a save writes the list without it",
      },
    });
    expect(
      ownRelayUrlProblem({ turn: [], stun: ["stun:a.org", " "] })?.kind,
    ).toBe("stun");
  });

  const NINE = Array.from({ length: 9 }, (_, i) => `h${i}.org`).join(",");

  test.each([
    [
      "valid lists",
      { turn: ["turns:a.org:443", "turn:b.org"], stun: ["stun:a.org"] },
      false,
    ],
    [
      "a joined entry that reads",
      { turn: ["turn:a.org,b.org"], stun: [] },
      false,
    ],
    ["a blank turn entry", { turn: ["turns:a.org:443", ""], stun: [] }, true],
    ["a whitespace stun entry", { turn: [], stun: ["stun:a.org", " "] }, true],
    [
      "a turn entry holding a line break",
      { turn: ["turns:a.org:443\nturns:b.org:443"], stun: [] },
      true,
    ],
    ["a list past its limit", { turn: [`turn:${NINE}`], stun: [] }, true],
    [
      "a turn entry with a bad scheme",
      { turn: ["https://a.org"], stun: [] },
      true,
    ],
    [
      "a stun entry with a bad scheme",
      { turn: [], stun: ["turn:a.org"] },
      true,
    ],
    [
      "a joined entry with a bad part",
      { turn: [], stun: ["stun:a.org,ftp:b.org"] },
      true,
    ],
  ] as const)(
    "a stored relay with %s is held exactly where the strict list grammar refuses it",
    (_shape, lists, held) => {
      const refused = (["turn", "stun"] as const).some(
        (kind) =>
          !relayUrlListSchema(kind, MAX_RELAY_URLS).safeParse(lists[kind])
            .success,
      );
      expect(refused).toBe(held);
      const stored = StoredOwnRelaySchema.parse(lists);
      expect(ownRelayUrlProblem(stored) !== undefined).toBe(held);
    },
  );

  test("reads as none where it is absent", () => {
    expect(ownRelayRead(undefined)).toEqual({ kind: "none" });
    expect(ownRelayRead(OWN)).toEqual({ kind: "set", relay: OWN });
  });
});

describe("parseRelayUrlLines", () => {
  test("reads one url per line, skipping blank lines and trimming", () => {
    expect(
      parseRelayUrlLines(
        "  turns:relay.example.org:443?transport=tcp\n\nturn:relay.example.org:3478\n",
        "turn",
      ),
    ).toEqual({
      ok: true,
      urls: [
        "turns:relay.example.org:443?transport=tcp",
        "turn:relay.example.org:3478",
      ],
    });
  });

  test("names each refused line with the connection grammar's message", () => {
    const result = parseRelayUrlLines(
      "turn:relay.example.org:3478\nturn:\nstun:relay.example.org",
      "turn",
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems.map((problem) => problem.line)).toEqual([2, 3]);
    expect(result.problems[0].message).toMatch(/must name a host/);
  });

  test("names each line holding a port not from 1 to 65535, and never the url", () => {
    const result = parseRelayUrlLines(
      "turn:relay.example.org:3478\nturns:relay.example.org:99999\nturn:a.example.org:3478,b.example.org:0",
      "turn",
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems.map((problem) => problem.line)).toEqual([2, 3]);
    for (const { message } of result.problems) {
      expect(message).toContain("a port that is not from 1 to 65535");
      expect(message).not.toMatch(/\.$|99999|b\.example/);
    }
  });

  test("names a url with a bad port by its place among all the line's urls", () => {
    const result = parseRelayUrlLines(
      "turn:a.org:3478,ftp:bad.org,turn:c.org:99999",
      "turn",
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems[1]?.message).toMatch(
      /^the 3rd turn url names a port/,
    );
  });

  test("reads urls a line joins with commas as separate urls", () => {
    expect(
      parseRelayUrlLines("stun:a.org:3478,b.org\nstun:c.org", "stun"),
    ).toEqual({
      ok: true,
      urls: ["stun:a.org:3478", "stun:b.org", "stun:c.org"],
    });
  });

  test("refuses a url a line joins that is not valid, naming which", () => {
    expect(
      parseRelayUrlLines("stun:c.org\nstun:a.org,ftp:SECRETHOST", "stun"),
    ).toEqual({
      ok: false,
      problems: [
        {
          line: 2,
          message:
            "the 2nd stun url in this line must begin with stun: or " +
            "stuns:, for example stun:stun.example.org:3478",
        },
      ],
    });
  });

  test("refuses more urls than a list holds once a line is split", () => {
    const line = Array.from(
      { length: MAX_RELAY_URLS + 1 },
      (_, index) => `stun:stun${index}.example.org`,
    ).join(",");
    expect(parseRelayUrlLines(line, "stun").ok).toBe(false);
  });

  test("holds a stun list to the stun grammar", () => {
    expect(parseRelayUrlLines("turn:relay.example.org", "stun").ok).toBe(false);
  });

  test("refuses more urls than a list holds", () => {
    const lines = Array.from(
      { length: MAX_RELAY_URLS + 1 },
      (_, index) => `stun:stun${index}.example.org`,
    ).join("\n");
    expect(parseRelayUrlLines(lines, "stun").ok).toBe(false);
  });
});

describe("relayForRun", () => {
  const NO_RESTRICTION = undefined;

  const invitation: RelayLocator = {
    turn: ["turns:partner-relay.example.org:443"],
    stun: [],
  };

  test("lists the own setting's urls, then the invitation's, per kind", () => {
    const named: RelayLocator = {
      turn: ["turns:partner-relay.example.org:443"],
      stun: ["stun:partner-relay.example.org:3478"],
    };
    expect(
      relayForRun(named, NO_RESTRICTION, () => ({ kind: "set", relay: OWN })),
    ).toEqual({
      turn: [...OWN.turn, ...named.turn],
      stun: [...OWN.stun, ...named.stun],
    });
  });

  test("keeps the own setting's kind the invitation leaves unnamed", () => {
    expect(
      relayForRun(invitation, NO_RESTRICTION, () => ({
        kind: "set",
        relay: OWN,
      })),
    ).toEqual({
      turn: [...OWN.turn, ...invitation.turn],
      stun: OWN.stun,
    });
    expect(
      relayForRun(
        { stun: ["stun:partner-relay.example.org:3478"] },
        NO_RESTRICTION,
        () => ({
          kind: "set",
          relay: OWN,
        }),
      ),
    ).toEqual({
      turn: OWN.turn,
      stun: [...OWN.stun, "stun:partner-relay.example.org:3478"],
    });
  });

  test("lists a url both name once", () => {
    expect(
      relayForRun(OWN, NO_RESTRICTION, () => ({ kind: "set", relay: OWN })),
    ).toEqual(OWN);
  });

  test("lists the invitation's STUN urls where the own setting names none", () => {
    const named = { stun: ["stun:partner-relay.example.org:3478"] };
    expect(
      relayForRun(named, NO_RESTRICTION, () => ({ kind: "none" })),
    ).toStrictEqual({ turn: [], stun: named.stun });
    expect(
      relayForRun(named, NO_RESTRICTION, () => ({
        kind: "set",
        relay: { turn: OWN.turn, stun: [] },
      })),
    ).toStrictEqual({ turn: OWN.turn, stun: named.stun });
  });

  test("uses the invitation's relay alone with no own setting", () => {
    expect(
      relayForRun(invitation, NO_RESTRICTION, () => ({ kind: "none" })),
    ).toEqual(invitation);
  });

  test("falls back to the own setting", () => {
    expect(
      relayForRun(undefined, NO_RESTRICTION, () => ({
        kind: "set",
        relay: OWN,
      })),
    ).toEqual(OWN);
  });

  test("lists only the TURN urls the allowed relays keep, and every STUN url", () => {
    const named: RelayLocator = {
      turn: ["turns:partner-relay.example.org:443"],
      stun: ["stun:partner-relay.example.org:3478"],
    };
    expect(
      relayForRun(named, ["relay.example.org"], () => ({
        kind: "set",
        relay: OWN,
      })),
    ).toEqual({
      turn: OWN.turn,
      stun: [...OWN.stun, ...named.stun],
    });
  });

  test("is none with neither", () => {
    expect(
      relayForRun(undefined, NO_RESTRICTION, () => ({ kind: "none" })),
    ).toBeUndefined();
  });
});

describe("the own WebSocket relay", () => {
  const WEBSOCKET = "wss://wsrelay.example.org/relay";
  const PARTNER = "wss://partner.example.net/relay";

  test("parseWebSocketRelayUrl reads one url, blank as none, with the library's message for a refusal", () => {
    expect(parseWebSocketRelayUrl("  ")).toEqual({ ok: true });
    expect(parseWebSocketRelayUrl(` ${WEBSOCKET} `)).toEqual({
      ok: true,
      url: WEBSOCKET,
    });
    const refused = parseWebSocketRelayUrl(`${WEBSOCKET}?token=x`);
    expect(refused.ok).toBe(false);
    if (!refused.ok)
      expect(refused.message).toMatch(
        /^the WebSocket relay url has a query or fragment/,
      );
  });

  test("a run lists its own before the invitation's, each once, less those the allowed relays leave out", () => {
    const own = () => ({
      kind: "set" as const,
      relay: { ...OWN, websocket: WEBSOCKET },
    });
    expect(
      webSocketRelaysForRun({ websocket: PARTNER }, undefined, own),
    ).toEqual([WEBSOCKET, PARTNER]);
    expect(
      webSocketRelaysForRun({ websocket: WEBSOCKET }, undefined, own),
    ).toEqual([WEBSOCKET]);
    expect(
      webSocketRelaysForRun(
        { websocket: PARTNER },
        ["partner.example.net"],
        own,
      ),
    ).toEqual([PARTNER]);
  });

  test("an invitation names it beside the own TURN and STUN urls where the allowed relays keep it", () => {
    const own = () => ({
      kind: "set" as const,
      relay: { ...OWN, websocket: WEBSOCKET },
    });
    expect(ownRelayForInvitation(undefined, own)).toStrictEqual({
      ...OWN,
      websocket: WEBSOCKET,
    });
    expect(ownRelayForInvitation(["relay.example.org"], own)).toStrictEqual({
      turn: OWN.turn,
      stun: OWN.stun,
    });
    expect(
      ownRelayForInvitation(undefined, () => ({
        kind: "set",
        relay: { turn: [], stun: [], websocket: WEBSOCKET },
      })),
    ).toEqual({ websocket: WEBSOCKET });
  });
});

describe("the WebSocket relays a run's plan lists", () => {
  const WEBSOCKET = "wss://wsrelay.example.org/relay";
  const PARTNER = "wss://partner.example.net/relay";
  const SITE_WEBSOCKET = "wss://site-relay.example.com/relay";
  const SITE = {
    turnUrl: "turns:site-relay.example.com:443?transport=tcp",
    registrarUrl: "https://site-relay.example.com",
    websocketUrl: SITE_WEBSOCKET,
  };
  const ownWithWebSocket = () => ({
    kind: "set" as const,
    relay: { ...OWN, websocket: WEBSOCKET },
  });
  const enrolled = () =>
    Promise.resolve({ kind: "enrolled" as const, lapsesAt: "x" });

  test("lists the exchange's own, the invitation's, then the default relay's, each with its exchange id", async () => {
    const secret = generateSharedSecret();
    const derived = await deriveRelayExchangeId(secret);
    const plan = await relayPlanForRun(
      secret,
      { websocket: PARTNER, websocketExchangeId: "partner-weekly" },
      undefined,
      {
        readOwn: ownWithWebSocket,
        ownRelayExchangeId: "own-weekly",
        setting: () => SITE,
        enroll: vi.fn(enrolled),
      },
    );
    expect(plan.websocketRelays).toEqual([
      { url: WEBSOCKET, exchangeId: "own-weekly", source: "own" },
      { url: PARTNER, exchangeId: "partner-weekly", source: "invitation" },
      { url: SITE_WEBSOCKET, exchangeId: derived },
    ]);
  });

  test("the default relay's url has no source where the invitation names it, so its refusal asks for whoever runs the site", async () => {
    const plan = await relayPlanForRun(
      generateSharedSecret(),
      { turn: [SITE.turnUrl], websocket: SITE_WEBSOCKET },
      undefined,
      { setting: () => SITE, enroll: vi.fn(enrolled) },
    );
    expect(plan.websocketRelays.map((relay) => relay.url)).toEqual([
      SITE_WEBSOCKET,
    ]);
    const { source } = plan.websocketRelays[0];
    expect(source).toBeUndefined();
    expect(
      webRemedyForCause({
        kind: "relay-connection-failed",
        relaySource: source,
        failure: "refused-message",
      }),
    ).toBe(
      "Run the exchange again; if it fails the same way, ask whoever runs " +
        "this site to check its relay.",
    );
  });

  test("another relay the invitation names keeps the invitation as its source beside the default relay", async () => {
    const plan = await relayPlanForRun(
      generateSharedSecret(),
      { websocket: PARTNER },
      undefined,
      { setting: () => SITE, enroll: vi.fn(enrolled) },
    );
    expect(
      plan.websocketRelays.map(({ url, source }) => ({ url, source })),
    ).toEqual([
      { url: PARTNER, source: "invitation" },
      { url: SITE_WEBSOCKET, source: undefined },
    ]);
  });

  test("a relay with no exchange id named is proven under the id derived from the secret", async () => {
    const secret = generateSharedSecret();
    const derived = await deriveRelayExchangeId(secret);
    const plan = await relayPlanForRun(
      secret,
      { websocket: PARTNER },
      undefined,
      {
        readOwn: ownWithWebSocket,
        setting: () => undefined,
      },
    );
    expect(plan.websocketRelays).toEqual([
      { url: WEBSOCKET, exchangeId: derived, source: "own" },
      { url: PARTNER, exchangeId: derived, source: "invitation" },
    ]);
  });

  test("with a previous secret, each relay under the derived id is listed again under that secret's id, and one under a named id once", async () => {
    const current = generateSharedSecret();
    const previous = generateSharedSecret();
    const enroll = vi.fn(enrolled);
    const plan = await relayPlanForRun(
      current,
      { websocket: PARTNER, websocketExchangeId: "partner-weekly" },
      undefined,
      {
        readOwn: ownWithWebSocket,
        setting: () => SITE,
        enroll,
        previousSharedSecret: previous,
      },
    );
    const derived = await deriveRelayExchangeId(current);
    const derivedPrevious = await deriveRelayExchangeId(previous);
    expect(plan.websocketRelays).toEqual([
      { url: WEBSOCKET, exchangeId: derived, source: "own" },
      { url: PARTNER, exchangeId: "partner-weekly", source: "invitation" },
      { url: SITE_WEBSOCKET, exchangeId: derived },
      {
        url: WEBSOCKET,
        exchangeId: derivedPrevious,
        source: "own",
        underPreviousSecret: true,
      },
      {
        url: SITE_WEBSOCKET,
        exchangeId: derivedPrevious,
        underPreviousSecret: true,
      },
    ]);
    expect(enroll).toHaveBeenCalledTimes(2);
  });

  test("with a previous secret the default relay could not enroll, its url is listed under the current secret only", async () => {
    const current = generateSharedSecret();
    const previous = generateSharedSecret();
    const plan = await relayPlanForRun(current, undefined, undefined, {
      readOwn: () => ({ kind: "set", relay: OWN }),
      setting: () => SITE,
      enroll: vi.fn((params: { sharedSecret: string }) =>
        Promise.resolve(
          params.sharedSecret === previous
            ? { kind: "failed" as const, detail: "HTTP 503" }
            : { kind: "enrolled" as const, lapsesAt: "x" },
        ),
      ),
      previousSharedSecret: previous,
    });
    expect(plan.websocketRelays).toEqual([
      { url: SITE_WEBSOCKET, exchangeId: await deriveRelayExchangeId(current) },
    ]);
  });

  test("a url both name is listed once, as the exchange's own, under the invitation's exchange id", async () => {
    const plan = await relayPlanForRun(
      generateSharedSecret(),
      { websocket: WEBSOCKET, websocketExchangeId: "partner-weekly" },
      undefined,
      {
        readOwn: ownWithWebSocket,
        ownRelayExchangeId: "own-weekly",
        setting: () => undefined,
      },
    );
    expect(plan.websocketRelays).toEqual([
      { url: WEBSOCKET, exchangeId: "partner-weekly", source: "own" },
    ]);
  });

  test("lists only the relays the allowed relays keep, and enrolls for the default one they keep", async () => {
    const enroll = vi.fn(enrolled);
    const plan = await relayPlanForRun(
      generateSharedSecret(),
      { websocket: PARTNER },
      ["site-relay.example.com:443"],
      { readOwn: ownWithWebSocket, setting: () => SITE, enroll },
    );
    expect(plan.websocketRelays.map((relay) => relay.url)).toEqual([
      SITE_WEBSOCKET,
    ]);
    expect(enroll).toHaveBeenCalledOnce();
  });

  test("a run whose allowed relays keep only the default WebSocket relay url enrolls there and lists it, naming the urls left out", async () => {
    const enroll = vi.fn(enrolled);
    const onRunNotice = vi.fn();
    const site = {
      ...SITE,
      websocketUrl: "wss://site-wsrelay.example.com/relay",
    };
    const secret = generateSharedSecret();
    const plan = await relayPlanForRun(
      secret,
      { websocket: site.websocketUrl },
      ["site-wsrelay.example.com"],
      { readOwn: ownWithWebSocket, setting: () => site, enroll, onRunNotice },
    );
    expect(enroll).toHaveBeenCalledTimes(1);
    expect(plan.websocketRelays).toEqual([
      {
        url: site.websocketUrl,
        exchangeId: await deriveRelayExchangeId(secret),
      },
    ]);
    const leftOut = [...OWN.turn, SITE.turnUrl, WEBSOCKET];
    expect(plan.relaysLeftOut).toEqual(leftOut);
    expect(onRunNotice).toHaveBeenCalledExactlyOnceWith(
      `Your allowed relays keep ${site.websocketUrl} and leave out ` +
        `${leftOut.join(", ")} for this run.`,
    );
  });

  test("the default relay's url is left out when the run could not enroll there, even where the invitation names it", async () => {
    const plan = await relayPlanForRun(
      generateSharedSecret(),
      { websocket: SITE_WEBSOCKET },
      undefined,
      {
        readOwn: ownWithWebSocket,
        setting: () => SITE,
        enroll: vi.fn(() =>
          Promise.resolve({ kind: "failed" as const, detail: "HTTP 503" }),
        ),
      },
    );
    expect(plan.websocketRelays.map((relay) => relay.url)).toEqual([WEBSOCKET]);
  });

  test("a run listing no WebSocket relay lists none", async () => {
    const plan = await relayPlanForRun(
      generateSharedSecret(),
      undefined,
      undefined,
      {
        readOwn: () => ({ kind: "set", relay: OWN }),
        setting: () => undefined,
      },
    );
    expect(plan.websocketRelays).toEqual([]);
  });
});
