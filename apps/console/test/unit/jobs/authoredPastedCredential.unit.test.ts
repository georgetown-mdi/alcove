import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { AuthoredResources } from "@jobs/authoredResources";
import { JobManager } from "@jobs/jobManager";
import { setupSftpCredentialScratchDir } from "@jobs/sftpScratch";

import {
  STUB_CLI_PATH,
  TEST_HOST_KEY_FINGERPRINT,
  inviteInputDir,
  inviteStubEnv,
  sftpInvitationRequest,
} from "../../utils/jobFixtures";

const { scratchDir, cleanup } = trackScratchDirs();

let dataRoot: string;
let scratch: string;
let resources: AuthoredResources;

/** Resources over `dataRoot` whose pasted credentials are in `folder`. */
function resourcesOver(folder: string): AuthoredResources {
  return new AuthoredResources(
    { dataRoot, jobSecretsDir: undefined, credentialScratchDir: folder },
    {
      rendezvousLegs: () => [],
      openedDocument: () => undefined,
      shutdownCompleted: () => false,
    },
  );
}

beforeEach(() => {
  const base = scratchDir("authored-pasted");
  dataRoot = path.join(base, "work");
  fs.mkdirSync(dataRoot);
  scratch = setupSftpCredentialScratchDir(
    path.join(base, "credentials"),
    dataRoot,
    [],
  );
  resources = resourcesOver(scratch);
});

afterEach(cleanup);

/** The body of a connection signing in with `credential`. */
function connection(credential: Record<string, unknown>, rest = {}) {
  return {
    host: "sftp.example.org",
    username: "linkage",
    path: "/exchange",
    hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
    credential: { credType: "password", ...credential },
    ...rest,
  };
}

/** Save a connection signing in with `credential`. */
function save(credential: Record<string, unknown>, rest = {}): void {
  resources.authorSftpServer(connection(credential, rest));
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

  test.each([
    [
      "a file link",
      (pasted: string) => {
        const link = path.join(scratch, "linked");
        fs.symlinkSync(pasted, link);
        return link;
      },
    ],
    [
      "a directory link",
      (pasted: string) => {
        const link = path.join(scratch, "linked");
        fs.symlinkSync(scratch, link);
        return path.join(link, path.basename(pasted));
      },
    ],
  ])(
    "keeps the file where %s inside the scratch folder leads to it",
    (_label, through) => {
      const pasted = paste();
      save({ kind: "ref", ref: `@${through(pasted)}` });
      expect(fs.readFileSync(pasted, "utf8")).toBe("pasted-secret");
      expect(fs.readdirSync(scratch)).toEqual([path.basename(pasted)]);
      expect(resources.authoredMaterializedCredentialPaths).toEqual([pasted]);
    },
  );

  test("a mint writes nothing beside a file outside that a directory link inside the scratch folder leads to", async () => {
    const outside = scratchDir("outside");
    fs.writeFileSync(path.join(outside, "key"), "operator-secret\n");
    // In a directory no console made, which a sweep leaves alone.
    fs.mkdirSync(path.join(scratch, "keys"));
    const link = path.join(scratch, "keys", "link");
    fs.symlinkSync(outside, link);
    const manager = new JobManager({
      dataRoot,
      jobInputDir: inviteInputDir(scratchDir),
      binaryPath: STUB_CLI_PATH,
      childEnv: await inviteStubEnv(),
      credentialScratchDir: scratch,
    });
    try {
      manager.authorSftpServer(
        connection({ kind: "ref", ref: `@${path.join(link, "key")}` }),
      );
      await manager.mintInvitation(sftpInvitationRequest());
      expect(fs.readdirSync(outside)).toEqual(["key"]);
    } finally {
      await manager.shutdown();
    }
  });

  test.each([
    ["a file that is not there", () => {}],
    [
      "a link to nothing",
      (file: string) => {
        fs.symlinkSync(path.join(dataRoot, "nowhere"), file);
      },
    ],
  ])("takes %s in the scratch folder as written", (_label, make) => {
    // The scratch folder reached through a link, so the written path is not
    // under the folder's real path.
    const linked = path.join(path.dirname(scratch), "linked");
    fs.symlinkSync(scratch, linked);
    make(path.join(scratch, "gone"));
    const written = path.join(linked, "gone");
    expect(
      resourcesOver(linked).namedPastedCredentials(
        { password: `@${written}` },
        dataRoot,
      ),
    ).toEqual([written]);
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
