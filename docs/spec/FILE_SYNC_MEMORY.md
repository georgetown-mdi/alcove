---
title: "PSI round memory and set size limits"
---

# PSI round memory and set size limits

This document specifies the memory bounds of a PSI round on the command-line application: the one bound on a round's set size on the file-sync channels, the heap ceiling the PSI worker runs under, the memory checks before contact, at the terms exchange, and before each frame is read, and the measured per-element costs those figures rest on.
It does not cover the file-sync state machine, its filenames and its enforcement sites (see [FILE_SYNC.md](FILE_SYNC.md)), the transport-level frame and reassembly bounds (see [TRANSPORT_BOUNDS.md](TRANSPORT_BOUNDS.md)), or the single-pass and browser ceilings (see [SINGLE_PASS_CEILING.md](SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute) and [LINKAGE_MEMORY.md](LINKAGE_MEMORY.md#what-a-browser-tab-can-match)).
Intended readers are developers and designers.

## Round set size limits

A linkage key round sends its set of values as one PSI message, in as many message files as the set needs ([LINKAGE_MESSAGES.md, A PSI set is sent in parts](LINKAGE_MESSAGES.md#a-psi-set-is-sent-in-parts)). One bound caps how many values the first round's set can hold on the file-sync channels. It is not configurable. A single-pass exchange sends one set a party in one message and is held to the reply's fixed widths instead ([SINGLE_PASS_CEILING.md, The limits over file-sync](SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute)).

- **One PSI set: 16,777,216 values.** The protocol's per-set maximum, `MAX_PSI_DECODE_ELEMENTS` = 2^24 ([LINKAGE_MESSAGES.md, A PSI set is sent in parts](LINKAGE_MESSAGES.md#a-psi-set-is-sent-in-parts)). Every sender refuses a set of its own over it before sending any part, and every receiver refuses a set declaring more. A file-sync exchange at the maximum completed on the P-256 suite with one party on each of two hosts, in about 64 minutes on the hosts measured, the starter peaking at 29.9 GB and the joiner at 22.5 GB or more ([Measured runs at 2^24](#measured-runs-at-224)); no run at this size was measured on the P-384 suite.

A set is sent in as many message files as it needs, each part's file filled to `MAX_FRAME_SIZE_BYTES` (536,870,888 bytes; [TRANSPORT_BOUNDS.md](TRANSPORT_BOUNDS.md#inbound-frame-size-bound)) as described below, so a set at the per-set maximum takes two ([LINKAGE_MESSAGES.md, A PSI set is sent in parts](LINKAGE_MESSAGES.md#a-psi-set-is-sent-in-parts)). A set of `n` values takes `n` times `PSI_ENCODED_ELEMENT_BYTES` (49: a compressed point) plus `PSI_SET_MAX_FRAMING_BYTES` (0), since a set is its elements packed with nothing around them ([PROTOCOL.md, PSI set framing](PROTOCOL.md#psi-set-framing)).

**Deduplication holds any number of distinct values.** A round keeps one map entry per distinct value, and a V8 `Map` holds at most 2^24 entries: on Node 26.10, inserting the 16,777,217th entry throws `RangeError: Map maximum size exceeded` (a `Set` stops at the same count). The round's deduplication and the first-round count below therefore index their values in shards of 2^24 (`DistinctValues` over `ShardedMap`, `packages/large-collections/src/distinctValues.ts` and `packages/large-collections/src/shardedMap.ts`; the index itself is described under [The practical input bound](#the-practical-input-bound)), filled in turn so the round's values keep their row-major order ([FAN_OUT_CASCADE.md, The per-round grouping the two frames hold](FAN_OUT_CASCADE.md#the-per-round-grouping-the-two-frames-hold)). The record verifier's index of the input's identifier column is sharded the same way (`reconstructCommittedData`, `packages/records/src/recordVerification.ts`), so a record over an input of more than 2^24 rows verifies. No distinct-value count refuses a round; the per-set maximum is the binding limit on the first round's set.

**Where the limits are checked.** Before the transport is built, and so before any file is written for the partner, the command-line application counts the values this party's first round sends and refuses a count over the per-set maximum (`assertFirstRoundWithinSetMaximum`), in both PSI roles, the same count every channel takes ([LINKAGE_MEMORY.md](LINKAGE_MEMORY.md#the-memory-ceiling-and-the-csv-intake-cap)). The count follows this party's own terms: every distinct value when they set `deduplicate`, and otherwise only the values exactly one of its records holds. The check runs with the other refusals decided from local input, before the SFTP host-key step contacts the server. Where the count was taken, the refusal names it -- for a party that keeps its duplicates, the count at which it passed the bound, as the least the round sends -- the per-set maximum, and the remedy: split the input into smaller files and run one exchange for each. A later round's set is known only once the earlier rounds have matched, so it is not checked there; the round refuses a set of its own over the maximum before sending any part. A first round over one message file and within the maximum is written as several files.

**Every round sends a set in parts sized to the message file.** Each part's file -- the part, the AEAD envelope, and the file header -- is filled to `MAX_FRAME_SIZE_BYTES`, the bound the receiver's read gate applies (`psiSetPartPayloadBytes`, through the transport's `outboundFileSyncFrameBound`), so a set larger than one file is written as several rather than refused. The receiver's read gate still refuses any one file over that bound, and the joined set is held to the bound the agreed record counts admit ([LINKAGE_MESSAGES.md, A PSI set is sent in parts](LINKAGE_MESSAGES.md#a-psi-set-is-sent-in-parts)).

**The lists of matched records go in parts the same way.** Each round's association table, original-index list and groupings, and after the last round each party's mapped-element list, the list it returns with the partner's rows, and its payload rows go in parts whose message files are filled to the same bound, so no list is bounded by one message file ([LINKAGE_MESSAGES.md, A list of matched records is sent in parts](LINKAGE_MESSAGES.md#a-list-of-matched-records-is-sent-in-parts)).

**Measured run past the `Map` limit.** In the development container (10 cores, 23 GB, Node 26.10, default heap), with other workloads running beside it, deduplicating 2^24 + 1 distinct short values takes about 26 s dropping duplicates and 24 s grouping them, and counting them about 12 s dropping and 16 s keeping; the file's peak RSS, input included, is about 4.1 GB. `packages/psi/test/stress/roundDedupPastMapLimit.stress.test.ts` holds these cases and the raw `Map` limit in the opt-in stress tier (`npm run test:stress -w packages/psi`), about 90 s; the unit tier pins the shards at a lowered bound. `psiSetFraming.stress.test.ts` in the same tier builds a server setup of 2^24 values and holds its framing to `PSI_SET_MAX_FRAMING_BYTES`, about 10 s; the unit tier holds every PSI message of a few values within it.

## Memory a PSI round needs

A command-line party runs its PSI set operations in a `worker_threads` worker (`apps/cli/src/psiWorkerHost.ts`). At Node's default heap limit that worker runs out of heap well below the file-sync message-file bound above, so the CLI runs it under a heap ceiling sized from measured per-element costs, and warns, before any network contact, of a run whose matching and input together may need more memory than the process has. The constants are in `apps/cli/src/psiMemoryBudget.ts`.

### The measured costs

Measured 2026-12-22 on the P-384 suite on an x86-64 host (Intel Core i3-14100, 6 CPUs, Linux with glibc, Node v26.8.2, a one-minute load average of 9.5 to 20), on the native PSI engine in the CLI's own built worker, one phase per process (`apps/cli/test/bench/psiCostProbe.ts`), one run each except where the table states two at a size. Each fitted figure is the least-squares slope of peak process RSS (the worker heap row: peak worker V8 heap) against the set size `n`, above the process's own memory just before the phase. Each engine split an operation into five chunks, not at `PSI_CHUNK_MAX_ELEMENTS`.

| Operation | Bytes per element | Intercept | Runs |
| --- | --- | --- | --- |
| Joiner, full round (setup of `n`, response of `n`) | 288.49 | 142.33 MB | 4, at 2^20, 2^21 and twice at 2^22 |
| Starter, its own setup of `n` created | 306.85 | 73.04 MB | 4, twice at 2^20 and twice at 2^22 |
| Setup taken, its frame included | 191.62 | 1.62 MB | 4, the joiner's runs |
| Worker V8 heap, joiner full round, on the P-256 suite | 709 | 298 MB | 3 |
| Single-pass sender's own setup, its creation's peak | 380 | none | 4, twice at 2^20 and twice at 2^22 |
| Single-pass sender's own setup, what it adds to masking a 196,000,000-byte request | 147 | none | 4, twice at 2^20 and twice at 2^22 |

The last two rows are each the largest figure measured, not a slope ([The sender's own setup](#the-senders-own-setup), which also gives the WebAssembly library's figures). Four points qualify the rows:

- **Worker V8 heap.** Measured 2026-09-30 in the development container under Node v26.10.0. This figure is from the P-256 suite and is kept as an upper figure: on the P-384 suite the whole process, this heap included, took at most 307 bytes an element beyond its fixed part.
- **The starter's request received and its response built.** Not in the table: no x86-64 run measured it against the request's size with the request copied. Two runs on arm64 Linux (Node v26.13.0), 2026-12-22, at 2^20 and 2^21 elements, added 230 MB and 412 MB, under the budget below.
- **Upper figures.** The worker in these runs was sent each value list as strings and copied each result back. Moving them ([The hand-off to the worker](#the-hand-off-to-the-worker)) takes less, so the figures are kept as upper ones.
- **Sizes past 2^22.** One joiner's full round ran at 8,388,608 elements on the P-384 suite (arm64 Linux, Node v26.13.0, 2026-12-22), and its peak was 2,086.6 MB beyond the process's memory before its first step, under the budget below. No other P-384 run of this worker was past 4,194,304 elements, so past that size every other figure is its line extended.

The process holds 214.8 MB before it reads any frame: the built CLI waiting for its partner, in a quick exchange on a shared folder with a two-row input, held at most 146,140 kB over three runs, and starting the PSI worker and masking one value added 60.2 to 65.1 MB over three runs (2026-12-22, in a capped arm64 Linux container under Node v26.13.0, the native library). These are the PSI set operations alone: an exchange also holds its dataset, the round's value maps and the result, which the checks count at a figure of their own ([The input beside the round](#the-input-beside-the-round)).

**Node's default heap limit binds first.** On this build `v8.getHeapStatistics().heap_size_limit` is 4,395,630,592 bytes, the same in a worker as on the main thread. At that limit the largest symmetric round that completed on the P-256 suite was 5,242,880 elements a side; at 6,291,456 both the starter's request and the joiner's match failed with `ERR_WORKER_OUT_OF_MEMORY`.

### The budget

A round over `n` elements a side needs `358,000,000 + 307 * n` bytes: the higher slope of the two roles, the starter's setup creation, plus the higher intercept, the joiner's full round's 142.33 MB, and the 214.8 MB baseline, their sum rounded up (`psiRoundMemoryNeedBytes`). Neither role is the costlier at every size, so the line takes the higher of each, which puts it above every P-384 run measured, on either library and on x86-64 and arm64. Each run's figure in that comparison is its peak beyond the process's memory before its first step, plus this baseline; a run's own input values are not in it.

The heap ceiling is that need at the protocol's per-set maximum, 2^24 = 16,777,216 elements a side (`MAX_PSI_DECODE_ELEMENTS`, [Round set size limits](#round-set-size-limits)): **5,508,605,312 bytes** (`PSI_HEAP_CEILING_BYTES`), passed to V8 as `--max-old-space-size=5254` (`PSI_HEAP_CEILING_MIB`, the byte figure in MiB rounded up). That resident-set figure bounds the worker's heap because the heap in use is part of the resident set the line covers. A unit test holds the ceiling at or above the need at that maximum, so the two cannot drift apart. A browser partner's first round is smaller, held to its receive ceiling of 8,388,608 ([LINKAGE_MEMORY.md, The receive ceiling](LINKAGE_MEMORY.md#the-receive-ceiling)). V8 reserves heap as it is used, so a ceiling above the host's memory costs nothing by itself; the check below is what guards a small host.

### The input beside the round

A run also holds this party's input on the main thread: the parsed records, their cleaned values, and the round's value maps and result. The records and their cleaned values are held as bytes, one store a column and one a field (`PackedStrings`, `packages/large-collections/src/packedStrings.ts`), outside V8's heap, and a cell is made a string only while it is read; the maps and the result are on the heap. The checks count all of it at `80,000,000 + 240 * r` bytes for an input of `r` records (`inputMemoryNeedBytes`), so a run over `r` records needs `438,000,000 + 547 * r` bytes in all. Under 250,000 records the 80 MB is counted in proportion to the records, so such a run needs `358,000,000 + 867 * r`.

The figure covers seven whole runs of the built CLI, both parties on one host over a synced folder, on the four-column input of [Measured runs at 2^24](#measured-runs-at-224), half of it shared, under the images' heap setting: two at 250,000 records a side, three at 1,000,000 and two at 2,000,000. They ran on 2026-12-30 in the development container (aarch64 Linux, 10 CPUs, 23 GB, Node v26.15.1), with other workloads beside them.

**The PSI library in these runs was a stand-in**: a cheap function with the P-384 library's calls and buffer sizes, which takes seven linkage keys through in minutes and is no cryptography. On an earlier build the stand-in's peaks at 2,000,000 records were 1% to 5% over those of the P-384 library. Every party completed with the known result over seven linkage keys. For each size and party, the run with the highest peak:

| Records a side | Party | Runs | Peak RSS | Reached in | Main-thread heap in use at that key's highest sample | Peak less the round's need, a record | Need over the peak |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 250,000 | Starter | 2 | 564,383,744 bytes | after the last key | 0.20 GB | 518.5 bytes | 1.8% |
| 250,000 | Joiner | 2 | 500,883,456 bytes | the fifth key | 0.21 GB | 264.5 bytes | 14.7% |
| 1,000,000 | Starter | 3 | 956,440,576 bytes | the sixth key | 0.26 GB | 291.4 bytes | 3.0% |
| 1,000,000 | Joiner | 3 | 890,822,656 bytes | the second key | 0.27 GB | 225.8 bytes | 10.6% |
| 2,000,000 | Starter | 2 | 1,495,764,992 bytes | the sixth key | 0.44 GB | 261.9 bytes | 2.4% |
| 2,000,000 | Joiner | 2 | 1,485,885,440 bytes | the second key | 0.54 GB | 256.9 bytes | 3.1% |

The round's need is 434,750,000 bytes over 250,000 elements, 665,000,000 over 1,000,000 and 972,000,000 over 2,000,000. The line through the starter's peaks at 250,000 and 2,000,000 records, less the round's need, is 73.3 MB and 225.2 bytes a record, and is over the starter's peak at 1,000,000. The figure is that line rounded up. A unit test holds the need at or above every peak in the table.

**With the P-384 library itself the peaks were lower.** Two whole runs of the same input at 1,000,000 records a side, on the same day in the same container, at a low CPU priority, completed with the known result in 28 and 33 minutes. With this build on both sides the starter peaked at 737,730,560 bytes and the joiner at 836,710,400; the need is 34% and 18% over them. In the other run the joiner was this build and peaked at 785,707,008 bytes, and the starter was the build before it, which copied a round's values and sets to the PSI worker, and peaked at 904,654,848.

- **The margin is small.** The need is 2% to 3% over the highest peak at each size, while the starter's three peaks at 1,000,000 records were up to 6% apart. Past 2,000,000 records it is the line extended.
- **Between 20,000 and 250,000 records nothing was measured.** At 20,000, six whole runs with the P-384 library itself, set up the same way on the same day, five of them against the build before this one, peaked at 251,473,920 bytes at most, against a need of 375,340,000. They are not in the fit.
- **A tight heap lowers the peak.** The runs of [The main thread's heap](#the-main-threads-heap) at the least heap limit peaked at 0.72 GB for 1,000,000 records and 1.20 GB for 2,000,000.
- **Cascade runs over file-sync only.** A count-only round's sets, and a cascade round's set of one part over WebRTC, are copied to the worker ([The hand-off to the worker](#the-hand-off-to-the-worker)), which takes more. No whole run of either was measured, so one near the need can run out of memory with no warning.
- **One shape.** The figure is for four short columns, none of them shared with the partner. What shared columns add is counted beside it ([The columns a run shares](#the-columns-a-run-shares)). A column that is neither matched on nor shared is held with the input and is not counted: its characters and about six bytes a cell.

### The columns a run shares

A party that shares columns (`payload.send`, as the run states it from the metadata) holds them with its input, makes a string of each of their cells in a matched record to send it, and then holds the partner's. The checks add, over every record of the input, for `c` cells and `b` bytes of characters in the columns this party sends (`sharedColumnsSize`, `apps/cli/src/psiMemoryBudget.ts`):

- **Memory:** `26 * c + 3.1 * b` bytes, in `inputMemoryNeedBytes`.
- **Main-thread heap:** `13 * c + 0.5 * b` bytes, in `mainThreadHeapNeedBytes`.

A character is one byte for each UTF-16 code unit, or two in a cell that has one over U+00FF, as the input is held. A run whose terms send no column adds nothing: a count-only one, or one whose `output.share_with_partner` is false.

Both figures cover whole runs of the built CLI over a synced folder, both parties on one host and each sharing columns of the same shape, half the records matched. The input is the four columns of [Measured runs at 2^24](#measured-runs-at-224) and the shared ones. They ran on 2026-12-31 in the development container (aarch64 Linux, 10 CPUs, 23 GB, Node v26.15.1), under the images' heap setting, seven linkage keys, with the exchange record written. Every run completed with the known number of matches. The peak is the higher of the two parties':

| Records a side | Columns shared | Characters a record | Runs | Peak RSS | Need | Need over the peak | Need of the records alone |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 250,000 | 17 | 200 | 1 | 630,681,600 bytes | 840,250,000 | 33% | 574,750,000 |
| 250,000 | 64 | 320 | 1 | 1,023,606,784 bytes | 1,238,750,000 | 21% | 574,750,000 |
| 250,000 | 2 | 1,005 | 1 | 1,315,622,912 bytes | 1,366,625,000 | 3.9% | 574,750,000 |
| 500,000 | 64 | 320 | 1 | 1,944,891,392 bytes | 2,039,500,000 | 4.9% | 711,500,000 |
| 1,000,000 | 17 | 200 | 1 | 1,602,875,392 bytes | 2,047,000,000 | 28% | 985,000,000 |
| 1,000,000 | 64 | 320 | 2 | 3,551,215,616 bytes | 3,641,000,000 | 2.5% | 985,000,000 |
| 1,000,000 | 2 | 1,005 | 1 | 4,095,131,648 bytes | 4,152,500,000 | 1.4% | 985,000,000 |
| 2,000,000 | 17 | 200 | 1 | 3,121,356,800 bytes | 3,656,000,000 | 17% | 1,532,000,000 |

- **The PSI library.** The first two rows ran on the P-384 library itself. The others ran on a stand-in, as the runs of [The input beside the round](#the-input-beside-the-round) did.
- **Every peak came after matching**, in both roles. At 1,000,000 records, a party sharing 64 columns had peaked at 1.66 GB at most when matching ended. The four columns alone peaked at 899,833,856 bytes in the same set-up, during the matching.
- **The heap.** Both parties of a run of 1,000,000 records completed, or ran out of heap after matching, under these `heap_size_limit`s, one run a setting:

| Columns shared | Characters a record | Completed under | Ran out of heap under | Need |
| --- | --- | --- | --- | --- |
| 17 | 200 | 562,036,736 bytes | 520,093,696 | 630,000,000 |
| 64 | 320 | 1,254,096,896 bytes | 1,149,239,296 | 1,301,000,000 |
| 2 | 1,005 | 729,808,896 bytes | not looked for | 837,500,000 |

- **Which runs out first.** At Node's default heap limit of 4,395,630,592 bytes, these shapes pass the heap's need at 3,400,000 records of 64 columns and at 7,000,000 of 17, where the memory needed is 11 GB to 12 GB. A machine with more memory than that runs out of heap first, and a smaller one out of memory. Under the images' heap setting it is memory. The warning names each that is short.
- **What helps a run short of heap.** The run of 64 columns that ended in the V8 abort (exit 134) under 1,149,239,296 bytes was warned before contact. It completed under the `NODE_OPTIONS` line the warning gives, and under its own limit with half the records and with half the shared columns. No run was made to run out of memory: the container the runs were in sets no limit.
- **Unit tests hold the needs** at or above every peak and every limit completed under, and hold that no warning is given where a run has what it needs.

Limits:

- **Half the records matched.** What a run holds after matching grows with the matches, which are not known before contact. With every record matched, 1,000,000 records sharing 17 columns peaked at 2,751,463,424 bytes, 34% over the need, so such a run can run out of memory with no warning.
- **The partner's columns are counted as this party's own.** Their size is not known before contact. A party that shares little and receives wide columns can run out with no warning, and one that shares wide columns and receives none is counted too much.
- **Over file-sync only.** No whole run sharing wide columns was measured over WebRTC.

### How the ceiling reaches the engine

- **An installed CLI** calls `v8.setFlagsFromString("--max-old-space-size=5254")` immediately before it starts the PSI worker, or, on a single-pass run, with the heap the counts need ([The worker's heap, from the counts](#the-workers-heap-from-the-counts)), unless the process already runs under a larger limit (`raisePsiWorkerHeapLimit`). A worker created after the call is created with that limit; the main thread keeps the one it started with. A unit test starts a worker through the production call and reads the worker's own `heap_size_limit`.
- **An installed CLI's main thread**, which reads and prepares the input, keeps the limit node started it with: the CLI never raises it and never starts a second `node`. A heap option the operator gives, in `NODE_OPTIONS` or on node's own command line, is honored as given. The CLI stops for an input that limit cannot hold, and a command that runs an exchange warns of one it may not ([The main thread's heap](#the-main-threads-heap)), naming the `NODE_OPTIONS=--max-old-space-size=19075` setting the images use, or a larger one the input needs.
- **The container images** export `NODE_OPTIONS=--max-old-space-size=19075` (`IMAGE_HEAP_LIMIT_MIB`) in `docker-entrypoint.sh` before starting the CLI or the console, which the FIPS variant's entrypoint also runs. It raises the main thread and the worker alike. Unit tests hold the setting at or above the ceiling, 5.51 GB, and what an input of 2^24 records is counted at on the main thread, 5.18 GB ([The main thread's heap](#the-main-threads-heap)). In the variable an operator's own `NODE_OPTIONS` follows it, so a larger value given with `docker run --env NODE_OPTIONS=...` takes precedence. A unit test runs the real entrypoint under the real shell with a stand-in `node` that reports both threads' limits.
- **The console's CLI processes** get the same setting: the console passes its own `NODE_OPTIONS` to each CLI process it starts, and starts each with `--expose-gc` ([Shared spawn discipline](SERVER_JOB_SUBPROCESS.md#shared-spawn-discipline)). A unit test of the entrypoint's `serve` role reads the setting in the console server's `NODE_OPTIONS`, and a unit test of the console's spawn reads the child's own heap limit and `gc`.

Two other routes do not reach the worker on Node v26.10.0, driven in real Node:

- `resourceLimits.maxOldGenerationSizeMb` on the `Worker` leaves the worker's `heap_size_limit` at 4,395,630,592.
- `execArgv: ["--max-old-space-size=..."]` on the `Worker` is refused with `ERR_WORKER_INVALID_EXEC_ARGV`.

### The main thread's heap

A command that runs an exchange, and `alcove record verify`, weigh the input's record count against the main thread's `heap_size_limit` (`apps/cli/src/inputHeapCheck.ts`): a file before its rows are held (`checkInputFiles`), and stdin or a pipe once it is read (`checkInputRecords`). `alcove record verify` weighs its input and result files together. Where either is stdin or a pipe, it weighs the input once it is read, before it reads the result file.

- **A need that cannot fit stops the command** with a usage error (exit 64), before the run connects. It is decided on [the least an input takes](#the-least-an-input-takes). The message states the record count, that least need, the limit, and the `NODE_OPTIONS=--max-old-space-size` line to set, sized for the estimate below and never under 19075 MiB (`suggestedHeapMiB`, `packages/cli-contract/src/failureCauses.ts`).
- **On a command that runs an exchange, a need that may not fit is a warning** on stderr, and the command goes on. Such a run can read for minutes and then end in a V8 abort (exit 134) with no message.
- **The need** is 309 bytes a record (`MAIN_THREAD_HEAP_BYTES_PER_RECORD`), what a whole run takes, and what [the columns it shares](#the-columns-a-run-shares) add. Those columns are not known until the input is read and the terms are, so the check of the input counts the records alone and the memory line adds the columns ([The pre-contact check](#the-pre-contact-check)). For a run that shares none, at Node's default limit of 4,395,630,592 bytes the warning starts past 14,225,341 records. The limit is V8's `heap_size_limit`, which counts the young generation's reserve beside `--max-old-space-size`; at a limit of several gigabytes the reserve is a few percent of it.
- **The record count** is taken in two steps, the second only when the first does not fit. The first is the file's line count less the header, read without parsing. The parser ends a row at each LF, alone or after a CR, or in a file of bare CRs at each CR, and reads the other as text, except an LF at the end of such a file ([CSV row ends](PARSED_INPUT_BOUNDS.md#csv-row-ends)), so the line count is the larger of the lines ended by an LF and the lines ended by a CR. A file too small to hold that many records at 2 bytes a record is not read. A line break inside a quoted field and a blank line each count as an extra record, and a byte-order mark adds none, so the line count is never under the parser's records and can be over them; unit tests hold it there for each ending and each of these forms.
- **Both are decided on the parser's own count.** Where the line count does not fit, the parser that reads the input counts the file's records first, under the run's delimiter, one chunk at a time and keeping no row (`countCsvRecords`, over `@alcove/csv`'s `streamCSVRows`). A file the parser rejects is refused with the read's own error. A quoted field that never closes is held as text to the end of the file before that error, which on a large file is slow and can run out of memory.
- **Stdin or a pipe is weighed after the read.** An exchange holds its rows outside the heap, so a refusal follows the whole read. `alcove record verify` holds them on the heap, and an input the heap cannot hold ends in the V8 abort before its records are weighed.

**An offline `alcove invite`, and an `alcove accept` that runs no exchange, weigh nothing.** They hold the input's rows outside the heap and take about the same heap at any size. Measured 2026-12-30 in the development container (aarch64 Linux, 10 CPUs, 23 GB, Node v26.15.1), on the built CLI, one process a run: the least `--max-old-space-size` at which an offline `invite` ends as it does under 8192, found by bisection to within 3% or 1 MiB, was 22 or 23 MiB at 500,000 and at 1,000,000 records, for the SSN, last name, and date of birth columns; for an id beside them; for those four and 120 characters of free text; and for the four and 16 short code columns.

**`alcove record verify` gives no warning.** It holds the rows of its input and result files on the heap, and is only stopped, on [the least an input takes](#the-least-an-input-takes). What a record takes there depends on its shape too much for one figure. Measured 2026-12-24 in the same container under Node v26.13.0, by the same method, with every record of the four columns matched: 232 MiB for 1,000,000 input and result records together and 455 MiB for 2,000,000, 234 bytes a further record. One that runs out of heap ends in the V8 abort (exit 134) with no message.

**The whole run sets the figure.** It is the least heap limit both parties of a whole run complete under, on the runs' set-up of [The input beside the round](#the-input-beside-the-round), the stand-in library included. At each size the heap setting was raised until both parties returned the known result, one run a setting:

| Records a side | Completed under `--max-old-space-size` | `heap_size_limit` then | A record | Ran out of heap under |
| --- | --- | --- | --- | --- |
| 1,000,000 | 190 | 299,892,736 bytes | 299.9 bytes | 130, in the first key; 150 and 170, in the second |
| 2,000,000 | 340 | 457,179,136 bytes | 228.6 bytes | 240, in the first key; 270 and 300, in the second |

The figure is 3% over the higher. About 100 MB of each limit is V8's young generation, a fixed part, so the figure counts too much for a large input. What full collections left in use is no measure of the need: at 1,000,000 records they left at most 171 bytes a record in a run under the images' setting, and the run at 279 bytes a record ran out.

**An input's width alone changes this figure little.** Its cells are outside the heap. The columns a run shares are the exception: after matching, each of their cells in a matched record is a string on the heap until it is sent ([The columns a run shares](#the-columns-a-run-shares)).

**At Node's default heap.** `apps/cli/test/stress/mainThreadHeap.stress.test.ts` holds the first part of the run in the CLI's opt-in stress tier: at Node's default heap, with `NODE_OPTIONS` cleared, an input of the most records the check does not warn of completes the CLI's read, the preparation, the constraint pass and the first-round count, which walks every record. In the container above, 14,225,341 records completed in about 7 minutes at a peak heap of 2,165,402,808 bytes and a peak RSS of 3,841,765,376. The rounds after the count, which keep more, are not in it. A unit test holds the figure at or above the limit each whole run completed under.

**Limits of the figure.** It is measured for the four-column shape, half of it matched, at 1,000,000 and 2,000,000 records only; more is the line extended. The least limit was looked for at each size in a few steps, one run a step.

### The least an input takes

A command stops before it connects only where its own records cannot fit: where their count times the least heap a record keeps is over the main thread's `heap_size_limit` (`checkInputRecords`).

- **An exchange takes at least 8 bytes a record** (`LEAST_EXCHANGE_HEAP_BYTES_PER_RECORD`), a record's place in one list of the matching. At Node's default limit of 4,395,630,592 bytes it is stopped past 549,453,824 records.
- **`alcove record verify` takes at least 64** (`LEAST_READ_HEAP_BYTES_PER_RECORD`), and is stopped past 68,681,728.
- **No other limit stops a run.** The host's memory and a container's limit are hard limits only together with their swap, which the CLI does not read, so a need over them is a warning.

Measured 2026-12-30 in the development container (aarch64 Linux, 10 CPUs, 23 GB, Node v26.15.1), one process a run under `--expose-gc`, on an input of one column of one character: the read of `record verify`, and an exchange's read, its first-round count, and the first cascade round of one linkage key with its set ready to send. A figure is V8's `used_heap_size` after two forced collections, less the same before the read, over the records:

| Records | `record verify`'s read | An exchange's read | After the count | In the first round |
| --- | --- | --- | --- | --- |
| 500,000 | 65.7 | 0.58 | 3.12 | 11.3 |
| 1,000,000 | 66.6 | 0.30 | 1.60 | 9.68 |
| 2,000,000 | 67.8 | 0.17 | 0.81 | 8.86 |

- **The leanest shape is blank or one-character cells under one linkage key**, the fewest that terms can have. `record verify` keeps an object for a record's row and its place in the list of rows. An exchange keeps neither. A round gives each record a place in a list even where the record has no value.
- **The figures are set just under the lowest of each column**, the exchange's in the first round.
- **A unit test holds them.** `apps/cli/test/unit/leastInputHeap.test.ts` holds each figure at or under what 500,000 one-character records keep, and holds what an exchange keeps after its read and its count under a list of its rows.
- **An input just under the figure can still run out.** A record with a value in a key takes many times the figure ([The main thread's heap](#the-main-threads-heap)); the warning covers those.

### The pre-contact check

Every exchange-running command (`alcove exchange`, zero-setup, the online `invite`, and an `accept` in the URL or `endpointRun` mode) logs one line before any network contact stating the heap limit the PSI engine runs under, the memory matching this party's input needs, the memory holding it needs, naming the columns it shares where they are counted, the host's memory, and the container's limit (`reportRunMemory`, `apps/cli/src/run/prepare.ts`). The one exception is an online `invite` given an `http:` or `https:` web app address, which reads that app's `/alcove.json` before the line and makes no other contact. With the engine in a worker, the line states the worker's limit and the main thread's measured `heap_size_limit` separately. The line is at `debug`, or at `info` where the run may need more than it has, and comes before the first-round size check, which walks every record.

- **The need** is two parts, known before contact: the matching, `psiRoundMemoryNeedBytes` of this party's own record count, and the input, `inputMemoryNeedBytes` of that count ([The input beside the round](#the-input-beside-the-round)) and of the columns it shares ([The columns a run shares](#the-columns-a-run-shares)).
- **What the process has** is the lesser of the host's total memory (`os.totalmem()`) and the container's memory limit as Node reports it (`process.constrainedMemory()`, the cgroup limit), counted only when it is below the host's memory. Where no bundled worker is present, the engine shares the main thread with the input, and that thread's heap limit is a third figure. Where the engine runs in a worker, the worker's raised heap limit is held to the matching alone, and the main thread's to the input alone ([The main thread's heap](#the-main-threads-heap)).
- **An `accept` that would not have run.** Whether a requested column is missing from the input, which stops an `accept` before its exchange, is known only from the parsed file, so such an `accept` can be warned or stopped for memory first.
- **A need over it is a warning**, and the run goes on. The check of the input's record count gives it on stderr, in one message with the main thread's need ([The main thread's heap](#the-main-threads-heap)), for the records alone. Where the columns this party shares make a need larger, or make one short that was not, `reportRunMemory` warns on stderr with both counted. The event stream takes one warning, with both counted, under `memoryShortfall` ([CLI_EVENTS.md](CLI_EVENTS.md#warning-sources)). The text names the need, what the process has, and what to change: more memory, or the `NODE_OPTIONS=--max-old-space-size` line where a heap limit is what is short, or fewer shared columns where they are counted, or a smaller input (`memoryWarning`). A need held to a PSI worker's heap limit is the matching alone, so its warning neither names shared columns nor offers sharing fewer (`countsSharedColumns`, from `assessPsiMemory`).

The need for an input under 250,000 records is the round's 358 MB fixed part plus 867 bytes a record: a thousand records need 0.36 GB, which a unit test holds under a 512 MB container limit. A container memory limit below 358 MB therefore brings the warning on every run; the fixed part is not lowered for small inputs because it is the measured fit's intercept plus the process's baseline, not a margin.

### The partner's round

Once the terms are exchanged and before any PSI set moves, a cascade or count-only exchange makes the same check on the partner's round, beside this party's own input (`partnerRoundShortfall`, `apps/cli/src/psiMemoryBudget.ts`):

- **The need** is `psiRoundMemoryNeedBytes` of an upper bound on the values a conforming partner's set for one linkage key holds (`partnerRoundValues`, `packages/exchange/src/exchange.ts`): its declared record count, which includes its fan-out, times the widest key's declared width, held to the per-set maximum, `MAX_PSI_DECODE_ELEMENTS`, over which no sender sends a set. The declared width applies in either PSI role. A sender's key read holds a row to the declared width times its local fan-out factor, and `split_on` has no per-element cap, so a sender partner whose agreed or local cleaning fans out can realize more than the width its own key read applies without a fan-out; its local cleaning is not in the agreed terms, so it is weighed at the declared width whatever its terms declare. A unit test realizes a sender's and a receiver's key read on swapped keys with `split_on` in the agreed terms and in local cleaning, and holds each count at or under the figure (`packages/exchange/test/partnerRoundCapacity.test.ts`). Every figure is authenticated session state. A partner whose records repeat values, or whose terms drop a value several records hold, sends fewer. Count-only terms declare no candidate set, so for them the figure is the partner's declared record count.
- **This party's input** is added to it, `inputMemoryNeedBytes` of the records this party holds and the columns it shares, as before contact.
- **What the process has** is the same figures, held to the same parts of the need.
- **A need over it is a warning**, on stderr and on the event stream under `memoryShortfall`, and the run goes on. It names the count, the columns this party shares where they are counted, the need, what the process has, and what to change, which can be sharing fewer columns or the partner splitting their input into smaller files. It is given only for a need larger than one the run has already stated (`unstatedShortfalls`).

The partner's figure is an authenticated upper bound for a conforming partner, not the size of the set it sends: duplicate values and empty cells shrink the real set below it. A command-line party whose memory sits near the bound can therefore be warned of a set that fits. Under the [PSI-C](PSI_C.md#psi-c) construction the figure is the size of the set itself: every round's set has one element for each of the partner's declared records, so one check covers every round.

A single-pass exchange is left to the checks in [Memory an inbound frame takes](#memory-an-inbound-frame-takes), and where a browser is its partner to that partner's ceiling too. A browser party refuses against a fixed ceiling instead, on the same upper bound ([LINKAGE_MEMORY.md, What a browser tab can match](LINKAGE_MEMORY.md#what-a-browser-tab-can-match)).

### Memory an inbound frame takes

A command-line party weighs each partner frame against `process.availableMemory()`, which follows the host's memory and a container's limit and falls as the process uses memory. It weighs a frame at measured multiples of its size (`INBOUND_FRAME_MEMORY_MULTIPLES`, `packages/connection/src/inboundFrameMemory.ts`), which a unit test holds to this table:

| Step | Multiple | Measured |
| --- | --- | --- |
| Reading a frame and decrypting it with AES-GCM in one call, envelope version 1, the frame and its plaintext included (`aeadOpen`) | 4 | 3.1 to 4.0 for 2,147,483,584 bytes through `crypto.subtle`, on Darwin arm64 and in Linux arm64 containers (2026-11-02); 3.00 for a 536,870,904-byte file read and decrypted in one process, in the development container under Node 26.13.0 (2026-11-04) |
| A setup the engine takes in pieces, or a reply in parts, beyond the frame (`streamedSetup`) | 1 | a 2.31 GB setup of 66,000,000 elements taken, sealed and matched at 2.2 GiB RSS on the native library, Darwin arm64 (2026-11-02) |
| The PSI worker's copy of a frame (`workerClone`) | 1 | 1.00 held and 2.00 at the peak of the post, for a 536,870,888-byte array posted to a worker in the development container under Node 26.13.0 (2026-11-04) |
| A single-pass reply handed over to the PSI worker over file-sync, beyond the frame (`handedOverReply`) | 1.2 | 1.17 at most, for replies of 156,035,017 to 312,035,018 bytes, in the development container under Node 26.13.0 on the native library (2026-11-07; [The hand-off over file-sync](#the-hand-off-over-file-sync)) |
| A single-pass reply in one frame copied to the PSI worker, beyond the frame (`copiedReply`) | 3.9 | 3.82 at most, for replies of 156,035,017 to 312,035,018 bytes, in the development container under Node 26.13.0 on the native library (2026-11-07; [The hand-off over file-sync](#the-hand-off-over-file-sync)) |
| A request handed over to the PSI worker and masked there, beyond the frame (`handedOverRequest`) | 3 | 2.91 at most, two runs of a 196,000,000-byte request on the native library, on an x86-64 host under Node 26.8.2 (2026-12-22; [The masking of a request](#the-masking-of-a-request)) |
| A request copied to the PSI worker and masked there, beyond the frame (`copiedRequest`) | 3.5 | 3.48 at most, for requests of 51,380,224 and 102,760,448 bytes on the native library and 51,380,224 bytes on the WebAssembly library, one run each (2026-12-22; [The masking of a request](#the-masking-of-a-request)) |
| A setup copied to the PSI worker and taken there, beyond the frame (`copiedSetup`) | 3.1 | 2.91 at 1,048,576 elements (a 51,380,224-byte setup), 2.95 at 2,097,152 (102,760,448 bytes), and 2.85 and 2.99 at 4,194,304 (205,520,896 bytes) on the native library, on the x86-64 Linux host of [The measured costs](#the-measured-costs); 3.01 at 1,048,576 elements on the WebAssembly library, on arm64 Linux under Node v26.13.0 (2026-12-22) |
| A response copied to the PSI worker and matched there, beyond the frame (`copiedResponse`) | 2.2 | 1.99 at 1,048,576 elements (a 51,380,224-byte response), 2.00 at 2,097,152 (102,760,448 bytes), and 1.84 and 2.15 at 4,194,304 (205,520,896 bytes) on the native library, on the same x86-64 host; 1.99 at 1,048,576 elements on the WebAssembly library, on the same arm64 Linux (2026-12-22) |
| A response handed over to the PSI worker and matched there, beyond the frame (`handedOverResponse`) | 1.4 | 1.39 at most, for responses of 51,380,224 and 102,760,448 bytes on the native library, one run each (2026-12-30; [The match of a response](#the-match-of-a-response)) |
| A count-only request copied to the PSI worker and masked there, beyond the frame (`copiedCountOnlyRequest`) | 3.8 | 3.03 and 3.01 for a 51,380,224-byte request (1,048,576 elements), 3.71 for 102,760,448 bytes (2,097,152), and 3.50 for 205,520,896 bytes (4,194,304), on the native library, on arm64 Linux under Node v26.13.0 (2026-12-22; [The masking of a request](#the-masking-of-a-request)) |

Each multiple covers the largest figure its row states for what it counts, over the sizes the row names; a smaller request can run above its multiple ([The masking of a request](#the-masking-of-a-request)). The checks:

- **Before each read, over file-sync.** The read gate weighs a message file before reading it (`inboundFrameMemoryCheck` on `FileSyncConnection`): the files already read that the exchange has not received, plus this file at its own size before the connection is encrypted, and once it is, at a charge that follows the envelope version the key exchange negotiated (`inboundFrameReadBytes`). Under version 2 the charge is the file's own bytes and `CHUNKED_OPEN_PEAK_BYTES`, 101,023,744 bytes: a version-2 frame decrypts one chunk at a time into its own bytes, and that is the largest peak above the envelope measured while one decrypted, in a fresh process with no forced garbage collection, at frames from 16 MiB to 2,147,487,744 bytes ([TRANSPORT_BOUNDS.md, Inbound frame-size bound](TRANSPORT_BOUNDS.md#inbound-frame-size-bound)). Under version 1, or for a file read before a version is negotiated, it is `aeadOpen` times the file's size.
- **Before the worker takes a frame.** On every channel and in every round, a cascade's, a count-only run's or a single-pass run's, each partner set is weighed before the worker takes it. The frame itself is already held, and each charge is a multiple of its size beyond it: a request copied to the worker at `copiedRequest`, or in a count-only run at `copiedCountOnlyRequest`, its masking and the response built included; a request moved to the worker at `handedOverRequest`; a setup copied to the worker, whole or a piece of it, at `copiedSetup`; a response copied to it at `copiedResponse`; a response moved to it at `handedOverResponse`; and a piece of a setup moved to it at `streamedSetup`. The `copiedSetup` and `copiedResponse` figures were measured on an identifier-revealing joiner taking each set whole; a setup piece and a count-only response are charged at them with no run of their own. Posting a copy peaks at twice what it copies, and a view posted copies its whole buffer. Over WebRTC a single-pass reply in one frame is posted as two views of the frame, its setup and then its response, and was measured at up to 3.82 times the frame beyond it ([The hand-off over file-sync](#the-hand-off-over-file-sync)). This check weighs the setup view at `copiedSetup` times its own size and the response view at `copiedResponse` times its own, each under that peak; the check at the terms exchange charges that reply at `copiedReply`.
- **At the terms exchange of a single-pass run.** Before either party masks anything, the frame this party will read is bounded from the agreed counts: the reply cap where it receives, its response term the request cap, and the request cap, `49 * slots` bytes, where it sends and reads the partner's request (`singlePassRequestByteCap`), each held to the connection's frame ceiling, the AEAD's limit on one frame under envelope version 1 and none under version 2 (`frameCeilingBytes`). That frame is weighed at the larger of its read, charged under the negotiated envelope version as the read gate charges it (`inboundFrameReadBytes`), and of the frame with its hand-off (`inboundPsiFramePeakBytes`), and at no less than the reply's index table. The hand-off is the request moved to the worker and masked there, at `handedOverRequest`, and the reply at `handedOverReply` (`fileSyncSinglePassHandOffBytes`). The two do not add: the exchange collects garbage between the read and the hand-off (`relieveTransientMemory`), under the `--expose-gc` the images run node with. Over WebRTC, where either single-pass message may travel in parts ([LINKAGE_MESSAGES.md, Single-pass messages in parts](LINKAGE_MESSAGES.md#single-pass-messages-in-parts)), no frame ceiling applies, and the read is charged as a message in parts: the message and the measured multiple of one part (`webRtcMessageReadBytes`, [TRANSPORT_BOUNDS.md, Memory a message in parts takes](TRANSPORT_BOUNDS.md#memory-a-message-in-parts-takes)). Its hand-off is charged for a request copied to the worker and masked there at `copiedRequest`, for a reply in one frame at `copiedReply`, and for a reply in parts at `workerClone + streamedSetup` times its size, each by `webRtcSinglePassHandOffBytes`. The message this party sends, the request where it receives and the reply cap where it sends, is weighed too, at the message and the measured multiple of one part (`webRtcMessageSendBytes`), and the need is the larger of the two. Where this party sends, it also holds its own setup, from before the request is read until the reply is sent, and the need is the larger of the setup's build peak and the need above plus what the setup adds to the masking, each a measured figure a value slot of its own on the PSI library the run loaded (`singlePassOwnSetupBytes`, [The sender's own setup](#the-senders-own-setup)).

Before a read or a hand-off, a need over what is available is refused with a usage error (exit 64), and a file not yet read is left unread; past the terms exchange the partner is told, over file-sync by the abort marker on an authenticated run or by the local-fault abort frame on a quick exchange, and over WebRTC by the abort frame of [TRANSPORT_BOUNDS.md, A message too large to join](TRANSPORT_BOUNDS.md#a-message-too-large-to-join). At the terms exchange it is a warning, by the rule of [The partner's round](#the-partners-round).

### The hand-off to the worker

What crosses between the main thread and the PSI worker is moved where nothing else can read its buffer, and copied everywhere else. A buffer that moves is not held twice, and the side that sent it cannot read it again.

**This party's own values and results always move**, on every channel and in every round:

- **A round's values** are encoded into one buffer of UTF-8 bytes and one of the offset each value starts at (`packValues`, `packages/psi/src/internal/packedValues.ts`), and both move. The worker reads the values a chunk at a time and makes no strings from them, except in a count-only round, where its check that no value repeats decodes every value and holds all the strings until the check ends. The caller's list is only read, so a round that fails leaves it as it was.
- **A result** moves in each buffer it fills whole: a setup and its index table, a request, or a response. One that is a view of part of a buffer is copied (`resultBuffers`, `packages/psi/src/psiWorkerEngine.ts`). Pairings and permutations are plain arrays, and are copied.

**The partner's messages** move or are copied by who else can read the buffer (`PsiFrameHandOff`, `packages/psi/src/psiEngine.ts`):

| Message | Over file-sync | Over WebRTC |
| --- | --- | --- |
| A cascade request or response in one part | moved | copied |
| A cascade request or response in several parts | moved | moved |
| A cascade setup, taken a part at a time | copied | copied |
| A count-only setup, index table, request or response | copied | copied |
| A single-pass request or reply | moved | copied |

- **Over file-sync**, a message is read into a buffer of its own, which the connection keeps no reference to once it delivers the message. It is handed over only once the connection has returned the frame: under envelope version 2 after every chunk's tag has verified, under version 1 after the frame's tag.
- **A cascade set of several parts** is joined in a buffer of its own, which the round alone holds, so it moves on any channel (`receivedSetHandOff`, `packages/psi/src/psiSetParts.ts`).
- **A single-pass set of several parts**, which no file-sync run receives, is joined in the same way but copied, since a single-pass round decides by the channel alone.
- **A set of one part over WebRTC** is a view of its frame, whose buffer other messages may share.
- **A cascade setup's part** is copied because no multiple was measured for a whole part moved: `streamedSetup` stands for the 16 MiB pieces of a single-pass reply.
- **A count-only message** is copied because no multiple was measured for one moved.
- **A small message.** Node refuses to move a buffer from its shared Buffer pool, which can hold a small message's bytes, so the command line copies such a buffer instead (`createWorkerThreadHandle`, `apps/cli/src/psiWorkerHost.ts`).
- **A move the platform refuses**, as it refuses a buffer that has already moved, fails that one call. The worker is sent nothing, and answers the next call.

**The web app's worker** moves and copies by the same rules. Between it and its helper workers, values and results move, and a helper's part of the partner's request is copied. No browser figure was measured with them.

### The hand-off over file-sync

A single-pass party moves the partner's frame to the PSI worker rather than copying it:

- **The request.** The sender moves the request's buffer to the worker once the element scan has held the request to its bound.
- **The reply.** The receiver hands the setup to the engine in pieces of 16 MiB, each copied out of the reply and moved, once the element scan has held the setup to its bound. The engine checks each piece as it checks a setup received in parts, and frees the pieces it took on a refusal. The response then moves with the reply's buffer, once it is held to the request this party sent.

Over WebRTC, a single-pass frame is copied to the worker. A frame posted as a view copies the view's whole buffer, so a reply in one frame copies the frame once for its setup and again for its response.

Measured 2026-11-07 in the development container (aarch64 Linux, Node v26.13.0, the native library), on the P-256 engine's encoded request, before a set became packed P-384 points. A `WorkerPsiEngine` over a `worker_threads` worker running `@alcove/psi`'s worker, driven through the participant's own calls, took a frame built in another process, written to a file and read whole, laid out as a decrypted version-2 envelope. The resident set was sampled every 10 ms from a baseline taken after a forced collection with the frame already held. Each figure is the peak beyond the frame, over the frame's size:

| Frame | Copied | Handed over |
| --- | --- | --- |
| Reply, 156,035,017 bytes (a 4,000,000-element setup) | 3.80 | 1.17 |
| Reply, 234,035,017 bytes (a 6,000,000-element setup) | 3.82 | 1.05 |
| Reply, 312,035,018 bytes (an 8,000,000-element setup) | 3.80 | 1.01 |

Each reply answered a request of 1,000 elements, so the frame is almost all setup. A copied reply is the calls a reply in one frame over WebRTC makes, `computeValueMatches` with no hand-off. A request's hand-off, its masking included, is measured in [The masking of a request](#the-masking-of-a-request). The worker's copy alone, by the method `workerClone` was measured with: a 536,870,888-byte view posted to a worker held 1.00 times its size there and 1.98 at the post's peak; moved, it held nothing; and a view of half that buffer copied the whole buffer.

### The masking of a request

A sender answers the partner's request in one engine call, `processClientRequest`, which masks every element and builds the response. A request is charged for that call at `handedOverRequest` where it moves to the worker and at `copiedRequest` where it is copied ([The hand-off to the worker](#the-hand-off-to-the-worker)), each the largest figure below rounded up to a tenth. A count-only request, which is copied, has a multiple of its own, stated after these runs.

Measured 2026-12-22 with `apps/cli/test/bench/psiCostProbe.ts`, one run each except the handed-over request, run twice: the native x86-64 and WebAssembly rows on the host of [The measured costs](#the-measured-costs), the native arm64 rows on arm64 Linux under Node v26.13.0. The two arm64 requests handed over were measured the same way on 2026-12-30, one run each, in the development container under Node v26.15.1, with other workloads beside them:

- **The engine.** A `WorkerPsiEngine` over the CLI's own built worker. The worker first created a setup of 1,000 values, as a sender does before it reads the request.
- **The frame.** A request a joiner's engine built in another process, read whole into a buffer of its own during the measured step, then handed over to the worker as over file-sync, or copied to it as over WebRTC.
- **The figure.** The process's peak resident set over the step, its high-water mark reset just before the frame was read, less the resident set then and less the frame, over the frame's size.

| Frame | Copied | Handed over |
| --- | --- | --- |
| Request, 51,380,224 bytes (1,048,576 elements), native library, arm64 | 3.48 | 2.23 |
| Request, 102,760,448 bytes (2,097,152 elements), native library, arm64 | 3.01 | 1.76 |
| Request, 51,380,224 bytes (1,048,576 elements), WebAssembly library, x86-64 | 3.20 | not measured |
| Request, 196,000,000 bytes (4,000,000 elements), native library, x86-64 | not measured | 2.91 |

The larger of the two handed-over runs of 196,000,000 bytes is in the table; the other read 2.90. Each multiple is a maximum over these runs, not a fit across hosts. The copied figure is higher at the smaller request, and a request under 51,380,224 bytes was not measured: it can run above its multiple. No handed-over request was measured on the WebAssembly library, and no request past the sizes in the table.

**A count-only request.** In the count-only mode the engine holds the response twice, in request order and permuted, beside the order it draws within each record's block, so a copied count-only request is charged at `copiedCountOnlyRequest`, the largest figure here rounded up to a tenth. Measured 2026-12-22 as the runs above, with `apps/cli/test/bench/psiCostProbe.ts --count-only` and the CLI's built worker on the native library, in a capped arm64 Linux container under Node v26.13.0: a copied 51,380,224-byte request (1,048,576 elements) peaked at 3.03 and 3.01 times its size beyond the frame, one of 102,760,448 bytes (2,097,152 elements) at 3.71, and one of 205,520,896 bytes (4,194,304 elements) at 3.50. No larger count-only request was measured. On macOS arm64 (Node v26.15.0, 2026-12-22), with the resident set sampled every 5 ms, a copied 51,380,224-byte request peaked at 4.11 to 5.02 times its size beyond the frame over five count-only runs and 3.08 to 3.80 over six identifier-revealing ones, so on macOS a request can run above its charge.

### The match of a response

A joiner matches the partner's response in one engine call, `computeAssociationTable`. A response that moves to the worker is charged for that call at `handedOverResponse`, and one that is copied at `copiedResponse`. A single-pass reply's response over file-sync is matched by the same call and charged the same way.

Measured 2026-12-30 with `apps/cli/test/bench/psiCostProbe.ts --role joiner`, with and without `--move-response`, one run each, in the development container (aarch64 Linux, 10 CPUs, 23 GB, Node v26.15.1) on the native library, with other workloads beside them. The joiner had taken a setup of as many elements as the response, all of them shared. The figure is taken as [The masking of a request](#the-masking-of-a-request) states:

| Frame | Copied | Handed over |
| --- | --- | --- |
| Response, 51,380,224 bytes (1,048,576 elements), native library, arm64 | 2.07 | 1.39 |
| Response, 102,760,448 bytes (2,097,152 elements), native library, arm64 | not measured | 1.38 |

No other size was measured, and no response handed over on the WebAssembly library.

### The sender's own setup

A single-pass sender masks its own values into a setup (`createServerSetup`) before it reads the partner's request, and holds the setup until it sends its reply. The terms-exchange check charges the sender the larger of two figures, `slots` its own value slots, the most elements its setup can hold (`singlePassOwnSetupBytes`, `apps/cli/src/psiMemoryBudget.ts`):

- **The setup's creation.** `b * slots` bytes, `b` the build peak below: 380 on the native library and 865 on the WebAssembly library.
- **The masking beside it.** The request charge plus `m * slots` bytes, `m` the masking increment below: 147 on the native library and 210 on the WebAssembly library.

Each figure is the largest measured on its library, rounded up, the WebAssembly library's on the P-256 suite, and the check takes the figures of the library the run loaded: the native addon, or the WebAssembly build the CLI falls back to where no native build loads (`loadCliPsiBackend`, `apps/cli/src/psiBackend.ts`). The PSI worker loads that same library and no other, and where it does not load there the worker fails to start and the exchange fails.

**The native library.** Measured 2026-12-22 on the P-384 suite on the x86-64 host of [The measured costs](#the-measured-costs), with `apps/cli/test/bench/psiCostProbe.ts`, one process a run. Each run created the setup, then masked a 196,000,000-byte request of 4,000,000 elements handed over to the worker. The masking increment is that masking's peak above the process before the setup, less the lower of two runs beside a setup of 1,000 values, 765,689,856 bytes, over the setup's elements:

| Setup | Build peak per element | Held per element | Masking increment per element |
| --- | --- | --- | --- |
| 1,048,576 elements | 373.58 | 275.68 | 118.21 |
| 1,048,576 elements | 379.43 | 272.79 | 138.36 |
| 4,194,304 elements | 322.80 | 247.89 | 146.96 |
| 4,194,304 elements | 325.73 | 242.87 | 116.29 |

Only these two sizes were measured, beside one request size, and swap use was not read. A larger setup is charged at the same figures, unmeasured.

**The WebAssembly library.** No P-384 run measured it, so its two figures are the P-256 suite's. The masking increment is the 2^23 run's, because below that size the request's own working set, not the setup, determined the masking peak; a unit test holds the creation peak and the masking increment of each row of one run below, and of the batch run that sets the build peak, at or under the two charges.

Measured 2026-11-10 in the development container (aarch64 Linux, 10 CPUs, 23 GB shared with other work, Node v26.13.0), one process a run:

- **The setup.** The worker created a setup of 1,000 values, then one of `n` distinct values, which the process held.
- **The build peak.** The process's high-water resident set once the setup was created, less a baseline taken after three forced collections before it was created, with its values already held, over `n`.
- **What the setup holds.** The resident set after three forced collections, less that baseline, over `n`.
- **The masking increment.** The high-water mark was then reset to the resident set (`/proc/self/clear_refs`), and a 140,000,002-byte request of 4,000,000 elements was handed over to the worker and masked. The figure is that masking's high-water mark beyond the baseline, less the lower of two runs of the same masking beside a setup of 1,000 values, over `n`.

On the WebAssembly library, one run at a time, the lower of the two masking runs beside 1,000 values peaked 4,104,970,240 bytes above its baseline:

| Setup | Runs | Build peak per element | Held per element | Masking increment per element | Swap use during the run |
| --- | --- | --- | --- | --- | --- |
| 1,048,576 elements | 2 | 812.63 to 832.45 | 677.63 to 684.08 | 6.85 to 34.34 | did not rise |
| 1,048,576 elements | 1 | 834.02 | 694.50 | -15.68 | did not rise |
| 2,097,152 elements | 2 | 802.70 to 807.88 | 696.91 to 704.40 | 12.75 to 32.50 | did not rise |
| 2,097,152 elements | 1 | 781.69 | 684.90 | 27.80 | did not rise |
| 4,194,304 elements | 2 | 811.85 to 823.13 | 701.94 to 714.77 | 58.25 to 59.86 | did not rise |
| 4,194,304 elements | 1 | 764.23 | 694.35 | 54.60 | did not rise |
| 8,388,608 elements | 1 | 826.67 | 683.66 | 209.58 | did not rise |

The four rows of one run each were measured in sequence in one container, and the largest build peak and masking increment in the table are theirs.

The masking reuses the memory the setup holds. Beside the setups of 2^20 to 2^22 elements the masking raised the resident set above what the setup held; beside that of 2^23 elements it did not, and its peak was at or below what the setup held. The increment therefore grows with the setup against a fixed request, and was measured beside one request size only. The WebAssembly library was measured at 2^20 to 2^23 elements only, not at 2^24.

A high-water mark of the resident set does not count pages swapped out, so swap can only lower a reading. None of the runs in the WebAssembly table above raised swap use. An earlier batch of six runs, up to four at a time while swap use rose by 302 MB, read build peaks of 747.34 to 864.77 bytes an element at 2^20 to 2^22, and masking increments of up to 156.46, taken less the table's 4,104,970,240 bytes. A rise shared by runs side by side is no one run's, so the batch is not in the table, which holds runs measured alone. Swap can only lower a reading, so its build peak of 864.77 at 2^22, above every run measured alone, sets the WebAssembly build peak at 865; its masking increments are below the 2^23 run's.

A smaller setup costs more an element: one of 100,000 elements peaked at 98,664,448 bytes in creation on the WebAssembly library on the P-256 suite, 987 an element, about 12 MB more than its charge. On the native library no setup below 2^20 elements was measured on the P-384 suite.

### The worker's heap, from the counts

At the terms exchange of a single-pass run, the PSI worker's heap is set to `298,000,000 + 709 * n` bytes, `n` the larger party's value slots (`psiWorkerHeapNeedBytes`): the measured worker V8 heap of a joiner's full round, the costlier role, in [The measured costs](#the-measured-costs). It is raised to that need, never below the limit the process already runs under. A run whose counts need more than 5,254 MiB gets it, and on a host where node runs at its default limit, a smaller run's worker keeps that limit, so running out of heap there ends the worker with an error the run reports rather than ending the process.

### The main thread's heap, from the values

Once a single-pass party has gathered its own distinct values, and before it masks any, a command-line party warns of a run whose main thread's `heap_size_limit` is under `120,000,000 + 135 * d` bytes, `d` the distinct values (`singlePassOwnValuesShortfall`, `apps/cli/src/psiMemoryBudget.ts`), on any channel, unless the run has already stated a larger need for heap. The warning names the need, the limit, and the `NODE_OPTIONS=--max-old-space-size` line to set.

The figure is the line through the first and last rows below, rounded up, which is above the rows between. Measured 2026-11-04 in the development container (aarch64 Linux, Node v26.13.0, native library): the smallest main-thread `--max-old-space-size` under which `linkViaSinglePassPSI` completed with the right match count, bisected to 32 MiB, with the engine in a worker and the input of 14 keys built in the same heap. The sender and the receiver passed at the same limit at every size. No run past the last row was measured; past it the figure is the line extended.

| Distinct values | Smallest passing `--max-old-space-size` | Its `heap_size_limit` |
| --- | --- | --- |
| 500,000 | 82 MiB | 178 MiB |
| 1,000,000 | 140 MiB | 236 MiB |
| 2,000,000 | 245 MiB | 341 MiB |
| 2,999,990 | 403 MiB | 499 MiB |

### Limits

- **Records, not elements, before contact.** The pre-contact need is taken from the records this party holds. A key whose transforms produce several candidates a record, or a `split_on` fan-out, sends more elements than records, which the check does not count.
- **Total, not free, memory.** The host figure is the host's total memory, so two parties on one host, or other workloads beside the run, share memory the check counts once.
- **The container figure is Node's.** The container limit is `process.constrainedMemory()`, which the check counts when it is below the host's memory; the check reads no cgroup file itself.
- **Measured on cgroup v2 only.** On Docker Desktop 29.8.1 (linuxkit 7.0.14, cgroup v2), `process.constrainedMemory()` equals the `docker run --memory` value, and with no limit it returns 2^64, which the check treats as no container limit. cgroup v1 is not measured. Under a small container limit V8 shrinks its young generation, so the heap figure in the memory line is 20.03 GB at 768m and 20.10 GB at 4g or with no limit. The FIPS image behaves the same.
- **Frame multiples from separate measurements.** Each multiple in [Memory an inbound frame takes](#memory-an-inbound-frame-takes) was measured on its own step, not through a whole exchange, and the read multiple through `crypto.subtle` rather than the encryption layer's own path. The files read and not received are counted at their size, though each is decrypted when it is received.
- **At the terms exchange, an upper bound.** The single-pass check weighs the largest frame the counts allow, not the frame masking builds: a run whose values repeat sends a smaller one, so a host near the bound can be warned of a frame that fits. It weighs the frame's read and hand-off, and the masking of a request this party answers, not the rest of the run's masking. Where this party sends, it charges its own setup at the larger of the setup's build peak and the request charge plus what the setup adds to the masking, each measured beside one request size only, and on the WebAssembly library at setups of up to 2^23 elements only ([The sender's own setup](#the-senders-own-setup)).
- **The read gate on file-sync only, the hand-off check only with the bundled worker.** Over WebRTC no part is weighed before it is read. A single-pass message is weighed whole at the terms exchange, where a shortfall is a warning. A set joined from parts is weighed at its first part, where one that cannot be held is refused ([TRANSPORT_BOUNDS.md, A message too large to join](TRANSPORT_BOUNDS.md#a-message-too-large-to-join)). Each partner set is weighed again before the worker takes it, where one that needs more than is available is refused and the partner is told. The hand-off check runs only where the engine runs in the worker.
- **Parts weighed at a measured multiple.** Over WebRTC the multiple of one part was measured on the message's read or send alone between two werift peers, not through a whole exchange.

### Measured runs at 2^24

On 2026-09-30 two `alcove` zero-setup parties ran over a file-drop directory in the development container above, each with a 16,777,216-row input of four columns (an id, a synthetic SSN, a last name and a date of birth; 623 MB each), half of each input shared with the other:

- **Default main-thread heap, as Node starts it.** Both parties ran out of heap on the main thread while preparing the input, before the pre-contact check and before any network contact: exit 134 after 204 s, peak RSS 4.50 GB each.
- **With `NODE_OPTIONS=--max-old-space-size=19075`, the images' setting.** Both parties were still preparing their input on the main thread after 30 minutes, each on one core at 100%, at 6.78 GB and 6.11 GB RSS, and the attempt was stopped there, before the pre-contact check and before any network contact.

At the costs measured on the P-256 suite, the suite of that date, a symmetric round at this size needed about 20 GB for the joiner and 17 GB for the starter, more than this host holds for two parties.

On 2026-09-30 and 2026-10-01, on an Apple M1 Max with 32 GB of memory (Docker Desktop VM of 23.7 GB, 10 vCPUs, cgroup v2, the Node 26.10.0 Alpine image):

- **16,777,216 records a side, file-sync pair, no container memory limit.** The run did not complete. Both parties were stopped during the first-round value count after about 15,600 s of wall time, at a peak of about 7.4 and 7.6 GiB a party. No refusal and no memory line was reached: on the build measured, the zero-setup path counted before it logged the memory line.
- **15,339,166 records a side.** Not run: the pair needs about 37 GB and the host held 23.7 GB. A single party's preparation, up to the memory line, took 100 s and 108 s in two runs.

The completion run at the per-set maximum:

- **16,777,216 records a side, file-sync pair, to completion, one party per host.** On 2026-10-02, on the P-256 suite, both parties exited 0 and each returned the expected result, 8,388,607 matched rows (below). Round 1 took about 25 minutes, rounds 2 and 3 about 11 each, and round 4 to the end of the run about 15.

| Party | Host | Transport | Wall time | Peak RSS |
| --- | --- | --- | --- | --- |
| Starter | Proxmox LXC container: Intel Core i3-14100, 3 cores / 6 logical CPUs, 29 GiB container memory limit, no swap, Linux, Node v26.8.2 | `file://` on a directory of its own host | 3,826,025 ms | 29,913,112,576 bytes |
| Joiner | Apple M1 Max, 10 CPUs, 32 GiB, macOS, Node v26.8.2 | `sftp://` to the starter's host over the LAN | 3,760,626 ms | 22,453,616,640 bytes, a floor |

What the figures mean for a host:

- **The starter's host had no margin.** The container's cgroup memory peak was 30,859,788,288 bytes, 145 MB under its `memory.high` throttling threshold, so at that limit the starter placement had no margin.
- **The joiner's figure is a floor.** macOS peak RSS does not count compressed pages, and the Mac had about 1 GB in swap before and after the run, so 22.45 GB is a lower bound on the joiner's true peak.
- **The expected result left out nulled SSNs.** On the build of that day, the built-in standardization nulled one shared row of the synthetic population, 111-11-1111, so it matched on no key and the result held 8,388,607 of the 8,388,608 shared rows.

The modelled needs are each party's PSI round at the costs measured on the P-256 suite (20.2 GB for the joiner, 16.8 GB for the starter) beside its main thread's peak of 11.78 GiB ([Preparing the input at 2^24](#preparing-the-input-at-224)): about 32.8 GB for the joiner and 29.4 GB for the starter. That peak is of the build measured, which held the parsed records and their cleaned values as strings on the heap. The starter's measured peak is 0.5 GB over its model. Two parties on one host needed their sum, about 64 GB. No run at this size was measured on the P-384 suite.

`apps/cli/test/stress/fileSyncCompletion.stress.test.ts` drives the run in the CLI's opt-in stress tier (`npm run test:stress -w apps/cli`, after `npm run build -w apps/cli`). Each party is the built `alcove` under the images' heap setting, with the four-column input above, half of it shared with the other. The test holds each result to that shared half, row for row, less any row whose SSN the built-in standardization nulls, which is what a run with no size limit returns, and logs the wall time and each party's peak RSS, its PSI worker included, and its main thread's peak and live heap, over the run and in each linkage key. What follows matching has a row of its own when the parties run with `--log-level debug --verbose`, and is otherwise part of the last key's row. It has two modes:

- **Both parties on one host**, over a local directory: the default, for sizes that fit one host. With `ALCOVE_STRESS_COMPLETION_LOG_DIR` set, it writes both parties' figures and the host to a summary file.
- **One party on this host**, against a partner on another (`ALCOVE_STRESS_COMPLETION_PARTY` set to `starter` or `joiner`, `ALCOVE_STRESS_COMPLETION_URL` naming the shared directory as a `file://` or `sftp://` URL). The joiner is the party that arrives second, so on a `file://` directory the joiner waits for the starter's hello before it starts; either party stops as soon as it logs a role other than its own. It writes the party's figures and its host to a summary file.

Each skips where the memory is under what it needs: the free memory, or on macOS, whose free figure leaves out the cache it can reclaim, the available memory `memory_pressure` reports: free, inactive and speculative pages. `ALCOVE_STRESS_COMPLETION_ROWS` lowers the row count; the test file's header lists the other settings.

### Preparing the input at 2^24

Measured 2026-10-01 in the development container (dev container, 10 cores, 23 GB; aarch64 Linux, Node v26.10.0), with other workloads running beside it. One zero-setup party ran alone over a file-drop directory (`alcove --peer-timeout 30s file://<dir> <input>`) under `NODE_OPTIONS=--max-old-space-size=19075`, on the four-column input above, one distinct SSN a record. Times are from the process's start, read off its log lines; peak RSS is the process's `VmHWM` at the end of each stage.

16,777,216 records, load average 2.7 at the start:

| Stage | Time | Ends at | Peak RSS |
| --- | --- | --- | --- |
| Read and parse the CSV, infer the terms | 14.1 s | 14.1 s | 3.09 GiB |
| Constraint pass (standardizes every record's key fields, cached for the round) | 78.7 s | 92.8 s | 7.69 GiB |
| Memory check (`memory:` line) | under 0.1 s | 92.8 s | 7.69 GiB |
| First-round count, as the sender | 133.4 s (125,816 records/s) | 226.1 s | 11.78 GiB |
| First-round count, as the receiver | 136.1 s (123,314 records/s) | 362.2 s | 11.78 GiB |

On the build measured, the first round was held to one message file, 15,339,166 values; the count found at least 16,777,215, so the run was refused there with exit 64 and made no network contact. The stress probe below, run the same day over the same input on the library code as it stood before the lookups described under [The practical input bound](#the-practical-input-bound), with each value its own `Map` key, read it in 24.9 s and was still in the constraint pass 25.5 minutes later, when it was stopped.

15,339,166 records, the first 15,339,166 rows of the same input, load average 10.4 at the start: the read took 25.2 s and the constraint pass 176.4 s. The first-round count was skipped, since one value a record cannot exceed the bound, and the first entry appeared in the drop directory at 201.6 s, within 25 ms of the memory line, at a peak RSS of 6.48 GiB.

**The bound.** On this host a 2^24-record preparation, from reading the input to the first-round refusal, completes within **27 s per million records**, about 7.5 minutes, while the host's load stays within its core count. It is the slowest such run rounded up to a whole second per million: the stress probe below took 446.0 s (26.6 s per million) at a load average of about 12, and the profiled run above 362.2 s (21.6 s per million). An input within the message-file bound skips the count and reached first contact at 13.1 s per million. Past that load the bound does not hold: the stress test run beside a full repository check took 828.3 s (49.4 s per million), 627.6 s of it in the count: about 430 s in its first role and 180 s in its second.

`packages/exchange/test/stress/inputPreparation.stress.test.ts` reproduces the measurement in the opt-in stress tier (`npm run test:stress -w packages/exchange`): it writes the input, runs the same library stages in a process of its own under the images' heap limit, logs each stage's time and peak RSS, and holds the first-round check at 2^24: admitted at the per-set maximum, and refused, with the count walking every record at a steady pace, under a maximum one value short of the values the input's first round sends. That is one value a record, less the record holding SSN 111-11-1111, which the built-in standardization drops as a placeholder. About 12 minutes and 8 GB resident; `ALCOVE_STRESS_PREPARATION_ROWS` lowers the row count.

**Stages left as they are.** Each is linear in the records and is a limit of the bound above:

- **The constraint pass**: 78.7 s at 2^24, 176.4 s at 15,339,166 under load. It runs every record's field standardization.
- **The count walks every record twice** where this party drops its duplicates, the zero-setup default: once for each PSI role, since it refuses only when both are over the bound. 269.5 s of the 362.2 s at 2^24. A party that keeps its duplicates stops counting once over the bound.
- **Main-thread memory**: a peak of 11.78 GiB at 2^24 on the build of 2026-10-01, which held the parsed records and their cleaned values as strings on the heap. The stress test on 2026-12-30, with both held as bytes, peaked at 1.05 GiB after the read, 2.74 GiB after the constraint pass and 7.43 GiB after the count, and at 5.32 GiB after the count with the heap held to 6,000 MiB. The constraint pass took 371 s and 338 s in those runs, at a load average of 8 to 16 on 10 cores, over the bound above. The PSI round's own need ([The budget](#the-budget)) is in the worker, beside it.

### The practical input bound

On Node 26, V8 adds every string a `Map` or `Set` is asked about to its string table, and that table's lookups slow about fiftyfold once it holds about 2^24 strings of 9 decimal digits, which a cleaned SSN is. Measured 2026-10-01 in the development container, keeping each fresh string alive and looking it up once in a one-entry `Set`:

- 9-digit values in order took 20-70 ms per 250,000 lookups up to 17.0M strings, then over 5 s per 250,000;
- the same values in scattered order collapsed at the same count, so real SSNs, which are not sequential, are no different;
- 10-digit values above 2^32 and 16-digit values did not collapse up to 20M strings.

The host above measured the same collapse in the constraint pass at 2^24 records and in the first-round count from about 13.4M records, from roughly 95,000 to 2,000-3,000 records/s, in Docker and natively alike (2026-09-30 and 2026-10-01).

**The constraint pass, the first-round count and the round's deduplication look values up by hash.** The `null_if` and `exclude` lists, a record's candidate values as its key is assembled, the first-round count, the round's deduplication and the count-only round's single-occurrence filter look values up through `DistinctValues` (`packages/large-collections/src/distinctValues.ts`) rather than asking a `Map` or `Set` about the value, within the limit under Where values still reach the table below:

- It keys a `Map` by a 30-bit FNV-1a hash of the value's UTF-16 code units, a small integer in every V8 build, and confirms a hit by comparing the two strings with `===`, so two values share an entry exactly where the string comparison equates them.
- A value whose hash another value already holds goes to a string-keyed map of its own, about 131,000 values at 2^24.
- A collection that rarely holds more than one value, a record's candidates or a short `null_if` list, compares its first 16 values one by one before it builds the index.

The hash is the key because, of the keys measured at 2^24, it alone adds no per-record string to the table whatever the value's shape ([docs/notes/hash-keyed-value-lookup.md](../notes/hash-keyed-value-lookup.md)).

**Where values still reach the table.** The lookups above stop short of two collections. A record holding several candidates, from a `split_on` fan-out or a fuzzy expansion, reaches the round as a `Set` of its candidates, and a `split_on` step's output inside a field's standardization is a `Set`; both add those candidates to the string table. A fan-out over 2^24 records of digit values is not measured.
