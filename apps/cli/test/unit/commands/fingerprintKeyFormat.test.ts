import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Arguments } from "yargs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { FINGERPRINT_OUTPUT_VERSION } from "@alcove/cli-contract";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  isDualCertificate,
  serializeSigningIdentity,
  SIGNING_IDENTITY_V2_VERSION,
  SIGNING_IDENTITY_VERSION,
} from "@alcove/signing/signingIdentity";
import type { MlDsa87Support } from "@alcove/signing/mlDsa87";
import type { SigningIdentity } from "@alcove/signing/signingIdentity";
import { loadSigningIdentity } from "@alcove/party-files/signingIdentityFile";

import { handler } from "../../../src/commands/fingerprint";
import { captureProcessExit } from "../../exitCapture";
import {
  captureStdio,
  snapshotDiagnosticSinkAndLevel,
} from "../../loggingTestSupport";

// `alcove signing fingerprint` makes v2 identities, dual or ECDSA-only by the
// signing probe (docs/spec/SIGNED_RECEIPT.md, "Where a runtime offers
// ML-DSA-87"), and leaves one already there as it is. The probe is injected.

const SIGNS: MlDsa87Support = {
  verifies: async () => true,
  signs: async () => true,
};
const CANNOT_SIGN: MlDsa87Support = {
  verifies: async () => true,
  signs: async () => false,
};

let dir: string;

snapshotDiagnosticSinkAndLevel();

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-fp-format-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Run the handler from `dir`, collecting stdout, stderr and the exit. */
async function run(
  options: Record<string, unknown>,
  mlDsa87: MlDsa87Support = SIGNS,
): Promise<{ stdout: string; stderr: string; thrown: unknown }> {
  const { stdoutWrites, stderrWrites, restore } = captureStdio();
  const logSpy = vi
    .spyOn(console, "log")
    .mockImplementation((...args: unknown[]) => {
      stdoutWrites.push(args.map((a) => String(a)).join(" ") + "\n");
    });
  const exitSpy = captureProcessExit();
  const cwd = process.cwd();
  let thrown: unknown;
  try {
    process.chdir(dir);
    await handler(
      { _: [], $0: "alcove", force: false, ...options } as Arguments,
      { mlDsa87 },
    );
  } catch (err) {
    thrown = err;
  } finally {
    process.chdir(cwd);
    exitSpy.mockRestore();
    logSpy.mockRestore();
    restore();
  }
  return {
    stdout: stdoutWrites.join(""),
    stderr: stderrWrites.join(""),
    thrown,
  };
}

function written(idPath: string): {
  version: string;
  mlDsaPrivateKey?: unknown;
} {
  return JSON.parse(fs.readFileSync(idPath, "utf8")) as {
    version: string;
  };
}

async function saveIdentity(
  name: string,
  identity: SigningIdentity,
): Promise<{ idPath: string; fingerprint: string }> {
  const idPath = path.join(dir, name);
  fs.writeFileSync(idPath, serializeSigningIdentity(identity), { mode: 0o600 });
  return {
    idPath,
    fingerprint: await computeCertificateFingerprint(identity.certificate),
  };
}

const v1Identity = (label = "Party A") =>
  generateSigningIdentity(label, { format: "v1" });

describe("the fingerprint a --force run replaces", () => {
  const noteOf = (fingerprint: string) =>
    `The previous fingerprint is ${fingerprint}. Receipts the previous key ` +
    "signed verify only with it, so keep a note of it.";

  test("is stated in the new-key warning, and --json keeps its one line", async () => {
    const { idPath, fingerprint } = await saveIdentity(
      "id.json",
      await v1Identity(),
    );
    const forced = await run({
      "identity-file": idPath,
      force: true,
      json: true,
      "log-level": "warn",
    });
    expect(forced.thrown).toBeUndefined();
    expect(forced.stderr).toContain("This is a new signing key");
    expect(forced.stderr).toContain(noteOf(fingerprint));
    const made = await loadSigningIdentity(idPath);
    expect(JSON.parse(forced.stdout)).toEqual({
      version: FINGERPRINT_OUTPUT_VERSION,
      fingerprint: await computeCertificateFingerprint(made!.certificate),
      boundIdentity: "Party A",
    });
  });

  test("is stated for a dual key replaced where the runtime cannot sign with ML-DSA-87", async () => {
    const { idPath, fingerprint } = await saveIdentity(
      "id.json",
      await generateSigningIdentity("Party A", {
        format: "v2",
        mlDsa87: SIGNS,
      }),
    );
    const forced = await run(
      { "identity-file": idPath, force: true, "log-level": "warn" },
      CANNOT_SIGN,
    );
    expect(forced.thrown).toBeUndefined();
    expect(forced.stderr).toContain("its ML-DSA-87 key cannot sign here");
    expect(forced.stderr).toContain(noteOf(fingerprint));
    expect(forced.stderr).not.toContain("This is a new signing key");
  });

  test.each([
    {
      name: "is not JSON",
      content: async () => "{ not valid json",
    },
    {
      name: "has a certificate whose signature does not verify",
      content: async () => {
        const id = await v1Identity();
        return JSON.stringify({
          ...id,
          certificate: { ...id.certificate, identity: "Party B" },
        });
      },
    },
  ])("is not mentioned where the old file $name", async ({ content }) => {
    const idPath = path.join(dir, "id.json");
    fs.writeFileSync(idPath, await content(), { mode: 0o600 });
    const forced = await run({
      "identity-file": idPath,
      identity: "Party A",
      force: true,
      "log-level": "warn",
    });
    expect(forced.thrown).toBeUndefined();
    expect(forced.stderr).toContain("Replacing the signing key at ");
    expect(forced.stderr).not.toContain("previous");
  });
});

