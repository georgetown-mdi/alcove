/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  COMPROMISE_RESPONSE_MESSAGE,
  COMPROMISE_RESPONSE_TITLE,
  COMPROMISE_RUN_GOES_ON_NOTE,
  COMPROMISE_RUN_STOPPED_NOTE,
  SCHEDULE_OFF_NOTE,
  SCHEDULE_STILL_ON_TITLE,
} from "@psi/managed/managedFailureConfirmation";
import {
  MANAGED_EXCHANGE_STORE_NAME,
  clearManagedExchanges,
  createManagedExchange,
  getManagedExchange,
  openManagedExchangeDatabase,
  recordManagedExchangeLastRun,
} from "@psi/managed/managedExchangeStore";
import {
  REINVITE_HELD_BY_RUN_TEXT,
  STOP_RUN_AND_REINVITE_LABEL,
} from "@recurring/managedRunHolder";
import {
  enterManagedWindowRun,
  managedWindowRunStage,
} from "@psi/managed/managedWindowRuns";
import { failedRun, missedRun } from "@psi/managed/managedRunRotate";
import { AFTER_OTHER_LINES_MS } from "@components/useDeferredAnnouncement";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { NO_STANDING_CONDITION } from "@psi/managed/managedExchangeRecord";
import { STANDING_CONDITION_CLEAR_LABEL } from "@recurring/managedStandingConditionModel";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { withManagedExchangeLock } from "@psi/managed/managedExchangeLock";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import {
  filterLockFromReadings,
  holdRunLockElsewhere,
  stalePollUntilClick,
} from "./runLockReadings";
import { acceptorTerms } from "./acceptFixtures";
import { expectConsole } from "./expectedConsole";
import { openSections } from "./savedExchangeSections";

import type * as ManagedExchangeStore from "@psi/managed/managedExchangeStore";
import type {
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
} from "@psi/managed/managedExchangeRecord";
import type { ManagedExchangeLocalEdits } from "@psi/managed/managedRecordLocalEdits";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";

// A no-show must still show a standing persist failure and its re-invite recovery,
// not the benign no-show reading: a one-sided persist failure
// desyncs the two parties' rendezvous ids, so they then no-show every run. Only the
// real component and store pin which record a reload classifies against -- the run
// stamps its own "missed" outcome and replaces `lastRun` wholesale before the
// reload, so a stale mount-time snapshot would show the benign copy instead.

const linkageTerms = getDefaultLinkageTerms("County Health Dept");

// The stubbed run's script for one test, reset per test: how many runs it has served,
// which of them, if any, is the rotation persist failure rather than a no-show, the
// lapsed instant to fail every run with instead (the bound the pre-connection check
// reads, whose own recovery is the re-invite), and whether every run's handshake fails
// closed with nothing to explain it.
const driver = vi.hoisted(
  (): {
    runs: number;
    persistFailsOnRun: number | undefined;
    lapsedAt?: string;
    handshakeFailsClosed: boolean;
    handshakeStampFails: boolean;
    held: Promise<void> | undefined;
    waitsForStop: boolean;
    cutIn: "key exchange" | "data exchange" | undefined;
  } => ({
    runs: 0,
    persistFailsOnRun: undefined,
    handshakeFailsClosed: false,
    handshakeStampFails: false,
    held: undefined,
    waitsForStop: false,
    cutIn: undefined,
  }),
);

// Whether the store's clear-and-acknowledge write rejects, so the page's failed-clear
// alert can be driven on both legs of the gate, and a promise the write waits on, so
// the gate can be driven while that write is still in flight.
const clearWrite = vi.hoisted(
  (): { fails: boolean; held: Promise<void> | undefined } => ({
    fails: false,
    held: undefined,
  }),
);

// Whether the write that turns the schedule off for the operator's answer
// rejects, and a promise it waits on.
const scheduleWrite = vi.hoisted(
  (): { fails: boolean; held: Promise<void> | undefined } => ({
    fails: false,
    held: undefined,
  }),
);

// Everything but the two writes below is the real store: the records these tests read
// back are the ones the surface and the stubbed run actually wrote.
vi.mock("@psi/managed/managedExchangeStore", async () => {
  const actual = await vi.importActual<typeof ManagedExchangeStore>(
    "@psi/managed/managedExchangeStore",
  );
  return {
    ...actual,
    clearManagedExchangeStandingCondition: async (
      id: string,
      since: string,
    ) => {
      if (clearWrite.held !== undefined) await clearWrite.held;
      if (clearWrite.fails) throw new Error("the write failed");
      return await actual.clearManagedExchangeStandingCondition(id, since);
    },
    updateManagedExchangeLocalFields: async (
      id: string,
      edits: ManagedExchangeLocalEdits,
    ) => {
      if (scheduleWrite.held !== undefined) await scheduleWrite.held;
      if (scheduleWrite.fails) throw new Error("the write failed");
      return await actual.updateManagedExchangeLocalFields(id, edits);
    },
  };
});

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

// The driver is stubbed to the failing half of a real run: the run's own
// best-effort bookkeeping stamp through the store's real monotonic write, then the
// error rethrown for the surface to classify. Nothing dials a partner; the stamp
// and the error are what a `PartnerNoShowError` out of `runManagedRerun` produces,
// and what its `RotationPersistError` produces for the run that rotates but cannot
// save.
vi.mock("@psi/managed/managedRunDriver", async () => {
  const { PartnerNoShowError } =
    await import("@psi/transport/waitForConnection");
  const { ManagedExchangeExpiredError } =
    await import("@psi/managed/managedExpiry");
  const rotate = await import("@psi/managed/managedRunRotate");
  const store = await import("@psi/managed/managedExchangeStore");
  const windowRuns = await import("@psi/managed/managedWindowRuns");
  return {
    runManagedExchangeInBrowser: async (config: {
      record: { id: string };
      signal?: AbortSignal;
      options?: { onDataExchangeStart?: () => void };
    }) => {
      driver.runs += 1;
      // A run that has met its partner, ended only by the page's stop.
      if (driver.cutIn !== undefined) {
        const listed = windowRuns.enterManagedWindowRun(
          config.record.id,
          new AbortController(),
        );
        try {
          listed.enterKeyExchange();
          if (driver.cutIn === "data exchange")
            config.options?.onDataExchangeStart?.();
          await new Promise<void>((resolve) => {
            config.signal?.addEventListener("abort", () => resolve());
          });
        } finally {
          listed.release();
        }
        throw new Error("the connection closed");
      }
      // A run waiting for its partner, ended only by the window's stop.
      if (driver.waitsForStop) {
        const stop = new AbortController();
        const listed = windowRuns.enterManagedWindowRun(config.record.id, stop);
        await new Promise<void>((resolve) => {
          stop.signal.addEventListener("abort", () => resolve());
        });
        try {
          listed.enterKeyExchange();
        } finally {
          listed.release();
        }
      }
      // A run the test holds open, so a surface can be driven while one is in
      // flight -- the state every hand-off and the re-invite wait out.
      if (driver.held !== undefined) await driver.held;
      const at = Date.now();
      // The handshake failed closed and the store refused the run's own
      // bookkeeping write: the record keeps whatever it held, so a condition the
      // failure would have raised is not there to answer.
      if (driver.handshakeStampFails)
        throw new Error("the handshake failed closed");
      // The lapse is read before any connection, so the run stamps no bookkeeping
      // of its own -- the record already holds the lapse.
      if (driver.lapsedAt !== undefined)
        throw new ManagedExchangeExpiredError(driver.lapsedAt);
      // A handshake that failed closed with nothing on this device to explain it:
      // the run stamps its own `auth` entry and rethrows, which is the Tier-2
      // unexplained state the confirmation gate is shown for.
      if (driver.handshakeFailsClosed) {
        await store.recordManagedExchangeLastRun(
          config.record.id,
          rotate.failedRun(at, "failed", "auth"),
          at,
        );
        throw new Error("the handshake failed closed");
      }
      if (driver.runs === driver.persistFailsOnRun) {
        await store.recordManagedExchangeLastRun(
          config.record.id,
          rotate.storageFailureRun(at),
          at,
        );
        throw new rotate.RotationPersistError(
          at,
          new Error("the write failed"),
        );
      }
      await store.recordManagedExchangeLastRun(
        config.record.id,
        rotate.missedRun(at),
        at,
      );
      throw new PartnerNoShowError("timed out waiting for the other party");
    },
  };
});

