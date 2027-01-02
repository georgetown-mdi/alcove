import { describe, expect, test } from "vitest";

import { UsageError } from "@alcove/errors/errors";
import {
  MAX_SFTP_RELAY_URL_LENGTH,
  SftpRelayUrlError,
  enteredSftpRelayUrlSchema,
  readEnteredSftpRelayUrl,
  sftpRelayUrlRefusal,
  sftpRelayUrlSchema,
} from "../src/sftpRelayUrl.ts";

const NAME = "the SFTP relay url";

/** The refusal of a url that starts with `wss://`, for `reason`. */
const refusedFor = (reason: string) =>
  `${NAME} ${reason}; write it like wss://relay.example.org/sftp`;
const NOT_VALID = refusedFor("is not a valid url");
const HAS_USER = refusedFor("cannot have a user name, a password, or @ in it");
const HAS_SPACE = refusedFor(
  "cannot have a space or a control character in it",
);
const WRONG_HOST = refusedFor(
  "must have as its host unaccented letters, digits, dots, and hyphens, or " +
    "an IP address in its usual short form",
);
const WRONG_PORT = refusedFor("has a port that is empty or starts with 0");
const DOT_PATH = refusedFor("cannot have . or .. as a part of its path");
const WRONG_PATH = refusedFor(
  "cannot have an accented or special character in its path",
);
const NOT_LOWERCASE = refusedFor(
  "must have wss:// and its host in lowercase, and no :443",
);
const WRONG_START =
  "the SFTP relay url must start with wss://, for example " +
  "wss://relay.example.org/sftp";

describe("sftpRelayUrlRefusal", () => {
  test.each([
    ["a host and path", "wss://sftp.example.org/sftp"],
    ["a port", "wss://sftp.example.org:8443/sftp"],
    ["an IPv6 literal", "wss://[2001:db8::1]/sftp"],
    ["an IPv4 literal", "wss://192.0.2.1/sftp"],
    ["an empty path without its slash", "wss://sftp.example.org"],
    ["an empty path with its slash", "wss://sftp.example.org/"],
    ["a longer path", "wss://edge.example.org/partners/county/sftp"],
  ])("accepts %s", (_shape, url) => {
    expect(sftpRelayUrlRefusal(url, NAME)).toBeUndefined();
  });

  test.each([
    ["ws", "ws://sftp.example.org/sftp"],
    ["https", "https://sftp.example.org/sftp"],
    ["http", "http://sftp.example.org/sftp"],
    ["sftp", "sftp://sftp.example.org/sftp"],
    ["ssh", "ssh://sftp.example.org"],
  ])("refuses the %s scheme as notWss", (_scheme, url) => {
    const refusal = sftpRelayUrlRefusal(url, NAME);
    expect(refusal).toBeInstanceOf(SftpRelayUrlError);
    expect(refusal).toBeInstanceOf(UsageError);
    expect(refusal?.name).toBe("SftpRelayUrlError");
    expect(refusal?.problem).toBe("notWss");
    expect(refusal?.message).toBe(WRONG_START);
  });

  // One case for each refused character, so a set narrowed by a later edit
  // fails here.
  test.each([
    ["userinfo", "wss://sftp.example.org@evil.example.org/sftp", HAS_USER],
    ["a user and password", "wss://user:pass@sftp.example.org/sftp", HAS_USER],
    ["a password with %", "wss://user:p%40s@sftp.example.org/sftp", HAS_USER],
    ["a password with #", "wss://user:p#s@sftp.example.org/sftp", HAS_USER],
    ["a password with ?", "wss://user:p?s@sftp.example.org/sftp", HAS_USER],
    ["a password with \\", "wss://user:p\\s@sftp.example.org/a", HAS_USER],
    ["a password with a space", "wss://user:p s@sftp.example.org/a", HAS_USER],
    [
      "a backslash in the host",
      "wss://sftp.example.org\\evil.example.org/",
      refusedFor("cannot have a backslash in it"),
    ],
    [
      "a backslash in the path",
      "wss://sftp.example.org/a\\b",
      refusedFor("cannot have a backslash in it"),
    ],
    [
      "a query",
      "wss://sftp.example.org/sftp?x=1",
      refusedFor("cannot have ? in it"),
    ],
    [
      "an empty query",
      "wss://sftp.example.org/sftp?",
      refusedFor("cannot have ? in it"),
    ],
    [
      "a fragment",
      "wss://sftp.example.org/sftp#x",
      refusedFor("cannot have # in it"),
    ],
    [
      "a percent-escape",
      "wss://sftp.example.org/%73ftp",
      refusedFor("cannot have % in it"),
    ],
    ["a space", "wss://sftp.example.org/s ftp", HAS_SPACE],
    ["a tab", "wss://sftp.example.org/s\tftp", HAS_SPACE],
    ["a newline", "wss://sftp.example\n.org/sftp", HAS_SPACE],
    ["a leading space", " wss://sftp.example.org/sftp", WRONG_START],
    ["a no-break space", "wss://sftp.example.org/s\u00a0ftp", HAS_SPACE],
    ["a NUL", "wss://sftp.example.org/s\u0000ftp", HAS_SPACE],
    ["a DEL", "wss://sftp.example.org/s\u007fftp", HAS_SPACE],
    ["a C1 control", "wss://sftp.example.org/s\u0085ftp", HAS_SPACE],
  ])("refuses %s as delimiter", (_shape, url, message) => {
    const refusal = sftpRelayUrlRefusal(url, NAME);
    expect(refusal).toBeInstanceOf(SftpRelayUrlError);
    expect(refusal).toMatchObject({ problem: "delimiter", message });
  });

  test.each([
    ["no scheme", "sftp.example.org/sftp", "notUrl"],
    ["no scheme, with a port", "sftp.example.org:8443/sftp", "notWss"],
    [
      "a scheme without its slashes",
      "wss:sftp.example.org/sftp",
      "notCanonical",
    ],
    ["a wrong scheme and a user", "ws://ana@sftp.example.org/", "delimiter"],
  ])("names the start wanted for %s", (_shape, url, problem) => {
    expect(sftpRelayUrlRefusal(url, NAME)).toMatchObject({
      problem,
      message: WRONG_START,
    });
  });

  test.each([
    ["no host", "wss://", "notUrl", NOT_VALID],
    [
      "port 0",
      "wss://sftp.example.org:0/sftp",
      "portZero",
      refusedFor("cannot have port 0"),
    ],
  ])("refuses a wss url with %s", (_shape, url, problem, message) => {
    expect(sftpRelayUrlRefusal(url, NAME)).toMatchObject({ problem, message });
  });

  test.each([
    ["an upper-case scheme", "WSS://sftp.example.org/sftp", NOT_LOWERCASE],
    ["an upper-case host", "wss://SFTP.example.org/sftp", NOT_LOWERCASE],
    ["the default port", "wss://sftp.example.org:443/sftp", NOT_LOWERCASE],
    ["a dot segment", "wss://sftp.example.org/a/../sftp", DOT_PATH],
    [
      "a character the parser escapes",
      "wss://sftp.example.org/a<b",
      WRONG_PATH,
    ],
    [
      "a mapped label separator",
      "wss://sftp\u3002example.org/sftp",
      WRONG_HOST,
    ],
  ])("refuses %s as notCanonical", (_shape, url, message) => {
    expect(sftpRelayUrlRefusal(url, NAME)).toMatchObject({
      problem: "notCanonical",
      message,
    });
  });

  test("refuses a url longer than the bound, and admits one at it", () => {
    const prefix = "wss://sftp.example.org/";
    const atBound =
      prefix + "a".repeat(MAX_SFTP_RELAY_URL_LENGTH - prefix.length);
    expect(sftpRelayUrlRefusal(atBound, NAME)).toBeUndefined();
    expect(sftpRelayUrlRefusal(`${atBound}a`, NAME)).toMatchObject({
      problem: "tooLong",
      message: refusedFor("is longer than 1024 characters"),
    });
  });
});

