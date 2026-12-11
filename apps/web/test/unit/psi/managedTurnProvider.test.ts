import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  PROVIDER_TURN_CREDENTIAL_TTL_SECONDS,
  generateSharedSecret,
  getDefaultLinkageTerms,
  turnProviderMintRequest,
} from "@alcove/core";

import {
  MANAGED_EXCHANGE_DB_NAME,
  MANAGED_EXCHANGE_STORE_NAME,
  MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME,
  clearManagedExchanges,
  createManagedExchange,
  deleteManagedExchange,
  replaceManagedExchangeFromImport,
  updateManagedExchangeLocalFields,
} from "@psi/managed/managedExchangeStore";
import {
  ProviderTurnMintError,
  mintOwnRelayProviderTurn,
} from "@psi/transport/providerTurn";
import {
  beginManagedRendezvous,
  managedRunRelayPlan,
} from "@psi/managed/managedRendezvous";
import {
  composeManagedExchangeFile,
  runnableManagedExchangeOrRefuse,
} from "@psi/managed/managedExchangeRecord";
import {
  encodeManagedExchangeArtifact,
  serializeManagedExchangeArtifact,
} from "@psi/managed/managedExchangeArtifact";
import {
  importManagedCommandLinePair,
  importManagedExchangeFile,
} from "@psi/managed/managedExchangeImport";
import { buildIceServers } from "@psi/transport/rendezvous";
import { composeManagedCronExport } from "@psi/managed/managedCronExport";
import { getManagedTurnProviderToken } from "@psi/managed/managedTurnProviderToken";
import { managedReinviteOwnRelay } from "@psi/managed/managedReinviteDriver";

import { createFakeIndexedDb } from "../../utils/fakeIndexedDb";

import type {
  ManagedExchangeRecord,
  NewManagedExchange,
} from "@psi/managed/managedExchangeRecord";
import type { DataConnection } from "peerjs";
import type { FakeIndexedDb } from "../../utils/fakeIndexedDb";
import type { ManagedRendezvousFlows } from "@psi/managed/managedRendezvous";
import type { OwnRelayProvider } from "@psi/transport/ownRelaySetting";
import type Peer from "peerjs";

const TOKEN = "turn-key-api-token-for-tests-0123456789";
const KEY_ID = "0123456789abcdef0123456789abcdef";
const PROVIDER: OwnRelayProvider = { provider: "cloudflare", keyId: KEY_ID };

/** A Cloudflare answer listing urls the browser must leave out beside the
 * two it keeps, port 5349 before 443. */
const ANSWER = {
  iceServers: [
    {
      urls: [
        "stun:stun.cloudflare.com:3478",
        "turn:turn.cloudflare.com:3478?transport=udp",
        "turns:turn.cloudflare.com:5349?transport=tcp",
        "turns:turn.cloudflare.com:443?transport=tcp",
        "turns:relay.example.org:443?transport=tcp",
      ],
      username: "minted-user",
      credential: "minted-credential",
    },
  ],
};

interface SentRequest {
  url: string;
  init: RequestInit;
}

/** A stubbed provider API answering `status` with `body`, recording each
 * request. */
function stubbedApi(status = 201, body: unknown = ANSWER) {
  const sent: Array<SentRequest> = [];
  const fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), init: init ?? {} });
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  };
  return { sent, fetch };
}

function webrtcExchange(
  ownRelay?: NewManagedExchange["ownRelay"],
): NewManagedExchange {
  return {
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    ...(ownRelay !== undefined && { ownRelay }),
  };
}

let fake: FakeIndexedDb;

