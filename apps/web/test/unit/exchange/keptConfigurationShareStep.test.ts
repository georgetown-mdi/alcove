import { describe, expect, test } from "vitest";

import { getDefaultLinkageTerms } from "@alcove/core";

import {
  committedMint,
  shareStepStatements,
  sharesInvitationLink,
} from "@exchange/keptConfigurationShareStep";
import {
  keptConfigurationPeerWindowBody,
  serverJobPeerWindowBody,
} from "@exchange/RunSurface";
import { editorFromCsv } from "@psi/inviterEditor";
import { inviterLedgerRows } from "@psi/ledger";

import type { AcquiredCsv, InviterEditor } from "@psi/inviterEditor";
import type { ConnectionEndpoint, LinkageTerms } from "@alcove/core";
import type { GeneratedInvitation } from "@psi/invitation";
import type { SavedExchange } from "@exchange/SaveExchangeSection";
import type { Transport } from "@psi/transportChooser";

const csv: AcquiredCsv = {
  fileName: "clients.csv",
  sizeBytes: 1024,
  rawRows: [
    {
      client_id: "1",
      first_name: "Ann",
      last_name: "Lee",
      dob: "01/02/1990",
      ssn4: "1234",
      program_code: "A",
    },
  ],
  columns: [
    "client_id",
    "first_name",
    "last_name",
    "dob",
    "ssn4",
    "program_code",
  ],
  rowCount: 1,
};

const EXPIRES = "2026-12-18T12:00:00.000Z";

/** Terms a kept alcove.yaml set, differing from the page's draft in every
 * row the ledger states from terms. */
function keptTerms(): LinkageTerms {
  const terms = getDefaultLinkageTerms("Kept Org");
  return {
    ...terms,
    algorithm: "psi-c",
    output: { expectsOutput: false, shareWithPartner: true },
    linkageKeys: terms.linkageKeys
      .slice(0, 1)
      .map((key) => ({ ...key, name: "kept_file_key" })),
    payload: { send: [{ name: "kept_column" }] },
    legalAgreement: { reference: "DUA-KEPT-7" },
  };
}

function invitationOf(
  linkageTerms: LinkageTerms,
  connectionEndpoint?: ConnectionEndpoint,
): GeneratedInvitation {
  return {
    linkageTerms,
    rawRows: [],
    columns: [],
    encoded: "token",
    deepLink: "https://alcove.example/accept#token",
    sharedSecret: "secret",
    expires: EXPIRES,
    ...(connectionEndpoint !== undefined ? { connectionEndpoint } : {}),
  };
}

function pageEditor(): InviterEditor {
  return editorFromCsv("Page Org", csv);
}

function rowValue(
  rows: ReturnType<typeof inviterLedgerRows>,
  label: string,
): string | ReadonlyArray<string> | undefined {
  const row = rows.find((entry) => entry.label === label);
  return row?.value ?? row?.muted;
}

function ledgerFor(
  editor: InviterEditor,
  statements: ReturnType<typeof shareStepStatements>,
): ReturnType<typeof inviterLedgerRows> {
  return inviterLedgerRows(
    editor,
    statements.transport,
    "server-job",
    EXPIRES,
    undefined,
    statements.ledgerTerms,
  );
}

