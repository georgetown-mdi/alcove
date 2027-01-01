/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  decodeInvitation,
  encodeInvitation,
} from "@alcove/exchange-file/invitation";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import {
  DEMO_SITE_LINK_REFUSAL,
  INVITATION_FILE_DOWNLOAD_LABEL,
  INVITATION_FILE_EMPTY,
  INVITATION_FILE_NAME,
  INVITATION_FILE_NOT_READ_TEXT,
  INVITATION_FILE_SECRET_NOTE,
  heldInvitationFragment,
} from "@exchange/invitationFile";
import { AFTER_FILE_DIALOG_MS } from "@components/useDeferredAnnouncement";
import { ConsoleAcceptorScreen } from "@console/ConsoleAcceptorScreen";
import { ConsoleInviterExchangeSection } from "@console/ConsoleInviterExchangeSection";
import { ConsoleLobby } from "@console/ConsoleLobby";
import { INVITATION_BROWSE_PURPOSE } from "@alcove/console-job-api/mountBrowsePurpose";
import { ReinvitePanel } from "@recurring/ManagedRunRecovery";
import { WebAcceptorScreen } from "@web/WebAcceptorScreen";
import { WebInviterExchangeSection } from "@web/WebInviterExchangeSection";
import { WebLobby } from "@web/WebLobby";
import { deepLinkFor } from "@psi/invitation";
import { initialRun } from "@exchange/exchangeRun";

import {
  heldInvitationAnswer,
  invitationReviewAnswer,
  isInvitationReviewUrl,
} from "@alcove/testkit/reviewedInvitation";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { captureDownloads } from "./captureDownloads";
import { listenForStatus } from "./spokenStatus";

import type { DefaultRelayBuild } from "@utils/clientConfig";
import type { GeneratedInvitation } from "@psi/invitation";
import type { InvitationToken } from "@alcove/exchange-file/invitation";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedReinvite } from "@psi/managed/managedReinvite";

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

