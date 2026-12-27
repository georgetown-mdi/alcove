import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import {
  NamedSigningIdentityChangedError,
  consoleSigningIdentityPaths,
  namedIdentityFile,
  resolveSigningIdentityPath,
} from "@jobs/signingIdentity";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  serializeSigningIdentity,
} from "@alcove/core/records/signingIdentity";
import {
  fetchSharedSigningKeys,
  resolveSigningFingerprint,
} from "@psi/jobClient/signingIdentityClient";
import { HANDOFF_SIGNING_IDENTITY_PLACEHOLDER } from "@alcove/printed-run-commands/handoffBindPaths";
import { JobManager } from "@jobs/jobManager";
import { resolveWorkingFolderFileChoice } from "@jobs/workingFolderFileChoice";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { route as FingerprintRoute } from "../../src/server/routes/signing/fingerprint";
import { route as FolderEntriesRoute } from "../../src/server/routes/mounts/folder/entries";
import { route as InputsRoute } from "../../src/server/routes/inputs/index";
import { route as SecretsEntriesRoute } from "../../src/server/routes/mounts/secrets/entries";
import { route as SigningSharedRoute } from "../../src/server/routes/signing/shared";

import { STUB_CLI_PATH, validLinkageTerms } from "../utils/jobFixtures";

import type { JobSigningIdentityLocation } from "@alcove/console-job-api/intentSchemas";

// The signing key file the working folder's alcove.yaml names, whatever its
// name: which file it is, that it is only read, and that everything that
// refuses, hides or warns of the console's own key covers it.

const { scratchDir, cleanup } = trackScratchDirs();
const state = globalThis as {
  jobManagerInstance?: JobManager;
  jobSecretsDirConfig?: unknown;
  jobInputDirConfig?: unknown;
};

let dataRoot: string;
let argvFile: string;

beforeEach(() => {
  dataRoot = scratchDir("named-data");
  argvFile = path.join(scratchDir("named-argv"), "argv.json");
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
  vi.stubEnv("JOB_DATA_ROOT", dataRoot);
  vi.stubEnv("JOB_CLI_BINARY", STUB_CLI_PATH);
  state.jobManagerInstance = new JobManager({
    dataRoot,
    binaryPath: STUB_CLI_PATH,
    jobRendezvousDir: dataRoot,
    childEnv: { STUB_FD3_EVENTS: "[]", STUB_ARGV_FILE: argvFile },
  });
});

afterEach(() => {
  state.jobManagerInstance?.shutdown();
  state.jobManagerInstance = undefined;
  state.jobSecretsDirConfig = undefined;
  state.jobInputDirConfig = undefined;
  vi.unstubAllEnvs();
  cleanup();
});

const manager = () => state.jobManagerInstance!;

/** The working folder's alcove.yaml, with `signing` as its block. */
function writeConfiguration(signing: Record<string, unknown>): void {
  fs.writeFileSync(
    path.join(dataRoot, "alcove.yaml"),
    stringifyYaml({
      connection: { channel: "filedrop", path: dataRoot },
      linkage_terms: snakeizeKeys(validLinkageTerms()),
      signing,
    }),
  );
}

const nameKey = (identityFile: string) =>
  writeConfiguration({ mode: "certificate", identity_file: identityFile });

const locationOf = (identityFile: string): JobSigningIdentityLocation => ({
  mount: "configuration",
  identityFile,
});

async function writeKey(filePath: string): Promise<string> {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const identity = await generateSigningIdentity("Agency A");
  fs.writeFileSync(filePath, serializeSigningIdentity(identity), {
    mode: 0o600,
  });
  return computeCertificateFingerprint(identity.certificate);
}

/** The console's API as the page's `fetch` reaches it. */
const consoleFetch = (async (url: string, init: RequestInit = {}) => {
  const target = new URL(url, "http://localhost");
  const route = [
    FingerprintRoute,
    FolderEntriesRoute,
    InputsRoute,
    SecretsEntriesRoute,
    SigningSharedRoute,
  ].find((candidate) => candidate.path === target.pathname);
  const handlers = route?.handlers as
    | Record<
        string,
        | ((context: { request: Request; params: object }) => Promise<Response>)
        | undefined
      >
    | undefined;
  const handler = handlers?.[init.method ?? "GET"];
  if (handler === undefined) throw new Error(`no route for ${url}`);
  const headers = new Headers(init.headers);
  headers.set("host", "localhost");
  return handler({
    request: new Request(target, { ...init, headers }),
    params: {},
  });
}) as typeof fetch;

