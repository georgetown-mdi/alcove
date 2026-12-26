/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  createSigningIdentity,
  deleteSigningIdentity,
  listSigningIdentities,
} from "@psi/signingIdentityStore";
import { ManagedExchangeDetail } from "@recurring/ManagedExchangeDetail";
import { applyManagedExchangeLocalEdits } from "@psi/managed/managedRecordLocalEdits";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { clickSettled } from "./collapsePanels";

import type { ComponentProps } from "react";
import type { ManagedExchangeLocalEdits } from "@psi/managed/managedRecordLocalEdits";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

/**
 * A saved exchange's receipt setting on its page, over Chromium's IndexedDB
 * identity store: turning signing on with an identity made for the party
 * name, turning it off, the refusal of an identity for another name, the
 * missing identity, and the console build, which shows none of it.
 */

const build = vi.hoisted(() => ({ console: false }));

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../utils/clientConfigMock")).clientConfigMock(importOriginal, {
    isConsoleBuild: () => build.console,
  }),
);

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

const PARTY = "County Health Dept";
const PARTNER_PIN = `${"P".repeat(42)}A`;

function record(signingFingerprint?: string): ManagedExchangeRecord {
  return buildManagedExchangeRecord({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: {
        channel: "webrtc",
        host: "signaling.example.org",
        port: 3000,
        path: "/api/",
      },
      linkageTerms: getDefaultLinkageTerms(PARTY),
      ...(signingFingerprint !== undefined
        ? {
            signing: {
              mode: "certificate",
              partnerFingerprint: PARTNER_PIN,
            },
          }
        : {}),
    }),
    side: "inviter",
    sharedSecret: "A".repeat(43),
    ...(signingFingerprint !== undefined
      ? {
          signingIdentity: {
            kind: "browser",
            fingerprint: signingFingerprint,
          },
        }
      : {}),
  });
}

type DetailProps = ComponentProps<typeof ManagedExchangeDetail>;

function detail(
  shown: ManagedExchangeRecord,
  saveLocalFields: (edits: ManagedExchangeLocalEdits) => Promise<void>,
) {
  return createElement(ManagedExchangeDetail, {
    record: shown,
    accountingRead: { kind: "none" },
    unfiledDisclosureRead: { kind: "none" },
    unrecordedRunFlagged: false,
    parkedResultsRead: { kind: "none" },
    onReinviteToChangeTerms: () => undefined,
    recordChanged: () => undefined,
    canReinvite: true,
    onStopRunAndReinvite: () => undefined,
    onRecheckRunLock: () => undefined,
    reinviteFailure: undefined,
    host: {
      fileUnfiled: () => Promise.resolve(),
      dropUnrecordedRunFlag: () => undefined,
      resetAccounting: () => Promise.resolve(),
      retryAccountingRead: () => undefined,
      retryParkedResultsRead: () => undefined,
      removeMayHaveSentRun: () => Promise.resolve(true),
      clearParked: () => Promise.resolve(),
      saveLocalFields,
      grantWorkingFolder: () => Promise.resolve(),
      stopUsingWorkingFolder: () => Promise.resolve(),
      runInFlight: false,
      runHolder: undefined,
      runLockRefused: () => undefined,
      reinviting: false,
      invitationTaken: () => undefined,
    } satisfies DetailProps["host"],
  });
}

const app = createAppMount();

/** Render the page over `initial`, re-rendering it over each saved edit as
 * the store's write would, and keep the edits. */
function renderSaving(initial: ManagedExchangeRecord) {
  const saved: Array<ManagedExchangeLocalEdits> = [];
  let current = initial;
  const save = (edits: ManagedExchangeLocalEdits) => {
    saved.push(edits);
    current = applyManagedExchangeLocalEdits(current, edits);
    app.render(detail(current, save));
    return Promise.resolve();
  };
  app.render(detail(current, save));
  return { saved, current: () => current };
}

const cardHeader = () => page.getByRole("button", { name: /^Signed receipt/ });
const saveButton = () =>
  page.getByRole("button", { name: "Save receipt setting" });
