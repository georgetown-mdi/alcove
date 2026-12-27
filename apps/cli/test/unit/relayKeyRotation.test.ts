import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ConnectionError } from "@alcove/errors/errors";
import { deriveRelayKey } from "@alcove/core/relayCredential";
import { relayRegistrarAuthorization } from "@alcove/relay-protocol/relayRegistrarProof";
import type { RelayRegistrar } from "@alcove/connection-settings/connection";

import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { RELAY_REENROLLMENT_STEP } from "../../src/failureRemedy";
import { loadKeyFile, saveKeyFile } from "../../src/keyFile";
import {
  logRotatedRelayKey,
  registerRelayKey,
  registerRotatedRelayKey,
  retryPendingRelayRegistration,
} from "../../src/relayKeyRotation";
import {
  exitCodeForError,
  renderFailureForOperator,
} from "../../src/util/exit";
import {
  fakeRegistrar,
  jsonResponse,
  registrationAnswer,
} from "./relayRegistrarFake";
import { fileKeyStore } from "../../src/keyStore";
import {
  CATALOG_STEP_PARTS,
  LOADED_KEY_FILE_PROBLEMS,
  withKeyFileProblem,
} from "../keyFileFaults";

// Two 43-char base64url secrets: the one a run starts with and the one its key
// exchange rotates to.
const PRE_ROTATION = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const ROTATED = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM";
const OTHER_RUNS = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ";

const REGISTRAR: RelayRegistrar = {
  url: "https://relay.example.org:8443",
  exchangeId: "exchange-1",
};
const NOW = new Date("2026-01-01T00:00:00Z");
const noSleep = async (): Promise<void> => {};

/**
 * A registrar holding the relay key of `heldSecret` for {@link REGISTRAR}'s
 * exchange, answering a `PUT` by the verification rule of
 * docs/spec/RELAY_CREDENTIALS.md, "The registrar request proof": a body naming the key
 * it holds is a renewal; otherwise the proof must verify under the key it
 * holds, and the body's key replaces it; anything else is 409.
 */
async function verifyingRegistrar(heldSecret: string): Promise<{
  fetch: typeof globalThis.fetch;
  held: () => string;
}> {
  let held = await deriveRelayKey(heldSecret);
  const fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    const body = typeof init?.body === "string" ? init.body : "";
    const authorization = new Headers(init?.headers).get("Authorization") ?? "";
    const ts = Number(/ts=(\d+)/.exec(authorization)?.[1]);
    const key = (JSON.parse(body) as { key: string }).key;
    const expected = await relayRegistrarAuthorization({
      relayKey: held,
      method: "PUT",
      exchangeId: REGISTRAR.exchangeId,
      body,
      now: new Date(ts * 1000),
    });
    if (key !== held && authorization !== expected)
      return jsonResponse(409, { error: "the proof does not verify" });
    held = key;
    return registrationAnswer(30);
  }) as typeof globalThis.fetch;
  return { fetch, held: () => held };
}

