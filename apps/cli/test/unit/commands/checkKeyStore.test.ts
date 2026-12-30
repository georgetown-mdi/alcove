import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import { DEFAULT_SERVICE_ACCOUNT_TOKEN_REFERENCE } from "@alcove/exchange-file/keyStore";

import { configurationProblems } from "../../../src/commands/check";
import { saveKeyFile } from "../../../src/keyFile";

const DEFAULT_TOKEN_FILE = DEFAULT_SERVICE_ACCOUNT_TOKEN_REFERENCE.slice(1);
const SETTING = "key_store.auth.service_account_token";

// This machine may be a pod that holds the token at its default path, so a
// path under the pod's secrets folder is looked up here as absent.
const looked = vi.hoisted(() => ({ paths: [] as string[] }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const podSecret = (target: unknown): boolean =>
    String(target).startsWith("/var/run/secrets");
  const absent = (target: unknown): Promise<never> => {
    looked.paths.push(String(target));
    return Promise.reject(
      Object.assign(new Error("ENOENT: no such file or directory"), {
        code: "ENOENT",
      }),
    );
  };
  const patched = {
    ...actual,
    stat: ((target: string, ...rest: unknown[]) =>
      podSecret(target)
        ? absent(target)
        : (actual.stat as (...a: unknown[]) => unknown)(
            target,
            ...rest,
          )) as typeof actual.stat,
  };
  return { ...patched, default: patched };
});

let dir: string;
let configFile: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-check-token-"));
  configFile = path.join(dir, "alcove.yaml");
  looked.paths.length = 0;
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeConfig(keyStore: object | undefined): void {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection: { channel: "filedrop", path: dir },
      ...(keyStore === undefined ? {} : { key_store: keyStore }),
      linkage_terms: {
        version: "1.0.0",
        identity: "Test Party",
        date: "2025-01-01",
        algorithm: "psi",
        output: { expects_output: true, share_with_partner: false },
        deduplicate: false,
        linkage_fields: [{ name: "ssn", type: "ssn" }],
        linkage_keys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
      },
    }),
  );
}

const vault = (auth: object): object => ({
  backend: "vault",
  address: "https://vault.example.org:8200",
  path: "alcove/agency-b",
  auth: { method: "kubernetes", role: "alcove", ...auth },
});

describe("alcove check, the Vault service account token", () => {
  test("reports the missing default file where the key store writes no token", async () => {
    writeConfig(vault({}));
    const { problems } = await configurationProblems(configFile);
    expect(problems).toEqual([
      {
        setting: SETTING,
        cause: { kind: "fileMissing", path: DEFAULT_TOKEN_FILE },
        remedy: {
          kind: "mountFolder",
          folder: path.dirname(DEFAULT_TOKEN_FILE),
        },
      },
    ]);
  });

  test("checks the file the key store writes, not the default", async () => {
    writeConfig(vault({ service_account_token: "@./token" }));
    const { problems } = await configurationProblems(configFile);
    expect(problems).toEqual([
      {
        setting: SETTING,
        cause: { kind: "fileMissing", path: path.join(dir, "token") },
        remedy: { kind: "changeSetting", setting: SETTING },
      },
    ]);
    expect(looked.paths).not.toContain(DEFAULT_TOKEN_FILE);
  });

  test("reports nothing where the file the key store writes is there", async () => {
    fs.writeFileSync(path.join(dir, "token"), "jwt");
    writeConfig(vault({ service_account_token: "@./token" }));
    expect((await configurationProblems(configFile)).problems).toEqual([]);
    expect(looked.paths).toEqual([]);
  });

  test("looks up nothing at the default path where the configuration has no key store", async () => {
    saveKeyFile(path.join(dir, ".alcove.key"), {
      sharedSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM",
    });
    writeConfig(undefined);
    expect((await configurationProblems(configFile)).problems).toEqual([]);
    expect(looked.paths).toEqual([]);
  });
});
