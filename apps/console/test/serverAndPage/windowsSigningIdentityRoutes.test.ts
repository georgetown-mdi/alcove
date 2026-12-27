import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  serializeSigningIdentity,
} from "@alcove/core/records/signingIdentity";
import { SIGNING_IDENTITY_BROWSE_PURPOSE } from "@alcove/console-job-api/mountBrowsePurpose";

import { JobManager } from "@jobs/jobManager";
import { fetchJobRendezvous } from "@psi/jobClient/workInputClient";
import { resolveSigningFingerprint } from "@psi/jobClient/signingIdentityClient";
import { resolveWorkingFolderFileChoice } from "@jobs/workingFolderFileChoice";
import { signingIdentityPath } from "@jobs/signingIdentity";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { route as CoverageRoute } from "../../src/server/routes/inputs/coverage";
import { route as FingerprintRoute } from "../../src/server/routes/signing/fingerprint";
import { route as FolderEntriesRoute } from "../../src/server/routes/mounts/folder/entries";
import { route as ProfileRoute } from "../../src/server/routes/inputs/profile";
import { route as RendezvousRoute } from "../../src/server/routes/rendezvous";
import { route as SecretsEntriesRoute } from "../../src/server/routes/mounts/secrets/entries";

import { STUB_CLI_PATH, fingerprintJsonLine } from "../utils/jobFixtures";
import { stubPlatform } from "../utils/stubPlatform";

// The account's folder is the POSIX one under a scratch XDG_CONFIG_HOME, as in
// test/unit/jobs/windowsSigningIdentity.unit.test.ts.
vi.mock(
  "@alcove/cli-contract/signing-identity-location",
  async (importOriginal) => {
    const { posixSigningFolder } = await import("../utils/posixSigningFolder");
    return posixSigningFolder(await importOriginal());
  },
);

const { scratchDir, cleanup } = trackScratchDirs();

const state = globalThis as {
  jobManagerInstance?: JobManager;
  jobRendezvousProvisioning?: unknown;
  jobSecretsDirConfig?: unknown;
  jobInputDirConfig?: unknown;
};

const ACCOUNT_FILE = "alcove-signing-identity.json";

let configHome: string;
let accountFolder: string;
let dataRoot: string;
let sharedFolder: string;

beforeEach(() => {
  configHome = scratchDir("windows-account");
  accountFolder = path.join(configHome, "alcove");
  dataRoot = scratchDir("windows-data");
  sharedFolder = scratchDir("windows-shared");
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
  vi.stubEnv("XDG_CONFIG_HOME", configHome);
  vi.stubEnv("ALCOVE_SIGNING_DIR", "");
  vi.stubEnv("JOB_DATA_ROOT", dataRoot);
  vi.stubEnv("JOB_RENDEZVOUS_DIR", sharedFolder);
  vi.stubEnv("JOB_CLI_BINARY", STUB_CLI_PATH);
  state.jobManagerInstance = new JobManager({
    dataRoot,
    binaryPath: STUB_CLI_PATH,
    jobRendezvousDir: sharedFolder,
    childEnv: {
      STUB_FD3_EVENTS: "[]",
      STUB_FINGERPRINT_STDOUT: fingerprintJsonLine(OWN_FINGERPRINT),
    },
  });
  stubPlatform("win32");
});

afterEach(() => {
  state.jobManagerInstance?.shutdown();
  state.jobManagerInstance = undefined;
  state.jobRendezvousProvisioning = undefined;
  state.jobSecretsDirConfig = undefined;
  state.jobInputDirConfig = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  cleanup();
});

const OWN_FINGERPRINT = "B".repeat(42) + "A";

type Handler = (context: {
  request: Request;
  params: Record<string, string>;
}) => Promise<Response> | Response;

