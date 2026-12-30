import { describe, expect, test, vi } from "vitest";

import { generateSharedSecret } from "@alcove/connection-settings/connection";

import {
  ALLOWED_RELAYS_REMEDY,
  allowedRelaysRunNotice,
  parseExchangeAllowedRelayLines,
} from "@psi/transport/relayRestriction";
import {
  invitationRelayWithDefault,
  relayWithDefaultForRun,
} from "@psi/transport/defaultRelay";
import {
  ownRelayForInvitation,
  relayForRun,
} from "@psi/transport/ownRelaySetting";
import { defaultRelayNotEnrolledNotice } from "@psi/transport/defaultRelayRefusal";
import { relayPlanForRun } from "@psi/transport/runRelayPlan";

import type { OwnRelayRead } from "@psi/transport/ownRelaySetting";

const OWN_URL = "turns:own.example.org:443?transport=tcp";
const PARTNER_URL = "turn:partner.example.net:3478?transport=udp";
const SITE = {
  turnUrl: "turns:site.example.com:443?transport=tcp",
  registrarUrl: "https://registrar.site.example.com",
};

const readOwn = (): OwnRelayRead => ({
  kind: "set",
  relay: { turn: [OWN_URL], stun: ["stun:own.example.org:3478"] },
});

describe("parseExchangeAllowedRelayLines", () => {
  test("normalizes each entry as the library's allowed_relays does, once each", () => {
    expect(
      parseExchangeAllowedRelayLines(
        " Relay.Example.ORG. \n\nrelay.example.org\n[2001:DB8::1]:3478\n",
      ),
    ).toEqual({
      ok: true,
      entries: ["relay.example.org", "[2001:db8::1]:3478"],
    });
  });

  test("blank text leaves the setting unset", () => {
    expect(parseExchangeAllowedRelayLines(" \n")).toEqual({ ok: true });
  });

  test("names each refused line and the form", () => {
    const parsed = parseExchangeAllowedRelayLines(
      "relay.example.org\nturns:relay.example.org:443\nrelay.example.org:0",
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.problems.map((problem) => problem.line)).toEqual([2, 3]);
    expect(parsed.problems[0]?.message).toMatch(
      /^enter a host and an optional port .*with no turn: or turns: scheme$/,
    );
  });

  test("bounds neither how many entries nor how long one is, as the library does not", () => {
    const hosts = Array.from(
      { length: 20 },
      (_unused, index) => `relay-${String(index)}.example.org`,
    );
    const long = `${"a".repeat(2000)}.example.org`;
    expect(parseExchangeAllowedRelayLines([...hosts, long].join("\n"))).toEqual(
      { ok: true, entries: [...hosts, long] },
    );
  });
});

describe("the remedy for a run that left relays out", () => {
  test("names where an exchange's own list is set, and no browser-wide page", () => {
    expect(ALLOWED_RELAYS_REMEDY).toBe(
      "To let a run try a relay left out, add its host to the exchange's " +
        "Allowed relays, or remove them. A saved exchange sets them on its " +
        "own page; any other exchange sets them on its review, before the " +
        "invitation is created or accepted.",
    );
    expect(ALLOWED_RELAYS_REMEDY).not.toContain("Relay server page");
  });
});

describe("the relays a browser run lists under its allowed relays", () => {
  test("own and invitation TURN urls an entry names are kept, and STUN urls untouched", () => {
    expect(
      relayForRun({ turn: [PARTNER_URL] }, ["partner.example.net"], readOwn),
    ).toEqual({
      turn: [PARTNER_URL],
      stun: ["stun:own.example.org:3478"],
    });
    expect(relayForRun({ turn: [PARTNER_URL] }, undefined, readOwn)).toEqual({
      turn: [OWN_URL, PARTNER_URL],
      stun: ["stun:own.example.org:3478"],
    });
  });

  test("an invitation it creates names the default relay only where it is kept", () => {
    const own = { turn: [OWN_URL], stun: [] };
    expect(invitationRelayWithDefault(own, SITE, ["own.example.org"])).toBe(
      own,
    );
    expect(
      invitationRelayWithDefault(own, SITE, ["site.example.com:443"]),
    ).toEqual({
      turn: [OWN_URL, SITE.turnUrl],
      stun: [],
      registrar: SITE.registrarUrl,
    });
  });

  test("a default relay left out is neither enrolled at nor listed", async () => {
    const enroll = vi.fn();
    const relay = { turn: [OWN_URL], stun: [] };
    const run = await relayWithDefaultForRun(
      generateSharedSecret(),
      relay,
      ["own.example.org"],
      { setting: () => SITE, enroll },
    );
    expect(run.relay).toBe(relay);
    expect(run).not.toHaveProperty("defaultWebSocketRelay");
    expect(enroll).not.toHaveBeenCalled();
  });
});

