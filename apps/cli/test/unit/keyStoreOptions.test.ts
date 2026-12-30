import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, test } from "vitest";
import type { Arguments } from "yargs";
import {
  DEFAULT_SERVICE_ACCOUNT_TOKEN_REFERENCE,
  DEFAULT_VAULT_KUBERNETES_AUTH_MOUNT,
  DEFAULT_VAULT_KV_MOUNT,
  type KeyStoreConfig,
  KeyStoreConfigSchema,
} from "@alcove/exchange-file/keyStore";
import { snakeizeKey } from "@alcove/document-schema/camelizeKeys";

import {
  KEY_STORE_FLAGS,
  KEY_STORE_IMPLIED_FIELDS,
  keyStoreFromFlags,
  refuseKeyStoreFlagsBesideKeptConfig,
} from "../../src/keyStoreOptions";
import { parentThroughLink } from "../platformPaths";

type SchemaNode = {
  def?: { type?: string };
  shape?: Record<string, unknown>;
  unwrap?: () => unknown;
};

/** Every leaf field of `schema`, as `alcove.yaml` spells its path. */
function leafPaths(schema: unknown, prefix: string[] = []): string[] {
  const node = schema as SchemaNode;
  if (node.def?.type === "optional" && node.unwrap !== undefined)
    return leafPaths(node.unwrap(), prefix);
  if (node.shape !== undefined)
    return Object.entries(node.shape).flatMap(([key, child]) =>
      leafPaths(child, [...prefix, snakeizeKey(key)]),
    );
  return [prefix.join(".")];
}

const argv = (flags: Record<string, string>): Arguments =>
  ({ _: [], $0: "alcove", ...flags }) as Arguments;

