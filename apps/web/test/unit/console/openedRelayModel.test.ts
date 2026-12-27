import { describe, expect, test } from "vitest";

import {
  allowedRelaysToBe,
  isUneditedRelay,
  openedRelayChange,
  openedRelayDraft,
  relayAccounts,
  relayEditAfterSave,
  relaysLeftOut,
} from "@console/openedRelayModel";
import { EMPTY_OWN_RELAY_DRAFT } from "@console/signalingServerModel";

import type { DisclosedOwnRelay } from "@alcove/console-job-api/disclosedConfiguration";

const OWN = "turns:relay.example.org:443?transport=tcp";
const SECOND = "turn:relay2.example.org:3478";
const ACCOUNT = "turn:paid.example.net:3478";
const WEBSOCKET = "wss://wsrelay.example.org/relay";
const REGISTRAR = {
  url: "https://registrar.example.org",
  exchangeId: "q3-linkage-7f2c",
};
const FILE: DisclosedOwnRelay = {
  turn: [
    { url: OWN },
    { url: ACCOUNT, account: true },
    { provider: "cloudflare", account: true },
    { url: SECOND },
  ],
  websocket: WEBSOCKET,
  relayRegistrar: REGISTRAR,
};

const edited = (
  change: Partial<typeof EMPTY_OWN_RELAY_DRAFT>,
  removedAccounts: Array<number> = [],
) => ({ draft: { ...openedRelayDraft(FILE), ...change }, removedAccounts });

describe("the relays an opened configuration names of its own", () => {
  test("fill in the fields with the entries that have no account", () => {
    expect(openedRelayDraft(FILE)).toEqual({
      turn: `${OWN}\n${SECOND}`,
      websocket: WEBSOCKET,
      registrarUrl: REGISTRAR.url,
      exchangeId: REGISTRAR.exchangeId,
    });
    expect(openedRelayDraft(undefined)).toEqual(EMPTY_OWN_RELAY_DRAFT);
    expect(relayAccounts(FILE)).toEqual([
      { url: ACCOUNT, account: true },
      { provider: "cloudflare", account: true },
    ]);
  });

  test("are unedited once a change is undone", () => {
    expect(isUneditedRelay(FILE, edited({}))).toBe(true);
    expect(isUneditedRelay(FILE, edited({ turn: OWN }))).toBe(false);
    expect(isUneditedRelay(FILE, edited({}, [0]))).toBe(false);
  });

  test.each([
    {
      part: "a TURN url",
      edit: edited({ turn: OWN }),
      change: { turn: { urls: [OWN], removedAccounts: [] } },
    },
    {
      part: "an account's removal",
      edit: edited({}, [1]),
      change: { turn: { urls: [OWN, SECOND], removedAccounts: [1] } },
    },
    {
      part: "the WebSocket relay",
      edit: edited({ websocket: "" }),
      change: { websocket: null },
    },
    {
      part: "the exchange id",
      edit: edited({ exchangeId: "q4" }),
      change: { relayRegistrar: { ...REGISTRAR, exchangeId: "q4" } },
    },
    {
      part: "every field, cleared",
      edit: edited(EMPTY_OWN_RELAY_DRAFT),
      change: {
        turn: { urls: [], removedAccounts: [] },
        websocket: null,
        relayRegistrar: null,
      },
    },
    {
      part: "a blank line alone",
      edit: edited({ turn: `${OWN}\n\n${SECOND}` }),
      change: {},
    },
  ])("send only what changed: $part", ({ edit, change }) => {
    expect(openedRelayChange(FILE, edit)).toEqual({ ok: true, change });
  });

  test("send nothing while a field is refused, a registrar without a url included", () => {
    const refused = openedRelayChange(FILE, edited({ turn: "" }));
    expect(refused.ok).toBe(false);
    if (refused.ok) throw new Error("expected problems");
    expect(refused.problems.turn).toHaveLength(1);
    expect(refused.problems.websocket).toEqual([]);
  });

  test("keep an account removed during a save, counted over the file it wrote", () => {
    expect(
      relayEditAfterSave(edited({}, [0, 2]), edited({}, [0])).removedAccounts,
    ).toEqual([1]);
  });

  test("are judged by the allowed relays the next save writes", () => {
    const saved = ["relay.example.org"];
    expect(allowedRelaysToBe(saved, undefined)).toEqual(saved);
    expect(allowedRelaysToBe(saved, null)).toBeUndefined();
    expect(allowedRelaysToBe(saved, ["Paid.example.net"])).toEqual([
      "paid.example.net",
    ]);
    const relay = { turn: [OWN], websocket: WEBSOCKET };
    expect(relaysLeftOut(relay, relayAccounts(FILE), saved)).toEqual([
      ACCOUNT,
      WEBSOCKET,
    ]);
    expect(relaysLeftOut(relay, relayAccounts(FILE), undefined)).toEqual([]);
  });
});
