/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  acceptorColumnsEditorState,
  acceptorInitialColumnsState,
  acceptorVerdict,
} from "@exchange/acceptorColumnsModel";
import { AcceptorColumnsStep } from "@exchange/AcceptorColumnsStep";
import { WebLobby } from "@exchange/WebLobby";

import {
  DIRECT_DEDUPLICATE_DEFAULT,
  DIRECT_LINKAGE_STRATEGY_DEFAULT,
} from "@console/directExchangeModel";
import { DirectConfirmSection } from "@console/DirectConfirmSection";
import { WebInviterScreen as InviterScreen } from "@exchange/WebInviterScreen";
import { OFFLINE_EXCHANGE_REASON } from "@psi/offlineExchangeGate";
import styles from "@styles/app.module.css";

import {
  acceptorTerms,
  reachReviewCreate as reachSharedReviewCreate,
} from "./acceptFixtures";
import { restoreConnectivity, setConnectivity } from "./connectivity";
import { createAppMount } from "./renderApp";

import type { ProfiledJobInput } from "@psi/jobClient/workInputClient";

// The block sits on the control that begins a live run -- the inviter's create,
// the acceptor's launch, the console's direct run -- each held with the same
// named reason while offline, and live again once the browser is not. The
// lobby's entries only navigate or read, and a create that only saves a file
// connects to nothing, so both stay open under an advisory instead. The managed
// re-run's own gate, the pattern these follow, is covered in offlineShell.test.ts.
//
// Chromium is where this belongs: `navigator.onLine` and its events are the
// platform signal under test, and a disabled state is a rendering fact rather
// than a model one.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

// The inviter screen transitively imports the rendezvous module; nothing here
// opens a transport.
vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

const app = createAppMount();

afterEach(() => {
  app.unmount();
  restoreConnectivity();
});

async function reachReviewCreate() {
  app.render(createElement(InviterScreen));
  await reachSharedReviewCreate({ console: false });
}

/** The create step's blocked-reason line, or the empty string once it is clear. */
function createStatusLine(): string {
  return (
    app.container.querySelector(`.${styles.statusLine}`)?.textContent ?? ""
  );
}

/** The acceptor step's blocked-reason line, empty exactly when nothing blocks. */
function launchBlockedReason(): string {
  return (
    app.container.querySelector('[data-testid="launch-blocked-reason"]')
      ?.textContent ?? ""
  );
}

function mountAcceptorColumnsStep() {
  const columns = ["first_name", "last_name"];
  const rows = [Object.fromEntries(columns.map((column) => [column, "x"]))];
  const columnsState = acceptorInitialColumnsState(columns);
  const editorState = acceptorColumnsEditorState(
    columnsState,
    acceptorTerms,
    rows,
  );
  const noop = () => undefined;
  app.render(
    createElement(AcceptorColumnsStep, {
      linkageTerms: acceptorTerms,
      columns,
      sanitizedColumnPositions: [],
      columnsState,
      editorState,
      verdict: acceptorVerdict(columns, acceptorTerms, editorState),
      onMetadataChange: noop,
      onRemap: noop,
      onReset: noop,
      onLaunch: noop,
      onBack: noop,
    }),
  );
}

// A mounted file the console already profiled, whose columns infer a linkable
// set of terms, so connectivity is the only thing that can close the direct run.
const directProfile: ProfiledJobInput = {
  name: "clients.csv",
  sizeBytes: 4096,
  modifiedAt: 1_700_000_000_000,
  rowCount: 2,
  columns: ["client_id", "first_name", "last_name", "dob", "program_code"],
  sanitizedColumnPositions: [],
  dateInputFormats: new Map(),
  columnSamples: new Map([
    ["client_id", ["1", "2"]],
    ["first_name", ["Ann", "Bo"]],
    ["last_name", ["Lee", "Ray"]],
    ["dob", ["01/02/1990", "03/04/1985"]],
    ["program_code", ["A", "B"]],
  ]),
};

