import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import {
  bytesEqual,
  fromBase64Url,
  hkdfDerive,
  hmacSha256,
  toBase64Url,
} from "@alcove/crypto-primitives/crypto";

// The rotation history: a verifier per retired secret, and the proofs and
// behind notices the key exchange makes under them when no secret matches.
// Construction and labels: docs/spec/SHARED_SECRET_ROTATION.md ("The rotation
// history").

/**
 * The derivations of the `alcove-rotation-history-v2:` label family. Frozen
 * so the label-space test reads the set the code derives under.
 */
export const ROTATION_HISTORY_DERIVATIONS = Object.freeze([
  "verifier",
  "proof-initiator",
  "proof-responder",
  "notice-initiator",
  "notice-responder",
] as const);

type RotationHistoryDerivation = (typeof ROTATION_HISTORY_DERIVATIONS)[number];

/** The most verifiers a handshake checks: the newest ones. */
export const ROTATION_HISTORY_MAX_ENTRIES = 64;

/** The byte length of a history verifier. */
export const HISTORY_VERIFIER_BYTES = 32;

/** The largest count a behind notice may state: a 32-bit unsigned integer. */
export const BEHIND_NOTICE_MAX_COUNT = 0xffff_ffff;

/** One retired secret's entry in the rotation history. */
export interface RotationHistoryEntry {
  /** The verifier of the retired secret, base64url, 32 bytes. */
  verifier: string;
  /** The retired secret's own `expires`, after which the entry is dropped. */
  expires?: string;
}

/**
 * The history a rotation write stores: the {@link ROTATION_HISTORY_MAX_ENTRIES}
 * newest entries of `history`, then the entries at the oldest end removed
 * while their `expires` is at or before `now`. An expired entry newer than one
 * still in force keeps its place, since the handshake counts rotations by
 * position (docs/spec/SHARED_SECRET_ROTATION.md, "The rotation history").
 *
 * @param history     newest first, the entry of any secret the write retires
 *                    already at its head.
 * @param now         the instant of the write, UTC milliseconds.
 * @param parseInstant the instant an `expires` denotes, UTC milliseconds; an
 *                    entry it reads as `NaN` is removed as expired.
 */
export function pruneRotationHistory(
  history: ReadonlyArray<RotationHistoryEntry>,
  now: number,
  parseInstant: (value: string) => number,
): RotationHistoryEntry[] {
  const kept = history.slice(0, ROTATION_HISTORY_MAX_ENTRIES);
  while (kept.length > 0) {
    const { expires } = kept[kept.length - 1]!;
    if (expires === undefined || parseInstant(expires) > now) break;
    kept.pop();
  }
  return kept;
}

function historyLabel(derivation: RotationHistoryDerivation): string {
  return `alcove-rotation-history-v2:${derivation}`;
}

/**
 * The history verifier of a 32-byte secret:
 * `HKDF(secret, "alcove-rotation-history-v2:verifier", 32)`.
 * @internal
 */
export async function historyVerifierBytes(
  secret: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  return hkdfDerive(secret, historyLabel("verifier"), HISTORY_VERIFIER_BYTES);
}

/** The history verifier of a base64url shared secret, base64url. */
export async function deriveHistoryVerifier(
  sharedSecret: string,
): Promise<string> {
  return toBase64Url(await historyVerifierBytes(fromBase64Url(sharedSecret)));
}

/**
 * Whether `verifier`, a stored base64url history verifier, is the verifier of
 * the base64url `sharedSecret`. The 32 derived bytes are compared in constant
 * time; the base64url decoding of either value is not.
 */
export async function isHistoryVerifierOf(
  verifier: string,
  sharedSecret: string,
): Promise<boolean> {
  return bytesEqual(
    fromBase64Url(verifier),
    await historyVerifierBytes(fromBase64Url(sharedSecret)),
  );
}

/** The two ephemeral shares of one handshake, as sent, and the key-agreement
 * derivation's history block. */
export interface HandshakeShares {
  initiatorShare: Uint8Array<ArrayBuffer>;
  responderShare: Uint8Array<ArrayBuffer>;
  historyInput: Uint8Array<ArrayBuffer>;
}

function concat(
  ...parts: Array<Uint8Array<ArrayBuffer>>
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function historyMac(
  verifier: Uint8Array<ArrayBuffer>,
  derivation: RotationHistoryDerivation,
  shares: HandshakeShares,
  prefix: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await hkdfDerive(
    concat(verifier, shares.historyInput),
    historyLabel(derivation),
    32,
  );
  return hmacSha256(
    key,
    concat(prefix, shares.initiatorShare, shares.responderShare),
  );
}

/**
 * The history proof `sender` makes under the verifier of its own current
 * secret: `HMAC(HKDF(verifier || k_his, proof label), e_I || e_R)`.
 * @internal
 */
export async function historyProof(
  verifier: Uint8Array<ArrayBuffer>,
  sender: HandshakeRole,
  shares: HandshakeShares,
): Promise<Uint8Array<ArrayBuffer>> {
  return historyMac(
    verifier,
    sender === "initiator" ? "proof-initiator" : "proof-responder",
    shares,
    new Uint8Array(0),
  );
}

function countBytes(count: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, count);
  return out;
}

/**
 * The behind notice `sender` makes under the verifier of the peer's secret,
 * stating `count`: `HMAC(HKDF(verifier || k_his, notice label), u32(count) ||
 * e_I || e_R)`.
 * @internal
 */
export async function behindNotice(
  verifier: Uint8Array<ArrayBuffer>,
  sender: HandshakeRole,
  count: number,
  shares: HandshakeShares,
): Promise<Uint8Array<ArrayBuffer>> {
  return historyMac(
    verifier,
    sender === "initiator" ? "notice-initiator" : "notice-responder",
    shares,
    countBytes(count),
  );
}

/**
 * A history as the handshake checks it: newest first, with `undefined` in the
 * place of an entry that is not checked, so each later position still counts
 * rotations.
 */
export type CheckedHistory = ReadonlyArray<Uint8Array<ArrayBuffer> | undefined>;

/**
 * The position, counted from 1 at the newest, of the first verifier in
 * `history` under which `proof` is `sender`'s proof, or `undefined`. Every
 * entry is checked whatever matches, so the work is the history's length.
 */
export async function matchHistoryProof(
  history: CheckedHistory,
  proof: Uint8Array<ArrayBuffer>,
  sender: HandshakeRole,
  shares: HandshakeShares,
): Promise<number | undefined> {
  let position: number | undefined;
  for (const [index, verifier] of history.entries()) {
    if (verifier === undefined) continue;
    const matches = bytesEqual(
      proof,
      await historyProof(verifier, sender, shares),
    );
    if (matches && position === undefined) position = index + 1;
  }
  return position;
}