describe("the share step over a kept alcove.yaml", () => {
  const editor = pageEditor();
  const statements = shareStepStatements({
    invitation: invitationOf(keptTerms(), {
      channel: "sftp",
      host: "kept.example.org",
      path: "/drop",
    }),
    mintedOverKeptConfiguration: true,
    pageTransport: "filedrop",
    runMode: "server-job",
    pagePeerTimeoutMs: 2 * 3_600_000,
  });

  test("the ledger states the token's terms, not the page's draft", () => {
    expect(statements.ledgerTerms).toEqual(keptTerms());
    const rows = ledgerFor(editor, statements);
    expect(rowValue(rows, "Matched on")).toEqual(["1. kept_file_key"]);
    expect(rowValue(rows, "Results go to")).toBe("Only your partner");
    expect(rowValue(rows, "Agreement")).toBe("DUA-KEPT-7");
    expect(rowValue(rows, "You will receive")).toBe(
      "Nothing - only your partner receives the count",
    );
    expect(rowValue(rows, "You will send")).toBe("Nothing - matching only");
    expect(rows).not.toEqual(
      inviterLedgerRows(editor, "filedrop", "server-job", EXPIRES),
    );
  });

  test("the send row names the token's columns where the partner gets matched rows", () => {
    const terms: LinkageTerms = { ...keptTerms(), algorithm: "psi" };
    const rows = ledgerFor(
      editor,
      shareStepStatements({
        invitation: invitationOf(terms, {
          channel: "filedrop",
          path: "in",
        }),
        mintedOverKeptConfiguration: true,
        pageTransport: "filedrop",
        runMode: "server-job",
        pagePeerTimeoutMs: undefined,
      }),
    );
    expect(rowValue(rows, "You will send")).toContain("kept_column");
  });

  test("the transport is the token's channel", () => {
    expect(statements.transport).toBe("sftp");
    expect(rowValue(ledgerFor(editor, statements), "How it runs")).toBe(
      "SFTP (command-line tool)",
    );
  });

  test("the footer's partner result is the token's", () => {
    expect(statements.partnerResult).toBe("count-only");
  });

  test("the peer window names the kept file rather than the page's peer timeout", () => {
    expect(statements.peerWindowBody).toBe(
      keptConfigurationPeerWindowBody("sftp"),
    );
    expect(statements.peerWindowBody).toContain(
      "The working folder's alcove.yaml sets how long yours waits",
    );
    expect(statements.peerWindowBody).not.toContain("2 hours");
    expect(statements.peerWindowBody).not.toContain("about");
  });

  test("a webrtc token over a file-sync page names WebRTC and its partner", () => {
    const webrtc = shareStepStatements({
      invitation: invitationOf(keptTerms(), {
        channel: "webrtc",
        host: "signal.example.org",
        path: "/",
      }),
      mintedOverKeptConfiguration: true,
      pageTransport: "sftp",
      runMode: "server-job",
      pagePeerTimeoutMs: undefined,
    });
    expect(webrtc.transport).toBe("webrtc");
    expect(webrtc.peerWindowBody).toBe(
      keptConfigurationPeerWindowBody("webrtc"),
    );
    expect(webrtc.peerWindowBody).toContain("their Alcove web app page");
  });
});

function savedOf(
  invitation: GeneratedInvitation,
  mintedOverKeptConfiguration: boolean,
): SavedExchange {
  return {
    invitation,
    fileName: "alcove.yaml and .alcove.key",
    workingFolderInput: "clients.csv",
    mintedOverKeptConfiguration,
  };
}

/** The statements the screen derives for a save, as `InviterScreen` does. */
function saveStatements(
  saved: SavedExchange | undefined,
  pageTransport: Transport,
): ReturnType<typeof shareStepStatements> {
  const committed = committedMint({
    shareInvitation: undefined,
    shareMintedOverKeptConfiguration: false,
    saved,
  });
  return shareStepStatements({
    invitation: committed.invitation,
    mintedOverKeptConfiguration: committed.mintedOverKeptConfiguration,
    pageTransport,
    runMode: "server-job",
    pagePeerTimeoutMs: undefined,
  });
}

describe("the save step over a kept alcove.yaml", () => {
  const editor = pageEditor();
  const kept = savedOf(
    invitationOf(keptTerms(), {
      channel: "webrtc",
      host: "signal.example.org",
      path: "/",
    }),
    true,
  );

  test("the ledger states the token's terms, not the page's draft", () => {
    const statements = saveStatements(kept, "sftp");
    expect(statements.ledgerTerms).toEqual(keptTerms());
    const rows = ledgerFor(editor, statements);
    expect(rowValue(rows, "Matched on")).toEqual(["1. kept_file_key"]);
    expect(rowValue(rows, "Agreement")).toBe("DUA-KEPT-7");
    expect(rows).not.toEqual(
      inviterLedgerRows(editor, "sftp", "server-job", EXPIRES),
    );
  });

  test("the statements name the token's channel, not the page's", () => {
    expect(saveStatements(kept, "sftp").transport).toBe("webrtc");
    const filedrop = saveStatements(
      savedOf(
        invitationOf(keptTerms(), { channel: "filedrop", path: "in" }),
        true,
      ),
      "sftp",
    );
    expect(filedrop.transport).toBe("filedrop");
  });

  test("the share flow's mint, where it holds one, is what is stated", () => {
    const committed = committedMint({
      shareInvitation: invitationOf(keptTerms()),
      shareMintedOverKeptConfiguration: true,
      saved: savedOf(invitationOf(getDefaultLinkageTerms("Saved Org")), false),
    });
    expect(committed.mintedOverKeptConfiguration).toBe(true);
    expect(committed.invitation?.linkageTerms).toEqual(keptTerms());
  });
});

