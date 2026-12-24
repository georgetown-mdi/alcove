import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";
import { loadSigningIdentity } from "@alcove/party-files/signingIdentityFile";

import { mountHandler } from "../../../src/commands/doctor";
import { handler as enrollRelayHandler } from "../../../src/commands/enrollRelay";
import { loadConfigOpeningKeyStore } from "../../../src/config/exchangeConfig";
import { handler as fingerprintHandler } from "../../../src/commands/fingerprint";
import {
  probeDiagnosisJsonLine,
  handler as probeHostKeyHandler,
} from "../../../src/commands/probeHostKey";
import { handler as verifyReceiptHandler } from "../../../src/commands/verifyReceipt";
import { explainPeerIdentificationFailure } from "../../../src/connection/sftpPeerIdentification";
import { runMountChecks } from "../../../src/doctor/mount";
import { parseSensitiveJson } from "../../../src/sensitiveFile";
import { captureProcessExit } from "../../exitCapture";
import { ERROR_CLASS_EXIT_CODES } from "../../exitCodeCases";
import { snapshotDiagnosticSinkAndLevel } from "../../loggingTestSupport";

// The exit code each command's error boundary reports for each class of caught
// error. Every boundary routes through the one exitCodeForError
// (src/util/exit.ts), so a boundary that stops reading it, or reads it and
// reports something else, changes what an unattended supervisor is told. The
// codes are docs/CLI.md's exit-code table. Each test plants one error at the
// module call the boundary wraps; the exchange command's three boundaries are
// pinned the same way in exchange.test.ts, on the handler harness they need.
// These say what a boundary reports for an error that reaches it, and nothing
// about which classes can reach it.

const probeState = vi.hoisted(() => ({ error: undefined as unknown }));

// The doctor's mount checks, the signing-identity load fingerprint resolves
// through, and the sensitive-JSON parse receipt verify reads its artifact with
// are each the first module call inside their boundary's try. The last two are
// spy-WRAPPED rather than replaced, keeping the real implementation for what a
// run reaches before the planted error.
vi.mock("../../../src/doctor/mount", () => ({ runMountChecks: vi.fn() }));

vi.mock("@alcove/party-files/signingIdentityFile", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@alcove/party-files/signingIdentityFile")
    >();
  return { ...actual, loadSigningIdentity: vi.fn(actual.loadSigningIdentity) };
});

// relay enroll's first module call is the configuration load that opens its
// key store, spy-wrapped the same way.
vi.mock("../../../src/config/exchangeConfig", async (importActual) => {
  const actual =
    await importActual<typeof import("../../../src/config/exchangeConfig")>();
  return {
    ...actual,
    loadConfigOpeningKeyStore: vi.fn(actual.loadConfigOpeningKeyStore),
  };
});

vi.mock("../../../src/sensitiveFile", async (importActual) => {
  const actual =
    await importActual<typeof import("../../../src/sensitiveFile")>();
  return { ...actual, parseSensitiveJson: vi.fn(actual.parseSensitiveJson) };
});

// doctor host-key builds its own FileSyncConnection over a real ssh2 adapter, so
// both are replaced: the connection rejects with whatever the running test
// planted, and the adapter stands in for the client that would otherwise be
// constructed on the way to it. Everything else in core stays real, so the error
// classes the boundary reads are the ones the source imports.
vi.mock("../../../src/connection/ssh2SftpAdapter", () => ({
  SSH2SFTPClientAdapter: class {},
}));

vi.mock("@alcove/core/connection/fileSyncConnection", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@alcove/core/connection/fileSyncConnection")
    >();
  return {
    ...actual,
    FileSyncConnection: class {
      probeHostKeyFingerprint(): Promise<never> {
        return Promise.reject(probeState.error);
      }
    },
  };
});

snapshotDiagnosticSinkAndLevel();

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-exit-boundary-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Run `handler`, asserting it exits with `code` and nothing else. */
async function expectExit(
  run: () => Promise<void>,
  code: number,
): Promise<void> {
  const exitSpy = captureProcessExit();
  try {
    await expect(run()).rejects.toThrow(`exit:${code}`);
    expect(exitSpy).toHaveBeenCalledExactlyOnceWith(code);
  } finally {
    exitSpy.mockRestore();
  }
}

