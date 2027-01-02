/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  DISCLOSURE_ACCOUNTING_VERSION,
  appendDisclosureRecord,
} from "@psi/disclosureAccounting";
import {
  appendDisclosureRecordToStore,
  readDisclosureAccounting,
  resetDisclosureAccounting,
} from "@psi/disclosureAccountingStore";
import {
  clearManagedExchanges,
  createManagedExchange,
} from "@psi/managed/managedExchangeStore";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { PARTIAL_DISCLOSURE_LABEL } from "@recurring/disclosureAccountingModel";
import { PARTNER_NAME_NOTE } from "@recurring/managedDetailModel";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";

import { disclosureRecord } from "../utils/disclosureFixtures";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { openSections } from "./savedExchangeSections";

import type * as DisclosureAccountingStore from "@psi/disclosureAccountingStore";
import type { DisclosureAccountingRead } from "@psi/disclosureAccountingStore";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";

// How the run surface drives the accounting read it owns: what the section shows
// while a read is in flight, and what it shows when one never lands. The read's
// own classification is the store suite's; what is pinned here is the surface's
// handling of it, which is why the store module is the one thing stubbed -- a
// read that hangs, and one that rejects, are states real IndexedDB will not
// produce on demand.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

// Only the two entry points the surface drives are stubbed; the rest of the
// module stays real, since the run driver appends through it.
vi.mock("@psi/disclosureAccountingStore", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readDisclosureAccounting: vi.fn(),
  resetDisclosureAccounting: vi.fn(),
}));

const reads = vi.mocked(readDisclosureAccounting);
const resets = vi.mocked(resetDisclosureAccounting);

/** A promise the test settles itself, standing in for a read still in flight. */
function deferredRead(): {
  promise: Promise<DisclosureAccountingRead>;
  resolve: (read: DisclosureAccountingRead) => void;
} {
  let settle: ((read: DisclosureAccountingRead) => void) | undefined;
  const promise = new Promise<DisclosureAccountingRead>((resolveWith) => {
    settle = resolveWith;
  });
  if (settle === undefined)
    throw new Error("the promise executor did not run synchronously");
  return { promise, resolve: settle };
}

function newExchange(
  overrides: Partial<NewManagedExchange> = {},
): NewManagedExchange {
  return {
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    ...overrides,
  };
}

/** A stored value this build refuses, so the surface stands on the recovery state
 * the reset is offered from. */
async function unreadable(): Promise<DisclosureAccountingRead> {
  const filed = await disclosureRecord();
  return {
    kind: "unreadable",
    stored: {
      version: DISCLOSURE_ACCOUNTING_VERSION,
      entries: [{ ...filed, version: `${filed.version}-moved` }],
    },
  };
}

const app = createAppMount();

beforeEach(async () => {
  reads.mockReset();
  resets.mockReset();
  // The standing answer behind each test's own queued ones, so a read the test did
  // not stage lands as a state rather than as an undefined the effect calls
  // `.then` on.
  reads.mockResolvedValue({ kind: "none" });
  resets.mockResolvedValue(undefined);
  await clearManagedExchanges();
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  await clearManagedExchanges();
});

test("the page of an exchange with no label leads with its partner's unverified name once it has run here", async () => {
  const created = await createManagedExchange(newExchange({ label: "" }));
  const heading = page.getByRole("heading", { level: 1 });
  app.render(createElement(ManagedRunSurface, { id: created.id }));
  await expect.element(heading).toHaveTextContent("Run this exchange");
  await flushPendingUpdates();
  app.unmount();

  reads.mockResolvedValue({
    kind: "accounting",
    accounting: appendDisclosureRecord(
      undefined,
      await disclosureRecord({ partnerIdentity: "River\u202ebend" }),
    ),
  });
  app.render(createElement(ManagedRunSurface, { id: created.id }));
  await expect.element(heading).toHaveTextContent("River\\u202ebend");
  await expect
    .element(page.getByText(PARTNER_NAME_NOTE).first())
    .toBeInTheDocument();
});

/**
 * A re-read is asked for from two places -- after the destructive reset, and on an
 * explicit retry -- and both sit beside a control the operator must not press
 * twice. The section returns to its in-flight state so the previous verdict does
 * not sit under a button that looks like it did nothing.
 */
