/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { minimalPreparedExchange } from "@alcove/exchange/testing/minimalExchange";

import {
  clearManagedExchanges,
  listManagedExchanges,
} from "@psi/managed/managedExchangeStore";
import { ACCEPTED_INVITATION_STORAGE_KEY } from "@exchange/acceptedInvitation";
import { WebInviterScreen as InviterScreen } from "@web/WebInviterScreen";
import { WebAcceptorScreen } from "@web/WebAcceptorScreen";
import { managedAllowedRelays } from "@psi/managed/managedExchangeRecord";
import { stagesFor } from "@exchange/exchangeRun";

import { createAppMount } from "./renderApp";
import { setOwnRelay } from "./connectionSettings";

import { lifecycleCall, lifecycleCalls } from "./moduleMocks";
import { acceptorTerms } from "./acceptFixtures";

import type { InvitationToken } from "@alcove/exchange-file/invitation";

// Saving a completed one-shot exchange as a recurring one hands it off to a
// managed record. The record's secret is the one the completed run's handshake
// rotated to, which both parties derived; the invitation's own secret is never
// what the record stores. The run is recorded rather than run, and completed by
// firing the callbacks the real lifecycle fires, rotated secret included; the
// deposit then lands in the real managed store.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

vi.mock("@psi/exchangeLifecycle", async (importOriginal) =>
  (await import("./moduleMocks")).exchangeLifecycleMock(importOriginal),
);

const app = createAppMount();

beforeEach(async () => {
  await clearManagedExchanges();
});

afterEach(async () => {
  app.unmount();
  window.location.hash = "";
  lifecycleCalls.length = 0;
  await clearManagedExchanges();
});

const saveButton = () =>
  page.getByRole("button", { name: "Save as a recurring exchange" });

/** Complete the screen's one run, rotating to `rotatedSecret`, and return the
 * secret the run was started with. */
async function completeRun(rotatedSecret: string): Promise<string> {
  await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
  const run = lifecycleCall(0);
  run.onStages(
    stagesFor(
      minimalPreparedExchange({
        linkageTerms: getDefaultLinkageTerms("Hand-off"),
      }),
    ),
  );
  run.onResult(
    {
      kind: "matched",
      resultsUrl: URL.createObjectURL(new Blob(["a,b\n"])),
      matchedRecordCount: 2,
    },
    { rotatedSecret },
  );
  await expect.element(saveButton()).toBeInTheDocument();
  return run.sharedSecret;
}

/** Save the completed exchange and return the one record the store then holds. */
async function saveAndReadRecord() {
  await saveButton().click();
  await vi.waitFor(async () =>
    expect(await listManagedExchanges()).toHaveLength(1),
  );
  const [record] = await listManagedExchanges();
  return record;
}