describe("the Vault flags", () => {
  test("name every field of the key_store schema once, with the implied fields", () => {
    const named = [
      ...KEY_STORE_FLAGS.map(({ keyPath }) => keyPath.join(".")),
      ...KEY_STORE_IMPLIED_FIELDS.map(({ keyPath }) => keyPath.join(".")),
    ];
    expect(new Set(named).size).toBe(named.length);
    expect([...named].sort()).toEqual(leafPaths(KeyStoreConfigSchema).sort());
  });

  test("build the block the library's schema validates, with the implied fields", () => {
    expect(
      keyStoreFromFlags(
        argv({
          "vault-address": "https://vault.example.org:8200",
          "vault-path": "alcove/agency-b",
          "vault-role": "alcove-agency-b",
          "vault-auth-mount": "k8s",
        }),
      ),
    ).toEqual({
      backend: "vault",
      address: "https://vault.example.org:8200",
      path: "alcove/agency-b",
      auth: { method: "kubernetes", role: "alcove-agency-b", mount: "k8s" },
    });
  });

  test("none given is no block", () => {
    expect(keyStoreFromFlags(argv({}))).toBeUndefined();
  });

  describe("beside a kept configuration", () => {
    const kept: KeyStoreConfig = {
      backend: "vault",
      address: "https://vault.example.org:8200",
      path: "alcove/agency-b",
      auth: { method: "kubernetes", role: "alcove-agency-b" },
    };
    const flagged = (extra: Record<string, string>): KeyStoreConfig => {
      const block = keyStoreFromFlags(
        argv({
          "vault-address": "https://vault.example.org:8200",
          "vault-path": "alcove/agency-b",
          "vault-role": "alcove-agency-b",
          ...extra,
        }),
      );
      if (block === undefined) throw new Error("no block built");
      return block;
    };

    test("are accepted where they spell the defaults the kept block omits", () => {
      expect(() =>
        refuseKeyStoreFlagsBesideKeptConfig(
          flagged({
            "vault-mount": DEFAULT_VAULT_KV_MOUNT,
            "vault-auth-mount": DEFAULT_VAULT_KUBERNETES_AUTH_MOUNT,
            "vault-service-account-token":
              DEFAULT_SERVICE_ACCOUNT_TOKEN_REFERENCE,
          }),
          kept,
          "alcove.yaml",
        ),
      ).not.toThrow();
    });

    test.each([
      ["vault-mount", "kv"],
      ["vault-auth-mount", "k8s"],
      ["vault-service-account-token", "@/var/run/other-token"],
    ])("are refused where --%s differs from the kept block", (flag, value) => {
      expect(() =>
        refuseKeyStoreFlagsBesideKeptConfig(
          flagged({ [flag]: value }),
          kept,
          "alcove.yaml",
        ),
      ).toThrow(/names another key store, so the Vault flags were refused/);
    });

    describe("with a service account token file", () => {
      const folder = path.join(os.tmpdir(), "alcove-key-store-folder");
      const configFile = path.join(folder, "alcove.yaml");
      const keptWithToken = (token: string): KeyStoreConfig => ({
        ...kept,
        auth: { ...kept.auth, serviceAccountToken: token },
      });

      test("are accepted where the flag's absolute path and the kept relative one name one file", () => {
        expect(() =>
          refuseKeyStoreFlagsBesideKeptConfig(
            flagged({
              "vault-service-account-token": `@${path.join(folder, "sa", "token")}`,
            }),
            keptWithToken("@sa/token"),
            configFile,
          ),
        ).not.toThrow();
      });

      test("are accepted where the flag names the kept file through a linked folder", () => {
        const real = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-ks-real-"));
        const linked = path.join(
          fs.mkdtempSync(path.join(os.tmpdir(), "alcove-ks-link-")),
          "folder",
        );
        fs.symlinkSync(real, linked);
        fs.writeFileSync(path.join(real, "token"), "t");
        try {
          expect(() =>
            refuseKeyStoreFlagsBesideKeptConfig(
              flagged({
                "vault-service-account-token": `@${path.join(linked, "token")}`,
              }),
              keptWithToken("@token"),
              path.join(real, "alcove.yaml"),
            ),
          ).not.toThrow();
        } finally {
          fs.rmSync(real, { recursive: true, force: true });
          fs.rmSync(path.dirname(linked), { recursive: true, force: true });
        }
      });

      test("are judged by the file where the flag's relative path goes through a link and a ..", () => {
        const base = fs.realpathSync(
          fs.mkdtempSync(path.join(os.tmpdir(), "alcove-ks-dots-")),
        );
        const cwd = process.cwd();
        try {
          fs.mkdirSync(path.join(base, "e", "sub"), { recursive: true });
          fs.mkdirSync(path.join(base, "w2"));
          fs.writeFileSync(path.join(base, "e", "tok"), "t");
          fs.writeFileSync(path.join(base, "w2", "tok"), "t");
          const target = path.join(base, "e", "sub");
          const link = path.join(base, "w2", "link");
          fs.symlinkSync(target, link);
          const opened = parentThroughLink(link, target);
          const other =
            opened === path.join(base, "e")
              ? path.join(base, "w2")
              : path.join(base, "e");
          process.chdir(path.join(base, "w2"));
          const configPath = path.join(base, "cfg", "alcove.yaml");
          const accepted = (flag: string, keptToken: string) =>
            refuseKeyStoreFlagsBesideKeptConfig(
              flagged({ "vault-service-account-token": flag }),
              keptWithToken(keptToken),
              configPath,
            );
          expect(() =>
            accepted("@link/../tok", `@${path.join(opened, "tok")}`),
          ).not.toThrow();
          expect(() =>
            accepted("@link/../tok", `@${path.join(other, "tok")}`),
          ).toThrow(/names another key store, so the Vault flags were refused/);
        } finally {
          process.chdir(cwd);
          fs.rmSync(base, { recursive: true, force: true });
        }
      });

      test("are refused where the same relative text names a file under each folder", () => {
        expect(() =>
          refuseKeyStoreFlagsBesideKeptConfig(
            flagged({ "vault-service-account-token": "@sa/token" }),
            keptWithToken("@sa/token"),
            configFile,
          ),
        ).toThrow(/names another key store, so the Vault flags were refused/);
      });

      test("are accepted where the same relative text names one file from the config's folder", () => {
        expect(() =>
          refuseKeyStoreFlagsBesideKeptConfig(
            flagged({ "vault-service-account-token": "@sa/token" }),
            keptWithToken("@sa/token"),
            path.join(process.cwd(), "alcove.yaml"),
          ),
        ).not.toThrow();
      });
    });

    test("are refused beside a configuration naming no key store", () => {
      expect(() =>
        refuseKeyStoreFlagsBesideKeptConfig(flagged({}), undefined, "a.yaml"),
      ).toThrow(/names no key store/);
    });
  });

  test("a refused field is named by its flag, and a missing one as required", () => {
    expect(() =>
      keyStoreFromFlags(
        argv({
          "vault-address": "https://vault.example.org:8200",
          "vault-path": "alcove/agency-b",
          "vault-service-account-token": "/var/run/token",
        }),
      ),
    ).toThrow(
      /--vault-role is required; --vault-service-account-token: service_account_token must name/,
    );
  });
});
