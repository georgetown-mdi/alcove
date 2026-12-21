import { describe, expect, test } from "vitest";

import {
  KEPT_CONFIGURATION_SETTINGS_LINE,
  keptConfigurationRefusal,
  keptConfigurationView,
  keptSettingGroups,
  reviewCreateKeptControls,
} from "@exchange/keptConfigurationSettingsModel";
import { saveLeadCopy, saveSurfaceShape } from "@exchange/saveExchangeModel";

import type { ConfigShowSetting } from "@alcove/cli-contract";
import type { KeptConfigurationView } from "@exchange/keptConfigurationSettingsModel";

// What the console's inviter pages show over an alcove.yaml kept in the
// working folder: the CLI's listing of its settings, read-only, under one
// line, in place of the controls the file overrides, on the create step and
// on the save step before and after the mint.

const SETTINGS: Array<ConfigShowSetting> = [
  { key: "format_version", source: "file", value: 1 },
  { key: "connection.channel", source: "file", value: "sftp" },
  { key: "connection.server.host", source: "file", value: "kept.example" },
  { key: "connection.server.port", source: "file", value: 22 },
  { key: "connection.server.password", source: "file", secret: "present" },
  {
    key: "connection.server.private_key",
    source: "default",
    secret: "absent",
  },
  { key: "connection.turn[0].url", source: "invitation", value: "turn:t:3478" },
  { key: "linkage_terms.identity", source: "file", value: "Kept Org" },
  { key: "metadata[0].name", source: "file", value: "dob" },
  { key: "standardization.fields", source: "file", value: [] },
  { key: "csv_delimiter", source: "file", value: "\t" },
  { key: "include_own_columns", source: "default", value: "none" },
  { key: "signing.mode", source: "default" },
  { key: "connection.options.allowed", source: "file", value: ["a", "b"] },
];

const SHOWN: KeptConfigurationView = { kind: "shown", settings: SETTINGS };

describe("the kept alcove.yaml's settings as the page lists them", () => {
  test("lists the connection and the other settings, not the terms", () => {
    expect(keptSettingGroups(SETTINGS)).toEqual({
      connection: [
        { key: "connection.channel", value: "sftp" },
        { key: "connection.server.host", value: "kept.example" },
        { key: "connection.server.port", value: "22" },
        {
          key: "connection.server.password",
          value: "present (value not shown)",
        },
        {
          key: "connection.turn[0].url",
          value: "turn:t:3478 (recorded from your partner's invitation)",
        },
        { key: "connection.options.allowed", value: '["a","b"]' },
      ],
      settings: [
        { key: "csv_delimiter", value: "\\x09" },
        { key: "include_own_columns", value: "none (default)" },
      ],
    });
  });

  test("leaves out a setting the file does not state and the run gives no value", () => {
    const keys = [
      ...keptSettingGroups(SETTINGS).connection,
      ...keptSettingGroups(SETTINGS).settings,
    ].map((row) => row.key);
    expect(keys).not.toContain("signing.mode");
    expect(keys).not.toContain("connection.server.private_key");
    expect(keys).not.toContain("format_version");
  });

  test("escapes a value before the page shows it", () => {
    const [row] = keptSettingGroups([
      { key: "connection.server.host", source: "file", value: "a\u001bb" },
    ]).connection;
    expect(row.value).not.toContain("\u001b");
  });

  test("a refusal states the console's sentence, the CLI's reason, and what to do", () => {
    const text = keptConfigurationRefusal({
      kind: "refused",
      error: "alcove config show could not read it.",
      cliMessage: "bad key",
    });
    expect(text).toBe(
      "alcove config show could not read it. Bad key. Fix alcove.yaml, " +
        "then open this step again.",
    );
  });

  test("the page holds a view only where the folder holds an alcove.yaml the read answered for", () => {
    expect(keptConfigurationView(undefined)).toBeUndefined();
    expect(keptConfigurationView({ kind: "absent" })).toBeUndefined();
    expect(keptConfigurationView({ kind: "unavailable" })).toBeUndefined();
    expect(
      keptConfigurationView({ kind: "shown", settings: SETTINGS }),
    ).toEqual(SHOWN);
    expect(
      keptConfigurationView({ kind: "refused", error: "e", cliMessage: null }),
    ).toEqual({ kind: "refused", error: "e", cliMessage: null });
  });

  test("the one line says the file's terms, connection and settings apply", () => {
    expect(KEPT_CONFIGURATION_SETTINGS_LINE).toBe(
      "This invitation uses the terms, connection, and settings in the " +
        "alcove.yaml in your working folder, not the ones on these steps.",
    );
  });
});

