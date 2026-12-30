import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { serializeKeyFile } from "@alcove/session/keyFile";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { UsageError } from "@alcove/errors/errors";
import { deriveHistoryVerifier } from "@alcove/session/rotationHistory";
import { FileExistsError } from "@alcove/party-files/fileUtils";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { keyFileWriteFailure } from "../../src/failureRemedy";
import {
  invitedKeyContents,
  keyFileFromInvitation,
  rotationInFlightNotice,
} from "../../src/keyFile";
import { fileKeyStore, type KeyStore } from "../../src/keyStore";
import { keyStoreFailureOf } from "../../src/keyStoreWords";
import { exitCodeForError } from "../../src/util/exit";
import { vaultKeyStore } from "../../src/vaultKeyStore";
import { fakeVault, type FakeVault } from "../fakeVault";

const SECRET_A = "A".repeat(42) + "A";
const SECRET_B = "B".repeat(42) + "A";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-key-store-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** An encoded invitation holding `sharedSecret`, valid for an hour. */
function invitationOf(sharedSecret: string): Promise<string> {
  return encodeInvitation({
    version: "1",
    linkageTerms: getDefaultLinkageTerms("Inviter Org"),
    sharedSecret,
    expires: new Date(Date.now() + 3_600_000).toISOString(),
  });
}

/** The writes to the secret `server` has been sent so far. */
function writeCount(server: FakeVault): number {
  return server.requests.filter(
    (request) => request.method !== "GET" && request.path.includes("/data/"),
  ).length;
}

/** A store over a fake server holding a seeded key; `cutOff` makes it unreachable. */
function seededVault() {
  const server = fakeVault();
  server.seed(serializeKeyFile({ sharedSecret: SECRET_A }));
  let reachable = true;
  const store = vaultKeyStore(
    {
      backend: "vault",
      address: "https://vault.example.org:8200",
      path: "alcove/agency-b",
      auth: { method: "kubernetes", role: "alcove-agency-b" },
    },
    {
      fetch: (input, init) =>
        reachable
          ? server.fetch(input, init)
          : Promise.reject(new TypeError("fetch failed")),
      readServiceAccountToken: () => "eyJfake-for-tests",
    },
  );
  return {
    server,
    store,
    cutOff: () => {
      reachable = false;
    },
  };
}

describe("the key file behind the key store interface", () => {
  test("read: a missing file holds no key, and a saved one reads back", async () => {
    const keyPath = path.join(dir, ".alcove.key");
    const store = fileKeyStore(keyPath);
    expect(store.kind).toBe("file");
    expect(store.location).toBe(keyPath);
    expect(await store.load()).toBeUndefined();
    await store.save({ sharedSecret: SECRET_A });
    expect(await store.load()).toEqual({ sharedSecret: SECRET_A });
  });

  test("write: each update rewrites the file only over the secret the run holds", async () => {
    const store = fileKeyStore(path.join(dir, ".alcove.key"));
    await store.save({
      sharedSecret: SECRET_B,
      previousSharedSecret: SECRET_A,
    });
    await store.markRotationInFlight(SECRET_A, Date.now());
    expect(await store.load()).toEqual({
      sharedSecret: SECRET_B,
      previousSharedSecret: SECRET_A,
    });
    await store.dropPreviousSecret(SECRET_B);
    expect(await store.load()).toEqual({ sharedSecret: SECRET_B });
  });

  test("write conflict: an exclusive save over an existing file is refused", async () => {
    const store = fileKeyStore(path.join(dir, ".alcove.key"));
    await store.save({ sharedSecret: SECRET_A });
    await expect(
      store.save({ sharedSecret: SECRET_B }, { exclusive: true }),
    ).rejects.toBeInstanceOf(FileExistsError);
    expect(await store.load()).toEqual({ sharedSecret: SECRET_A });
  });

  test("write failure: a save under a path that is not a directory rejects", async () => {
    const blocker = path.join(dir, "not-a-directory");
    fs.writeFileSync(blocker, "");
    const store = fileKeyStore(path.join(blocker, ".alcove.key"));
    await expect(store.save({ sharedSecret: SECRET_A })).rejects.toThrow();
  });
});

