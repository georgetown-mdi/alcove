import { serializeKeyFile, UsageError } from "@alcove/core";
import { expect, test } from "vitest";

import { KeyStoreWriteConflictError } from "../../src/keyFile";
import { exitCodeForError } from "../../src/util/exit";
import { vaultKeyStore } from "../../src/vaultKeyStore";
import { fakeVault, type FakeVault } from "../fakeVault";

const SECRET_A = "A".repeat(42) + "A";
const SECRET_B = "B".repeat(42) + "A";
const SECRET_C = "C".repeat(42) + "A";
const SERVICE_ACCOUNT_TOKEN = "eyJfake-service-account-token-for-tests";
const ADDRESS = "https://vault.example.org:8200";

function storeOn(server: FakeVault, role = "alcove-agency-b") {
  const tokenReads: string[] = [];
  const store = vaultKeyStore(
    {
      backend: "vault",
      address: ADDRESS,
      path: "alcove/agency-b",
      auth: { method: "kubernetes", role },
    },
    {
      fetch: server.fetch,
      readServiceAccountToken: (reference) => {
        tokenReads.push(reference);
        return SERVICE_ACCOUNT_TOKEN;
      },
    },
  );
  return { store, tokenReads };
}

async function failureOf(run: () => Promise<unknown>): Promise<Error> {
  try {
    await run();
  } catch (err) {
    return err as Error;
  }
  throw new Error("expected a failure");
}

test("read: signs in once with the service account token and reads the key file field", async () => {
  const server = fakeVault();
  server.seed(serializeKeyFile({ sharedSecret: SECRET_A }));
  const { store, tokenReads } = storeOn(server);

  expect(await store.load()).toEqual({ sharedSecret: SECRET_A });
  expect(await store.load()).toEqual({ sharedSecret: SECRET_A });

  expect(tokenReads).toEqual([
    "@/var/run/secrets/kubernetes.io/serviceaccount/token",
  ]);
  const logins = server.requests.filter((r) => r.path.includes("/login"));
  expect(logins).toHaveLength(1);
  expect(logins[0]?.body).toEqual({
    role: "alcove-agency-b",
    jwt: SERVICE_ACCOUNT_TOKEN,
  });
  expect(store.location).toBe(
    `the Vault secret secret/alcove/agency-b at ${ADDRESS}`,
  );
});

test("read: a secret with no version, or a deleted one, holds no key", async () => {
  const empty = fakeVault();
  expect(await storeOn(empty).store.load()).toBeUndefined();

  const deleted = fakeVault();
  deleted.seed(serializeKeyFile({ sharedSecret: SECRET_A }));
  deleted.deleteCurrent();
  const { store } = storeOn(deleted);
  expect(await store.load()).toBeUndefined();
  // The exclusive write names the deleted version, as the server requires.
  await store.save({ sharedSecret: SECRET_B }, { exclusive: true });
  expect(deleted.stored()).toBe(serializeKeyFile({ sharedSecret: SECRET_B }));
});

test("check-and-set write: each write names the version this store last read or wrote", async () => {
  const server = fakeVault();
  server.seed(serializeKeyFile({ sharedSecret: SECRET_A }));
  const { store } = storeOn(server);
  await store.load();
  await store.save({ sharedSecret: SECRET_B, previousSharedSecret: SECRET_A });
  await store.dropPreviousSecret(SECRET_B);

  const writes = server.requests.filter(
    (r) => r.method === "POST" && !r.path.includes("/login"),
  );
  expect(
    writes.map((w) => (w.body as { options: { cas: number } }).options.cas),
  ).toEqual([1, 2]);
  expect(server.stored()).toBe(serializeKeyFile({ sharedSecret: SECRET_B }));
});

test("check-and-set write: the update helpers write only over the secret the run holds", async () => {
  const server = fakeVault();
  server.seed(serializeKeyFile({ sharedSecret: SECRET_A }));
  const { store } = storeOn(server);
  await store.load();

  await store.markRotationInFlight(SECRET_A, Date.UTC(2026, 0, 2));
  expect(await store.load()).toEqual({
    sharedSecret: SECRET_A,
    rotationInFlightSince: "2026-01-02T00:00:00.000Z",
  });
  await store.markRotationInFlight(SECRET_C, Date.now());
  await store.clearRotationInFlight(SECRET_A);
  await store.clearRelayRegistrationPending(SECRET_A);
  expect(await store.load()).toEqual({ sharedSecret: SECRET_A });
});

