---
title: "The P-384 PSI Data Path"
---

# The P-384 PSI data path: measured profile, plan and decisions

_Status: decided on 2026-12-11; stages F1 to F7 and A1 to A6 built.
The maintainer's seven rulings of 2026-12-11 are the decisions ([Decisions](#decisions)); all thirteen stages ([Build stages](#build-stages)) are built, and A5's measurements are in [psi-p384-engine-results.md](psi-p384-engine-results.md).
The measurements, the plan and this record are agent-written.
Nothing here is normative: the masking Alcove runs is specified in [PROTOCOL.md](../spec/PROTOCOL.md#the-masking-map), and each stage that changes it changes the spec.
It follows the curve measurement in [psi-masking-curve-spike.md](psi-masking-curve-spike.md).
See [docs/notes/README.md](README.md)._

Alcove masks each linkage value by hashing it to a point on an elliptic curve and multiplying the point by a secret scalar that lives for one exchange ([PROTOCOL.md, PSI base function](../spec/PROTOCOL.md#psi-base-function)).
The engine that does it is the project's own build of OpenMined PSI, imported from its fork `georgetown-mdi/OpenMinedPSI` into this repository under `engine/`, built and released here, and vendored as `@openmined/psi.js`: a WebAssembly module in the browser and a native N-API addon in the CLI ([THIRD_PARTY_CODE.md](../spec/THIRD_PARTY_CODE.md#the-vendored-openminedpsijs-addon)).
On 2026-12-10 the maintainer decided that P-384 masking ships and that the engine's data path is rebuilt in the fork, not patched to accept a second curve: "If we're going to pull in the Google code and vendor it ourselves for this work, we can own the whole pipeline and do it right."
This note records where the engine's memory and time go today, the plan for the rebuild, and the decisions it rests on.

Two names recur:

- **P-256 today**: the vendored engine, P-256 with its try-and-increment map ([PROTOCOL.md, The masking map](../spec/PROTOCOL.md#the-masking-map)).
- **P-384**: P-384 with the RFC 9380 map `P384_XMD:SHA-384_SSWU_RO_`, as the curve spike built it.

The four engine operations are named as Alcove uses them: create a setup, create a request, answer a request (re-mask the partner's points), and find the intersection.

## Measured profile

### Memory: the overhead is copies and allocator cost, not the curve

**WebAssembly method.**

- An instrumented build of the spike's bench module, whose JavaScript grows linear memory in 64 KiB steps so the growth is measured to the step.
- A tracking allocator in front of emmalloc records each block's requested size, its emmalloc region and an owner tag set at each data-path step.
  The tags compile to nothing without the instrument's flag, and the shipped targets built from the same commit are byte-identical to the uninstrumented ones.
- At every memory growth the instrument snapshots the live blocks, so the snapshot at the last growth is the heap at its high-water mark.
  One operation per process.
- Validation: the uninstrumented growth predicted from the traced heap need matched the measured growth within 2 percent (0.1 to 0.8 percent) at N = 2^17 and 2^20.

**Native method.**

- The fork's linux-arm64 glibc prebuild in an arm64 Linux container: glibc 2.36 ptmalloc2, Node v26.13.0, the engine pinned to six threads to match the bench box below.
  The figure is peak RSS less RSS before the call, one operation per process, at N = 2^20.
- heaptrack 1.4.0 attributes the bytes live at the heap peak by backtrace.
  The backtraces are named on a symbol build from the same commit, whose heap peak matches the prebuild's to 0.01 bytes an element.
- Against the bench box's x86_64 figures for P-256 today, the arm64 run agrees within 0.3 percent on creating a setup, creating a request and answering a request.

The inputs are the values `v-0` to `v-(N-1)`, 3 to 9 characters, and the two sets are equal.

Bytes an element at each operation's peak, P-256 today / P-384:

| Operation | The output alone | WebAssembly (heap need) | Native (peak RSS added, 2^20) |
| --- | --- | --- | --- |
| Create a setup | 35 / 51 | 364.6 / 440.9 | 285.3 / 323.4 |
| Create a request | 35 / 51 | 367.5 / 443.2 | 235.7 / 275.6 |
| Answer a request | 35 / 51 | 474.8 / 583.5 | 363.3 / 426.8 |
| Find the intersection (unstreamed) | 4 / 4 | 452.5 / 569.9 | 584.6 / 679.5 |

The output alone is the least a call that reads its input in place must add: the serialized set at 35 or 51 bytes an element (a 33- or 49-byte compressed point plus a 2-byte protobuf field header), or 4-byte indices for the intersection.

Where the bytes go:

- **WebAssembly.**
  Three extra copies of the result message made by the bindings: 168 / 216.
  The allocator's 8-byte block headers and 16-byte alignment: 75 to 117.
  The protobuf messages the engine builds or parses, each element a heap block for the point, a string object and a pointer slot: 56 to 152.
  The serialized bytes: 35 / 51.
- **Native.**
  Vectors of per-point strings, one to four copies: 72 to 360.
  Protobuf messages: 80 to 208.
  glibc's chunk overhead: 40 to 112.
  On a setup, freed points kept in the worker threads' allocator arenas: 53 / 67, supported by runs with one arena that drop by about that much.
- **The curve itself adds 16 bytes a point.**
  Every other byte above is the per-element string, protobuf and copy pipeline, on either curve.
- **The heap need does not grow with the set size** on either backend.
  The figures in [SINGLE_PASS_CEILING.md](../spec/SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute) that rise from 2^18 to 2^20 elements are a fixed 16.58 MB of initial module memory spread over more elements.

Not measured:

- The CLI's musl build and its allocator.
- The engine's streamed match (`createMatch`), which Alcove runs in place of the unstreamed intersection call profiled above.
- Alcove's own JavaScript protobuf objects when it reads a request, about 211 bytes an entry ([SINGLE_PASS_CEILING.md](../spec/SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute)).
- Long values.
  Every input fit inline in its string object; a value over 10 characters on wasm32 or 22 on native adds a heap block an element to each input copy.

### Time: 97 to 100 percent is curve arithmetic

**The bench box.**
A Proxmox container on an Intel Core i3-14100: x86_64, 6 CPUs pinned, Ubuntu 24.04, Node v26.8.2, gcc 13.3.0.
Every run was in the maintainer's quiet window: governor and EPP at `performance`, scheduled jobs off and the other bench container stopped, read before the first timed run and after the last.

**The harness.**
The fork's branch `spike/data-path-time` at [`c2e541864ccc1afef73bcf99d0101ef1fedd0f83`](https://github.com/georgetown-mdi/OpenMinedPSI/tree/c2e541864ccc1afef73bcf99d0101ef1fedd0f83), built on the curve spike.
It adds stage timers that tile each engine call from entry to return, a primitive bench over the same BoringSSL build the engine links, and `data-path-bench.mjs` beside the spike's `curve-bench.mjs` in `private_set_intersection/javascript/scripts/`.
The native addon is the `prebuild-linux-x64-glibc` artifact of fork CI run 48718351083 on that commit; the WebAssembly bench module is built from it with `--config=wasm -c opt`.
The spike's uninstrumented module (`d22f25e`) is timed beside it to check what the timers cost.

```sh
S=c2e541864ccc1afef73bcf99d0101ef1fedd0f83
A=addon/linux-x64/node.napi.glibc.node
W=psi_wasm_node_bench.js
node --expose-gc data-path-bench.mjs verify $W $A 4000
node data-path-bench.mjs primitives native $A 4096 15 256 $S > prim-native.jsonl
node data-path-bench.mjs primitives wasm $W 1024 15 256 $S > prim-wasm.jsonl
node --expose-gc data-path-bench.mjs profile wasm $W 5000 7 $S > prof-wasm.jsonl
node --expose-gc data-path-bench.mjs profile native $A 20000 7 $S > prof-native.jsonl
node --expose-gc curve-bench.mjs time native $A 100000 7 $S > time-native.jsonl
node --expose-gc curve-bench.mjs time wasm $W 5000 7 $S > time-wasm.jsonl
node --expose-gc curve-bench.mjs time wasm psi_wasm_node_base_d22f25e.js 5000 7 d22f25e > time-wasm-base.jsonl
node data-path-bench.mjs summarize prof-wasm.jsonl prof-native.jsonl
node curve-bench.mjs summarize time-native.jsonl time-wasm.jsonl time-wasm-base.jsonl
```

**Method.**

- The profile runs one thread, 7 repetitions, at N = 5,000 on WebAssembly and 20,000 on native, each with a paired timers-off pass over the same inputs.
  Figures are medians in microseconds an element.
- The floor is the sum of the three curve primitives each element needs, timed alone in rounds of 256 points: hash to the curve, multiply by the key and encode the result for creating a setup or a request; decode, multiply and encode for answering a request or finding the intersection.
- The batched floor replaces the one-at-a-time encode with BoringSSL's batched Jacobian-to-affine conversion, one shared inversion over 256 points, then compression.
  It exists only on P-384: the library's P-256 methods have no batched conversion, on either backend.
- The threaded run is the native addon on all six threads at N = 100,000.

**Gates.**
The verify step gave the same setup, request, response and intersection bytes on the WebAssembly module with timers off and on and on the native addon threaded, one-thread and profiled.
The stage timers left 0.0 percent of any call unattributed, and timers on over timers off was 0.995 to 1.005.

Microseconds an element, one thread:

| Operation | Backend | P-256 today | P-256 floor | P-384 measured | P-384 floor | P-384 batched floor | Above the floor |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Create a setup or a request | WebAssembly | 350.7 | 348.7 | 1,251.1 | 1,235.2 | 1,162.2 | 0.6% to 1.3% |
| Answer or find the intersection | WebAssembly | 290.1 | 284.6 | 1,174.1 | 1,156.7 | 1,083.8 | 1.5% to 2.6% |
| Create a setup or a request | Native | 61.37 | 60.39 | 293.7 | 294.1 | 276.7 | at most 1.6% |
| Answer or find the intersection | Native | 45.09 | 44.25 | 274.6 | 274.7 | 257.3 | at most 2.7% |

- **The data path costs almost no time.**
  Every stage that is not curve arithmetic sums to under 0.6 microseconds an element on native and under 7 on WebAssembly, where the largest is the byte-by-byte copy of the input through the binding.
- **So the rebuild cannot make P-384 faster by itself.**
  It removes memory; speed is set by the curve library.
  The one gain inside the library is the batched conversion: 5.9 percent of the floor on creating a setup or a request and 6.3 percent on answering or finding the intersection, on both backends.
- On native P-384 the floor exceeds the measured time by up to 0.2 percent: the engine's multiply ran slightly below the primitive's in the same window.

P-384 over P-256 today, by operation:

| Backend | Floor | One thread | Six threads (native) or the time run (WebAssembly) |
| --- | --- | --- | --- |
| WebAssembly | 3.54 to 4.06 | 3.56 to 4.05 | 3.57 to 4.06 |
| Native | 4.87 to 6.21 | 4.79 to 6.09 | 5.26 to 6.86 |

The ratio is highest where there is no hashing: P-384's multiply is 4.19 times P-256's on WebAssembly and 6.93 times on native, its hash about 1.7 times today's try-and-increment map.
Native P-256 scales 3.29 to 3.37 times on six threads and P-384 2.98 to 3.00 times, which is why the six-thread ratio is above the one-thread one.

### The floor depends on the library, on native only

One C++ harness, public API only, built against BoringSSL 0.20250514.0 (the version the fork pins) and AWS-LC 5.16.0.
WebAssembly builds use emscripten 4.0.10 at `-O3` with `OPENSSL_NO_ASM`, run under Node on the bench box; native builds use gcc 13.3.0 at `-O3` with assembly on.
Each operation runs over the same 256 points and scalars, derived from a counter, in rounds of at least 0.25 seconds, 11 timed.
All eight builds produced the same digest over the 256 multiplied points and over the 256 hashed points, per curve.

P-384, microseconds a call, one thread:

| Primitive | Native BoringSSL | Native AWS-LC | WebAssembly BoringSSL | WebAssembly AWS-LC |
| --- | --- | --- | --- | --- |
| Hash to the curve | 38.94 | 38.70 | 161.7 | 162.6 |
| Decode a point | 19.68 | 19.69 | 83.06 | 81.63 |
| Multiply | 233.8 | 96.71 | 1,000.9 | 1,004.2 |
| Encode | 17.85 | 1.678 | 74.94 | 64.63 |

- BoringSSL runs P-384 on its generic big-number Montgomery code on both backends.
  AWS-LC has P-384 field code of its own: s2n-bignum assembly on native x86_64, fiat-crypto in WebAssembly.
  On native that is 2.4 times faster at the multiply; in WebAssembly the two tie.
- `bssl speed` built from the same two commits agrees with the harness within 2 percent on its ECDH and hash-to-curve rows.
- AWS-LC's default WebAssembly entropy source aborted at its first random call; the timed build used operating-system entropy and ran under Node only, never in a browser.

Limits of the time measurement: native timings on arm64, macOS and Windows were not taken; the six-thread figures are totals, not floors; and neither library's constant-time behavior on these paths was measured.

## The plan

### Engine API

The rebuilt core exposes five operations and nothing else.
Elements travel as one packed buffer of fixed-width points, 49 bytes each, never as per-element strings or protobuf messages.

| Operation | Input | Output |
| --- | --- | --- |
| Make or load a key | nothing, or 48 key bytes | a key handle; a key outside 1 to n-1 is refused. The bytes are exported only on request, for the worker shards |
| Mask values | the key; the values as one buffer of UTF-8 bytes plus N+1 32-bit offsets | N points in input order, one buffer of 49 x N bytes |
| Sort a masked set | a buffer of N points | the same buffer in ascending byte order, plus the permutation as N 32-bit indices; no key. This is what makes a setup |
| Re-mask points | the key; a buffer of N points | N points in input order. An input that is not a canonical compressed point on the curve is refused |
| Match (streamed) | the key; the partner's setup in pieces cut at any byte, then an end mark; then the response in pieces | the matched (response index, setup index) pairs as two 32-bit arrays, and the counts. The setup must be strictly ascending, checked as pieces arrive; each response point is unmasked once and found by binary search |

- **Threading.**
  On native, mask, re-mask and the match's unmasking split the element range across the machine's threads.
  Each thread has its own cipher context and writes its own slice of the one output buffer, so no thread allocates results.
  Calls stay synchronous; Alcove already runs them off its main thread.
  In WebAssembly a module runs one thread, and Alcove's existing worker shards split the range and join the buffers.
- **Allocation failure.**
  A failed allocation in the core or the addon's own code is reported as `RESOURCE_EXHAUSTED`, and one in node-addon-api's wrapper code as a JavaScript error; the process continues.
  An allocation the curve library makes internally, in a masking thread, is reported as the operation's own refusal (`INVALID_ARGUMENT` for a re-mask point, `INTERNAL` for hashing a value), not as exhaustion.
  In the WebAssembly module, an allocation the curve library fails is reported as `RESOURCE_EXHAUSTED`, as `INTERNAL`, or as the operation's own refusal (`INVALID_ARGUMENT` for a re-mask point), and leaves the module usable.
  The module links with exception catching disabled, so a failed C++ allocation that throws, in the core's own code or the module's binding, aborts the module: the package reports it as an error that marks the engine stopped, and the caller loads a new module.
  A buffer whose data the module cannot allocate is a refusal that leaves the module usable.
  A failed allocation of the fixed-size bookkeeping beside the data stops the engine like a throwing allocation inside an operation.
- **Batches and progress.**
  The core works through a call in fixed batches of 256 elements and publishes the processed count after each, in the 32-bit progress slot Alcove reads today.
  Batch scratch is fixed per thread, not per element.
- **Batched affine conversion.**
  After each batch's 256 multiplications the core converts the products to affine with one shared field inversion, BoringSSL's internal `jacobian_to_affine_batch`, then compresses each.
  The library keeps that conversion internal, so a patch, `engine/patches/boringssl_point2oct_batch.patch` (stage F3), exposes it through one added public function, `EC_POINT_point2oct_batch`, which converts and compresses a batch of points.
  Its output must be byte-identical to the one-at-a-time encode, which stays in the tests as the reference.
- **Inputs in place.**
  The native addon reads the caller's buffers where they are.
  The WebAssembly binding gives the caller a writable view of module memory to fill, in place of today's byte-by-byte copy.
- **One suite.**
  Every operation takes the suite as a parameter, and the core has one suite, P-384.
- **Curve arithmetic stays in BoringSSL**, the library and version the engine pins today with its one thread-teardown patch.
  The core calls its public functions: hash to the curve, decode, multiply, encode and random scalar, plus the one function stage F3's patch adds.

Removed from the fork:

- The Golomb-coded and Bloom-filter setups and their false-positive parameters, the unstreamed intersection calls, and the size-only mode that sorts a response.
  Alcove asks for the matched identifiers in both of its modes (`packages/psi/src/psiEngine.ts`).
- The protobuf messages, the C++ protobuf runtime and the JavaScript `google-protobuf` dependency.
- The vendored Private Join and Compute cipher files with the try-and-increment map.
- The C, Go, Python and Rust bindings, their toolchains and CI jobs, and with them most of the fork's Bazel module file.

### Hash to the curve and known-answer coverage

The P-384 map, which the curve spike measured and which passed the RFC vectors on fork CI run 48638593859:

1. m is the UTF-8 encoding of the linkage value, as today.
2. H = hash_to_curve(m) under RFC 9380 suite `P384_XMD:SHA-384_SSWU_RO_`: two field elements from `expand_message_xmd` over SHA-384, the simplified SWU map on each, and their sum.
3. The domain separation tag is `ALCOVE-PSI-V02-with-P384_XMD:SHA-384_SSWU_RO_`.
   A later protocol version that leaves the masking unchanged keeps the tag.
4. The masked element is k x H as a 49-byte SEC 1 compressed point.
   The key k is a random scalar in 1 to n-1, written as 48 big-endian bytes.
   Re-masking decodes a point and multiplies it by k.

Unlike today's try-and-increment map, this one takes a fixed number of steps for every input.

Known-answer coverage is independent of the engine and runs on both backends.
At the time of writing a known-answer test, since replaced by `packages/psi/test/psiP384MaskingKnownAnswer.test.ts`, recomputes the P-256 map with Node's `crypto` and BigInt arithmetic and checks the engine against it on the WebAssembly module and the native addon.
For P-384:

- The test implements the RFC 9380 map in TypeScript and first checks it against the RFC 9380 Appendix J.2.1 vectors, so the reference is proven before the engine is compared with it.
- It then recomputes H under Alcove's tag, multiplies by fixed keys with Node's `secp384r1` ECDH (present in Node v26.13.0) and the existing BigInt step for the y parity, and compares the engine's masked, re-masked and unmasked points on both backends.
- `packages/testkit/vectors/psi-engine-wire-vectors.json` gains the suite's setup, request and response bytes, permutation and association table, byte-identical on both backends, under the existing protocol-version check (`npm run check:protocol-version-bump`).
- Refusals are pinned: a point of the wrong length, an x not on the curve, and a P-256 point given to the P-384 suite.
- In `engine/`, the core's C++ tests check the RFC 9380 J.2.1 vectors and the RFC 9497 OPRF(P-384, SHA-384) vectors.
- A suite's test lives exactly as long as the suite ships.

### Wire format and versioning

**The protocol version names the suite.**
Version 1 is P-256 today and version 2 is P-384.
Every build already lists its protocol versions in the version hello of the key exchange ([KEY_EXCHANGE.md](../spec/KEY_EXCHANGE.md#p-256-authenticated-key-exchange), **The version hello**), and in the rendezvous hello of a run with no key exchange, and selects the highest both parties have (`packages/connection/src/versionHello.ts`).

- A build released before the change already refuses a partner offering only version 2, at the first key-exchange message, with "the partner is running an Alcove version this one cannot exchange with; the party on the older version must update", and records that it is the older side.
  Its web application names the older side; its CLI and console do not, which stage A3 fixes on the new build.
- Nothing new is added to any message.
- The bump comes before 1.0.0, so the rule that the wire format takes no version bump until 1.0.0 changes with it: in [FAN_OUT_MATCHING.md, Wire-format deltas](../spec/FAN_OUT_MATCHING.md#wire-format-deltas-existing-frames-only-and-no-version-bump), in [RELEASES.md](../RELEASES.md) (the wire format's pre-release footing), and in [TERMS_EXCHANGE.md, Protocol-version reconcile at the terms exchange](../spec/TERMS_EXCHANGE.md#protocol-version-reconcile-at-the-terms-exchange) (stage A4).
- The protocol version is a counter separate from the product version: post-quantum PSI at Alcove 2.0.0 would be a later protocol version, and each connection, so each arm of a future multiparty exchange, negotiates its own.

**What the sets contain at version 2.**
A setup, a request and a response are each N points of 49 bytes, concatenated, and nothing else:

| Set | Version 1 | Version 2 |
| --- | --- | --- |
| Setup | protobuf: 35 bytes an element plus up to 6 of framing | 49 x N bytes, ascending |
| Request | protobuf: a 2-byte reveal flag plus 35 an element | 49 x N bytes, in the sender's order |
| Response | protobuf: 35 an element | 49 x N bytes, in the request's order |

- The element count is the set's byte length over 49; a length that is not a multiple of 49 is refused.
  The length already travels in Alcove's part header and reply lengths.
- The reveal flag is dropped: both of Alcove's modes set it, and the agreed terms fix the mode.
- The framing is specified in [PROTOCOL.md](../spec/PROTOCOL.md) and implemented in `packages/psi`; the engine defines no wire format.
  The protobuf scanner Alcove wrote to bound the engine's format from outside (`packages/connection/src/psiElementScan.ts`) becomes a length check.
- Constants that follow, each derived as today: the element and the encoded element are 49 bytes, the set framing 0, and the single-pass set ceiling is the count a 32-bit length allows at 49 bytes, 87,652,393.

### Migration

P-384 lands before 0.9.0 final as a flag day, and 0.9.0 final and 1.0.0 wait for it.

- **Why before 1.0.0.**
  From 1.0.0 a build keeps every wire version until a major release retires it, so P-256 shipped in 1.0.0 would stay negotiable, built and reviewed until 2.0.0.
  Below 1.0.0, releases have no compatibility promise and partners upgrade together ([RELEASES.md, Compatibility policy](../RELEASES.md#compatibility-policy)).
  Two prereleases that mask on P-256, 0.9.0-beta.1 and 0.9.0-beta.2, are published.
- **What a mixed pair does.**
  Both parties refuse at the first key-exchange message, before any linkage data moves, each with the update message above.
  Key-exchange shares can already have moved: the initiator's first message includes them.
  A run with no key exchange refuses at its rendezvous hello the same way.
  A released build cannot be changed, so its CLI and console keep their present copy; the new build names the older side on every surface.
- **Who has to act.**
  The hosted web application updates itself on deploy.
  A CLI or console party pulls the new image.
  A saved recurring exchange fails with the update message until both sides are current, then runs.
  No stored record, key file or `alcove.yaml` changes, because the masking key exists only in memory for one exchange.
- **What the engine keeps.**
  One suite.
  The P-256 map, the vendored cipher files and the protobuf framing are deleted, not maintained beside the new path.

### Targets

Each target is a measured floor plus a stated allowance.
v is the average UTF-8 length of an input value, about 8 in the bench data.

**Memory, P-384, bytes an element a call adds at its peak.**
The floor is the packed input and output, with 49-byte points in place of 51 serialized.
The allowance is named buffers only: 4 bytes an element of offsets for the values, 4 for a setup's permutation, one working copy of the points for a setup's sort, and a fixed per-thread batch that does not scale with N.
A measured figure passes at or below its target plus 5 percent, the bound the memory attribution was held to.

| Operation | Target | At v = 8 | WebAssembly today, P-256 / P-384 | Native today, P-256 / P-384 |
| --- | --- | --- | --- | --- |
| Mask a request, WebAssembly (values written into module memory) | v + 4 + 49 | 61 | 367.5 / 443.2 | - |
| Mask a request, native (values read in place) | 4 + 49 | 53 | - | 235.7 / 275.6 |
| Mask and sort a setup, WebAssembly | v + 4 + 49 + 4 + 49 | 114 | 364.6 / 440.9 | - |
| Mask and sort a setup, native | 4 + 49 + 4 + 49 | 106 | - | 285.3 / 323.4 |
| Re-mask, WebAssembly (input copied into module memory) | 49 + 49 | 98 | 474.8 / 583.5 | - |
| Re-mask, native (input read in place) | 49 | 49 | - | 363.3 / 426.8 |
| Match | 49 a setup element kept, 8 a matched pair | - | not measured (streamed) | not measured (streamed) |

So P-384 after the rebuild is to use less than half the memory P-256 uses today on every operation measured: 13 to 37 percent at v = 8.
The 49-byte output the caller keeps in JavaScript is beside these figures, as today's 35 is.

**Speed, P-384 on BoringSSL, one thread, microseconds an element.**
The floor is the library's primitives summed; once stage F3 lands it is the batched floor.
The allowance is today's worst measured share above the floor, 2.7 percent: the rebuilt engine's time above the floor, measured in the same run, is at most that.

| Operation | Backend | P-256 today | P-384 floor | P-384 batched floor | Batched over P-256 today |
| --- | --- | --- | --- | --- | --- |
| Mask | WebAssembly | 350.7 | 1,235.2 | 1,162.2 | 3.3 |
| Re-mask or unmask | WebAssembly | 290.1 | 1,156.7 | 1,083.8 | 3.7 |
| Mask | Native | 61.37 | 294.1 | 276.7 | 4.5 |
| Re-mask or unmask | Native | 45.09 | 274.7 | 257.3 | 5.7 |

- **Native threads.** The six-thread speedup on the bench box is at least today's P-384 speedup, 2.98.
- **A CLI example.**
  A CLI party masking its own 10 million values and re-masking its partner's 10 million on six threads takes about 5 minutes on P-256 today, about 32 minutes on P-384 unbatched, and about 30 with the batched conversion.
  These are derived from the measured threaded rates and the one-thread batched gain, not run.
- **No target makes P-384 as fast as P-256.**
  With the batched conversion P-384 stays 3.3 to 3.7 times P-256 today in the browser and 4.5 to 5.7 times on native at one thread.
  The limits Alcove sized on P-256 time are measured again (stage A5), not assumed.

### Build stages

Each stage is one pull request: F1 in the fork, and every other stage in Alcove, F2 to F7 under `engine/`.
Every engine stage takes the project's full review, review rounds plus a security panel, and the maintainer's approval ([CONTRIBUTING.md, Dependency Policy](../../CONTRIBUTING.md#dependency-policy)).
Every stage lands before 0.9.0 final.
The attested tarball is built by Alcove's release flow, `psi_engine_release.yaml`, whose first release was `engine-v2.0.6-alcove.5`.
An `engine/` change reaches the shipped tarball only when a release holding it is vendored; F7 is the stage that publishes the rebuilt engine.

| # | Stage | Repository | Delivers | After |
| --- | --- | --- | --- | --- |
| F1 | Reduce the fork to the engine and its JavaScript bindings | Fork | Deletes the C, Go, Python and Rust bindings, the Golomb and Bloom-filter setups, and their toolchains, CI jobs and pin rows; removes the root `grpc` dependency from the Bazel module file. The wire vectors stay byte-identical. Ends the fork's tracking of upstream OpenMined PSI | none |
| A1 | Add an independent P-384 known answer | Alcove | The TypeScript reference for the map, checked against the RFC 9380 vectors; the expected masked, re-masked and unmasked points under Alcove's tag as a vectors file. Test code only | none |
| F2 | Add the packed masking core | Alcove, `engine/` | The suite table, keys, mask, sort and re-mask over packed buffers through BoringSSL's public functions, threaded on native, in 256-element batches with progress; C++ tests on the RFC 9380 and RFC 9497 vectors and A1's file | F1, A1 |
| F3 | Batch the affine conversion through a BoringSSL patch | Alcove, `engine/` | A patch to the vendored BoringSSL exposing the P-384 method's batched Jacobian-to-affine conversion through one public function, used in the mask and re-mask batches. A C++ test comparing the batched output with the one-at-a-time encode, byte for byte, over the RFC and A1 inputs and random batches including a short final batch, on both backends. A step in the engine's BoringSSL upgrade checklist: the patch applies unchanged and that test passes, or the upgrade stops. Security review of the patch as code running on masked points: that the inversion and the per-point steps take the same time for every input, that a point at infinity cannot reach a batch or is refused, and that no batch state outlives the call. The engine's batched floor measured on both backends | F2 |
| F4 | Add the packed streamed match | Alcove, `engine/` | The match over fixed-width points: setup pieces, the ascending check, unmasking with F3's batched conversion, binary search, the pairs | F3 |
| F5 | Bind the core in the native addon | Alcove, `engine/` | The five operations over caller buffers in N-API; the load and teardown tests | F4 |
| F6 | Bind the core in WebAssembly and the TypeScript package | Alcove, `engine/` | The WebAssembly binding with the writable input view; the package's typed API over both backends | F4 |
| F7 | Remove the old data path and release the engine | Alcove, `engine/` | Deletes the protobuf messages and runtime, the old bindings and wrapper classes, and the vendored cipher files; reports the WebAssembly module size; publishes the attested tarball | F5, F6 |
| A2 | Make element size and set framing properties of the masking suite | Alcove | A refactor with no wire change: the 33- and 35-byte constants, the set bounds and the element scan read from one suite description. Vectors byte-identical | none |
| A3 | Name the older side in the version-mismatch copy | Alcove | No wire change. The CLI names which side is older and, on the older side, says to pull the latest image, in place of "contact your partner" (`apps/cli/src/util/exit.ts`). The console passes on the older-side field from the CLI and shows its existing pull-image copy, in place of "Your partner refused this exchange". A newer web party is told that a CLI or console partner updates by pulling the image. The core message reads plainly on a terminal and names the side. The file-sync refusal reaches the same CLI and console copy | none |
| A4 | Switch the masking to P-384 on the rebuilt engine | Alcove | Vendors F7's tarball; moves the engine call sites, the chunk and shard joins and the count-only path to packed buffers; version 2 and its framing, with the no-bump rule's text changed to admit it in `docs/spec/FAN_OUT_MATCHING.md`, `docs/RELEASES.md` and `docs/spec/PROTOCOL.md`; the engine checked against A1 on both backends; the released image run against the new build in both hello orders and on a run with no key exchange, with A3's copy checked on the new side; PROTOCOL.md, COMPLIANCE_CRYPTOGRAPHY.md and the changelog for the suite | F7, A1, A2, A3 |
| A5 | Measure the rebuilt engine and size the limits again | Alcove | The targets above measured on the bench box in the quiet window; the WebAssembly memory growth, the browser set ceiling, the worker progress timeout and the worst-case memory and time figures measured again; native arm64 timed; a [results note](psi-p384-engine-results.md) | A4 |
| A6 | Bring the remaining documents to the P-384 figures | Alcove | The 33- and 35-byte figures and the P-256 masking text in the transport, memory and security documents; the security documents state that no outside cryptographer has reviewed the masking | A4 |

- **Order.**
  Thirteen stages: F1 in the fork, and twelve in Alcove, six of them under `engine/`.
  F1, then F2, F3 and F4, then F5 and F6 in parallel, then F7.
  A1, A2 and A3 can start at once; F2 also waits for A1.
  A4 waits for F7, A1, A2 and A3; A5 and A6 follow A4.
- **F3 is on the engine's critical path** so the match is written against the batched conversion once.
  If F3's security review stops the patch, F4 proceeds on the one-at-a-time encode, the speed targets fall back to the unbatched floor, and the stop goes to the maintainer.
- **A4 is the largest stage**, near the bound at which a pull request is split; A2 and A3 exist to keep it there.
  If it still projects past that bound, its document changes move to A6.
- **Between A4 and A5** the staging branch ran with memory limits sized on P-256, which remain upper bounds if the memory targets are met, and with a progress timeout sized on P-256 time.
  No release was to be cut between the two.
  A5 sized the limits again ([results note, Limits](psi-p384-engine-results.md#limits)).
- **An outside reading.**
  If a reader for the suite's specification (the map, the tag and the wire format) is found before A4 merges, A4 waits for that reading.
- **The module size F7 measured.**
  Removing the old data path took the WebAssembly module from 1,468,764 to 198,157 bytes (524,366 to 79,945 gzipped), and the single-file Node bundle that embeds it from 1,982,608 to 286,983 bytes.
  Both builds ran in the dev container with the same emsdk and flags, on the commits before and after the removal.

### Limits

| Not known | What decides it |
| --- | --- |
| Whether BoringSSL's P-384 multiply and hash run in constant time. Not measured. The library's statements for the calls F2's core makes are [below](#what-boringssl-states-about-constant-time); it states nothing for either call as a whole | No stage. A timing measurement, or a statement from the library, would decide it |
| Whether the batched conversion runs in constant time on masked points. Not measured. The library states it for the batch's inversion only ([below](#what-boringssl-states-about-constant-time)) | No stage. A timing measurement, or a statement from the library, would decide it |
| Whether the match's lookup reveals anything through its timing. Not measured. The ascending check and the binary search over the setup make a number of comparisons, each a `memcmp` that stops at the first differing byte, that depends on where each unmasked response point falls among the setup points; for a point that does not match, that position is not in the result. The difference is a few comparisons beside one curve multiplication a point | No stage. A timing measurement would decide it |
| The batched gain inside the engine, threaded and on arm64. At one thread on x86_64 and WebAssembly it is measured: on the bench box on 2026-12-14, `masking_benchmark` (`engine/private_set_intersection/cpp/packed/BUILD`) put the engine's mask and re-mask within 0.1 percent of the batched floor on both backends, and the batched encode took 5.9 percent off the unbatched mask floor and 6.3 percent off the unbatched re-mask floor on both, as the primitive bench did | A5, on six x86-64 threads: 1.02 and 1.03 percent above the batched floor, itself 5.81 and 6.21 percent below the unbatched one ([results](psi-p384-engine-results.md#c-benchmark-x86-64)). Not measured on arm64, where no floor was timed |
| Whether F3's patch applies to later BoringSSL releases, which may change or remove the internal conversion | F3's upgrade step: the patch applies unchanged and the batched-against-unbatched test passes, or the upgrade stops |
| Native P-384 timings on arm64, macOS and Windows | A5 timed the package API on native arm64, on macOS ([results](psi-p384-engine-results.md#native-arm64-apple-m1-max)). Not measured: the floors on native arm64, other macOS timings, and Windows |
| The streamed match's memory today, and Alcove's JavaScript protobuf cost | Not needed for the targets; A5 measured the rebuilt match at 51.5 to 54.3 bytes an element native and 56.8 WebAssembly, 8-byte values ([results](psi-p384-engine-results.md#engine-bytes-an-element-added-by-one-call)) |
| The CLI's musl build and its allocator | A5 measured the engine's memory on arm64 musl: 47.9 to 57.7 bytes an element, 8-byte values ([results](psi-p384-engine-results.md#engine-bytes-an-element-added-by-one-call)). Time on musl was not measured |
| Memory with long input values. The packed design removes the per-value heap block by construction | A5, 24-byte against 8-byte values: native within 3 bytes an element, WebAssembly mask and setup 16 more ([results](psi-p384-engine-results.md#engine-bytes-an-element-added-by-one-call)) |
| Threaded native floors. The six-thread figures are totals, not floors | A5 timed them on six x86-64 threads ([results](psi-p384-engine-results.md#c-benchmark-x86-64)); not on arm64 |
| What the published prereleases, 0.9.0-beta.1 and 0.9.0-beta.2, show against a version-2 partner. Read from the code of 0.9.0-beta.1, not run, and 0.9.0-beta.2 is unread: the update message on every surface, the older side named by the web application only | A4 runs the released image against the new build, in both hello orders and on a run with no key exchange |
| What a build older than the version hello reports to a version-2 partner | None needed: no such build is supported ([TERMS_EXCHANGE.md](../spec/TERMS_EXCHANGE.md#protocol-version-reconcile-at-the-terms-exchange)) |
| Stage sizes, estimated from the files each stage replaces, not from a prototype | Each stage's own report |

#### What BoringSSL states about constant time

Read from BoringSSL 0.20250514.0, the version `engine/CMakeLists.txt` pins, for the calls the packed core makes (`engine/private_set_intersection/cpp/packed/`).
Line numbers are those of that version as released, before the engine's patches apply.
Nothing here was measured, and Alcove claims no constant-time property beyond these statements.

- **The public header states nothing.**
  `include/openssl/ec.h` documents `EC_POINT_mul` and `EC_hash_to_curve_p384_xmd_sha384_sswu` with no statement about timing.
- **The multiply, `EC_POINT_mul`.**
  - `crypto/fipsmodule/ec/ec.cc.inc:693`: the function "conservatively assume[s] the caller needs a constant-time operation".
  - `crypto/fipsmodule/ec/internal.h:264`: `ec_point_mul_scalar`, which it calls, treats both the point and the scalar as secret.
  - P-384 runs on the generic Montgomery method (`ec.cc.inc:137`).
    Its multiply, `ec_GFp_mont_mul`, uses unsigned windows so that the doubling case of point addition is unreachable (`crypto/fipsmodule/ec/simple_mul.cc.inc:26`), and selects each table entry "in constant-time" (`simple_mul.cc.inc:58`).
  - Converting the key to the library's scalar compares it with the group order, and the library states that a scalar not below the order "will be discarded, so leaking the result of the comparison is safe" (`crypto/fipsmodule/ec/scalar.cc.inc:26`); every loaded key is below the order.
    The path for a scalar at or above the order does "not guarantee constant-time processing" (`ec.cc.inc:657`), and the core never reaches it.
- **The hash, `EC_hash_to_curve_p384_xmd_sha384_sswu`.**
  - `crypto/ec/hash_to_curve.cc:263`: the map is "the straight-line implementation in appendix F.2" of RFC 9380.
    Its conditional moves are `ec_felem_select`, which works "in constant time" (`crypto/fipsmodule/ec/internal.h:190`).
  - The square root's exponentiation "runs in time independent of |a|" (`crypto/fipsmodule/bn/internal.h:682`), and the reduction of the hashed bytes into the field "treats |words| as secret" (`crypto/fipsmodule/ec/internal.h:503`).
  - Nothing is stated for `expand_message_xmd`, the SHA-384 step over the value.
  - The two mapped points are summed by the general point addition (`hash_to_curve.cc:356`), which branches when its inputs are equal.
    The library says that branch is never taken in `ec_GFp_mont_mul` (`crypto/fipsmodule/ec/ec_montgomery.cc.inc:235`), and says nothing of it for the hash's sum.
- **The one-at-a-time encode, `EC_POINT_point2oct`**, the tests' reference for the batched encode.
  The conversion to affine coordinates "leaks whether |p| was the point at infinity, but otherwise treats |p| as secret" (`crypto/fipsmodule/ec/internal.h:433`), and its field inversion "runs in time independent of |a|" (`crypto/fipsmodule/bn/internal.h:697`).
- **The batched encode, `EC_POINT_point2oct_batch`**, which `engine/patches/boringssl_point2oct_batch.patch` adds and the core calls once a batch.
  - The patch adds no arithmetic, and the one check it makes of its own is the group check `EC_POINT_point2oct` makes (`EC_GROUP_cmp`), which does no field work for P-384 or any named curve.
    It copies each point's Jacobian coordinates, calls the library's `ec_jacobian_to_affine_batch`, and writes each affine point with `ec_point_to_bytes`, the step `EC_POINT_point2oct` ends with (`crypto/fipsmodule/ec/oct.cc.inc:174`).
  - The conversion states nothing about timing or secret input: not its declaration (`crypto/fipsmodule/ec/internal.h:241`), and not its method entry (`internal.h:438`), unlike the one-at-a-time conversion's entry above.
  - P-384's implementation is `ec_GFp_mont_jacobian_to_affine_batch` (`crypto/fipsmodule/ec/ec_montgomery.cc.inc:120`).
    Its one inversion for the whole batch is `bn_mod_inverse0_prime_mont_small`, which "runs in time independent of |a|" (`crypto/fipsmodule/bn/internal.h:697`).
  - The per-point steps have no statement about timing: the field multiplications and squarings (`bn_mod_mul_montgomery_small`, `bn/internal.h:670`), the conversion out of Montgomery form (`bn_from_montgomery_small`, `bn/internal.h:661`), and the byte encoding (`ec_point_to_bytes`, `ec/internal.h:403`; `bn_words_to_big_endian`, `bn/internal.h:712`).
    They are the field operations the one-at-a-time conversion also runs, under its entry's "treats |p| as secret".
  - So the library states constant time for the batch's inversion only, and Alcove claims no more than that for the batch.
    Read from the code, not stated by it: the implementation's one branch on the points' values is the refusal when "the product of all Zs is zero" (`ec_montgomery.cc.inc:135`).
  - **A point at infinity** in a batch makes that refusal fail the whole batch with `EC_R_POINT_AT_INFINITY`, which leaks only that some point of the batch was at infinity.
    The core then fails the call with an internal error at the batch's first index, and `Point2octBatch.PointAtInfinityRefused` and `BatchedCore.BatchOfInfinityRefusedWritingNothing` in `batched_encode_test.cpp` pin the refusal and the failed call.
  - **No batch state outlives the call.**
    The patch zeroes its two scratch arrays, the copied coordinates and the affine outputs that hold the running products of Z, with `OPENSSL_cleanse` (`include/openssl/mem.h:64`), then frees them with `OPENSSL_free`, which "zeros out the memory" as well (`mem.h:59`).
    The core's per-thread product points, one a batch slot, are freed when the call ends by `EC_POINT_free`, which releases them through `OPENSSL_free` (`crypto/fipsmodule/ec/ec.cc.inc:428`); its own entry states nothing about clearing (`include/openssl/ec.h:148`).
    Not cleared: the stack temporaries inside the library's conversion (the running inverse, and each point's Z^-1 and Z^-2), as in the one-at-a-time conversion.
- **The decode, `EC_POINT_oct2point`**, of the points a partner sends for re-masking and of the response points the match unmasks, takes a square root through `BN_mod_sqrt`, with no statement about timing.
  Its input is the partner's point, not a secret of the party decoding it.
- **The key inverse, `BN_mod_exp_mont_consttime`**, in `MaskingKey::Inverse`, which gives the match its unmasking key as k^(n-2) mod n.
  Its entry states that it "treats |a|, |p|, and |m| as secret" (`include/openssl/bn.h:817-818`); the key is |a|, and the exponent and the group order are public.
  The order's Montgomery context comes from `BN_MONT_CTX_new_for_modulus`, which "assumes |mod| is public" (`include/openssl/bn.h:756`).
- **The key generation, `BN_rand_range_ex`**, in `MaskingKey::Generate`.
  Its entry in `include/openssl/bn.h:548` states nothing about timing.
  The function it calls, `bn_rand_range_words`, "runs in time independent of the result, but |min_inclusive| and |max_exclusive| are public data" (`crypto/fipsmodule/bn/internal.h:236`).
- **The key load, `BN_bin2bn`**, in `MaskingKey::FromBytes`.
  Neither its entry in `include/openssl/bn.h:138` nor its implementation states anything about timing or secret input.
- **The key export, `BN_bn2bin_padded`**, in `MaskingKey::ExportBytes`.
  Its own entry (`include/openssl/bn.h:162`) states nothing about timing.
  The entry for `BN_bn2bin` notes that function "leaks the magnitude of |in|. If |in| is secret, use |BN_bn2bin_padded| instead" (`include/openssl/bn.h:146-147`).
- **The key checks**, `BN_is_zero` and `BN_ucmp` on a loaded key, have no statement about timing in `include/openssl/bn.h`.
- **The key free, `BN_clear_free`**, which releases the key's scalar, has no statement about timing in its entry (`include/openssl/bn.h:81-83`).

## Decisions

The first seven are the maintainer's rulings of 2026-12-11, his words verbatim.
The set format and the tag are design choices of the plan with no ruling of their own.

### 1. How far the fork is stripped

- **Question.** Does the fork drop everything Alcove does not call, and stop tracking upstream OpenMined PSI?
- **Taken.** Strip it to the engine and its JavaScript bindings; it does not track upstream, and an upstream fix is read and ported by hand.
- **Ruling, 2026-12-11.** "Strip it."
- **Reason.** A rebuilt data path shares no code with upstream's, so merges stop being possible anyway.
  Each unused binding and toolchain is a pinned build input to keep current and review, and the security review of each engine stage is cheaper over a small tree.

### 2. Who reviews the curve change

- **Question.** Is the project's own review enough for the P-384 engine stages, or does an outside cryptographer read them first?
- **Taken.** The project's full review on every engine stage (review rounds plus a security panel) and the maintainer's approval, with the security documents stating that no outside cryptographer has reviewed the masking.
  If a reader for the suite's specification is found before Alcove switches the wire, A4 waits for that one reading.
- **Ruling, 2026-12-11.** "Use your recommendation for this item."
- **Reason.** The construction is unchanged (hash to the curve, multiply by a secret scalar); the map is a published RFC suite called from the library's public function; and the known-answer test recomputes the map independently and is itself checked against the RFC vectors.
  Holding the stages for an outside code review would keep P-256 in use with no end date.

### 3. Which curve library

- **Question.** Does the engine stay on BoringSSL, move to AWS-LC on both backends, or use AWS-LC on native only?
- **Taken.** BoringSSL on both builds.
  AWS-LC in WebAssembly is ruled out by measurement; AWS-LC on native is a later, separate decision ([below](#later-aws-lc-on-native)).
- **Ruling, 2026-12-11.** "We can do that, that's fine."
- **Reason.** A three-reviewer panel converged on this option:
  - In WebAssembly AWS-LC gains nothing on masking (the multiply and the hash tie), its default entropy source aborted at the first random call, and the build that ran depends on a non-default entropy setting never run in a browser.
  - On native AWS-LC's multiply is 2.4 times faster, but it builds only with CMake while the engine built all seven native targets with Bazel when this was ruled, none of them with AWS-LC.
    Linking it beside the BoringSSL other dependencies pull in risks duplicate or mixed symbols without a symbol prefix, and the worker-teardown fix would have to be redone and proven again.
  - BoringSSL's P-384 map already passed the RFC 9380 and RFC 9497 vectors on fork CI with no new dependency, and P-384 must land before 0.9.0.
    The curve and the map cannot be undone once shipped; the library can be changed later without a wire change.

### 4. Whether 1.0.0 waits for P-384

- **Question.** Does P-384 land before 1.0.0, or does 1.0.0 ship on P-256 with P-384 after?
- **Taken.** P-384 lands before 0.9.0 final; 0.9.0 and 1.0.0 both wait for it.
- **Ruling, 2026-12-11.** "1.0.0 waits." Asked whether 0.9.0 final also waits: "Yes it does."
- **Reason.** From 1.0.0 every 1.x build would have to keep accepting P-256 until 2.0.0, so the engine would keep both curves, both maps and both framings for the whole line.
  0.9.0 is meant to be feature complete, with 1.0.0 derived from it by review.

### 5. Flag day, or both curves for a window

- **Question.** Before 1.0.0, does the P-384 build stop speaking P-256 at once, or offer both for a while?
- **Taken.** Flag day: one curve; the P-256 map, the vendored cipher files and the protobuf set format are deleted.
- **Ruling, 2026-12-11.** "Flag day."
- **Reason.** A window spares a small pre-release population that is already told to upgrade together, at the price of keeping the curve being left, with its non-standard map, inside the rebuilt engine, and a second removal later.
  The failure a user sees on a flag day names the cause and the remedy.

### 6. How the suite is named on the wire

- **Question.** Is P-384 masking protocol version 2, or a new masking-suite list beside the protocol version?
- **Taken.** Protocol version 2 means P-384, and the rule of no wire version bump before 1.0.0 changes with it.
- **Ruling, 2026-12-11.** "I mean, with 2.0.0 we'll be swapping much more complicated configs, with potentially multiple protocols used for different arms of a multiparty exchange. That said, if the bump you propose is what makes sense, we can do it."
- **Reason.** It is the only option under which a party on a released build is told what happened and what to do, since released builds already refuse an unknown protocol version with the update message; it adds no field to any message.
  A new hello layer would reach a released build as a generic authentication failure.
  The bump does not constrain 2.0.0: each connection, so each arm of a multiparty exchange, negotiates its own version, and a major release may restructure negotiation.

### 7. Batched point encoding

- **Question.** Does the engine patch BoringSSL to use its batched Jacobian-to-affine conversion?
- **Taken.** Yes, as stage F3: a patch exposes the conversion, the engine uses it in its 256-element batches, the patch takes security review as code running on masked points, and each BoringSSL upgrade checks that the patch applies and that its output matches the one-at-a-time path.
- **Ruling, 2026-12-11.** "Add it as a stage now."
- **Reason.** Per-point inversions are about 6 percent of every P-384 operation's floor on both backends, and one shared inversion a batch removes them; it is the only speed gain the measurements found inside BoringSSL, and the browser has no other.
  Its cost, a patch inside the cryptographic library, is bounded by the review and the upgrade check.

### Set format

- **Question.** At P-384, is a PSI set plain packed points defined by Alcove, or still the engine's protobuf messages?
- **Taken.** Packed: a set is N points of 49 bytes and nothing else, specified in [PROTOCOL.md](../spec/PROTOCOL.md); the count is the length over 49, and a length that is not a multiple is refused.
- **Reason.** The element size changes anyway, so no byte on the wire survives; keeping the wrapper would keep only its cost, 4 percent more bytes and a parser over partner-authored input.
  A fixed-width format is the easiest to bound and to specify, and the flag day already deletes the protobuf set format from the engine.
  The refusal replaces the scanner's existing refusals of partner content with one simpler rule; a conforming set is never refused.

### Domain separation tag

- **Question.** Under what fixed label does the P-384 map hash?
- **Taken.** `ALCOVE-PSI-V02-with-P384_XMD:SHA-384_SSWU_RO_`: Alcove's name, the protocol version and the RFC suite.
  A later protocol version that leaves the masking unchanged keeps the tag; changing the tag is a new protocol version.
- **Reason.** RFC 9380 section 3.1 asks that a tag name the application, its version and the suite.
  The vendored cipher's tag, `ECCommutativeCipher`, would make Alcove's masked values coincide with those of any other system that reuses Google's default.
  The tag has no measurable cost: a different tag and length timed within 2 percent.

### Later: AWS-LC on native

Not taken, and not a stage of this plan; a conditional decision with a stated path.

- **What it would change.** The native addon's curve library, invisible on the wire.
  Native P-384 would fall to about 2.2 to 2.6 times P-256 today at one thread, against 4.5 to 5.7 with BoringSSL batched; the 10-million-value CLI example would take an estimated 14 minutes against about 30.
- **What triggers it.** The CLI time A5 measured on the rebuilt engine, set against that example: 29.8 minutes, derived from the bench box's rates and not run, against about 30 ([results note, CLI time](psi-p384-engine-results.md#cli-time-for-the-aws-lc-decision)).
- **The gates before it is taken.**
  - All seven native targets build with AWS-LC's symbol prefix.
  - Native builds draw operating-system entropy, with AWS-LC's jitter source disabled.
  - The real-worker teardown test (`psiWorkerRealWorker`) and the interrupt stress test pass.
  - The cross-backend wire vectors match BoringSSL's WebAssembly build.
- **What it drops.** F3's patch is to BoringSSL and has no AWS-LC counterpart, nor needs one: AWS-LC's native P-384 encode measured 1.678 microseconds against BoringSSL's 17.85 without batching.
  The WebAssembly build stays on BoringSSL and keeps the patch.