/** Every file name anywhere in a listing's answer. */
async function listed(url: string): Promise<string> {
  const response = await consoleFetch(url);
  expect(response.status).toBe(200);
  return response.text();
}

describe("the file alcove.yaml names", () => {
  test("is read under either spelling, in any mode, and without the schema", () => {
    for (const signing of [
      { mode: "certificate", identity_file: "agency.json" },
      { mode: "none", identity_file: "agency.json" },
      { identityFile: "agency.json", unknown_setting: 1 },
    ]) {
      writeConfiguration(signing);
      expect(namedIdentityFile(dataRoot)).toBe("agency.json");
    }
  });

  test("is none where the file is missing, is not YAML, or names no path", () => {
    expect(namedIdentityFile(dataRoot)).toBeUndefined();
    fs.writeFileSync(path.join(dataRoot, "alcove.yaml"), "signing: [ open");
    expect(namedIdentityFile(dataRoot)).toBeUndefined();
    for (const identity_file of [
      undefined,
      "",
      7,
      ["agency.json"],
      HANDOFF_SIGNING_IDENTITY_PLACEHOLDER,
    ]) {
      writeConfiguration({ mode: "certificate", identity_file });
      expect(namedIdentityFile(dataRoot)).toBeUndefined();
    }
  });

  test("is the path the command line resolves it to from the working folder", () => {
    const other = scratchDir("named-other");
    fs.mkdirSync(path.join(other, "sub"));
    fs.symlinkSync(path.join(other, "sub"), path.join(dataRoot, "link"));
    fs.mkdirSync(path.join(dataRoot, "keys"));
    for (const [written, resolved] of [
      ["agency.json", path.join(dataRoot, "agency.json")],
      ["./keys/agency.json", path.join(dataRoot, "keys", "agency.json")],
      ["keys/../agency.json", path.join(dataRoot, "agency.json")],
      // The system follows the link before the "..".
      ["link/../agency.json", path.join(other, "agency.json")],
      [path.join(other, "agency.json"), path.join(other, "agency.json")],
    ]) {
      nameKey(written);
      const found = resolveSigningIdentityPath({
        dataRoot,
        secretsDir: undefined,
        location: locationOf(written),
      });
      expect(found).toBe(
        written.includes("..")
          ? path.join(
              fs.realpathSync(path.dirname(resolved)),
              path.basename(resolved),
            )
          : resolved,
      );
      expect(consoleSigningIdentityPaths(dataRoot)).toContain(found);
    }
  });

  test("is refused once alcove.yaml names another, so no request names a path", () => {
    nameKey("agency.json");
    for (const asked of ["/etc/hosts", "other.json", "./agency.json"])
      expect(() =>
        resolveSigningIdentityPath({
          dataRoot,
          secretsDir: undefined,
          location: locationOf(asked),
        }),
      ).toThrow(NamedSigningIdentityChangedError);
  });
});

describe("the fingerprint of the file alcove.yaml names", () => {
  const ask = (identityFile: string) =>
    resolveSigningFingerprint(
      "Agency A",
      { identityLocation: locationOf(identityFile) },
      consoleFetch,
    );

  test.each(["agency.json", "keys/agency.json"])(
    "%s is read, with no name given that a key could be made under",
    async (identityFile) => {
      const fingerprint = await writeKey(path.join(dataRoot, identityFile));
      nameKey(identityFile);
      expect(await ask(identityFile)).toEqual({
        kind: "ok",
        fingerprint,
        created: false,
        boundIdentity: "Agency A",
      });
      const argv = fs.readFileSync(argvFile, "utf8");
      expect(argv).not.toContain("--identity=");
      expect(argv).not.toContain("Agency A");
    },
  );

  test("a missing one is reported, with no command run and no key made", async () => {
    const elsewhere = scratchDir("named-elsewhere");
    fs.symlinkSync(
      path.join(elsewhere, "gone.json"),
      path.join(dataRoot, "linked.json"),
    );
    for (const identityFile of [
      "agency.json",
      "keys/agency.json",
      "linked.json",
    ]) {
      nameKey(identityFile);
      expect(await ask(identityFile)).toEqual({ kind: "absent" });
    }
    expect(fs.existsSync(argvFile)).toBe(false);
    expect(fs.readdirSync(dataRoot).sort()).toEqual([
      "alcove.yaml",
      "linked.json",
    ]);
    expect(fs.readdirSync(elsewhere)).toEqual([]);
  });

  test("one alcove.yaml no longer names is refused, saying so", async () => {
    await writeKey(path.join(dataRoot, "agency.json"));
    nameKey("other.json");
    const answer = await ask("agency.json");
    expect(answer).toMatchObject({ kind: "invalid" });
    expect(JSON.stringify(answer)).toContain("Open the configuration again");
    expect(fs.existsSync(argvFile)).toBe(false);
  });
});

