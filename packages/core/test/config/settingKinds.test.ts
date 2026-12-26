import { expect, test } from "vitest";
import { snakeizeKey } from "@alcove/document-schema/camelizeKeys";
import { z } from "zod";

import { ExchangeSpecSchema } from "../../src/config/exchangeSpec.ts";
import {
  settingForms,
  settingKinds,
  settingNames,
  settingRequired,
} from "../../src/config/settingKinds.ts";

test.each([
  ["connection.options.poll_interval_ms", ["integer"]],
  ["connection.options.ignore_files_older_than_ms", ["integer", "text"]],
  ["connection.options.retain_files", ["boolean"]],
  ["connection.path", ["text"]],
  ["connection.server.host", ["text"]],
  ["connection.server.host_key_fingerprint", ["text", "list"]],
  ["connection.allowed_relays", ["list"]],
  ["connection.turn", ["entries"]],
  ["connection.turn.credential", ["entry"]],
  ["key_store", ["block"]],
  ["key_store.auth.service_account_token", ["text"]],
  ["csv_delimiter", ["text"]],
  ["retention_dispositon", []],
  ["connection.provider_options.anything", []],
  ["toString", []],
])("%s takes %j", (name, kinds) => {
  expect([...settingKinds(name.split("."))].sort()).toEqual([...kinds].sort());
});

interface JsonSchemaNode {
  type?: string;
  not?: unknown;
  properties?: Record<string, JsonSchemaNode>;
  anyOf?: JsonSchemaNode[];
  oneOf?: JsonSchemaNode[];
}

/** Each setting under `nodes` with the types the schema gives it, read from
 * the schema itself. A type the schema does not name is `"untyped"`, and a key
 * it only refuses is left out. */
function typesInSchema(
  nodes: readonly JsonSchemaNode[],
  path = "",
  found = new Map<string, Set<string>>(),
): Map<string, Set<string>> {
  const under = new Map<string, JsonSchemaNode[]>();
  const alternatives = (node: JsonSchemaNode): JsonSchemaNode[] =>
    (node.anyOf ?? node.oneOf)?.flatMap(alternatives) ?? [node];
  for (const { properties = {} } of nodes.flatMap(alternatives))
    for (const [key, node] of Object.entries(properties)) {
      const taken = alternatives(node).filter(({ not }) => not === undefined);
      if (taken.length > 0)
        under.set(key, [...(under.get(key) ?? []), ...taken]);
    }
  for (const [key, taken] of under) {
    const name = `${path}${snakeizeKey(key)}`;
    found.set(name, new Set(taken.map(({ type = "untyped" }) => type)));
    typesInSchema(taken, `${name}.`, found);
  }
  return found;
}

test("every setting the schema holds is named, with a kind for each of its types", () => {
  const inSchema = typesInSchema([
    z.toJSONSchema(ExchangeSpecSchema, {
      io: "input",
      unrepresentable: "any",
    }) as JsonSchemaNode,
  ]);
  expect(
    [...inSchema]
      .filter(
        ([name, types]) => settingKinds(name.split(".")).size < types.size,
      )
      .map(([name]) => name),
  ).toEqual([]);
  expect(settingNames().sort()).toEqual([...inSchema.keys()].sort());
});

test.each([
  ["connection.server.host", true],
  // Required while the block it is in is there.
  ["key_store.address", true],
  ["key_store.auth.role", true],
  ["key_store", false],
  ["key_store.mount", false],
  ["connection.server.port", false],
  ["retention_dispositon", false],
])("%s is required: %s", (name, required) => {
  expect(settingRequired(name.split("."))).toBe(required);
});

test.each([
  [
    "connection.channel",
    { kind: "text", values: ["webrtc", "sftp", "filedrop"] },
  ],
  // webrtc takes a port of 0, and sftp does not.
  ["connection.server.port", { kind: "integer", minimum: 0, maximum: 65535 }],
  [
    "connection.options.max_reconnect_attempts",
    { kind: "integer", minimum: 0 },
  ],
  [
    "authentication.token_max_age_days",
    { kind: "integer", minimum: 1, maximum: 36500 },
  ],
  ["retention_disposition", { kind: "text", minLength: 1, maxLength: 1024 }],
  ["csv_delimiter", { kind: "text" }],
])("%s takes the one form %j", (name, form) => {
  expect(settingForms(name.split("."))).toEqual([form]);
});

test("a setting of two kinds has a form for each, with its own limits", () => {
  expect(
    settingForms(["connection", "options", "ignore_files_older_than_ms"]),
  ).toEqual([
    { kind: "integer", minimum: 1, maximum: 2147483647 },
    { kind: "text", values: ["infinite"] },
  ]);
});

test.each([
  ["connection.path", ["filedrop"]],
  ["connection.sftp_relay", ["sftp"]],
  ["connection.role", ["webrtc"]],
  ["connection.server.host", ["sftp", "webrtc"]],
  ["key_store.path", ["sftp", "filedrop", "webrtc"]],
])("%s is a setting of %j", (name, channels) => {
  expect(
    ["sftp", "filedrop", "webrtc"].filter((channel) =>
      settingNames(channel).includes(name),
    ),
  ).toEqual(channels);
});

test("a name inside a list, and one the schema does not hold, has no form", () => {
  expect(settingForms(["connection", "turn", "credential"])).toEqual([]);
  expect(settingForms(["retention_dispositon"])).toEqual([]);
});
