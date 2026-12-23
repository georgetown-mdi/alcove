import { z } from "zod";

import {
  enc,
  fromBase64Url,
  toBase64Url,
} from "@alcove/crypto-primitives/crypto";
import { parseBoundedJson } from "@alcove/untrusted-text/boundedJson";
import {
  PartnerProtocolRefusalError,
  type OlderVersionSide,
} from "@alcove/errors/errors";

// The version hello each party sends at the key exchange, and the selection
// both make from the two. Wire shape, what the transcript binds, the selection
// rule and the refusal: docs/spec/KEY_EXCHANGE.md ("The version hello").

// The exchange-protocol version this build writes at the terms exchange and
// offers in its hello. Bumping it is a change to the hello's offer, made
// against docs/spec/PROTOCOL.md ("Protocol-version reconcile at the terms
// exchange"); scripts/check-protocol-version-bump.mjs reads this literal.
// Version 2 masks under P-384 with packed sets (docs/spec/PROTOCOL.md, PSI
// set framing); version 1, P-256 in the engine's protobuf sets, is not
// offered.
/** @internal exported for the protocol-version tests. */
export const PROTOCOL_VERSION = 2;

// The latest encrypted-channel envelope version: byte 0 of each AEAD envelope,
// and on file-sync byte 0 of each binary message file after a party's first.
// Version 2 is the chunked AEAD envelope (docs/spec/CHANNEL_SECURITY.md, "The
// chunked envelope, version 2"); version 1, which encrypts in one call, stays
// offered for a partner on an earlier build.
/** @internal exported for the envelope-version tests. */
export const ENVELOPE_VERSION = 2;

/** The protocol versions this build offers: in the key-exchange hello, and in
 * the file-sync rendezvous hello of a run with no key exchange. */
export const OFFERED_PROTOCOL_VERSIONS: readonly number[] = [PROTOCOL_VERSION];

/** The envelope versions this build offers, where
 * {@link OFFERED_PROTOCOL_VERSIONS} offers its protocol versions. */
export const OFFERED_ENVELOPE_VERSIONS: readonly number[] = [
  1,
  ENVELOPE_VERSION,
];

/** The layers a hello states versions for, in the order the spec lists them. */
export const VERSION_LAYERS = ["kex", "protocol", "envelope"] as const;

/** One layer a hello states versions for. */
export type VersionLayer = (typeof VERSION_LAYERS)[number];

/** Per layer, the integer versions a build offers. */
export type SupportedVersions = Readonly<
  Record<VersionLayer, readonly number[]>
>;

/** Per layer, the version both parties selected. */
export type NegotiatedVersions = Readonly<Record<VersionLayer, number>>;

// A hello is a short JSON object; this bounds the decoded bytes, which the
// prologue length-prefixes in two bytes.
const HELLO_MAX_BYTES = 1024;
const HELLO_MAX_WIRE_LENGTH = Math.ceil(HELLO_MAX_BYTES / 3) * 4;
const HELLO_MAX_VERSIONS_PER_LAYER = 32;
const MAX_VERSION = 0x7fffffff;

/** One layer's offered versions as a hello states them; the file-sync
 * rendezvous hello applies the same rule to its lists. */
export const versionList = z
  .array(z.number().int().min(1).max(MAX_VERSION))
  .min(1)
  .max(HELLO_MAX_VERSIONS_PER_LAYER);

// Not `.strict()`: a member this build does not know is accepted, and the
// transcript still binds it, because the prologue takes the bytes received.
const HelloSchema: z.ZodType<SupportedVersions> = z.object({
  kex: versionList,
  protocol: versionList,
  envelope: versionList,
});

/**
 * The hello this party sends: the UTF-8 JSON of `supported`, one member per
 * layer. These exact bytes enter the transcript on both sides.
 *
 * @internal exported for the key exchange and its tests.
 */
export function encodeHello(
  supported: SupportedVersions,
): Uint8Array<ArrayBuffer> {
  return enc.encode(
    JSON.stringify({
      kex: supported.kex,
      protocol: supported.protocol,
      envelope: supported.envelope,
    }),
  );
}

/** A hello as received: the decoded bytes, and the versions read from them. */
export interface ReceivedHello {
  bytes: Uint8Array<ArrayBuffer>;
  versions: SupportedVersions;
}