describe("doctor mount reports the class of what stopped the checks", () => {
  test.each(ERROR_CLASS_EXIT_CODES)(
    "$planted exits $code",
    async ({ plant, code }) => {
      vi.mocked(runMountChecks).mockImplementationOnce(() => {
        throw plant();
      });
      await expectExit(
        () =>
          mountHandler({
            _: [],
            $0: "alcove",
            directory: dir,
            json: false,
            "log-level": "silent",
          } as unknown as Arguments),
        code,
      );
    },
  );
});

describe("fingerprint reports the class of what stopped the identity", () => {
  test.each(ERROR_CLASS_EXIT_CODES)(
    "$planted exits $code",
    async ({ plant, code }) => {
      vi.mocked(loadSigningIdentity).mockRejectedValueOnce(plant());
      await expectExit(
        () =>
          fingerprintHandler({
            _: [],
            $0: "alcove",
            force: false,
            "identity-file": path.join(dir, "signing-identity.json"),
            "log-level": "silent",
          } as unknown as Arguments),
        code,
      );
    },
  );
});

describe("doctor host-key reports the class of what stopped the dial", () => {
  test.each(ERROR_CLASS_EXIT_CODES)(
    "$planted exits $code",
    async ({ plant, code }) => {
      probeState.error = plant();
      await expectExit(
        () =>
          probeHostKeyHandler({
            _: [],
            $0: "alcove",
            "sftp-url": "sftp://sftp.example.org",
            json: false,
            "log-level": "silent",
          } as unknown as Arguments),
        code,
      );
    },
  );
});

describe("doctor host-key --json prints the peer diagnosis before it exits", () => {
  const diagnosed = (): unknown =>
    explainPeerIdentificationFailure(
      new Error("Connection lost before handshake"),
      { kind: "closed-unanswered" },
      { host: "sftp.example.org", port: 22 },
    );

  test.each([
    {
      json: true,
      printed: [probeDiagnosisJsonLine({ kind: "closed-unanswered" })],
    },
    { json: false, printed: [] },
  ])(
    "--json $json prints $printed.length line(s) and exits 69",
    async ({ json, printed }) => {
      probeState.error = diagnosed();
      const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});
      try {
        await expectExit(
          () =>
            probeHostKeyHandler({
              _: [],
              $0: "alcove",
              "sftp-url": "sftp://sftp.example.org",
              json,
              "log-level": "silent",
            } as unknown as Arguments),
          69,
        );
        expect(consoleLog.mock.calls).toEqual(printed.map((line) => [line]));
      } finally {
        consoleLog.mockRestore();
      }
    },
  );
});

describe("relay enroll reports the class of what stopped the enrollment", () => {
  test.each(ERROR_CLASS_EXIT_CODES)(
    "$planted exits $code",
    async ({ plant, code }) => {
      vi.mocked(loadConfigOpeningKeyStore).mockImplementationOnce(() => {
        throw plant();
      });
      await expectExit(
        () =>
          enrollRelayHandler({
            _: [],
            $0: "alcove",
            "config-file": path.join(dir, "alcove.yaml"),
            "key-file": path.join(dir, "alcove.key"),
            "replace-relay-key": false,
            "log-level": "silent",
          } as unknown as Arguments),
        code,
      );
    },
  );
});

describe("receipt verify reports the class of what stopped the read", () => {
  test.each(ERROR_CLASS_EXIT_CODES)(
    "$planted exits $code",
    async ({ plant, code }) => {
      const recordPath = path.join(dir, "record.json");
      fs.writeFileSync(recordPath, "{}\n");
      vi.mocked(parseSensitiveJson).mockImplementationOnce(() => {
        throw plant();
      });
      await expectExit(
        () =>
          verifyReceiptHandler({
            _: [],
            $0: "alcove",
            record: recordPath,
            "log-level": "silent",
          } as unknown as Arguments),
        code,
      );
    },
  );
});