let dir: string;
let keyFile: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-relay-rotation-"));
  keyFile = path.join(dir, ".alcove.key");
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("registerRelayKey", () => {
  test("signs with the signing secret's key and registers the other secret's key", async () => {
    const registrar = fakeRegistrar([registrationAnswer()]);
    await registerRelayKey(
      {
        registrar: REGISTRAR,
        signingSecret: PRE_ROTATION,
        registeredSecret: ROTATED,
        maxAgeDays: 30,
      },
      { fetch: registrar.fetch, now: () => NOW },
    );
    const [request] = registrar.requests;
    const body = JSON.stringify({
      key: await deriveRelayKey(ROTATED),
      maxAgeDays: 30,
    });
    expect(request?.body).toBe(body);
    expect(request?.authorization).toBe(
      await relayRegistrarAuthorization({
        relayKey: await deriveRelayKey(PRE_ROTATION),
        method: "PUT",
        exchangeId: REGISTRAR.exchangeId,
        body,
        now: NOW,
      }),
    );
  });

  test("sends maxAgeDays null for a row with no lapse", async () => {
    const registrar = fakeRegistrar([registrationAnswer()]);
    await registerRelayKey(
      {
        registrar: REGISTRAR,
        signingSecret: PRE_ROTATION,
        registeredSecret: ROTATED,
        maxAgeDays: null,
      },
      { fetch: registrar.fetch },
    );
    expect(JSON.parse(registrar.requests[0]!.body)).toEqual({
      key: await deriveRelayKey(ROTATED),
      maxAgeDays: null,
    });
  });

  test("retries an unavailable registrar after each wait, then gives up", async () => {
    const waits: number[] = [];
    const registrar = fakeRegistrar([
      jsonResponse(503, {}),
      jsonResponse(503, {}),
      jsonResponse(503, {}),
    ]);
    const outcome = await registerRelayKey(
      {
        registrar: REGISTRAR,
        signingSecret: PRE_ROTATION,
        registeredSecret: ROTATED,
        maxAgeDays: 30,
      },
      {
        fetch: registrar.fetch,
        sleep: async (ms) => {
          waits.push(ms);
        },
        retryDelaysMs: [2_000, 5_000],
      },
    );
    expect(outcome.kind).toBe("unavailable");
    expect(waits).toEqual([2_000, 5_000]);
    expect(registrar.requests).toHaveLength(3);
  });

  test("a refusal is final, and no request ever holds the owner token", async () => {
    const registrar = fakeRegistrar([
      jsonResponse(409, { error: "does not verify" }),
    ]);
    const outcome = await registerRelayKey(
      {
        registrar: REGISTRAR,
        signingSecret: PRE_ROTATION,
        registeredSecret: ROTATED,
        maxAgeDays: 30,
      },
      { fetch: registrar.fetch, sleep: noSleep },
    );
    expect(outcome).toMatchObject({ kind: "refused", status: 409 });
    expect(registrar.requests).toHaveLength(1);
    expect(registrar.requests[0]!.authorization).toMatch(
      /^Alcove-Relay-Proof /,
    );
  });

  test("a proof outside the clock window is signed again once at the registrar's time", async () => {
    const serverTime = NOW.getTime() / 1000 + 900;
    const registrar = fakeRegistrar([
      jsonResponse(401, { error: "skewed", serverTime }),
      registrationAnswer(),
    ]);
    const outcome = await registerRelayKey(
      {
        registrar: REGISTRAR,
        signingSecret: PRE_ROTATION,
        registeredSecret: ROTATED,
        maxAgeDays: 30,
      },
      { fetch: registrar.fetch, now: () => NOW },
    );
    expect(outcome.kind).toBe("registered");
    expect(registrar.requests[1]!.authorization).toMatch(
      new RegExp(`ts=${serverTime},`),
    );
  });

  test("a second clock refusal is a refusal", async () => {
    const registrar = fakeRegistrar([
      jsonResponse(401, { error: "skewed", serverTime: 1 }),
      jsonResponse(401, { error: "skewed", serverTime: 1 }),
    ]);
    const outcome = await registerRelayKey(
      {
        registrar: REGISTRAR,
        signingSecret: PRE_ROTATION,
        registeredSecret: ROTATED,
        maxAgeDays: 30,
      },
      { fetch: registrar.fetch, now: () => NOW },
    );
    expect(outcome).toMatchObject({ kind: "refused", status: 401 });
  });
});

