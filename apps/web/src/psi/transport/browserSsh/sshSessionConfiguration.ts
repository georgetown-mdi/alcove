import {
  SshAlgorithms,
  SshChannel,
  SshProtocolExtensionNames,
  SshSessionConfiguration,
} from "./sshLibrary";
import { EcdsaP256PublicKeyAlgorithm } from "./nonExtractableEcdsaKey";
import { Ed25519PublicKeyAlgorithm } from "./ed25519PublicKeyAlgorithm";
import { KeyFileSigningAlgorithm } from "./keyFileKeyPair";

import type { SshAlgorithm } from "./sshLibrary";

/** The key exchanges the client offers, in order: ECDH only. */
export const BROWSER_SSH_KEY_EXCHANGES = [
  "ecdh-sha2-nistp256",
  "ecdh-sha2-nistp384",
  "ecdh-sha2-nistp521",
] as const;

function present<T extends SshAlgorithm>(
  algorithm: T | null | undefined,
  label: string,
): T {
  if (algorithm === null || algorithm === undefined)
    throw new Error(`The SSH library provides no ${label}.`);
  return algorithm;
}

/** How the client signs in: with a key, or with a password typed at the run. */
export type BrowserSshAuthenticationMethod = "publickey" | "password";

/**
 * The browser client's session configuration. It offers no finite-field
 * Diffie-Hellman (the bundle's `diffie-hellman` is a stub that throws), no
 * `none` algorithm, no key-exchange guess, and one authentication method.
 */
export function createBrowserSshConfiguration(
  authenticationMethod: BrowserSshAuthenticationMethod = "publickey",
): SshSessionConfiguration {
  const config = new SshSessionConfiguration(true);
  const { keyExchange, publicKey, encryption, hmac } = SshAlgorithms;

  config.keyExchangeAlgorithms.splice(
    0,
    Infinity,
    present(keyExchange.ecdhNistp256Sha256, "ecdh-sha2-nistp256"),
    present(keyExchange.ecdhNistp384Sha384, "ecdh-sha2-nistp384"),
    present(keyExchange.ecdhNistp521Sha512, "ecdh-sha2-nistp521"),
  );
  config.publicKeyAlgorithms.splice(
    0,
    Infinity,
    ...[
      new Ed25519PublicKeyAlgorithm(),
      new EcdsaP256PublicKeyAlgorithm(),
      present(publicKey.ecdsaSha2Nistp384, "ecdsa-sha2-nistp384"),
      present(publicKey.ecdsaSha2Nistp521, "ecdsa-sha2-nistp521"),
      // Ahead of rsa-sha2-256: the library signs in with an RSA key under the
      // first entry of its kind.
      present(publicKey.rsaWithSha512, "rsa-sha2-512"),
    ].map((algorithm) => new KeyFileSigningAlgorithm(algorithm)),
    present(publicKey.rsaWithSha256, "rsa-sha2-256"),
  );
  config.encryptionAlgorithms.splice(
    0,
    Infinity,
    present(encryption.aes256Gcm, "aes256-gcm@openssh.com"),
    present(encryption.aes256Ctr, "aes256-ctr"),
  );
  config.hmacAlgorithms.splice(
    0,
    Infinity,
    present(hmac.hmacSha512Etm, "hmac-sha2-512-etm@openssh.com"),
    present(hmac.hmacSha256Etm, "hmac-sha2-256-etm@openssh.com"),
    present(hmac.hmacSha512, "hmac-sha2-512"),
    present(hmac.hmacSha256, "hmac-sha2-256"),
  );
  config.protocolExtensions.splice(
    0,
    Infinity,
    SshProtocolExtensionNames.serverSignatureAlgorithms,
  );
  // The library types the list with a const enum, which isolatedModules
  // cannot reference; "publickey" and "password" are its values.
  config.authenticationMethods.splice(
    0,
    Infinity,
    authenticationMethod as (typeof config.authenticationMethods)[number],
  );
  config.enableKeyExchangeGuess = false;
  return config;
}

/** What surrounds one byte of channel data, at its largest: the packet length,
 * the padding length and up to 255 bytes of padding (RFC 4253, section 6), and
 * the message's type, channel, data type and length (RFC 4254, section 5.2,
 * extended data). */
const PACKET_LENGTH_BYTES = 4;
const PADDING_LENGTH_BYTES = 1;
const MAX_PADDING_BYTES = 255;
const ONE_BYTE_DATA_MESSAGE_BYTES = 1 + 4 + 4 + 4 + 1;

/** Room for the packets the channel window does not count, such as those of a
 * key exchange: the longest packet the SSH library reads. */
export const SSH_PACKETS_OUTSIDE_WINDOW_BYTES = 1024 * 1024;

/** The longest packet a server can send one byte of channel data in, under the
 * algorithms the client offers. */
export function largestOneByteDataPacket(): number {
  const { hmacAlgorithms } = createBrowserSshConfiguration();
  return (
    PACKET_LENGTH_BYTES +
    PADDING_LENGTH_BYTES +
    ONE_BYTE_DATA_MESSAGE_BYTES +
    MAX_PADDING_BYTES +
    Math.max(...hmacAlgorithms.map((hmac) => hmac?.digestLength ?? 0))
  );
}

/**
 * The most bytes the client holds from a server before it reads them. A server
 * that keeps to the channel window never has more on the way, whatever the size
 * of its packets: a window full of one-byte packets, each as long as SSH allows
 * (docs/spec/TRANSPORT_BOUNDS.md, Browser SSH unread bound).
 */
export function sshUnreadLimitBytes(): number {
  return (
    SshChannel.defaultMaxWindowSize * largestOneByteDataPacket() +
    SSH_PACKETS_OUTSIDE_WINDOW_BYTES
  );
}

/** What `SftpClient` can have waiting at most, in SSH messages: the WRITEs of
 * one `put()`, each 64 KiB and its header over packets of 32 KiB, and the READs
 * of one `get()`. */
const WRITES_IN_FLIGHT = 32;
const MESSAGES_PER_WRITE = 3;
const READS_IN_FLIGHT = 32;

/** How many times over the limit allows that, for a server that takes smaller
 * packets and for the client's replies and window messages. */
const KEPT_MESSAGES_ROOM = 32;

/** The most messages the client keeps back in one key exchange
 * (docs/spec/TRANSPORT_BOUNDS.md, Messages kept during a key exchange). */
export const SSH_KEPT_MESSAGES_LIMIT =
  (WRITES_IN_FLIGHT * MESSAGES_PER_WRITE + READS_IN_FLIGHT) *
  KEPT_MESSAGES_ROOM;
