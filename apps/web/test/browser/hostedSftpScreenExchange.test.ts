/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import { commands, page, userEvent } from "vitest/browser";

import { createElement } from "react";

// Load Mantine's stylesheet so components render with their real geometry.
import "@mantine/core/styles.css";

import { decodeInvitation } from "@alcove/exchange-file/invitation";

import {
  KEEP_SFTP_SIGN_IN_LABEL,
  SAVED_WITHOUT_SFTP_SIGN_IN,
  SAVED_WITH_SFTP_SIGN_IN,
} from "@web/ManageExchangeOffer";
import { ACCEPTED_INVITATION_STORAGE_KEY } from "@exchange/acceptedInvitation";
import { HOST_KEY_CONFIRM_TITLE } from "@exchange/HostKeyConfirmDialog";
import { WebInviterScreen as InviterScreen } from "@web/WebInviterScreen";
import { LOCKLESS_RENDEZVOUS_LABEL } from "@exchange/exchangeFilesModel";
import { SFTP_PASSWORD_LABEL } from "@web/SftpSignInFields";
import { WebAcceptorScreen } from "@web/WebAcceptorScreen";
import styles from "@styles/app.module.css";
import { writeSftpRelaySetting } from "@psi/transport/sftpRelaySetting";

import {
  PARTNER_FILE_TOO_OLD_RUN_NOTICE,
  PARTNER_RUN_ENDED_ACCEPTING_RUN_NOTICE,
  PARTNER_RUN_ENDED_RUN_NOTICE,
} from "@psi/runWarnings";
import {
  clearManagedExchanges,
  getManagedExchange,
  listManagedExchanges,
} from "@psi/managed/managedExchangeStore";
import { connectionRows } from "@recurring/managedDetailModel";
import { runManagedExchangeInBrowser } from "@psi/managed/managedRunDriver";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import { BROWSER_CSV } from "../liveWebrtc/browserPeer";
import { KEY_FILE_PASSPHRASE } from "../sshKeyFilePassphrase";
import { storedSignIn } from "../utils/sftpSignInFixtures";

import { captureDownloads } from "./captureDownloads";
import { createAppMount } from "./renderApp";
import { keptInBrowser } from "./keptInBrowser";
import { openDisclosure } from "./collapsePanels";
import { signInWithKeyFile } from "./signInWithKeyFile";

import type * as ManagedExchangeStore from "@psi/managed/managedExchangeStore";
import type * as SftpRunConnection from "@psi/transport/sftpRunConnection";
import type {
  CliSftpFileHandling,
  CliSftpPartyRerunOptions,
} from "../devServer/sftpCliParty";
import type { AppMount } from "./renderApp";
import type { FileTransportClient } from "@alcove/file-sync/fileSyncConnection";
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
    dropRelayedSessions: (targetId: number, down?: boolean) => Promise<void>;
    restoreRelayedSessions: (targetId: number) => Promise<void>;
    leadRelayTo: (targetId: number, toTargetId: number) => Promise<void>;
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

/** The page a case reloads, whose SFTP session ends with it: `cut` leaves
 * every later file operation of its run unanswered, and `gone` then refuses
 * them all, since a reload here keeps the page's memory, where the next run
 * waits for this one's close. `atPartner` cuts it as its
 * run meets the partner, and `atWrite` before that run's write of this number,
 * counted from its hello. Only the party in `seat` is cut, and `met` is
 * whether its run has met the partner. */
const reloadedPage = vi.hoisted(() => ({
  seat: "inviter",
  cut: undefined as (() => void) | undefined,
  gone: undefined as (() => void) | undefined,
  met: false,
  atPartner: false,
  atWrite: undefined as number | undefined,
}));

