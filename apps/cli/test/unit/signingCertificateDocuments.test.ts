import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";

import {
  boundIdentityOf,
  certificateOnlyLoadCases,
} from "@alcove/core/testing/records/signingIdentityDocuments";
import { loadSigningCertificate } from "@alcove/party-files/signingIdentityFile";

// The certificate-only load over the set of documents the core module imported
// above holds. apps/console/test/interop/signingKeyRead.test.ts drives the same
// set through `alcove signing fingerprint --json`.

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-bound-identity-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the certificate-only load reports the name each document names", async () => {
  const cases = await certificateOnlyLoadCases();
  const reported: Record<string, string | undefined> = {};
  const owed: Record<string, string | undefined> = {};
  for (const [id, one] of Object.entries(cases)) {
    const identityPath = path.join(dir, `${id}.json`);
    if (one.document !== null)
      fs.writeFileSync(identityPath, one.document, { mode: 0o600 });
    reported[id] = await boundIdentityOf(
      async () => (await loadSigningCertificate(identityPath))?.identity,
    );
    owed[id] = one.bound ?? undefined;
  }
  // Compared as whole records rather than case by case, so a case the loop
  // never reached fails here instead of passing unnoticed.
  expect(reported).toStrictEqual(owed);
});
