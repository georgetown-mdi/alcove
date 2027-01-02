/// <reference types="@vitest/browser-playwright/context" />

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { MatchingColumnBlankError } from "@alcove/errors/errors";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { markFailureCause } from "@alcove/failure-causes/failureCause";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  clearManagedExchanges,
  createManagedExchange,
  recordManagedExchangeLastRun,
  replaceManagedExchangeHostKeyPin,
} from "@psi/managed/managedExchangeStore";
import { BrowserSshConnectionsRefusedError } from "@psi/transport/browserSsh/browserSshErrors";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { SavedExchanges } from "@recurring/SavedExchanges";
import { announceScheduledRecordChange } from "@psi/managed/managedRecordChanges";
import { dateTimeLabel } from "@psi/formatting";
import { rememberManagedSftpCredential } from "@psi/managed/managedSftpCredential";

import {
  SFTP_RECORD_FIELDS,
  SFTP_RECORD_FINGERPRINT,
} from "../utils/sftpNoShow";
import { PRESENTED_FINGERPRINT } from "../utils/managedFailureTierEvidence";
import { changedHostKeyError } from "../utils/changedHostKey";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { holdRunLockElsewhere } from "./runLockReadings";
import { listenForStatus } from "./spokenStatus";

import type {
  ManagedExchangeFailureKind,
  ManagedExchangeLastRun,
} from "@psi/managed/managedExchangeRecord";
import type { ManagedRunDriverConfig } from "@psi/managed/managedRunDriver";
import type { ReactElement } from "react";

// A scheduled run's failure is read back from the stored record at the next
// visit, where no live error is left to say what the operator has to do.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

// A run started on the page stays in progress for the rest of its test, unless
// the test ends it.
const run = vi.hoisted(() => ({
  config: undefined as ManagedRunDriverConfig | undefined,
  fail: undefined as ((error: Error) => void) | undefined,
}));
vi.mock("@psi/managed/managedRunDriver", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runManagedExchangeInBrowser: (config: ManagedRunDriverConfig) =>
    new Promise((_, reject) => {
      run.config = config;
      run.fail = reject;
    }),
}));

const app = createAppMount();

/** A folder the page accepts as the working folder, so Run exchange is live
 * without a picker gesture. */
async function workingFolder(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return await root.getDirectoryHandle("managed-folder", { create: true });
}

async function visitAfter(
  failureKind: ManagedExchangeFailureKind,
): Promise<string> {
  const created = await createManagedExchange({
    label: "Riverbend quarterly",
    ...SFTP_RECORD_FIELDS,
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    workingDirectoryHandle: await workingFolder(),
  });
  // Without a sign-in, a press asks for one and starts no run.
  await rememberManagedSftpCredential(created, { password: "remembered" });
  await recordManagedExchangeLastRun(
    created.id,
    { at: "2026-07-14T09:00:00.000Z", outcome: "failed", failureKind },
    0,
  );
  app.render(createElement(ManagedRunSurface, { id: created.id }));
  await expect
    .element(page.getByRole("button", { name: "Run exchange" }))
    .toBeInTheDocument();
  return created.id;
}

/** Press Run exchange and return what ends that run with an error. */
async function startRun(): Promise<(error: Error) => void> {
  run.fail = undefined;
  await page.getByRole("button", { name: "Run exchange" }).click();
  return await vi.waitFor(() => {
    if (run.fail === undefined) throw new Error("no run has started");
    return run.fail;
  });
}

/** Store `lastRun` as a scheduled run in this window does, and wait until the
 * page's run history shows it. */
async function recordScheduledRun(
  id: string,
  lastRun: ManagedExchangeLastRun,
): Promise<void> {
  await recordManagedExchangeLastRun(id, lastRun, Date.parse(lastRun.at));
  announceScheduledRecordChange();
  await expect
    .element(page.getByText(dateTimeLabel(new Date(lastRun.at))).first())
    .toBeInTheDocument();
}

