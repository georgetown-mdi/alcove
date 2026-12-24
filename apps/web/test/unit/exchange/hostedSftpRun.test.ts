import { describe, expect, test } from "vitest";

import { ConfirmedHostKeyMemory } from "@exchange/hostedSftpRun";

import type { ConfirmedHostKeyScope } from "@exchange/hostedSftpRun";

const FINGERPRINT = "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s";
const NOW = new Date("2026-12-04T12:00:00.000Z");
const INVITATION = {};

function scope(
  overrides: Partial<ConfirmedHostKeyScope> = {},
): ConfirmedHostKeyScope {
  return {
    invitation: INVITATION,
    expires: "2026-12-05T12:00:00.000Z",
    relayUrl: "wss://relay.example.org/sftp",
    connection: {
      channel: "sftp",
      server: { host: "sftp.example.org", username: "ana" },
    },
    ...overrides,
  };
}

describe("ConfirmedHostKeyMemory", () => {
  test("recalls nothing before a key is kept", () => {
    expect(new ConfirmedHostKeyMemory().recall(scope(), NOW)).toBeUndefined();
  });

  test("recalls the kept key for the same invitation, relay and connection, again and again", () => {
    const memory = new ConfirmedHostKeyMemory();
    memory.keep(scope(), FINGERPRINT);
    expect(memory.recall(scope(), NOW)).toBe(FINGERPRINT);
    expect(memory.recall(scope(), NOW)).toBe(FINGERPRINT);
  });

  test.each<[string, Partial<ConfirmedHostKeyScope>]>([
    ["another invitation", { invitation: {} }],
    ["another relay", { relayUrl: "wss://other.example.org/sftp" }],
    [
      "another server",
      {
        connection: {
          channel: "sftp",
          server: { host: "other.example.org", username: "ana" },
        },
      },
    ],
    [
      "another port",
      {
        connection: {
          channel: "sftp",
          server: { host: "sftp.example.org", port: 2222, username: "ana" },
        },
      },
    ],
    [
      "another directory",
      {
        connection: {
          channel: "sftp",
          server: { host: "sftp.example.org", path: "/x", username: "ana" },
        },
      },
    ],
    [
      "separate folders",
      {
        connection: {
          channel: "sftp",
          server: {
            host: "sftp.example.org",
            inboundPath: "/in",
            outboundPath: "/out",
            username: "ana",
          },
        },
      },
    ],
    [
      "another username",
      {
        connection: {
          channel: "sftp",
          server: { host: "sftp.example.org", username: "bo" },
        },
      },
    ],
    [
      "a fingerprint typed since",
      {
        connection: {
          channel: "sftp",
          server: {
            host: "sftp.example.org",
            username: "ana",
            hostKeyFingerprint: [FINGERPRINT],
          },
        },
      },
    ],
  ])("drops the kept key for %s, and does not recall it after", (_, change) => {
    const memory = new ConfirmedHostKeyMemory();
    memory.keep(scope(), FINGERPRINT);
    expect(memory.recall(scope(change), NOW)).toBeUndefined();
    expect(memory.recall(scope(), NOW)).toBeUndefined();
  });

  test("drops the kept key once the invitation has expired", () => {
    const memory = new ConfirmedHostKeyMemory();
    memory.keep(scope(), FINGERPRINT);
    expect(
      memory.recall(scope(), new Date("2026-12-05T12:00:01.000Z")),
    ).toBeUndefined();
    expect(memory.recall(scope(), NOW)).toBeUndefined();
  });

  test("keeps only the newest key", () => {
    const memory = new ConfirmedHostKeyMemory();
    const other = {};
    memory.keep(scope(), FINGERPRINT);
    memory.keep(scope({ invitation: other }), "SHA256:other");
    expect(memory.recall(scope({ invitation: other }), NOW)).toBe(
      "SHA256:other",
    );
    expect(memory.recall(scope(), NOW)).toBeUndefined();
  });
});