describe("a re-read of the accounting shows that it is under way", () => {
  test("the reset's re-read replaces the verdict it destroyed, not the buttons beside it", async () => {
    const created = await createManagedExchange(newExchange());
    const afterReset = deferredRead();
    reads.mockResolvedValue(await unreadable());

    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await expect
      .element(page.getByRole("button", { name: "Start a fresh accounting" }))
      .toBeInTheDocument();
    // The click can also bring the window into focus, which reads the store of
    // its own accord, so every read from here has the one answer.
    reads.mockReset().mockReturnValue(afterReset.promise);
    await page
      .getByRole("button", { name: "Start a fresh accounting" })
      .click();
    await page.getByRole("button", { name: "Remove these records" }).click();

    // The destructive step took, and the surface says the store is being read
    // again rather than standing on the verdict that step just invalidated.
    await expect
      .element(
        page.getByText("Reading this browser's copy of the accounting", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    expect(
      page.getByRole("button", { name: "Start a fresh accounting" }).query(),
    ).toBeNull();
    expect(
      page.getByRole("button", { name: /Download stored records/ }).query(),
    ).toBeNull();

    afterReset.resolve({ kind: "none" });

    await expect
      .element(
        page.getByText("No run has filed a disclosure here yet", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
  });

  test("the retry's re-read replaces the transient notice while it runs", async () => {
    const created = await createManagedExchange(newExchange());
    const afterRetry = deferredRead();
    reads.mockResolvedValue({ kind: "unavailable" });

    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await expect
      .element(page.getByRole("button", { name: "Try reading it again" }))
      .toBeInTheDocument();
    // The click can also bring the window into focus, which reads the store of
    // its own accord, so every read from here has the one answer.
    reads.mockReset().mockReturnValue(afterRetry.promise);
    await page.getByRole("button", { name: "Try reading it again" }).click();

    await expect
      .element(
        page.getByText("Reading this browser's copy of the accounting", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    expect(
      page.getByRole("button", { name: "Try reading it again" }).query(),
    ).toBeNull();

    afterRetry.resolve({ kind: "none" });

    await expect
      .element(
        page.getByText("No run has filed a disclosure here yet", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
  });
});

/**
 * The stopped-run entry against the real store rather than a staged read: the
 * driver suite mocks both the record accessor and the append, so nothing there
 * shows a terminated record surviving IndexedDB. Here a record the library
 * built is appended through the real store -- which holds it to the
 * exchange-record format on the way in -- read back through the store's own
 * validating parse, and rendered.
 */
describe("a stopped run's entry through the real store", () => {
  test("files, re-reads, and renders with the mark that tells it from a completed run", async () => {
    const created = await createManagedExchange(newExchange());
    const filed = await disclosureRecord({
      outcome: "receipt-swap-terminated",
    });
    await appendDisclosureRecordToStore(created.id, filed);
    const { readDisclosureAccounting: readTheStore } = await vi.importActual<
      typeof DisclosureAccountingStore
    >("@psi/disclosureAccountingStore");

    const read = await readTheStore(created.id);

    if (read.kind !== "accounting")
      throw new Error(`the store read classified as ${read.kind}`);
    // The outcome is what the mark is derived from, so the round trip has to keep
    // it: a parse that dropped the field would render the entry as a completed
    // disclosure.
    expect(read.accounting.entries.map((entry) => entry.outcome)).toEqual([
      "receipt-swap-terminated",
    ]);
    reads.mockResolvedValue(read);

    app.render(createElement(ManagedRunSurface, { id: created.id }));

    await openSections("Accounting of disclosures");
    await expect
      .element(page.getByText("1 of them stopped before the run finished"))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("button", {
          name: PARTIAL_DISCLOSURE_LABEL,
          exact: false,
        }),
      )
      .toBeInTheDocument();
  });
});

/**
 * The read classifies every failure rather than rejecting, so the rejection
 * handler is a safety check against that contract lapsing, not a second failure
 * path. It must not leave the section on its spinner with the rejection
 * unhandled.
 */
describe("a read that rejects rather than classifying", () => {
  test("shows the transient state instead of stranding the spinner", async () => {
    const created = await createManagedExchange(newExchange());
    reads.mockRejectedValueOnce(new Error("the read contract lapsed"));

    app.render(createElement(ManagedRunSurface, { id: created.id }));

    // The safe direction: it claims nothing about what is stored and offers no
    // destructive arm.
    await expect
      .element(page.getByText("could not be read right now", { exact: false }))
      .toBeInTheDocument();
    expect(
      page.getByRole("button", { name: "Start a fresh accounting" }).query(),
    ).toBeNull();
    expect(
      page
        .getByText("Reading this browser's copy of the accounting", {
          exact: false,
        })
        .query(),
    ).toBeNull();
  });
});
