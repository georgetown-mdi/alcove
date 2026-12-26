import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { UsageError } from "@alcove/errors/errors";
import { generateSigningIdentity } from "@alcove/core/records/signingIdentity";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  loadSigningCertificate,
  loadSigningIdentity,
  saveSigningIdentity,
} from "@alcove/party-files/signingIdentityFile";
import { nextStepBeneathFailure } from "../../src/util/exit";
import { pathAsShellWord } from "../platformPaths";

// This runtime does ML-DSA-87; the loader is put on one that verifies it and
// cannot sign with it, as a runtime without ML-DSA-87 signing would be.
vi.mock("@alcove/core/records/signingIdentity", async (importActual) => {
  const actual =
    await importActual<typeof import("@alcove/core/records/signingIdentity")>();
  return {
    ...actual,
    parseSigningIdentity: (raw: unknown) =>
      actual.parseSigningIdentity(raw, {
        mlDsa87: { verifies: async () => true, signs: async () => false },
      }),
  };
});

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-sign-mldsa-test-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a dual identity is refused for signing where ML-DSA-87 signing is unavailable, naming the remedy", async () => {
  const idPath = path.join(dir, "signing-identity.json");
  const id = await generateSigningIdentity("Party A", { format: "v2" });
  saveSigningIdentity(idPath, id);

  const err = await loadSigningIdentity(idPath).then(
    () => undefined,
    (caught: unknown) => caught,
  );
  const expected =
    `signing key file at ${idPath} holds an ML-DSA-87 key, and this runtime ` +
    "cannot sign with ML-DSA-87. Sign with it where ML-DSA-87 signing is " +
    "available, or replace it with the command below, with NAME the identity " +
    "your agreed terms name (linkage_terms.identity). The replacement has a new key " +
    "without ML-DSA-87 and a new fingerprint, which every partner who pinned " +
    "the old one must pin again.";
  expect(err).toBeInstanceOf(UsageError);
  expect((err as Error).message).toBe(expected);
  expect(sanitizeErrorForDisplay(err)).toBe(expected);
  expect(nextStepBeneathFailure(err)).toBe(
    `  alcove signing fingerprint --identity-file=${pathAsShellWord(idPath)} --force --identity NAME`,
  );
  expect(await loadSigningCertificate(idPath)).toEqual(id.certificate);
});

test("a v1 identity still loads there", async () => {
  const idPath = path.join(dir, "signing-identity.json");
  const id = await generateSigningIdentity("Party A", { format: "v1" });
  saveSigningIdentity(idPath, id);
  expect((await loadSigningIdentity(idPath))?.certificate).toEqual(
    id.certificate,
  );
});
