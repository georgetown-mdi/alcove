/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
  MANAGED_EXCHANGE_STORE_NAME,
  clearManagedExchanges,
  createManagedExchange,
  deleteManagedExchange,
  getManagedExchange,
  putManagedExchange,
  recordManagedExchangeLastRun,
  runTransaction,
} from "@psi/managed/managedExchangeStore";
import {
  NO_SAVED_SIGN_IN_TEXT,
  REMEMBER_SIGN_IN_LABEL,
  SAVED_SIGN_IN_TEXT,
  SIGN_IN_NOT_CHANGED_TITLE,
} from "@recurring/ManagedSftpSignIn";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { RUN_OUTCOME_UNSAVED_NOTE } from "@recurring/managedRunLaunchModel";
import { SFTP_PASSWORD_LABEL } from "@web/SftpSignInFields";
import { attendedRun } from "@recurring/attendedRuns";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { succeededRun } from "@psi/managed/managedRunRotate";

import { SFTP_RECORD_FIELDS } from "../utils/sftpNoShow";
import { rotatingDataExchange } from "../utils/rotatingDataExchange";
import { storedSignIn } from "../utils/sftpSignInFixtures";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { openSections } from "./savedExchangeSections";

import type { ManagedExchangeRunResult } from "@psi/managed/managedExchangeRun";
import type { ManagedRunDriverConfig } from "@psi/managed/managedRunDriver";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { RunOutputs } from "@psi/runOutputs";

// A run keeps going through the store errors it does not need to stop for: a
// success stamp the store aborts leaves the results on screen with a note that
// the outcome was not saved, a sign-in the store refuses is said beside the
// results, or at the page's next visit where it was left, and a record read
// again while a run is in flight leaves the run to finish. A page opened again
// before a sign-in is saved shows it as saved once it is.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

// What a test varies about the stubbed run. `realRun` drives the real
// run+rotate critical section with stubbed phases, its success stamp failed by
// the store when `faultStamp` is set; otherwise the run parks on `hold` until
// the test releases it. The server accepts the sign-in once `accepts` settles.
const stub = vi.hoisted(() => ({
  realRun: false,
  faultStamp: false,
  accepts: undefined as Promise<void> | undefined,
  hold: undefined as Promise<void> | undefined,
  started: undefined as (() => void) | undefined,
  signal: undefined as AbortSignal | undefined,
}));

const WITHHELD: RunOutputs = { kind: "withheld" };

vi.mock("@psi/managed/managedRunDriver", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { runManagedExchange } =
    await import("@psi/managed/managedExchangeRun");
  return {
    ...actual,
    runManagedExchangeInBrowser: async (
      config: ManagedRunDriverConfig,
    ): Promise<ManagedExchangeRunResult<RunOutputs>> => {
      stub.signal = config.signal;
      if (stub.accepts !== undefined) await stub.accepts;
      config.sftpSignIn?.onAccepted?.();
      if (stub.realRun)
        return await runManagedExchange({
          record: { id: config.record.id },
          runStartedAtMs: Date.now(),
          acquireInput: () => Promise.resolve(undefined),
          handshake: async (_input, markRotationInFlight) => {
            await markRotationInFlight();
            return undefined;
          },
          dataExchange: rotatingDataExchange(generateSharedSecret(), () => {
            if (stub.faultStamp) storeFault.armedFor = config.record.id;
            return Promise.resolve(WITHHELD);
          }),
        });
      stub.started?.();
      await stub.hold;
      return {
        exchange: WITHHELD,
        lastRun: succeededRun(Date.now()),
        lastRunSaved: true,
        rotatedSecret: "rotated",
      };
    },
  };
});

// The surface's terms section, standing in as the control whose change tells
// the page to read the stored exchange again: the real one withholds its writes
// while a run is in flight, but a write it began just before the run can land
// during it.
vi.mock("@recurring/ManagedTermsUpdate", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ManagedTermsUpdate: ({ onChanged }: { onChanged: () => void }) =>
    createElement(
      "button",
      { type: "button", onClick: onChanged },
      "Read the exchange again",
    ),
}));

/**
 * A request failure IndexedDB itself raises on the next write of the record
 * it is armed for: the write's `put` is issued as an `add` of a key the store already
 * holds, which fails the request with a ConstraintError and aborts the
 * transaction. What `transaction.error` holds at the bubbled `error` event and
 * at the `abort` event that follows is recorded, for the test to assert;
 * `aborted` resolves with the latter once the abort event fires.
 */
