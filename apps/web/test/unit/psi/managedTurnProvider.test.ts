import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  PROVIDER_TURN_CREDENTIAL_TTL_SECONDS,
  turnProviderMintRequest,
} from "@alcove/relay/turnProvider";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import {
  MANAGED_EXCHANGE_DB_NAME,
  MANAGED_EXCHANGE_STORE_NAME,
  MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME,
  clearManagedExchanges,
  createManagedExchange,
  deleteManagedExchange,
  getManagedExchange,
  listManagedExchanges,
  recordManagedExchangeLastRun,
  replaceManagedExchangeFromImport,
  updateManagedExchangeLocalFields,
} from "@psi/managed/managedExchangeStore";
import {
  ProviderTurnMintError,
  mintOwnRelayProviderTurn,
  providerTurnMintError,
  providerTurnNotice,
} from "@psi/transport/providerTurn";
import {
  beginManagedRendezvous,
  managedRunRelayPlan,
} from "@psi/managed/managedRendezvous";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  classifyManagedRunFailure,
  managedRunFailureFromRecord,
  managedRunRetryable,
} from "@recurring/managedRunLaunchModel";
import {
  encodeManagedExchangeArtifact,
  serializeManagedExchangeArtifact,
} from "@psi/managed/managedExchangeArtifact";
import {
  importManagedCommandLinePair,
  importManagedExchangeFile,
} from "@psi/managed/managedExchangeImport";
import { betweenVisitNotice } from "@psi/managed/betweenVisitNotice";
import { buildIceServers } from "@psi/transport/rendezvous";
import { composeManagedCronExport } from "@psi/managed/managedCronExport";
import { getManagedTurnProviderToken } from "@psi/managed/managedTurnProviderToken";
import { managedReinviteOwnRelay } from "@psi/managed/managedReinviteDriver";
import { managedReplaceTarget } from "@psi/managed/managedPairRecognition";
import { readManagedCommandLinePairImport } from "@psi/managed/managedCommandLineImport";
import { rerunFailureLastRun } from "@psi/managed/managedRun";
import { runHistoryEntries } from "@recurring/managedDetailModel";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";
import { savedExchangeRow } from "@recurring/savedExchangesModel";
import { webFailureMessage } from "@exchange/webFailureRemedy";

import { createFakeIndexedDb } from "../../utils/fakeIndexedDb";
import { managedRecordFixture } from "../../utils/managedRecordFixture";

