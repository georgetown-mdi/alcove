import {
  ConnectionError,
  DeliveryUnconfirmedError,
  InternalConsistencyError,
  asConnectionError,
  markStatesItsOwnNextStep,
} from "@alcove/errors/errors";
import { deriveAeadKey, type AuthResult } from "./auth.ts";
import {
  isRunEndFrame,
  markRunEndEnvelope,
} from "@alcove/connection/runEndFrame";
import { enc } from "@alcove/crypto-primitives/crypto";
import { type MessageConnection } from "@alcove/connection/messageConnection";
import { MAX_FRAME_SIZE_BYTES } from "@alcove/connection/frameSize";
import { binaryBytes } from "@alcove/connection/binaryValue";
import { fileSyncMessageFileBytes } from "@alcove/connection/fileSyncOutboundBound";
import {
  parseBoundedJson,
  JsonStructureBoundError,
} from "@alcove/untrusted-text/boundedJson";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import {
  ENVELOPE_VERSION,
  OFFERED_ENVELOPE_VERSIONS,
} from "@alcove/connection/versionHello";
import {
  AEAD_CHUNK_PLAINTEXT_BYTES,
  CHUNKED_ENVELOPE_HEADER_BYTES,
  CHUNKED_ENVELOPE_VERSION,
  AEAD_TAG_BYTES,
  chunkLayout,
  decryptChunkedInPlace,
  encryptChunked,
} from "@alcove/connection/chunkedAead";
import {
  AEAD_ENVELOPE_OVERHEAD_BYTES,
  aeadEnvelopeOverheadBytes,
  MAX_AEAD_FRAME_BYTES,
} from "@alcove/connection/envelopeSize";

// Leading byte of the binary AEAD envelope: the negotiated envelope version,
// this build's latest by default. A frame whose first byte is not that
// value, or that is not binary at all (a Uint8Array or an ArrayBuffer), is
// rejected as a security failure rather than silently misparsed. A change to
// the envelope layout (the IV/ciphertext/tag order or widths) is a new
// envelope version offered in the hello (docs/spec/KEY_EXCHANGE.md, "The version
// hello").
/** @internal */
export const AEAD_ENVELOPE_VERSION = ENVELOPE_VERSION;

export { CHUNKED_ENVELOPE_VERSION };

// First byte of the pre-encryption plaintext, preserving the original payload's
// type across the wire. It lives INSIDE the authenticated ciphertext, so the
// transport admin can neither read it nor flip it to reroute JSON/binary
// handling without failing the GCM tag. Without this tag a Uint8Array would
// round-trip as a plain object and the PSI protocol, which reads its sets as
// bytes, would fail. `TYPE_JSON` payloads are UTF-8 JSON; `TYPE_BINARY`
// payloads are the raw bytes of a Uint8Array.
/** @internal */
export const TYPE_JSON = 0;
/** @internal */
const TYPE_BINARY = 1;

// Byte offset within the 12-byte IV where the 8-byte big-endian sequence
// number is written (preceded by 4 zero bytes the sender writes and GCM
// authenticates, but that the receiver does not separately validate). Both the
// encode path (seqToIv) and the decode path (handleInbound) must agree on it.
/** @internal */
export const IV_SEQ_OFFSET = 4;

/**
 * The refusal of a JSON message over the limit
 * {@link MessageConnection.setInboundJsonMessageCap} sets.
 */
export const JSON_MESSAGE_OVER_LIMIT_MESSAGE =
  "Your partner sent a message that is larger than this step of the " +
  "exchange allows, so the run stopped without reading it. Ask your partner " +
  "to run the same Alcove version as you, then run again.";

// A frame this layer or the transport refused, as opposed to a connection
// closed or lost.
function isRefusal(error: ConnectionError): boolean {
  return error.kind === "security" || error.kind === "protocol";
}