// Each test picks the build, and the default relay it offers where it sets
// one: the start page reads isConsoleBuild() and defaultRelayBuild() as it
// renders.
const build = vi.hoisted(
  (): { console: boolean; relay: DefaultRelayBuild | undefined } => ({
    console: false,
    relay: undefined,
  }),
);
vi.mock("@utils/clientConfig", async (importOriginal) => {
  const { clientConfigMock, consoleClientConfigMock } =
    await import("../utils/clientConfigMock");
  const hosted = await clientConfigMock(importOriginal);
  const consoleBuild = await consoleClientConfigMock(importOriginal);
  return Object.fromEntries(
    Object.keys(hosted).map((name) => [
      name,
      (...args: Array<unknown>) =>
        name === "defaultRelayBuild" && build.relay !== undefined
          ? build.relay
          : (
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
      // The accept page's review of its invitation.
      if (isInvitationReviewUrl(url))
        return invitationReviewAnswer(url, init?.body);
      return Promise.resolve(new Response(null, { status: 404 }));
    },
  );
  return { listings, reads };
}

/** The console's answer for `token`, reviewed and held, and the accept
 * page's fragment naming it. */
async function heldRead(
  token: string,
  demoSiteLink = false,
): Promise<{ answer: unknown; fragment: string }> {
  const answer = heldInvitationAnswer(
    await decodeInvitation(token),
    demoSiteLink,
  );
  return {
    answer,
    fragment: heldInvitationFragment(answer.invitationReference),
  };
}

/** Render the review the start page navigated to, with `fragment`, its
 * token or on the console its held invitation, as the /accept route takes
 * it. */
async function expectReviewOf(fragment: string): Promise<void> {
  await vi.waitFor(() =>
    expect(navigations).toEqual([{ to: "/accept", hash: fragment }]),
  );
  app.unmount();
  window.location.hash = fragment;
  app.render(
    createElement(build.console ? ConsoleAcceptorScreen : WebAcceptorScreen),
  );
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
  build.relay = undefined;
});

describe("the console start page's invitation file", () => {
  test("lists the working folder and choosing an invitation file reaches the review", async () => {
    build.console = true;
    const held = await heldRead(await mintInvitation());
    const { listings, reads } = stubConsoleFolder({
      "clients.csv": { status: "not-invitation" },
      [INVITATION_FILE_NAME]: held.answer,
    });
    app.render(createElement(ConsoleLobby));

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
    await expectReviewOf(held.fragment);
  });

  test("a file that is not an invitation is refused in the error colour, and a later paste clears it", async () => {
    build.console = true;
    stubConsoleFolder({ "clients.csv": { status: "not-invitation" } });
    app.render(createElement(ConsoleLobby));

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

  test("a demo-site link file is refused as a pasted one is, where the site's relay is offered switched off", async () => {
    build.console = true;
    build.relay = {
      kind: "opt-in",
      relay: {
        turnUrl: "turns:turn.example.org:443?transport=tcp",
        registrarUrl: "https://registrar.example.org",
      },
    };
    stubConsoleFolder({
      [INVITATION_FILE_NAME]: (await heldRead(await mintInvitation(), true))
        .answer,
    });
    app.render(createElement(ConsoleLobby));

    await page
      .getByRole("button", { name: `Use ${INVITATION_FILE_NAME}` })
      .click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent(DEMO_SITE_LINK_REFUSAL);
    expect(navigations).toEqual([]);
  });
});

describe("the console start page's pasted invitation", () => {
  test("the paste field is read-only while the console reviews it, and editable once answered", async () => {
    build.console = true;
    const token = await mintInvitation();
    const held = await heldRead(token);
    let answer: (response: Response) => void = () => {};
    const realFetch = window.fetch.bind(window);
    vi.stubGlobal(
      "fetch",
      (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
        String(input) === "/api/jobs/invitation/paste"
          ? new Promise((resolve) => {
              answer = resolve;
            })
          : realFetch(input, init),
    );
    app.render(createElement(ConsoleLobby));

    const field = page.getByRole("textbox", {
      name: "Have an invitation? Paste it here",
    });
    await field.fill(token);
    await page.getByRole("button", { name: "Review invitation" }).click();
    await expect.element(field).toHaveAttribute("readonly");

    answer(
      new Response(JSON.stringify(held.answer), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    await vi.waitFor(() =>
      expect(navigations).toEqual([{ to: "/accept", hash: held.fragment }]),
    );
    await expect.element(field).not.toHaveAttribute("readonly");
  });
});

describe("the hosted start page's invitation file", () => {
  test("opening an invitation link saved as a file reaches the review", async () => {
    const token = await mintInvitation();
    app.render(createElement(WebLobby));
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

  test("a refused file is shown at once and spoken once the file dialog has closed, by no alert", async () => {
    app.render(createElement(WebLobby));
    await expect
      .element(page.getByRole("button", { name: "Open an invitation file" }))
      .toBeInTheDocument();
    const status = listenForStatus();
    onTestFinished(status.stop);

    const chosenAt = performance.now();
    await userEvent.upload(
      page.elementLocator(
        document.querySelector('input[type="file"]') as HTMLElement,
      ),
      new File([""], INVITATION_FILE_NAME, { type: "text/plain" }),
    );
    const refusal = INVITATION_FILE_EMPTY;
    await expect.element(page.getByText(refusal).first()).toBeVisible();
    expect(page.getByRole("alert").query()).toBeNull();
    await expect.poll(status.heard, { timeout: 3000 }).toEqual([refusal]);
    expect(performance.now() - chosenAt).toBeGreaterThanOrEqual(
      AFTER_FILE_DIALOG_MS,
    );
    expect(navigations).toEqual([]);
  });
});

describe("the share screen's invitation file", () => {
  function invitation(): GeneratedInvitation {
    const shared: Pick<
      GeneratedInvitation,
      "encoded" | "deepLink" | "expires"
    > = {
      encoded: "TOKEN",
      deepLink: "https://psi.alcoveproject.org/accept#TOKEN",
      expires: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    };
    return shared as GeneratedInvitation;
  }

  function renderShareScreen(shareLink: boolean): void {
    const shared = {
      invitation: invitation(),
      run: initialRun("inviter"),
      outputs: undefined,
      failure: undefined,
      warnings: [],
      partnerAcceptsByCli: false,
      shareLink,
      onTryAgain: () => {},
      onStartOver: () => {},
      onAbandon: () => {},
    };
    app.render(
      build.console
        ? createElement(ConsoleInviterExchangeSection, {
            ...shared,
            jobId: undefined,
            reattached: undefined,
            reattaching: false,
            backToEditing: () => Promise.resolve(undefined),
            onPartnerCertificateAnswered: () => {},
          })
        : createElement(WebInviterExchangeSection, {
            ...shared,
            inviterName: INVITER,
            runRecord: undefined,
          }),
    );
  }

  test.each([
    [
      "the link, where the screen offers one",
      false,
      true,
      "https://psi.alcoveproject.org/accept#TOKEN\n",
    ],
    ["the text, where it offers no link", false, false, "TOKEN\n"],
    [
      "the text on the console, where the screen offers a link",
      true,
      true,
      "TOKEN\n",
    ],
    [
      "the text on the console, where it offers no link",
      true,
      false,
      "TOKEN\n",
    ],
  ])("saves %s on one line", async (_case, onConsole, shareLink, expected) => {
    build.console = onConsole;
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

describe("the re-invite panel's invitation file", () => {
  test("saves the fresh invitation's link on one line", async () => {
    const record = {
      label: "Riverbend quarterly",
      exchangeFile: { connection: { channel: "webrtc" } },
    } as unknown as ManagedExchangeRecord;
    const reinvite = {
      encoded: "TOKEN",
      deepLink: "https://psi.alcoveproject.org/accept#TOKEN",
      tokenExpires: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    } as unknown as ManagedReinvite;
    app.render(
      createElement(ReinvitePanel, {
        record,
        reinvite,
        leadRef: () => {},
      }),
    );
    const downloads = captureDownloads();
    try {
      await expect
        .element(
          page.getByRole("button", { name: INVITATION_FILE_DOWNLOAD_LABEL }),
        )
        .toHaveAccessibleDescription(INVITATION_FILE_SECRET_NOTE);
      await page
        .getByRole("button", { name: INVITATION_FILE_DOWNLOAD_LABEL })
        .click();
      await vi.waitFor(() => expect(downloads.captured).toHaveLength(1));
      await downloads.settled();
      expect(downloads.captured).toEqual([
        {
          fileName: INVITATION_FILE_NAME,
          text: "https://psi.alcoveproject.org/accept#TOKEN\n",
        },
      ]);
    } finally {
      downloads.restore();
    }
  });
});