describe("readEnteredSftpRelayUrl", () => {
  test.each([
    ["the accepted form", "wss://sftp.example.org/sftp", undefined],
    ["no path", "wss://sftp.example.org", undefined],
    [
      "a capital letter in the scheme",
      "WSS://sftp.example.org/sftp",
      "wss://sftp.example.org/sftp",
    ],
    [
      "a capital letter in the host, and keeps those of the path",
      "wss://SFTP.Example.org/Sftp",
      "wss://sftp.example.org/Sftp",
    ],
    [":443", "wss://sftp.example.org:443/sftp", "wss://sftp.example.org/sftp"],
    [
      "all three, with no path",
      "Wss://SFTP.example.org:443",
      "wss://sftp.example.org",
    ],
    [
      "capital letters before another port",
      "wss://SFTP.example.org:8443/sftp",
      "wss://sftp.example.org:8443/sftp",
    ],
    [
      "capital letters in an IPv6 address",
      "wss://[2001:DB8::443]:443/sftp",
      "wss://[2001:db8::443]/sftp",
    ],
    [
      "capital letters in an xn-- name",
      "wss://XN--Mnchen-3YA.example/sftp",
      "wss://xn--mnchen-3ya.example/sftp",
    ],
  ])("takes %s", (_shape, text, form = text) => {
    expect(readEnteredSftpRelayUrl(text, NAME)).toEqual({ url: form });
    expect(sftpRelayUrlRefusal(form, NAME)).toBeUndefined();
    expect(new URL(form).href).toBe(new URL(text).href);
  });

  // Each text the URL parser rewrites to an accepted url, and the refusal it
  // meets all the same.
  test.each([
    ["a tab in the host", "wss://sf\ttp.example.org/sftp", HAS_SPACE],
    ["a line break in the path", "wss://sftp.example.org/s\nftp", HAS_SPACE],
    ["a space at the end", "wss://sftp.example.org/sftp ", HAS_SPACE],
    [
      "\\ for /",
      "wss://sftp.example.org\\sftp",
      refusedFor("cannot have a backslash in it"),
    ],
    [
      "% in the host",
      "wss://sftp%2eexample.org/sftp",
      refusedFor("cannot have % in it"),
    ],
    [
      "an escaped dot segment",
      "wss://sftp.example.org/a/%2e%2e/sftp",
      refusedFor("cannot have % in it"),
    ],
    ["an empty user name", "wss://@sftp.example.org/sftp", HAS_USER],
    ["a full-width letter", "wss://\uff53ftp.example.org/sftp", WRONG_HOST],
    ["a full-width digit", "wss://192.0.2.\uff11/sftp", WRONG_HOST],
    ["a Kelvin sign for k", "wss://\u212aey.example.org/sftp", WRONG_HOST],
    ["a full stop mapped to .", "wss://sftp\u3002example.org/a", WRONG_HOST],
    ["a soft hyphen", "wss://sf\u00adtp.example.org/sftp", WRONG_HOST],
    ["a zero-width space", "wss://sf\u200btp.example.org/sftp", WRONG_HOST],
    ["an accented host", "wss://m\u00fcnchen.example/sftp", WRONG_HOST],
    ["a look-alike letter", "wss://sftp.ex\u0430mple.org/a", WRONG_HOST],
    ["an IPv4 address in hex", "wss://0xC0.0.2.1/sftp", WRONG_HOST],
    ["an IPv4 address in octal", "wss://0300.0.2.1/sftp", WRONG_HOST],
    ["a short IPv4 address", "wss://192.0.513/sftp", WRONG_HOST],
    ["an IPv4 address as one number", "wss://3221225985/sftp", WRONG_HOST],
    ["an IPv4 address and a dot", "wss://192.0.2.1./sftp", WRONG_HOST],
    ["an IPv6 address in full", "wss://[2001:db8:0:0:0:0:0:1]/a", WRONG_HOST],
    ["an IPv4 address in IPv6", "wss://[::ffff:192.0.2.1]/sftp", WRONG_HOST],
    [
      "a third slash",
      "wss:///sftp.example.org/sftp",
      refusedFor("must have its host right after wss://"),
    ],
    ["one slash", "wss:/sftp.example.org/sftp", WRONG_START],
    ["no slash", "wss:sftp.example.org/sftp", WRONG_START],
    ["an empty port", "wss://sftp.example.org:/sftp", WRONG_PORT],
    ["a 0 before the port", "wss://sftp.example.org:0443/sftp", WRONG_PORT],
    ["..", "wss://sftp.example.org/a/../sftp", DOT_PATH],
    [".", "wss://SFTP.example.org:443/./sftp", DOT_PATH],
  ])("refuses %s, which the URL parser rewrites", (_shape, text, message) => {
    expect(sftpRelayUrlRefusal(new URL(text).href, NAME)).toBeUndefined();
    const { url, refusal } = readEnteredSftpRelayUrl(text, NAME);
    expect(url).toBeUndefined();
    expect(refusal).toBeInstanceOf(SftpRelayUrlError);
    expect(refusal?.message).toBe(message);
  });

  test.each([
    ["user name", "wss://Ana@SFTP.example.org:443/sftp", "delimiter"],
    ["?", "wss://SFTP.example.org:443/sftp?x", "delimiter"],
    ["#", "WSS://sftp.example.org/sftp#x", "delimiter"],
    ["port 0", "wss://SFTP.example.org:0/sftp", "portZero"],
    ["second port", "wss://sftp.example.org:443:443/sftp", "notUrl"],
    ["missing host", "wss://:443/sftp", "notUrl"],
    ["ws scheme", "WS://SFTP.example.org/sftp", "notWss"],
    ["accent in the path", "wss://SFTP.example.org/\u00e9", "notCanonical"],
  ])(
    "refuses a %s beside a capital letter or :443",
    (_shape, text, problem) => {
      expect(readEnteredSftpRelayUrl(text, NAME)).toEqual({
        refusal: expect.objectContaining({ problem }),
      });
    },
  );

  test("holds the address to the length bound as entered", () => {
    const start = "wss://sftp.example.org:443/";
    const path = "a".repeat(MAX_SFTP_RELAY_URL_LENGTH - start.length);
    expect(readEnteredSftpRelayUrl(start + path, NAME).url).toBe(
      `wss://sftp.example.org/${path}`,
    );
    expect(readEnteredSftpRelayUrl(`${start}${path}a`, NAME)).toEqual({
      refusal: expect.objectContaining({ problem: "tooLong" }),
    });
  });

  test("the schema for an entered url gives the accepted form, and the other refuses it", () => {
    const text = "wss://SFTP.example.org:443/sftp";
    expect(enteredSftpRelayUrlSchema("sftp_relay").parse(text)).toBe(
      "wss://sftp.example.org/sftp",
    );
    expect(sftpRelayUrlSchema("relayUrl").safeParse(text).success).toBe(false);
    for (const schema of [enteredSftpRelayUrlSchema, sftpRelayUrlSchema])
      expect(
        schema("field").safeParse(`${text}?x`).error?.issues,
      ).toMatchObject([
        {
          message:
            "field cannot have ? in it; write it like " +
            "wss://relay.example.org/sftp",
          params: { sftpRelayUrlProblem: "delimiter" },
        },
      ]);
  });
});
