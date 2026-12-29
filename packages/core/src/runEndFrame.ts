// The frames that tell the partner this side's run has ended. FileSyncConnection
// reads every frame it writes through isRunEndFrame, so a new kind of abort is
// recognized in the clear and inside the encrypted channel by adding it there.

import { isPartnerAbortFrame } from "@alcove/connection/partnerAbortFrame";

import { isKeyExchangeAbort } from "./keyExchangeAbort.ts";

const runEndEnvelopes = new WeakSet<object>();

/**
 * Whether `frame` tells the partner that this side's run ended: an abort of the
 * terms exchange or past it, an abort of the key exchange, or an envelope that
 * holds one ({@link markRunEndEnvelope}).
 */
export function isRunEndFrame(frame: unknown): boolean {
  return (
    isPartnerAbortFrame(frame) ||
    isKeyExchangeAbort(frame) ||
    (typeof frame === "object" && frame !== null && runEndEnvelopes.has(frame))
  );
}

/** Marks `envelope`, the encrypted form of a frame {@link isRunEndFrame}
 * recognizes, for the connection that writes it. */
export function markRunEndEnvelope(envelope: Uint8Array): void {
  runEndEnvelopes.add(envelope);
}