describe("the save step of a fresh save", () => {
  const editor = pageEditor();

  test.each<[Exclude<Transport, "browser" | "webrtc">]>([
    ["sftp"],
    ["filedrop"],
  ])("states the page's own values: %s", (pageTransport) => {
    const fresh = savedOf(
      invitationOf(keptTerms(), {
        channel: "webrtc",
        host: "signal.example.org",
        path: "/",
      }),
      false,
    );
    const statements = saveStatements(fresh, pageTransport);
    expect(statements.ledgerTerms).toBeUndefined();
    expect(statements.transport).toBe(pageTransport);
    expect(ledgerFor(editor, statements)).toEqual(
      inviterLedgerRows(editor, pageTransport, "server-job", EXPIRES),
    );
  });

  test("before any save, the page's values", () => {
    expect(saveStatements(undefined, "filedrop").transport).toBe("filedrop");
  });
});

describe("the share step of a fresh mint", () => {
  test.each<[Exclude<Transport, "browser">, number | undefined]>([
    ["filedrop", undefined],
    ["sftp", 2 * 3_600_000],
    ["webrtc", 30 * 60_000],
  ])("states the page's own values: %s", (pageTransport, pagePeerTimeoutMs) => {
    const editor = pageEditor();
    const statements = shareStepStatements({
      invitation: invitationOf(keptTerms(), {
        channel: "sftp",
        host: "kept.example.org",
      }),
      mintedOverKeptConfiguration: false,
      pageTransport,
      runMode: "server-job",
      pagePeerTimeoutMs,
    });
    expect(statements).toEqual({
      ledgerTerms: undefined,
      transport: pageTransport,
      partnerResult: undefined,
      peerWindowBody: serverJobPeerWindowBody(pageTransport, pagePeerTimeoutMs),
    });
    expect(ledgerFor(editor, statements)).toEqual(
      inviterLedgerRows(editor, pageTransport, "server-job", EXPIRES),
    );
  });

  test("states no peer window for a run in this browser", () => {
    expect(
      shareStepStatements({
        invitation: undefined,
        mintedOverKeptConfiguration: false,
        pageTransport: "browser",
        runMode: "browser",
        pagePeerTimeoutMs: undefined,
      }).peerWindowBody,
    ).toBeUndefined();
  });

  test("a run of the opened configuration, which mints nothing, states the page's values", () => {
    expect(
      shareStepStatements({
        invitation: undefined,
        mintedOverKeptConfiguration: true,
        pageTransport: "filedrop",
        runMode: "server-job",
        pagePeerTimeoutMs: undefined,
      }).transport,
    ).toBe("filedrop");
  });
});

describe("the link the share step offers", () => {
  const CONSOLE_ORIGIN = "http://localhost:8080";
  const WEB_APP_LINK = "https://alcove.example/accept#token";
  const CONSOLE_LINK = `${CONSOLE_ORIGIN}/accept#token`;

  function linkOffered(
    invitation: GeneratedInvitation,
    mintedOverKeptConfiguration: boolean,
    deepLink: string,
  ): boolean {
    const statements = shareStepStatements({
      invitation,
      mintedOverKeptConfiguration,
      pageTransport: "sftp",
      runMode: "server-job",
      pagePeerTimeoutMs: undefined,
    });
    return sharesInvitationLink({
      transport: statements.transport,
      mintedOverKeptConfiguration,
      deepLink,
      pageOrigin: CONSOLE_ORIGIN,
    });
  }

  test.each([CONSOLE_LINK, WEB_APP_LINK])(
    "a WebRTC kept file naming a coordination server gets the invitation alone, never a link (%s)",
    (deepLink) => {
      const invitation = invitationOf(keptTerms(), {
        channel: "webrtc",
        host: "signal.example.org",
        path: "/",
      });
      expect(linkOffered(invitation, true, deepLink)).toBe(false);
    },
  );

  test.each([CONSOLE_LINK, WEB_APP_LINK])(
    "a WebRTC kept file naming no coordination server gets the invitation alone, never a link (%s)",
    (deepLink) => {
      const invitation = invitationOf(keptTerms());
      expect(linkOffered(invitation, true, deepLink)).toBe(false);
    },
  );

  test("a file-sync kept file's invitation is offered as a link too, as any file-sync one is", () => {
    const invitation = invitationOf(keptTerms(), {
      channel: "sftp",
      host: "kept.example.org",
    });
    expect(linkOffered(invitation, true, CONSOLE_LINK)).toBe(true);
  });

  test("with no kept file, a WebRTC link is offered only where it opens in another web app", () => {
    const offered = (deepLink: string | undefined) =>
      sharesInvitationLink({
        transport: "webrtc",
        mintedOverKeptConfiguration: false,
        deepLink,
        pageOrigin: CONSOLE_ORIGIN,
      });
    expect(offered(WEB_APP_LINK)).toBe(true);
    expect(offered(CONSOLE_LINK)).toBe(false);
    expect(offered(undefined)).toBe(false);
  });
});
