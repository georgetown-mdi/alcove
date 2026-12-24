import { expect, test } from "vitest";

import { settingKinds } from "../../src/config/settingKinds.ts";

test.each([
  ["connection.options.poll_interval_ms", ["number"]],
  ["connection.options.ignore_files_older_than_ms", ["number", "text"]],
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