function newExchange(
  overrides: Partial<NewManagedExchange> = {},
): NewManagedExchange {
  return {
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms,
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    ...overrides,
  };
}

/** A folder the run surface accepts as this exchange's working folder, so the
 * run button is live without a picker gesture the runner cannot make. */
async function workingFolder(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return await root.getDirectoryHandle("managed-folder", { create: true });
}

/** A weekly schedule whose next window is a day away. */
function weeklySchedule(): ManagedExchangeSchedule {
  const anchor = new Date(Date.now() + 86_400_000).toISOString();
  return {
    anchor,
    intervalDays: 7,
    windowSeconds: 10_800,
    nextWindow: anchor,
    consecutiveMisses: 0,
  };
}

/** Write `value` into the record store past the write path's validation, as an
 * earlier build left it. */
async function putStored(value: unknown): Promise<void> {
  const db = await openManagedExchangeDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(
        MANAGED_EXCHANGE_STORE_NAME,
        "readwrite",
      );
      transaction.objectStore(MANAGED_EXCHANGE_STORE_NAME).put(value);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

const app = createAppMount();

/** Save an exchange with the standing persist failure an earlier run recorded,
 * mount its run surface, and press Run -- leaving the stubbed run to stamp its
 * no-show and fail into the surface's classification. Returns the record's id. */
async function runUntilItNoShows(): Promise<string> {
  const created = await createManagedExchange(
    newExchange({ workingDirectoryHandle: await workingFolder() }),
  );
  await recordManagedExchangeLastRun(
    created.id,
    failedRun(Date.now() - 60_000, "failed", "storage"),
    Date.now() - 60_000,
  );
  app.render(createElement(ManagedRunSurface, { id: created.id }));
  const runButton = page.getByRole("button", { name: "Run exchange" });
  await expect.element(runButton).toBeEnabled();
  await runButton.click();
  return created.id;
}

beforeEach(async () => {
  driver.runs = 0;
  driver.persistFailsOnRun = undefined;
  driver.lapsedAt = undefined;
  driver.handshakeFailsClosed = false;
  driver.handshakeStampFails = false;
  driver.held = undefined;
  driver.waitsForStop = false;
  driver.cutIn = undefined;
  clearWrite.fails = false;
  clearWrite.held = undefined;
  scheduleWrite.fails = false;
  scheduleWrite.held = undefined;
  await clearManagedExchanges();
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  await clearManagedExchanges();
});

describe("a live no-show is read against the evidence standing at launch", () => {
  test("a standing persist failure outranks the no-show and offers re-invite", async () => {
    expectConsole(
      "error",
      "PartnerNoShowError: timed out waiting for the other party",
    );
    const id = await runUntilItNoShows();

    // The standing alert shows before the run, so the wait is on the run
    // alert's own message.
    await expect
      .element(page.getByText(/^A run could not save its new secret/))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("This exchange may need a fresh invitation", {
          exact: true,
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Create a fresh invitation" }))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain(
      "Your partner did not arrive",
    );
    expect(app.container.textContent).not.toContain(
      "Agree on a time with your partner and run it again",
    );

    // The stamp really did land and really did erase the kind: without this the
    // assertions above would pass against a run that never wrote its bookkeeping.
    // It is also where the guarantee stops -- the stored record a later visit
    // reads holds the no-show alone, so the list line and the run history name
    // that rather than the persist failure standing behind it.
    const stored = await getManagedExchange(id);
    expect(stored?.lastRun?.outcome).toBe("missed");
    expect(stored?.lastRun?.failureKind).toBeUndefined();
  });

  test("a persist failure earlier in this visit outranks a later run's no-show", async () => {
    expectConsole(
      "error",
      "PartnerNoShowError: timed out waiting for the other party",
      "RotationPersistError: failed to persist the rotated shared secret",
    );
    // Two runs in one mounted visit, which the run control allows: the first
    // rotates and cannot save, the second meets the no-show that a pair left on
    // different secrets produces every time. Nothing is seeded, so the only
    // standing evidence the second run can be read against is what the first run
    // itself wrote -- which a surface weighing its mount-time record never sees.
    driver.persistFailsOnRun = 1;
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: await workingFolder() }),
    );
    app.render(createElement(ManagedRunSurface, { id: created.id }));
    const runButton = page.getByRole("button", { name: "Run exchange" });
    await expect.element(runButton).toBeEnabled();

    await runButton.click();
    await expect
      .element(
        page.getByText("This exchange may need a fresh invitation", {
          exact: true,
        }),
      )
      .toBeInTheDocument();
    await expect.element(runButton).toBeEnabled();

    await runButton.click();
    await vi.waitFor(() => {
      expect(driver.runs).toBe(2);
    });
    // The run control is disabled for the length of a run, so its return to
    // enabled is the second run's classification having rendered.
    await expect.element(runButton).toBeEnabled();
    await flushPendingUpdates();

    await expect
      .element(page.getByText(/^A run could not save its new secret/))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Create a fresh invitation" }))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain(
      "Your partner did not arrive",
    );
    expect(app.container.textContent).not.toContain("nothing left this device");
    expect(app.container.textContent).not.toContain(
      "none of your records left this device",
    );

    // The second run reached the store and stamped its own no-show over the
    // storage entry: without this the assertions above would pass against the
    // first run's alert, which renders the same copy and is still on screen.
    const stored = await getManagedExchange(created.id);
    expect(stored?.lastRun?.outcome).toBe("missed");
    expect(stored?.lastRun?.failureKind).toBeUndefined();
  });
});

