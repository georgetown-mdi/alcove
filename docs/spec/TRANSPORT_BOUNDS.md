---
title: "Transport Memory Bounds"
---

# Transport memory bounds

This document specifies the memory bounds Alcove's transports hold against what a hostile party writes for them to read, with their constant values and enforcement points: the file-sync inbound frame-size bound and the per-exchange and per-part bounds beneath it, the browser SFTP client's packet bound, its file transport's bounds and what its SSH session holds, the directory-listing bound, the rendezvous symlink refusal, and the WebRTC data-channel inbound bound.
It is the implementation-level complement to the **Channel security** overview in [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#channel-security), which covers what each control protects against and why the design is sufficient.
It does not cover how long a transport operation may take (see [TRANSPORT_LIVENESS.md](TRANSPORT_LIVENESS.md)), the application-layer encryption (see [CHANNEL_SECURITY.md](CHANNEL_SECURITY.md)), the bounds on partner-parsed input (see [PARSED_INPUT_BOUNDS.md](PARSED_INPUT_BOUNDS.md)), or the coordination server's bounds (see [SIGNALING_SERVER_BOUNDS.md](SIGNALING_SERVER_BOUNDS.md)).
Intended readers are security auditors and implementors.

No bound in this document is a configurable option.
Each is a fixed constant, or is computed from fixed constants, the agreed terms, the record counts and, for the memory checks, the memory available: a setting could be raised high enough to reintroduce the denial of service the bound prevents.

## Inbound frame-size bound

The first of these transport bounds caps inbound frame size.
Left unbounded, the transport read path loads an entire frame into memory before any integrity check runs, so a hostile filedrop/SFTP server admin -- an adversary under the threat model (see [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#threat-model)) -- could write an arbitrarily large file and exhaust memory: a denial of service that allocates a byte array proportional to the attacker-chosen file size.
The transport refuses any inbound file larger than a maximum frame size of **536,870,888 bytes (~512 MiB)** before it is read into memory, reporting a clear terminal error (a `FrameSizeExceededError`, exit 64) rather than allocating proportionally to the attacker-chosen size.

**The value is a chosen memory bound, not a derived platform ceiling.**
No platform limit anchors it: the transport sends a frame as raw bytes and never stringifies it (the AEAD envelope and the file-sync message body are both binary; see [Application-layer AEAD](CHANNEL_SECURITY.md#application-layer-aead)), so no string-length ceiling binds the read, and ~512 MiB stands as a reasonable single-frame memory cap on its own terms.

This is the static safety check for every frame but the single-pass request and reply.
Each of those two is held instead to a per-exchange cap derived from the exchanged record counts (see [Single-pass per-exchange cap](#single-pass-per-exchange-cap) below), which may be above or below this value for that one read.
As a headroom check against the realistic worst-case legitimate frame: the largest PSI frame is one part of a party's encrypted set sent as raw elliptic-curve points, **49 bytes per element** on the wire (see [PROTOCOL.md](PROTOCOL.md#psi-set-framing)), encoded with no base64url expansion, and a sender fills each part to this bound and no further (see [PSI set parts: the combined bound](#psi-set-parts-the-combined-bound) below).
512 MiB is therefore on the order of 11 million elements a part.

**Enforcement.**
The bound is enforced at the transport read layer, which is the meaningful enforcement point.
The poll loop refuses a message file whose listed or declared size exceeds the cap before calling `get()`.
The rendezvous gate holds a peer hello to a much smaller control-file cap of **1,024 bytes** (`HELLO_MAX_BYTES`), since it may re-read the hello every poll cycle: it refuses a hello listed or named over that size before calling `get()`, with a terminal `FrameSizeExceededError`.
In both cases -- so a server that under-reports a file's size in its directory listing cannot slip past that check -- each `FileTransportClient` adapter also enforces a hard per-read byte cap.
The local-filesystem adapter `fstat`s the open handle and reads exactly that many bytes, closing the append-after-stat TOCTOU; the SFTP adapter streams into a counting sink that copies each chunk into one buffer, never longer than the cap and under twice the bytes received, and aborts the transfer once the running total crosses the cap, without keeping the chunk that crossed it.
While that buffer grows, and when the file ends before that buffer is full, two copies exist at once.
Each reader passes as its per-read cap the byte count the file's name states, which the refusals above hold within the static cap, so a file that grows after listing is refused at that count rather than buffered up to the static cap.
A binary length check on the AEAD decorator's inbound envelope caps it at the same value, or at the per-exchange cap where one is set -- a byte-length check on the raw envelope -- but that is documented defense-in-depth only, not the primary control: by the time the decorator runs, the inner transport has already read the frame, so the dominant allocation has already happened.

**The AEAD's limit on one frame.**
`crypto.subtle` AES-GCM encrypts at most 2,147,483,630 bytes (2^31 - 18) of plaintext: measured on 2026-11-04 under Node 26.13 on Linux arm64, one byte more fails with an `OperationError`.
Under envelope version 1, which encrypts a frame in one call, an encrypted frame, less the one-byte type tag inside its plaintext, is therefore at most `MAX_AEAD_FRAME_BYTES`, 2,147,483,629 bytes (`packages/connection/src/envelopeSize.ts`), which the connection states as its frame ceiling (`frameCeilingBytes`).
A single-pass frame over it is refused before it is written, and the decorator clamps a per-exchange cap to that frame in its envelope, both at its own length check and at the cap it forwards to the inner read gate, there as the message file that envelope is written in.
Under envelope version 2, which two parties on this build select, a frame is encrypted in chunks of 2^24 bytes ([CHANNEL_SECURITY.md, The chunked envelope, version 2](CHANNEL_SECURITY.md#the-chunked-envelope-version-2)), so the AEAD sets no limit on a frame: the connection states no frame ceiling and clamps no per-exchange cap, and its own length check holds an envelope to the cap as set.
An encrypted frame is then bounded, over file-sync, by the caps the counts derive, the read gate's clamp below, and the memory checked before each read, and over WebRTC by [`MAX_WEBRTC_FRAME_BYTES`](#webrtc-data-channel-inbound-bound).
The file-sync read gate itself clamps a per-exchange cap only to the largest exact integer (`MAX_DERIVED_FRAME_BYTES`), at or below Node's largest `Buffer`: memory is checked before each read ([FILE_SYNC_MEMORY.md, Memory an inbound frame takes](FILE_SYNC_MEMORY.md#memory-an-inbound-frame-takes)).
On 2026-11-04, in a 10-core arm64 Linux container with 23 GB of memory, a frame of 2,147,487,744 bytes crossed a local synced folder whole with no key exchange, written in 1.6 s and read in 4.2 s (`apps/cli/test/stress/fileSyncLargeFrame.stress.test.ts`, `npm run test:stress -w apps/cli`).
A frame of that size also crosses the folder whole under envelope version 2 (`apps/cli/test/stress/fileSyncKeyedLargeFrame.stress.test.ts`; the run's timings and resident set: [the chunked AEAD envelope note](../notes/chunked-aead-envelope.md#a-frame-of-2-gib-under-version-2)).
Sampling the resident set while a fresh process opened a version-2 envelope it had loaded from a file, with no forced garbage collection, in a probe outside the repository (Node v26.13.0 in a 10-core arm64 Linux container, 2026-11-04, three runs at each size), the peak above the envelope was at most 32.4 MiB at a frame of 16 MiB, 79.4 MiB at 64 MiB, and 95.3, 95.4, and 96.3 MiB at 256 MiB, 1 GiB, and 2,147,487,744 bytes: each chunk decrypts into the envelope's own bytes and the buffer it decrypts to is detached once copied (`decryptChunkedInPlace`), and the rest is left to the garbage collector, so the peak is set by when a collection runs rather than by one chunk.
Sampling the resident set while one connection opened a delivered envelope, under `--expose-gc` in a probe outside the repository, opening a 1 GiB frame under version 1 took 2.0 GiB above it.
Not run: a frame that size over an SFTP server or a sync client.
The read gate charges an encrypted message file to match: under version 2 at its own bytes and `CHUNKED_OPEN_PEAK_BYTES`, 101,023,744 bytes, the largest of those fifteen peaks, a constant because the peak grew by about 1 MiB from 256 MiB to 2,147,487,744 bytes, though frames past 2,147,487,744 bytes were not measured; under version 1, or before a version is negotiated, at the `aeadOpen` multiple of its bytes ([FILE_SYNC_MEMORY.md, Memory an inbound frame takes](FILE_SYNC_MEMORY.md#memory-an-inbound-frame-takes)).

**Read-ahead.**
The cap bounds one message file; the poll loop also bounds what it reads ahead of the consumer.
It reads the next message file only while that file and the message files it has read that the consumer has not yet received (the `QueuedMessageConnection` queue, whose count the loop reads through `setInboundQueueReader`) come to no more than the cap in force.
With none unreceived it reads the file, so no file within the cap is held back for good.
In bytes, the messages read ahead and not yet received come to at most `MAX_FRAME_SIZE_BYTES` (536,870,888 bytes) of message files: while one is queued no receive waits on the next, so the cap in force is at most the static cap, and a cap above it applies only to the message a waiting receive asks for, which the loop hands to that receive rather than to the queue.
A file left unread is neither consumed nor acknowledged, so the partner's next send waits on it, within that send's own inactivity budget, until the consumer receives what is queued: frames a partner sends back to back, such as the parts of a PSI set, wait on disk rather than in memory, and none is refused.
A partner that stops sending is still caught by the receive deadline, since a receive waits only on an empty queue, and an empty queue holds no file back.
A message file over the read gate is left unread in the same way while no receive waits on the next message, since the consumer may yet set a per-exchange cap for it; once a receive waits with nothing queued, the file is the message asked for, and one still over the gate is refused.
A peer's abort marker is read while a file over the read gate waits.
It is not read while a file within the gate waits for the messages already read to be received: that file is read first, and the marker after it.

### Single-pass per-exchange cap

The single-pass reply (message 2 of the single-pass strategy) holds both parties' encrypted value sets and the sender's index table in one message, whose legitimate size grows with the dataset.
The request (message 1) holds the receiver's encrypted value set in one message, which grows with it too.
Over file-sync each message is one frame; over WebRTC one past the per-frame bound is sent in parts ([LINKAGE_MESSAGES.md, Single-pass messages in parts](LINKAGE_MESSAGES.md#single-pass-messages-in-parts)).
Rather than bound them by the static ~512 MiB cap above, single-pass derives a **per-exchange cap for each from the exchanged record counts and the agreed key count** -- authenticated session state both parties hold after the terms exchange, never a name or transport-listed size of the inbound file.
The sender's send-time reply cap uses the size of the request it received, and the receiver's tightened gate the size of its own request; each is at most the cap derived from the agreed counts.
So a small exchange's frames are held to a small bound (a hostile transport admin cannot pad them up to the static ceiling) while a large legitimate one is admitted past it.

The derivation, its constants, and the deterministic operation order are specified in [SINGLE_PASS_CEILING.md](SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute).
The security-relevant properties here:

- **One shared computation, two enforcement points.**
  A single exported integer function (`singlePassReplyByteCap`, `packages/psi/src/singlePassSizing.ts`) yields the value the receiver enforces at its transport read gate and the value the sender checks its built reply against before sending.
  `singlePassRequestByteCap` does the same for the request: the sender's read gate, and the bound on the reply's response term until the request is built.
  The receiver threads it into the file-sync poll loop's `get()` read gate (via `setInboundFrameCap`), where it **replaces** the static `MAX_FRAME_SIZE_BYTES` for that one read rather than layering a second check above a still-static cap.
  A threaded value above the static cap applies only to the message a waiting receive asks for, so a message read ahead is still held to the static cap, and a file over it waits unread until it is asked for ([Inbound frame-size bound](#inbound-frame-size-bound), "Read-ahead").
  The receiver sets it before it builds its request, since a peer can write the reply at any point while the request is masked, tightens it to the request once built, and checks the reply's length against that value after the read, which holds the cap for a frame read before the set and on a transport whose read gate ignores it.
  The sender sets the request cap before it masks its setup, and checks the request's length against the cap after it has masked its own setup and before it re-encrypts the request.
  A request over the cap is normally refused at the read gate, as a frame-size refusal (`FrameSizeExceededError`), and that length check refuses as a protocol error one that reached it under the abort-frame floor below.
  A frame read ahead, before a receive parks for it, is held to no more than the static cap, so before the sender sets the request cap, and on the receiver between its count-based and its tightened reply cap, a file over the derived cap but within the read gate then in force is read and then refused by the length check after the read; the static cap bounds that read, as it bounds every read with no per-exchange cap.
  Each party sets a cap as the message file the frame is written in, with the file header and the encryption envelope, and never below the one the largest abort frame a party sends past the terms exchange is written in (`MAX_ABORT_FRAME_AFTER_TERMS_BYTES`, 159 bytes, `packages/connection/src/partnerAbortFrame.ts`), so a partner's abort on a small exchange is read rather than refused.
  That frame is the decision-only abort with the longest of the fixed reasons in `ABORT_REASONS_AFTER_TERMS`, and `sendAbort` takes no reason outside that list, a constraint the TypeScript compiler enforces.
- **Where a browser is a party the real ceiling is a memory budget, fixed and non-configurable.**
  An exchange aborts when either party's `effectiveKeyCount * recordCount` -- its value slot count, the upper bound on its distinct-value count, over the effective key count both parties derive from the agreed terms and the record count that party declared, which for a width-free party is its `keyCount * recordCount` -- exceeds the browser party's stated receive ceiling, `BROWSER_PSI_SET_MAX_ELEMENTS` ([SINGLE_PASS_CEILING.md](SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute)).
  Its value and its derivation from the rounds measured in a browser tab are specified there, under the single-pass dataset ceiling.
- **Between two command-line parties over WebRTC no value-slot budget applies.**
  The limits are the derived caps, each message past the per-frame bound sent in parts, the set maximums, and the memory check before the PSI worker takes a partner's set ([FILE_SYNC_MEMORY.md, Memory an inbound frame takes](FILE_SYNC_MEMORY.md#memory-an-inbound-frame-takes)).
  At the terms exchange each party weighs the message it reads and the message it sends ([Memory a message in parts takes](#memory-a-message-in-parts-takes)), and a shortfall there is a warning.
- **Between two command-line parties over file-sync no value-slot budget applies.**
  The limits are the derived caps, the AEAD's limit on one frame on an encrypted connection under envelope version 1, the set maximum the reply's `uint32` lengths impose (`MAX_SINGLE_PASS_SET_ELEMENTS`, 87,652,393 distinct values), and the memory checks, specified [in SINGLE_PASS_CEILING.md](SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute).
  A set over the maximum is refused before masking, and the partner is told.
  A frame over the AEAD's limit is refused before the write, once masking has built it, and the partner is told.
  Envelope version 2 sets no such limit ([The AEAD's limit on one frame](#inbound-frame-size-bound), above).
  Under envelope version 1 the AEAD's limit binds first: the setup alone reaches it at about 61.4 million elements.
  Under envelope version 2 the set maximum and the transport's own bounds bind.
  On a quick exchange (no encryption) no AEAD limit applies: a single-pass frame is bounded by the count-derived caps, the set maximum, and the memory check before each read.
- **Transport-aware via per-transport clamps.**
  The derived caps apply to single-pass over every file-sync transport, SFTP included.
  File-sync gets the derived bound, held to the AEAD's limit on an encrypted connection under envelope version 1; the WebRTC data channel keeps its fixed per-frame bound [`MAX_WEBRTC_FRAME_BYTES`](#webrtc-data-channel-inbound-bound) at its reassembly read gate, and a message whose derived cap passes it is sent in parts, each a frame within it ([LINKAGE_MESSAGES.md, Single-pass messages in parts](LINKAGE_MESSAGES.md#single-pass-messages-in-parts)).
  The receiver holds each part to the per-frame bound and the whole message to its derived cap, so a legitimate single-pass message is never rejected by the WebRTC bound.
  An over-ceiling exchange fails closed with guidance, and never switches strategy by itself.
  Where a browser is a party and cascade would fit, the guidance also says that the two can agree on new terms with it ([SINGLE_PASS_CEILING.md](SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute)).
- **Decoded counts are validated against authenticated state before allocation.**
  The receiver checks the row count packed into the reply against the record count the sender sent on the terms exchange -- no greater, and dividing it into a whole fan-out factor -- and checks the index-table length the frame actually holds, both before either count drives any allocation.
  Combined with the truncated/oversized-length decode guards, the reply decode stays bounded against malformed or adversarial framing.
  Each decoded record count additionally has an explicit [`MAX_RECORD_COUNT`](SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute) upper bound at its wire schema (`recordCountField` on the terms-exchange envelope, `packages/connection/src/frameSize.ts`), so a count above it is a clean `protocol` abort at decode; its value and what that bound buys the cell-count gate are specified there.
- **PSI element counts are bounded by the set's length before the engine reads it.**
  A partner-supplied PSI setup, request or response is packed 49-byte points with no framing ([PROTOCOL.md, PSI set framing](PROTOCOL.md#psi-set-framing)), so its element count is its byte length over 49, and no set is decoded into JavaScript objects.
  The enforcement point is here: the participant reads the count from the length (`psiSetElementCount`, `packages/connection/src/psiElementScan.ts`) and refuses a length that is not a multiple of 49, or a count over the ceiling, at the call site in `participant.ts` **before any byte of the set reaches the engine**.
  The ceiling is the smallest of up to three bounds.
  The first, on a setup or a request, is the value slot count `effectiveKeyCount * recordCount` for the relevant party (the sender's set for a setup, the receiver's for a request -- `psiElementBounds`, `singlePassSizing.ts`), read from the agreed terms and the exchanged record counts alone so both parties compute it identically and it never rejects a legitimate frame; on a response, which re-encrypts this party's own request, it is that request's element count (below).
  The second is the absolute `MAX_PSI_DECODE_ELEMENTS`, the protocol's per-set maximum of 2^24 elements ([LINKAGE_MESSAGES.md, A PSI set is sent in parts](LINKAGE_MESSAGES.md#a-psi-set-is-sent-in-parts)), which is what binds a cascade frame whose partner over-declares its record count (the authenticated bound alone is inflatable there, up to `MAX_RECORD_COUNT`).
  A single-pass setup or request is held instead to `MAX_SINGLE_PASS_SET_ELEMENTS`, 87,652,393 elements, the most whose setup length the reply's `uint32` field states ([SINGLE_PASS_CEILING.md, The limits over file-sync](SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute)).
  The third, on a cascade or count-only setup or request, which hold the partner's own set, is this party's receive ceiling, the figure it stated on the terms exchange ([LINKAGE_MEMORY.md, The receive ceiling](LINKAGE_MEMORY.md#the-receive-ceiling)).
  On every path the length check counts every element at 49 bytes, so the engine's memory for a set follows the set's byte length; an element of that length that is not a canonical compressed P-384 point is refused by the engine.

As security behavior modifying the channel-hardening frame-size control, this is subject to the explicit security review required by [CONTRIBUTING](../../CONTRIBUTING.md#dependency-policy) before merging.

### PSI set parts: the combined bound

A cascade or count-only round sends each PSI set in parts, each its own frame.
The receiver joins a request's or a response's parts before the length check above, and checks a setup's length at its first part as it hands each part to the engine's streamed match, never joining it ([LINKAGE_MESSAGES.md, A PSI set is sent in parts](LINKAGE_MESSAGES.md#a-psi-set-is-sent-in-parts), where the header, the part size, and the refusals are specified).
The bounds that hold over partner content:

- **Each part is held to the per-frame bound.**
  A part is an ordinary frame at the transport read gate -- `MAX_FRAME_SIZE_BYTES` on file-sync, [`MAX_WEBRTC_FRAME_BYTES`](#webrtc-data-channel-inbound-bound) on the WebRTC data channel -- so splitting widens no per-frame bound.
- **The joined set is held to the authenticated record counts.**
  The first part declares the set's byte length, and the receiver refuses a length over `min(n, MAX_PSI_DECODE_ELEMENTS) * 49` (`psiSetByteBound`, `packages/psi/src/psiSetParts.ts`), `n` being the element bound `psiElementBounds` derives from the agreed terms and the exchanged record counts, before it allocates the buffer a set is joined into or hands any of a setup to the engine; a response is held to the request this party sent instead (below).
  Each party also holds a setup or a request, the sets that hold the partner's values, to its own receive ceiling there (below).
  Every later part must declare the same length and part count, and no part may run past that length, so across all parts a partner cannot make this party hold more set bytes than the counts admit.
  A sender refuses its own set over `MAX_PSI_DECODE_ELEMENTS` values, or over the receive ceiling the partner stated, before sending any part, with an abort in its place, so a conforming party's oversized set ends as its own too-large refusal rather than as this refusal on the receiver.
- **Missing, repeated, and out-of-turn parts are refused from the header alone**, each with a `ProtocolRefusalError`, and an abort frame in place of any part ends the round as a peer termination.
  None of these, nor any part after it, reaches the length check or the engine.
- **A setup's element count is held at its first part.**
  The first part declares the whole setup's length, so the length check holds the setup's element count to the bound before any part reaches the engine, and the engine never holds more of the partner's setup elements than the bound admits.

While a request or a response is joined the receiver holds its buffer, and while a setup arrives the engine holds the elements of the parts before the current one; either way the receiver also holds the parts the transport has delivered but the round has not yet read; the inbound queue bounds the latter by count and by bytes, as the [WebRTC data-channel inbound bound](#webrtc-data-channel-inbound-bound) states for every frame.

**A browser holds a partner's set to the measured ceiling.**
The combined bound admits a set of up to 822,083,584 bytes at `MAX_PSI_DECODE_ELEMENTS`, more than three times the 256 MiB browser-tab memory envelope the [wire-byte cap](#webrtc-data-channel-inbound-bound) justifies for one frame.
A browser party states a receive ceiling of `BROWSER_PSI_SET_MAX_ELEMENTS` = 8,388,608 on the terms exchange, the largest same-size round measured to complete in a browser tab in both PSI roles ([LINKAGE_MEMORY.md, What a browser tab can match](LINKAGE_MEMORY.md#what-a-browser-tab-can-match), [The receive ceiling](LINKAGE_MEMORY.md#the-receive-ceiling)).
It holds a setup or a request to `min(n, MAX_PSI_DECODE_ELEMENTS, 8,388,608) * 49` bytes, at most 411,041,792, at the first part, before a joined buffer is allocated or any of a setup reaches the engine, and the set's element count to `min(n, MAX_PSI_DECODE_ELEMENTS, 8,388,608)` at the length check above.
A set at the ceiling is past one frame, so the partner sends it in two parts, each held to the per-frame bound; the set the browser holds is then up to 411,041,792 bytes, above the one-frame envelope; the measured rounds held a set of that element count on the P-256 suite, at 35 bytes an element.
A declared length over the combined bound stays a `ProtocolRefusalError`; one within it but over the ceiling is refused as this party's capacity, a `RoundCapacityError` with the fixed abort reason sent to the partner, before any allocation either way.

- **The ceiling is measured in both roles.**
  The browser's engine masks in chunks of at most 51,200 elements and holds the setup's points in its own memory (below).
  A same-size round completed in Chromium at 8,388,608 a side with the browser as the starter and as the joiner, on a host with 31 GB of memory; at 10,000,000 a side the joiner completed and the starter's worker ran out of JavaScript heap answering the partner's request.
  The rounds handed each set to the tab directly rather than over the data channel, so the two-part receive at the ceiling is outside what they measured.
  A same-size round at the ceiling through the application wrap was measured in both roles on that host, the joiner's round receiving the partner's setup in two parts, and a partner's set at the ceiling received through the wrap was measured in both roles in the development container ([LINKAGE_MEMORY.md, What a browser tab can match](LINKAGE_MEMORY.md#what-a-browser-tab-can-match)).
- **A response is held to the request this party sent.**
  A response re-encrypts the request element for element, so it is the request's length.
  A receiver refuses a response whose declared length exceeds the byte length of the request it sent, naming both lengths, at the first part before it allocates the joined buffer, and again before the match, where the length check holds the response to the request's element count (`participant.ts`).
  A response with fewer elements than the request, or none, is refused after the length check, before the match, naming both counts.
  A response arriving when every request this party sent has already been answered, or before it sent any, is refused.
  A partner can therefore make a party allocate no more for a response than the request that party built itself, below any receive ceiling it stated.
- **The command-line application states the protocol's maximum** as its receive ceiling, so it holds every set to the combined bound, and its memory below that is checked against the partner's record count rather than stated ([FILE_SYNC_MEMORY.md, The partner's round](FILE_SYNC_MEMORY.md#the-partners-round)).
- **The ceiling a partner states bounds only what this party sends it.**
  A partner that states a ceiling above what it can hold meets its own receive checks; one that states a ceiling below the truth only stops an exchange it is party to.
  Either party's receive checks read its own ceiling, never the partner's statement.

### Matched-record lists in parts: the aggregate bound

A cascade sends each list naming matched records -- a round's association table, original-index list and groupings, a mapped-element list, the returned list, and the payload rows -- in parts, each its own frame, and single-pass sends message 3, the resolved association table, the same way ([LINKAGE_MESSAGES.md, A list of matched records is sent in parts](LINKAGE_MESSAGES.md#a-list-of-matched-records-is-sent-in-parts), where the header, the body, the part size, and the refusals are specified).
The bounds that hold over partner content across the whole list:

- **Each part is held to the per-frame bound.**
  A part is an ordinary frame at the transport read gate -- `MAX_FRAME_SIZE_BYTES` (536,870,888 bytes) on file-sync, [`MAX_WEBRTC_FRAME_BYTES`](#webrtc-data-channel-inbound-bound) (268,435,456 bytes) on the WebRTC data channel.
- **A word-list part is held to its entries' bytes.**
  A part of any of these lists but the payload is refused, before its body is read, past the bytes the entries it can still hold take at their longest, a bound LINKAGE_MESSAGES.md derives from the agreed terms, the record counts and the round's own sets ([The bytes a receiver admits](LINKAGE_MESSAGES.md#a-list-of-matched-records-is-sent-in-parts)).
  The transport has read the part whole by then, so this bounds what is made from the part, not what the transport reads; a payload part has no such bound.
- **A word-list body is checked against its own length first.**
  Its tag, entry count and count words are checked against the words the body holds before any array is made from it, so the room made for a list while its parts are read follows the words they have held, at most twice as many, and never a count they state ([What the receiver refuses, reading the parts](LINKAGE_MESSAGES.md#a-list-of-matched-records-is-sent-in-parts)).
  Copying the read list into arrays of its own length then takes at most one more copy of its longest column.
- **A payload body is checked against its own length first.**
  Its row and column counts and every byte length are checked against the bytes the body holds, and every name and value checked as UTF-8, before any array or string is made from it; the values are then kept as one copy of their bytes ([What the receiver refuses, reading the parts](LINKAGE_MESSAGES.md#a-list-of-matched-records-is-sent-in-parts)).
- **The receiver holds one unread part at a time.**
  Each part's header is checked and its body read as the part arrives, before the next part is read (`readListParts`, `packages/psi/src/matchedListParts.ts`).
  The unread bytes a list holds at any moment are therefore at most one per-frame bound, whatever its part count, and a part refused on its header or its body ends the receive at that part.
- **The read list is held to the declared entry count.**
  The first part's declared entry count is held to the bound LINKAGE_MESSAGES.md derives from the agreed terms and this party's own result, and the part count to at most that entry count (1 for an empty list).
  Every part of a non-empty list holds at least one entry and no part runs past the declared count, so the read parts hold at most that many entries between them.
- **A stated limit: a payload's total is bounded only by its rows.**
  A payload part has no bound but the per-frame bound, and the receiver keeps a copy of each part's values until the run ends, so the partner's payload can total its declared row count times the per-frame bound, the row count at most the pairs in this party's matched table: 1,000 rows over WebRTC admit up to 268,435,456,000 bytes.
  A partner that sends that much ends the receiver's run on memory, and nothing is disclosed.
  The payload is the partner's own disclosure, which the operator agreed to receive, and a legitimate payload of large values cannot be told from one sent to exhaust memory, so no total is enforced.

Frames the transport has delivered but the receive has not yet read sit in the inbound queue, which bounds them by count and by bytes, as the [WebRTC data-channel inbound bound](#webrtc-data-channel-inbound-bound) states for every frame.
`packages/psi/test/matchedListParts.test.ts` drives a refused part ending the receive before the next is read, and a part parsed before the next one arrives; `packages/psi/test/uint32ListParts.test.ts` drives each word-list body refused with no array made.

### The streamed match and masking chunks: no wire change

The joiner's engine matches with the streamed match, fed the setup's parts as they arrive and the response in pieces, and a PSI engine masks in chunks of at most 51,200 elements ([SINGLE_PASS_CEILING.md, The single-pass dataset ceiling: receiver memory and masking compute](SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute)).
Each is the receiving engine's own call pattern:

- **No wire bound changes.**
  Every frame, its bytes and their order are what an engine running each operation as one call sends and receives, so the per-frame bound, the combined bound and the receive ceiling above hold as stated.
  The joiner puts the association table the streamed match returns in partner index order, ties by local index, before it sends it.
- **Nothing more is disclosed.**
  The count-only response, which holds the byte-order shuffle, is fed to the streamed match whole and in its own order; the engine counts the setup elements it marks once the whole response is fed, and no per-piece count leaves it.
  The result equals the one-call result ([PSI_C.md, PSI-C](PSI_C.md#psi-c)).
- **The engine reads the partner's bytes itself.**
  The streamed match reads the setup and the response as packed 49-byte points across piece boundaries, and refuses a setup or response ending inside a point and a response point that is not a canonical compressed P-384 point.
  A refused setup is discarded.
  The length check has bounded the setup's element count before any part reaches the engine.
- **A setup not strictly ascending is refused.**
  The streamed match refuses it as the setup arrives, at the piece that shows it and before the joiner sends its request, as a protocol error whose text holds no partner bytes ([SINGLE_PASS_CEILING.md, The single-pass dataset ceiling: receiver memory and masking compute](SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute)); the check is linear in a count the length check has already bounded.
- **The streamed match decrypts the response once.**
  Its cost follows the response's element count, which the request this party sent bounds, whatever the partner sends.
- **A partner's request size sets only the number of masking chunks.**
  Answering a larger request takes more chunks, not more curve operations: each element is masked once.

## Browser SFTP packet bound

The web app's SFTP client (`apps/web/src/psi/transport/browserSsh/sftp/sftpClient.ts`) reassembles SFTP version 3 packets from the SSH channel's data itself, on every SFTP run of the hosted web app.
Each packet declares its own length in its first four bytes, up to 4 GiB, so without a cap a hostile SFTP server admin -- an adversary under the threat model (see [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#threat-model)) -- would choose the allocation.
The client refuses a packet whose declared length exceeds **262,144 bytes** (`SFTP_MAX_INBOUND_PACKET_LENGTH`).
It checks the four length bytes before it allocates any of the packet, and ends the session with an `SftpPacketTooLargeError`: every outstanding request rejects with it, and the channel is closed.

**The value is the longest packet OpenSSH's own `sftp` client accepts.**

- Driven on 2026-12-01 (OpenSSH 9.2p1's `sftp` on Debian 12, run as `sftp -b <batch> -D <server>` against a scripted server over its standard input and output), the client accepted a NAME reply declaring 262,144 bytes.
  It ended the session on one declaring 262,145, 262,148, 300,000 or 1,048,576 bytes, with "Received message too long".
  The client of other OpenSSH versions is not measured.
- The largest reply the client asks for fits within the cap.
  The client asks for at most **261,120 bytes** in one READ (`SFTP_MAX_READ_BYTES`), and refuses a larger read before sending it.
- 261,120 bytes is what OpenSSH's sftp-server returns for any larger READ.
  Driven on 2026-11-11 (OpenSSH 10.3p1's sftp-server on macOS, over its standard input and output), its `limits@openssh.com` reply gave a max-read-length of 261,120, and READs of 261,120, 261,121, 262,144 and 1,048,576 bytes each returned 261,120 bytes.
- A DATA reply adds 9 bytes to its data: the type byte, the request id and the data's length.
  So OpenSSH's reply to a full READ declares 261,129 bytes, which the browser suite reads from a real sshd (`apps/web/test/browser/browserSftpClient.test.ts`).
- A NAME reply is not bounded by the READ size.
  In the same 2026-11-11 probe the server sent at most 100 entries per READDIR reply, declaring 60,609 bytes for 100 names of 255 bytes, and 161,009 for 100 names of 765 bytes of UTF-8, which APFS admits.
  A reply longer than the cap is refused, not read, as OpenSSH's own client refuses it.

**Within the cap.**
The client holds at most one partial packet: it hands each data event back to the SSH channel's window once the event's complete packets are dispatched.
It also ends the session on a reply to no outstanding request, an unknown or an already-answered id, and on a DATA reply longer than the READ asked for.
It sends no packet declaring more than **262,144 bytes** (`SFTP_MAX_OUTBOUND_PACKET_LENGTH`), the max-packet-length in the same `limits@openssh.com` reply; in the same probe the server ended the session on a WRITE declaring 262,145 bytes.

## Browser SFTP transport bounds

The web app's SFTP file transport (`apps/web/src/psi/transport/browserSsh/browserSftpTransport.ts`) runs a file-sync connection over the SFTP client above.
The hosted web app's SFTP runs load it on demand through the run connection (`apps/web/src/psi/transport/sftpRunConnection.ts`): a one-off run as inviter or acceptor (`apps/web/src/exchange/hostedSftpRun.ts`) and a recurring exchange's run (`apps/web/src/psi/managed/managedSftpRun.ts`). On a console build `selectExchangeDriver` (`apps/web/src/psi/exchangeDriverSelection.ts`) selects the server job for `sftp`, so no console run builds it.
It holds the CLI SFTP adapter's memory bounds at the same figures, read from `@alcove/file-sync` (`packages/file-sync/src/transportOperationBounds.ts`) rather than restated, and fails each with the same terminal error type.

- **Inbound frame size.**
  `get()` refuses a file once it holds more than the `maxBytes` its caller passes, with a `FrameSizeExceededError`, whatever size the listing reported.
  Its READs ask for disjoint ranges that together reach no more than one byte past the cap, and a reply holding that byte is refused whichever replies are still outstanding, so the buffer the transport reads the file into is never longer than `maxBytes`.
  Each reply is copied into that buffer, which grows with the highest offset received, and leaves nothing else held, so the memory a read takes follows the file's size, whatever the size of the replies.
  While the buffer grows, and when the read returns the file in a buffer of its own, two copies exist at once.
  The caller's cap is the one the [frame-size bound](#inbound-frame-size-bound) sets for the CLI.
- **Requests in flight.**
  `get()` and `put()` keep up to **32** READ or WRITE requests in flight (`SFTP_TRANSFER_WINDOW`), and take replies in any order.
  `get()` sends one READ first and allows one more for each reply holding data, so a file one READ holds takes at most three READs; it asks again for the rest of a short reply's range, and the file ends at the lowest offset answered with end-of-file.
  `put()` writes its 64 KiB chunks at their offsets, except under `flags: "a"`, where the server places each chunk at the end of the file in the order it takes them, so chunks go one at a time.
  The window bounds the work a transfer puts on the server, not memory: what `get()` holds is bounded above, and `put()` holds its caller's data already.
- **Why 32.**
  Measured on 2026-12-01: a 4 MiB file written and read back through `BrowserSftpTransport` in Chromium, through the SFTP relay to OpenSSH 9.2p1's sshd on loopback, with each message from the relay delayed 0, 10 or 25 ms in the page; the median of three runs at each window.
  With one request at a time the write took 2.7 to 3.9 s and the read 0.37 to 0.87 s.
  At a 25 ms delay the write took 622, 365, 263, 184 and 229 ms at windows of 4, 8, 16, 32 and 64, and the read 437 to 451 ms at every window from 4 up.
  32 gave the shortest write at that delay, and the read did not change with the window from 4 up; at 0 and 10 ms the writes from window 8 up were within 50 ms of one another.
  The run measured one machine and one browser, so the figure is the best of those measured, not an optimum.
- **Directory listing.**
  `list()` reads one READDIR reply at a time and refuses more than **8,192 entries** (`MAX_DIRECTORY_ENTRIES`) or a name over **255 bytes** of UTF-8 (`MAX_FILE_NAME_BYTES`), with a `DirectoryListingBoundsError`, checking the entry count first as both CLI adapters do.
  One reply is itself bounded by the [packet bound](#browser-sftp-packet-bound).
  A reply declaring more than 8,192 names is refused from its count field, before any name is read, and `list()` reports it as the same `DirectoryListingBoundsError`, so it never holds more than 8,192 entries.

Its liveness bounds are in [TRANSPORT_LIVENESS.md, Browser SFTP transport liveness](TRANSPORT_LIVENESS.md#browser-sftp-transport-liveness).

Three bounds cover the SSH session beneath it, from the connect on: the client keeps no channel the server opens, it holds a limited number of bytes it has not read, and it keeps back a limited number of messages during a key exchange.

### Channels the server opens

The client keeps no channel the server opens (`connectBrowserSsh`, `apps/web/src/psi/transport/browserSsh/browserSshClient.ts`).
An SFTP client has no use for one.
From the start of the sign-in on, it refuses each with the reason "administratively prohibited" (RFC 4254, section 5.1), and the run goes on: the one channel of the session is the one the client opened for SFTP.
Before the sign-in starts, such a message ends the connection, and the connect fails.

### Browser SSH unread bound

The client counts the bytes that arrived from the relay and that the SSH library has not read (`SshRelayStream`, `apps/web/src/psi/transport/browserSsh/sshRelayStream.ts`).
Over **355,467,264 bytes** (339 MiB, `sshUnreadLimitBytes`) it closes the relay socket, takes in nothing more, and ends the run with a `BrowserSshUnreadLimitError`, a `UsageError`.
What it held can stay in memory until the run has ended its SFTP session.
The run does not connect again, and a schedule does not try again in the same window.

**The figure is a sum.**
An SSH server may send only as much channel data as the client's window allows, and the client gives window back only for data it has read.
The figure is the most wire bytes that window can take, so a server that keeps to the window never reaches it, whatever the size of its packets:

| Term | Bytes | Where it comes from |
| --- | --- | --- |
| The channel window the client advertises | 1,048,576 | `SshChannel.defaultMaxWindowSize`, read from the library |
| The longest packet holding one byte of channel data | 338 | 4 for the packet length, 1 for the padding length, 14 for an extended data message with one byte, 255 for the most padding SSH allows, and 64 for the longest MAC the client offers, read from its configuration |
| A window full of such packets | 354,418,688 | 1,048,576 x 338 |
| Packets the window does not count, such as those of a key exchange | 1,048,576 | The longest packet the library reads |
| **The bound** | **355,467,264** | |

Under the ciphers and MACs the client offers, packets of one byte built with the library take 36 to 100 bytes with the least padding, and at most 336 with the most.
The longest with the least padding is an extended data message under `aes256-ctr` with `hmac-sha2-512-etm@openssh.com`, and the longest with the most is one under `aes256-ctr` with `hmac-sha2-512`.
With the least padding alone a full window is 100 MiB; the bound takes the most, since SSH lets a server choose its padding (RFC 4253, section 6).

**What an OpenSSH server reaches.**
Measured on 2027-01-02: 100,000,000 bytes written and read back five times at each setting through `BrowserSftpTransport` in Chromium, through the SFTP relay to OpenSSH 9.2p1's sshd on loopback, counting the unread bytes as each message arrives, that message included.

| The server's `RekeyLimit` | Most unread in a write, about | Most unread in a read |
| --- | --- | --- |
| Not set | 3 KB | One relay message, 64 KiB |
| `1M`, about 229 key exchanges in a write and a read together | 3 KB | One relay message, 64 KiB |
| `16M` | 4 KB | One relay message, 64 KiB |
| `default 1`, every second | 4 KB | One relay message, 64 KiB |

The figures for a write vary a little from run to run.
The runs measured one machine and one browser.

**What the bytes take in memory.**
Messages that arrive while nothing reads are copied together into buffers of 64 KiB, so many small messages take little more than their bytes.
In Node, a small message kept on its own took about 550 bytes.

**A limit.**
The count starts where the browser hands a message to the page.
What the browser itself holds before that is not counted, and was not measured.

**Held by**: `apps/web/test/unit/psi/browserSsh/browserSshBounds.test.ts` (the refused channels, the sum, the size of each packet, a window full of one-byte packets that are not read, a stalled write with the server sending on, the same with acknowledgements queued ahead, and a server over the bound during the sign-in, with one connection in all); `sshRelayStream.test.ts` (the count) and `browserSftpReconnect.test.ts` (no further connection), beside it.

### Messages kept during a key exchange

While a key exchange is under way, the SSH library keeps back every message of the client that is not part of the exchange, and sends them once it ends.
The client counts them in each exchange (`BrowserSshClientSession`, `browserSshClient.ts`), whichever side started it.
Over **4,096 messages** (`SSH_KEPT_MESSAGES_LIMIT`) it ends the run with a `BrowserSshKeptMessagesLimitError`, as it does over the unread bound: the run does not connect again, a schedule does not try again in the same window, and the person reads the same words.
The count starts again when the server's `SSH_MSG_NEWKEYS` ends the exchange.

**The figure is a sum, with room above it.**

| Term | Messages | Where it comes from |
| --- | --- | --- |
| The WRITEs one `put()` has in flight | 96 | 32 (`SFTP_TRANSFER_WINDOW`) of 64 KiB and a header, each 3 messages over packets of 32 KiB, whatever the server's window |
| The READs one `get()` has in flight | 32 | One message each |
| Room | x 32 | For a server that takes smaller packets, and for the client's replies and window messages. With packets of 1 KiB, 32 WRITEs take 2,080 messages |
| **The bound** | **4,096** | |

**What an OpenSSH server reaches.**
Measured on 2027-01-02, in three writes and three reads of 100,000,000 bytes at each setting, as above: the most messages kept in one exchange were 45, in a write at `RekeyLimit 1M`, and the most in a read was 3.
The count in a write varies from run to run with where the key exchange falls.

**Held by**: `apps/web/test/unit/psi/browserSsh/browserSshBounds.test.ts` (the 96 messages of a write, an exchange that either side started and the server does not end, a count that starts again, and the sign-in).

## Directory-listing bound

A companion transport-read control bounds the directory listing itself.
This one is independent of the AEAD layer and of file contents: the two parties rendezvous through a shared directory the adversary controls, and the transport's `list()` call enumerates it.
Left unbounded, a hostile filedrop/SFTP server admin can write a very large number of files, or files with very long names, and drive the listing to allocate an array and per-entry metadata proportional to the attacker-chosen directory contents.
This is the same memory-exhaustion impact class as the frame-size DoS, reached through a different vector (directory enumeration - entry count and name length - rather than a per-file body read).
The transport refuses a listing that breaches either of two bounds - more than **8,192 directory entries**, or any single entry whose filename exceeds **255 bytes** of UTF-8 - with the same kind of terminal, typed error as the frame-size bound (a `DirectoryListingBoundsError`, a `UsageError` subclass, exit 64).
The refusal fails the exchange rather than silently truncating the listing to the cap and processing it: against a hostile rendezvous directory, refusal is the safer default, since truncation risks dropping a legitimate exchange file an attacker buried under filler.

Both bounds are derived, not round numbers, and both comfortably exceed what a legitimate exchange produces.
The **8,192-entry** cap is set from a memory envelope: the worst-case at-cap allocation is the retained entries, each a name of up to the 255-byte limit plus per-entry object overhead, so the listing allocation is bounded to roughly 5 MiB.
Measured 2026-10-08 in the development container (Linux arm64) as heap retained after listing, a list of 8,192 files with 255-byte names retained about 645 to 650 bytes of heap per entry through the SFTP adapter against the in-process harness server, and about 360 through the local-filesystem adapter, so 5.1 MiB at most.
That is about two orders of magnitude below the 512 MiB single-frame budget the frame-size bound already governs, so directory enumeration cannot become the dominant memory vector.
It still exceeds the order-of-ten files a legitimate exchange produces (the two `-hello-<bytes>.json` files, at most one `-lock.json` or the `-ack.json` markers, transient `-joining-<bytes>.json` sentinels and `temp-*.tmp` writes, and the bounded set of PSI message frames) by roughly three orders of magnitude.
That leaves generous headroom for a retain-mode directory that accumulates message and ack files across many sequential exchanges before the operator rotates it (retention is an out-of-band operator responsibility).

The **255-byte** filename cap is the POSIX `NAME_MAX`, the per-path-component limit every mainstream filesystem enforces (ext4, XFS, APFS, NTFS).
It is measured in UTF-8 bytes rather than as a JavaScript string length, which counts UTF-16 code units and would admit a name of multi-byte characters up to three times the limit.
The longest filename a legitimate exchange writes - the ack marker of a timestamped message - is on the order of 120 characters, and a name longer than 255 cannot exist on a conformant filesystem.
So it is necessarily synthetic: the SFTP protocol imposes no name-length limit, so a hostile server can return such a name in a READDIR response even though its own filesystem could not hold it.

The bound is enforced at the transport `list()` layer in both adapters - the point before the listing is materialized - not at a higher layer that has already consumed it.
The local-filesystem adapter streams entries through `fs.opendir` (which yields entries in bounded batches) rather than `fs.readdir` (which materializes the whole directory into one array, on top of the per-file `stat` fan-out that follows).
The entry-count check therefore stops the walk - capping both the retained array and the stat fan-out - at the bound regardless of how many entries the directory holds.
The SFTP adapter does not delegate to ssh2-sftp-client's `list()` (which passes the directory path to `readdir`, accumulating the entire remote listing into one array before returning).
Instead it opens a directory handle and reads one server batch at a time through the low-level `opendir`/`readdir`/`close` protocol, applying the checks as entries arrive, so a single READDIR response - itself bounded by the SSH transport's maximum packet size - bounds the allocation to at most the cap plus one batch.
Guarding only the local adapter would leave the SFTP path - the one with the explicitly in-scope adversary, the server admin - exposed, so both adapters are bounded.

These bounds are on one listing, and a run lists the directory at every poll.
Over a run, the poll loop warns about at most **8,192** different names that are not part of the exchange (`MAX_DIRECTORY_ENTRIES`, the most one listing may hold), then writes one line saying that further ones will not be listed.
After that line it neither warns about a further name nor keeps it in memory, and the exchange continues (`warnUnexpectedFiles`, `packages/file-sync/src/fileSyncMessageLoop.ts`).

## Rendezvous symlink refusal

A companion control on the same partner-writable rendezvous directory refuses a symlink planted at an entry, rather than following it.
The two parties rendezvous through a shared directory an adversary can write into; in the filedrop / synced-folder case the partner's writes sync into the local operator's own copy of that directory.
An entry planted there as a **symlink**, if the transport followed it, would redirect a rendezvous read or write out of the directory to an arbitrary path on the local filesystem the partner does not otherwise control.
A followed read could pull a local file (a credential, an unrelated document) into the read path, and -- the sharper impact -- a followed write could truncate or clobber a local file outside the rendezvous directory with exchange bytes.
The directory's contents are partner-supplied but the surrounding local filesystem is the trusted operator's, so this is a partner-reachable path-redirection vector distinct in kind from the memory bounds above and the liveness bounds in [TRANSPORT_LIVENESS.md](TRANSPORT_LIVENESS.md) (a confidentiality/integrity break, not a resource exhaustion).

The local-filesystem adapter refuses it at the open: every rendezvous read/write primitive -- `get()`, `put()`, and `createExclusive()` -- opens its target through `openNoFollow` (`localFSClient.ts`), which adds `O_NOFOLLOW` to the open flags, so an open whose final path component is a symlink is refused (POSIX `ELOOP`) rather than resolved to the link target.
This mirrors the `O_NOFOLLOW` temp-file discipline the credential and result writers use (see [CREDENTIAL_STORAGE.md](CREDENTIAL_STORAGE.md#posix-write-discipline)).
`O_NOFOLLOW` is absent on Windows, where it drops from the open mask and leaves the open otherwise unchanged.
It refuses only a symlinked final *entry*, not an intermediate directory component, so a legitimately symlinked share root or mount point is still traversed and a rendezvous directory that is itself a mounted symlink is unaffected.

The critical control on the read path is not `O_NOFOLLOW` but the directory listing's own symlink filter.
`list()` enumerates through `fs.opendir` and retains only `Dirent.isFile()` entries (see [Directory-listing bound](#directory-listing-bound) above), so a symlink is dropped before its name is ever handed to `get()`, and every `get()` call site -- the poll loop's message reads and the rendezvous gate's hello read alike -- reads only a name the listing reported.
`O_NOFOLLOW` is the primitive-level safety check there, for a symlink swapped in at a name the listing already committed as a regular file, a time-of-check/time-of-use race the filter alone cannot close.
On the write path there is no such filter: `put()`, `createExclusive()`, and `rename()` destinations are built from authenticated protocol state at predictable rendezvous names, never from a listing.
In the default mode the bytes are first put at a `temp-<uuidv4()>.tmp` or `temp-hello-<uuidv4()>.tmp` name no partner can predict, and the final name is reached by a rename, which replaces an entry planted there without following it.
`O_NOFOLLOW` is therefore the *primary* defense against a symlink pre-planted at a predictable name only where a `put()` writes the final name directly, when writing without renaming.
`createExclusive()` additionally opens with `O_EXCL`, which already refuses any pre-existing entry -- a planted symlink included -- so its `O_NOFOLLOW` is redundant defense in depth on the same open.
A whole-file `put()` (flag `w`, the default) opens its destination without `O_TRUNC` and `fstat`s the handle: when the regular file there has more than one link, the handle is closed, the name unlinked, and a new file created at it with `O_EXCL` and `O_NOFOLLOW`, so the write replaces the name and leaves the file its other links name unchanged; otherwise the file is truncated through the open handle.

Every exchange file is a regular file, and `openNoFollow` holds its opens to that.
Each open also passes `O_NONBLOCK`, which is absent on Windows and has no effect on a regular file.
After the open, `openNoFollow` `fstat`s the handle, and when the handle is not a regular file it closes the handle and refuses with a `UsageError`.
The read path therefore applies the listing's `isFile()` filter a second time on the handle it actually reads.
The lock joiner's `<id>-joining-<bytes>.json` sentinel is written temp-then-rename, the same as the hello (see [FILE_SYNC.md](FILE_SYNC.md)), unless writing without renaming, where it is put at its name directly, through the same `O_NOFOLLOW` open as any `put()`.

The control is scoped to the local-filesystem adapter.
The SFTP adapter resolves every path on the server, where the server admin is already the in-scope adversary with full control of the files it serves (see [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#threat-model)), so a server-side symlink grants no capability the threat model does not already cede.
The local-filesystem adapter is the one case where the rendezvous directory's contents are adversary-supplied while the surrounding filesystem is the trusted operator's.

**A stated limit: a direct write follows a link a co-tenant planted.**
An account on the server that can write the exchange directory, and is not its admin, can plant a symlink at a final name there too.
A direct write to a final name ([FILE_SYNC_RUN.md, Writing without renaming](FILE_SYNC_RUN.md#writing-without-renaming)) is opened by the server, so on a server that follows a link when it opens a file for writing, the write lands in whatever file the link names that this party's server account can write.
Writing without renaming is opt-in.

## WebRTC data-channel inbound bound

The [Web signaling surface bounds](SIGNALING_SERVER_BOUNDS.md#web-signaling-surface-bounds) cover the signaling *socket* -- the broker the two browsers rendezvous through.
The PSI payload itself never crosses that socket: it flows peer-to-peer over the WebRTC *data channel*, which is the surface this bound covers.
The adversary here is the exchange counterparty, a mutually-distrusting peer (see [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#threat-model)) -- authenticated by the P-256 handshake, but free to be hostile or buggy thereafter.
The bound acts on every datagram the data channel delivers, before the application-layer AEAD check, so it applies to the coordination server too where that server is in the path ([CHANNEL_SECURITY.md](CHANNEL_SECURITY.md#which-channels-request-it)); a TURN relay forwards DTLS without terminating it and is not in scope.

No existing control reaches this transport.
The web path applies `@alcove/session`'s `EncryptedMessageConnection` over the data channel (`apps/web/src/psi/authenticateExchange.ts`), but that wrapper's ~512 MiB `MAX_FRAME_SIZE_BYTES` check reads a frame only after the transport has reassembled it, so it does not bound reassembly.
The only inbound limiters that do apply are the library's count/structure bounds on the *parsed* payload-exchange message (the web wire is BinaryPack, not JSON, but those bounds act on the deserialized structure either way) and the `QueuedMessageConnection` bounds below, which count a frame only once it is delivered -- none a bound on a frame while it is reassembled.
The large raw PSI set frame -- one party's full encrypted set as raw elliptic-curve points, **49 bytes per element** on the wire (see [PROTOCOL.md](PROTOCOL.md#psi-set-framing)) -- is sent as a single binary `Uint8Array` that, left unbounded, PeerJS reassembles with no byte cap.

The control is one reassembler on every inbound path.
The fixed constants below and the `scanFrameStructure` structural pre-scan they parameterize live in `@alcove/connection` (`packages/connection/src/binaryPackBounds.ts`); the reassembler that applies them, `BoundedInboundFrames`, is in `@alcove/webrtc` (`packages/webrtc/src/webrtcInboundBounds.ts`), takes no limit from its caller and decodes through that package's PeerJS framing (`packages/webrtc/src/peerjsWire.ts`).
Both applications read every datagram of the PeerJS wire through it, on a data channel and on a WebSocket relay path alike, so every WebRTC transport enforces one implementation of the bounds rather than a per-transport re-derivation.
What hands it datagrams stays with each transport: the werift socket with the CLI transport (`apps/cli/src/connection/webrtc/`), and the read installed over a PeerJS internal, described below, with the web transport (`apps/web/src/psi/transport/boundedReassembly.ts`).
The control bounds the receive path on several axes, each fail-closed with a terminal `protocol` `ConnectionError`, since every bound sits far above any legitimate frame so an over-bound frame is never benign.
Each refusal names the rule that fired -- the nesting-depth cap, the per-string cap, the byte-backed-elements check, the cumulative element rule, or the map-key rule -- so the failure an operator (or a support thread) reads identifies the control that refused the frame.
The wording of those five rules is rendered once in `@alcove/connection` (`describeFrameStructureRefusal`), so every receive path words each of them identically, and is composed from that rule's own fixed limit: no length, count, depth, or byte the peer chose reaches an operator through it.
(The wire-byte and chunk-count caps below compose their own predicates in the reassembler, from the same fixed limits.)
PeerJS chunks a binary frame larger than its ~16 KiB MTU into slices, and its own receive path reassembles and `unpack`s every frame with no cap on any of total wire bytes, deserialized structure size, retained chunk count, or concurrent reassemblies, and no eviction of a never-completed partial.
So the web transport replaces `_handleDataMessage`, the method PeerJS's binary connection hands every datagram its data channel delivers to, with a read through `BoundedInboundFrames`, and no datagram reaches PeerJS's own unpack or reassembly.
The reassembler scans each datagram before unpacking it and each frame its chunks assemble into before unpacking that, so the offending chunk is never stored and the offending frame is never unpacked, whether it arrived chunked or, as the deserialized-structure attack below needs only a tiny frame, whole.
The web read handles what the reassembler returns as PeerJS's dispatch would: a chunk kept toward a frame not yet whole reports progress, the in-band close sentinel closes the connection, and a whole frame is emitted as a `data` event with the length it was received at.

**Chunk envelope shape.**
Every field of a chunk envelope is peer-chosen, and a reassembler that stored a slice as `new Uint8Array(data)`, as PeerJS does, would allocate a zero-filled buffer of that many bytes for a number or a numeric string.
So before any bound below charges a chunk, the reassembler refuses an envelope whose message id is not an integer, whose chunk count is not a positive integer, whose index is outside that count, or whose `data` is not binary (a typed-array view or an `ArrayBuffer`) or is empty.
The binary test is a brand check, not a prototype check: BinaryPack's `unpack` assigns a map's `__proto__` key as the decoded object's prototype, so a plain object can inherit from a real `ArrayBuffer`.
A shared fixture set (`WEBRTC_CHUNK_ENVELOPE_FIXTURES`, `packages/webrtc/src/testing/webrtcInboundFrameFixtures.ts`) drives both applications' receive paths, so they refuse the same envelopes in the same words.
Any throw while the reassembler reads a datagram fails the connection rather than leaving it open to the next datagram.
Within one frame the reassembler also refuses a chunk whose count differs from the frame's first chunk, or whose index was already received, each before it charges the chunk: PeerJS keeps the first count and completes a frame on the number of chunks received, so either would complete it with a hole or a missing tail.
On the web data channel the first refusal also ends the read: no later datagram is read, and the reassembler, with every partial it holds, is dropped.
The partner's close sentinel ends the read the same way, once PeerJS's own close has returned: PeerJS still hands over the datagrams already queued when it closes, and none of them is read.

**Wire-byte cap.**
A running total of bytes across all in-flight reassemblies is bounded by **`MAX_WEBRTC_FRAME_BYTES` = 268,435,456 (256 MiB)**, each chunk charged the bytes of the datagram it arrived in; a chunk that would push it over fails closed rather than allocating proportional to the peer-chosen size.
The total spans every in-flight reassembly, so this single bound caps a single oversized frame, a single big never-completed partial, and the aggregate of concurrent partials alike.
Like the file-sync frame-size cap it is a chosen memory bound rather than a derived platform ceiling, but sized against a different envelope: this one is a browser-tab *memory envelope*, in the spirit of the directory-listing cap -- above the realistic largest legitimate frame, below a tab-crashing allocation.
The largest legitimate inbound frame is the raw set frame above, sent as binary with no base64url 4/3 inflation (both this wire and the file-sync wire send a frame as raw bytes).
A set over one frame, the first round's included, goes in parts each within this cap (_Sender-side sizing_ below), so this bound meets a larger frame only from a partner that does not size its frames.
256 MiB -- which at that element size admits about 7.67 million elements -- is half the file-sync 512 MiB cap in deference to the tab's smaller heap.
Under the application encryption the refusal reaches the caller of the encrypted connection unchanged, as a `protocol` failure; `apps/cli/test/integration/webrtc/transport.test.ts` holds that on the command-line application's receive path under both envelope versions.
This counts *wire* bytes; what those bytes unpack to is a multiple of them, stated next.

**Sender-side sizing.**
Each WebRTC transport also states this bound for its own sends (`outboundWebRtcFrameBound`: the web app's `openPeerMessageConnection` and the CLI's `webRtcMessageConnection`, each returning the bound its receive path applies), and a party weighs its PSI set frames against it before they go on the wire: at every round, the first included, it sends each set in parts each within the bound ([LINKAGE_MESSAGES.md, A PSI set is sent in parts](LINKAGE_MESSAGES.md#a-psi-set-is-sent-in-parts)).
What the count of its first round at the start of the exchange refuses is a set over `MAX_PSI_DECODE_ELEMENTS` and, once the terms are exchanged, a set over the partner's stated receive ceiling, not a set over one frame ([LINKAGE_MEMORY.md, The first round is counted at the start](LINKAGE_MEMORY.md#the-memory-ceiling-and-the-csv-intake-cap)).
A connection wrapped by the channel-encryption layer (`EncryptedMessageConnection`) states the same bound and adds its envelope's bytes (`outboundFrameOverheadBytes`) to each frame's length before the check, since the envelope is on the wire too.
What each check weighs, and the charge that makes a frame the sender admits one no receiver refuses, are specified in [LINKAGE_MEMORY.md](LINKAGE_MEMORY.md#the-memory-ceiling-and-the-csv-intake-cap).
The refusal is the sender's own and holds no partner-authored text: its figures are frame sizes and the fixed bound.

**Deserialized-structure rules.**
The wire-byte cap does not by itself say what a frame retains, because BinaryPack `unpack`s a frame into a JS structure _synchronously, before delivery and before any schema validation_, and that structure is a multiple of the wire.
BinaryPack encodes an empty object or array in one byte but `unpack` allocates a real JS value per element; an `array32` header eagerly allocates `new Array(N)` for its declared count _even when the elements are absent_, because `unpack` reads past the end of the buffer as zero rather than throwing; and `unpack_string` builds a string one code point at a time, leaving a cons-string tree per character.
So a small frame of object/array headers deserializes to far more than its wire size.

Before delegating to `unpack`, `scanFrameStructure` walks the frame's BinaryPack bytes and refuses it on any of five rules:

- **Nesting depth**, above **`MAX_WEBRTC_REASSEMBLY_DEPTH` = 256**.
  This bounds the scan's own working stack, and with it the number of levels that can each reserve a backing store over the same wire bytes.
- **Per-string declared length**, above **`MAX_WEBRTC_STRING_BYTES`**, which is the web app's CSV intake cap `MAX_CSV_FILE_BYTES` (`packages/csv/src/file.ts`).
  A payload cell is not length-bounded upstream -- only column names are (see [Linkage-terms name-class character rule](PARSED_INPUT_BOUNDS.md#linkage-terms-name-class-character-rule)) -- so a cap below the intake cap could refuse a cell that reached the wire from an admitted file, while a cap at it bounds one value's retention at the largest file a party can bring.
  The two constants are held equal by a unit test.
  That sizing answers the browser dropzone, whose gate counts bytes; the other two input paths are bounded differently, and the cap covers them only as far as their own bounds reach.
  The CLI reads its input file from disk under no file-size gate at all -- what bounds a row there is the 8 MiB [single-line byte ceiling](PARSED_INPUT_BOUNDS.md#csv-read-single-line-byte-ceiling), which a quoted field of embedded newlines does not trip -- and the job-intent route bounds a request body at `MAX_JOB_BODY_BYTES` (424 MiB) while `MAX_INPUT_CSV_LENGTH` counts UTF-16 code units rather than bytes.
  A cell that reaches the wire from either path above 200 MiB of UTF-8 is refused by the receiving party's scan: a stated limit of what the cap's sizing covers, not a hole in the rule.
- **Byte-backed elements**: no container may declare more elements than the bytes that follow it can encode, each element needing at least one byte.
  This ties a container's declared count to the wire.
- **Cumulative elements**: the containers of one frame may not declare more elements between them than the whole frame's bytes can encode.
  This is what ties the frame's total declared count to the wire, which the per-container rule alone does not: nested containers can each be byte-backed against the same trailing bytes, and `unpack_array` reserves the declared width once per level, so 200 levels declaring 700,000 children over 701,000 wire bytes reserve 1.12 GB (1,598x).
  A legitimate frame always satisfies the sum, because each declared child is a value of its own that costs at least one wire byte to encode; the frames a current build sends declare one element over all their bytes (see _The largest legitimate frames_ below).
- **Map keys**: a map key that is not a string on the wire is refused rather than read.

The walk reads only container headers and payload lengths -- never materializing the payload, so it skips a large binary set frame in O(1) -- and refuses at the offending header before `unpack` allocates.
A read past the end (a truncated frame that passed the rules) is delegated: the bytes past the end unpack as zero-valued integers into stores an ancestor's declared count already committed, and PeerJS's own unpack errors on it.

_Why a map key is refused rather than read._
`unpack_map` assigns `map[key] = value`, so a key that is not already a string is retained as its _coerced string form_: a container key coerces to the joined string forms of every value below it, including the declared descendants `unpack` zero-fills past the end of the buffer.
That name's size grows with what the frame _declares_, not with the bytes it spends -- a sub-megabyte frame of nested `array32` headers at a key position coerces into a property name of hundreds of megabytes, an amplification the differential suite measures on the real unpacker.
The scan therefore refuses the frame the moment it reads a map key whose marker is not a string marker, deciding on that marker byte alone, before descending into the key, so a truncated frame cannot get one past the check.

Refusing is safe because no legitimate frame holds such a key: the pinned packer emits a map only for a plain JS object, whose own keys are strings by construction, and refuses a `Map` or `Set` outright.
That is a dependency assumption, so it is enforced as a check rather than recorded here alone -- the differential suite packs every value Alcove sends on the data channel with the real packer and requires the scan to accept each (see [WEBRTC_STACK.md](WEBRTC_STACK.md#upgrading-the-peerjs-stack-peerjs--peerjs-js-binarypack)).

_The envelope these rules leave._
The cumulative element rule admits at most one declared node per wire byte, so what an admitted frame retains is **(its wire bytes) x (the worst retention of one declared node)**.
Both quantities are measured against the pinned unpacker rather than modelled (`packages/connection/test/binaryPackRetention.test.ts`, run with `--expose-gc`; the figures below are from that harness on Node 26/x64, each frame decoded, measured, dropped and re-measured):

| Admitted value | Retained bytes |
| --- | --- |
| an empty `bin`, one wire byte | ~208 per declared node -- the per-value copy `unpack_raw` returns, and the worst of every one-byte marker |
| an empty `fixmap`, one wire byte | ~64 per declared node |
| an empty `fixarray`, one wire byte | ~40 per declared node |
| a declared array slot the wire does not fill | 8 per declared node |
| a string, whatever length it is split into | ~32 per wire byte -- the cons-string tree, per character |

A string is the one value whose retention is not per node, and its per-byte figure sits below the per-node worst, so the per-node worst is what the envelope multiplies by: **about 208x the admitted wire bytes**.
What the control does is make a frame's retention a stated multiple of its wire bytes, and refuse the shapes whose retention no wire quantity bounds at all: a coerced map key, and a nested chain that re-reserves the same wire bytes at every level.
The frames the multiple applies to are small: a frame that is not binary is held to `KEX_MESSAGE_MAX_BYTES`, 4,096 bytes, before the key exchange, about 852 KB retained at the multiple, and refused after it (_Frames before the key exchange_ and _Binary frames after the key exchange_, below).
The size holds whoever sends the frame: before the key exchange no sender is authenticated, and a sender can be the coordination server or the relay operator as well as the partner.

_The shape that reaches it._
It is a flat frame rather than a nested one.
An `array32` of empty `bin` markers spends one wire byte per value, exactly the density the cumulative element rule admits.
No structural rule constrains it: the cumulative rule is a bound on declared nodes per wire byte, and one node per byte is the shape that meets it.
It is not binary, so it is held to 4,096 bytes before the key exchange and refused after it.

_The largest legitimate frames._
Every frame a current build sends after the key exchange is an AEAD envelope ([WEBRTC_TRANSPORT.md, Application-layer encryption](WEBRTC_TRANSPORT.md#application-layer-encryption)), which the packer writes as one binary value.
The matched-record lists and the payload rows go inside it in binary parts ([Matched-record lists in parts](#matched-record-lists-in-parts-the-aggregate-bound)), so no frame a current build sends is an array of numbers or objects at the scale of a matched-record list.
A binary value declares one element over all its bytes, which the scan skips in O(1), so these frames sit far inside the cumulative element rule.
That is held as a standing check: `packages/connection/test/binaryPackBounds.test.ts` packs an envelope-sized binary value with the real packer at two record counts, extrapolates it to a browser party's single-pass ceiling (`BROWSER_PSI_SET_MAX_ELEMENTS`, [SINGLE_PASS_CEILING.md](SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute)) at 8 bytes a record, the size of that ceiling's resolved table, and requires it to keep a factor of three of headroom against the one-per-byte the rule refuses at.

**Retained chunk-count cap.**
Each receiver retains each chunk as its own `Uint8Array`, which holds several hundred bytes resident even for a one-byte slice, an overhead the wire-byte cap -- which counts only payload bytes -- undercounts, so a flood of tiny chunks could exhaust memory while staying under the byte cap.
Each chunk is therefore charged at least **`MIN_CHUNK_RESIDENT_BYTES` = 768** against the byte cap, and the chunks per reassembly -- both the count an envelope declares and the count retained -- are bounded by **`MAX_CHUNKS_PER_REASSEMBLY` = 131,072 (2^17)** -- ~8x the ~16,500 chunks a 256 MiB frame produces at the ~16 KiB (16,300-byte) MTU, so a legitimate frame is never rejected while a tiny-chunk flood is bounded.
A message's slot list starts empty and gains a slot as each chunk arrives, and the frame completes on the number of chunks received, so what a chunk costs before its frame completes does not depend on the count it declares.
Measured 2027-01-02 in the development container, a one-byte chunk that starts a new message took 4 to 6 us in Node 26.15.1 and 4 to 9 us in Chromium 161.0.8219.4, whether it declared 2 chunks or 131,072.
Legitimate chunks (~16 KiB) far exceed the 768-byte floor; a frame's last chunk can be shorter, and the sender's own frame check charges it the same floor ([LINKAGE_MEMORY.md](LINKAGE_MEMORY.md#the-memory-ceiling-and-the-csv-intake-cap)), so the floor never refuses a frame the sender admitted.

_The floor's measurement._
The most chunks a receiver retains at once, with every cap in force, is `min(MAX_CONCURRENT_REASSEMBLIES * (MAX_CHUNKS_PER_REASSEMBLY - 1), floor(MAX_WEBRTC_FRAME_BYTES / MIN_CHUNK_RESIDENT_BYTES))`: a reassembly completes, and releases its chunks, at its declared count, so it holds at most one fewer than the count cap, while the byte budget is shared by every reassembly in flight.
Both receivers apply the same three caps, so the count is the same for each: `min(1,048,568, 349,525)` = 349,525 at the 768-byte floor.
The count cap holds one frame to 131,071 retained chunks, so a flood reaches that count across three or more concurrent reassemblies, and the byte cap refuses the next chunk.
The floor is set at or above the per-chunk overhead of a minimal (one-byte) chunk at that count.
Measured 2026-10-08 in the development container: resident set growth per one-byte chunk, after forced collections, past a warm-up phase that unpacked as many chunks and retained none (a control that retained none in the measured phase too grew 0 to 62 bytes a chunk).
The 349,525 row was measured with every cap at its default, chunks spread round-robin across three and across eight reassemblies, each declaring 131,072 chunks, until the byte cap refused one; it shows the larger of the two layouts.
The other rows lifted the count and byte caps to show how the cost moves with the count.

| Chunks retained | Node, CLI receive path | Chromium, web receive path |
| --- | --- | --- |
| 262,144 | 632 | 701 |
| 349,525 | 586 | 668 |
| 524,288 | 520 | 625 |
| 1,048,576 | 460 | 610 |

- **Node** (26.10): the CLI's datagram path, `toFrameBytes` then `BoundedInboundFrames.accept`.
  Driven over a real werift loopback data channel at 100,000 chunks it grew 972 and 1,029 bytes a chunk, and the same path fed in-process grew 1,005; the retained slice is a copy that never shares the delivered datagram's buffer, so the larger counts above were fed in-process.
  The V8 heap holds about 208 bytes of each chunk.
- **Chromium** (151.0.7922.34, Playwright's headless shell): two peer connections in one page, the receiving end PeerJS's binary `DataConnection` with `boundChunkReassembly` installed, fed each message as PeerJS's own listener does; renderer resident set from `/proc`.
  The V8 heap holds about 127 bytes of each chunk, and reverse chunk order retains the same (661 bytes for 349,525 chunks of one frame, with the count cap lifted).
  This column predates the web receive path's move onto `@alcove/webrtc`'s `BoundedInboundFrames`; a re-measure of the current path in Chromium 160.0.8195.19, at 349,525 chunks with every cap at its default, read 612 to 726 bytes per one-byte chunk across 13 runs on a host whose load average reached 23 on 10 cores, under the 768-byte floor but too noisy to replace the column.
- **Chromium, by chunk order** (161.0.8219.4, Playwright's headless shell, 2027-01-02, development container): the web receive path (`boundChunkReassembly`) on PeerJS's binary connection class, fed in-process with no peer connection, 349,525 one-byte chunks with every cap at its default, until the byte cap refused one.
  Each reading followed 12 s of forced collections, so that Chromium had returned freed pages; a control that retained none read -4 and -3.
  Renderer resident bytes per chunk, over two runs a layout in index order and three in the others:

  | Chunk order | Three reassemblies | Eight reassemblies |
  | --- | --- | --- |
  | Index order | 398 and 583 | 585 and 585 |
  | Last index first | 579 to 584 | 589 to 591 |
  | Scattered over all 131,072 indexes | 577 to 582 | 595 to 599 |

  The V8 heap, which holds the slot lists, held 117 to 130 bytes of each chunk, the most for scattered indexes.
  The cause of the one reading of 398 is not known.

The cost per chunk falls as the count grows, so the figure that bounds the floor is the one at the most chunks a receiver can retain: Chromium's 668 bytes at 349,525; the floor is 15% above it.
A flood of one-byte chunks that fills the cap holds about 234 MB resident in Chromium and 205 MB in Node, against the 256 MiB cap.
A floor of 256 bytes let the count cap bind instead, at 1,048,568 chunks, about 482 MB resident in Node and 640 MB in Chromium.
`binaryPackBounds.test.ts` (`packages/connection/test/`) computes that count from the constants and holds the floor at or above the figure measured at the nearest count at or below it.
The floor must also not exceed the last chunk's charge on the largest frame a sender admits, `MAX_WEBRTC_FRAME_BYTES` modulo a full chunk's charge, 841 bytes; above it the floor would lower that frame, and `webrtcOutboundBound.test.ts` (`packages/connection/test/`) holds the floor at or below it.

_A limit of the floor._
The charge is max(length, floor), so a chunk just under the floor holds its payload plus a fixed overhead of about 600 bytes beyond its charge.
The measured worst case on the CLI path is about 466 MB resident at 349,525 chunks of 735 bytes (2026-10-08), about 1.7 times the 256 MiB budget.
Charging length plus overhead would close it, but it lowers the largest admitted frame and the browser receive ceiling.
This is a stated limit of the control, accepted rather than closed.

**Concurrent-reassembly cap.**
The number of concurrent incomplete reassemblies is bounded by **`MAX_CONCURRENT_REASSEMBLIES` = 8**; a new message id beyond the cap evicts the oldest incomplete partial (releasing its bytes).
The PSI protocol is strictly lockstep (see [PROTOCOL.md](PROTOCOL.md)) and the data channel is reliable and ordered, so at most one frame is ever mid-reassembly on an honest exchange.
8 is generous headroom, and the cap bounds a flood of partials from many distinct ids -- the metadata-overhead case the byte running-total does not catch, since many tiny partials stay under it.
Eviction is silent and non-fatal: a legitimate exchange never has a second partial, so eviction only drops adversarial data, and logging per eviction would itself be a spray-amplified log-flood vector.

**Datagram shape.**
Before the structural scan, both transports refuse a datagram that is not binary and one of zero length: a data channel types each message on its own, so a text message can arrive on a binary channel, and BinaryPack decodes a text or an empty message to the number `0` (measured in Chromium) rather than refusing it.
Both also refuse, rather than drop, a frame the real unpacker throws on, such as a string declaring more bytes than the frame holds, which the scan admits as a read past the end.
Only a throw from the reassembler itself is refused this way: on the web data channel, a throw from a `data` listener or from PeerJS's close, once the reassembler has returned, fails the connection with that error behind a `transport` wrap, keeping its own class rather than reporting a frame the peer did not send.
Both hold a datagram to the wire-byte cap before the scan, so one over it is refused as an over-cap frame rather than scanned.
That check is not redundant with the SCTP message-size ceiling: the ceiling is negotiated in the SDP, so a peer can raise its side of it, and the wire-byte cap is the check that does not move.
Both refuse a chunk stream whose chunks reassemble into another chunk envelope rather than a frame; no sender produces one, since a sender chunks an already-packed frame.
Both refuse a frame that decodes to an object inheriting from binary data without being binary, by the same brand check as a chunk's `data`.
Each refusal is a `protocol` failure worded the same on both transports (beginning `the peer sent a malformed WebRTC frame:` for a datagram and `the peer sent an invalid WebRTC chunk stream:` for a chunk stream, an over-cap datagram taking the wire-byte cap's own wording); the shared parity fixtures (`WEBRTC_MALFORMED_DATAGRAM_FIXTURES`, `packages/webrtc/src/testing/webrtcInboundFrameFixtures.ts`) hold both transports to each of these refusals, and `apps/web/test/browser/webrtcInboundDatagramShapes.test.ts` sends them over a real data channel.

**Binary frames after the key exchange.**
Once the channel-encryption layer takes over the connection (`EncryptedMessageConnection.create` calls `requireBinaryFrames` before its first await), every frame it reads must be an AEAD envelope, which the packer writes as one binary value.
From then on both transports refuse, before the scan, a datagram that is not one of the shapes such a frame takes on the wire: a binary value at the root, a chunk envelope holding its four fields once each with binary chunk bytes and nothing after them, or the close sentinel's exact bytes.
A reassembled frame must be a binary value at the root, and a frame that decodes to anything but binary data is refused before it is delivered.
Each of these refusals is a terminal `security` failure (`the peer sent a WebRTC frame that is not binary after the channel was encrypted, so it was refused`), the class the encryption layer gives a frame that is not binary, and the WebSocket relay transports apply the same rule to the frames they read.
So every frame admitted after the key exchange decodes to one binary value, and the retention envelope above (_The envelope these rules leave_) applies only to the frames before it.

**Frames before the key exchange.**
Until `requireBinaryFrames`, both transports and both WebSocket relay transports hold a frame that is not binary to `KEX_MESSAGE_MAX_BYTES`, 4,096 bytes (`packages/connection/src/frameSize.ts`).
After the wire-byte cap and before the scan, they refuse a datagram or a reassembled frame larger than that unless it takes one of the shapes listed above for a frame after the key exchange.
A chunk envelope whose message id is 0 counts as a frame that is not binary, since the receive dispatch takes only a nonzero id for a chunk.
This one shape is refused after it is decoded, not before the scan: several encodings of an id decode to 0, so the check reads the decoded value.
Until then it holds one binary value, as a binary frame of its size does.
A binary value at the root and a chunk envelope over a binary slice stay admitted up to the wire-byte cap: the partner's first AEAD frame can arrive before this side calls `requireBinaryFrames`.
The key-exchange messages are the only frames a sender sends then that are not binary, and the largest packed is 3,753 bytes, message 2 on suite 4 with its hello at the hello's limit ([KEY_EXCHANGE.md, Suite 4](KEY_EXCHANGE.md#suite-4-p-256-ecdh-with-ml-kem-1024), "Message sizes and the message cap"); `packages/webrtc/test/kex.test.ts` pins the packed size of each message under the cap.
The refusal is a terminal `protocol` failure, `inbound WebRTC frame that is not binary exceeds the 4096-byte limit before the channel is encrypted`, and the shared parity fixtures hold both transports to it on a datagram, on a chunk stream, and on two chunk envelopes whose id decodes to 0.
A chunk stream is held to the same size while it arrives, with the same refusal.
A chunk envelope declares a chunk count and no byte size, so the size weighed is the smallest frame the stream can still reassemble into: the slice bytes received, plus one byte for each chunk still to come.
Once the slice at index 0 has arrived and does not start with a binary value's marker, the stream is refused as soon as that size passes 4,096 bytes.
A current build does not chunk a key-exchange message, which is far under the ~16 KiB MTU.
A stated limit: a chunk stream whose slice at index 0 has not arrived is held to the wire-byte cap (_Wire-byte cap_, above) rather than to 4,096 bytes until that slice arrives, and one whose slice at index 0 starts with a binary value's marker is held to the wire-byte cap throughout.
A conforming sender sends index 0 first on an ordered channel, but a hostile one can send it last, or start it with a binary marker.

**Delivered-frame safety check.**
Finally, at the stable `data` event (`checkDeliveredFrameBound`): a fully delivered binary frame (a typed-array view or an `ArrayBuffer`, by the same brand check) over the byte cap is refused there too, regardless of how -- or whether -- PeerJS chunked it, so the bound holds at the public layer even if the assumption about a PeerJS internal below ever breaks.
A parsed object/array is not byte-measured here (the reassembly bounds above govern it before delivery, and the library's count/structure bounds after); only binary frames are, which is exactly the raw set frame this is sized for.

The bounds above are *per frame*.
**The inbound queue.**
A delivered frame is then queued in `@alcove/connection`'s `QueuedMessageConnection` until the consumer receives it, and the queue is bounded both by count, `DEFAULT_CAPACITY` = 1024 messages, and by the bytes of the frames it holds (`packages/connection/src/messageConnection.ts`).
Every frame is charged the length it was received at, whatever it unpacks to: a structure, a string and a binary frame alike.
The transport hands each frame to the queue with that length (`TransportControls.deliver`).
On both WebRTC data channels and both WebSocket relay paths it is the bytes of the reassembled frame, or of the datagram for a frame sent whole, read where the frame is reassembled (`BoundedInboundFrames` on all four); on file-sync it is the bytes of the message file read.
A message handed over without a length that is a whole number of bytes fails the connection as a `usage` `ConnectionError`, so no frame enters the queue uncharged.
The file-sync poll loop holds what it reads ahead of the consumer to its inbound cap ([Inbound frame-size bound](#inbound-frame-size-bound), "Read-ahead"), but a data channel pushes its frames, so on this transport the frames a sender sends back to back queue while the consumer is busy: the parts of a setup arrive while the engine matches the parts before them.
The byte bound is derived from the longest run of frames the set maximum bounds that a sender sends without waiting for a reply.
That run is the count-only crossing: having sent its response to round r's request, a count-only sender sends round r+1's setup and its index table, while the receiver may not yet have read the response.
It is nine frames at the wire cap:

- **Round r's response, four frames.**
  A response holds no more than the request this party sent, so at most the largest set any receiver admits, `psiSetByteBound` at `MAX_PSI_DECODE_ELEMENTS`, 822,083,584 bytes ([PSI set parts: the combined bound](#psi-set-parts-the-combined-bound)).
  Sent in parts sized to this cap under the encryption envelope, it takes four frames (`MAX_PSI_SET_WEBRTC_FRAMES`).
- **Round r+1's setup, four frames, or two for a browser party.**
  A setup holds the partner's values, which this party's receive ceiling bounds: the protocol's maximum for the command-line application, four frames, and `BROWSER_PSI_SET_MAX_ELEMENTS` for a browser party, 411,041,792 bytes, which takes two (`BROWSER_PSI_SET_WEBRTC_FRAMES`).
- **The index table, one frame.**

`packages/psi/test/messageConnection.test.ts` holds both set counts to the part size the sender uses (`psiSetPartPayloadBytes`), under both envelope versions.
Each frame is at most `MAX_WEBRTC_FRAME_BYTES`, so the bound is **`DEFAULT_QUEUE_BYTE_CAPACITY` = 9 x 268,435,456 = 2,415,919,104 bytes**, and for a browser party **`BROWSER_QUEUE_BYTE_CAPACITY` = 7 x 268,435,456 = 1,879,048,192 bytes**.
Both are computed from those constants (`countOnlyRunAheadBytes`), and `packages/connection/test/messageConnection.test.ts` holds them to the derivation.
The other runs the set maximum bounds are shorter: a single PSI set is four frames, and a round's association table, its two index lists and their grouping, comes to at most 402,653,232 bytes, which `packages/psi/test/messageConnection.test.ts` derives from the part bounds and holds below both byte bounds.

**Still-working frames.**
Through the PSI phase the partner sends a still-working frame at least every 30 s ([WEBRTC_TRANSPORT.md, The wait through a partner's PSI step](WEBRTC_TRANSPORT.md#the-wait-through-a-partners-psi-step)), and a party running its own operation does not receive them.
At each interval of its own the party reads and drops the frames at the head of the queue whose received length is one of a still-working frame's four lengths ([LINKAGE_MESSAGES.md, The still-working frame](LINKAGE_MESSAGES.md#the-still-working-frame)), and stops at the first frame of another length; a frame of one of those lengths that is not a still-working frame is held and read next, in order.
Still-working frames queued behind a data frame are not drained: they wait until the consumer reads that frame.
No bound is added or raised for them: each is charged against the count bound, 1024 messages, and the byte bound above like any frame, and a frame past either fails the connection with the unread-messages failure below.

**The single-pass reply in parts.**
Single-pass message 2 in parts is its setup, response and tail sent back to back, with no receive between ([LINKAGE_MESSAGES.md, Single-pass messages in parts](LINKAGE_MESSAGES.md#single-pass-messages-in-parts)).
Between two command-line parties no value-slot ceiling bounds it, so it can be longer than the crossing; the reply cap the agreed counts derive bounds it instead.
Once the receiver of the reply has sent the request's last part, it holds the queue's byte bound to at least the frames that cap takes, and restores the bound the queue was built with once the reply is read (`holdInboundQueueBytes`, `packages/connection/src/messageConnection.ts`).
The sender reads the whole request before it sends any part of the reply, so no part of the reply arrives before the bound is raised.
The frames are `floor((cap - 8) / part) + 3`, where `part` is the set bytes one part holds and the three sets together take at most three parts more than their bytes fill whole, and one frame more for the frame in hand, each at the stated per-frame bound (`singlePassReplyQueueBytes`, `packages/psi/src/singlePassLink.ts`).
The bound is never lowered below the default.
It passes the default only when the reply's sets fill four parts or more, and there it is under twice the reply cap, which the terms-exchange memory check weighs at three times the cap while the reply is read ([Memory a message in parts takes](#memory-a-message-in-parts-takes)).
That check only warns.
A reply's response and tail are each weighed again at their first part, against the least that joining them takes ([A message too large to join](#a-message-too-large-to-join)), and its setup piece by piece as the PSI worker takes it.
A partner that sends a reply within that least, but larger than this party has memory for, can still end this party's run by exhausting that memory.
The check weighs reading the reply and matching it as alternatives, taking the larger, so what stays queued while the receiver matches is held to the bound the queue was built with.
At the restore, frames already queued that the restored bound would not have admitted fail the connection with the same failure a frame past the bound gets, and are dropped, so the run ends on the receiver with no result.
Frames queued within the restored bound stay queued through the match, including frames the raised bound alone admitted, and are read at the next receive, where a frame that is not the message the receiver expects next is refused.
On a connection that failed from the inbound overflow, such as one a frame past the raised bound failed while the reply was still queued, the restore drops the queued frames and raises that overflow; on one that failed otherwise, the frames within the restored bound stay queued, and a receive reads them before the failure is raised; when the queued frames exceed the restored bound, all of them are dropped and the restore raises the connection's own failure.
The receiver's PSI step stops when its connection ends, and the run then reads the frames kept this way for a partner's abort, which it reports in place of the connection's failure ([A message too large to join](#a-message-too-large-to-join)).
An abort among frames the restore dropped is not read, a stated limit of the restore.
From the restore on, the queue holds no more than the bound it was built with, as through the rest of the run.
Measured through whole exchanges in parts at a lowered frame bound, in both handshake orders, signed and unsigned, a conforming sender had queued at most one frame by the restore: the one part of its empty payload, 28 bytes before encryption, which it sends right after the reply when it is the handshake initiator and is sent no association table ([PROTOCOL.md, Linkage strategies: cascade and single-pass](PROTOCOL.md#linkage-strategies-cascade-and-single-pass), "Withholding the sender's table from a blind helper").
In every other case the sender awaits a message from the receiver, so nothing is queued.
For a browser party the value-slot ceiling of 8,388,608 holds the reply cap to 696,254,722 bytes, which takes five frames and the frame in hand, within the browser bound of seven.
`packages/psi/test/singlePassParts.test.ts` runs a reply in parts queued behind a receiver that reads nothing until the whole reply is sent, past the count-only bound at a lowered frame bound, to completion, fails the connection when a partner sends past the raised bound, with that overflow reported at the restore when the reply leaves frames past the built bound, and fails it at the restore when a partner keeps frames queued past the built bound through the reply.
It also runs a conforming exchange in parts on a queue at the count-only bound to completion in both handshake orders, with the sender's table sent and withheld.
Two streams no agreed term bounds are read as they arrive.
The joiner reads the starter's mapped-element list before it resolves the last round, since the starter sends the list once it has resolved the round itself.
The responder's payload receive is registered in the same synchronous turn as its preparation, so no payload frame waits in the queue behind that preparation.
Their parts stay in the queue only while the consumer takes each one more slowly than the channel delivers the next, and a stream that reaches the bound that way fails as any other run does.
A frame that arrives at an empty queue, or that a waiting receive takes, is admitted whatever its size, so the queue fails the connection on no frame the per-frame bound admits.
A frame that would take the queue past either bound fails the connection as a terminal `transport` `ConnectionError` holding the `unread-messages-over-limit` cause, which states the bound passed ([CLI_EVENTS.md](CLI_EVENTS.md#the-failure-cause)), the same failure at both bounds; the frames queued before it are still received first.
Neither bound tells a reader that fell behind a partner following the protocol from a partner sending out of turn.
A stream above reaches the byte bound while its consumer is slower than the channel, and still-working frames, one every 30 s, queued behind a data frame the consumer has not read reach the count bound after about eight and a half hours.
So past the key exchange the failure is no refusal: the command-line application exits 69, and each application offers to run the exchange again; during the key exchange, where no partner following the handshake sends enough to reach either bound, an overflow that one of the key exchange's own sends or receives meets is reported by `authenticateConnection` (`packages/session/src/auth.ts`) as a `protocol` failure of the partner's handshake, which the command-line application exits 76 for and a browser reports as a trust failure (`apps/web/src/psi/authenticateExchange.ts`).
Two overflows during the key exchange end otherwise: one that reaches the bound after the responder's last receive of the key exchange, while it checks the initiator's final message, surfaces at the first receive after the key exchange as the `transport` failure past it, which only a partner holding the shared secret reaches, and one queued behind a key-exchange message that fails authentication ends as that authentication failure, which the command-line application exits 77 for.
The default bound holds on every `QueuedMessageConnection` the command-line application opens, the WebSocket relay path included, and on file-sync, whose read-ahead keeps the queue to `MAX_FRAME_SIZE_BYTES`, under it; `packages/connection/test/messageConnection.test.ts` holds the two in that order.
The browser's data channel and WebSocket relay path take the browser bound.
`packages/connection/test/messageConnection.test.ts` also pins the bound with a small injected limit: frames under the count bound whose bytes pass it fail the connection, frames within both are received, a frame over it arriving at an empty queue is received, and a message delivered without its length fails the connection.
The suites of both transports hold a structured, a string and a binary frame to the length each was received at (`apps/cli/test/unit/connection/webrtcMessageConnection.test.ts`, `apps/web/test/unit/psi/peerMessageConnection.test.ts`).
`apps/cli/test/integration/webrtc/inboundQueueCapacity.test.ts` runs the crossing over real data channels at a lowered receive bound, with sets taking three parts there, and holds it within the bound derived at that receive bound and over one frame less.
`apps/cli/test/integration/webrtc/inboundQueueStreams.test.ts` runs a cascade with a payload over real data channels against a queue smaller than its mapped-element list and its payload rows, and the exchange completes whole.

**A full queue in a browser tab.**
Measured 2027-01-01 with `apps/web/test/bench/browserFullQueue.ts` on the product code of commit 01ab87c62, in the development container (aarch64 Linux, 10 CPUs, 25.4 GB of memory) in Playwright 1.66.1's Chrome for Testing 161.0.8219.4 run headless without Chromium's sandbox, three runs a case.
A page on the web app's data-channel connection in the application wrap read nothing while a second Chromium sent it binary frames of 267,532,415 bytes, the largest PSI set part, back to back at 45 to 50 MB/s.
Seven frames, 1,872,728,802 bytes as received, are the most of that size the browser bound holds.
They were all queued at each ArrayBuffer peak before reading, and at each resident-set peak before reading but two, where six were queued and the seventh was arriving.
In each run with an eighth frame the connection failed with the `unread-messages-over-limit` cause, and the page stayed alive, read the seven queued frames whole and then got that failure.
In each run with seven, all seven decrypted and arrived whole, in 2.4 to 4.7 s.
No page crashed.

| Phase | ArrayBuffers, peak | V8 heap, peak | Renderer resident set, peak | Host's available memory, lowest in the run |
| --- | --- | --- | --- | --- |
| At rest, connected, before the first frame (all six runs) | 2.3 MB | 3.7 MB | 159.5 to 166.0 MB | not recorded apart |
| Eight frames sent: filling and failed | 2,410.1 to 2,950.7 MB | 10.3 to 10.8 MB | 2,602.0 to 2,921.5 MB | 17.8 to 18.0 GB |
| Eight frames sent: reading the seven queued | 2,410.1 MB | 4.0 to 4.1 MB | 2,635.8 to 2,638.5 MB | the same runs |
| Seven frames sent: filling and full | 2,677.6 MB | 10.2 to 10.7 MB | 2,205.8 to 2,341.0 MB | 17.8 to 18.6 GB |
| Seven frames sent: reading them | 1,875.0 to 2,142.5 MB | 4.0 to 4.1 MB | 2,110.5 to 2,388.2 MB | the same runs |

Figures were sampled every 250 ms, so a shorter peak can be missed, and the host's figure includes the sending browser.
The page ran no PSI engine and dropped each frame as it read it.
Not measured: another browser, a phone, a host with less memory, a renderer in Chromium's sandbox, or a real network.

The web read reaches past the public `DataConnection` API into a PeerJS internal, and the structural scan parses the `peerjs-js-binarypack` wire format directly, so the bound rests on dependency assumptions a `peerjs` or `peerjs-js-binarypack` upgrade could silently break; they, the runtime check that encodes the first, and what to re-verify on a bump are in [WEBRTC_STACK.md, Upgrading the PeerJS stack](WEBRTC_STACK.md#upgrading-the-peerjs-stack-peerjs--peerjs-js-binarypack).

### Memory a message in parts takes

A command-line party weighs a single-pass message it reads or sends over WebRTC in parts ([LINKAGE_MESSAGES.md, Single-pass messages in parts](LINKAGE_MESSAGES.md#single-pass-messages-in-parts)) at the message and a measured multiple of one part, the part being the smaller of the message and the most set bytes one part holds, 267,532,399 under envelope version 2 (`WEBRTC_PART_MEMORY_MULTIPLES`, `webRtcMessageReadBytes` and `webRtcMessageSendBytes`, `packages/connection/src/inboundFrameMemory.ts`). The terms-exchange check of [FILE_SYNC_MEMORY.md, Memory an inbound frame takes](FILE_SYNC_MEMORY.md#memory-an-inbound-frame-takes) weighs both. A unit test holds the multiples to this table:

| Step | Multiple | Measured |
| --- | --- | --- |
| Receiving a message in parts and joining it, beyond the joined message (`read`) | 5 | 2.70 to 4.93 |
| Sending a message in parts, beyond the message (`send`) | 5.2 | 4.58 to 5.14 |

Each multiple is the largest figure measured, rounded up. Measured 2026-11-06 in the development container (aarch64 Linux, Node v26.13.0): two command-line parties, each a process of its own on the CLI's WebRTC connection (werift, the PeerJS framing and `BoundedInboundFrames` at the shipped bound) under the application envelope at version 2, one sending a set in parts (`sendPsiSet`) and the other receiving it (`receivePsiSet`). Each party sampled its resident set every 10 ms from a baseline taken after one forced collection, with no collection forced after it, so a peak counts garbage not yet freed. The receiver read either as each part arrived, or after the sender had sent the whole message, which queued every part. The multiple is the resident peak over the baseline, less the joined message for the receiver, over one part:

| Message | Receiver | Receiver's peak over baseline | Sender's peak over baseline |
| --- | --- | --- | --- |
| 128 MiB, one part | as each part arrives | 650.5 MiB | 623.3 MiB |
| 384 MiB, two parts | as each part arrives | 1,433.2 MiB | 1,202.3 MiB |
| 640 MiB, three parts | as each part arrives | 1,897.2 MiB | 1,248.3 MiB |
| 896 MiB, four parts | as each part arrives | 1,946.2 MiB | 1,298.6 MiB |
| 384 MiB, two parts | after the whole message | 1,073.7 MiB | 1,167.8 MiB |
| 640 MiB, three parts | after the whole message | 1,569.9 MiB | 1,254.1 MiB |
| 896 MiB, four parts | after the whole message | 2,090.7 MiB | 1,310.7 MiB |

The sender's message is held before its baseline, so its peak is the parts in flight alone. Limits of the measurement:

- **One message, not an exchange.** The step ran alone, with no PSI engine and no other message in flight.
- **Resident set, one host.** The peak is the process's resident set on one aarch64 Linux host; another allocator or platform can hold garbage longer.
- **A part's multiple, not a message's.** The receiver's peak past the joined message was 2.70 to 4.93 parts' worth at every size, with no trend in the number of parts; no message past four parts was measured.

**Through a whole exchange.** The receiver of the reply was also measured through a whole single-pass exchange, the reply in parts, its setup streamed into the engine while its response and tail queued. Measured 2026-11-06 in the development container (aarch64 Linux, 10 CPUs, Node v26.13.0, native backend): two command-line parties, each a process of its own on the CLI's WebRTC connection at the shipped bound under the application envelope at version 2, the PSI engine in the CLI's worker, running `linkViaSinglePassPSI` on one key with every value distinct and 1,000 shared, one run at each size. Each party sampled its resident set every 10 ms. The rise while reading the reply is the peak from the request's last frame to the run's end, over the resident set when that frame was sent. The whole run's peak is over a baseline taken after one forced collection, before the worker started. The weighed need is the larger of the receiver's two terms-exchange figures (`singlePassInboundPeakBytes` and `singlePassOutboundPeakBytes`, `apps/cli/src/psiMemoryBudget.ts`):

| Records each side | Reply | Reply cap | Weighed need | Rise while reading the reply | Whole run's peak over baseline |
| --- | --- | --- | --- | --- | --- |
| 3,850,000 | 271.7 MiB, three frames | 304.7 MiB | 1,580.4 MiB | 553.7 MiB | 2,792.4 MiB |
| 7,700,000 | 543.4 MiB, five frames | 609.5 MiB | 1,885.2 MiB | 355.1 MiB | 5,208.8 MiB |

Limits of this measurement:

- **Two sizes.** The rise while reading the reply was within the weighed need at these two sizes only, one run each.
- **The whole run is not what the check weighs.** The whole run's peak includes this party's own masking before the reply, which the terms-exchange check does not weigh and this measurement does not compare.

### A message too large to join

Over WebRTC, a command-line party refuses at its first part a partner's set that it would join from several parts and cannot hold: a request, a response, or a single-pass reply's tail (`joinedSetMemoryCheck`, `apps/cli/src/psiMemoryBudget.ts`, passed as `RunExchangeOptions.checkJoinedSet`). The check runs once that part's header has passed the refusals of [LINKAGE_MESSAGES.md, A PSI set is sent in parts](LINKAGE_MESSAGES.md#a-psi-set-is-sent-in-parts), and before the buffer the parts are joined into is allocated. A setup is not weighed this way, since its parts are not joined, nor is a set in one part.

**What is compared.** The need is the set's stated byte length alone, the least that joining it takes. The room is the larger of:

- `process.availableMemory()`; and
- the host's memory, or the container's limit where that is lower, less what this process holds that receiving the set cannot free: `rss - heapTotal - arrayBuffers`, read before a forced garbage collection, plus `heapUsed`, read after it (`joinedSetRoomBytes`).

A set within the first figure is admitted at once, with no collection forced. One over it is weighed against the room at up to four readings, 250 ms apart (`JOINED_SET_ROOM_READINGS`, `JOINED_SET_READING_GAP_MS`), each with its own collection. The first reading with room admits it, and it is refused only when it is over the room at all four, by the figures of the last.

**Why more than one reading.** A buffer just freed is no longer counted in `arrayBuffers` but stays in the resident set until the allocator returns it, so the first reading after a decrypt can count it as held. The second reading is taken after the longest time measured for that below, and the two after it allow for a slower host. The waits come to 750 ms, spent only on a set the first reading does not admit.

**While the check waits.** The set's later parts keep arriving and queue within the inbound queue's bound, which a whole set fits ([WebRTC data-channel inbound bound](#webrtc-data-channel-inbound-bound)). They are array buffers, so they are not counted as held. If the connection ends, by either side's close, as an interrupted run closes it, or by a loss, the check ends with that error in place of the refusal when the wait in progress does, at most 250 ms later, and no abort is sent. Where the partner's abort had arrived before the end, the run reports that abort in place of the connection's error (`partnerAbortOrConnectionEnd`, `packages/connection/src/partnerAbortFrame.ts`): it reads the queued frames in order, each through the encryption layer's checks, up to the abort, and drops those ahead of it. Where the connection ended because this party refused a frame, or a queued frame fails those checks, the run reports that refusal. The rest of the PSI phase does the same when its connection ends.

**Why available memory alone does not refuse.** `process.availableMemory()` can read lower than what the process could hold, so a refusal resting on it could stop a run that would complete:

- Under a container limit it counts page cache as used. With stand-in cgroup v2 files (Node 26.13.0) it returned `memory.max` less `memory.current`, and in the development container writing a 1.5 GB file raised `memory.current` by 1.54 GB with the process's own memory unchanged. The kernel can reclaim that cache.
- When a response's first part is read, this thread's array buffers hold garbage from earlier steps and the parts already queued.

**The refusal.** The run ends with the refusal the hand-off to the PSI worker gives ([FILE_SYNC_MEMORY.md, Memory an inbound frame takes](FILE_SYNC_MEMORY.md#memory-an-inbound-frame-takes)), naming the set's size, exit 64. The partner is sent the abort reason "the partner cannot process a set as large as the one you send for a linkage key", which it reads even while it is still sending the set's later parts ([LINKAGE_MESSAGES.md, Single-pass messages in parts](LINKAGE_MESSAGES.md#single-pass-messages-in-parts), Limits).

**A refusal at the hand-off.** A partner's message can also be refused for memory as it is handed to the PSI worker. Over WebRTC the partner is then sent the same abort reason, unless an abort was already sent on the connection or the connection has ended (`runPsiPhase`, `packages/exchange/src/internal/psiPhase.ts`).

**The stated length is the partner's.** A length stated too low passes the check, and the set is refused at the part that runs past it. A length stated too high is first held to the caps the agreed counts derive, and within them can only end the run with this refusal.

**Measured.** On 2026-12-24 in the development container (Node 26.13.0), two command-line parties of 200,000 records a side ran a single-pass exchange over WebRTC, on the built CLI with the frame bound lowered to 16 MiB. The peak is the process's high-water resident set from the check to the end of the join. "Held" is what the second figure above subtracts. Figures in MB:

| Set | Stated length | Resident before | Resident after the collection | Array buffers before / after | Held | Held plus length | Peak while joining |
| --- | --- | --- | --- | --- | --- | --- | --- |
| request, at the sender | 68 | 861 | 860 | 90 / 90 | 757 | 825 | 1,079 |
| response, at the receiver | 68 | 890 | 890 | 208 / 85 | 661 | 729 | 972 |

What was held plus the stated length was under the peak both times, as a least figure must be. The resident set had not fallen right after the collection, so it is not read there. The collection took 94 ms and 97 ms.

**Measured, the readings.** On 2026-12-24 in the same container (10 processors), a process read what it held, as the check does, right after its encryption layer had decrypted 3 to 20 frames of 16 to 250 MB, then every 10 to 250 ms for 2.5 s:

- **Freed buffers left by the second reading.** Under envelope version 1, frames of 200 MB read 882 or 883 MB held at first and 283 or 284 MB at the next reading, and frames of 250 MB read up to 1,085 MB and then up to 335 MB. That next reading was 59 to 154 ms after the first, the longest intervals being one run read every 100 ms and three runs at once beside three busy loops (up to 144 ms). Later readings did not fall further. Under version 2, which decrypts in place, the first reading was within 50 MB of the last at every size but 16 MB, where the figure rose from 217 to 325 MB.
- **The check itself.** With a stand-in limit of 4 GB and version 1 frames of 200 MB just decrypted, a set of 3,500 MB was over the room at the first reading and admitted at the second, 339 ms after the check began, and a set of 3,900 MB was refused after 815 ms.
- **Parts arriving during the wait.** A receiver over a real data channel took the first 16 MiB part of a 200 MB set and read no more while the rest arrived over 12 s. It held 113 MB before the first part, 115 to 162 MB over the next 1.6 s, and 254 MB at most, while its array buffers grew to 193 MB. What the growth is was not measured.

Limits:

- **A set that passes can still run out.** The need leaves out the parts in flight and the copy to the PSI worker, and the room leaves out what other processes hold.
- **Swap is not counted.** A process that can swap could hold more than the room, so the refusal can stop a run that swapping would have completed.
- **A set close to the room.** Freed memory the allocator keeps counts as held at every reading. The held figure rose by up to 141 MB in the runs above while parts arrived, so a set within about that much of the room can be refused though it might have fitted.
- **An abort that had not arrived.** Where the connection ends before the partner's abort arrives, the run ends with the connection's error.
- **An abort or a refused frame read by a wait already under way.** In a cascade's last round the joiner is already waiting for the partner's list of matches while it works out the round. An abort that arrives then, or a frame this party refuses, goes to that wait. Where the connection then ends, the run can end with the connection's error.
- **A refusal the joiner holds back.** The joiner refuses a malformed list of matches only after it has sent its status, or its own list. Where that send meets a closed connection, the run reports the partner's abort if one had arrived, and otherwise the connection's error, not the refusal.
- **A refusal reached first.** Where the check refuses the set while the connection is open, the run ends with its own refusal, even with the partner's abort queued behind the set's parts.
- **A partner already sending its payload.** A single-pass sender that awaits no association table sends its payload right after the reply, so where the receiver refuses the reply and closes during that send, the sender's run can end on the closed connection without the reason.
- **Reading for an abort takes memory.** Each queued frame is decrypted to be read, in place under envelope version 2 and into a copy, one frame at a time, under version 1, in a process that may be short of memory.
- **The arrival figures are one run over a data channel.** The WebSocket relay path was not measured.
- **WebRTC only.** On file-sync the read gate weighs each part before it is read, and a cascade set joined there is not weighed whole until the PSI worker takes it.
- **The command-line application only.** A browser party is held to its receive ceiling instead ([LINKAGE_MEMORY.md, The receive ceiling](LINKAGE_MEMORY.md#the-receive-ceiling)).
- **One run, stopped after these joins.** Both joins completed, and the exchange was stopped by a time limit before it finished. No real container limit was tested.
