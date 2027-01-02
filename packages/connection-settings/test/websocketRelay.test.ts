import { expect, test } from "vitest";

import { messageWithoutValue } from "@alcove/document-schema/quotedValue";

import {
  MAX_WEBSOCKET_RELAY_URL_LENGTH,
  safeParseConnectionConfig,
} from "../src/connection.ts";

const PASSWORD = "hunter2-not-a-real-password";

function webrtc(websocketRelay: unknown) {
  return safeParseConnectionConfig({
    channel: "webrtc",
    server: { host: "peers.example.org" },
    websocket_relay: websocketRelay,
  });
}

function messages(result: ReturnType<typeof webrtc>): string {
  return result.success
    ? ""
    : result.error.issues.map((issue) => issue.message).join("\n");
}

const FORM =
  "a wss:// url naming a host, an optional port from 1 to 65535, and the " +
  "relay's path, for example wss://relay.example.org/relay";

test.each([
  ["wss://relay.example.org/relay"],
  ["wss://relay.example.org:8443/relay"],
  ["wss://[2001:db8::1]:8443/relay"],
  ["wss://relay.example"],
  ["wss://relay.example/"],
  ["wss://relay.example:8446"],
  ["wss://relay.example:8446/path"],
])("the relay url %s parses as written", (url) => {
  const result = webrtc(url);
  expect(result.success).toBe(true);
  if (!result.success || result.data.channel !== "webrtc") return;
  expect(result.data.websocketRelay).toBe(url);
});

test("a relay url is trimmed", () => {
  const result = webrtc("  wss://relay.example.org/relay\n");
  expect(result.success).toBe(true);
  if (!result.success || result.data.channel !== "webrtc") return;
  expect(result.data.websocketRelay).toBe("wss://relay.example.org/relay");
});

test("a connection naming no relay leaves the key unset", () => {
  const result = safeParseConnectionConfig({
    channel: "webrtc",
    server: { host: "peers.example.org" },
  });
  expect(result.success).toBe(true);
  if (!result.success || result.data.channel !== "webrtc") return;
  expect(result.data.websocketRelay).toBeUndefined();
});

test.each([
  ["ws://relay.example.org/relay", `must be ${FORM}`],
  ["https://relay.example.org/relay", `must be ${FORM}`],
  ["relay.example.org/relay", `is not a url; write it as ${FORM}`],
  ["wss://relay.example.org:0/relay", `names port 0; write it as ${FORM}`],
  [
    "wss://relay.example.org/relay?x=1",
    `has a query or fragment; write it as ${FORM}`,
  ],
  ["wss://relay.example.org/relay?", "has a query or fragment"],
  ["wss://relay.example.org/relay#", "has a query or fragment"],
  ["wss://relay.example.org/relay#x", "has a query or fragment"],
])("the relay url %s is refused", (url, expected) => {
  expect(messages(webrtc(url))).toContain(`websocket_relay ${expected}`);
});

test.each([
  [
    "wss://evil.example\\@good.example/relay",
    "wss://evil.example/@good.example/relay",
  ],
  ["wss://relay.exa\tmple/relay", "wss://relay.example/relay"],
  ["wss://relay.example/re\nlay", "wss://relay.example/relay"],
  ["wss://%72elay.example/", "wss://relay.example/"],
  ["wss:///relay", "wss://relay/"],
  ["wss://Relay.Example/", "wss://relay.example/"],
  ["wss://[2001:DB8:0::1]/relay", "wss://[2001:db8::1]/relay"],
  ["wss://relay.example.org:443/relay", "wss://relay.example.org/relay"],
  ["wss://relay.example.org/a/../relay", "wss://relay.example.org/relay"],
])("the relay url %j is refused, naming %s", (url, canonical) => {
  expect(messages(webrtc(url))).toContain(
    `websocket_relay is not in canonical form; write it as ${canonical}`,
  );
});

test("a relay url not in canonical form can be refused without repeating it", () => {
  const { error } = webrtc("wss://Relay.Example.org/relay");
  expect(error?.issues.map(messageWithoutValue)).toEqual([
    `websocket_relay is not in canonical form; write it as ${FORM}, with the ` +
      "host in lowercase and no port 443",
  ]);
});

test("a relay url holding a user is refused without repeating it", () => {
  const result = webrtc(`wss://owner:${PASSWORD}@relay.example.org/relay`);
  expect(messages(result)).toContain(
    `websocket_relay names a user; write it as ${FORM}`,
  );
  expect(JSON.stringify(result)).not.toContain(PASSWORD);
});

test("a relay url over the length bound is refused", () => {
  const url = `wss://relay.example.org/${"a".repeat(MAX_WEBSOCKET_RELAY_URL_LENGTH)}`;
  expect(messages(webrtc(url))).toContain(
    `websocket_relay is longer than ${MAX_WEBSOCKET_RELAY_URL_LENGTH} characters`,
  );
});

test("a relay url that is not a string is refused", () => {
  expect(webrtc(["wss://relay.example.org/relay"]).success).toBe(false);
});
