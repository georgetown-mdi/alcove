import { KEY_FILE_PASSPHRASE } from "./sshKeyFilePassphrase";

import type { SshKeyFile, SshKeyFileSpec } from "./devServer/sshKeyFiles";
import type { BrowserSshKeyFileRefusal } from "@psi/transport/browserSsh/browserSshErrors";

/**
 * Private key files as the reader refuses them, one for each refusal, and the
 * edits that make them, shared by the unit and the browser suite.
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

/** One file the reader refuses. */
export interface RefusedKeyFile {
  text: string;
  passphrase?: string;
}

/** A file for each refusal, made by `make`. */
export async function refusedKeyFiles(
  make: (spec: SshKeyFileSpec) => SshKeyFile | Promise<SshKeyFile>,
): Promise<Record<BrowserSshKeyFileRefusal, RefusedKeyFile>> {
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
    damaged: { text: plain.text.slice(0, plain.text.length / 2) },
  };
}