// The browser party polls as fast as the CLI party does
// (test/devServer/sftpCliParty.ts): at the default interval each exchange
// takes about two minutes. The saved connection stays the one the run signed
// in over, which the override does not reach.
vi.mock("@psi/transport/sftpRunConnection", async (importOriginal) => {
  const actual = await importOriginal<typeof SftpRunConnection>();
  const { BrowserSftpTransport } =
    await import("@psi/transport/browserSsh/browserSftpTransport");
  return {
    ...actual,
    openSftpRunConnection: (
      options: Parameters<typeof actual.openSftpRunConnection>[0],
    ) => {
      const cuttable =
        (options.meetYoungestPartnerHello === true) ===
        (reloadedPage.seat === "acceptor");
      return actual.openSftpRunConnection({
        ...options,
        ...(cuttable && {
          transport: (transportOptions) =>
            cuttableTransport(new BrowserSftpTransport(transportOptions)),
        }),
        ...(cuttable &&
          options.runRecord !== undefined && {
            runRecord: {
              ...options.runRecord,
              partnerMet: (id: string, partnerId: string) => {
                options.runRecord?.partnerMet(id, partnerId);
                reloadedPage.met = true;
                if (reloadedPage.atPartner) reloadedPage.cut?.();
              },
            },
          }),
        connection: {
          ...options.connection,
          options: { ...options.connection.options, pollIntervalMs: 200 },
        },
      });
    },
  };
});

/** `transport`, until {@link reloadedPage} cuts it. */
function cuttableTransport(
  transport: FileTransportClient,
): FileTransportClient {
  let cut = false;
  let writes = 0;
  const unanswered = new Promise<never>((_, reject) => {
    reloadedPage.gone = () => reject(new Error("the page was reloaded"));
  });
  unanswered.catch(() => {});
  reloadedPage.cut = () => {
    cut = true;
    void transport.end();
  };
  return new Proxy(transport, {
    get(target, member) {
      const operation = Reflect.get(target, member) as unknown;
      if (typeof operation !== "function") return operation;
      return (...args: Array<unknown>) => {
        if (member === "put" && ++writes === reloadedPage.atWrite)
          reloadedPage.cut?.();
        return cut
          ? unanswered
          : (operation as (...a: Array<unknown>) => unknown).apply(
              target,
              args,
            );
      };
    },
  });
}

// A native sshd takes a password on Linux only, so this skips elsewhere; the
// run's prerequisite gate (test/requireTestPrerequisites.ts) names a missing
// sshd.
const passwordTest = test.skipIf(
  !(await commands.sshPasswordTargetAvailable()),
);

const keyFileTest = test.skipIf(
  !(
    (await commands.sshTargetAvailable()) &&
    (await commands.sshKeyFileToolsAvailable())
  ),
);

/** A whole exchange over files both parties poll every 200 ms, a cold WASM
 * load on each side, and a Node process start for the CLI party: well under
 * a minute here. */
const EXCHANGE_TEST_TIMEOUT_MS = 120_000;

/** The cut run's CLI fails once the cut browser party goes silent; this bounds
 * that wait, far past a step of the warm page at the fast poll interval. */
const CUT_RUN_INACTIVITY_TIMEOUT_SECONDS = 30;

const TEST_PASSWORD = "example-test-password";

const typePassword = () =>
  userEvent.fill(
    page.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true }),
    TEST_PASSWORD,
  );

const app = createAppMount();
/** The other party's page, where both parties are in this browser. */
const partnerApp = createAppMount();
const cleanups: Array<() => Promise<void>> = [];

beforeAll(() => commands.requireFreshCliBuild());

/** The screen reaches its completion heading and the CLI party exits 0; a
 * screen that stops first fails with the CLI party's own output, which states
 * why that side stopped. */
/** The heading of a completed run, before what it produced. */
const COMPLETE = /^Exchange complete/;

async function expectCompletedWith(cliId: number): Promise<void> {
  const heading = page.getByRole("heading", { level: 1 });
  const ended = page.getByText("Exchange stopped");
  await expect
    .poll(
      () =>
        COMPLETE.test(heading.query()?.textContent ?? "") ||
        ended.query() !== null,
      { timeout: EXCHANGE_TEST_TIMEOUT_MS - 30_000, interval: 1_000 },
    )
    .toBe(true);
  const outcome = await commands.cliSftpPartyOutcome(cliId);
  expect(heading.query()?.textContent, outcome.output).toMatch(COMPLETE);
  expect(outcome, outcome.output).toMatchObject({
    exitCode: 0,
    killedOnDeadline: false,
  });
}

/** Save the exchange the screen completed, with what it signed in with, as the
 * box is at first, or without. */
