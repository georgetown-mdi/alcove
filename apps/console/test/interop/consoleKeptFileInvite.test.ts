import fs from "node:fs";
import http from "node:http";
import path from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";
import { parse, parseDocument } from "yaml";

import {
  InvitationRefusedError,
  JobRendezvousUnavailableError,
} from "@jobs/jobErrors";
import {
  cliEntry,
  expectCliSucceeded,
  startCli,
} from "@alcove/testkit/cliParty";
import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";
import { JobManager } from "@jobs/jobManager";
import { decodeInvitation } from "@alcove/core/config/invitation";
import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { TEST_INVITE_INPUT_NAME, inviteInputDir } from "../utils/jobFixtures";

import type { AddressInfo } from "node:net";

/**
 * An invitation the console creates over an `alcove.yaml` kept in its working
 * folder, with the facts it needs of that file read by the real `alcove config
 * show` and the invitation made by the real `alcove invite`.
 */

const { scratchDir, cleanup } = trackScratchDirs();
const managers: Array<JobManager> = [];
const servers: Array<http.Server> = [];

let dataRoot: string;
let inputDir: string;
let configPath: string;

beforeEach(async () => {
  dataRoot = scratchDir("kept-invite");
  inputDir = inviteInputDir(scratchDir);
  configPath = path.join(dataRoot, JOB_FILE_NAMES.config);
  expectCliSucceeded(
    await startCli({
      args: [
        "init",
        "--identity",
        "Agency A, a@agency-a.example",
        "sftp://kept.sftp.test/drop",
        path.join(inputDir, TEST_INVITE_INPUT_NAME),
      ],
      cwd: dataRoot,
      timeoutMs: 60_000,
    }),
    "init",
  );
});

afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.shutdown();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
  cleanup();
});

/** Set each block of `blocks` in the kept `alcove.yaml`. */
function keep(blocks: Record<string, unknown>): void {
  const document = parseDocument(fs.readFileSync(configPath, "utf8"));
  for (const [key, value] of Object.entries(blocks)) document.set(key, value);
  fs.writeFileSync(configPath, document.toString());
}

/** Create an invitation as the page asks for one over a kept file, its
 * `channel` one the file need not name. */
function mint(options: { sharedFolder?: string } = {}) {
  const manager = new JobManager({
    dataRoot,
    binaryPath: cliEntry,
    jobInputDir: inputDir,
    ...(options.sharedFolder !== undefined
      ? {
          jobRendezvousDir: options.sharedFolder,
          jobRendezvousFolderNames: { folderName: "agency-drop" },
        }
      : {}),
  });
  managers.push(manager);
  return manager.mintInvitation({
    channel: "sftp",
    side: "inviter",
    inputFile: { name: TEST_INVITE_INPUT_NAME },
    lifetimeSeconds: 3600,
  });
}

const RETAINED = {
  retain_files: true,
  timestamp_in_filename: true,
  lockless_rendezvous: true,
};

test.each([
  {
    channel: "sftp",
    connection: {
      channel: "sftp",
      server: { host: "kept.sftp.test", username: "linkage", path: "/drop" },
    },
    lockless: false,
  },
  {
    channel: "sftp",
    connection: {
      channel: "sftp",
      server: { host: "kept.sftp.test", username: "linkage", path: "/drop" },
      options: RETAINED,
    },
    lockless: true,
  },
  {
    channel: "webrtc",
    connection: { channel: "webrtc", server: { host: "peers.test" } },
    lockless: false,
  },
])(
  "over a kept $channel file whose lockless rendezvous is $lockless, it states both",
  async ({ channel, connection, lockless }) => {
    keep({ connection });
    const minted = await mint();
    expect(minted.filesKept).toEqual([JOB_FILE_NAMES.config]);
    expect(minted.locklessRendezvous).toBe(lockless);
    expect(
      (await decodeInvitation(minted.token)).connectionEndpoint?.channel,
    ).toBe(channel);
    expect(fs.existsSync(path.join(dataRoot, JOB_FILE_NAMES.key))).toBe(true);
  },
);

test("over a kept file whose provision block has mode create, it names the server the file states", async () => {
  keep({
    connection: {
      channel: "sftp",
      server: {
        host: "kept.sftp.test",
        username: "linkage",
        provision: { mode: "create", host: "api.kept.test" },
      },
    },
  });
  const minted = await mint();
  expect(
    (await decodeInvitation(minted.token)).connectionEndpoint,
  ).toMatchObject({ channel: "sftp", host: "kept.sftp.test" });
});

