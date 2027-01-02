/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  FormatMigrationError,
  migrateOnRead,
} from "@alcove/document-schema/formatMigration";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  DISCLOSURE_ACCOUNTING_MIGRATIONS,
  DISCLOSURE_ACCOUNTING_VERSION,
  appendDisclosureRecord,
} from "@psi/disclosureAccounting";
import {
  MANAGED_EXCHANGE_STORE_NAME,
  clearManagedExchanges,
  createManagedExchange,
  getManagedExchange,
  openManagedExchangeDatabase,
  persistManagedExchangeScheduleAdvance,
  recordManagedExchangeLastRun,
  updateManagedExchangeLocalFields,
} from "@psi/managed/managedExchangeStore";
import {
  MAX_RECENT_RUNS,
  managedAllowedRelays,
  parseManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import {
  TURN_PROVIDER_KEY_ID_LABEL,
  TURN_PROVIDER_TOKEN_LABEL,
} from "@psi/transport/providerTurn";
import {
  applyManagedExchangeLocalEdits,
  localEditsFor,
} from "@psi/managed/managedRecordLocalEdits";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import { CLOUDFLARE_RELAY_NOT_CHECKED } from "@exchange/exchangeRelayCheckModel";
import { HeldRunFiles } from "@recurring/HeldRunFiles";
import { ManagedExchangeDetail } from "@recurring/ManagedExchangeDetail";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { announceScheduledRecordChange } from "@psi/managed/managedRecordChanges";
import { applyManagedExchangeLastRun } from "@psi/managed/managedRecordLastRun";

import {
  DEFAULT_RELAY_SWITCH_HELP,
  SERVER_FIELD_DESCRIPTION,
  TURN_FIELD_DESCRIPTION,
} from "@web/ExchangeConnectionSettings";
import { DEFAULT_RELAY_SWITCH_LABEL } from "@psi/transport/defaultRelaySwitch";
import { ManagedConnectionSettings } from "@recurring/ManagedConnectionSettings";

import {
  ALLOWED_RELAYS_FIELD_DESCRIPTION,
  ALLOWED_RELAYS_UNSET_SUMMARY,
  CREATED_INVITATION_ALLOWED_RELAYS_SCOPE,
  EXCHANGE_ALLOWED_RELAYS_SCOPE,
  NO_ALLOWED_RELAY_NOTE,
  NO_ALLOWED_RELAY_SUMMARY,
  allowedRelaysSummary,
} from "@psi/transport/relayRestriction";
import {
  MANAGED_LABEL_FIELD_ID,
  MANAGED_SCHEDULE_SECTION_ID,
} from "@recurring/managedSectionIds";
import {
  NO_SCHEDULE_LINE,
  SUCCEEDED_DISCLOSURE,
  SUCCEEDED_RUNS_DISCLOSURE,
} from "@recurring/managedDetailModel";
import { ALLOWED_RELAYS_GUIDE_URL } from "@exchange/userGuide";
import { MANAGED_REINVITE_FAILURE_ALERTS } from "@recurring/managedRunRecoveryModel";
import { RELAY_REGISTRATION_TITLE } from "@recurring/ManagedRelayRegistration";
import { TERMS_UPDATE_WITHHELD_TEXT } from "@recurring/managedTermsUpdateModel";
import { dateTimeLabel } from "@psi/formatting";
import { stoppedRunFailure } from "@recurring/managedRunLaunchModel";
import { termsShortfallText } from "@psi/managed/managedFailureNotice";

import {
  FILEABLE_DISCLOSURE_NOTE,
  PARTIAL_DISCLOSURE_LABEL,
  UNBUILT_DISCLOSURE_NOTE,
  UNREADABLE_DISCLOSURE_NOTE,
  disclosureEntries,
} from "@recurring/disclosureAccountingModel";

import {
  NO_PARKED_RESULTS_NOTE,
  PARKED_RESULTS_RETENTION_NOTE,
  PARKED_RESULTS_SCHEDULE_NOTE,
  PARKED_RESULTS_SCHEDULE_TITLE,
  UNAVAILABLE_PARKED_RESULTS_NOTE,
  UNREADABLE_PARKED_RESULTS_NOTE,
  parkedRowPlaces,
} from "@recurring/parkedResultsModel";
import { PARKED_RESULTS_VERSION, runResultsFileName } from "@psi/parkedResults";
import {
  UNCHANGED_INPUT_TITLE,
  partnerScheduleText,
} from "@recurring/scheduleSurfacingModel";
import {
  appendDisclosureRecordToStore,
  readDisclosureAccounting,
} from "@psi/disclosureAccountingStore";
import {
  noteMayHaveSentRun,
  noteUnfiledDisclosureRun,
  readUnfiledDisclosures,
} from "@psi/unfiledDisclosureStore";
import { PARTNER_SCHEDULE_NOT_A_SCHEDULE } from "@recurring/scheduleEntryModel";
import { UNFILED_DISCLOSURE_MIGRATIONS } from "@psi/unfiledDisclosure";
import styles from "@styles/app.module.css";
import { withManagedExchangeLock } from "@psi/managed/managedExchangeLock";

import {
  disclosureRecord,
  neighbouringRecordVersion,
} from "../utils/disclosureFixtures";
import { repeatedMisses } from "../utils/repeatedMisses";

import { clickSettled, openDisclosure } from "./collapsePanels";
import { createAppMount, flushPendingUpdates } from "./renderApp";
import { alertStatus } from "./alertStatus";
import { captureDownloads } from "./captureDownloads";
import { expectNoAccessibilityViolations } from "./accessibilityRules";
import { expectNoAxeViolations } from "./axeScan";
import { listenForStatus } from "./spokenStatus";
import { openSections } from "./savedExchangeSections";

import type {
  ManagedExchangeFailureKind,
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
  ManagedExchangeSide,
} from "@psi/managed/managedExchangeRecord";
import type {
  ManagedExchangeLocalEdits,
  ManagedExchangeLocalEditsSource,
} from "@psi/managed/managedRecordLocalEdits";
import type { ComponentProps } from "react";
import type { DisclosureAccountingRead } from "@psi/disclosureAccountingStore";
import type { FormatMigrations } from "@alcove/document-schema/formatMigration";
import type { ManagedReinviteFailureAlert } from "@recurring/managedRunRecoveryModel";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { ParkedResultsRead } from "@psi/parkedResultsStore";
import type { UnfiledDisclosureRead } from "@psi/unfiledDisclosureStore";
import type { WebRTCExchangeLocator } from "@alcove/exchange-file/exchangeFile";

// The managed exchange detail sections, rendered: the read-only configuration with
// its re-invite affordance (never an edit control over the terms), the editable
// local fields, and the accounting of disclosures (no signed-receipt claim, and a
// failed read that is never treated as "nothing was disclosed"). The stubbed Link is
// what lets the accounting's /verify link render outside a router.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

const webrtcLocator: WebRTCExchangeLocator = {
  channel: "webrtc",
  host: "signaling.example.org",
  port: 3000,
  path: "/api/",
};

function exchangeFile() {
  return composeManagedExchangeFile({
    connection: webrtcLocator,
    linkageTerms: getDefaultLinkageTerms("County Health Dept"),
  });
}

function record(
  side: ManagedExchangeSide,
  overrides: Partial<NewManagedExchange> = {},
) {
  return buildManagedExchangeRecord({
    label: "Riverbend quarterly",
    exchangeFile: exchangeFile(),
    side,
    sharedSecret: "A".repeat(43),
    ...overrides,
  });
}

type DetailProps = ComponentProps<typeof ManagedExchangeDetail>;

/** A failure's text naming each section that is closed on arrival, which opens
 * them. */
const NAMES_EVERY_SECTION =
  "Run schedule, Configuration, Change terms, Connection settings, " +
  "Local settings, Accounting of disclosures";

/** The detail sections over `record`, each open, every read settled with
 * nothing in it and every command a no-op that resolves, but for what a test
 * overrides. */
function managedDetail({
  host,
  ...props
}: Partial<Omit<DetailProps, "host">> &
  Pick<DetailProps, "record"> & {
    key?: string;
    host?: Partial<DetailProps["host"]>;
  }) {
  return createElement(ManagedExchangeDetail, {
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
    runUnderWay: false,
    shownFailures: [NAMES_EVERY_SECTION],
    ...props,
    host: {
      fileUnfiled: () => Promise.resolve(),
      dropUnrecordedRunFlag: () => undefined,
      resetAccounting: () => Promise.resolve(),
      retryAccountingRead: () => undefined,
      retryParkedResultsRead: () => undefined,
      removeMayHaveSentRun: () => Promise.resolve(true),
      clearParked: () => Promise.resolve(),
      saveLocalFields: () => Promise.resolve(props.record),
      checkingSftpServerKey: false,
      checkSftpServerKey: () => Promise.resolve({ kind: "declined" as const }),
      grantWorkingFolder: () => Promise.resolve(),
      stopUsingWorkingFolder: () => Promise.resolve(),
      runInFlight: false,
      runHolder: undefined,
      runLockRefused: () => undefined,
      reinviting: false,
      invitationTaken: () => undefined,
      ...host,
    },
  });
}

/** A save of `source` over `held` that notes the edits it makes in `saved` and
 * resolves to the edited record, as the store's write does. */
function savedOver(
  held: ManagedExchangeRecord,
  source: ManagedExchangeLocalEditsSource,
  saved: Array<ManagedExchangeLocalEdits>,
): Promise<ManagedExchangeRecord> {
  const edits = localEditsFor(source, held);
  saved.push(edits);
  return Promise.resolve(applyManagedExchangeLocalEdits(held, edits));
}

const app = createAppMount();

/** The origin-private-file-system directories a grant test made, removed after
 * it. */
const GRANTED_FOLDERS: Array<string> = [];

afterEach(app.unmount);

afterEach(async () => {
  const root = await navigator.storage.getDirectory();
  for (const name of GRANTED_FOLDERS.splice(0))
    await root.removeEntry(name, { recursive: true }).catch(() => undefined);
});

/** An origin-private-file-system directory, standing in for a granted folder:
 * the surface reads only its name and the runtime's support for handles. */
async function opfsDirectory(name: string): Promise<FileSystemDirectoryHandle> {
  GRANTED_FOLDERS.push(name);
  return (await navigator.storage.getDirectory()).getDirectoryHandle(name, {
    create: true,
  });
}

describe("managed exchange detail configuration", () => {
  test("the inviter sees read-only terms with a re-invite affordance, not an edit control", async () => {
    app.render(
      managedDetail({
        record: record("inviter"),
      }),
    );

    // The agreed identity renders read-only in the configuration view.
    await expect
      .element(page.getByText("County Health Dept"))
      .toBeInTheDocument();
    // The terms have a fast re-invite affordance (same terms, new secret), not an
    // edit control over them, and the button is labeled to what it does.
    await expect
      .element(page.getByRole("button", { name: "Create a fresh invitation" }))
      .toBeInTheDocument();
    // The inviter is told which coordination server the fresh invitation names.
    await expect
      .element(
        page.getByText(
          "The new invitation names this exchange's coordination server. " +
            "Runs with your partner stop until they accept the new invitation.",
          { exact: true },
        ),
      )
      .toBeInTheDocument();
    // The stale "change the terms" label -- which the flow could not honor -- is gone.
    expect(
      page
        .getByRole("button", { name: "Re-invite to change the terms" })
        .query(),
    ).toBeNull();
    // To change the terms the operator sets up a new exchange, linked here.
    await expect
      .element(page.getByRole("link", { name: "new exchange" }))
      .toBeInTheDocument();
    expect(page.getByRole("button", { name: "Edit terms" }).query()).toBeNull();
    expect(
      page.getByRole("button", { name: "Edit the terms" }).query(),
    ).toBeNull();
  });

  test("the acceptor is told different terms mean a new exchange, not shown a mint button", async () => {
    app.render(
      managedDetail({
        record: record("acceptor"),
        canReinvite: false,
      }),
    );

    await expect
      .element(
        page.getByText(
          "Only your partner can re-invite, and only on the same terms",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    expect(
      page.getByRole("button", { name: "Create a fresh invitation" }).query(),
    ).toBeNull();
    expect(
      page
        .getByText("The new invitation names the coordination server")
        .query(),
    ).toBeNull();
    expect(
      page.getByText("Runs with your partner stop", { exact: false }).query(),
    ).toBeNull();
  });

  test("a value list renders one entry per item, and a hostile name reaches the DOM escaped", async () => {
    // Two properties of the same surface, driven over one document. A key name may
    // include the list separator, so joined text would present one agreed term as
    // two -- the entries are their own list items instead. And a name may hold a
    // bidi override, which JSX escaping does not touch: it must arrive as an
    // escape, not as a code point that reorders the term a compliance user is
    // confirming.
    //
    // The terms name shape refuses that name at both the mint and the store's
    // own parse, so it is written into the record after it is built. The
    // component escapes the record it is handed rather than trusting what
    // produced it, and that is the property driven here.
    const separatorName = "SSN, DOB";
    const hostileName = "LN\u202eEVIL";
    const stored = record("inviter", {
      exchangeFile: composeManagedExchangeFile({
        connection: webrtcLocator,
        linkageTerms: {
          ...getDefaultLinkageTerms("County Health Dept"),
          linkageKeys: [
            { name: separatorName, elements: [{ field: "ssn" }] },
            { name: "LN", elements: [{ field: "last_name" }] },
          ],
        },
      }),
    });
    stored.exchangeFile.linkageTerms.linkageKeys[1].name = hostileName;
    app.render(
      managedDetail({
        record: stored,
      }),
    );

    await openDisclosure(/^2 matching keys$/);
    await expect
      .element(page.getByText(`"${separatorName}" (SSN)`))
      .toBeVisible();
    const entries = [...app.container.querySelectorAll("li")].map(
      (item) => item.textContent,
    );
    expect(entries).toContain(`"${separatorName}" (SSN)`);
    expect(entries).toContain('"LN\\u202eEVIL" (last name)');
    expect(app.container.textContent).not.toContain("\u202e");
  });

  test("states the settings a run uses beside the terms", async () => {
    app.render(managedDetail({ record: record("inviter") }));
    await expect.element(page.getByText("Matched on")).toBeInTheDocument();
    const labels = [...app.container.querySelectorAll("dt")].map(
      (label) => label.textContent,
    );
    expect(labels).toEqual(
      expect.arrayContaining([
        "Your partner",
        "Cleaning",
        "Duplicate matches",
        "Columns you receive",
      ]),
    );
  });

  test("a rejecting re-invite on the healthy detail surface shows the error and the button loads while pending", async () => {
    // The re-invite button lives on the healthy detail surface, where no failure
    // branch renders -- so its in-flight and failed state must be visible here, not
    // only under the run surface's failure recovery. The surface owns the reinviting/
    // reinviteFailure state; this drives them through the props exactly as it does.
    let reject: (reason: Error) => void = () => undefined;
    const promise = new Promise<void>((_resolve, rejectFn) => {
      reject = rejectFn;
    });
    let reinviting = false;
    let reinviteFailure: ManagedReinviteFailureAlert | undefined;

    function render() {
      app.render(
        managedDetail({
          record: record("inviter"),
          onReinviteToChangeTerms: () => {
            reinviting = true;
            reinviteFailure = undefined;
            render();
            void promise.catch(() => {
              reinviting = false;
              reinviteFailure = MANAGED_REINVITE_FAILURE_ALERTS.other;
              render();
            });
          },
          reinviteFailure,
          host: {
            reinviting,
          },
        }),
      );
    }

    render();

    const button = page.getByRole("button", {
      name: "Create a fresh invitation",
    });
    await button.click();

    // While the re-invite is pending, the button is in its loading state (Mantine
    // marks a loading Button with data-loading and disables it).
    await vi.waitFor(() =>
      expect(button.element().hasAttribute("data-loading")).toBe(true),
    );

    reject(new Error("re-invite rejected"));

    // The failure shows beside the button, in the file's existing error voice.
    await expect
      .element(
        page.getByText("Could not create a fresh invitation", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    // The button is no longer loading once the attempt settled.
    await vi.waitFor(() =>
      expect(button.element().hasAttribute("data-loading")).toBe(false),
    );
  });
});

describe("managed exchange detail local fields", () => {
  test("the label and max-age policy edit in place, calling the save with the edits", async () => {
    const saved: Array<ManagedExchangeLocalEdits> = [];
    app.render(
      managedDetail({
        record: record("inviter"),
        host: {
          saveLocalFields: (edits) => {
            return savedOver(record("inviter"), edits, saved);
          },
        },
      }),
    );

    // The label edits in place -- a textbox pre-filled with the current label.
    const label = page.getByRole("textbox", { name: "Label" });
    await expect.element(label).toBeInTheDocument();
    await label.fill("Riverbend monthly");
    await page.getByRole("button", { name: "Save settings" }).click();

    await vi.waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0].label).toBe("Riverbend monthly");
    // The policy was not edited, so the save does not write it.
    expect(saved[0]).not.toHaveProperty("tokenMaxAgeDays");
    // A saved confirmation renders.
    await expect.element(page.getByText("Settings saved.")).toBeInTheDocument();
  });

  test("reads back the current derived bound: a lapse date when expires is set", async () => {
    app.render(
      managedDetail({
        record: record("inviter", {
          tokenMaxAgeDays: 90,
          expires: new Date(Date.now() + 86_400_000).toISOString(),
        }),
      }),
    );

    // Anchored so it targets the derived readback line, not the cadence note,
    // which also contains "shared secret expires".
    await expect
      .element(
        page.getByText(
          /^The shared secret expires .+ unless the exchange runs first\.$/,
        ),
      )
      .toBeInTheDocument();
  });

  test("reads back no age bound when expires is absent", async () => {
    app.render(
      managedDetail({
        record: record("inviter"),
      }),
    );

    await expect
      .element(
        page.getByText("The shared secret does not expire.", {
          exact: true,
        }),
      )
      .toBeInTheDocument();
  });
});

describe("managed exchange detail schedule entry", () => {
  /** Render the detail sections over `stored`, collecting the edits each save
   * holds, and the calls the working-folder grant makes. */
  function renderEntry(
    stored?: ManagedExchangeSchedule,
    folder?: FileSystemDirectoryHandle,
    stopUsingRejects?: boolean,
    grantRejects?: boolean,
    tokenMaxAgeDays?: number,
  ): {
    saved: Array<ManagedExchangeLocalEdits>;
    granted: Array<string>;
  } {
    const saved: Array<ManagedExchangeLocalEdits> = [];
    const granted: Array<string> = [];
    const shown = record("inviter", {
      ...(stored !== undefined ? { schedule: stored } : {}),
      ...(folder !== undefined ? { workingDirectoryHandle: folder } : {}),
      ...(tokenMaxAgeDays !== undefined ? { tokenMaxAgeDays } : {}),
    });
    app.render(
      managedDetail({
        record: shown,
        host: {
          grantWorkingFolder: () => {
            granted.push("chose");
            return grantRejects === true
              ? Promise.reject(new Error("store failed"))
              : Promise.resolve();
          },
          stopUsingWorkingFolder: () => {
            granted.push("stopped");
            return stopUsingRejects === true
              ? Promise.reject(new Error("store failed"))
              : Promise.resolve();
          },
          saveLocalFields: (edits) => {
            return savedOver(shown, edits, saved);
          },
        },
      }),
    );
    return { saved, granted };
  }

  const scheduleCheckbox = () =>
    page.getByRole("checkbox", {
      name: "Run this exchange on an agreed schedule",
    });

  test("the tick says where a run's files go when the folder cannot take them, and the page goes on saying it", async () => {
    renderEntry();
    await expect.element(scheduleCheckbox()).toBeInTheDocument();
    expect(page.getByText(PARKED_RESULTS_SCHEDULE_TITLE).query()).toBeNull();
    await scheduleCheckbox().click();
    await expect
      .element(page.getByText(PARKED_RESULTS_SCHEDULE_NOTE))
      .toBeVisible();

    const anchor = new Date(Date.now() + 3600_000).toISOString();
    renderEntry({
      anchor,
      intervalDays: 7,
      windowSeconds: 10_800,
      nextWindow: anchor,
      consecutiveMisses: 0,
    });
    await expect
      .poll(() => page.getByText(PARKED_RESULTS_SCHEDULE_NOTE).all().length)
      .toBe(1);
  });

  test("the tick speaks the notice it shows, from a region that was there before it", async () => {
    renderEntry();
    await expect.element(scheduleCheckbox()).toBeInTheDocument();
    const status = listenForStatus();
    await scheduleCheckbox().click();
    await expect
      .poll(() => status.heard())
      .toContain(PARKED_RESULTS_SCHEDULE_TITLE);
    await scheduleCheckbox().click();
    await scheduleCheckbox().click();
    await expect
      .poll(
        () =>
          status
            .heard()
            .filter((text) => text === PARKED_RESULTS_SCHEDULE_TITLE).length,
      )
      .toBe(2);
    status.stop();
  });

  test("the choose-folder control reaches the grant, which the run never asks for", async () => {
    const { granted } = renderEntry();
    await scheduleCheckbox().click();
    await page.getByRole("button", { name: "Choose folder" }).click();
    expect(granted).toEqual(["chose"]);
  });

  test("a granted folder is named, re-pointable, and droppable", async () => {
    const { granted } = renderEntry(
      undefined,
      await opfsDirectory("results-granted"),
    );
    await scheduleCheckbox().click();

    await expect
      .element(page.getByText("results-granted", { exact: false }).first())
      .toBeInTheDocument();
    const grantNote = page.getByText(
      "Runs read input.csv from results-granted",
      {
        exact: false,
      },
    );
    await expect.element(grantNote).toBeInTheDocument();
    expect(grantNote.element().textContent).toContain(
      "a backup there with the shared secret",
    );
    expect(grantNote.element().textContent).toContain(
      "keep the folder readable only by you",
    );
    await page
      .getByRole("button", { name: "Choose a different folder" })
      .click();
    await page.getByRole("button", { name: "Stop using this folder" }).click();
    expect(granted).toEqual(["chose", "stopped"]);
  });

  test("a failed stop says the folder is still in use, not that a choice did not take", async () => {
    renderEntry(undefined, await opfsDirectory("results-kept"), true);
    await scheduleCheckbox().click();
    await page.getByRole("button", { name: "Stop using this folder" }).click();

    await expect
      .element(page.getByText("That folder was not removed"))
      .toBeInTheDocument();
    expect(page.getByText("That folder was not set").query()).toBeNull();
  });

  test("a failed first choice of folder is a warning, since runs with nobody present cannot run", async () => {
    renderEntry(undefined, undefined, false, true);
    await scheduleCheckbox().click();
    await page.getByRole("button", { name: "Choose folder" }).click();

    const title = page.getByText("That folder was not set");
    await expect.element(title).toBeInTheDocument();
    expect(alertStatus(title.element())).toBe("warn");
  });

  test("a failed change of folder is information, since runs keep the folder they had", async () => {
    renderEntry(
      undefined,
      await opfsDirectory("grant-change-failed"),
      false,
      true,
    );
    await scheduleCheckbox().click();
    await page
      .getByRole("button", { name: "Choose a different folder" })
      .click();

    const title = page.getByText("That folder was not set");
    await expect.element(title).toBeInTheDocument();
    expect(alertStatus(title.element())).toBe("info");
  });

  test("a granted folder stays shown with scheduling off, and can still be dropped", async () => {
    // Turning the schedule off stops the runs, not the grant: a surface gated on
    // the schedule would leave the folder granted with nothing naming it and no
    // way to drop it short of deleting the exchange.
    const anchor = new Date(Date.now() + 3600_000).toISOString();
    const { granted } = renderEntry(
      {
        anchor,
        intervalDays: 7,
        windowSeconds: 10_800,
        nextWindow: anchor,
        consecutiveMisses: 0,
      },
      await opfsDirectory("results-unscheduled"),
    );

    await expect.element(scheduleCheckbox()).toBeChecked();
    await scheduleCheckbox().click();

    // The cadence fields are gone with the schedule; the grant is not.
    expect(
      page.getByLabelText("A window opens every (days)").query(),
    ).toBeNull();
    await expect
      .element(page.getByText("results-unscheduled", { exact: false }))
      .toBeInTheDocument();
    await page.getByRole("button", { name: "Stop using this folder" }).click();
    expect(granted).toEqual(["stopped"]);
  });

  test("offers the folder with scheduling off, since every run reads its input from it", async () => {
    renderEntry();

    await expect.element(scheduleCheckbox()).not.toBeChecked();
    await expect
      .element(page.getByRole("heading", { name: "Folder" }))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Choose folder" }))
      .toBeInTheDocument();
    // What a scheduled run does with results the folder cannot take is said
    // only where there is a schedule to run.
    expect(
      page
        .getByText(
          "Where a scheduled run's files go when the folder cannot take them",
        )
        .query(),
    ).toBe(null);
  });

  test("scheduling is off by default, and the fields appear only once it is on", async () => {
    renderEntry();

    await expect.element(scheduleCheckbox()).not.toBeChecked();
    expect(
      page.getByLabelText("A window opens every (days)").query(),
    ).toBeNull();

    await scheduleCheckbox().click();

    await expect
      .element(page.getByLabelText("A window opens every (days)"))
      .toBeInTheDocument();
  });

  test("an entered cadence saves as a schedule, resolved to a stored instant", async () => {
    const { saved } = renderEntry();

    await scheduleCheckbox().click();
    await page
      .getByLabelText("First agreed run window (date)")
      .fill("2026-08-04");
    await page.getByLabelText("Time the window opens").fill("09:00");
    await page.getByLabelText("A window opens every (days)").fill("7");
    await page.getByLabelText("Each window stays open (hours)").fill("3");
    await page.getByRole("button", { name: "Save schedule" }).click();

    await vi.waitFor(() => expect(saved).toHaveLength(1));
    const entered = saved[0].schedule;
    expect(entered).not.toBeNull();
    expect(entered?.intervalDays).toBe(7);
    expect(entered?.windowSeconds).toBe(3 * 3600);
    // Resolved to the instant the operator's own clock names, which is what both
    // runners meet at; the wall clock itself is never stored.
    expect(entered?.anchor).toBe(
      new Date(2026, 7, 4, 9, 0, 0, 0).toISOString(),
    );
    expect(entered?.consecutiveMisses).toBe(0);
  });

  test("a pasted partner schedule fills every field and saves as the same windows", async () => {
    const theirs: ManagedExchangeSchedule = {
      anchor: new Date(2099, 0, 5, 9, 0, 0, 0).toISOString(),
      intervalDays: 14,
      windowSeconds: 4 * 3600,
      nextWindow: new Date(2099, 0, 5, 9, 0, 0, 0).toISOString(),
      consecutiveMisses: 0,
    };
    const { saved } = renderEntry();

    await scheduleCheckbox().click();
    await page
      .getByRole("textbox", { name: "Your partner's schedule" })
      .fill(partnerScheduleText(theirs, Date.now()));
    await page
      .getByRole("button", { name: "Fill in from this schedule" })
      .click();

    await expect
      .element(page.getByLabelText("First agreed run window (date)"))
      .toHaveValue("2099-01-05");
    await expect
      .element(page.getByLabelText("Time the window opens"))
      .toHaveValue("09:00");
    await expect
      .element(page.getByLabelText("A window opens every (days)"))
      .toHaveValue("14");
    await expect
      .element(page.getByLabelText("Each window stays open (hours)"))
      .toHaveValue("4");

    await page.getByRole("button", { name: "Save schedule" }).click();
    await vi.waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0].schedule?.anchor).toBe(theirs.anchor);
    expect(saved[0].schedule?.intervalDays).toBe(14);
    expect(saved[0].schedule?.windowSeconds).toBe(4 * 3600);
  });

  test("a pasted text that is not a schedule is refused in one line and fills nothing", async () => {
    renderEntry();

    await scheduleCheckbox().click();
    await page
      .getByLabelText("First agreed run window (date)")
      .fill("2026-08-04");
    await page.getByLabelText("A window opens every (days)").fill("7");
    await page
      .getByRole("textbox", { name: "Your partner's schedule" })
      .fill("Let's run this every Tuesday morning.");
    await page
      .getByRole("button", { name: "Fill in from this schedule" })
      .click();

    await expect
      .element(page.getByRole("alert").filter({ hasText: "not a schedule" }))
      .toHaveTextContent(PARTNER_SCHEDULE_NOT_A_SCHEDULE);
    await expect
      .element(page.getByLabelText("First agreed run window (date)"))
      .toHaveValue("2026-08-04");
    await expect
      .element(page.getByLabelText("A window opens every (days)"))
      .toHaveValue("7");
  });

  test("turning scheduling off drops the stored schedule", async () => {
    const anchor = new Date(Date.now() + 3600_000).toISOString();
    const { saved } = renderEntry({
      anchor,
      intervalDays: 7,
      windowSeconds: 10_800,
      nextWindow: anchor,
      consecutiveMisses: 0,
    });

    await expect.element(scheduleCheckbox()).toBeChecked();
    await scheduleCheckbox().click();
    await page.getByRole("button", { name: "Save schedule" }).click();

    await vi.waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0].schedule).toBeNull();
  });

  test("a save with scheduling off on a record that never had one includes no schedule edit", async () => {
    // The toggle is a three-way edit and the untouched-off corner is its quiet
    // one: `null` would be a drop of a schedule that is not there, which the
    // store would apply as a write. Omitting the key leaves the record's
    // attended-only shape exactly as it is.
    const { saved } = renderEntry();

    await expect.element(scheduleCheckbox()).not.toBeChecked();
    await page.getByRole("textbox", { name: "Label" }).fill("Attended only");
    await page.getByRole("button", { name: "Save settings" }).click();

    await vi.waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0].label).toBe("Attended only");
    expect("schedule" in saved[0]).toBe(false);
  });

  test("a save that touched only the label includes no schedule edit at all", async () => {
    // The planned window and the miss count are the runner's bookkeeping; a label
    // edit must not reset either, must not re-resolve the agreed instant, and must
    // not write the mount-time object back over what the runner has since advanced.
    const stored: ManagedExchangeSchedule = {
      anchor: new Date(2026, 7, 4, 9, 0, 0, 0).toISOString(),
      intervalDays: 7,
      windowSeconds: 10_800,
      nextWindow: new Date(2026, 8, 1, 9, 0, 0, 0).toISOString(),
      consecutiveMisses: 2,
    };
    const { saved } = renderEntry(stored);

    await page
      .getByRole("textbox", { name: "Label" })
      .fill("Riverbend monthly");
    await page.getByRole("button", { name: "Save settings" }).click();

    await vi.waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0].label).toBe("Riverbend monthly");
    expect("schedule" in saved[0]).toBe(false);
  });

  test("a stored width finer than the field's unit is shown and saved as it is", async () => {
    // An imported or hand-edited record can hold a width and an anchor at a
    // finer resolution than the fields hold. Both must survive an edit to some
    // other field, and the width the operator reads has to be the one their
    // partner agreed on rather than a round number standing in for it.
    const stored: ManagedExchangeSchedule = {
      anchor: new Date(2026, 7, 4, 9, 0, 30, 500).toISOString(),
      intervalDays: 7,
      windowSeconds: 5400,
      nextWindow: new Date(2026, 8, 1, 9, 0, 30, 500).toISOString(),
      consecutiveMisses: 2,
    };
    const { saved } = renderEntry(stored);

    await expect
      .element(page.getByLabelText("Each window stays open (hours)"))
      .toHaveValue("1.5");

    await page.getByLabelText("A window opens every (days)").fill("14");
    await page.getByRole("button", { name: "Save schedule" }).click();

    await vi.waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0].schedule?.intervalDays).toBe(14);
    expect(saved[0].schedule?.windowSeconds).toBe(5400);
    expect(saved[0].schedule?.anchor).toBe(stored.anchor);
  });

  test("a stored width below the entry floor still lets an edit to another field save", async () => {
    // A width entry's own floor refuses can only arrive from an import or a hand
    // edit. Holding the operator to it would withhold the label edit in front of
    // them over a value they never typed, and the form will not rewrite the width
    // their partner agreed on their behalf either.
    const stored: ManagedExchangeSchedule = {
      anchor: new Date(2026, 7, 4, 9, 0, 0, 0).toISOString(),
      intervalDays: 7,
      windowSeconds: 60,
      nextWindow: new Date(2026, 8, 1, 9, 0, 0, 0).toISOString(),
      consecutiveMisses: 2,
    };
    const { saved } = renderEntry(stored);

    await page
      .getByRole("textbox", { name: "Label" })
      .fill("Riverbend monthly");
    await page.getByRole("button", { name: "Save settings" }).click();

    await vi.waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0].label).toBe("Riverbend monthly");
    expect("schedule" in saved[0]).toBe(false);
  });

  test("a stored width below the entry floor survives a focus and a blur", async () => {
    // The widget's own clamp is what this turns off: a NumberInput with bounds
    // rewrites a value outside them when it loses focus, so an operator who
    // merely tabbed through the width field on their way to the label would
    // push the floor into the save and change the width their partner agreed on.
    // The bounds are the entry model's, which states them at the field rather
    // than editing the value under the operator.
    const stored: ManagedExchangeSchedule = {
      anchor: new Date(2026, 7, 4, 9, 0, 0, 0).toISOString(),
      intervalDays: 7,
      windowSeconds: 60,
      nextWindow: new Date(2026, 8, 1, 9, 0, 0, 0).toISOString(),
      consecutiveMisses: 2,
    };
    const { saved } = renderEntry(stored);

    const width = page.getByLabelText("Each window stays open (hours)");
    await expect.element(width).toBeInTheDocument();
    const shown = () => (width.element() as HTMLInputElement).value;
    expect(Number(shown())).toBeCloseTo(60 / 3600, 10);

    await userEvent.click(width);
    await userEvent.click(page.getByRole("textbox", { name: "Label" }));

    expect(Number(shown())).toBeCloseTo(60 / 3600, 10);

    await page
      .getByRole("textbox", { name: "Label" })
      .fill("Riverbend monthly");
    await page.getByRole("button", { name: "Save settings" }).click();

    await vi.waitFor(() => expect(saved).toHaveLength(1));
    // No schedule edit at all is the proof the clamp left the width alone: a
    // rewritten width would be treated as an operator edit and rebuild the cadence.
    expect("schedule" in saved[0]).toBe(false);
  });

  test("an out-of-range window width blocks the save at its own field", async () => {
    renderEntry();

    await scheduleCheckbox().click();
    await page.getByLabelText("Each window stays open (hours)").fill("0");

    // The error names what the width buys rather than only the range, and the
    // save is withheld until it is fixed -- an unusable cadence must not reach
    // the store write as a generic failure after the click.
    await expect
      .element(page.getByText("absorbs the clock difference", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Save schedule" }))
      .toBeDisabled();
  });

  const wouldExpire = () =>
    page.getByText("The shared secret would expire between runs");

  test("a typed cadence that outruns the saved max age is shown, and can be saved", async () => {
    const { saved } = renderEntry(undefined, undefined, false, false, 10);

    await scheduleCheckbox().click();
    const every = page.getByLabelText("A window opens every (days)");
    await every.fill("7");
    await expect.element(every).toHaveValue("7");
    expect(wouldExpire().query()).toBeNull();

    await every.fill("30");
    await expect.element(wouldExpire()).toBeVisible();
    // The bound's own terms, and the cadence it is weighed against.
    await expect
      .element(
        page.getByText(
          "must run within 10 days, but a run window opens only every 30 days",
          { exact: false },
        ),
      )
      .toBeVisible();

    // Shown rather than refused: an operator who renews by hand is entitled to
    // this cadence.
    await page.getByRole("button", { name: "Save schedule" }).click();
    await vi.waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0].schedule?.intervalDays).toBe(30);
  });

  test("a typed max age shorter than the saved cadence is shown, and can be saved", async () => {
    const anchor = new Date(Date.now() + 3600_000).toISOString();
    const { saved } = renderEntry({
      anchor,
      intervalDays: 30,
      windowSeconds: 10_800,
      nextWindow: anchor,
      consecutiveMisses: 0,
    });

    await page
      .getByRole("checkbox", {
        name: "Shared secret expires after inactivity",
      })
      .click();
    const days = page.getByLabelText("Days of inactivity");
    await days.fill("60");
    await expect.element(days).toHaveValue("60");
    expect(wouldExpire().query()).toBeNull();

    await days.fill("7");
    await expect.element(wouldExpire()).toBeVisible();
    await page.getByRole("button", { name: "Save settings" }).click();
    await vi.waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0].tokenMaxAgeDays).toBe(7);
  });
});

