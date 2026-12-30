import { KEY_FILE_PASSPHRASE } from "./sshKeyFilePassphrase";

import type { SshKeyFile, SshKeyFileSpec } from "./devServer/sshKeyFiles";
import type { BrowserSshKeyFileRefusal } from "@psi/transport/browserSsh/browserSshErrors";

/**
 * Private key files as the reader takes them and as it refuses them, one for
 * each refusal of a file's content, and the edits that make them, shared by the unit and the browser
 * suite.
 */

const PEM_BLOCK = /(-----BEGIN [^-]+-----)([^-]+)(-----END [^-]+-----)/;

/** The bytes in a key file's PEM block. */
export function pemBytes(text: string): Uint8Array<ArrayBuffer> {
  const body = PEM_BLOCK.exec(text)?.[2] ?? "";
  return Uint8Array.from(atob(body), (character) => character.charCodeAt(0));
}

/** A PEM block of `bytes` under `label`. */
export function pemOf(label: string, bytes: Uint8Array): string {
  const body = btoa(String.fromCharCode(...bytes)).replace(/.{64}/g, "$&\n");
  return `-----BEGIN ${label}-----\n${body}\n-----END ${label}-----\n`;
}

/** `text` with the bytes of its PEM block replaced. */
export function withPemBytes(text: string, bytes: Uint8Array): string {
  const label = /-----BEGIN ([^-]+)-----/.exec(text)?.[1] ?? "";
  return pemOf(label, bytes);
}

/** An encrypted OpenSSH key file with its bcrypt round count changed. */
export function withBcryptRounds(text: string, rounds: number): string {
  const bytes = pemBytes(text);
  const view = new DataView(bytes.buffer);
  let at = "openssh-key-v1\0".length;
  // The cipher's and the derivation's names, then the options' own length.
  for (let field = 0; field < 2; field += 1) at += 4 + view.getUint32(at);
  at += 4;
  at += 4 + view.getUint32(at);
  view.setUint32(at, rounds);
  return withPemBytes(text, bytes);
}

export const KEY_FILE_KIND_NAMES = [
  "ed25519",
  "rsa",
  "ecdsa-p256",
  "ecdsa-p384",
  "ecdsa-p521",
] as const;

const pkcs8 = ["pkcs8", "-topk8"];
/** A file of each kind and format the reader takes, and of each cipher and
 * derivation. */
export const READABLE_KEY_FILES: Array<[string, SshKeyFileSpec]> = [
  ...KEY_FILE_KIND_NAMES.flatMap((kind): Array<[string, SshKeyFileSpec]> => {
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
    ...["aes128-ctr", "aes128-cbc", "aes256-cbc"],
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
  ...["aes128"].flatMap((cipher): Array<[string, SshKeyFileSpec]> => [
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

/** One file the reader refuses. */
export interface RefusedKeyFile {
  text: string;
  passphrase?: string;
}

/** A file for each refusal of its content, made by `make`. */
export async function refusedKeyFiles(
  make: (spec: SshKeyFileSpec) => SshKeyFile | Promise<SshKeyFile>,
): Promise<
  Record<Exclude<BrowserSshKeyFileRefusal, "unreadable">, RefusedKeyFile>
> {
  const plain = await make({ kind: "ecdsa-p256" });
  const encrypted = await make({
    kind: "ed25519",
    encrypted: true,
    keygen: ["-a", "1"],
  });
  const unsupportedCipher = await make({
    kind: "ed25519",
    encrypted: true,
    keygen: ["-Z", "chacha20-poly1305@openssh.com"],
  });
  const passphrase = KEY_FILE_PASSPHRASE;
  // The file ends in its public point, and the changed one is off the curve.
  const offCurve = await make({
    kind: "ecdsa-p256",
    openssl: [...pkcs8, "-nocrypt"],
  });
  const offCurveBytes = pemBytes(offCurve.text);
  offCurveBytes[offCurveBytes.length - 1] ^= 1;
  return {
    "too-large": { text: plain.text.padStart(64 * 1024 + 1) },
    "not-a-key-file": { text: "last_name,first_name\nexample,person\n" },
    "public-key-file": { text: `${plain.publicLine}\n` },
    "putty-file": {
      text: "PuTTY-User-Key-File-3: ssh-ed25519\nEncryption: none\n",
    },
    "unsupported-kind": {
      text: plain.text.replaceAll("OPENSSH PRIVATE", "DSA PRIVATE"),
    },
    "unsupported-cipher": { text: unsupportedCipher.text, passphrase },
    "too-many-rounds": {
      text: withBcryptRounds(encrypted.text, 1025),
      passphrase,
    },
    "passphrase-needed": { text: encrypted.text },
    "passphrase-wrong": { text: encrypted.text, passphrase: "another one" },
    "not-imported": { text: withPemBytes(offCurve.text, offCurveBytes) },
    damaged: { text: plain.text.slice(0, plain.text.length / 2) },
  };
}
