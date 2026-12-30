import { createPublicKey, verify } from "node:crypto";

import { afterEach, describe, expect, test, vi } from "vitest";
import { mulberry32 } from "@alcove/testkit/mulberry32";

import {
  BrowserSshKeyFileError,
  BrowserSshVerifyOnlyError,
} from "@psi/transport/browserSsh/browserSshErrors";
import { Buffer, SshDataReader } from "@psi/transport/browserSsh/sshLibrary";
import {
  DER,
  DerReader,
  derElement,
  derObjectIdentifier,
  derUnsignedInteger,
} from "@psi/transport/browserSsh/keyMaterialBytes";
import {
  KEY_FILE_MAX_BCRYPT_ROUNDS,
  KEY_FILE_MAX_BYTES,
  readSshKeyFile,
} from "@psi/transport/browserSsh/sshKeyFile";
import {
  createBrowserSshConfiguration,
  signInWithRsaSha256,
} from "@psi/transport/browserSsh/sshSessionConfiguration";
import { BcryptWorkerFailedError } from "@psi/workers/bcryptPbkdfWorkerClient";
import { KEY_FILE_MAX_PBKDF2_ITERATIONS } from "@psi/transport/browserSsh/keyFileCiphers";
import { KeyFileKeyPair } from "@psi/transport/browserSsh/keyFileKeyPair";
import { bcryptPbkdf } from "@psi/transport/browserSsh/bcryptPbkdf";

import {
  KEY_FILE_KIND_NAMES,
  READABLE_KEY_FILES,
  pemBytes,
  pemOf,
  refusedKeyFiles,
  withBcryptRounds,
  withPemBytes,
} from "../../../sshKeyFileCases";
import {
  makeSshKeyFile,
  sshKeyFileToolsAvailable,
} from "../../../devServer/sshKeyFiles";
import { KEY_FILE_PASSPHRASE } from "../../../sshKeyFilePassphrase";

import type {
  SshKeyFile,
  SshKeyFileSpec,
} from "../../../devServer/sshKeyFiles";
import type { ReadSshKeyFileOptions } from "@psi/transport/browserSsh/sshKeyFile";

// Without the tools these skip, and the run's prerequisite gate
// (test/requireTestPrerequisites.ts) names them, failing the run in CI.
const toolTest = test.skipIf(!sshKeyFileToolsAvailable());

/** Derive in this process, taking the passphrase's buffer as the worker does. */
const deriveBcryptKey: NonNullable<ReadSshKeyFileOptions["deriveBcryptKey"]> = (
  request,
) =>
  bcryptPbkdf(
    structuredClone(request, { transfer: [request.passphrase.buffer] }),
  );

function read(text: string, passphrase?: string): Promise<KeyFileKeyPair> {
  return readSshKeyFile(new Blob([text]), {
    deriveBcryptKey,
    ...(passphrase !== undefined && { passphrase }),
  });
}

function blobOf(file: SshKeyFile): string {
  return file.publicLine.split(" ")[1];
}

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

async function refusalOf(
  reading: Promise<unknown>,
): Promise<BrowserSshKeyFileError> {
  const error = await reading.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(BrowserSshKeyFileError);
  return error as BrowserSshKeyFileError;
}

afterEach(() => vi.restoreAllMocks());

const pkcs8 = ["pkcs8", "-topk8"];

toolTest.for(READABLE_KEY_FILES)("reads %s", async ([, spec]) => {
  const file = makeSshKeyFile(spec);
  const key = await read(file.text, spec.encrypted ? KEY_FILE_PASSPHRASE : "");
  expect(key.kind).toBe(spec.kind);
  expect(base64(key.publicKeyBlob)).toBe(blobOf(file));
  const held = [key.privateKey, key.rsaSha256Key].filter(
    (privateKey) => privateKey !== undefined,
  );
  expect(held).toHaveLength(spec.kind === "rsa" ? 2 : 1);
  for (const privateKey of held) {
    expect(privateKey.extractable).toBe(false);
    for (const format of ["pkcs8", "jwk"] as const)
      await expect(
        crypto.subtle.exportKey(format, privateKey),
      ).rejects.toThrow();
  }
});

/** The public key of an SSH blob, for `node:crypto` to verify with. */
function verifyingKey({ kind, publicKeyBlob }: KeyFileKeyPair) {
  const reader = new SshDataReader(Buffer.from(publicKeyBlob));
  const field = () => Buffer.from(reader.readBinary());
  const url = (bytes: Uint8Array) =>
    globalThis.Buffer.from(bytes).toString("base64url");
  field();
  if (kind === "ed25519")
    return { kty: "OKP", crv: "Ed25519", x: url(field()) };
  if (kind === "rsa") {
    const e = url(field());
    return { kty: "RSA", e, n: url(field()) };
  }
  field();
  const point = field().subarray(1);
  return {
    kty: "EC",
    crv: `P-${kind.slice("ecdsa-p".length)}`,
    x: url(point.subarray(0, point.length / 2)),
    y: url(point.subarray(point.length / 2)),
  };
}

