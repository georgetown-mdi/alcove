---
title: "The P-384 PSI Engine Results"
---

# The rebuilt P-384 PSI engine: measured against its targets

This note records stage A5 of [psi-p384-data-path.md](psi-p384-data-path.md): the rebuilt engine against that plan's [targets](psi-p384-data-path.md#targets), and the limits sized again.
It is for a later decision on the limits or on [AWS-LC on native](psi-p384-data-path.md#later-aws-lc-on-native).
Nothing here is normative. Bytes an element are decimal bytes; 2^20 is 1,048,576.

## What was measured

Measured 2026-12-21 and 2026-12-22 (UTC), engine 2.0.6-alcove.6, 8-byte values unless stated.

| Host | What ran there |
| --- | --- |
| x86-64 bench box: Intel Core i3-14100, 6 CPUs, Linux with glibc, Node v26.8.2 | Time, browser rounds, single-pass runs, native engine memory, CLI memory costs |
| arm64 Linux containers on an Apple M1 Max, Node v26.13.0 where recorded | Engine memory on musl and glibc, all WebAssembly memory rows, some CLI costs, WebAssembly growth probes |
| Apple M1 Max, macOS, 8 performance and 2 efficiency cores | Time on native arm64, sampled CLI request memory |

- **Quiet (times are results).** On the bench box, performance governor, scheduled jobs off and the other container stopped: the C++ benchmark, the package API timings, the browser rounds, the chunk-size runs and the single-pass runs.
  On the Mac, on mains power with the containers paused or idle: the native arm64 package API timings, beside ordinary macOS background work.
  Two scheduled host jobs ran during the chunk-size runs, whose rates did not move; both single-pass runs started after them.
- **Shared (no time is a result).** Every memory run. On the box the one-minute load reached 6 to 29 on 6 CPUs.

Builds: the engine timings ran on the branch that sizes the limits (commit `ace43eb5e`; the native arm64 ones on `127517d91`), and the browser rounds on the same commit with the measured round changed to use the web app's worker pool.
Both rounds and the CLI cost runs split an operation into five chunks, before the 51,200-element cap below.

## Targets

A memory figure passes at or below its target plus 5 percent.
A speed figure passes when the engine is at most 2.7 percent above the batched floor measured in the same run.

| Target | Measured | Result |
| --- | --- | --- |
| Mask a request, WebAssembly: 61 B/element | 61.1 | Met |
| Mask a request, native: 53 | 53.2 x86-64, 54.0 musl, 53.4 arm64 glibc | Met |
| Mask and sort a setup, WebAssembly: 114 | 65.1 | Met |
| Mask and sort a setup, native: 106 | 57.3, 57.7, 57.7 | Met |
| Re-mask, WebAssembly: 98 | 98.1 | Met |
| Re-mask, native: 49 | 49.1, 47.9, 46.9 | Met |
| Match, native: 53 (49 a setup element, 8 a pair, half the set matched) | 54.3, 53.0, 51.5 | Met, within the 5 percent |
| Match, WebAssembly: 53 | 56.8 | **Missed**: 7 percent over, 2 past the bound |
| Under half of P-256's memory | 14 to 23 percent for mask, setup and re-mask | Met; no P-256 streamed match to compare |
| Speed, native one thread: 2.7 percent over batched floor | mask +0.43, re-mask 0.00 percent | Met |
| Speed, native six threads | mask +1.02, re-mask +1.03 percent | Met |
| Speed, WebAssembly | mask +0.16, re-mask +0.19 percent | Met |
| Native six-thread speedup at least 2.98 | 2.99 to 3.00 (C++), 3.03 to 3.06 (package API) | Met |
| CLI example: about 30 minutes | 29.8 minutes, derived | Consistent, not run |

The WebAssembly memory rows come from arm64 containers only. The musl and arm64 glibc native rows ran two threads; the x86-64 rows ran six.
The speed targets are met on x86-64 and on WebAssembly there. On native arm64 only the speedup target was checked, and it is met (5.60 to 5.82): the floors were not timed there.

## Time
### C++ benchmark, x86-64

Microseconds an element, medians of 11 repetitions. A floor is the sum of the primitives timed alone: hash (mask) or decode (re-mask), multiply, and encode.

| Build | Operation | Measured | Batched floor | Unbatched floor | Batched gain |
| --- | --- | --- | --- | --- | --- |
| Native, 1 thread | Mask | 281.30 | 280.10 | 297.37 | 5.81% |
| Native, 1 thread | Re-mask | 261.25 | 261.26 | 278.53 | 6.20% |
| Native, 6 threads | Mask | 93.78 | 92.83 | 98.56 | 5.81% |
| Native, 6 threads | Re-mask | 87.36 | 86.47 | 92.20 | 6.21% |
| WebAssembly | Mask | 1,152.03 | 1,150.16 | 1,222.02 | 5.88% |
| WebAssembly | Re-mask | 1,075.18 | 1,073.17 | 1,145.03 | 6.28% |

### Package API, x86-64

Microseconds an element, medians of 3 repeats; 131,072 elements native, 8,192 WebAssembly.

| Operation | Native, 1 thread | Native, 6 threads | Speedup | WebAssembly |
| --- | --- | --- | --- | --- |
| Mask a request | 281.73 | 92.54 | 3.04 | 1,163 |
| Mask and sort a setup | 281.89 | 92.90 | 3.03 | 1,163 |
| Re-mask | 264.14 | 86.18 | 3.06 | 1,080 |
| Match | 262.40 | 86.51 | 3.03 | 1,088 |

### Native arm64, Apple M1 Max

Microseconds an element, medians of 5 repeats at 65,536 elements, package API. The repeats of a row differ by at most 3.3 percent.

| Operation | Native, 1 thread | Native, 6 threads | Speedup |
| --- | --- | --- | --- |
| Mask a request | 371.94 | 63.93 | 5.82 |
| Mask and sort a setup | 368.78 | 65.11 | 5.66 |
| Re-mask | 342.17 | 60.06 | 5.70 |
| Match | 342.68 | 61.15 | 5.60 |

### Chunk size

One engine call, milliseconds an element, x86-64.

| Backend | Operation | 8,192 | 51,200 | 204,800 | 524,288 | 1,048,576 |
| --- | --- | --- | --- | --- | --- | --- |
| Native, 6 threads | Mask | 0.0926 | 0.0925 | 0.0925 | - | 0.0925 |
| Native, 6 threads | Re-mask | 0.0862 | 0.0862 | 0.0862 | - | 0.0862 |
| WebAssembly | Mask | 1.1633 | 1.1633 | - | 1.1620 | - |
| WebAssembly | Re-mask | 1.0833 | 1.0834 | - | 1.0829 | - |

Small calls cost at most 0.1 percent. These are engine calls only: the wrapper's per-chunk work is not in them.
A 51,200-element chunk takes about 60 s in WebAssembly and 4.7 s on six native threads.

### Browser rounds at 2^23 a side

Headless Chrome for Testing 160.0.8195.19 on the bench box, identifier-revealing, 1,000 values shared, the partner on the native addon, one run a role.
Both matched the expected overlap with no out-of-memory event.

| Browser's role | Workers | Operation | Wall time | ms an element a worker | Gaps between progress reports |
| --- | --- | --- | --- | --- | --- |
| Starter | 1 | Create the setup | 9,812.7 s | 1.17 | 1,960 to 1,966 s |
| Starter | 1 | Answer the request | 9,146.0 s | 1.09 | 1,826 to 1,834 s |
| Starter | 1 | Whole round | 20,521 s (5 h 42 min) | - | - |
| Joiner | 4 | Create the request | 3,730.1 s | 1.78 | up to 827 s (see below) |
| Joiner | 4 | Match | 9,239.2 s | 1.10 | 1,845 to 1,851 s |
| Joiner | 4 | Whole round | 14,514 s (4 h 2 min) | - | - |

The starter's gaps came within 14 s of the 33-minute (1,980 s) progress timeout then in force.
While creating the request, the later progress reports reached the page in one burst at 4,279 s.
The starter's rounds of 2026-12-27, on four workers and in chunks of 51,200, are in [SINGLE_PASS_CEILING.md](../spec/SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute), "The starter's pooled answer on the P-384 suite". Creating the setup took up to 9,906.5 s there, the slowest step recorded.

### Single-pass, two CLI parties

150,000 records against 5,000 over a local folder, native engine, six threads, 10,540,000 value slots, one run each. Both runs matched 4,999 records.

| File | Time | Larger party, peak RSS | Smaller party, peak RSS |
| --- | --- | --- | --- |
| One-word names | 318.5 s | 1.71 GB | 0.65 GB |
| 19-word last names (fills the declared width) | 911.7 s | 4.81 GB | 1.51 GB |

The wide run is 86.5 s a million slots and 456 bytes a slot.

## Memory
### Engine, bytes an element added by one call

2^20 elements; a match has 524,288 shared. Longer values cost memory only in WebAssembly, where the values are copied into module memory.

| Operation, value bytes | x86-64 glibc | arm64 glibc | arm64 musl | WebAssembly (arm64 host) |
| --- | --- | --- | --- | --- |
| Mask, 8 | 53.2 | 53.4 | 54.0 | 61.1 |
| Mask, 24 | 53.4 | 53.8 | 54.1 | 77.1 |
| Setup, 8 | 57.3 | 57.7 | 57.7 | 65.1 |
| Setup, 24 | 57.2 | 57.3 | 58.0 | 81.1 |
| Re-mask, 8 | 49.1 | 46.9 | 47.9 | 98.1 |
| Re-mask, 24 | 46.4 | 47.0 | 48.4 | 98.1 |
| Match, 8 | 54.3 | 51.5 | 53.0 | 56.8 |
| Match, 24 | 51.3 | 51.8 | 52.7 | 56.8 |

The stress probe counts one call's WebAssembly linear-memory growth differently: creating a setup read 116.0 B/element at 2^20 (x86-64) and 122.5 at 1,677,722 (arm64);
creating a request 63.6 and answering one 107.7 at 1,677,722 (arm64). The 2^20 request and answer probes did not finish.

### CLI process costs

Peak resident set added over a PSI phase sequence, bytes a request element. The joiner's peak is in creating the request, except at 2^23, where the match passed it by 55 MB.

| Run | Host | 2^20 | 2^21 | 2^22 | 2^23 |
| --- | --- | --- | --- | --- | --- |
| Joiner, full round, native | x86-64 | 436.4 | 347.2 | 328.7, 317.7 | - |
| Joiner, full round, native | arm64 | - | - | - | 248.7 |
| Starter, request copied, native | arm64 | 219.8 | 196.7 | - | - |
| Starter, count-only, request copied, native | arm64 | 197.8, 197.0 | 230.8 | 220.6 | - |
| Joiner, full round, WebAssembly | arm64 | 388.2 | - | - | - |
| Starter, WebAssembly, request copied | x86-64 | 205.5 | - | - | - |

Starter answering a 4,000,000-element request handed over to the worker (x86-64, two runs each):

| Own setup | 1,000 | 2^20 | 2^22 |
| --- | --- | --- | --- |
| Bytes added a request element | 191.4, 191.5 | 222.4, 227.7 | 345.5, 341.5 |

Least-squares fits over the x86-64 native runs: the joiner's full round 288.49 B/element plus 142.33 MB (four runs), the starter's setup creation 306.85 plus 73.04 MB (four runs).

Process before any PSI work (arm64 Linux, three runs each): the built CLI waiting for a partner held at most 146,140 kB (149.7 MB), and starting the PSI worker and masking one value added 60.2 to 65.1 MB.

### Browser peaks at 2^23

| Role | Renderer RSS | Engine memory | Page V8 heap | Page ArrayBuffers | Worker heap (of 4,192 MiB) |
| --- | --- | --- | --- | --- | --- |
| Starter | 6.31 GB (after creating the setup) | 707 MB | 518 MB | 4.02 GB | 480 MiB |
| Joiner | 6.57 GB (after creating the request) | 555 MB | 554 MB | 3.47 GB | 394 MiB |

## Limits
Request and frame charges are multiples of the frame's size, beyond the frame itself.

| Limit | Before | After | Measurement behind it |
| --- | --- | --- | --- |
| Masking chunk | at most 5 chunks, no size cap | at most 5 chunks up to 256,000 elements, more past it so that none passes 51,200 | Same rate at every call size (Chunk size) |
| Worker progress timeout | 33 min | 7 min, raised to 9 min on 2026-12-26 and to 10 min on 2026-12-27 | Longest gap 826.7 s over 419,430 elements, 1.971 ms; four times 1.98 ms over 51,200. Raised for gaps of 133.4 s and then 137.0 s in a pooled answer, each counted against one chunk: four times 2.61 ms, then 2.68 ms ([SINGLE_PASS_CEILING.md](../spec/SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute), "How the timeout is sized") |
| WebAssembly masking memory budget | 1,610,612,736 bytes a call | removed | The 51,200 cap keeps every call far below the engine's 2,147,483,648 bytes |
| Browser set ceiling | 8,388,608 | unchanged | Both rounds at 2^23 completed |
| Per-set maximum | 16,777,216 | unchanged | Not run on P-384 |
| CLI round need | 271,000,000 + 1,176 n bytes | 358,000,000 + 307 n | Fits above, plus 214.8 MB process baseline |
| CLI heap ceiling at 2^24 | 19,075 MiB | 5,508,605,312 bytes (5,254 MiB) | The line above |
| Container image heap limit | 19,075 MiB | unchanged | Set by the main thread's input need |
| PSI worker heap | 298,000,000 + 709 n | unchanged | P-256 figure, kept as an upper bound |
| Request handed over, native | 30.1 at the terms check, 7.65 at the frame | 3 | 2.91 (4,000,000 elements, x86-64) |
| Request copied | 31 at the terms check, 8.65 at the frame | 3.5 | 3.48 arm64 2^20, 3.01 at 2^21, 3.20 WebAssembly x86-64 |
| Count-only request copied | 8.65 | 3.8 | 3.03, 3.01 (2^20), 3.71 (2^21), 3.50 (2^22), arm64 |
| Setup copied | 2 | 3.1 | 2.85 to 2.99 native x86-64, 3.01 WebAssembly arm64 |
| Response copied | 2 | 2.2 | 1.84 to 2.15 native x86-64, 1.99 WebAssembly arm64 |
| Single-pass own setup, native (build / beside masking) | 884 / 401 B | 380 / 147 B | Setups of 2^20 and 2^22, x86-64 |
| Single-pass own setup, WebAssembly | 865 / 210 B | unchanged | P-256 figures |
| Single-pass time estimate | 13 s a million slots | 87 s | 911.7 s over 10,540,000 slots |
| Single-pass memory estimate | 1,000 B a slot | unchanged | The P-256 macOS figure; the Linux P-384 run took 456 |

The x86-64 joiner runs are 7 to 98 MB under the new round line. The arm64 joiner at 2^23 is 632 MB under it: a peak of 2,086.6 MB beyond the process, plus the 214.8 MB baseline, against 2,933.3 MB.
At 2^23 the copied setup read 2.99 and the copied response 2.00, under their charges.
Sampled runs on macOS arm64 read a copied 2^20 request at up to 5.02 times its size count-only and 3.80 identifier-revealing, above both charges.

## CLI time for the AWS-LC decision

The plan's trigger is the CLI time for masking 10 million own values and re-masking a partner's 10 million on six threads.

| Step | Rate (package API, x86-64, 6 threads) | Time for 10,000,000 |
| --- | --- | --- |
| Mask | 92.54 us | 925 s |
| Re-mask | 86.18 us | 862 s |
| Both | | 1,787 s, **29.8 minutes** |

On the M1 Max the same sum is 1,240 s, 20.7 minutes.
Both are derived from per-element rates and were not run. They cover engine masking only: no exchange, input preparation, sort or match.
The plan estimated about 30 minutes on BoringSSL batched and about 14 with AWS-LC. AWS-LC was not measured again here.

## Not measured or not explained

Not measured:

- A CLI set over 2^22 other than the one joiner at 2^23, and any run at 2^24.
- A joiner's browser round at 2^23 with the 51,200-element cap, or any browser round in another browser or on a slower CPU.
- A helper worker's own progress gap; 1.971 ms is the page's merged count and a lower bound.
- WebAssembly memory on x86-64 beyond the one probe figure, and the WebAssembly single-pass own setup on P-384.
- A request copied to the worker on x86-64 native, or handed over on WebAssembly.
- Time on musl or Windows, the floors on native arm64, and sort or match time by chunk size.
- Constant-time behaviour, which stays as the plan's [Limits](psi-p384-data-path.md#limits) state it.

Not explained:

- The WebAssembly match's 56.8 bytes against its 53 target. The excess over 53 bytes an element is 1.3 MB at 32,768 and at 131,072 elements and 3.9 MB at 1,048,576, so it is not a fixed cost alone. No limit rests on the 53.
- The growth probe reading more than the engine table for a WebAssembly setup (116 to 122.5 against 65.1).
- The burst of progress reports in the joiner's request creation. Helpers' reports probably waited on the primary worker; this was not traced.
- The WebAssembly CLI starter cost run took about 2 h 46 min against about 19 minutes of masking at the timed rate.
  The box was heavily loaded, which explains much of it, but the CLI's WebAssembly engine was not timed on a quiet box, so a slowness of its own is not ruled out.
