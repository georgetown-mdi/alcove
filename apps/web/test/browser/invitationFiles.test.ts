/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { encodeInvitation, generateSharedSecret } from "@alcove/core";

import {
  INVITATION_FILE_DOWNLOAD_LABEL,
  INVITATION_FILE_NAME,
  INVITATION_FILE_NOT_READ_TEXT,
} from "@exchange/invitationFile";
import { AcceptorScreen } from "@exchange/AcceptorScreen";
import { INVITATION_BROWSE_PURPOSE } from "@jobContract/mountBrowsePurpose";
import { InviterExchangeSection } from "@exchange/InviterExchangeSection";
import { Lobby } from "@exchange/Lobby";
import { deepLinkFor } from "@psi/invitation";
import { initialRun } from "@exchange/exchangeRun";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { captureDownloads } from "./captureDownloads";

import type { GeneratedInvitation } from "@psi/invitation";
import type { InvitationToken } from "@alcove/core";

// An invitation given and taken as a file: the share screen saves it as
// invitation.txt, and the start page opens one -- chosen in the browser on a
// hosted build, or from the working folder the console lists -- and goes on
// to the review of the invitation it holds.

const navigations = vi.hoisted(() => [] as Array<unknown>);
vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock({
    onNavigate: (options) => navigations.push(options),
  }),
);

// The review never dials.
vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);
vi.mock("@psi/exchangeLifecycle", async (importOriginal) =>
  (await import("./moduleMocks")).exchangeLifecycleMock(importOriginal),
);

// Each test picks the build: the start page reads isConsoleBuild() as it
// renders.
const build = vi.hoisted(() => ({ console: false }));
vi.mock("@utils/clientConfig", async (importOriginal) => {
  const { clientConfigMock, consoleClientConfigMock } =
    await import("../utils/clientConfigMock");
  const hosted = await clientConfigMock(importOriginal);
  const consoleBuild = await consoleClientConfigMock(importOriginal);
  return Object.fromEntries(
    Object.keys(hosted).map((name) => [
      name,
      (...args: Array<unknown>) =>
        (
          (build.console ? consoleBuild : hosted) as unknown as Record<
            string,
            (...a: Array<unknown>) => unknown
          >
        )[name](...args),
    ]),
  );
});

const INVITER = "County Health Department";

async function mintInvitation(): Promise<string> {
  const token: InvitationToken = {
    version: "1",
    linkageTerms: {
      version: "1.0.0",
      identity: INVITER,
      date: "2026-01-01",
      algorithm: "psi",
      linkageStrategy: "cascade",
      output: { expectsOutput: true, shareWithPartner: true },
      deduplicate: false,
      linkageFields: [{ name: "lastName", type: "last_name" }],
      linkageKeys: [{ name: "last", elements: [{ field: "lastName" }] }],
    },
    sharedSecret: generateSharedSecret(),
    expires: new Date(Date.now() + 3600 * 1000).toISOString(),
    connectionEndpoint: {
      channel: "webrtc",
      host: "127.0.0.1",
      port: 3000,
      path: "/api/",
    },
  };
  return encodeInvitation(token);
}

/** `text` broken into lines of 76 characters, as a mail client wraps it. */
function hardWrapped(text: string): string {
  const lines: Array<string> = [];
  for (let start = 0; start < text.length; start += 76)
    lines.push(text.slice(start, start + 76));
  return `${lines.join("\r\n")}\r\n`;
}

/** The console's job API at the global fetch boundary: the working-folder
 * listing of `files`' names, and each file read answered from `files`. */
function stubConsoleFolder(files: Record<string, unknown>): {
  listings: Array<string>;
  reads: Array<unknown>;
} {
  const listings: Array<string> = [];
  const reads: Array<unknown> = [];
  const realFetch = window.fetch.bind(window);
  const jsonResponse = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  vi.stubGlobal(
    "fetch",
    (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (!url.startsWith("/api/jobs")) return realFetch(input, init);
      if (url.startsWith("/api/jobs/mounts/folder/entries")) {
        listings.push(url);
        return Promise.resolve(
          jsonResponse({
            configured: true,
            readable: true,
            entries: Object.keys(files).map((name) => ({ name, kind: "file" })),
          }),
        );
      }
      if (url === "/api/jobs/invitation/file" && init?.method === "POST") {
        const body: unknown = JSON.parse(
          typeof init.body === "string" ? init.body : "null",
        );
        reads.push(body);
        const name = (body as { file: string }).file;
        return Promise.resolve(jsonResponse(files[name]));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    },
  );
  return { listings, reads };
}

/** Render the review the start page navigated to, with its token in the
 * fragment as the /accept route takes it. */
async function expectReviewOf(token: string): Promise<void> {
  await vi.waitFor(() =>
    expect(navigations).toEqual([{ to: "/accept", hash: token }]),
  );
  app.unmount();
  window.location.hash = token;
  app.render(createElement(AcceptorScreen));
  await expect
    .element(page.getByText(`Invitation from ${INVITER}`))
    .toBeInTheDocument();
}

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  vi.unstubAllGlobals();
  window.location.hash = "";
  navigations.length = 0;
  build.console = false;
});

