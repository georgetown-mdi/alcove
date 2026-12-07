/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { commands, page, userEvent } from "vitest/browser";

import { createElement } from "react";

// Load Mantine's stylesheet so components render with their real geometry.
import "@mantine/core/styles.css";

import { decodeInvitation } from "@alcove/core";

import { AcceptorScreen } from "@exchange/AcceptorScreen";
import { HOST_KEY_CONFIRM_TITLE } from "@exchange/HostKeyConfirmDialog";
import { InviterScreen } from "@exchange/InviterScreen";
import styles from "@styles/app.module.css";
import { writeSftpRelaySetting } from "@psi/transport/sftpRelaySetting";

import {
  clearManagedExchanges,
  getManagedExchange,
  listManagedExchanges,
} from "@psi/managed/managedExchangeStore";
import { runManagedExchangeInBrowser } from "@psi/managed/managedRunDriver";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import { BROWSER_CSV } from "../liveWebrtc/browserPeer";
import { createAppMount } from "./renderApp";

declare module "vitest/internal/browser" {
  interface BrowserCommands {
    rerunCliSftpParty: (id: number) => Promise<void>;
  }
}

/**
 * The hosted inviter's and acceptor's screens, unmocked below the router,
 * each running one SFTP exchange against a native sshd through an SFTP relay
 * served over `wss` under the run's test certificate
 * (test/devServer/relayTls.ts), with the built `alcove` as the other party
 * (test/devServer/sftpCliParty.ts). The relay url is one a page saves or an
 * invitation names, so it is `wss`, as no `ws` url may be.
 */

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

// A native sshd takes a password on Linux only, so this skips elsewhere; the
// run's prerequisite gate (test/requireTestPrerequisites.ts) names a missing
// sshd.
const passwordTest = test.skipIf(
  !(await commands.sshPasswordTargetAvailable()),
);

/** A whole exchange over polled files, a cold WASM load on each side, and a
 * Node process start for the CLI party. The screen's run polls at the core
 * default interval, so the exchange alone takes about two minutes here. */
const EXCHANGE_TEST_TIMEOUT_MS = 300_000;

const TEST_PASSWORD = "example-test-password";

const app = createAppMount();
const cleanups: Array<() => Promise<void>> = [];

/** The screen reaches its completion heading and the CLI party exits 0; a
 * screen that stops first fails with the CLI party's own output, which states
 * why that side stopped. */
async function expectCompletedWith(cliId: number): Promise<void> {
  const heading = page.getByRole("heading", { level: 1 });
  const ended = page.getByText("Exchange failed");
  await expect
    .poll(
      () =>
        heading.query()?.textContent === "Exchange complete" ||
        ended.query() !== null,
      { timeout: EXCHANGE_TEST_TIMEOUT_MS - 30_000, interval: 1_000 },
    )
    .toBe(true);
  const outcome = await commands.cliSftpPartyOutcome(cliId);
  expect(heading.query()?.textContent, outcome.output).toBe(
    "Exchange complete",
  );
  expect(outcome, outcome.output).toMatchObject({
    exitCode: 0,
    killedOnDeadline: false,
  });
}

afterEach(async () => {
  app.unmount();
  window.location.hash = "";
  writeSftpRelaySetting(undefined);
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await clearManagedExchanges();
});