describe("managed exchange detail local fields against the real store", () => {
  // The editor holds the record the page mounted on, while the unattended runner
  // advances the same record's schedule underneath it. What the save holds has to
  // be the operator's edit and nothing else, which only a store behind the page can
  // show: the mount-time snapshot is a valid schedule, so a write-back of it is
  // accepted by the store and silently rewinds the runner's own bookkeeping.
  beforeEach(clearManagedExchanges);
  afterEach(clearManagedExchanges);

  const savingTo = (id: string) => (edits: ManagedExchangeLocalEditsSource) =>
    updateManagedExchangeLocalFields(id, edits);

  const dailySchedule = (): ManagedExchangeSchedule => {
    const anchor = new Date(2026, 7, 4, 9, 0, 0, 0).toISOString();
    return {
      anchor,
      intervalDays: 1,
      windowSeconds: 10_800,
      nextWindow: anchor,
      consecutiveMisses: 0,
    };
  };

  /** The schedule one missed window later: the plan advanced to the next window
   * and the miss counted, which is what the runner's own advance writes. */
  function afterOneMissedWindow(
    schedule: ManagedExchangeSchedule,
  ): ManagedExchangeSchedule {
    return {
      ...schedule,
      nextWindow: new Date(
        Date.parse(schedule.nextWindow) + schedule.intervalDays * 86_400_000,
      ).toISOString(),
      consecutiveMisses: schedule.consecutiveMisses + 1,
    };
  }

  test("a label-only save leaves the schedule the runner advanced behind the page", async () => {
    const schedule = dailySchedule();
    const stored = await createManagedExchange({
      label: "Riverbend quarterly",
      exchangeFile: exchangeFile(),
      side: "inviter",
      sharedSecret: "A".repeat(43),
      schedule,
    });

    app.render(
      managedDetail({
        record: stored,
        host: {
          saveLocalFields: savingTo(stored.id),
        },
      }),
    );
    // The form has read the record before the store moves under it.
    await expect
      .element(page.getByLabelText("A window opens every (days)"))
      .toHaveValue("1");

    // The window opens, nobody arrives, and the runner writes its advance while the
    // operator's page sits open on the schedule as it stood at mount.
    const advanced = afterOneMissedWindow(schedule);
    await persistManagedExchangeScheduleAdvance(stored.id, {
      schedule: advanced,
      fromNextWindow: schedule.nextWindow,
      fromConsecutiveMisses: schedule.consecutiveMisses,
      evidenceSharedSecret: stored.sharedSecret,
    });

    await page
      .getByRole("textbox", { name: "Label" })
      .fill("Riverbend monthly");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect.element(page.getByText("Settings saved.")).toBeInTheDocument();

    const saved = await getManagedExchange(stored.id);
    expect(saved?.label).toBe("Riverbend monthly");
    // The advance stands: the plan is not rewound to the window already accounted
    // for, and the miss the escalation counts is not erased.
    expect(saved?.schedule?.nextWindow).toBe(advanced.nextWindow);
    expect(saved?.schedule?.consecutiveMisses).toBe(1);
  });

  test("a page left open shows each new outcome and keeps an unsaved edit", async () => {
    const anchor = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const { id } = await createManagedExchange({
      label: "Riverbend quarterly",
      exchangeFile: exchangeFile(),
      side: "inviter",
      sharedSecret: "A".repeat(43),
      schedule: { ...dailySchedule(), anchor, nextWindow: anchor },
    });
    app.render(createElement(ManagedRunSurface, { id }));
    await openSections("Change the schedule", "Local settings");
    const label = page.getByRole("textbox", { name: "Label" });
    const every = page.getByLabelText("A window opens every (days)");
    await label.fill("Riverbend monthly");
    await every.fill("7");
    await expect
      .element(page.getByText("Run window open now", { exact: false }))
      .toBeInTheDocument();

    await recordManagedExchangeLastRun(
      id,
      { at: new Date(Date.now() - 60_000).toISOString(), outcome: "missed" },
      Date.now(),
    );
    announceScheduledRecordChange();
    await expect
      .element(page.getByText("Partner did not arrive").first())
      .toBeInTheDocument();
    await expect.element(label).toHaveValue("Riverbend monthly");
    await expect.element(every).toHaveValue("7");

    await recordManagedExchangeLastRun(
      id,
      { at: new Date().toISOString(), outcome: "succeeded" },
      Date.now(),
    );
    window.dispatchEvent(new Event("focus"));
    await expect
      .element(page.getByText("Next run window:", { exact: false }))
      .toBeInTheDocument();
    await expect.element(label).toHaveValue("Riverbend monthly");
    await expect.element(every).toHaveValue("7");
    expect((await getManagedExchange(id))?.label).toBe("Riverbend quarterly");
  });

  test("an edited cadence replaces the schedule, bookkeeping and all", async () => {
    const schedule = dailySchedule();
    const stored = await createManagedExchange({
      label: "Riverbend quarterly",
      exchangeFile: exchangeFile(),
      side: "inviter",
      sharedSecret: "A".repeat(43),
      schedule,
    });

    app.render(
      managedDetail({
        record: stored,
        host: {
          saveLocalFields: savingTo(stored.id),
        },
      }),
    );
    await expect
      .element(page.getByLabelText("A window opens every (days)"))
      .toHaveValue("1");

    await persistManagedExchangeScheduleAdvance(stored.id, {
      schedule: afterOneMissedWindow(schedule),
      fromNextWindow: schedule.nextWindow,
      fromConsecutiveMisses: schedule.consecutiveMisses,
      evidenceSharedSecret: stored.sharedSecret,
    });

    await page.getByLabelText("A window opens every (days)").fill("7");
    await page.getByRole("button", { name: "Save schedule" }).click();
    await expect.element(page.getByText("Schedule saved.")).toBeInTheDocument();

    // A cadence the operator did edit is a new lattice, so the count the old one
    // accumulated goes with it -- the omission above is scoped to a cadence nobody
    // touched, not a general refusal to write the schedule.
    const saved = await getManagedExchange(stored.id);
    expect(saved?.schedule?.intervalDays).toBe(7);
    expect(saved?.schedule?.consecutiveMisses).toBe(0);
    expect(saved?.schedule?.anchor).toBe(schedule.anchor);
  });

  test("a schedule turned off behind the open form is not turned on by the next save", async () => {
    const stored = await createManagedExchange({
      label: "Riverbend quarterly",
      exchangeFile: exchangeFile(),
      side: "inviter",
      sharedSecret: "A".repeat(43),
      schedule: dailySchedule(),
    });
    const show = (shown: ManagedExchangeRecord) =>
      app.render(
        managedDetail({
          record: shown,
          host: { saveLocalFields: savingTo(stored.id) },
        }),
      );
    const box = page.getByRole("checkbox", {
      name: "Run this exchange on an agreed schedule",
    });
    show(stored);
    await expect.element(box).toBeChecked();

    show(await updateManagedExchangeLocalFields(stored.id, { schedule: null }));
    await expect.element(box).not.toBeChecked();
    await page.getByRole("button", { name: "Save schedule" }).click();
    await expect.element(page.getByText("Schedule saved.")).toBeInTheDocument();
    await page
      .getByRole("textbox", { name: "Label" })
      .fill("Riverbend monthly");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect.element(page.getByText("Settings saved.")).toBeInTheDocument();

    const saved = await getManagedExchange(stored.id);
    expect(saved?.label).toBe("Riverbend monthly");
    expect(saved?.schedule).toBeUndefined();
  });
});

