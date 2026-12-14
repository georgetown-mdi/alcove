import { describe, expect, test } from "vitest";
import type { Arguments } from "yargs";
import { snakeizeKey } from "@alcove/core";
import { KeyStoreConfigSchema } from "@alcove/core/testing";

import {
  KEY_STORE_FLAGS,
  KEY_STORE_IMPLIED_FIELDS,
  keyStoreFromFlags,
} from "../../src/keyStoreOptions";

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

  test("build the block core's schema validates, with the implied fields", () => {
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