describe("a key store other than the key file", () => {
  test("--invitation refuses a store holding a key that records no invitation", async () => {
    const { server, store } = seededVault();
    await store.open();
    const writesBefore = writeCount(server);
    await expect(
      keyFileFromInvitation(await invitationOf(SECRET_B), store),
    ).rejects.toThrow(
      /^--invitation wrote nothing: the Vault secret secret\/alcove\/agency-b at https:\/\/vault\.example\.org:8200 holds a key that does not record which invitation it came from, so this run cannot tell/,
    );
    expect(writeCount(server)).toBe(writesBefore);
  });

  test("--invitation runs from a stored key that records no invitation but holds the invitation's secret, and writes nothing", async () => {
    const { server, store } = seededVault();
    await store.open();
    const writesBefore = writeCount(server);
    expect(
      await keyFileFromInvitation(await invitationOf(SECRET_A), store),
    ).toEqual({ kind: "stored" });
    expect(writeCount(server)).toBe(writesBefore);
  });

  test("--invitation runs from a stored key from the same invitation, after a rotation, and writes nothing", async () => {
    const { server, store } = seededVault();
    const invitation = await invitationOf(SECRET_A);
    server.seed(
      serializeKeyFile({
        sharedSecret: SECRET_B,
        rotationHistory: [{ verifier: await deriveHistoryVerifier(SECRET_A) }],
        invitationVerifier: await deriveHistoryVerifier(SECRET_A),
      }),
    );
    await store.open();
    const writesBefore = writeCount(server);
    expect(await keyFileFromInvitation(invitation, store)).toEqual({
      kind: "stored",
    });
    expect(writeCount(server)).toBe(writesBefore);
  });

  test("--invitation refuses a stored key from a different invitation", async () => {
    const { server, store } = seededVault();
    server.seed(serializeKeyFile(await invitedKeyContents(SECRET_B)));
    await store.open();
    const writesBefore = writeCount(server);
    await expect(
      keyFileFromInvitation(await invitationOf(SECRET_A), store),
    ).rejects.toThrow(
      "holds a key from a different invitation. To replace that key with " +
        "this invitation's, run 'alcove accept' with this invitation.",
    );
    expect(writeCount(server)).toBe(writesBefore);
  });

  test("--invitation over a stored key that is malformed exits 64, naming the secret and no value, and writes nothing", async () => {
    const { server, store } = seededVault();
    server.seed(
      JSON.stringify({ sharedSecret: SECRET_A, expires: "not a date" }),
    );
    const writesBefore = writeCount(server);
    const refusal = await keyFileFromInvitation(
      await invitationOf(SECRET_B),
      store,
    ).catch((err: unknown) => err);
    expect(refusal).toBeInstanceOf(UsageError);
    expect(exitCodeForError(refusal)).toBe(64);
    expect((refusal as Error).message).toContain(store.location);
    expect((refusal as Error).message).not.toContain(SECRET_A);
    expect(writeCount(server)).toBe(writesBefore);
  });

  test("--invitation keeps the class of a failure to reach the server, and writes nothing", async () => {
    const { server, store, cutOff } = seededVault();
    cutOff();
    const writesBefore = writeCount(server);
    const failure = await keyFileFromInvitation(
      await invitationOf(SECRET_B),
      store,
    ).catch((err: unknown) => err);
    expect(failure).not.toBeInstanceOf(UsageError);
    expect(keyStoreFailureOf(failure)?.cause).toBe("unreachable");
    expect(exitCodeForError(failure)).toBe(69);
    expect(writeCount(server)).toBe(writesBefore);
  });

  test("an invitation's key written exclusively is refused where one was stored first", async () => {
    const { store } = seededVault();
    await expect(store.saveInvited({ sharedSecret: SECRET_B })).rejects.toThrow(
      /holds a key saved after this run found it empty\. Run the same command again\.$/,
    );
  });

  test("a failed write states its cause's one step, in the store's words", async () => {
    const steps = {
      conflict: "Stop the other copy of this exchange",
      "sign-in":
        "Check that the Vault role is bound to this pod's service account",
      policy:
        "Check that the Vault policy grants read and update on the secret " +
        "(and create to store its first key)",
      unreachable: "Check the Vault address, and that this pod can reach it",
    };
    const failures: Record<keyof typeof steps, Error> = {
      conflict: await saveFailure(({ server }) =>
        server.seed(serializeKeyFile({ sharedSecret: SECRET_B })),
      ),
      "sign-in": await saveFailure(({ server }) => {
        server.expireTokens();
        server.failNext(
          { status: 403, body: { errors: ["permission denied"] } },
          { status: 400, body: { errors: ["invalid role name"] } },
        );
      }),
      policy: await saveFailure(({ server }) => {
        const denial = { status: 403, body: { errors: ["permission denied"] } };
        server.failNext(
          denial,
          { status: 200, body: { auth: { client_token: "renewed" } } },
          denial,
        );
      }),
      unreachable: await saveFailure(({ cutOff }) => cutOff()),
    };
    for (const cause of Object.keys(steps) as Array<keyof typeof steps>) {
      const err = keyFileWriteFailure(
        "first-store",
        vaultStore,
        failures[cause],
      );
      expect(err.message).toContain(`${steps[cause]}, then run the same`);
      for (const other of Object.values(steps))
        if (other !== steps[cause]) expect(err.message).not.toContain(other);
      expect(err.message).not.toMatch(/key file/);
      expect(err.message).toContain(vaultStore.location);
    }
    expect(
      keyFileWriteFailure("rotation-mark", vaultStore, failures.policy).message,
    ).toBe(
      "the key exchange did not start because it could not be recorded in " +
        `${vaultStore.location}: could not write ${vaultStore.location} ` +
        "(Vault answered HTTP 403: permission denied) The shared secret is " +
        "unchanged, though the Vault secret may still record this attempt; " +
        "check that the Vault policy grants read and update on the secret " +
        "(and create to store its first key) and run the exchange again.",
    );
  });

  test("an earlier run's marker is stated against the store", () => {
    const { store } = seededVault();
    const notice = rotationInFlightNotice(store, "2026-01-02T00:00:00.000Z");
    expect(notice).toMatch(
      /^The Vault secret secret\/alcove\/agency-b at https:\/\/vault\.example\.org:8200 records a key exchange that began at 2026-01-02T00:00:00\.000Z/,
    );
    expect(notice).not.toMatch(/key file/);
  });
});

let vaultStore: KeyStore;

/**
 * The failure of a save on a store opened over a seeded secret, after
 * `between` acts on the server.
 */
async function saveFailure(
  between: (vault: { server: FakeVault; cutOff: () => void }) => void,
): Promise<Error> {
  const { server, store, cutOff } = seededVault();
  vaultStore = store;
  await store.open();
  between({ server, cutOff });
  try {
    await store.save({
      sharedSecret: SECRET_B,
      previousSharedSecret: SECRET_A,
    });
  } catch (err) {
    return err as Error;
  }
  throw new Error("expected the save to fail");
}
