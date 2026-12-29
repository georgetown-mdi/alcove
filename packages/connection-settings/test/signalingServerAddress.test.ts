import { describe, expect, test } from "vitest";

import {
  authorityMovingSignalingField,
  bareSignalingAuthority,
  isBareSignalingHost,
} from "@alcove/connection-settings/signalingServerAddress";

describe("authorityMovingSignalingField", () => {
  const HOST = "broker.example.org";
  const PATH = "/api/";

  test("passes a plain hostname and mount point", () => {
    expect(authorityMovingSignalingField({ host: HOST, path: PATH })).toBe(
      undefined,
    );
  });

  test("passes an IPv6 literal and a root mount point", () => {
    expect(
      authorityMovingSignalingField({ host: "[::1]", path: "/" }),
    ).toBeUndefined();
  });

  // Every delimiter the CLI and the browser acceptor refuse in a host, one
  // case each, so a set narrowed by a later edit fails here.
  test.each([
    ["userinfo", `${HOST}@evil.example.org`],
    ["a path of its own", `${HOST}/x`],
    ["a query", `${HOST}?x`],
    ["a fragment", `${HOST}#x`],
    ["a backslash", `${HOST}\\evil.example.org`],
    ["a space", `${HOST} evil.example.org`],
    ["a tab", `${HOST}\tevil.example.org`],
    ["a newline", `${HOST}\nevil.example.org`],
    ["a control character", `${HOST}\u0001evil.example.org`],
  ])("refuses a host with %s", (_shape, host) => {
    expect(authorityMovingSignalingField({ host, path: PATH })).toBe("host");
  });

  test.each([
    ["userinfo", "/api/@evil.example.org"],
    ["a query", "/api/?x"],
    ["a fragment", "/api/#x"],
    ["a backslash", "/api\\evil.example.org"],
    ["a space", "/api /"],
    ["a tab", "/api\t/"],
    ["a newline", "/api\n/"],
    ["no leading separator", "api/"],
  ])("refuses a path with %s", (_shape, path) => {
    expect(authorityMovingSignalingField({ host: HOST, path })).toBe("path");
  });

  // A path keeps the separator it is made of, which the host refusal rejects:
  // the two fields take different rules and neither is applied to the other.
  test("passes a path with interior separators", () => {
    expect(
      authorityMovingSignalingField({ host: HOST, path: "/psi/api/" }),
    ).toBeUndefined();
  });

  test("names the host when both fields are refusable", () => {
    expect(
      authorityMovingSignalingField({
        host: `${HOST}@evil.example.org`,
        path: "api/",
      }),
    ).toBe("host");
  });
});

describe("bareSignalingAuthority", () => {
  const HOST = "broker.example.org";

  test.each([
    ["a hostname", HOST, HOST],
    ["a bracketed IPv6 literal", "[2001:db8::1]", "[2001:db8::1]"],
    ["an IPv4 literal", "192.0.2.1", "192.0.2.1"],
  ])("admits %s for either scheme", (_shape, host, hostname) => {
    for (const secure of [true, false]) {
      const authority = bareSignalingAuthority(host, secure);
      expect(authority?.hostname).toBe(hostname);
      expect(authority?.protocol).toBe(secure ? "wss:" : "ws:");
      expect(authority?.port).toBe("");
      expect(isBareSignalingHost(host)).toBe(true);
    }
  });

  // The URL parser elides a port equal to the scheme's default, and an empty
  // one, so the default-port cases pin the text test beside the parse.
  test.each([
    ["a port", `${HOST}:99`],
    ["the wss: default port", `${HOST}:443`],
    ["the ws: default port", `${HOST}:80`],
    ["an empty port", `${HOST}:`],
    ["a port past an IPv6 literal", "[2001:db8::1]:99"],
    ["a default port past an IPv6 literal", "[2001:db8::1]:443"],
    ["an unterminated IPv6 literal", "[::1"],
    ["an unbracketed IPv6 literal", "2001:db8::1"],
    ["userinfo", `${HOST}@evil.example.org`],
    ["a path of its own", `${HOST}/x`],
    ["a tab the parser would strip", `${HOST}\tx`],
    ["a control character the parser would strip", `${HOST}\u001f`],
    ["a DEL", `${HOST}\u007f`],
    ["a percent-escaped colon", `${HOST}%3A99`],
    ["no host", ""],
  ])("refuses a host with %s for either scheme", (_shape, host) => {
    for (const secure of [true, false])
      expect(bareSignalingAuthority(host, secure)).toBeUndefined();
    expect(isBareSignalingHost(host)).toBe(false);
  });
});
