import { describe, expect, test } from "vitest";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  connectionSettingsEdits,
  connectionSettingsEditsOver,
  connectionSettingsTextFrom,
  exchangeConnectionRead,
  relayUrlHoldMessage,
  signalingServerText,
  storedRelayFieldErrors,
  turnProviderRead,
  withTurnProvider,
} from "@recurring/managedConnectionSettingsModel";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";

import type { OwnRelay } from "@psi/transport/ownRelaySetting";
import type { WebRTCExchangeLocator } from "@alcove/exchange-file/exchangeFile";

const OWN_TURN = "turns:relay.example.org:443?transport=tcp";

function stored(locator: Partial<WebRTCExchangeLocator> = {}) {
  return {
    exchangeFile: composeManagedExchangeFile({
      connection: {
        channel: "webrtc",
        host: "signaling.example.org",
        port: 443,
        path: "/api/",
        ...locator,
      },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
  };
}

describe("connectionSettingsEditsOver", () => {
  const key = (keyId: string) => ({ provider: "cloudflare" as const, keyId });
  const seed: OwnRelay = {
    turn: [OWN_TURN],
    stun: ["stun:a.example.org"],
    websocket: "wss://relay.example.org/a",
    provider: key("a"),
  };
  const elsewhere: OwnRelay = {
    turn: ["turn:b.example.org"],
    stun: ["stun:b.example.org"],
    websocket: "wss://relay.example.org/b",
    provider: key("b"),
  };
  const over = (
    ownRelay: OwnRelay | null,
    held: OwnRelay | undefined,
    tokenEntered = false,
  ) =>
    connectionSettingsEditsOver(
      { ownRelay, defaultRelayOn: false },
      tokenEntered,
      { ownRelay: seed },
      held === undefined ? {} : { ownRelay: held },
    );

  test("an untouched relay stays as another window left it", () => {
    expect(over(seed, elsewhere)).toEqual({ ownRelay: elsewhere });
    expect(over(seed, undefined)).toEqual({ ownRelay: null });
  });

  test.each<[string, Partial<OwnRelay>]>([
    ["TURN urls", { turn: ["turn:c.example.org"] }],
    ["STUN urls", { stun: [] }],
    ["WebSocket relay", { websocket: "wss://relay.example.org/c" }],
    ["TURN key", { provider: key("c") }],
  ])("only the changed %s replace the stored ones", (_part, changed) => {
    expect(over({ ...seed, ...changed }, elsewhere)).toEqual({
      ownRelay: { ...elsewhere, ...changed },
    });
  });

  test("a relay emptied here is dropped, whatever another window put in it", () => {
    expect(over(null, elsewhere)).toEqual({ ownRelay: null });
  });

  test("an entered token writes the key id it was entered for", () => {
    expect(over(seed, elsewhere, true)).toEqual({
      ownRelay: { ...elsewhere, provider: key("a") },
    });
  });

  test("the relay switch and the server are written only where changed", () => {
    const server = { host: "other.example.org" };
    expect(
      connectionSettingsEditsOver(
        { signalingServer: server, ownRelay: null, defaultRelayOn: false },
        false,
        { defaultRelayOn: true },
        {},
      ),
    ).toEqual({
      signalingServer: server,
      ownRelay: null,
      defaultRelayOn: false,
    });
  });
});

describe("the coordination server field", () => {
  test("shows the saved server by the page's scheme, leaving out the default port", () => {
    expect(signalingServerText(stored(), "https:")).toBe(
      "wss://signaling.example.org/api/",
    );
    expect(signalingServerText(stored({ port: 9999 }), "https:")).toBe(
      "wss://signaling.example.org:9999/api/",
    );
    expect(signalingServerText(stored({ port: 80 }), "http:")).toBe(
      "ws://signaling.example.org/api/",
    );
  });
});

describe("connectionSettingsEdits", () => {
  const https = "https:";

  function text(
    overrides: Partial<Parameters<typeof connectionSettingsEdits>[0]> = {},
  ) {
    return {
      ...connectionSettingsTextFrom(stored(), https),
      ...overrides,
    };
  }
  const saved = signalingServerText(stored(), https);

  test("an untouched form edits no server, drops no relay it does not hold, and leaves the switch off", () => {
    expect(connectionSettingsEdits(text(), saved, https)).toEqual({
      ok: true,
      edits: { ownRelay: null, defaultRelayOn: false },
    });
  });

  test("a changed server is read into a host, port and path", () => {
    expect(
      connectionSettingsEdits(
        text({ server: "wss://coordination.agency.example/signal/" }),
        saved,
        https,
      ),
    ).toEqual({
      ok: true,
      edits: {
        signalingServer: {
          host: "coordination.agency.example",
          port: 443,
          path: "/signal/",
        },
        ownRelay: null,
        defaultRelayOn: false,
      },
    });
  });

  test.each([
    ["is blank", "", "starting with wss://"],
    ["is a web page's address", "https://app.example.org/", "web page"],
    ["uses the other scheme", "ws://signaling.example.org/api/", "wss://"],
  ])("a server that %s is refused", (_case, server, message) => {
    const read = connectionSettingsEdits(text({ server }), saved, https);
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.errors.server).toContain(message);
  });

  test("relay urls become the exchange's own relay, and the switch is kept as set", () => {
    expect(
      connectionSettingsEdits(
        text({
          turn: `${OWN_TURN}\n\n`,
          stun: "stun:stun.example.org:3478",
          websocket: "wss://wsrelay.example.org/relay",
          defaultRelayOn: true,
        }),
        saved,
        https,
      ),
    ).toEqual({
      ok: true,
      edits: {
        ownRelay: {
          turn: [OWN_TURN],
          stun: ["stun:stun.example.org:3478"],
          websocket: "wss://wsrelay.example.org/relay",
        },
        defaultRelayOn: true,
      },
    });
  });

  test("urls a line joins with commas are saved as separate urls", () => {
    const read = connectionSettingsEdits(
      text({
        turn: `${OWN_TURN},turns:relay2.example.org:443`,
        stun: "stun:a.example.org:3478, b.example.org",
      }),
      saved,
      https,
    );
    expect(read).toMatchObject({
      ok: true,
      edits: {
        ownRelay: {
          turn: [OWN_TURN, "turns:relay2.example.org:443"],
          stun: ["stun:a.example.org:3478", "stun:b.example.org"],
        },
      },
    });
  });

  test("a url a line joins that is not valid is refused, naming its line and position", () => {
    const read = connectionSettingsEdits(
      text({ stun: "stun:a.example.org,ftp:b.example.org" }),
      saved,
      https,
    );
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.errors.stun).toMatch(
      /^Line 1: the 2nd stun url in this line must begin with stun: or stuns:/,
    );
  });

  test("a refused url is named by its field and line", () => {
    const read = connectionSettingsEdits(
      text({ turn: `${OWN_TURN}\nturn:`, websocket: "ftp://relay" }),
      saved,
      https,
    );
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.errors.turn).toMatch(/^Line 2: /);
    expect(read.errors.websocket).toBeDefined();
    expect(read.errors.server).toBeUndefined();
  });

  test("the fields start from what the record holds", () => {
    expect(
      connectionSettingsTextFrom(
        {
          ...stored(),
          ownRelay: { turn: [OWN_TURN, OWN_TURN], stun: [] },
          defaultRelayOn: true,
        },
        https,
      ),
    ).toEqual({
      server: saved,
      turn: `${OWN_TURN}\n${OWN_TURN}`,
      stun: "",
      websocket: "",
      defaultRelayOn: true,
    });
  });
});