describe("making an identity", () => {
  test.each([
    { probe: SIGNS, dual: true, ecdsaAlone: "" },
    {
      probe: CANNOT_SIGN,
      dual: false,
      ecdsaAlone: " It signs with ECDSA P-256 alone.",
    },
  ])(
    "create and --force write a v2 identity, dual: $dual, and name one that signs with ECDSA alone",
    async ({ probe, dual, ecdsaAlone }) => {
      const idPath = path.join(dir, "id.json");
      const created = await run(
        { "identity-file": idPath, identity: "Party A" },
        probe,
      );
      expect(created.thrown).toBeUndefined();
      expect(created.stderr).toContain(
        `Made your signing key for Party A at ${idPath}. Keep it private.` +
          `${ecdsaAlone}\n`,
      );
      expect(written(idPath).version).toBe(SIGNING_IDENTITY_V2_VERSION);
      expect(written(idPath).mlDsaPrivateKey !== undefined).toBe(dual);
      const first = await loadSigningIdentity(idPath);
      expect(isDualCertificate(first!.certificate)).toBe(dual);
      expect(created.stdout).toBe(
        `${await computeCertificateFingerprint(first!.certificate)}\n`,
      );

      const forced = await run({ "identity-file": idPath, force: true }, probe);
      expect(forced.thrown).toBeUndefined();
      expect(forced.stderr).toContain(
        `Made a new signing key for Party A at ${idPath}. Keep it private.` +
          `${ecdsaAlone}\n`,
      );
      const second = await loadSigningIdentity(idPath);
      expect(written(idPath).version).toBe(SIGNING_IDENTITY_V2_VERSION);
      expect(isDualCertificate(second!.certificate)).toBe(dual);
      expect(second!.certificate.identity).toBe("Party A");
      expect(forced.stdout).not.toBe(created.stdout);
    },
  );

  test("a v1 identity loads and is not rewritten", async () => {
    const { idPath, fingerprint } = await saveIdentity(
      "id.json",
      await v1Identity(),
    );
    const before = fs.readFileSync(idPath);
    const statBefore = fs.statSync(idPath);
    const result = await run({ "identity-file": idPath });
    expect(result.thrown).toBeUndefined();
    expect(result.stdout).toBe(`${fingerprint}\n`);
    expect(result.stderr).toContain("It signs with ECDSA P-256 alone.");
    expect(fs.readFileSync(idPath).equals(before)).toBe(true);
    expect(fs.statSync(idPath).mtimeMs).toBe(statBefore.mtimeMs);
    expect(written(idPath).version).toBe(SIGNING_IDENTITY_VERSION);
  });
});

describe("--json", () => {
  /** The one line `stdout` holds, parsed. */
  function jsonLine(stdout: string): unknown {
    expect(stdout.endsWith("\n")).toBe(true);
    expect(stdout.slice(0, -1)).not.toContain("\n");
    return JSON.parse(stdout);
  }

  test("the line holds the fingerprint and the name, loaded or created", async () => {
    const { idPath, fingerprint } = await saveIdentity(
      "id.json",
      await v1Identity(),
    );
    const loaded = await run({ "identity-file": idPath, json: true });
    expect(jsonLine(loaded.stdout)).toEqual({
      version: FINGERPRINT_OUTPUT_VERSION,
      fingerprint,
      boundIdentity: "Party A",
    });
    const newPath = path.join(dir, "new.json");
    const created = await run({
      "identity-file": newPath,
      identity: "Party B",
      json: true,
    });
    expect(created.thrown).toBeUndefined();
    const made = await loadSigningIdentity(newPath);
    expect(jsonLine(created.stdout)).toEqual({
      version: FINGERPRINT_OUTPUT_VERSION,
      fingerprint: await computeCertificateFingerprint(made!.certificate),
      boundIdentity: "Party B",
    });
  });

  test.each([
    { kind: "v1", make: v1Identity },
    {
      kind: "dual v2",
      make: (label: string) =>
        generateSigningIdentity(label, { format: "v2", mlDsa87: SIGNS }),
    },
  ])(
    "the name of a $kind identity is the one it is bound to, in printable ASCII, and reading it leaves the file as it was",
    async ({ make }) => {
      const label = "Ag\u00e9nce \u202e\u009b\u001b[31m\n\ud83d\ude00 A";
      const { idPath, fingerprint } = await saveIdentity(
        "id.json",
        await make(label),
      );
      fs.utimesSync(idPath, 1_000_000_000, 1_000_000_000);
      const bytes = fs.readFileSync(idPath);
      const before = fs.statSync(idPath, { bigint: true });
      const { stdout, thrown } = await run({
        "identity-file": idPath,
        json: true,
      });
      expect(thrown).toBeUndefined();
      expect(stdout).toMatch(/^[\x20-\x7e]+\n$/);
      expect(jsonLine(stdout)).toMatchObject({
        fingerprint,
        boundIdentity: label,
      });
      const after = fs.statSync(idPath, { bigint: true });
      expect(fs.readFileSync(idPath).equals(bytes)).toBe(true);
      expect([after.ino, after.mtimeNs, after.ctimeNs]).toEqual([
        before.ino,
        before.mtimeNs,
        before.ctimeNs,
      ]);
      expect(fs.readdirSync(dir)).toEqual(["id.json"]);
    },
  );

  test("the name is the key's own, not an --identity given for a key already there", async () => {
    const { idPath } = await saveIdentity("id.json", await v1Identity());
    const { stdout } = await run({
      "identity-file": idPath,
      identity: "Party B",
      json: true,
    });
    expect(jsonLine(stdout)).toMatchObject({ boundIdentity: "Party A" });
  });
});