/** The console's API as the page's `fetch` reaches it. */
const consoleFetch = (async (url: string, init: RequestInit = {}) => {
  const { pathname } = new URL(url, "http://localhost");
  const routes = [
    CoverageRoute,
    ProfileRoute,
    FingerprintRoute,
    RendezvousRoute,
    FolderEntriesRoute,
    SecretsEntriesRoute,
  ];
  const route = routes.find((candidate) => candidate.path === pathname);
  const handlers = route?.handlers as Record<string, Handler | undefined>;
  const handler = handlers[init.method ?? "GET"];
  if (handler === undefined) throw new Error(`no route for ${url}`);
  const headers = new Headers(init.headers);
  headers.set("host", "localhost");
  return handler({
    request: new Request(new URL(url, "http://localhost"), {
      ...init,
      headers,
    }),
    params: {},
  });
}) as typeof fetch;

async function get(url: string): Promise<Record<string, unknown>> {
  return (await (await consoleFetch(url)).json()) as Record<string, unknown>;
}

async function fingerprint(
  body: Record<string, unknown> = { identity: "Agency A" },
): Promise<Record<string, unknown>> {
  const response = await consoleFetch("/api/jobs/signing/fingerprint", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return (await response.json()) as Record<string, unknown>;
}

/** The image, with nothing mounted at the folder it names. */
function inImageUnmounted(): void {
  stubPlatform("linux");
  vi.stubEnv("ALCOVE_SIGNING_DIR", path.join(configHome, "not-mounted"));
}

function putAccountKey(): void {
  fs.mkdirSync(accountFolder, { recursive: true });
  fs.writeFileSync(path.join(accountFolder, ACCOUNT_FILE), "PRIVATE");
}

describe("the fingerprint answer", () => {
  test("names the account's file and folder on Windows", async () => {
    putAccountKey();
    expect(await fingerprint()).toEqual({
      status: "ok",
      fingerprint: OWN_FINGERPRINT,
      created: false,
      identityFileName: ACCOUNT_FILE,
      identityFolder: accountFolder,
      boundIdentity: "Agency A",
    });
  });

  test("reads the key in the account's folder before one in the working folder", async () => {
    fs.mkdirSync(accountFolder, { recursive: true });
    const account = await generateSigningIdentity("County Registrar");
    fs.writeFileSync(
      path.join(accountFolder, ACCOUNT_FILE),
      serializeSigningIdentity(account),
    );
    fs.writeFileSync(
      signingIdentityPath(dataRoot),
      serializeSigningIdentity(await generateSigningIdentity("Agency B")),
    );
    expect(await get("/api/jobs/signing/fingerprint")).toEqual({
      status: "ok",
      fingerprint: await computeCertificateFingerprint(account.certificate),
      boundIdentity: "County Registrar",
    });
  });

  test("names the working folder on Windows for a key left there", async () => {
    const file = signingIdentityPath(dataRoot);
    fs.writeFileSync(file, "PRIVATE");
    const before = fs.readFileSync(file);
    expect(await fingerprint()).toEqual({
      status: "ok",
      fingerprint: OWN_FINGERPRINT,
      created: false,
      identityFileName: path.basename(file),
      identityFolder: dataRoot,
      boundIdentity: "Agency A",
    });
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    expect(fs.existsSync(accountFolder)).toBe(false);
  });

  test("names the picked file alone on Windows", async () => {
    const secrets = scratchDir("windows-secrets");
    fs.writeFileSync(
      path.join(secrets, "mine.json"),
      serializeSigningIdentity(await generateSigningIdentity("Agency A")),
    );
    state.jobManagerInstance?.shutdown();
    state.jobManagerInstance = new JobManager({
      dataRoot,
      binaryPath: STUB_CLI_PATH,
      jobSecretsDir: secrets,
      childEnv: { STUB_FD3_EVENTS: "[]" },
    });
    const answer = await fingerprint({
      identity: "Agency A",
      identityLocation: { mount: "secrets", subPath: ["mine.json"] },
    });
    expect(answer).toMatchObject({
      status: "ok",
      identityFileName: "mine.json",
    });
    expect(answer).not.toHaveProperty("identityFolder");
  });

  test("names no folder in the image with no signing folder mounted", async () => {
    inImageUnmounted();
    putAccountKey();
    expect(JSON.stringify(await fingerprint())).toBe(
      JSON.stringify({
        status: "ok",
        fingerprint: OWN_FINGERPRINT,
        created: true,
        identityFileName: ".alcove-signing-identity.json",
        boundIdentity: "Agency A",
      }),
    );
  });

  test("is one the page reads", async () => {
    putAccountKey();
    await expect(
      resolveSigningFingerprint("Agency A", {}, consoleFetch),
    ).resolves.toEqual({
      kind: "ok",
      fingerprint: OWN_FINGERPRINT,
      created: false,
      identityFileName: ACCOUNT_FILE,
      identityFolder: accountFolder,
      boundIdentity: "Agency A",
    });
  });
});

describe("the rendezvous report", () => {
  const account = (inSharedFolder: boolean) => ({
    folder: accountFolder,
    fileName: ACCOUNT_FILE,
    inSharedFolder,
    inSharedFolderUncertain: false,
    alsoInWorkingFolder: false,
  });

  test("names the account's place before a key is there, and after", async () => {
    for (const make of [() => undefined, putAccountKey]) {
      make();
      expect(await get("/api/jobs/rendezvous")).toMatchObject({
        configured: true,
        sharesDataRoot: false,
        signingFolderIdentity: account(false),
      });
    }
  });

  test("says that a shared folder holds the account's folder", async () => {
    vi.stubEnv("JOB_RENDEZVOUS_DIR", configHome);
    expect(await get("/api/jobs/rendezvous")).toMatchObject({
      sharesDataRoot: false,
      signingFolderIdentity: account(true),
    });
  });

  test("says that a shared folder holds the file the key's name links to", async () => {
    const target = path.join(sharedFolder, "key.json");
    fs.writeFileSync(target, "PRIVATE");
    fs.mkdirSync(accountFolder, { recursive: true });
    fs.symlinkSync(target, path.join(accountFolder, ACCOUNT_FILE));
    expect(await get("/api/jobs/rendezvous")).toMatchObject({
      signingFolderIdentity: account(true),
    });
  });

  test("follows a key that appears in the working folder between two requests", async () => {
    expect(await get("/api/jobs/rendezvous")).toHaveProperty(
      "signingFolderIdentity",
    );
    fs.writeFileSync(signingIdentityPath(dataRoot), "PRIVATE");
    const keptInWorkingFolder = await get("/api/jobs/rendezvous");
    expect(keptInWorkingFolder).not.toHaveProperty("signingFolderIdentity");
    expect(keptInWorkingFolder).toHaveProperty("onWindows", true);
    putAccountKey();
    expect(await get("/api/jobs/rendezvous")).toHaveProperty(
      "signingFolderIdentity",
    );
  });

  test("says that the working folder holds another key, and not that it holds a copy", async () => {
    putAccountKey();
    const folderKey = signingIdentityPath(dataRoot);
    for (const [content, alsoInWorkingFolder] of [
      ["OTHER", true],
      ["PRIVATE", false],
    ] as const) {
      fs.writeFileSync(folderKey, content);
      expect(await get("/api/jobs/rendezvous")).toMatchObject({
        signingFolderIdentity: { ...account(false), alsoInWorkingFolder },
      });
    }
  });

  test("names the account's place where no exchange can run over a shared folder", async () => {
    vi.stubEnv("JOB_RENDEZVOUS_DIR", sharedFolder);
    vi.stubEnv("JOB_RENDEZVOUS_OUTBOUND_DIR", sharedFolder);
    expect(await get("/api/jobs/rendezvous")).toEqual({
      configured: false,
      problem: expect.any(String) as string,
      onWindows: true,
      signingFolderIdentity: account(false),
    });
    await expect(fetchJobRendezvous(consoleFetch)).resolves.toEqual({
      configured: false,
      problem: expect.any(String) as string,
      onWindows: true,
      signingFolderIdentity: account(false),
    });
  });

  test("names no signing folder in the image with none mounted", async () => {
    inImageUnmounted();
    putAccountKey();
    const name = path.basename(sharedFolder);
    expect(JSON.stringify(await get("/api/jobs/rendezvous"))).toBe(
      JSON.stringify({
        configured: true,
        sharesDataRoot: false,
        sharesDataRootUncertain: false,
        hasOwnSharedFolder: true,
        locator: name,
        folderName: name,
      }),
    );
  });

  test("is one the page reads", async () => {
    await expect(fetchJobRendezvous(consoleFetch)).resolves.toMatchObject({
      configured: true,
      sharesDataRoot: false,
    });
  });
});

describe("the listings a credential is picked from", () => {
  const names = async (url: string): Promise<Array<string>> => {
    const { entries } = await get(url);
    return (entries as Array<{ name: string }>).map(({ name }) => name);
  };

  test("leave out the account's key at any level of the secrets folder", async () => {
    putAccountKey();
    fs.writeFileSync(path.join(accountFolder, "password"), "pw");
    const url = "/api/jobs/mounts/secrets/entries";
    vi.stubEnv("JOB_SECRETS_DIR", accountFolder);
    expect(await names(url)).toEqual(["password"]);
    expect(
      await names(`${url}?purpose=${SIGNING_IDENTITY_BROWSE_PURPOSE}`),
    ).toEqual([ACCOUNT_FILE, "password"]);
    inImageUnmounted();
    expect(await names(url)).toEqual([ACCOUNT_FILE, "password"]);

    stubPlatform("win32");
    vi.stubEnv("ALCOVE_SIGNING_DIR", "");
    state.jobSecretsDirConfig = undefined;
    vi.stubEnv("JOB_SECRETS_DIR", configHome);
    expect(await names(`${url}?subPath=alcove`)).toEqual(["password"]);
  });

  test("leave out the account's key where its folder is in the working folder", async () => {
    vi.stubEnv("XDG_CONFIG_HOME", dataRoot);
    accountFolder = path.join(dataRoot, "alcove");
    putAccountKey();
    fs.writeFileSync(path.join(accountFolder, "password"), "pw");
    expect(
      await names("/api/jobs/mounts/folder/entries?subPath=alcove"),
    ).toEqual(["password"]);
  });

  test.each(["terms-update", "invitation"])(
    "leave out the account's key from the %s choice, and a link to it",
    async (purpose) => {
      vi.stubEnv("JOB_DATA_ROOT", accountFolder);
      putAccountKey();
      fs.writeFileSync(path.join(accountFolder, "terms.yaml"), "x");
      fs.symlinkSync(
        path.join(accountFolder, ACCOUNT_FILE),
        path.join(accountFolder, "linked.yaml"),
      );
      expect(
        await names(`/api/jobs/mounts/folder/entries?purpose=${purpose}`),
      ).toEqual(["terms.yaml"]);
      for (const name of [ACCOUNT_FILE, "linked.yaml"])
        expect(resolveWorkingFolderFileChoice(accountFolder, name)).toEqual({
          kind: "file-unavailable",
        });
    },
  );
});

describe("the reads of an input file", () => {
  test("answer the account's key as a file that is not there", async () => {
    vi.stubEnv("JOB_INPUT_DIR", accountFolder);
    putAccountKey();
    fs.writeFileSync(path.join(accountFolder, "people.csv"), "PRIVATE\n1\n");
    const statuses = async (name: string): Promise<Array<number>> => [
      (await consoleFetch(`/api/jobs/inputs/profile?name=${name}`)).status,
      (
        await consoleFetch("/api/jobs/inputs/coverage", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name,
            standardization: [{ input: "PRIVATE", output: "a", steps: [] }],
          }),
        })
      ).status,
    ];
    expect(await statuses("people.csv")).toEqual([200, 200]);
    expect(await statuses(ACCOUNT_FILE)).toEqual([404, 404]);
  });
});
