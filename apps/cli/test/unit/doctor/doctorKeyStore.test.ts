import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { serializeKeyFile, UsageError } from "@alcove/core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import YAML from "yaml";

import {
  checkKeyStore,
  KEY_STORE_CHECK_NO_BLOCK,
  keyStoreHandler,
} from "../../../src/commands/doctor";
import { runKeyStoreChecks } from "../../../src/doctor/keyStore";
import {
  overallOf,
  verdictJson,
  verdictLines,
  type DoctorReport,
} from "../../../src/doctor/verdict";
import { vaultKeyStore } from "../../../src/vaultKeyStore";
import { fakeVault, type FakeVault } from "../../fakeVault";
import {
  argv,
  captureStdio,
  snapshotDiagnosticSinkAndLevel,
} from "../../loggingTestSupport";

snapshotDiagnosticSinkAndLevel();

const SECRET = "A".repeat(42) + "A";
const SERVICE_ACCOUNT_TOKEN = "eyJfake-service-account-token-for-doctor";
const CLIENT_TOKEN = "fake-vault-client-token";
const ADDRESS = "https://vault.example.org:8200";
const LOCATION = `the Vault secret secret/alcove/agency-b at ${ADDRESS}`;
const POLICY_PATH = "secret/data/alcove/agency-b";
const SECRET_PATH = `/v1/${POLICY_PATH}`;

function storeOn(server: FakeVault, role = "alcove-agency-b") {
  return vaultKeyStore(
    {
      backend: "vault",
      address: ADDRESS,
      path: "alcove/agency-b",
      auth: { method: "kubernetes", role },
    },
    {
      fetch: server.fetch,
      readServiceAccountToken: () => SERVICE_ACCOUNT_TOKEN,
    },
  );
}

const statuses = (report: DoctorReport) =>
  report.checks.map((check) => [check.id, check.status]);

const checkOf = (report: DoctorReport, id: string) =>
  report.checks.find((check) => check.id === id);

const writesToSecret = (server: FakeVault) =>
  server.requests.filter(
    (request) => request.method === "POST" && request.path === SECRET_PATH,
  );

function expectNoCredentialShown(report: DoctorReport): void {
  const rendered = [verdictJson(report), ...verdictLines(report)].join("\n");
  for (const value of [SERVICE_ACCOUNT_TOKEN, CLIENT_TOKEN, SECRET])
    expect(rendered).not.toContain(value);
}

test("a pass signs in, reads the secret and asks Vault about the update a rotation makes, writing nothing", async () => {
  const server = fakeVault();
  const stored = serializeKeyFile({ sharedSecret: SECRET });
  server.seed(stored);

  const report = await runKeyStoreChecks(storeOn(server));

  expect(report.mode).toBe("key-store");
  expect(statuses(report)).toEqual([
    ["sign_in", "ok"],
    ["read", "ok"],
    ["write_permission", "ok"],
  ]);
  expect(overallOf(report)).toBe("ok");
  expect(checkOf(report, "read")?.summary).toBe(`read the key in ${LOCATION}.`);
  expect(checkOf(report, "write_permission")?.summary).toBe(
    `Vault grants update on ${POLICY_PATH}; nothing was written.`,
  );
  expect(
    server.requests.map((request) => [request.method, request.path]),
  ).toEqual([
    ["POST", "/v1/auth/kubernetes/login"],
    ["GET", SECRET_PATH],
    ["POST", "/v1/sys/capabilities-self"],
  ]);
  expect(server.requests[2]?.body).toEqual({ paths: [POLICY_PATH] });
  expect(writesToSecret(server)).toEqual([]);
  expect(server.stored()).toBe(stored);
  expectNoCredentialShown(report);
});

