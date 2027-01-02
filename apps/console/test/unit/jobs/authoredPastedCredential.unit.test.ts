import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { AuthoredResources } from "@jobs/authoredResources";
import { setupSftpCredentialScratchDir } from "@jobs/sftpScratch";

import { TEST_HOST_KEY_FINGERPRINT } from "../../utils/jobFixtures";

const { scratchDir, cleanup } = trackScratchDirs();

let dataRoot: string;
let scratch: string;
let resources: AuthoredResources;

beforeEach(() => {
  const base = scratchDir("authored-pasted");
  dataRoot = path.join(base, "work");
  fs.mkdirSync(dataRoot);
  scratch = setupSftpCredentialScratchDir(
    path.join(base, "credentials"),
    dataRoot,
    [],
  );
  resources = new AuthoredResources(
    { dataRoot, jobSecretsDir: undefined, credentialScratchDir: scratch },
    {
      rendezvousLegs: () => [],
      openedDocument: () => undefined,
      shutdownCompleted: () => false,
    },
  );
});

afterEach(cleanup);

/** Save a connection signing in with `credential`. */
function save(credential: Record<string, unknown>, rest = {}): void {
  resources.authorSftpServer({
    host: "sftp.example.org",
    username: "linkage",
    path: "/exchange",
    hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
    credential: { credType: "password", ...credential },
    ...rest,
  });
}

/** Save a connection with a pasted password, and answer the file it is in. */
function paste(): string {
  save({ kind: "raw", value: "pasted-secret" });
  const [name] = fs.readdirSync(scratch);
  return path.join(scratch, name);
}

describe("a connection naming a credential pasted earlier by its path", () => {
  test("keeps the file until the connection is cleared", () => {
    const pasted = paste();
    save({ kind: "ref", ref: `@${pasted}` });
    expect(fs.readFileSync(pasted, "utf8")).toBe("pasted-secret");
    save({ kind: "ref", ref: `@${pasted}` });
    expect(fs.existsSync(pasted)).toBe(true);
    expect(resources.authoredMaterializedCredentialPaths).toEqual([pasted]);
    resources.clearAuthoredSftpServer();
    expect(fs.readdirSync(scratch)).toEqual([]);
  });

  test("keeps a key passphrase named by its path beside a key pasted with it", () => {
    const pasted = paste();
    save(
      { kind: "raw", value: "pasted-key", credType: "private_key" },
      { privateKeyPassphrase: { kind: "ref", ref: `@${pasted}` } },
    );
    expect(fs.existsSync(pasted)).toBe(true);
    expect(fs.readdirSync(scratch)).toHaveLength(2);
  });

  test("keeps the file where the path leads to it through a link", () => {
    const pasted = paste();
    const link = path.join(path.dirname(scratch), "linked");
    fs.symlinkSync(scratch, link);
    save({ kind: "ref", ref: `@${path.join(link, path.basename(pasted))}` });
    expect(fs.existsSync(pasted)).toBe(true);
    expect(resources.authoredMaterializedCredentialPaths).toEqual([pasted]);
  });

  test("a refused save deletes neither the file nor the hold on it", () => {
    const pasted = paste();
    expect(() => {
      save({ kind: "ref", ref: `@${pasted}` }, { hostKeyFingerprint: "" });
    }).toThrow();
    resources.releasePastedCredentials();
    expect(fs.existsSync(pasted)).toBe(true);
  });
});
