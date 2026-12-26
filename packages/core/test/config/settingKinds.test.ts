import { expect, test } from "vitest";

import {
  settingForms,
  settingKinds,
  settingNames,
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

test("every setting the schema holds has a kind", () => {
  const names = settingNames();
  expect(new Set(names).size).toBe(names.length);
  expect(
    names.filter((name) => settingKinds(name.split(".")).size === 0),
  ).toEqual([]);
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
