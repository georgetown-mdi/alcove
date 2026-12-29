import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";

import {
  INVITATION_BROWSE_PURPOSE,
  SIGNING_IDENTITY_BROWSE_PURPOSE,
  TERMS_UPDATE_BROWSE_PURPOSE,
  VERIFY_BROWSE_PURPOSE,
} from "@alcove/console-job-api/mountBrowsePurpose";
import { MAX_TERMS_UPDATE_TEXT_LENGTH } from "@alcove/console-job-api/termsUpdate";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { route as FolderEntriesRoute } from "../../../src/server/routes/mounts/folder/entries";
import { route as SecretsEntriesRoute } from "../../../src/server/routes/mounts/secrets/entries";

import { STUB_CLI_PATH } from "../../utils/jobFixtures";

const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();

/** A name shaped like a job folder's, which only the working folder reserves. */
const JOB_ID_SHAPED_NAME = "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  removeScratchDirs();
  (globalThis as { jobSecretsDirConfig?: unknown }).jobSecretsDirConfig =
    undefined;
});

type Handlers = Record<
  string,
  (ctx: { request: Request; params: Record<string, string> }) => unknown
>;

function handlersOf(route: { handlers: unknown }): Handlers {
  const handlers = route.handlers;
  if (typeof handlers !== "object" || handlers === null)
    throw new Error("route exposes no plain handlers object");
  return handlers as Handlers;
}

/** Enable the job API (console build + data root). Returns the data root. */
function enable(secretsDir?: string): string {
  const dataRoot = scratchDir("mount-data");
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
  vi.stubEnv("JOB_DATA_ROOT", dataRoot);
  vi.stubEnv("JOB_CLI_BINARY", STUB_CLI_PATH);
  if (secretsDir !== undefined) vi.stubEnv("JOB_SECRETS_DIR", secretsDir);
  return dataRoot;
}

/** A secrets mount holding a loose file and an .ssh dir with a key. */
function secretsMount(): string {
  const mount = scratchDir("secrets");
  fs.writeFileSync(path.join(mount, "partner-password"), "s3cret\n");
  fs.mkdirSync(path.join(mount, ".ssh"));
  fs.writeFileSync(path.join(mount, ".ssh", "id_ed25519"), "PRIVATE\n");
  return mount;
}

/** Build the entries request with each subPath segment as a repeated param. */
function entriesRequest(segments: Array<string>): Request {
  const url = new URL("http://localhost/api/jobs/mounts/secrets/entries");
  for (const segment of segments) url.searchParams.append("subPath", segment);
  // A synthetic Request sets no Host; the gate's loopback allowlist needs one.
  return new Request(url, { headers: { host: "localhost" } });
}

async function entries(segments: Array<string> = []): Promise<Response> {
  return (await handlersOf(SecretsEntriesRoute).GET({
    request: entriesRequest(segments),
    params: {},
  })) as Response;
}

describe("GET /api/jobs/mounts/secrets/entries", () => {
  test("is 404 when the API is disabled", async () => {
    vi.stubEnv("JOB_DATA_ROOT", "");
    expect((await entries()).status).toBe(404);
  });

  test("unconfigured mount is configured:false, the input-listing shape family", async () => {
    enable();
    const response = await entries();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({
      configured: false,
      readable: true,
      entries: [],
    });
  });

  test("lists the mount root with kinds, dot-dir included", async () => {
    const mount = secretsMount();
    enable(mount);
    const response = await entries();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      configured: true,
      readable: true,
      entries: [
        { name: ".ssh", kind: "dir" },
        { name: "partner-password", kind: "file" },
      ],
    });
  });

  test("navigates into a dot-prefixed subdirectory via repeated subPath", async () => {
    const mount = secretsMount();
    enable(mount);
    const response = await entries([".ssh"]);
    expect(await response.json()).toEqual({
      configured: true,
      readable: true,
      entries: [{ name: "id_ed25519", kind: "file" }],
    });
  });

  test("a credential browse leaves the console's own names out of the top level only", async () => {
    const mount = secretsMount();
    fs.writeFileSync(path.join(mount, ".alcove-signing-identity.json"), "x");
    fs.writeFileSync(path.join(mount, ".alcove.key"), "x");
    fs.writeFileSync(path.join(mount, JOB_ID_SHAPED_NAME), "x");
    fs.writeFileSync(
      path.join(mount, ".ssh", ".alcove-signing-identity.json"),
      "x",
    );
    enable(mount);
    expect(await (await entries()).json()).toEqual({
      configured: true,
      readable: true,
      entries: [
        { name: ".ssh", kind: "dir" },
        { name: JOB_ID_SHAPED_NAME, kind: "file" },
        { name: "partner-password", kind: "file" },
      ],
    });
    expect((await (await entries([".ssh"])).json()).entries).toContainEqual({
      name: ".alcove-signing-identity.json",
      kind: "file",
    });
  });

  test("a signing identity browse keeps the identity file in the listing", async () => {
    const mount = secretsMount();
    fs.writeFileSync(path.join(mount, ".alcove-signing-identity.json"), "x");
    enable(mount);
    const request = entriesRequest([]);
    const url = new URL(request.url);
    url.searchParams.append("purpose", SIGNING_IDENTITY_BROWSE_PURPOSE);
    const response = (await handlersOf(SecretsEntriesRoute).GET({
      request: new Request(url, { headers: { host: "localhost" } }),
      params: {},
    })) as Response;
    expect((await response.json()).entries).toContainEqual({
      name: ".alcove-signing-identity.json",
      kind: "file",
    });
  });

  test("an escaping subpath is readable:false, empty", async () => {
    const mount = secretsMount();
    enable(mount);
    const response = await entries([".."]);
    expect(await response.json()).toEqual({
      configured: true,
      readable: false,
      entries: [],
    });
  });
});

