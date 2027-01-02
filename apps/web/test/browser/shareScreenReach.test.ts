/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  CONSOLE_REPLACE_INVITATION_BODY,
  ConsoleInviterExchangeSection,
} from "@console/ConsoleInviterExchangeSection";
import {
  LINK_REWRITING_MAIL_NOTE,
  REPLACE_INVITATION_BODY,
  REPLACE_INVITATION_LABEL,
} from "@exchange/InviterExchangeSection";
import { INVITATION_FILE_DOWNLOAD_LABEL } from "@exchange/invitationFile";
import { OPENED_EXCHANGE_CONTINUES } from "@console/mountedConfiguration";
import { SERVER_JOB_KEEP_OPEN_BODY } from "@exchange/RunSurface";
import { START_UNDER_WAY_HOLD } from "@psi/inviterModel";
import { WebInviterExchangeSection } from "@web/WebInviterExchangeSection";
import { initialRun } from "@exchange/exchangeRun";
import styles from "@styles/app.module.css";

import {
  coordinationServerUnreachableMessage,
  failureFor,
} from "@exchange/runFailure";
import { CoordinationServerUnreachableError } from "@psi/transport/signalingAddress";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { listenForStatus } from "./spokenStatus";

import type { GeneratedInvitation, OpenedExchangeRun } from "@psi/invitation";
import type { ComponentProps } from "react";
import type { RunFailure } from "@exchange/runFailure";

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
});

// The share screen reads only the link, the code and the expiry.
function invitationAt(origin: string): GeneratedInvitation {
  const shared: Pick<GeneratedInvitation, "encoded" | "deepLink" | "expires"> =
    {
      encoded: "TOKEN",
      deepLink: `${origin}/accept#TOKEN`,
      expires: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    };
  return shared as GeneratedInvitation;
}

function renderShareScreen(origin: string, partnerAcceptsByCli = false): void {
  app.render(
    createElement(WebInviterExchangeSection, {
      invitation: invitationAt(origin),
      inviterName: "County Health Department",
      run: initialRun("inviter"),
      outputs: undefined,
      failure: undefined,
      runRecord: undefined,
      warnings: [],
      partnerAcceptsByCli,
      onTryAgain: () => {},
      onStartOver: () => {},
      onAbandon: () => {},
    }),
  );
}

/** What a share screen offering a message says to do with it. */
const SEND_THE_MESSAGE =
  "Send this message to your partner over a trusted channel (for example, " +
  "secure email). It contains a one-time secret, so treat it as " +
  "confidential. If the link in it arrives broken, your partner can paste " +
  "the whole link on Alcove's start page.";

/** Expect each of `texts` on the page, after the one before it. */
function expectInOrder(...texts: Array<string>): void {
  const places = texts.map((text) => app.container.textContent.indexOf(text));
  expect(places).not.toContain(-1);
  expect(places).toEqual([...places].sort((a, b) => a - b));
}