describe("registerRotatedRelayKey", () => {
  test("registers the rotated key signed with the pre-rotation key, and confirms it in the key file", async () => {
    saveKeyFile(keyFile, {
      sharedSecret: ROTATED,
      relayRegistrationPendingSince: NOW.toISOString(),
    });
    const registrar = fakeRegistrar([
      jsonResponse(200, { maxAgeDays: 30, lapsesAt: "2026-01-31T00:00:00Z" }),
    ]);
    const result = await registerRotatedRelayKey(
      {
        registrar: REGISTRAR,
        preRotationSecret: PRE_ROTATION,
        rotatedSecret: ROTATED,
        keyStore: fileKeyStore(keyFile),
        maxAgeDays: 30,
      },
      { fetch: registrar.fetch, now: () => NOW },
    );
    expect(result.kind).toBe("registered");
    const body = registrar.requests[0]!.body;
    expect(JSON.parse(body)).toEqual({
      key: await deriveRelayKey(ROTATED),
      maxAgeDays: 30,
    });
    expect(registrar.requests[0]!.authorization).toBe(
      await relayRegistrarAuthorization({
        relayKey: await deriveRelayKey(PRE_ROTATION),
        method: "PUT",
        exchangeId: REGISTRAR.exchangeId,
        body,
        now: NOW,
      }),
    );
    expect(loadKeyFile(keyFile)).toEqual({ sharedSecret: ROTATED });
  });

  test.each([
    ["the secret the run loaded", { sharedSecret: PRE_ROTATION }],
    [
      "a secret another run stored",
      {
        sharedSecret: OTHER_RUNS,
        relayRegistrationPendingSince: NOW.toISOString(),
      },
    ],
  ])("sends nothing when the store holds %s", async (_held, stored) => {
    saveKeyFile(keyFile, stored);
    const before = fs.readFileSync(keyFile);
    const registrar = fakeRegistrar([]);
    const result = await registerRotatedRelayKey(
      {
        registrar: REGISTRAR,
        preRotationSecret: PRE_ROTATION,
        rotatedSecret: ROTATED,
        keyStore: fileKeyStore(keyFile),
        maxAgeDays: 30,
      },
      { fetch: registrar.fetch },
    );
    expect(result.kind).toBe("not-rotated");
    expect(registrar.requests).toHaveLength(0);
    expect(fs.readFileSync(keyFile)).toEqual(before);
  });

  test("a refusal keeps the rotated secret and the pending record, stores nothing of the old key, and names the recovery", async () => {
    const pendingSince = NOW.toISOString();
    saveKeyFile(keyFile, {
      sharedSecret: ROTATED,
      relayRegistrationPendingSince: pendingSince,
    });
    const registrar = fakeRegistrar([
      jsonResponse(409, { error: "the proof does not verify" }),
    ]);
    const result = await registerRotatedRelayKey(
      {
        registrar: REGISTRAR,
        preRotationSecret: PRE_ROTATION,
        rotatedSecret: ROTATED,
        keyStore: fileKeyStore(keyFile),
        maxAgeDays: 30,
      },
      { fetch: registrar.fetch, sleep: noSleep },
    );
    expect(result.kind).toBe("failed");
    const error = (result as { error: Error }).error;
    expect(exitCodeForError(error)).toBe(77);
    expect(error.message).toContain("relay.example.org:8443");
    expect(error.message).toContain("exchange-1");
    expect(renderFailureForOperator(error)).toContain(
      "alcove relay enroll --replace-relay-key",
    );
    expect(loadKeyFile(keyFile)).toEqual({
      sharedSecret: ROTATED,
      relayRegistrationPendingSince: pendingSince,
    });
    const onDisk = fs.readFileSync(keyFile, "utf8");
    expect(onDisk).not.toContain(PRE_ROTATION);
    expect(onDisk).not.toContain(await deriveRelayKey(PRE_ROTATION));
  });

  test("a key file that cannot be read back states the enrollment step alone", async () => {
    fs.writeFileSync(keyFile, "{", { mode: 0o600 });
    const result = await registerRotatedRelayKey(
      {
        registrar: REGISTRAR,
        preRotationSecret: PRE_ROTATION,
        rotatedSecret: ROTATED,
        keyStore: fileKeyStore(keyFile),
        maxAgeDays: 30,
      },
      { fetch: fakeRegistrar([]).fetch },
    );
    const rendered = renderFailureForOperator(
      (result as { error: Error }).error,
    );
    expect(rendered).toContain(RELAY_REENROLLMENT_STEP);
    expect(rendered).not.toMatch(/remove|make a new shared secret/);
  });

  const REPAIR = {
    malformed: "repair the key file (do not put an older copy in its place)",
    newer: "run the newer version of Alcove that wrote the key file",
    unreadable:
      "give the user this process runs as permission to read the key file",
    "not-a-file":
      "put this exchange's key file back in its place (not an older copy)",
  } as const;

  test.each(LOADED_KEY_FILE_PROBLEMS)(
    "a %s key file states its repair, then the enrollment, and no catalog step",
    async (problem) => {
      await withKeyFileProblem(problem, keyFile, async () => {
        const result = await registerRotatedRelayKey(
          {
            registrar: REGISTRAR,
            preRotationSecret: PRE_ROTATION,
            rotatedSecret: ROTATED,
            keyStore: fileKeyStore(keyFile),
            maxAgeDays: 30,
          },
          { fetch: fakeRegistrar([]).fetch },
        );
        const rendered = renderFailureForOperator(
          (result as { error: Error }).error,
        );
        expect(rendered).toContain(
          `; ${REPAIR[problem]}, then ${RELAY_REENROLLMENT_STEP}.`,
        );
        for (const part of CATALOG_STEP_PARTS)
          expect(rendered).not.toContain(part);
      });
    },
  );

  test.each(LOADED_KEY_FILE_PROBLEMS)(
    "a registration confirmed over a %s key file logs its repair before the next run",
    async (problem) => {
      await withKeyFileProblem(problem, keyFile, async () => {
        const clearError = await fileKeyStore(keyFile)
          .clearRelayRegistrationPending(ROTATED)
          .catch((err: unknown) => err);
        const lines: string[] = [];
        const log = {
          info: (line: string) => void lines.push(line),
          error: (line: string) => void lines.push(line),
        };
        const failed = logRotatedRelayKey(
          {
            kind: "registered",
            outcome: { kind: "registered", maxAgeDays: 30, lapsesAt: null },
            clearError,
            keyStoreKind: "file",
          },
          REGISTRAR,
          log,
        );
        expect(failed).toBe(false);
        expect(
          lines.at(-1)?.endsWith(`\nBefore that run, ${REPAIR[problem]}.`),
        ).toBe(true);
      });
    },
  );

  test("an unavailable registrar is a transport failure naming the retry before the next run", async () => {
    saveKeyFile(keyFile, { sharedSecret: ROTATED });
    const registrar = fakeRegistrar([
      jsonResponse(503, {}),
      jsonResponse(503, {}),
      jsonResponse(503, {}),
    ]);
    const result = await registerRotatedRelayKey(
      {
        registrar: REGISTRAR,
        preRotationSecret: PRE_ROTATION,
        rotatedSecret: ROTATED,
        keyStore: fileKeyStore(keyFile),
        maxAgeDays: 30,
      },
      { fetch: registrar.fetch, sleep: noSleep },
    );
    const error = (result as { error: Error }).error;
    expect(error).toBeInstanceOf(ConnectionError);
    expect(exitCodeForError(error)).toBe(69);
    expect(renderFailureForOperator(error)).toContain(
      "The next run retries the registration",
    );
    expect(renderFailureForOperator(error)).not.toContain(
      "The relay registrar did not confirm this exchange's relay key registration.",
    );
    expect(loadKeyFile(keyFile)?.sharedSecret).toBe(ROTATED);
  });
});

