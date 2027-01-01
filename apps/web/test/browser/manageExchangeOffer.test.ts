/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  KEEP_SFTP_SIGN_IN_LABEL,
  ManageExchangeOffer,
  SAVED_WITHOUT_SFTP_SIGN_IN,
} from "@web/ManageExchangeOffer";
import {
  RETENTION_NOTE_NOTICE_WEB,
  RETENTION_NOTE_PLACEHOLDER,
} from "@psi/receiptsModel";
import { KEPT_SIGN_IN_NOTE } from "@exchange/sftpSignIn";

import { createAppMount } from "./renderApp";

// The offer's store-availability gate, rendered. Before the form, the panel probes
// whether this browser can open the managed store at all: when it can, the label and
// max-age form renders; when it cannot (private browsing with storage blocked, an
// engine without IndexedDB), a short, accurate state stands in for the form so the
// operator is not invested in inputs a deposit could never honor. The probe is
// `probeManagedStoreOpen`, mocked here to resolve either answer.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

// The availability probe is the only store surface the offer touches; resolving it
// controls the branch under test. Set per test before mount.
const probeStoreOpen = vi.fn<() => Promise<boolean>>();
vi.mock("@psi/managed/managedExchangeStore", () => ({
  probeManagedStoreOpen: () => probeStoreOpen(),
}));

const app = createAppMount();

afterEach(() => {
  app.unmount();
  probeStoreOpen.mockReset();
});

describe("manage-exchange offer refusal", () => {
  // A refusal names a column of the document the deposit tried to write, which
  // none of this panel's inputs changes, so the deposit must not stay clickable
  // for a retry that fails identically. A failure no column explains keeps the
  // generic try-again copy and its retry.
  const refusal = {
    title: "Could not save this recurring exchange",
    message:
      "Column 2, diagnosis_code, has a name longer than the bound. " +
      "Fix the header row in your file, then set the exchange up again to save it.",
  };

  test("blocks the deposit while a column-name refusal stands", async () => {
    probeStoreOpen.mockResolvedValue(true);
    app.render(
      createElement(ManageExchangeOffer, {
        status: "error",
        refusal,
        onManage: () => undefined,
      }),
    );

    await expect
      .element(page.getByText("Column 2", { exact: false }).first())
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("button", { name: "Save as a recurring exchange" }),
      )
      .toBeDisabled();
  });

  test.each([true, false])(
    "its title is a heading, with the browser's storage open: %s",
    async (storeOpens) => {
      probeStoreOpen.mockResolvedValue(storeOpens);
      app.render(
        createElement(ManageExchangeOffer, {
          status: "idle",
          onManage: () => undefined,
        }),
      );
      await expect
        .element(
          page.getByRole("heading", {
            level: 2,
            name: "Save as a recurring exchange",
          }),
        )
        .toBeVisible();
    },
  );

  test("leaves the retry open for a failure no column explains", async () => {
    probeStoreOpen.mockResolvedValue(true);
    app.render(
      createElement(ManageExchangeOffer, {
        status: "error",
        onManage: () => undefined,
      }),
    );

    await expect
      .element(
        page
          .getByText("The exchange was not saved. Try again.", { exact: true })
          .last(),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("button", { name: "Save as a recurring exchange" }),
      )
      .toBeEnabled();
  });
});

