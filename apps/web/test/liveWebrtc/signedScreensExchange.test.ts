/// <reference types="@vitest/browser-playwright/context" />

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { commands, page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { FINGERPRINT_REGEX } from "@alcove/core";
import { RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE } from "@alcove/cli-contract";

import {
  deleteSigningIdentity,
  listSigningIdentities,
} from "@psi/signingIdentityStore";
import { AcceptorScreen } from "@exchange/AcceptorScreen";
import { InviterScreen } from "@exchange/InviterScreen";
import { RECEIPT_DOWNLOAD_LABEL } from "@exchange/RunSurface";

import { createAppMount, flushPendingUpdates } from "../browser/renderApp";
import { captureDownloads } from "../browser/captureDownloads";

import { BROWSER_CSV, BROWSER_IDENTITY, CLI_PAIRS } from "./browserPeer";
import { CLI_IDENTITY } from "./legTypes";

import type {
  BrowserReceiptFiles,
  DownloadedFile,
  MadeIdentityFile,
  ReceiptVerification,
  SignedCliOutcome,
  SignedLegStart,
} from "./legTypes";

/**
 * A signed exchange between the web app's own screens and a signing `alcove`
 * process over WebRTC, once with each party inviting.
 *
 * The browser party is the invite or accept screen a user drives, in
 * Chromium: its name, its file, the signed receipt and the identity that
 * signs it, the coordination server where it invites, and the completion
 * screen's downloads. Only the router is stubbed, as across the browser
 * suite, since a real one cannot mount there. The CLI party is the real
 * program with `signing.mode: certificate` and no partner pin, so each side
 * adopts the other's certificate at first contact.
 *
 * Each run checks both receipts with `alcove verify-receipt`: the CLI party's
 * from its own output folder and configuration, and the browser party's as
 * its holder would, from the receipt, record, keys and result the completion
 * screen offered, the input, the identity file that signed, and the partner
 * fingerprint the screen listed. Each receipt names both parties.
 *
 * The Node side -- the broker and the `alcove` process -- runs behind the
 * vitest browser commands in `legCommands.ts`, and its failures have the
 * leg's environment prefix, as the CLI leg's do (`liveExchange.test.ts`).
 */

declare module "vitest/internal/browser" {
  interface BrowserCommands {
    startSignedWebrtcLeg: () => Promise<SignedLegStart>;
    signingIdentityFile: (name: string) => Promise<MadeIdentityFile>;
    startSignedCliInviter: () => Promise<string>;
    startSignedCliAcceptor: (invitation: string) => Promise<void>;
    signedCliOutcome: () => Promise<SignedCliOutcome>;
    verifyBrowserReceipt: (
      files: BrowserReceiptFiles,
    ) => Promise<ReceiptVerification>;
    stopSignedWebrtcLeg: () => Promise<void>;
  }
}

vi.mock("@tanstack/react-router", async () =>
  (await import("../browser/moduleMocks")).reactRouterMock(),
);

/** The verdict `alcove verify-receipt` prints for a signed receipt whose every
 * check passed, with each certificate anchored outside the receipt. */
const VERIFIED = "SIGNED RECEIPT VERIFIED";

/** The exchange record's verdict where no check failed but one or more could
 * not run. */
const RECORD_NOTHING_FAILED = "INCOMPLETE: no check failed";

/** The exchange record's line for its agreed-terms hash, given no terms file
 * and no configuration. */
const RECORD_TERMS_HASH_UNCHECKED =
  "agreed-terms hash: not checked (pass --config-file)";

/** Longest the browser party waits for its completion screen: the CLI party's
 * own deadline (`CLI_DEADLINE_MS` in ./cliPeer.ts). */
const COMPLETION_TIMEOUT_MS = 300_000;

const app = createAppMount();

async function clearIdentities(): Promise<void> {
  for (const entry of await listSigningIdentities())
    await deleteSigningIdentity(
      entry.kind === "usable" ? entry.identity.fingerprint : entry.storedUnder,
    );
}

function browserFile(): File {
  return new File([BROWSER_CSV], "clients.csv", { type: "text/csv" });
}

function fileInput(selector = 'input[type="file"]'): HTMLElement {
  const input = document.querySelector<HTMLElement>(selector);
  if (input === null) throw new Error(`no ${selector} on the screen`);
  return input;
}

/** The card's header, which states the setting while the card is closed. */
const signedReceiptHeader = () =>
  page.getByRole("button", { name: /^Signed receipt/ });

/** Open the signed-receipt card and turn the signed receipt on. */
async function turnSigningOn(): Promise<void> {
  await userEvent.click(signedReceiptHeader());
  await userEvent.click(page.getByRole("checkbox", { name: "Sign a receipt" }));
}

/** The text behind the download link named `name` on the completion
 * screen. */
async function downloaded(name: string): Promise<DownloadedFile> {
  const link = page.getByRole("link", { name }).element() as HTMLAnchorElement;
  const response = await fetch(link.href);
  return { fileName: link.download, text: await response.text() };
}

/** The fingerprint the completion screen lists under `term`. */
function listedFingerprint(term: string): string {
  const entry = Array.from(app.container.querySelectorAll("dt")).find(
    (dt) => dt.textContent === term,
  );
  const value = entry?.nextElementSibling?.textContent;
  if (value === undefined)
    throw new Error(`the completion screen lists no ${term}`);
  return value;
}

/** The identities the two certificates of `receipt` state, initiator
 * first. */
function receiptParties(receipt: string): [string, string] {
  const parsed = JSON.parse(receipt) as {
    initiator: { certificate: { identity: string } };
    responder: { certificate: { identity: string } };
  };
  return [
    parsed.initiator.certificate.identity,
    parsed.responder.certificate.identity,
  ];
}

/** Wait for the completion screen, then check both parties' receipts. */
async function expectBothReceiptsVerify(params: {
  started: SignedLegStart;
  browserFingerprint: string;
  browserIdentityFile: string;
  browserInvites: boolean;
}): Promise<void> {
  const { started, browserFingerprint, browserIdentityFile, browserInvites } =
    params;
  // The accepting party initiates the handshake, so its certificate is the
  // receipt's initiator (`handshakeRoleForRendezvousRole`).
  const parties: [string, string] = browserInvites
    ? [CLI_IDENTITY, BROWSER_IDENTITY]
    : [BROWSER_IDENTITY, CLI_IDENTITY];

  await expect
    .element(page.getByRole("heading", { level: 1 }), {
      timeout: COMPLETION_TIMEOUT_MS,
    })
    .toHaveTextContent("Exchange complete");

  const cli = await commands.signedCliOutcome();
  expect(cli.cli.killedOnDeadline, cli.cli.output).toBe(false);
  expect(cli.cli.exitCode, cli.cli.output).toBe(0);
  expect(cli.cli.pairs).toEqual(CLI_PAIRS);
  // The CLI party adopted the browser party's certificate at first contact.
  expect(cli.configuration).toContain(browserFingerprint);
  expect(cli.receiptParties).toEqual(parties);
  expect(cli.verification?.exitCode, cli.verification?.output).toBe(0);
  expect(cli.verification?.output).toContain(VERIFIED);

  expect(listedFingerprint("Your fingerprint")).toBe(browserFingerprint);
  const partnerFingerprint = listedFingerprint("Your partner's fingerprint");
  expect(partnerFingerprint).toBe(started.cliFingerprint);

  const receipt = await downloaded(RECEIPT_DOWNLOAD_LABEL);
  expect(receiptParties(receipt.text)).toEqual(parties);
  const verified = await commands.verifyBrowserReceipt({
    receipt,
    record: await downloaded("Download record (safe to share)"),
    keys: await downloaded("Download verification keys"),
    result: await downloaded("Download result"),
    input: BROWSER_CSV,
    identityFile: browserIdentityFile,
    partnerFingerprint,
  });
  expect(verified.output).toContain(VERIFIED);
  // The record's commitments open, and nothing fails, but its agreed-terms
  // hash needs this party's terms as a file, which the CLI writes beside its
  // record and the completion screen does not offer. That one check is what
  // leaves the verdict incomplete; the receipt's own terms hash is checked
  // above, from the partner terms the receipt holds.
  expect(verified.output).toContain(RECORD_NOTHING_FAILED);
  expect(
    verified.output
      .split("\n")
      .filter((line) => line.includes("not checked"))
      .map((line) => line.trim()),
  ).toEqual([RECORD_TERMS_HASH_UNCHECKED]);
  expect(verified.exitCode, verified.output).toBe(
    RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE,
  );
}

/** Stand the broker and the signing CLI party up, failing first on a broker
 * that is not the vendored one. */
async function startLeg(): Promise<SignedLegStart> {
  const started = await commands.startSignedWebrtcLeg();
  expect(
    started.readinessBody,
    "the port answered, but not with the standalone broker's own " +
      "readiness body; something other than that broker is behind it",
  ).toBe(started.expectedReadinessBody);
  return started;
}

beforeAll(async () => {
  // The browser project's desktop viewport, so the screens take their wide
  // layout.
  await page.viewport(1280, 800);
});

beforeEach(async () => {
  await clearIdentities();
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  window.location.hash = "";
  window.sessionStorage.clear();
  await clearIdentities();
  await commands.stopSignedWebrtcLeg();
}, 60_000);

afterAll(async () => {
  await commands.stopSignedWebrtcLeg();
}, 60_000);

describe("a signed exchange through the web app's screens and a signing CLI", () => {
  test("the browser invites, signing with an identity it made; the CLI accepts", async () => {
    const started = await startLeg();

    app.render(createElement(InviterScreen));
    await userEvent.fill(
      page.getByLabelText("Your name or agency"),
      BROWSER_IDENTITY,
    );
    await userEvent.upload(page.elementLocator(fileInput()), browserFile());
    await expect.element(page.getByText("clients.csv")).toBeInTheDocument();
    await userEvent.click(
      page.getByRole("button", { name: "Continue to matching & sharing" }),
    );
    await userEvent.click(
      page.getByRole("button", { name: "Continue to review & create" }),
    );
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toHaveTextContent("Review & create");

    await userEvent.fill(
      page.getByRole("textbox", { name: "Coordination server" }),
      started.signalingUrl,
    );

    await turnSigningOn();
    await userEvent.click(
      page.getByRole("button", {
        name: `Make a new identity for "${BROWSER_IDENTITY}"`,
      }),
    );
    const fingerprint = page.getByLabelText("Your fingerprint", {
      exact: true,
    });
    await expect.element(fingerprint).toBeInTheDocument();
    const browserFingerprint = fingerprint.element().textContent;
    expect(browserFingerprint).toMatch(FINGERPRINT_REGEX);
    const downloads = captureDownloads();
    try {
      await userEvent.click(
        page.getByRole("button", { name: "Save to a file" }),
      );
      await downloads.settled();
    } finally {
      downloads.restore();
    }
    expect(downloads.captured).toHaveLength(1);
    const browserIdentityFile = downloads.captured[0].text;

    await userEvent.click(
      page.getByRole("button", { name: "Create the invitation" }),
    );
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toHaveTextContent("Your invitation is ready");
    await userEvent.click(page.getByRole("button", { name: "Show full link" }));
    const link = (
      page
        .getByRole("textbox", { name: "Invitation as a link" })
        .element() as HTMLTextAreaElement
    ).value;

    await commands.startSignedCliAcceptor(link);
    await expectBothReceiptsVerify({
      started,
      browserFingerprint,
      browserIdentityFile,
      browserInvites: true,
    });
  });

  test("the CLI invites; the browser accepts, signing with an identity file it loaded", async () => {
    const started = await startLeg();
    const made = await commands.signingIdentityFile(BROWSER_IDENTITY);
    const invitation = await commands.startSignedCliInviter();

    window.location.hash = invitation;
    app.render(createElement(AcceptorScreen));
    await expect
      .element(page.getByText(`Invitation from ${CLI_IDENTITY}`))
      .toBeInTheDocument();
    await userEvent.click(
      page.getByRole("button", { name: "Continue: consent & your file" }),
    );
    await userEvent.upload(page.elementLocator(fileInput()), browserFile());
    await expect.element(page.getByText("clients.csv")).toBeInTheDocument();
    await userEvent.click(page.getByRole("checkbox"));
    await userEvent.fill(
      page.getByLabelText("Your name or agency"),
      BROWSER_IDENTITY,
    );
    await userEvent.click(
      page.getByRole("button", { name: "Accept and continue" }),
    );
    await expect
      .element(page.getByRole("heading", { name: "Confirm your columns" }))
      .toBeInTheDocument();

    await turnSigningOn();
    await userEvent.upload(
      page.elementLocator(fileInput('input[type="file"][accept*=".json"]')),
      new File([made.text], "alcove-signing-identity.json"),
    );
    await expect
      .element(page.getByLabelText("Your fingerprint", { exact: true }))
      .toHaveTextContent(made.fingerprint);

    await userEvent.click(
      page.getByRole("button", { name: "Start the exchange" }),
    );
    await expectBothReceiptsVerify({
      started,
      browserFingerprint: made.fingerprint,
      browserIdentityFile: made.text,
      browserInvites: false,
    });
  });
});
