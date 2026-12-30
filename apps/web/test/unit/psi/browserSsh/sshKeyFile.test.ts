import { createPublicKey, verify } from "node:crypto";

import { afterEach, describe, expect, test, vi } from "vitest";
import { mulberry32 } from "@alcove/testkit/mulberry32";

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
  KeyFileKeyPair,
  KeyFileSigningAlgorithm,
} from "@psi/transport/browserSsh/keyFileKeyPair";
import { BrowserSshKeyFileError } from "@psi/transport/browserSsh/browserSshErrors";
import { KEY_FILE_MAX_PBKDF2_ITERATIONS } from "@psi/transport/browserSsh/keyFileCiphers";
import { bcryptPbkdf } from "@psi/transport/browserSsh/bcryptPbkdf";
import { createBrowserSshConfiguration } from "@psi/transport/browserSsh/sshSessionConfiguration";

import {
  makeSshKeyFile,
  sshKeyFileToolsAvailable,
} from "../../../devServer/sshKeyFiles";
import {
  pemBytes,
  pemOf,
  refusedKeyFiles,
  withBcryptRounds,
  withPemBytes,
} from "../../../sshKeyFileCases";
import { KEY_FILE_PASSPHRASE } from "../../../sshKeyFilePassphrase";

import type {
  SshKeyFile,
  SshKeyFileSpec,
} from "../../../devServer/sshKeyFiles";
import type { ReadSshKeyFileOptions } from "@psi/transport/browserSsh/sshKeyFile";

// Without the tools these skip, and the run's prerequisite gate
// (test/requireTestPrerequisites.ts) names them, failing the run in CI.
const toolTest = test.skipIf(!sshKeyFileToolsAvailable());

const KINDS = [
  "ed25519",
  "rsa",
  "ecdsa-p256",
  "ecdsa-p384",
  "ecdsa-p521",
] as const;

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
const files: Array<[string, SshKeyFileSpec]> = [
  ...KINDS.flatMap((kind): Array<[string, SshKeyFileSpec]> => {
    const pem = kind === "rsa" ? ["rsa", "-traditional"] : ["ec"];
    return [
      [`${kind}, OpenSSH`, { kind }],
      [`${kind}, OpenSSH, encrypted`, { kind, encrypted: true }],
      [`${kind}, PKCS#8`, { kind, openssl: [...pkcs8, "-nocrypt"] }],
      [`${kind}, PKCS#8, encrypted`, { kind, encrypted: true, openssl: pkcs8 }],
      // OpenSSL has no other PEM form for an Ed25519 key.
      ...(kind === "ed25519"
        ? []
        : ([
            [`${kind}, PEM`, { kind, openssl: pem }],
            [
              `${kind}, PEM, encrypted`,
              { kind, encrypted: true, openssl: [...pem, "-aes256"] },
            ],
          ] as Array<[string, SshKeyFileSpec]>)),
    ];
  }),
  ...[
    ...["aes128-ctr", "aes192-ctr", "aes128-cbc", "aes192-cbc", "aes256-cbc"],
    ...["aes128-gcm@openssh.com", "aes256-gcm@openssh.com"],
  ].map((cipher): [string, SshKeyFileSpec] => [
    `OpenSSH under ${cipher}`,
    { kind: "ed25519", encrypted: true, keygen: ["-Z", cipher, "-a", "1"] },
  ]),
  ...["hmacWithSHA1", "hmacWithSHA384", "hmacWithSHA512"].map(
    (prf): [string, SshKeyFileSpec] => [
      `PKCS#8 under ${prf}`,
      { kind: "ed25519", encrypted: true, openssl: [...pkcs8, "-v2prf", prf] },
    ],
  ),
  ...["aes128", "aes192"].flatMap((cipher): Array<[string, SshKeyFileSpec]> => [
    [
      `PKCS#8 under ${cipher}`,
      { kind: "ed25519", encrypted: true, openssl: [...pkcs8, "-v2", cipher] },
    ],
    [
      `PEM under ${cipher}`,
      { kind: "ecdsa-p256", encrypted: true, openssl: ["ec", `-${cipher}`] },
    ],
  ]),
  ["a point left out", { kind: "ecdsa-p256", openssl: ["ec", "-no_public"] }],
  [
    "a compressed point",
    { kind: "ecdsa-p256", openssl: ["ec", "-conv_form", "compressed"] },
  ],
];