describe("relayPlanForRun", () => {
  test("keeps the relays named and says which it kept and left out", async () => {
    const onRunNotice = vi.fn();
    const plan = await relayPlanForRun(
      generateSharedSecret(),
      { turn: [PARTNER_URL] },
      ["own.example.org", "site.example.com:443"],
      {
        readOwn,
        setting: () => SITE,
        enroll: vi.fn(() =>
          Promise.resolve({ kind: "enrolled" as const, lapsesAt: "x" }),
        ),
        onRunNotice,
      },
    );
    expect(plan).toEqual({
      relay: {
        turn: [OWN_URL, SITE.turnUrl],
        stun: ["stun:own.example.org:3478"],
      },
      relaysLeftOut: [PARTNER_URL],
      websocketRelays: [],
    });
    expect(onRunNotice).toHaveBeenCalledExactlyOnceWith(
      allowedRelaysRunNotice([OWN_URL, SITE.turnUrl], [PARTNER_URL]),
    );
    expect(onRunNotice.mock.calls[0]?.[0]).toBe(
      `Your allowed relays keep ${OWN_URL}, ${SITE.turnUrl} and leave out ` +
        `${PARTNER_URL} for this run.`,
    );
  });

  test("unset, lists every relay with no notice", async () => {
    const onRunNotice = vi.fn();
    const plan = await relayPlanForRun(
      generateSharedSecret(),
      { turn: [PARTNER_URL] },
      undefined,
      { readOwn, setting: () => undefined, onRunNotice },
    );
    expect(plan).toEqual({
      relay: {
        turn: [OWN_URL, PARTNER_URL],
        stun: ["stun:own.example.org:3478"],
      },
      relaysLeftOut: [],
      websocketRelays: [],
    });
    expect(onRunNotice).not.toHaveBeenCalled();
  });

  test("a run whose every TURN url is left out continues without one", async () => {
    const plan = await relayPlanForRun(
      generateSharedSecret(),
      undefined,
      ["other.example"],
      { readOwn, setting: () => undefined },
    );
    expect(plan.relay).toEqual({
      turn: [],
      stun: ["stun:own.example.org:3478"],
    });
    expect(plan.relaysLeftOut).toEqual([OWN_URL]);
  });

  test("a failed default relay enrollment says so after the allowed relays notice, and the run continues", async () => {
    const onRunNotice = vi.fn();
    const plan = await relayPlanForRun(
      generateSharedSecret(),
      { turn: [PARTNER_URL] },
      ["site.example.com"],
      {
        readOwn,
        setting: () => SITE,
        enroll: vi.fn(() =>
          Promise.resolve({
            kind: "failed" as const,
            detail: "HTTP 503",
            answer: { status: 503 },
          }),
        ),
        onRunNotice,
      },
    );
    expect(plan).toEqual({
      relay: {
        turn: [],
        stun: ["stun:own.example.org:3478"],
      },
      relaysLeftOut: [OWN_URL, PARTNER_URL],
      websocketRelays: [],
    });
    expect(onRunNotice.mock.calls).toEqual([
      [allowedRelaysRunNotice([SITE.turnUrl], [OWN_URL, PARTNER_URL])],
      [defaultRelayNotEnrolledNotice({ cause: "other" })],
    ]);
  });

  test("with no relay at all, a failed default relay enrollment says so and the run continues", async () => {
    const onRunNotice = vi.fn();
    const plan = await relayPlanForRun(
      generateSharedSecret(),
      undefined,
      undefined,
      {
        readOwn: () => ({ kind: "none" }),
        setting: () => SITE,
        enroll: vi.fn(() =>
          Promise.resolve({
            kind: "failed" as const,
            detail: "HTTP 503",
            answer: { status: 503 },
          }),
        ),
        onRunNotice,
      },
    );
    expect(plan).toEqual({ relaysLeftOut: [], websocketRelays: [] });
    expect(onRunNotice).toHaveBeenCalledExactlyOnceWith(
      defaultRelayNotEnrolledNotice({ cause: "other" }),
    );
  });

  describe("the build's STUN url", () => {
    const STUN = "stun:site.example.com:3478";
    const OTHER_STUN = "stun:other.example.org:3478";
    const WEBSOCKET_URL = "wss://wsrelay.example.com/relay";
    const withStun = { ...SITE, stunUrl: STUN };
    const switchedOff = () => ({ kind: "opt-in", relay: withStun }) as const;
    const noOwn = (): OwnRelayRead => ({ kind: "none" });

    test("is left out with the switched off relay where the allowed relays leave out its TURN url", async () => {
      const plan = await relayPlanForRun(
        generateSharedSecret(),
        { turn: [PARTNER_URL], stun: [OTHER_STUN, STUN] },
        ["partner.example.net"],
        { readOwn: noOwn, build: switchedOff },
      );
      expect(plan.relay).toEqual({ turn: [PARTNER_URL], stun: [OTHER_STUN] });
    });

    test.each([
      ["unset", undefined],
      ["leaving the TURN url out", ["own.example.org"]],
      ["keeping the TURN url", ["own.example.org", "site.example.com"]],
    ])(
      "the switched off relay's invitation lists the STUN urls the run does, allowed relays %s",
      async (_, allowedRelays) => {
        const own = (): OwnRelayRead => ({
          kind: "set",
          relay: { turn: [OWN_URL], stun: [STUN, OTHER_STUN] },
        });
        const plan = await relayPlanForRun(
          generateSharedSecret(),
          undefined,
          allowedRelays,
          { readOwn: own, build: switchedOff },
        );
        const invited = invitationRelayWithDefault(
          ownRelayForInvitation(allowedRelays, own),
          undefined,
          allowedRelays,
          withStun,
        );
        expect(invited?.stun ?? []).toEqual(plan.relay?.stun ?? []);
      },
    );

    test("is left out where the exchange's own relay names it", async () => {
      const plan = await relayPlanForRun(
        generateSharedSecret(),
        undefined,
        ["own.example.org"],
        {
          readOwn: () => ({
            kind: "set",
            relay: { turn: [OWN_URL], stun: [STUN, OTHER_STUN] },
          }),
          build: switchedOff,
        },
      );
      expect(plan.relay).toEqual({ turn: [OWN_URL], stun: [OTHER_STUN] });
    });

    test("leaves the run no relay where it was all the relay named", async () => {
      const plan = await relayPlanForRun(
        generateSharedSecret(),
        { stun: [STUN] },
        ["partner.example.net"],
        { readOwn: noOwn, build: switchedOff },
      );
      expect(plan).toEqual({ relaysLeftOut: [], websocketRelays: [] });
    });

    test("is left out where the allowed relays keep the WebSocket relay url alone", async () => {
      const plan = await relayPlanForRun(
        generateSharedSecret(),
        {
          turn: [PARTNER_URL],
          stun: [OTHER_STUN, STUN],
          websocket: WEBSOCKET_URL,
        },
        ["partner.example.net", "wsrelay.example.com"],
        {
          readOwn: noOwn,
          build: () => ({
            kind: "opt-in",
            relay: { ...withStun, websocketUrl: WEBSOCKET_URL },
          }),
        },
      );
      expect(plan.relay).toEqual({ turn: [PARTNER_URL], stun: [OTHER_STUN] });
      expect(plan.websocketRelays.map(({ url }) => url)).toEqual([
        WEBSOCKET_URL,
      ]);
    });

    test("is left out of a run that enrolls at the default relay where the allowed relays keep its WebSocket relay url alone", async () => {
      const enroll = vi.fn(() =>
        Promise.resolve({ kind: "enrolled" as const, lapsesAt: "x" }),
      );
      const plan = await relayPlanForRun(
        generateSharedSecret(),
        { stun: [OTHER_STUN, STUN] },
        ["wsrelay.example.com"],
        {
          readOwn: noOwn,
          setting: () => ({ ...withStun, websocketUrl: WEBSOCKET_URL }),
          enroll,
        },
      );
      expect(enroll).toHaveBeenCalled();
      expect(plan.relay?.stun).toEqual([OTHER_STUN]);
      expect(plan.websocketRelays.map(({ url }) => url)).toEqual([
        WEBSOCKET_URL,
      ]);
    });

    test("is left out of a run that lists the default relay where the allowed relays leave out its TURN url", async () => {
      const plan = await relayPlanForRun(
        generateSharedSecret(),
        { stun: [OTHER_STUN, STUN] },
        ["own.example.org"],
        { readOwn, setting: () => withStun },
      );
      expect(plan.relay).toEqual({
        turn: [OWN_URL],
        stun: ["stun:own.example.org:3478", OTHER_STUN],
      });
    });

    test("stays listed with the switched off relay where the allowed relays keep its TURN url", async () => {
      const plan = await relayPlanForRun(
        generateSharedSecret(),
        { turn: [PARTNER_URL], stun: [STUN, OTHER_STUN] },
        ["partner.example.net", "site.example.com"],
        { readOwn: noOwn, build: switchedOff },
      );
      expect(plan.relay).toEqual({
        turn: [PARTNER_URL],
        stun: [STUN, OTHER_STUN],
      });
    });

    test("follows the other STUN urls once, where the allowed relays keep the TURN url of a relay the run lists", async () => {
      const plan = await relayPlanForRun(
        generateSharedSecret(),
        { stun: [STUN, OTHER_STUN] },
        undefined,
        {
          readOwn: noOwn,
          setting: () => withStun,
          enroll: vi.fn(() =>
            Promise.resolve({ kind: "enrolled" as const, lapsesAt: "x" }),
          ),
        },
      );
      expect(plan.relay).toEqual({
        turn: [SITE.turnUrl],
        stun: [OTHER_STUN, STUN],
      });
    });
  });
});