async function folderEntries(segments: Array<string> = []): Promise<Response> {
  const url = new URL("http://localhost/api/jobs/mounts/folder/entries");
  for (const segment of segments) url.searchParams.append("subPath", segment);
  return (await handlersOf(FolderEntriesRoute).GET({
    request: new Request(url, { headers: { host: "localhost" } }),
    params: {},
  })) as Response;
}

describe("GET /api/jobs/mounts/folder/entries", () => {
  test("is 404 when the API is disabled", async () => {
    vi.stubEnv("JOB_DATA_ROOT", "");
    expect((await folderEntries()).status).toBe(404);
  });

  test("lists the working folder, whether or not a secrets mount is set", async () => {
    const dataRoot = enable();
    fs.writeFileSync(path.join(dataRoot, "sftp-password.txt"), "x");
    fs.mkdirSync(path.join(dataRoot, "keys"));
    const response = await folderEntries();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({
      configured: true,
      readable: true,
      entries: [
        { name: "keys", kind: "dir" },
        { name: "sftp-password.txt", kind: "file" },
      ],
    });
  });

  test("leaves out the console's own files and job directories", async () => {
    const dataRoot = enable();
    fs.writeFileSync(path.join(dataRoot, ".alcove.key"), "secret");
    fs.writeFileSync(path.join(dataRoot, "alcove.yaml"), "x");
    fs.writeFileSync(path.join(dataRoot, "alcove.yaml.previous"), "x");
    fs.writeFileSync(
      path.join(dataRoot, ".alcove-signing-identity.json"),
      "PRIVATE",
    );
    fs.mkdirSync(path.join(dataRoot, "0b9b3a0e-6f0d-4c58-9a57-3f0e1f3c7a11"));
    fs.writeFileSync(path.join(dataRoot, "sftp-password.txt"), "x");
    expect(await (await folderEntries()).json()).toEqual({
      configured: true,
      readable: true,
      entries: [{ name: "sftp-password.txt", kind: "file" }],
    });
  });

  test("keeps the job directories and the configuration for a verify browse", async () => {
    const dataRoot = enable();
    fs.writeFileSync(path.join(dataRoot, "alcove.yaml"), "x");
    fs.mkdirSync(path.join(dataRoot, JOB_ID_SHAPED_NAME));
    const url = new URL("http://localhost/api/jobs/mounts/folder/entries");
    url.searchParams.append("purpose", VERIFY_BROWSE_PURPOSE);
    const response = (await handlersOf(FolderEntriesRoute).GET({
      request: new Request(url, { headers: { host: "localhost" } }),
      params: {},
    })) as Response;
    expect(await response.json()).toEqual({
      configured: true,
      readable: true,
      entries: [
        { name: JOB_ID_SHAPED_NAME, kind: "dir" },
        { name: "alcove.yaml", kind: "file" },
      ],
    });
  });

  test("an invitation browse lists what a terms update browse lists", async () => {
    const dataRoot = enable();
    fs.writeFileSync(path.join(dataRoot, "invitation.txt"), "x");
    fs.writeFileSync(path.join(dataRoot, "records.csv"), "x");
    fs.writeFileSync(path.join(dataRoot, ".invitation"), "x");
    fs.writeFileSync(path.join(dataRoot, ".alcove.key"), "secret");
    fs.writeFileSync(path.join(dataRoot, "alcove.yaml"), "x");
    fs.mkdirSync(path.join(dataRoot, "inbox"));
    fs.writeFileSync(path.join(dataRoot, "inbox", "nested.txt"), "x");
    const listing = async (purpose: string, segments: Array<string>) => {
      const url = new URL("http://localhost/api/jobs/mounts/folder/entries");
      for (const segment of segments)
        url.searchParams.append("subPath", segment);
      url.searchParams.append("purpose", purpose);
      return (await (
        (await handlersOf(FolderEntriesRoute).GET({
          request: new Request(url, { headers: { host: "localhost" } }),
          params: {},
        })) as Response
      ).json()) as unknown;
    };
    expect(await listing(INVITATION_BROWSE_PURPOSE, [])).toEqual({
      configured: true,
      readable: true,
      entries: [
        { name: "invitation.txt", kind: "file" },
        { name: "records.csv", kind: "file" },
      ],
    });
    for (const segments of [[], ["inbox"]])
      expect(await listing(INVITATION_BROWSE_PURPOSE, segments)).toEqual(
        await listing(TERMS_UPDATE_BROWSE_PURPOSE, segments),
      );
  });

  test("a terms update browse lists only the top level's files a terms update may be chosen from", async () => {
    const dataRoot = enable();
    fs.writeFileSync(path.join(dataRoot, "terms-update.txt"), "x");
    fs.writeFileSync(path.join(dataRoot, "records.csv"), "x");
    fs.writeFileSync(path.join(dataRoot, "exchange.log"), "x");
    fs.writeFileSync(
      path.join(dataRoot, "alcove-record-2026-12-27T14-05-09-123Z.json"),
      "x",
    );
    fs.writeFileSync(path.join(dataRoot, ".update"), "x");
    fs.writeFileSync(path.join(dataRoot, ".alcove.key"), "secret");
    fs.writeFileSync(path.join(dataRoot, "alcove.yaml"), "x");
    fs.mkdirSync(path.join(dataRoot, "inbox"));
    fs.writeFileSync(path.join(dataRoot, "inbox", "nested.txt"), "x");
    fs.mkdirSync(path.join(dataRoot, JOB_ID_SHAPED_NAME));
    const listing = async (segments: Array<string>) => {
      const url = new URL("http://localhost/api/jobs/mounts/folder/entries");
      for (const segment of segments)
        url.searchParams.append("subPath", segment);
      url.searchParams.append("purpose", TERMS_UPDATE_BROWSE_PURPOSE);
      return (await (
        (await handlersOf(FolderEntriesRoute).GET({
          request: new Request(url, { headers: { host: "localhost" } }),
          params: {},
        })) as Response
      ).json()) as unknown;
    };
    expect(await listing([])).toEqual({
      configured: true,
      readable: true,
      entries: [
        { name: "records.csv", kind: "file" },
        { name: "terms-update.txt", kind: "file" },
      ],
    });
    expect(await listing(["inbox"])).toEqual({
      configured: true,
      readable: false,
      entries: [],
    });
  });

  test("a terms update browse leaves out a link out of the folder, and keeps a link inside it and a file too large to read", async () => {
    const dataRoot = enable();
    const outside = path.join(scratchDir("outside"), "update.txt");
    fs.writeFileSync(outside, "x");
    fs.symlinkSync(outside, path.join(dataRoot, "linked-out.txt"));
    fs.writeFileSync(path.join(dataRoot, "from-partner.txt"), "x");
    fs.symlinkSync(
      path.join(dataRoot, "from-partner.txt"),
      path.join(dataRoot, "linked-in.txt"),
    );
    fs.writeFileSync(
      path.join(dataRoot, "large.csv"),
      "A".repeat(MAX_TERMS_UPDATE_TEXT_LENGTH + 1),
    );
    const url = new URL("http://localhost/api/jobs/mounts/folder/entries");
    url.searchParams.append("purpose", TERMS_UPDATE_BROWSE_PURPOSE);
    const response = (await handlersOf(FolderEntriesRoute).GET({
      request: new Request(url, { headers: { host: "localhost" } }),
      params: {},
    })) as Response;
    expect(await response.json()).toEqual({
      configured: true,
      readable: true,
      entries: [
        { name: "from-partner.txt", kind: "file" },
        { name: "large.csv", kind: "file" },
        { name: "linked-in.txt", kind: "file" },
      ],
    });
  });

  test("a terms update browse leaves out a link to the key file, alcove.yaml, a dot file or a file in a subfolder", async () => {
    const dataRoot = enable();
    fs.writeFileSync(path.join(dataRoot, ".alcove.key"), "secret");
    fs.writeFileSync(path.join(dataRoot, "alcove.yaml"), "x");
    fs.writeFileSync(path.join(dataRoot, ".update"), "x");
    fs.mkdirSync(path.join(dataRoot, "inbox"));
    fs.writeFileSync(path.join(dataRoot, "inbox", "nested.txt"), "x");
    fs.writeFileSync(path.join(dataRoot, "from-partner.txt"), "x");
    for (const [link, target] of [
      ["key.txt", ".alcove.key"],
      ["config.txt", "alcove.yaml"],
      ["dot.txt", ".update"],
      ["nested.txt", path.join("inbox", "nested.txt")],
      ["linked-in.txt", "from-partner.txt"],
    ])
      fs.symlinkSync(path.join(dataRoot, target), path.join(dataRoot, link));
    const url = new URL("http://localhost/api/jobs/mounts/folder/entries");
    url.searchParams.append("purpose", TERMS_UPDATE_BROWSE_PURPOSE);
    const response = (await handlersOf(FolderEntriesRoute).GET({
      request: new Request(url, { headers: { host: "localhost" } }),
      params: {},
    })) as Response;
    expect(await response.json()).toEqual({
      configured: true,
      readable: true,
      entries: [
        { name: "from-partner.txt", kind: "file" },
        { name: "linked-in.txt", kind: "file" },
      ],
    });
  });

  test("an escaping subpath is readable:false, empty", async () => {
    enable();
    expect(await (await folderEntries([".."])).json()).toEqual({
      configured: true,
      readable: false,
      entries: [],
    });
  });
});
