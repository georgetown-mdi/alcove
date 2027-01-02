/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, expect, onTestFinished, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import { AFTER_OTHER_LINES_MS } from "@components/useDeferredAnnouncement";
import { HOST_KEY_CONFIRM_TITLE } from "@exchange/HostKeyConfirmDialog";
import { WebInviterScreen as InviterScreen } from "@web/WebInviterScreen";
import { WebAcceptorScreen } from "@web/WebAcceptorScreen";
import { writeSftpRelaySetting } from "@psi/transport/sftpRelaySetting";

import { BROWSER_CSV } from "../liveWebrtc/browserPeer";

import {
  KEYBOARD_JOURNEY_TIMEOUT_MS,
  activate,
  control,
  expectHeadingFocused,
  tabTo,
  toggle,
  typeInto,
} from "./keyboardOnly";
import { createAppMount, flushPendingUpdates } from "./renderApp";
import { acceptorTerms } from "./acceptFixtures";
import { captureDownloads } from "./captureDownloads";
import { expectLayoutHolds } from "./reflowChecks";
import { expectNoAccessibilityViolations } from "./accessibilityRules";
import { expectNoAxeViolations } from "./axeScan";
import { expectStepAccessible } from "./stepChecks";
import { failureBox } from "./failureArea";
import { listenForStatus } from "./spokenStatus";

// The hosted app's SFTP screens from the keyboard alone (keyboardOnly.ts): the
// inviter's SFTP form, the accepting side's SFTP card, the question each asks
// about the server's key, and the "Save your exchange file" screen. The run is
// real up to the SFTP connection, which never finds the partner, and presents a
// key once the run's screen has taken focus, as a server across a network does.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

const FINGERPRINT = `SHA256:${"B".repeat(43)}`;

vi.mock("@psi/transport/sftpRunConnection", () => ({
  browserSftpHostKeyProbe: () => async () => {
    await expect.poll(() => document.activeElement?.tagName).toBe("H1");
    return {
      fingerprint: `SHA256:${"B".repeat(43)}`,
      keyType: "ssh-ed25519",
    };
  },
  openSftpRunConnection: ({ signal }: { signal: AbortSignal }) =>
    new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason as Error));
    }),
}));

const RELAY = "wss://relay.example.org/sftp";

vi.setConfig({ testTimeout: KEYBOARD_JOURNEY_TIMEOUT_MS });

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  writeSftpRelaySetting(undefined);
  window.location.hash = "";
});

async function chooseInputByKeyboard(): Promise<void> {
  await tabTo(
    (focused) => focused.getAttribute("aria-label") === "Your data file",
  );
  const fileInput = document.activeElement;
  await userEvent.upload(
    page.elementLocator(fileInput as HTMLElement),
    new File([BROWSER_CSV], "cohort.csv", { type: "text/csv" }),
  );
  await expect
    .element(page.getByText("cohort.csv", { exact: true }))
    .toBeInTheDocument();
}

/** The invite flow to its last step with SFTP chosen, its form empty. */
async function reachSftpFormByKeyboard(): Promise<void> {
  writeSftpRelaySetting(RELAY);
  app.render(createElement(InviterScreen));
  await expect.element(page.getByLabelText("Your name")).toBeInTheDocument();
  await typeInto(control("textbox", "Your name or agency"), "Dana Okafor");
  await chooseInputByKeyboard();
  await activate(control("button", "Continue to matching & sharing"));
  await expectHeadingFocused("Matching & sharing");
  await activate(control("button", "Continue to review & create"));
  await expectHeadingFocused(/Review/);

  await tabTo(
    (focused) =>
      focused instanceof HTMLInputElement &&
      focused.type === "radio" &&
      focused.checked,
  );
  const sftp = page.getByLabelText("Over SFTP, in this browser").element();
  for (let press = 0; press < 4 && document.activeElement !== sftp; press += 1)
    await userEvent.keyboard("{ArrowDown}");
  expect(document.activeElement).toBe(sftp);
  await expect
    .element(page.getByLabelText("Over SFTP, in this browser"))
    .toBeChecked();
}

/** Type the account by keyboard, its username field naming its purpose to the
 * browser (WCAG 1.3.5). */
async function typeAccountByKeyboard(): Promise<void> {
  await typeInto(control("textbox", "Username"), "sam");
  expect(document.activeElement?.getAttribute("autocomplete")).toBe("username");
  await typeInto(control("textbox", "SFTP password"), "a-typed-password");
}

const keyQuestion = () =>
  page.getByRole("dialog", { name: HOST_KEY_CONFIRM_TITLE });

/** The question about the server's key opens with the focus on what it says,
 * the fingerprint included, and passes both scans. */
async function keyQuestionByKeyboard(): Promise<void> {
  const dialog = keyQuestion();
  await expect.element(dialog).toMatchTextContent(FINGERPRINT);
  await expect
    .poll(() => document.activeElement?.textContent)
    .toContain(FINGERPRINT);
  expect(dialog.element().contains(document.activeElement)).toBe(true);
  expect(document.activeElement?.textContent).not.toContain(
    "Trust this fingerprint",
  );
  expectNoAccessibilityViolations(dialog.element());
  await expectNoAxeViolations(dialog.element());
  await expectLayoutHolds(dialog.element());
}