describe("retryPendingRelayRegistration", () => {
  test("renews the current key signed with it, and confirms it in the key file", async () => {
    saveKeyFile(keyFile, {
      sharedSecret: ROTATED,
      relayRegistrationPendingSince: NOW.toISOString(),
    });
    const registrar = fakeRegistrar([registrationAnswer()]);
    await retryPendingRelayRegistration(
      {
        registrar: REGISTRAR,
        keyStore: fileKeyStore(keyFile),
        sharedSecret: ROTATED,
        maxAgeDays: 30,
      },
      { fetch: registrar.fetch, now: () => NOW },
    );
    const body = registrar.requests[0]!.body;
    expect(JSON.parse(body).key).toBe(await deriveRelayKey(ROTATED));
    expect(registrar.requests[0]!.authorization).toBe(
      await relayRegistrarAuthorization({
        relayKey: await deriveRelayKey(ROTATED),
        method: "PUT",
        exchangeId: REGISTRAR.exchangeId,
        body,
        now: NOW,
      }),
    );
    expect(loadKeyFile(keyFile)).toEqual({ sharedSecret: ROTATED });
  });

  test.each(LOADED_KEY_FILE_PROBLEMS)(
    "a key file that is %s once the registrar has confirmed is exit 64, with a step that keeps the file",
    async (problem) => {
      const failure = await withKeyFileProblem(problem, keyFile, () =>
        retryPendingRelayRegistration(
          {
            registrar: REGISTRAR,
            keyStore: fileKeyStore(keyFile),
            sharedSecret: ROTATED,
            maxAgeDays: 30,
          },
          {
            fetch: fakeRegistrar([registrationAnswer()]).fetch,
            now: () => NOW,
          },
        ).catch((err: unknown) => err),
      );
      expect(exitCodeForError(failure)).toBe(64);
      expect(failureCauseOf(failure)).toMatchObject({
        kind: "key-file-unusable",
        problem,
      });
      const rendered = renderFailureForOperator(failure);
      expect(rendered).not.toMatch(/remove|delete/);
      if (problem === "malformed")
        expect(rendered).toContain(
          "otherwise repair the key file (do not put an older copy in its " +
            "place). If you cannot, move it aside and make a new shared secret",
        );
    },
  );

  test("a registrar holding another key is exit 77 naming the relay and re-enrollment, and changes nothing", async () => {
    const pending = {
      sharedSecret: ROTATED,
      relayRegistrationPendingSince: NOW.toISOString(),
    };
    saveKeyFile(keyFile, pending);
    const registrar = fakeRegistrar([
      jsonResponse(409, { error: "the proof does not verify" }),
    ]);
    const failure = await retryPendingRelayRegistration(
      {
        registrar: REGISTRAR,
        keyStore: fileKeyStore(keyFile),
        sharedSecret: ROTATED,
        maxAgeDays: 30,
      },
      { fetch: registrar.fetch, sleep: noSleep },
    ).catch((err: unknown) => err as Error);
    expect(failure).toBeInstanceOf(Error);
    expect(exitCodeForError(failure)).toBe(77);
    expect((failure as Error).message).toContain(
      "the relay registrar at https://relay.example.org:8443 (exchange exchange-1)",
    );
    expect(renderFailureForOperator(failure)).toBe(
      "the key file records a relay key registration that was not confirmed, " +
        "and the relay registrar at https://relay.example.org:8443 (exchange " +
        "exchange-1) did not confirm it before this run dialed. The relay " +
        "registrar does not hold the key that signed this exchange's relay " +
        "key registration. Nothing was sent to your partner, and the shared " +
        "secret is unchanged.\n" +
        "caused by: HTTP 409: the proof does not verify\n" +
        "Until the registrar holds this exchange's current key, the relay " +
        `refuses this party's runs; ${RELAY_REENROLLMENT_STEP}.`,
    );
    expect(failureCauseOf(failure)).toEqual({
      kind: "relay-key-not-registered",
      failure: "other-key",
    });
    expect(loadKeyFile(keyFile)).toEqual(pending);
  });

  test.each([
    [
      "still holds the previous secret's key, and takes the rotation",
      PRE_ROTATION,
    ],
    ["already holds the current key, and takes a renewal", ROTATED],
  ])(
    "while a previous secret is held, the retry is signed under its relay key: a registrar that %s",
    async (_case, heldSecret) => {
      saveKeyFile(keyFile, {
        sharedSecret: ROTATED,
        previousSharedSecret: PRE_ROTATION,
        relayRegistrationPendingSince: NOW.toISOString(),
      });
      const registrar = await verifyingRegistrar(heldSecret);
      await retryPendingRelayRegistration(
        {
          registrar: REGISTRAR,
          keyStore: fileKeyStore(keyFile),
          sharedSecret: ROTATED,
          previousSharedSecret: PRE_ROTATION,
          maxAgeDays: 30,
        },
        { fetch: registrar.fetch, now: () => NOW },
      );
      expect(registrar.held()).toBe(await deriveRelayKey(ROTATED));
      expect(loadKeyFile(keyFile)).toEqual({
        sharedSecret: ROTATED,
        previousSharedSecret: PRE_ROTATION,
      });
    },
  );

  test("with no previous secret held, a registrar still holding the key before the rotation refuses the retry", async () => {
    const pending = {
      sharedSecret: ROTATED,
      relayRegistrationPendingSince: NOW.toISOString(),
    };
    saveKeyFile(keyFile, pending);
    const registrar = await verifyingRegistrar(PRE_ROTATION);
    const failure = await retryPendingRelayRegistration(
      {
        registrar: REGISTRAR,
        keyStore: fileKeyStore(keyFile),
        sharedSecret: ROTATED,
        maxAgeDays: 30,
      },
      { fetch: registrar.fetch, now: () => NOW, sleep: noSleep },
    ).catch((err: unknown) => err);
    expect(exitCodeForError(failure)).toBe(77);
    expect(registrar.held()).toBe(await deriveRelayKey(PRE_ROTATION));
    expect(loadKeyFile(keyFile)).toEqual(pending);
  });

  test("a registrar refusing the request is exit 64 naming the setting", async () => {
    saveKeyFile(keyFile, {
      sharedSecret: ROTATED,
      relayRegistrationPendingSince: NOW.toISOString(),
    });
    const failure = await retryPendingRelayRegistration(
      {
        registrar: REGISTRAR,
        keyStore: fileKeyStore(keyFile),
        sharedSecret: ROTATED,
        maxAgeDays: 30,
      },
      {
        fetch: fakeRegistrar([jsonResponse(404, { error: "no such exchange" })])
          .fetch,
        sleep: noSleep,
      },
    ).catch((err: unknown) => err);
    expect(exitCodeForError(failure)).toBe(64);
    expect(failureCauseOf(failure)).toEqual({
      kind: "relay-key-not-registered",
      failure: "request-refused",
    });
    const shown = renderFailureForOperator(failure);
    expect(shown).toContain("caused by: HTTP 404: no such exchange");
    expect(shown).toContain("Check connection.relay_registrar");
  });

  test("an unreachable registrar is exit 69 and keeps the pending record", async () => {
    const pending = {
      sharedSecret: ROTATED,
      relayRegistrationPendingSince: NOW.toISOString(),
    };
    saveKeyFile(keyFile, pending);
    const failure = await retryPendingRelayRegistration(
      {
        registrar: REGISTRAR,
        keyStore: fileKeyStore(keyFile),
        sharedSecret: ROTATED,
        maxAgeDays: 30,
      },
      {
        fetch: () => Promise.reject(new TypeError("fetch failed")),
        sleep: noSleep,
      },
    ).catch((err: unknown) => err);
    expect(exitCodeForError(failure)).toBe(69);
    expect(loadKeyFile(keyFile)).toEqual(pending);
  });
});

