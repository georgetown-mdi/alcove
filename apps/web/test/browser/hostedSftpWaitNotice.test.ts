/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

// Load Mantine's stylesheet so components render with their real geometry.
import "@mantine/core/styles.css";

import { encodeInvitation } from "@alcove/core/config/invitation";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import { AcceptorScreen } from "@exchange/AcceptorScreen";
import { InviterScreen } from "@exchange/InviterScreen";
import { PARTNER_FILE_TOO_OLD_RUN_NOTICE } from "@psi/runWarnings";
import { writeSftpRelaySetting } from "@psi/transport/sftpRelaySetting";

import { BROWSER_CSV } from "../liveWebrtc/browserPeer";
import { acceptorTerms } from "./acceptFixtures";
import { createAppMount } from "./renderApp";

// The one-off accept and invite pages show a notice raised during the wait for
// the partner, and take it down when the run fails. The run lifecycle is real
// here; only the SFTP connection is stubbed, to one that ignores a file for its
// age and never meets a partner.

/** Ends the stubbed wait with a failure. */
const wait = vi.hoisted(() => ({
  fail: undefined as ((reason: Error) => void) | undefined,
}));

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/sftpRunConnection", () => ({
  browserSftpHostKeyProbe: () => () =>
    Promise.resolve({
      fingerprint: `SHA256:${"B".repeat(43)}`,
      keyType: "ssh-ed25519",
    }),
  openSftpRunConnection: (options: {
    signal: AbortSignal;
    onPartnerFileTooOld: () => void;
  }) => {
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
    page.getByLabelText("Password", { exact: true }),
    "a-typed-password",
  );
}

/** Trust the server's key, expect the notice on a run that has not ended, then
 * fail the wait and expect the notice gone. */
async function expectNoticeUntilTheRunFails(): Promise<void> {
  await page.getByRole("button", { name: "Trust this key" }).click();
  await expect
    .element(page.getByText(PARTNER_FILE_TOO_OLD_RUN_NOTICE))
    .toBeVisible();
  expect(
    page.getByRole("heading", { level: 1 }).element().textContent,
  ).not.toMatch(/Exchange (complete|failed)/);
  expect(page.getByText("Exchange failed").query()).toBeNull();

  wait.fail?.(new Error("the wait ended"));
  await expect.element(page.getByRole("alert")).toBeVisible();
  await expect
    .element(page.getByText(PARTNER_FILE_TOO_OLD_RUN_NOTICE))
    .not.toBeInTheDocument();
}

describe("a hosted SFTP page while its run waits for the partner", () => {
  test("shows the too-old notice on the accept page until the run fails", async () => {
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
    app.render(createElement(AcceptorScreen));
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
    await page.getByRole("button", { name: "Start the exchange" }).click();

    await expectNoticeUntilTheRunFails();
  });

  test("shows the too-old notice on the invite page until the run fails", async () => {
    writeSftpRelaySetting(RELAY);
    app.render(createElement(InviterScreen));
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    await chooseInput();
    await expect.element(page.getByText("cohort.csv")).toBeInTheDocument();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await page.getByLabelText("Over SFTP, in this browser").click();
    await userEvent.fill(
      page.getByLabelText("SFTP server", { exact: true }),
      "sftp.example.org",
    );
    await userEvent.fill(page.getByLabelText("Directory"), "/exchange");
    await typeAccount();
    await page.getByRole("button", { name: "Create the invitation" }).click();

    await expectNoticeUntilTheRunFails();
  });
});