async function expectQuestionClosed(): Promise<void> {
  await expect.element(keyQuestion()).not.toBeInTheDocument();
}

test("invite over SFTP: the connection form and the server key question, from the keyboard", async () => {
  await reachSftpFormByKeyboard();
  await expectStepAccessible(app.container);
  await typeInto(control("textbox", "SFTP server address"), "sftp.example.org");
  await typeInto(control("textbox", "Folder"), "/exchange");
  await typeAccountByKeyboard();
  await expectStepAccessible(app.container);
  await activate(control("button", "Create invitation"));

  await keyQuestionByKeyboard();
  await activate(control("button", "Trust this fingerprint"));
  await expectQuestionClosed();
  await expectHeadingFocused("Your invitation is ready");
  await expectStepAccessible(app.container);
  await tabTo(control("button", "Copy invitation as a link"));
});

test("invite over SFTP: the Save your exchange file screen, from the keyboard", async () => {
  await reachSftpFormByKeyboard();
  await activate(
    control("button", "Run it in my own command-line tool instead"),
  );
  await activate(control("button", "Create invitation"));

  await expectHeadingFocused("Save your exchange file");
  await expectStepAccessible(app.container);
  await typeInto(control("textbox", "SFTP server address"), "sftp.example.org");
  await typeInto(control("textbox", "Username"), "sam");
  expect(document.activeElement?.getAttribute("autocomplete")).toBe("username");

  const downloads = captureDownloads();
  try {
    await activate(control("button", "Save exchange file"));
    await expect
      .element(page.getByText("Your browser is saving this file"))
      .toBeInTheDocument();
    await downloads.settled();
  } finally {
    downloads.restore();
  }
  await expectStepAccessible(app.container);
});

/** The accept flow to its columns step, the account's fields empty. */
async function reachAcceptAccountByKeyboard(): Promise<void> {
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
  await expect
    .element(page.getByText("Invitation from County Health Department"))
    .toBeInTheDocument();
  await activate(control("button", "Continue: consent & your file"));
  await expectHeadingFocused("Consent & your file");
  await chooseInputByKeyboard();
  await toggle(control("checkbox", /./));
  await typeInto(control("textbox", "Your name or agency"), "Sam Alvarez");
  await activate(control("button", "Accept and continue"));

  await expectHeadingFocused("Confirm your columns");
}

/** The accept flow to a started run, which asks about the server's key. */
async function startAcceptByKeyboard(): Promise<void> {
  await reachAcceptAccountByKeyboard();
  await expectStepAccessible(app.container);
  await typeAccountByKeyboard();
  await activate(control("button", "Start exchange"));
}

test("accept over SFTP: what holds Start is spoken as each field of the account is left, not while it is typed", async () => {
  await reachAcceptAccountByKeyboard();
  const region = () =>
    page.getByTestId("verdict-announcement").element().textContent;
  const reason = () =>
    page.getByTestId("launch-blocked-reason").element().textContent;
  const pastTheDelay = () =>
    new Promise((resolve) => setTimeout(resolve, AFTER_OTHER_LINES_MS + 500));
  await expect.poll(region).not.toBe("");
  const [verdict] = /^All \d+ linkage keys .*?columns\./.exec(region()) ?? [""];
  expect(verdict).not.toBe("");
  expect(region()).toBe(`${verdict} ${reason()}`);
  await tabTo(control("textbox", "Username"));
  const listening = listenForStatus();
  onTestFinished(() => listening.stop());
  const heard = () =>
    listening.heard().filter((text) => text.startsWith("All "));

  const beforeUsername = reason();
  await userEvent.keyboard("sam");
  await pastTheDelay();
  expect(reason()).not.toBe(beforeUsername);
  expect(heard()).toEqual([]);

  await userEvent.tab();
  await pastTheDelay();
  const passwordHolds = `${verdict} ${reason()}`;
  expect(reason()).toMatch(/password/i);
  expect(heard()).toEqual([passwordHolds]);

  await tabTo(control("textbox", "SFTP password"));
  await userEvent.keyboard("a-typed-password");
  await pastTheDelay();
  expect(reason()).toBe("");
  expect(heard()).toEqual([passwordHolds]);

  await userEvent.tab();
  await pastTheDelay();
  expect(heard()).toEqual([passwordHolds, verdict]);
});

test("accept over SFTP: the account card and the server key question, from the keyboard", async () => {
  await startAcceptByKeyboard();
  await keyQuestionByKeyboard();
  await activate(control("button", "Trust this fingerprint"));
  await expectQuestionClosed();
  await expectHeadingFocused("Exchange in progress");
  await expectStepAccessible(app.container);
});

test.each([
  ["the no button", () => activate(control("button", "Do not trust it"))],
  ["Escape", () => userEvent.keyboard("{Escape}")],
])(
  "accept over SFTP: refusing the server's key with %s puts focus on the failure",
  async (_, refuse) => {
    await startAcceptByKeyboard();
    await keyQuestionByKeyboard();
    await refuse();
    await expectQuestionClosed();
    await expect
      .poll(() => document.activeElement?.getAttribute("data-testid"))
      .toBe("run-failure");
    // Past the dialog's own return of focus, which must not take it back.
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expect.element(failureBox()).toHaveFocus();
    expect(document.activeElement?.textContent).toContain("was not trusted");
    await expectStepAccessible(app.container);
  },
);