describe("the managed record a one-shot hand-off deposits", () => {
  test("the inviter's record holds the run's rotated secret, not the invitation's", async () => {
    app.render(createElement(InviterScreen));
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      new File(
        [
          "client_id,first_name,last_name,dob\n" +
            "1,Ann,Lee,01/02/1990\n2,Bo,Ray,03/04/1985\n",
        ],
        "clients.csv",
        { type: "text/csv" },
      ),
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
    await page.getByRole("button", { name: "Create invitation" }).click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Your invitation is ready");

    const rotatedSecret = generateSharedSecret();
    const invitationSecret = await completeRun(rotatedSecret);
    const record = await saveAndReadRecord();

    expect(record.side).toBe("inviter");
    expect(record.sharedSecret).toBe(rotatedSecret);
    expect(record.sharedSecret).not.toBe(invitationSecret);
  });

  test("the inviter's record keeps the relay and the Allowed relays set on its review", async () => {
    app.render(createElement(InviterScreen));
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      new File(
        [
          "client_id,first_name,last_name,dob\n" +
            "1,Ann,Lee,01/02/1990\n2,Bo,Ray,03/04/1985\n",
        ],
        "clients.csv",
        { type: "text/csv" },
      ),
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
    await setOwnRelay({ turn: ["turn:own.example.org"] });
    await page.getByRole("button", { name: "Set Allowed relays" }).click();
    await userEvent.fill(
      page.getByRole("textbox", { name: "Allowed relays" }),
      "Review.Example.org\nbackup.example.org:443",
    );
    await page.getByRole("button", { name: "Create invitation" }).click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Your invitation is ready");
    await completeRun(generateSharedSecret());
    const record = await saveAndReadRecord();

    expect(record.side).toBe("inviter");
    expect(managedAllowedRelays(record.exchangeFile)).toEqual([
      "review.example.org",
      "backup.example.org:443",
    ]);
    expect(record.ownRelay).toEqual({
      turn: ["turn:own.example.org"],
      stun: [],
    });
    expect(record).not.toHaveProperty("defaultRelayOn");
  });

  test("the acceptor's record holds the run's rotated secret, not the invitation's", async () => {
    const token = acceptorToken();
    window.location.hash = await encodeInvitation(token);
    app.render(createElement(WebAcceptorScreen));
    await page
      .getByRole("button", { name: "Continue: consent & your file" })
      .click();
    await acceptAndStart();

    const rotatedSecret = generateSharedSecret();
    const runSecret = await completeRun(rotatedSecret);
    expect(runSecret).toBe(token.sharedSecret);
    expect(sessionStorage.getItem(ACCEPTED_INVITATION_STORAGE_KEY)).toBeNull();
    const record = await saveAndReadRecord();

    expect(record.side).toBe("acceptor");
    expect(record.sharedSecret).toBe(rotatedSecret);
    expect(record.sharedSecret).not.toBe(token.sharedSecret);
  });

  test("the acceptor's record keeps the relay and the Allowed relays set on its review, not this browser's", async () => {
    window.localStorage.setItem(
      "alcove-relay-restriction",
      JSON.stringify({ version: 1, allowedRelays: ["browser.example.org"] }),
    );
    try {
      window.location.hash = await encodeInvitation(acceptorToken());
      app.render(createElement(WebAcceptorScreen));
      await setOwnRelay({ turn: ["turn:own.example.org"] });
      await page.getByRole("button", { name: "Set Allowed relays" }).click();
      await userEvent.fill(
        page.getByRole("textbox", { name: "Allowed relays" }),
        "Review.Example.org\nbackup.example.org:443",
      );
      await page
        .getByRole("button", { name: "Continue: consent & your file" })
        .click();
      await acceptAndStart();
      await completeRun(generateSharedSecret());
      const record = await saveAndReadRecord();

      expect(managedAllowedRelays(record.exchangeFile)).toEqual([
        "review.example.org",
        "backup.example.org:443",
      ]);
      expect(record.ownRelay).toEqual({
        turn: ["turn:own.example.org"],
        stun: [],
      });
    } finally {
      window.localStorage.removeItem("alcove-relay-restriction");
    }
  });
});

/** A webrtc invitation over the acceptor fixture's terms. */
function acceptorToken(): InvitationToken {
  return {
    version: "1",
    linkageTerms: acceptorTerms,
    sharedSecret: generateSharedSecret(),
    connectionEndpoint: {
      channel: "webrtc",
      host: "127.0.0.1",
      port: 3000,
      path: "/api/",
    },
  };
}

/** From the consent step, accept a file and start the exchange. */
async function acceptAndStart(): Promise<void> {
  await userEvent.click(page.getByRole("checkbox"));
  await userEvent.fill(page.getByLabelText("Your name"), "Sam Alvarez");
  const fileInput = document.querySelector('input[type="file"]');
  await userEvent.upload(
    page.elementLocator(fileInput as HTMLElement),
    new File(["first_name,last_name\nAlice,Smith\n"], "cohort.csv", {
      type: "text/csv",
    }),
  );
  await expect
    .element(page.getByText("cohort.csv", { exact: true }))
    .toBeInTheDocument();
  await page.getByRole("button", { name: "Accept and continue" }).click();
  await page.getByRole("button", { name: "Start exchange" }).click();
}