toolTest.for(files)("reads %s", async ([, spec]) => {
  const file = makeSshKeyFile(spec);
  const key = await read(file.text, spec.encrypted ? KEY_FILE_PASSPHRASE : "");
  expect(key.kind).toBe(spec.kind);
  expect(base64(key.publicKeyBlob)).toBe(blobOf(file));
  expect(key.privateKey.extractable).toBe(false);
  for (const format of ["pkcs8", "jwk"] as const)
    await expect(
      crypto.subtle.exportKey(format, key.privateKey),
    ).rejects.toThrow();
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
    ["ecdsa-p256", "ecdsa-sha2-nistp256", "sha256"],
    ["ecdsa-p384", "ecdsa-sha2-nistp384", "sha384"],
    ["ecdsa-p521", "ecdsa-sha2-nistp521", "sha512"],
  ] as const)(
    "%s signs as %s, the algorithm the session picks for it",
    async ([kind, name, hash]) => {
      const key = await read(makeSshKeyFile({ kind }).text);
      const algorithm =
        createBrowserSshConfiguration().publicKeyAlgorithms.find(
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

  toolTest("no entry but rsa-sha2-512 signs with an RSA key", async () => {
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
    ]);
    expect(() =>
      new KeyFileSigningAlgorithm(algorithms.at(-1)!).createSigner(key),
    ).toThrow("rsa-sha2-256");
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
        "unsupported-kind": "of the kind DSA",
        "unsupported-cipher": "chacha20-poly1305@openssh.com",
        "too-many-rounds": "ssh-keygen -p -f",
        "passphrase-needed": "Enter the passphrase",
        "passphrase-wrong": "enter it again",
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
    ["3DES", { encrypted: true, openssl: [...pkcs8, "-v2", "des3"] }],
    ["scrypt", { encrypted: true, openssl: [...pkcs8, "-scrypt"] }],
    [
      "SHA-1 and 3DES",
      { encrypted: true, openssl: [...pkcs8, "-v1", "PBE-SHA1-3DES"] },
    ],
    ["DES-EDE3-CBC", { encrypted: true, openssl: ["ec", "-des3"] }],
    ["3des-cbc", { encrypted: true, keygen: ["-Z", "3des-cbc"] }],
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
    ["1.2.3.4", undefined, "1.2.3.4"],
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

  test("an aborted read rejects with the signal's reason", async () => {
    const reason = new Error("stopped");
    await expect(
      readSshKeyFile(new Blob([""]), { signal: AbortSignal.abort(reason) }),
    ).rejects.toBe(reason);
  });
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
  toolTest(
    "refuses an RSA key whose numbers disagree, and recomputes its exponents",
    async () => {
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
      for (const name of ["n", "e", "d", "p", "q", "qInverse"])
        expect((await refusalOf(read(withChanged(name)))).refusal, name).toBe(
          "damaged",
        );
      for (const name of ["none", "dp", "dq"])
        expect(base64((await read(withChanged(name))).publicKeyBlob)).toBe(
          blobOf(file),
        );
    },
  );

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

describe("clearing", () => {
  /** Every buffer a read gets from the platform or passes to it, and copies of
   * the private numbers it imports. */
  function watchBuffers() {
    const seen: Array<Uint8Array> = [];
    const numbers: Array<Uint8Array> = [];
    const note = (value: unknown) => {
      if (value instanceof ArrayBuffer) seen.push(new Uint8Array(value));
      else if (value instanceof Uint8Array) seen.push(value);
    };
    const watch = <T extends object>(target: T, method: keyof T & string) => {
      const original = target[method] as (...args: Array<unknown>) => unknown;
      vi.spyOn(target as Record<string, never>, method).mockImplementation(
        function (this: unknown, ...args: Array<unknown>) {
          args.forEach(note);
          if (args[0] === "pkcs8")
            numbers.push(...privateNumbers(args[1] as Uint8Array));
          const result = original.apply(this, args);
          note(result);
          if (result instanceof Promise)
            return result.then((value: unknown) => {
              note(value);
              return value;
            });
          return result;
        } as never,
      );
    };
    watch(crypto.subtle, "decrypt");
    watch(crypto.subtle, "deriveBits");
    watch(crypto.subtle, "importKey");
    watch(Blob.prototype, "arrayBuffer");
    watch(TextEncoder.prototype, "encode");
    watch(Buffer, "from");
    return { seen, numbers };
  }

  /** The private numbers of a key in the PKCS#8 form given to WebCrypto. */
  function privateNumbers(pkcs8Key: Uint8Array): Array<Uint8Array> {
    const sequence = new DerReader(pkcs8Key).sequence();
    sequence.unsignedInteger();
    const isRsa = sequence
      .sequence()
      .objectIdentifier()
      .endsWith("113549.1.1.1");
    const key = new DerReader(sequence.octetString());
    if (!isRsa) {
      if (key.nextIs(DER.octetString)) return [key.octetString().slice()];
      const sec1 = key.sequence();
      sec1.unsignedInteger();
      return [sec1.octetString().slice()];
    }
    const numbers = key.sequence();
    const all = Array.from({ length: 9 }, () =>
      numbers.unsignedInteger().slice(),
    );
    return all.slice(3);
  }

  const hexOf = (bytes: Uint8Array) =>
    globalThis.Buffer.from(bytes).toString("hex");

  toolTest.for([
    ["RSA, OpenSSH", { kind: "rsa" }],
    ["RSA, PEM", { kind: "rsa", openssl: ["rsa", "-traditional", "-aes256"] }],
    ["P-384, OpenSSH", { kind: "ecdsa-p384" }],
    ["Ed25519, PKCS#8", { kind: "ed25519", openssl: pkcs8 }],
  ] as Array<[string, SshKeyFileSpec]>)(
    "%s: no buffer holds a private number or the passphrase after the read",
    async ([, spec]) => {
      const { text } = makeSshKeyFile({ ...spec, encrypted: true });
      const { seen, numbers } = watchBuffers();
      await read(text, KEY_FILE_PASSPHRASE);
      const left = seen.map(hexOf);
      vi.restoreAllMocks();
      expect(numbers.length).toBeGreaterThan(0);
      expect(seen.length).toBeGreaterThan(4);
      for (const secret of [
        ...numbers,
        new TextEncoder().encode(KEY_FILE_PASSPHRASE),
      ]) {
        const piece = hexOf(secret.subarray(0, 16));
        expect(left.filter((buffer) => buffer.includes(piece))).toEqual([]);
      }
    },
  );

  toolTest(
    "a refused read clears the passphrase and the file too",
    async () => {
      const { text } = makeSshKeyFile({
        kind: "ecdsa-p256",
        encrypted: true,
        openssl: pkcs8,
      });
      // Node's Blob encodes its text through the encoder watched here.
      const blob = new Blob([text]);
      const { seen } = watchBuffers();
      await refusalOf(
        readSshKeyFile(blob, { passphrase: "a wrong passphrase" }),
      );
      const left = seen.map(hexOf);
      vi.restoreAllMocks();
      for (const secret of ["a wrong passphrase", text.slice(0, 40)])
        expect(
          left.filter((buffer) =>
            buffer.includes(hexOf(new TextEncoder().encode(secret))),
          ),
        ).toEqual([]);
    },
  );
});

describe("damaged files", () => {
  const damagedFiles: Array<[string, SshKeyFileSpec, number]> = [
    ...KINDS.map((kind): [string, SshKeyFileSpec, number] => [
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

  toolTest.for(damagedFiles)(
    "%s: each is refused or gives the file's own key",
    { timeout: 60_000 },
    async ([, spec, count]) => {
      const file = makeSshKeyFile(spec);
      const random = mulberry32(0xdab5);
      const below = (bound: number) => Math.floor(random() * bound);
      const outcomes = new Map<string, number>();
      for (let i = 0; i < count; i += 1) {
        let text: string;
        if (i % 2 === 0) {
          const bytes = pemBytes(file.text);
          bytes[below(bytes.length)] ^= 1 + below(255);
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
            return (error as BrowserSshKeyFileError).refusal;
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
