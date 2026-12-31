/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

// Load Mantine's stylesheet so components render with their real geometry.
import "@mantine/core/styles.css";

import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import { BrowserSshConnectionsRefusedError } from "@psi/transport/browserSsh/browserSshErrors";
import { CONFIRMING_PROTOCOL_STAGE_ID } from "@alcove/exchange/exchange";
import { WebInviterScreen as InviterScreen } from "@web/WebInviterScreen";
import { PARTNER_FILE_TOO_OLD_RUN_NOTICE } from "@psi/runWarnings";
import { SERVER_REFUSAL_TEXT } from "@psi/transport/serverRefusalRetry";
import { SFTP_PASSWORD_LABEL } from "@web/SftpSignInFields";
import { SFTP_RECONNECTING_RUN_NOTICE } from "@psi/transport/sftpReconnectNotice";
import { STOP_TRYING_LABEL } from "@exchange/ServerRefusalNotice";
import { WebAcceptorScreen } from "@web/WebAcceptorScreen";
import { writeSftpRelaySetting } from "@psi/transport/sftpRelaySetting";

import { BROWSER_CSV } from "../liveWebrtc/browserPeer";
import { acceptorTerms } from "./acceptFixtures";
import { createAppMount } from "./renderApp";
import { failureBox } from "./failureArea";

import type * as ExchangeDriverModule from "@psi/exchangeDriver";
import type { SftpReconnectState } from "@psi/transport/browserSsh/browserSftpTransport";

// The one-off accept and invite pages show a notice raised during the wait for
// the partner, and take it down when the data exchange starts or the run fails.
// The run lifecycle is real here; the SFTP connection is stubbed, to one that
// ignores a file for its age and never meets a partner, so a test reports the
// data exchange's first stage itself. Where a test says so, the server refuses
// the connection that reads its key.

const wait = vi.hoisted(() => ({
  /** What the read of the server's key fails with, if it does. */
  refusal: undefined as Error | undefined,
  /** Ends the stubbed wait with a failure. */
  fail: undefined as ((reason: Error) => void) | undefined,
  /** The run's stage report, as the lifecycle takes it. */
  stage: undefined as ((stageId: string) => void) | undefined,
  /** The transport's report of a reconnect. */
  reconnect: undefined as ((state: SftpReconnectState) => void) | undefined,
}));

vi.mock("@psi/exchangeDriver", async (importOriginal) => {
  const actual = await importOriginal<typeof ExchangeDriverModule>();
  return {
    ...actual,
    createBrowserExchangeDriver: (
      config: Parameters<typeof actual.createBrowserExchangeDriver>[0],
    ) => {
      const driver = actual.createBrowserExchangeDriver(config);
      return {
        run: (events: Parameters<typeof driver.run>[0]) => {
          wait.stage = events.onStage;
          return driver.run(events);
        },
      };
    },
  };
});

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/sftpRunConnection", () => ({
  browserSftpHostKeyProbe: () => () =>
    wait.refusal === undefined
      ? Promise.resolve({
          fingerprint: `SHA256:${"B".repeat(43)}`,
          keyType: "ssh-ed25519",
        })
      : Promise.reject(wait.refusal),
  openSftpRunConnection: (options: {
    signal: AbortSignal;
    onPartnerFileTooOld: () => void;
    onReconnect: (state: SftpReconnectState) => void;
  }) => {
    wait.reconnect = options.onReconnect;
    options.onPartnerFileTooOld();
    return new Promise<never>((_, reject) => {
      wait.fail = reject;
      options.signal.addEventListener("abort", () =>
        reject(options.signal.reason as Error),
      );
    });
  },
}));

const RELAY = "wss://relay.example.org/sftp";

const app = createAppMount();

afterEach(() => {
  app.unmount();
  wait.refusal = undefined;
  writeSftpRelaySetting(undefined);
  window.location.hash = "";
});

async function chooseInput(): Promise<void> {
  const fileInput = document.querySelector('input[type="file"]');
  await userEvent.upload(
    page.elementLocator(fileInput as HTMLElement),
    new File([BROWSER_CSV], "cohort.csv", {
      type: "text/csv",
    }),
  );
}

async function typeAccount(): Promise<void> {
  await userEvent.fill(page.getByLabelText("Username"), "sam");
  await userEvent.fill(
    page.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true }),
    "a-typed-password",
  );
}

/** Trust the server's key and expect the notice. */
async function expectNoticeOnceTrusted(): Promise<void> {
  await page.getByRole("button", { name: "Trust this fingerprint" }).click();
  await expect
    .element(page.getByText(PARTNER_FILE_TOO_OLD_RUN_NOTICE))
    .toBeVisible();
}

/** Trust the server's key, expect the notice on a run that has not ended, then
 * fail the wait and expect the notice gone. */
async function expectNoticeUntilTheRunFails(): Promise<void> {
  await expectNoticeOnceTrusted();
  expect(
    page.getByRole("heading", { level: 1 }).element().textContent,
  ).not.toMatch(/Exchange (complete|stopped)/);

  wait.fail?.(new Error("the wait ended"));
  await expect.element(failureBox()).toBeVisible();
  await expect
    .element(page.getByText(PARTNER_FILE_TOO_OLD_RUN_NOTICE))
    .not.toBeInTheDocument();
}

