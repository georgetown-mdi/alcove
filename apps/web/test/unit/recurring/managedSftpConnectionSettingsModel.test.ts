import { describe, expect, test } from "vitest";

import {
  serverKeyUnreadReason,
  sftpSettingsEdits,
  sftpSettingsErrors,
  sftpSettingsTextFrom,
} from "@recurring/managedSftpConnectionSettingsModel";
import { BrowserSshRelayClosedError } from "@psi/transport/browserSsh/browserSshErrors";
import { applyManagedExchangeLocalEdits } from "@psi/managed/managedRecordLocalEdits";

import { SFTP_RECORD_FIELDS } from "../../utils/sftpNoShow";
import { managedRecordFixture as record } from "../../utils/managedRecordFixture";

import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { SftpSettingsText } from "@recurring/managedSftpConnectionSettingsModel";

// The fields of a saved SFTP exchange's Connection settings, and what a save of
// them writes.

/** `record` with one folder this party reads and another it writes. */
function withTwoFolders(): ManagedExchangeRecord {
  const { exchangeFile, ...fields } = SFTP_RECORD_FIELDS;
  const { connection } = exchangeFile;
  if (connection.channel !== "sftp") throw new Error("the fixture is sftp");
  const { path: _one, ...server } = connection.server;
  return record({
    ...fields,
    exchangeFile: {
      ...exchangeFile,
      connection: {
        ...connection,
        server: { ...server, inboundPath: "/theirs", outboundPath: "/ours" },
        options: {
          retainFiles: true,
          locklessRendezvous: true,
          timestampInFilename: true,
        },
      },
    },
  });
}

const ONE = record(SFTP_RECORD_FIELDS);
const TEXT = sftpSettingsTextFrom(ONE);

describe("the fields", () => {
  test("show what the exchange holds", () => {
    expect(TEXT).toEqual({
      relayUrl: "wss://relay.example.org/sftp",
      host: "sftp.example.org",
      port: "",
      path: "/exchange",
      username: "riverbend",
    });
    expect(sftpSettingsTextFrom(withTwoFolders())).toMatchObject({
      path: "/theirs",
      outboundPath: "/ours",
    });
  });
});

describe("a save", () => {
  test.each<
    [string, Partial<SftpSettingsText>, ReturnType<typeof sftpSettingsEdits>]
  >([
    ["nothing", {}, {}],
    [
      "the relay",
      { relayUrl: " wss://relay.example.net/sftp " },
      { relayUrl: "wss://relay.example.net/sftp" },
    ],
    ["the server", { host: "sftp.example.net" }, { host: "sftp.example.net" }],
    ["the port", { port: "2222" }, { port: 2222 }],
    ["the folder", { path: "/moved" }, { path: "/moved" }],
    ["no folder", { path: "" }, { path: null }],
    ["the username", { username: "county" }, { username: "county" }],
    ["a space added", { host: "sftp.example.org " }, {}],
  ])("writes %s alone", (_, typed, edits) => {
    expect(sftpSettingsEdits({ ...TEXT, ...typed }, TEXT)).toEqual(edits);
  });

  test("drops a port that was cleared", () => {
    const seed = { ...TEXT, port: "2222" };
    expect(sftpSettingsEdits({ ...seed, port: "" }, seed)).toEqual({
      port: null,
    });
  });

  test("changes one of two folders, and keeps that there are two", () => {
    const stored = withTwoFolders();
    const seed = sftpSettingsTextFrom(stored);
    const edits = sftpSettingsEdits({ ...seed, path: "/moved" }, seed);
    expect(edits).toEqual({ inboundPath: "/moved" });
    const saved = applyManagedExchangeLocalEdits(stored, {
      sftpSettings: edits,
    });
    expect(sftpSettingsTextFrom(saved)).toEqual({ ...seed, path: "/moved" });
  });
});

describe("why the server's key was not read", () => {
  test("names a server the relay cannot reach, and no step for a run", () => {
    const closed = new BrowserSshRelayClosedError(4001, "", false);
    expect(serverKeyUnreadReason(new Error("probe", { cause: closed }))).toBe(
      "The SFTP relay could not reach the SFTP server.",
    );
    expect(serverKeyUnreadReason(closed)).toBe(
      "The SFTP relay could not reach the SFTP server.",
    );
  });

  test("is the cause's own words for any other close", () => {
    const closed = new BrowserSshRelayClosedError(1006, "", false);
    expect(serverKeyUnreadReason(new Error("probe", { cause: closed }))).toBe(
      "The SFTP relay closed the connection (code 1006).",
    );
  });
});

describe("the errors", () => {
  test("are none over what an exchange holds", () => {
    expect(sftpSettingsErrors(TEXT)).toEqual({});
    expect(sftpSettingsErrors(sftpSettingsTextFrom(withTwoFolders()))).toEqual(
      {},
    );
  });

  test.each<[keyof SftpSettingsText, string, RegExp]>([
    ["relayUrl", "", /^Enter the SFTP relay url\.$/],
    ["relayUrl", "https://relay.example.org", /wss/],
    ["host", "sftp://sftp.example.org", /^Enter just the server address/],
    ["port", "70000", /between 1 and 65535/],
    ["path", "/drop\0in", /^This folder holds a character/],
    ["username", " ", /^Enter the username/],
  ])("are on %s for %j", (field, value, message) => {
    const errors = sftpSettingsErrors({ ...TEXT, [field]: value });
    expect(Object.keys(errors)).toEqual([field]);
    expect(errors[field]).toMatch(message);
  });

  test.each<[Partial<SftpSettingsText>, keyof SftpSettingsText, string]>([
    [{ path: "" }, "path", "Enter the folder your partner writes to."],
    [{ outboundPath: "" }, "outboundPath", "Enter the folder you write to."],
    [
      { outboundPath: "/theirs/" },
      "outboundPath",
      "Choose two different folders.",
    ],
  ])("are on the folder of two to correct: %j", (typed, field, message) => {
    const two = sftpSettingsTextFrom(withTwoFolders());
    expect(sftpSettingsErrors({ ...two, ...typed })).toEqual({
      [field]: message,
    });
  });
});
