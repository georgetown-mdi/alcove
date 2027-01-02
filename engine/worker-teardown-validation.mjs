// Validates that the native PSI addon survives the end of a worker thread that
// alone has loaded it. Node unloads the addon from such a worker before the
// thread ends. Two things keep that from crashing, both described in
// private_set_intersection/napi/psi_napi.cpp: the drain of BoringSSL's
// per-thread state, and on Linux the link option that keeps the addon in memory
// (tools/addon.cmake).
//
// Run against a built package:
//
//   node worker-teardown-validation.mjs <path-to-native-loader> [unloaded]
//
// where <path-to-native-loader> is the built module whose DEFAULT export is the
// async loader returning the packed engine (the package's psi_native_node.js).
//
// What each case shows:
//
//   load-only   loading the addon and ending the worker is clean.
//   op          a worker that ran every operation ends cleanly, by terminate,
//               after .delete(), by closing its port, with several threads, and
//               25 times over. Without the drain, and in an addon that is
//               unloaded, each crashes.
//   error       a worker that caught an error the addon threw ends cleanly.
//   terminate   a worker terminated inside a mask, a re-mask or a match waits
//   in <call>   for the call to return and ends cleanly.
//
// The last two run at one thread and at four. On glibc Linux each crashes a
// prebuild that is unloaded, with or without the drain.
//
// A lost drain does not show in an addon that stays loaded. With `unloaded`
// (glibc Linux), the harness therefore runs the load-only and op cases alone, on
// a copy of the package whose addon has its NODELETE mark cleared, and fails if
// that addon was still in memory after them. The engine build does both runs on
// the packed tarball: the first guards the link option, the second the drain.
//
// A crash is a SIGSEGV that ends the whole process (exit 139), since one on a
// worker thread is not contained to the worker. The error and terminate cases
// each run in a process of their own, so each reports its own crash. Note
// worker.terminate() reports exit code 1 whenever it lands before the worker's
// natural exit, so a case passes on exit 0, or exit 1 iff WE terminated the
// worker and no error event fired. This harness itself exits 0 only if every
// case passes.

import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import {
  Worker,
  isMainThread,
  workerData,
  parentPort,
} from "node:worker_threads";
import { fileURLToPath } from "node:url";

// P-384, the engine's one suite, and the size of its masked points.
const SUITE = 0;
const POINT_BYTES = 49;
// The values one thread takes at a time (cpp/packed/masking.cpp), after which
// the call's progress count rises.
const BATCH = 256;
// The least time a call that is terminated runs, near enough.
const CALL_MS = 300;

// Clears DF_1_NODELETE in the DT_FLAGS_1 entry of a 64-bit ELF file.
function clearNodelete(path) {
  const elf = readFileSync(path);
  const word = (at) => Number(elf.readBigUInt64LE(at));
  for (let i = 0; i < elf.readUInt16LE(56); i++) {
    const header = word(32) + i * 56;
    if (elf.readUInt32LE(header) !== 2) continue; // PT_DYNAMIC
    for (let at = word(header + 8); word(at) !== 0; at += 16)
      if (word(at) === 0x6ffffffb) elf[at + 8] &= ~8;
  }
  writeFileSync(path, elf);
}

// Masks `count` values under a new key.
function maskedPoints(engine, count, maxThreads) {
  const values = engine.allocateBytes(count);
  const offsets = engine.allocateIndices(count + 1);
  offsets.view().forEach((_, i, view) => (view[i] = i));
  const points = engine.allocateBytes(count * POINT_BYTES);
  const key = engine.generateKey(SUITE);
  const mask = (options) => key.maskValues(values, offsets, points, options);
  mask({ maxThreads });
  return { key, mask, points };
}

// The call to be terminated in, over `count` values or points, as a function
// of its progress slot.
function preparedCall(engine, call, count, maxThreads) {
  const { key, mask, points } = maskedPoints(engine, count, maxThreads);
  if (call === "mask") return (progress) => mask({ progress, maxThreads });
  if (call === "re-mask") {
    const out = engine.allocateBytes(points.length);
    return (progress) =>
      key.reMaskPoints(points, out, { progress, maxThreads });
  }
  const match = key.createMatch({ maxThreads });
  match.sealSetup();
  return (progress) => match.matchResponsePiece(points, undefined, progress);
}

