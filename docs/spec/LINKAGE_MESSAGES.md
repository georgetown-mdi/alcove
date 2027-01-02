---
title: "The linkage messages"
---

# The linkage messages

This document specifies how the linkage rounds' messages are checked and sent: the checks on an index table or list a partner supplies, an abort arriving where a round awaits a byte frame, how a PSI set, a single-pass message and a list of matched records are sent in parts, and the still-working frame a party sends through its PSI phase.
It does not cover the PSI algorithm and the linkage strategies whose rounds send these messages (see [PROTOCOL.md](PROTOCOL.md)), the per-round grouping a cascade round's frames hold (see [FAN_OUT_CASCADE.md](FAN_OUT_CASCADE.md)), the transports' memory bounds (see [TRANSPORT_BOUNDS.md](TRANSPORT_BOUNDS.md)), or the wait through a partner's PSI step that the still-working frame feeds (see [WEBRTC_TRANSPORT.md](WEBRTC_TRANSPORT.md#the-wait-through-a-partners-psi-step)).
Intended readers are security auditors, external implementors, and developers.

## Partner-supplied index tables are checked against local state

Both strategies exchange association tables, and the cascade additionally exchanges mapped-element lists. Every index one of those contains addresses a position the receiving party owns or counts: its own rows, the per-round candidate set it just encrypted, the partner's rows as counted on the terms exchange, or the partner's masked set for a round, whose element bound is derived from the agreed key count and those same record counts. Each such list is validated before it drives the match set, the payload columns this party discloses, or its [self-attested record](PROTOCOL.md#self-attested-record). The checks:

- the two halves of an association table must contain the same number of entries;
- every entry must be a whole number within the range its side authenticates -- this party's own row count, the size of the set it encrypted for that round, the element bound derived for the partner's masked set, or the partner's row count held on the terms exchange. No entry may repeat, which is what caps a list's length at the count of positions it can address.
- the partner's mapped-element list -- the cascade's inbound list naming which of this party's records the partner matched -- must name exactly this party's own matched records, one entry each, on the round it matched them. The exchange is symmetric, so a round pairs the same number of records on both parties and pairs this party's record only if the partner's corresponding record names it in that same round.
- the returned mapped-element list -- this party's own list handed back with each entry translated into the partner's row space -- must contain one entry per record this party matched, each a distinct row within the partner's counted rows. Each entry is the translated row alone: this party takes each pair's round from its own list. Where a cascade round resolved a candidate set, this rule and the one above are read over that round's accepted pairs, which both parties compute from the groupings its frames held ([Per-round candidacy under cascade](FAN_OUT_CASCADE.md#per-round-candidacy-under-cascade)), except where the partner deduplicates and omitted its own grouping, where an entry names each of this party's widened records by one fixed position ([Deriving one table from the exchanged association maps](DEDUPLICATING_MATCHES.md#deriving-one-table-from-the-exchanged-association-maps));
- at the single-pass boundary where the sender receives the resolved association table, the local half must additionally arrive in ascending order. The cascade produces that order structurally and the receiver sorts this table into it, and the result rows and the exchange record's reconstruction of them read the table in it, so it is enforced at this boundary (`linkViaSinglePassPSI` in `packages/psi/src/singlePassLink.ts`, through the `ascending` rule in `packages/psi/src/internal/partnerIndices.ts`) rather than assumed. Under a deduplicating cardinality one of the two halves repeats and the other anchors the length; the rule is in [Deriving one table from the exchanged association maps](DEDUPLICATING_MATCHES.md#deriving-one-table-from-the-exchanged-association-maps).

Every bound is derived from this party's own data or from a count held on the authenticated terms exchange, never from the frame being checked. A list failing any check is a protocol violation: the exchange aborts with a classified `protocol` error and produces no result, rather than continuing on an index that addresses nothing or a record set the exchange did not produce. The reference implementation is `packages/psi/src/internal/partnerIndices.ts` and its call sites in `cascadeLink.ts`, `singlePassLink.ts`, `singlePassIndexTable.ts` and `participant.ts`.

## An abort arriving where a round awaits binary

The rounds read raw byte frames: the masked setup, the request, the doubly-masked response -- in a cascade or count-only round, each part of them -- and the single-pass reply. A refusal that fires past the terms exchange and sends an abort is one-sided, so that abort reaches a partner deriving no refusal of its own, already parked on one of those frames. Each of these boundaries therefore classifies what arrives before a byte reaches the PSI library (`receivePsiBinaryFrame`, `packages/psi/src/internal/psiBinaryFrame.ts`):

- A partner's abort ends that run as a peer termination, naming the partner as the party that ended the exchange and holds the reason. The abort's reasons are partner-written text and are not read, so the refusing party's frame reaches no display.
- Any other frame that is not binary is a classified `protocol` error naming the frame the round awaited. A peer that sends the wrong frame has refused nothing and is not reported as having refused.
- A byte frame the PSI library rejects in the operation over it is labeled a decode failure naming the frame and keeps the library's own message as its cause. The engine tags a failure the library raises over a partner's frame (`markPsiLibraryFailure`, `packages/errors/src/errors.ts`) only where it is the library's refusal of the data: its status is `INVALID_ARGUMENT` and the library has not stopped. This label is applied to tagged failures alone.
- Any other failure of the library, such as a lack of memory on this party's computer (`RESOURCE_EXHAUSTED`, `INTERNAL`, or a library that stopped), is not tagged and ends the run on this party's sentence, which says that the encryption stopped on this computer and quotes the library's message. This holds for every library call an engine operation makes: over the partner's frame or this party's own values, allocating a buffer, copying the matches, and freeing memory afterwards. Where the library refuses the partner's data and then stops while its memory is freed, the run ends on this sentence and not on the refusal. The exceptions, both from a library that has not stopped and both in the last bullet, are `FAILED_PRECONDITION` and an `INVALID_ARGUMENT` that is not tagged.
- The CLI's PSI worker makes its key as it starts. A library failure there is printed with the sentence as the worker's own line on `stderr`, and the run ends on the worker's exit.
- Every other failure ends the run on its own message: a refusal the engine names (a setup that is not strictly ascending, and one that ends inside a point, [PROTOCOL.md](PROTOCOL.md#psi-set-framing)), an engine precondition the calling party broke (`FAILED_PRECONDITION`, or `INVALID_ARGUMENT` for a call over this party's own values), a fault in the PSI worker the engine runs behind (a disposed engine, a caller breaking the worker's lockstep rule, a worker that crashed or exited under the call, a worker that made no progress for the progress timeout), and a step stopped because the connection to the partner ended, which ends the run on that connection's error. None of these came from the partner's frame, so "failed to decode" would send the operator to the wrong party.

So no arrival at these boundaries ends a run on the PSI library's own decode message, which names nothing either operator can act on, and none is labeled a decode failure that was not one, with one exception.

**A lack of memory while one point is decoded is labeled a decode failure.** Where the curve library inside the engine cannot allocate memory as it decodes a point of a request or a response, the engine reports the point as invalid, with the status `INVALID_ARGUMENT`, so the run names the partner's frame although the fault is on this party's computer. Nothing in the engine's answer tells the two apart. The WebAssembly build and the native addon both have this limit.

The same abort can reach a partner parked on a receive that awaits a JSON frame rather than binary: the zero-setup bootstrap frame, the count report, a cascade round's completion acknowledgement, and the receipt swap. Each tests the arriving frame for an abort before its strict parse (`receiveAfterTerms`, `packages/connection/src/partnerAbortFrame.ts`), so an abort there too ends the run as the peer termination it is rather than as a frame that failed schema validation.

**The abort discriminant is unauthenticated in its content.** The classifier recognizes the abort by shape alone -- a frame whose `decision` is `abort` -- and nothing in the frame binds it to a refusal the sender actually derived, so a partner that has refused nothing still ends this side's run as a definitive peer termination, holding back the retry advisory and this side's own abort. That is a stated limit rather than a closed case: past the key exchange the frame can only come from the partner this party mutually authenticated, and a partner ending an exchange it has no reason to end is a counterparty acting against the terms it is contractually bound by, not an attacker this protocol undertakes to stop.

## A PSI set is sent in parts

A cascade or count-only round sends each of its PSI sets -- the setup, the request, and the response -- as one or more parts, each its own binary frame (`sendPsiSet` and `receivePsiSet`, `packages/psi/src/psiSetParts.ts`). The receiver joins a request's or a response's parts before the length check and the engine, which see the whole set as they would a set sent in one frame. It does not join a setup's parts: it checks each part's header, checks the set's length at the first part, and hands each part to the engine's streamed match as it arrives (`receivePsiSetInPieces`), so the length check counts and refuses as it would over the joined set ([The single-pass dataset ceiling](SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute), the streamed match). Single-pass messages 1 and 2 are sent in parts only when their caps pass the per-frame bound ([Single-pass messages in parts](#single-pass-messages-in-parts)).

**The part header.** Every part, the only part of a set that fits one frame included, begins with a 16-byte header, big-endian:

| Bytes | Field |
| --- | --- |
| 0-3 | the part's index, from 0 (uint32) |
| 4-7 | the set's part count, at least 1 (uint32) |
| 8-15 | the set's byte length (uint64) |

The rest of the part is the next slice of the set's bytes, in order. An empty set is one part of header alone. Known-answer vectors: `packages/testkit/vectors/psi-set-part-vectors.json`, replayed by `packages/psi/test/psiSetPartVectors.test.ts`.

**The part size.** A sender fills each part to the partner's per-frame receive bound, less the header and the channel's envelope: on WebRTC the data-channel bound, weighed as in [LINKAGE_MEMORY.md, The memory ceiling, and the CSV intake cap](LINKAGE_MEMORY.md#the-memory-ceiling-and-the-csv-intake-cap) (267,532,399 set bytes at `MAX_WEBRTC_FRAME_BYTES` with the application envelope at envelope version 2, 267,532,635 at version 1); on SFTP or a synced folder the message-file bound (536,870,340 set bytes at `MAX_FRAME_SIZE_BYTES` inside the AEAD envelope at version 2, 536,870,832 at version 1). One function chooses it (`psiSetPartPayloadBytes`). A receiver requires no part size: each part is held to that receiver's own per-frame bound at its transport, and the set to the combined bound below.

**The combined bound.** A setup or a request may declare at most `min(n, MAX_PSI_DECODE_ELEMENTS) * 49` bytes (`psiSetByteBound`). `n` is the authenticated element bound for the set's kind (`psiElementBounds`: the sender's value slots for a setup, the receiver's for a request), 49 is `PSI_ENCODED_ELEMENT_BYTES`, and `PSI_SET_MAX_FRAMING_BYTES` is 0 ([PROTOCOL.md, PSI set framing](PROTOCOL.md#psi-set-framing)), so no legitimate set of at most `n` elements is longer. At `MAX_PSI_DECODE_ELEMENTS` the bound is 822,083,584 bytes: two message files, or four WebRTC messages. A response may declare at most the byte length of the request this party sent, which it re-encrypts element for element.

**The per-set maximum.** `MAX_PSI_DECODE_ELEMENTS` (`packages/connection/src/frameSize.ts`) is 2^24 = 16,777,216, the protocol's per-set element maximum. It is the per-side target the command-line application's heap ceiling is sized to ([FILE_SYNC_MEMORY.md, The budget](FILE_SYNC_MEMORY.md#the-budget)), and a unit test holds that ceiling at or above the memory a round at it needs. A set is joined from parts, so no frame size bounds it. No set is decoded into JavaScript objects: the engine reads a set as the packed points it is ([PROTOCOL.md, PSI set framing](PROTOCOL.md#psi-set-framing)).

**The sender's own bound.** A round refuses a set of this party's own with more than `MAX_PSI_DECODE_ELEMENTS` values, or more than the partner's stated receive ceiling ([The receive ceiling](LINKAGE_MEMORY.md#the-receive-ceiling)), before building it, as a `RoundSetLimitError` naming the count, the bound and the split-input remedy, with `reason` `"over-set-maximum"` or `"over-partner-ceiling"`, and sends the partner the abort reason "a PSI set is too large to send" in its place (`PSIParticipant`, `packages/psi/src/participant.ts`), so a sender never sends a set the combined bound or the partner's ceiling refuses.

**What the receiver refuses, before any decode.** Each refusal is a `ProtocolRefusalError` naming the set and the condition, and no part it refuses, nor any after it, reaches the engine:

- On the first part, a declared byte length over the combined bound, checked before the set's buffer is allocated; and a part count of 0, or above the byte length (above 1 for an empty set).
- A part shorter than its header.
- A part whose index is below the one expected (a repeated part) or above it (a missing part).
- On a later part, a part count or byte length that differs from the first part's.
- A part whose slice runs past the declared length, and a last part that leaves the set short of it.
- A part with no set bytes, unless it is the only part of an empty set, so every part before the last holds payload and a partner cannot keep the receiver reading empty parts.

An abort frame in place of any part ends the round as a peer termination, and any other non-binary frame is a `protocol` error, as [above](#an-abort-arriving-where-a-round-awaits-binary). The part header takes no version bump of its own, as [Wire-format deltas](FAN_OUT_MATCHING.md#wire-format-deltas-existing-frames-only-and-no-version-bump) states for deltas below `1.0.0`; its vectors are among those `check:protocol-version-bump` pins.

## Single-pass messages in parts

Single-pass message 1 or message 2 is sent in parts when the cap the counts derive for it is larger than the largest frame the partner's per-frame bound admits after the channel's envelope, on a connection stating no file-sync bound (`singlePassMessageInParts`, `packages/psi/src/singlePassLink.ts`).
Otherwise it is the one frame laid out in [PROTOCOL.md, Linkage strategies](PROTOCOL.md#linkage-strategies-cascade-and-single-pass), so a message whose cap is within the bound is byte-identical in either case.
Message 1's cap is the request cap, `singlePassRequestByteCap`, and message 2's is the reply cap once the request is built, `singlePassReplyByteCap` ([The single-pass dataset ceiling](SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute)).
Both parties derive the decision from the same cap and the same stated bound, so each reads a message in the layout it was sent in.
Over file-sync each message stays one frame, held to the message file.

- **Message 1 in parts** is the request, sent as a PSI set is, under the part header [above](#a-psi-set-is-sent-in-parts). The sender holds its declared length, at its first part, to the request cap and to the combined bound.
- **Message 2 in parts** is three sets in turn, each sent as a PSI set is: the setup, the response, and the tail, which is part (c), the `uint32` row count, followed by part (d), the index table, as in the one frame. The `uint32` lengths of parts (a) and (b) are not sent, since each part header states its set's length.
- **Message 2's bound.** The reply in parts is counted at the length of the one frame it replaces, so one reply cap holds both layouts. At each set's first part the receiver holds its declared length to what the reply cap leaves after the two `uint32` lengths and the sets before it, and the response to the request it sent as well.
- **What the receiver joins.** It hands the setup's parts to the engine's streamed match as they arrive, as a cascade round's setup, and joins the response and the tail. The response is joined because the engine's match takes the whole response, as a cascade round's does. Each refusal [above](#a-psi-set-is-sent-in-parts) applies to each set.
- **A response of another element count is refused.** The receiver refuses a response whose element count is not the element count of the request it sent, in one frame and in parts, as a `protocol` error before it matches any of it, so it sends no resolved table. A response shorter than the request, or empty, is refused this way, and a longer one by its bytes ([What the receiver does](LINKAGE_MEMORY.md#the-receive-ceiling)), each with the abort sent to the partner as that section states. The library answers each request element once, so a conforming response is never refused.

Limits:

- **A longer response in parts.** A response declaring more bytes than the request is refused at its first part, while the partner may still be sending its later parts. On an encrypted connection, which every WebRTC run has, a partner whose send fails on the closed channel reads the frames that had arrived before the close, and ends on an abort among them (`runPsiPhase`, `packages/exchange/src/internal/psiPhase.ts`; [TRANSPORT_BOUNDS.md, A message too large to join](TRANSPORT_BOUNDS.md#a-message-too-large-to-join)). Where the abort had not arrived, as when the connection is lost, it ends on the channel close. The same holds for any set refused at a part before its last with an abort.
- **A frame after the reply.** The single-pass phase reads nothing past the reply's tail, so a frame the sender sends after it is read as the next message the receiver awaits, the sender's payload. Measured with one extra part after a conforming reply, in parts and in one frame, in both handshake orders, signed and unsigned, the receiver refused it there as a `protocol` error with no result in every case. What the sender ends with depends on the handshake order and signing:
  - **The receiver is the handshake responder, signed or unsigned.** The sender ends with no result: the receiver closed the connection while the sender awaited its payload.
  - **The receiver is the handshake initiator, signed.** The sender ends with no result: the receiver closed the connection before the signed receipts were swapped.
  - **The receiver is the handshake initiator, unsigned.** The sender ends with its result: the receiver sent its payload before it read the extra part, and the sender's own payload, the run's last frame, does not wait on the receiver.

  On commit 0f5aa3fd5, ahead of messages in parts, the same four cases with the reply in one frame ended the same way.
- **What a relay sees.** A relay that forwards the parties' frames, such as the WebSocket relay, can tell each frame's size from the chunk framing it forwards unread. In parts it can therefore tell the reply's setup, response and tail lengths apart, which give the sender's distinct-value count and its value-slot count, as it can tell each cascade round's set sizes apart. In one frame it sees only the reply's total length.

Known-answer vectors: each reply frame's `partsHex` in `packages/testkit/vectors/index-table-vectors.json`, replayed by `packages/psi/test/indexTableVectors.test.ts`.

## A list of matched records is sent in parts

A cascade sends each list naming matched records -- the two index lists of each round's association table, each round's original-index list, the grouping sent after each of those two frames ([The per-round grouping the two frames hold](FAN_OUT_CASCADE.md#the-per-round-grouping-the-two-frames-hold)), each party's mapped-element list, the list it returns with the partner's rows ([Deriving one table from the exchanged association maps](DEDUPLICATING_MATCHES.md#deriving-one-table-from-the-exchanged-association-maps)), and its payload rows ([Output](PROTOCOL.md#output)) -- as one or more parts, each its own binary frame (`sendMatchedList`, `packages/psi/src/matchedListParts.ts`). Single-pass message 3, the resolved association table, is sent the same way. A payload's part body is its values, each after its byte length, and every other list's part body is 32-bit words. The receiver reads each part as it arrives and joins the parts in order.

**The part header.** Every part, the only part of a list included, begins with a 16-byte header, big-endian, laid out as a PSI set part's is ([A PSI set is sent in parts](#a-psi-set-is-sent-in-parts)) but counting entries rather than bytes:

| Bytes | Field |
| --- | --- |
| 0-3 | the part's index, from 0 (uint32) |
| 4-7 | the list's part count, at least 1 (uint32) |
| 8-15 | the list's entry count (uint64) |

The rest of the part is its body. Known-answer vectors, one or more for each layout below: `packages/testkit/vectors/matched-list-part-vectors.json`, replayed by `packages/psi/test/matchedListPartVectors.test.ts`, and for the payload rows by `packages/exchange/test/matchedListPartVectors.test.ts`.

**The part body.** A word-list body is unsigned 32-bit integers, little-endian (`packages/psi/src/uint32ListParts.ts`). In order, it contains:

1. the list's layout tag;
2. `n`, the number of entries in this part;
3. each fixed column in turn, `n` words each;
4. for a layout with a list per entry, `n` count words, then each entry's values in entry order, as many as its count.

| Tag | List | Fixed columns | List per entry |
| --- | --- | --- | --- |
| 1 | a round's index list | the position | none |
| 2 | an omitted grouping | none, and `n` is 0 | none |
| 3 | a grouping's run lengths | the run length | none |
| 4 | a grouping's owner lists | none | the position's owner ordinals |
| 5 | a mapped-element list | the round | the positions |
| 6 | the returned list | the partner's row | none |
| 7 | single-pass message 3 | the sender's row, then the receiver's row | none |

Every part of a list has the same tag. An empty list is one part with `n` = 0. A grouping the sender omits is one part of tag 2, so the receiver tells it apart from an empty grouping of tag 3 or 4. Every value is a whole number from 0 to 2^32 - 1, and a sender refuses a list containing any other before it sends the first part.

**The payload part body.** A payload's part holds the part's rows and their row indices, each row one entry (`packages/psi/src/payloadRowParts.ts`). Every number in it is an unsigned 32-bit integer, little-endian. In order, it contains:

1. the tag 8;
2. `n`, the number of rows in this part;
3. `c`, the number of columns;
4. each column name, as a byte length and then that many bytes of UTF-8;
5. `n` row indices;
6. each row's `c` values in turn, each as a byte length and then that many bytes of UTF-8, or the length 2^32 - 1 alone for a null value.

Every part of a payload names the same columns. A payload with no data is one part with `c` = 0 and `n` = 0. A row index is at most 2^32 - 1, a value at most 2^32 - 2 bytes, far past any part's bytes, and `c` at most 4,096 (`MAX_PAYLOAD_ENTRIES`). A column name is 1 to 256 characters (`MAX_NAME_LENGTH`), so at most 768 bytes of UTF-8. A value is well-formed UTF-8: an empty value is the length 0, and a value is read back with no byte-order mark removed and no character replaced. A sender refuses, before it sends the first part, a payload with more than 4,096 columns, a row index outside 0 to 2^32 - 1, a row whose width is not `c`, and a value or name holding an unpaired UTF-16 surrogate, which has no UTF-8 form.

**What a received payload holds.** A receiver keeps each part's values as one byte array, with the offset where each row starts, and turns a row into strings only when it is read: by the result writer, one row at a time, and by the commitment and receipt MAC encodings ([CANONICAL_ENCODING.md, Implementation note](CANONICAL_ENCODING.md#implementation-note-non-normative)). Measured on 2026-11-04 in a 10-core aarch64 Linux container with 23 GB of memory, Node 26.13, `--expose-gc`: one payload part as large as a message file holds, read by the receiver from an in-memory connection. The figure is the memory the received payload holds (`heapUsed` plus `arrayBuffers` after two collections, the part itself released), divided by the part's bytes.

| Rows of | Rows, part bytes, held |
| --- | --- |
| one 24-character column | 16,777,186, 536,869,986, 1.12 times the part |
| 16 columns of 1 to 6 characters | 3,639,172, 536,869,982, 1.03 times the part |
| one empty column | 67,108,747, 536,870,010, 1.50 times the part |

Each row adds 8 bytes to what the part holds: its row index, and the offset where it starts.

**What a received word list holds.** A receiver appends each word-list part's words to growing columns of 32-bit words: one for each fixed column, and for a ragged list one of value counts and one of values (`receiveWordList`, `packages/psi/src/uint32ListParts.ts`). A round's index list is then copied into an array of numbers (`receiveRoundIndexList`, `packages/psi/src/internal/roundTableParts.ts`). Measured on 2026-11-04 in a 10-core aarch64 Linux container with 23 GB of memory, Node 26.13, `--expose-gc`: one part of each list, sent and read by that list's own send and receive functions over an in-memory connection. The figure is the memory the received list holds (`heapUsed` plus `arrayBuffers` after two collections, the part and the sender's list released), divided by the part's bytes.

| List | Entries, part bytes, held |
| --- | --- |
| a round's index list | 16,777,216, 67,108,888, 2.95 times the part |
| a grouping's run lengths | 16,777,216, 67,108,888, 1.00 times the part |
| a grouping's owner lists, one owner each | 16,777,216, 134,217,752, 1.00 times the part |
| a mapped-element list, one-position entries | 14,000,000, 168,000,024, 1.00 times the part |
| a mapped-element list, one-position entries, a whole message file | 44,739,238, 536,870,880, 1.00 times the part |

The index list holds about 11.8 bytes a position against the part's 4, the array of numbers it is copied into.

**How a word list's columns grow.** A list takes the size of its entries, whatever its part count, and no array of a part is kept once the part is read.

- A column adds an array only for words that have arrived and that its last array has no room for. That array has room for those words, or for as many words as the column already holds up to 16,384 (`MAX_SPARE_WORDS`) where that is more, so a column never has room for more than twice the words it has received. The entry count a list declares sizes no array.
- After the last part, each column of more than one array is copied into one array of its own length, one column at a time, each column's arrays released before the next is copied. Apart from that spare room, the live memory of a list therefore peaks at no more than its entries and the larger of the part being read and one more copy of the longest column.

Measured on 2027-01-02 in a 10-core aarch64 Linux container with 23 GB of memory, Node 26.15, `--expose-gc`, as the memory held (`heapUsed` plus `arrayBuffers` after two collections) with all parts but the last read, for 1,000,000 entries sent one entry a part: a round's index list held 4.3 MB for 4.0 MB of entries, a mapped-element list of one-position entries 12.5 MB for 12.0 MB, and single-pass message 3 8.4 MB for 8.0 MB. `packages/psi/test/wordListGrowth.test.ts` holds lists in few and many parts to 1.5 times their entries.

**The part size.** A sender fills each part's body to the bytes one part of a PSI set holds on the same connection (`psiSetPartPayloadBytes`): on SFTP or a synced folder, a message file of `MAX_FRAME_SIZE_BYTES` inside the AEAD envelope; on WebRTC, the data-channel bound ([The part size](#a-psi-set-is-sent-in-parts)). It cuts the list before the entry that would take the body past that. A word-list entry takes 4 bytes for each word it adds. A payload row takes 4 bytes for its row index and, for each value, 4 bytes and its UTF-8 bytes, and every payload part also holds 12 bytes and its column names. A receiver requires no part size: each part's frame is held to that receiver's own per-frame bound at its transport, and a word-list part to the byte bounds below.

**The entries a receiver admits.** The first part's declared entry count is held, before any part's body is read, to a bound read from the agreed terms and this party's own result:

- the partner's mapped-element list: the record count the partner declared on the terms exchange, one entry per record it accepted;
- the returned list: the count this party already holds for it ([Deriving one table from the exchanged association maps](DEDUPLICATING_MATCHES.md#deriving-one-table-from-the-exchanged-association-maps)), one entry per record it matched, or the rows its own list named where the partner keeps its duplicates;
- the partner's payload: the pairs in this party's matched table, the partner sending one row per distinct record of its own the table pairs; 0 for a party holding no table, a count-only run's;
- the first index list of a round's association table, the partner's own positions: the elements this party encrypted for the round, its own half naming each at most once; the second, this party's positions: the first list's entry count;
- a round's original-index list: the entries of the association table this party sent for the round;
- a round's grouping: the entries of the index list it follows;
- single-pass message 3: this party's row count, the partner's record count where only the partner keeps its duplicates, and their product where both do.

**The bytes a receiver admits.** A word-list part other than a grouping's is held to a byte bound (`matchedListPartByteBound`, `packages/psi/src/matchedListParts.ts`): the 16-byte header, 8 bytes for the tag and `n`, and the most bytes one entry takes for each entry the list still has to send. That count is the declared entry count less the entries the earlier parts held. The most bytes one entry takes:

- a round's index list and the returned list: 4;
- single-pass message 3: 8;
- the partner's mapped-element list: 8 plus 4 for each position one of the partner's records may own in a round, which is the width the agreed terms declare for the key, times 20, taking the widest key (`mappedElementEntryBytes`, `packages/psi/src/cascadeLink.ts`).

Limit: the declared count comes from the first part's own header, so a partner that declares more entries than it sends raises that part's bound up to the count this party agreed to accept, and such a part is read before it is refused as ending short. The bound for the whole list comes from what this party itself holds, except where the record count the partner declared sets it: for the partner's mapped-element list it is that count, and for single-pass message 3 where the partner keeps its duplicates it is that count, or its product with this party's row count where both do. Limit: the bound applies once the transport has read the part, so an oversized part is read whole, up to the transport's message cap (`MAX_FRAME_SIZE_BYTES`, 536,870,888 bytes, on file sync and SFTP; `MAX_WEBRTC_FRAME_BYTES`, 268,435,456 bytes, on WebRTC), before it is refused ([TRANSPORT_BOUNDS.md, Matched-record lists in parts](TRANSPORT_BOUNDS.md#matched-record-lists-in-parts-the-aggregate-bound)).

A part of a round's grouping is held to a byte bound over the whole list instead, since one owner list may hold an ordinal for every record the partner declared (`roundGroupingBound`, `packages/psi/src/internal/roundTableParts.ts`). A part may hold what the earlier parts, each counted whole with its 16-byte header, left of the list's total. The total is read from the round's matched positions (the entries of the index list the grouping follows), the record count the partner declared on the terms exchange, and the candidate count one record may contribute to the key ([The checks stay local](FAN_OUT_CASCADE.md#the-per-round-grouping-the-two-frames-hold)):

- run lengths: 4 bytes for each record, at most the lesser of the matched positions and the record count;
- owner lists: 4 bytes for each matched position's count word, and 4 bytes for each ordinal, at most the record count times the lesser of that candidate count and the matched positions in all.

To the entries the total adds 24 bytes, a part's header, tag and `n`, for each part the list declares at its first part, a count the receiver holds to one per entry. The total is at least 24 bytes, the one part of an omitted grouping.

A round's grouping is held to the transport's frame bound (`statedFrameBound`, `packages/psi/src/psiSetParts.ts`: `MAX_WEBRTC_FRAME_BYTES` on WebRTC, `MAX_FRAME_SIZE_BYTES` on SFTP or a synced folder) over every byte of every part, so a round whose grouping's parts would exceed that bound in all is refused: the total above is the lesser of the figures above and that bound. A receiver therefore reads at most that bound of a round's grouping, and the one part that would cross it, before refusing it. Limit: a grouping whose entries alone are within the bound is still refused where the 24 bytes each part adds take its total past it. Run lengths, 4 bytes a record, pass the bound at about 67.1 million records on WebRTC and 134.2 million on SFTP or a synced folder. No round reaches either: a round's matched positions are at most `MAX_PSI_DECODE_ELEMENTS`, 2^24 ([The per-set maximum](#a-psi-set-is-sent-in-parts)), so its run lengths take at most 67,108,864 bytes before their parts' headers.

A single-pass message 3 is held the same way: its parts, each counted whole with its header, may hold at most the transport's frame bound in all, the most one frame could hold, and a part that would take the total past it is refused before its body is read. A sender refuses a grouping or a message 3 whose parts would total more than that bound itself, before it sends the first part, and tells the partner it stopped with the abort reason "a PSI set was refused before sending".

A payload's part has no byte bound of this kind: its rows hold the partner's column values, which no agreed term bounds.

**What the receiver refuses, from the headers.** Each refusal is a `protocol` `ConnectionError` naming the list and the condition, raised before the refused part's body is read:

- On the first part, a declared entry count over the bound above; and a part count of 0, or above the entry count (above 1 for an empty list).
- A part shorter than its header, or with no body.
- A part whose index is below the one expected (a repeated part) or above it (a missing part).
- On a later part, a part count or entry count that differs from the first part's.
- On a word-list part, a part longer than the byte bound above. The refusal names the bound, and the part's own length is on a cause link of its own.

**What the receiver refuses, reading the parts.** Each body is read as its part arrives, before the next part is read, and refused as a `protocol` `ConnectionError`. A word-list body is checked against its own length before any array is made from it, and refused where:

- it is shorter than 8 bytes;
- its tag is not one the list may take, or not the first part's;
- its `n` is more than the entries the list has still to send;
- its length is not the words its counts state: 2 words, `n` words for each fixed column, and, for a layout with a list per entry, `n` count words and as many values as those counts add up to.

A payload body is checked against its own length in one pass before any array or string is made from it, and refused where:

- it is shorter than 12 bytes;
- its tag is not 8;
- its `n` is more than the rows the payload has still to send;
- its `c` is more than 4,096, or 0 while `n` is not;
- a byte length runs past the body's end, or the body holds bytes past its last value;
- a column name is null, empty, or longer than 768 bytes, or, once read, longer than 256 characters;
- a column name or value is not well-formed UTF-8.

None of these refusals names a byte of the body. In any list, a part holding no entries in a list that is not empty, and a part running past the declared entry count, are refused. Once the last part has arrived, parts ending short of the declared entry count are refused, and, for a payload, a part naming other columns than the first part, or a row index repeated across parts. No part reaches the matching path before every part of the list has passed these checks.

An abort frame in place of any part ends the exchange as a peer termination, and any other non-binary frame is a `protocol` error, as [above](#an-abort-arriving-where-a-round-awaits-binary). The party that answers a mapped-element list -- the joiner -- receives the partner's list and then sends its own, and sends its own also when a part of the partner's list is refused, on its header or its body, before it reports the refusal, so a refusal on its side does not leave the partner waiting for a list. In the same way the joiner, receiving a round's original-index list and grouping, sends the round's completion acknowledgement before it reports a part of either refused. Over a synced folder or SFTP, a party still sending a round's later lists after its partner refused an earlier one is not told of the refusal: it waits for its sent message to be taken until the inactivity deadline ([Sender-side peer-silence attribution](FILE_SYNC_RUN.md#sender-side-peer-silence-attribution)) and reports a timeout, and the round never completes.

**A payload part is a disclosure.** A payload is disclosed from the first part the transport takes, so a payload send refused on a later part is owed the same record as one that completed ([EXCHANGE_RECORD.md, When a record is owed](EXCHANGE_RECORD.md#when-a-record-is-owed)).

**The lists the parts do not cover.** Single-pass messages 1 and 2 are one message each ([A PSI set is sent in parts](#a-psi-set-is-sent-in-parts)).

The part header takes no version bump of its own, as [Wire-format deltas](FAN_OUT_MATCHING.md#wire-format-deltas-existing-frames-only-and-no-version-bump) states for deltas below `1.0.0`; its vectors are among those `check:protocol-version-bump` pins. Sending a round's association table, original-index list and groupings in parts is a delta of the same kind, and so are sending these lists as 32-bit words and sending the payload rows as values after their byte lengths.

## The still-working frame

On a WebRTC data channel or a WebSocket relay, each party sends still-working frames through its PSI phase, so its partner can wait through a PSI step of any length and stop waiting soon after the party stops. The transport rules -- the interval, the partner-silence bound, and what restarts it -- are in [WEBRTC_TRANSPORT.md](WEBRTC_TRANSPORT.md#the-wait-through-a-partners-psi-step). File-sync channels send none (`stillWorkingLayer`, `packages/exchange/src/stillWorking.ts`).

**The frame.** A JSON object whose key `working` has the value `true`, with one optional key beside it, `percent`. It is sent inside the encrypted stream like every frame after the key exchange, so it is authenticated and sequenced like them.

- **`percent`** is an integer from 0 to 100: the sender's progress through its current crypto operation, as a whole percent rounded down. A frame without it states no figure.
- **What this build sends.** The first frame of its PSI phase is the bare frame, `{"working":true}`, sent before any crypto operation starts. Each later frame states `percent` when one of its crypto operations is in flight, read when the frame is sent, and is bare otherwise. An operation reads 0 when it starts and moves as the engine finishes each part of a large set (`operationPercentTracker`, `packages/exchange/src/stillWorking.ts`).
- **What the receiver shows.** The receiver hands the figure to its application only while it waits for the partner's next frame, at most once per 15 s ([WEBRTC_TRANSPORT.md](WEBRTC_TRANSPORT.md#the-wait-through-a-partners-psi-step)). The figure is a whole number and never text, so no partner-written text reaches a display through it.
- **What the partner learns.** The partner reads a figure, or none, from each frame, about every 30 s, so it learns when each of the sender's crypto operations in the PSI phase started and ended, and how far it had got at each frame, to within about one frame interval. On a PSI-C exchange, what the PSI sender learns this way includes the receiver's match step ([What each party learns, and on what basis](PSI_C.md#what-each-party-learns-and-on-what-basis)). The figure is computed only from the operation's processed and total element counts, and the processed count moves only at the chunk boundaries the engine splits the set at, which depend on the set's size and, for a set split across PSI workers, on their number, never on its values (`overChunks`, `packages/psi/src/psiEngine.ts`), so it carries no data value and no number of matches.
- **What a relay sees.** A relay forwarding the frame sees a small frame about every 30 s through the PSI phase, which shows the phase's bounds that the frame sizes already show ([What a relay sees](#single-pass-messages-in-parts)). The frame is not padded, so as Alcove encodes it, its plaintext is one of four lengths: 16 bytes with no figure, and 28, 29 or 30 bytes with a figure of one, two or three digits. From the length a relay can read whether a frame states a figure, so whether the sender's crypto operation is in flight, and when the figure reaches 10 and 100.

**When it is sent.** A party sends one when its PSI phase starts, before anything else in that phase, then whenever the interval passes with nothing sent. It sends none after its PSI phase ends or after it sends an abort. Its sends never overlap, so the frame keeps the per-direction sequence intact.

**Where it is accepted.** From the start of a party's PSI phase until it reads the partner's first other frame after its own phase ended, a still-working frame is dropped and never reaches a step. Outside that window it is a `protocol` error, and so, anywhere, is any other object with a `working` key: one with a key other than `working` and `percent`, one whose `working` is not `true`, and one whose `percent` is not an integer from 0 to 100, such as -1, 101, 4.5, `"42"`, `null` or `true`. On a file-sync channel no window exists, so a still-working frame fails the awaited frame's parse as a `protocol` error. A party not reading, because it runs its own operation, reads and drops the still-working frames at the head of its inbound queue at each interval, picking them out by the wire lengths of the four plaintext lengths above; behind a data frame they wait until it reads that frame, charged against the queue's bounds ([TRANSPORT_BOUNDS.md](TRANSPORT_BOUNDS.md#webrtc-data-channel-inbound-bound)). A still-working frame encoded another way, with added whitespace or a figure written as `1e2`, has none of those lengths: it waits for the reader, which drops it.

**A partner on an earlier build.** The first partner frame a party reads in its PSI phase is a still-working frame from a partner on this build. A first frame that is data means the partner sends none: the party refuses it as a `PartnerProtocolRefusalError` naming the partner as on the older version, "Matching could not start, most likely because your partner runs an older version of Alcove. Ask them to update Alcove, then run again." A first frame that is the partner's local-fault abort comes from a partner on an earlier build, or from one on this build whose run faulted before its first still-working frame, and the party cannot tell the two apart: it refuses it as a `PartnerProtocolRefusalError` naming neither party as on the older version, "Matching could not start because your partner's run stopped. Make sure you both run the current version of Alcove, then run the exchange again.", with the abort as its cause. Any other abort reaches the phase unchanged. The frame takes no version bump of its own, as [Wire-format deltas](FAN_OUT_MATCHING.md#wire-format-deltas-existing-frames-only-and-no-version-bump) states for deltas below `1.0.0`.

A partner on a build before the one that accepts `percent` refuses a still-working frame that states `percent` as a `protocol` error:

- A party on this build, paired with such a partner, passes the first-frame rule above, since its first frame is bare.
- The run completes only if none of the party's crypto operations is still running 30 s after the party last sent, so that no frame states a figure.
- Otherwise the partner refuses the first frame stating a figure, partway through the operation, and ends the run with its local-fault abort. No fallback to the bare frame is sent, and the version is not raised.
- A partner on such a build sends only bare frames, which this build accepts.