describe("a standing condition at the next visit", () => {
  test("survives the no-show stamp and is cleared through the gate, not by the runs after it", async () => {
    // The next visit: no live run, only what the store holds. The handshake
    // failure the first run recorded has been replaced by a no-show stamp, which
    // records no failure kind at all -- so the condition beside it is the whole of
    // what asks the operator for the confirmation.
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: await workingFolder() }),
    );
    const failedAt = Date.now() - 120_000;
    await recordManagedExchangeLastRun(
      created.id,
      failedRun(failedAt, "failed", "auth"),
      failedAt,
    );
    const missedAt = Date.now() - 60_000;
    await recordManagedExchangeLastRun(
      created.id,
      missedRun(missedAt),
      missedAt,
    );
    expect((await getManagedExchange(created.id))?.lastRun?.outcome).toBe(
      "missed",
    );

    app.render(createElement(ManagedRunSurface, { id: created.id }));
    await expect
      .element(
        page.getByText("A run failed and has not been explained").first(),
      )
      .toBeInTheDocument();

    const gate = page.getByRole("group", {
      name: "Did your partner confirm that it failed on their side too?",
    });
    await expect
      .element(gate)
      .toHaveAccessibleDescription(
        "Wait for your partner's reply. If you can't tell that it is really " +
          "them, or they ran this exchange from more than one place, answer no.",
      );
    const confirmed = gate.getByRole("button", {
      name: "Yes, they confirmed it",
    });
    await expect.element(confirmed).toBeInTheDocument();
    await confirmed.click();

    await vi.waitFor(async () => {
      expect((await getManagedExchange(created.id))?.standingCondition).toEqual(
        NO_STANDING_CONDITION,
      );
    });
    // The re-invite stays offered: settling the condition is not the same act as
    // re-establishing the secret it was raised over.
    await expect
      .element(page.getByRole("button", { name: "Create a fresh invitation" }))
      .toBeInTheDocument();
  });
});

describe("a cleared standing condition beside this visit's own failure", () => {
  test("keeps its re-invite after a run in the same visit no-shows", async () => {
    expectConsole(
      "error",
      "PartnerNoShowError: timed out waiting for the other party",
    );
    // Clearing the condition settles what an earlier run raised; it does not
    // re-establish the secret, so the re-invite it offers stands whatever this
    // visit's run then does. The storage condition is raised by a run two stamps
    // back, and the no-show stamp over it is the state a page reads.
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: await workingFolder() }),
    );
    const failedAt = Date.now() - 120_000;
    await recordManagedExchangeLastRun(
      created.id,
      failedRun(failedAt, "failed", "storage"),
      failedAt,
    );
    const missedAt = Date.now() - 60_000;
    await recordManagedExchangeLastRun(
      created.id,
      missedRun(missedAt),
      missedAt,
    );

    app.render(createElement(ManagedRunSurface, { id: created.id }));
    const clear = page.getByRole("button", {
      name: STANDING_CONDITION_CLEAR_LABEL,
    });
    await expect.element(clear).toBeInTheDocument();
    await clear.click();
    await vi.waitFor(async () => {
      expect((await getManagedExchange(created.id))?.standingCondition).toEqual(
        NO_STANDING_CONDITION,
      );
    });
    // The section has settled: its acknowledge control is spent and gone, and the
    // re-invite below it is what the section now holds on its own.
    await expect.element(clear).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Create a fresh invitation" }))
      .toBeInTheDocument();

    const runButton = page.getByRole("button", { name: "Run exchange" });
    await expect.element(runButton).toBeEnabled();
    await runButton.click();
    await expect
      .element(page.getByText("Your partner did not arrive", { exact: true }))
      .toBeInTheDocument();
    await flushPendingUpdates();

    await expect
      .element(page.getByRole("button", { name: "Create a fresh invitation" }))
      .toBeInTheDocument();
    // The live state really is the benign no-show, whose own recovery is nothing
    // at all: without this the assertion above would pass against a failure that
    // offers the re-invite itself.
    expect(app.container.textContent).toContain(
      "Agree on a time with your partner and run it again",
    );
  });
});