if (!isMainThread && workerData.mode === "error") {
  const { loader, maxThreads } = workerData;
  const { default: loadNative } = await import(loader);
  maskedPoints(await loadNative(), 4 * BATCH, maxThreads);
  // The engine's wrapper reports a refusal as a status, so this takes the addon
  // as the loader does. Its key class, made without the key it holds, throws.
  const root = fileURLToPath(new URL(loader, import.meta.url));
  const { Packed } = createRequire(root)("node-gyp-build")(dirname(root));
  const PackedKey = Packed.GenerateKey(SUITE).Value.constructor;
  let thrown;
  try {
    new PackedKey();
  } catch (error) {
    thrown = error;
  }
  if (!(thrown instanceof Error)) throw new Error("the addon threw no error");
  parentPort.postMessage("done");
} else if (!isMainThread && workerData.mode === "terminate") {
  const { loader, call, maxThreads, progress } = workerData;
  const { default: loadNative } = await import(loader);
  const engine = await loadNative();
  // The call to terminate is a multiple of a measured one. A match on several
  // threads holds points back until it has 16 batches (cpp/packed/match.h), which
  // is what four threads get here.
  const sample = 4 * BATCH * maxThreads;
  const sampleCall = preparedCall(engine, call, sample, maxThreads);
  const counted = new Int32Array(1);
  const start = performance.now();
  sampleCall(counted);
  const sampleMs = performance.now() - start;
  if (counted[0] !== sample)
    throw new Error(`the measured call counted ${counted[0]} of ${sample}`);
  const count = sample * Math.ceil(CALL_MS / sampleMs);
  const terminatedCall = preparedCall(engine, call, count, maxThreads);
  parentPort.postMessage(count);
  terminatedCall(progress);
} else if (!isMainThread) {
  // Load the addon, optionally run a crypto op, then let the main thread tear us
  // down (or, for "op-close", close our own port).
  const { mode, loader, count } = workerData;
  const { default: loadNative } = await import(loader);
  const engine = await loadNative();
  if (mode !== "load-only") {
    const encoder = new TextEncoder();
    const inputs = Array.from({ length: count }, (_, i) =>
      encoder.encode(`v-${i}`),
    );
    const total = inputs.reduce((sum, bytes) => sum + bytes.length, 0);
    const values = engine.allocateBytes(total);
    const offsets = engine.allocateIndices(count + 1);
    const offsetView = offsets.view();
    let at = 0;
    inputs.forEach((bytes, i) => {
      values.view().set(bytes, at);
      offsetView[i] = at;
      at += bytes.length;
    });
    offsetView[count] = at;

    const serverKey = engine.generateKey(SUITE);
    const clientKey = engine.generateKey(SUITE);
    const setup = engine.allocateBytes(count * POINT_BYTES);
    const permutation = engine.allocateIndices(count);
    const request = engine.allocateBytes(count * POINT_BYTES);
    const response = engine.allocateBytes(count * POINT_BYTES);
    serverKey.maskValues(values, offsets, setup);
    engine.sortPoints(SUITE, setup, permutation);
    clientKey.maskValues(values, offsets, request);
    serverKey.reMaskPoints(request, response);

    const match = clientKey.createMatch();
    match.addSetupPiece(setup);
    match.sealSetup();
    match.matchResponsePiece(response);
    const { matchCount } = match.finish();
    if (matchCount !== count) {
      throw new Error(`matched ${matchCount} of ${count} values`);
    }
    if (mode === "op-delete") {
      match.delete();
      serverKey.delete();
      clientKey.delete();
    }
  }
  parentPort.postMessage("done");
  if (mode === "op-close") parentPort.close();
} else if (process.argv[3] === "unloaded") {
  const [, self, loader] = process.argv;
  const root = fileURLToPath(new URL(loader, import.meta.url));
  // Beside the package, so the loader finds its dependencies.
  const copy = mkdtempSync(join(dirname(dirname(root)), "unloaded-"));
  cpSync(dirname(root), copy, { recursive: true });
  const addon = `prebuilds/linux-${process.arch}/node.napi.glibc.node`;
  clearNodelete(join(copy, addon));
  console.log(`On a copy of ${addon} with its NODELETE mark cleared:`);
  const args = [self, join(copy, basename(root)), "ops"];
  const r = spawnSync(process.execPath, args, { stdio: "inherit" });
  rmSync(copy, { recursive: true });
  if (r.signal) console.log(`FAIL  process ended by ${r.signal}`);
  process.exit(r.status ?? 1);
} else if (process.argv.length > 4) {
  // One error or terminate case, in the process the harness below starts for it.
  const [, self, loader, mode, threads, call] = process.argv;
  const progress = new Int32Array(new SharedArrayBuffer(4));
  const w = new Worker(self, {
    workerData: { mode, loader, call, progress, maxThreads: Number(threads) },
  });
  let detail = "ended before the call";
  let passing = false;
  w.on("error", (error) => {
    detail = String(error);
    passing = false;
  });
  w.on("message", (count) => {
    if (mode === "error") {
      detail = "caught";
      passing = true;
      return;
    }
    // The call is running once it has counted a batch, and was still running
    // when terminate() landed if it had not counted them all.
    const poll = setInterval(() => {
      if (Atomics.load(progress, 0) === 0) return;
      clearInterval(poll);
      void w.terminate();
      const counted = Atomics.load(progress, 0);
      passing = counted < count;
      detail = passing
        ? `terminated at ${counted} of ${count}`
        : `the call over ${count} had returned before terminate()`;
    }, 1);
    w.on("exit", () => clearInterval(poll));
  });
  w.on("exit", (code) => {
    passing &&= code === (mode === "error" ? 0 : 1);
    console.log(`exit=${code} (${detail})`);
    process.exitCode = passing ? 0 : 1;
  });
} else {
  const loader = process.argv[2];
  if (!loader) {
    console.error(
      "usage: node worker-teardown-validation.mjs <path-to-native-loader>",
    );
    process.exit(2);
  }
  const self = fileURLToPath(import.meta.url);

  // Run one worker in the given mode and resolve with its outcome. For every
  // mode except "op-close" the main thread terminates the worker once it
  // signals "done". The SIGSEGV kills this whole process (exit 139), so any
  // per-case resolution already means "no crash"; the per-case exit code
  // distinguishes a clean or terminate-raced teardown (0, or 1 after our own
  // terminate) from a worker error (error event, or any other nonzero code).
  const runCase = (mode, count) =>
    new Promise((resolve) => {
      const w = new Worker(self, { workerData: { mode, loader, count } });
      let done = false;
      let terminated = false;
      let errored = false;
      w.on("message", () => {
        done = true;
        if (mode !== "op-close") {
          terminated = true;
          void w.terminate();
        }
      });
      w.on("exit", (code) => resolve({ code, done, terminated, errored }));
      w.on("error", () => {
        errored = true;
      });
    });

  let allPass = true;
  const check = (label, r) => {
    const pass =
      r.done && !r.errored && (r.code === 0 || (r.terminated && r.code === 1));
    allPass &&= pass;
    const detail =
      r.code === 1 && r.terminated ? "exit=1 (terminate raced)" : `exit=${r.code}`;
    console.log(`${pass ? "PASS" : "FAIL"}  ${label.padEnd(32)} ${detail}`);
  };

  const checkAlone = (label, ...args) => {
    const r = spawnSync(process.execPath, [self, loader, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    });
    const pass = r.status === 0;
    allPass &&= pass;
    const detail =
      r.stdout.trim() || `process ended by ${r.signal ?? r.status}`;
    console.log(`${pass ? "PASS" : "FAIL"}  ${label.padEnd(32)} ${detail}`);
  };

  // Single small op (one 256-value batch, so one thread), each teardown path
  // that reproduced the crash.
  check("load-only + terminate", await runCase("load-only", 3));
  check("op + terminate", await runCase("op", 3));
  check("op + .delete() + terminate", await runCase("op-delete", 3));
  check("op + port.close()", await runCase("op-close", 3));

  // Large op (many batches) so the masking and match threads spawn and their
  // per-thread BoringSSL state is exercised too.
  check("threaded op + terminate", await runCase("op", 4096));

  // Stress: many op+terminate cycles, to catch a threshold- or timing-dependent
  // variant that a single run would miss.
  let stressPass = true;
  for (let i = 0; i < 25; i++) {
    const r = await runCase("op", 3);
    if (!(r.done && !r.errored && (r.code === 0 || (r.terminated && r.code === 1)))) {
      stressPass = false;
      break;
    }
  }
  allPass &&= stressPass;
  console.log(`${stressPass ? "PASS" : "FAIL"}  stress x25 op + terminate`);

  const opsOnly = process.argv[3] === "ops";
  if (opsOnly) {
    const maps = readFileSync("/proc/self/maps", "utf8");
    const unloaded = !maps.includes(basename(dirname(loader)));
    allPass &&= unloaded;
    console.log(`${unloaded ? "PASS" : "FAIL"}  the addon was unloaded`);
  }
  for (const threads of opsOnly ? [] : ["1", "4"]) {
    checkAlone(`error, threads=${threads}`, "error", threads);
    for (const call of ["mask", "re-mask", "match"])
      checkAlone(
        `terminate in ${call}, threads=${threads}`,
        "terminate",
        threads,
        call,
      );
  }

  console.log(
    allPass
      ? "\nALL PASS -- native addon is worker-teardown-safe"
      : "\nFAIL -- see the cases above; for a crash, capture a symbolized backtrace (ASan / gdb)",
  );
  process.exit(allPass ? 0 : 1);
}
