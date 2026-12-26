import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  parseSigningIdentity,
  serializeSigningIdentity,
} from "@alcove/core/records/signingIdentity";
import { certificateOnlyLoadCases } from "@alcove/core/testing/records/signingIdentityDocuments";
import { cliEntry } from "@alcove/testkit/cliParty";
import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  readSigningKey,
  runSigningFingerprint,
  signingIdentityPath,
} from "@jobs/signingIdentity";

import { JobManager } from "@jobs/jobManager";

// What the console learns of a signing key from the real `alcove signing
// fingerprint --json`, over each document an identity file can hold.

const { scratchDir, cleanup } = trackScratchDirs();

let dataRoot: string;
let identityPath: string;

beforeEach(() => {
  dataRoot = scratchDir("key-read-data");
  identityPath = signingIdentityPath(dataRoot);
});

afterEach(cleanup);

const read = (filePath = identityPath) =>
  readSigningKey({ binaryPath: cliEntry, identityPath: filePath });

/** What a write to `filePath`, or a replacement of it, would change. */
function stateOf(filePath: string) {
  const { ino, mtimeNs, ctimeNs } = fs.statSync(filePath, { bigint: true });
  return { ino, mtimeNs, ctimeNs, text: fs.readFileSync(filePath, "utf8") };
}

test("the read names the party each document names, and changes none", async () => {
  const folder = scratchDir("key-read-documents");
  const answered: Record<string, unknown> = {};
  const owed: Record<string, unknown> = {};
  for (const [id, one] of Object.entries(await certificateOnlyLoadCases())) {
    const filePath = path.join(folder, `${id}.json`);
    if (one.document === null) {
      answered[id] = await read(filePath);
      owed[id] = { kind: "absent" };
      expect(fs.existsSync(filePath)).toBe(false);
      continue;
    }
    fs.writeFileSync(filePath, one.document, { mode: 0o600 });
    const before = stateOf(filePath);
    const answer = await read(filePath);
    expect(stateOf(filePath)).toEqual(before);
    answered[id] =
      answer.kind === "ok" ? { name: answer.boundIdentity } : answer;
    // The command loads the private key as a run does, so a file whose key
    // cannot sign is refused though its certificate names a party.
    owed[id] =
      one.bound === null || id === "privateKeyNotAKey"
        ? { kind: "unreadable" }
        : { name: one.bound };
  }
  expect(answered).toStrictEqual(owed);
});

describe("the working folder's alcove.yaml", () => {
  test.each([
    ["one that does not parse", "signing: [ unclosed"],
    ["one naming another party", "linkage_terms:\n  identity: Evil Partner\n"],
  ])("does not change the read: %s", async (_case, config) => {
    fs.writeFileSync(path.join(dataRoot, "alcove.yaml"), config);
    const identity = await generateSigningIdentity("Agency A");
    fs.writeFileSync(identityPath, serializeSigningIdentity(identity), {
      mode: 0o600,
    });
    const manager = new JobManager({ dataRoot, binaryPath: cliEntry });
    expect(await manager.readDefaultSigningKey()).toEqual({
      kind: "ok",
      fingerprint: await computeCertificateFingerprint(identity.certificate),
      boundIdentity: "Agency A",
    });
    await manager.shutdown();
  });
});

test.skipIf(process.platform === "win32")(
  "an upgrade whose certificate export failed is reported with both fingerprints",
  async () => {
    const predecessor = await generateSigningIdentity("Agency A", {
      format: "v1",
    });
    fs.writeFileSync(identityPath, serializeSigningIdentity(predecessor), {
      mode: 0o600,
    });
    // A link to nothing: the export's path looks free before the upgrade, and
    // the exclusive create after it is refused.
    const exportPath = path.join(dataRoot, "alcove-certificate.json");
    fs.symlinkSync(path.join(dataRoot, "nowhere"), exportPath);
    const result = await runSigningFingerprint({
      binaryPath: cliEntry,
      dataRoot,
      identityPath,
      exportPath,
      upgrade: true,
    });
    const upgraded = await parseSigningIdentity(
      JSON.parse(fs.readFileSync(identityPath, "utf8")),
    );
    expect(result).toEqual({
      kind: "ok",
      fingerprint: await computeCertificateFingerprint(upgraded.certificate),
      created: false,
      certificateExported: false,
      boundIdentity: "Agency A",
      replacedFingerprint: await computeCertificateFingerprint(
        predecessor.certificate,
      ),
      certificateExportFailed: true,
    });
  },
);
