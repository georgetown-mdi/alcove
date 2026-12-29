import { describe, expect, test } from "vitest";

import {
  ProviderTurnMintError,
  TURN_PROVIDER_KEY_ID_LABEL,
  providerTurnMintError,
} from "@psi/transport/providerTurn";
import {
  oneOffRunRelayPlan,
  turnTokenSave,
  turnTokenToSave,
} from "@exchange/oneOffTurnKey";
import { PROVIDER_TURN_CREDENTIAL_TTL_SECONDS } from "@alcove/relay/turnProvider";
import { exchangeConnectionRead } from "@recurring/managedConnectionSettingsModel";
import { failureFor } from "@exchange/runFailure";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import type { ExchangeSeat } from "@exchange/exchangeRun";
import type { OwnRelay } from "@psi/transport/ownRelaySetting";
import type { RunFailure } from "@exchange/runFailure";

const TOKEN = "turn-key-api-token-for-tests-0123456789";
const KEY_ID = "0123456789abcdef0123456789abcdef";
const PROVIDER = { provider: "cloudflare", keyId: KEY_ID } as const;
const OWN_RELAY: OwnRelay = {
  turn: ["turns:relay.example.org:443?transport=tcp"],
  stun: [],
  provider: PROVIDER,
};

/** A stubbed provider API answering `status` with urls the browser must leave
 * out beside the two it keeps, recording each request. */
function stubbedApi(status = 201) {
  const sent: Array<{ url: string; init: RequestInit }> = [];
  const fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), init: init ?? {} });
    return Promise.resolve(
      new Response(
        JSON.stringify({
          iceServers: [
            {
              urls: [
                "stun:stun.cloudflare.com:3478",
                "turn:turn.cloudflare.com:3478?transport=udp",
                "turns:turn.cloudflare.com:5349?transport=tcp",
                "turns:turn.cloudflare.com:443?transport=tcp",
              ],
              username: "minted-user",
              credential: "minted-credential",
            },
          ],
        }),
        { status },
      ),
    );
  };
  return { sent, fetch };
}

/** Plan a one-off run over `ownRelay` with `token`, recording its notices. */
function planned(
  api: ReturnType<typeof stubbedApi>,
  {
    token = TOKEN,
    ownRelay = OWN_RELAY,
    allowedRelays,
  }: {
    token?: string;
    ownRelay?: OwnRelay;
    allowedRelays?: Array<string>;
  } = {},
) {
  const notices: Array<string> = [];
  const plan = oneOffRunRelayPlan(
    generateSharedSecret(),
    { ownRelay, ...(allowedRelays !== undefined && { allowedRelays }) },
    { token },
    {
      onRunNotice: (notice) => notices.push(notice),
      build: () => ({ kind: "none" }),
    },
    { fetch: api.fetch },
  );
  return { plan, notices };
}

describe("a one-off run's TURN key", () => {
  test("is minted from with the lifetime set, keeping only turns: urls beside the exchange's own", async () => {
    const api = stubbedApi();
    const { plan, notices } = planned(api, { token: ` ${TOKEN} ` });
    const { relay } = await plan;

    expect(api.sent).toHaveLength(1);
    const [{ url, init }] = api.sent;
    expect(url).toContain(`/turn/keys/${KEY_ID}/`);
    expect(new Headers(init.headers).get("authorization")).toBe(
      `Bearer ${TOKEN}`,
    );
    expect(JSON.parse(init.body as string)).toEqual({
      ttl: PROVIDER_TURN_CREDENTIAL_TTL_SECONDS,
    });
    expect(relay?.minted?.map((server) => server.url)).toEqual([
      "turns:turn.cloudflare.com:443?transport=tcp",
      "turns:turn.cloudflare.com:5349?transport=tcp",
    ]);
    expect(relay?.turn).toEqual(OWN_RELAY.turn);
    expect(notices.join("\n")).toContain("Cloudflare TURN credential");
    expect(JSON.stringify([await plan, notices])).not.toContain(TOKEN);
  });

  test("is not used where the allowed relays leave Cloudflare's host out, and the notice names it", async () => {
    const api = stubbedApi();
    const { plan, notices } = planned(api, {
      allowedRelays: ["relay.example.org"],
    });

    expect((await plan).relay?.minted).toBeUndefined();
    expect(api.sent).toHaveLength(0);
    expect(notices.join("\n")).toContain("turn.cloudflare.com");
  });

  test("stops the run, sending nothing, where the run holds no token", async () => {
    const api = stubbedApi();
    const { plan } = planned(api, { token: " " });

    await expect(plan).rejects.toMatchObject({ failure: "no-token" });
    expect(api.sent).toHaveLength(0);
  });

  test("mints nothing for a relay that names no key", async () => {
    const api = stubbedApi();
    const { provider: _provider, ...ownRelay } = OWN_RELAY;
    const { relay } = await planned(api, { ownRelay }).plan;

    expect(relay?.minted).toBeUndefined();
    expect(api.sent).toHaveLength(0);
  });

  test.each([401, 403, 404, 500])(
    "refused with %i leaves the token out of the error and its alert",
    async (status) => {
      const error: unknown = await planned(stubbedApi(status)).plan.catch(
        (caught: unknown) => caught,
      );

      expect(error).toBeInstanceOf(ProviderTurnMintError);
      const { message, stack, cause } = error as Error;
      const shown = failureFor("exchange", error, { seat: "acceptor" });
      expect(
        [message, stack, String(cause), JSON.stringify([error, shown])].join(),
      ).not.toContain(TOKEN);
    },
  );
});