describe("the suspected-compromise answer", () => {
  /** Save a scheduled exchange whose handshake failed two minutes ago. */
  async function failedScheduledExchange(): Promise<ManagedExchangeRecord> {
    const created = await createManagedExchange(
      newExchange({
        workingDirectoryHandle: await workingFolder(),
        schedule: weeklySchedule(),
      }),
    );
    const failedAt = Date.now() - 120_000;
    return await recordManagedExchangeLastRun(
      created.id,
      failedRun(failedAt, "failed", "auth"),
      failedAt,
    );
  }

  const suspectCompromise = () =>
    page.getByRole("button", { name: "No, or I'm not sure" });
  const confirmed = () =>
    page.getByRole("button", { name: "Yes, they confirmed it" });
  const scheduleBox = () =>
    page.getByRole("checkbox", {
      name: "Run this exchange on an agreed schedule",
    });

  test("turns the schedule off, says so, shows the advice, and still takes an invitation", async () => {
    const failed = await failedScheduledExchange();
    app.render(createElement(ManagedRunSurface, { id: failed.id }));
    await openSections("Change the schedule", "Configuration");
    await expect.element(scheduleBox()).toBeChecked();
    expect(app.container.textContent).not.toContain(SCHEDULE_OFF_NOTE);

    await suspectCompromise().click();
    await expect
      .element(page.getByText(COMPROMISE_RESPONSE_TITLE).first())
      .toBeInTheDocument();
    await expect
      .element(page.getByText(SCHEDULE_OFF_NOTE).first())
      .toBeInTheDocument();
    expect(
      page.getByText(SCHEDULE_OFF_NOTE, { exact: true }).elements(),
    ).toHaveLength(1);
    expect(app.container.textContent).toContain(COMPROMISE_RESPONSE_MESSAGE);
    await expect.element(scheduleBox()).not.toBeChecked();
    // No run of this window was under way.
    expect(app.container.textContent).not.toContain(
      COMPROMISE_RUN_STOPPED_NOTE,
    );
    expect(app.container.textContent).not.toContain(
      COMPROMISE_RUN_GOES_ON_NOTE,
    );

    // The schedule is the only thing the answer changed on the record.
    const { schedule, ...rest } = failed;
    expect(schedule).toBeDefined();
    expect(await getManagedExchange(failed.id)).toEqual(rest);

    await expect
      .element(page.getByRole("button", { name: "Run exchange" }))
      .toBeEnabled();
    await page
      .getByRole("button", { name: "Create a fresh invitation" })
      .click();
    await expect
      .element(page.getByText("Send this fresh invitation"))
      .toBeInTheDocument();
    const reinvited = await getManagedExchange(failed.id);
    expect(reinvited?.sharedSecret).not.toBe(failed.sharedSecret);
    expect(reinvited?.schedule).toBeUndefined();
    // The advice stays beside the invitation it warns about.
    await expect
      .element(page.getByText(COMPROMISE_RESPONSE_TITLE).first())
      .toBeInTheDocument();
  });

  test("drops the advice once the partner's invitation is taken on the same visit", async () => {
    const connection = {
      host: "sftp.riverbend.example.gov",
      port: 22,
      path: "/exchanges/alcove",
    };
    const relayUrl = "wss://sftp-relay.riverbend.example.gov/sftp";
    const created = await createManagedExchange(
      newExchange({
        exchangeFile: composeManagedExchangeFile({
          connection: {
            channel: "sftp",
            server: {
              ...connection,
              username: "riverbend",
              hostKeyFingerprint: `SHA256:${"k".repeat(43)}`,
            },
          },
          linkageTerms: deriveAcceptedLinkageTerms(
            acceptorTerms,
            "Riverbend Clinic",
          ),
        }),
        side: "acceptor",
        sftpRelayUrl: relayUrl,
      }),
    );
    const failedAt = Date.now() - 120_000;
    await recordManagedExchangeLastRun(
      created.id,
      failedRun(failedAt, "failed", "auth"),
      failedAt,
    );
    const secret = generateSharedSecret();
    const invitation = await encodeInvitation({
      version: "2",
      linkageTerms: acceptorTerms,
      sharedSecret: secret,
      expires: new Date(Date.now() + 3_600_000).toISOString(),
      connectionEndpoint: { channel: "sftp", ...connection, relayUrl },
    });

    app.render(createElement(ManagedRunSurface, { id: created.id }));
    await suspectCompromise().click();
    await expect
      .element(page.getByText(COMPROMISE_RESPONSE_TITLE).first())
      .toBeInTheDocument();
    await page.getByLabelText("Invitation link or text").fill(invitation);
    await page.getByRole("button", { name: "Use this invitation" }).click();

    await expect.element(page.getByText("Invitation used")).toBeInTheDocument();
    await expect
      .element(page.getByText(COMPROMISE_RESPONSE_TITLE).first())
      .not.toBeInTheDocument();
    expect((await getManagedExchange(created.id))?.sharedSecret).toBe(secret);
  });

  test("at a live failure's gate, leaves the partner's confirmation on offer", async () => {
    expectConsole("error", "Error: the handshake failed closed");
    driver.handshakeFailsClosed = true;
    const created = await createManagedExchange(
      newExchange({
        workingDirectoryHandle: await workingFolder(),
        schedule: weeklySchedule(),
      }),
    );
    app.render(createElement(ManagedRunSurface, { id: created.id }));
    const runButton = page.getByRole("button", { name: "Run exchange" });
    await expect.element(runButton).toBeEnabled();
    await runButton.click();
    await suspectCompromise().click();
    await expect
      .element(page.getByText(SCHEDULE_OFF_NOTE).first())
      .toBeInTheDocument();
    expect((await getManagedExchange(created.id))?.schedule).toBeUndefined();

    await expect.element(confirmed()).toBeEnabled();
    await confirmed().click();
    await expect
      .element(page.getByText("Send this fresh invitation"))
      .toBeInTheDocument();
    expect(
      page.getByText(COMPROMISE_RESPONSE_TITLE).first().elements(),
    ).toHaveLength(0);
  });

  test("at the next visit, states the schedule is off beside the failure it was given over", async () => {
    const failed = await failedScheduledExchange();
    app.render(createElement(ManagedRunSurface, { id: failed.id }));
    await suspectCompromise().click();
    await expect
      .element(page.getByText(SCHEDULE_OFF_NOTE).first())
      .toBeInTheDocument();
    await flushPendingUpdates();
    app.unmount();

    app.render(createElement(ManagedRunSurface, { id: failed.id }));
    await expect
      .element(
        page.getByText("A run failed and has not been explained").first(),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText(SCHEDULE_OFF_NOTE).first())
      .toBeInTheDocument();
    await expect.element(suspectCompromise()).toBeEnabled();
    await expect.element(confirmed()).toBeEnabled();
  });

  test("holds both legs of the gate until its write resolves", async () => {
    let release: () => void = () => undefined;
    scheduleWrite.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const failed = await failedScheduledExchange();
    app.render(createElement(ManagedRunSurface, { id: failed.id }));
    await suspectCompromise().click();

    await expect.element(suspectCompromise()).toBeDisabled();
    await expect.element(confirmed()).toBeDisabled();
    // Nothing says the schedule is off, or still on, before the write settles.
    expect(app.container.textContent).not.toContain(SCHEDULE_OFF_NOTE);
    expect(app.container.textContent).not.toContain(SCHEDULE_STILL_ON_TITLE);

    release();
    await expect
      .element(page.getByText(SCHEDULE_OFF_NOTE).first())
      .toBeInTheDocument();
    await expect.element(confirmed()).toBeEnabled();
  });

  test("says the schedule is still on where the write failed, and can be given again", async () => {
    expectConsole("error", "Error: the write failed");
    scheduleWrite.fails = true;
    const failed = await failedScheduledExchange();
    app.render(createElement(ManagedRunSurface, { id: failed.id }));
    await suspectCompromise().click();

    await expect
      .element(page.getByText(SCHEDULE_STILL_ON_TITLE).first())
      .toBeInTheDocument();
    expect(app.container.textContent).toContain(COMPROMISE_RESPONSE_MESSAGE);
    expect(app.container.textContent).not.toContain(SCHEDULE_OFF_NOTE);
    expect((await getManagedExchange(failed.id))?.schedule).toEqual(
      failed.schedule,
    );

    scheduleWrite.fails = false;
    await suspectCompromise().click();
    await expect
      .element(page.getByText(SCHEDULE_OFF_NOTE).first())
      .toBeInTheDocument();
    expect(
      page.getByText(SCHEDULE_STILL_ON_TITLE).first().elements(),
    ).toHaveLength(0);
    expect((await getManagedExchange(failed.id))?.schedule).toBeUndefined();
  });

  /** A run of this window holding the lock, listed as the run path lists it,
   * past the start of its key exchange where `met`. It ends on a stop or on
   * `end`. */
  async function runInThisWindow(id: string, met: boolean) {
    const stop = new AbortController();
    let end: () => void = () => undefined;
    const ended = new Promise<void>((resolve) => {
      end = resolve;
      stop.signal.addEventListener("abort", () => resolve());
    });
    let granted: () => void = () => undefined;
    const holding = new Promise<void>((resolve) => {
      granted = resolve;
    });
    const settled = withManagedExchangeLock(id, async () => {
      const listed = enterManagedWindowRun(id, stop);
      if (met) listed.enterKeyExchange();
      granted();
      try {
        await ended;
      } finally {
        listed.release();
      }
    });
    await holding;
    return { stop, end, settled };
  }

  test("stops this window's run waiting for its partner, says so, and stores only the schedule", async () => {
    const failed = await failedScheduledExchange();
    app.render(createElement(ManagedRunSurface, { id: failed.id }));
    await expect.element(suspectCompromise()).toBeEnabled();
    const waiting = await runInThisWindow(failed.id, false);

    await suspectCompromise().click();
    await waiting.settled;
    expect(waiting.stop.signal.aborted).toBe(true);
    await expect
      .element(page.getByText(COMPROMISE_RUN_STOPPED_NOTE).first())
      .toBeInTheDocument();
    await expect
      .element(page.getByText(SCHEDULE_OFF_NOTE).first())
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain(
      COMPROMISE_RUN_GOES_ON_NOTE,
    );
    const { schedule: _schedule, ...rest } = failed;
    expect(await getManagedExchange(failed.id)).toEqual(rest);
  });

  test("leaves a run that has met the partner going, and says so until it ends", async () => {
    const failed = await failedScheduledExchange();
    app.render(createElement(ManagedRunSurface, { id: failed.id }));
    await expect.element(suspectCompromise()).toBeEnabled();
    const exchanging = await runInThisWindow(failed.id, true);
    try {
      await suspectCompromise().click();
      await expect
        .element(page.getByText(COMPROMISE_RUN_GOES_ON_NOTE).first())
        .toBeInTheDocument();
      await expect
        .element(page.getByText(SCHEDULE_OFF_NOTE).first())
        .toBeInTheDocument();
      expect(exchanging.stop.signal.aborted).toBe(false);
      expect(app.container.textContent).not.toContain(
        COMPROMISE_RUN_STOPPED_NOTE,
      );
      const { schedule: _schedule, ...rest } = failed;
      expect(await getManagedExchange(failed.id)).toEqual(rest);
    } finally {
      exchanging.end();
      await exchanging.settled;
    }
    await expect
      .element(page.getByText(COMPROMISE_RUN_GOES_ON_NOTE).first())
      .not.toBeInTheDocument();
    await expect
      .element(page.getByText(COMPROMISE_RESPONSE_TITLE).first())
      .toBeInTheDocument();
  });

  test("stops the run this page started, without advice to run it again", async () => {
    driver.waitsForStop = true;
    const failed = await failedScheduledExchange();
    app.render(createElement(ManagedRunSurface, { id: failed.id }));
    const runButton = page.getByRole("button", { name: "Run exchange" });
    await expect.element(runButton).toBeEnabled();
    await runButton.click();
    await vi.waitFor(() => {
      expect(managedWindowRunStage(failed.id)).toBe("waiting");
    });

    await suspectCompromise().click();
    await expect
      .element(page.getByText(COMPROMISE_RUN_STOPPED_NOTE).first())
      .toBeInTheDocument();
    // The run control returns once the stopped run has unwound.
    await expect.element(runButton).toBeEnabled();
    await flushPendingUpdates();
    expect(app.container.textContent).not.toContain("This run was stopped");
    expect(app.container.textContent).not.toContain(
      COMPROMISE_RUN_GOES_ON_NOTE,
    );
    expect((await getManagedExchange(failed.id))?.schedule).toBeUndefined();
  });

  /** Run from the page to where `driver.cutIn` says, answer, then stop it. */
  async function stopAfterTheAnswer(
    cutIn: NonNullable<typeof driver.cutIn>,
  ): Promise<void> {
    driver.cutIn = cutIn;
    const failed = await failedScheduledExchange();
    app.render(createElement(ManagedRunSurface, { id: failed.id }));
    const runButton = page.getByRole("button", { name: "Run exchange" });
    await expect.element(runButton).toBeEnabled();
    await runButton.click();
    await vi.waitFor(() => {
      expect(managedWindowRunStage(failed.id)).toBe("exchanging");
    });
    await suspectCompromise().click();
    await expect
      .element(page.getByText(COMPROMISE_RUN_GOES_ON_NOTE).first())
      .toBeInTheDocument();

    await page.getByRole("button", { name: "Stop this run" }).click();
    await expect.element(runButton).toBeEnabled();
    await flushPendingUpdates();
    await expect
      .element(page.getByText(COMPROMISE_RESPONSE_TITLE).first())
      .toBeInTheDocument();
  }

  const stopSpoken = () => page.getByTestId("stop-announcement");

  test("given while a run exchanges, leaves a later stop to show and speak what may have been sent", async () => {
    await stopAfterTheAnswer("data exchange");

    await expect
      .element(page.getByText("You stopped this run", { exact: true }))
      .toBeInTheDocument();
    await expect
      .element(stopSpoken())
      .toHaveTextContent(
        "You stopped this run. Your partner's run ends too. Some of your columns may have been sent. Check the accounting of disclosures.",
      );
  });

  test("given during the key exchange, keeps the advice of a later stop to run it again off the page", async () => {
    await stopAfterTheAnswer("key exchange");

    expect(app.container.textContent).not.toContain("This run was stopped");
    expect(app.container.textContent).not.toContain("Run it again");
    await new Promise((resolve) =>
      setTimeout(resolve, 2 * AFTER_OTHER_LINES_MS),
    );
    expect(stopSpoken().element().textContent).toBe("");
  });

  test("a record an earlier build put on hold opens with its schedule off and every act on offer", async () => {
    const failed = await failedScheduledExchange();
    await putStored({
      ...failed,
      standingCondition: {
        ...failed.standingCondition,
        response: { kind: "compromise", at: new Date().toISOString() },
      },
    });
    app.render(createElement(ManagedRunSurface, { id: failed.id }));

    await expect
      .element(page.getByText(SCHEDULE_OFF_NOTE).first())
      .toBeInTheDocument();
    await openSections("Set up a schedule", "Configuration");
    await expect.element(scheduleBox()).not.toBeChecked();
    await expect.element(confirmed()).toBeEnabled();
    await expect
      .element(page.getByRole("button", { name: "Run exchange" }))
      .toBeEnabled();
    await expect
      .element(page.getByRole("button", { name: "Create a fresh invitation" }))
      .toBeEnabled();
  });
});

