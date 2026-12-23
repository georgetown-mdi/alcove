import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { withCapturedLogs } from "@alcove/untrusted-text/testing/capturedLogs";

import {
  runProtocol,
  type ProtocolConnectionConfig,
} from "../../../src/protocol";
import { saveKeyFile } from "../../../src/keyFile";
import { preparedFor } from "../../support";
import { fileKeyStore } from "../../../src/keyStore";

// A clean authenticated exchange completes for both parties; then one party's
// result-CSV write fails (ENOENT at the file's open) AFTER runExchange has
// returned. runProtocol seals the cross-party abort decision the moment the
// exchange completes, before that local output stage, so the failing party
// writes NO abort marker: a local, post-exchange I/O fault must not tell the
// peer (whose exchange succeeded) to fail fast.
//
// This is the complement of ../abortMarkerExchange.test.ts: there a genuine
// mid-exchange transport fault DOES write a marker (the peer is still waiting on
// the protocol); that fault fires before runExchange returns, so it precedes the
// seal this test exercises.

// 32 zero bytes as base64url (43 chars): a valid shared secret. Both key files
// start from it so the handshake -- which must complete for the connection to
// arm -- succeeds and the exchange runs to completion.
const INITIAL_SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

let work: string;

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-noabort-integ-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  try {
    if (work) fs.rmSync(work, { recursive: true, force: true });
  } catch {
    // best-effort
  }
});

test("a result-write failure after a completed exchange writes no abort marker", async () => {
  const dropDir = fs.mkdtempSync(path.join(work, "drop-"));
  const keyA = path.join(work, "a.key");
  const keyB = path.join(work, "b.key");
  saveKeyFile(keyA, { sharedSecret: INITIAL_SECRET });
  saveKeyFile(keyB, { sharedSecret: INITIAL_SECRET });

  const makeConfig = (): ProtocolConnectionConfig => ({
    channel: "filedrop",
    path: dropDir,
    options: {
      pollIntervalMs: 1,
      peerTimeoutMs: 20_000,
      inactivityTimeoutMs: 20_000,
    },
  });

  // Party A's result file cannot be opened -- its name is stamped with the
  // run's time, so the ENOENT is injected at that open rather than set up in
  // advance -- so its writeOutput throws after the exchange completes; Party
  // B's result is written for real. Party
  // A's token rotated before that local failure, so runProtocol emits a
  // recovery advisory at ERROR; run both parties under withCapturedLogs so
  // that intended line is captured below rather than leaked to the suite
  // console.
  const outA = path.join(work, "a-out");
  const outB = path.join(work, "b-out");
  const realOpenSync = fs.openSync;
  vi.spyOn(fs, "openSync").mockImplementation(((
    file: fs.PathLike,
    ...rest: unknown[]
  ) => {
    if (String(file).startsWith(path.join(outA, "alcove-results-")))
      throw Object.assign(new Error(`ENOENT: no such file, open '${file}'`), {
        code: "ENOENT",
      });
    return (realOpenSync as (...a: unknown[]) => number)(file, ...rest);
  }) as typeof fs.openSync);
  const [settled, capturedLogs] = await withCapturedLogs(
    () =>
      Promise.allSettled([
        runProtocol({
          connection: makeConfig(),
          auth: { sharedSecret: INITIAL_SECRET, keyStore: fileKeyStore(keyA) },
          prepared: preparedFor("Party A"),
          output: outA,
          verbosity: -1,
          loggerName: "noabort-a",
        }),
        runProtocol({
          connection: makeConfig(),
          auth: { sharedSecret: INITIAL_SECRET, keyStore: fileKeyStore(keyB) },
          prepared: preparedFor("Party B"),
          output: outB,
          verbosity: -1,
          loggerName: "noabort-b",
        }),
      ]),
    (level) => level === "WARN" || level === "ERROR",
  );
  const [resA, resB] = settled;

  // A failed on its local output write -- specifically the ENOENT from the
  // result file's open, not some masked earlier fault -- while B completed
  // the exchange unaffected.
  expect(resA.status).toBe("rejected");
  expect((resA as PromiseRejectedResult).reason).toMatchObject({
    code: "ENOENT",
  });
  expect(resB.status).toBe("fulfilled");

  // The decisive guard: A's post-exchange local failure left no cross-party abort
  // marker in the shared directory (the seal scoped the marker to faults terminal
  // to the exchange itself, not the local output stage that runs after it).
  const markers = (await fsp.readdir(dropDir)).filter((n) =>
    /-abort-\d+\.json$/.test(n),
  );
  expect(markers).toEqual([]);

  // B's result was actually written -- it was not poisoned by A's failure.
  expect(
    fs.readdirSync(outB).filter((name) => name.startsWith("alcove-results-")),
  ).toHaveLength(1);

  // Exactly one intended WARN/ERROR fired: A's "rotated before this error"
  // recovery advisory (its token was saved before the post-exchange output
  // write failed). B completed cleanly and emits none. Asserting the captured
  // set proves intent and guards against a different error slipping through.
  expect(capturedLogs).toHaveLength(1);
  expect(capturedLogs[0].message).toContain(
    "The shared secret was already rotated and saved before this error.",
  );
}, 30_000);