/** The direct-exchange confirm step with the trust affirmation already given, so
 * nothing but connectivity stands between the operator and the run. */
function mountDirectConfirmSection() {
  const noop = () => undefined;
  app.render(
    createElement(DirectConfirmSection, {
      profile: directProfile,
      csvDelimiter: undefined,
      identity: "",
      onIdentity: noop,
      linkageStrategy: DIRECT_LINKAGE_STRATEGY_DEFAULT,
      onLinkageStrategy: noop,
      deduplicate: DIRECT_DEDUPLICATE_DEFAULT,
      onDeduplicate: noop,
      affirmed: true,
      onAffirm: noop,
      onRun: noop,
      onBack: noop,
      running: false,
    }),
  );
}

describe("the lobby's two ways into an exchange", () => {
  test("stay open offline, leaving the offline notice to the app's banner", async () => {
    setConnectivity(false);

    app.render(createElement(WebLobby));
    await userEvent.fill(page.getByLabelText("Invitation"), "an-invitation");

    // Neither entry runs anything: one navigates to the authoring spine, whose
    // save-a-file transports connect to nothing, and the other reads an
    // invitation this browser already holds. Holding them here would refuse the
    // offline-safe work as well.
    await expect
      .element(page.getByRole("link", { name: "Create an invitation" }))
      .toBeInTheDocument();
    const review = page.getByRole("button", { name: "Review invitation" });
    await expect.element(review).toBeEnabled();

    // The app shell's banner states being offline; the lobby does not repeat it.
    expect(
      page.getByText(OFFLINE_EXCHANGE_REASON, { exact: false }).query(),
    ).toBeNull();

    setConnectivity(true);

    await expect.element(review).toBeEnabled();
  });
});

describe("the inviter's create action", () => {
  test("is held with the named reason offline, and comes back with the connection", async () => {
    setConnectivity(false);
    await reachReviewCreate();

    const create = page.getByRole("button", { name: "Create invitation" });
    await expect.element(create).toBeDisabled();
    expect(createStatusLine()).toBe(OFFLINE_EXCHANGE_REASON);

    setConnectivity(true);

    await expect.element(create).toBeEnabled();
    expect(createStatusLine()).toBe("Ready to create.");
  });

  test("stays open offline for a transport that saves a file, which connects to nothing", async () => {
    setConnectivity(false);
    await reachReviewCreate();

    // The command-line transports seal the terms and hand an exchange file to
    // the operator's own tool: no listener, no dial, nothing this device's
    // connectivity decides.
    await page
      .getByLabelText("Over a shared folder, run by the command-line tool")
      .click();

    await expect
      .element(page.getByRole("button", { name: "Create invitation" }))
      .toBeEnabled();
    expect(createStatusLine()).toBe("Ready to create.");
  });
});

describe("the acceptor's launch", () => {
  test("is held with the named reason offline, and comes back with the connection", async () => {
    setConnectivity(false);
    mountAcceptorColumnsStep();

    const launch = page.getByRole("button", { name: "Start exchange" });
    await expect.element(launch).toBeDisabled();
    expect(launchBlockedReason()).toBe(OFFLINE_EXCHANGE_REASON);

    setConnectivity(true);

    await expect.element(launch).toBeEnabled();
    expect(launchBlockedReason()).toBe("");
  });
});

describe("the console's direct run", () => {
  test("is held with the named reason offline, and comes back with the connection", async () => {
    setConnectivity(false);
    mountDirectConfirmSection();

    const run = page.getByRole("button", { name: "Start exchange" });
    await expect.element(run).toBeDisabled();
    await expect
      .element(page.getByText(OFFLINE_EXCHANGE_REASON, { exact: false }))
      .toBeInTheDocument();

    setConnectivity(true);

    await expect.element(run).toBeEnabled();
    await expect
      .element(page.getByText(OFFLINE_EXCHANGE_REASON, { exact: false }))
      .not.toBeInTheDocument();
  });
});
