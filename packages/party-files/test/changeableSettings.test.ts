import { expect, test } from "vitest";
import { settingNames } from "@alcove/exchange-file/settingKinds";

import {
  changeableSetting,
  changeableSettings,
  whyNotChanged,
} from "../src/changeableSettings.ts";
import { SETTING_HELP } from "../src/settingHelp.ts";

test("every setting of the schema is in the list or has a reason it is not", () => {
  const listed = changeableSettings().map(({ name }) => name);
  expect(new Set(listed).size).toBe(listed.length);
  expect(
    [
      ...listed,
      ...settingNames().filter((name) => whyNotChanged(name) !== undefined),
    ].sort(),
  ).toEqual(settingNames().sort());
});

test("every listed setting has help, and no help is for another", () => {
  expect(Object.keys(SETTING_HELP).sort()).toEqual(
    changeableSettings()
      .map(({ name }) => name)
      .sort(),
  );
  for (const help of Object.values(SETTING_HELP)) {
    expect(help).toMatch(/^[A-Z][ -~]*\.$/);
    expect(help).not.toMatch(/--|'alcove |\bRun '/);
  }
});

test("every listed setting is stated on some channel", () => {
  expect(
    changeableSettings().filter(({ channels }) => channels.length === 0),
  ).toEqual([]);
});

test.each([
  ["connection.path", ["filedrop"]],
  ["connection.server.secure", ["webrtc"]],
  // The schema takes these on more channels than a run does.
  ["connection.options.connection_per_poll", ["sftp"]],
  ["connection.options.poll_interval_ms", ["sftp", "filedrop"]],
  ["signing.mode", ["sftp", "filedrop", "webrtc"]],
])("%s is listed for %j", (name, channels) => {
  expect(changeableSetting(name)?.channels).toEqual(channels);
});

test.each([
  ["connection.server.password", true, true],
  ["key_store.auth.service_account_token", true, true],
  // A path reference that holds no secret, and a user name.
  ["connection.server.host_key_fingerprint", false, true],
  ["connection.server.provision.auth.username", false, true],
  ["connection.turn", false, false],
  ["key_store", false, false],
])("%s: credential %s, editable %s", (name, credential, editable) => {
  expect(changeableSetting(name)).toMatchObject({ credential, editable });
});

test("the provision mode older files state is not offered", () => {
  expect(changeableSetting("connection.server.provision.mode")?.forms).toEqual([
    { kind: "text", values: ["start"] },
  ]);
});

test("the shared secret, the terms, and what the schema refuses are not listed", () => {
  for (const name of [
    "authentication",
    "authentication.shared_secret",
    "linkage_terms.identity",
    "metadata",
    "connection.server.key",
    "connection.server.known_hosts",
    "retention_dispositon",
  ])
    expect(changeableSetting(name)).toBeUndefined();
});