const storeFault = vi.hoisted(() => ({
  armedFor: undefined as string | undefined,
  /** Whether the store refuses each sign-in it is given. */
  signIns: false,
  atError: undefined as DOMException | null | undefined,
  requestError: undefined as DOMException | null | undefined,
  aborted: undefined as unknown as Promise<DOMException | null>,
  recordAbort: undefined as unknown as (error: DOMException | null) => void,
}));

/** The error `aborted` resolves with, or a failure naming the missing abort. */
function abortRecorded(): Promise<DOMException | null> {
  return Promise.race([
    storeFault.aborted,
    new Promise<never>((_, reject) =>
      setTimeout(
        () =>
          reject(new Error("the store never aborted the stamp's transaction")),
        4_000,
      ),
    ),
  ]);
}

const realPut = IDBObjectStore.prototype.put;

function installStoreFault(): void {
  IDBObjectStore.prototype.put = function (
    this: IDBObjectStore,
    value: unknown,
    key?: IDBValidKey,
  ): IDBRequest<IDBValidKey> {
    if (
      storeFault.signIns &&
      this.name === MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME
    ) {
      // The second `add` of the key fails, which aborts the transaction.
      this.add(value, key);
      return this.add(value, key);
    }
    if (
      storeFault.armedFor === undefined ||
      this.name !== MANAGED_EXCHANGE_STORE_NAME ||
      (value as { id?: unknown }).id !== storeFault.armedFor
    )
      return realPut.call(this, value, key);
    storeFault.armedFor = undefined;
    const transaction = this.transaction;
    const request = this.add(value, key);
    // On the request rather than the transaction, so it runs before the
    // store's own transaction handler, whose rejection resumes the caller.
    request.addEventListener("error", () => {
      storeFault.atError = transaction.error;
      storeFault.requestError = request.error;
    });
    transaction.addEventListener("abort", () => {
      storeFault.recordAbort(transaction.error);
    });
    return request;
  };
}

async function workingFolder(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return await root.getDirectoryHandle("managed-folder", { create: true });
}

async function createExchange(label: string) {
  return await createManagedExchange({
    label,
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    workingDirectoryHandle: await workingFolder(),
  });
}

const app = createAppMount();

beforeEach(async () => {
  await clearManagedExchanges();
  installStoreFault();
  storeFault.armedFor = undefined;
  storeFault.signIns = false;
  storeFault.atError = undefined;
  storeFault.requestError = undefined;
  storeFault.aborted = new Promise((resolve) => {
    storeFault.recordAbort = resolve;
  });
  stub.realRun = false;
  stub.faultStamp = false;
  stub.accepts = undefined;
  stub.hold = undefined;
  stub.started = undefined;
  stub.signal = undefined;
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  IDBObjectStore.prototype.put = realPut;
  await clearManagedExchanges();
});

test("an aborted stamp rejects with the failed request's error, which transaction.error holds only from the abort on", async () => {
  const created = await createExchange("Riverbend quarterly");
  storeFault.armedFor = created.id;

  const rejection = await recordManagedExchangeLastRun(
    created.id,
    succeededRun(Date.now()),
    Date.now(),
  ).then(
    () => undefined,
    (reason: unknown) => reason,
  );

  // The error event, which the write rejects on, fires before the abort sets
  // transaction.error: the rejection is the request's own error.
  expect(storeFault.atError).toBeNull();
  expect(storeFault.requestError?.name).toBe("ConstraintError");
  expect(rejection).toBe(storeFault.requestError);
  // The abort event follows in a later task, holding the same error.
  expect(await abortRecorded()).toBe(storeFault.requestError);
  expect((await getManagedExchange(created.id))?.lastRun).toBeUndefined();
});

test("a run whose success stamp the store aborts shows its results and says the outcome was not saved", async () => {
  const created = await createExchange("Riverbend quarterly");
  stub.realRun = true;
  stub.faultStamp = true;
  app.render(createElement(ManagedRunSurface, { id: created.id }));
  const runButton = page.getByRole("button", { name: "Run exchange" });
  await expect.element(runButton).toBeEnabled();
  await runButton.click();

  await expect
    .element(page.getByRole("heading", { name: "Exchange complete" }))
    .toBeInTheDocument();
  await expect
    .element(page.getByText(RUN_OUTCOME_UNSAVED_NOTE.title))
    .toBeInTheDocument();
  await expect
    .element(page.getByText(RUN_OUTCOME_UNSAVED_NOTE.message))
    .toBeInTheDocument();
  // The abort was IndexedDB's own, with the timing the store write reads. The
  // note shows once the write rejects at the error event; the abort event
  // follows in a later task, so it may not have fired yet.
  expect(storeFault.atError).toBeNull();
  expect((await abortRecorded())?.name).toBe("ConstraintError");
  // The rotation committed before the stamp; the stamp did not.
  const stored = await getManagedExchange(created.id);
  expect(stored?.sharedSecret).not.toBe(created.sharedSecret);
  expect(stored?.lastRun).toBeUndefined();
});