describe("a registrar that does not answer", () => {
  // Real fetches against local ports: one nothing listens on, one that
  // accepts the connection and never answers, and one that resets it.
  let silent: net.Server;
  let silentSockets: net.Socket[];
  let resetting: net.Server;
  let closedPort: number;

  beforeEach(async () => {
    const probe = net.createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    closedPort = (probe.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    silentSockets = [];
    silent = net.createServer((socket) => silentSockets.push(socket));
    await new Promise<void>((resolve) =>
      silent.listen(0, "127.0.0.1", resolve),
    );
    resetting = net.createServer((socket) => socket.resetAndDestroy());
    await new Promise<void>((resolve) =>
      resetting.listen(0, "127.0.0.1", resolve),
    );
  });

  afterEach(async () => {
    for (const socket of silentSockets) socket.destroy();
    await new Promise<void>((resolve) => silent.close(() => resolve()));
    await new Promise<void>((resolve) => resetting.close(() => resolve()));
  });

  const localRegistrar = (port: number): RelayRegistrar => ({
    url: `https://127.0.0.1:${port}`,
    exchangeId: "exchange-1",
  });

  const outbound = (port: number): string =>
    `This device needs outbound access to 127.0.0.1 on TCP port ${port}: ` +
    "if this network allows only some ports out, have that port opened or " +
    "run from a network that allows it.";

  const NO_ANSWER_REMEDY =
    "The registrar did not complete the " +
    "request: ask whoever runs the relay to check that its registrar is " +
    "running and reachable from this network, then run again.";

  async function rotationFailure(
    registrar: RelayRegistrar,
    fetch?: typeof globalThis.fetch,
  ): Promise<{ error: Error; logged: string }> {
    saveKeyFile(keyFile, { sharedSecret: ROTATED });
    const result = await registerRotatedRelayKey(
      {
        registrar,
        preRotationSecret: PRE_ROTATION,
        rotatedSecret: ROTATED,
        keyStore: fileKeyStore(keyFile),
        maxAgeDays: 30,
      },
      { timeoutMs: 200, retryDelaysMs: [], ...(fetch && { fetch }) },
    );
    const errors: string[] = [];
    logRotatedRelayKey(result, registrar, {
      info: () => {},
      error: (m) => errors.push(m),
    });
    return {
      error: (result as { error: Error }).error,
      logged: errors.join("\n"),
    };
  }

  test("a refused connection names the host and port and the outbound access it needs", async () => {
    const { error, logged } = await rotationFailure(localRegistrar(closedPort));
    expect(logged).toBe(
      "the exchange's shared secret rotated, and the relay registrar at " +
        `https://127.0.0.1:${closedPort} (exchange exchange-1) did not ` +
        "register the relay key derived from the new secret. The relay " +
        `registrar at 127.0.0.1 port ${closedPort} could not be reached ` +
        "(ECONNREFUSED). The rotated shared secret is kept. The next run " +
        "retries the registration before it dials; if the registrar then " +
        `refuses it, ${RELAY_REENROLLMENT_STEP}.\n${outbound(closedPort)}`,
    );
    expect(error).toBeInstanceOf(ConnectionError);
    expect(exitCodeForError(error)).toBe(69);
  });

  const rotationFailed = (port: number): string =>
    "the exchange's shared secret rotated, and the relay registrar at " +
    `https://127.0.0.1:${port} (exchange exchange-1) did not register the ` +
    "relay key derived from the new secret.";

  const nextRun =
    "The rotated shared secret is kept. The next run retries the " +
    "registration before it dials; if the registrar then refuses it, " +
    `${RELAY_REENROLLMENT_STEP}.`;

  test("a connection that never answers points at the registrar, not the port", async () => {
    const port = (silent.address() as net.AddressInfo).port;
    const { error, logged } = await rotationFailure(localRegistrar(port));
    expect(logged).toBe(
      `${rotationFailed(port)} The relay registrar at 127.0.0.1 port ` +
        `${port} did not answer within 0.2 seconds. ${nextRun}\n` +
        NO_ANSWER_REMEDY,
    );
    expect(exitCodeForError(error)).toBe(69);
  });

  test("a reset connection points at the registrar, not the port", async () => {
    const port = (resetting.address() as net.AddressInfo).port;
    const { error, logged } = await rotationFailure(localRegistrar(port));
    expect(logged).toBe(
      `${rotationFailed(port)} The relay registrar at 127.0.0.1 port ` +
        `${port} closed the connection without answering (ECONNRESET). ` +
        `${nextRun}\n${NO_ANSWER_REMEDY}`,
    );
    expect(exitCodeForError(error)).toBe(69);
  });

  test("a registrar name that does not resolve points at the address and DNS", async () => {
    const { error, logged } = await rotationFailure(localRegistrar(8443), () =>
      Promise.reject(
        new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } }),
      ),
    );
    expect(logged).toBe(
      `${rotationFailed(8443)} The relay registrar's host name 127.0.0.1 ` +
        `did not resolve to an address (ENOTFOUND). ${nextRun}\n` +
        "Check the registrar address in connection.relay_registrar.url and " +
        "that this device's DNS resolves 127.0.0.1, then run again.",
    );
    expect(exitCodeForError(error)).toBe(69);
  });

  test("the retry before dialing states the same requirement and exits 69", async () => {
    saveKeyFile(keyFile, {
      sharedSecret: ROTATED,
      relayRegistrationPendingSince: NOW.toISOString(),
    });
    const failure = await retryPendingRelayRegistration(
      {
        registrar: localRegistrar(closedPort),
        keyStore: fileKeyStore(keyFile),
        sharedSecret: ROTATED,
        maxAgeDays: 30,
      },
      { timeoutMs: 200, retryDelaysMs: [] },
    ).catch((err: unknown) => err);
    expect(renderFailureForOperator(failure)).toBe(
      "the key file records a relay key registration that was not " +
        "confirmed, and the relay registrar at " +
        `https://127.0.0.1:${closedPort} (exchange exchange-1) did not ` +
        "confirm it before this run dialed. The relay registrar at " +
        `127.0.0.1 port ${closedPort} could not be reached (ECONNREFUSED). ` +
        "Nothing was sent to your partner, and the shared secret is " +
        "unchanged. Run the exchange again once the registrar answers.\n" +
        outbound(closedPort),
    );
    expect(exitCodeForError(failure)).toBe(69);
  });
});
