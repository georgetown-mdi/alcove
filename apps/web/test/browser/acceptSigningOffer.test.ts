/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  PARTNER_SIGNS_NO_IDENTITY_PROBLEM,
  PARTNER_SIGNS_RECEIPT_OFF_PROBLEM,
  signingNameProblem,
} from "@psi/browserSigning";
import {
  createSigningIdentity,
  deleteSigningIdentity,
  listSigningIdentities,
} from "@psi/signingIdentityStore";
import { OFFER_NOT_TAKEN_TEXT } from "@exchange/partnerSignsOfferModel";
import { PARTNER_SIGNS } from "@alcove/consent/partnerSigns";
import { TURN_KEY_UNFINISHED_TEXT } from "@web/TurnProviderFields";
import { TURN_PROVIDER_KEY_ID_LABEL } from "@psi/transport/providerTurn";
import { WebAcceptorScreen } from "@web/WebAcceptorScreen";
import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { lifecycleCall, lifecycleCalls } from "./moduleMocks";
import { acceptorTerms } from "./acceptFixtures";
import { openConnectionSettings } from "./connectionSettings";
import { runClickHandler } from "./heldButton";

/**
 * The web app's accept screen for an invitation whose partner signs receipts:
 * the offer on its review step, the key a yes signs with, from Chromium's
 * IndexedDB, and what a no leaves unused.
 */

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);
vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);
vi.mock("@psi/exchangeLifecycle", async (importOriginal) =>
  (await import("./moduleMocks")).exchangeLifecycleMock(importOriginal),
);

const NAME = "Sam Alvarez";
const PARTNER_FINGERPRINT = `${"P".repeat(42)}A`;

const app = createAppMount();

const yes = () =>
  page.getByRole("checkbox", { name: "Turn on signed receipts" });
const next = () =>
  page.getByRole("button", { name: "Continue: consent & your file" });
const start = () => page.getByRole("button", { name: "Start exchange" });
const fingerprint = () =>
  page.getByLabelText("Your fingerprint", { exact: true });
const nameField = () => page.getByLabelText("Your name");

async function clearIdentities(): Promise<void> {
  for (const entry of await listSigningIdentities())
    await deleteSigningIdentity(
      entry.kind === "usable" ? entry.identity.fingerprint : entry.storedUnder,
    );
}

async function storedFingerprints(): Promise<Array<string>> {
  return (await listSigningIdentities()).flatMap((entry) =>
    entry.kind === "usable" ? [entry.identity.fingerprint] : [],
  );
}

async function openInvitation(partnerSigns = true): Promise<void> {
  window.location.hash = await encodeInvitation({
    version: "1",
    linkageTerms: acceptorTerms,
    sharedSecret: generateSharedSecret(),
    expires: new Date(Date.now() + 3600 * 1000).toISOString(),
    ...(partnerSigns ? { inviterSigningFingerprint: PARTNER_FINGERPRINT } : {}),
    connectionEndpoint: {
      channel: "webrtc",
      host: "127.0.0.1",
      port: 3000,
      path: "/api/",
    },
  });
  app.render(createElement(WebAcceptorScreen));
  await expect.element(next()).toBeInTheDocument();
}

function fileInput(selector: string) {
  const input = document.querySelector<HTMLElement>(selector);
  if (input === null) throw new Error(`no ${selector}`);
  return page.elementLocator(input);
}

/** From the review step to the last one, under `name`, or the name already in
 * the field. */
async function reachColumns(name?: string): Promise<void> {
  await userEvent.click(next());
  await userEvent.upload(
    fileInput('input[type="file"]'),
    new File(["first_name,last_name\nAlice,Smith\n"], "a.csv", {
      type: "text/csv",
    }),
  );
  await userEvent.click(page.getByRole("checkbox"));
  if (name !== undefined) await userEvent.fill(nameField(), name);
  await userEvent.click(
    page.getByRole("button", { name: "Accept and continue" }),
  );
  await expect.element(start()).toBeInTheDocument();
}