describe("managed exchange detail run schedule", () => {
  /** A daily cadence with a three-hour window, anchored `opensInMs` from the real
   * clock the section reads: negative puts the window's open in the past, so a
   * window is open right now; positive leaves it ahead. */
  function schedule(
    opensInMs: number,
    overrides: Partial<ManagedExchangeSchedule> = {},
  ): ManagedExchangeSchedule {
    const anchor = new Date(Date.now() + opensInMs).toISOString();
    return {
      anchor,
      intervalDays: 1,
      windowSeconds: 10_800,
      nextWindow: anchor,
      consecutiveMisses: 0,
      ...overrides,
    };
  }

  function renderWithSchedule(
    scheduled?: ManagedExchangeSchedule,
    overrides: Partial<NewManagedExchange> = {},
  ) {
    app.render(
      managedDetail({
        record: record("inviter", {
          ...(scheduled !== undefined ? { schedule: scheduled } : {}),
          ...overrides,
        }),
      }),
    );
  }

  test("a record with no agreed schedule says so, and offers to set one up", async () => {
    renderWithSchedule();

    await expect.element(page.getByText(NO_SCHEDULE_LINE)).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Set up a schedule" }))
      .toBeVisible();
    expect(
      page.getByRole("heading", { name: "Keep it running" }).query(),
    ).toBeNull();
  });

  test("an agreed schedule is followed by what keeping it running needs", async () => {
    renderWithSchedule(schedule(2 * 60 * 60 * 1000));

    await expect
      .element(page.getByRole("heading", { name: "Keep it running" }))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("button", {
          name: "Check readiness for next window",
        }),
      )
      .toBeInTheDocument();
  });

  test("the schedule section scrolls into view and takes focus when the fragment names it", async () => {
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
    window.history.replaceState(null, "", `#${MANAGED_SCHEDULE_SECTION_ID}`);
    try {
      renderWithSchedule(schedule(-60 * 60 * 1000));

      await expect
        .element(page.getByRole("heading", { name: "Run schedule" }))
        .toBeInTheDocument();
      // The landing runs in a passive effect, after the commit the locator saw.
      await flushPendingUpdates();
      const section = document.getElementById(MANAGED_SCHEDULE_SECTION_ID);
      expect(section).not.toBeNull();
      expect(document.activeElement).toBe(section);
      expect(scrolled.mock.contexts).toEqual([section]);
    } finally {
      scrolled.mockRestore();
      window.history.replaceState(null, "", window.location.pathname);
    }
  });

  test("an open window is named as open, beside the agreed cadence", async () => {
    renderWithSchedule(schedule(-60 * 60 * 1000));

    await expect
      .element(page.getByRole("heading", { name: "Run schedule" }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Run window open now", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("A run window opens every day and stays open 3 hours", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
  });

  test("a window still ahead is named as the next one", async () => {
    renderWithSchedule(schedule(2 * 60 * 60 * 1000));

    await expect
      .element(page.getByText("Next run window:", { exact: false }))
      .toBeInTheDocument();
  });

  test("the section promises no run this tab will not make, and holds its own form", async () => {
    // The suite runs in an ordinary browser tab rather than an installed app, so
    // the accurate reading here is the one that promises nothing.
    renderWithSchedule(schedule(-60 * 60 * 1000));

    await expect
      .element(
        page.getByText("does not run this exchange on its own", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Change the schedule" }))
      .toBeVisible();
  });

  test("a record holding no working folder says nothing can run with nobody present", async () => {
    // A scheduled record and a working folder are independent: this one has a
    // cadence and no File System Access handle, which is the state of
    // every record on a browser without the API and of every imported one. The
    // note is what the runner's own silent skip of such a record owes the
    // operator.
    renderWithSchedule(schedule(-60 * 60 * 1000));

    await expect
      .element(
        page.getByText("no run can happen with nobody present", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
  });

  test("a single miss raises no coordination prompt", async () => {
    renderWithSchedule(schedule(-60 * 60 * 1000, { consecutiveMisses: 1 }));

    await expect
      .element(page.getByRole("heading", { name: "Run schedule" }))
      .toBeInTheDocument();
    expect(
      page
        .getByText("Runs are not happening on schedule", { exact: false })
        .query(),
    ).toBeNull();
  });

  test("the second consecutive miss raises the coordination prompt, naming both checks", async () => {
    app.render(
      managedDetail({
        record: {
          ...record("inviter"),
          ...repeatedMisses(schedule(-60 * 60 * 1000), [
            "no-partner",
            "no-partner",
          ]),
        },
      }),
    );

    await expect
      .element(
        page.getByText("Runs are not happening on schedule", { exact: false }),
      )
      .toBeInTheDocument();
    // The likely cause and how to compare, this device's own clock, and no
    // pause taken on the operator's behalf.
    await expect
      .element(
        page.getByText(
          "your schedule and your partner's open different windows",
          {
            exact: false,
          },
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("Ask your partner for their copy of the schedule", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("heading", {
          name: "Copy this schedule for your partner",
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText("this device's clock", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("the schedule stands", { exact: false }))
      .toBeInTheDocument();
  });

  /** A stub working folder that counts the platform reads made through it and
   * hands back an input file stamped at `lastModifiedMs`. A picker handle, the
   * only real one with the permission extension, cannot be summoned from a
   * test, and an origin-private file is stamped at the moment the suite writes
   * it. */
  function inputHandleStub(lastModifiedMs: number) {
    const reads: Array<string> = [];
    const handle = {
      kind: "directory",
      name: "Riverbend exchange",
      queryPermission: () => {
        reads.push("queryPermission");
        return Promise.resolve("granted");
      },
      getFileHandle: (name: string) => {
        reads.push(`getFileHandle ${name}`);
        return Promise.resolve({
          getFile: () => {
            reads.push("getFile");
            return Promise.resolve(
              new File(["id\n1\n"], name, { lastModified: lastModifiedMs }),
            );
          },
        });
      },
    };
    return { handle: handle as unknown as FileSystemDirectoryHandle, reads };
  }

  const succeededAt = "2026-07-14T12:00:00.000Z";

  test("an input file last changed before the last successful run raises the note", async () => {
    const input = inputHandleStub(Date.parse("2026-07-10T09:15:00.000Z"));
    renderWithSchedule(schedule(-60 * 60 * 1000), {
      workingDirectoryHandle: input.handle,
      lastRun: { at: succeededAt, outcome: "succeeded" },
    });

    // The instant arrives from an asynchronous platform read, so the note appears
    // a beat after the section around it.
    await expect
      .element(page.getByText(UNCHANGED_INPUT_TITLE, { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("link the same data again", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("Put this period's file in place", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
  });

  test("an input file refreshed since that run raises nothing", async () => {
    const input = inputHandleStub(Date.parse("2026-07-15T06:00:00.000Z"));
    renderWithSchedule(schedule(-60 * 60 * 1000), {
      workingDirectoryHandle: input.handle,
      lastRun: { at: succeededAt, outcome: "succeeded" },
    });

    // Absence is asserted only once the read has resolved and the render it would
    // have caused has landed, so a note arriving late cannot pass as none.
    await vi.waitFor(() => {
      expect(input.reads).toContain("getFile");
    });
    await flushPendingUpdates();
    expect(
      page.getByText(UNCHANGED_INPUT_TITLE, { exact: false }).query(),
    ).toBeNull();
  });

  test("a record with no agreed schedule never reads the input file", async () => {
    // No schedule section means no note to feed, and the operator's file is left
    // untouched rather than read for a reading nothing renders.
    const input = inputHandleStub(Date.parse("2026-07-10T09:15:00.000Z"));
    renderWithSchedule(undefined, {
      workingDirectoryHandle: input.handle,
      lastRun: { at: succeededAt, outcome: "succeeded" },
    });

    await expect
      .element(page.getByRole("heading", { name: "Run history" }))
      .toBeInTheDocument();
    await flushPendingUpdates();
    expect(input.reads).toEqual([]);
  });
});

describe("managed exchange detail document settings", () => {
  const INPUT_COLUMNS = ["client_id", "first_name", "last_name", "dob"];

  /** A stub working folder whose input file is semicolon-separated, holding
   * {@link INPUT_COLUMNS}, counting the reads made through it. */
  function semicolonInputStub() {
    const reads: Array<string> = [];
    const handle = {
      kind: "directory",
      name: "Riverbend exchange",
      queryPermission: () => Promise.resolve("granted"),
      getFileHandle: (name: string) =>
        Promise.resolve({
          getFile: () => {
            reads.push("getFile");
            return Promise.resolve(
              new File(
                [`${INPUT_COLUMNS.join(";")}\n17;Ada;Lovelace;12/10/1815\n`],
                name,
              ),
            );
          },
        }),
    };
    return { handle: handle as unknown as FileSystemDirectoryHandle, reads };
  }

  function renderDetail(
    stored: ReturnType<typeof record>,
    onSaveLocalFields: (edits: ManagedExchangeLocalEdits) => Promise<void>,
  ) {
    app.render(
      managedDetail({
        record: stored,
        host: {
          saveLocalFields: async (source) => {
            const edits = localEditsFor(source, stored);
            await onSaveLocalFields(edits);
            return applyManagedExchangeLocalEdits(stored, edits);
          },
        },
      }),
    );
  }

  test("a changed separator re-reads the stored file before the save writes it", async () => {
    const input = semicolonInputStub();
    const saved: Array<ManagedExchangeLocalEdits> = [];
    // Declares no metadata, so the page does not also read the file for the
    // columns "Columns you send" lists.
    const stored = record("inviter", {
      workingDirectoryHandle: input.handle,
      exchangeFile: composeManagedExchangeFile({
        connection: webrtcLocator,
        linkageTerms: getDefaultLinkageTerms(
          "County Health Dept",
          inferMetadata(INPUT_COLUMNS, []),
        ),
      }),
    });
    renderDetail(stored, (edits) => {
      saved.push(edits);
      return Promise.resolve();
    });

    const separator = page.getByRole("combobox", {
      name: "How your file separates fields",
    });
    await expect.element(separator).toHaveValue(",");
    // The stored separator needs no re-read.
    expect(input.reads).toEqual([]);

    await separator.selectOptions("|");
    await expect
      .element(page.getByText("reads as a single column", { exact: false }))
      .toBeInTheDocument();

    await separator.selectOptions(";");
    await expect
      .element(
        page.getByText("reads as 4 columns with this separator", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    expect(input.reads).toHaveLength(2);

    await page.getByRole("button", { name: "Save settings" }).click();
    await vi.waitFor(() => {
      expect(saved).toHaveLength(1);
    });
    expect(saved[0].csvDelimiter).toBe(";");
    expect(saved[0]).not.toHaveProperty("includeOwnColumns");
    expect(saved[0]).not.toHaveProperty("retentionDisposition");
  });

  /** A record whose own allowed relays are `allowedRelays`. */
  function relaysRecord(allowedRelays?: ReadonlyArray<string>) {
    return record("acceptor", {
      exchangeFile: composeManagedExchangeFile({
        connection: webrtcLocator,
        linkageTerms: getDefaultLinkageTerms("County Health Dept"),
        ...(allowedRelays !== undefined ? { allowedRelays } : {}),
      }),
    });
  }

  function recordingSaves() {
    const saved: Array<ManagedExchangeLocalEdits> = [];
    const onSave = (edits: ManagedExchangeLocalEdits) => {
      saved.push(edits);
      return Promise.resolve();
    };
    return { saved, onSave };
  }

  const allowedField = () =>
    page.getByRole("textbox", { name: "Allowed relays" });
  const setButton = () =>
    page.getByRole("button", { name: "Set Allowed relays" });
  const changeButton = () =>
    page.getByRole("button", { name: "Change Allowed relays" });
  const removeButton = () =>
    page.getByRole("button", { name: "Remove Allowed relays" });
  const doneButton = () => page.getByRole("button", { name: "Done" });
  const saveButton = () => page.getByRole("button", { name: "Save settings" });

  describe("where the exchange's own relay lists one", () => {
    const listedRecord = () => ({
      ...relaysRecord(),
      ownRelay: { turn: ["turn:own.example.org"], stun: [] },
    });

    test("a record with no allowed relays shows them as one line, with no remove action", async () => {
      renderDetail(listedRecord(), () => Promise.resolve());

      await expect
        .element(page.getByText(ALLOWED_RELAYS_UNSET_SUMMARY))
        .toBeInTheDocument();
      await expect.element(setButton()).toBeInTheDocument();
      expect(removeButton().query()).toBeNull();
      expect(allowedField().query()).toBeNull();
      expect(page.getByText(EXCHANGE_ALLOWED_RELAYS_SCOPE).query()).toBeNull();
    });

    test("their action opens the field, with the short description and the guide, and an entered list saves", async () => {
      const { saved, onSave } = recordingSaves();
      renderDetail(listedRecord(), onSave);

      await setButton().click();
      await expect.element(allowedField()).toHaveFocus();
      await expect
        .element(allowedField())
        .toHaveAccessibleDescription(ALLOWED_RELAYS_FIELD_DESCRIPTION);
      await expect
        .element(
          page.getByRole("link", {
            name: "More about Allowed relays (opens in a new tab)",
          }),
        )
        .toHaveAttribute("href", ALLOWED_RELAYS_GUIDE_URL);
      await allowedField().fill("relay.example.org");
      await expect
        .element(page.getByText(EXCHANGE_ALLOWED_RELAYS_SCOPE))
        .toBeInTheDocument();
      await doneButton().click();
      await expect
        .element(page.getByText(allowedRelaysSummary(["relay.example.org"])))
        .toBeInTheDocument();
      await saveButton().click();

      await vi.waitFor(() => {
        expect(saved).toHaveLength(1);
      });
      expect(saved[0].allowedRelays).toEqual(["relay.example.org"]);
    });

    test("Remove after the runs stop listing a relay keeps the line, with focus on its action", async () => {
      renderDetail(listedRecord(), () => Promise.resolve());

      await setButton().click();
      await allowedField().fill("relay.example.org");
      await doneButton().click();
      renderDetail(relaysRecord(), () => Promise.resolve());
      await removeButton().click();

      await expect.element(setButton()).toHaveFocus();
      expect(document.activeElement).not.toBe(document.body);
      await expect
        .element(page.getByText(ALLOWED_RELAYS_UNSET_SUMMARY))
        .toBeInTheDocument();
    });

    test("a refused entry is named by its line and blocks the save", async () => {
      const { saved, onSave } = recordingSaves();
      renderDetail(listedRecord(), onSave);

      await setButton().click();
      await allowedField().fill(
        "relay.example.org\nturns:relay.example.org:443",
      );

      await expect
        .element(page.getByRole("alert").filter({ hasText: "Line 2:" }))
        .toBeInTheDocument();
      await expect.element(saveButton()).toBeDisabled();
      await expect.element(doneButton()).toBeDisabled();
      expect(saved).toHaveLength(0);
    });

    test("the field passes the accessibility rules, opened", async () => {
      renderDetail(listedRecord(), () => Promise.resolve());

      await setButton().click();
      await expect.element(allowedField()).toBeInTheDocument();
      const settings = page
        .getByRole("heading", { name: "Local settings" })
        .element()
        .closest("div");
      expect(settings).not.toBeNull();
      if (settings !== null) {
        expectNoAccessibilityViolations(settings);
        await expectNoAxeViolations(settings);
      }
    });
  });

  describe("the Cloudflare TURN key", () => {
    const LEFT_OUT = ["relay.example.org"];
    const NOT_SAVED = "No token is saved in this browser for this key";
    const keyRecord = (
      allowedRelays?: ReadonlyArray<string>,
      turn: Array<string> = [],
    ) => ({
      ...relaysRecord(allowedRelays),
      ownRelay: {
        turn,
        stun: [],
        provider: { provider: "cloudflare" as const, keyId: "saved-key" },
      },
    });
    const tokenField = () =>
      page.getByLabelText(TURN_PROVIDER_TOKEN_LABEL, { exact: true });

    test("offers Allowed relays where it is the only relay", async () => {
      renderDetail(keyRecord(), () => Promise.resolve());
      await expect.element(setButton()).toBeInTheDocument();
    });

    test("says a token is missing where its runs mint", async () => {
      renderDetail(keyRecord(), () => Promise.resolve());
      await expect
        .element(page.getByText(NOT_SAVED, { exact: false }))
        .toBeInTheDocument();
    });

    test("neither says a token is missing nor asks for one where Allowed relays leave Cloudflare out", async () => {
      const { saved, onSave } = recordingSaves();
      const read = vi.spyOn(IDBObjectStore.prototype, "get");
      renderDetail(keyRecord(LEFT_OUT), onSave);
      await vi.waitFor(() =>
        expect(
          read.mock.contexts.map((store) => (store as IDBObjectStore).name),
        ).toContain("turnProviderTokens"),
      );
      await flushPendingUpdates();
      await expect.element(tokenField()).toBeInTheDocument();
      expect(document.body.textContent).not.toContain(NOT_SAVED);

      await page
        .getByLabelText(TURN_PROVIDER_KEY_ID_LABEL, { exact: true })
        .fill("new-key");
      await page
        .getByRole("button", { name: "Save connection settings" })
        .click();
      await vi.waitFor(() => expect(saved).toHaveLength(1));
      expect(saved[0].ownRelay?.provider?.keyId).toBe("new-key");
      read.mockRestore();
    });

    test("its relay check says it leaves out Cloudflare's relay", async () => {
      renderDetail(keyRecord(undefined, ["turn:own.example.org"]), () =>
        Promise.resolve(),
      );
      await expect
        .element(page.getByText(CLOUDFLARE_RELAY_NOT_CHECKED, { exact: false }))
        .toBeInTheDocument();
    });
  });

  describe("the connection settings", () => {
    const scheme = () => (window.location.protocol === "https:" ? "wss" : "ws");
    const serverField = () =>
      page.getByRole("textbox", { name: "Coordination server" });
    const turnField = () =>
      page.getByRole("textbox", { name: "TURN server urls" });
    const stunField = () =>
      page.getByRole("textbox", { name: "STUN server urls" });
    const saveConnection = () =>
      page.getByRole("button", { name: "Save connection settings" });

    test("show the saved server and the exchange's own relays, and a save sends what was entered", async () => {
      const { saved, onSave } = recordingSaves();
      renderDetail(
        {
          ...relaysRecord(),
          ownRelay: { turn: ["turn:own.example.org"], stun: [] },
        },
        onSave,
      );

      await expect
        .element(page.getByRole("heading", { name: "Connection settings" }))
        .toBeInTheDocument();
      await expect
        .element(serverField())
        .toHaveValue(`${scheme()}://signaling.example.org:3000/api/`);
      await expect
        .element(serverField())
        .toHaveAccessibleDescription(SERVER_FIELD_DESCRIPTION);
      await expect
        .element(page.getByText("Relay: turn:own.example.org"))
        .toBeInTheDocument();
      expect(turnField().query()).toBeNull();
      await page.getByRole("button", { name: "Change relay" }).click();
      await expect.element(turnField()).toHaveValue("turn:own.example.org");
      await expect
        .element(turnField())
        .toHaveAccessibleDescription(TURN_FIELD_DESCRIPTION);

      await serverField().fill(
        `${scheme()}://coordination.agency.example/signal/`,
      );
      await stunField().fill("stun:stun.example.org:3478");
      await saveConnection().click();

      await vi.waitFor(() => {
        expect(saved).toHaveLength(1);
      });
      expect(saved[0]).toEqual({
        signalingServer: {
          host: "coordination.agency.example",
          port: scheme() === "wss" ? 443 : 80,
          path: "/signal/",
        },
        ownRelay: {
          turn: ["turn:own.example.org"],
          stun: ["stun:stun.example.org:3478"],
        },
      });
      await expect
        .element(page.getByText("Connection settings saved."))
        .toBeInTheDocument();
    });

    test("a refused address is named on its field and nothing is saved", async () => {
      const { saved, onSave } = recordingSaves();
      renderDetail(relaysRecord(), onSave);

      await serverField().fill("https://app.example.org/");
      await page.getByRole("button", { name: "Set a relay" }).click();
      await turnField().fill("turn:");
      await saveConnection().click();

      await expect
        .element(page.getByRole("alert").filter({ hasText: "web page" }))
        .toBeInTheDocument();
      await expect
        .element(page.getByRole("alert").filter({ hasText: "Line 1:" }))
        .toBeInTheDocument();
      expect(saved).toHaveLength(0);
    });

    test("pass the accessibility rules", async () => {
      renderDetail(relaysRecord(), () => Promise.resolve());

      await expect.element(serverField()).toBeInTheDocument();
      const section = page
        .getByRole("heading", { name: "Connection settings" })
        .element()
        .closest("div");
      expect(section).not.toBeNull();
      if (section !== null) {
        expectNoAccessibilityViolations(section);
        await expectNoAxeViolations(section);
      }
    });

    test("offer the switch where the build offers its relay switched off, and save its state", async () => {
      const shown = relaysRecord();
      const { saved } = recordingSaves();
      app.render(
        createElement(ManagedConnectionSettings, {
          record: shown,
          onSave: (edits) => savedOver(shown, edits, saved),
          build: () => ({
            kind: "opt-in" as const,
            relay: {
              turnUrl: "turn:site-relay.example.org:3478",
              registrarUrl: "https://registrar.example.org",
            },
          }),
        }),
      );

      await openSections("Connection settings");
      const relaySwitch = page.getByRole("switch", {
        name: DEFAULT_RELAY_SWITCH_LABEL,
      });
      await expect.element(relaySwitch).not.toBeChecked();
      await expect
        .element(relaySwitch)
        .toHaveAccessibleDescription(DEFAULT_RELAY_SWITCH_HELP);
      await userEvent.click(relaySwitch);
      await saveConnection().click();

      await vi.waitFor(() => {
        expect(saved).toHaveLength(1);
      });
      expect(saved[0].defaultRelayOn).toBe(true);
    });
  });

  test("a record with no allowed relays and no relay its runs list does not offer them", async () => {
    renderDetail(relaysRecord(), () => Promise.resolve());

    await expect.element(saveButton()).toBeInTheDocument();
    expect(setButton().query()).toBeNull();
    expect(allowedField().query()).toBeNull();
  });

  test("a record naming an invitation relay offers them though this browser lists none", async () => {
    renderDetail(
      record("acceptor", {
        exchangeFile: composeManagedExchangeFile({
          connection: {
            ...webrtcLocator,
            relay: { turn: ["turn:partner.example.net"] },
          },
          linkageTerms: getDefaultLinkageTerms("County Health Dept"),
        }),
      }),
      () => Promise.resolve(),
    );

    await expect.element(setButton()).toBeInTheDocument();
  });

  test("the allowed relays start as the record's own list, with what they decide, and a change saves the entered list", async () => {
    const { saved, onSave } = recordingSaves();
    renderDetail(relaysRecord(["relay.example.org"]), onSave);

    await expect
      .element(page.getByText(allowedRelaysSummary(["relay.example.org"])))
      .toBeInTheDocument();
    expect(allowedField().query()).toBeNull();
    await expect
      .element(page.getByText(EXCHANGE_ALLOWED_RELAYS_SCOPE))
      .toBeInTheDocument();
    expect(
      page.getByText(CREATED_INVITATION_ALLOWED_RELAYS_SCOPE).query(),
    ).toBeNull();

    await changeButton().click();
    await expect.element(allowedField()).toHaveValue("relay.example.org");
    await allowedField().fill("Relay.Example.org\nbackup.example.org:443");
    await saveButton().click();

    await vi.waitFor(() => {
      expect(saved).toHaveLength(1);
    });
    expect(saved[0].allowedRelays).toEqual([
      "relay.example.org",
      "backup.example.org:443",
    ]);
  });

  test("emptying the allowed relays clears them, and a save that leaves them alone writes none", async () => {
    const { saved, onSave } = recordingSaves();
    renderDetail(relaysRecord(["relay.example.org"]), onSave);

    await saveButton().click();
    await vi.waitFor(() => {
      expect(saved).toHaveLength(1);
    });
    expect(saved[0]).not.toHaveProperty("allowedRelays");

    await changeButton().click();
    await allowedField().fill("");
    await saveButton().click();
    await vi.waitFor(() => {
      expect(saved).toHaveLength(2);
    });
    expect(saved[1].allowedRelays).toBeNull();
  });

  test("a record allowing no relay says so, and an untouched save keeps it", async () => {
    const { saved, onSave } = recordingSaves();
    renderDetail(relaysRecord([]), onSave);

    await expect
      .element(page.getByText(NO_ALLOWED_RELAY_SUMMARY))
      .toBeInTheDocument();
    await expect.element(removeButton()).toBeInTheDocument();
    await changeButton().click();
    await expect.element(allowedField()).toHaveValue("");
    await expect
      .element(page.getByText(NO_ALLOWED_RELAY_NOTE))
      .toBeInTheDocument();
    await saveButton().click();
    await vi.waitFor(() => {
      expect(saved).toHaveLength(1);
    });
    expect(saved[0]).not.toHaveProperty("allowedRelays");
  });

  test.each([
    ["an empty list", []],
    ["a list", ["relay.example.org"]],
  ] as const)(
    "removing %s saves the setting absent, so runs use no restriction",
    async (_case, allowedRelays) => {
      const { saved, onSave } = recordingSaves();
      const stored = relaysRecord(allowedRelays);
      renderDetail(stored, onSave);

      await removeButton().click();
      await expect.element(setButton()).toHaveFocus();
      await expect
        .element(page.getByText(ALLOWED_RELAYS_UNSET_SUMMARY))
        .toBeInTheDocument();
      await saveButton().click();

      await vi.waitFor(() => {
        expect(saved).toHaveLength(1);
      });
      expect(saved[0].allowedRelays).toBeNull();
      const edited = applyManagedExchangeLocalEdits(stored, saved[0]);
      expect(edited.exchangeFile.connection).not.toHaveProperty(
        "allowedRelays",
      );
      expect(managedAllowedRelays(edited.exchangeFile)).toBeUndefined();
    },
  );

  test.each([
    ["an empty list", [], ""],
    ["a list", ["relay.example.org"], "relay.example.org"],
  ] as const)(
    "opening the field after removing %s gives it back with the stored list",
    async (_case, allowedRelays, text) => {
      const { saved, onSave } = recordingSaves();
      renderDetail(relaysRecord(allowedRelays), onSave);

      await removeButton().click();
      await setButton().click();
      await expect.element(allowedField()).toBeEnabled();
      await expect.element(allowedField()).toHaveValue(text);

      await saveButton().click();
      await vi.waitFor(() => {
        expect(saved).toHaveLength(1);
      });
      expect(saved[0]).not.toHaveProperty("allowedRelays");
    },
  );

  test("the line passes the accessibility rules, set", async () => {
    renderDetail(relaysRecord(["relay.example.org"]), () => Promise.resolve());

    await expect.element(changeButton()).toBeInTheDocument();
    const settings = page
      .getByRole("heading", { name: "Local settings" })
      .element()
      .closest("div");
    expect(settings).not.toBeNull();
    if (settings !== null) {
      expectNoAccessibilityViolations(settings);
      await expectNoAxeViolations(settings);
    }
  });
});

describe("managed exchange detail run history", () => {
  test("a window the schedule skipped is named on the page, with no run to account for", async () => {
    app.render(
      managedDetail({
        record: record("inviter", {
          lastRun: { at: "2026-07-01T09:00:00.000Z", outcome: "skipped" },
        }),
      }),
    );

    await expect
      .element(page.getByRole("heading", { name: "Run history" }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Skipped", { exact: false }))
      .toBeInTheDocument();
    // The window had no run to stop, so the page says that rather than the
    // stopped-run line every failed run takes.
    await expect
      .element(page.getByText("no run was started", { exact: false }))
      .toBeInTheDocument();
  });
});

describe("managed exchange detail recent runs, partner schedule, and relay section", () => {
  function renderDetail(shown: ManagedExchangeRecord) {
    app.render(
      managedDetail({
        record: shown,
      }),
    );
  }

  /** A record that has recorded `count` runs through the store's own write,
   * one a day from 1 July 2026, each a failure of `kind`. */
  function recordWithRuns(
    count: number,
    kind: ManagedExchangeFailureKind = "transport",
  ): ManagedExchangeRecord {
    let stored: ManagedExchangeRecord = record("inviter");
    for (let day = 1; day <= count; day += 1) {
      const at = new Date(Date.UTC(2026, 6, day, 9)).toISOString();
      stored = applyManagedExchangeLastRun(
        stored,
        { at, outcome: "failed", failureKind: kind },
        Date.parse(at),
      );
    }
    return stored;
  }

  function historyItems(): Array<Element> {
    return page
      .getByRole("list", { name: "Recent runs" })
      .getByRole("listitem")
      .elements();
  }

  afterEach(() => {
    window.localStorage.clear();
  });

  test("lists the kept runs newest first, each with its failure kind, up to the bound", async () => {
    const stored = applyManagedExchangeLastRun(
      recordWithRuns(MAX_RECENT_RUNS + 2),
      { at: "2026-07-20T09:00:00.000Z", outcome: "missed" },
      Date.parse("2026-07-20T09:00:00.000Z"),
    );
    renderDetail(stored);

    await expect
      .element(page.getByRole("list", { name: "Recent runs" }))
      .toBeInTheDocument();
    const items = historyItems();
    expect(items).toHaveLength(MAX_RECENT_RUNS);
    expect(items[0].textContent).toMatch(/^Partner did not arrive - /);
    expect(items[1].textContent).toMatch(/^Failed: the connection failed - /);
    const kept = stored.recentRuns ?? [];
    expect(kept.map((run) => run.at)).toEqual(
      [...kept.map((run) => run.at)].sort().reverse(),
    );
    items.forEach((item, index) => {
      expect(item.textContent).toContain(
        dateTimeLabel(new Date(kept[index].at)),
      );
    });
    await expect
      .element(
        page.getByText(`Up to ${String(MAX_RECENT_RUNS)} runs, newest first.`, {
          exact: false,
        }),
      )
      .toBeInTheDocument();
  });

  test("says once, above the list, what the runs that succeeded disclosed, and how many records each matched", async () => {
    const runs = [41, 7].reduce(
      (stored, count, index) =>
        applyManagedExchangeLastRun(
          stored,
          {
            at: `2026-07-2${String(index)}T09:00:00.000Z`,
            outcome: "succeeded",
            matchedRecords: { count },
          },
          Date.parse(`2026-07-2${String(index)}T09:00:00.000Z`),
        ),
      recordWithRuns(1),
    );
    renderDetail(runs);

    const line = page.getByText(SUCCEEDED_RUNS_DISCLOSURE, { exact: true });
    await expect.element(line).toBeInTheDocument();
    const list = page.getByRole("list", { name: "Recent runs" }).element();
    expect(
      line.element().compareDocumentPosition(list) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(list.textContent).not.toContain(SUCCEEDED_DISCLOSURE);
    const items = historyItems();
    expect(items[0].textContent).toContain("7 matched records");
    expect(items[1].textContent).toContain("41 matched records");
    expect(items[2].textContent).toContain("did not complete");
  });

  test("says nothing of runs that succeeded where none has", async () => {
    renderDetail(recordWithRuns(2));
    await expect
      .element(page.getByRole("list", { name: "Recent runs" }))
      .toBeInTheDocument();
    expect(document.body.textContent).not.toContain("Each run that succeeded");
  });

  test("a record without recentRuns shows the one run it holds", async () => {
    renderDetail(
      record("inviter", {
        lastRun: {
          at: "2026-07-01T09:00:00.000Z",
          outcome: "failed",
          failureKind: "terms-change",
        },
      }),
    );

    await expect
      .element(page.getByRole("list", { name: "Recent runs" }))
      .toBeInTheDocument();
    const items = historyItems();
    expect(items).toHaveLength(1);
    expect(items[0].textContent).toMatch(
      /^Failed: your partner's terms and yours differ - /,
    );
  });

  test("the run history and the schedule come before the settings", async () => {
    renderDetail(
      parseManagedExchangeRecord({
        ...recordWithRuns(1, "input"),
        schedule: {
          anchor: "2026-07-01T09:00:00.000Z",
          intervalDays: 7,
          windowSeconds: 10_800,
          nextWindow: "2026-07-01T09:00:00.000Z",
          consecutiveMisses: 0,
        },
      }),
    );

    await expect
      .element(page.getByRole("heading", { name: "Run history" }))
      .toBeInTheDocument();
    const headings = page
      .getByRole("heading", { level: 2 })
      .elements()
      .map((heading) => heading.textContent);
    const at = (name: string) => {
      const index = headings.indexOf(name);
      expect(index, name).toBeGreaterThanOrEqual(0);
      return index;
    };
    expect(at("Run schedule")).toBeLessThan(at("Run history"));
    expect(at("Run history")).toBeLessThan(at("Configuration"));
    expect(at("Run history")).toBeLessThan(at("Local settings"));
  });

  test("the relay registration section is hidden while the exchange sets no relay", async () => {
    renderDetail(record("inviter"));

    await expect
      .element(page.getByRole("heading", { name: "Run history" }))
      .toBeInTheDocument();
    expect(
      page.getByRole("heading", { name: RELAY_REGISTRATION_TITLE }).query(),
    ).toBeNull();
  });

  test("the relay registration section is shown once the exchange sets a TURN relay", async () => {
    renderDetail(
      record("inviter", {
        ownRelay: {
          turn: ["turns:relay.example.org:443?transport=tcp"],
          stun: [],
        },
      }),
    );

    await expect
      .element(page.getByRole("heading", { name: RELAY_REGISTRATION_TITLE }))
      .toBeInTheDocument();
  });

  test("copies the schedule for the partner as plain text holding no secret", async () => {
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue(undefined);
    try {
      const stored = record("inviter", {
        schedule: {
          anchor: "2026-07-07T14:30:00.000Z",
          intervalDays: 7,
          windowSeconds: 10_800,
          nextWindow: "2026-07-07T14:30:00.000Z",
          consecutiveMisses: 0,
        },
      });
      renderDetail(stored);

      await expect
        .element(
          page.getByRole("heading", {
            name: "Copy this schedule for your partner",
          }),
        )
        .toBeInTheDocument();
      await page
        .getByRole("button", { name: "Copy schedule for your partner" })
        .click();
      await vi.waitFor(() => {
        expect(writeText).toHaveBeenCalledTimes(1);
      });
      const scheduleSection = page
        .getByRole("heading", { name: "Run schedule" })
        .element()
        .closest("div");
      expect(scheduleSection).not.toBeNull();
      if (scheduleSection !== null) {
        expectNoAccessibilityViolations(scheduleSection);
        await expectNoAxeViolations(scheduleSection);
      }
      const copied = String(writeText.mock.calls[0][0]);
      expect(copied).toMatch(/^Schedule for our recurring Alcove exchange\n/);
      expect(copied).toMatch(
        /Next run window opens: \d{4}-\d{2}-\d{2} 14:30 UTC/,
      );
      expect(copied).toContain("Repeats: every 7 days");
      expect(copied).toContain("Each window stays open: 3 hours");
      expect(copied).not.toContain(stored.sharedSecret ?? "unreachable");
      expect(copied).not.toContain(stored.label);
      expect(copied).not.toContain("#");
    } finally {
      writeText.mockRestore();
    }
  });
});

describe("managed exchange detail relay registration", () => {
  test("a pending registration is stated once, in the Relay registration section", async () => {
    app.render(
      managedDetail({
        record: {
          ...record("inviter", {
            relayRegistrationPendingSince: "2026-07-01T09:00:00.000Z",
          }),
          relayRegistrar: {
            url: "https://relay.example.org:8443",
            exchangeId: "riverbend-q3",
          },
        },
      }),
    );

    const pending = page.getByText("Relay key registration pending since", {
      exact: false,
    });
    await expect.element(pending).toBeInTheDocument();
    expect(pending.elements()).toHaveLength(1);
    expect(pending.element().textContent).toMatch(
      /^Enrolled at the relay registrar at /,
    );
  });
});

describe("managed exchange detail accounting of disclosures", () => {
  test("frames each entry as this browser's own unsigned record, never a signed receipt", async () => {
    app.render(
      managedDetail({
        record: record("inviter"),
      }),
    );

    await expect
      .element(
        page.getByText("A run cut off, as by a closed tab, may leave none", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("Records are unsigned and cannot prove", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    // The verify page is linked, not modified.
    const verify = page.getByRole("link", { name: "verify page" });
    await expect.element(verify).toBeInTheDocument();
    expect(verify.element().getAttribute("href")).toBe("/verify");
    // No claim of a signed/non-repudiable receipt appears as a positive assertion.
    expect(
      page.getByText("signed receipt", { exact: true }).query(),
    ).toBeNull();
  });

  test("a never-run exchange states what is recorded here, and offers no export", async () => {
    // A device that imported the exchange from a backup file holds no accounting
    // -- the artifact does not contain one -- so an unqualified "it has disclosed
    // nothing" would be treated there as the partnership's whole disclosure history.
    app.render(
      managedDetail({
        record: record("inviter"),
      }),
    );

    await expect
      .element(
        page.getByText("No run has filed a disclosure here yet.", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "or from a backup made by an earlier version of this app, does not bring its earlier accounting",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    // The claim the copy must never make on its own: that the exchange itself
    // disclosed nothing.
    expect(
      page.getByText("it has disclosed nothing", { exact: false }).query(),
    ).toBeNull();
    expect(
      page.getByRole("button", { name: /Export this accounting/ }).query(),
    ).toBeNull();
    expect(
      page.getByText("Export it to keep a copy", { exact: false }).query(),
    ).toBeNull();
  });

  test.each([
    { failureKind: "cancelled" as const, how: "an operator cancelled it" },
    { failureKind: "transport" as const, how: "the connection dropped" },
  ])(
    "an empty accounting beside a run that stopped when $how does not deny the send",
    async ({ failureKind }) => {
      // A run that stopped after sending files its entry best-effort, and a filing
      // that fails there is reported to the diagnostic log alone (see
      // docs/spec/MANAGED_DISCLOSURE_ACCOUNTING.md,
      // "When an entry is written"), so an
      // empty accounting is not evidence the payload never left this browser.
      app.render(
        managedDetail({
          record: record("inviter", {
            lastRun: {
              at: "2026-07-01T09:00:00.000Z",
              outcome: "failed",
              failureKind,
            },
          }),
        }),
      );

      await expect
        .element(
          page.getByText("The last run did not complete.", {
            exact: false,
          }),
        )
        .toBeInTheDocument();
      await expect
        .element(
          page.getByText("does not show that nothing was sent", {
            exact: false,
          }),
        )
        .toBeInTheDocument();
      // The limit is stated in the run history's own words for the same run, so
      // the two sections of this page cannot say different things about it.
      expect(
        page
          .getByText(
            "Whether any data reached your partner is not recorded here",
            {
              exact: false,
            },
          )
          .elements(),
      ).toHaveLength(2);
      // The plain empty state, which displays as an absence of disclosures, is the
      // one this run must not get.
      expect(
        page
          .getByText("No run has filed a disclosure here yet", {
            exact: false,
          })
          .query(),
      ).toBeNull();
    },
  );

  test("an accounting emptied beside a completed run states the emptiness, not an absence of runs", async () => {
    // What a recovery reset leaves: the entries destroyed, the record's own run
    // history still holding the run that filed them. An auditor reads this surface,
    // so the copy must not show a deliberate destruction as "nothing has run".
    app.render(
      managedDetail({
        record: record("inviter", {
          lastRun: { at: "2026-07-01T09:00:00.000Z", outcome: "succeeded" },
        }),
      }),
    );

    // The run the record remembers is on the same screen, which is what makes the
    // flat claim false here.
    await expect.element(page.getByText(/^Succeeded - /)).toBeInTheDocument();
    expect(
      page
        .getByText("No run has filed a disclosure here yet", {
          exact: false,
        })
        .query(),
    ).toBeNull();
    // What is true instead: the copy is empty, and the two ways an operator
    // reaches an empty copy after a run has filed one.
    await expect
      .element(
        page.getByText("This accounting is empty although a run completed", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("It may have been cleared", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("restored from a file without its accounting", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    // The state is still an empty one: nothing to export, and no recovery arm --
    // the read succeeded and refused nothing.
    expect(
      page.getByRole("button", { name: /Export this accounting/ }).query(),
    ).toBeNull();
    expect(
      page.getByRole("button", { name: "Start a fresh accounting" }).query(),
    ).toBeNull();
  });

  test("the entries are not built again when the page renders again", async () => {
    const accounting = appendDisclosureRecord(
      undefined,
      await disclosureRecord(),
    );
    const [entry] = disclosureEntries(accounting);
    let reads = 0;
    const counted = {
      version: accounting.version,
      get entries() {
        reads += 1;
        return accounting.entries;
      },
    };
    app.render(
      managedDetail({
        record: record("inviter"),
        accountingRead: { kind: "accounting", accounting: counted },
      }),
    );
    const toggle = page.getByRole("button", { name: entry.when, exact: false });
    await expect.element(toggle).toBeInTheDocument();
    const rendered = reads;

    await toggle.click();

    await expect.element(page.getByText("MOU-2025-0042")).toBeVisible();
    expect(reads).toBe(rendered);
  });

  test("a run that stopped after sending is marked partial without opening the entry", async () => {
    // The list shows one collapsed line per entry, so an accounting read off the
    // list must not take an unconfirmed send for a delivered one. The mark rides
    // the toggle's own name, which is also what a screen reader announces.
    const accounting = appendDisclosureRecord(
      undefined,
      await disclosureRecord({ outcome: "receipt-swap-terminated" }),
    );
    const [entry] = disclosureEntries(accounting);
    app.render(
      managedDetail({
        record: record("inviter"),
        accountingRead: { kind: "accounting", accounting },
      }),
    );

    expect(entry.partial).toBe(true);
    const toggle = page.getByRole("button", {
      name: `${entry.when} - ${PARTIAL_DISCLOSURE_LABEL}`,
      exact: false,
    });
    await expect.element(toggle).toBeInTheDocument();
    await expect
      .element(page.getByText("1 of them stopped before the run finished"))
      .toBeInTheDocument();

    await toggle.click();

    // Opened, the entry states what it cannot attest beside the outcome it holds.
    await expect
      .element(
        page.getByText("Disclosed, then stopped before the run finished"),
      )
      .toBeVisible();
    await expect
      .element(
        page.getByText("Whether your partner received them is not confirmed", {
          exact: false,
        }),
      )
      .toBeVisible();
  });

  test("a filed disclosure opens to the facts of that run, with the partner escaped", async () => {
    // The record keeps the partner's identity byte-exact for the cross-party
    // validation, so this surface is where the bidi override becomes visible.
    const accounting = appendDisclosureRecord(
      undefined,
      await disclosureRecord({ partnerIdentity: "Riverbend‮Schools" }),
    );
    const [entry] = disclosureEntries(accounting);
    app.render(
      managedDetail({
        record: record("inviter"),
        accountingRead: { kind: "accounting", accounting },
      }),
    );

    // The entry is named by its own instant, and the partner reaches the DOM
    // escaped -- in the collapsed summary and again in the opened row.
    const toggle = page.getByRole("button", {
      name: entry.when,
      exact: false,
    });
    await expect.element(toggle).toBeInTheDocument();
    expect(
      page.getByText("Riverbend\\u202eSchools").elements().length,
    ).toBeGreaterThan(0);

    await toggle.click();

    await expect.element(page.getByText("MOU-2025-0042")).toBeVisible();
    await expect
      .element(page.getByText("Evaluate shared program enrollment"))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: /Export this accounting/ }))
      .toBeInTheDocument();
    // The count states whose account it is, and the footer's export offer stands
    // where the export button that honors it does.
    await expect
      .element(page.getByText("1 disclosure recorded in this browser."))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Export it to keep a copy", { exact: false }))
      .toBeInTheDocument();
  });

  test("two disclosures sharing a createdAt open and close independently", async () => {
    // createdAt is millisecond-resolution and not guaranteed unique across runs;
    // only the record's own bindingNonce distinguishes them, so the view must key
    // and toggle on it rather than on the shared instant.
    const sharedCreatedAt = "2026-07-01T09:00:00.000Z";
    const accounting = appendDisclosureRecord(
      appendDisclosureRecord(
        undefined,
        await disclosureRecord({
          partnerIdentity: "Riverbend Schools",
          createdAt: sharedCreatedAt,
          recordsExposed: 11,
        }),
      ),
      await disclosureRecord({
        partnerIdentity: "Falls County Clinic",
        createdAt: sharedCreatedAt,
        recordsExposed: 23,
      }),
    );
    app.render(
      managedDetail({
        record: record("inviter"),
        accountingRead: { kind: "accounting", accounting },
      }),
    );

    await expect
      .element(page.getByText("2 disclosures recorded in this browser."))
      .toBeInTheDocument();

    const firstToggle = page.getByRole("button", {
      name: "Riverbend Schools",
      exact: false,
    });
    const secondToggle = page.getByRole("button", {
      name: "Falls County Clinic",
      exact: false,
    });

    await secondToggle.click();

    await expect.element(page.getByText("23", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText("11", { exact: true }))
      .not.toBeVisible();

    await firstToggle.click();

    await expect.element(page.getByText("11", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText("23", { exact: true }))
      .not.toBeVisible();
  });

  test("an accounting that could not be read is never shown as an empty one", async () => {
    app.render(
      managedDetail({
        record: record("inviter"),
        accountingRead: { kind: "unreadable", stored: undefined },
      }),
    );

    await expect
      .element(page.getByText("This accounting could not be read"))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("does not mean nothing was disclosed", { exact: false }),
      )
      .toBeInTheDocument();
    // The empty-accounting copy would be a claim this read cannot support.
    expect(
      page
        .getByText("copy of the accounting is empty", { exact: false })
        .query(),
    ).toBeNull();
  });

  test("an unreadable accounting names the upgrade case and offers no remedy it cannot deliver", async () => {
    app.render(
      managedDetail({
        record: record("inviter"),
        accountingRead: { kind: "unreadable", stored: undefined },
      }),
    );

    // The cause an operator can act on, and the two accurate limits: nothing to
    // export from this state, and copies only outside this browser.
    await expect
      .element(page.getByText("could not convert them", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("no export of it from here", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "record file you downloaded or that a run wrote to the folder you chose, and any backup file made before this",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    // The export affordance is absent, so no copy may point at one -- including
    // the standing footer's offer, which would contradict the alert above it.
    expect(
      page.getByRole("button", { name: /Export this accounting/ }).query(),
    ).toBeNull();
    expect(
      page.getByText("Export it to keep a copy", { exact: false }).query(),
    ).toBeNull();
    // The rest of the footer stands: a record file downloaded at a run's
    // completion is still checkable, which is the only remedy this state has.
    await expect
      .element(
        page.getByText("Kept in this browser until you remove the exchange", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("link", { name: "verify page" }))
      .toBeInTheDocument();
  });
});

/**
 * The recovery affordance on an accounting this build can no longer read -- an
 * app upgrade moved the record version, leaving the entries at rest and every
 * later run filing nothing. The two arms are tested for what each alone does NOT
 * do: the export retains the record but leaves the store un-appendable, and the
 * reset restores appendability but destroys the record. The export must come
 * first, hand over the stored form verbatim, and the reset must always confirm.
 */
describe("recovering an accounting this version cannot read", () => {
  /** Entries as an upgrade leaves them at rest: the record's own fields, under a
   * version this build does not admit. */
  async function strandedEntries(): Promise<Array<unknown>> {
    const filed = await disclosureRecord({
      partnerIdentity: "Riverbend Schools",
    });
    return [{ ...filed, version: `${filed.version}-moved` }];
  }

  test("offers the export before the reset, and names why the reset is needed", async () => {
    const entries = await strandedEntries();
    app.render(
      managedDetail({
        record: record("inviter"),
        accountingRead: {
          kind: "unreadable",
          stored: { version: DISCLOSURE_ACCOUNTING_VERSION, entries },
        },
      }),
    );

    const download = page.getByRole("button", {
      name: /Download stored records/,
    });
    const reset = page.getByRole("button", {
      name: "Start a fresh accounting",
    });
    await expect.element(download).toBeInTheDocument();
    await expect.element(reset).toBeInTheDocument();
    // The order IS the affordance: the export does not restore appendability and
    // the reset destroys what the export would have saved, so the screen must not
    // reach the destructive arm first.
    expect(
      download.element().compareDocumentPosition(reset.element()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // The consequence an operator cannot see for themselves: a still-scheduled
    // exchange keeps disclosing and files nothing until this is cleared.
    await expect
      .element(
        page.getByText("runs still disclose but file no record here", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    // The claim the state held when it had no way out.
    expect(
      page.getByText("no export of it from here", { exact: false }).query(),
    ).toBeNull();
    // Nor the opposite direction's copy: this build is the current one, so
    // nothing here tells the operator to reload a page that is behind.
    expect(
      page.getByText("older version of Alcove", { exact: false }).query(),
    ).toBeNull();
  });

  test("the export hands over the stored entries verbatim, not a reading of them", async () => {
    const entries = await strandedEntries();
    const downloads = captureDownloads();
    try {
      app.render(
        managedDetail({
          record: record("inviter"),
          accountingRead: {
            kind: "unreadable",
            stored: { version: DISCLOSURE_ACCOUNTING_VERSION, entries },
          },
        }),
      );

      await page
        .getByRole("button", { name: /Download stored records/ })
        .click();

      // The click's handler downloads inside the event dispatch, so the anchor
      // has fired by the time it resolves; only the capture's read of the blob
      // is still outstanding, and it is awaited rather than polled for.
      await downloads.settled();
      expect(downloads.captured).toHaveLength(1);
      expect(downloads.captured[0].fileName).toMatch(
        /^alcove-disclosures-stored-.*\.json$/,
      );
      // Deep equality against what was staged at rest: the file loses no entry
      // and no field, which is the export's only claim.
      expect(JSON.parse(downloads.captured[0].text)).toEqual({
        version: DISCLOSURE_ACCOUNTING_VERSION,
        entries,
      });
    } finally {
      downloads.restore();
    }
  });

  test("the export of an accounting an earlier build filed names the version it was stored at", async () => {
    const entries = await strandedEntries();
    const downloads = captureDownloads();
    try {
      app.render(
        managedDetail({
          record: record("inviter"),
          accountingRead: {
            kind: "unreadable",
            stored: { version: "alcove-disclosure-accounting/v2", entries },
            fromEarlierRelease: true,
          },
        }),
      );

      await page
        .getByRole("button", { name: /Download stored records/ })
        .click();

      await downloads.settled();
      expect(downloads.captured).toHaveLength(1);
      expect(JSON.parse(downloads.captured[0].text)).toEqual({
        version: "alcove-disclosure-accounting/v2",
        entries,
      });
    } finally {
      downloads.restore();
    }
  });

  test("the reset destroys nothing until the confirm is taken, and says what it destroys and keeps", async () => {
    const onResetAccounting = vi.fn(() => Promise.resolve());
    app.render(
      managedDetail({
        record: record("inviter"),
        accountingRead: {
          kind: "unreadable",
          stored: {
            version: DISCLOSURE_ACCOUNTING_VERSION,
            entries: await strandedEntries(),
          },
        },
        host: {
          resetAccounting: onResetAccounting,
        },
      }),
    );

    await page
      .getByRole("button", { name: "Start a fresh accounting" })
      .click();

    // Opening the confirm is not the act, so a read of this surface destroys
    // nothing.
    expect(onResetAccounting).not.toHaveBeenCalled();
    await expect
      .element(page.getByText("destroyed permanently", { exact: false }))
      .toBeInTheDocument();
    // What is KEPT, which is what separates this from deleting the exchange.
    await expect
      .element(
        page.getByText(
          "The exchange and its terms, secret, schedule, and run history are kept",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    // The export is offered once more here, where it is last available.
    await expect
      .element(
        page.getByText("You have not downloaded the stored records", {
          exact: false,
        }),
      )
      .toBeInTheDocument();

    await page.getByRole("button", { name: "Remove these records" }).click();

    await vi.waitFor(() => expect(onResetAccounting).toHaveBeenCalledTimes(1));
  });

  test("the confirm's re-offered export leaves one button under that name, not two", async () => {
    app.render(
      managedDetail({
        record: record("inviter"),
        accountingRead: {
          kind: "unreadable",
          stored: {
            version: DISCLOSURE_ACCOUNTING_VERSION,
            entries: await strandedEntries(),
          },
        },
      }),
    );
    const download = () =>
      page.getByRole("button", { name: /Download stored records/ });
    await expect.element(download()).toBeInTheDocument();
    expect(download().elements()).toHaveLength(1);

    await page
      .getByRole("button", { name: "Start a fresh accounting" })
      .click();

    // The confirm renders OVER the surface rather than replacing it, so leaving
    // both mounted puts two buttons under one accessible name: a screen reader
    // user hears the same action twice with nothing to tell them apart, and
    // cannot know which one the confirm is re-offering. Queried by role and
    // name, which is how that user reaches it.
    await expect
      .element(page.getByRole("button", { name: "Remove these records" }))
      .toBeInTheDocument();
    expect(download().elements()).toHaveLength(1);

    // And it is the confirm's own copy that stands beside it, so the one button
    // left is the re-offer rather than the withdrawn outer one.
    await expect
      .element(
        page.getByText("You have not downloaded the stored records", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
  });

  test("the confirm stops warning about the download once it has been taken", async () => {
    const downloads = captureDownloads();
    try {
      app.render(
        managedDetail({
          record: record("inviter"),
          accountingRead: {
            kind: "unreadable",
            stored: {
              version: DISCLOSURE_ACCOUNTING_VERSION,
              entries: await strandedEntries(),
            },
          },
        }),
      );

      await page
        .getByRole("button", { name: /Download stored records/ })
        .click();
      await page
        .getByRole("button", { name: "Start a fresh accounting" })
        .click();

      // The prompt tracks the click alone -- the browser reports nothing back
      // about the saved file -- so what replaces the warning is an instruction to
      // check for it, never a claim that it is saved.
      expect(
        page
          .getByText("You have not downloaded the stored records", {
            exact: false,
          })
          .query(),
      ).toBeNull();
      await expect
        .element(
          page.getByText("reached your downloads folder", { exact: false }),
        )
        .toBeInTheDocument();
    } finally {
      downloads.restore();
    }
  });

  test("a reset that fails keeps the confirm open and says nothing was deleted", async () => {
    app.render(
      managedDetail({
        record: record("inviter"),
        accountingRead: {
          kind: "unreadable",
          stored: {
            version: DISCLOSURE_ACCOUNTING_VERSION,
            entries: await strandedEntries(),
          },
        },
        host: {
          resetAccounting: () => Promise.reject(new Error("store failed")),
        },
      }),
    );

    await page
      .getByRole("button", { name: "Start a fresh accounting" })
      .click();
    await page.getByRole("button", { name: "Remove these records" }).click();

    // A destructive step that did not take must not be treated as one that did: the
    // confirm stands, so the operator retries rather than believing it is done.
    await expect
      .element(page.getByText("That accounting could not be reset").first())
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Remove these records" }))
      .toBeInTheDocument();
  });

  test("an accounting whose stored form is gone too offers the reset and no export", async () => {
    app.render(
      managedDetail({
        record: record("inviter"),
        accountingRead: { kind: "unreadable", stored: undefined },
      }),
    );

    // No download it cannot honor, and the accurate reason for its absence.
    expect(
      page.getByRole("button", { name: /Download stored records/ }).query(),
    ).toBeNull();
    await expect
      .element(page.getByText("no export of it from here", { exact: false }))
      .toBeInTheDocument();
    // The reset still stands: it is what lets the exchange file disclosures again.
    await page
      .getByRole("button", { name: "Start a fresh accounting" })
      .click();

    await expect
      .element(page.getByText("nothing to download first", { exact: false }))
      .toBeInTheDocument();
  });

  test("an accounting this version can read has no recovery affordance", async () => {
    const accounting = appendDisclosureRecord(
      undefined,
      await disclosureRecord(),
    );
    app.render(
      managedDetail({
        record: record("inviter"),
        accountingRead: { kind: "accounting", accounting },
      }),
    );

    // The readable accounting is untouched: its own CSV export stands, and
    // neither recovery arm is reachable from it.
    await expect
      .element(page.getByRole("button", { name: /Export this accounting/ }))
      .toBeInTheDocument();
    expect(
      page.getByRole("button", { name: /Download stored records/ }).query(),
    ).toBeNull();
    expect(
      page.getByRole("button", { name: "Start a fresh accounting" }).query(),
    ).toBeNull();
  });
});

/** The refusal migrating `document` under `migrations` raises. */
function migrationRefusal(
  document: Record<string, unknown>,
  migrations: FormatMigrations<string>,
): FormatMigrationError {
  try {
    migrateOnRead(document, migrations);
  } catch (error) {
    if (error instanceof FormatMigrationError) return error;
  }
  throw new Error("the document was not refused");
}

describe("why an accounting or its note could not be read", () => {
  function renderReads(
    accountingRead: DisclosureAccountingRead,
    unfiledDisclosureRead: UnfiledDisclosureRead,
  ) {
    app.render(
      managedDetail({
        record: record("inviter"),
        accountingRead,
        unfiledDisclosureRead,
      }),
    );
  }

  test("a failed migration of the accounting shows its refusal, naming no value", async () => {
    const filed = await disclosureRecord({
      partnerIdentity: "Riverbend Schools",
    });
    const refusal = migrationRefusal(
      { version: "alcove-disclosure-accounting/v1", entries: [filed] },
      DISCLOSURE_ACCOUNTING_MIGRATIONS,
    );

    renderReads(
      { kind: "unreadable", stored: undefined, migrationFailure: refusal },
      { kind: "none" },
    );

    await expect.element(page.getByText(refusal.message)).toBeInTheDocument();
    await expect
      .element(page.getByText("This accounting could not be read"))
      .toBeInTheDocument();
    for (const value of ["Riverbend Schools", filed.bindingNonce])
      expect(document.body.textContent).not.toContain(value);
  });

  test("a damaged accounting shows no refusal of a migration", async () => {
    renderReads({ kind: "unreadable", stored: undefined }, { kind: "none" });

    await expect
      .element(page.getByText("This accounting could not be read"))
      .toBeInTheDocument();
    expect(
      page.getByText("could not move it to version", { exact: false }).query(),
    ).toBeNull();
  });

  test("a failed migration of the note shows its refusal, naming no value", async () => {
    const filed = await disclosureRecord({
      partnerIdentity: "Riverbend Schools",
    });
    const refusal = migrationRefusal(
      {
        version: "alcove-unfiled-disclosure/v1",
        entries: [{ at: filed.createdAt, record: filed }],
      },
      UNFILED_DISCLOSURE_MIGRATIONS,
    );

    renderReads(
      { kind: "none" },
      { kind: "unreadable", migrationFailure: refusal },
    );

    await expect.element(page.getByText(refusal.message)).toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "the accounting below may be missing at least one entry",
          {
            exact: false,
          },
        ),
      )
      .toBeInTheDocument();
    for (const value of [
      "Riverbend Schools",
      filed.bindingNonce,
      filed.createdAt,
    ])
      expect(document.body.textContent).not.toContain(value);
  });

  test("an accounting a newer version wrote asks for a reload, offering no reset and no download", async () => {
    renderReads({ kind: "stale-page", stored: undefined }, { kind: "none" });

    await expect
      .element(
        page.getByText("running an older version of Alcove", { exact: false }),
      )
      .toBeInTheDocument();
    expect(
      page.getByRole("button", { name: "Start a fresh accounting" }).query(),
    ).toBeNull();
    expect(
      page
        .getByRole("button", { name: "Download stored records (JSON)" })
        .query(),
    ).toBeNull();
    expect(
      page.getByText("could not convert them", { exact: false }).query(),
    ).toBeNull();
  });

  test("an accounting an earlier release filed names that release and offers the download, then the reset", async () => {
    const filed = await disclosureRecord();
    renderReads(
      {
        kind: "unreadable",
        stored: {
          version: DISCLOSURE_ACCOUNTING_VERSION,
          entries: [{ ...filed, version: "alcove-exchange-record/v12" }],
        },
        fromEarlierRelease: true,
      },
      { kind: "none" },
    );

    await expect
      .element(
        page.getByText(
          "are from an earlier version of Alcove, and this version cannot read them",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("button", {
          name: "Download stored records (JSON)",
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Start a fresh accounting" }))
      .toBeInTheDocument();
    for (const text of [
      "running an older version of Alcove",
      "Reload this page",
      "They are damaged",
    ])
      expect(page.getByText(text, { exact: false }).query()).toBeNull();
  });

  test("a note a newer version wrote asks for a reload", async () => {
    renderReads({ kind: "none" }, { kind: "stale-page" });

    await expect
      .element(
        page.getByText("its record may not have been saved", { exact: false }),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "Reload this page to see which run (a run under way ends).",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
  });

  test("a damaged note shows no refusal of a migration", async () => {
    renderReads({ kind: "none" }, { kind: "unreadable" });

    await expect
      .element(
        page.getByText(
          "the accounting below may be missing at least one entry",
          {
            exact: false,
          },
        ),
      )
      .toBeInTheDocument();
    expect(
      page.getByText("could not move it to version", { exact: false }).query(),
    ).toBeNull();
  });
});

/**
 * The reverse skew: entries a NEWER build filed, read by a page still running the
 * code it loaded with. The app makes this reachable -- a new deployment's worker
 * waits rather than swapping code under a running tab -- and the records are fine,
 * so the destructive arm would destroy what the current build reads. What the
 * operator needs here is the reload, which is all this state offers besides the
 * harmless export.
 */
describe("an accounting a newer version of the app filed", () => {
  /** Entries as a later build leaves them at rest: this app's own record fields,
   * under the record version one ordinal ahead of this build's. */
  async function entriesFromALaterBuild(): Promise<Array<unknown>> {
    const filed = await disclosureRecord({
      partnerIdentity: "Riverbend Schools",
    });
    return [{ ...filed, version: neighbouringRecordVersion(1) }];
  }

  const stalePage = (entries: Array<unknown>) =>
    managedDetail({
      record: record("inviter"),
      accountingRead: {
        kind: "stale-page",
        stored: { version: DISCLOSURE_ACCOUNTING_VERSION, entries },
      },
    });

  test("names the page as the stale side and asks for a reload", async () => {
    app.render(stalePage(await entriesFromALaterBuild()));

    await expect
      .element(
        page.getByText("running an older version of Alcove", { exact: false }),
      )
      .toBeInTheDocument();
    // The remedy, and the one cost of taking it on a surface that sits below the
    // run controls.
    await expect
      .element(
        page.getByText("Reload to use the current version", { exact: false }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText("a run under way ends", { exact: false }))
      .toBeInTheDocument();
    // Why it is urgent rather than cosmetic: this build's read failure is an
    // append failure too, so a run from this page would file nothing.
    await expect
      .element(
        page.getByText("runs from this page file none here", { exact: false }),
      )
      .toBeInTheDocument();
  });

  test("offers no reset, and does not blame an upgrade for records this app reads", async () => {
    app.render(stalePage(await entriesFromALaterBuild()));

    // The finding this state exists for: the destructive arm was offered under
    // copy blaming an app upgrade, over records the current build reads fine.
    expect(
      page.getByRole("button", { name: "Start a fresh accounting" }).query(),
    ).toBeNull();
    expect(
      page
        .getByText("could not convert them", {
          exact: false,
        })
        .query(),
    ).toBeNull();
    // The stranded state's remedy sentence goes with it: nothing here says the
    // records have to be cleared before this exchange files again.
    expect(
      page.getByText("Until it is cleared", { exact: false }).query(),
    ).toBeNull();
  });

  test("never renders as an empty accounting, and keeps the harmless export", async () => {
    const entries = await entriesFromALaterBuild();
    const downloads = captureDownloads();
    try {
      app.render(stalePage(entries));

      // "Nothing was disclosed" is a claim this read refutes rather than
      // supports, and the CSV speaks for entries this build did not read.
      expect(
        page
          .getByText("copy of the accounting is empty", { exact: false })
          .query(),
      ).toBeNull();
      expect(
        page.getByRole("button", { name: /Export this accounting/ }).query(),
      ).toBeNull();

      await page
        .getByRole("button", { name: /Download stored records/ })
        .click();

      // The click's handler downloads inside the event dispatch, so the anchor
      // has fired by the time it resolves; only the capture's read of the blob
      // is still outstanding, and it is awaited rather than polled for.
      await downloads.settled();
      expect(downloads.captured).toHaveLength(1);
      // The same stored-form export the other direction hands over: verbatim, so
      // it asserts nothing about entries this build cannot read.
      expect(JSON.parse(downloads.captured[0].text)).toEqual({
        version: DISCLOSURE_ACCOUNTING_VERSION,
        entries,
      });
    } finally {
      downloads.restore();
    }
  });
});

/**
 * The state where the accounting was never obtained: the browser's store did not
 * open, or the read did not complete. Its documented cause is transient (another
 * tab holding an older version of the store open), and nothing about it says the
 * stored records are damaged -- so the surface must not route it into the
 * recovery, whose only irreversible arm destroys exactly those records.
 */
describe("an accounting that could not be read at all", () => {
  const unavailable = (onRetryAccountingRead: () => void) =>
    managedDetail({
      record: record("inviter"),
      accountingRead: { kind: "unavailable" },
      host: {
        retryAccountingRead: onRetryAccountingRead,
      },
    });

  test("is treated as transient, and offers nothing destructive", async () => {
    app.render(unavailable(() => undefined));

    await expect
      .element(page.getByText("could not be read right now", { exact: false }))
      .toBeInTheDocument();
    // Nothing was destroyed, and nothing is claimed about what is stored.
    await expect
      .element(page.getByText("nothing stored was changed", { exact: false }))
      .toBeInTheDocument();
    // The destructive arm is the whole point of the separation: this state has
    // no evidence the records are damaged, so it must not offer to destroy them
    // -- nor the export, which it has nothing to fill.
    expect(
      page.getByRole("button", { name: "Start a fresh accounting" }).query(),
    ).toBeNull();
    expect(
      page.getByRole("button", { name: /Download stored records/ }).query(),
    ).toBeNull();
    // And it is not the app-upgrade copy: nothing here says an upgrade stranded
    // the records or that the exchange can no longer add to them.
    expect(
      page
        .getByText("runs still disclose but file no record here", {
          exact: false,
        })
        .query(),
    ).toBeNull();
  });

  test("never renders as an empty accounting", async () => {
    app.render(unavailable(() => undefined));
    await expect
      .element(page.getByText("could not be read right now", { exact: false }))
      .toBeInTheDocument();

    // "Nothing was disclosed" is a claim, and a read that never reached the
    // store cannot make it. The CSV export speaks for entries too, so it is gone
    // with them.
    expect(
      page
        .getByText("this browser's copy of the accounting is empty", {
          exact: false,
        })
        .query(),
    ).toBeNull();
    expect(
      page.getByRole("button", { name: /Export this accounting/ }).query(),
    ).toBeNull();
  });

  test("the way out is reading again, not a reload that would end a run", async () => {
    const onRetryAccountingRead = vi.fn();
    app.render(unavailable(onRetryAccountingRead));

    await page.getByRole("button", { name: "Try reading it again" }).click();

    await vi.waitFor(() =>
      expect(onRetryAccountingRead).toHaveBeenCalledTimes(1),
    );
  });
});

/**
 * The read still in flight, which every mount of this surface passes through and
 * every retry returns to. No classification has landed, so the surface knows
 * nothing about the accounting yet -- least of all that it is empty, which is the
 * one reading that claims nothing was disclosed.
 */
describe("an accounting read still in flight", () => {
  const inFlight = () =>
    managedDetail({
      record: record("inviter"),
      accountingRead: undefined,
    });

  test("says the read is under way and claims nothing about what is stored", async () => {
    app.render(inFlight());

    await expect
      .element(
        page.getByText("Reading this browser's copy of the accounting", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    // The empty-accounting copy, in either reading, would make a claim on a read
    // that has not happened.
    expect(
      page
        .getByText("copy of the accounting is empty", { exact: false })
        .query(),
    ).toBeNull();
    expect(
      page
        .getByText("no run of this exchange has filed a disclosure here", {
          exact: false,
        })
        .query(),
    ).toBeNull();
    // Nor is it either failed state: nothing here says the records are stranded or
    // that the store refused.
    expect(
      page.getByText("could not be read", { exact: false }).query(),
    ).toBeNull();
  });

  test("offers no affordance, destructive or otherwise", async () => {
    app.render(inFlight());

    // The section itself is on screen, so the absences below are absences from a
    // rendered accounting rather than from an unrendered one.
    await expect
      .element(page.getByText("Reading this browser's copy", { exact: false }))
      .toBeInTheDocument();
    // Every arm belongs to a read that reached a verdict: the CSV export speaks
    // for entries, the recovery pair for a value refused, the retry for a store
    // that did not answer.
    expect(
      page.getByRole("button", { name: /Export this accounting/ }).query(),
    ).toBeNull();
    expect(
      page.getByRole("button", { name: /Download stored records/ }).query(),
    ).toBeNull();
    expect(
      page.getByRole("button", { name: "Start a fresh accounting" }).query(),
    ).toBeNull();
    expect(
      page.getByRole("button", { name: "Try reading it again" }).query(),
    ).toBeNull();
  });
});

describe("the results a scheduled run left for this visit", () => {
  const RUN_AT = "2026-03-01T09:00:00.000Z";
  /** The label the parked results file names are built from. */
  const RESULTS_LABEL = "Riverbend quarterly";
  const RESULTS_CSV = "id,county\nA-19,Riverbend\n";
  /** The title the projected-size notice stands under in the run schedule
   * section. It states a worst case, so it is not asserted as a prediction of
   * what the next run will match. */
  const SIZE_WARNING_TITLE =
    "A result on these terms could exceed what this browser keeps";

  const scheduled = (): ManagedExchangeSchedule => {
    const anchor = new Date(2026, 7, 4, 9, 0, 0, 0).toISOString();
    return {
      anchor,
      intervalDays: 7,
      windowSeconds: 10_800,
      nextWindow: anchor,
      consecutiveMisses: 0,
    };
  };

  /** Render the files kept of earlier runs and the detail sections over one
   * parked-results read, as the exchange's page does, for an exchange that has a
   * schedule unless the caller takes it away. */
  function renderParked(
    parkedResultsRead: ParkedResultsRead | undefined,
    {
      schedule = true,
      folder,
      onRetryParkedResultsRead = () => undefined,
      onClearParkedResults = () => Promise.resolve(),
    }: {
      schedule?: boolean;
      folder?: FileSystemDirectoryHandle;
      onRetryParkedResultsRead?: () => void;
      onClearParkedResults?: () => Promise<void>;
    } = {},
  ) {
    app.render([
      createElement(HeldRunFiles, {
        key: "files",
        runs: [],
        kept: parkedRowPlaces(parkedResultsRead).kept,
      }),
      managedDetail({
        key: "detail",
        record: record("inviter", {
          ...(schedule ? { schedule: scheduled() } : {}),
          ...(folder !== undefined ? { workingDirectoryHandle: folder } : {}),
        }),
        parkedResultsRead,
        host: {
          retryParkedResultsRead: onRetryParkedResultsRead,
          clearParked: onClearParkedResults,
        },
      }),
    ]);
  }

  function parkedRead(): ParkedResultsRead {
    return {
      kind: "parked",
      results: {
        version: PARKED_RESULTS_VERSION,
        entries: [
          {
            kind: "results",
            runAt: RUN_AT,
            fileName: runResultsFileName(RESULTS_LABEL, RUN_AT),
            csv: new Blob([RESULTS_CSV], { type: "text/csv" }),
            matchedRecordCount: 1,
          },
        ],
      },
    };
  }

  test("hands over the results file the run built, under its stamped name", async () => {
    const downloads = captureDownloads();
    try {
      renderParked(parkedRead());

      await expect
        .element(page.getByText("1 matched record", { exact: false }))
        .toBeInTheDocument();
      await page.getByRole("button", { name: "Download result" }).click();

      await downloads.settled();
      expect(downloads.captured).toHaveLength(1);
      expect(downloads.captured[0].fileName).toBe(
        runResultsFileName(RESULTS_LABEL, RUN_AT),
      );
      expect(downloads.captured[0].text).toBe(RESULTS_CSV);
    } finally {
      downloads.restore();
    }
  });

  test.each([
    [
      "with the terms in it",
      false,
      "Download record",
      "The record contains both parties' full terms, including column names " +
        "and matching rules. It contains no rows from either file. Check it " +
        "on the Verify page (opens in a new tab) with the keys.",
    ],
    [
      "from an earlier version, with a terms file",
      true,
      "Download record",
      "Check a record on the Verify page (opens in a new tab) with the keys.",
    ],
  ])(
    "offers a kept record %s under the label and note that fit it",
    async (_name, earlier, label, note) => {
      const file = (fileName: string) => ({ fileName, content: "{}" });
      const read = parkedRead();
      if (read.kind !== "parked") throw new Error("nothing parked");
      const [entry] = read.results.entries;
      if (entry.kind !== "results") throw new Error("no results parked");
      entry.recordFiles = {
        record: file("alcove-record.json"),
        keys: file("alcove-record.keys.json"),
        ...(earlier ? { terms: file("alcove-record.terms.json") } : {}),
      };
      renderParked(read);

      await expect
        .element(page.getByRole("button", { name: `${label}: alcove-record` }))
        .toBeInTheDocument();
      expect(
        document.querySelector(`.${styles.small}:has(a[href="/verify"])`)
          ?.textContent,
      ).toBe(note);
    },
  );

  test("states where the results are, how long they stay, and what removes them", async () => {
    renderParked(parkedRead());
    await expect
      .element(page.getByText(PARKED_RESULTS_RETENTION_NOTE))
      .toBeInTheDocument();
  });

  test("the section goes while nothing is kept, with a schedule too", async () => {
    renderParked({ kind: "none" });
    await expect
      .element(page.getByRole("heading", { name: "Run history" }))
      .toBeVisible();
    expect(
      page.getByRole("heading", { name: "Results from earlier runs" }).query(),
    ).toBeNull();
  });

  test("reports a run this browser would not store the results of, and offers no file", async () => {
    renderParked({
      kind: "parked",
      results: {
        version: PARKED_RESULTS_VERSION,
        entries: [{ kind: "storage-refused", runAt: RUN_AT }],
      },
    });

    await expect
      .element(page.getByText("would not store", { exact: false }))
      .toBeInTheDocument();
    // The run itself stands: the state speaks for the results, not the exchange.
    await expect
      .element(page.getByText("filed its disclosure", { exact: false }))
      .toBeInTheDocument();
    expect(
      page.getByRole("button", { name: "Download result" }).query(),
    ).toBeNull();
  });

  test("offers the signed receipt of a run whose results this browser would not store", async () => {
    const downloads = captureDownloads();
    try {
      renderParked({
        kind: "parked",
        results: {
          version: PARKED_RESULTS_VERSION,
          entries: [
            {
              kind: "storage-refused",
              runAt: RUN_AT,
              receipt: {
                kind: "kept",
                fileName: "alcove-receipt-refused.json",
                receipt: new Blob(['{"signed":true}'], {
                  type: "application/json",
                }),
              },
            },
          ],
        },
      });

      await expect
        .element(page.getByText("would not store", { exact: false }))
        .toBeInTheDocument();
      expect(
        page.getByRole("button", { name: "Download result" }).query(),
      ).toBeNull();
      await page
        .getByRole("button", { name: "Download signed receipt" })
        .click();

      await downloads.settled();
      expect(downloads.captured).toHaveLength(1);
      expect(downloads.captured[0].fileName).toBe(
        "alcove-receipt-refused.json",
      );
      expect(downloads.captured[0].text).toBe('{"signed":true}');
    } finally {
      downloads.restore();
    }
  });

  test("says a refused run's signed receipt is gone too, where it was not kept", async () => {
    renderParked({
      kind: "parked",
      results: {
        version: PARKED_RESULTS_VERSION,
        entries: [
          { kind: "storage-refused", runAt: RUN_AT, receiptNotKept: true },
        ],
      },
    });

    await expect
      .element(
        page.getByText(
          "This browser would not store this run's results or its signed " +
            "receipt, so they are gone.",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    expect(
      page.getByRole("button", { name: "Download signed receipt" }).query(),
    ).toBeNull();
  });

  test("a store that did not answer never renders as nothing being here", async () => {
    renderParked({ kind: "unavailable" });
    await expect
      .element(page.getByText(UNAVAILABLE_PARKED_RESULTS_NOTE))
      .toBeInTheDocument();
    expect(page.getByText(NO_PARKED_RESULTS_NOTE).query()).toBeNull();
  });

  test("the way out of that state is reading again, not a reload that would end a run", async () => {
    const onRetryParkedResultsRead = vi.fn();
    renderParked({ kind: "unavailable" }, { onRetryParkedResultsRead });

    await page.getByRole("button", { name: "Try reading them again" }).click();

    await vi.waitFor(() =>
      expect(onRetryParkedResultsRead).toHaveBeenCalledTimes(1),
    );
  });

  test("a value this build cannot read offers no download and no empty-state note", async () => {
    renderParked({ kind: "unreadable" });

    await expect
      .element(page.getByText(UNREADABLE_PARKED_RESULTS_NOTE))
      .toBeInTheDocument();
    expect(
      page.getByRole("button", { name: "Download result" }).query(),
    ).toBeNull();
    expect(page.getByText(NO_PARKED_RESULTS_NOTE).query()).toBeNull();
    // The retention it states is the one that does not apply to such a value,
    // so it is not left standing above the statement saying so.
    expect(page.getByText(PARKED_RESULTS_RETENTION_NOTE).query()).toBeNull();
  });

  test("a store that did not answer says so on an exchange with no schedule too", async () => {
    renderParked({ kind: "unavailable" }, { schedule: false });

    // Turning a schedule off does not settle what a run parked while it was on,
    // so the section stands here on exactly the reading it stands on elsewhere.
    await expect
      .element(page.getByText(UNAVAILABLE_PARKED_RESULTS_NOTE))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Try reading them again" }))
      .toBeInTheDocument();
  });

  test("an exchange with no schedule and nothing kept renders no section at all", async () => {
    renderParked({ kind: "none" }, { schedule: false });

    // The sections below it are on screen, so this is an absent section rather
    // than an unrendered page.
    await expect
      .element(page.getByRole("heading", { name: "Accounting of disclosures" }))
      .toBeInTheDocument();
    expect(page.getByText(PARKED_RESULTS_RETENTION_NOTE).query()).toBeNull();
    expect(page.getByText(NO_PARKED_RESULTS_NOTE).query()).toBeNull();
  });

  test("an exchange with no schedule renders no section while the read is still in flight", async () => {
    renderParked(undefined, { schedule: false });

    // The sections below it are on screen, so this is an absent section rather
    // than an unrendered page, and no spinner flashes before the read resolves.
    await expect
      .element(page.getByRole("heading", { name: "Accounting of disclosures" }))
      .toBeInTheDocument();
    expect(page.getByText(PARKED_RESULTS_RETENTION_NOTE).query()).toBeNull();
    expect(page.getByText(NO_PARKED_RESULTS_NOTE).query()).toBeNull();
  });

  test("the schedule fields state what a scheduled run will keep here, before it runs", async () => {
    renderParked({ kind: "none" });
    await expect
      .element(page.getByText(PARKED_RESULTS_SCHEDULE_NOTE))
      .toBeInTheDocument();
  });

  test("a run too large to keep is shown as its own state, with no file offered", async () => {
    renderParked({
      kind: "parked",
      results: {
        version: PARKED_RESULTS_VERSION,
        entries: [
          { kind: "too-large", runAt: RUN_AT, resultBytes: 210 * 1024 ** 2 },
        ],
      },
    });

    await expect
      .element(page.getByText("210.0 MB", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("none were kept or cut down to fit", { exact: false }),
      )
      .toBeInTheDocument();
    expect(
      page.getByRole("button", { name: "Download result" }).query(),
    ).toBeNull();
  });

  /** A read whose last run declared counts that project a result past the
   * bound. */
  function projectedPastBound(): ParkedResultsRead {
    return {
      kind: "parked",
      results: {
        version: PARKED_RESULTS_VERSION,
        entries: [
          {
            kind: "results",
            runAt: RUN_AT,
            fileName: runResultsFileName(RESULTS_LABEL, RUN_AT),
            csv: new Blob([RESULTS_CSV], { type: "text/csv" }),
            pairTableFactors: { local: 12_000, partner: 9_000 },
          },
        ],
      },
    };
  }

  test("a projection past the bound is stated once, in the run schedule section, with a folder granted", async () => {
    renderParked(projectedPastBound(), {
      folder: await opfsDirectory("size-warning-granted"),
    });

    await expect
      .element(page.getByText(SIZE_WARNING_TITLE))
      .toBeInTheDocument();
    expect(page.getByText(SIZE_WARNING_TITLE).elements()).toHaveLength(1);
    // It names no action, so it is information.
    expect(alertStatus(page.getByText(SIZE_WARNING_TITLE).element())).toBe(
      "info",
    );
    expect(
      page.getByText("could match up to", { exact: false }).elements(),
    ).toHaveLength(1);
    expect(
      page
        .getByText(
          "A run on these terms could match up to 108,000,000 rows " +
            "(12,000 of your records against 9,000 of your partner's). If a " +
            "run with nobody present cannot write to your folder, its result " +
            "is kept in this browser instead, which keeps at most 200.0 MB, " +
            "so that run might leave nothing here.",
        )
        .elements(),
    ).toHaveLength(1);
    expect(
      page
        .getByText(SIZE_WARNING_TITLE)
        .element()
        .closest(`#${MANAGED_SCHEDULE_SECTION_ID}`),
    ).not.toBeNull();
  });

  test("no such warning where no folder is granted, since no run happens with nobody present", async () => {
    renderParked(projectedPastBound());

    // Waited on so the assertions below run against a rendered section rather
    // than one still mounting.
    await expect
      .element(page.getByRole("heading", { name: "Run schedule" }))
      .toBeInTheDocument();
    expect(page.getByText(SIZE_WARNING_TITLE).query()).toBeNull();
    expect(
      page.getByText("could match up to", { exact: false }).elements(),
    ).toHaveLength(0);
  });

  test("no such warning once the schedule is off", async () => {
    // The size bound applies only to an unattended scheduled run: an attended
    // run downloads its result directly rather than parking it, so the
    // warning does not belong on the page once the schedule is off, even
    // where a folder is granted and the last run's own counts still project
    // past the bound.
    renderParked(projectedPastBound(), {
      schedule: false,
      folder: await opfsDirectory("size-warning-schedule-off"),
    });

    // Waited on so the assertions below run against a rendered page rather
    // than one still mounting.
    await expect
      .element(page.getByRole("heading", { name: "Run history" }))
      .toBeInTheDocument();
    expect(page.getByText(SIZE_WARNING_TITLE).query()).toBeNull();
  });

  test("no such warning where the last run projects a result this browser keeps", async () => {
    renderParked(parkedRead(), {
      folder: await opfsDirectory("size-warning-small"),
    });
    // Waited on so the assertions below run against a rendered section rather
    // than an empty one.
    await expect
      .element(page.getByText(PARKED_RESULTS_RETENTION_NOTE))
      .toBeInTheDocument();
    expect(page.getByText(SIZE_WARNING_TITLE).query()).toBeNull();
  });

  test("clearing removes what is kept here, behind a confirm, and reads the store again", async () => {
    const onClearParkedResults = vi.fn(() => Promise.resolve());
    renderParked(parkedRead(), { onClearParkedResults });

    await page.getByRole("button", { name: "Clear what is kept here" }).click();
    await page.getByRole("button", { name: "Clear these results" }).click();

    await vi.waitFor(() =>
      expect(onClearParkedResults).toHaveBeenCalledTimes(1),
    );
  });

  test("a clear that did not take says so and leaves the confirm open", async () => {
    const onClearParkedResults = vi.fn(() =>
      Promise.reject(new Error("the store is gone")),
    );
    renderParked(parkedRead(), { onClearParkedResults });

    await page.getByRole("button", { name: "Clear what is kept here" }).click();
    await page.getByRole("button", { name: "Clear these results" }).click();

    await expect
      .element(page.getByText("Nothing was cleared").first())
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Clear these results" }))
      .toBeInTheDocument();
  });

  test("clears a value this build cannot read, which the statement beside it offers", async () => {
    // The clear needs no parse, so it is the way out of the unreadable state
    // short of deleting the exchange -- and the statement standing above the
    // control says so. Re-rendering on the read the clear leaves is how the
    // surface learns the value is gone.
    const onClearParkedResults = vi.fn(() => Promise.resolve());
    renderParked({ kind: "unreadable" }, { onClearParkedResults });

    await expect
      .element(page.getByText(UNREADABLE_PARKED_RESULTS_NOTE))
      .toBeInTheDocument();
    await page.getByRole("button", { name: "Clear what is kept here" }).click();
    await page.getByRole("button", { name: "Clear these results" }).click();

    await vi.waitFor(() =>
      expect(onClearParkedResults).toHaveBeenCalledTimes(1),
    );

    renderParked({ kind: "none" }, { onClearParkedResults });
    await expect
      .element(page.getByText(NO_PARKED_RESULTS_NOTE))
      .toBeInTheDocument();
    expect(page.getByText(UNREADABLE_PARKED_RESULTS_NOTE).query()).toBeNull();
  });
});

/**
 * The runs the accounting owes and does not hold. An unattended run that could
 * not file raises a notice nobody is there for, so this is where the shortfall
 * reaches a person: stated above the entries, counted beside them, and offering
 * only the remedy each state supports.
 */
describe("a run whose record never reached the accounting", () => {
  function renderUnfiled(
    unfiledDisclosureRead: UnfiledDisclosureRead,
    overrides: {
      accountingRead?: DisclosureAccountingRead;
      unrecordedRunFlagged?: boolean;
      onFileUnfiledDisclosures?: () => Promise<void>;
      onUnrecordedRunFlagShown?: () => void;
      onRemoveMayHaveSent?: (at: string) => Promise<boolean>;
      runInFlight?: boolean;
    } = {},
  ) {
    app.render(
      managedDetail({
        record: record("inviter"),
        accountingRead: overrides.accountingRead ?? { kind: "none" },
        unfiledDisclosureRead,
        unrecordedRunFlagged: overrides.unrecordedRunFlagged ?? false,
        host: {
          dropUnrecordedRunFlag:
            overrides.onUnrecordedRunFlagShown ?? (() => undefined),
          fileUnfiled:
            overrides.onFileUnfiledDisclosures ?? (() => Promise.resolve()),
          removeMayHaveSentRun:
            overrides.onRemoveMayHaveSent ?? (() => Promise.resolve(true)),
          runInFlight: overrides.runInFlight ?? false,
        },
      }),
    );
  }

  test("a retained record is named, and filing it is offered", async () => {
    const missed = await disclosureRecord();
    const onFileUnfiledDisclosures = vi.fn(() => Promise.resolve());

    renderUnfiled(
      {
        kind: "unfiled",
        disclosures: [{ at: missed.createdAt, record: missed }],
      },
      { onFileUnfiledDisclosures },
    );

    await expect
      .element(page.getByText(FILEABLE_DISCLOSURE_NOTE))
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: "Add this record to the accounting" })
      .click();

    expect(onFileUnfiledDisclosures).toHaveBeenCalledTimes(1);
  });

  test("the entry count states what is missing beside what is here", async () => {
    const accounting = appendDisclosureRecord(
      undefined,
      await disclosureRecord(),
    );
    const missed = await disclosureRecord({
      createdAt: "2026-08-01T09:00:00.000Z",
    });

    renderUnfiled(
      {
        kind: "unfiled",
        disclosures: [{ at: missed.createdAt, record: missed }],
      },
      { accountingRead: { kind: "accounting", accounting } },
    );

    // The count of entries is the claim that needs qualifying: one entry here is
    // not one disclosure made.
    await expect
      .element(
        page.getByText(
          "1 further run of this exchange disclosed and has no entry here",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
  });

  test("a run with no record left is told so, and offered nothing", async () => {
    renderUnfiled({
      kind: "unfiled",
      disclosures: [{ at: "2026-08-01T09:00:00.000Z" }],
    });

    await expect
      .element(page.getByText(UNBUILT_DISCLOSURE_NOTE))
      .toBeInTheDocument();
    // A control that would do nothing is worse than none: there is no record to
    // add, and the copy says where to record the disclosure instead.
    expect(
      page.getByRole("button", { name: /Add .* to the accounting/ }).query(),
    ).toBeNull();
  });

  test("a run that may have sent is stated apart, and is not counted as a disclosure", async () => {
    const accounting = appendDisclosureRecord(
      undefined,
      await disclosureRecord(),
    );
    const at = "2026-08-01T09:00:00.000Z";
    renderUnfiled(
      { kind: "unfiled", disclosures: [{ at, mayHaveSent: true }] },
      { accountingRead: { kind: "accounting", accounting } },
    );

    const title = page.getByText("A run may have sent your columns");
    await expect.element(title).toBeInTheDocument();
    expect(alertStatus(title.element())).toBe("warn");
    await expect
      .element(page.getByText(dateTimeLabel(new Date(at)), { exact: true }))
      .toBeInTheDocument();
    expect(page.getByText("missing from this accounting").query()).toBeNull();
    expect(page.getByText("has no entry here").query()).toBeNull();
    const alert = title.element().closest('[role="status"], [role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain(
      "The accounting below may have no entry for this run.",
    );
    expect(alert?.textContent).toContain("check that it has this run.");
    expect(alert?.querySelectorAll("button")).toHaveLength(1);
  });

  const MAY_HAVE_SENT: UnfiledDisclosureRead = {
    kind: "unfiled",
    disclosures: [
      { at: "2026-08-01T09:00:00.000Z", mayHaveSent: true },
      { at: "2026-08-02T09:00:00.000Z", mayHaveSent: true },
    ],
  };

  const removeButtons = () =>
    page.getByRole("button", { name: "Remove from this warning" });

  test("each run that may have sent has its own removal, naming its time", async () => {
    const onRemoveMayHaveSent = vi.fn(() => Promise.resolve(true));
    renderUnfiled(MAY_HAVE_SENT, { onRemoveMayHaveSent });

    await expect.element(removeButtons().first()).toBeInTheDocument();
    const buttons = removeButtons().elements();
    expect(buttons).toHaveLength(2);
    expect(
      buttons.map(
        (button) =>
          document.getElementById(button.getAttribute("aria-describedby") ?? "")
            ?.textContent,
      ),
    ).toEqual([
      dateTimeLabel(new Date("2026-08-01T09:00:00.000Z")),
      dateTimeLabel(new Date("2026-08-02T09:00:00.000Z")),
    ]);

    await userEvent.click(buttons[1]);
    expect(onRemoveMayHaveSent.mock.calls).toEqual([
      ["2026-08-02T09:00:00.000Z"],
    ]);
  });

  test("a removal that fails leaves the run listed and says so", async () => {
    renderUnfiled(MAY_HAVE_SENT, {
      onRemoveMayHaveSent: () => Promise.reject(new Error("quota exceeded")),
    });

    await removeButtons().first().click();

    await expect
      .element(
        page.getByText(
          "Could not remove the run from this warning. It is still listed. " +
            "Reload this page and try again.",
        ),
      )
      .toBeInTheDocument();
    expect(removeButtons().elements()).toHaveLength(2);
    expect(
      page.getByText("Removed the run of", { exact: false }).query(),
    ).toBeNull();
    expect(page.getByText("is under way", { exact: false }).query()).toBeNull();
  });

  test("no run is removable while a run of the exchange is under way", async () => {
    renderUnfiled(MAY_HAVE_SENT, { runInFlight: true });

    await expect.element(removeButtons().first()).toBeDisabled();
    await expect.element(removeButtons().nth(1)).toBeDisabled();
    await expect
      .element(
        page.getByText("A run of this exchange is under way.", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
  });

  test("a run whose record this build cannot read is not told none is kept", async () => {
    renderUnfiled({
      kind: "unfiled",
      disclosures: [
        { at: "2026-08-01T09:00:00.000Z", unreadableRecordRetained: true },
      ],
    });

    // The record is at rest; only this version's refusal makes it unfilable, so
    // the copy states that rather than denying the browser holds anything.
    await expect
      .element(page.getByText(UNREADABLE_DISCLOSURE_NOTE))
      .toBeInTheDocument();
    expect(page.getByText(UNBUILT_DISCLOSURE_NOTE).query()).toBeNull();
    expect(
      page.getByRole("button", { name: /Add .* to the accounting/ }).query(),
    ).toBeNull();
  });

  test("a failed filing keeps the records and names the state to clear first", async () => {
    const missed = await disclosureRecord();

    renderUnfiled(
      {
        kind: "unfiled",
        disclosures: [{ at: missed.createdAt, record: missed }],
      },
      {
        onFileUnfiledDisclosures: () =>
          Promise.reject(new Error("the accounting refused the append")),
      },
    );
    await page
      .getByRole("button", { name: "Add this record to the accounting" })
      .click();

    await expect
      .element(
        page.getByText(
          "could not be added and are still kept in this browser",
          {
            exact: false,
          },
        ),
      )
      .toBeInTheDocument();
  });

  test("a note this build cannot read still says a run is missing", async () => {
    renderUnfiled({ kind: "unreadable" });

    await expect
      .element(
        page.getByText(
          "the accounting below may be missing at least one entry",
          {
            exact: false,
          },
        ),
      )
      .toBeInTheDocument();
    expect(
      page.getByRole("button", { name: /Add .* to the accounting/ }).query(),
    ).toBeNull();
  });

  test("a run this browser could record nowhere is a warning naming what to do", async () => {
    const onUnrecordedRunFlagShown = vi.fn();

    renderUnfiled(
      { kind: "none" },
      { unrecordedRunFlagged: true, onUnrecordedRunFlagShown },
    );

    const title = page.getByText(
      "At least one run of this exchange could not be recorded",
    );
    await expect.element(title).toBeInTheDocument();
    // The disclosure goes unrecorded unless the operator records it.
    expect(alertStatus(title.element())).toBe("warn");
    await expect
      .element(
        page.getByText(
          "A run of this exchange disclosed your columns, and this browser " +
            "could not store its record, so the accounting below has no " +
            "entry for it. Record the disclosure in your own compliance " +
            "material. If this browser is low on storage, free space so the " +
            "next run can store its record.",
        ),
      )
      .toBeInTheDocument();
    // The alert reports that it has been shown, which is what drops the flag:
    // the fact is kept until an operator has read it.
    await vi.waitFor(() =>
      expect(onUnrecordedRunFlagShown).toHaveBeenCalledTimes(1),
    );
  });

  test("nothing missing says nothing, and drops no flag", async () => {
    const onUnrecordedRunFlagShown = vi.fn();

    renderUnfiled({ kind: "none" }, { onUnrecordedRunFlagShown });

    expect(
      page.getByText("missing from this accounting", { exact: false }).query(),
    ).toBeNull();
    expect(
      page.getByText("could not be recorded", { exact: false }).query(),
    ).toBeNull();
    await flushPendingUpdates();
    expect(onUnrecordedRunFlagShown).not.toHaveBeenCalled();
  });
});

describe("removing a run that may have sent from the stored exchange", () => {
  const FIRST_AT = "2026-08-01T09:00:00.000Z";
  const SECOND_AT = "2026-08-02T09:00:00.000Z";
  const UNBUILT_AT = "2026-08-03T09:00:00.000Z";

  beforeEach(clearManagedExchanges);
  afterEach(async () => {
    vi.restoreAllMocks();
    await clearManagedExchanges();
  });

  async function savedWithNotedRuns() {
    const stored = await createManagedExchange({
      label: "Riverbend quarterly",
      exchangeFile: exchangeFile(),
      side: "inviter",
      sharedSecret: "A".repeat(43),
    });
    await appendDisclosureRecordToStore(stored.id, await disclosureRecord());
    await noteUnfiledDisclosureRun(stored.id, undefined, UNBUILT_AT);
    await noteMayHaveSentRun(stored.id, FIRST_AT);
    await noteMayHaveSentRun(stored.id, SECOND_AT);
    return stored;
  }

  const removeButtons = () =>
    page.getByRole("button", { name: "Remove from this warning" });

  async function notedInstants(id: string) {
    const read = await readUnfiledDisclosures(id);
    return read.kind === "unfiled" ? read.disclosures.map(({ at }) => at) : [];
  }

  test("removes that entry alone, for good, and moves focus and says so", async () => {
    const stored = await savedWithNotedRuns();
    const before = await getManagedExchange(stored.id);
    const accounting = await readDisclosureAccounting(stored.id);
    app.render(createElement(ManagedRunSurface, { id: stored.id }));
    await expect.element(removeButtons().first()).toBeEnabled();
    const heading = page.getByRole("heading", {
      name: "Accounting of disclosures",
    });

    await removeButtons().first().click();

    await expect
      .element(
        page.getByText(
          `Removed the run of ${dateTimeLabel(new Date(FIRST_AT))} from the warning.`,
        ),
      )
      .toBeInTheDocument();
    await expect.element(heading).toHaveFocus();
    expect(removeButtons().elements()).toHaveLength(1);
    expect(await notedInstants(stored.id)).toEqual([UNBUILT_AT, SECOND_AT]);

    await removeButtons().click();

    await expect
      .element(
        page.getByText(
          `Removed the run of ${dateTimeLabel(new Date(SECOND_AT))} from the warning.`,
        ),
      )
      .toBeInTheDocument();
    await expect.element(heading).toHaveFocus();
    expect(
      page.getByText("may have sent your columns", { exact: false }).query(),
    ).toBeNull();
    expect(await notedInstants(stored.id)).toEqual([UNBUILT_AT]);
    expect(await getManagedExchange(stored.id)).toEqual(before);
    expect(await readDisclosureAccounting(stored.id)).toEqual(accounting);

    await flushPendingUpdates();
    app.unmount();
    app.render(createElement(ManagedRunSurface, { id: stored.id }));
    await expect
      .element(page.getByText("A run's record is missing", { exact: false }))
      .toBeInTheDocument();
    expect(removeButtons().query()).toBeNull();
  });

  test("removes nothing while a run the page has not seen holds the exchange", async () => {
    const stored = await savedWithNotedRuns();
    // The page's reading of the lock is a poll, so a run can start after it.
    const query = vi
      .spyOn(navigator.locks, "query")
      .mockResolvedValue({ held: [], pending: [] });
    app.render(createElement(ManagedRunSurface, { id: stored.id }));
    await expect.element(removeButtons().first()).toBeEnabled();

    const underWay = page.getByText("A run of this exchange is under way.", {
      exact: false,
    });
    const failure = page.getByText("Could not remove the run", {
      exact: false,
    });

    await withManagedExchangeLock(stored.id, async () => {
      // No reading answers from here, so only the refusal can show the run.
      query.mockReturnValue(new Promise<LockManagerSnapshot>(() => undefined));
      await removeButtons().first().click();
      await expect.element(underWay).toBeInTheDocument();
      await expect.element(removeButtons().first()).toBeDisabled();
      await expect.element(removeButtons().nth(1)).toBeDisabled();
      expect(failure.query()).toBeNull();
    });
    query.mockRestore();

    await expect.element(removeButtons().first()).toBeEnabled();
    expect(underWay.query()).toBeNull();
    expect(failure.query()).toBeNull();
    expect(
      page.getByText("Removed the run of", { exact: false }).query(),
    ).toBeNull();
    expect(removeButtons().elements()).toHaveLength(2);
    expect(await notedInstants(stored.id)).toEqual([
      UNBUILT_AT,
      FIRST_AT,
      SECOND_AT,
    ]);
  });
});

describe("an exchange's page beside records it does not read", () => {
  beforeEach(clearManagedExchanges);
  afterEach(clearManagedExchanges);

  /** Seed a raw value, so a record the strict read rejects is stored beside a
   * readable one. */
  async function rawPut(value: unknown): Promise<void> {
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

  test("loads and shows its exchange beside a record a newer version wrote and a damaged one", async () => {
    const stored = await createManagedExchange({
      label: "Riverbend quarterly",
      exchangeFile: exchangeFile(),
      side: "inviter",
      sharedSecret: "A".repeat(43),
    });
    await rawPut({
      ...stored,
      id: "zzz-later-record",
      label: "Newer exchange",
      schemaVersion: "alcove-managed-exchange/v15",
    });
    await rawPut({
      ...stored,
      id: "zzz-z-damaged-record",
      label: "Damaged exchange",
      schemaVersion: "alcove-managed-exchange/damaged",
    });

    app.render(createElement(ManagedRunSurface, { id: stored.id }));

    await expect
      .element(page.getByRole("heading", { name: "Riverbend quarterly" }))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Run exchange" }))
      .toBeInTheDocument();
    for (const heading of [
      "Exchange not found",
      "This exchange cannot be loaded",
    ])
      expect(page.getByRole("heading", { name: heading }).query()).toBeNull();
  });
});

describe("the sections of the page closed on arrival", () => {
  const TITLES = [
    "Set up a schedule",
    "Configuration",
    "Change terms",
    "Connection settings",
    "Local settings",
    "Accounting of disclosures",
  ];
  const toggle = (title: string) =>
    page.getByRole("button", { name: new RegExp(`^${title}`) });
  const openOnes = () =>
    [...app.container.querySelectorAll('[aria-expanded="true"]')].map(
      (button) => button.textContent,
    );
  const AT = "2026-08-01T09:00:00.000Z";
  const soon = new Date(Date.now() + 3600_000).toISOString();
  const weekly: ManagedExchangeSchedule = {
    anchor: soon,
    intervalDays: 7,
    windowSeconds: 10_800,
    nextWindow: soon,
    consecutiveMisses: 0,
  };

  function renderClosed(
    props: Omit<Parameters<typeof managedDetail>[0], "record"> = {},
    overrides: Partial<NewManagedExchange> = {},
  ) {
    app.render(
      managedDetail({
        record: record("inviter", overrides),
        shownFailures: [],
        ...props,
      }),
    );
  }

  test("each says its state beside its title", async () => {
    renderClosed();
    for (const title of TITLES)
      await expect
        .element(toggle(title))
        .toHaveAttribute("aria-expanded", "false");
    await expect
      .element(toggle("Configuration"))
      .toHaveTextContent("Configuration Live (browser)");
    await expect
      .element(toggle("Connection settings"))
      .toHaveTextContent("Connection settings signaling.example.org");
    await expect
      .element(toggle("Accounting of disclosures"))
      .toHaveTextContent(
        "Accounting of disclosures Nothing recorded in this browser",
      );
    await expect
      .element(page.getByRole("button", { name: "Save settings" }))
      .not.toBeInTheDocument();
  });

  const unfiled = (
    disclosure: Partial<{ mayHaveSent: true }>,
  ): UnfiledDisclosureRead => ({
    kind: "unfiled",
    disclosures: [{ at: AT, ...disclosure }],
  });
  const ALERTS: Record<
    string,
    {
      text: string | RegExp;
      props?: Parameters<typeof renderClosed>[0];
      overrides?: Partial<NewManagedExchange>;
    }
  > = {
    "a run this browser could record nowhere": {
      text: "At least one run of this exchange could not be recorded",
      props: { unrecordedRunFlagged: true },
    },
    "a run that may have sent": {
      text: "A run may have sent your columns",
      props: { unfiledDisclosureRead: unfiled({ mayHaveSent: true }) },
    },
    "a run missing from the accounting": {
      text: "A run's record is missing from this accounting",
      props: { unfiledDisclosureRead: unfiled({}) },
    },
    "a note of a missing run that cannot be read": {
      text: "A run's record may be missing from this accounting",
      props: { unfiledDisclosureRead: { kind: "unreadable" } },
    },
    "a note of a missing run a newer version wrote": {
      text: "A run's record may be missing from this accounting",
      props: { unfiledDisclosureRead: { kind: "stale-page" } },
    },
    "a note of a missing run the store did not give": {
      text: /^Whether any run's record is missing/,
      props: { unfiledDisclosureRead: { kind: "unavailable" } },
    },
    "an accounting the store did not give": {
      text: "This accounting could not be read right now",
      props: { accountingRead: { kind: "unavailable" } },
    },
    "an accounting a newer version wrote": {
      text: "This page is running an older version of Alcove",
      props: { accountingRead: { kind: "stale-page", stored: undefined } },
    },
    "an accounting that cannot be read": {
      text: "This accounting could not be read",
      props: { accountingRead: { kind: "unreadable", stored: undefined } },
    },
    "an empty accounting beside a completed run": {
      text: /^This accounting is empty although a run completed/,
      overrides: { lastRun: { at: AT, outcome: "succeeded" } },
    },
    "the secret's expiry": {
      text: /^The shared secret expires .+ unless the exchange runs first\.$/,
      overrides: {
        tokenMaxAgeDays: 90,
        expires: new Date(Date.now() + 86_400_000).toISOString(),
      },
    },
    "a secret that expired": {
      text: TERMS_UPDATE_WITHHELD_TEXT.lapsed,
      overrides: { expires: "2026-01-01T00:00:00.000Z" },
    },
    "a secret that would expire between runs": {
      text: "The shared secret would expire between runs",
      overrides: { schedule: weekly, tokenMaxAgeDays: 3 },
    },
    "where a scheduled run's files are kept": {
      text: PARKED_RESULTS_SCHEDULE_NOTE,
      overrides: { schedule: weekly },
    },
    "kept results that cannot be read": {
      text: "These results cannot be read",
      props: { parkedResultsRead: { kind: "unreadable" } },
    },
    "a re-invite that failed": {
      text: MANAGED_REINVITE_FAILURE_ALERTS.other.title,
      props: { reinviteFailure: MANAGED_REINVITE_FAILURE_ALERTS.other },
    },
  };
  test.each(Object.entries(ALERTS))(
    "%s shows with every section closed",
    async (_name, { text, props, overrides }) => {
      renderClosed(props, overrides);
      await expect
        .element(page.getByText(text, { exact: typeof text === "string" }))
        .toBeVisible();
      expect(openOnes()).toEqual([]);
    },
  );

  test("a folder that could not be set is said where the section was closed meanwhile", async () => {
    let fail!: (reason: Error) => void;
    renderClosed({
      host: {
        grantWorkingFolder: () =>
          new Promise((_resolve, reject) => {
            fail = reject;
          }),
      },
    });
    await openSections("Local settings");
    await page.getByRole("button", { name: "Choose folder" }).click();
    await clickSettled(toggle("Local settings"));
    fail(new Error("store failed"));

    await expect
      .element(page.getByText("That folder was not set"))
      .toBeVisible();
    expect(openOnes()).toEqual([]);
  });

  test("a save that failed after its section was closed opens it", async () => {
    let fail!: (reason: Error) => void;
    renderClosed({
      host: {
        saveLocalFields: () =>
          new Promise((_resolve, reject) => {
            fail = reject;
          }),
      },
    });
    await openSections("Local settings");
    await page.getByRole("textbox", { name: "Label" }).fill("Renamed");
    await page.getByRole("button", { name: "Save settings" }).click();
    await clickSettled(toggle("Local settings"));
    expect(openOnes()).toEqual([]);
    fail(new Error("store failed"));

    await expect
      .element(page.getByText("That could not be saved"))
      .toBeVisible();
    await expect
      .element(toggle("Local settings"))
      .toHaveAttribute("aria-expanded", "true");
  });

  test("a failure that names a section opens it when it appears, and that one alone", async () => {
    renderClosed();
    await expect
      .element(toggle("Connection settings"))
      .toHaveAttribute("aria-expanded", "false");
    renderClosed({
      shownFailures: ["Check both under Connection settings on this page."],
    });
    await expect
      .element(page.getByRole("textbox", { name: "Coordination server" }))
      .toBeVisible();
    await clickSettled(toggle("Connection settings"));
    await expect
      .element(toggle("Connection settings"))
      .toHaveAttribute("aria-expanded", "false");
    expect(openOnes()).toEqual([]);
  });

  test.each([
    [
      "a run stopped while it exchanged data",
      stoppedRunFailure(true, new Error("stopped")).message,
      "Accounting of disclosures",
    ],
    [
      "an input file read as one column",
      termsShortfallText(true).step,
      "Local settings",
    ],
  ])(
    "the text of %s opens the section it names in lower case",
    async (_name, message, title) => {
      renderClosed({ shownFailures: [message] });
      await expect
        .element(toggle(title))
        .toHaveAttribute("aria-expanded", "true");
      expect(openOnes()).toHaveLength(1);
    },
  );

  test("a section closed while one reason to be open lasts opens for a new one alone", async () => {
    const held = record("inviter", {
      ownRelay: {
        turn: [],
        stun: [],
        provider: { provider: "cloudflare", keyId: "saved-key" },
      },
    });
    const render = async (...shownFailures: Array<string>) => {
      app.render(managedDetail({ record: held, shownFailures }));
      await flushPendingUpdates();
    };
    const connection = () => toggle("Connection settings");
    const close = async () => {
      await clickSettled(connection());
      await expect
        .element(connection())
        .toHaveAttribute("aria-expanded", "false");
    };
    const first = "Check the server under Connection settings.";
    const second = "Check the relay under Connection settings.";

    await render();
    await expect.element(connection()).toHaveAttribute("aria-expanded", "true");
    await close();
    await render();
    await expect
      .element(connection())
      .toHaveAttribute("aria-expanded", "false");

    await render(first);
    await expect.element(connection()).toHaveAttribute("aria-expanded", "true");
    await close();
    await render(first);
    await expect
      .element(connection())
      .toHaveAttribute("aria-expanded", "false");

    await render(first, second);
    await expect.element(connection()).toHaveAttribute("aria-expanded", "true");
  });

  test("a refusal with no column to choose shows under a heading, with nothing to open", async () => {
    renderClosed({}, { expires: "2026-01-01T00:00:00.000Z" });
    await expect
      .element(page.getByRole("heading", { level: 2, name: "Change terms" }))
      .toBeVisible();
    await expect
      .element(page.getByText(TERMS_UPDATE_WITHHELD_TEXT.lapsed))
      .toBeVisible();
    await expect.element(toggle("Change terms")).not.toBeInTheDocument();
  });

  test("an expired secret is said to have expired", async () => {
    const expires = "2026-01-01T00:00:00.000Z";
    renderClosed({}, { expires });
    await expect
      .element(
        page.getByText(
          `The shared secret expired ${dateTimeLabel(new Date(expires))}.`,
          { exact: true },
        ),
      )
      .toBeVisible();
    expect(app.container.textContent).not.toContain(
      "unless the exchange runs first",
    );
  });

  const BETWEEN_RUNS = "The shared secret would expire between runs";
  const BEFORE_NEXT_RUN = "The shared secret expires before the next run";
  const DAY = 86_400_000;

  /** The copies of `title` on screen, inside the schedule's form or outside. */
  const shownWarnings = (title: string) => {
    const form = document.getElementById(
      toggle("Change the schedule").element().getAttribute("aria-controls") ??
        "",
    );
    const shown = page
      .getByText(title)
      .elements()
      .filter((element) => element.checkVisibility());
    const inForm = shown.filter((element) => form?.contains(element)).length;
    return { inForm, outside: shown.length - inForm };
  };

  /** Saved: a window every `intervalDays`, the first `opensInDays` ahead, under
   * an inactivity limit of `limit` days. */
  function renderScheduled(
    intervalDays: number,
    limit: number | undefined,
    {
      opensInDays = 1,
      expiresInDays = limit,
    }: { opensInDays?: number; expiresInDays?: number } = {},
  ) {
    const anchor = new Date(Date.now() + opensInDays * DAY).toISOString();
    const expires =
      expiresInDays === undefined
        ? undefined
        : new Date(Date.now() + expiresInDays * DAY).toISOString();
    const held = record("inviter", {
      schedule: { ...weekly, anchor, nextWindow: anchor, intervalDays },
      ...(limit !== undefined ? { tokenMaxAgeDays: limit } : {}),
      ...(expires !== undefined ? { expires } : {}),
    });
    const show = (shown: ManagedExchangeRecord) =>
      app.render(
        managedDetail({
          record: shown,
          shownFailures: [],
          host: {
            saveLocalFields: async (edits) => {
              const next = await savedOver(held, edits, []);
              show(next);
              return next;
            },
          },
        }),
      );
    show(held);
    return { anchor, expires };
  }

  const closeScheduleForm = async () => {
    await clickSettled(toggle("Change the schedule"));
    await expect
      .poll(() => shownWarnings(BETWEEN_RUNS).inForm, {
        message: "the schedule form had not closed",
      })
      .toBe(0);
  };

  test.each([
    [
      "a shorter cadence typed over it",
      () => page.getByLabelText("A window opens every (days)").fill("7"),
    ],
    [
      "the box unticked",
      () =>
        page
          .getByRole("checkbox", {
            name: "Run this exchange on an agreed schedule",
          })
          .click(),
    ],
  ])(
    "a saved cadence past the limit is still said with %s and not saved",
    async (_name, edit) => {
      renderScheduled(30, 10);
      await openSections("Change the schedule");
      expect(shownWarnings(BETWEEN_RUNS)).toEqual({ inForm: 0, outside: 1 });

      await edit();
      expect(shownWarnings(BETWEEN_RUNS)).toEqual({ inForm: 0, outside: 1 });
      await closeScheduleForm();
      expect(shownWarnings(BETWEEN_RUNS)).toEqual({ inForm: 0, outside: 1 });
    },
  );

  test("a typed cadence past the limit is said in the form, and only while the box is ticked", async () => {
    renderScheduled(7, 10);
    await openSections("Change the schedule");
    await page.getByLabelText("A window opens every (days)").fill("30");
    await expect
      .poll(() => shownWarnings(BETWEEN_RUNS))
      .toEqual({ inForm: 1, outside: 0 });

    const ticked = page.getByRole("checkbox", {
      name: "Run this exchange on an agreed schedule",
    });
    await ticked.click();
    await expect
      .poll(() => shownWarnings(BETWEEN_RUNS))
      .toEqual({ inForm: 0, outside: 0 });
    await ticked.click();
    await closeScheduleForm();
    expect(shownWarnings(BETWEEN_RUNS)).toEqual({ inForm: 0, outside: 0 });
  });

  test("a newly saved limit that the typed cadence passes opens the form", async () => {
    renderScheduled(7, 60);
    await openSections("Change the schedule");
    await page.getByLabelText("A window opens every (days)").fill("30");
    await clickSettled(toggle("Change the schedule"));
    await expect
      .element(toggle("Change the schedule"))
      .toHaveAttribute("aria-expanded", "false");

    await openSections("Local settings");
    await page.getByLabelText("Days of inactivity").fill("10");
    await page.getByRole("button", { name: "Save settings" }).click();

    await expect
      .element(toggle("Change the schedule"))
      .toHaveAttribute("aria-expanded", "true");
    await expect
      .poll(() => shownWarnings(BETWEEN_RUNS))
      .toEqual({ inForm: 1, outside: 0 });
  });

  test("a first window at or past the expiry is said outside the form", async () => {
    const { anchor, expires } = renderScheduled(7, 30, { opensInDays: 60 });
    await expect.element(page.getByText(BEFORE_NEXT_RUN)).toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          `The shared secret expires ${dateTimeLabel(new Date(expires!))}, and the next run window opens ${dateTimeLabel(new Date(anchor))}. Run this exchange before it expires, or change the schedule so that a window opens before then.`,
          { exact: true },
        ),
      )
      .toBeVisible();
    expect(openOnes()).toEqual([]);
    await openSections("Change the schedule");
    expect(shownWarnings(BEFORE_NEXT_RUN)).toEqual({ inForm: 0, outside: 1 });
  });

  test("the cadence's warning is not joined by the next window's", async () => {
    renderScheduled(30, 10, { opensInDays: 60 });
    await expect.element(page.getByText(BETWEEN_RUNS)).toBeVisible();
    expect(page.getByText(BEFORE_NEXT_RUN).query()).toBeNull();
  });

  test.each([
    ["an expired secret", 30, { opensInDays: 60, expiresInDays: -1 }],
    ["no limit", undefined, { opensInDays: 60 }],
  ])(
    "%s raises no warning of a far first window",
    async (_name, limit, when) => {
      renderScheduled(7, limit, when);
      await expect.element(toggle("Change the schedule")).toBeInTheDocument();
      expect(page.getByText(BEFORE_NEXT_RUN).query()).toBeNull();
    },
  );

  test("the saved list's link to the Label field opens its section and lands on it", async () => {
    window.history.replaceState(null, "", `#${MANAGED_LABEL_FIELD_ID}`);
    try {
      renderClosed();
      await expect
        .element(page.getByRole("textbox", { name: "Label" }))
        .toHaveFocus();
    } finally {
      window.history.replaceState(null, "", window.location.pathname);
    }
  });
});