describe("signing", () => {
  toolTest.for([
    ["ed25519", "ssh-ed25519", null],
    ["rsa", "rsa-sha2-512", "sha512"],
    ["rsa", "rsa-sha2-256", "sha256"],
    ["ecdsa-p256", "ecdsa-sha2-nistp256", "sha256"],
    ["ecdsa-p384", "ecdsa-sha2-nistp384", "sha384"],
    ["ecdsa-p521", "ecdsa-sha2-nistp521", "sha512"],
  ] as const)(
    "%s signs as %s, the algorithm the session picks for it",
    async ([kind, name, hash]) => {
      const key = await read(makeSshKeyFile({ kind }).text);
      const config = createBrowserSshConfiguration();
      if (name === "rsa-sha2-256") signInWithRsaSha256(config);
      const algorithm = config.publicKeyAlgorithms.find(
        (entry) => entry?.keyAlgorithmName === key.keyAlgorithmName,
      );
      expect(algorithm?.name).toBe(name);
      const data = Buffer.from("example session data");
      const signature = await algorithm!.createSigner(key).sign(data);
      const publicKey = createPublicKey({
        key: verifyingKey(key),
        format: "jwk",
      });
      const isEcdsa = kind.startsWith("ecdsa");
      let raw: Uint8Array = signature;
      if (isEcdsa) {
        // `mpint r`, `mpint s`, for node:crypto as a DER sequence of the two.
        const reader = new SshDataReader(signature);
        const [r, s] = [reader.readBinary(), reader.readBinary()];
        raw = derElement(
          DER.sequence,
          derElement(DER.integer, r),
          derElement(DER.integer, s),
        );
      }
      expect(verify(hash, data, publicKey, raw)).toBe(true);
    },
  );

  test("moving rsa-sha2-256 ahead leaves every other entry in its place", () => {
    const config = createBrowserSshConfiguration();
    signInWithRsaSha256(config);
    expect(config.publicKeyAlgorithms.map((entry) => entry?.name)).toEqual([
      "ssh-ed25519",
      "ecdsa-sha2-nistp256",
      "ecdsa-sha2-nistp384",
      "ecdsa-sha2-nistp521",
      "rsa-sha2-256",
      "rsa-sha2-512",
    ]);
  });

  toolTest("only the two RSA entries sign with an RSA key", async () => {
    const key = await read(makeSshKeyFile({ kind: "rsa" }).text);
    const algorithms = createBrowserSshConfiguration().publicKeyAlgorithms;
    const signing = algorithms.filter((algorithm) => {
      try {
        return algorithm?.createSigner(key) !== undefined;
      } catch {
        return false;
      }
    });
    expect(signing.map((algorithm) => algorithm?.name)).toEqual([
      "rsa-sha2-512",
      "rsa-sha2-256",
    ]);
    await expect(key.sign(new Uint8Array(1), "ssh-ed25519")).rejects.toThrow(
      BrowserSshVerifyOnlyError,
    );
  });

  test("an RSA key pair takes its two imports, each for its own hash", async () => {
    const imported = async (hash: string, extractable = false) =>
      (
        await crypto.subtle.generateKey(
          {
            name: "RSASSA-PKCS1-v1_5",
            modulusLength: 2048,
            publicExponent: new Uint8Array([1, 0, 1]),
            hash,
          },
          extractable,
          ["sign", "verify"],
        )
      ).privateKey;
    const [sha512, sha256] = [
      await imported("SHA-512"),
      await imported("SHA-256"),
    ];
    const blob = new Uint8Array(1);
    const pair = (privateKey: CryptoKey, second?: CryptoKey) => () =>
      new KeyFileKeyPair("rsa", privateKey, blob, second);
    expect(pair(sha512, sha256)).not.toThrow();
    expect(pair(sha512)).toThrow("not of the kind");
    expect(pair(sha256, sha512)).toThrow("not of the kind");
    expect(pair(sha512, sha512)).toThrow("not of the kind");
    expect(pair(sha512, await imported("SHA-256", true))).toThrow(
      "must not be extractable",
    );
    const { privateKey } = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign", "verify"],
    );
    expect(
      () => new KeyFileKeyPair("ecdsa-p256", privateKey, blob, sha256),
    ).toThrow("not of the kind");
  });

  test("a key pair takes no extractable key and none of another kind", async () => {
    const { privateKey } = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    );
    const blob = new Uint8Array(1);
    expect(() => new KeyFileKeyPair("ecdsa-p256", privateKey, blob)).toThrow(
      "must not be extractable",
    );
    const other = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign", "verify"],
    );
    expect(
      () => new KeyFileKeyPair("ecdsa-p384", other.privateKey, blob),
    ).toThrow("not of the kind");
  });
});