async function startedSigner() {
  await userEvent.click(start());
  await expect.poll(() => lifecycleCalls).toHaveLength(1);
  return lifecycleCall(0).signer;
}

/** Start is disabled, and its own handler starts nothing either. */
async function expectStartHeld(): Promise<void> {
  await expect.element(start()).toBeDisabled();
  runClickHandler(start());
  await flushPendingUpdates();
  await expect.element(start()).toBeInTheDocument();
  expect(lifecycleCalls).toHaveLength(0);
}

beforeEach(clearIdentities);

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  lifecycleCalls.length = 0;
  window.location.hash = "";
});

test("yes with no key makes one when the person accepts, and the run signs with it", async () => {
  await openInvitation();
  await expect.element(page.getByText(PARTNER_SIGNS)).toBeInTheDocument();
  await userEvent.click(yes());
  expect(await storedFingerprints()).toEqual([]);

  await reachColumns(NAME);
  await expect.element(fingerprint()).toBeInTheDocument();
  expect(await storedFingerprints()).toEqual([
    fingerprint().element().textContent,
  ]);
  await expect
    .element(page.getByRole("button", { name: "Save to a file" }))
    .toBeInTheDocument();
  await expect.element(start()).toBeEnabled();
  expect(await startedSigner()).toBeDefined();
});

test("with this party's key in the browser there is no tick, and the run signs with it", async () => {
  const held = await createSigningIdentity(NAME);
  held.file.discard();
  await openInvitation();
  await expect.element(page.getByText(PARTNER_SIGNS)).toBeInTheDocument();
  await expect
    .element(page.getByText(`Signs as "${NAME}"`, { exact: false }))
    .toBeInTheDocument();
  await expect
    .element(page.getByText(held.identity.fingerprint))
    .toBeInTheDocument();
  expect(yes().query()).toBeNull();
  await expect.element(next()).toBeEnabled();
  await reachColumns();
  await userEvent.click(page.getByRole("button", { name: /Signed receipt/ }));

  await expect
    .element(fingerprint())
    .toHaveTextContent(held.identity.fingerprint);
  expect(await storedFingerprints()).toEqual([held.identity.fingerprint]);
  expect(await startedSigner()).toBeDefined();
});

test("with this party's key in the browser, a TURN key with no token holds Continue and says why", async () => {
  (await createSigningIdentity(NAME)).file.discard();
  await openInvitation();
  await expect.element(next()).toBeEnabled();
  await openConnectionSettings();
  await page.getByRole("button", { name: "Set a Cloudflare TURN key" }).click();
  await userEvent.fill(
    page.getByLabelText(TURN_PROVIDER_KEY_ID_LABEL, { exact: true }),
    "0123456789abcdef0123456789abcdef",
  );

  await expect.element(next()).toBeDisabled();
  await expect
    .element(page.getByText(TURN_KEY_UNFINISHED_TEXT))
    .toBeInTheDocument();
});

test("a key held under another name holds Start for a different one typed, and is not replaced", async () => {
  const held = await createSigningIdentity("Harbor Clinic");
  held.file.discard();
  await openInvitation();
  await reachColumns(NAME);

  await expect
    .element(page.getByTestId("launch-blocked-reason"))
    .toHaveTextContent(signingNameProblem("Harbor Clinic"));
  expect(await storedFingerprints()).toEqual([held.identity.fingerprint]);
  await expectStartHeld();
});