test("over a kept shared-folder file, it gives the folder the console's name for it", async () => {
  const sharedFolder = scratchDir("kept-invite-shared");
  keep({ connection: { channel: "filedrop", path: sharedFolder } });
  const minted = await mint({ sharedFolder });
  expect(minted.locklessRendezvous).toBe(false);
  expect(
    (await decodeInvitation(minted.token)).connectionEndpoint,
  ).toMatchObject({ channel: "filedrop", path: "agency-drop" });
});

test("over a kept shared-folder file with no shared folder mounted, it is refused and writes nothing", async () => {
  keep({ connection: { channel: "filedrop", path: scratchDir("unmounted") } });
  const before = fs.readFileSync(configPath);
  await expect(mint()).rejects.toBeInstanceOf(JobRendezvousUnavailableError);
  expect(fs.readdirSync(dataRoot)).toEqual([JOB_FILE_NAMES.config]);
  expect(fs.readFileSync(configPath)).toEqual(before);
});

test("over a kept file the command refuses, it is refused with the command's reason and writes nothing", async () => {
  keep({ connection: { channel: "filedrop", path: "not/absolute" } });
  const before = fs.readFileSync(configPath);
  const error: unknown = await mint().catch((thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(InvitationRefusedError);
  const refused = error as InvitationRefusedError;
  expect(refused.cliMessage).toContain("path must be an absolute path");
  expect(refused.filesKept).toEqual([JOB_FILE_NAMES.config]);
  expect(fs.readdirSync(dataRoot)).toEqual([JOB_FILE_NAMES.config]);
  expect(fs.readFileSync(configPath)).toEqual(before);
});

test("over a kept file whose terms no exchange can use, it is refused naming the setting and writes nothing", async () => {
  const { linkage_terms: terms } = parse(
    fs.readFileSync(configPath, "utf8"),
  ) as {
    linkage_terms: { linkage_keys: Array<{ elements: Array<object> }> };
  };
  const [first] = terms.linkage_keys;
  first.elements[0] = {
    ...first.elements[0],
    transform: [{ function: "trim_whitespace", params: { chars: "x" } }],
  };
  keep({ linkage_terms: terms });
  const before = fs.readFileSync(configPath);
  const error: unknown = await mint().catch((thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(InvitationRefusedError);
  expect((error as InvitationRefusedError).cliMessage).toContain(
    "a setting Alcove does not have in a transform step of linkage key 1",
  );
  expect(fs.readdirSync(dataRoot)).toEqual([JOB_FILE_NAMES.config]);
  expect(fs.readFileSync(configPath)).toEqual(before);
});

/** A loopback stand-in for the Vault calls `alcove invite` makes on an empty
 * secret: the Kubernetes sign-in, the read, and the write, whose stored key
 * file `stored` answers. */
async function emptyVault(): Promise<{
  address: string;
  stored: () => string | undefined;
}> {
  let stored: string | undefined;
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      const [status, answer] = request.url?.endsWith("/login")
        ? [200, { auth: { client_token: "vault-token" } }]
        : request.method === "GET"
          ? [404, { errors: [] }]
          : [200, { data: { version: 1 } }];
      if (status === 200 && !request.url?.endsWith("/login"))
        stored = (JSON.parse(body) as { data: { key_file: string } }).data
          .key_file;
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(answer));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const { port } = server.address() as AddressInfo;
  return { address: `http://127.0.0.1:${port}`, stored: () => stored };
}

test("over a kept file naming a key_store, the secret is saved there and no key file is written", async () => {
  const vault = await emptyVault();
  const tokenFile = path.join(scratchDir("kept-invite-token"), "token");
  fs.writeFileSync(tokenFile, "service-account-token\n", { mode: 0o600 });
  keep({
    key_store: {
      backend: "vault",
      address: vault.address,
      path: "alcove/agency-a",
      auth: {
        method: "kubernetes",
        role: "alcove-agency-a",
        service_account_token: `@${tokenFile}`,
      },
    },
  });
  const minted = await mint();
  expect(fs.readdirSync(dataRoot)).toEqual([JOB_FILE_NAMES.config]);
  expect(vault.stored()).toContain(
    (await decodeInvitation(minted.token)).sharedSecret,
  );
});