describe("refusals", () => {
  toolTest(
    "each refusal has a file, a typed error and a next step",
    async () => {
      const nextStep = {
        "too-large": "Choose the private key file",
        "not-a-key-file": "Choose the private key file",
        "public-key-file": "without .pub",
        "putty-file": "Export OpenSSH key",
        "unsupported-kind": "Choose a key file of another kind",
        "unsupported-cipher": "protected with ChaCha20-Poly1305,",
        "too-many-rounds": "Ask whoever gave you the file for one",
        "passphrase-needed": "choose Open key file",
        "passphrase-wrong": "enter it again",
        "not-imported": "Try another browser, or ask whoever gave you the file",
        damaged: "another copy",
      };
      const refused = await refusedKeyFiles(makeSshKeyFile);
      for (const [refusal, { text, passphrase }] of Object.entries(refused)) {
        const error = await refusalOf(read(text, passphrase));
        expect(error.refusal).toBe(refusal);
        expect(error.message).toContain(
          nextStep[refusal as keyof typeof nextStep],
        );
      }
    },
  );

  toolTest.for([
    ["ecdsa-p256", 1],
    ["ed25519", 1],
    ["rsa", 1],
    ["rsa", 2],
  ] as const)(
    "a whole %s file whose import %i WebCrypto refuses is not called damaged, and keeps the cause",
    async ([kind, refusedImport]) => {
      const { text } = makeSshKeyFile({ kind });
      const importKey = crypto.subtle.importKey.bind(crypto.subtle) as (
        ...args: Array<unknown>
      ) => Promise<CryptoKey>;
      const cause = new DOMException("no reason", "DataError");
      let imports = 0;
      vi.spyOn(crypto.subtle, "importKey").mockImplementation((...args) => {
        imports += 1;
        return imports === refusedImport
          ? Promise.reject(cause)
          : importKey(...args);
      });
      const error = await refusalOf(read(text));
      expect(error.refusal).toBe("not-imported");
      expect(error.message).toBe(
        "This browser could not use the key in this file, which may be " +
          "damaged. Try another browser, or ask whoever gave you the file.",
      );
      expect(error.cause).toBe(cause);
    },
  );

  toolTest.for([
    ["3DES", { encrypted: true, openssl: [...pkcs8, "-v2", "des3"] }],
    ["scrypt", { encrypted: true, openssl: [...pkcs8, "-scrypt"] }],
    [
      "SHA-1 and 3DES",
      { encrypted: true, openssl: [...pkcs8, "-v1", "PBE-SHA1-3DES"] },
    ],
    ["3DES", { encrypted: true, openssl: ["ec", "-des3"] }],
    ["3DES", { encrypted: true, keygen: ["-Z", "3des-cbc"] }],
    ["AES-192", { encrypted: true, keygen: ["-Z", "aes192-ctr"] }],
    ["AES-192", { encrypted: true, openssl: [...pkcs8, "-v2", "aes192"] }],
    ["AES-192", { encrypted: true, openssl: ["ec", "-aes192"] }],
  ] as Array<[string, Omit<SshKeyFileSpec, "kind">]>)(
    "names %s, and says ssh-keygen -p writes the file again",
    async ([name, spec]) => {
      const file = makeSshKeyFile({ kind: "ecdsa-p256", ...spec });
      const error = await refusalOf(read(file.text, KEY_FILE_PASSPHRASE));
      expect(error.refusal).toBe("unsupported-cipher");
      expect(error.message).toContain(`protected with ${name},`);
      expect(error.message).toContain("ssh-keygen -p");
    },
  );

  test.each([
    ["1.2.840.10040.4.1", undefined, "DSA"],
    ["1.3.101.113", undefined, "Ed448"],
    ["1.2.840.10045.2.1", "1.3.132.0.10", "ECDSA secp256k1"],
    ["1.3.101.110", undefined, "X25519"],
    ["1.2.840.10045.2.1", "1.3.132.0.33", "ECDSA P-224"],
  ])("names the kind of a PKCS#8 key of %s", async (oid, curve, name) => {
    const file = derElement(
      DER.sequence,
      derUnsignedInteger(new Uint8Array(0)),
      derElement(
        DER.sequence,
        derObjectIdentifier(oid),
        ...(curve === undefined ? [] : [derObjectIdentifier(curve)]),
      ),
      derElement(DER.octetString),
    );
    const error = await refusalOf(read(pemOf("PRIVATE KEY", file)));
    expect(error).toMatchObject({
      refusal: "unsupported-kind",
      algorithm: name,
    });
  });

  const GENERAL_KIND =
    "This file's key is of a kind this browser cannot sign in with.";
  const GENERAL_CIPHER =
    "This key file is protected with a cipher this browser cannot use.";

  toolTest("no message has a damaged Ed25519 file's private seed", async () => {
    const { text } = makeSshKeyFile({ kind: "ed25519", openssl: ["pkey"] });
    const bytes = pemBytes(text);
    // The algorithm's length and its identifier's, so that the identifier runs
    // over the seed to the file's end.
    bytes[6] = bytes.length - 7;
    bytes[8] = bytes.length - 9;
    const error = await refusalOf(read(withPemBytes(text, bytes)));
    expect(error).toMatchObject({ refusal: "unsupported-kind", algorithm: "" });
    expect(error.message.startsWith(GENERAL_KIND)).toBe(true);
  });

  /** `text` with the bytes `from` in its PEM block changed to `to`. */
  const withBytes = (text: string, from: Uint8Array, to: Uint8Array) => {
    const bytes = pemBytes(text);
    const at = Buffer.from(bytes).indexOf(Buffer.from(from));
    expect(at).toBeGreaterThan(-1);
    bytes.set(to, at);
    return withPemBytes(text, bytes);
  };
  const ascii = (text: string) => new TextEncoder().encode(text);
  const inOpenSsh = (from: string, to: string) => (text: string) =>
    withBytes(text, ascii(from), ascii(to));
  const inDer = (from: string, to: string) => (text: string) =>
    withBytes(text, derObjectIdentifier(from), derObjectIdentifier(to));

  toolTest.for([
    ["OpenSSH kind", {}, inOpenSsh("ssh-ed", "xyz-ed"), GENERAL_KIND],
    [
      "OpenSSH cipher",
      { encrypted: true },
      inOpenSsh("aes", "xyz"),
      GENERAL_CIPHER,
    ],
    [
      "OpenSSH derivation",
      { encrypted: true },
      inOpenSsh("bcr", "xyz"),
      GENERAL_CIPHER,
    ],
    [
      "PEM label",
      {},
      (text: string) => text.replaceAll("OPENSSH PRIVATE", "XYZ PRIVATE"),
      GENERAL_KIND,
    ],
    [
      "DEK-Info cipher",
      { kind: "ecdsa-p256", encrypted: true, openssl: ["ec", "-aes256"] },
      (text: string) => text.replace("AES-256-CBC", "XYZ-256-CBC"),
      GENERAL_CIPHER,
    ],
    [
      "PKCS#8 kind",
      { openssl: ["pkey"] },
      inDer("1.3.101.112", "1.3.101.99"),
      GENERAL_KIND,
    ],
    [
      "curve",
      { kind: "ecdsa-p256", openssl: [...pkcs8, "-nocrypt"] },
      inDer("1.2.840.10045.3.1.7", "1.2.840.10045.3.1.99"),
      GENERAL_KIND,
    ],
    ...[
      ["scheme", "1.2.840.113549.1.5.13", "1.2.840.113549.1.5.99"],
      ["derivation", "1.2.840.113549.1.5.12", "1.2.840.113549.1.5.99"],
      ["hash", "1.2.840.113549.2.9", "1.2.840.113549.2.99"],
      ["cipher", "2.16.840.1.101.3.4.1.42", "2.16.840.1.101.3.4.1.99"],
    ].map(([part, from, to]) => [
      `PKCS#8 ${part}`,
      { encrypted: true, openssl: pkcs8 },
      inDer(from, to),
      GENERAL_CIPHER,
    ]),
  ] as Array<
    [string, Partial<SshKeyFileSpec>, (text: string) => string, string]
  >)(
    "an unknown %s is refused in general words",
    async ([, spec, change, words]) => {
      const { text } = makeSshKeyFile({ kind: "ed25519", ...spec });
      const error = await refusalOf(read(change(text), KEY_FILE_PASSPHRASE));
      expect(error.algorithm).toBe("");
      expect(error.message.startsWith(words)).toBe(true);
    },
  );

  toolTest("names a kind this browser's WebCrypto does not have", async () => {
    const { text } = makeSshKeyFile({ kind: "ecdsa-p521" });
    vi.spyOn(crypto.subtle, "importKey").mockRejectedValue(
      new DOMException("", "NotSupportedError"),
    );
    expect(await refusalOf(read(text))).toMatchObject({
      refusal: "unsupported-kind",
      algorithm: "ECDSA P-521",
    });
  });

  toolTest.for([
    ["OpenSSH", {}],
    ["PKCS#8", { openssl: pkcs8 }],
    ["PEM", { openssl: ["ec", "-aes128"] }],
  ] as const)(
    "tells a missing passphrase from a wrong one in an encrypted %s file",
    async ([, spec]) => {
      const { text } = makeSshKeyFile({
        kind: "ecdsa-p256",
        encrypted: true,
        ...spec,
      });
      expect((await refusalOf(read(text, ""))).refusal).toBe(
        "passphrase-needed",
      );
      expect((await refusalOf(read(text, "not it"))).refusal).toBe(
        "passphrase-wrong",
      );
    },
  );

  toolTest.for([
    ["none", {}],
    ...["aes256-cbc", "aes256-ctr", "aes256-gcm@openssh.com"].map((cipher) => [
      cipher,
      { encrypted: true, keygen: ["-Z", cipher, "-a", "1"] },
    ]),
  ] as Array<[string, Omit<SshKeyFileSpec, "kind">]>)(
    "refuses bytes after an OpenSSH section under %s",
    async ([, spec]) => {
      const { text } = makeSshKeyFile({ kind: "ed25519", ...spec });
      for (const count of [1, 16]) {
        const longer = withPemBytes(
          text,
          new Uint8Array([...pemBytes(text), ...new Uint8Array(count)]),
        );
        expect(
          (await refusalOf(read(longer, KEY_FILE_PASSPHRASE))).refusal,
        ).toBe("damaged");
      }
    },
  );

  toolTest.for(
    READABLE_KEY_FILES.filter(([, { kind, encrypted }]) =>
      ["ed25519", "ecdsa-p256", "rsa"].includes(kind) ? encrypted : false,
    ),
  )(
    "%s: a refusal by WebCrypto at any call is a typed one",
    async ([, spec]) => {
      const { text } = makeSshKeyFile(spec);
      // Derived ahead, since the worker's calls are not the reader's.
      let derived: Uint8Array<ArrayBuffer> | undefined;
      const reading = () =>
        readSshKeyFile(new Blob([text]), {
          passphrase: KEY_FILE_PASSPHRASE,
          deriveBcryptKey: async (request) => {
            derived ??= await bcryptPbkdf(request);
            return derived.slice();
          },
        });
      await reading();
      let calls = 0;
      let refusedCall = 0;
      const methods = [
        ...(["importKey", "exportKey", "encrypt"] as const),
        ...(["decrypt", "deriveBits"] as const),
      ];
      const subtle = crypto.subtle as unknown as Record<
        string,
        (...args: Array<unknown>) => Promise<unknown>
      >;
      for (const method of methods) {
        const original = subtle[method].bind(subtle);
        vi.spyOn(subtle, method).mockImplementation((...args) => {
          calls += 1;
          return calls === refusedCall
            ? Promise.reject(new DOMException("refused", "OperationError"))
            : original(...args);
        });
      }
      await reading();
      const total = calls;
      expect(total).toBeGreaterThan(2);
      for (refusedCall = 1; refusedCall <= total; refusedCall += 1) {
        calls = 0;
        const error = await refusalOf(reading());
        expect(error.message).not.toContain("refused");
      }
    },
  );

  toolTest("a worker that did not run is not a fault of the file", async () => {
    const { text } = (await refusedKeyFiles(makeSshKeyFile))[
      "passphrase-wrong"
    ];
    await expect(
      readSshKeyFile(new Blob([text]), {
        passphrase: KEY_FILE_PASSPHRASE,
        deriveBcryptKey: () => Promise.reject(new BcryptWorkerFailedError()),
      }),
    ).rejects.toBeInstanceOf(BcryptWorkerFailedError);
  });

  toolTest(
    "a worker the page cannot start is not a fault of the file",
    async () => {
      const { text } = makeSshKeyFile({ kind: "ed25519", encrypted: true });
      vi.stubGlobal(
        "Worker",
        class {
          constructor() {
            throw new DOMException("", "SecurityError");
          }
        },
      );
      try {
        const error = await readSshKeyFile(new Blob([text]), {
          passphrase: KEY_FILE_PASSPHRASE,
        }).catch((reason: unknown) => reason);
        expect(error).toBeInstanceOf(BcryptWorkerFailedError);
        expect(error).not.toBeInstanceOf(BrowserSshKeyFileError);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  test("an aborted read rejects with the signal's reason", async () => {
    const reason = new Error("stopped");
    await expect(
      readSshKeyFile(new Blob([""]), { signal: AbortSignal.abort(reason) }),
    ).rejects.toBe(reason);
  });

  test("a file the browser cannot read is refused as unreadable", async () => {
    const blob = new Blob(["chosen"]);
    vi.spyOn(blob, "arrayBuffer").mockRejectedValue(
      new DOMException("The file could not be read.", "NotReadableError"),
    );
    const error = await refusalOf(readSshKeyFile(blob));
    expect(error.refusal).toBe("unreadable");
    expect(error.message).toBe(
      "This browser could not read the key file. It may have been moved, " +
        "deleted or changed since you chose it. Choose it again.",
    );
  });
});

describe("a read the person ends", () => {
  toolTest.for(
    READABLE_KEY_FILES.filter(([, { kind }]) =>
      ["ed25519", "rsa"].includes(kind),
    ),
  )(
    "%s: makes no further WebCrypto call, and overwrites its buffers, whichever call it is ended in",
    async ([, spec]) => {
      const { text } = makeSshKeyFile(spec);
      let derived: Uint8Array<ArrayBuffer> | undefined;
      let ended = new AbortController();
      const calls: Array<string> = [];
      let endedIn = 0;
      const subtle = crypto.subtle as unknown as Record<
        string,
        (...args: Array<unknown>) => Promise<unknown>
      >;
      for (const method of [
        ...["importKey", "exportKey", "encrypt"],
        ...["decrypt", "deriveBits"],
      ]) {
        const original = subtle[method].bind(subtle);
        vi.spyOn(subtle, method).mockImplementation((...args) => {
          calls.push(method);
          if (calls.length === endedIn) ended.abort(new Error("ended"));
          return original(...args);
        });
      }
      /** Read the file, and give what the read rejected with, if anything, once
       * it has overwritten the file's bytes. */
      const readToItsEnd = async (): Promise<unknown> => {
        const blob = new Blob([text]);
        const bytes = await blob.arrayBuffer();
        vi.spyOn(blob, "arrayBuffer").mockResolvedValue(bytes);
        const rejection = await readSshKeyFile(blob, {
          passphrase: KEY_FILE_PASSPHRASE,
          signal: ended.signal,
          // Derived once, since the worker's calls are not the reader's.
          deriveBcryptKey: async (request) => {
            derived ??= await bcryptPbkdf(request);
            return derived.slice();
          },
        }).then(
          () => undefined,
          (reason: unknown) => reason,
        );
        await vi.waitFor(() =>
          expect(new Uint8Array(bytes).some((byte) => byte !== 0)).toBe(false),
        );
        return rejection;
      };

      expect(await readToItsEnd()).toBeUndefined();
      const whole = calls.splice(0);
      if (spec.encrypted && spec.openssl?.[0] === "pkcs8")
        expect(whole).toContain("deriveBits");
      for (endedIn = 1; endedIn <= whole.length; endedIn += 1) {
        ended = new AbortController();
        expect(await readToItsEnd()).toEqual(new Error("ended"));
        expect(calls.splice(0)).toEqual(whole.slice(0, endedIn));
      }
    },
  );
});

describe("bounds", () => {
  toolTest(
    "reads a file of the largest size and refuses one byte more",
    async () => {
      const file = makeSshKeyFile({ kind: "ecdsa-p256" });
      const largest = file.text.padStart(KEY_FILE_MAX_BYTES);
      expect(base64((await read(largest)).publicKeyBlob)).toBe(blobOf(file));
      const blob = new Blob([` ${largest}`]);
      const bytes = vi.spyOn(blob, "arrayBuffer");
      expect((await refusalOf(readSshKeyFile(blob))).refusal).toBe("too-large");
      expect(bytes).not.toHaveBeenCalled();
    },
  );

  toolTest(
    "derives over the most bcrypt rounds and refuses one more",
    async () => {
      const { text } = makeSshKeyFile({ kind: "ed25519", encrypted: true });
      const derive = vi.fn(({ length }: { length: number }) =>
        Promise.resolve(new Uint8Array(length)),
      );
      const refusalAt = async (rounds: number) =>
        (
          await refusalOf(
            readSshKeyFile(new Blob([withBcryptRounds(text, rounds)]), {
              passphrase: KEY_FILE_PASSPHRASE,
              deriveBcryptKey: derive,
            }),
          )
        ).refusal;
      expect(KEY_FILE_MAX_BCRYPT_ROUNDS).toBe(1024);
      expect(await refusalAt(1024)).toBe("passphrase-wrong");
      expect(derive).toHaveBeenCalledOnce();
      expect(derive.mock.calls[0][0]).toMatchObject({ rounds: 1024 });
      for (const rounds of [1025, 0xffffffff])
        expect(await refusalAt(rounds)).toBe("too-many-rounds");
      expect(derive).toHaveBeenCalledOnce();
    },
  );

  test("derives over the most PBKDF2 iterations and refuses one more", async () => {
    const deriveBits = vi
      .spyOn(crypto.subtle, "deriveBits")
      .mockImplementation(() => Promise.resolve(new ArrayBuffer(32)));
    const refusalAt = async (iterations: number) => {
      const count = new Uint8Array(5);
      new DataView(count.buffer).setUint32(1, iterations);
      const file = derElement(
        DER.sequence,
        derElement(
          DER.sequence,
          derObjectIdentifier("1.2.840.113549.1.5.13"),
          derElement(
            DER.sequence,
            derElement(
              DER.sequence,
              derObjectIdentifier("1.2.840.113549.1.5.12"),
              derElement(
                DER.sequence,
                derElement(DER.octetString, new Uint8Array(8)),
                derUnsignedInteger(count),
              ),
            ),
            derElement(
              DER.sequence,
              derObjectIdentifier("2.16.840.1.101.3.4.1.42"),
              derElement(DER.octetString, new Uint8Array(16)),
            ),
          ),
        ),
        derElement(DER.octetString, new Uint8Array(32)),
      );
      const text = pemOf("ENCRYPTED PRIVATE KEY", file);
      return (await refusalOf(read(text, KEY_FILE_PASSPHRASE))).refusal;
    };
    expect(KEY_FILE_MAX_PBKDF2_ITERATIONS).toBe(10_000_000);
    expect(await refusalAt(10_000_000)).toBe("passphrase-wrong");
    expect(deriveBits).toHaveBeenCalledOnce();
    expect(deriveBits.mock.calls[0][0]).toMatchObject({
      iterations: 10_000_000,
    });
    for (const iterations of [10_000_001, 0xffffffff])
      expect(await refusalAt(iterations)).toBe("too-many-rounds");
    expect(deriveBits).toHaveBeenCalledOnce();
  });

  test("refuses 10,000 nested sequences", async () => {
    // Four bytes of tag and length a level, outermost first.
    const nested = new Uint8Array(40_000);
    for (let at = 0; at < nested.length; at += 4) {
      const length = nested.length - at - 4;
      nested.set([DER.sequence, 0x82, length >> 8, length & 0xff], at);
    }
    for (const label of [
      "PRIVATE KEY",
      "ENCRYPTED PRIVATE KEY",
      "EC PRIVATE KEY",
    ])
      expect((await refusalOf(read(pemOf(label, nested)))).refusal).toBe(
        "damaged",
      );
  });
});

test.each([
  [127, [0x30, 127]],
  [128, [0x30, 0x81, 128]],
  [255, [0x30, 0x81, 255]],
  [256, [0x30, 0x82, 1, 0]],
  [65_535, [0x30, 0x82, 0xff, 0xff]],
  [65_536, [0x30, 0x83, 1, 0, 0]],
])("writes a DER length of %i in the fewest bytes", (length, header) => {
  const element = derElement(DER.sequence, new Uint8Array(length));
  expect([...element.subarray(0, header.length)]).toEqual(header);
  expect(element).toHaveLength(header.length + length);
});

describe("the file's own public key", () => {
  toolTest("refuses an RSA key whose numbers disagree", async () => {
    const file = makeSshKeyFile({
      kind: "rsa",
      openssl: ["rsa", "-traditional"],
    });
    const names = ["n", "e", "d", "p", "q", "dp", "dq", "qInverse"];
    const toBigInt = (number: Uint8Array) =>
      BigInt(`0x${Buffer.from(number).toString("hex")}`);
    /** The file with `d` raised by one less than a prime, which leaves it right
     * for that prime alone. */
    const withPrivateExponentFor = (prime: "p" | "q") => {
      const sequence = new DerReader(pemBytes(file.text)).sequence();
      sequence.unsignedInteger();
      const numbers = names.map(() => sequence.unsignedInteger());
      const d =
        toBigInt(numbers[2]) + toBigInt(numbers[names.indexOf(prime)]) - 1n;
      const hex = d.toString(16);
      numbers[2] = Buffer.from(
        hex.padStart(hex.length + (hex.length % 2), "0"),
        "hex",
      );
      return withPemBytes(
        file.text,
        derElement(
          DER.sequence,
          ...[new Uint8Array(0), ...numbers].map(derUnsignedInteger),
        ),
      );
    };
    for (const prime of ["p", "q"] as const)
      expect(
        (await refusalOf(read(withPrivateExponentFor(prime)))).refusal,
      ).toBe("damaged");
    const withChanged = (changed: string) => {
      const sequence = new DerReader(pemBytes(file.text)).sequence();
      sequence.unsignedInteger();
      const numbers = names.map((name) => {
        const number = sequence.unsignedInteger().slice();
        if (name === changed) number[number.length - 1] ^= 2;
        return derUnsignedInteger(number);
      });
      return withPemBytes(
        file.text,
        derElement(
          DER.sequence,
          derUnsignedInteger(new Uint8Array(0)),
          ...numbers,
        ),
      );
    };
    for (const name of names)
      expect((await refusalOf(read(withChanged(name)))).refusal, name).toBe(
        "damaged",
      );
    expect(base64((await read(withChanged("none"))).publicKeyBlob)).toBe(
      blobOf(file),
    );
  });

  toolTest(
    "refuses an Ed25519 PKCS#8 file that states another key's public half",
    async () => {
      const [mine, other] = [0, 1].map(() =>
        makeSshKeyFile({ kind: "ed25519", openssl: ["pkey"] }),
      );
      const publicKey = (file: SshKeyFile) =>
        Buffer.from(blobOf(file), "base64").subarray(-32);
      const sequence = new DerReader(pemBytes(mine.text)).sequence();
      sequence.unsignedInteger();
      sequence.sequence();
      const seed = sequence.octetString();
      const stating = (stated: Uint8Array) =>
        pemOf(
          "PRIVATE KEY",
          derElement(
            DER.sequence,
            derUnsignedInteger(new Uint8Array([1])),
            derElement(DER.sequence, derObjectIdentifier("1.3.101.112")),
            derElement(DER.octetString, seed),
            derElement(0x81, new Uint8Array(1), stated),
          ),
        );
      expect(base64((await read(stating(publicKey(mine)))).publicKeyBlob)).toBe(
        blobOf(mine),
      );
      expect((await refusalOf(read(stating(publicKey(other))))).refusal).toBe(
        "damaged",
      );
    },
  );

  // Under CBC, one changed byte garbles the private number's block and one
  // chosen byte of the next, where the public key's tag stands.
  toolTest(
    "refuses a changed private number whatever the public key's tag becomes",
    async () => {
      const file = makeSshKeyFile({
        kind: "ecdsa-p256",
        openssl: [...pkcs8, "-nocrypt"],
      });
      const bytes = pemBytes(file.text);
      // The file ends in `[1]`, its length, and a bit string of 66 bytes.
      const tagAt = bytes.length - 70;
      expect(bytes[tagAt]).toBe(0xa1);
      bytes[tagAt - 1] ^= 1;
      const tagsRead: Array<number> = [];
      for (let tag = 0; tag < 256; tag += 1) {
        bytes[tagAt] = tag;
        await read(withPemBytes(file.text, bytes)).then(
          () => tagsRead.push(tag),
          (error: unknown) =>
            expect(error).toBeInstanceOf(BrowserSshKeyFileError),
        );
      }
      expect(tagsRead).toEqual([]);
    },
  );

  toolTest(
    "compares an elliptic-curve point stated outside the SEC1 key",
    async () => {
      const [mine, other] = [0, 1].map(() =>
        makeSshKeyFile({ kind: "ecdsa-p256", openssl: ["ec", "-no_public"] }),
      );
      const point = (file: SshKeyFile) =>
        Buffer.from(blobOf(file), "base64").subarray(-65);
      const stating = (stated: Uint8Array) =>
        pemOf(
          "PRIVATE KEY",
          derElement(
            DER.sequence,
            derUnsignedInteger(new Uint8Array([1])),
            derElement(
              DER.sequence,
              derObjectIdentifier("1.2.840.10045.2.1"),
              derObjectIdentifier("1.2.840.10045.3.1.7"),
            ),
            derElement(DER.octetString, pemBytes(mine.text)),
            derElement(0x81, new Uint8Array(1), stated),
          ),
        );
      expect(base64((await read(stating(point(mine)))).publicKeyBlob)).toBe(
        blobOf(mine),
      );
      expect((await refusalOf(read(stating(point(other))))).refusal).toBe(
        "damaged",
      );
    },
  );
});

describe("each copy of the public key, and anything left over", () => {
  const refusal = async (text: string) => (await refusalOf(read(text))).refusal;
  const extra = derElement(DER.octetString, new Uint8Array(1));
  /** The contents of the sequence that `bytes` are, with `more` at its end. */
  const extended = (bytes: Uint8Array, more: Uint8Array) =>
    derElement(DER.sequence, new DerReader(bytes).take(DER.sequence), more);

  toolTest("compares the copy in an OpenSSH Ed25519 pair", async () => {
    const file = makeSshKeyFile({ kind: "ed25519" });
    const bytes = pemBytes(file.text);
    const publicKey = Buffer.from(blobOf(file), "base64").subarray(-32);
    // The last of the file's three copies is the pair's.
    const at = Buffer.from(bytes).lastIndexOf(publicKey);
    bytes[at] ^= 1;
    expect(await refusal(withPemBytes(file.text, bytes))).toBe("damaged");
  });

  toolTest("compares an outer point that differs from the inner", async () => {
    const [mine, other] = [0, 1].map(() =>
      makeSshKeyFile({
        kind: "ecdsa-p256",
        openssl: [...pkcs8, "-nocrypt"],
      }),
    );
    const stating = (file: SshKeyFile) =>
      withPemBytes(
        mine.text,
        extended(
          pemBytes(mine.text),
          derElement(
            0x81,
            new Uint8Array(1),
            Buffer.from(blobOf(file), "base64").subarray(-65),
          ),
        ),
      );
    expect(base64((await read(stating(mine))).publicKeyBlob)).toBe(
      blobOf(mine),
    );
    expect(await refusal(stating(other))).toBe("damaged");
  });

  toolTest("compares an RSA key stated outside the PKCS#1 key", async () => {
    const file = makeSshKeyFile({
      kind: "rsa",
      openssl: [...pkcs8, "-nocrypt"],
    });
    const blob = new SshDataReader(Buffer.from(blobOf(file), "base64"));
    blob.readBinary();
    const [e, n] = [blob.readBinary(), blob.readBinary()];
    const stating = (exponent: Uint8Array) =>
      withPemBytes(
        file.text,
        extended(
          pemBytes(file.text),
          derElement(
            0x81,
            new Uint8Array(1),
            derElement(
              DER.sequence,
              derUnsignedInteger(n),
              derUnsignedInteger(exponent),
            ),
          ),
        ),
      );
    expect(base64((await read(stating(e))).publicKeyBlob)).toBe(blobOf(file));
    expect(await refusal(stating(new Uint8Array([3])))).toBe("damaged");
  });

  toolTest.for([
    ["PKCS#1", { kind: "rsa", openssl: ["rsa", "-traditional"] }],
    ["SEC1", { kind: "ecdsa-p256", openssl: ["ec"] }],
    ["PKCS#8", { kind: "ed25519", openssl: ["pkey"] }],
    ["encrypted PKCS#8", { kind: "ed25519", encrypted: true, openssl: pkcs8 }],
  ] as Array<[string, SshKeyFileSpec]>)(
    "refuses what is left over in or after a %s sequence",
    async ([, spec]) => {
      const { text } = makeSshKeyFile(spec);
      const bytes = pemBytes(text);
      const longer = [
        new Uint8Array([...bytes, ...extra]),
        extended(bytes, extra),
      ];
      for (const file of longer)
        expect(
          (await refusalOf(read(withPemBytes(text, file), KEY_FILE_PASSPHRASE)))
            .refusal,
        ).toBe("damaged");
    },
  );

  toolTest("refuses padding that is not OpenSSH's", async () => {
    const { text } = makeSshKeyFile({ kind: "ed25519" });
    const bytes = pemBytes(text);
    // An empty comment leaves this key's section padded by 1, 2, 3, 4, 5.
    expect([...bytes.subarray(-3)]).toEqual([3, 4, 5]);
    bytes[bytes.length - 1] = 9;
    expect(await refusal(withPemBytes(text, bytes))).toBe("damaged");
  });

  toolTest("refuses another curve's name in an OpenSSH section", async () => {
    const { text } = makeSshKeyFile({ kind: "ecdsa-p256" });
    const bytes = pemBytes(text);
    const at = Buffer.from(bytes).lastIndexOf("nistp256");
    bytes[at + 7] = "7".charCodeAt(0);
    expect(await refusal(withPemBytes(text, bytes))).toBe("damaged");
  });
});

describe("clearing", () => {
  const RUN = 8;
  const hexOf = (bytes: Uint8Array) =>
    globalThis.Buffer.from(bytes).toString("hex");
  /** Each run of {@link RUN} bytes in `buffers`. */
  function runsOf(...buffers: ReadonlyArray<Uint8Array>): Set<string> {
    const runs = new Set<string>();
    for (const buffer of buffers) {
      const hex = hexOf(buffer);
      for (let at = 0; at + 2 * RUN <= hex.length; at += 2)
        runs.add(hex.slice(at, at + 2 * RUN));
    }
    return runs;
  }

  /** The private numbers of a key in the PKCS#8 form given to WebCrypto. */
  function privateNumbers(pkcs8Key: Uint8Array): Array<Uint8Array> {
    const copy = (bytes: Uint8Array) => new Uint8Array(bytes);
    const sequence = new DerReader(pkcs8Key).sequence();
    sequence.unsignedInteger();
    const isRsa = sequence
      .sequence()
      .objectIdentifier()
      .endsWith("113549.1.1.1");
    const key = new DerReader(sequence.octetString());
    if (!isRsa) {
      if (key.nextIs(DER.octetString)) return [copy(key.octetString())];
      const sec1 = key.sequence();
      sec1.unsignedInteger();
      return [copy(sec1.octetString())];
    }
    const numbers = key.sequence();
    for (let publicNumber = 0; publicNumber < 3; publicNumber += 1)
      numbers.unsignedInteger();
    return Array.from({ length: 6 }, () => copy(numbers.unsignedInteger()));
  }

  /**
   * One read with every buffer watched that it copies, fills from another,
   * passes to the platform or gets from it. Gives those buffers as the read
   * left them, and copies of the secrets it worked with.
   */
  async function watchedRead(
    text: string,
    passphrase: string,
    refuseImport: boolean,
  ) {
    const seen: Array<Uint8Array> = [];
    const secrets: Array<Uint8Array> = [];
    // The worker's buffers go with the worker.
    let inWorker = false;
    const note = (value: unknown) => {
      if (inWorker) return;
      if (value instanceof ArrayBuffer) seen.push(new Uint8Array(value));
      else if (value instanceof Uint8Array) seen.push(value);
      else if (Object.getPrototypeOf(value ?? 0) === Object.prototype)
        Object.values(value as object).forEach(note);
    };
    const watch = (target: object, ...names: Array<string>) => {
      const methods = target as Record<
        string,
        (...args: Array<unknown>) => unknown
      >;
      for (const name of names) {
        const original = methods[name];
        vi.spyOn(methods, name).mockImplementation(function (
          this: unknown,
          ...args: Array<unknown>
        ) {
          [this, ...args].forEach(note);
          if (args[0] === "raw")
            secrets.push(new Uint8Array(args[1] as Uint8Array));
          if (args[0] === "pkcs8") {
            secrets.push(...privateNumbers(args[1] as Uint8Array));
            if (refuseImport)
              return Promise.reject(new DOMException("", "DataError"));
          }
          const result = original.apply(this, args);
          note(result);
          if (result instanceof Promise)
            void result.then(note, () => undefined);
          return result;
        });
      }
    };
    // Node's Blob encodes its text through the encoder watched below.
    const blob = new Blob([text]);
    watch(
      crypto.subtle,
      ...["decrypt", "encrypt", "deriveBits", "importKey", "exportKey"],
    );
    watch(Blob.prototype, "arrayBuffer");
    watch(TextEncoder.prototype, "encode");
    watch(TextDecoder.prototype, "decode");
    watch(Buffer, "from");
    watch(Uint8Array, "from");
    watch(Uint8Array.prototype, "set", "slice");
    try {
      const key = await readSshKeyFile(blob, {
        passphrase,
        deriveBcryptKey: async (request) => {
          note({ ...request });
          inWorker = true;
          const derived = await deriveBcryptKey(request);
          secrets.push(new Uint8Array(derived));
          inWorker = false;
          note(derived);
          return derived;
        },
      }).catch((error: unknown) => error);
      return { key, secrets, seen };
    } finally {
      vi.restoreAllMocks();
    }
  }

  toolTest.for(READABLE_KEY_FILES)(
    "%s: a read leaves nothing of the file or its secrets in a buffer",
    async ([, spec]) => {
      const [file, another] = [makeSshKeyFile(spec), makeSshKeyFile(spec)];
      // A file has its public key, and the names and lengths of its format,
      // which another file of the same form has too.
      const blob = new SshDataReader(Buffer.from(blobOf(file), "base64"));
      let last = blob.readBinary();
      while (blob.available > 0) last = blob.readBinary();
      const known = runsOf(
        // An elliptic-curve point compressed, and as SEC1 wraps it.
        ...[2, 3].map(
          (sign) =>
            new Uint8Array([sign, ...last.subarray(1, 1 + last.length / 2)]),
        ),
        derElement(0xa1, derElement(DER.bitString, new Uint8Array(1), last)),
        pemBytes(another.text.replace(/^[\w-]+: .*$/gm, "")),
        Buffer.from(blobOf(file), "base64"),
      );
      const decoded = pemBytes(file.text.replace(/^[\w-]+: .*$/gm, ""));
      const headerIv = Buffer.from(
        /^DEK-Info: [\w-]+,(\w+)$/m.exec(file.text)?.[1] ?? "",
        "hex",
      );
      const passphrase = spec.encrypted ? KEY_FILE_PASSPHRASE : "";
      for (const [refused, entered, refuseImport] of [
        [false, passphrase, false],
        [true, passphrase, true],
        ...(spec.encrypted ? [[true, "a wrong passphrase", false]] : []),
      ] as Array<[boolean, string, boolean]>) {
        const { key, secrets, seen } = await watchedRead(
          file.text,
          entered,
          refuseImport,
        );
        if (refused) expect(key).toBeInstanceOf(BrowserSshKeyFileError);
        else expect(key).toBeInstanceOf(KeyFileKeyPair);
        expect(seen.length).toBeGreaterThan(4);
        const sought = runsOf(
          decoded,
          headerIv,
          ...secrets,
          new TextEncoder().encode(entered),
          new TextEncoder().encode(file.text),
        );
        const left = runsOf(...seen);
        const found = [...sought].filter(
          (run) => left.has(run) && !known.has(run),
        );
        expect(found, `${entered} ${refuseImport}`).toEqual([]);
      }
    },
  );
});

describe("damaged files", () => {
  const damagedFiles: Array<[string, SshKeyFileSpec, number]> = [
    ...KEY_FILE_KIND_NAMES.map((kind): [string, SshKeyFileSpec, number] => [
      `${kind}, OpenSSH`,
      { kind },
      400,
    ]),
    ["RSA, PEM", { kind: "rsa", openssl: ["rsa", "-traditional"] }, 400],
    ["P-256, PEM", { kind: "ecdsa-p256", openssl: ["ec"] }, 400],
    [
      "encrypted OpenSSH",
      { kind: "ed25519", encrypted: true, keygen: ["-a", "1"] },
      200,
    ],
    [
      "encrypted PKCS#8",
      {
        kind: "ecdsa-p256",
        encrypted: true,
        openssl: [...pkcs8, "-iter", "1000"],
      },
      200,
    ],
  ];

  /** Whether `message` holds a run of the file's bytes, in any form a message
   * could write them. */
  function holdsBytesOf(message: string, bytes: Uint8Array): boolean {
    const said = message.toLowerCase();
    const encoded = base64(bytes);
    for (let at = 0; at + 8 <= encoded.length; at += 1)
      if (message.includes(encoded.slice(at, at + 8))) return true;
    for (let at = 0; at + 4 <= bytes.length; at += 1) {
      const run = [...bytes.subarray(at, at + 4)];
      const hex = run.map((byte) => byte.toString(16).padStart(2, "0"));
      if (said.includes(hex.join("")) || said.includes(run.join(".")))
        return true;
      // Longer, since a message names "ssh-keygen" and a file "openssh-key".
      const text = String.fromCharCode(...bytes.subarray(at, at + 8));
      if (text.length === 8 && message.includes(text)) return true;
    }
    return false;
  }

  toolTest.for(damagedFiles)(
    "%s: each is refused or gives the file's own key",
    { timeout: 60_000 },
    async ([, spec, count]) => {
      const file = makeSshKeyFile(spec);
      const original = pemBytes(file.text);
      const random = mulberry32(0xdab5);
      const below = (bound: number) => Math.floor(random() * bound);
      const outcomes = new Map<string, number>();
      for (let i = 0; i < count; i += 1) {
        let text: string;
        if (i % 2 === 0) {
          const bytes = pemBytes(file.text);
          // One byte, or two near each other, as a length and what it holds.
          const at = below(bytes.length);
          bytes[at] ^= 1 + below(255);
          if (i % 4 === 0)
            bytes[Math.min(at + 1 + below(8), bytes.length - 1)] ^=
              1 + below(255);
          text = withPemBytes(file.text, bytes);
        } else {
          const at = below(file.text.length);
          text =
            file.text.slice(0, at) +
            String.fromCharCode(32 + below(95)) +
            file.text.slice(at + 1);
        }
        const outcome = await read(text, KEY_FILE_PASSPHRASE).then(
          (key) => {
            expect(base64(key.publicKeyBlob)).toBe(blobOf(file));
            return "read";
          },
          (error: unknown) => {
            expect(error).toBeInstanceOf(BrowserSshKeyFileError);
            const { message, refusal } = error as BrowserSshKeyFileError;
            if (holdsBytesOf(message, original))
              throw new Error(`the ${refusal} message quotes the file`);
            return refusal;
          },
        );
        outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
      }
      // Most of a file is key material, so a run that reads most of its
      // damages checks nothing.
      expect(outcomes.get("read") ?? 0).toBeLessThan(count / 2);
    },
  );
});
