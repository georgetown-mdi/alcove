/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import { commands, page, userEvent } from "vitest/browser";

import { createElement } from "react";

// Load Mantine's stylesheet so components render with their real geometry.
import "@mantine/core/styles.css";

import { decodeInvitation } from "@alcove/core/config/invitation";

import { HOST_KEY_CONFIRM_TITLE } from "@exchange/HostKeyConfirmDialog";
import { WebInviterScreen as InviterScreen } from "@web/WebInviterScreen";
import { LOCKLESS_RENDEZVOUS_LABEL } from "@exchange/exchangeFilesModel";
import { WebAcceptorScreen } from "@web/WebAcceptorScreen";
import styles from "@styles/app.module.css";
import { writeSftpRelaySetting } from "@psi/transport/sftpRelaySetting";

import {
  clearManagedExchanges,
  getManagedExchange,
  listManagedExchanges,
} from "@psi/managed/managedExchangeStore";
import { PARTNER_FILE_TOO_OLD_RUN_NOTICE } from "@psi/runWarnings";
import { connectionRows } from "@recurring/managedDetailModel";
import { runManagedExchangeInBrowser } from "@psi/managed/managedRunDriver";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import { BROWSER_CSV } from "../liveWebrtc/browserPeer";
import { captureDownloads } from "./captureDownloads";
import { createAppMount } from "./renderApp";
import { openDisclosure } from "./collapsePanels";

import type * as ManagedExchangeStore from "@psi/managed/managedExchangeStore";
import type * as SftpRunConnection from "@psi/transport/sftpRunConnection";
import type {
  CliSftpFileHandling,
  CliSftpPartyRerunOptions,
} from "../devServer/sftpCliParty";
import type { AppMount } from "./renderApp";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { SshTarget } from "../devServer/sshTargetCommands";