import type { DataConnection } from "peerjs";
import type { FakeIndexedDb } from "../../utils/fakeIndexedDb";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedRendezvousFlows } from "@psi/managed/managedRendezvous";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { OwnRelayProvider } from "@psi/transport/ownRelaySetting";
import type Peer from "peerjs";
import type { TurnKeyFailure } from "@psi/transport/providerTurn";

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
  // Clearing the saved exchanges removes a stored value, and Node has no
  // usable localStorage of its own.
  vi.stubGlobal("localStorage", { removeItem: () => {} });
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
  test("is the library's request, with the lifetime set, and keeps only turns: urls on the provider's host, port 443 first", async () => {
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
      storeNames: expect.arrayContaining([
        MANAGED_EXCHANGE_STORE_NAME,
        MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME,
      ]) as unknown,
      outcome: "complete",
    });
    expect(storedToken(record.id)).toBe(TOKEN);
    expect(JSON.stringify(storedRecord(record.id))).not.toContain(TOKEN);
    expect(
      (storedRecord(record.id) as ManagedExchangeRecord).ownRelay?.provider,
    ).toEqual(PROVIDER);
    expect(await getManagedTurnProviderToken(record.id)).toBe(TOKEN);
  });

  test("a new exchange is stored with its token in one transaction, the token beside the record alone", async () => {
    const before = fake.transactions.length;
    await createManagedExchange(
      webrtcExchange({ turn: [], stun: [], provider: PROVIDER }),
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
    const [saved] = await listManagedExchanges();
    expect(storedToken(saved.id)).toBe(TOKEN);
    expect(JSON.stringify(storedRecord(saved.id))).not.toContain(TOKEN);
  });

  test("a new exchange naming no provider key stores no token", async () => {
    await createManagedExchange(webrtcExchange(), TOKEN);
    const [saved] = await listManagedExchanges();
    expect(storedToken(saved.id)).toBeUndefined();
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
      managedReplaceTarget(record),
      new Date().toISOString(),
      record,
      "backup",
    );
    expect(same.kind).toBe("replaced");
    expect(storedToken(record.id)).toBe(TOKEN);

    const { ownRelay: _ownRelay, ...withoutRelay } = record;
    await replaceManagedExchangeFromImport(
      managedReplaceTarget(record),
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

  test("sends nothing where the run was cancelled while its token was read", async () => {
    const record = runnableManagedExchangeOrRefuse(await savedWithToken());
    const api = stubbedApi();
    const run = new AbortController();
    const reason = new Error("the run was cancelled");

    await expect(
      managedRunRelayPlan(record, {
        signal: run.signal,
        providerTurn: {
          readToken: () => {
            run.abort(reason);
            return Promise.resolve(TOKEN);
          },
          transport: { fetch: api.fetch },
        },
      }),
    ).rejects.toBe(reason);
    expect(api.sent).toHaveLength(0);
  });

  test("ends the request where the run is cancelled during it, reporting no failed mint", async () => {
    const record = runnableManagedExchangeOrRefuse(await savedWithToken());
    const run = new AbortController();
    const reason = new Error("the run was cancelled");
    let sent: AbortSignal | null | undefined;

    await expect(
      managedRunRelayPlan(record, {
        signal: run.signal,
        providerTurn: {
          transport: {
            fetch: (_input, init) =>
              new Promise((_resolve, reject) => {
                sent = init?.signal;
                sent?.addEventListener("abort", () =>
                  reject(new DOMException("aborted", "AbortError")),
                );
                run.abort(reason);
              }),
          },
        },
      }),
    ).rejects.toBe(reason);
    expect(sent?.aborted).toBe(true);
  });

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
    expect(failureCauseOf(error)).toEqual({
      kind: "turn-key-refused",
      provider: "cloudflare",
      status: 401,
    });
    expect((error as Error).message).toBe(
      "Cloudflare refused the TURN key id or its API token: it answered " +
        "HTTP 401.",
    );
    expect(webFailureMessage(error)).not.toContain(TOKEN);
  });

  test("no text the provider sent reaches the error or its message", async () => {
    const record = runnableManagedExchangeOrRefuse(await savedWithToken());
    const PROVIDER_TEXT = "provider-chosen-text-7f3a";
    for (const fetch of [
      () =>
        Promise.resolve(
          new Response(`{"errors":[{"message":"${PROVIDER_TEXT}"}]}`, {
            status: 403,
            statusText: PROVIDER_TEXT,
          }),
        ),
      () =>
        Promise.resolve(
          new Response(PROVIDER_TEXT, {
            status: 500,
            statusText: PROVIDER_TEXT,
          }),
        ),
      () =>
        Promise.resolve(
          new Response(`{"error":"${PROVIDER_TEXT}"}`, { status: 201 }),
        ),
      () => Promise.reject(new TypeError(PROVIDER_TEXT)),
    ] as Array<typeof globalThis.fetch>) {
      const error = await managedRunRelayPlan(record, {
        providerTurn: { transport: { fetch } },
      }).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(failureCauseOf(error)).toBeDefined();
      expect(webFailureMessage(error)).not.toContain(PROVIDER_TEXT);
      expect(JSON.stringify(failureCauseOf(error))).not.toContain(
        PROVIDER_TEXT,
      );
    }
  });

  test("the token and a minted username and credential stay out of the error and its cause", async () => {
    const record = runnableManagedExchangeOrRefuse(await savedWithToken());
    const error = await managedRunRelayPlan(record, {
      providerTurn: {
        transport: {
          fetch: () =>
            Promise.resolve(
              new Response(
                JSON.stringify({
                  iceServers: [
                    {
                      urls: ["turn:turn.cloudflare.com:3478?transport=udp"],
                      username: "minted-username-5c1e",
                      credential: "minted-credential-9b2d",
                    },
                  ],
                }),
                { status: 201 },
              ),
            ),
        },
      },
    }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(failureCauseOf(error)).toMatchObject({
      failure: "no-usable-server",
    });
    const shown = `${webFailureMessage(error)}\n${JSON.stringify(failureCauseOf(error))}`;
    for (const secret of [
      "minted-username-5c1e",
      "minted-credential-9b2d",
      TOKEN,
    ])
      expect(shown).not.toContain(secret);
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

  test("states the credential's expiry in local time", async () => {
    const minted = await mintOwnRelayProviderTurn(PROVIDER, TOKEN, undefined, {
      fetch: stubbedApi().fetch,
    });
    if (minted === undefined) throw new Error("the mint yielded no servers");

    const notice = providerTurnNotice(minted);

    expect(notice).toBe(
      "the Cloudflare TURN credential was issued for this run and expires " +
        `at ${minted.expiresAt.toLocaleString(undefined, { timeZoneName: "short" })}`,
    );
    expect(notice).not.toContain(minted.expiresAt.toISOString());
  });

  test("whose allowed relays leave the provider's host out says the key is not used, and needs no token", async () => {
    const exchange = webrtcExchange({ turn: [], stun: [], provider: PROVIDER });
    const record = runnableManagedExchangeOrRefuse(
      await createManagedExchange({
        ...exchange,
        exchangeFile: {
          ...exchange.exchangeFile,
          connection: {
            channel: "webrtc",
            server: { host: "signaling.example.org" },
            allowedRelays: ["relay.example.org"],
          },
        },
      }),
    );
    const api = stubbedApi();
    const notices: Array<string> = [];

    const plan = await managedRunRelayPlan(record, {
      providerTurn: { transport: { fetch: api.fetch } },
      onRunNotice: (notice) => notices.push(notice),
    });

    expect(api.sent).toHaveLength(0);
    expect(plan.relay?.minted).toBeUndefined();
    expect(notices).toEqual([
      "Your allowed relays keep no relay url and leave out none for this " +
        "run. This exchange's Cloudflare TURN key is not used, because they " +
        "leave out turn.cloudflare.com.",
    ]);
  });
});

describe("a run that could not mint from its provider key", () => {
  const FIX_HERE_TITLE = "You need to do something before the next run";
  const NOTHING_SENT =
    "The run stopped before anything was sent to your partner.";
  const AT = Date.parse("2026-12-10T12:00:00.000Z");

  function shown(error: ProviderTurnMintError) {
    const lastRun = rerunFailureLastRun(error, AT, false, false);
    const afterRun = managedRecordFixture({
      ownRelay: { turn: [], stun: [], provider: PROVIDER },
      ...(lastRun !== undefined && { lastRun }),
    });
    return {
      kind: lastRun?.failureKind,
      failure: classifyManagedRunFailure(
        error,
        { atLaunch: afterRun, afterRun },
        undefined,
        AT,
        false,
      ),
      atNextVisit: managedRunFailureFromRecord(afterRun, undefined, AT),
    };
  }

  test("with no token saved records its own kind and names the setting to fill in", () => {
    const { kind, failure, atNextVisit } = shown(
      providerTurnMintError("cloudflare", { kind: "no-token" }),
    );

    expect(kind).toBe("turn-provider-credential");
    expect(failure).toEqual({
      kind: "turn-provider-credential",
      title: FIX_HERE_TITLE,
      message:
        "This browser has no API token saved for this exchange's Cloudflare " +
        `TURN key. ${NOTHING_SENT} Later runs stop the same way until this is ` +
        "fixed. Enter it under Connection settings on this exchange's page, " +
        "then run it again.",
      recovery: "none",
    });
    expect(managedRunRetryable(failure)).toBe(false);
    expect(atNextVisit).toEqual({
      kind: "turn-provider-credential",
      title: FIX_HERE_TITLE,
      message:
        "This browser had no API token saved for this exchange's Cloudflare " +
        `TURN key. ${NOTHING_SENT} Later runs stop the same way until this is ` +
        "fixed. Enter it under Connection settings on this exchange's page, " +
        "then run it again.",
      recovery: "none",
    });
  });

  test.each([
    [
      401,
      'Check the "Cloudflare TURN key id" and the "Cloudflare TURN key API ' +
        'token" under',
    ],
    [
      403,
      'Check the "Cloudflare TURN key id" and the "Cloudflare TURN key API ' +
        'token" under',
    ],
    [
      404,
      'The key may have been deleted. Check the "Cloudflare TURN key id" under',
    ],
  ])(
    "refused with HTTP %i records its own kind and names the fields to check",
    (status, step) => {
      const { kind, failure, atNextVisit } = shown(
        providerTurnMintError("cloudflare", { kind: "refused", status }),
      );

      expect(kind).toBe("turn-provider-credential");
      expect(failure).toEqual({
        kind: "turn-provider-credential",
        title: FIX_HERE_TITLE,
        message:
          "Cloudflare refused the TURN key id or its API token: it answered " +
          `HTTP ${status}. ${NOTHING_SENT} Later runs stop the same way until ` +
          `this is fixed. ${step} Connection settings on this exchange's ` +
          "page, then run it again.",
        recovery: "none",
      });
      expect(atNextVisit?.kind).toBe("turn-provider-credential");
    },
  );

  test("not reached in time records a transport failure naming the wait and the network", () => {
    const { kind, failure } = shown(
      providerTurnMintError(
        "cloudflare",
        { kind: "unreachable", reason: "timeout" },
        15_000,
      ),
    );

    expect(kind).toBe("transport");
    expect(failure).toMatchObject({
      message:
        "Cloudflare did not issue a TURN credential for this run: it did not " +
        `answer within 15 seconds. ${NOTHING_SENT} Check that this device ` +
        "can reach Cloudflare over HTTPS, then run the exchange again.",
      recovery: "retry",
    });
  });

  test("answered with another status records a transport failure and is retried, naming the provider and the status", () => {
    const { kind, failure, atNextVisit } = shown(
      providerTurnMintError("cloudflare", { kind: "refused", status: 503 }),
    );

    expect(kind).toBe("transport");
    expect(failure).toEqual({
      kind: "turn-provider-credential",
      title: "The run could not be completed",
      message:
        "Cloudflare did not issue a TURN credential for this run: it " +
        `answered HTTP 503. ${NOTHING_SENT} Run the exchange again later.`,
      recovery: "retry",
    });
    expect(managedRunRetryable(failure)).toBe(true);
    expect(atNextVisit?.kind).toBe("transport");
  });

  const CHECK_BOTH =
    'Check the "Cloudflare TURN key id" and the "Cloudflare TURN key API ' +
    "token\" under Connection settings on this exchange's page, then run it " +
    "again.";

  test.each([
    {
      name: "with no token saved",
      status: undefined,
      reason: "no-token",
      detail:
        "This browser had no API token saved for this exchange's Cloudflare " +
        "TURN key. Enter it under Connection settings on this exchange's " +
        "page, then run it again.",
    },
    {
      name: "whose token or key id is refused",
      status: 401,
      reason: 401,
      detail:
        "Cloudflare refused the TURN key id or its API token: it answered " +
        `HTTP 401. ${CHECK_BOTH}`,
    },
    {
      name: "whose key is deleted",
      status: 404,
      reason: 404,
      detail:
        "Cloudflare refused the TURN key id or its API token: it answered " +
        "HTTP 404. The key may have been deleted. Check the " +
        '"Cloudflare TURN key id" under Connection settings on this ' +
        "exchange's page, then run it again.",
    },
  ])(
    "the run history of a mint $name states what happened and the step",
    async ({ status, reason, detail }) => {
      const saved =
        status === undefined
          ? await createManagedExchange(
              webrtcExchange({ turn: [], stun: [], provider: PROVIDER }),
            )
          : await savedWithToken();
      const api = stubbedApi(status, { errors: [{ message: TOKEN }] });
      const error = await managedRunRelayPlan(
        runnableManagedExchangeOrRefuse(saved),
        { providerTurn: { transport: { fetch: api.fetch } } },
      ).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      const lastRun = rerunFailureLastRun(error, AT, false, false);
      if (lastRun === undefined) throw new Error("the run recorded nothing");

      await recordManagedExchangeLastRun(saved.id, lastRun, AT);
      const stored = await getManagedExchange(saved.id);
      if (stored === undefined) throw new Error("the record is gone");
      const [entry] = runHistoryEntries(stored);

      expect(stored.lastRun?.turnKeyFailure).toEqual({
        provider: "cloudflare",
        reason,
      });
      expect(entry).toMatchObject({
        outcome: "Failed",
        failureDetail: detail,
        disclosure:
          "Nothing was disclosed - the run stopped before any data was exchanged.",
      });
      expect(entry.failure).toBeUndefined();
      for (const value of [stored.lastRun, stored.recentRuns, entry]) {
        expect(JSON.stringify(value)).not.toContain(TOKEN);
        expect(JSON.stringify(value)).not.toContain(KEY_ID);
      }
    },
  );
});

describe("a recorded TURN key failure after the run", () => {
  const AT = Date.parse("2026-12-10T12:00:00.000Z");
  const PAGE = "under Connection settings on this exchange's page";
  const SENT_AND_LATER =
    "The run stopped before anything was sent to your partner. Later runs " +
    "stop the same way until this is fixed.";
  const LATER = "Later runs stop the same way until this is fixed.";
  const BOTH_FIELDS =
    'the "Cloudflare TURN key id" and the "Cloudflare TURN key API token"';
  const REFUSED =
    "Cloudflare refused the TURN key id or its API token: it answered HTTP";
  const DELETED = "The key may have been deleted. ";

  function reported(turnKeyFailure?: TurnKeyFailure) {
    const record = managedRecordFixture({
      label: "Riverbend quarterly",
      ownRelay: { turn: [], stun: [], provider: PROVIDER },
      lastRun: {
        at: new Date(AT).toISOString(),
        outcome: "failed",
        failureKind: "turn-provider-credential",
        ...(turnKeyFailure !== undefined && { turnKeyFailure }),
      },
    });
    const notification = betweenVisitNotice({
      record,
      local: undefined,
      caughtUpMisses: 0,
      disposition: "failed",
      now: AT,
    });
    return {
      atNextVisit: managedRunFailureFromRecord(record, undefined, AT)?.message,
      notification: notification?.body,
      row: savedExchangeRow(record, undefined, AT).status.replace(
        /\(.+\)/,
        "(at)",
      ),
    };
  }

  const refusedBoth = (status: 401 | 403) => ({
    reason: status,
    atNextVisit:
      `${REFUSED} ${status}. ${SENT_AND_LATER} Check ${BOTH_FIELDS} ${PAGE}, ` +
      "then run it again.",
    notification:
      `${REFUSED} ${status}. Open this app and check ${BOTH_FIELDS} ${PAGE}. ` +
      LATER,
    row:
      "Last run stopped: Cloudflare refused the exchange's TURN key id or " +
      "API token (at); check both under Connection settings",
  });

  test.each([
    {
      reason: "no-token" as const,
      atNextVisit:
        "This browser had no API token saved for this exchange's Cloudflare " +
        `TURN key. ${SENT_AND_LATER} Enter it ${PAGE}, then run it again.`,
      notification:
        "This browser had no API token saved for this exchange's Cloudflare " +
        `TURN key. Open this app and enter it ${PAGE}. ${LATER}`,
      row:
        "Last run stopped: no API token was saved for the exchange's " +
        "Cloudflare TURN key (at); enter it under Connection settings",
    },
    refusedBoth(401),
    refusedBoth(403),
    {
      reason: 404 as const,
      atNextVisit:
        `${REFUSED} 404. ${SENT_AND_LATER} ${DELETED}Check the "Cloudflare ` +
        `TURN key id" ${PAGE}, then run it again.`,
      notification:
        `${REFUSED} 404. ${DELETED}Open this app and check the "Cloudflare ` +
        `TURN key id" ${PAGE}. ${LATER}`,
      row:
        "Last run stopped: Cloudflare refused the exchange's TURN key, which " +
        "may have been deleted (at); check its key id under Connection " +
        "settings",
    },
  ])(
    "for $reason is stated at the next visit, in the notification and in the list",
    ({ reason, atNextVisit, notification, row }) => {
      const shown = reported({ provider: "cloudflare", reason });

      expect(shown.atNextVisit).toBe(atNextVisit);
      expect(shown.notification).toBe(`Riverbend quarterly: ${notification}`);
      expect(shown.row).toBe(row);
    },
  );

  test("without its reason keeps the wording covering every reason", () => {
    const shown = reported();

    expect(shown.atNextVisit).toBe(
      "This browser had no API token saved for this exchange's TURN key, or " +
        `Cloudflare refused the key id or API token. ${SENT_AND_LATER} Check ` +
        `both ${PAGE}, then run it again.`,
    );
    expect(shown.notification).toBe(
      "Riverbend quarterly: This browser had no API token saved for this " +
        "exchange's TURN key, or Cloudflare refused the key id or API token. " +
        `Open this app and check both ${PAGE}. ${LATER}`,
    );
    expect(shown.row).toBe(
      "Last run stopped: the exchange's TURN key could not be used (at); " +
        "check its key id and API token under Connection settings",
    );
  });
});

describe("a pair import of a configuration naming a provider key beside a TURN url", () => {
  const OWN_TURN = "turns:relay.example.org:443?transport=tcp";
  const REGISTRAR = {
    url: "https://relay.example.org:8443",
    exchangeId: "riverbend-q3",
  };

  /** The command-line export of an exchange whose own relay names the
   * provider key and `OWN_TURN` beside a registrar: the provider entry
   * first. */
  function exportedPair() {
    const record = runnableManagedExchangeOrRefuse(
      buildManagedExchangeRecord({
        ...webrtcExchange({
          turn: [OWN_TURN],
          stun: [],
          provider: PROVIDER,
        }),
        relayRegistrar: REGISTRAR,
      }),
    );
    const exported = composeManagedCronExport(record);
    return { configuration: exported.config.text, key: exported.key.text };
  }

  test("imports the key id where the provider entry comes first, the one the command line mints from", () => {
    const { configuration, key } = exportedPair();

    const { record: imported, unusedTurnProvider } =
      readManagedCommandLinePairImport(configuration, key);

    expect(imported.ownRelay).toEqual({
      turn: [OWN_TURN],
      stun: [],
      provider: PROVIDER,
    });
    expect(unusedTurnProvider).toBe(false);
  });

  test("imports no key id where an allowed TURN url comes before the provider entry, so the command line never mints", () => {
    const { configuration, key } = exportedPair();
    const document = parseYaml(configuration) as {
      connection: { turn: Array<unknown> };
    };
    document.connection.turn.reverse();

    const { record: imported, unusedTurnProvider } =
      readManagedCommandLinePairImport(stringifyYaml(document), key);

    expect(imported.ownRelay).toEqual({ turn: [OWN_TURN], stun: [] });
    expect(imported.exchangeFile.connection).not.toHaveProperty("turn");
    expect(unusedTurnProvider).toBe(true);
  });
});
