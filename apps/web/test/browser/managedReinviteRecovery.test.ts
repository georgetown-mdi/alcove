/// <reference types="@vitest/browser-playwright/context" />
/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { decodeInvitation } from "@alcove/exchange-file/invitation";
import { deriveRelayKey } from "@alcove/relay/relayCredential";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { relayRegistrarAuthorization } from "@alcove/relay-protocol/relayRegistrarProof";

import {
  ManagedExchangeLockUnavailableError,
  withManagedExchangeLock,
} from "@psi/managed/managedExchangeLock";
import {
  ManagedExchangeSecretChangedError,
  clearManagedExchanges,
  createManagedExchange,
  getManagedExchange,
  persistManagedExchangeReinvite,
  persistManagedExchangeRelayRegistrar,
  recordManagedExchangeLastRun,
  updateManagedExchangeLocalFields,
} from "@psi/managed/managedExchangeStore";
import {
  ManagedRelayRegistrationError,
  registerReinvitedManagedRelayKey,
  retryPendingManagedRelayRegistration,
} from "@psi/managed/managedRelayRegistration";
import {
  NO_STANDING_CONDITION,
  runnableManagedExchangeOrRefuse,
} from "@psi/managed/managedExchangeRecord";
import {
  getManagedLocalState,
  markManagedExchangeImported,
} from "@psi/managed/managedLocalState";
import { MANAGED_RELAY_REENROLLMENT_STEP } from "@psi/managed/managedFailureCopy";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { failedRun } from "@psi/managed/managedRunRotate";
import { managedRunFailureFromRecord } from "@recurring/managedRunLaunchModel";
import { reinviteManagedExchange } from "@psi/managed/managedReinviteDriver";
import { relayRegistrationPendingLine } from "@recurring/savedExchangesModel";
import { runManagedExchange } from "@psi/managed/managedExchangeRun";
import { webFailureMessage } from "@exchange/webFailureRemedy";

import { rotatingDataExchange } from "../utils/rotatingDataExchange";

import { expectConsole } from "./expectedConsole";

