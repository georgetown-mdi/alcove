import { describe, expect, test } from "vitest";

import {
  safeParseKeyStoreConfig,
  safeParseKeyStoreEntry,
} from "../../src/config/keyStore.ts";

const VALID = {
  backend: "vault",
  address: "https://vault.example.org:8200",
  path: "alcove/agency-b",
  auth: { method: "kubernetes", role: "alcove-agency-b" },
};

function messagesOf(raw: unknown): string[] {
  const result = safeParseKeyStoreConfig(raw);
  return result.success ? [] : result.error.issues.map((i) => i.message);
}

describe("the key_store block", () => {
  test("a Vault store with Kubernetes sign-in parses, snake_case keys included", () => {
    const result = safeParseKeyStoreConfig({
      ...VALID,
      mount: "kv",
      auth: {
        method: "kubernetes",
        role: "alcove-agency-b",
        mount: "k8s/cluster-a",
        service_account_token: "@/var/run/secrets/tokens/vault",
      },
    });
    expect(result.success && result.data).toEqual({
      backend: "vault",
      address: "https://vault.example.org:8200",
      mount: "kv",
      path: "alcove/agency-b",
      auth: {
        method: "kubernetes",
        role: "alcove-agency-b",
        mount: "k8s/cluster-a",
        serviceAccountToken: "@/var/run/secrets/tokens/vault",
      },
    });
  });

  test.each([
    ["vault example", "is not a url"],
    ["vault.example.org:8200", "must be an http or https url"],
    ["ftp://vault.example.org", "must be an http or https url"],
    ["https://user:pw@vault.example.org", "names a user"],
    ["https://vault.example.org/v1", "has a path, query or fragment"],
    ["https://vault.example.org/?x=1", "has a path, query or fragment"],
  ])("the address %s is refused", (address, message) => {
    expect(messagesOf({ ...VALID, address }).join("\n")).toContain(message);
  });

  test.each([
    "alcove/../other",
    "./alcove",
    "alcove//b",
    "/alcove",
    "alcove b",
  ])("the path %s is refused", (path) => {
    expect(messagesOf({ ...VALID, path }).join("\n")).toContain(
      "path must be segments",
    );
  });

  test("a service account token given as a value, not @path, is refused", () => {
    const messages = messagesOf({
      ...VALID,
      auth: { ...VALID.auth, service_account_token: "eyJhbGciOi" },
    });
    expect(messages.join("\n")).toContain(
      "service_account_token must name the token's file as @path",
    );
    expect(messages.join("\n")).not.toContain("eyJhbGciOi");
  });

  test("an unknown setting, or a backend or method other than the supported ones, is refused", () => {
    expect(messagesOf({ ...VALID, token: "@/x" })).not.toEqual([]);
    expect(messagesOf({ ...VALID, backend: "aws" })).not.toEqual([]);
    expect(
      messagesOf({ ...VALID, auth: { method: "token", role: "r" } }),
    ).not.toEqual([]);
  });
});

describe("the key_store block of an exchange file read alone", () => {
  const entryIssues = (document: Record<string, unknown>) =>
    safeParseKeyStoreEntry(document).error?.issues ?? [];

  test.each(["key_store", "keyStore"])(
    "a block spelled %s is read, and the file's other settings are not",
    (spelling) => {
      const result = safeParseKeyStoreEntry({
        connection: "REPLACE_ME",
        [spelling]: VALID,
      });
      expect(result.success && result.data).toEqual({ keyStore: VALID });
    },
  );

  test("a file with no block has none", () => {
    const result = safeParseKeyStoreEntry({ connection: {} });
    expect(result.success && result.data.keyStore).toBeUndefined();
    expect(result.success).toBe(true);
  });

  test.each(["key_store", "keyStore"])(
    "an empty block spelled %s is refused rather than read as none",
    (spelling) => {
      expect(entryIssues({ [spelling]: null })).toMatchObject([
        { path: ["keyStore"] },
      ]);
    },
  );

  test("a file writing both spellings is refused, naming each", () => {
    expect(entryIssues({ key_store: VALID, keyStore: VALID })).toMatchObject([
      { path: [], keys: ["key_store", "keyStore"] },
    ]);
  });
});