const refused = (status: number) =>
  providerTurnMintError("cloudflare", { kind: "refused", status });

/** Where `failure` states how to change the key: the inviter's message, and
 * apart from the acceptor's, whose seat shows it while the invitation runs. */
function changeStep(failure: RunFailure, seat: ExchangeSeat) {
  if (seat === "inviter") {
    expect(failure.changeTurnKeyStep).toBeUndefined();
    return failure.message;
  }
  expect(failure.message).not.toContain("Change connection settings");
  return failure.changeTurnKeyStep;
}

describe("the token a save of a finished one-off run stores", () => {
  test("is the typed one, trimmed, where the saved exchange mints with it", () => {
    expect(turnTokenToSave({ ownRelay: OWN_RELAY }, ` ${TOKEN} `)).toBe(TOKEN);
  });

  test.each([
    ["an SFTP exchange, which keeps no relay", {}],
    [
      "a relay naming no key",
      { ownRelay: { ...OWN_RELAY, provider: undefined } },
    ],
    [
      "Allowed relays that leave Cloudflare out",
      { ownRelay: OWN_RELAY, allowedRelays: ["relay.example.org"] },
    ],
  ])("is none for %s", (_case, settings) => {
    expect(turnTokenToSave(settings, TOKEN)).toBeUndefined();
  });

  test("is none once the page has dropped it", () => {
    expect(turnTokenToSave({ ownRelay: OWN_RELAY }, "")).toBeUndefined();
  });
});

describe("what a save of a finished one-off run does with the token", () => {
  test.each([
    ["stored", "held", TOKEN],
    ["not-held", "dropped", ""],
  ])("is %s where the page has %s it", (expected, _case, typed) => {
    expect(turnTokenSave({ ownRelay: OWN_RELAY }, typed)).toBe(expected);
  });

  test.each([
    ["an SFTP exchange, which keeps no relay", {}],
    [
      "a relay naming no key",
      { ownRelay: { ...OWN_RELAY, provider: undefined } },
    ],
    [
      "Allowed relays that leave Cloudflare out",
      { ownRelay: OWN_RELAY, allowedRelays: ["relay.example.org"] },
    ],
  ])("is nothing for %s", (_case, settings) => {
    expect(turnTokenSave(settings, TOKEN)).toBeUndefined();
    expect(turnTokenSave(settings, "")).toBeUndefined();
  });
});