describe("exchangeConnectionRead", () => {
  const SITE = "wss://signaling.example.org/api/";
  const blank = {
    server: SITE,
    turn: "",
    stun: "",
    websocket: "",
    defaultRelayOn: false,
  };

  test("the site's server, no relay and the switch off name nothing of the exchange's own", () => {
    expect(exchangeConnectionRead(blank, SITE, "https:")).toEqual({
      ok: true,
      defaultRelayOn: false,
    });
  });

  test("another server becomes the invitation's address, its port stated", () => {
    expect(
      exchangeConnectionRead(
        { ...blank, server: "wss://coordination.agency.example/signal/" },
        SITE,
        "https:",
      ),
    ).toEqual({
      ok: true,
      signaling: {
        host: "coordination.agency.example",
        port: 443,
        path: "/signal/",
        secure: true,
      },
      defaultRelayOn: false,
    });
  });

  test("relay urls become the exchange's own relay, and the switch is kept as set", () => {
    expect(
      exchangeConnectionRead(
        { ...blank, turn: OWN_TURN, defaultRelayOn: true },
        SITE,
        "https:",
      ),
    ).toEqual({
      ok: true,
      ownRelay: { turn: [OWN_TURN], stun: [] },
      defaultRelayOn: true,
    });
  });

  test("a blank server and a refused url are named by their fields", () => {
    const read = exchangeConnectionRead(
      { ...blank, server: "", stun: "stun:" },
      SITE,
      "https:",
    );
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.errors.server).toContain("wss://");
    expect(read.errors.stun).toMatch(/^Line 1: /);
  });
});