describe("a clear-and-acknowledge write still in flight", () => {
  test("holds both legs of the gate until it resolves", async () => {
    // The two outcomes are one answer over the same evidence. The gate stays on
    // screen while the confirming leg's write runs, so a second click on the other
    // leg would answer again over a condition that is about to be cleared.
    let release: () => void = () => undefined;
    clearWrite.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: await workingFolder() }),
    );
    const failedAt = Date.now() - 120_000;
    await recordManagedExchangeLastRun(
      created.id,
      failedRun(failedAt, "failed", "auth"),
      failedAt,
    );

    app.render(createElement(ManagedRunSurface, { id: created.id }));
    const confirmed = page.getByRole("button", {
      name: "Yes, they confirmed it",
    });
    const suspectCompromise = page.getByRole("button", {
      name: "No, or I'm not sure",
    });
    await expect.element(confirmed).toBeEnabled();
    await expect.element(suspectCompromise).toBeEnabled();
    await confirmed.click();

    await expect.element(confirmed).toBeDisabled();
    await expect.element(suspectCompromise).toBeDisabled();

    release();
    await vi.waitFor(async () => {
      expect((await getManagedExchange(created.id))?.standingCondition).toEqual(
        NO_STANDING_CONDITION,
      );
    });
    await flushPendingUpdates();
    // The answer the operator gave is the one that stands.
    expect(
      page.getByText(COMPROMISE_RESPONSE_TITLE).first().elements(),
    ).toHaveLength(0);
  });

  test("holds the short clear control on the acknowledge tier", async () => {
    // The same hazard on the tier whose clearance is one button: the write is the
    // same, and a second click must not reach it.
    let release: () => void = () => undefined;
    clearWrite.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: await workingFolder() }),
    );
    const failedAt = Date.now() - 120_000;
    await recordManagedExchangeLastRun(
      created.id,
      failedRun(failedAt, "failed", "storage"),
      failedAt,
    );

    app.render(createElement(ManagedRunSurface, { id: created.id }));
    const clear = page.getByRole("button", {
      name: STANDING_CONDITION_CLEAR_LABEL,
    });
    await expect.element(clear).toBeEnabled();
    await clear.click();

    await expect.element(clear).toBeDisabled();

    release();
    await vi.waitFor(async () => {
      expect((await getManagedExchange(created.id))?.standingCondition).toEqual(
        NO_STANDING_CONDITION,
      );
    });
  });
});

