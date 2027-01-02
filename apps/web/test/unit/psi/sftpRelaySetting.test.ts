import { afterEach, describe, expect, test, vi } from "vitest";

import {
  parseSftpRelayUrl,
  readSftpRelaySetting,
  writeSftpRelaySetting,
} from "@psi/transport/sftpRelaySetting";

const STORAGE_KEY = "alcove-own-sftp-relay";
const OWN = "wss://relay.agency.example/sftp";

/** A localStorage stand-in over a Map, returned so a test reads what was
 * written. */
function stubStorage(): Map<string, string> {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  });
  return values;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("parseSftpRelayUrl", () => {
  test("accepts a wss url, trimming the text around it", () => {
    expect(parseSftpRelayUrl(`  ${OWN}\n`)).toEqual({ ok: true, url: OWN });
  });

  test.each([
    "wss://Relay.Agency.example/sftp",
    "wss://relay.agency.example:443/sftp",
    " WSS://RELAY.agency.example:443/sftp ",
  ])("gives the form stored and dialed: %s", (text) => {
    expect(parseSftpRelayUrl(text)).toEqual({ ok: true, url: OWN });
  });

  test("blank text names none", () => {
    expect(parseSftpRelayUrl("   ")).toEqual({ ok: true });
  });

  test("refuses a scheme other than wss, with the library's message", () => {
    expect(parseSftpRelayUrl("ws://relay.agency.example/sftp")).toEqual({
      ok: false,
      message:
        "The SFTP relay url must start with wss://, for example " +
        "wss://relay.example.org/sftp",
    });
  });

  test.each([
    [
      "wss://Relay.agency.example@evil.example/sftp",
      "a user name, a password, or @",
    ],
    ["wss://relay.agency.example\\evil.example/sftp", "a backslash"],
    ["wss://relay.agency.example:443/sftp?x", "?"],
    ["wss://relay.agency.example/sftp#x", "#"],
    ["wss://relay.agency.example/s%66tp", "%"],
    ["wss://relay.agency.example/s ftp", "a space or a control character"],
  ])("refuses a delimiter: %s", (text, named) => {
    expect(parseSftpRelayUrl(text)).toEqual({
      ok: false,
      message:
        `The SFTP relay url cannot have ${named} in it; write it like ` +
        "wss://relay.example.org/sftp",
    });
  });
});

describe("the stored SFTP relay", () => {
  test("reads back what was written, and clearing removes it", () => {
    const values = stubStorage();
    writeSftpRelaySetting(OWN);
    expect(JSON.parse(values.get(STORAGE_KEY) ?? "")).toStrictEqual({
      version: 1,
      url: OWN,
    });
    expect(readSftpRelaySetting()).toEqual({ kind: "set", url: OWN });
    writeSftpRelaySetting(undefined);
    expect(values.has(STORAGE_KEY)).toBe(false);
    expect(readSftpRelaySetting()).toEqual({ kind: "none" });
  });

  test("a stored url outside the rule is unreadable", () => {
    const values = stubStorage();
    values.set(
      STORAGE_KEY,
      JSON.stringify({ version: 1, url: "ws://relay.agency.example/sftp" }),
    );
    expect(readSftpRelaySetting()).toEqual({ kind: "unreadable" });
  });

  test.each([
    ["ws://evil.example/", "notWss"],
    ["wss://a@b.example/", "delimiter"],
    ["javascript:alert(1)", "notWss"],
  ])("a refused value is not stored: %s", (url, problem) => {
    const values = stubStorage();
    expect(() => writeSftpRelaySetting(url)).toThrow(
      expect.objectContaining({ problem }),
    );
    expect(values.has(STORAGE_KEY)).toBe(false);
  });

  test.each([` ${OWN} `, "wss://Relay.agency.example/sftp"])(
    "a url placed in storage in another form is unreadable: %s",
    (url) => {
      const values = stubStorage();
      values.set(STORAGE_KEY, JSON.stringify({ version: 1, url }));
      expect(readSftpRelaySetting()).toEqual({ kind: "unreadable" });
    },
  );

  test("a stored value with another member or version is unreadable", () => {
    const values = stubStorage();
    values.set(
      STORAGE_KEY,
      JSON.stringify({ version: 1, url: OWN, credential: "not-a-real-one" }),
    );
    expect(readSftpRelaySetting()).toEqual({ kind: "unreadable" });
    values.set(STORAGE_KEY, JSON.stringify({ version: 2, url: OWN }));
    expect(readSftpRelaySetting()).toEqual({ kind: "unreadable" });
  });

  test("storage the browser refuses is unreadable", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("denied");
      },
    });
    expect(readSftpRelaySetting()).toEqual({ kind: "unreadable" });
  });
});