beforeEach(() => {
  fake = createFakeIndexedDb();
  vi.stubGlobal("indexedDB", fake.factory);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function storedToken(id: string): unknown {
  return fake.stored(
    MANAGED_EXCHANGE_DB_NAME,
    MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME,
    id,
  );
}

function storedRecord(id: string): unknown {
  return fake.stored(MANAGED_EXCHANGE_DB_NAME, MANAGED_EXCHANGE_STORE_NAME, id);
}

/** A saved exchange naming the provider key, with its token saved. */
async function savedWithToken(): Promise<ManagedExchangeRecord> {
  const record = await createManagedExchange(webrtcExchange());
  return updateManagedExchangeLocalFields(
    record.id,
    { ownRelay: { turn: [], stun: [], provider: PROVIDER } },
    TOKEN,
  );
}

describe("the request the browser sends the provider", () => {
  test("is core's request, with the lifetime set, and keeps only turns: urls on the provider's host, port 443 first", async () => {
    const api = stubbedApi();

    const minted = await mintOwnRelayProviderTurn(PROVIDER, TOKEN, undefined, {
      fetch: api.fetch,
    });

    expect(api.sent).toHaveLength(1);
    const expected = turnProviderMintRequest({ ...PROVIDER, apiToken: TOKEN });
    const [{ url, init }] = api.sent;
    expect(url).toBe(expected.url);
    expect(url).toBe(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${KEY_ID}/credentials/generate-ice-servers`,
    );
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual(expected.headers);
    expect(init.redirect).toBe("manual");
    expect(JSON.parse(init.body as string)).toEqual({
      ttl: PROVIDER_TURN_CREDENTIAL_TTL_SECONDS,
    });
    expect(PROVIDER_TURN_CREDENTIAL_TTL_SECONDS).toBe(3600);
    expect(minted?.servers.map((server) => server.url)).toEqual([
      "turns:turn.cloudflare.com:443?transport=tcp",
      "turns:turn.cloudflare.com:5349?transport=tcp",
    ]);
  });

  test("is not sent where the allowed relays leave the provider's TURN host out", async () => {
    const api = stubbedApi();

    expect(
      await mintOwnRelayProviderTurn(PROVIDER, TOKEN, ["relay.example.org"], {
        fetch: api.fetch,
      }),
    ).toBeUndefined();
    expect(api.sent).toHaveLength(0);
  });
});

describe("the token store", () => {
  test("writes the token in the record's own transaction, and never into the record", async () => {
    const record = await createManagedExchange(webrtcExchange());
    const before = fake.transactions.length;

    await updateManagedExchangeLocalFields(
      record.id,
      { ownRelay: { turn: [], stun: [], provider: PROVIDER } },
      TOKEN,
    );

    const writes = fake.transactions
      .slice(before)
      .filter(({ mode }) => mode === "readwrite");
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      storeNames: [
        MANAGED_EXCHANGE_STORE_NAME,
        MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME,
      ],
      outcome: "complete",
    });
    expect(storedToken(record.id)).toBe(TOKEN);
    expect(JSON.stringify(storedRecord(record.id))).not.toContain(TOKEN);
    expect(
      (storedRecord(record.id) as ManagedExchangeRecord).ownRelay?.provider,
    ).toEqual(PROVIDER);
    expect(await getManagedTurnProviderToken(record.id)).toBe(TOKEN);
  });

  test("keeps the token across an edit that keeps the key, and deletes it where the key goes or changes", async () => {
    const record = await savedWithToken();

    await updateManagedExchangeLocalFields(record.id, { label: "Renamed" });
    expect(storedToken(record.id)).toBe(TOKEN);

    await updateManagedExchangeLocalFields(record.id, {
      ownRelay: {
        turn: [],
        stun: [],
        provider: { provider: "cloudflare", keyId: "another-key" },
      },
    });
    expect(storedToken(record.id)).toBeUndefined();

    await updateManagedExchangeLocalFields(
      record.id,
      { ownRelay: { turn: [], stun: [], provider: PROVIDER } },
      TOKEN,
    );
    await updateManagedExchangeLocalFields(record.id, { ownRelay: null });
    expect(storedToken(record.id)).toBeUndefined();
  });

  test("is emptied by the exchange's delete and by a clear", async () => {
    const first = await savedWithToken();
    const second = await savedWithToken();

    await deleteManagedExchange(first.id);
    expect(storedToken(first.id)).toBeUndefined();
    expect(storedToken(second.id)).toBe(TOKEN);

    await clearManagedExchanges();
    expect(storedToken(second.id)).toBeUndefined();
  });

  test("keeps the token where an import replaces the record with the same key, and deletes it where the import names none", async () => {
    const record = runnableManagedExchangeOrRefuse(await savedWithToken());

    const same = await replaceManagedExchangeFromImport(
      record.id,
      record.sharedSecret,
      new Date().toISOString(),
      record,
      "backup",
    );
    expect(same.kind).toBe("replaced");
    expect(storedToken(record.id)).toBe(TOKEN);

    const { ownRelay: _ownRelay, ...withoutRelay } = record;
    await replaceManagedExchangeFromImport(
      record.id,
      record.sharedSecret,
      new Date().toISOString(),
      withoutRelay,
      "backup",
    );
    expect(storedToken(record.id)).toBeUndefined();
  });

  test("is absent from the backup, the command-line export and the invitation's relay", async () => {
    const record = runnableManagedExchangeOrRefuse(await savedWithToken());

    const backup = serializeManagedExchangeArtifact(
      encodeManagedExchangeArtifact(record),
    );
    expect(backup).not.toContain(TOKEN);
    expect(backup).toContain(KEY_ID);

    const exported = composeManagedCronExport(record);
    expect(exported.config.text).not.toContain(TOKEN);
    expect(exported.key.text).not.toContain(TOKEN);
    expect(exported.config.text).toContain(KEY_ID);
    expect(exported.config.text).toContain("@./cloudflare-api-token.txt");

    const invitationRelay = JSON.stringify(
      managedReinviteOwnRelay(record) ?? null,
    );
    expect(invitationRelay).not.toContain(TOKEN);
    expect(invitationRelay).not.toContain(KEY_ID);
  });
});

describe("a restored or imported exchange", () => {
  test("a backup restore keeps the key id and stores no token", async () => {
    const record = runnableManagedExchangeOrRefuse(await savedWithToken());
    const backup = serializeManagedExchangeArtifact(
      encodeManagedExchangeArtifact(record),
    );
    await deleteManagedExchange(record.id);

    const { record: restored } = await importManagedExchangeFile(backup);

    expect(restored.ownRelay?.provider).toEqual(PROVIDER);
    expect(storedToken(restored.id)).toBeUndefined();
  });

  test("a command-line pair import takes the provider entry's key id and drops its token file", async () => {
    const record = runnableManagedExchangeOrRefuse(await savedWithToken());
    const exported = composeManagedCronExport(record);
    await deleteManagedExchange(record.id);

    const { record: imported } = await importManagedCommandLinePair(
      exported.config.text,
      exported.key.text,
    );

    expect(imported.ownRelay).toEqual({
      turn: [],
      stun: [],
      provider: PROVIDER,
    });
    expect(JSON.stringify(imported)).not.toContain("api-token");
    expect(imported.exchangeFile.connection).not.toHaveProperty("turn");
    expect(storedToken(imported.id)).toBeUndefined();
  });

  test("its run stops before any contact, naming the setting to fill in", async () => {
    const restored = runnableManagedExchangeOrRefuse(
      await createManagedExchange(
        webrtcExchange({ turn: [], stun: [], provider: PROVIDER }),
      ),
    );
    const api = stubbedApi();

    const error = await managedRunRelayPlan(restored, {
      providerTurn: { transport: { fetch: api.fetch } },
    }).then(
      () => undefined,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(ProviderTurnMintError);
    expect((error as ProviderTurnMintError).retryable).toBe(false);
    expect((error as Error).message).toBe(
      "This browser has no API token saved for this exchange's Cloudflare " +
        "TURN key. Enter it under Connection settings on this exchange's " +
        "page, then run it again.",
    );
    expect(api.sent).toHaveLength(0);
  });
});

describe("a run of an exchange naming a provider key", () => {
  function recordingFlows(order: Array<string>) {
    const relays: Array<unknown> = [];
    const flows: ManagedRendezvousFlows = {
      listenAsInviter: (_secret, _endpoint, options) => {
        order.push("rendezvous");
        relays.push(options?.relay);
        return Promise.resolve({} as unknown as Peer);
      },
      dialAsAcceptor: (_secret, _endpoint, options) => {
        order.push("rendezvous");
        relays.push(options?.relay);
        return Promise.resolve([
          {} as unknown as Peer,
          {} as unknown as DataConnection,
        ]);
      },
    };
    return { flows, relays };
  }

  test("mints before it connects, and gathers with the minted credential", async () => {
    const record = runnableManagedExchangeOrRefuse(await savedWithToken());
    const order: Array<string> = [];
    const api = stubbedApi();
    const fetch: typeof globalThis.fetch = (input, init) => {
      order.push("mint");
      return api.fetch(input, init);
    };
    const notices: Array<string> = [];
    const { flows, relays } = recordingFlows(order);

    const relayPlan = await managedRunRelayPlan(record, {
      providerTurn: { transport: { fetch } },
      onRunNotice: (notice) => notices.push(notice),
    });
    await beginManagedRendezvous(record, { relayPlan, flows });

    expect(order).toEqual(["mint", "rendezvous"]);
    expect(
      (api.sent[0].init.headers as Record<string, string>)["Authorization"],
    ).toBe(`Bearer ${TOKEN}`);
    expect(relays[0]).toEqual(relayPlan.relay);
    expect(notices).toEqual([
      expect.stringMatching(
        /^the Cloudflare TURN credential was issued for this run and expires at /,
      ),
    ]);
    expect(notices.join()).not.toContain("minted-credential");
    const iceServers = await buildIceServers(
      relayPlan.relay,
      record.sharedSecret,
      new Date(),
    );
    expect(iceServers).toContainEqual({
      urls: [
        "turns:turn.cloudflare.com:443?transport=tcp",
        "turns:turn.cloudflare.com:5349?transport=tcp",
      ],
      username: "minted-user",
      credential: "minted-credential",
    });
  });

  test("a refused mint fails naming the provider and the status, and holds no token", async () => {
    const record = runnableManagedExchangeOrRefuse(await savedWithToken());
    const api = stubbedApi(401, { errors: [{ message: TOKEN }] });

    const error = await managedRunRelayPlan(record, {
      providerTurn: { transport: { fetch: api.fetch } },
    }).then(
      () => undefined,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(ProviderTurnMintError);
    expect((error as ProviderTurnMintError).retryable).toBe(false);
    expect((error as Error).message).toBe(
      "Cloudflare did not issue a TURN credential for this run: it answered " +
        "HTTP 401. Check the TURN key's API token under Connection settings " +
        "on this exchange's page, then run it again.",
    );
    expect((error as Error).message).not.toContain(TOKEN);
  });

  test("a server error from the provider is a failure the run may retry", async () => {
    const record = runnableManagedExchangeOrRefuse(await savedWithToken());
    const api = stubbedApi(503, {});

    const error = await managedRunRelayPlan(record, {
      providerTurn: { transport: { fetch: api.fetch } },
    }).then(
      () => undefined,
      (caught: unknown) => caught,
    );

    expect((error as ProviderTurnMintError).retryable).toBe(true);
    expect((error as Error).message).toContain("answered HTTP 503");
  });

  test("the relay check of a saved exchange mints nothing", async () => {
    const record = runnableManagedExchangeOrRefuse(await savedWithToken());
    const api = stubbedApi();

    const plan = await managedRunRelayPlan(record, {
      withoutProviderTurn: true,
      providerTurn: { transport: { fetch: api.fetch } },
    });

    expect(api.sent).toHaveLength(0);
    expect(plan.relay?.minted).toBeUndefined();
  });
});
