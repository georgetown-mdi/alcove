import { describe, expect, test } from "vitest";

import {
  mintedAcceptKitExchange,
  mintedOverKeptConfiguration,
} from "@console/keptConfigurationAcceptKit";
import { buildAcceptKit } from "@exchange/acceptKit";

import type { AcceptKitExchange } from "@exchange/acceptKit";
import type { InvitationToken } from "@alcove/exchange-file/invitation";
import type { JobRendezvousConfig } from "@psi/jobClient/workInputClient";

type MintedToken = Pick<
  InvitationToken,
  "connectionEndpoint" | "inviterRetainsFiles"
>;

const RENDEZVOUS: JobRendezvousConfig = {
  configured: true,
  folderName: "console-in",
};

const SPLIT_RENDEZVOUS: JobRendezvousConfig = {
  configured: true,
  split: true,
  folderName: "console-in",
  outboundFolderName: "console-out",
};

/** What the page's own steps would have the sheet state: a single filedrop
 * folder, retain and lockless both off. */
const PAGE_EXCHANGE: AcceptKitExchange = {
  endpoint: { channel: "filedrop", path: "console-in" },
  retainFiles: false,
  locklessRendezvous: false,
};

/** The accept kit for a mint over a kept `alcove.yaml`; `lockless` is what
 * the console read from that file, `"unread"` where it read none. */
function keptMint(
  token: MintedToken,
  lockless: boolean | "unread" = false,
  rendezvous: JobRendezvousConfig = RENDEZVOUS,
  pageExchange: AcceptKitExchange = PAGE_EXCHANGE,
): AcceptKitExchange | undefined {
  const locklessRendezvous = lockless === "unread" ? undefined : lockless;
  return mintedAcceptKitExchange({
    pageExchange,
    mint: {
      filesKept: ["alcove.yaml"],
      ...(locklessRendezvous !== undefined ? { locklessRendezvous } : {}),
      token,
    },
    rendezvous,
  });
}

function sheetOf(exchange: AcceptKitExchange | undefined): string {
  if (exchange === undefined) throw new Error("expected an accept kit");
  return buildAcceptKit({ ...exchange, version: "1.4.2" });
}

describe("mintedAcceptKitExchange over a kept alcove.yaml", () => {
  test("states the kept file's retain mode, which the page had off", () => {
    const exchange = keptMint({
      connectionEndpoint: { channel: "filedrop", path: "console-in" },
      inviterRetainsFiles: true,
    });
    expect(exchange).toMatchObject({
      retainFiles: true,
      locklessRendezvous: true,
    });
    expect(sheetOf(exchange)).toContain("--retain-files");
  });

  test("states no retain mode where the kept file has it off and the page on", () => {
    const exchange = keptMint(
      { connectionEndpoint: { channel: "filedrop", path: "console-in" } },
      false,
      RENDEZVOUS,
      { ...PAGE_EXCHANGE, retainFiles: true, locklessRendezvous: true },
    );
    expect(exchange).toMatchObject({
      retainFiles: false,
      locklessRendezvous: false,
    });
    const text = sheetOf(exchange);
    expect(text).not.toContain("--retain-files");
    expect(text).not.toContain("--lockless-rendezvous");
  });

  test("states the lockless rendezvous the console read from the kept file", () => {
    const exchange = keptMint(
      { connectionEndpoint: { channel: "filedrop", path: "console-in" } },
      true,
    );
    expect(exchange?.locklessRendezvous).toBe(true);
    expect(sheetOf(exchange)).toContain("--lockless-rendezvous");
  });

  test("names the kept file's SFTP server, not the page's endpoint", () => {
    const exchange = keptMint({
      connectionEndpoint: {
        channel: "sftp",
        host: "kept.example.org",
        port: 2200,
        path: "/kept/drop",
      },
    });
    expect(exchange?.endpoint).toEqual({
      channel: "sftp",
      host: "kept.example.org",
      port: 2200,
      path: "/kept/drop",
    });
    expect(sheetOf(exchange)).toContain("kept.example.org");
  });

  test("prints the folder name the console passed the CLI", () => {
    expect(
      keptMint({
        connectionEndpoint: { channel: "filedrop", path: "console-in" },
      })?.endpoint,
    ).toEqual({ channel: "filedrop", path: "console-in" });
  });

  test("omits a folder name the CLI took from the kept file's own path", () => {
    const exchange = keptMint({
      connectionEndpoint: { channel: "filedrop", path: "share-in" },
    });
    expect(exchange?.endpoint).toEqual({ channel: "filedrop" });
    expect(sheetOf(exchange)).not.toContain("share-in");
  });

  test("takes the split shape from the token while the console has one folder", () => {
    const exchange = keptMint({
      connectionEndpoint: {
        channel: "filedrop",
        inboundPath: "share-in",
        outboundPath: "share-out",
      },
      inviterRetainsFiles: true,
    });
    expect(exchange?.endpoint).toEqual({ channel: "filedrop", split: true });
    expect(exchange?.retainFiles).toBe(true);
  });

  test("prints split folder names only where both are the console's", () => {
    expect(
      keptMint(
        {
          connectionEndpoint: {
            channel: "filedrop",
            inboundPath: "console-in",
            outboundPath: "console-out",
          },
          inviterRetainsFiles: true,
        },
        false,
        SPLIT_RENDEZVOUS,
      )?.endpoint,
    ).toEqual({
      channel: "filedrop",
      split: true,
      inboundPath: "console-in",
      outboundPath: "console-out",
    });
  });

  test("has no sheet where the console could not read the lockless rendezvous", () => {
    expect(
      keptMint(
        { connectionEndpoint: { channel: "filedrop", path: "console-in" } },
        "unread",
      ),
    ).toBeUndefined();
  });

  test("has no sheet where the kept file names a webrtc exchange", () => {
    expect(
      keptMint({
        connectionEndpoint: {
          channel: "webrtc",
          host: "signal.example.org",
          path: "/",
        },
      }),
    ).toBeUndefined();
  });
});

describe("mintedAcceptKitExchange on a fresh working folder", () => {
  test("returns the page's own exchange unchanged", () => {
    expect(
      mintedAcceptKitExchange({
        pageExchange: PAGE_EXCHANGE,
        mint: {
          filesKept: [],
          token: {
            connectionEndpoint: { channel: "filedrop", path: "elsewhere" },
            inviterRetainsFiles: true,
          },
        },
        rendezvous: RENDEZVOUS,
      }),
    ).toBe(PAGE_EXCHANGE);
  });

  test("returns the page's own exchange where no console mint ran", () => {
    expect(
      mintedAcceptKitExchange({
        pageExchange: PAGE_EXCHANGE,
        mint: undefined,
        rendezvous: RENDEZVOUS,
      }),
    ).toBe(PAGE_EXCHANGE);
  });

  test("counts only an alcove.yaml among the kept files", () => {
    expect(mintedOverKeptConfiguration(["alcove.yaml"])).toBe(true);
    expect(mintedOverKeptConfiguration([])).toBe(false);
  });
});