test("write conflict: a second copy that read the same version is refused rather than rotating too", async () => {
  const server = fakeVault();
  server.seed(serializeKeyFile({ sharedSecret: SECRET_A }));
  const first = storeOn(server).store;
  const second = storeOn(server).store;
  await first.load();
  await second.load();

  await first.save({ sharedSecret: SECRET_B, previousSharedSecret: SECRET_A });
  const err = await failureOf(() =>
    second.save({ sharedSecret: SECRET_C, previousSharedSecret: SECRET_A }),
  );

  expect(err).toBeInstanceOf(KeyStoreWriteConflictError);
  expect(err.message).toBe(
    `the Vault secret secret/alcove/agency-b at ${ADDRESS} changed after ` +
      "this run read it (version 1), so another copy of this exchange may be " +
      "running",
  );
  expect(server.stored()).toBe(
    serializeKeyFile({
      sharedSecret: SECRET_B,
      previousSharedSecret: SECRET_A,
    }),
  );
});

test("write conflict: an exclusive write over a stored key is refused", async () => {
  const server = fakeVault();
  server.seed(serializeKeyFile({ sharedSecret: SECRET_A }));
  const err = await failureOf(() =>
    storeOn(server).store.save({ sharedSecret: SECRET_B }, { exclusive: true }),
  );
  expect(err).toBeInstanceOf(KeyStoreWriteConflictError);
  expect(err.message).toContain("already holds a key");
});

test("write failure: a refused write is an error naming the status, never the key", async () => {
  const server = fakeVault();
  server.seed(serializeKeyFile({ sharedSecret: SECRET_A }));
  const { store } = storeOn(server);
  await store.load();
  // A server that repeats what it was sent has that text left out.
  server.failNext({
    status: 500,
    body: {
      errors: [`could not store ${SECRET_B} for ${SERVICE_ACCOUNT_TOKEN}`],
    },
  });
  const echoed = await failureOf(() => store.save({ sharedSecret: SECRET_B }));
  expect(echoed).not.toBeInstanceOf(KeyStoreWriteConflictError);
  expect(echoed.message).toBe(
    `could not write the Vault secret secret/alcove/agency-b at ${ADDRESS} ` +
      "(Vault answered HTTP 500)",
  );

  server.failNext({ status: 403, body: { errors: ["permission denied"] } });
  const denied = await failureOf(() => store.save({ sharedSecret: SECRET_B }));
  expect(denied.message).toContain(
    "(Vault answered HTTP 403: permission denied)",
  );
  expect(server.stored()).toBe(serializeKeyFile({ sharedSecret: SECRET_A }));
});

test("write failure: a write before any read is an internal fault", async () => {
  const err = await failureOf(() =>
    storeOn(fakeVault()).store.save({ sharedSecret: SECRET_A }),
  );
  expect(err.name).toBe("InternalConsistencyError");
});

test("read failure: a refused sign-in, a denied read and a malformed field are usage errors that name no credential", async () => {
  const server = fakeVault();
  server.seed(serializeKeyFile({ sharedSecret: SECRET_A }));

  const wrongRole = await failureOf(() =>
    storeOn(server, "other").store.load(),
  );
  expect(wrongRole).toBeInstanceOf(UsageError);
  expect(wrongRole.message).toContain("refused the sign-in for role other");

  server.failNext(
    {
      status: 200,
      body: { auth: { client_token: "fake-vault-client-token" } },
    },
    { status: 403, body: { errors: ["permission denied"] } },
  );
  const denied = await failureOf(() => storeOn(server).store.load());
  expect(denied).toBeInstanceOf(UsageError);
  expect(denied.message).toContain("could not read the Vault secret");

  const malformed = fakeVault();
  malformed.seed('{"sharedSecret":"not-a-secret-value"}');
  const bad = await failureOf(() => storeOn(malformed).store.load());
  expect(bad).toBeInstanceOf(UsageError);
  expect(bad.message).not.toContain("not-a-secret-value");

  for (const err of [wrongRole, denied, bad])
    for (const value of [
      SERVICE_ACCOUNT_TOKEN,
      "fake-vault-client-token",
      SECRET_A,
    ])
      expect(err.message).not.toContain(value);
});

test("read failure: an unreachable server exits 69 and is named with the system error code under the failed fetch", async () => {
  const store = vaultKeyStore(
    {
      backend: "vault",
      address: ADDRESS,
      path: "alcove/agency-b",
      auth: { method: "kubernetes", role: "alcove-agency-b" },
    },
    {
      fetch: () =>
        Promise.reject(
          new TypeError("fetch failed", {
            cause: { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" },
          }),
        ),
      readServiceAccountToken: () => SERVICE_ACCOUNT_TOKEN,
    },
  );
  const err = await failureOf(() => store.load());
  expect(exitCodeForError(err)).toBe(69);
  expect(err.message).toContain(
    `could not reach Vault at ${ADDRESS}: fetch failed (UNABLE_TO_VERIFY_LEAF_SIGNATURE)`,
  );
});