describe("the hosted inviter screen against a real SFTP server", () => {
  passwordTest(
    "creates the invitation naming its wss relay, checks the server's key with the operator, and completes the exchange with the CLI",
    async () => {
      const target = await commands.startSshTarget({
        origin: location.origin,
        password: TEST_PASSWORD,
        tls: true,
      });
      cleanups.push(() => commands.stopSshTarget(target.id));
      expect(target.relayUrl).toMatch(/^wss:\/\/127\.0\.0\.1:\d+\//);
      const fingerprint = target.hostKeyFingerprints.ed25519 ?? "";

      app.render(createElement(InviterScreen));
      await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
      const fileInput = document.querySelector('input[type="file"]');
      await userEvent.upload(
        page.elementLocator(fileInput as HTMLElement),
        new File([BROWSER_CSV], "input.csv", { type: "text/csv" }),
      );
      await expect.element(page.getByText("input.csv")).toBeInTheDocument();
      await page
        .getByRole("button", { name: "Continue to matching & sharing" })
        .click();
      await page
        .getByRole("button", { name: "Continue to review & create" })
        .click();

      await page.getByLabelText("Over SFTP, in this browser").click();
      await page.getByRole("button", { name: "Set the SFTP relay" }).click();
      await userEvent.fill(
        page.getByLabelText("SFTP relay url"),
        target.relayUrl,
      );
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await userEvent.fill(
        page.getByLabelText("SFTP server", { exact: true }),
        target.serverHost,
      );
      await userEvent.fill(
        page.getByLabelText("Port"),
        String(target.serverPort),
      );
      await userEvent.fill(page.getByLabelText("Directory"), target.remoteRoot);
      await userEvent.fill(page.getByLabelText("Username"), target.username);
      await userEvent.fill(
        page.getByLabelText("Password", { exact: true }),
        TEST_PASSWORD,
      );
      await page.getByRole("button", { name: "Create the invitation" }).click();

      const dialog = page.getByRole("dialog", { name: HOST_KEY_CONFIRM_TITLE });
      await expect.element(dialog).toMatchTextContent(fingerprint);
      await page.getByRole("button", { name: "Trust this key" }).click();

      await page.getByRole("button", { name: "Show full invitation" }).click();
      const encoded = (
        document.querySelector(`.${styles.revealArea}`) as HTMLTextAreaElement
      ).value;
      const token = await decodeInvitation(encoded);
      expect(token.connectionEndpoint).toMatchObject({
        channel: "sftp",
        relayUrl: target.relayUrl,
      });

      const cli = await commands.startCliSftpParty(target.id, {
        seat: "acceptor",
        invitation: encoded,
        remotePath: target.remoteRoot,
      });
      cleanups.push(() => commands.stopCliSftpParty(cli.id));

      await expectCompletedWith(cli.id);
    },
    EXCHANGE_TEST_TIMEOUT_MS,
  );
});

describe("the hosted acceptor screen against a real SFTP server", () => {
  passwordTest(
    "accepts the CLI's invitation through the relay it names, checks the server's key with the operator, completes the exchange, and saved, runs it again unattended with the CLI",
    async () => {
      const target = await commands.startSshTarget({
        origin: location.origin,
        password: TEST_PASSWORD,
        tls: true,
      });
      cleanups.push(() => commands.stopSshTarget(target.id));
      const fingerprint = target.hostKeyFingerprints.ed25519 ?? "";
      const cli = await commands.startCliSftpParty(target.id, {
        seat: "inviter",
        remotePath: target.remoteRoot,
        sftpRelay: target.relayUrl,
      });
      cleanups.push(() => commands.stopCliSftpParty(cli.id));
      const encoded = cli.invitation ?? "";
      expect((await decodeInvitation(encoded)).connectionEndpoint).toEqual({
        channel: "sftp",
        host: target.serverHost,
        port: target.serverPort,
        path: target.remoteRoot,
        relayUrl: target.relayUrl,
      });

      window.location.hash = encoded;
      app.render(createElement(AcceptorScreen));
      await page
        .getByRole("button", { name: "Continue: consent & your file" })
        .click();
      await page.getByRole("checkbox").click();
      await userEvent.fill(page.getByLabelText("Your name"), "Sam Alvarez");
      const fileInput = document.querySelector('input[type="file"]');
      await userEvent.upload(
        page.elementLocator(fileInput as HTMLElement),
        new File([BROWSER_CSV], "input.csv", { type: "text/csv" }),
      );
      await page.getByRole("button", { name: "Accept and continue" }).click();
      await expect
        .element(page.getByRole("heading", { name: "Confirm your columns" }))
        .toBeInTheDocument();

      await userEvent.fill(page.getByLabelText("Username"), target.username);
      await userEvent.fill(
        page.getByLabelText("Password", { exact: true }),
        TEST_PASSWORD,
      );
      await page.getByRole("button", { name: "Start the exchange" }).click();

      const dialog = page.getByRole("dialog", { name: HOST_KEY_CONFIRM_TITLE });
      await expect.element(dialog).toMatchTextContent(fingerprint);
      await page.getByRole("button", { name: "Trust this key" }).click();

      await expectCompletedWith(cli.id);

      // Saved, the exchange keeps the connection the run signed in over, the
      // key it checked, and the relay it dialed, and no password; its sign-in
      // key is the line the page shows.
      await page
        .getByRole("button", { name: "Save as a recurring exchange" })
        .click();
      await expect
        .element(page.getByText("Saved as a recurring exchange."))
        .toBeInTheDocument();
      const line =
        document.querySelector(`.${styles.handoffCode}`)?.textContent ?? "";
      expect(line).toMatch(/^ecdsa-sha2-nistp256 /);
      await commands.authorizeSshKey(target.id, line);
      const [saved] = await listManagedExchanges();
      expect(saved.sftpRelayUrl).toBe(target.relayUrl);
      expect(saved.exchangeFile.connection).toMatchObject({
        channel: "sftp",
        server: { hostKeyFingerprint: fingerprint },
      });
      expect(JSON.stringify(saved)).not.toContain(TEST_PASSWORD);
      app.unmount();

      // The next run, as a schedule starts it: no one at the page, the pin
      // the save kept, and the CLI under the key file its run rotated.
      await commands.rerunCliSftpParty(cli.id);
      const record = runnableManagedExchangeOrRefuse(saved);
      await runManagedExchangeInBrowser({
        record,
        source: {
          kind: "file",
          file: new File([BROWSER_CSV], "input.csv", { type: "text/csv" }),
        },
        signal: new AbortController().signal,
        urls: { create: () => "blob:result", revoke: () => {} },
      });
      const outcome = await commands.cliSftpPartyOutcome(cli.id);
      expect(outcome, outcome.output).toMatchObject({ exitCode: 0 });
      const after = await getManagedExchange(saved.id);
      expect(after?.lastRun?.outcome).toBe("succeeded");
      expect(after?.sharedSecret).toBe(outcome.nextSecret);
    },
    2 * EXCHANGE_TEST_TIMEOUT_MS,
  );
});