describe("the console start page's invitation file", () => {
  test("lists the working folder and choosing a hard-wrapped invitation file reaches the review", async () => {
    build.console = true;
    const token = await mintInvitation();
    const { listings, reads } = stubConsoleFolder({
      "clients.csv": { status: "not-invitation" },
      [INVITATION_FILE_NAME]: { status: "read", contents: hardWrapped(token) },
    });
    app.render(createElement(Lobby));

    const chooser = page.getByRole("group", {
      name: "Or choose the invitation file your partner sent",
    });
    await expect
      .element(
        chooser.getByRole("table", { name: "Files in your working folder" }),
      )
      .toBeInTheDocument();
    expect(listings).toHaveLength(1);
    expect(
      new URL(listings[0], window.location.origin).searchParams.get("purpose"),
    ).toBe(INVITATION_BROWSE_PURPOSE);

    await chooser
      .getByRole("button", { name: `Use ${INVITATION_FILE_NAME}` })
      .click();
    expect(reads).toEqual([{ file: INVITATION_FILE_NAME }]);
    await expectReviewOf(token);
  });

  test("a file that is not an invitation is refused in the error colour, and a later paste clears it", async () => {
    build.console = true;
    stubConsoleFolder({ "clients.csv": { status: "not-invitation" } });
    app.render(createElement(Lobby));

    await page.getByRole("button", { name: "Use clients.csv" }).click();
    const refusal = page.getByRole("alert");
    await expect
      .element(refusal)
      .toHaveTextContent(INVITATION_FILE_NOT_READ_TEXT["not-invitation"]);
    expect((refusal.element() as HTMLElement).style.color).toMatch(
      /^var\(--mantine-color-error(-text)?\)$/,
    );
    expect(navigations).toEqual([]);

    await page.getByRole("button", { name: "Review invitation" }).click();
    await expect
      .element(page.getByText(INVITATION_FILE_NOT_READ_TEXT["not-invitation"]))
      .not.toBeInTheDocument();
  });
});

describe("the hosted start page's invitation file", () => {
  test("opening an invitation link saved as a file reaches the review", async () => {
    const token = await mintInvitation();
    app.render(createElement(Lobby));
    await expect
      .element(page.getByRole("button", { name: "Open an invitation file" }))
      .toBeInTheDocument();

    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      new File(
        [`${deepLinkFor("https://alcove.example.org", token)}\n`],
        INVITATION_FILE_NAME,
        { type: "text/plain" },
      ),
    );
    await expectReviewOf(token);
  });
});

describe("the share screen's invitation file", () => {
  function invitation(): GeneratedInvitation {
    const shared: Pick<
      GeneratedInvitation,
      "encoded" | "deepLink" | "expires"
    > = {
      encoded: "TOKEN",
      deepLink: "https://psi.data-bridge.org/accept#TOKEN",
      expires: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    };
    return shared as GeneratedInvitation;
  }

  function renderShareScreen(shareLink: boolean): void {
    app.render(
      createElement(InviterExchangeSection, {
        invitation: invitation(),
        inviterName: INVITER,
        run: initialRun("inviter"),
        outputs: undefined,
        failure: undefined,
        runRecord: undefined,
        warnings: [],
        partnerAcceptsByCli: false,
        serverJob: false,
        jobId: undefined,
        reattached: undefined,
        reattaching: false,
        shareLink,
        onTryAgain: () => {},
        onStartOver: () => {},
        onReviewAppliedTerms: () => {},
        onAbandon: () => {},
      }),
    );
  }

  test.each([
    [
      "the link, where the screen offers one",
      true,
      "https://psi.data-bridge.org/accept#TOKEN\n",
    ],
    ["the text, where it offers no link", false, "TOKEN\n"],
  ])("saves %s on one line", async (_case, shareLink, expected) => {
    renderShareScreen(shareLink);
    const downloads = captureDownloads();
    try {
      await page
        .getByRole("button", { name: INVITATION_FILE_DOWNLOAD_LABEL })
        .click();
      await vi.waitFor(() => expect(downloads.captured).toHaveLength(1));
      await downloads.settled();
      expect(downloads.captured).toEqual([
        { fileName: INVITATION_FILE_NAME, text: expected },
      ]);
    } finally {
      downloads.restore();
    }
  });
});
