import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { FINGERPRINT_REGEX } from "@alcove/core/config/signing";

import {
  createSigningIdentity,
  getSigningIdentity,
  loadSigningIdentityFile,
} from "@psi/signingIdentityStore";

import { expectCliSucceeded, startCli } from "@alcove/testkit/cliParty";

import { createFakeIndexedDb } from "../utils/fakeIndexedDb";

import type { CliRun } from "@alcove/testkit/cliParty";

/**
 * A signing identity moved between the browser's store and the real `alcove`:
 * the file the browser offers when it makes an identity loads in the command
 * line under the same fingerprint, and the file `alcove identity fingerprint` makes
 * loads in the browser under the fingerprint the command line printed.
 */

let workdir: string;

beforeEach(() => {
  workdir = mkdtempSync(path.join(tmpdir(), "alcove-signing-identity-"));
  vi.stubGlobal("indexedDB", createFakeIndexedDb().factory);
});

afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(workdir, { recursive: true, force: true });
});

/** The fingerprint `alcove identity fingerprint` printed: its one line of that shape. */
function printedFingerprint(run: CliRun): string {
  const lines = run.output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => FINGERPRINT_REGEX.test(line));
  expect(lines, run.output).toHaveLength(1);
  return lines[0];
}

async function fingerprintOf(
  identityPath: string,
  extra: Array<string> = [],
): Promise<string> {
  const run = await startCli({
    args: [
      "identity",
      "fingerprint",
      "--identity-file",
      identityPath,
      ...extra,
    ],
    cwd: workdir,
    timeoutMs: 60_000,
  });
  expectCliSucceeded(run, "fingerprint");
  return printedFingerprint(run);
}

test("an identity the browser wrote to a file at creation loads in the command line with the same fingerprint", async () => {
  const { identity, file } = await createSigningIdentity("County Health Dept");
  const identityPath = path.join(workdir, file.fileName);
  writeFileSync(identityPath, file.contents(), { mode: 0o600 });
  chmodSync(identityPath, 0o600);
  file.discard();

  expect(await fingerprintOf(identityPath)).toBe(identity.fingerprint);
});

test("an identity the command line made loads in the browser with the fingerprint it printed", async () => {
  const identityPath = path.join(workdir, "alcove-signing-identity.json");
  const fingerprint = await fingerprintOf(identityPath, [
    "--identity",
    "County Health Dept",
  ]);

  const { identity, added } = await loadSigningIdentityFile(
    readFileSync(identityPath, "utf8"),
  );
  expect(added).toBe(true);
  expect(identity.fingerprint).toBe(fingerprint);
  expect(identity.name).toBe("County Health Dept");
  expect(
    (await getSigningIdentity(fingerprint))?.handle.privateKey.extractable,
  ).toBe(false);
});
