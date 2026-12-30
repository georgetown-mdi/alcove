import { createHash } from "node:crypto";
import { createRequire } from "node:module";

import { afterEach, describe, expect, test, vi } from "vitest";
import { mulberry32 } from "@alcove/testkit/mulberry32";

import { bcryptPbkdf } from "@psi/transport/browserSsh/bcryptPbkdf";
import { bcryptPbkdfInWorker } from "@psi/workers/bcryptPbkdfWorkerClient";
import { md5 } from "@psi/transport/browserSsh/keyFileCiphers";

// The package ships no types.
const reference = createRequire(import.meta.url)("bcrypt-pbkdf") as {
  pbkdf: (
    passphrase: Uint8Array,
    passphraseLength: number,
    salt: Uint8Array,
    saltLength: number,
    derived: Uint8Array,
    derivedLength: number,
    rounds: number,
  ) => number;
};

function referenceKey(
  passphrase: Uint8Array,
  salt: Uint8Array,
  rounds: number,
  length: number,
): Uint8Array {
  const derived = new Uint8Array(length);
  const status = reference.pbkdf(
    passphrase,
    passphrase.length,
    salt,
    salt.length,
    derived,
    length,
    rounds,
  );
  expect(status).toBe(0);
  return derived;
}

describe("bcryptPbkdf", () => {
  test.each([1, 16, 100])(
    "derives what bcrypt-pbkdf does from a fixed input over %i rounds",
    async (rounds) => {
      const passphrase = new TextEncoder().encode("example passphrase");
      const salt = Uint8Array.from({ length: 16 }, (_, i) => i);
      expect(
        await bcryptPbkdf({ passphrase, salt, rounds, length: 48 }),
      ).toEqual(referenceKey(passphrase, salt, rounds, 48));
    },
    30_000,
  );

  test("derives what bcrypt-pbkdf does from random inputs", async () => {
    const random = mulberry32(0x5e1f);
    const below = (bound: number) => Math.floor(random() * bound);
    const bytes = (length: number) =>
      Uint8Array.from({ length }, () => below(256));
    for (let i = 0; i < 24; i += 1) {
      const passphrase = bytes(1 + below(90));
      const salt = bytes(1 + below(40));
      const rounds = 1 + below(6);
      const length = 1 + below(100);
      expect(await bcryptPbkdf({ passphrase, salt, rounds, length })).toEqual(
        referenceKey(passphrase, salt, rounds, length),
      );
    }
  }, 30_000);
});

test("md5 gives node:crypto's digest at every length around its block", () => {
  for (let length = 0; length <= 130; length += 1) {
    const input = Uint8Array.from({ length }, (_, i) => (i * 7) & 255);
    expect(Buffer.from(md5(input))).toEqual(
      createHash("md5").update(input).digest(),
    );
  }
});

describe("bcryptPbkdfInWorker", () => {
  afterEach(() => vi.unstubAllGlobals());

  test.each([
    ["the worker fails to load", "onerror", {}],
    ["its reply does not arrive whole", "onmessageerror", {}],
    ["the derivation fails", "onmessage", { data: null }],
  ] as const)("rejects and ends the worker where %s", async (_, on, event) => {
    const terminate = vi.fn();
    vi.stubGlobal(
      "Worker",
      class {
        onerror?: (event: unknown) => void;
        onmessageerror?: (event: unknown) => void;
        onmessage?: (event: unknown) => void;
        terminate = terminate;
        postMessage() {
          queueMicrotask(() => this[on]?.(event));
        }
      },
    );
    await expect(
      bcryptPbkdfInWorker({
        passphrase: new Uint8Array(1),
        salt: new Uint8Array(1),
        rounds: 1,
        length: 1,
      }),
    ).rejects.toThrow("Reload the page and choose the file again.");
    expect(terminate).toHaveBeenCalledOnce();
  });
});