describe("a clear-and-acknowledge write that rejects", () => {
  test("states what happened on the gate's confirming leg, not only the short control", async () => {
    expectConsole("error", "Error: the write failed");
    // The confirming option takes the same store write the acknowledge control does.
    // When it rejects, the condition stays raised -- so the operator has to be told,
    // or the click reads as having settled something it did not.
    clearWrite.fails = true;
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: await workingFolder() }),
    );
    const failedAt = Date.now() - 120_000;
    await recordManagedExchangeLastRun(
      created.id,
      failedRun(failedAt, "failed", "auth"),
      failedAt,
    );

    app.render(createElement(ManagedRunSurface, { id: created.id }));
    const confirmed = page.getByRole("button", {
      name: "Yes, they confirmed it",
    });
    await expect.element(confirmed).toBeInTheDocument();
    await confirmed.click();

    await expect
      .element(page.getByText("Could not clear this").first())
      .toBeInTheDocument();
    expect(app.container.textContent).toContain(
      "The warning on this exchange was not cleared. Try again.",
    );
    // The condition really is still raised, and the gate is still there to retry on.
    expect(
      (await getManagedExchange(created.id))?.standingCondition,
    ).not.toEqual(NO_STANDING_CONDITION);
    await expect.element(confirmed).toBeInTheDocument();
  });
});

describe("a clear of a condition another run has since replaced", () => {
  test("clears nothing and asks about the one on file", async () => {
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: await workingFolder() }),
    );
    const firstAt = Date.now() - 120_000;
    await recordManagedExchangeLastRun(
      created.id,
      failedRun(firstAt, "failed", "partner-storage"),
      firstAt,
    );
    app.render(createElement(ManagedRunSurface, { id: created.id }));
    const clear = page.getByRole("button", {
      name: STANDING_CONDITION_CLEAR_LABEL,
    });
    await expect.element(clear).toBeEnabled();

    // A failed handshake stored behind the page, which is not told of it.
    const secondAt = Date.now() - 60_000;
    const replaced = await recordManagedExchangeLastRun(
      created.id,
      failedRun(secondAt, "failed", "auth"),
      secondAt,
    );
    await clear.click();

    await expect
      .element(page.getByRole("button", { name: "Yes, they confirmed it" }))
      .toBeInTheDocument();
    await flushPendingUpdates();
    await expect
      .element(
        page.getByText("A run failed and has not been explained").first(),
      )
      .toBeInTheDocument();
    expect(clear.query()).toBeNull();
    expect(
      page.getByRole("button", { name: "Create a fresh invitation" }).query(),
    ).toBeNull();
    expect(page.getByText("Could not clear this").query()).toBeNull();
    expect((await getManagedExchange(created.id))?.standingCondition).toEqual(
      replaced.standingCondition,
    );
  });
});

describe("a standing condition beside a live failure of another tier", () => {
  test("leaves the re-invite to the live failure rather than offering a second", async () => {
    expectConsole(
      "error",
      "ManagedExchangeExpiredError: managed exchange shared secret has expired; re-invite to run again",
    );
    // A lapsed bound over a standing persist failure: two states, one recovery
    // between them -- a single fresh invitation minted from this record. The
    // condition keeps its own words and its clearance; the offer is the live
    // failure's, so the operator has one button to press rather than two
    // identical ones whose failed mint would alert twice.
    driver.lapsedAt = "2026-07-01T00:00:00.000Z";
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: await workingFolder() }),
    );
    const failedAt = Date.now() - 60_000;
    await recordManagedExchangeLastRun(
      created.id,
      failedRun(failedAt, "failed", "storage"),
      failedAt,
    );

    app.render(createElement(ManagedRunSurface, { id: created.id }));
    const runButton = page.getByRole("button", { name: "Run exchange" });
    await expect.element(runButton).toBeEnabled();
    await runButton.click();
    await expect
      .element(
        page
          .getByLabelText("This exchange needs a fresh invitation")
          .getByText("The shared secret expired"),
      )
      .toBeInTheDocument();
    await flushPendingUpdates();

    await expect
      .element(
        page
          .getByText("A run could not save this exchange's new secret")
          .first(),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("button", { name: STANDING_CONDITION_CLEAR_LABEL }),
      )
      .toBeInTheDocument();
    expect(
      page
        .getByRole("button", { name: "Create a fresh invitation" })
        .elements(),
    ).toHaveLength(1);
  });
});