const signCheckbox = () =>
  page.getByRole("checkbox", { name: "Sign a receipt" });

async function clearIdentities(): Promise<void> {
  for (const entry of await listSigningIdentities())
    await deleteSigningIdentity(
      entry.kind === "usable" ? entry.identity.fingerprint : entry.storedUnder,
    );
}

beforeEach(async () => {
  build.console = false;
  await clearIdentities();
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  await clearIdentities();
});

describe("a saved exchange's receipt setting", () => {
  test("turns signing on with an identity made for the party name, keeping the schedule open", async () => {
    const { saved, current } = renderSaving(record());

    await expect
      .element(cardHeader().getByText("Off", { exact: true }))
      .toBeInTheDocument();
    await expect.element(saveButton()).toBeDisabled();
    await clickSettled(cardHeader());
    await clickSettled(signCheckbox());
    await expect
      .element(
        page.getByText(
          "Your partner has to sign receipts for this exchange too: each run " +
            "stops if they do not. The first run accepts the key your partner signs with, and later runs refuse any other.",
        ),
      )
      .toBeInTheDocument();
    await clickSettled(saveButton());

    await vi.waitFor(() => {
      expect(saved).toHaveLength(1);
    });
    const [made] = await listSigningIdentities();
    if (made.kind !== "usable") throw new Error("no identity was made");
    expect(saved[0]).toEqual({ signingIdentity: made.identity.fingerprint });
    expect(current().exchangeFile.signing).toEqual({ mode: "certificate" });
    await expect
      .element(page.getByText("Receipt setting saved."))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("checkbox", {
          name: "Run this exchange on an agreed schedule",
        }),
      )
      .toBeEnabled();
  });

  test("turns signing off keeping the partner pin, and turned on again says runs check the certificate recorded earlier", async () => {
    const { identity, file } = await createSigningIdentity(PARTY);
    file.discard();
    const { saved, current } = renderSaving(record(identity.fingerprint));

    await expect
      .element(cardHeader().getByText(`Signed as "${PARTY}"`))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("checkbox", {
          name: "Run this exchange on an agreed schedule",
        }),
      )
      .toBeEnabled();
    await clickSettled(cardHeader());
    await clickSettled(signCheckbox());
    await expect
      .element(
        page.getByText(
          "Each run stops until your partner turns off receipts for this " +
            "exchange too.",
          { exact: true },
        ),
      )
      .toBeInTheDocument();
    await clickSettled(saveButton());

    await vi.waitFor(() => {
      expect(saved).toEqual([{ signingIdentity: null }]);
    });
    expect(current().exchangeFile.signing).toEqual({
      mode: "none",
      partnerFingerprint: PARTNER_PIN,
    });
    expect(current().signingIdentity).toEqual({ kind: "none" });

    await clickSettled(signCheckbox());
    await expect
      .element(page.getByRole("combobox", { name: "Sign as" }))
      .toHaveValue(identity.fingerprint);
    await expect
      .element(
        page.getByText(
          "Your partner has to sign receipts for this exchange too: each run " +
            "stops if they do not. Runs check your partner's signing key against the one recorded earlier and refuse any other. If your " +
            "partner has changed browsers or signing keys since, the next " +
            "run stops and shows both fingerprints: check the new one with " +
            "your partner, then trust it there.",
        ),
      )
      .toBeInTheDocument();
    await clickSettled(saveButton());

    await vi.waitFor(() => {
      expect(saved).toHaveLength(2);
    });
    expect(current().exchangeFile.signing).toEqual({
      mode: "certificate",
      partnerFingerprint: PARTNER_PIN,
    });
  });

  test("refuses an identity for another name with the screen's sentence, and saves nothing", async () => {
    const own = await createSigningIdentity(PARTY);
    own.file.discard();
    const other = await createSigningIdentity("State Education Agency");
    other.file.discard();
    const { saved } = renderSaving(record(own.identity.fingerprint));

    await clickSettled(cardHeader());
    await userEvent.selectOptions(
      page.getByRole("combobox", { name: "Sign as" }),
      other.identity.fingerprint,
    );

    await expect
      .element(
        page.getByText(
          'A different name needs a new key: this one signs as "State Education Agency".',
        ),
      )
      .toBeInTheDocument();
    await expect.element(saveButton()).toBeDisabled();
    expect(saved).toEqual([]);
  });

  test("turned on for an exchange whose one key here is for another name, chooses none and makes none", async () => {
    const other = await createSigningIdentity("State Education Agency");
    other.file.discard();
    const { saved } = renderSaving(record());

    await clickSettled(cardHeader());
    await clickSettled(signCheckbox());

    await expect
      .element(page.getByRole("option", { name: /^State Education Agency/ }))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("button", {
          name: `Make a new signing key for "${PARTY}"`,
        }),
      )
      .toBeEnabled();
    await expect
      .element(page.getByRole("combobox", { name: "Sign as" }))
      .toHaveValue("");
    expect(app.container.textContent).not.toContain(
      "A different name needs a new key",
    );
    expect(app.container.textContent).not.toContain(
      "Your partner sees the name on the key you choose.",
    );
    await expect.element(saveButton()).toBeDisabled();
    expect(await listSigningIdentities()).toHaveLength(1);
    expect(saved).toEqual([]);
  });

  test("switching to another identity for the same name says a re-invite follows", async () => {
    const own = await createSigningIdentity(PARTY);
    own.file.discard();
    const next = await createSigningIdentity(PARTY);
    next.file.discard();
    const { saved, current } = renderSaving(record(own.identity.fingerprint));

    await clickSettled(cardHeader());
    await userEvent.selectOptions(
      page.getByRole("combobox", { name: "Sign as" }),
      next.identity.fingerprint,
    );
    await expect
      .element(
        page.getByText(/After saving, re-invite your partner so their runs/),
      )
      .toBeInTheDocument();
    await clickSettled(saveButton());

    await vi.waitFor(() => {
      expect(saved).toEqual([{ signingIdentity: next.identity.fingerprint }]);
    });
    expect(current().exchangeFile.signing).toEqual({
      mode: "certificate",
      partnerFingerprint: PARTNER_PIN,
    });
  });

  test("names an identity this browser does not hold", async () => {
    const missing = `${"S".repeat(42)}A`;
    renderSaving(record(missing));

    await expect
      .element(page.getByText("The signing key is missing"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(new RegExp(`fingerprint is ${missing}`)))
      .toBeInTheDocument();
  });

  test("drops the missing-identity alert once that identity is loaded from its file", async () => {
    const made = await createSigningIdentity(PARTY);
    const contents = made.file.contents();
    made.file.discard();
    await deleteSigningIdentity(made.identity.fingerprint);
    renderSaving(record(made.identity.fingerprint));

    const missingAlert = () => page.getByText("The signing key is missing");
    await expect.element(missingAlert()).toBeInTheDocument();
    await clickSettled(cardHeader());
    const loadButton = page.getByRole("button", {
      name: "Load a signing key from a file",
    });
    await expect.element(loadButton).toBeInTheDocument();
    // The page holds other file inputs, so take the one beside this button.
    await userEvent.upload(
      page.elementLocator(
        loadButton
          .element()
          .parentElement?.querySelector('input[type="file"]') as HTMLElement,
      ),
      new File([contents], made.file.fileName),
    );
    await expect
      .element(
        page.getByRole("button", {
          name: `Make a new signing key for "${PARTY}"`,
        }),
      )
      .toBeEnabled();
    await clickSettled(cardHeader());

    await expect
      .element(cardHeader().getByText(`Signed as "${PARTY}"`))
      .toBeInTheDocument();
    await expect.element(missingAlert()).not.toBeInTheDocument();
  });

  test("is not on the console's page, which runs no exchange in the browser", async () => {
    build.console = true;
    renderSaving(record());

    await expect
      .element(page.getByRole("heading", { name: "Local settings" }))
      .toBeInTheDocument();
    expect(cardHeader().query()).toBeNull();
    expect(saveButton().query()).toBeNull();
  });
});
