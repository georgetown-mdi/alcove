---
title: "PSI Masking Curve Spike"
---

# PSI masking curve spike: P-384 against P-256

_Status: measured on 2026-12-10; the switch it informed is decided and built, as
[psi-p384-data-path.md](psi-p384-data-path.md) records. It records
the size, time and memory of the PSI engine's masking on P-384 against P-256,
from a spike branch of the engine fork that is never merged. The run and this
record are agent-written, each a proposal until the owner ratifies it. Nothing
here is normative: the masking map Alcove runs is specified in
[PROTOCOL.md](../spec/PROTOCOL.md#the-masking-map). See
[docs/notes/README.md](README.md)._

## What was measured

The engine fork `georgetown-mdi/OpenMinedPSI` has a spike branch,
`spike/curve-p384`, that selects a cipher suite at run time by an integer id.
The existing factories stay on suite 0, so the wire Alcove uses is unchanged.

| Suite | Curve | Hash to the curve |
| ----- | ----- | ----------------- |
| 0 | P-256 | `HashType::SHA256`, the try-and-increment map Alcove uses |
| 1 | P-256 | `SSWU_RO`, RFC 9380 `P256_XMD:SHA-256_SSWU_RO_` (a control for the map's cost) |
| 2 | P-384 | `SSWU_RO`, RFC 9380 `P384_XMD:SHA-384_SSWU_RO_` |

Suite 1 differs from suite 0 only in the map, and suite 2 from suite 1 only in
the curve. Each operation is the one Alcove calls, on a `Raw` setup in the
identifier-revealing mode: `CreateSetupMessage`, `CreateRequest`,
`ProcessRequest` and `GetIntersection`.

Ristretto255 was not measured: it sits at the same roughly 128-bit security
level as P-256, so it does not hedge an advance against that level, and it is
not a NIST-approved group.

## The hash-to-curve finding

- **Today's map is try-and-increment, not an RFC 9380 suite.** Suite 0 draws
  x from a SHA-256 random oracle reduced mod p, and while x^3 + ax + b is not a
  square it hashes x again (`GetPointByHashingToCurveSha256` in the fork's
  `private_join_and_compute/crypto/ec_group.cc`). The number of rounds depends
  on the input, so the map does not run in constant time.
  [PROTOCOL.md](../spec/PROTOCOL.md#the-masking-map) specifies this map step
  by step.
- **SSWU_RO is already in the vendored cipher.** `HashType::SSWU_RO` calls
  BoringSSL's `EC_hash_to_curve_p256_xmd_sha256_sswu` on P-256 and
  `EC_hash_to_curve_p384_xmd_sha384_sswu` on P-384
  (`GetPointByHashingToCurveSswuRo`, same file), with the fixed DST
  `ECCommutativeCipher`. No new dependency is needed for either curve.
- **It passed the RFC vectors on P-384.** The spike's
  `private_set_intersection/cpp/psi_suite_test.cpp` checks the RFC 9380
  `P384_XMD:SHA-384_SSWU_RO_` vectors and the RFC 9497 OPRF(P-384, SHA-384)
  vectors through the suite-2 cipher. It passed on fork CI run 48638593859 on
  Linux x86_64, Linux arm64 and macOS.
- Whether BoringSSL's SSWU and scalar multiplication run in constant time was
  not examined.

## Bytes per suite

From each suite's setup, request and response at 1,000 elements, on both
backends on the bench box; the WebAssembly module and the native addon agree
byte for byte in every count below.

| Suite | Element bytes | First byte | Raw setup bytes an element | Response bytes an element | Key bytes |
| ----- | ------------- | ---------- | -------------------------- | ------------------------- | --------- |
| 0 | 33 | 0x02 or 0x03 | 35.004 | 35 | 32 |
| 1 | 33 | 0x02 or 0x03 | 35.004 | 35 | 32 |
| 2 | 49 | 0x02 or 0x03 | 51.004 | 51 | 48 |

Every element is a SEC 1 compressed point. A request is 2 bytes longer than
its response, its reveal-intersection field.

## Time

### The bench box and its window

- **Host.** Proxmox container CT 105 `alcove-bench`: x86_64, Ubuntu 24.04,
  Node v26.8.2 held, 6 CPUs pinned, 8 GiB.
- **Window.** The owner's quiet window was open for the whole run.
  `alcove-bench-ctl status`, read just before the first timed run and again
  after the last memory run, showed the governor and EPP at `performance`,
  `homelab-daily enabled: 0`, the auto-close timer active, and the other
  bench container (CT 104) stopped.
- **When.** Timings ran 15:48 to 15:59 US Eastern, memory after them.
- **Load.** One-minute load average 0.62 to 1.37 across the WebAssembly
  repetitions, and 1.63 to 6.08 across the native ones, whose own six threads
  account for it.

### Method

- `private_set_intersection/javascript/scripts/curve-bench.mjs` in the fork,
  `time` command.
- N = 5,000 on the WebAssembly module, one thread; N = 100,000 on the native
  addon, which masks across threads. The server holds `element-0` to
  `element-(N-1)`, the client the half-overlapping run starting at N/2, so the
  intersection is N/2, which every round checks.
- One warmup round per suite at N/10, then 7 repetitions. Each repetition runs
  every suite once with fresh keys, in an order rotated by the repetition, and
  logs the load average, the Node version and the fork SHA.
- A ratio is a row's figure over suite 0's in the same repetition. The
  primary result is the ratio; the absolute figures are this host's.

### Results

Microseconds an element, median of 7 (minimum), and the ratio to suite 0,
median (range).

WebAssembly, N = 5,000:

| Operation | Suite 0 | Suite 1 | Suite 2 | Suite 1 / 0 | Suite 2 / 0 |
| --------- | ------- | ------- | ------- | ----------- | ----------- |
| Create a setup | 368.6 (363.2) | 328.0 (321.9) | 1,294.6 (1,276.4) | 0.89 (0.86 to 0.90) | 3.51 (3.43 to 3.60) |
| Create a request | 373.3 (363.2) | 327.2 (322.9) | 1,291.3 (1,280.5) | 0.89 (0.87 to 0.90) | 3.53 (3.42 to 3.56) |
| Answer a request | 304.0 (299.5) | 300.3 (295.6) | 1,215.1 (1,206.6) | 0.99 (0.97 to 1.01) | 4.04 (3.89 to 4.14) |
| Find the intersection | 304.7 (301.7) | 307.4 (301.3) | 1,212.5 (1,199.5) | 1.00 (0.98 to 1.01) | 3.99 (3.95 to 4.08) |

Native addon, N = 100,000:

| Operation | Suite 0 | Suite 1 | Suite 2 | Suite 1 / 0 | Suite 2 / 0 |
| --------- | ------- | ------- | ------- | ----------- | ----------- |
| Create a setup | 18.93 (18.78) | 15.90 (15.70) | 100.78 (100.06) | 0.84 (0.83 to 0.85) | 5.34 (5.25 to 5.37) |
| Create a request | 18.70 (18.57) | 15.66 (15.48) | 100.21 (99.94) | 0.84 (0.82 to 0.85) | 5.37 (5.31 to 5.41) |
| Answer a request | 13.84 (13.70) | 13.84 (13.70) | 94.03 (93.70) | 1.00 (0.98 to 1.02) | 6.79 (6.66 to 6.89) |
| Find the intersection | 14.17 (14.06) | 14.26 (14.11) | 94.28 (94.04) | 1.01 (0.99 to 1.02) | 6.65 (6.56 to 6.72) |

- Only creating a setup and creating a request hash to the curve. On P-256,
  SSWU_RO took 11% less time than try-and-increment on WebAssembly and 16%
  less on native. The two operations that do not hash were unchanged, as a
  control should be.
- P-384 with SSWU_RO took 3.5 to 4.0 times P-256's time on WebAssembly and
  5.3 to 6.8 times on native. On both backends the ratio is highest where
  there is no hashing.

### Context from another host

An earlier survey timed the vendored P-256 engine on an aarch64 Linux
container at a one-minute load of 14 to 16: on WebAssembly at 5,000, 571, 624
and 505 microseconds an element for creating a setup, creating a request and
answering one; on native at 100,000, 26.5, 21.2 and 20.1. It is a different
host, engine build and load, so none of it enters the ratios above.

## Memory

### WebAssembly: linear-memory growth

- **Where.** An Apple M1 Max, Node v26.13.0. A WebAssembly module's memory
  growth does not depend on the host.
- **Module.** A bench-only build of the node module whose JavaScript grows the
  linear memory in 64 KiB steps (`-s MEMORY_GROWTH_LINEAR_STEP=65536`), where
  the shipped module grows it geometrically by up to 96 MiB at once. Its
  WebAssembly binary is byte-identical to the shipped one.
- **Method.** `curve-bench.mjs` `memory` command at N = 2^17 = 131,072, the
  values `v-0` to `v-(N-1)` on both sides, one operation per fresh process.
  The figure is the linear memory after the call less the memory before it,
  over N. The request and the round a call reads were made in an earlier
  process.

Bytes an element, N = 2^17:

| Operation | Suite 0 | Suite 1 | Suite 2 | Suite 2 / 0 |
| --------- | ------- | ------- | ------- | ----------- |
| Create a setup | 236.5 | 236.5 | 313.0 | 1.32 |
| Create a request | 239.5 | 239.5 | 315.5 | 1.32 |
| Answer a request | 347.0 | 347.0 | 455.5 | 1.31 |
| Find the intersection | 324.5 | 324.5 | 442.0 | 1.36 |

### Whether the WebAssembly method validated

- **Against Alcove's figures: no.** The check set beforehand was suite 0
  reproducing `WASM_MASKING_BYTES_PER_ELEMENT` in
  `packages/core/src/psi/psiWasmBudget.ts`, 432, 400 and 544, within 5% at
  2^17. It does not: 236.5, 239.5 and 347.0 are 36% to 45% below. Those
  constants are the largest growth measured at any size up to 3,355,444
  elements, rounded up, and Alcove's own measurements rise with N, for
  creating a setup 272 to 339 at 2^18 and 348 to 421 at 2^20
  ([PROTOCOL.md](../spec/PROTOCOL.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute)).
  A 2^17 run cannot reproduce them.
- **Against Alcove's probe at the same N: yes.** Alcove's own probe,
  `packages/core/test/stress/wasmMaskingGrowth.probe.ts`, run at 2^17 on the
  same Mac over Alcove's vendored engine, and `curve-bench.mjs` over the
  spike's standard module reached the same linear-memory lengths to the byte:
  from 17,039,360 bytes to 50,987,008 for creating a setup or a request, and
  to 73,465,856 for answering one.
- **The linear-step figure falls inside the shipped module's range.** On the
  standard module each call's need lies between the memory before its last
  growth and the memory after it. Suite 0's linear-step figure is inside that
  range for every operation: 236.5 in 194 to 259 for a setup, 239.5 in 194 to
  259 for a request, 347.0 in 337 to 430.5 for an answer, 324.5 in 259 to 337
  for finding the intersection.
- **So** the per-element figures and the suite-2 ratios hold at 2^17. Figures
  at the sizes Alcove's budget is sized for, 2^20 and above, were not
  measured.

### Native: peak RSS

- **Where.** The bench box, in the same window, after the timings.
- **Method.** `curve-bench.mjs` `memory` command on the native addon at
  N = 2^20 = 1,048,576, one operation per fresh process. The figure is the
  process's peak RSS less its RSS just before the call, after the addon, the
  inputs and any round read from disk were loaded, over N.

Bytes an element, N = 2^20:

| Operation | Suite 0 | Suite 1 | Suite 2 | Suite 2 / 0 |
| --------- | ------- | ------- | ------- | ----------- |
| Create a setup | 285.4 | 285.1 | 330.6 | 1.16 |
| Create a request | 235.1 | 235.4 | 283.1 | 1.20 |
| Answer a request | 362.9 | 362.8 | 426.9 | 1.18 |
| Find the intersection | 550.8 | 552.0 | 630.1 | 1.14 |

The memory runs ended at 16:14 US Eastern with the window still open, at a
one-minute load of 5.60 from their own threads.

## What a P-384 adoption would change in Alcove

Each item read in Alcove's source on the branch this note landed on.

- **Element length.** `PSI_ELEMENT_BYTES`, 33
  (`packages/core/src/connection/psiElementScan.ts`): the element scan refuses
  any element of another length, so it would be 49. The count-only response
  check in `packages/core/src/psi/countOnlyPermutation.ts` reads elements at
  this length.
- **Encoded element.** `PSI_ENCODED_ELEMENT_BYTES`, `PSI_ELEMENT_BYTES + 2`
  (`packages/core/src/connection/webrtcOutboundBound.ts`): 35 to 51, matching
  the measured response. The set-part sizing in
  `packages/core/src/psi/psiSetParts.ts` and the single-pass sizing in
  `packages/core/src/psi/singlePassSizing.ts` follow from it.
- **Single-pass set ceiling.** `MAX_SINGLE_PASS_SET_ELEMENTS`
  (`packages/core/src/connection/frameSize.ts`), derived from the encoded
  element: 122,713,351 to 84,215,044.
- **WebAssembly memory budget.** `WASM_MASKING_BYTES_PER_ELEMENT`
  (`packages/core/src/psi/psiWasmBudget.ts`), measured on P-256. P-384 grew
  1.31 to 1.36 times as much at 2^17; the constants would be measured afresh
  by `wasmMaskingGrowth.stress.test.ts`.
- **Browser set ceiling.** `BROWSER_PSI_SET_MAX_ELEMENTS`, 8,388,608
  (`frameSize.ts`), a measured ceiling its own comment says to change only
  from a fresh measurement in both roles.
- **Worker progress timeout.** `BROWSER_PSI_SHARD_PROGRESS_TIMEOUT_MS`, 33
  minutes (`apps/web/src/psi/workers/psiShardPolicy.ts`), sized from a
  per-element gap measured on P-256; P-384 took 3.5 to 4.0 times as long an
  element on WebAssembly.
- **Key length.** The engine writes a P-384 key as 48 bytes, where the spec
  states 32. No Alcove constant holds the key's length: `copySecretKey` in
  `packages/core/src/psi/psiEngine.ts` passes the engine's bytes through.
- **Vectors and spec.** `packages/core/test/vectors/psi-engine-wire-vectors.json`
  names its curve as NIST P-256, and
  `packages/core/test/psi/psiMaskingKnownAnswer.test.ts` recomputes the P-256
  map. [PROTOCOL.md](../spec/PROTOCOL.md#the-masking-map) specifies the curve,
  the map and the 33-byte element, and the 33- and 35-byte figures recur in
  PROTOCOL.md, TRANSPORT_BOUNDS.md, FILE_SYNC_MEMORY.md and
  WEBRTC_TRANSPORT.md.

## Build provenance

- **Fork.** Branch `spike/curve-p384`, draft pull request
  georgetown-mdi/OpenMinedPSI#32 ("Spike, do not merge: P-384 masking
  suite"), head `7dca9a858b5f131f1b57eb18a27ac764e13c8bcb`. Fork CI run
  48638593859 passed on it. The harness is one further commit on the branch,
  `d22f25e`, adding only `curve-bench.mjs` and the
  bench-only module target; the bench box ran it before a formatting pass
  that rewrapped one line.
- **Native addon.** The `prebuild-linux-x64-glibc` artifact,
  `linux-x64/node.napi.glibc.node`, of fork run 48639601383, the
  `Native prebuilds` workflow dispatched on the head above.
- **WebAssembly module.** The raw node module built from the head above with
  `--config=wasm -c opt`, emscripten 4.0.10. Its WebAssembly binary is
  byte-identical (SHA-256 `109fea2c21b85f631ce248bf3753c74bec8fd500562c5e2753179b83b5ff32eb`)
  to the one in run 48639601383's `bundle-dist` artifact, whose module exposes
  only the wrapper API and not the suite factories.
- **Alcove's engine.** The vendored engine Alcove's probe ran on above is
  `@openmined/psi.js` 2.0.6-alcove.3.