describe("a secret that expired with the page open, beside an unexplained failure", () => {
  test.each(["Yes, they confirmed it", "No, or I'm not sure"])(
    "offers one re-invite, once the question is answered: %s",
    async (answer) => {
      expectConsole(
        "error",
        "ManagedExchangeExpiredError: managed exchange shared secret has expired; re-invite to run again",
      );
      driver.lapsedAt = "2026-07-01T00:00:00.000Z";
      const created = await createManagedExchange(
        newExchange({ workingDirectoryHandle: await workingFolder() }),
      );
      const failedAt = Date.now() - 60_000;
      await recordManagedExchangeLastRun(
        created.id,
        failedRun(failedAt, "failed", "auth"),
        failedAt,
      );
      app.render(createElement(ManagedRunSurface, { id: created.id }));
      const runButton = page.getByRole("button", { name: "Run exchange" });
      await expect.element(runButton).toBeEnabled();
      await runButton.click();
      await expect
        .element(
          page
            .getByLabelText("The shared secret has expired")
            .getByText("Its expiry date is not on file."),
        )
        .toBeInTheDocument();
      await flushPendingUpdates();
      const mint = page.getByRole("button", {
        name: "Create a fresh invitation",
      });
      expect(mint.elements()).toHaveLength(0);
      const step = page.getByText("to run this exchange again", {
        exact: false,
      });
      expect(step.query()).toBeNull();
      await expect.element(runButton).toBeInTheDocument();
      // The stop is spoken as it is shown, without the step.
      const spoken = page.getByTestId("stop-announcement");
      await expect
        .element(spoken, { timeout: AFTER_OTHER_LINES_MS + 2_000 })
        .toMatchTextContent(
          "The shared secret has expired. Its expiry date is not on file.",
        );

      await page.getByRole("button", { name: answer }).click();
      await expect.element(mint).toBeInTheDocument();
      await flushPendingUpdates();
      expect(mint.elements()).toHaveLength(1);
      await expect.element(step.first()).toBeInTheDocument();
      await expect
        .element(page.getByLabelText("This exchange needs a fresh invitation"))
        .toBeInTheDocument();
      await expect.element(runButton).toBeInTheDocument();
    },
  );
});

describe("a failed handshake after a condition was cleared on the same visit", () => {
  test.each([
    {
      next: "a no-show",
      logged: "PartnerNoShowError: timed out waiting for the other party",
      fail: () => undefined,
      shown: "Your partner did not arrive",
      answered: "Your partner did not arrive",
    },
    {
      next: "an expired secret",
      logged:
        "ManagedExchangeExpiredError: managed exchange shared secret has expired; re-invite to run again",
      fail: () => {
        driver.lapsedAt = "2026-07-01T00:00:00.000Z";
      },
      shown: "The shared secret has expired",
      answered: "This exchange needs a fresh invitation",
    },
    {
      next: "a failure to save the secret",
      logged:
        "RotationPersistError: failed to persist the rotated shared secret",
      fail: () => {
        driver.persistFailsOnRun = 2;
      },
      shown: "This exchange may need a fresh invitation",
      answered: "This exchange may need a fresh invitation",
    },
  ])(
    "is still asked about once $next follows it",
    async ({ logged, fail, shown, answered }) => {
      expectConsole("error", "Error: the handshake failed closed", logged);
      const created = await createManagedExchange(
        newExchange({ workingDirectoryHandle: await workingFolder() }),
      );
      const failedAt = Date.now() - 120_000;
      await recordManagedExchangeLastRun(
        created.id,
        failedRun(failedAt, "failed", "auth"),
        failedAt,
      );
      const standing = async () =>
        (await getManagedExchange(created.id))?.standingCondition;
      const question = page.getByRole("group", {
        name: "Did your partner confirm that it failed on their side too?",
      });
      const confirmed = page.getByRole("button", {
        name: "Yes, they confirmed it",
      });
      const mint = page.getByRole("button", {
        name: "Create a fresh invitation",
      });
      const runButton = page.getByRole("button", { name: "Run exchange" });

      app.render(createElement(ManagedRunSurface, { id: created.id }));
      await confirmed.click();
      await expect.element(mint).toBeInTheDocument();
      expect(question.query()).toBeNull();
      expect(await standing()).toEqual(NO_STANDING_CONDITION);

      driver.handshakeFailsClosed = true;
      await runButton.click();
      await expect.element(question).toBeInTheDocument();
      await expect.element(runButton).toBeEnabled();
      await flushPendingUpdates();
      expect(question.elements()).toHaveLength(1);
      expect(mint.elements()).toHaveLength(0);
      const raised = await standing();
      expect(raised?.kind).toBe("auth");

      driver.handshakeFailsClosed = false;
      fail();
      await runButton.click();
      await expect.element(page.getByLabelText(shown)).toBeInTheDocument();
      await expect.element(runButton).toBeEnabled();
      await flushPendingUpdates();
      expect(await standing()).toEqual(raised);
      expect(question.elements()).toHaveLength(1);
      expect(mint.elements()).toHaveLength(0);

      await confirmed.click();
      await expect.element(mint).toBeInTheDocument();
      await flushPendingUpdates();
      expect(mint.elements()).toHaveLength(1);
      expect(question.query()).toBeNull();
      expect(await standing()).toEqual(NO_STANDING_CONDITION);
      await expect.element(page.getByLabelText(answered)).toBeInTheDocument();
    },
  );
});