describe("a saved exchange's Cloudflare TURN key", () => {
  const saved = { provider: "cloudflare" as const, keyId: "saved-key" };

  test("a new key needs its token, and a blank token keeps the saved one for the same key", () => {
    expect(turnProviderRead({ keyId: "new-key", token: "" }, saved)).toEqual({
      ok: false,
      errors: { token: "Enter the API token of this TURN key." },
    });
    expect(turnProviderRead({ keyId: "saved-key", token: "" }, saved)).toEqual({
      ok: true,
      provider: saved,
    });
    expect(
      turnProviderRead({ keyId: " new-key ", token: " a-token " }, saved),
    ).toEqual({
      ok: true,
      provider: { provider: "cloudflare", keyId: "new-key" },
      token: "a-token",
    });
  });

  test("a new key needs no token where the allowed relays leave Cloudflare out", () => {
    expect(
      turnProviderRead({ keyId: "new-key", token: "" }, saved, [
        "relay.example.org",
      ]),
    ).toEqual({
      ok: true,
      provider: { provider: "cloudflare", keyId: "new-key" },
    });
  });

  test("refuses a key id or token the request cannot carry", () => {
    const read = turnProviderRead(
      { keyId: "has a space", token: "two words" },
      undefined,
    );
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.errors.keyId).toMatch(/^A TURN key id is 1 to 128 /);
    expect(read.errors.token).toMatch(/^An API token has no spaces/);
  });

  test("a blank key id names none, and a token typed without one is refused", () => {
    expect(turnProviderRead({ keyId: "", token: "" }, saved)).toEqual({
      ok: true,
    });
    expect(turnProviderRead({ keyId: "", token: "a-token" }, saved)).toEqual({
      ok: false,
      errors: { keyId: "Enter the id of the TURN key." },
    });
  });

  test("names the key beside the relay urls, or alone where none is set", () => {
    expect(withTurnProvider({ ownRelay: null }, saved)).toEqual({
      ownRelay: { turn: [], stun: [], provider: saved },
    });
    expect(
      withTurnProvider({ ownRelay: { turn: [OWN_TURN], stun: [] } }, saved),
    ).toEqual({ ownRelay: { turn: [OWN_TURN], stun: [], provider: saved } });
    expect(withTurnProvider({ ownRelay: null }, undefined)).toEqual({
      ownRelay: null,
    });
  });
});

describe("a saved exchange whose runs are held over a relay url", () => {
  test("an own relay url names its field, line, and refusal, and the fix in Connection settings", () => {
    expect(
      relayUrlHoldMessage({
        setting: "own-relay",
        kind: "turn",
        problem: {
          line: 2,
          message:
            "the 2nd turn url in this line is empty; remove the extra comma",
        },
      }),
    ).toBe(
      "Line 2 of TURN server urls under Connection settings: the 2nd turn " +
        "url in this line is empty; remove the extra comma. This exchange " +
        "does not run, on its schedule or from this page, until you correct " +
        "it there and save.",
    );
  });

  test("an own relay entry with no line names its field and the save that fixes it", () => {
    expect(
      relayUrlHoldMessage({
        setting: "own-relay",
        kind: "stun",
        problem: {
          message: "stored entry 2 is blank; a save writes the list without it",
        },
      }),
    ).toBe(
      "STUN server urls under Connection settings: stored entry 2 is " +
        "blank; a save writes the list without it. This exchange does not " +
        "run, on its schedule or from this page, until you correct it there " +
        "and save.",
    );
  });

  test("a url of the file it was set up with names the list and the url, and to set it up again", () => {
    expect(
      relayUrlHoldMessage({
        setting: "exchange-file",
        kind: "stun",
        position: { entry: 1, url: 3 },
      }),
    ).toBe(
      "The STUN server list this exchange was set up with holds a url that " +
        "is not valid: url 3 of entry 1. " +
        "This exchange does not run, on its schedule or from this page, " +
        "until you set up this exchange again.",
    );
  });

  test("a url of the partner's invitation names the list, and to be invited again", () => {
    expect(
      relayUrlHoldMessage({
        setting: "invitation-relay",
        kind: "turn",
        position: { entry: 2 },
      }),
    ).toBe(
      "The TURN server list in your partner's invitation holds a url that " +
        "is not valid: entry 2. This exchange does not run, on its schedule " +
        "or from this page, until your partner invites you again and you " +
        "accept the new invitation.",
    );
    expect(
      relayUrlHoldMessage({
        setting: "invitation-relay",
        kind: "stun",
        position: { pastLimit: 8 },
      }),
    ).toContain(
      "The STUN server list in your partner's invitation holds more than 8 urls.",
    );
  });

  test("the fields of a stored own relay show its refusals as the section opens", () => {
    expect(
      storedRelayFieldErrors({
        ownRelay: { turn: [OWN_TURN], stun: ["stun:a.org,"] },
      }),
    ).toEqual({
      stun: "Line 1: the 2nd stun url in this line is empty; remove the extra comma",
    });
    expect(
      storedRelayFieldErrors({ ownRelay: { turn: [OWN_TURN], stun: [] } }),
    ).toEqual({});
    expect(storedRelayFieldErrors({})).toEqual({});
  });
});
