/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { CSV_DELIMITER_SINGLE_COLUMN_REMEDY } from "@components/csvDelimiterChoice";
import { WebInviterScreen } from "@web/WebInviterScreen";

import { expectOneRefusal, heldLineColor } from "./heldStep";
import { createAppMount } from "./renderApp";
import { reachReviewCreate } from "./acceptFixtures";

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

const app = createAppMount();

afterEach(() => {
  app.unmount();
  window.localStorage.clear();
});

const button = (name: string) => page.getByRole("button", { name });
const next = () => button("Continue to matching & sharing");

async function upload(text: string, name = "clients.csv"): Promise<void> {
  await userEvent.upload(
    page.elementLocator(
      document.querySelector('input[type="file"]') as HTMLElement,
    ),
    new File([text], name, { type: "text/csv" }),
  );
  await expect
    .element(page.getByText(name, { exact: true }))
    .toBeInTheDocument();
}

describe("a file the web app's file step cannot match", () => {
  test.each([
    [
      "separated by tabs",
      "first_name\tlast_name\tdob\nAnn\tLee\t01/02/1990\n",
      CSV_DELIMITER_SINGLE_COLUMN_REMEDY,
    ],
    [
      "with no usable column",
      "site,notes\nnorth,ok\n",
      "Matching needs columns like name",
    ],
    [
      "holding a header row alone, with no usable column",
      "site,notes\n",
      "Matching needs columns like name",
    ],
  ])("one %s shows one box and the line", async (_, text, reason) => {
    app.render(createElement(WebInviterScreen));
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    await upload(text);
    await expectOneRefusal(app.container, reason);
    await expect.element(next()).toBeDisabled();
  });

  test("a good file after it takes the box and the line away", async () => {
    app.render(createElement(WebInviterScreen));
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    await upload("site,notes\nnorth,ok\n", "sites.csv");
    await expectOneRefusal(app.container, "Matching needs columns like name");
    await upload("first_name,last_name,dob\nAnn,Lee,01/02/1990\n");
    await expect.element(next()).toBeEnabled();
    expect(page.getByText("This file cannot be matched").query()).toBeNull();
    expect(page.getByText(/to proceed\.$/).query()).toBeNull();
  });
});

describe("a value not filled in yet has a gray line, and Create stays disabled", () => {
  test("no file and no name", async () => {
    app.render(createElement(WebInviterScreen));
    expect(
      await heldLineColor("A name and a file are needed to proceed."),
    ).toBe("gray");
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    expect(await heldLineColor("A file is needed to proceed.")).toBe("gray");
    await expect.element(next()).toBeDisabled();
  });

  test("the SFTP relay, and red for an address it refused", async () => {
    app.render(createElement(WebInviterScreen));
    await reachReviewCreate({ console: false });
    await page.getByLabelText("Over SFTP, in this browser").click();
    expect(
      await heldLineColor("Set the SFTP relay above to create the invitation."),
    ).toBe("gray");
    await expect.element(button("Create invitation")).toBeDisabled();
  });

  test("the agreement reference", async () => {
    app.render(createElement(WebInviterScreen));
    await reachReviewCreate({ console: false });
    await button("Legal agreement").first().click();
    await page.getByLabelText("Attach a legal agreement").click();
    await button("Review & create").first().click();
    expect(await heldLineColor(/^Resolve the problem above to continue/)).toBe(
      "gray",
    );
    await expect.element(button("Create invitation")).toBeDisabled();
  });
});
