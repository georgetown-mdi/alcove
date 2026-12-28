// The tests under "against" run on the fake server (fakeVault.ts) and, with
// ALCOVE_OPENBAO_ADDRESS set, on a real OpenBao dev server (openBaoVault.ts);
// ALCOVE_REQUIRE_OPENBAO=1 fails the file rather than skip them. The rest need
// answers a dev server cannot be made to give, and run on the fake alone.
// Limit: Kubernetes service-account sign-in is not exercised, since the server
// asks a stand-in TokenReview endpoint (docs/TESTING.md, The Vault key store).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspect } from "node:util";

import { serializeKeyFile } from "@alcove/core/config/keyFile";
import { UsageError } from "@alcove/errors/errors";
import { describe, expect, test, vi } from "vitest";

import { keyFileWriteFailure } from "../../src/failureRemedy";
import {
  KeyStoreWriteConflictError,
  keyStoreFailureOf,
} from "../../src/keyStoreWords";
import {
  exitCodeForError,
  renderFailureForOperator,
} from "../../src/util/exit";
import {
  configFileVaultKeyStore,
  vaultKeyStore,
} from "../../src/vaultKeyStore";
import { fakeVault, type VaultServer } from "../fakeVault";
import { describeAgainstOpenBao } from "../openBaoVault";

const SECRET_A = "A".repeat(42) + "A";
const SECRET_B = "B".repeat(42) + "A";
const SECRET_C = "C".repeat(42) + "A";
const ROLE = "alcove-agency-b";

const locationOf = (server: VaultServer) =>
  `the Vault secret secret/${server.path} at ${server.address}`;