test("a refused sign-in fails the sign-in with its cause and skips the read and the write permission", async () => {
  const server = fakeVault();
  server.seed(serializeKeyFile({ sharedSecret: SECRET }));

  const report = await runKeyStoreChecks(storeOn(server, "wrong-role"));

  expect(statuses(report)).toEqual([
    ["sign_in", "fail"],
    ["read", "skipped"],
    ["write_permission", "skipped"],
  ]);
  expect(overallOf(report)).toBe("fix_and_retry");
  const signIn = checkOf(report, "sign_in");
  expect(signIn?.summary).toContain(
    "refused the sign-in for role wrong-role at auth/kubernetes",
  );
  expect(signIn?.meaning).toBe(
    "Vault refused the sign-in with this pod's service account token for " +
      "the role key_store.auth.role names.",
  );
  expect(signIn?.action).toBe(
    "Check that the Vault role is bound to this pod's service account, " +
      "then run this check again.",
  );
  expect(server.requests.map((request) => request.path)).toEqual([
    "/v1/auth/kubernetes/login",
  ]);
  expectNoCredentialShown(report);
});

test("a Vault this host does not reach fails the sign-in as not reached", async () => {
  const unreachable = (async () => {
    throw new TypeError("fetch failed");
  }) as typeof fetch;
  const store = vaultKeyStore(
    {
      backend: "vault",
      address: ADDRESS,
      path: "alcove/agency-b",
      auth: { method: "kubernetes", role: "alcove-agency-b" },
    },
    {
      fetch: unreachable,
      readServiceAccountToken: () => SERVICE_ACCOUNT_TOKEN,
    },
  );

  const report = await runKeyStoreChecks(store);

  expect(statuses(report)).toEqual([
    ["sign_in", "fail"],
    ["read", "skipped"],
    ["write_permission", "skipped"],
  ]);
  expect(checkOf(report, "sign_in")?.meaning).toBe(
    "this host did not reach Vault at the key_store address.",
  );
});

test("a missing secret fails the read as holding no key, and the write permission asks for the create that stores the first key", async () => {
  const server = fakeVault();
  server.setCapabilities(["create", "read", "update"]);

  const report = await runKeyStoreChecks(storeOn(server));

  expect(statuses(report)).toEqual([
    ["sign_in", "ok"],
    ["read", "fail"],
    ["write_permission", "ok"],
  ]);
  const read = checkOf(report, "read");
  expect(read?.summary).toBe(`${LOCATION} holds no key.`);
  expect(read?.meaning).toBe("a run has no key to start from.");
  expect(read?.action).toContain("alcove exchange --invitation INVITATION");
  expect(checkOf(report, "write_permission")?.summary).toBe(
    `Vault grants create on ${POLICY_PATH}; nothing was written.`,
  );
  expect(writesToSecret(server)).toEqual([]);
  expect(server.stored()).toBeUndefined();
});

test("a missing secret under a policy with no create fails the write permission on create", async () => {
  const server = fakeVault();

  const report = await runKeyStoreChecks(storeOn(server));

  const write = checkOf(report, "write_permission");
  expect(write?.status).toBe("fail");
  expect(write?.meaning).toBe(
    "the Vault policy does not allow the create that stores the secret's " +
      "first key.",
  );
});

test("a policy that does not allow the update fails the write permission and names the path to grant it on", async () => {
  const server = fakeVault();
  server.seed(serializeKeyFile({ sharedSecret: SECRET }));
  server.setCapabilities(["read"]);

  const report = await runKeyStoreChecks(storeOn(server));

  expect(statuses(report)).toEqual([
    ["sign_in", "ok"],
    ["read", "ok"],
    ["write_permission", "fail"],
  ]);
  const write = checkOf(report, "write_permission");
  expect(write?.summary).toBe(`Vault does not grant update on ${POLICY_PATH}.`);
  expect(write?.meaning).toBe(
    "the Vault policy does not allow the update a run makes when it stores " +
      "the rotated key.",
  );
  expect(write?.action).toBe(
    `Add update to the policy's capabilities on ${POLICY_PATH}, then run ` +
      "this check again.",
  );
  expect(writesToSecret(server)).toEqual([]);
  expect(verdictJson(report)).toContain('"mode":"key-store"');
});

test("a token that may not ask for its capabilities fails the write permission as not known", async () => {
  const server = fakeVault();
  server.seed(serializeKeyFile({ sharedSecret: SECRET }));
  server.setCapabilities("refused");

  const report = await runKeyStoreChecks(storeOn(server));

  const write = checkOf(report, "write_permission");
  expect(write?.status).toBe("fail");
  expect(write?.meaning).toContain("is not known");
  expect(write?.action).toContain("sys/capabilities-self");
  expect(writesToSecret(server)).toEqual([]);
});