describe("a key alcove.yaml names is kept from every other use", () => {
  test.each(["agency.json", "keys/agency.json"])(
    "no listing offers %s, and naming it as a file to open is refused",
    async (identityFile) => {
      await writeKey(path.join(dataRoot, identityFile));
      const beside = path.join(
        dataRoot,
        path.dirname(identityFile),
        "beside.csv",
      );
      fs.writeFileSync(beside, "a,b\n1,2\n");
      fs.symlinkSync(
        path.join(dataRoot, identityFile),
        path.join(dataRoot, "linked.csv"),
      );
      nameKey(identityFile);
      vi.stubEnv("JOB_INPUT_DIR", dataRoot);
      vi.stubEnv("JOB_SECRETS_DIR", path.dirname(beside));
      const folder = path.dirname(identityFile);
      const listings = [
        "/api/jobs/inputs",
        `/api/jobs/mounts/folder/entries${folder === "." ? "" : `?subPath=${folder}`}`,
        "/api/jobs/mounts/folder/entries?purpose=terms-update",
        "/api/jobs/mounts/secrets/entries",
      ];
      for (const url of listings) {
        const names = await listed(url);
        expect(names, url).not.toContain("agency.json");
        expect(names, url).not.toContain("linked.csv");
      }
      expect(await listed(listings[1])).toContain("beside.csv");
      expect(resolveWorkingFolderFileChoice(dataRoot, "linked.csv")).toEqual({
        kind: "file-unavailable",
      });
      if (folder === ".")
        expect(resolveWorkingFolderFileChoice(dataRoot, identityFile)).toEqual({
          kind: "file-unavailable",
        });
    },
  );

  test("it is refused as an SFTP credential", async () => {
    await writeKey(path.join(dataRoot, "keys", "agency.json"));
    nameKey("keys/agency.json");
    expect(() =>
      manager().authorSftpServer({
        host: "sftp.example.org",
        username: "linkage",
        path: "/exchange",
        hostKeyFingerprint: `SHA256:${"A".repeat(43)}`,
        credential: {
          kind: "ref",
          ref: `@${path.join(dataRoot, "keys", "agency.json")}`,
          credType: "private_key",
        },
      }),
    ).toThrow(/your signing key file/);
  });
});

describe("the shared-folder warning", () => {
  const shared = (identityLocation?: JobSigningIdentityLocation) =>
    fetchSharedSigningKeys("console", identityLocation, consoleFetch);

  test.each(["agency.json", "keys/agency.json"])(
    "covers %s, whether or not the page has the file open",
    async (identityFile) => {
      await writeKey(path.join(dataRoot, identityFile));
      nameKey(identityFile);
      for (const location of [undefined, locationOf(identityFile)])
        expect(await shared(location)).toEqual({
          kind: "answered",
          sharedKeys: [{ place: "configuration" }],
        });
    },
  );

  test("says nothing of a named file that is missing, or outside the folder", async () => {
    nameKey("agency.json");
    expect(await shared(locationOf("agency.json"))).toEqual({
      kind: "answered",
      sharedKeys: [],
    });
    const outside = path.join(scratchDir("named-outside"), "agency.json");
    await writeKey(outside);
    nameKey(outside);
    expect(await shared(locationOf(outside))).toEqual({
      kind: "answered",
      sharedKeys: [],
    });
  });

  test("names the working folder's own key once where alcove.yaml names it", async () => {
    await writeKey(path.join(dataRoot, ".alcove-signing-identity.json"));
    nameKey("./.alcove-signing-identity.json");
    expect(await shared()).toEqual({
      kind: "answered",
      sharedKeys: [{ place: "workingFolder" }],
    });
  });
});