test("a run whose success stamp the store takes shows no such note", async () => {
  const created = await createExchange("Riverbend quarterly");
  stub.realRun = true;
  app.render(createElement(ManagedRunSurface, { id: created.id }));
  const runButton = page.getByRole("button", { name: "Run exchange" });
  await expect.element(runButton).toBeEnabled();
  await runButton.click();

  await expect
    .element(page.getByRole("heading", { name: "Exchange complete" }))
    .toBeInTheDocument();
  expect(
    page.getByText(RUN_OUTCOME_UNSAVED_NOTE.title).elements(),
  ).toHaveLength(0);
  expect((await getManagedExchange(created.id))?.lastRun?.outcome).toBe(
    "succeeded",
  );
});

test("a sign-in the store refuses as the server accepts it is said beside the results", async () => {
  const created = await createManagedExchange({
    label: "Riverbend quarterly",
    ...SFTP_RECORD_FIELDS,
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    workingDirectoryHandle: await workingFolder(),
  });
  storeFault.signIns = true;
  app.render(createElement(ManagedRunSurface, { id: created.id }));
  await userEvent.fill(
    page.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true }),
    "example-test-password",
  );
  await expect
    .element(page.getByRole("checkbox", { name: REMEMBER_SIGN_IN_LABEL }))
    .toBeChecked();
  await page.getByRole("button", { name: "Run exchange" }).click();

  await expect
    .element(page.getByRole("heading", { name: "Exchange complete" }))
    .toBeInTheDocument();
  await expect
    .element(page.getByText(SIGN_IN_NOT_CHANGED_TITLE))
    .toBeInTheDocument();
  await expect
    .element(
      page.getByText(
        "The run signed in, but this browser could not save the sign-in.",
      ),
    )
    .toBeInTheDocument();
  expect(await storedSignIn(created.id)).toBeUndefined();
});