declare module "vitest/internal/browser" {
  interface BrowserCommands {
    rerunCliSftpParty: (
      id: number,
      options?: CliSftpPartyRerunOptions,
    ) => Promise<void>;
    waitForSharedDirectoryHello: (targetId: number) => Promise<string>;
    ageSharedDirectoryHello: (targetId: number, ageMs: number) => Promise<void>;
    makeFolder: (targetId: number, name: string) => Promise<void>;
    sharedDirectoryFiles: (targetId: number) => Promise<Record<string, string>>;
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

/** The run a case cuts once this browser has stored the next secret: the
 * rotation write completes, then the run is aborted before it can succeed. */
const cutAfterStore = vi.hoisted(() => ({
  controller: undefined as AbortController | undefined,
  stored: 0,
}));

vi.mock("@psi/managed/managedExchangeStore", async (importOriginal) => {
  const actual = await importOriginal<typeof ManagedExchangeStore>();
  return {
    ...actual,
    persistManagedExchangeRotation: async (
      ...args: Parameters<typeof actual.persistManagedExchangeRotation>
    ) => {
      const stored = await actual.persistManagedExchangeRotation(...args);
      if (cutAfterStore.controller !== undefined) {
        cutAfterStore.stored += 1;
        cutAfterStore.controller.abort(
          new Error("the run was cut after it stored the next secret"),
        );
      }
      return stored;
    },
  };
});

// The browser party polls as fast as the CLI party does
// (test/devServer/sftpCliParty.ts): at the core default interval each exchange
// takes about two minutes. The saved connection stays the one the run signed
// in over, which the override does not reach.
vi.mock("@psi/transport/sftpRunConnection", async (importOriginal) => {
  const actual = await importOriginal<typeof SftpRunConnection>();
  return {
    ...actual,
    openSftpRunConnection: (
      options: Parameters<typeof actual.openSftpRunConnection>[0],
    ) =>
      actual.openSftpRunConnection({
        ...options,
        connection: {
          ...options.connection,
          options: { ...options.connection.options, pollIntervalMs: 200 },
        },
      }),
  };
});

// A native sshd takes a password on Linux only, so this skips elsewhere; the
// run's prerequisite gate (test/requireTestPrerequisites.ts) names a missing
// sshd.
const passwordTest = test.skipIf(
  !(await commands.sshPasswordTargetAvailable()),
);

/** A whole exchange over files both parties poll every 200 ms, a cold WASM
 * load on each side, and a Node process start for the CLI party: well under
 * a minute here. */
const EXCHANGE_TEST_TIMEOUT_MS = 120_000;

/** The cut run's CLI fails once the cut browser party goes silent; this bounds
 * that wait, far past a step of the warm page at the fast poll interval. */
const CUT_RUN_INACTIVITY_TIMEOUT_SECONDS = 30;

const TEST_PASSWORD = "example-test-password";

const app = createAppMount();
/** The other party's page, where both parties are in this browser. */
const partnerApp = createAppMount();
const cleanups: Array<() => Promise<void>> = [];

beforeAll(() => commands.requireFreshCliBuild());

/** The screen reaches its completion heading and the CLI party exits 0; a
 * screen that stops first fails with the CLI party's own output, which states
 * why that side stopped. */
async function expectCompletedWith(cliId: number): Promise<void> {
  const heading = page.getByRole("heading", { level: 1 });
  const ended = page.getByText("Exchange stopped");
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

/** Save the exchange the screen completed, and authorize the sign-in key line
 * the page shows on the target's account. */
async function saveAndAuthorize(
  targetId: number,
): Promise<ManagedExchangeRecord> {
  await page
    .getByRole("button", { name: "Save as a recurring exchange" })
    .click();
  await expect
    .element(page.getByText("Saved as a recurring exchange."))
    .toBeInTheDocument();
  const line =
    document.querySelector(`.${styles.handoffCode}`)?.textContent ?? "";
  expect(line).toMatch(/^ecdsa-sha2-nistp256 /);
  await commands.authorizeSshKey(targetId, line);
  const [saved] = await listManagedExchanges();
  app.unmount();
  return saved;
}

/** A run of the saved exchange as a schedule starts it: no one at the page,
 * and the pin the save kept. */
async function runSaved(
  id: string,
  signal: AbortSignal = new AbortController().signal,
): Promise<unknown> {
  const stored = await getManagedExchange(id);
  if (stored === undefined) throw new Error(`no saved exchange ${id}`);
  return runManagedExchangeInBrowser({
    record: runnableManagedExchangeOrRefuse(stored),
    source: {
      kind: "file",
      file: new File([BROWSER_CSV], "input.csv", { type: "text/csv" }),
    },
    signal,
    urls: { create: () => "blob:result", revoke: () => {} },
  });
}

/** The CLI under the key file its last run left, and the saved exchange, run
 * again: both complete, with no re-invite, and hold the same next secret. */
async function expectRerunCompletes(id: string, cliId: number): Promise<void> {
  await commands.rerunCliSftpParty(cliId);
  await runSaved(id);
  const outcome = await commands.cliSftpPartyOutcome(cliId);
  expect(outcome, outcome.output).toMatchObject({ exitCode: 0 });
  const after = await getManagedExchange(id);
  expect(after?.lastRun?.outcome).toBe("succeeded");
  expect(after?.sharedSecret).toBe(outcome.nextSecret);
}

/**
 * Run the saved exchange with the CLI in `role`, and cut this browser's run
 * once it has stored the next secret, before it succeeds; the CLI's run then
 * fails on its own. The party that writes its hello first in the shared
 * directory is the key exchange's responder, so the order the two start in
 * decides the role.
 */
async function cutAfterStoringIn(
  role: HandshakeRole,
  id: string,
  cliId: number,
  targetId: number,
): Promise<void> {
  const before = await getManagedExchange(id);
  const controller = new AbortController();
  cutAfterStore.controller = controller;
  cutAfterStore.stored = 0;
  const cutRun = {
    inactivityTimeoutSeconds: CUT_RUN_INACTIVITY_TIMEOUT_SECONDS,
  };
  try {
    let run: Promise<unknown>;
    if (role === "initiator") {
      await commands.rerunCliSftpParty(cliId, cutRun);
      await commands.waitForSharedDirectoryHello(targetId);
      run = runSaved(id, controller.signal);
    } else {
      run = runSaved(id, controller.signal);
      run.catch(() => undefined);
      await commands.waitForSharedDirectoryHello(targetId);
      await commands.rerunCliSftpParty(cliId, cutRun);
    }
    await expect(run).rejects.toThrow();
  } finally {
    cutAfterStore.controller = undefined;
  }
  expect(cutAfterStore.stored).toBe(1);
  const after = await getManagedExchange(id);
  expect(after?.sharedSecret).not.toBe(before?.sharedSecret);
  expect(after?.lastRun?.outcome).not.toBe("succeeded");
  // Only the initiator keeps the secret it rotated from.
  expect(after?.previousSharedSecret).toBe(
    role === "initiator" ? before?.sharedSecret : undefined,
  );
  const outcome = await commands.cliSftpPartyOutcome(cliId);
  expect(outcome.exitCode, outcome.output).not.toBe(0);
}

const RETAIN = {
  retainFiles: true,
  locklessRendezvous: true,
  timestampInFilename: true,
};

/** The folders a web inviter's own side names in the CLI party's separate
 * folders: it reads what the CLI writes, and writes what the CLI reads. */
const inviterFolders = (root: string) => ({
  inboundPath: `${root}/from-cli`,
  outboundPath: `${root}/to-cli`,
});

/** Turn on "Keep every exchange file" under "How files are handled", the one
 * setting the web app offers there. */
async function keepEveryFile(): Promise<void> {
  await openDisclosure(/How files are handled/);
  const keep = page.getByLabelText("Keep every exchange file");
  await keep.click();
  await expect.element(keep).toBeChecked();
  for (const absent of [LOCKLESS_RENDEZVOUS_LABEL, "Both sides must set this"])
    expect(page.getByText(absent).query()).toBeNull();
}

/** Fill in the invite page to its last step, with SFTP to `target` through its
 * relay and the folders and file handling given. */
async function fillSftpStep(
  target: SshTarget,
  folders: { path: string } | { inboundPath: string; outboundPath: string },
  keepFiles: boolean,
): Promise<void> {
  app.render(createElement(InviterScreen));
  await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
  const fileInput = document.querySelector('input[type="file"]');
  await userEvent.upload(
    page.elementLocator(fileInput as HTMLElement),
    new File([BROWSER_CSV], "input.csv", { type: "text/csv" }),
  );
  await expect
    .element(page.getByText("input.csv", { exact: true }))
    .toBeInTheDocument();
  await page
    .getByRole("button", { name: "Continue to matching & sharing" })
    .click();
  await page
    .getByRole("button", { name: "Continue to review & create" })
    .click();

  await page.getByLabelText("Over SFTP, in this browser").click();
  await page.getByRole("button", { name: "Set SFTP relay" }).click();
  await userEvent.fill(page.getByLabelText("SFTP relay url"), target.relayUrl);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await userEvent.fill(
    page.getByLabelText("SFTP server address"),
    target.serverHost,
  );
  await userEvent.fill(page.getByLabelText("Port"), String(target.serverPort));
  if ("inboundPath" in folders) {
    await page.getByRole("button", { name: "Use separate folders" }).click();
    await userEvent.fill(
      page.getByLabelText("Folder your partner writes to"),
      folders.inboundPath,
    );
    await userEvent.fill(
      page.getByLabelText("Folder you write to"),
      folders.outboundPath,
    );
  } else {
    await userEvent.fill(
      page.getByLabelText("Folder", { exact: true }),
      folders.path,
    );
  }
  if (keepFiles) await keepEveryFile();
}

/** The invitation the page shows once it is created. */
async function shownInvitation(): Promise<string> {
  await page.getByRole("button", { name: "Show full invitation" }).click();
  return (
    document.querySelector(`.${styles.revealArea}`) as HTMLTextAreaElement
  ).value;
}

/** Create an invitation on the invite page over SFTP to `target`, in the file
 * handling given, trust the server's key, and return the invitation. */
async function createInScreen(
  target: SshTarget,
  fileHandling?: CliSftpFileHandling,
): Promise<string> {
  await fillSftpStep(
    target,
    fileHandling === "separate-folders"
      ? inviterFolders(target.remoteRoot)
      : { path: target.remoteRoot },
    fileHandling === "kept-files",
  );
  await userEvent.fill(page.getByLabelText("Username"), target.username);
  await userEvent.fill(
    page.getByLabelText("Password", { exact: true }),
    TEST_PASSWORD,
  );
  await page.getByRole("button", { name: "Create invitation" }).click();

  const dialog = page.getByRole("dialog", { name: HOST_KEY_CONFIRM_TITLE });
  await expect
    .element(dialog)
    .toMatchTextContent(target.hostKeyFingerprints.ed25519 ?? "");
  await page.getByRole("button", { name: "Trust this key" }).click();
  return await shownInvitation();
}

/** Fill in the invite page's SFTP step whole, save the exchange file for the
 * command line instead of running there, typing nothing more, and return the
 * file and its invitation. The page is then closed. */
async function saveFileInScreen(
  target: SshTarget,
  folders: Parameters<typeof fillSftpStep>[1],
  keepFiles: boolean,
): Promise<{ savedFile: string; invitation: string }> {
  await fillSftpStep(target, folders, keepFiles);
  await userEvent.fill(page.getByLabelText("Username"), target.username);
  await userEvent.fill(
    page.getByLabelText("Password", { exact: true }),
    TEST_PASSWORD,
  );
  await userEvent.fill(
    page.getByLabelText("Server fingerprint"),
    target.hostKeyFingerprints.ed25519 ?? "",
  );
  await page
    .getByRole("button", { name: "Run it in my own command-line tool instead" })
    .click();
  await page.getByRole("button", { name: "Create invitation" }).click();
  await expect
    .element(page.getByLabelText("SFTP server address"))
    .toHaveValue(target.serverHost);
  const downloads = captureDownloads();
  try {
    await page.getByRole("button", { name: "Save exchange file" }).click();
    const invitation = await shownInvitation();
    await downloads.settled();
    const savedFile = downloads.captured.find((entry) =>
      entry.fileName.endsWith(".yaml"),
    )?.text;
    if (savedFile === undefined) throw new Error("no exchange file was saved");
    return { savedFile, invitation };
  } finally {
    downloads.restore();
    app.unmount();
  }
}

/** Accept `encoded` on the accept page, type the account, start the exchange
 * and trust the server's key. */
async function acceptInScreen(
  encoded: string,
  username: string,
  fingerprint: string,
  mount: AppMount = app,
): Promise<void> {
  window.location.hash = encoded;
  mount.render(createElement(WebAcceptorScreen));
  mount.container.dataset.testid = "accepting-party";
  const screen = page.getByTestId("accepting-party");
  await screen
    .getByRole("button", { name: "Continue: consent & your file" })
    .click();
  await screen.getByRole("checkbox").click();
  await userEvent.fill(screen.getByLabelText("Your name"), "Sam Alvarez");
  const fileInput = mount.container.querySelector('input[type="file"]');
  await userEvent.upload(
    page.elementLocator(fileInput as HTMLElement),
    new File([BROWSER_CSV], "input.csv", { type: "text/csv" }),
  );
  await screen.getByRole("button", { name: "Accept and continue" }).click();
  await expect
    .element(screen.getByRole("heading", { name: "Confirm your columns" }))
    .toBeInTheDocument();

  await userEvent.fill(screen.getByLabelText("Username"), username);
  await userEvent.fill(
    screen.getByLabelText("Password", { exact: true }),
    TEST_PASSWORD,
  );
  await screen.getByRole("button", { name: "Start exchange" }).click();

  const dialog = page.getByRole("dialog", { name: HOST_KEY_CONFIRM_TITLE });
  await expect.element(dialog).toMatchTextContent(fingerprint);
  await page.getByRole("button", { name: "Trust this key" }).click();
}

afterEach(async () => {
  cutAfterStore.controller = undefined;
  partnerApp.unmount();
  app.unmount();
  window.location.hash = "";
  writeSftpRelaySetting(undefined);
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await clearManagedExchanges();
});

describe("the hosted inviter screen against a real SFTP server", () => {
  passwordTest(
    "creates the invitation naming its wss relay, checks the server's key with the operator, completes the exchange with the CLI, and saved, runs it again unattended, also after a run cut once it stored the next secret as the initiator",
    async () => {
      const target = await commands.startSshTarget({
        origin: location.origin,
        password: TEST_PASSWORD,
        tls: true,
      });
      cleanups.push(() => commands.stopSshTarget(target.id));
      expect(target.relayUrl).toMatch(/^wss:\/\/127\.0\.0\.1:\d+\//);

      const encoded = await createInScreen(target);
      const token = await decodeInvitation(encoded);
      expect(token.connectionEndpoint).toMatchObject({
        channel: "sftp",
        relayUrl: target.relayUrl,
      });
      expect(token.inviterRetainsFiles).toBeUndefined();

      const cli = await commands.startCliSftpParty(target.id, {
        seat: "acceptor",
        invitation: encoded,
        remotePath: target.remoteRoot,
      });
      cleanups.push(() => commands.stopCliSftpParty(cli.id));

      await expectCompletedWith(cli.id);

      const saved = await saveAndAuthorize(target.id);
      expect(saved.side).toBe("inviter");
      expect(saved.sftpRelayUrl).toBe(target.relayUrl);
      await expectRerunCompletes(saved.id, cli.id);
      await cutAfterStoringIn("initiator", saved.id, cli.id, target.id);
      await expectRerunCompletes(saved.id, cli.id);
    },
    4 * EXCHANGE_TEST_TIMEOUT_MS,
  );

  for (const [name, fileHandling, ownFolders, acceptedFolders] of [
    [
      "keeps the exchange files in one folder",
      "kept-files",
      (root: string) => ({ path: root }),
      (root: string) => [`path: ${root}`],
    ],
    [
      "uses separate inbound and outbound folders",
      "separate-folders",
      inviterFolders,
      (root: string) => [
        `inbound_path: ${root}/to-cli`,
        `outbound_path: ${root}/from-cli`,
      ],
    ],
  ] as const)
    passwordTest(
      `creates an invitation that ${name}, which the CLI's accept takes, completes the exchange, and saved, shows both settings and runs it again with the first run's files left as they were`,
      async () => {
        const target = await commands.startSshTarget({
          origin: location.origin,
          password: TEST_PASSWORD,
          tls: true,
        });
        cleanups.push(() => commands.stopSshTarget(target.id));
        if (fileHandling === "separate-folders")
          for (const folder of ["from-cli", "to-cli"])
            await commands.makeFolder(target.id, folder);

        const encoded = await createInScreen(target, fileHandling);
        const token = await decodeInvitation(encoded);
        expect(token.inviterRetainsFiles).toBe(true);
        expect(token.connectionEndpoint).toEqual({
          channel: "sftp",
          host: target.serverHost,
          port: target.serverPort,
          ...ownFolders(target.remoteRoot),
          relayUrl: target.relayUrl,
        });

        const cli = await commands.startCliSftpParty(target.id, {
          seat: "acceptor",
          invitation: encoded,
          remotePath: target.remoteRoot,
          fileHandling,
        });
        cleanups.push(() => commands.stopCliSftpParty(cli.id));
        for (const line of [
          ...acceptedFolders(target.remoteRoot),
          "retain_files: true",
          "lockless_rendezvous: true",
          "timestamp_in_filename: true",
        ])
          expect(cli.acceptedConnection).toContain(line);

        await expectCompletedWith(cli.id);
        const saved = await saveAndAuthorize(target.id);
        expect(saved.exchangeFile.connection).toMatchObject({
          channel: "sftp",
          server: ownFolders(target.remoteRoot),
          options: RETAIN,
        });
        const shown = connectionRows(saved.exchangeFile).map(
          (row) => row.value,
        );
        for (const value of [
          ...Object.values(ownFolders(target.remoteRoot)),
          "Kept after each run",
        ])
          expect(shown).toContain(value);

        const firstRun = await commands.sharedDirectoryFiles(target.id);
        expect(Object.keys(firstRun).length).toBeGreaterThan(0);
        await expectRerunCompletes(saved.id, cli.id);
        expect(await commands.sharedDirectoryFiles(target.id)).toMatchObject(
          firstRun,
        );
      },
      3 * EXCHANGE_TEST_TIMEOUT_MS,
    );

  for (const [name, fileHandling] of [
    ["in one folder, its files removed", undefined],
    ["in one folder, its files kept", "kept-files"],
    ["in separate folders", "separate-folders"],
  ] as const)
    passwordTest(
      `completes an exchange with a web partner ${name}`,
      async () => {
        const target = await commands.startSshTarget({
          origin: location.origin,
          password: TEST_PASSWORD,
          tls: true,
        });
        cleanups.push(() => commands.stopSshTarget(target.id));
        if (fileHandling === "separate-folders")
          for (const folder of ["from-cli", "to-cli"])
            await commands.makeFolder(target.id, folder);

        const encoded = await createInScreen(target, fileHandling);
        await acceptInScreen(
          encoded,
          target.username,
          target.hostKeyFingerprints.ed25519 ?? "",
          partnerApp,
        );
        for (const mount of [app, partnerApp])
          await expect
            .poll(() => mount.container.querySelector("h1")?.textContent, {
              timeout: EXCHANGE_TEST_TIMEOUT_MS - 30_000,
              interval: 1_000,
            })
            .toBe("Exchange complete");

        const left = Object.keys(
          await commands.sharedDirectoryFiles(target.id),
        );
        if (fileHandling === undefined) expect(left).toEqual([]);
        else expect(left.length).toBeGreaterThan(0);
      },
      2 * EXCHANGE_TEST_TIMEOUT_MS,
    );
});

describe("the exchange file the hosted inviter screen saves", () => {
  for (const [name, fileHandling, cliFolders] of [
    [
      "keeps the exchange files in one folder",
      "kept-files",
      (root: string) => ({ path: root }),
    ],
    [
      "uses separate inbound and outbound folders",
      "separate-folders",
      (root: string) => ({
        inboundPath: `${root}/to-cli`,
        outboundPath: `${root}/from-cli`,
      }),
    ],
  ] as const)
    passwordTest(
      `${name} as chosen on the page, and the CLI runs it, given only the key, with a web partner`,
      async () => {
        const target = await commands.startSshTarget({
          origin: location.origin,
          password: TEST_PASSWORD,
          tls: true,
        });
        cleanups.push(() => commands.stopSshTarget(target.id));
        if (fileHandling === "separate-folders")
          for (const folder of ["from-cli", "to-cli"])
            await commands.makeFolder(target.id, folder);
        const folders = cliFolders(target.remoteRoot);

        const saved = await saveFileInScreen(
          target,
          folders,
          fileHandling === "kept-files",
        );
        const token = await decodeInvitation(saved.invitation);
        expect(token.inviterRetainsFiles).toBe(true);
        expect(target.serverPort).not.toBe(22);
        expect(token.connectionEndpoint).toEqual({
          channel: "sftp",
          host: target.serverHost,
          port: target.serverPort,
          ...folders,
        });
        expect(saved.savedFile).not.toContain(TEST_PASSWORD);

        const cli = await commands.startCliSftpParty(target.id, {
          seat: "saved-inviter",
          remotePath: target.remoteRoot,
          ...saved,
        });
        cleanups.push(() => commands.stopCliSftpParty(cli.id));
        await acceptInScreen(
          saved.invitation,
          target.username,
          target.hostKeyFingerprints.ed25519 ?? "",
        );
        await expectCompletedWith(cli.id);

        const left = Object.keys(
          await commands.sharedDirectoryFiles(target.id),
        );
        const written =
          fileHandling === "separate-folders"
            ? [/^from-cli\//, /^to-cli\//]
            : [/^[^/]+$/];
        for (const folder of written)
          expect(left.some((file) => folder.test(file))).toBe(true);
        expect(
          left.filter((file) => !written.some((folder) => folder.test(file))),
        ).toEqual([]);
      },
      2 * EXCHANGE_TEST_TIMEOUT_MS,
    );
});

describe("the hosted acceptor screen against a real SFTP server", () => {
  passwordTest(
    "accepts the CLI's invitation through the relay it names, checks the server's key with the operator, completes the exchange, and saved, runs it again unattended with the CLI, also after a run cut once it stored the next secret as the responder",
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

      await acceptInScreen(encoded, target.username, fingerprint);
      await expectCompletedWith(cli.id);

      // Saved, the exchange keeps the connection the run signed in over, the
      // key it checked, and the relay it dialed, and no password; its sign-in
      // key is the line the page shows.
      const saved = await saveAndAuthorize(target.id);
      expect(saved.side).toBe("acceptor");
      expect(saved.sftpRelayUrl).toBe(target.relayUrl);
      expect(saved.exchangeFile.connection).toMatchObject({
        channel: "sftp",
        server: { hostKeyFingerprint: fingerprint },
      });
      expect(JSON.stringify(saved)).not.toContain(TEST_PASSWORD);

      await expectRerunCompletes(saved.id, cli.id);
      await cutAfterStoringIn("responder", saved.id, cli.id, target.id);
      await expectRerunCompletes(saved.id, cli.id);
    },
    4 * EXCHANGE_TEST_TIMEOUT_MS,
  );

  for (const [name, fileHandling, cliFolders, ownFolders] of [
    [
      "keeps the exchange files in one folder",
      "kept-files",
      (root: string) => ({ path: root }),
      (root: string) => ({ path: root }),
    ],
    [
      "uses separate inbound and outbound folders",
      "separate-folders",
      (root: string) => ({
        inboundPath: `${root}/to-cli`,
        outboundPath: `${root}/from-cli`,
      }),
      (root: string) => ({
        inboundPath: `${root}/from-cli`,
        outboundPath: `${root}/to-cli`,
      }),
    ],
  ] as const)
    passwordTest(
      `accepts the invitation of a CLI that ${name}, completes the exchange, and saved, runs it again with the first run's files left as they were`,
      async () => {
        const target = await commands.startSshTarget({
          origin: location.origin,
          password: TEST_PASSWORD,
          tls: true,
        });
        cleanups.push(() => commands.stopSshTarget(target.id));
        const cli = await commands.startCliSftpParty(target.id, {
          seat: "inviter",
          remotePath: target.remoteRoot,
          sftpRelay: target.relayUrl,
          fileHandling,
        });
        cleanups.push(() => commands.stopCliSftpParty(cli.id));
        const encoded = cli.invitation ?? "";
        const token = await decodeInvitation(encoded);
        expect(token.inviterRetainsFiles).toBe(true);
        expect(token.connectionEndpoint).toEqual({
          channel: "sftp",
          host: target.serverHost,
          port: target.serverPort,
          ...cliFolders(target.remoteRoot),
          relayUrl: target.relayUrl,
        });

        await acceptInScreen(
          encoded,
          target.username,
          target.hostKeyFingerprints.ed25519 ?? "",
        );
        await expectCompletedWith(cli.id);
        const saved = await saveAndAuthorize(target.id);
        expect(saved.exchangeFile.connection).toMatchObject({
          channel: "sftp",
          server: ownFolders(target.remoteRoot),
          options: RETAIN,
        });

        const firstRun = await commands.sharedDirectoryFiles(target.id);
        expect(Object.keys(firstRun).length).toBeGreaterThan(0);
        await expectRerunCompletes(saved.id, cli.id);
        const both = await commands.sharedDirectoryFiles(target.id);
        expect(both).toMatchObject(firstRun);
        expect(Object.keys(both).length).toBeGreaterThan(
          Object.keys(firstRun).length,
        );
      },
      3 * EXCHANGE_TEST_TIMEOUT_MS,
    );

  passwordTest(
    "accepts the invitation of a CLI that keeps the exchange files and has waited two hours",
    async () => {
      const target = await commands.startSshTarget({
        origin: location.origin,
        password: TEST_PASSWORD,
        tls: true,
      });
      cleanups.push(() => commands.stopSshTarget(target.id));
      const cli = await commands.startCliSftpParty(target.id, {
        seat: "inviter",
        remotePath: target.remoteRoot,
        sftpRelay: target.relayUrl,
        fileHandling: "kept-files",
      });
      cleanups.push(() => commands.stopCliSftpParty(cli.id));
      await commands.ageSharedDirectoryHello(target.id, 2 * 60 * 60 * 1000);

      await acceptInScreen(
        cli.invitation ?? "",
        target.username,
        target.hostKeyFingerprints.ed25519 ?? "",
      );
      await expectCompletedWith(cli.id);
      expect(document.body.textContent).not.toContain(
        PARTNER_FILE_TOO_OLD_RUN_NOTICE,
      );
    },
    2 * EXCHANGE_TEST_TIMEOUT_MS,
  );
});