describe("share screen reach warning", () => {
  /** The box titled `title`, not the hidden region that speaks its title. */
  const notice = (title: string) =>
    page.getByText(title, { exact: true }).last();

  test("an invitation created on loopback says it only works on this device", async () => {
    const status = listenForStatus();
    renderShareScreen("http://localhost:3000");
    const title = "This invitation only works on this device";
    await expect.element(notice(title)).toBeVisible();
    await expect.poll(() => status.heard()).toContain(title);
    status.stop();
  });

  test("an invitation created on a private address says it only works on the local network", async () => {
    renderShareScreen("http://192.168.1.20:3000");
    await expect
      .element(notice("This invitation only works on your local network"))
      .toBeInTheDocument();
    expect(
      page.getByText("This invitation only works on this device").query(),
    ).toBeNull();
  });

  test("an invitation created on a .corp name says it only works on the local network", async () => {
    renderShareScreen("http://alcove.corp:3000");
    await expect
      .element(notice("This invitation only works on your local network"))
      .toBeInTheDocument();
    expect(app.container.textContent).toContain(
      "This page runs on an address only your network reaches",
    );
  });

  test("an invitation created on a private name under an unlisted suffix shows no warning", async () => {
    renderShareScreen("http://alcove.agency-a.example:3000");
    await expect
      .element(page.getByRole("heading", { name: "Share this invitation" }))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain("only works on");
  });

  test("a command-line partner is pointed at the code, which names no address", async () => {
    renderShareScreen("http://127.0.0.1:3000", true);
    await expect
      .element(notice("Send your partner the invitation as text"))
      .toBeInTheDocument();
    await expect
      .element(page.getByTestId("limited-reach-announcement"))
      .toHaveTextContent("Send your partner the invitation as text");
    expect(app.container.textContent).toContain(
      "The link opens only on this device.",
    );
    expect(app.container.textContent).not.toContain("only works on");
    expectInOrder(
      "Invitation as text",
      INVITATION_FILE_DOWNLOAD_LABEL,
      "Invitation as a link",
    );
  });

  test("a command-line partner who can open the link has it first", async () => {
    renderShareScreen("https://psi.alcoveproject.org", true);
    await expect
      .element(page.getByText("Invitation as a link"))
      .toBeInTheDocument();
    expectInOrder("Invitation as a link", "Invitation as text");
  });

  test.each([
    ["browser", false],
    ["command-line", true],
  ])(
    "the web app's own run asks a %s partner's inviter once to keep the tab open, beside the ways to send",
    async (_partner, partnerAcceptsByCli) => {
      renderShareScreen("https://psi.alcoveproject.org", partnerAcceptsByCli);
      const warning = page.getByText("Keep this tab open.", { exact: true });
      await expect.element(warning).toBeVisible();
      expect(app.container.textContent.match(/keep this tab open/gi)).toEqual([
        "Keep this tab open",
      ]);
      const sending = warning.element().closest(`.${styles.shareInvitation}`);
      expect(sending?.textContent).toContain(INVITATION_FILE_DOWNLOAD_LABEL);
      expect(sending?.textContent).not.toContain("This invitation expires");
    },
  );

  test("a shared link comes with one line on mail that rewrites links", async () => {
    renderShareScreen("https://psi.alcoveproject.org");
    await expect
      .element(page.getByText(LINK_REWRITING_MAIL_NOTE, { exact: true }))
      .toBeInTheDocument();
    expect(
      app.container.textContent.split(LINK_REWRITING_MAIL_NOTE),
    ).toHaveLength(2);
  });

  test("an invitation created on a public address shows no warning", async () => {
    renderShareScreen("https://psi.alcoveproject.org");
    await expect
      .element(page.getByRole("heading", { name: "Share this invitation" }))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain("only works on");
  });
});

describe("share screen message", () => {
  test("the message comes first, then its link alone and the file in one row", async () => {
    renderShareScreen("https://psi.alcoveproject.org");
    const copyLink = page.getByRole("button", { name: "Copy the link alone" });
    await expect.element(copyLink).toBeVisible();
    expectInOrder(
      "A message to send",
      "Copy the link alone",
      INVITATION_FILE_DOWNLOAD_LABEL,
    );
    expect(
      page
        .getByRole("button", { name: INVITATION_FILE_DOWNLOAD_LABEL })
        .element().parentElement,
    ).toBe(copyLink.element().parentElement);
    expect(page.getByText("Invitation as a link").query()).toBeNull();
    expect(app.container.textContent).toContain(SEND_THE_MESSAGE);
  });

  test("a browser partner's invitation offers a message holding the link", async () => {
    renderShareScreen("https://psi.alcoveproject.org");
    await expect
      .element(page.getByText("A message to send"))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "The link with a note on what it is and when it expires",
          {
            exact: true,
          },
        ),
      )
      .toBeInTheDocument();
    await userEvent.click(
      page.getByRole("button", { name: "Show full message" }),
    );
    const message = (
      page
        .getByRole("textbox", { name: "A message to send" })
        .element() as HTMLTextAreaElement
    ).value;
    expect(message).toContain("https://psi.alcoveproject.org/accept#TOKEN");
    expect(message).toContain("https://psi.alcoveproject.org/quick");
    expect(message).toContain("County Health Department");
  });

  test("a command-line partner's invitation offers no browser message", async () => {
    renderShareScreen("https://psi.alcoveproject.org", true);
    await expect
      .element(page.getByRole("heading", { name: "Share this invitation" }))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain("A message to send");
    expect(app.container.textContent).not.toContain("Send this message");
  });
});

