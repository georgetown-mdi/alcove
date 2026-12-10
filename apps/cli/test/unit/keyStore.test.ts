import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { serializeKeyFile } from "@alcove/core";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { keyFileWriteFailure } from "../../src/failureRemedy";
import { FileExistsError } from "../../src/fileUtils";
import {
  keyFileFromInvitation,
  rotationInFlightNotice,
  saveInvitedKeyToStore,
} from "../../src/keyFile";
import { fileKeyStore } from "../../src/keyStore";
import { vaultKeyStore } from "../../src/vaultKeyStore";
import { fakeVault } from "../fakeVault";

const SECRET_A = "A".repeat(42) + "A";
const SECRET_B = "B".repeat(42) + "A";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-key-store-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function seededVault() {
  const server = fakeVault();
  server.seed(serializeKeyFile({ sharedSecret: SECRET_A }));
  const store = vaultKeyStore(
    {
      backend: "vault",
      address: "https://vault.example.org:8200",
      path: "alcove/agency-b",
      auth: { method: "kubernetes", role: "alcove-agency-b" },
    },
    { fetch: server.fetch, readServiceAccountToken: () => "eyJfake-for-tests" },
  );
  return { server, store };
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
  test("--invitation refuses a store that already holds a key, before decoding", async () => {
    const { store } = seededVault();
    await expect(
      keyFileFromInvitation("not-decoded", path.join(dir, "unused"), store),
    ).rejects.toThrow(
      /^--invitation cannot provision the Vault secret secret\/alcove\/agency-b at https:\/\/vault\.example\.org:8200 because it already holds a key\./,
    );
  });

  test("an invitation's key written exclusively is refused where one was stored first", async () => {
    const { store } = seededVault();
    await expect(
      saveInvitedKeyToStore(store, { sharedSecret: SECRET_B }),
    ).rejects.toThrow(/because it already holds a key/);
  });

  test("a failed write is reported as the key file's is, in the key store's words", () => {
    const { store } = seededVault();
    for (const kind of [
      "rotation-mark",
      "first-store",
      "responder-store",
      "previous-drop",
    ] as const) {
      const fromStore = keyFileWriteFailure(kind, store, "denied");
      expect(fromStore.message).toContain(store.location);
      expect(fromStore.message).not.toMatch(/key file/);
      expect(fromStore.message.toLowerCase()).toContain(
        "the key store's address, its sign-in, or its access policy",
      );
    }
    expect(keyFileWriteFailure("first-store", store, "denied").message).toBe(
      "authentication succeeded, but the next shared secret could not be " +
        `saved to ${store.location}: denied Your partner did not save it. ` +
        "Fix the key store's address, its sign-in, or its access policy (a " +
        "write that another copy of this exchange changed first is refused: " +
        "stop that copy), then run the same command again; if " +
        "authentication fails on that run, ask your partner for a new " +
        "invitation.",
    );
  });

  test("an earlier run's marker is stated against the store", () => {
    const { store } = seededVault();
    const notice = rotationInFlightNotice(store, "2026-01-02T00:00:00.000Z");
    expect(notice).toMatch(
      /^Your key store, the Vault secret secret\/alcove\/agency-b at https:\/\/vault\.example\.org:8200, records a key exchange that began at 2026-01-02T00:00:00\.000Z/,
    );
    expect(notice).not.toMatch(/key file/);
  });
});