/** Expect the wait a refused run shows, with its control, then stop it and
 * expect the refusal, with the password asked for again. */
async function expectRefusalWaitUntilStopped(): Promise<void> {
  const shown = page.getByTestId("server-refusal-wait");
  await expect.element(shown).toBeVisible();
  const text = shown.element().querySelector("p")?.textContent ?? "";
  expect(text.startsWith(SERVER_REFUSAL_TEXT.stated)).toBe(true);
  expect(text).toMatch(
    / This page tries again at \d{1,2}:\d\d:\d\d\s[AP]M \(try 1 of 4\)\.$/,
  );
  await expect
    .element(page.getByRole("status").filter({ hasText: text }))
    .toBeInTheDocument();
  expect(failureBox().query()).toBeNull();

  await page.getByRole("button", { name: STOP_TRYING_LABEL }).click();
  await expect.element(shown).not.toBeInTheDocument();
  const alert = failureBox();
  await expect.element(alert).toBeVisible();
  await expect
    .element(
      alert.getByText("The SFTP server is refusing connections", {
        exact: true,
      }),
    )
    .toBeVisible();
  expect(alert.element().textContent).not.toContain("tried again");
  await expect
    .element(page.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true }))
    .toHaveValue("");
  expect(document.activeElement).not.toBe(document.body);
}

describe("a hosted SFTP page while its run waits for the partner", () => {
  /** Accept an SFTP invitation and start the exchange. */
  async function startAcceptedRun(): Promise<void> {
    window.location.hash = await encodeInvitation({
      version: "2",
      linkageTerms: acceptorTerms,
      sharedSecret: generateSharedSecret(),
      expires: new Date(Date.now() + 3600 * 1000).toISOString(),
      connectionEndpoint: {
        channel: "sftp",
        host: "sftp.example.org",
        path: "/exchange",
        relayUrl: RELAY,
      },
    });
    app.render(createElement(WebAcceptorScreen));
    await page
      .getByRole("button", { name: "Continue: consent & your file" })
      .click();
    await page.getByRole("checkbox").click();
    await userEvent.fill(page.getByLabelText("Your name"), "Sam Alvarez");
    await chooseInput();
    await page.getByRole("button", { name: "Accept and continue" }).click();
    await expect
      .element(page.getByRole("heading", { name: "Confirm your columns" }))
      .toBeInTheDocument();
    await typeAccount();
    await page.getByRole("button", { name: "Start exchange" }).click();
  }

  test("shows the too-old notice on the accept page until the run fails", async () => {
    await startAcceptedRun();
    await expectNoticeUntilTheRunFails();
  });

  test("takes the too-old notice down on the accept page when the data exchange starts", async () => {
    await startAcceptedRun();
    await expectNoticeOnceTrusted();

    wait.stage?.(CONFIRMING_PROTOCOL_STAGE_ID);
    await expect
      .element(page.getByText(PARTNER_FILE_TOO_OLD_RUN_NOTICE))
      .not.toBeInTheDocument();
    expect(failureBox().query()).toBeNull();
  });

  /** Create an SFTP invitation, which starts its run. */
  async function startInvitedRun(): Promise<void> {
    writeSftpRelaySetting(RELAY);
    app.render(createElement(InviterScreen));
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    await chooseInput();
    await expect
      .element(page.getByText("cohort.csv", { exact: true }))
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await page.getByLabelText("Over SFTP, in this browser").click();
    await userEvent.fill(
      page.getByLabelText("SFTP server address"),
      "sftp.example.org",
    );
    await userEvent.fill(
      page.getByLabelText("Folder", { exact: true }),
      "/exchange",
    );
    await typeAccount();
    await page.getByRole("button", { name: "Create invitation" }).click();
  }

  test("shows the too-old notice on the invite page until the run fails", async () => {
    await startInvitedRun();
    await expectNoticeUntilTheRunFails();
  });

  test.each([
    ["accept", startAcceptedRun],
    ["invite", startInvitedRun],
  ])(
    "shows on the %s page each time a dropped connection is being made again, as no warning",
    async (_page, startRun) => {
      await startRun();
      await expectNoticeOnceTrusted();
      const connecting = page
        .getByTestId("run-notices")
        .getByText(SFTP_RECONNECTING_RUN_NOTICE);
      const connectsAgain = async () => {
        wait.reconnect?.("started");
        await expect.element(connecting).toBeVisible();
        wait.reconnect?.("succeeded");
        await expect
          .element(page.getByText(SFTP_RECONNECTING_RUN_NOTICE))
          .not.toBeInTheDocument();
      };

      await connectsAgain();
      wait.stage?.(CONFIRMING_PROTOCOL_STAGE_ID);
      await expect
        .element(page.getByText(PARTNER_FILE_TOO_OLD_RUN_NOTICE))
        .not.toBeInTheDocument();
      await connectsAgain();
      expect(app.container.textContent).not.toContain("reported a warning");
      expect(failureBox().query()).toBeNull();
    },
  );

  test.each([
    ["accept", startAcceptedRun],
    ["invite", startInvitedRun],
  ])(
    "shows on the %s page that a refusing server is tried again, until the person stops it",
    async (_page, startRun) => {
      wait.refusal = new BrowserSshConnectionsRefusedError();
      await startRun();
      await expectRefusalWaitUntilStopped();
    },
  );
});