import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { RelayRegistrar } from "@alcove/connection-settings/connection";
import type { RunnableManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { WebRTCExchangeLocator } from "@alcove/exchange-file/exchangeFile";

// The fast re-invite recovery, driven against the real store: a re-invite rotates the
// stored secret, drops the consumed failure bookkeeping, clears the restore markers,
// and hands back the rotated record -- so a post-re-invite run derives the rendezvous
// from the fresh secret, and neither the stale benign tier nor a false unexplained tier
// can show after the operator has recovered. A run of the exchange refuses the
// re-invite on the run+rotate lock.

/** The stored record, which a re-invite is composed over. */
async function storedRecord(
  id: string,
): Promise<RunnableManagedExchangeRecord> {
  const stored = await getManagedExchange(id);
  if (stored === undefined) throw new Error("the fixture is not stored");
  return runnableManagedExchangeOrRefuse(stored);
}

const linkageTerms = getDefaultLinkageTerms("County Health Dept");

const webrtcLocator: WebRTCExchangeLocator = {
  channel: "webrtc",
  host: "signaling.example.org",
  port: 3000,
  path: "/api/",
};

function newExchange(
  overrides: Partial<NewManagedExchange> = {},
): NewManagedExchange {
  return {
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: webrtcLocator,
      linkageTerms,
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    ...overrides,
  };
}

beforeEach(async () => {
  await clearManagedExchanges();
});

afterEach(async () => {
  await clearManagedExchanges();
});

describe("persistManagedExchangeReinvite drops the consumed failure", () => {
  test("rotating clears lastRun and the import marker in one transaction", async () => {
    const record = await createManagedExchange(newExchange());
    // The record has a failed auth run and a standing import marker (a restore).
    await recordManagedExchangeLastRun(
      record.id,
      failedRun(Date.now(), "failed", "auth"),
      Date.now(),
    );
    await markManagedExchangeImported(record.id, new Date().toISOString());

    const rotated = await persistManagedExchangeReinvite(
      await storedRecord(record.id),
      {
        sharedSecret: generateSharedSecret(),
        expires: null,
        signalingServer: { host: "signaling.example.org" },
      },
    );

    // The failure is consumed and the import marker cleared: the next read tiers as
    // "no failure to show", not the stale benign tier and not a false unexplained.
    expect(rotated.lastRun).toBeUndefined();
    const stored = await getManagedExchange(record.id);
    expect(stored?.lastRun).toBeUndefined();
    const local = await getManagedLocalState(record.id);
    expect(local?.imported).toBeUndefined();
    expect(
      managedRunFailureFromRecord(stored!, local, Date.now()),
    ).toBeUndefined();
  });

  test("a stale auth failure does not reappear as unexplained after re-invite", async () => {
    // Without clearing lastRun, this record -- an auth failure whose import marker the
    // rotation cleared -- would re-derive as the attack (unexplained) tier. It must not.
    const record = await createManagedExchange(newExchange());
    await recordManagedExchangeLastRun(
      record.id,
      failedRun(Date.now(), "failed", "auth"),
      Date.now(),
    );

    await persistManagedExchangeReinvite(await storedRecord(record.id), {
      sharedSecret: generateSharedSecret(),
      expires: null,
      signalingServer: { host: "signaling.example.org" },
    });

    const stored = await getManagedExchange(record.id);
    const local = await getManagedLocalState(record.id);
    const failure = managedRunFailureFromRecord(stored!, local, Date.now());
    expect(failure).toBeUndefined();
  });

  test("a configuration-only record refuses the rotation and stays keyless", async () => {
    // The entry point takes an `id`, which carries no shape, so the record read
    // inside the transaction is what the re-invite rotation is narrowed on.
    const record = await createManagedExchange(
      newExchange({ sharedSecret: undefined }),
    );
    await expect(
      persistManagedExchangeReinvite(
        { ...record, side: "inviter", sharedSecret: generateSharedSecret() },
        {
          sharedSecret: generateSharedSecret(),
          expires: null,
          signalingServer: { host: "signaling.example.org" },
        },
      ),
    ).rejects.toThrow(/configuration only/);
    expect((await getManagedExchange(record.id))?.sharedSecret).toBeUndefined();
  });
});

describe("reinviteManagedExchange rotates the stored secret and returns it", () => {
  test("a post-re-invite run reads the rotated secret, not the stale one", async () => {
    const record = runnableManagedExchangeOrRefuse(
      await createManagedExchange(newExchange()),
    );
    const stale = record.sharedSecret;

    const result = await reinviteManagedExchange(record.id);

    // The returned record has the fresh secret -- the caller adopts it so any
    // subsequent run derives the rendezvous from the rotated secret, matching the
    // fresh invitation the partner now holds.
    expect(result.record.sharedSecret).not.toBe(stale);
    expect(result.record.sharedSecret).toBe(result.reinvite.sharedSecret);
    // And the store holds exactly that rotated secret.
    const stored = await getManagedExchange(record.id);
    expect(stored?.sharedSecret).toBe(result.reinvite.sharedSecret);
    expect(stored?.sharedSecret).not.toBe(stale);
    // The store also holds the coordination server the fresh invitation names,
    // where this party's later runs register.
    const named = (await decodeInvitation(result.reinvite.encoded))
      .connectionEndpoint;
    if (named?.channel !== "webrtc") throw new Error("no webrtc endpoint");
    expect(stored?.exchangeFile.connection).toMatchObject({
      server: {
        host: named.host,
        ...(named.port !== undefined ? { port: named.port } : {}),
        ...(named.path !== undefined ? { path: named.path } : {}),
      },
    });
  });
});

describe("a re-invite after the suspected-compromise answer", () => {
  test("goes through, clears the condition, and leaves the schedule off", async () => {
    const anchor = new Date(Date.now() + 86_400_000).toISOString();
    const record = await createManagedExchange(
      newExchange({
        schedule: {
          anchor,
          intervalDays: 7,
          windowSeconds: 10_800,
          nextWindow: anchor,
          consecutiveMisses: 0,
        },
      }),
    );
    const failedAt = Date.now() - 120_000;
    await recordManagedExchangeLastRun(
      record.id,
      failedRun(failedAt, "failed", "auth"),
      failedAt,
    );
    await updateManagedExchangeLocalFields(record.id, { schedule: null });

    const { reinvite } = await reinviteManagedExchange(record.id);

    const stored = await getManagedExchange(record.id);
    expect(reinvite.sharedSecret).not.toBe(record.sharedSecret);
    expect(stored?.sharedSecret).toBe(reinvite.sharedSecret);
    expect(stored?.standingCondition).toEqual(NO_STANDING_CONDITION);
    expect(stored?.schedule).toBeUndefined();
  });
});

describe("a re-invite while a run holds the run+rotate lock", () => {
  test("is refused on the lock, leaving the secret the run is connecting on", async () => {
    const record = await createManagedExchange(newExchange());
    let granted!: () => void;
    const holding = new Promise<void>((resolve) => {
      granted = resolve;
    });
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run = withManagedExchangeLock(record.id, async () => {
      granted();
      await released;
    });
    await holding;

    try {
      await expect(reinviteManagedExchange(record.id)).rejects.toBeInstanceOf(
        ManagedExchangeLockUnavailableError,
      );
      expect((await getManagedExchange(record.id))?.sharedSecret).toBe(
        record.sharedSecret,
      );
    } finally {
      // Released even if the assertions throw, so a failing test cannot strand
      // the exclusive lock for the rest of the page's life.
      release();
      await run;
    }

    // The refusal consumed nothing: the same re-invite goes through once the
    // lock is free.
    const { record: rotated } = await reinviteManagedExchange(record.id);
    expect(rotated.sharedSecret).not.toBe(record.sharedSecret);
    expect((await getManagedExchange(record.id))?.sharedSecret).toBe(
      rotated.sharedSecret,
    );
  });

  test("composes over the secret the store holds, whatever copy the page read", async () => {
    // The page read the record before a run rotated it; the re-invite reads it
    // again under the lock and writes over the run's secret.
    const pageCopy = runnableManagedExchangeOrRefuse(
      await createManagedExchange(newExchange()),
    );
    const rotatedSecret = generateSharedSecret();
    await runManagedExchange({
      record: pageCopy,
      runStartedAtMs: Date.now(),
      acquireInput: () => Promise.resolve(undefined),
      handshake: async (_input, markRotationInFlight) => {
        await markRotationInFlight();
        return "carried";
      },
      dataExchange: rotatingDataExchange(rotatedSecret, () =>
        Promise.resolve("exchanged"),
      ),
    });

    const { record: reinvited } = await reinviteManagedExchange(pageCopy.id);

    expect(reinvited.sharedSecret).not.toBe(rotatedSecret);
    expect((await getManagedExchange(pageCopy.id))?.sharedSecret).toBe(
      reinvited.sharedSecret,
    );
  });

  test("the write refuses a secret other than the one it was composed over", async () => {
    // The lock keeps a run's rotation out from between the read and the
    // write; the write's own compare is the safety check behind it.
    const created = await createManagedExchange(newExchange());
    const before = await getManagedExchange(created.id);
    await expect(
      persistManagedExchangeReinvite(
        { ...created, side: "inviter", sharedSecret: generateSharedSecret() },
        {
          sharedSecret: generateSharedSecret(),
          expires: null,
          signalingServer: { host: "signaling.example.org" },
        },
      ),
    ).rejects.toBeInstanceOf(ManagedExchangeSecretChangedError);
    expect(await getManagedExchange(created.id)).toEqual(before);
  });
});

describe("a re-invite of an exchange enrolled at a relay registrar", () => {
  const REGISTRAR: RelayRegistrar = {
    url: "https://relay.example.org:8443",
    exchangeId: "riverbend-q3",
  };

  /** A fetch answering each request with the next status, recording each
   * request's body and proof; past the last answer, it is unreachable. */
  function registrarAnswering(statuses: Array<number>) {
    const sent: Array<{ body: string; authorization: string | null }> = [];
    const fetch = ((_input: string | URL | Request, init?: RequestInit) => {
      sent.push({
        body: typeof init?.body === "string" ? init.body : "",
        authorization: new Headers(init?.headers).get("Authorization"),
      });
      const status = statuses.shift();
      if (status === undefined)
        return Promise.reject(new TypeError("unreachable"));
      return Promise.resolve(
        new Response(JSON.stringify({ maxAgeDays: null, lapsesAt: null }), {
          status,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }) as typeof globalThis.fetch;
    return { fetch, sent };
  }

  async function enrolledRecord() {
    const created = await createManagedExchange(newExchange());
    return persistManagedExchangeRelayRegistrar(
      created.id,
      REGISTRAR,
      created.sharedSecret,
    );
  }

  test("registers the fresh secret's key signed with the replaced one's, and stores no pending registration", async () => {
    const enrolled = await enrolledRecord();
    const registrar = registrarAnswering([200]);
    const now = new Date();

    const rotated = await persistManagedExchangeReinvite(
      enrolled,
      {
        sharedSecret: generateSharedSecret(),
        expires: null,
        signalingServer: { host: "signaling.example.org" },
      },
      (replaced, written) =>
        registerReinvitedManagedRelayKey(replaced, written, {
          fetch: registrar.fetch,
          now: () => now,
        }),
    );

    expect(registrar.sent).toHaveLength(1);
    const [request] = registrar.sent;
    expect(JSON.parse(request.body)).toEqual({
      key: await deriveRelayKey(rotated.sharedSecret),
      maxAgeDays: null,
    });
    expect(request.authorization).toBe(
      await relayRegistrarAuthorization({
        relayKey: await deriveRelayKey(enrolled.sharedSecret),
        method: "PUT",
        exchangeId: REGISTRAR.exchangeId,
        body: request.body,
        now,
      }),
    );
    const stored = await getManagedExchange(enrolled.id);
    expect(stored?.sharedSecret).toBe(rotated.sharedSecret);
    expect(stored).not.toHaveProperty("relayRegistrationPendingSince");
    expect(stored).not.toHaveProperty("relayRegistrationPendingReason");
    expect(relayRegistrationPendingLine(stored!)).toBeUndefined();
  });

  test("with the registrar unavailable, the record states the re-enrollment step and the next run stops on it without a request", async () => {
    expectConsole(
      "warn",
      /^The re-invite replaced the exchange's shared secret, and the relay registrar at /,
    );
    const enrolled = await enrolledRecord();
    const registrar = registrarAnswering([]);

    const rotated = await persistManagedExchangeReinvite(
      enrolled,
      {
        sharedSecret: generateSharedSecret(),
        expires: null,
        signalingServer: { host: "signaling.example.org" },
      },
      (replaced, written) =>
        registerReinvitedManagedRelayKey(replaced, written, {
          fetch: registrar.fetch,
          sleep: () => Promise.resolve(),
        }),
    );

    expect(registrar.sent.length).toBeGreaterThan(0);
    const stored = runnableManagedExchangeOrRefuse(
      (await getManagedExchange(enrolled.id))!,
    );
    expect(stored.sharedSecret).toBe(rotated.sharedSecret);
    expect(stored.relayRegistrationPendingReason).toBe("reinvite");
    expect(relayRegistrationPendingLine(stored)).toContain(
      "Enroll again under Relay registration with the relay-owner token",
    );

    const nextRun = registrarAnswering([200]);
    await expect(
      retryPendingManagedRelayRegistration(stored, REGISTRAR, {
        fetch: nextRun.fetch,
      }),
    ).rejects.toSatisfy(
      (error) =>
        error instanceof ManagedRelayRegistrationError &&
        webFailureMessage(error).includes(MANAGED_RELAY_REENROLLMENT_STEP),
    );
    expect(nextRun.sent).toEqual([]);
  });

  test("a re-invite of an exchange enrolled nowhere sends nothing", async () => {
    const created = await createManagedExchange(newExchange());
    let asked = false;
    const rotated = await persistManagedExchangeReinvite(
      await storedRecord(created.id),
      {
        sharedSecret: generateSharedSecret(),
        expires: null,
        signalingServer: { host: "signaling.example.org" },
      },
      (_replaced, written) => {
        asked = true;
        return Promise.resolve(written);
      },
    );
    expect(asked).toBe(false);
    expect(rotated).not.toHaveProperty("relayRegistrationPendingSince");
  });
});