/**
 * Wraps any {@link MessageConnection} and transparently encrypts all outbound
 * messages and decrypts all inbound messages using AES-256-GCM. This is a
 * decorator: it implements {@link MessageConnection} itself and delegates the
 * actual transport to the inner connection, so the SFTP/filedrop admin sees
 * only opaque ciphertext envelopes.
 *
 * Two direction-specific keys are derived from the session key via
 * {@link deriveAeadKey}:
 * - initiator -> responder: `deriveAeadKey(sessionKey, "initiator-to-responder")`
 * - responder -> initiator: `deriveAeadKey(sessionKey, "responder-to-initiator")`
 *
 * The two keys are kept distinct (never collapsed to one shared key): both
 * directions start their counter at 0 and the nonce includes no direction
 * partition, so a single shared key would encrypt the initiator's seq=0 and the
 * responder's seq=0 under the same key/IV pair, and AES-GCM nonce reuse under
 * one key is catastrophic. One key per direction makes that reuse impossible
 * because each key is used by exactly one sender.
 *
 * Envelope version 2 encrypts the same plaintext in chunks, each with its own
 * nonce and tag ({@link encryptChunked}, docs/spec/CHANNEL_SECURITY.md, "The
 * chunked envelope, version 2"); the sequence checks below apply to both.
 * Version 1's wire format: a binary envelope `version || IV || ciphertext ||
 * 16-byte GCM tag`, encoded as raw bytes (no base64url, no JSON wrapper) so the transport
 * stores it byte-for-byte. `version` is a single leading format marker
 * ({@link AEAD_ENVELOPE_VERSION}); IV is 12 bytes: 4 leading bytes (zeroed by
 * the sender) followed by an 8-byte big-endian sequence number. Those leading
 * bytes are part of the GCM IV, so they are authenticated - tampering with them
 * fails the tag - but the receiver does not separately validate that they are
 * zero. The encrypted plaintext is a 1-byte type tag (`0` = JSON object, `1` =
 * Uint8Array) followed by the payload (UTF-8 JSON or raw bytes respectively);
 * the tag stays INSIDE the authenticated ciphertext - never promoted to a
 * cleartext envelope field - and preserves the distinction between binary frames
 * and JSON control messages that the underlying transport's own serialization
 * would otherwise collapse. The sequence number increments by
 * exactly one per sender. Any inbound message whose sequence number is not
 * exactly one greater than the last accepted sequence number - whether it
 * repeats or precedes it (replay/reorder) or skips ahead (a dropped or withheld
 * frame) - or whose GCM authentication tag fails, is rejected: {@link receive}
 * rejects with a {@link ConnectionError} of kind `"security"` and the wrapper is
 * permanently dead. A `"security"` failure is distinguishable from a plain
 * transport drop so a forged, replayed, or omitted frame is never mistaken for
 * an ordinary disconnect.
 *
 * This layer detects replay, reordering, tampering (a failed GCM tag), and
 * mid-stream omission: a strict gap check rejects any inbound sequence number
 * that skips ahead of the expected next value, so a dropped or withheld frame
 * between two delivered frames is caught here as a `"security"` failure. What it
 * still does NOT detect is a truncated tail: a stream that simply stops is
 * indistinguishable at this layer from a clean end, because no AEAD tag can
 * authenticate the ABSENCE of a frame. That residual is not closed with an
 * end-of-stream marker: the PSI protocol above is self-driven lockstep, so in
 * the common case the receiver knows from its own message script whether
 * another frame is due, and a missing tail shows up as a stalled `receive()`
 * (an inactivity timeout). A marker could only reclassify that timeout, not
 * detect the omission any sooner. This lockstep assumption holds
 * unconditionally within the implemented one-to-one cardinality: both parties
 * run every agreed key, so the two scripts cannot diverge. See
 * docs/spec/CHANNEL_SECURITY.md.
 *
 * This decorator is single-consumer: it assumes at most one send() and one
 * receive() in flight at a time, matching MessageConnection's lockstep usage
 * across this codebase. Concurrent send()s or concurrent receive()s are not
 * supported - they would race the per-direction sequence counters - so no
 * failure is ever latched between an await and its continuation, and the sticky
 * `failed` latch only needs to be observed at the start of the next send()/
 * receive(). A close() concurrent with a parked receive() IS supported: the
 * inner connection cancels the parked receive with kind "closed", which
 * passes through unchanged.
 *
 * It declares every optional member of {@link MessageConnection}, so one
 * added there fails to compile here until this layer answers it, except
 * `requireBinaryFrames`: {@link EncryptedMessageConnection.create} calls it on
 * the inner connection, and this layer refuses a frame that is not binary
 * itself.
 *
 * Construct via the static {@link EncryptedMessageConnection.create} factory.
 */
export class EncryptedMessageConnection implements Required<
  Omit<MessageConnection, "requireBinaryFrames">