describe("share screen for a console WebRTC invitation", () => {
  function renderWebrtcShare(
    origin: string,
    shareLink: boolean,
    parts: Partial<ComponentProps<typeof ConsoleInviterExchangeSection>> = {},
  ): void {
    app.render(
      createElement(ConsoleInviterExchangeSection, {
        invitation: invitationAt(origin),
        run: initialRun("inviter"),
        outputs: undefined,
        failure: undefined,
        warnings: [],
        partnerAcceptsByCli: true,
        shareLink,
        webAppPartner: true,
        jobId: undefined,
        reattached: undefined,
        reattaching: false,
        onTryAgain: () => {},
        onStartOver: () => {},
        backToEditing: () => Promise.resolve(undefined),
        onPartnerCertificateAnswered: () => {},
        onAbandon: () => {},
        ...parts,
      }),
    );
  }

  test("it says what the working folder holds and when the partner must run", async () => {
    const keptFilesNotice = "Created from the alcove.yaml in your folder.";
    const peerWindowBody = "This side waits about an hour.";
    renderWebrtcShare("https://psi.alcoveproject.org", true, {
      keptFilesNotice,
      peerWindowBody,
      onReplaceInvitation: () => {},
    });
    await expect.element(page.getByText(keptFilesNotice)).toBeVisible();
    await expect.element(page.getByText(peerWindowBody)).toBeVisible();
    await expect
      .element(page.getByText(CONSOLE_REPLACE_INVITATION_BODY))
      .toBeVisible();
    // The console runs it, so the page need not stay open.
    expect(app.container.textContent).not.toContain("Keep this tab open");
    await expect
      .element(page.getByText(SERVER_JOB_KEEP_OPEN_BODY))
      .toBeVisible();
  });

  test("continuing an opened exchange, it says so in place of an invitation", async () => {
    renderWebrtcShare("https://psi.alcoveproject.org", true, {
      continuesOpenedExchange: true,
      invitation: { continuesOpenedExchange: true } as OpenedExchangeRun,
    });
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Waiting for your partner");
    await expect
      .element(page.getByText(OPENED_EXCHANGE_CONTINUES))
      .toBeVisible();
    expect(page.getByText("Share this invitation").query()).toBeNull();
  });

  test("set up through a web app, it offers that app's link and the text", async () => {
    renderWebrtcShare("https://psi.alcoveproject.org", true);
    await expect
      .element(page.getByText("Invitation as a link"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Invitation as text"))
      .toBeInTheDocument();
    expect(app.container.textContent).toContain(
      "Your partner opens the link in the Alcove web app",
    );
    expect(app.container.textContent).not.toContain("only works on");
  });

  test("set up with a server's own address, it offers the text alone, never the console's link", async () => {
    renderWebrtcShare("http://127.0.0.1:3000", false);
    await expect
      .element(page.getByText("Invitation as text"))
      .toBeInTheDocument();
    expect(page.getByText("Invitation as a link").query()).toBeNull();
    expect(app.container.textContent).not.toContain("127.0.0.1:3000");
    expect(app.container.textContent).not.toContain("only works on");
    expect(app.container.textContent).toContain(
      "Have an invitation? Paste it here",
    );
  });
});

describe("an unanswered coordination server the invitation names", () => {
  const SERVER = "wss://coordination.agency.example/signal/";

  test("offers a fresh invitation beside Try again", async () => {
    app.render(
      createElement(WebInviterExchangeSection, {
        invitation: invitationAt("https://psi.alcoveproject.org"),
        inviterName: "County Health Department",
        run: initialRun("inviter"),
        outputs: undefined,
        failure: failureFor(
          "exchange",
          new CoordinationServerUnreachableError(SERVER),
          { channel: "browser" },
        ),
        runRecord: undefined,
        warnings: [],
        partnerAcceptsByCli: false,
        onTryAgain: () => {},
        onStartOver: () => {},
        onAbandon: () => {},
      }),
    );

    await expect
      .element(page.getByText(coordinationServerUnreachableMessage(SERVER)))
      .toBeVisible();
    // The page's heading says that the run stopped, not that the invitation it
    // still shows is ready.
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toHaveTextContent("Exchange stopped");
    await expect
      .element(page.getByRole("button", { name: "Try again" }))
      .toBeEnabled();
    await expect
      .element(
        page.getByRole("button", {
          name: "Start over with a fresh invitation",
        }),
      )
      .toBeEnabled();
    expect(app.container.querySelector('a[href="/relay"]')).toBeNull();
    // The invitation is still shown, with the message to send.
    await expect.element(page.getByText("A message to send")).toBeVisible();
    await expect.element(page.getByText(SEND_THE_MESSAGE)).toBeVisible();
  });
});

describe("replacing a waiting invitation", () => {
  function renderReplaceable(
    onReplaceInvitation: (() => void) | undefined,
    failure?: RunFailure,
    reopenHeldReason?: string,
  ): void {
    app.render(
      createElement(WebInviterExchangeSection, {
        invitation: invitationAt("https://psi.alcoveproject.org"),
        inviterName: "County Health Department",
        run: initialRun("inviter"),
        outputs: undefined,
        failure,
        runRecord: undefined,
        warnings: [],
        partnerAcceptsByCli: false,
        onTryAgain: () => {},
        onStartOver: () => {},
        ...(onReplaceInvitation !== undefined ? { onReplaceInvitation } : {}),
        reopenHeldReason,
        onAbandon: () => {},
      }),
    );
  }

  test("the share screen offers it, saying the link stops working and the choices are kept", async () => {
    const onReplaceInvitation = vi.fn();
    renderReplaceable(onReplaceInvitation);
    await expect
      .element(page.getByRole("heading", { name: "Your invitation is ready" }))
      .toBeInTheDocument();
    await expect.element(page.getByText(REPLACE_INVITATION_BODY)).toBeVisible();
    await page
      .getByRole("button", { name: REPLACE_INVITATION_LABEL, exact: true })
      .click();
    expect(onReplaceInvitation).toHaveBeenCalledTimes(1);
  });

  test("waits while a start is under way, and says why", async () => {
    const onReplaceInvitation = vi.fn();
    renderReplaceable(onReplaceInvitation, undefined, START_UNDER_WAY_HOLD);
    const replace = page.getByRole("button", {
      name: REPLACE_INVITATION_LABEL,
      exact: true,
    });
    await expect.element(replace).toBeDisabled();
    await expect
      .element(replace)
      .toHaveAccessibleDescription(START_UNDER_WAY_HOLD);
    await replace.click({ force: true });
    expect(onReplaceInvitation).not.toHaveBeenCalled();
  });

  test("is not offered where the page holds no settings to carry over", async () => {
    renderReplaceable(undefined);
    await expect
      .element(page.getByRole("heading", { name: "Share this invitation" }))
      .toBeInTheDocument();
    expect(
      page.getByRole("button", { name: REPLACE_INVITATION_LABEL }).query(),
    ).toBeNull();
    expect(app.container.textContent).not.toContain(REPLACE_INVITATION_BODY);
  });

  test("gives way to the failure's own recovery once a run fails", async () => {
    renderReplaceable(
      vi.fn(),
      failureFor(
        "exchange",
        new CoordinationServerUnreachableError("wss://coordination.example/"),
        { channel: "browser" },
      ),
    );
    await expect
      .element(
        page.getByRole("button", {
          name: "Start over with a fresh invitation",
        }),
      )
      .toBeEnabled();
    expect(
      page.getByRole("button", { name: REPLACE_INVITATION_LABEL }).query(),
    ).toBeNull();
  });
});