describe("the create step", () => {
  test("with no kept alcove.yaml offers its run settings cards", () => {
    expect(reviewCreateKeptControls(undefined, true)).toEqual({
      settingsCards: true,
      kept: undefined,
    });
  });

  test("over a kept alcove.yaml shows its settings in place of the cards", () => {
    expect(reviewCreateKeptControls(SHOWN, true)).toEqual({
      settingsCards: false,
      kept: SHOWN,
    });
  });

  test("shows the file's settings where the CLI could not read it, too", () => {
    const refused: KeptConfigurationView = {
      kind: "refused",
      error: "e",
      cliMessage: null,
    };
    expect(reviewCreateKeptControls(refused, true).settingsCards).toBe(false);
  });

  test("leaves an opened configuration's run, which makes no invitation, to its own cards", () => {
    expect(reviewCreateKeptControls(SHOWN, false)).toEqual({
      settingsCards: true,
      kept: undefined,
    });
  });
});

describe("the save step", () => {
  test("before the mint with no kept alcove.yaml offers the endpoint fields and creates the files", () => {
    expect(
      saveSurfaceShape({
        transport: "sftp",
        workingFolder: true,
        overKeptConfiguration: false,
        saved: false,
      }),
    ).toEqual({
      heading: "Create your exchange files",
      lead: saveLeadCopy("sftp"),
      endpointFields: true,
      keptSettings: false,
      createButton: "Create exchange files",
    });
  });

  test("before the mint over a kept alcove.yaml shows its settings in place of the fields", () => {
    expect(
      saveSurfaceShape({
        transport: "sftp",
        workingFolder: true,
        overKeptConfiguration: true,
        saved: false,
      }),
    ).toEqual({
      heading: "Create the invitation",
      lead: undefined,
      endpointFields: false,
      keptSettings: true,
      createButton: "Create the invitation",
    });
  });

  test("after the save with no kept alcove.yaml keeps the fields and the create button", () => {
    const shape = saveSurfaceShape({
      transport: "sftp",
      workingFolder: true,
      overKeptConfiguration: false,
      saved: true,
    });
    expect(shape.endpointFields).toBe(true);
    expect(shape.keptSettings).toBe(false);
    expect(shape.createButton).toBe("Create exchange files");
  });

  test("after the save over a kept alcove.yaml shows its settings, with no lead copy, Create heading or button, or endpoint fields", () => {
    const shape = saveSurfaceShape({
      transport: "sftp",
      workingFolder: true,
      overKeptConfiguration: true,
      saved: true,
    });
    expect(shape).toEqual({
      heading: "Your invitation is ready",
      lead: undefined,
      endpointFields: false,
      keptSettings: true,
      createButton: undefined,
    });
    expect(shape.heading).not.toMatch(/create/i);
  });

  test("a download, which no console runs over a folder, is unchanged", () => {
    expect(
      saveSurfaceShape({
        transport: "filedrop",
        workingFolder: false,
        overKeptConfiguration: true,
        saved: false,
      }),
    ).toEqual({
      heading: "Save your exchange file",
      lead: saveLeadCopy("filedrop"),
      endpointFields: true,
      keptSettings: false,
      createButton: "Save exchange file",
    });
  });
});
