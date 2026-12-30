import { describe, expect, test } from "vitest";

import { reviewedInvitationTerms } from "@psi/reviewedInvitation";

import {
  REVIEWED_INVITATION,
  REVIEWED_TERMS,
} from "@alcove/testkit/reviewedInvitation";

describe("reviewedInvitationTerms", () => {
  test("reads the terms, expiry and endpoint the CLI's review states", () => {
    expect(reviewedInvitationTerms(REVIEWED_INVITATION)).toEqual(
      REVIEWED_TERMS,
    );
  });

  test("copies each endpoint's locator members and the declarations", () => {
    const relay = {
      turn: ["turns:relay.example.org:5349"],
      registrar: "https://relay.example.org",
    };
    const sftp = {
      channel: "sftp",
      host: "sftp.example.org",
      port: 2022,
      inboundPath: "/in",
      outboundPath: "/out",
      relayUrl: "wss://relay.example.org/sftp",
    } as const;
    const filedrop = { channel: "filedrop", path: "/exchange" } as const;
    for (const connectionEndpoint of [
      { channel: "webrtc", host: "broker.example.org", relay },
      sftp,
      filedrop,
    ] as const)
      expect(
        reviewedInvitationTerms({
          ...REVIEWED_INVITATION,
          connectionEndpoint,
          inviterRetainsFiles: true,
          inviterSigningFingerprint: "f".repeat(43),
        }),
      ).toEqual({
        ...REVIEWED_TERMS,
        connectionEndpoint,
        inviterRetainsFiles: true,
        inviterSigningFingerprint: "f".repeat(43),
      });
  });

  test("leaves out a member the review does not state", () => {
    const withExtra = reviewedInvitationTerms({
      ...REVIEWED_INVITATION,
      sharedSecret: "A".repeat(43),
      connectionEndpoint: {
        ...REVIEWED_INVITATION.connectionEndpoint,
        password: "hunter2",
      },
    });
    expect(withExtra).toEqual(REVIEWED_TERMS);
  });

  test.each<[string, unknown]>([
    ["no object", "review"],
    ["no linkage terms", { expires: REVIEWED_INVITATION.expires }],
    [
      "terms the library refuses",
      {
        ...REVIEWED_INVITATION,
        linkageTerms: { ...REVIEWED_INVITATION.linkageTerms, algorithm: "x" },
      },
    ],
    ["an expiry that is not text", { ...REVIEWED_INVITATION, expires: 1 }],
    [
      "a retain declaration that is not a boolean",
      { ...REVIEWED_INVITATION, inviterRetainsFiles: "yes" },
    ],
    [
      "an endpoint of another channel",
      { ...REVIEWED_INVITATION, connectionEndpoint: { channel: "smtp" } },
    ],
    [
      "an endpoint with no host",
      { ...REVIEWED_INVITATION, connectionEndpoint: { channel: "webrtc" } },
    ],
    [
      "a port that is not a whole number",
      {
        ...REVIEWED_INVITATION,
        connectionEndpoint: { channel: "sftp", host: "h", port: "22" },
      },
    ],
    [
      "a relay whose urls are not a list",
      {
        ...REVIEWED_INVITATION,
        connectionEndpoint: {
          channel: "webrtc",
          host: "h",
          relay: { turn: "turns:relay.example.org" },
        },
      },
    ],
  ])("refuses a review with %s", (_label, review) => {
    expect(reviewedInvitationTerms(review)).toBeUndefined();
  });
});