describe("the sign-in of a run whose page was left", () => {
  const notSaved = () => page.getByText(SIGN_IN_NOT_CHANGED_TITLE);

  /** Run with a password given at the page, and leave the page before the
   * server has accepted it. */
  async function leaveBeforeItIsAccepted(
    fields: Partial<NewManagedExchange> = {},
  ): Promise<{ id: string; accept: () => void }> {
    const { id } = await createManagedExchange({
      label: "Riverbend quarterly",
      ...SFTP_RECORD_FIELDS,
      side: "inviter",
      sharedSecret: generateSharedSecret(),
      workingDirectoryHandle: await workingFolder(),
      ...fields,
    });
    let accept!: () => void;
    stub.accepts = new Promise<void>((resolve) => {
      accept = resolve;
    });
    app.render(createElement(ManagedRunSurface, { id }));
    await userEvent.fill(
      page.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true }),
      "example-test-password",
    );
    await page.getByRole("button", { name: "Run exchange" }).click();
    await vi.waitFor(() => {
      expect(stub.signal).toBeDefined();
    });
    await flushPendingUpdates();
    app.unmount();
    return { id, accept };
  }

  async function runCompleted(id: string): Promise<void> {
    await expect.poll(() => attendedRun(id)?.state.phase.kind).toBe("complete");
    await expect
      .poll(() => attendedRun(id)?.state.signInNotSaved)
      .toBeDefined();
  }

  test("shows as saved on a page opened again before it was saved", async () => {
    let release!: () => void;
    stub.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const anchor = new Date(Date.now() + 7_200_000).toISOString();
    const { id, accept } = await leaveBeforeItIsAccepted({
      schedule: {
        anchor,
        intervalDays: 1,
        windowSeconds: 10_800,
        nextWindow: anchor,
        consecutiveMisses: 0,
      },
    });
    app.render(createElement(ManagedRunSurface, { id }));
    await expect
      .element(page.getByText(NO_SAVED_SIGN_IN_TEXT))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("under SFTP sign-in. Not yet."))
      .toBeInTheDocument();
    // The sign-in fields take nothing during a run; the page's others do.
    await expect
      .element(page.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true }))
      .toHaveAttribute("readonly");
    await openSections("Local settings");
    const label = page.getByRole("textbox", { name: "Label" });
    await userEvent.fill(label, "Riverbend annual");

    accept();
    await expect
      .element(page.getByText(SAVED_SIGN_IN_TEXT.password))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("under SFTP sign-in. Done."))
      .toBeInTheDocument();
    await expect.element(label).toHaveValue("Riverbend annual");
    expect(notSaved().query()).toBeNull();
    release();
    await expect
      .element(page.getByRole("heading", { name: "Exchange complete" }))
      .toBeInTheDocument();
  });

  test("is said where the stored copy can no longer be loaded", async () => {
    const { id, accept } = await leaveBeforeItIsAccepted();
    await runTransaction(
      MANAGED_EXCHANGE_STORE_NAME,
      "readwrite",
      ({ store }) => {
        store(MANAGED_EXCHANGE_STORE_NAME).put({ id });
        return () => undefined;
      },
    );
    accept();
    await runCompleted(id);

    app.render(createElement(ManagedRunSurface, { id }));
    await expect
      .element(
        page.getByRole("heading", { name: "This exchange cannot be loaded" }),
      )
      .toBeInTheDocument();
    await expect.element(notSaved()).toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "The run signed in, but this browser could not save the sign-in.",
        ),
      )
      .toBeInTheDocument();
  });

  test("is said beside the results when the person comes back", async () => {
    storeFault.signIns = true;
    const { id, accept } = await leaveBeforeItIsAccepted();
    accept();
    await runCompleted(id);

    app.render(createElement(ManagedRunSurface, { id }));
    await expect
      .element(page.getByRole("heading", { name: "Exchange complete" }))
      .toBeInTheDocument();
    await expect.element(notSaved()).toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "The run signed in, but this browser could not save the sign-in.",
        ),
      )
      .toBeInTheDocument();
  });

  test("is said on a page opened before it failed, and not again once that page is left", async () => {
    storeFault.signIns = true;
    let release!: () => void;
    stub.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { id, accept } = await leaveBeforeItIsAccepted();
    app.render(createElement(ManagedRunSurface, { id }));
    await expect
      .element(page.getByRole("button", { name: "Stop this run" }))
      .toBeInTheDocument();
    expect(notSaved().query()).toBeNull();

    accept();
    await expect.element(notSaved()).toBeInTheDocument();
    await flushPendingUpdates();
    app.unmount();

    app.render(createElement(ManagedRunSurface, { id }));
    await expect
      .element(page.getByText(NO_SAVED_SIGN_IN_TEXT))
      .toBeInTheDocument();
    expect(notSaved().query()).toBeNull();
    release();
    await expect
      .element(page.getByRole("heading", { name: "Exchange complete" }))
      .toBeInTheDocument();
    expect(notSaved().query()).toBeNull();
  });

  test("is said where the exchange was removed in another window meanwhile", async () => {
    const { id, accept } = await leaveBeforeItIsAccepted();
    await deleteManagedExchange(id);
    accept();
    await runCompleted(id);

    app.render(createElement(ManagedRunSurface, { id }));
    await expect
      .element(page.getByRole("heading", { name: "Exchange not found" }))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "This exchange is no longer saved in this browser, so the sign-in was not saved.",
        ),
      )
      .toBeInTheDocument();
  });
});

test("a record read again during a run leaves the run to finish", async () => {
  const created = await createExchange("Riverbend quarterly");
  let release!: () => void;
  stub.hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    stub.started = resolve;
  });
  app.render(createElement(ManagedRunSurface, { id: created.id }));
  const runButton = page.getByRole("button", { name: "Run exchange" });
  await expect.element(runButton).toBeEnabled();
  await runButton.click();
  await started;

  const stored = await getManagedExchange(created.id);
  if (stored === undefined) throw new Error("the exchange is gone");
  await putManagedExchange({ ...stored, label: "Riverbend annual" });
  await page.getByRole("button", { name: "Read the exchange again" }).click();
  await expect
    .element(page.getByRole("heading", { name: "Riverbend annual" }))
    .toBeInTheDocument();
  expect(stub.signal?.aborted).toBe(false);

  release();
  await expect
    .element(page.getByRole("heading", { name: "Exchange complete" }))
    .toBeInTheDocument();
});