beforeEach(async () => {
  run.config = undefined;
  run.fail = undefined;
  await clearManagedExchanges();
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  await clearManagedExchanges();
});

describe("the page of an exchange whose scheduled run failed over its SFTP folder", () => {
  test.each([
    [
      "shared-name",
      "The run could not be completed",
      "if the file is still there, the run names it and says what to do.",
    ],
    [
      "message-write-unconfirmed",
      "You need to do something before the next run",
      "Remove this exchange's files from the exchange folder on the server",
    ],
    [
      "sftp-connections-refused",
      "The run could not be completed",
      "Wait a few minutes, then try again.",
    ],
    [
      "sftp-sessions-cut-off",
      "The run could not be completed",
      "Ask whoever runs the server whether it limits how long one connection may last",
    ],
    [
      "sftp-server-sent-too-much",
      "The run could not be completed",
      "If this keeps happening, tell the SFTP server's administrator.",
    ],
    [
      "sftp-sign-in",
      "Could not sign in to the SFTP server",
      "replace it under SFTP sign-in on this page",
    ],
    [
      "sftp-sign-in-key-unusable",
      "You need to do something before the next run",
      "Under SFTP sign-in on this page, choose Replace",
    ],
    [
      "sftp-sign-in-missing",
      "Could not sign in to the SFTP server",
      "A scheduled run needs it saved in this browser.",
    ],
    [
      "file-handling-mismatch",
      "Your partner handles the exchange files differently",
      "you may use one folder while your partner uses two, or the reverse",
    ],
    [
      "other-run-files",
      "The run could not be completed",
      "Files from another run were in the exchange folder on the server",
    ],
    [
      "partner-data-unusable",
      "Your partner's data could not be used",
      "Contact your partner: the usual cause is their software or settings.",
    ],
  ] as const)("shows the %s step", async (failureKind, title, step) => {
    await visitAfter(failureKind);
    await expect
      .element(page.getByText(title, { exact: true }))
      .toBeInTheDocument();
    await expect.element(page.getByText(step)).toBeInTheDocument();
    expect(app.container.textContent).not.toContain(
      "temporary connection problem",
    );
  });

  test.each([
    ["shared-name", "The run could not be completed"],
    ["message-write-unconfirmed", "You need to do something before"],
  ] as const)(
    "takes the %s alert down while a run is in progress",
    async (failureKind, title) => {
      await visitAfter(failureKind);
      await expect.element(page.getByText(title)).toBeInTheDocument();
      const runButton = page.getByRole("button", { name: "Run exchange" });
      await expect.element(runButton).toBeEnabled();
      await runButton.click();
      await expect
        .element(page.getByText(/^Waiting for your partner/))
        .toBeInTheDocument();
      expect(app.container.textContent).not.toContain(title);
    },
  );

  test("shows a run's wait for a refusing server, whose stop control ends it", async () => {
    await visitAfter("sftp-connections-refused");
    await page.getByRole("button", { name: "Run exchange" }).click();
    const onWait = await vi.waitFor(() => {
      const wait = run.config?.onServerRefusalWait;
      if (wait === undefined) throw new Error("no run has started");
      return wait;
    });
    onWait({
      refusal: "unstated",
      retry: 2,
      retryAt: new Date(2026, 6, 14, 15, 4, 5),
      stop: () => {
        onWait(undefined);
        run.fail?.(new BrowserSshConnectionsRefusedError());
      },
    });
    const shown = page.getByTestId("server-refusal-wait");
    await expect
      .element(
        shown.getByText(
          /^The SFTP server dropped the SFTP relay's connection before answering\. .* This page tries again at 3:04:05\sPM \(try 2 of 4\)\./,
        ),
      )
      .toBeVisible();

    await page.getByRole("button", { name: "Stop trying" }).click();
    await expect.element(shown).not.toBeInTheDocument();
    await expect
      .element(
        page
          .getByLabelText("The run could not be completed")
          .getByText("Wait a few minutes, then try again."),
      )
      .toBeInTheDocument();
  });

  test("follows the saved settings after a run here stopped on a blank column", async () => {
    const columns = [{ name: "ssn", type: "ssn" as const }];
    const id = await visitAfter("transport");
    const spoken = listenForStatus();
    onTestFinished(() => spoken.stop());
    const fail = await startRun();
    await recordManagedExchangeLastRun(
      id,
      {
        at: new Date().toISOString(),
        outcome: "failed",
        failureKind: "matching-column-blank",
        blankColumns: columns,
      },
      Date.now(),
    );
    fail(
      markFailureCause(new MatchingColumnBlankError("blank"), {
        kind: "matching-column-blank",
        columns,
      }),
    );
    const title = "You need to do something before the next run";
    const region = page.getByTestId("stop-announcement");
    await expect
      .element(region)
      .toMatchTextContent(new RegExp(`^${title}\\. .*Later runs stop`));
    const stop = region.element().textContent;
    const stopsSpoken = () => spoken.heard().filter((text) => text === stop);
    expect(stopsSpoken()).toHaveLength(1);
    // Its box is on the page beside the region, and is no live region itself.
    const box = page.getByText(title, { exact: true });
    await expect.element(box).toBeVisible();
    expect(
      box.element().closest('[role="alert"], [role="status"], [aria-live]'),
    ).toBeNull();

    const before = spoken.heard().length;
    await page.getByRole("checkbox", { name: /May be blank/ }).click();
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect
      .element(
        page.getByText(
          "You have since allowed it to be blank, so run this exchange again.",
        ),
      )
      .toBeInTheDocument();
    expect(page.getByText(/Later runs stop/).query()).toBeNull();
    // The save's own answer is what is spoken, with no alert over it.
    expect(page.getByRole("alert").query()).toBeNull();
    await expect.element(region).toHaveTextContent("");
    await vi.waitFor(() =>
      expect(spoken.heard().slice(before)).toEqual(["Settings saved."]),
    );

    await page.getByRole("checkbox", { name: /May be blank/ }).click();
    await page.getByRole("button", { name: "Save settings" }).click();
    await vi.waitFor(() => expect(stopsSpoken()).toHaveLength(2));
  });

  test("still names the column a run here stopped on once a scheduled run stopped on another", async () => {
    const id = await visitAfter("transport");
    const fail = await startRun();
    const columns = [{ name: "ssn", type: "ssn" as const }];
    fail(
      markFailureCause(new MatchingColumnBlankError("blank"), {
        kind: "matching-column-blank",
        columns,
      }),
    );
    const alert = page.getByLabelText(
      "You need to do something before the next run",
    );
    await expect.element(alert.getByText(/ssn/)).toBeInTheDocument();
    await recordScheduledRun(id, {
      at: "2027-02-03T09:00:00.000Z",
      outcome: "failed",
      failureKind: "matching-column-blank",
      blankColumns: [{ name: "birth_date", type: "date_of_birth" }],
    });
    await expect.element(alert.getByText(/ssn/)).toBeInTheDocument();
    expect(alert.getByText(/birth_date/).query()).toBeNull();
  });

  test("still says that a run here may have sent data once a scheduled run was refused before it signed in", async () => {
    const id = await visitAfter("transport");
    const fail = await startRun();
    const stoppedHere: ManagedExchangeLastRun = {
      at: "2026-07-20T09:00:00.000Z",
      outcome: "failed",
      failureKind: "sftp-server-key-changed",
      changedServerKey: {
        saved: [SFTP_RECORD_FINGERPRINT],
        presented: PRESENTED_FINGERPRINT,
        acceptedBefore: true,
      },
    };
    await recordManagedExchangeLastRun(
      id,
      stoppedHere,
      Date.parse(stoppedHere.at),
    );
    fail(changedHostKeyError(true));
    const mayHaveSent = /the run may already have sent data/;
    const alert = page.getByLabelText(
      "The SFTP server's fingerprint has changed",
    );
    await expect.element(alert).toMatchTextContent(mayHaveSent);

    await recordScheduledRun(id, {
      ...stoppedHere,
      at: "2027-02-03T09:00:00.000Z",
      changedServerKey: {
        saved: [SFTP_RECORD_FINGERPRINT],
        presented: PRESENTED_FINGERPRINT,
      },
    });
    await expect.element(alert).toMatchTextContent(mayHaveSent);

    await replaceManagedExchangeHostKeyPin(
      id,
      PRESENTED_FINGERPRINT,
      SFTP_RECORD_FIELDS,
    );
    announceScheduledRecordChange();
    const changedSince = page.getByLabelText("The run could not be completed");
    await expect
      .element(changedSince)
      .toMatchTextContent(/You have since changed this exchange's/);
    await expect.element(changedSince).toMatchTextContent(mayHaveSent);
  });

  test("speaks a stop once with its reason, and a second one in the same words again", async () => {
    await visitAfter("transport");
    const spoken = listenForStatus();
    onTestFinished(() => spoken.stop());
    const region = page.getByTestId("stop-announcement");
    const stops = () =>
      spoken
        .heard()
        .filter((text) => text.includes("Wait a few minutes, then try again."));
    for (const count of [1, 2]) {
      const fail = await startRun();
      await expect.element(region).toHaveTextContent("");
      fail(new BrowserSshConnectionsRefusedError());
      await vi.waitFor(() => expect(stops()).toHaveLength(count));
      expect(page.getByRole("alert").query()).toBeNull();
    }
    const [first, second] = stops();
    expect(second).toBe(first);
    expect(first).toMatch(/^The run could not be completed\. The SFTP server/);
  });

  test("takes the alert down while a run elsewhere holds the exchange", async () => {
    const id = await visitAfter("message-write-unconfirmed");
    const alert = page.getByText(/^You need to/);
    await expect.element(alert).toBeInTheDocument();
    const release = await holdRunLockElsewhere(id);
    try {
      await expect.element(alert).not.toBeInTheDocument();
    } finally {
      release();
    }
    await expect.element(alert).toBeInTheDocument();
  });

  test("keeps the unusable-data warning, on the page and in the list, over a later failure until a run succeeds", async () => {
    const title = page.getByText("Your partner's data could not be used", {
      exact: true,
    });
    const row = page.getByText(/^A run sent your records, but your partner's/);
    const id = await visitAfter("partner-data-unusable");
    const reopenAfter = async (
      lastRun: ManagedExchangeLastRun,
      screen: ReactElement,
    ): Promise<void> => {
      await flushPendingUpdates();
      app.unmount();
      await recordManagedExchangeLastRun(id, lastRun, Date.parse(lastRun.at));
      app.render(screen);
    };
    const later: ManagedExchangeLastRun = {
      at: "2026-07-21T09:00:00.000Z",
      outcome: "failed",
      failureKind: "shared-name",
    };
    const succeeded: ManagedExchangeLastRun = {
      at: "2026-07-28T09:00:00.000Z",
      outcome: "succeeded",
    };

    await reopenAfter(later, createElement(ManagedRunSurface, { id }));
    await expect
      .element(page.getByText("The run could not be completed"))
      .toBeInTheDocument();
    await expect.element(title).toBeInTheDocument();
    await reopenAfter(later, createElement(SavedExchanges));
    await expect.element(row).toBeInTheDocument();
    await expect
      .element(page.getByText(/holds a file with this side's name/))
      .toBeInTheDocument();

    await reopenAfter(succeeded, createElement(SavedExchanges));
    await expect.element(page.getByText(/Last run succeeded/)).toBeVisible();
    await expect.element(row).not.toBeInTheDocument();
    await reopenAfter(succeeded, createElement(ManagedRunSurface, { id }));
    await expect
      .element(page.getByRole("button", { name: "Run exchange" }))
      .toBeInTheDocument();
    await expect.element(title).not.toBeInTheDocument();
  });

  test("shows no alert for a failed connection", async () => {
    await visitAfter("transport");
    expect(app.container.textContent).not.toContain("You need to");
  });
});