test("a secret whose key is malformed fails the read with the step to store the key file's contents", async () => {
  const server = fakeVault();
  server.seed('{"sharedSecret":"not-a-secret-value"}');

  const report = await runKeyStoreChecks(storeOn(server));

  const read = checkOf(report, "read");
  expect(read?.status).toBe("fail");
  expect(read?.meaning).toBe(
    "the secret does not hold a key file a run can read.",
  );
  expect(read?.action).toBe(
    "Store the key file's contents in the secret's key_file field, as " +
      "key_file=@.alcove.key, then run this check again.",
  );
  expect(checkOf(report, "write_permission")?.status).toBe("ok");
});

let dir: string;
let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-doctor-key-store-"));
  fetchSpy = vi.spyOn(globalThis, "fetch");
});

afterEach(() => {
  fetchSpy.mockRestore();
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeKeyStoreConfig(): string {
  const tokenFile = path.join(dir, "sa-token");
  fs.writeFileSync(tokenFile, `${SERVICE_ACCOUNT_TOKEN}\n`);
  const configFile = path.join(dir, "alcove.yaml");
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      key_store: {
        backend: "vault",
        address: ADDRESS,
        path: "alcove/agency-b",
        auth: {
          method: "kubernetes",
          role: "alcove-agency-b",
          service_account_token: `@${tokenFile}`,
        },
      },
    }),
  );
  return configFile;
}

test("checkKeyStore checks the secret the configuration's key_store block names", async () => {
  const configFile = writeKeyStoreConfig();
  const server = fakeVault();
  server.seed(serializeKeyFile({ sharedSecret: SECRET }));
  fetchSpy.mockImplementation(server.fetch);

  const report = await checkKeyStore(configFile);

  expect(statuses(report)).toEqual([
    ["sign_in", "ok"],
    ["read", "ok"],
    ["write_permission", "ok"],
  ]);
  expect(server.requests[0]?.body).toMatchObject({
    jwt: SERVICE_ACCOUNT_TOKEN,
  });
});

test("the handler prints the verdict under --json and exits 78 for a policy that does not allow the write", async () => {
  const configFile = writeKeyStoreConfig();
  const server = fakeVault();
  server.seed(serializeKeyFile({ sharedSecret: SECRET }));
  server.setCapabilities(["read"]);
  fetchSpy.mockImplementation(server.fetch);
  const { stdoutWrites, restore } = captureStdio();
  const logSpy = vi
    .spyOn(console, "log")
    .mockImplementation((...args: unknown[]) => {
      stdoutWrites.push(args.map((a) => String(a)).join(" ") + "\n");
    });
  const previousExitCode = process.exitCode;
  let exitCode: typeof process.exitCode;
  try {
    await keyStoreHandler(
      argv({ "config-file": configFile, "log-level": "silent", json: true }),
    );
    exitCode = process.exitCode;
  } finally {
    process.exitCode = previousExitCode;
    logSpy.mockRestore();
    restore();
  }

  expect(exitCode).toBe(78);
  const verdict = JSON.parse(stdoutWrites.join("")) as {
    mode: string;
    overall: string;
    checks: Array<{ id: string; status: string }>;
  };
  expect(verdict.mode).toBe("key-store");
  expect(verdict.overall).toBe("fix_and_retry");
  expect(verdict.checks.map((check) => [check.id, check.status])).toEqual([
    ["sign_in", "ok"],
    ["read", "ok"],
    ["write_permission", "fail"],
  ]);
  expect(writesToSecret(server)).toEqual([]);
});

test("checkKeyStore refuses a configuration with no key_store block before anything is contacted", async () => {
  const configFile = path.join(dir, "alcove.yaml");
  fs.writeFileSync(configFile, YAML.stringify({ linkage_terms: {} }));

  const refused = await checkKeyStore(configFile).catch((err: unknown) => err);

  expect(refused).toBeInstanceOf(UsageError);
  expect((refused as Error).message).toBe(KEY_STORE_CHECK_NO_BLOCK);
  expect(fetchSpy).not.toHaveBeenCalled();
});
