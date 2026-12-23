import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import logLibrary from "loglevel";

import {
  generateSigningIdentity,
  isDualCertificate,
  signingKeyHandleFromIdentity,
} from "@alcove/core/records/signingIdentity";
import type { MlDsa87Support } from "@alcove/core/records/mlDsa87";

import type { SigningPersist } from "../../src/protocol";
import { noteSigningIdentityWithoutMlDsa87 } from "../../src/run/prepare";
import { SIGNING_IDENTITY_WITHOUT_ML_DSA_87_NOTICE } from "../../src/run/notices";
import { configureLogging } from "../../src/util/logging";
import { snapshotDiagnosticSinkAndLevel } from "../loggingTestSupport";

// A signing run whose identity has no ML-DSA-87 key logs one info line naming
// 'alcove identity fingerprint --upgrade', only where the runtime signs with ML-DSA-87
// (docs/CLI.md, "Upgrading to ML-DSA-87"). The probe is injected.

const SIGNS: MlDsa87Support = {
  verifies: async () => true,
  signs: async () => true,
};
const CANNOT_SIGN: MlDsa87Support = {
  verifies: async () => true,
  signs: async () => false,
};

let dir: string;
let logCount = 0;

snapshotDiagnosticSinkAndLevel();

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-ml-dsa-line-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

async function signingWith(dual: boolean): Promise<SigningPersist> {
  const identity = await generateSigningIdentity("Party A", {
    format: "v2",
    mlDsa87: dual ? SIGNS : CANNOT_SIGN,
  });
  expect(isDualCertificate(identity.certificate)).toBe(dual);
  return {
    signer: await signingKeyHandleFromIdentity(identity),
    identityFilePath: path.join(dir, "identity.json"),
    configPath: path.join(dir, "alcove.yaml"),
  };
}

/** What a run at `logLevel` writes for `signing` under `mlDsa87`. */
async function logged(
  signing: SigningPersist | null,
  mlDsa87: MlDsa87Support,
  logLevel: logLibrary.LogLevelNumbers = logLibrary.levels.INFO,
): Promise<string> {
  const logFile = path.join(dir, `run-${++logCount}.log`);
  const { log, close } = configureLogging({
    logLevel,
    logFile,
    name: `ml-dsa-line-${logCount}`,
  });
  try {
    await noteSigningIdentityWithoutMlDsa87({ signing, log, mlDsa87 });
  } finally {
    close();
  }
  return fs.readFileSync(logFile, "utf8");
}

describe("the line about a signing identity without an ML-DSA-87 key", () => {
  test("an ECDSA-only identity, where the runtime signs ML-DSA-87, logs it once at info", async () => {
    const text = await logged(await signingWith(false), SIGNS);
    const lines = text.split("\n").filter((line) => line.length > 0);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("[INFO]");
    expect(lines[0]).toContain(SIGNING_IDENTITY_WITHOUT_ML_DSA_87_NOTICE);
    expect(SIGNING_IDENTITY_WITHOUT_ML_DSA_87_NOTICE).toContain(
      "'alcove identity fingerprint --upgrade'",
    );
  });

  test("a dual identity logs nothing", async () => {
    expect(await logged(await signingWith(true), SIGNS)).toBe("");
  });

  test("a runtime that cannot sign ML-DSA-87 logs nothing", async () => {
    expect(await logged(await signingWith(false), CANNOT_SIGN)).toBe("");
  });

  test("--log-level warn logs nothing", async () => {
    expect(
      await logged(await signingWith(false), SIGNS, logLibrary.levels.WARN),
    ).toBe("");
  });

  test("an unsigned run logs nothing and does not probe", async () => {
    let probed = false;
    const probe: MlDsa87Support = {
      verifies: async () => true,
      signs: async () => {
        probed = true;
        return true;
      },
    };
    expect(await logged(null, probe)).toBe("");
    expect(probed).toBe(false);
  });
});