describe("the alert of a one-off run its TURN key stopped", () => {
  test.each<ExchangeSeat>(["inviter", "acceptor"])(
    "asks the %s for the token beside the retry where the run had none",
    (seat) => {
      const failure = failureFor(
        "exchange",
        providerTurnMintError("cloudflare", { kind: "no-token" }),
        { seat },
      );
      expect(failure).toMatchObject({
        title: "This run has no API token",
        retry: "offered",
      });
      expect(failure.retryStep).toContain("Enter the token below");
      expect(failure.message).not.toContain("below");
      expect(failure.message).not.toContain("exchange's page");
    },
  );

  test.each<[ExchangeSeat, number, string]>([
    ["inviter", 401, "Start over with a fresh invitation"],
    ["inviter", 403, "Start over with a fresh invitation"],
    ["acceptor", 401, "Change connection settings"],
    ["acceptor", 403, "Change connection settings"],
  ])(
    "tells the %s, on a %i, to retype the token or correct the key id",
    (seat, status, control) => {
      const failure = failureFor("exchange", refused(status), { seat });
      expect(failure).toMatchObject({
        title: "Cloudflare refused this exchange's TURN key",
        retry: "offered",
      });
      expect(failure.message).toContain(`HTTP ${status}`);
      expect(failure.retryStep).toContain("Enter the token again below");
      expect(failure.message).not.toContain("below");
      expect(changeStep(failure, seat)).toContain(control);
    },
  );

  test.each<[ExchangeSeat, string]>([
    ["inviter", "Start over with a fresh invitation"],
    ["acceptor", "Change connection settings"],
  ])(
    "tells the %s, on a 404, that the key may be gone and offers no retry",
    (seat, control) => {
      const failure = failureFor("exchange", refused(404), { seat });
      expect(failure).toMatchObject({
        title: "Cloudflare refused this exchange's TURN key",
        retry: "withheld",
      });
      expect(failure.message).toContain("The key may have been deleted.");
      expect(changeStep(failure, seat)).toContain(control);
      expect(changeStep(failure, seat)).toContain(TURN_PROVIDER_KEY_ID_LABEL);
    },
  );

  test.each<[ExchangeSeat, string]>([
    ["inviter", "Start over with a fresh invitation"],
    ["acceptor", "Change connection settings"],
  ])(
    "offers the %s another key or none beside the retry, where Cloudflare answered otherwise or not at all",
    (seat, control) => {
      const unreachable = providerTurnMintError("cloudflare", {
        kind: "unreachable",
        reason: "network",
      });
      for (const error of [refused(500), unreachable]) {
        const failure = failureFor("exchange", error, { seat });
        expect(failure).toMatchObject({
          title: "Cloudflare did not issue a TURN credential for this run",
          retry: "offered",
          freshInvitationBesideRetry: true,
        });
        expect(failure.retryStep).toMatch(/run the exchange again/i);
        expect(failure.message).not.toMatch(/run the exchange again/i);
        expect(changeStep(failure, seat)).toContain("another TURN key or none");
        expect(changeStep(failure, seat)).toContain(control);
      }
    },
  );
});

describe("the Connection settings of a one-off exchange", () => {
  const TEXT = {
    server: "",
    turn: "",
    stun: "",
    websocket: "",
    defaultRelayOn: false,
  };
  const read = (keyId: string, token: string, allowedRelays?: Array<string>) =>
    exchangeConnectionRead(TEXT, "", "https:", { keyId, token }, allowedRelays);

  test("name the key by its id, and leave out the token", () => {
    const settings = read(` ${KEY_ID} `, TOKEN);
    expect(settings).toMatchObject({
      ok: true,
      ownRelay: { turn: [], stun: [], provider: PROVIDER },
    });
    expect(JSON.stringify(settings)).not.toContain(TOKEN);
  });

  test("refuse a key id with no token, and a token with a space", () => {
    expect(read(KEY_ID, "")).toMatchObject({
      ok: false,
      errors: { turnKey: { token: expect.any(String) as unknown } },
    });
    expect(read(KEY_ID, "two words")).toMatchObject({
      ok: false,
      errors: { turnKey: { token: expect.any(String) as unknown } },
    });
  });

  test("need the token only where the allowed relays keep Cloudflare's host", () => {
    expect(read(KEY_ID, "", ["relay.example.org"])).toMatchObject({
      ok: true,
      ownRelay: { provider: PROVIDER },
    });
    expect(read(KEY_ID, "", ["turn.cloudflare.com"])).toMatchObject({
      ok: false,
    });
  });

  test("name no relay where the key fields are blank", () => {
    expect(read("", "")).toEqual({ ok: true, defaultRelayOn: false });
  });
});