> {
  private readonly inner: MessageConnection;
  private readonly sendKey: CryptoKey;
  private readonly recvKey: CryptoKey;
  private sendSeq = 0;
  private recvSeq = -1;
  // Sticky terminal error: undefined while live, set to the first failure's
  // ConnectionError once dead, which only a refusal met while reading queued
  // frames replaces (fail()). Every subsequent send rejects with this same
  // latched error, and so does every receive once no frame is left for it to
  // read (failedOnSend), mirroring QueuedMessageConnection's terminal state.
  private failed: ConnectionError | undefined = undefined;
  // Whether the latched failure is the inner connection's own on a send. The
  // frames it queued before that failure stay readable then, through the same
  // checks, until one fails them or this side closes.
  private failedOnSend = false;
  // Whether the last send() rejected in the inner send, not before it.
  private failedSendReachedInner = false;
  // Memoized inner-teardown promise: undefined until the first teardown, then
  // the single in-flight/settled inner.close() promise. Makes inner teardown
  // run exactly once whether triggered by a terminal failure or by close().
  // It never rejects; an unconfirmed-delivery rejection of the inner close is
  // kept beside it for close() to report.
  private innerClosed: Promise<void> | undefined = undefined;
  private innerDeliveryUnconfirmed: DeliveryUnconfirmedError | undefined =
    undefined;
  // The latch close() sets, kept so terminated() can tell this side's own
  // close from a failure the wrapper detected.
  private readonly closeLatch = new ConnectionError(
    "EncryptedMessageConnection: cannot use a closed connection",
    "usage",
  );

  /** The envelope version every frame on this channel is written and read under. */
  readonly envelopeVersion: number;

  // The per-exchange inbound frame cap, set by setInboundFrameCap and clamped
  // to the largest envelope this layer opens; undefined holds a frame to
  // MAX_FRAME_SIZE_BYTES.
  private inboundFrameCap: number | undefined;

  // The most bytes of JSON text a message may hold, set by
  // setInboundJsonMessageCap; undefined sets no limit.
  private inboundJsonMessageCap: number | undefined;

  private constructor(
    inner: MessageConnection,
    sendKey: CryptoKey,
    recvKey: CryptoKey,
    envelopeVersion: number,
  ) {
    this.inner = inner;
    this.sendKey = sendKey;
    this.recvKey = recvKey;
    this.envelopeVersion = envelopeVersion;
  }

  /**
   * Derive the per-direction AEAD keys from the session key and construct the
   * decorator over `inner`. `role` must be this peer's handshake role; the two
   * peers must pass complementary roles (one "initiator", one "responder") so
   * each side's send key matches the other's receive key. A role mismatch is
   * not detected here - it shows up later as a "security" decrypt failure on the
   * first received frame, not as a construction error. The session key must be
   * 32 bytes (the AES-256 key length); a wrong length throws a "usage"
   * {@link ConnectionError}.
   *
   * `keying` is the key exchange's `AuthResult`, whose session key and
   * negotiated envelope version this takes; every envelope this side writes
   * holds that version and every envelope it reads must. A bare session key,
   * from no key exchange, keys the channel at {@link AEAD_ENVELOPE_VERSION}. A
   * version this build does not implement throws an
   * {@link InternalConsistencyError}.
   */
  static async create(
    inner: MessageConnection,
    keying:
      Pick<AuthResult, "sessionKey" | "negotiated"> | Uint8Array<ArrayBuffer>,
    role: HandshakeRole,
  ): Promise<EncryptedMessageConnection> {
    const [sessionKey, envelopeVersion] = ArrayBuffer.isView(keying)
      ? [keying, AEAD_ENVELOPE_VERSION]
      : [keying.sessionKey, keying.negotiated.envelope];
    if (!OFFERED_ENVELOPE_VERSIONS.includes(envelopeVersion))
      throw new InternalConsistencyError(
        `EncryptedMessageConnection: envelope version ${envelopeVersion} is ` +
          "not one this build implements",
      );
    // Validate the session-key length up front. HKDF accepts any-length input,
    // so a wrong-length key would NOT throw - it would silently derive a
    // different 32-byte AEAD key, and the mismatch would show up only later as
    // opaque GCM tag failures. The session key is always 32 bytes, so a
    // wrong length is an upstream bug; fail loudly here with a clear "usage"
    // error rather than letting it degrade into a decryption mystery.
    if (sessionKey.length !== 32) {
      throw new ConnectionError(
        `EncryptedMessageConnection: session key must be 32 bytes, got ${sessionKey.length}`,
        "usage",
      );
    }

    // This layer refuses any frame that is not binary, so the transport may
    // refuse one before parsing it. Called before the first await, so no frame
    // the transport reads during key derivation is parsed.
    inner.requireBinaryFrames?.();

    // No buffering dance is needed here: an encrypted frame that arrives during
    // this async key derivation sits in the inner connection's FIFO until the
    // first receive() pulls it, so nothing is dropped.
    const [initiatorBytes, responderBytes] = await Promise.all([
      deriveAeadKey(sessionKey, "initiator-to-responder"),
      deriveAeadKey(sessionKey, "responder-to-initiator"),
    ]);

    const [sendBytes, recvBytes] =
      role === "initiator"
        ? [initiatorBytes, responderBytes]
        : [responderBytes, initiatorBytes];

    const [sendKey, recvKey] = await Promise.all([
      crypto.subtle.importKey("raw", sendBytes, { name: "AES-GCM" }, false, [
        "encrypt",
      ]),
      crypto.subtle.importKey("raw", recvBytes, { name: "AES-GCM" }, false, [
        "decrypt",
      ]),
    ]);

    return new EncryptedMessageConnection(
      inner,
      sendKey,
      recvKey,
      envelopeVersion,
    );
  }

  // Latch a terminal error and return the latched one for the caller to throw.
  // The latch keeps the first error, with one exception: while failedOnSend, a
  // refusal (`security` or `protocol`) replaces the send's error, so a run that
  // found a bad frame among the queued ones does not report a lost connection.
  // Either way the reading of queued frames ends here. On the first latch the
  // inner transport is torn down (fire-and-forget), mirroring
  // QueuedMessageConnection.fail(): a terminal failure - a detected forgery or
  // replay above all - must not leave the underlying SFTP/filedrop connection
  // live waiting on the caller to remember to close().
  private fail(error: ConnectionError): ConnectionError {
    const first = this.failed;
    const latched =
      first === undefined || (this.failedOnSend && isRefusal(error))
        ? error
        : first;
    this.failed = latched;
    this.failedOnSend = false;
    if (first === undefined) void this.closeInner();
    return latched;
  }

  // Tear the inner transport down exactly once. Memoizing the promise makes
  // close() idempotent at this layer (rather than borrowing the inner
  // connection's own idempotency guard) and lets close() await the same
  // teardown a prior fail() may have already started. A teardown fail() starts
  // is not awaited by anyone, so an unconfirmed-delivery rejection is recorded
  // for close() to report; any other teardown failure is swallowed, as the
  // MessageConnection.close contract allows only that one rejection.
  private closeInner(): Promise<void> {
    return (this.innerClosed ??= Promise.resolve(this.inner.close()).catch(
      (reason: unknown) => {
        if (reason instanceof DeliveryUnconfirmedError)
          this.innerDeliveryUnconfirmed = reason;
      },
    ));
  }

  private seqToIv(seq: number): Uint8Array<ArrayBuffer> {
    const iv = new Uint8Array(12) as Uint8Array<ArrayBuffer>;
    new DataView(iv.buffer).setBigUint64(IV_SEQ_OFFSET, BigInt(seq), false);
    return iv;
  }

  // Envelope version 1: a 1-byte version marker, the 12-byte IV, then the
  // ciphertext+tag of `typeTag || payload`, encrypted in one call. The type
  // tag stays inside the authenticated ciphertext.
  private async encryptSingleCall(
    seq: number,
    typeTag: number,
    payload: Uint8Array,
  ): Promise<Uint8Array<ArrayBuffer>> {
    const plaintext = new Uint8Array(
      1 + payload.length,
    ) as Uint8Array<ArrayBuffer>;
    plaintext[0] = typeTag;
    plaintext.set(payload, 1);
    const iv = this.seqToIv(seq);
    const cipher = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        this.sendKey,
        plaintext,
      ),
    );
    const envelope = new Uint8Array(
      1 + 12 + cipher.length,
    ) as Uint8Array<ArrayBuffer>;
    envelope[0] = this.envelopeVersion;
    envelope.set(iv, 1);
    envelope.set(cipher, 13);
    return envelope;
  }

  async send(data: unknown): Promise<void> {
    this.failedSendReachedInner = false;
    if (this.failed !== undefined) throw this.failed;

    if (this.sendSeq > Number.MAX_SAFE_INTEGER) {
      // Route through fail() so overflow latches the wrapper like every other
      // terminal failure: every later send/receive then rejects with this same
      // error object. Kept kind "security" - refusing to reuse a nonce is a
      // cryptographic safety guard that must never be silently retried, which
      // is exactly the "security" contract.
      throw this.fail(
        new ConnectionError(
          "EncryptedMessageConnection: sequence number overflow; refusing to reuse nonce",
          "security",
        ),
      );
    }

    // Serialize the payload before consuming a sequence number, so a pre-counter
    // failure (a circular-reference payload throwing in JSON.stringify, or the
    // un-serializable guard below) does not burn a counter value and the
    // connection stays usable. The counter still advances synchronously below,
    // before the encrypt and inner.send awaits, so two concurrent sends can
    // never peek the same value and reuse an AES-GCM nonce. That synchronous
    // advance is fully compatible with the receiver's strict gap detection: if
    // the encrypt or inner.send then fails, the wrapper latches terminal and no
    // later frame is ever sent, so a consumed-but-unsent counter value can only
    // truncate the tail - it never leaves a gap between two delivered frames for
    // the receiver to mistake for an attack (see docs/spec/CHANNEL_SECURITY.md).
    let typeTag: number;
    let payload: Uint8Array;
    if (data instanceof Uint8Array) {
      typeTag = TYPE_BINARY;
      payload = data;
    } else {
      // JSON.stringify rejects an un-encodable value two ways, both caller
      // misuse caught here at the sender with a "usage" error, before any
      // sequence number is consumed, and without latching (one bad argument is
      // not a terminal fault, so the connection stays usable): it THROWS a
      // TypeError for a BigInt or a circular reference, and it RETURNS undefined
      // for undefined / a function / a symbol. Either way, reject at the right
      // end rather than encoding the result and letting the receiver reject the
      // frame as a misleading "not valid JSON" security failure.
      let serialized: string | undefined;
      try {
        serialized = JSON.stringify(data);
      } catch (err) {
        throw new ConnectionError(
          "EncryptedMessageConnection: cannot send a value that is not JSON-" +
            "serializable (e.g. a BigInt or a circular reference)",
          "usage",
          { cause: err },
        );
      }
      if (serialized === undefined) {
        throw new ConnectionError(
          "EncryptedMessageConnection: cannot send a value with no JSON representation " +
            "(undefined, a function, or a symbol)",
          "usage",
        );
      }
      typeTag = TYPE_JSON;
      payload = enc.encode(serialized);
    }

    const seq = this.sendSeq++;

    let envelope: Uint8Array<ArrayBuffer>;
    try {
      envelope =
        this.envelopeVersion === CHUNKED_ENVELOPE_VERSION
          ? await encryptChunked(
              this.sendKey,
              this.envelopeVersion,
              seq,
              typeTag,
              payload,
              AEAD_CHUNK_PLAINTEXT_BYTES,
            )
          : await this.encryptSingleCall(seq, typeTag, payload);
    } catch (err) {
      // A failure to encrypt our OWN outbound data is not tampering: the
      // realistic causes are local runtime faults (resource exhaustion, a
      // crypto-subsystem error), out of anyone's control. Classify as
      // "transport" - not the caller's fault, a retry is reasonable, and never
      // "security" - keeping the underlying error as the cause. A dedicated
      // "system" kind for non-attributable runtime faults was considered and
      // deferred (see docs/notes/connection-error-kind-taxonomy.md).
      throw this.fail(
        new ConnectionError(
          "EncryptedMessageConnection: failed to encrypt outbound message " +
            "(local crypto/runtime fault)",
          "transport",
          { cause: err },
        ),
      );
    }

    if (isRunEndFrame(data)) markRunEndEnvelope(envelope);

    try {
      await this.inner.send(envelope);
    } catch (err) {
      this.failedSendReachedInner = true;
      // A transport-layer send failure makes this wrapper terminal too (the
      // MessageConnection.send contract), so latch it rather than letting it
      // escape with this.failed still undefined. asConnectionError passes an
      // inner ConnectionError through unchanged, preserving its kind.
      // A send that settles after the latch leaves failedOnSend as it stands.
      if (this.failed !== undefined) throw this.failed;
      const latched = this.fail(asConnectionError(err, "transport"));
      this.failedOnSend = true;
      throw latched;
    }
  }

  async receive(timeoutMs?: number): Promise<unknown> {
    const readsQueued =
      this.failedOnSend && this.inner.nextQueuedMessageBytes?.() !== undefined;
    if (this.failed !== undefined && !readsQueued) throw this.failed;
    let data: unknown;
    try {
      data = await this.inner.receive(timeoutMs);
    } catch (err) {
      // Symmetric with send(): a fresh inner transport failure latches the
      // wrapper so every later send/receive fast-fails with the same error. But
      // if a concurrent path already latched - an explicit close() sets
      // this.failed and then tears the inner connection down - the rejection
      // here is that teardown's cancellation. A receive parked at close() time
      // has the inner connection's "closed" kind, so it passes through
      // unchanged. asConnectionError passes an existing ConnectionError through
      // untouched (preserving that "closed" kind) and wraps anything else, so
      // receive() always rejects with a ConnectionError per the
      // MessageConnection contract. A refusal met while reading queued frames
      // goes to fail(), which latches it.
      const error = asConnectionError(err, "transport");
      if (this.failed === undefined || (this.failedOnSend && isRefusal(error)))
        throw this.fail(error);
      throw error;
    }
    return this.handleInbound(data);
  }

  // Envelope version 1: the plaintext of `version || IV || ciphertext || tag`,
  // or undefined where the tag fails.
  private async decryptSingleCall(
    bytes: Uint8Array<ArrayBuffer>,
  ): Promise<Uint8Array<ArrayBuffer> | undefined> {
    try {
      return new Uint8Array(
        await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: bytes.slice(1, 13) },
          this.recvKey,
          bytes.subarray(13),
        ),
      );
    } catch {
      return undefined;
    }
  }

  // Validates, decrypts, and unwraps one inbound envelope, returning the
  // original message. Any integrity/replay/ordering/format failure latches a
  // `"security"` ConnectionError and throws it; a transport drop from
  // inner.receive propagates unchanged.
  private async handleInbound(data: unknown): Promise<unknown> {
    // The browser WebRTC transport hands a sent Uint8Array over as an
    // ArrayBuffer, so that is read as the same bytes. A value that only
    // inherits from either is not binary.
    const bytes = binaryBytes(data);
    if (bytes === undefined) {
      throw this.fail(
        new ConnectionError(
          "EncryptedMessageConnection: received invalid envelope",
          "security",
        ),
      );
    }

    // Binary length bound. The transport read layer already refuses an over-cap
    // inbound file before reading it (see MAX_FRAME_SIZE_BYTES and
    // docs/spec/TRANSPORT_BOUNDS.md); this is the same cap applied here as
    // defense-in-depth.
    if (bytes.length > (this.inboundFrameCap ?? MAX_FRAME_SIZE_BYTES)) {
      throw this.fail(
        new ConnectionError(
          "EncryptedMessageConnection: envelope exceeds the maximum frame size",
          "security",
        ),
      );
    }

    // Minimum: under version 1, the version byte, the 12-byte IV and the
    // 16-byte GCM tag (zero-length ciphertext); under version 2, the version
    // byte, the sequence number, and one chunk of one byte and its tag.
    const chunked = this.envelopeVersion === CHUNKED_ENVELOPE_VERSION;
    const minBytes = chunked
      ? CHUNKED_ENVELOPE_HEADER_BYTES + 1 + AEAD_TAG_BYTES
      : 1 + 12 + AEAD_TAG_BYTES;
    if (bytes.length < minBytes) {
      throw this.fail(
        new ConnectionError(
          "EncryptedMessageConnection: envelope is too short",
          "security",
        ),
      );
    }

    // Version/format marker. A wrong value -- a different envelope layout, or a
    // frame from an incompatible build -- fails cleanly here instead of being
    // misparsed as the start of the IV.
    if (bytes[0] !== this.envelopeVersion) {
      throw this.fail(
        new ConnectionError(
          `EncryptedMessageConnection: unsupported envelope version ${bytes[0]}`,
          "security",
        ),
      );
    }

    if (
      chunked &&
      chunkLayout(bytes.length, AEAD_CHUNK_PLAINTEXT_BYTES) === undefined
    ) {
      throw this.fail(
        new ConnectionError(
          "EncryptedMessageConnection: envelope ends in a chunk too short to hold a tag and a byte",
          "security",
        ),
      );
    }

    const seqBig = new DataView(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength,
    ).getBigUint64(chunked ? 1 : 1 + IV_SEQ_OFFSET, false);
    // A legitimate sender caps its counter at Number.MAX_SAFE_INTEGER, so any
    // higher value is proof of injection. Comparing as BigInt avoids Number()
    // precision loss above 2^53 that would let a crafted IV slip past the
    // replay guard below.
    if (seqBig > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw this.fail(
        new ConnectionError(
          "EncryptedMessageConnection: inbound sequence number exceeds safe integer range",
          "security",
        ),
      );
    }
    const seq = Number(seqBig);

    if (seq <= this.recvSeq) {
      throw this.fail(
        new ConnectionError(
          `EncryptedMessageConnection: replay or out-of-order message rejected ` +
            `(seq=${seq}, last accepted=${this.recvSeq})`,
          "security",
        ),
      );
    }

    // Strict gap detection: the only acceptable next sequence number is exactly
    // one past the last accepted. A forward jump is proof that one or more
    // frames the sender emitted never arrived - a transport-level attacker (for
    // SFTP, the server admin) selectively dropping or withholding frames. The
    // replay guard above rejects seq <= recvSeq; this rejects the complementary
    // seq > recvSeq + 1, so together they pin the inbound stream to a
    // contiguous, strictly increasing sequence with no omissions in the middle.
    // This never false-alarms on a legitimate sender-side gap: a send that
    // consumes a counter value but then fails to transmit (an encrypt fault or
    // an inner.send failure) latches the wrapper terminal, so no later frame is
    // ever sent - a skipped value can only truncate the tail, never leave a gap
    // between two delivered frames. Tail truncation is a separate, deferred
    // concern (see docs/spec/CHANNEL_SECURITY.md).
    if (seq > this.recvSeq + 1) {
      throw this.fail(
        new ConnectionError(
          `EncryptedMessageConnection: dropped or withheld frame detected; ` +
            `inbound sequence number skipped ahead ` +
            `(seq=${seq}, expected=${this.recvSeq + 1})`,
          "security",
        ),
      );
    }

    // This assignment must stay below the replay and gap guards above, which
    // both compare against the pre-reservation recvSeq. Hoisting it would
    // silence the gap guard (seq > seq + 1 is never true) and make the replay
    // guard reject every frame.
    // Reserve the sequence number synchronously, before the await below: two
    // inbound frames delivered before the first decrypt resolves would
    // otherwise both read the same stale recvSeq and both pass the guard
    // above. A frame that subsequently fails decryption still advances
    // recvSeq, but the failure latch makes the wrapper permanently dead, so no
    // later frame is observed and the advance has no effect. In the pull model
    // only one decrypt is ever in flight so the race cannot occur structurally,
    // but the guard costs nothing and a future concurrent caller would need it.
    this.recvSeq = seq;

    // Under version 2 the plaintext is decrypted into the envelope's own bytes
    // and released only once the final chunk verifies.
    const plain = chunked
      ? await decryptChunkedInPlace(
          this.recvKey,
          bytes,
          seq,
          AEAD_CHUNK_PLAINTEXT_BYTES,
        )
      : await this.decryptSingleCall(bytes);
    if (plain === undefined) {
      throw this.fail(
        new ConnectionError(
          "EncryptedMessageConnection: AES-GCM authentication tag verification failed",
          "security",
        ),
      );
    }
    if (plain.length < 1) {
      throw this.fail(
        new ConnectionError(
          "EncryptedMessageConnection: decrypted payload is empty",
          "security",
        ),
      );
    }

    const tag = plain[0];
    if (tag === TYPE_BINARY) {
      return plain.subarray(1);
    } else if (tag === TYPE_JSON) {
      if (
        this.inboundJsonMessageCap !== undefined &&
        plain.length - 1 > this.inboundJsonMessageCap
      ) {
        throw this.fail(
          markStatesItsOwnNextStep(
            new ConnectionError(JSON_MESSAGE_OVER_LIMIT_MESSAGE, "protocol"),
          ),
        );
      }
      try {
        // parseBoundedJson structurally bounds the body BEFORE JSON.parse, so a
        // partner object wide enough or array long enough cannot drive the parse
        // into an uncatchable, process-terminating engine abort the catch here
        // could never intercept. It also fatal-decodes: invalid UTF-8 in the
        // authenticated payload throws rather than silently substituting U+FFFD,
        // so a malformed frame is rejected here instead of delivered mangled.
        return parseBoundedJson(plain.subarray(1));
      } catch (err) {
        // Both failure shapes are fixed-text security errors carrying no
        // attacker bytes; only the operator-facing text differs.
        throw this.fail(
          new ConnectionError(
            err instanceof JsonStructureBoundError
              ? "EncryptedMessageConnection: decrypted JSON payload structure exceeds the permitted bound"
              : "EncryptedMessageConnection: decrypted payload is not valid JSON",
            "security",
          ),
        );
      }
    } else {
      throw this.fail(
        new ConnectionError(
          `EncryptedMessageConnection: unknown payload type tag ${tag}`,
          "security",
        ),
      );
    }
  }

  async close(): Promise<void> {
    // Latch the wrapper as closed, then await the inner teardown. A fresh
    // send/receive after close is caller misuse, so the latch is kind "usage"
    // (mirroring QueuedMessageConnection's post-close throws); the kind is not
    // "security", which is reserved for tamper/replay/ordering failures and
    // must stay distinguishable from a clean shutdown. A receive that was
    // already parked when close ran is cancelled by the inner connection with
    // kind "closed", not by this latch. Going through
    // closeInner() makes this idempotent and reuses any teardown a prior fail()
    // already started, so inner.close() runs once no matter how this is reached.
    // An inner close that tore down without the peer confirming its last
    // frames is reported to every close() caller, as the inner connection
    // would report it unwrapped.
    this.fail(this.closeLatch);
    await this.closeInner();
    if (this.innerDeliveryUnconfirmed !== undefined)
      throw this.innerDeliveryUnconfirmed;
  }

  // Forward the per-exchange inbound frame cap to the inner transport's read
  // gate (pinned in encryptedMessageConnection.test.ts), and hold this layer's
  // own length check to it, under version 1 both up to the largest envelope
  // that version opens. The cap is in message-file bytes
  // (fileSyncMessageFileBytes), so the inner gate's clamp is that envelope's
  // message file. Version 2 opens a frame of any length and clamps nothing.
  setInboundFrameCap(maxBytes: number | undefined): void {
    if (
      maxBytes === undefined ||
      this.envelopeVersion === CHUNKED_ENVELOPE_VERSION
    ) {
      this.inboundFrameCap = maxBytes;
      this.inner.setInboundFrameCap?.(maxBytes);
      return;
    }
    this.inboundFrameCap = Math.min(
      maxBytes,
      MAX_AEAD_FRAME_BYTES + AEAD_ENVELOPE_OVERHEAD_BYTES,
    );
    this.inner.setInboundFrameCap?.(
      Math.min(
        maxBytes,
        fileSyncMessageFileBytes(
          MAX_AEAD_FRAME_BYTES,
          this.outboundFrameOverheadBytes(MAX_AEAD_FRAME_BYTES),
        ),
      ),
    );
  }

  setInboundJsonMessageCap(maxBytes: number): void {
    this.inboundJsonMessageCap = maxBytes;
  }

  frameCeilingBytes(): number | undefined {
    return this.envelopeVersion === CHUNKED_ENVELOPE_VERSION
      ? undefined
      : MAX_AEAD_FRAME_BYTES;
  }

  holdInboundQueueBytes(minBytes: number | undefined): void {
    this.inner.holdInboundQueueBytes?.(minBytes);
  }

  exchangesStillWorkingFrames(): boolean {
    return this.inner.exchangesStillWorkingFrames?.() ?? false;
  }

  setPartnerStepWait(waitMs: number | undefined): void {
    this.inner.setPartnerStepWait?.(waitMs);
  }

  armPartnerSilenceBound(ms: number | undefined): void {
    this.inner.armPartnerSilenceBound?.(ms);
  }

  nextQueuedMessageBytes(): number | undefined {
    return this.inner.nextQueuedMessageBytes?.();
  }

  outboundWebRtcFrameBound(): number | undefined {
    return this.inner.outboundWebRtcFrameBound?.();
  }

  outboundFileSyncFrameBound(): number | undefined {
    return this.inner.outboundFileSyncFrameBound?.();
  }

  inboundPsiSetElementCeiling(): number | undefined {
    return this.inner.inboundPsiSetElementCeiling?.();
  }

  useEnvelopeVersion(version: number): void {
    this.inner.useEnvelopeVersion?.(version);
  }

  inboundPollIntervalMs(): number | undefined {
    return this.inner.inboundPollIntervalMs?.();
  }

  partnerReadWaitMs(): number | undefined {
    return this.inner.partnerReadWaitMs?.();
  }

  markLastSentUnread(): void {
    this.inner.markLastSentUnread?.();
  }

  markAllSentRead(): void {
    this.inner.markAllSentRead?.();
  }

  failedSendMayHaveArrived(): boolean {
    return (
      this.failedSendReachedInner &&
      (this.inner.failedSendMayHaveArrived?.() ?? true)
    );
  }

  // A failure this layer detected ends the inner connection with a local
  // close, so that failure is the one reported. This side's own close reports
  // the inner connection's end, kind "closed" unless the inner connection had
  // already ended. An inner connection that reports no terminal state leaves
  // this one pending for good.
  terminated(): Promise<ConnectionError> {
    const inner = this.inner.terminated?.();
    return inner === undefined
      ? new Promise<ConnectionError>(() => {})
      : inner.then((error) =>
          this.failed === undefined || this.failed === this.closeLatch
            ? error
            : this.failed,
        );
  }

  // The envelope is added before the inner transport packs and chunks the
  // frame, so it is charged once per frame, not per transport chunk.
  outboundFrameOverheadBytes(frameBytes: number): number {
    const own = aeadEnvelopeOverheadBytes(this.envelopeVersion, frameBytes);
    return (
      own + (this.inner.outboundFrameOverheadBytes?.(frameBytes + own) ?? 0)
    );
  }
}
