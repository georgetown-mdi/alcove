import { describe, expect, test } from "vitest";

import { partnerFileHandling } from "@exchange/createFromSteps";

const SHARED = {
  channel: "sftp",
  host: "sftp.example.org",
  path: "/exchange",
} as const;

const SPLIT = {
  channel: "sftp",
  host: "sftp.example.org",
  inboundPath: "/in",
  outboundPath: "/out",
} as const;

describe("partnerFileHandling", () => {
  test.each([
    ["one folder, nothing chosen", SHARED, undefined, false, false],
    [
      "one folder, files kept",
      SHARED,
      { retainFiles: true, locklessRendezvous: true },
      true,
      true,
    ],
    [
      "one folder, lockless alone",
      SHARED,
      { locklessRendezvous: true },
      false,
      true,
    ],
    ["separate folders keep files", SPLIT, undefined, true, false],
  ])(
    "the invitation and the accept kit state one retain mode: %s",
    (_name, endpoint, runOptions, retainsFiles, locklessRendezvous) => {
      expect(
        partnerFileHandling({
          connectionEndpoint: endpoint,
          kitEndpoint: endpoint,
          runOptions,
        }),
      ).toEqual({
        retainsFiles,
        acceptKitExchange: {
          endpoint,
          retainFiles: retainsFiles,
          locklessRendezvous,
        },
      });
    },
  );

  test("an exchange with no endpoint of its own declares nothing and has no accept kit", () => {
    expect(
      partnerFileHandling({
        connectionEndpoint: undefined,
        kitEndpoint: undefined,
        runOptions: { retainFiles: true, locklessRendezvous: true },
      }),
    ).toEqual({ retainsFiles: false, acceptKitExchange: undefined });
  });
});