/**
 * Reads a partner's hello from its wire form, a base64url string. Undefined on
 * any malformation, which the key exchange fails as its generic
 * authentication failure.
 *
 * @internal exported for the key exchange and its tests.
 */
export function readHello(wire: string): ReceivedHello | undefined {
  if (wire.length > HELLO_MAX_WIRE_LENGTH) return undefined;
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = fromBase64Url(wire);
  } catch {
    return undefined;
  }
  if (bytes.length === 0 || bytes.length > HELLO_MAX_BYTES) return undefined;
  let value: unknown;
  try {
    value = parseBoundedJson(bytes);
  } catch {
    return undefined;
  }
  const parsed = HelloSchema.safeParse(value);
  return parsed.success ? { bytes, versions: parsed.data } : undefined;
}

/** The wire form of a hello's bytes. @internal */
export function helloWire(bytes: Uint8Array<ArrayBuffer>): string {
  return toBase64Url(bytes);
}

/**
 * The Noise prologue: each hello's bytes as received, initiator first, each
 * behind its length as two big-endian bytes, so the pair parses one way.
 *
 * @internal exported for the key exchange and its tests.
 */
export function helloPrologue(
  initiatorHello: Uint8Array<ArrayBuffer>,
  responderHello: Uint8Array<ArrayBuffer>,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(4 + initiatorHello.length + responderHello.length);
  const view = new DataView(out.buffer);
  view.setUint16(0, initiatorHello.length);
  out.set(initiatorHello, 2);
  view.setUint16(2 + initiatorHello.length, responderHello.length);
  out.set(responderHello, 4 + initiatorHello.length);
  return out;
}

/** The outcome of {@link selectVersions}. */
export type VersionSelection =
  | { ok: true; negotiated: NegotiatedVersions }
  | { ok: false; olderVersion: OlderVersionSide };

/**
 * The highest version both sides offer in each layer. The result does not
 * depend on which side is `local`, so both parties select the same versions.
 * With no common version in a layer, names which side's offer lies wholly
 * below the other's, or `"unknown"` where neither does.
 */
export function selectVersions(
  local: SupportedVersions,
  partner: SupportedVersions,
): VersionSelection {
  const negotiated: Partial<Record<VersionLayer, number>> = {};
  for (const layer of VERSION_LAYERS) {
    const selection = selectLayerVersion(local[layer], partner[layer]);
    if (!selection.ok) return selection;
    negotiated[layer] = selection.version;
  }
  return { ok: true, negotiated: negotiated as NegotiatedVersions };
}

/** The outcome of {@link selectLayerVersion}. */
export type LayerVersionSelection =
  { ok: true; version: number } | { ok: false; olderVersion: OlderVersionSide };

/**
 * The selection rule of {@link selectVersions} for one layer: the highest
 * version both lists hold, or with none in common, which side's list lies
 * wholly below the other's.
 */
export function selectLayerVersion(
  local: readonly number[],
  partner: readonly number[],
): LayerVersionSelection {
  const common = local.filter((v) => partner.includes(v));
  if (common.length === 0)
    return { ok: false, olderVersion: olderSide(local, partner) };
  return { ok: true, version: Math.max(...common) };
}

function olderSide(
  local: readonly number[],
  partner: readonly number[],
): OlderVersionSide {
  if (Math.max(...partner) < Math.min(...local)) return "partner";
  if (Math.max(...local) < Math.min(...partner)) return "this-party";
  return "unknown";
}

/** The clause ending a no-common-version refusal, naming the side to update. */
export const OLDER_SIDE_MUST_UPDATE: Readonly<
  Record<OlderVersionSide, string>
> = {
  "this-party": "this party runs the older version and must update",
  partner: "the partner runs the older version and must update",
  unknown: "the party on the older version must update",
};

/**
 * The refusal a party reports when a layer has no version in common, naming
 * the older side where `olderVersion` does. It must stay one of a fixed set of
 * literals holding nothing the partner authored.
 */
export function noCommonVersionMessage(olderVersion: OlderVersionSide): string {
  return (
    "the partner runs a version of Alcove this party cannot exchange with; " +
    OLDER_SIDE_MUST_UPDATE[olderVersion]
  );
}

/** The error {@link noCommonVersionMessage} is thrown as. @internal */
export function noCommonVersionError(
  olderVersion: OlderVersionSide,
): PartnerProtocolRefusalError {
  return new PartnerProtocolRefusalError(noCommonVersionMessage(olderVersion), {
    olderVersion,
  });
}