async function saveInScreen(keepSignIn = true): Promise<ManagedExchangeRecord> {
  const keep = page.getByRole("checkbox", { name: KEEP_SFTP_SIGN_IN_LABEL });
  await expect.element(keep).toBeChecked();
  if (!keepSignIn) await keep.click();
  await page
    .getByRole("button", { name: "Save as a recurring exchange" })
    .click();
  await expect
    .element(page.getByText("Saved as a recurring exchange."))
    .toBeInTheDocument();
  await expect
    .element(
      page.getByText(
        keepSignIn ? SAVED_WITH_SFTP_SIGN_IN : SAVED_WITHOUT_SFTP_SIGN_IN,
      ),
    )
    .toBeInTheDocument();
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
  signIn: () => Promise<void> = typePassword,
): Promise<string> {
  await fillSftpStep(
    target,
    fileHandling === "separate-folders"
      ? inviterFolders(target.remoteRoot)
      : { path: target.remoteRoot },
    fileHandling === "kept-files",
  );
  await userEvent.fill(page.getByLabelText("Username"), target.username);
  await signIn();
  await page.getByRole("button", { name: "Create invitation" }).click();

  const dialog = page.getByRole("dialog", { name: HOST_KEY_CONFIRM_TITLE });
  await expect
    .element(dialog)
    .toMatchTextContent(target.hostKeyFingerprints.ed25519 ?? "");
  await page.getByRole("button", { name: "Trust this fingerprint" }).click();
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
    page.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true }),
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

/** Accept `encoded` on the accept page, type the account, and the relay where
 * the invitation names none, start the exchange and trust the server's key. */
async function acceptInScreen(
  encoded: string,
  username: string,
  fingerprint: string,
  mount: AppMount = app,
  relayUrl?: string,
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

  if (relayUrl !== undefined) {
    await screen.getByRole("button", { name: "Set SFTP relay" }).click();
    await userEvent.fill(screen.getByLabelText("SFTP relay url"), relayUrl);
    await screen.getByRole("button", { name: "Save", exact: true }).click();
  }
  await userEvent.fill(screen.getByLabelText("Username"), username);
  await userEvent.fill(
    screen.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true }),
    TEST_PASSWORD,
  );
  await screen.getByRole("button", { name: "Start exchange" }).click();

  const dialog = page.getByRole("dialog", { name: HOST_KEY_CONFIRM_TITLE });
  await expect.element(dialog).toMatchTextContent(fingerprint);
  await page.getByRole("button", { name: "Trust this fingerprint" }).click();
}

afterEach(async () => {
  cutAfterStore.controller = undefined;
  reloadedPage.seat = "inviter";
  reloadedPage.met = false;
  reloadedPage.atPartner = false;
  reloadedPage.atWrite = undefined;
  partnerApp.unmount();
  app.unmount();
  window.location.hash = "";
  writeSftpRelaySetting(undefined);
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await clearManagedExchanges();
  window.sessionStorage.clear();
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

      const saved = await saveInScreen();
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
        const saved = await saveInScreen();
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
            .toMatch(COMPLETE);

        const left = Object.keys(
          await commands.sharedDirectoryFiles(target.id),
        );
        if (fileHandling === undefined) expect(left).toEqual([]);
        else expect(left.length).toBeGreaterThan(0);
      },
      2 * EXCHANGE_TEST_TIMEOUT_MS,
    );
});

const partnerMet = () =>
  expect.poll(() => reloadedPage.met, { timeout: 60_000 }).toBe(true);

/** Close the page whose run was cut. */
function closeCutPage(): void {
  app.unmount();
  reloadedPage.gone?.();
  reloadedPage.atPartner = false;
  reloadedPage.atWrite = undefined;
}

/** Load the invite page as a reload does, in the tab whose run was cut. */
async function reload(): Promise<void> {
  closeCutPage();
  app.render(createElement(InviterScreen));
  await expect
    .element(
      page.getByRole("heading", { name: "Your invitation is still open" }),
    )
    .toBeInTheDocument();
}

/** Take the offered invitation up again: the sign-in, the file, and the
 * server's key, which only the closed page had confirmed. */
async function resumeInScreen(
  target: SshTarget,
  signIn: () => Promise<void> = typePassword,
): Promise<void> {
  await signIn();
  const fileInput = document.querySelector('input[aria-label$=" again"]');
  await userEvent.upload(
    page.elementLocator(fileInput as HTMLElement),
    new File([BROWSER_CSV], "input.csv", { type: "text/csv" }),
  );
  await expect
    .element(page.getByRole("dialog", { name: HOST_KEY_CONFIRM_TITLE }))
    .toMatchTextContent(target.hostKeyFingerprints.ed25519 ?? "");
  await page.getByRole("button", { name: "Trust this fingerprint" }).click();
}

