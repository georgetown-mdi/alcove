import { expect, test } from "vitest";

import type { ConnectionConfig } from "@alcove/connection-settings/connection";
import { InternalConsistencyError } from "@alcove/errors/errors";

import {
  acceptorDirectories,
  RETAIN_MODE_OPTIONS,
  withInvitationRetainMode,
} from "../../src/config/invitationFileHandling.ts";
import type { ConnectionEndpoint } from "../../src/config/invitation.ts";

test.each([
  {
    channel: "sftp",
    host: "sftp.example.org",
    inboundPath: "/inviter-in",
    outboundPath: "/inviter-out",
  },
  {
    channel: "filedrop",
    inboundPath: "/inviter-in",
    outboundPath: "/inviter-out",
  },
] satisfies ConnectionEndpoint[])(
  "the acceptor of a split $channel endpoint reads where the inviter writes",
  (endpoint) => {
    expect(acceptorDirectories(endpoint)).toEqual({
      inboundPath: "/inviter-out",
      outboundPath: "/inviter-in",
    });
  },
);

test.each<ConnectionEndpoint | undefined>([
  undefined,
  { channel: "webrtc", host: "peer.example.org", path: "/psi" },
  { channel: "sftp", host: "sftp.example.org", path: "/drop" },
  { channel: "sftp", host: "sftp.example.org" },
])("an endpoint naming no pair gives no directories (%j)", (endpoint) => {
  expect(acceptorDirectories(endpoint)).toBeUndefined();
});

test.each(["inboundPath", "outboundPath"] as const)(
  "an endpoint naming only %s is refused",
  (half) => {
    expect(() =>
      acceptorDirectories({
        channel: "sftp",
        host: "sftp.example.org",
        [half]: "/drop",
      }),
    ).toThrow(InternalConsistencyError);
  },
);

test("the retain trio is merged over the connection's own options", () => {
  const connection: ConnectionConfig = {
    channel: "sftp",
    server: { host: "sftp.example.org", username: "alice", path: "/drop" },
    options: { peerTimeoutMs: 60, retainFiles: false },
  };
  expect(
    withInvitationRetainMode(connection, { inviterRetainsFiles: true }).options,
  ).toEqual({ peerTimeoutMs: 60, ...RETAIN_MODE_OPTIONS });
  expect(withInvitationRetainMode(connection, {})).toBe(connection);
});
