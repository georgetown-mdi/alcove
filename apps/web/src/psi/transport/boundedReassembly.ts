// The web app's WebRTC data-channel inbound bound (docs/spec/TRANSPORT_BOUNDS.md):
// every datagram PeerJS's data channel delivers is read through the bounded
// reassembler, `BoundedInboundFrames`, the one the CLI and both WebSocket relay
// paths read through, so every inbound path applies one set of bounds in one
// set of words.

import { ConnectionError, asConnectionError } from "@alcove/errors/errors";
import { BoundedInboundFrames } from "@alcove/webrtc/webrtcInboundBounds";
import { MAX_WEBRTC_FRAME_BYTES } from "@alcove/connection/binaryPackBounds";
import { binaryByteLength } from "@alcove/connection/binaryValue";
import { toFrameBytes } from "@alcove/webrtc/peerjsWire";

import type { DataConnection } from "peerjs";
import type { InboundOutcome } from "@alcove/webrtc/webrtcInboundBounds";

/** A message handed to PeerJS's `_handleDataMessage`: `data` is what the data
 * channel delivered, binary for a PeerJS sender, but a data channel types each
 * message on its own, so a peer can send text on it too. */
interface PeerDataMessage {
  data: unknown;
}

/**
 * The PeerJS `DataConnection` internal the bound replaces: `_handleDataMessage`,
 * the method the binary connection class hands every datagram its data channel
 * delivers to, where PeerJS would unpack it and reassemble chunks with no cap.
 * It is not part of the public `DataConnection` type, so this is a documented
 * dependency assumption; {@link assertChunkReassemblySupported} checks it exists,
 * so a `peerjs` upgrade that renames it fails loud.
 */
interface PeerDataConnection {
  _handleDataMessage: (message: PeerDataMessage) => void;
}

/**
 * The delivered-frame half of the inbound byte bound: returns a terminal
 * `protocol` refusal if `data` is a binary frame larger than `maxBytes`,
 * otherwise `undefined`. Runs at the stable `data` event, so the bound holds at
 * the public layer however the frame reached it. A parsed object/array returns
 * `undefined`: the reassembler's bounds govern it before delivery and the
 * library's count/structure bounds after. Binary is `@alcove/connection`'s
 * brand check (`binaryByteLength`), so an object that only inherits from binary
 * data is not measured as one. The refusal holds only the fixed limit, no peer
 * bytes.
 */
export function checkDeliveredFrameBound(
  data: unknown,
  maxBytes: number = MAX_WEBRTC_FRAME_BYTES,
): ConnectionError | undefined {
  const size = binaryByteLength(data);
  return size !== undefined && size > maxBytes
    ? new ConnectionError(
        `inbound WebRTC frame exceeds its ${maxBytes}-byte size limit`,
        "protocol",
      )
    : undefined;
}

/**
 * Asserts `conn` exposes the PeerJS internal {@link boundChunkReassembly}
 * replaces. Encodes the dependency assumption as a runtime check: a `peerjs`
 * upgrade that renames the method must fail loud (the live browser exchange test
 * installs the bound on every exchange) rather than leave PeerJS reading the
 * channel with no inbound bound. Called before any listener is attached, so a
 * broken assumption fails cleanly with nothing to tear down.
 */
export function assertChunkReassemblySupported(conn: DataConnection): void {
  const probe = conn as unknown as { _handleDataMessage?: unknown };
  if (typeof probe._handleDataMessage !== "function") {
    throw new Error(
      "PeerJS data connection does not expose the internal its inbound " +
        "datagrams are read through (_handleDataMessage); the inbound frame " +
        "bound cannot be installed. Re-verify against the installed peerjs " +
        "version.",
    );
  }
}

/**
 * Replaces `conn`'s `_handleDataMessage` with a read through `bounds`, so no
 * datagram reaches PeerJS's own unpack or reassembly. Each datagram goes to
 * `bounds.accept`, and what it produced is handled as PeerJS's dispatch would
 * handle it: a chunk kept toward a frame not yet whole reports progress, the
 * in-band close sentinel closes the connection, and a whole frame is emitted to
 * the `data` listeners with the length it was received at as a second argument.
 *
 * The first refusal fails the connection through `fail` and is latched: no
 * later datagram is read, and the reassembler, with every partial it holds, is
 * dropped. The peer's close ends the read the same way, without a failure,
 * since PeerJS hands over datagrams already queued when it closes. A throw
 * from a `data` listener or from PeerJS's close fails the connection too,
 * behind a `transport` wrap, so it keeps its own class and is never reported
 * as a frame the peer sent.
 *
 * @param conn     The PeerJS data connection (open or not yet open).
 * @param fail     Latches a terminal failure (the connection's `controls.fail`).
 * @param options  `bounds`, the reassembler to read through, a fresh
 *                 {@link BoundedInboundFrames} unless a test passes one with
 *                 lowered limits; `onPending`, called for each chunk kept
 *                 toward a frame that is not yet whole (the connection's
 *                 `controls.inboundProgress`); and `onCloseSentinel`, called on
 *                 reading the peer's close sentinel, before the close it asks
 *                 for.
 * @returns `requireBinaryFrames`, forwarded to the reassembler (see
 *   `MessageConnection.requireBinaryFrames`).
 * @throws If the PeerJS internal is not as expected (a broken upgrade
 *   assumption).
 */
export function boundChunkReassembly(
  conn: DataConnection,
  fail: (error: ConnectionError) => void,
  options?: {
    bounds?: BoundedInboundFrames;
    onPending?: () => void;
    onCloseSentinel?: () => void;
  },
): { requireBinaryFrames: () => void } {
  assertChunkReassemblySupported(conn);
  // Read out of `options` so that no closure below holds `options.bounds`.
  const onPending = options?.onPending;
  const onCloseSentinel = options?.onCloseSentinel;
  let bounds: BoundedInboundFrames | undefined =
    options?.bounds ?? new BoundedInboundFrames();

  const failClosed = (error: ConnectionError): void => {
    if (bounds === undefined) return;
    bounds = undefined;
    fail(error);
  };

  const dispatch = (outcome: InboundOutcome): void => {
    if (outcome.kind === "pending") {
      onPending?.();
      return;
    }
    if (outcome.kind === "close") {
      onCloseSentinel?.();
      conn.close();
      // After the close, since `failClosed` reports nothing once this is unset.
      bounds = undefined;
      return;
    }
    // PeerJS types its `data` event with one argument; eventemitter3 passes
    // every argument to the listeners.
    (
      conn.emit as (event: "data", data: unknown, bytes: number) => boolean
    ).call(conn, "data", outcome.value, outcome.receivedBytes);
  };

  // PeerJS calls this from the data channel's message handler, where a throw
  // would be dropped and leave the connection waiting.
  (conn as unknown as PeerDataConnection)._handleDataMessage = (
    message: PeerDataMessage,
  ): void => {
    if (bounds === undefined) return;
    let outcome: InboundOutcome;
    try {
      outcome = bounds.accept(toFrameBytes(message.data));
    } catch (error) {
      failClosed(asConnectionError(error, "protocol"));
      return;
    }
    try {
      dispatch(outcome);
    } catch (error) {
      failClosed(asConnectionError(error, "transport"));
    }
  };

  return {
    requireBinaryFrames: () => {
      bounds?.requireBinaryFrames();
    },
  };
}