describe("a re-invite control while a run is in flight", () => {
  test("both wait the run out and come back when it ends", async () => {
    expectConsole(
      "error",
      "PartnerNoShowError: timed out waiting for the other party",
    );
    // A re-invite replaces the secret the run in progress is connecting on, so
    // neither control is live for the length of it -- and both return whatever the
    // run turned out to be.
    let release: () => void = () => undefined;
    driver.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: await workingFolder() }),
    );
    const failedAt = Date.now() - 120_000;
    await recordManagedExchangeLastRun(
      created.id,
      failedRun(failedAt, "failed", "storage"),
      failedAt,
    );

    app.render(createElement(ManagedRunSurface, { id: created.id }));
    await openSections("Configuration");
    const recovery = page.getByRole("button", {
      name: "Create a fresh invitation",
    });
    const terms = recovery.nth(1);
    await expect.element(recovery.first()).toBeEnabled();
    await expect.element(terms).toBeEnabled();

    const runButton = page.getByRole("button", { name: "Run exchange" });
    await runButton.click();
    await expect.element(recovery.first()).toBeDisabled();
    await expect.element(terms).toBeDisabled();
    // This page's own run, with no stop on offer once it is past waiting.
    expect(app.container.textContent).toContain(
      REINVITE_HELD_BY_RUN_TEXT["here-exchanging"],
    );
    expect(app.container.textContent).not.toContain(
      STOP_RUN_AND_REINVITE_LABEL,
    );

    release();
    // The run control is disabled for the length of a run, so its return to
    // enabled is the run's classification having rendered.
    await expect.element(runButton).toBeEnabled();
    await flushPendingUpdates();

    await expect.element(recovery.first()).toBeEnabled();
    await expect.element(terms).toBeEnabled();
    expect(app.container.textContent).not.toContain(
      REINVITE_HELD_BY_RUN_TEXT["here-exchanging"],
    );
  });

  test("a run taken since the last reading is caught at the click", async () => {
    // The reading behind the controls is a poll, so a run can take the lock while a
    // button is still enabled from the last reading. The handler's re-read at the
    // click catches that run and names it, ahead of the write's own refusal.
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: await workingFolder() }),
    );
    const failedAt = Date.now() - 120_000;
    await recordManagedExchangeLastRun(
      created.id,
      failedRun(failedAt, "failed", "storage"),
      failedAt,
    );
    const secretBefore = (await getManagedExchange(created.id))?.sharedSecret;
    let restorePoll: (() => void) | undefined;
    let release: (() => void) | undefined;
    try {
      app.render(createElement(ManagedRunSurface, { id: created.id }));
      const recovery = page.getByRole("button", {
        name: "Create a fresh invitation",
      });
      await expect.element(recovery).toBeEnabled();

      restorePoll = stalePollUntilClick(created.id);
      release = await holdRunLockElsewhere(created.id);
      // Still enabled: the poll's readings do not see this run, which is the state
      // the click-time re-read exists for.
      await expect.element(recovery).toBeEnabled();
      await recovery.click();

      // Nothing minted, and the run is named as the reason rather than the operator
      // being left with a control that silently did nothing.
      expect((await getManagedExchange(created.id))?.sharedSecret).toBe(
        secretBefore,
      );
      expect(app.container.textContent).toContain(
        REINVITE_HELD_BY_RUN_TEXT.elsewhere,
      );

      release();
      release = undefined;
      // The control is intact once the run releases: the withheld click consumed
      // nothing.
      await expect.element(recovery).toBeEnabled();
      await recovery.click();
      await vi.waitFor(async () => {
        expect((await getManagedExchange(created.id))?.sharedSecret).not.toBe(
          secretBefore,
        );
      });
    } finally {
      release?.();
      restorePoll?.();
    }
  });

  test("a run the click's re-read never saw is refused by the mint's write", async () => {
    // The re-read is a reading, not an exclusion: a run can take the lock in the
    // moment after it. The write takes that same lock, so what stands between the
    // fresh secret and the one the run is connecting on is the write's own refusal
    // rather than any reading the page took.
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: await workingFolder() }),
    );
    const failedAt = Date.now() - 120_000;
    await recordManagedExchangeLastRun(
      created.id,
      failedRun(failedAt, "failed", "storage"),
      failedAt,
    );
    const secretBefore = (await getManagedExchange(created.id))?.sharedSecret;
    let readings: ReturnType<typeof filterLockFromReadings> | undefined;
    let release: (() => void) | undefined;
    try {
      app.render(createElement(ManagedRunSurface, { id: created.id }));
      const recovery = page.getByRole("button", {
        name: "Create a fresh invitation",
      });
      await expect.element(recovery).toBeEnabled();

      // Hidden from every reading this page takes -- the poll and the click's own
      // re-read alike -- while the run really holds the lock.
      readings = filterLockFromReadings(created.id);
      release = await holdRunLockElsewhere(created.id);
      await expect.element(recovery).toBeEnabled();
      await recovery.click();

      // Nothing minted, and the run is named as the reason rather than the operator
      // being left with a control that silently did nothing.
      await vi.waitFor(() => {
        expect(app.container.textContent).toContain(
          REINVITE_HELD_BY_RUN_TEXT.elsewhere,
        );
      });
      expect((await getManagedExchange(created.id))?.sharedSecret).toBe(
        secretBefore,
      );

      release();
      release = undefined;
      readings.restore();
      readings = undefined;
      // The refusal consumed nothing: the mint goes through once the run is over.
      await expect.element(recovery).toBeEnabled();
      await recovery.click();
      await vi.waitFor(async () => {
        expect((await getManagedExchange(created.id))?.sharedSecret).not.toBe(
          secretBefore,
        );
      });
    } finally {
      release?.();
      readings?.restore();
    }
  });

  test("a run of this window waiting for its partner is stopped, and the re-invite then lands", async () => {
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: await workingFolder() }),
    );
    const failedAt = Date.now() - 120_000;
    await recordManagedExchangeLastRun(
      created.id,
      failedRun(failedAt, "failed", "storage"),
      failedAt,
    );
    const secretBefore = (await getManagedExchange(created.id))?.sharedSecret;
    // A run of this window, holding the lock while it waits for its partner,
    // listed as the run path lists it and released as it unwinds on the stop.
    const stop = new AbortController();
    let granted!: () => void;
    const holding = new Promise<void>((resolve) => {
      granted = resolve;
    });
    const run = withManagedExchangeLock(created.id, async () => {
      const listed = enterManagedWindowRun(created.id, stop);
      granted();
      try {
        await new Promise<void>((resolve) => {
          stop.signal.addEventListener("abort", () => resolve());
        });
      } finally {
        listed.release();
      }
    });
    await holding;

    try {
      app.render(createElement(ManagedRunSurface, { id: created.id }));
      await openSections("Configuration");
      const recovery = page.getByRole("button", {
        name: "Create a fresh invitation",
      });
      const terms = recovery.nth(1);
      await expect.element(recovery.first()).toBeDisabled();
      await expect.element(terms).toBeDisabled();
      // Both re-invite controls say so and offer the stop.
      await expect
        .poll(
          () =>
            page.getByText(REINVITE_HELD_BY_RUN_TEXT["here-waiting"]).all()
              .length,
        )
        .toBe(2);

      await page
        .getByRole("button", { name: STOP_RUN_AND_REINVITE_LABEL })
        .first()
        .click();

      expect(stop.signal.aborted).toBe(true);
      await vi.waitFor(async () => {
        expect((await getManagedExchange(created.id))?.sharedSecret).not.toBe(
          secretBefore,
        );
      });
    } finally {
      stop.abort();
      await run;
    }
  });
});

describe("the fresh invitation's panel", () => {
  test("tells the operator to run the exchange by hand before the invitation expires", async () => {
    const created = await createManagedExchange(
      newExchange({ workingDirectoryHandle: await workingFolder() }),
    );
    const failedAt = Date.now() - 120_000;
    await recordManagedExchangeLastRun(
      created.id,
      failedRun(failedAt, "failed", "storage"),
      failedAt,
    );

    app.render(createElement(ManagedRunSurface, { id: created.id }));
    const recovery = page.getByRole("button", {
      name: "Create a fresh invitation",
    });
    await expect.element(recovery).toBeEnabled();
    await recovery.click();

    await expect
      .element(page.getByText("Send this fresh invitation"))
      .toBeInTheDocument();
    expect(app.container.textContent).toContain(
      "After your partner accepts, run the exchange once by hand before the invitation expires.",
    );
  });
});