describe("manage-exchange offer store gate", () => {
  test("an available store renders the label and max-age form", async () => {
    probeStoreOpen.mockResolvedValue(true);
    app.render(
      createElement(ManageExchangeOffer, {
        status: "idle",
        onManage: () => undefined,
      }),
    );

    await expect
      .element(
        page.getByText(
          "After saving, its page lets you choose a folder for each run's " +
            "input.csv and set a schedule.",
          { exact: true },
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("textbox", { name: "Label" }))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("checkbox", {
          name: "Shared secret expires after inactivity",
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("button", { name: "Save as a recurring exchange" }),
      )
      .toBeInTheDocument();
  });

  test("the retention note written at the offer reaches the deposit's choices", async () => {
    probeStoreOpen.mockResolvedValue(true);
    const onManage = vi.fn();
    app.render(
      createElement(ManageExchangeOffer, {
        status: "idle",
        onManage,
      }),
    );

    const note = page.getByRole("textbox", { name: "Retention note" });
    await expect
      .element(note)
      .toHaveAccessibleDescription(RETENTION_NOTE_NOTICE_WEB);
    await expect
      .element(note)
      .toHaveAttribute("placeholder", RETENTION_NOTE_PLACEHOLDER);
    await note.fill("  Filed with the program office for seven years.  ");
    await page
      .getByRole("button", { name: "Save as a recurring exchange" })
      .click();

    expect(onManage).toHaveBeenCalledWith({
      label: "",
      retentionDisposition: "Filed with the program office for seven years.",
    });
  });

  test("an unavailable store renders the accurate state and no form inputs", async () => {
    probeStoreOpen.mockResolvedValue(false);
    app.render(
      createElement(ManageExchangeOffer, {
        status: "idle",
        onManage: () => undefined,
      }),
    );

    await expect
      .element(
        page.getByText("This browser cannot store recurring exchanges", {
          exact: false,
        }),
      )
      .toBeInTheDocument();

    // No form was collected: neither the label, the max-age opt-in, nor the deposit
    // button leaked through the degrade.
    expect(page.getByRole("textbox", { name: "Label" }).query()).toBeNull();
    expect(
      page
        .getByRole("checkbox", {
          name: "Shared secret expires after inactivity",
        })
        .query(),
    ).toBeNull();
    expect(
      page
        .getByRole("button", { name: "Save as a recurring exchange" })
        .query(),
    ).toBeNull();
  });
});

describe("manage-exchange offer SFTP sign-in", () => {
  const keepChoice = () =>
    page.getByRole("checkbox", { name: KEEP_SFTP_SIGN_IN_LABEL });
  const saveButton = () =>
    page.getByRole("button", { name: "Save as a recurring exchange" });
  const withoutIt = () => page.getByText(SAVED_WITHOUT_SFTP_SIGN_IN);

  test.each(["password", "key-file"] as const)(
    "a %s the page holds is kept unless the box is unticked, which says who could use it",
    async (signedInWith) => {
      probeStoreOpen.mockResolvedValue(true);
      const onManage = vi.fn();
      app.render(
        createElement(ManageExchangeOffer, {
          status: "idle",
          sftp: true,
          signedInWith,
          onManage,
        }),
      );
      await expect.element(keepChoice()).toBeChecked();
      await expect
        .element(keepChoice())
        .toHaveAccessibleDescription(KEPT_SIGN_IN_NOTE[signedInWith]);
      expect(withoutIt().query()).toBeNull();
      await saveButton().click();
      expect(onManage).toHaveBeenLastCalledWith({
        label: "",
        keepSftpSignIn: true,
      });

      await keepChoice().click();
      await expect.element(withoutIt()).toBeInTheDocument();
      await saveButton().click();
      expect(onManage).toHaveBeenLastCalledWith({
        label: "",
        keepSftpSignIn: false,
      });
    },
  );

  test.each([
    { run: "an SFTP run whose sign-in the page dropped", sftp: true },
    { run: "a WebRTC run", sftp: false },
  ])("$run is offered no box", async ({ sftp }) => {
    probeStoreOpen.mockResolvedValue(true);
    const onManage = vi.fn();
    app.render(
      createElement(ManageExchangeOffer, { status: "idle", sftp, onManage }),
    );
    await expect.element(saveButton()).toBeInTheDocument();
    expect(keepChoice().query()).toBeNull();
    expect(withoutIt().query() !== null).toBe(sftp);
    await saveButton().click();
    expect(onManage).toHaveBeenCalledWith({ label: "" });
  });

  test.each([true, false])(
    "the page is told to drop it only where the store cannot be opened: %s",
    async (storeOpens) => {
      probeStoreOpen.mockResolvedValue(storeOpens);
      const onStoreUnavailable = vi.fn();
      app.render(
        createElement(ManageExchangeOffer, {
          status: "idle",
          sftp: true,
          signedInWith: "password",
          onStoreUnavailable,
          onManage: () => undefined,
        }),
      );
      await expect
        .element(
          storeOpens
            ? keepChoice()
            : page.getByText(/This browser cannot store recurring exchanges/),
        )
        .toBeInTheDocument();
      expect(onStoreUnavailable).toHaveBeenCalledTimes(storeOpens ? 0 : 1);
    },
  );
});
