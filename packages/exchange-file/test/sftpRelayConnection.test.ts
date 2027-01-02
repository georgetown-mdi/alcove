import { describe, expect, test } from "vitest";
import YAML from "yaml";

import { safeParseConnectionConfig } from "@alcove/connection-settings/connection";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";
import { endpointFromConnection } from "../src/endpointProducer.ts";
import { serializeExchangeDocument } from "../src/exchangeDocument.ts";
import {
  parseStoredExchangeSpec,
  safeParseExchangeSpec,
} from "../src/exchangeSpec.ts";
import {
  MAX_SFTP_RELAY_URL_LENGTH,
  sftpRelayUrlRefusal,
} from "@alcove/connection-settings/sftpRelayUrl";

const RELAY = "wss://sftp-relay.example.org/sftp";

const sftpConnection = (sftpRelay: unknown) => ({
  channel: "sftp",
  sftp_relay: sftpRelay,
  server: {
    host: "sftp.example.org",
    path: "/exchanges/drop",
    username: "agency-a",
  },
});

const linkageTerms = {
  version: "1.0.0",
  identity: "Agency A",
  date: "2025-01-01",
  algorithm: "psi",
  output: { expects_output: true, share_with_partner: true },
  deduplicate: false,
  linkage_fields: [{ name: "ssn", type: "ssn" }],
  linkage_keys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};

describe("connection.sftp_relay", () => {
  test("takes a wss url", () => {
    const parsed = safeParseConnectionConfig(sftpConnection(RELAY));
    expect(parsed.success).toBe(true);
    if (parsed.success)
      expect((parsed.data as SFTPConnectionConfig).sftpRelay).toBe(RELAY);
  });

  // One url for each refusal the --sftp-relay rule has.
  test.each([
    [
      "tooLong",
      `wss://sftp.example.org/${"a".repeat(MAX_SFTP_RELAY_URL_LENGTH)}`,
    ],
    ["delimiter", "wss://user@sftp.example.org/sftp"],
    ["notUrl", "sftp-relay.example.org/sftp"],
    ["notWss", "ws://sftp-relay.example.org/sftp"],
    ["portZero", "wss://sftp-relay.example.org:0/sftp"],
    ["notCanonical", "wss://Sftp-Relay.example.org/a/../sftp"],
  ])("refuses a url the rule refuses as %s, in its words", (problem, url) => {
    const refusal = sftpRelayUrlRefusal(url, "sftp_relay");
    expect(refusal?.problem).toBe(problem);
    const parsed = safeParseConnectionConfig(sftpConnection(url));
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(parsed.error.issues).toEqual([
      expect.objectContaining({
        path: ["sftpRelay"],
        message: refusal?.message,
      }),
    ]);
  });

  test.each([
    ["a capital letter", "wss://Sftp-Relay.example.org/sftp"],
    [":443", "wss://sftp-relay.example.org:443/sftp"],
  ])(
    "reads a url with %s as the accepted form, which an endpoint then names",
    (_shape, url) => {
      const parsed = safeParseExchangeSpec({
        connection: sftpConnection(url),
        linkage_terms: linkageTerms,
      });
      if (!parsed.success) throw parsed.error;
      const connection = parsed.data.connection as SFTPConnectionConfig;
      expect(connection.sftpRelay).toBe(RELAY);
      expect(endpointFromConnection(connection)).toMatchObject({
        relayUrl: RELAY,
      });
    },
  );

  test("a document a web record stored is held to the accepted form", () => {
    const stored = (url: string) => () =>
      parseStoredExchangeSpec({
        connection: sftpConnection(url),
        linkage_terms: linkageTerms,
      });
    expect(stored(RELAY)).not.toThrow();
    expect(stored("wss://Sftp-Relay.example.org/sftp")).toThrow(
      "sftp_relay must have wss:// and its host in lowercase, and no :443",
    );
  });

  test("is no key of a webrtc connection", () => {
    const parsed = safeParseConnectionConfig({
      channel: "webrtc",
      server: { host: "peer.example.org" },
      sftp_relay: RELAY,
    });
    expect(parsed.success).toBe(false);
  });

  test("is refused on a filedrop connection, as an sftp-only setting", () => {
    const parsed = safeParseConnectionConfig({
      channel: "filedrop",
      path: "/mnt/share/drop",
      sftp_relay: RELAY,
    });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(parsed.error.issues).toEqual([
      expect.objectContaining({
        path: ["sftpRelay"],
        message: "sftp_relay applies to an sftp connection only; remove it",
      }),
    ]);
  });

  test("is refused on a filedrop connection naming the key as written in camelCase", () => {
    const parsed = safeParseConnectionConfig({
      channel: "filedrop",
      path: "/mnt/share/drop",
      sftpRelay: RELAY,
    });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(parsed.error.issues).toEqual([
      expect.objectContaining({
        path: ["sftpRelay"],
        message: "sftpRelay applies to an sftp connection only; remove it",
      }),
    ]);
  });

  test.each(["sftp_relay", "sftpRelay"])(
    "an exchange file with a filedrop connection writing %s is refused naming it as written",
    (key) => {
      const parsed = safeParseExchangeSpec({
        connection: {
          channel: "filedrop",
          path: "/mnt/share/drop",
          [key]: RELAY,
        },
        linkage_terms: linkageTerms,
      });
      expect(parsed.success).toBe(false);
      if (parsed.success) return;
      expect(parsed.error.issues.map((issue) => issue.message)).toEqual([
        `${key} applies to an sftp connection only; remove it`,
      ]);
    },
  );

  test("an exchange file holding it loads, and writes it back", () => {
    const parsed = safeParseExchangeSpec({
      connection: sftpConnection(RELAY),
      linkage_terms: linkageTerms,
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    const written = YAML.parse(serializeExchangeDocument(parsed.data)) as {
      connection: Record<string, unknown>;
    };
    expect(written.connection.sftp_relay).toBe(RELAY);
  });
});

describe("endpointFromConnection on an sftp connection", () => {
  const server = { host: "sftp.example.org", username: "agency-a" };

  test("names sftp_relay as the endpoint's relayUrl", () => {
    expect(
      endpointFromConnection({
        channel: "sftp",
        sftpRelay: RELAY,
        server: { ...server, path: "/exchanges/drop" },
      }),
    ).toEqual({
      channel: "sftp",
      host: "sftp.example.org",
      path: "/exchanges/drop",
      relayUrl: RELAY,
    });
    expect(
      endpointFromConnection({
        channel: "sftp",
        sftpRelay: RELAY,
        server: { ...server, inboundPath: "/in", outboundPath: "/out" },
      }),
    ).toEqual({
      channel: "sftp",
      host: "sftp.example.org",
      inboundPath: "/in",
      outboundPath: "/out",
      relayUrl: RELAY,
    });
  });

  test("names no relay where the connection has none", () => {
    expect(
      endpointFromConnection({ channel: "sftp", server }),
    ).not.toHaveProperty("relayUrl");
  });
});