test("several keys are all named, and the last step asks which signs", async () => {
  const held = [];
  for (const name of ["Harbor Clinic", "Riverbend Clinic"]) {
    const made = await createSigningIdentity(name);
    made.file.discard();
    held.push(made.identity);
  }
  await openInvitation();
  for (const { fingerprint: shown } of held)
    await expect.element(page.getByText(shown)).toBeInTheDocument();
  expect(yes().query()).toBeNull();
  await reachColumns(NAME);

  await expect
    .element(page.getByTestId("launch-blocked-reason"))
    .toHaveTextContent(PARTNER_SIGNS_NO_IDENTITY_PROBLEM);
  await expect.element(page.getByLabelText("Sign as")).toBeInTheDocument();
  expect(await storedFingerprints()).toHaveLength(2);
  await expectStartHeld();

  await userEvent.selectOptions(
    page.getByLabelText("Sign as"),
    held[1].fingerprint,
  );
  await expect.element(start()).toBeEnabled();
  runClickHandler(start());
  await expect.poll(() => lifecycleCalls).toHaveLength(1);
  expect(lifecycleCall(0).signer).toBeDefined();
});

test("keys deleted after the review named them are not replaced by a new one", async () => {
  for (const name of ["Harbor Clinic", "Riverbend Clinic"])
    (await createSigningIdentity(name)).file.discard();
  await openInvitation();
  await clearIdentities();
  await reachColumns(NAME);

  await expect.element(page.getByLabelText("Sign as")).toBeInTheDocument();
  await flushPendingUpdates();
  expect(await storedFingerprints()).toEqual([]);
  await expect.element(start()).toBeDisabled();
});

test("a key kept elsewhere is loaded on the offer, fills the name, and signs", async () => {
  const elsewhere = await createSigningIdentity(NAME);
  const text = elsewhere.file.contents();
  elsewhere.file.discard();
  await clearIdentities();

  await openInvitation();
  await userEvent.click(yes());
  await userEvent.upload(
    fileInput('input[type="file"][accept*=".json"]'),
    new File([text], "alcove-signing-identity.json"),
  );
  await expect
    .element(page.getByText(`You sign as "${NAME}".`))
    .toBeInTheDocument();
  await reachColumns();

  await expect.element(start()).toBeEnabled();
  expect(await storedFingerprints()).toEqual([elsewhere.identity.fingerprint]);
  expect(await startedSigner()).toBeDefined();
});

test("a file that is no signing key says so and chooses nothing", async () => {
  await openInvitation();
  await userEvent.click(yes());
  await userEvent.upload(
    fileInput('input[type="file"][accept*=".json"]'),
    new File(["{}"], "other.json"),
  );
  await expect
    .element(page.getByText("The signing key was not added"))
    .toBeInTheDocument();
  expect(await storedFingerprints()).toEqual([]);
});

test("no holds the accept at the review, with no key made and no run", async () => {
  await openInvitation();
  await expect.element(next()).toBeDisabled();
  await expect
    .element(page.getByText(OFFER_NOT_TAKEN_TEXT))
    .toBeInTheDocument();
  await userEvent.click(yes());
  await expect.element(next()).toBeEnabled();
  await userEvent.click(yes());
  await expect.element(next()).toBeDisabled();
  expect(await storedFingerprints()).toEqual([]);
  expect(lifecycleCalls).toHaveLength(0);
});

test("turning the receipt off again on the last step holds Start", async () => {
  await openInvitation();
  await userEvent.click(yes());
  await reachColumns(NAME);
  await expect.element(start()).toBeEnabled();
  await userEvent.click(page.getByRole("checkbox", { name: "Sign a receipt" }));

  await expect.element(start()).toBeDisabled();
  await expect
    .element(page.getByTestId("launch-blocked-reason"))
    .toHaveTextContent(PARTNER_SIGNS_RECEIPT_OFF_PROBLEM);
  expect(lifecycleCalls).toHaveLength(0);
});

test("an invitation whose partner does not sign offers nothing", async () => {
  await openInvitation(false);
  await expect.element(next()).toBeEnabled();
  expect(page.getByText(PARTNER_SIGNS).query()).toBeNull();
  await reachColumns(NAME);
  await expect.element(start()).toBeEnabled();
  expect(await storedFingerprints()).toEqual([]);
});