/** The names under the shared directory. */
const sharedNames = async (target: SshTarget): Promise<Array<string>> =>
  Object.keys(await commands.sharedDirectoryFiles(target.id));

const FILE_HANDLINGS = [
  ["in one folder, its files removed", undefined],
  ["in one folder, its files kept", "kept-files"],
  ["in separate folders", "separate-folders"],
] as const;

describe("an SFTP run cut by a reload or a dropped connection", () => {
  async function startTarget(
    fileHandling: CliSftpFileHandling | undefined,
  ): Promise<SshTarget> {
    const target = await commands.startSshTarget({
      origin: location.origin,
      password: TEST_PASSWORD,
      tls: true,
      captureRelayBytes: true,
    });
    cleanups.push(() => commands.stopSshTarget(target.id));
    if (fileHandling === "separate-folders")
      for (const folder of ["from-cli", "to-cli"])
        await commands.makeFolder(target.id, folder);
    return target;
  }

  /** The hello of a waiting run other than `earlier`'s. */
  async function nextHello(
    target: SshTarget,
    earlier?: string,
  ): Promise<string> {
    let hello: string | undefined;
    await expect
      .poll(
        async () =>
          (hello = (await sharedNames(target)).find(
            (file) => /-hello-\d+\.json$/.test(file) && file !== earlier,
          )),
        { timeout: 30_000 },
      )
      .toBeDefined();
    return hello ?? "";
  }

  /** Cut the run's connection until the run gives up connecting again, then
   * try again with the password, which the page dropped with the run. */
  async function dropAndRetry(target: SshTarget): Promise<void> {
    await commands.dropRelayedSessions(target.id, true);
    const retry = page.getByRole("button", { name: "Try again" });
    await expect.element(retry, { timeout: 60_000 }).toBeInTheDocument();
    await commands.restoreRelayedSessions(target.id);
    await userEvent.fill(page.getByLabelText("SFTP password"), TEST_PASSWORD);
    await retry.click();
  }

  passwordTest(
    "clears the hello of a run whose connection dropped, on Try again and after a reload, and completes the exchange",
    async () => {
      const target = await startTarget(undefined);
      const encoded = await createInScreen(target);
      const first = await nextHello(target);
      await dropAndRetry(target);
      const second = await nextHello(target, first);
      expect(await sharedNames(target)).toEqual([second]);

      await commands.dropRelayedSessions(target.id, true);
      await expect
        .element(page.getByRole("button", { name: "Try again" }), {
          timeout: 60_000,
        })
        .toBeInTheDocument();
      expect(await sharedNames(target)).toEqual([second]);
      await reload();
      await commands.restoreRelayedSessions(target.id);
      await resumeInScreen(target);
      const third = await nextHello(target, second);
      expect(await sharedNames(target)).toEqual([third]);

      const cli = await commands.startCliSftpParty(target.id, {
        seat: "acceptor",
        invitation: encoded,
        remotePath: target.remoteRoot,
      });
      cleanups.push(() => commands.stopCliSftpParty(cli.id));
      await expectCompletedWith(cli.id);
      expect(await sharedNames(target)).toEqual([]);
    },
    3 * EXCHANGE_TEST_TIMEOUT_MS,
  );

  for (const [name, fileHandling] of FILE_HANDLINGS)
    passwordTest(
      `ends the run of a partner a dropped connection left, on Try again, and completes with its next one ${name}`,
      async () => {
        const target = await startTarget(fileHandling);
        const encoded = await createInScreen(target, fileHandling);
        await nextHello(target);
        const cli = await commands.startCliSftpParty(target.id, {
          seat: "acceptor",
          invitation: encoded,
          remotePath: target.remoteRoot,
          ...(fileHandling !== undefined && { fileHandling }),
        });
        cleanups.push(() => commands.stopCliSftpParty(cli.id));
        await partnerMet();
        await dropAndRetry(target);
        const ended = await commands.cliSftpPartyOutcome(cli.id);
        expect(ended.exitCode, ended.output).not.toBe(0);
        expect(ended.killedOnDeadline).toBe(false);
        await expect
          .element(page.getByText(PARTNER_RUN_ENDED_RUN_NOTICE))
          .toBeInTheDocument();

        await commands.rerunCliSftpParty(cli.id);
        await expectCompletedWith(cli.id);
      },
      3 * EXCHANGE_TEST_TIMEOUT_MS,
    );

  for (const [name, fileHandling] of FILE_HANDLINGS)
    passwordTest(
      `takes the password and the file again and completes the exchange ${name}`,
      async () => {
        const target = await startTarget(fileHandling);
        const encoded = await createInScreen(target, fileHandling);
        await expect
          .poll(async () => (await sharedNames(target)).join(), {
            timeout: 30_000,
          })
          .toMatch(/-hello-\d+\.json/);
        const [firstHello] = await sharedNames(target);
        reloadedPage.cut?.();
        for (const storage of [sessionStorage, localStorage])
          expect(JSON.stringify({ ...storage })).not.toContain(TEST_PASSWORD);

        await reload();
        await expect
          .element(page.getByText(target.serverHost, { exact: true }))
          .toBeInTheDocument();
        await expect
          .element(page.getByText(target.username, { exact: true }))
          .toBeInTheDocument();
        await expect
          .element(page.getByRole("button", { name: "Choose file again" }))
          .toBeDisabled();
        await resumeInScreen(target);
        await expect
          .element(
            page.getByRole("heading", { name: "Waiting for your partner" }),
          )
          .toBeInTheDocument();
        expect(await shownInvitation()).toBe(encoded);
        await expect
          .poll(async () =>
            (await sharedNames(target)).some(
              (file) => /-hello-\d+\.json$/.test(file) && file !== firstHello,
            ),
          )
          .toBe(true);

        const cli = await commands.startCliSftpParty(target.id, {
          seat: "acceptor",
          invitation: encoded,
          remotePath: target.remoteRoot,
          ...(fileHandling !== undefined && { fileHandling }),
        });
        cleanups.push(() => commands.stopCliSftpParty(cli.id));
        await expectCompletedWith(cli.id);
        await expect.poll(() => sessionStorage.length).toBe(0);
        const left = await sharedNames(target);
        if (fileHandling === undefined) expect(left).toEqual([]);
        else expect(left).toContain(firstHello);
      },
      2 * EXCHANGE_TEST_TIMEOUT_MS,
    );

  for (const [name, fileHandling, when, cutAt] of [
    ...FILE_HANDLINGS.map(
      ([handling, value]) =>
        [
          handling,
          value,
          "as it met the first wait",
          { atPartner: true },
        ] as const,
    ),
    [
      "in one folder, its files removed",
      undefined,
      "once the exchange was encrypted",
      { atWrite: 4 },
    ],
  ] as const)
    passwordTest(
      `ends the run of a partner the reload left ${when}, and completes with its next one ${name}`,
      async () => {
        const target = await startTarget(fileHandling);
        Object.assign(reloadedPage, cutAt);
        const encoded = await createInScreen(target, fileHandling);
        const cli = await commands.startCliSftpParty(target.id, {
          seat: "acceptor",
          invitation: encoded,
          remotePath: target.remoteRoot,
          ...(fileHandling !== undefined && { fileHandling }),
        });
        cleanups.push(() => commands.stopCliSftpParty(cli.id));
        await partnerMet();
        if ("atWrite" in cutAt)
          await new Promise((resolve) => setTimeout(resolve, 5_000));

        await reload();
        await resumeInScreen(target);
        const ended = await commands.cliSftpPartyOutcome(cli.id);
        expect(ended.exitCode, ended.output).not.toBe(0);
        expect(ended.killedOnDeadline).toBe(false);
        await expect
          .element(page.getByText(PARTNER_RUN_ENDED_RUN_NOTICE))
          .toBeInTheDocument();

        expect(ended.output).toContain(
          "as can happen when your partner starts their run again",
        );
        expect(ended.output).not.toContain("A retry with this key file");

        await commands.rerunCliSftpParty(cli.id);
        await expectCompletedWith(cli.id);
      },
      3 * EXCHANGE_TEST_TIMEOUT_MS,
    );

  passwordTest(
    "tells a command line partner stopped after it saved the next secret what to do, and again when its next run meets the page still on the invitation",
    async () => {
      const target = await startTarget(undefined);
      reloadedPage.atWrite = 6;
      const encoded = await createInScreen(target);
      const cli = await commands.startCliSftpParty(target.id, {
        seat: "acceptor",
        invitation: encoded,
        remotePath: target.remoteRoot,
      });
      cleanups.push(() => commands.stopCliSftpParty(cli.id));
      await partnerMet();
      await new Promise((resolve) => setTimeout(resolve, 5_000));

      await reload();
      await resumeInScreen(target);
      const ended = await commands.cliSftpPartyOutcome(cli.id);
      expect(ended.exitCode, ended.output).not.toBe(0);
      expect(ended.killedOnDeadline).toBe(false);
      expect(ended.output).toContain(
        "as can happen when your partner starts their run again. The shared " +
          "secret was already rotated and saved before this error. Retry the " +
          "exchange with the same key file; if authentication fails on retry, " +
          "ask your partner for a new invitation.",
      );

      await commands.rerunCliSftpParty(cli.id);
      const next = await commands.cliSftpPartyOutcome(cli.id);
      expect(next.exitCode, next.output).toBe(77);
      expect(next.output).toContain(
        "The other side used a shared secret your side has replaced. If your " +
          "partner confirms they started again with the same invitation, you " +
          "need a new one.",
      );
      await expect
        .element(page.getByText(/This copy of the exchange is older/), {
          timeout: 30_000,
        })
        .toBeInTheDocument();
    },
    3 * EXCHANGE_TEST_TIMEOUT_MS,
  );

  passwordTest(
    "clears the hello of a run on an invitation the operator discarded, once a new one waits in the same folder",
    async () => {
      const target = await startTarget(undefined);
      await createInScreen(target);
      const first = await nextHello(target);
      reloadedPage.cut?.();
      await reload();
      await page.getByRole("button", { name: "Discard invitation" }).click();
      expect(await sharedNames(target)).toEqual([first]);

      app.unmount();
      writeSftpRelaySetting(undefined);
      const encoded = await createInScreen(target);
      const second = await nextHello(target, first);
      expect(await sharedNames(target)).toEqual([second]);
      const cli = await commands.startCliSftpParty(target.id, {
        seat: "acceptor",
        invitation: encoded,
        remotePath: target.remoteRoot,
      });
      cleanups.push(() => commands.stopCliSftpParty(cli.id));
      await expectCompletedWith(cli.id);
      expect(await sharedNames(target)).toEqual([]);
    },
    3 * EXCHANGE_TEST_TIMEOUT_MS,
  );

  passwordTest(
    "clears the hello of an accepting run whose connection dropped, on Try again and after a reload, and completes the exchange",
    async () => {
      const target = await startTarget(undefined);
      const saved = await saveFileInScreen(
        target,
        { path: target.remoteRoot },
        false,
      );
      const accept = () =>
        acceptInScreen(
          saved.invitation,
          target.username,
          target.hostKeyFingerprints.ed25519 ?? "",
          app,
          target.relayUrl,
        );
      reloadedPage.seat = "acceptor";
      await accept();
      const first = await nextHello(target);
      await dropAndRetry(target);
      const second = await nextHello(target, first);
      expect(await sharedNames(target)).toEqual([second]);

      reloadedPage.cut?.();
      closeCutPage();
      await accept();
      const third = await nextHello(target, second);
      expect(await sharedNames(target)).toEqual([third]);

      const cli = await commands.startCliSftpParty(target.id, {
        seat: "saved-inviter",
        remotePath: target.remoteRoot,
        ...saved,
      });
      cleanups.push(() => commands.stopCliSftpParty(cli.id));
      await expectCompletedWith(cli.id);
      expect(await sharedNames(target)).toEqual([]);
    },
    3 * EXCHANGE_TEST_TIMEOUT_MS,
  );

  for (const [name, fileHandling, next, cutAt] of [
    ...FILE_HANDLINGS.flatMap(([handling, value]) => [
      [handling, value, "on Try again", undefined] as const,
      [handling, value, "after a reload", { atPartner: true }] as const,
    ]),
    [
      "in one folder, its files removed, once the exchange was encrypted",
      undefined,
      "after a reload",
      { atWrite: 4 },
    ],
  ] as const)
    passwordTest(
      `ends the run of an inviter a cut accepting run left, ${next}, and completes with its next one ${name}`,
      async () => {
        const target = await startTarget(fileHandling);
        const cli = await commands.startCliSftpParty(target.id, {
          seat: "inviter",
          remotePath: target.remoteRoot,
          sftpRelay: target.relayUrl,
          ...(fileHandling !== undefined && { fileHandling }),
        });
        cleanups.push(() => commands.stopCliSftpParty(cli.id));
        const accept = () =>
          acceptInScreen(
            cli.invitation ?? "",
            target.username,
            target.hostKeyFingerprints.ed25519 ?? "",
          );
        reloadedPage.seat = "acceptor";
        Object.assign(reloadedPage, cutAt);
        await accept();
        await partnerMet();
        if (cutAt === undefined) await dropAndRetry(target);
        else {
          if ("atWrite" in cutAt)
            await new Promise((resolve) => setTimeout(resolve, 5_000));
          closeCutPage();
          await accept();
        }
        const ended = await commands.cliSftpPartyOutcome(cli.id);
        expect(ended.exitCode, ended.output).not.toBe(0);
        expect(ended.killedOnDeadline).toBe(false);
        await expect
          .element(page.getByText(PARTNER_RUN_ENDED_ACCEPTING_RUN_NOTICE))
          .toBeInTheDocument();

        await commands.rerunCliSftpParty(cli.id);
        await expectCompletedWith(cli.id);
      },
      3 * EXCHANGE_TEST_TIMEOUT_MS,
    );

  for (const [name, fileHandling, cutAt, happened] of [
    ...FILE_HANDLINGS.map(
      ([handling, value]) =>
        [
          handling,
          value,
          { atPartner: true },
          "before the two sides had verified each other",
        ] as const,
    ),
    [
      "in one folder, its files removed, once the exchange was encrypted",
      undefined,
      { atWrite: 4 },
      "a message in the folder that it could not accept",
    ],
  ] as const)
    passwordTest(
      `tells a web partner whose run the reload ended to try again, which completes the exchange ${name}`,
      async () => {
        const target = await startTarget(fileHandling);
        Object.assign(reloadedPage, cutAt);
        const encoded = await createInScreen(target, fileHandling);
        await acceptInScreen(
          encoded,
          target.username,
          target.hostKeyFingerprints.ed25519 ?? "",
          partnerApp,
        );
        await partnerMet();
        if ("atWrite" in cutAt)
          await new Promise((resolve) => setTimeout(resolve, 5_000));

        await reload();
        await resumeInScreen(target);
        const accepting = page.getByTestId("accepting-party");
        await expect
          .element(accepting.getByText("Exchange stopped"), { timeout: 60_000 })
          .toBeInTheDocument();
        expect(partnerApp.container.textContent).toContain(
          "A message in the folder ended this run",
        );
        expect(partnerApp.container.textContent).toContain(happened);
        expect(sessionStorage.getItem(ACCEPTED_INVITATION_STORAGE_KEY)).toBe(
          encoded,
        );

        await userEvent.fill(
          accepting.getByLabelText("SFTP password"),
          TEST_PASSWORD,
        );
        await accepting.getByRole("button", { name: "Try again" }).click();
        for (const mount of [app, partnerApp])
          await expect
            .poll(() => mount.container.querySelector("h1")?.textContent, {
              timeout: EXCHANGE_TEST_TIMEOUT_MS - 30_000,
              interval: 1_000,
            })
            .toMatch(COMPLETE);
      },
      3 * EXCHANGE_TEST_TIMEOUT_MS,
    );
});