function storeOn(
  server: VaultServer,
  role = ROLE,
  serviceAccountTokens: readonly string[] = [server.serviceAccountTokens[0]],
) {
  const tokenReads: string[] = [];
  const store = vaultKeyStore(
    {
      backend: "vault",
      address: server.address,
      path: server.path,
      auth: { method: "kubernetes", role, mount: server.authMount },
    },
    {
      fetch: server.fetch,
      readServiceAccountToken: (reference) => {
        tokenReads.push(reference);
        return (
          serviceAccountTokens[tokenReads.length - 1] ??
          (serviceAccountTokens.at(-1) as string)
        );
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

const logins = (server: VaultServer) =>
  server.requests.filter((r) => r.path.includes("/login"));

const writeVersions = (server: VaultServer) =>
  server.requests
    .filter((r) => r.method === "POST" && !r.path.includes("/login"))
    .map((w) => (w.body as { options: { cas: number } }).options.cas);

const clientTokensSent = (server: VaultServer) => [
  ...new Set(
    server.requests
      .map((r) => r.headers["X-Vault-Token"])
      .filter((token) => token !== undefined),
  ),
];

function vaultServerTests(connect: () => VaultServer) {
  test("read: signs in once with the service account token and reads the key file field", async () => {
    const server = connect();
    await server.seed(serializeKeyFile({ sharedSecret: SECRET_A }));
    const { store, tokenReads } = storeOn(server);

    expect(await store.load()).toEqual({ sharedSecret: SECRET_A });
    expect(await store.load()).toEqual({ sharedSecret: SECRET_A });

    expect(tokenReads).toEqual([
      "@/var/run/secrets/kubernetes.io/serviceaccount/token",
    ]);
    expect(logins(server)).toHaveLength(1);
    expect(logins(server)[0]?.body).toEqual({
      role: ROLE,
      jwt: server.serviceAccountTokens[0],
    });
    expect(store.location).toBe(locationOf(server));
  });

  test("read: the starting contents are the opening read's, and are an internal fault before it", async () => {
    const server = connect();
    await server.seed(serializeKeyFile({ sharedSecret: SECRET_A }));
    const { store } = storeOn(server);
    expect(() => store.startingContents()).toThrow(
      expect.objectContaining({ name: "InternalConsistencyError" }),
    );
    await store.open();
    await server.seed(serializeKeyFile({ sharedSecret: SECRET_B }));
    expect(store.startingContents()).toEqual({ sharedSecret: SECRET_A });
  });

  test("read: a secret with no version, or a deleted one, holds no key", async () => {
    const empty = connect();
    expect(await storeOn(empty).store.load()).toBeUndefined();

    const deleted = connect();
    await deleted.seed(serializeKeyFile({ sharedSecret: SECRET_A }));
    await deleted.deleteCurrent();
    const { store } = storeOn(deleted);
    await store.open();
    expect(store.startingContents()).toBeUndefined();
    expect(await store.holdsKey()).toBe(false);
    // The exclusive write names the deleted version, as the server requires.
    await store.saveInvited({ sharedSecret: SECRET_B });
    expect(await deleted.stored()).toBe(
      serializeKeyFile({ sharedSecret: SECRET_B }),
    );
  });

  test("check-and-set write: each write names the version the opening read found or the last write made", async () => {
    const server = connect();
    await server.seed(serializeKeyFile({ sharedSecret: SECRET_A }));
    const { store } = storeOn(server);
    await store.open();
    await store.save({
      sharedSecret: SECRET_B,
      previousSharedSecret: SECRET_A,
    });
    await store.load();
    await store.dropPreviousSecret(SECRET_B);

    expect(writeVersions(server)).toEqual([1, 2]);
    expect(await server.stored()).toBe(
      serializeKeyFile({ sharedSecret: SECRET_B }),
    );
  });

  test("check-and-set write: the update helpers write only over the secret the run holds", async () => {
    const server = connect();
    await server.seed(serializeKeyFile({ sharedSecret: SECRET_A }));
    const { store } = storeOn(server);
    await store.open();

    await store.markRotationInFlight(SECRET_A, Date.UTC(2026, 0, 2));
    expect(await store.load()).toEqual({
      sharedSecret: SECRET_A,
      rotationInFlightSince: "2026-01-02T00:00:00.000Z",
    });
    await store.clearRotationInFlight(SECRET_A);
    await store.clearRelayRegistrationPending(SECRET_A);
    expect(await store.load()).toEqual({ sharedSecret: SECRET_A });
    expect(writeVersions(server)).toEqual([1, 2]);
  });

  test("write conflict: an update against a stored secret other than the run's is refused", async () => {
    const server = connect();
    await server.seed(serializeKeyFile({ sharedSecret: SECRET_A }));
    const { store } = storeOn(server);
    await store.open();

    const err = await failureOf(() =>
      store.markRotationInFlight(SECRET_C, Date.now()),
    );
    expect(err).toBeInstanceOf(KeyStoreWriteConflictError);
    expect(err.message).toBe(
      `${locationOf(server)} no longer holds the shared secret this run ` +
        "read, so another copy of this exchange may be running. Stop the " +
        "other copy of this exchange.",
    );
    expect(keyStoreFailureOf(err)?.cause).toBe("conflict");
    expect(await server.stored()).toBe(
      serializeKeyFile({ sharedSecret: SECRET_A }),
    );
  });

  test("write conflict: a second copy that read the same version is refused rather than rotating too", async () => {
    const server = connect();
    await server.seed(serializeKeyFile({ sharedSecret: SECRET_A }));
    const first = storeOn(server).store;
    const second = storeOn(server).store;
    await first.open();
    await second.open();

    await first.save({
      sharedSecret: SECRET_B,
      previousSharedSecret: SECRET_A,
    });
    const err = await failureOf(() =>
      second.save({ sharedSecret: SECRET_C, previousSharedSecret: SECRET_A }),
    );

    expect(err).toBeInstanceOf(KeyStoreWriteConflictError);
    expect(err.message).toBe(
      `${locationOf(server)} changed after this run read it (version 1), so ` +
        "another copy of this exchange may be running. Stop the other copy " +
        "of this exchange.",
    );
    expect(await server.stored()).toBe(
      serializeKeyFile({
        sharedSecret: SECRET_B,
        previousSharedSecret: SECRET_A,
      }),
    );
  });

  test("write conflict: another copy's rotation between the run's read and its save is refused, though the run read again", async () => {
    const server = connect();
    await server.seed(serializeKeyFile({ sharedSecret: SECRET_A }));
    const run = storeOn(server).store;
    const otherCopy = storeOn(server).store;
    await run.open();

    await otherCopy.open();
    await otherCopy.save({
      sharedSecret: SECRET_B,
      previousSharedSecret: SECRET_A,
    });
    // A read that writes nothing, as the pending-registration check makes.
    expect((await run.load())?.sharedSecret).toBe(SECRET_B);

    const err = await failureOf(() =>
      run.save({ sharedSecret: SECRET_C, previousSharedSecret: SECRET_A }),
    );
    expect(err).toBeInstanceOf(KeyStoreWriteConflictError);
    expect(err.message).toContain("changed after this run read it (version 1)");
    expect(await server.stored()).toBe(
      serializeKeyFile({
        sharedSecret: SECRET_B,
        previousSharedSecret: SECRET_A,
      }),
    );
  });

  test("write conflict: an exclusive write over a stored key is refused", async () => {
    const server = connect();
    await server.seed(serializeKeyFile({ sharedSecret: SECRET_A }));
    const err = await failureOf(() =>
      storeOn(server).store.save(
        { sharedSecret: SECRET_B },
        { exclusive: true },
      ),
    );
    expect(err).toBeInstanceOf(KeyStoreWriteConflictError);
    expect(err.message).toBe(`${locationOf(server)} already holds a key`);
  });

  test("write failure: the format check names no prefix and sends nothing", async () => {
    const server = connect();
    const { store } = storeOn(server);
    await store.open();
    const err = await failureOf(() =>
      store.save({ sharedSecret: "not-a-secret-value" }),
    );
    expect(err).toBeInstanceOf(UsageError);
    expect(err.message).not.toMatch(/^saveKeyFile/);
    expect(err.message).not.toContain("not-a-secret-value");
    expect(writeVersions(server)).toEqual([]);
  });

  test("token expiry: a write after the Vault token expired signs in again with the service account token read anew", async () => {
    const server = connect();
    await server.seed(serializeKeyFile({ sharedSecret: SECRET_A }));
    const { store, tokenReads } = storeOn(
      server,
      ROLE,
      server.serviceAccountTokens,
    );
    await store.open();

    await server.expireTokens();
    await store.save({
      sharedSecret: SECRET_B,
      previousSharedSecret: SECRET_A,
    });

    expect(await server.stored()).toBe(
      serializeKeyFile({
        sharedSecret: SECRET_B,
        previousSharedSecret: SECRET_A,
      }),
    );
    expect(tokenReads).toHaveLength(2);
    expect(logins(server).map((r) => (r.body as { jwt: string }).jwt)).toEqual([
      ...server.serviceAccountTokens,
    ]);
    // The refused write and its retry, both against the opening read's version.
    expect(writeVersions(server)).toEqual([1, 1]);
  });

  test("read failure: a refused sign-in and a malformed field are usage errors that name no credential", async () => {
    const server = connect();
    await server.seed(serializeKeyFile({ sharedSecret: SECRET_A }));

    const wrongRole = await failureOf(() =>
      storeOn(server, "other").store.load(),
    );
    expect(wrongRole).toBeInstanceOf(UsageError);
    expect(wrongRole.message).toContain("refused the sign-in for role other");
    expect(wrongRole.message).toMatch(
      /Check that the Vault role is bound to this pod's service account\.$/,
    );
    expect(keyStoreFailureOf(wrongRole)?.cause).toBe("sign-in");

    const malformed = connect();
    await malformed.seed('{"sharedSecret":"not-a-secret-value"}');
    const bad = await failureOf(() => storeOn(malformed).store.load());
    expect(bad).toBeInstanceOf(UsageError);
    expect(bad.message).not.toContain("not-a-secret-value");

    const sent = [
      server.serviceAccountTokens[0],
      malformed.serviceAccountTokens[0],
      ...clientTokensSent(malformed),
      SECRET_A,
    ];
    expect(clientTokensSent(malformed)).toHaveLength(1);
    for (const err of [wrongRole, bad])
      for (const value of sent) expect(err.message).not.toContain(value);
  });
}

describe("against the fake server", () => {
  vaultServerTests(() => fakeVault());
});

describeAgainstOpenBao(vaultServerTests);

const ADDRESS = "https://vault.example.org:8200";
const LOCATION = `the Vault secret secret/alcove/agency-b at ${ADDRESS}`;
const SERVICE_ACCOUNT_TOKEN = "eyJfake-service-account-token-for-tests";

const NOT_A_KEY_FILE =
  `the key stored in ${LOCATION} is not a key file this version of Alcove can ` +
  "read. Repair the key in the secret's key_file field (do not put an older " +
  "copy in its place). If you cannot, have the secret's current version " +
  "deleted in Vault, then run 'alcove exchange --invitation INVITATION' with " +
  "a new invitation from your partner, which writes the key to the secret.";

const NOT_JSON =
  `the key_file field of ${LOCATION} is not JSON. Store the key file's ` +
  "contents in the secret's key_file field, as key_file=@.alcove.key. If you " +
  "cannot, have the secret's current version deleted in Vault, then run " +
  "'alcove exchange --invitation INVITATION' with a new invitation from your " +
  "partner, which writes the key to the secret.";

test.each([
  ["a shared secret of the wrong form", { sharedSecret: `${SECRET_A}?` }],
  ["no shared secret", { expires: "2099-01-01T00:00:00.000Z" }],
  [
    "a malformed previous secret",
    { sharedSecret: SECRET_A, previousSharedSecret: SECRET_B.slice(0, 20) },
  ],
  ["a malformed expiry", { sharedSecret: SECRET_A, expires: SECRET_B }],
  ["text that is not JSON", `{"sharedSecret": ${SECRET_A}`],
  ["the key file's path, its @ left out,", ".alcove.key"],
])(
  "read failure: a stored key with %s is reported as a key file is, with nothing read from it",
  async (_what, stored) => {
    const server = fakeVault();
    server.seed(typeof stored === "string" ? stored : JSON.stringify(stored));
    const err = await failureOf(() => storeOn(server).store.load());
    expect(err).toBeInstanceOf(UsageError);
    expect(exitCodeForError(err)).toBe(64);
    const [cause, message] =
      typeof stored === "string"
        ? ["stored-key-not-json", NOT_JSON]
        : ["stored-key-malformed", NOT_A_KEY_FILE];
    expect(err.message).toBe(message);
    expect(err.cause).toBeUndefined();
    expect(keyStoreFailureOf(err)).toEqual({
      cause,
      happened: message.slice(0, message.search(/\. (Repair|Store)/)),
    });
    // Eight characters of either secret are a part of it.
    const shown = [
      renderFailureForOperator(err),
      inspect(err, { depth: null }),
    ].join("\n");
    for (const letter of ["A", "B"])
      expect(shown).not.toContain(letter.repeat(8));
  },
);

test.each([
  ["malformed", '{"sharedSecret":"not-a-secret-value"}'],
  ["not JSON", ".alcove.key"],
])(
  "a stored key found %s by a write during a run is to be repaired, not replaced by the older key file",
  async (_what, stored) => {
    const server = fakeVault();
    server.seed(serializeKeyFile({ sharedSecret: SECRET_A }));
    const { store } = storeOn(server);
    await store.open();
    server.seed(stored);
    const failure = await failureOf(() =>
      store.markRotationInFlight(SECRET_A, Date.now()),
    );
    const { message } = keyFileWriteFailure("rotation-mark", store, failure);
    expect(message).toContain(
      "repair the key in the secret's key_file field (do not put an older " +
        "copy in its place) and run the exchange again.",
    );
    expect(message).not.toContain("key_file=@");
    expect(message).not.toContain("not-a-secret-value");
  },
);

test("read failure: a stored key a newer Alcove wrote asks for that version alone", async () => {
  const server = fakeVault();
  server.seed(
    JSON.stringify({
      version: 99,
      sharedSecret: SECRET_A,
    }),
  );
  const err = await failureOf(() => storeOn(server).store.load());
  expect(err.message).toBe(
    `the key stored in ${LOCATION} was written by a newer version of Alcove, ` +
      "in a format this version cannot read. Run the newer version of Alcove " +
      "that wrote the key.",
  );
  expect(keyStoreFailureOf(err)?.cause).toBe("stored-key-newer");
});

test("write failure: a refused write is an error naming the status and its step, never the key", async () => {
  const server = fakeVault();
  server.seed(serializeKeyFile({ sharedSecret: SECRET_A }));
  const { store } = storeOn(server);
  await store.open();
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
    `could not write ${LOCATION} (Vault answered HTTP 500). Check the ` +
      "key_store address, mount and path.",
  );

  // Denied on the token the run holds, then on a new sign-in's.
  const denial = {
    status: 403,
    body: { errors: ["1 error occurred:\n\t* permission denied\n\n"] },
  };
  server.failNext(
    denial,
    {
      status: 200,
      body: { auth: { client_token: "fake-vault-client-token" } },
    },
    denial,
  );
  const denied = await failureOf(() => store.save({ sharedSecret: SECRET_B }));
  expect(denied.message).toBe(
    `could not write ${LOCATION} (Vault answered HTTP 403: 1 error ` +
      "occurred: * permission denied). Check that the Vault policy grants " +
      "read and update on the secret (and create to store its first key).",
  );
  expect(keyStoreFailureOf(denied)?.cause).toBe("policy");
  expect(server.stored()).toBe(serializeKeyFile({ sharedSecret: SECRET_A }));
});

test("write failure: a write before any read is an internal fault", async () => {
  const err = await failureOf(() =>
    storeOn(fakeVault()).store.save({ sharedSecret: SECRET_A }),
  );
  expect(err.name).toBe("InternalConsistencyError");
});

test("token expiry: a 403 on a fresh sign-in's token is not retried", async () => {
  const server = fakeVault();
  server.seed(serializeKeyFile({ sharedSecret: SECRET_A }));
  const { store } = storeOn(server);
  server.failNext(
    {
      status: 200,
      body: { auth: { client_token: "fake-vault-client-token" } },
    },
    { status: 403, body: { errors: ["permission denied"] } },
  );
  const err = await failureOf(() => store.load());
  expect(err.message).toContain("Check that the Vault policy grants");
  expect(logins(server)).toHaveLength(1);
});

test("read failure: a denied read is a usage error that names no credential", async () => {
  const server = fakeVault();
  server.seed(serializeKeyFile({ sharedSecret: SECRET_A }));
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
  for (const value of [
    SERVICE_ACCOUNT_TOKEN,
    "fake-vault-client-token",
    SECRET_A,
  ])
    expect(denied.message).not.toContain(value);
});

test("read failure: Vault's text is checked for a sent value before it is shortened", async () => {
  // A service account token long enough that only its start falls inside the
  // part of Vault's text a message repeats.
  const longToken = `eyJ${"x".repeat(400)}`;
  const server = fakeVault();
  server.failNext({
    status: 400,
    body: { errors: [`${"y".repeat(150)} invalid jwt ${longToken}`] },
  });
  const err = await failureOf(() =>
    storeOn(server, ROLE, [longToken]).store.load(),
  );
  expect(err.message).toContain("(Vault answered HTTP 400)");
  expect(err.message).not.toContain("eyJxxxx");
});

function storeFailingWith(fetchFn: typeof fetch) {
  return vaultKeyStore(
    {
      backend: "vault",
      address: ADDRESS,
      path: "alcove/agency-b",
      auth: { method: "kubernetes", role: ROLE },
    },
    { fetch: fetchFn, readServiceAccountToken: () => SERVICE_ACCOUNT_TOKEN },
  );
}

const UNREACHABLE_STEP =
  "Check the Vault address, and that this pod can reach it";
const TRUST_CA_STEP =
  "Trust the CA that signed Vault's certificate: name its certificate file " +
  "in the NODE_EXTRA_CA_CERTS environment variable";

test.each([
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "SELF_SIGNED_CERT_IN_CHAIN",
])(
  "read failure: a certificate no trusted CA signed (%s) names the CA step",
  async (code) => {
    const store = storeFailingWith(() =>
      Promise.reject(new TypeError("fetch failed", { cause: { code } })),
    );
    const err = await failureOf(() => store.load());
    expect(exitCodeForError(err)).toBe(69);
    expect(err.message).toBe(
      `could not reach Vault at ${ADDRESS}: fetch failed (${code}). ${TRUST_CA_STEP}.`,
    );
    expect(keyStoreFailureOf(err)?.cause).toBe("untrusted-certificate");
  },
);

test.each([
  ["a refused connection", "ECONNREFUSED"],
  ["a hostname the certificate does not name", "ERR_TLS_CERT_ALTNAME_INVALID"],
  ["an expired certificate", "CERT_HAS_EXPIRED"],
])(
  "read failure: %s is unreachable, with its system error code",
  async (_name, code) => {
    const store = storeFailingWith(() =>
      Promise.reject(new TypeError("fetch failed", { cause: { code } })),
    );
    const err = await failureOf(() => store.load());
    expect(exitCodeForError(err)).toBe(69);
    expect(err.message).toBe(
      `could not reach Vault at ${ADDRESS}: fetch failed (${code}). ${UNREACHABLE_STEP}.`,
    );
    expect(keyStoreFailureOf(err)?.cause).toBe("unreachable");
  },
);

test("read failure: a timeout is unreachable even where the abort carries a trust code", async () => {
  const timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValue(AbortSignal.abort());
  try {
    const store = storeFailingWith(() =>
      Promise.reject(
        new TypeError("fetch failed", {
          cause: { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" },
        }),
      ),
    );
    const err = await failureOf(() => store.load());
    expect(err.message).toBe(
      `could not reach Vault at ${ADDRESS}: no answer within 15 seconds. ${UNREACHABLE_STEP}.`,
    );
    expect(keyStoreFailureOf(err)?.cause).toBe("unreachable");
  } finally {
    timeout.mockRestore();
  }
});

test("a configuration's relative token reference it cannot read is named as written and as tried", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-vault-token-"));
  try {
    const store = configFileVaultKeyStore(
      {
        backend: "vault",
        address: "https://vault.example.org",
        path: "alcove/x",
        auth: {
          method: "kubernetes",
          role: ROLE,
          serviceAccountToken: "@../tokens/sa",
        },
      },
      path.join(dir, "alcove.yaml"),
    );
    const err = await failureOf(() => store.open());
    expect(err.message).toContain(
      `@../tokens/sa (${dir}${path.sep}../tokens/sa) in ` +
        "key_store.auth.service_account_token",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
