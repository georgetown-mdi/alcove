/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { decodeInvitation } from "@alcove/exchange-file/invitation";

import {
  createSigningIdentity,
  deleteSigningIdentity,
  listSigningIdentities,
} from "@psi/signingIdentityStore";
import { WebInviterScreen as InviterScreen } from "@web/WebInviterScreen";
import { PENDING_INVITATION_STORAGE_KEY } from "@exchange/pendingInvitationKey";
import { listenAsInviter } from "@psi/transport/rendezvous";

import { clickSettled } from "./collapsePanels";
import { createAppMount } from "./renderApp";

import { lifecycleCalls } from "./moduleMocks";

// The hosted inviter's signed-receipt identity, from the review step through
// the created invitation: the invitation states the chosen identity's
// fingerprint, and going back to the review leaves the choice on it.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

vi.mock("@psi/exchangeLifecycle", async (importOriginal) =>
  (await import("./moduleMocks")).exchangeLifecycleMock(importOriginal),
);

// The parameters each mint was given, before it delegates to the real
// generateInvitation.
const mints = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("@psi/invitation", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    generateInvitation: (params: Record<string, unknown>) => {
      mints.push(params);
      return (actual.generateInvitation as (p: unknown) => Promise<unknown>)(
        params,
      );
    },
  };
});

const INVITER_CSV =
  "client_id,first_name,last_name,dob\n" +
  "1,Ann,Lee,01/02/1990\n2,Bo,Ray,03/04/1985\n";

const app = createAppMount();

async function clearIdentities(): Promise<void> {
  for (const entry of await listSigningIdentities())
    await deleteSigningIdentity(
      entry.kind === "usable" ? entry.identity.fingerprint : entry.storedUnder,
    );
}

beforeEach(async () => {
  await clearIdentities();
});

afterEach(async () => {
  app.unmount();
  lifecycleCalls.length = 0;
  mints.length = 0;
  vi.mocked(listenAsInviter).mockReset();
  window.sessionStorage.clear();
  window.localStorage.clear();
  await clearIdentities();
});

const createButton = () =>
  page.getByRole("button", { name: "Create invitation" });
const cardHeader = () => page.getByRole("button", { name: /^Signed receipt/ });
const signAs = () => page.getByRole("combobox", { name: "Sign as" });

/** Walk the inviting seat from an empty file step to its review step. */
async function openReview() {
  app.render(createElement(InviterScreen));
  await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
  await userEvent.upload(
    page.elementLocator(
      document.querySelector('input[type="file"]') as HTMLElement,
    ),
    new File([INVITER_CSV], "clients.csv", { type: "text/csv" }),
  );
  await expect
    .element(page.getByText("clients.csv", { exact: true }))
    .toBeInTheDocument();
  await page
    .getByRole("button", { name: "Continue to matching & sharing" })
    .click();
  await page
    .getByRole("button", { name: "Continue to review & create" })
    .click();
  await expect.element(createButton()).toBeInTheDocument();
}

/** Open the signed-receipt card and sign as the stored identity with
 * `fingerprint`. */
async function signWith(fingerprint: string) {
  await clickSettled(cardHeader());
  await clickSettled(page.getByRole("checkbox", { name: "Sign a receipt" }));
  await userEvent.selectOptions(signAs(), fingerprint);
}

/** Create the invitation from the review step and wait for its run. */
async function create() {
  await clickSettled(createButton());
  await expect
    .element(page.getByRole("heading", { level: 1 }))
    .toMatchTextContent("Your invitation is ready");
  await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
}

/** The waiting invitation's record: the fingerprint it keeps, and the one the
 * token states. */
async function keptInvitation() {
  const record = JSON.parse(
    window.sessionStorage.getItem(PENDING_INVITATION_STORAGE_KEY) ?? "",
  ) as { encoded: string; signingFingerprint?: string };
  const token = await decodeInvitation(record.encoded);
  return {
    recordFingerprint: record.signingFingerprint,
    tokenFingerprint: token.inviterSigningFingerprint,
  };
}

/** Go back from the created invitation to its review. */
async function backToReview() {
  const landed = new Promise<void>((resolve) => {
    window.addEventListener("popstate", () => resolve(), { once: true });
  });
  window.history.back();
  await landed;
  await expect
    .element(page.getByRole("heading", { name: "Review & create" }))
    .toBeInTheDocument();
}

describe("InviterScreen: the signing identity of an invitation", () => {
  test("stays the one the invitation states when the review is opened again", async () => {
    const first = await createSigningIdentity("Dana Okafor");
    first.file.discard();
    const second = await createSigningIdentity("Dana Okafor");
    second.file.discard();
    await openReview();
    await signWith(first.identity.fingerprint);

    await create();
    expect(await keptInvitation()).toEqual({
      recordFingerprint: first.identity.fingerprint,
      tokenFingerprint: first.identity.fingerprint,
    });

    await backToReview();
    await expect.element(cardHeader()).toBeInTheDocument();
    await clickSettled(cardHeader());
    await expect.element(signAs()).toBeDisabled();
    await expect
      .element(page.getByRole("checkbox", { name: "Sign a receipt" }))
      .toBeDisabled();
    await expect
      .element(
        page.getByRole("button", { name: "Load a signing key from a file" }),
      )
      .not.toBeInTheDocument();
    await expect
      .element(page.getByLabelText("Your fingerprint", { exact: true }))
      .toHaveTextContent(first.identity.fingerprint);
    expect(await keptInvitation()).toEqual({
      recordFingerprint: first.identity.fingerprint,
      tokenFingerprint: first.identity.fingerprint,
    });
  });

  test("the chosen identity's fingerprint is what the mint is given", async () => {
    const { identity, file } = await createSigningIdentity("Dana Okafor");
    file.discard();
    await openReview();
    await signWith(identity.fingerprint);

    await create();

    expect(mints).toHaveLength(1);
    expect(mints[0]).toMatchObject({
      inviterSigningFingerprint: identity.fingerprint,
    });
  });

  test("no identity chosen, the mint is given no fingerprint", async () => {
    await openReview();

    await create();

    expect(mints).toHaveLength(1);
    expect(mints[0]).not.toHaveProperty("inviterSigningFingerprint");
  });
});
