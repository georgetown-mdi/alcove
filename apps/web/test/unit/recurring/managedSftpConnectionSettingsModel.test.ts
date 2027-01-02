import { describe, expect, test } from "vitest";

import {
  isFolderOfPair,
  serverKeyUnreadReason,
  sftpFoldersChange,
  sftpFoldersSwitched,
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
    [
      "the relay in the accepted form",
      { relayUrl: "wss://Relay.example.net:443/sftp" },
      { relayUrl: "wss://relay.example.net/sftp" },
    ],
    [
      "nothing for the relay held, in another form",
      { relayUrl: "WSS://Relay.example.org:443/sftp" },
      {},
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

describe("a change between one folder and separate ones", () => {
  const TWO = sftpSettingsTextFrom(withTwoFolders());
  const switchedToTwo = { ...TEXT, path: " /theirs", outboundPath: "/ours " };
  const switchedToOne = { ...TWO, path: "/shared", outboundPath: undefined };
  const twoWritten = {
    path: null,
    inboundPath: "/theirs",
    outboundPath: "/ours",
  };
  const oneWritten = {
    path: "/shared",
    inboundPath: null,
    outboundPath: null,
  };

  test("writes the folders together, and nothing else", () => {
    expect(sftpSettingsEdits(switchedToTwo, TEXT)).toEqual(twoWritten);
    expect(sftpSettingsEdits(switchedToOne, TWO)).toEqual(oneWritten);
  });

  test("writes the folder left as it was, and the home folder for a blank one", () => {
    expect(sftpSettingsEdits({ ...TEXT, outboundPath: "/ours" }, TEXT)).toEqual(
      { ...twoWritten, inboundPath: "/exchange" },
    );
    expect(sftpSettingsEdits({ ...switchedToOne, path: "" }, TWO)).toEqual({
      ...oneWritten,
      path: null,
    });
  });

  test("writes nothing once it is taken back", () => {
    expect(
      sftpSettingsEdits({ ...TEXT, outboundPath: undefined }, TEXT),
    ).toEqual({});
  });

  test.each<
    [
      string,
      SftpSettingsText,
      SftpSettingsText,
      SftpSettingsText,
      ReturnType<typeof sftpSettingsEdits>,
      ReturnType<typeof sftpFoldersChange>,
    ]
  >([
    ["a switch", switchedToTwo, TEXT, TEXT, twoWritten, "separate"],
    ["a switch back", switchedToOne, TWO, TWO, oneWritten, "one"],
    [
      "a switch another tab has made too",
      switchedToTwo,
      TEXT,
      TWO,
      twoWritten,
      undefined,
    ],
    [
      "one of two folders, where another tab went to one",
      { ...TWO, outboundPath: "/moved" },
      TWO,
      TEXT,
      { ...twoWritten, outboundPath: "/moved" },
      "separate",
    ],
    [
      "the one folder, where another tab went to two",
      { ...TEXT, path: "/shared" },
      TEXT,
      TWO,
      oneWritten,
      "one",
    ],
    [
      "another setting, where another tab went to two",
      { ...TEXT, host: "sftp.example.net" },
      TEXT,
      TWO,
      { host: "sftp.example.net" },
      undefined,
    ],
  ])(
    "writes what the exchange can hold after %s, and names the change",
    (_name, text, seed, stored, edits, change) => {
      expect(sftpSettingsEdits(text, seed, stored)).toEqual(edits);
      expect(sftpFoldersChange(text, seed, stored)).toBe(change);
      const saved = sftpSettingsTextFrom(
        applyManagedExchangeLocalEdits(
          stored === TWO ? withTwoFolders() : ONE,
          { sftpSettings: edits },
        ),
      );
      const folders = "path" in edits ? text : stored;
      expect(saved).toMatchObject({
        host: text.host,
        path: folders.path.trim(),
      });
      expect(saved.outboundPath).toBe(folders.outboundPath?.trim());
    },
  );
});

describe("a press of the folder switch", () => {
  const PAIR = { path: "/theirs", outboundPath: "/ours" };
  const BLANK = { path: "", outboundPath: undefined };

  test("over two stored folders leaves the one folder blank, and the next brings both back as typed", () => {
    expect(sftpFoldersSwitched(PAIR, PAIR, undefined)).toEqual(BLANK);
    const typed = { ...PAIR, outboundPath: "/typed" };
    expect(sftpFoldersSwitched(BLANK, PAIR, typed)).toEqual(typed);
  });

  test("over one stored folder keeps it as the partner's, and the next brings it back", () => {
    const one = { path: "/exchange", outboundPath: undefined };
    expect(sftpFoldersSwitched(one, one, undefined)).toEqual({
      path: "/exchange",
      outboundPath: "",
    });
    expect(sftpFoldersSwitched(PAIR, one, one)).toEqual(one);
    expect(sftpFoldersSwitched(PAIR, one, undefined)).toEqual(one);
  });

  test("to separate folders, with nothing set aside, shows the two stored", () => {
    expect(sftpFoldersSwitched(BLANK, PAIR, undefined)).toEqual(PAIR);
  });

  test("brings back nothing of the kind already shown", () => {
    expect(sftpFoldersSwitched(PAIR, PAIR, PAIR)).toEqual(BLANK);
  });
});

test("the one folder typed is either of the two stored, however it is written, or neither", () => {
  const stored = { path: "/theirs", outboundPath: "/ours" };
  for (const path of ["/theirs", " /ours/ "])
    expect(isFolderOfPair({ path }, stored)).toBe(true);
  for (const path of ["", "/next"])
    expect(isFolderOfPair({ path }, stored)).toBe(false);
  expect(isFolderOfPair(stored, stored)).toBe(false);
  expect(isFolderOfPair({ path: "/theirs" }, { path: "/theirs" })).toBe(false);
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

  test("is the close's words for a 4001 after the server answered", () => {
    const closed = new BrowserSshRelayClosedError(4001, "", true);
    expect(serverKeyUnreadReason(new Error("probe", { cause: closed }))).toBe(
      "The SFTP relay closed the connection (code 4001).",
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
    ["relayUrl", "wss://ana@Relay.example.org:443/sftp", /a user name/],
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
    [
      { path: "" },
      "path",
      "Enter the folder your partner writes to, or choose Use one folder.",
    ],
    [
      { outboundPath: "" },
      "outboundPath",
      "Enter the folder you write to, or choose Use one folder.",
    ],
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
