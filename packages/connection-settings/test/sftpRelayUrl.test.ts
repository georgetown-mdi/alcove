import { describe, expect, test } from "vitest";

import { messageWithoutValue } from "@alcove/document-schema/quotedValue";
import { UsageError } from "@alcove/errors/errors";
import {
  MAX_SFTP_RELAY_URL_LENGTH,
  SftpRelayUrlError,
  sftpRelayUrlRefusal,
  sftpRelayUrlSchema,
} from "../src/sftpRelayUrl.ts";

const NAME = "the SFTP relay url";

const NOT_VALID =
  "the SFTP relay url is not a valid url; write it like " +
  "wss://relay.example.org/sftp";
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
    ["userinfo", "wss://sftp.example.org@evil.example.org/sftp"],
    ["a user and password", "wss://user:pass@sftp.example.org/sftp"],
    ["a backslash in the host", "wss://sftp.example.org\\evil.example.org/"],
    ["a backslash in the path", "wss://sftp.example.org/a\\b"],
    ["a query", "wss://sftp.example.org/sftp?x=1"],
    ["an empty query", "wss://sftp.example.org/sftp?"],
    ["a fragment", "wss://sftp.example.org/sftp#x"],
    ["a percent-escape", "wss://sftp.example.org/%73ftp"],
    ["a space", "wss://sftp.example.org/s ftp"],
    ["a tab", "wss://sftp.example.org/s\tftp"],
    ["a newline", "wss://sftp.example\n.org/sftp"],
    ["a leading space", " wss://sftp.example.org/sftp"],
    ["a no-break space", "wss://sftp.example.org/s\u00a0ftp"],
    ["a NUL", "wss://sftp.example.org/s\u0000ftp"],
    ["a DEL", "wss://sftp.example.org/s\u007fftp"],
    ["a C1 control", "wss://sftp.example.org/s\u0085ftp"],
  ])("refuses %s as delimiter", (_shape, url) => {
    const refusal = sftpRelayUrlRefusal(url, NAME);
    expect(refusal).toBeInstanceOf(SftpRelayUrlError);
    expect(refusal?.problem).toBe("delimiter");
    expect(refusal?.message).toBe(
      url.startsWith("wss://") ? NOT_VALID : WRONG_START,
    );
  });

  test.each([
    ["no scheme", "sftp.example.org/sftp", "notUrl"],
    ["no scheme, with a port", "sftp.example.org:8443/sftp", "notWss"],
    [
      "a scheme without its slashes",
      "wss:sftp.example.org/sftp",
      "notCanonical",
    ],
    ["an upper-case scheme", "WSS://sftp.example.org/sftp", "notCanonical"],
    ["a wrong scheme and a user", "ws://ana@sftp.example.org/", "delimiter"],
  ])("names the start wanted for %s", (_shape, url, problem) => {
    expect(sftpRelayUrlRefusal(url, NAME)).toMatchObject({
      problem,
      message: WRONG_START,
    });
  });

  test.each([
    ["no host", "wss://", "notUrl"],
    ["port 0", "wss://sftp.example.org:0/sftp", "portZero"],
  ])("refuses a wss url with %s as not valid", (_shape, url, problem) => {
    expect(sftpRelayUrlRefusal(url, NAME)).toMatchObject({
      problem,
      message: NOT_VALID,
    });
  });

  test.each([
    ["an upper-case host", "wss://SFTP.example.org/sftp"],
    ["the default port", "wss://sftp.example.org:443/sftp"],
    ["a dot segment", "wss://sftp.example.org/a/../sftp"],
    ["a character the parser escapes", "wss://sftp.example.org/a<b"],
    ["a mapped label separator", "wss://sftp\u3002example.org/sftp"],
  ])("refuses %s as notCanonical", (_shape, url) => {
    expect(sftpRelayUrlRefusal(url, NAME)).toMatchObject({
      problem: "notCanonical",
      message: NOT_VALID,
    });
  });

  test("the schema's refusal of a form not canonical can leave the url out", () => {
    const { error } = sftpRelayUrlSchema(NAME).safeParse(
      "wss://Sftp.Example.org/drop",
    );
    const [issue] = error?.issues ?? [];
    expect(issue.message).toContain("sftp.example.org/drop");
    expect(messageWithoutValue(issue)).toMatch(
      /^the SFTP relay url is not in canonical form; write it as /,
    );
    expect(messageWithoutValue(issue)).not.toContain("drop");
  });

  test("refuses a url longer than the bound, and admits one at it", () => {
    const prefix = "wss://sftp.example.org/";
    const atBound =
      prefix + "a".repeat(MAX_SFTP_RELAY_URL_LENGTH - prefix.length);
    expect(sftpRelayUrlRefusal(atBound, NAME)).toBeUndefined();
    expect(sftpRelayUrlRefusal(`${atBound}a`, NAME)).toMatchObject({
      problem: "tooLong",
      message: NOT_VALID,
    });
  });
});