describe("the hosted inviter screen with a private key file", () => {
  /** A server that takes keys only, and an encrypted key file its account
   * accepts. */
  async function encryptedKeySignIn() {
    const target = await commands.startSshTarget({
      origin: location.origin,
      tls: true,
    });
    cleanups.push(() => commands.stopSshTarget(target.id));
    const { text, publicLine } = await commands.makeSshKeyFile({
      kind: "ed25519",
      encrypted: true,
    });
    await commands.authorizeSshKey(target.id, publicLine);
    return {
      target,
      signIn: () => signInWithKeyFile(text, KEY_FILE_PASSPHRASE),
      expectNothingKept: async () => {
        const kept = await keptInBrowser();
        const lines = text.trim().split("\n").slice(1, -1);
        expect(lines.length).toBeGreaterThan(3);
        for (const secret of [KEY_FILE_PASSPHRASE, "id_example", ...lines])
          expect(kept).not.toContain(secret);
      },
    };
  }

  /** Accept `invitation` with the CLI, and wait for both sides to complete. */
  async function completeWithCli(
    target: SshTarget,
    invitation: string,
  ): Promise<number> {
    const cli = await commands.startCliSftpParty(target.id, {
      seat: "acceptor",
      invitation,
      remotePath: target.remoteRoot,
    });
    cleanups.push(() => commands.stopCliSftpParty(cli.id));
    await expectCompletedWith(cli.id);
    return cli.id;
  }

  keyFileTest(
    "signs in with an encrypted file, completes the exchange, and saved, keeps its key alone and runs again unattended",
    async () => {
      const { target, signIn, expectNothingKept } = await encryptedKeySignIn();
      const encoded = await createInScreen(target, undefined, signIn);
      const cliId = await completeWithCli(target, encoded);
      await expectNothingKept();

      const saved = await saveInScreen();
      expect(await keptInBrowser()).toContain(saved.id);
      await expectNothingKept();
      expect(await storedSignIn(saved.id)).toMatchObject({
        method: "key-file",
        kind: "ed25519",
      });
      await expectRerunCompletes(saved.id, cliId);
    },
    3 * EXCHANGE_TEST_TIMEOUT_MS,
  );

  keyFileTest(
    "keeps nothing of the file where its exchange is saved without it",
    async () => {
      const { target, signIn, expectNothingKept } = await encryptedKeySignIn();
      const encoded = await createInScreen(target, undefined, signIn);
      await completeWithCli(target, encoded);

      const saved = await saveInScreen(false);
      expect(await keptInBrowser()).toContain(saved.id);
      await expectNothingKept();
      expect(await storedSignIn(saved.id)).toBeUndefined();
    },
    2 * EXCHANGE_TEST_TIMEOUT_MS,
  );

  keyFileTest(
    "forgets the file at a reload, asks for it again, and completes the exchange",
    async () => {
      const { target, signIn, expectNothingKept } = await encryptedKeySignIn();
      const encoded = await createInScreen(target, undefined, signIn);
      await expect
        .poll(async () => (await sharedNames(target)).join(), {
          timeout: 30_000,
        })
        .toMatch(/-hello-\d+\.json/);
      expect(sessionStorage.length).toBeGreaterThan(0);
      await expectNothingKept();
      reloadedPage.cut?.();

      await reload();
      await expect
        .element(page.getByRole("radio", { name: "Password" }))
        .toBeChecked();
      expect(page.getByText(/ is open\.$/).query()).toBeNull();
      await expect
        .element(
          page.getByText(/ or choose your private key file again, then /),
        )
        .toBeInTheDocument();
      await expect
        .element(page.getByRole("button", { name: "Choose file again" }))
        .toBeDisabled();
      await resumeInScreen(target, signIn);
      await completeWithCli(target, encoded);
      await expectNothingKept();
    },
    2 * EXCHANGE_TEST_TIMEOUT_MS,
  );

  keyFileTest(
    "is offered beside the retry where the server takes no password, on the same invitation",
    async () => {
      const target = await commands.startSshTarget({
        origin: location.origin,
        tls: true,
      });
      cleanups.push(() => commands.stopSshTarget(target.id));
      const keyFile = await commands.makeSshKeyFile({ kind: "ecdsa-p256" });
      await commands.authorizeSshKey(target.id, keyFile.publicLine);

      await createInScreen(target);
      const retry = page.getByRole("button", { name: "Try again" });
      await expect.element(retry, { timeout: 30_000 }).toBeInTheDocument();
      await expect
        .element(
          page
            .getByText(/Choose a private key file to sign in with instead/)
            .first(),
        )
        .toBeInTheDocument();
      await signInWithKeyFile(keyFile.text);
      await retry.click();
      await expect
        .poll(async () => (await sharedNames(target)).join(), {
          timeout: 30_000,
        })
        .toMatch(/-hello-\d+\.json/);
    },
    EXCHANGE_TEST_TIMEOUT_MS,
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
          app,
          target.relayUrl,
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
      // key it checked, and the relay it dialed; the password is stored beside
      // it, never in it.
      const saved = await saveInScreen();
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
        const saved = await saveInScreen();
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
