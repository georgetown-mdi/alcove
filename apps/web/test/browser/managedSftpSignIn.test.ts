/// <reference types="@vitest/browser-playwright/context" />

import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { commands, page, userEvent } from "vitest/browser";

import { SshProtocol } from "@microsoft/dev-tunnels-ssh/io/sshProtocol";
import { createElement } from "react";

import "@mantine/core/styles.css";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";

import {
  CHECK_SERVER_KEY_LABEL,
  SFTP_SIGN_IN_REFUSED_TITLE,
} from "@psi/managed/managedFailureCopy";
import {
  HOST_KEY_CONFIRM_TITLE,
  HOST_KEY_REPLACE_TITLE,
} from "@exchange/HostKeyConfirmDialog";
import {
  IMPORTED_SIGN_IN_TEXT,
  NO_SAVED_SIGN_IN_TEXT,
  REMEMBER_SIGN_IN_LABEL,
  SAVED_SIGN_IN_TEXT,
  SFTP_SIGN_IN_HEADING,
} from "@recurring/ManagedSftpSignIn";
import {
  MANAGED_EXCHANGE_DB_NAME,
  MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME,
  MANAGED_EXCHANGE_LOCAL_STORE_NAME,
  MANAGED_EXCHANGE_RESULTS_STORE_NAME,
  MANAGED_EXCHANGE_STORE_NAME,
  clearManagedExchanges,
  createManagedExchange,
  deleteManagedExchange,
  getManagedExchange,
  persistManagedExchangeHostKeyPin,
  replaceManagedExchangeFromImport,
  updateManagedExchangeLocalFields,
} from "@psi/managed/managedExchangeStore";
import {
  OWN_FOLDER_LABEL,
  PARTNER_FOLDER_LABEL,
  SPLIT_DIRECTORY_BOTH_HALVES_REQUIREMENT,
  SPLIT_DIRECTORY_DISTINCT_REQUIREMENT,
  SPLIT_DIRECTORY_OUTBOUND_REQUIREMENT,
} from "@psi/sftpServerFields";
import { attendedRunsUnderWay, stopAttendedRun } from "@recurring/attendedRuns";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  managedReplaceTarget,
  managedStoredCopy,
} from "@psi/managed/managedPairRecognition";
import {
  managedSftpHostKeyPins,
  runnableManagedExchangeOrRefuse,
} from "@psi/managed/managedExchangeRecord";
import {
  readManagedSftpCredential,
  rememberManagedSftpCredential,
  withSignInChanges,
} from "@psi/managed/managedSftpCredential";
import { BrowserSshRelayClosedError } from "@psi/transport/browserSsh/browserSshErrors";
import { MANAGED_INPUT_FILE_NAME } from "@psi/managed/managedInputHandle";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { ManagedSftpConnectionSettings } from "@recurring/ManagedSftpConnectionSettings";
import { ManagedSftpServerKeyNotSavedError } from "@psi/managed/managedSftpRun";
import { QuestionsOverPages } from "@components/QuestionsOverPages";
import { SFTP_PASSWORD_LABEL } from "@web/SftpSignInFields";
import { SFTP_RECONNECTING_RUN_NOTICE } from "@psi/transport/sftpReconnectNotice";
import { applyManagedExchangeHostKeyPin } from "@psi/managed/managedRecordConnection";
import { applyManagedExchangeLocalEdits } from "@psi/managed/managedRecordLocalEdits";
import { browserScheduleTickSeams } from "@psi/managed/managedScheduleRuntime";
import { composeManagedCronExport } from "@psi/managed/managedCronExport";
import { generateInvitation } from "@psi/invitation";
import { questionOverPages } from "@utils/questionOverPages";
import { readSshKeyFile } from "@psi/transport/browserSsh/sshKeyFile";
import { tickManagedSchedules } from "@psi/managed/managedScheduleRunner";

import { BROWSER_CSV, BROWSER_IDENTITY } from "../liveWebrtc/browserPeer";
import {
  storeBrowserMadeKey,
  storeSignIn,
  storedSignIn,
} from "../utils/sftpSignInFixtures";
import { KEY_FILE_PASSPHRASE } from "../sshKeyFilePassphrase";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { inOpenSection, openSections } from "./savedExchangeSections";
import { captureDownloads } from "./captureDownloads";
import { keptInBrowser } from "./keptInBrowser";
import { signInWithKeyFile } from "./signInWithKeyFile";
import { untilAnswerable } from "./answerableQuestion";

import type * as SftpRunConnection from "@psi/transport/sftpRunConnection";
import type {
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
} from "@psi/managed/managedExchangeRecord";
import type {
  SshTarget,
  SshTargetOptions,
} from "../devServer/sshTargetCommands";
import type { ComponentProps } from "react";
import type { FileSyncOptions } from "@alcove/connection-settings/connection";
import type { SshKeyFile } from "../devServer/sshKeyFiles";

/**
 * What a saved SFTP exchange signs in with, on its page and on its schedule,
 * against a native sshd through an SFTP relay
 * (test/devServer/sshTargetCommands.ts), with the built `alcove` as the partner
 * (test/devServer/sftpCliParty.ts), and what Chromium keeps of it.
 */

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

/** How long the browser party waits for its partner, where a test shortens
 * it. */
const waits = vi.hoisted(() => ({
  peerTimeoutMs: undefined as number | undefined,
}));

// The browser party polls as fast as the CLI party does; a saved connection
// keeps no poll interval.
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
          options: {
            ...options.connection.options,
            pollIntervalMs: 200,
            ...(waits.peerTimeoutMs !== undefined && {
              peerTimeoutMs: waits.peerTimeoutMs,
            }),
          },
        },
      }),
  };
});

// Without an sshd or its key tools these skip, and the run's prerequisite gate
// (test/requireTestPrerequisites.ts) names what is missing, failing the run in
// CI. A native sshd takes a password on Linux only.
const passwordTest = test.skipIf(
  !(await commands.sshPasswordTargetAvailable()),
);
const keyFileTest = test.skipIf(
  !(
    (await commands.sshTargetAvailable()) &&
    (await commands.sshKeyFileToolsAvailable())
  ),
);

const RUN_TEST_TIMEOUT_MS = 120_000;
const PASSWORD = "example-test-password";
const RELAY = "wss://relay.invalid/sftp";

const app = createAppMount();
const cleanups: Array<() => Promise<void>> = [];

beforeAll(async () => {
  await commands.requireFreshCliBuild();
  await clearManagedExchanges();
});

afterEach(async () => {
  await flushPendingUpdates();
  // A test that failed with a question open would leave it over the page of
  // every test after it.
  if (questionOverPages() !== undefined) {
    await untilAnswerable();
    questionOverPages()?.answer(false);
  }
  app.unmount();
  waits.peerTimeoutMs = undefined;
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await clearManagedExchanges();
});

async function startTarget(
  options: Partial<SshTargetOptions> = {},
): Promise<SshTarget> {
  const target = await commands.startSshTarget({
    origin: location.origin,
    tls: true,
    ...options,
  });
  cleanups.push(() => commands.stopSshTarget(target.id));
  return target;
}

/** A folder holding this party's input file, as the page's working folder. */
async function workingFolder(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  const folder = await root.getDirectoryHandle("sftp-sign-in", {
    create: true,
  });
  const file = await folder.getFileHandle(MANAGED_INPUT_FILE_NAME, {
    create: true,
  });
  const writable = await file.createWritable();
  await writable.write(BROWSER_CSV);
  await writable.close();
  return folder;
}

/** A schedule whose window is open. */
function openWindow(): ManagedExchangeSchedule {
  const openedAt = new Date().toISOString();
  return {
    anchor: openedAt,
    intervalDays: 7,
    windowSeconds: 3600,
    nextWindow: openedAt,
    consecutiveMisses: 0,
  };
}

/** A saved exchange over `target`, and the invitation its partner accepts.
 * `pin` is the server key the record holds, the server's own by default, and
 * `options` its file handling, which only an imported record holds in full. */
async function savedOver(
  target: SshTarget,
  {
    pin = target.hostKeyFingerprints.ed25519,
    options,
  }: { pin?: string | null; options?: FileSyncOptions } = {},
): Promise<{ record: ManagedExchangeRecord; invitation: string }> {
  const endpoint = {
    host: target.serverHost,
    port: target.serverPort,
    path: target.remoteRoot,
  };
  const minted = await generateInvitation({
    allowedRelays: undefined,
    inviterName: BROWSER_IDENTITY,
    file: new File([BROWSER_CSV], "input.csv", { type: "text/csv" }),
    location: { origin: window.location.origin, signaling: undefined },
    connectionEndpoint: {
      channel: "sftp",
      ...endpoint,
      relayUrl: target.relayUrl,
    },
  });
  const connection = {
    channel: "sftp" as const,
    server: {
      ...endpoint,
      username: target.username,
      ...(pin !== null && { hostKeyFingerprint: pin }),
    },
  };
  const record = await createManagedExchange({
    label: "Riverbend over SFTP",
    exchangeFile: {
      ...composeManagedExchangeFile({
        connection,
        linkageTerms: minted.linkageTerms,
        metadata: minted.metadata,
        standardization: minted.standardization,
      }),
      ...(options && { connection: { ...connection, options } }),
    },
    side: "inviter",
    sharedSecret: minted.sharedSecret,
    expires: minted.expires,
    sftpRelayUrl: target.relayUrl,
    workingDirectoryHandle: await workingFolder(),
  });
  return { record, invitation: minted.encoded };
}

/** Start the CLI partner, which accepts `invitation` and waits. */
async function startPartner(
  target: SshTarget,
  invitation: string,
): Promise<number> {
  const cli = await commands.startCliSftpParty(target.id, {
    seat: "acceptor",
    invitation,
    remotePath: target.remoteRoot,
  });
  cleanups.push(() => commands.stopCliSftpParty(cli.id));
  return cli.id;
}

async function stored(id: string): Promise<ManagedExchangeRecord> {
  const record = await getManagedExchange(id);
  if (record === undefined) throw new Error(`no saved exchange ${id}`);
  return record;
}

/** Put `replacement` in the place of `record`, as an import in another tab
 * does once its question is answered. */
async function replaceFromImport(
  record: ManagedExchangeRecord,
  replacement: ManagedExchangeRecord,
): Promise<void> {
  const [asked] = await withSignInChanges(
    [managedStoredCopy(record)],
    replacement,
  );
  const { kind } = await replaceManagedExchangeFromImport(
    managedReplaceTarget(record, asked),
    new Date().toISOString(),
    runnableManagedExchangeOrRefuse({
      ...replacement,
      workingDirectoryHandle: undefined,
    }),
    "command-line",
  );
  expect(kind).toBe("replaced");
}

/** Open the exchange's page anew, as a reload does: all it had in memory is
 * gone. Its connection settings are opened. */
async function openPage(id: string): Promise<void> {
  await flushPendingUpdates();
  app.unmount();
  app.render([
    createElement(ManagedRunSurface, { id, key: "page" }),
    createElement(QuestionsOverPages, { key: "questions" }),
  ]);
  await expect
    .element(page.getByRole("heading", { name: SFTP_SIGN_IN_HEADING }))
    .toBeInTheDocument();
  await openSections("Connection settings");
}

/** What is said before a key made in this browser is removed. */
const BROWSER_KEY_REMOVED =
  /^The key an earlier version of Alcove made .* cannot be recovered\./;

/** What is said of a sign-in no run has used. */
const UNTRIED_TEXT =
  "The sign-in is saved. It has not been tried yet: run the exchange once to try it.";

const saveButton = () => page.getByRole("button", { name: "Save sign-in" });
const replaceButton = () => page.getByRole("button", { name: "Replace" });
const forgetButton = () => page.getByRole("button", { name: "Forget" });
const rememberChoice = () =>
  page.getByRole("checkbox", { name: REMEMBER_SIGN_IN_LABEL });
const runButton = () => page.getByRole("button", { name: "Run exchange" });
const passwordField = () =>
  page.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true });

/** Wait for a run started after `since` to be recorded and to end in this
 * window, and return it. The run is recorded before its files are written, and
 * a page opened anew meanwhile shows that run. */
async function recordedRun(id: string, since: number) {
  const wait = { timeout: RUN_TEST_TIMEOUT_MS - 30_000, interval: 200 };
  const recorded = await vi.waitFor(async () => {
    const { lastRun } = await stored(id);
    if (lastRun === undefined || Date.parse(lastRun.at) < since)
      throw new Error("no run is recorded yet");
    return lastRun;
  }, wait);
  await vi.waitFor(
    () => expect(attendedRunsUnderWay()).not.toContain(id),
    wait,
  );
  return recorded;
}

/** Run at the page to its end, the CLI's side included. */
async function completeAtPage(id: string, cliId: number): Promise<void> {
  const since = Date.now();
  await runButton().click();
  const { outcome } = await recordedRun(id, since);
  const partner = await commands.cliSftpPartyOutcome(cliId);
  expect(outcome, partner.output).toBe("succeeded");
  expect(partner, partner.output).toMatchObject({ exitCode: 0 });
  await expect
    .element(
      page.getByRole("heading", { level: 1, name: /^Exchange complete/ }),
      { timeout: RUN_TEST_TIMEOUT_MS - 30_000 },
    )
    .toBeInTheDocument();
}

/** Run on a schedule whose window has just opened. */
async function runOnSchedule(id: string) {
  await updateManagedExchangeLocalFields(id, { schedule: openWindow() });
  return await tickManagedSchedules(
    browserScheduleTickSeams(new AbortController().signal),
  );
}

/** Run on a schedule to its end, the CLI's side included. */
async function completeOnSchedule(id: string, cliId: number): Promise<void> {
  const entries = await runOnSchedule(id);
  const partner = await commands.cliSftpPartyOutcome(cliId);
  expect(entries, partner.output).toMatchObject([
    { id, attempts: 1, disposition: "succeeded" },
  ]);
  expect(partner, partner.output).toMatchObject({ exitCode: 0 });
}

/** The backup the page downloads and the files it exports for the command
 * line. */
async function backupAndExport(id: string): Promise<string> {
  await openPage(id);
  const downloads = captureDownloads();
  try {
    await page
      .getByRole("button", { name: "Download a backup" })
      .click({ timeout: 10_000 });
    await expect.poll(() => downloads.captured.length).toBe(1);
    await downloads.settled();
  } finally {
    downloads.restore();
  }
  const { text } = downloads.captured[0];
  expect(text).toContain("alcove-managed-exchange-backup");
  return (
    text +
    JSON.stringify(
      composeManagedCronExport(
        runnableManagedExchangeOrRefuse(await stored(id)),
      ),
    )
  );
}

/** What a key file holds that this browser keeps none of. */
function keyFileSecrets({ text }: SshKeyFile): Array<string> {
  const lines = text.trim().split("\n").slice(1, -1);
  expect(lines.length).toBeGreaterThan(3);
  return [KEY_FILE_PASSPHRASE, "id_example", ...lines];
}

function expectHoldsNone(text: string, secrets: ReadonlyArray<string>): void {
  for (const secret of secrets) expect(text).not.toContain(secret);
}

async function authorizedKeyFile(target: SshTarget): Promise<SshKeyFile> {
  const file = await commands.makeSshKeyFile({
    kind: "ed25519",
    encrypted: true,
  });
  await commands.authorizeSshKey(target.id, file.publicLine);
  return file;
}

describe("a saved exchange's SFTP sign-in", () => {
  keyFileTest(
    "keeps a key from an encrypted file, not the file, and signs in with it after a reload and on the schedule",
    async () => {
      const target = await startTarget();
      const file = await authorizedKeyFile(target);
      const { record, invitation } = await savedOver(target);
      const cliId = await startPartner(target, invitation);

      await openPage(record.id);
      await expect
        .element(page.getByText(NO_SAVED_SIGN_IN_TEXT))
        .toBeInTheDocument();
      await expect.element(rememberChoice()).toBeChecked();
      await signInWithKeyFile(file.text, KEY_FILE_PASSPHRASE);
      await saveButton().click();
      await expect.element(page.getByText(UNTRIED_TEXT)).toBeInTheDocument();
      await expect
        .element(page.getByText(SAVED_SIGN_IN_TEXT["key-file"]))
        .toBeInTheDocument();

      const { privateKey, ...rest } = (await storedSignIn(record.id)) as {
        privateKey: CryptoKey;
      };
      expect(Object.keys(rest).sort()).toEqual([
        "kind",
        "method",
        "publicKeyBlob",
      ]);
      expect(privateKey).toBeInstanceOf(CryptoKey);
      for (const format of ["pkcs8", "jwk", "raw"] as const)
        await expect(
          crypto.subtle.exportKey(format, privateKey),
        ).rejects.toMatchObject({ name: "InvalidAccessError" });

      await openPage(record.id);
      await expect
        .element(page.getByText(SAVED_SIGN_IN_TEXT["key-file"]))
        .toBeInTheDocument();
      await completeAtPage(record.id, cliId);
      const kept = await keptInBrowser();
      expect(kept).toContain(record.id);
      expectHoldsNone(kept, keyFileSecrets(file));
      expectHoldsNone(await backupAndExport(record.id), keyFileSecrets(file));

      await commands.rerunCliSftpParty(cliId);
      await completeOnSchedule(record.id, cliId);
    },
    3 * RUN_TEST_TIMEOUT_MS,
  );

  passwordTest(
    "asks for a password that is not saved, runs with it, and keeps it nowhere",
    async () => {
      const target = await startTarget({ password: PASSWORD });
      const { record, invitation } = await savedOver(target);
      const cliId = await startPartner(target, invitation);

      await openPage(record.id);
      await runButton().click();
      await expect
        .element(page.getByText("Enter the password for the SFTP account."))
        .toBeInTheDocument();
      await expect.element(passwordField()).toHaveFocus();
      expect((await stored(record.id)).lastRun).toBeUndefined();

      await rememberChoice().click();
      await userEvent.fill(passwordField(), PASSWORD);
      await completeAtPage(record.id, cliId);
      expect(await storedSignIn(record.id)).toBeUndefined();
      expectHoldsNone(await keptInBrowser(), [PASSWORD]);
      expectHoldsNone(await backupAndExport(record.id), [PASSWORD]);

      await openPage(record.id);
      await expect.element(passwordField()).toHaveValue("");
    },
    2 * RUN_TEST_TIMEOUT_MS,
  );

  passwordTest(
    "keeps a password saved with the run it is given for, signs in with it on the schedule, and forgets it",
    async () => {
      const target = await startTarget({ password: PASSWORD });
      const { record, invitation } = await savedOver(target);
      const cliId = await startPartner(target, invitation);

      await openPage(record.id);
      await userEvent.fill(passwordField(), PASSWORD);
      await completeAtPage(record.id, cliId);
      expect(await storedSignIn(record.id)).toEqual({
        method: "password",
        password: PASSWORD,
      });
      expect(await keptInBrowser()).toContain(PASSWORD);
      expectHoldsNone(
        JSON.stringify([
          { ...localStorage },
          { ...sessionStorage },
          await stored(record.id),
        ]),
        [PASSWORD],
      );
      expectHoldsNone(await backupAndExport(record.id), [PASSWORD]);

      await commands.rerunCliSftpParty(cliId);
      await completeOnSchedule(record.id, cliId);

      await openPage(record.id);
      await expect
        .element(page.getByText(SAVED_SIGN_IN_TEXT.password))
        .toBeInTheDocument();
      await forgetButton().click();
      await expect
        .element(page.getByText(NO_SAVED_SIGN_IN_TEXT))
        .toBeInTheDocument();
      expect(await storedSignIn(record.id)).toBeUndefined();
      expectHoldsNone(await keptInBrowser(), [PASSWORD]);
    },
    3 * RUN_TEST_TIMEOUT_MS,
  );

  passwordTest(
    "without one saved, stops a scheduled run before it connects, and says what to do",
    async () => {
      const target = await startTarget({
        password: PASSWORD,
        captureRelayBytes: true,
      });
      const { record } = await savedOver(target);

      expect(await runOnSchedule(record.id)).toMatchObject([
        { id: record.id, attempts: 1, disposition: "failed" },
      ]);
      expect((await stored(record.id)).lastRun?.failureKind).toBe(
        "sftp-sign-in-missing",
      );
      expect(await commands.relayForwardedBytes(target.id)).toEqual({
        towardServer: "",
        fromServer: "",
      });

      await openPage(record.id);
      await expect
        .element(
          page.getByText(
            /Under SFTP sign-in on this page, give your private key file or password\./,
          ),
        )
        .toBeInTheDocument();
    },
    RUN_TEST_TIMEOUT_MS,
  );

  keyFileTest(
    "still signs in with a key an earlier build made here, on the schedule too, until another takes its place",
    async () => {
      const target = await startTarget();
      const { record, invitation } = await savedOver(target);
      await commands.authorizeSshKey(
        target.id,
        await storeBrowserMadeKey(record.id),
      );
      const cliId = await startPartner(target, invitation);
      await completeOnSchedule(record.id, cliId);

      const file = await authorizedKeyFile(target);
      await openPage(record.id);
      await expect
        .element(page.getByText(SAVED_SIGN_IN_TEXT["browser-key"]))
        .toBeInTheDocument();
      expect(app.container.textContent).not.toContain("authorized_keys");
      await replaceButton().click();
      await signInWithKeyFile(file.text, KEY_FILE_PASSPHRASE);
      await commands.rerunCliSftpParty(cliId);
      await completeAtPage(record.id, cliId);

      expect(await storedSignIn(record.id)).toMatchObject({
        method: "key-file",
        kind: "ed25519",
      });
      await openPage(record.id);
      await expect
        .element(page.getByText(SAVED_SIGN_IN_TEXT["key-file"]))
        .toBeInTheDocument();
      expectHoldsNone(await keptInBrowser(), keyFileSecrets(file));
    },
    3 * RUN_TEST_TIMEOUT_MS,
  );

  test("replaces a stored value no run can use", async () => {
    const record = await createManagedExchange(offlineExchange());
    await storeSignIn(record.id, { privateKey: "spoiled" });
    await openPage(record.id);
    await expect
      .element(page.getByText(/cannot use the sign-in saved/))
      .toBeInTheDocument();
    await replaceButton().click();
    await userEvent.fill(passwordField(), PASSWORD);
    await saveButton().click();
    await expect
      .element(page.getByText(SAVED_SIGN_IN_TEXT.password))
      .toBeInTheDocument();
    expect(await readManagedSftpCredential(record)).toEqual({
      kind: "held",
      credential: { method: "password", password: PASSWORD },
    });
  });

  passwordTest.each([
    ["with the page as it was", false],
    ["with the page showing the change", true],
  ])(
    "sends a password given for one server to neither it nor the one another tab put in its place, %s",
    async (_name, refreshed) => {
      const options = { password: PASSWORD, captureRelayBytes: true };
      const [target, other] = [
        await startTarget(options),
        await startTarget(options),
      ];
      const { record } = await savedOver(target);
      const { record: replacement } = await savedOver(other);

      await openPage(record.id);
      await userEvent.fill(passwordField(), PASSWORD);
      await replaceFromImport(record, replacement);
      if (refreshed) {
        window.dispatchEvent(new Event("focus"));
        await expect
          .poll(() => app.container.textContent)
          .toContain(String(other.serverPort));
      }
      const since = Date.now();
      await runButton().click();

      await expect
        .element(
          page
            .getByLabelText(SFTP_SIGN_IN_REFUSED_TITLE)
            .getByText(
              "The SFTP server, username, or relay was changed after you gave the sign-in, so it was not used. Give it again. If you did not make the change, remove the exchange and import your own backup.",
            ),
          { timeout: 30_000 },
        )
        .toBeInTheDocument();
      expect((await recordedRun(record.id, since)).failureKind).toBe(
        "sftp-sign-in-missing",
      );
      for (const { id } of [target, other])
        expect((await commands.relayForwardedBytes(id)).towardServer).toBe("");
      await expect.element(passwordField()).toHaveValue("");
    },
    RUN_TEST_TIMEOUT_MS,
  );

  test("saves a password only for the server the page showed as it was typed", async () => {
    const record = await createManagedExchange(offlineExchange());
    await openPage(record.id);
    await userEvent.fill(passwordField(), PASSWORD);
    await replaceFromImport(
      record,
      buildManagedExchangeRecord(offlineExchange("other.example.org")),
    );
    await saveButton().click();
    await expect
      .element(
        page.getByText(
          "The SFTP server, username, or relay was changed after you gave the sign-in, so it was not saved. Give it again. If you did not make the change, remove the exchange and import your own backup.",
        ),
      )
      .toBeInTheDocument();
    expect(await storedSignIn(record.id)).toBeUndefined();
    await expect.element(passwordField()).toHaveValue("");
    await expect
      .poll(() => app.container.textContent)
      .toContain("other.example.org");

    await userEvent.fill(passwordField(), PASSWORD);
    await saveButton().click();
    await expect
      .element(page.getByText(SAVED_SIGN_IN_TEXT.password))
      .toBeInTheDocument();
  });

  test("says that a password was not saved for an exchange another tab removed", async () => {
    const record = await createManagedExchange(offlineExchange());
    await openPage(record.id);
    await userEvent.fill(passwordField(), PASSWORD);
    await deleteManagedExchange(record.id);
    await saveButton().click();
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
    expect(await storedSignIn(record.id)).toBeUndefined();
  });

  passwordTest(
    "saves a password given for a run once the server accepts it, though the run fails later, and never one it refuses",
    async () => {
      const target = await startTarget({
        password: PASSWORD,
        captureRelayBytes: true,
      });
      const { record } = await savedOver(target);

      async function refusedAtPage(): Promise<void> {
        const since = Date.now();
        await userEvent.fill(passwordField(), "not-the-password");
        await runButton().click();
        expect((await recordedRun(record.id, since)).failureKind).toBe(
          "sftp-sign-in",
        );
        await expect
          .element(
            page
              .getByLabelText(SFTP_SIGN_IN_REFUSED_TITLE)
              .getByText(/\(choose Replace if one is saved\)/),
          )
          .toBeInTheDocument();
      }

      await openPage(record.id);
      await refusedAtPage();
      expect(await storedSignIn(record.id)).toBeUndefined();
      await expect.element(rememberChoice()).toBeChecked();

      const since = Date.now();
      await userEvent.fill(passwordField(), PASSWORD);
      await runButton().click();
      await commands.waitForSharedDirectoryHello(target.id);
      await commands.dropRelayedSessions(target.id, true);
      await expect
        .element(
          page
            .getByTestId("run-notices")
            .getByText(SFTP_RECONNECTING_RUN_NOTICE),
        )
        .toBeVisible();
      expect((await recordedRun(record.id, since)).failureKind).toBe(
        "transport",
      );
      await expect
        .element(page.getByText(SFTP_RECONNECTING_RUN_NOTICE))
        .not.toBeInTheDocument();
      await commands.restoreRelayedSessions(target.id);
      const kept = { method: "password", password: PASSWORD };
      expect(await storedSignIn(record.id)).toEqual(kept);
      await expect
        .element(page.getByText(SAVED_SIGN_IN_TEXT.password))
        .toBeInTheDocument();
      await expect
        .element(page.getByText("The sign-in is saved.", { exact: true }))
        .toBeInTheDocument();
      expect(page.getByText(UNTRIED_TEXT).query()).toBeNull();

      await replaceButton().click();
      await refusedAtPage();
      expect(await storedSignIn(record.id)).toEqual(kept);
      await expect
        .element(page.getByText(SAVED_SIGN_IN_TEXT.password))
        .toBeInTheDocument();
    },
    2 * RUN_TEST_TIMEOUT_MS,
  );

  test("asks again once an import changes the relay", async () => {
    const record = await createManagedExchange(offlineExchange());
    await rememberManagedSftpCredential(record, { password: PASSWORD });
    await replaceFromImport(
      record,
      buildManagedExchangeRecord({
        ...offlineExchange(),
        sftpRelayUrl: "wss://other-relay.invalid/sftp",
      }),
    );
    await openPage(record.id);
    await expect
      .element(page.getByText(IMPORTED_SIGN_IN_TEXT))
      .toBeInTheDocument();
    await expect.element(passwordField()).toBeInTheDocument();
    expect(await storedSignIn(record.id)).toBeUndefined();
  });

  test("holds a run while a replacement is begun and not given", async () => {
    const record = await createManagedExchange({
      ...offlineExchange(),
      workingDirectoryHandle: await workingFolder(),
    });
    await rememberManagedSftpCredential(record, { password: PASSWORD });
    await openPage(record.id);
    await replaceButton().click();
    await runButton().click();
    await expect
      .element(page.getByText("Enter the password for the SFTP account."))
      .toBeInTheDocument();
    await expect.element(passwordField()).toHaveFocus();
    expect((await stored(record.id)).lastRun).toBeUndefined();
  });

  test("asks before it forgets a key made here, and says what a schedule then does", async () => {
    const record = await createManagedExchange(offlineExchange());
    await updateManagedExchangeLocalFields(record.id, {
      schedule: {
        ...openWindow(),
        nextWindow: new Date(Date.now() + 86_400_000).toISOString(),
      },
    });
    await storeBrowserMadeKey(record.id);
    await openPage(record.id);
    const checklistItem = page
      .getByRole("listitem")
      .filter({ hasText: "Save your SFTP key or password" });
    await expect.element(checklistItem.getByText("Done.")).toBeInTheDocument();

    const dialog = page.getByRole("dialog", { name: "Forget?" });
    await forgetButton().click();
    await expect
      .element(dialog.getByText(BROWSER_KEY_REMOVED))
      .toBeInTheDocument();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(await storedSignIn(record.id)).toBeDefined();

    await forgetButton().click();
    await dialog.getByRole("button", { name: "Forget" }).click();
    await expect
      .element(
        page.getByText(
          "The saved sign-in is removed from this browser. Scheduled runs will stop until you save one.",
        ),
      )
      .toBeInTheDocument();
    expect(await storedSignIn(record.id)).toBeUndefined();
    await expect
      .element(checklistItem.getByText("Not yet."))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("heading", { name: SFTP_SIGN_IN_HEADING }))
      .toHaveFocus();
  });

  test("asks before a saved password takes the place of a key made here, and not before one takes its place in turn", async () => {
    const record = await createManagedExchange(offlineExchange());
    await storeBrowserMadeKey(record.id);
    const madeHere = await storedSignIn(record.id);
    await openPage(record.id);
    await replaceButton().click();

    const dialog = page.getByRole("dialog", { name: "Save sign-in?" });
    await saveButton().click();
    await expect
      .element(page.getByText("Enter the password for the SFTP account."))
      .toBeInTheDocument();
    expect(dialog.query()).toBeNull();

    await userEvent.fill(passwordField(), PASSWORD);
    await saveButton().click();
    await expect
      .element(dialog.getByText(BROWSER_KEY_REMOVED))
      .toBeInTheDocument();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(await storedSignIn(record.id)).toEqual(madeHere);
    await expect.element(passwordField()).toHaveValue(PASSWORD);

    await saveButton().click();
    await dialog.getByRole("button", { name: "Save sign-in" }).click();
    await expect
      .element(page.getByText(SAVED_SIGN_IN_TEXT.password))
      .toBeInTheDocument();
    expect(await storedSignIn(record.id)).toEqual({
      method: "password",
      password: PASSWORD,
    });
    await expect
      .element(page.getByRole("heading", { name: SFTP_SIGN_IN_HEADING }))
      .toHaveFocus();

    const next = `${PASSWORD}-2`;
    await replaceButton().click();
    await userEvent.fill(passwordField(), next);
    await saveButton().click();
    await expect.element(replaceButton()).toBeInTheDocument();
    expect(await storedSignIn(record.id)).toEqual({
      method: "password",
      password: next,
    });
  });

  test("a database an earlier build created takes a sign-in and keeps its records", async () => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(MANAGED_EXCHANGE_DB_NAME);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
    const made = buildManagedExchangeRecord(offlineExchange());
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(MANAGED_EXCHANGE_DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore(MANAGED_EXCHANGE_STORE_NAME, {
          keyPath: "id",
        }).add(made);
        db.createObjectStore(MANAGED_EXCHANGE_LOCAL_STORE_NAME);
        db.createObjectStore(MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME);
        db.createObjectStore(MANAGED_EXCHANGE_RESULTS_STORE_NAME);
      };
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => reject(request.error);
    });

    expect(await getManagedExchange(made.id)).toEqual(made);
    expect(
      await rememberManagedSftpCredential(made, { password: PASSWORD }),
    ).toBeUndefined();
  });
});

/** A saved SFTP exchange whose relay no test reaches. */
function offlineExchange(
  host = "sftp.example.org",
): Parameters<typeof createManagedExchange>[0] {
  return {
    label: "",
    exchangeFile: composeManagedExchangeFile({
      connection: {
        channel: "sftp",
        server: {
          host,
          path: "/exchange",
          username: "riverbend",
        },
      },
      linkageTerms: getDefaultLinkageTerms(
        "County Health Dept",
        inferMetadata(BROWSER_CSV.split("\n")[0].split(","), []),
      ),
    }),
    side: "acceptor",
    sharedSecret: generateSharedSecret(),
    sftpRelayUrl: RELAY,
  };
}

/** SSH's message that ends the unencrypted part of a connection (RFC 4253,
 * section 12). */
const SSH_NEWKEYS = 21;
/** The message that holds a password or a signature (RFC 4252, section 5). */
const SSH_USERAUTH_REQUEST = 50;
/** Every message a connection that signs in to nothing sends: the key
 * exchange's (20, 30 and 21), the disconnect (1), and the client's extensions
 * (7, RFC 8308), which it names to a server that asks for them, as OpenSSH 9.2
 * does not and OpenSSH 10.2 does. */
const SSH_MESSAGES_WITHOUT_SIGN_IN = [20, 30, SSH_NEWKEYS, 7, 1];
/** The bytes AES-GCM adds to each SSH packet after its length (RFC 5647). */
const GCM_TAG_BYTES = 16;

/** For each connection the relay forwarded, the lengths of the encrypted
 * packets the page sent, which AES-GCM leaves readable. */
async function encryptedPackets(
  targetId: number,
): Promise<Array<Array<number>>> {
  const { towardServer } = await commands.relayForwardedBytes(targetId);
  const text = atob(towardServer);
  const bytes = Uint8Array.from(text, (character) => character.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  const starts = [...text.matchAll(/SSH-2\.0-/g)].map(({ index }) => index);
  return starts.map((start, connection) => {
    const end = starts[connection + 1] ?? bytes.length;
    let at = text.indexOf("\n", start) + 1;
    let encrypted = false;
    const lengths: Array<number> = [];
    while (at < end) {
      const length = view.getUint32(at);
      if (encrypted) lengths.push(length);
      else encrypted = bytes[at + 5] === SSH_NEWKEYS;
      at += 4 + length + (encrypted && lengths.length > 0 ? GCM_TAG_BYTES : 0);
    }
    expect(at).toBe(end);
    expect(encrypted).toBe(true);
    return lengths;
  });
}

const KEY_SAVED = "The server's fingerprint is saved.";
const CHECK_AFTER_RUN = /You can check it here once the run on this page has/;
const checkKeyButton = () =>
  page.getByRole("button", { name: CHECK_SERVER_KEY_LABEL });

describe("a saved exchange whose server's key is not confirmed", () => {
  const OTHER_KEY = "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s";

  /** For each SSH connection the page made, the types of the messages it
   * sent, as the SSH library took each to encrypt and write. */
  let messagesSent: Map<SshProtocol, Array<number>>;

  beforeEach(() => {
    messagesSent = new Map();
    const { sendMessage } = SshProtocol.prototype;
    vi.spyOn(SshProtocol.prototype, "sendMessage").mockImplementation(function (
      this: SshProtocol,
      ...args
    ) {
      const types = messagesSent.get(this) ?? [];
      messagesSent.set(this, types);
      types.push(args[0].messageType);
      return sendMessage.apply(this, args);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** No connection sent a message of a sign-in, not even the request for the
   * sign-in service that goes ahead of one, and the server was sent no packet
   * beyond the messages recorded. */
  async function expectNoSignIn(target: SshTarget, connections: number) {
    const packets = await encryptedPackets(target.id);
    const messages = [...messagesSent.values()];
    expect(packets).toHaveLength(connections);
    expect(messages).toHaveLength(connections);
    for (const [index, types] of messages.entries()) {
      expect(SSH_MESSAGES_WITHOUT_SIGN_IN).toEqual(
        expect.arrayContaining(types),
      );
      const encrypted = types.slice(types.indexOf(SSH_NEWKEYS) + 1);
      expect(packets[index].length).toBeLessThanOrEqual(encrypted.length);
    }
  }

  async function rememberBoth(target: SshTarget, pin: string | null) {
    const file = await authorizedKeyFile(target);
    const { record } = await savedOver(target, { pin });
    return [
      { record, given: { password: PASSWORD } },
      {
        record,
        given: {
          key: await readSshKeyFile(new Blob([file.text]), {
            passphrase: KEY_FILE_PASSPHRASE,
          }),
        },
      },
    ];
  }

  passwordTest(
    "sends it neither a password nor a signature where the key is not the one pinned, at the page or on the schedule",
    async () => {
      const target = await startTarget({
        password: PASSWORD,
        captureRelayBytes: true,
      });
      let connections = 0;
      for (const { record, given } of await rememberBoth(target, OTHER_KEY)) {
        await rememberManagedSftpCredential(record, given);
        const since = Date.now();
        await openPage(record.id);
        await runButton().click();
        expect((await recordedRun(record.id, since)).outcome).toBe("failed");
        await expectNoSignIn(target, ++connections);

        expect(await runOnSchedule(record.id)).toMatchObject([
          { disposition: "failed" },
        ]);
        await expectNoSignIn(target, ++connections);
      }
    },
    RUN_TEST_TIMEOUT_MS,
  );

  passwordTest(
    "sends it neither where the person does not trust the key, and signs in once they do",
    async () => {
      const target = await startTarget({
        password: PASSWORD,
        captureRelayBytes: true,
      });
      let connections = 0;
      for (const { record, given } of await rememberBoth(target, null)) {
        await rememberManagedSftpCredential(record, given);
        const since = Date.now();
        await openPage(record.id);
        await runButton().click();
        const dialog = page.getByRole("dialog", {
          name: HOST_KEY_CONFIRM_TITLE,
        });
        await expect.element(dialog, { timeout: 30_000 }).toBeInTheDocument();
        await untilAnswerable();
        await dialog.getByRole("button", { name: "Do not trust it" }).click();
        expect((await recordedRun(record.id, since)).outcome).toBe("failed");
        await expectNoSignIn(target, ++connections);
      }
      const [{ record }] = await rememberBoth(target, null);
      await rememberManagedSftpCredential(record, { password: PASSWORD });
      await openPage(record.id);
      await runButton().click();
      const dialog = page.getByRole("dialog", { name: HOST_KEY_CONFIRM_TITLE });
      await expect.element(dialog, { timeout: 30_000 }).toBeInTheDocument();
      await untilAnswerable();
      await dialog.getByRole("button", { name: /^Trust/ }).click();
      await commands.waitForSharedDirectoryHello(target.id);
      const { connection } = (await stored(record.id)).exchangeFile;
      expect(connection).toMatchObject({
        server: { hostKeyFingerprint: target.hostKeyFingerprints.ed25519 },
      });
      expect([...messagesSent.values()].at(-1)).toContain(SSH_USERAUTH_REQUEST);
    },
    RUN_TEST_TIMEOUT_MS,
  );

  passwordTest(
    "records nothing, and says the run was stopped, where it is stopped as it asks about the server's key",
    async () => {
      const target = await startTarget({
        password: PASSWORD,
        captureRelayBytes: true,
      });
      const [{ record, given }] = await rememberBoth(target, null);
      await rememberManagedSftpCredential(record, given);
      await openPage(record.id);
      await runButton().click();
      await expect
        .element(page.getByRole("dialog", { name: HOST_KEY_CONFIRM_TITLE }), {
          timeout: 30_000,
        })
        .toBeInTheDocument();

      // The dialog covers the page's own stop control.
      stopAttendedRun(record.id);

      await expect.poll(() => attendedRunsUnderWay()).toEqual([]);
      await expect
        .element(page.getByText("This run was stopped", { exact: true }))
        .toBeInTheDocument();
      expect(page.getByRole("dialog").query()).toBeNull();
      expect((await stored(record.id)).lastRun).toBeUndefined();
      expect(managedSftpHostKeyPins(await stored(record.id))).toEqual([]);
      await expectNoSignIn(target, 1);
    },
    RUN_TEST_TIMEOUT_MS,
  );

  /** The settings that name `target`, as the page's fields and the store take
   * them. */
  const settingsOf = (target: SshTarget) => ({
    relayUrl: target.relayUrl,
    host: target.serverHost,
    port: target.serverPort,
    path: target.remoteRoot,
    username: target.username,
  });

  const settingsField = (name: string) =>
    page.getByLabelText(name, { exact: true });
  const saveSettingsButton = () =>
    page.getByRole("button", { name: "Save connection settings" });
  const keyDialog = () =>
    page.getByRole("dialog", { name: HOST_KEY_CONFIRM_TITLE });

  /** An exchange with a saved password, its key confirmed where `pin` is not
   * null, over `from`, whose partner waits at `to`. */
  async function movingExchange(
    from: SshTarget,
    to: SshTarget,
    pin: string | null | undefined = from.hostKeyFingerprints.ed25519,
  ) {
    const { record, invitation } = await savedOver(to, { pin: null });
    await updateManagedExchangeLocalFields(record.id, {
      sftpSettings: settingsOf(from),
    });
    if (typeof pin === "string")
      await persistManagedExchangeHostKeyPin(record.id, pin, {
        host: from.serverHost,
        port: from.serverPort,
      });
    await rememberManagedSftpCredential(await stored(record.id), {
      password: PASSWORD,
    });
    return { id: record.id, invitation };
  }

  passwordTest(
    "is changed at the page, asked about before anything is sent there, held on the schedule until confirmed, and then runs to its end",
    async () => {
      const options = { password: PASSWORD, captureRelayBytes: true };
      const from = await startTarget(options);
      const to = await startTarget(options);
      const toKey = to.hostKeyFingerprints.ed25519 ?? "no ed25519 key";
      const { id, invitation } = await movingExchange(from, to);
      await openPage(id);

      const settings = settingsOf(to);
      await userEvent.fill(settingsField("SFTP relay url"), settings.relayUrl);
      await userEvent.fill(settingsField("Port"), String(settings.port));
      await userEvent.fill(settingsField("Folder"), settings.path);
      await saveSettingsButton().click();
      await expect
        .element(keyDialog().getByText(toKey, { exact: false }), {
          timeout: 30_000,
        })
        .toBeInTheDocument();
      expect((await stored(id)).exchangeFile.connection).toMatchObject({
        server: { port: to.serverPort, path: to.remoteRoot },
      });
      expect(managedSftpHostKeyPins(await stored(id))).toEqual([]);
      await expectNoSignIn(to, 1);
      await untilAnswerable();
      await keyDialog()
        .getByRole("button", { name: "Do not trust it" })
        .click();
      await expect
        .element(
          page.getByText(/You have not trusted this server's fingerprint yet/),
        )
        .toBeInTheDocument();

      expect(await runOnSchedule(id)).toMatchObject([
        { id, attempts: 0, skipped: "setting-held" },
      ]);
      await expectNoSignIn(to, 1);
      expect((await stored(id)).lastRun).toBeUndefined();
      await openPage(id);
      await expect
        .element(
          page.getByText(
            "Scheduled runs are held until you trust the SFTP server's fingerprint",
          ),
        )
        .toBeInTheDocument();

      await page.getByRole("button", { name: CHECK_SERVER_KEY_LABEL }).click();
      await expect
        .element(keyDialog(), { timeout: 30_000 })
        .toBeInTheDocument();
      await untilAnswerable();
      await keyDialog()
        .getByRole("button", { name: /^Trust/ })
        .click();
      await expect.element(page.getByText(KEY_SAVED)).toBeInTheDocument();
      expect(managedSftpHostKeyPins(await stored(id))).toEqual([toKey]);
      await expectNoSignIn(to, 2);
      expect(await storedSignIn(id)).toEqual({
        method: "password",
        password: PASSWORD,
      });

      const cliId = await startPartner(to, invitation);
      await completeAtPage(id, cliId);
      await commands.rerunCliSftpParty(cliId);
      await completeOnSchedule(id, cliId);
      expect((await commands.relayForwardedBytes(from.id)).towardServer).toBe(
        "",
      );
    },
    3 * RUN_TEST_TIMEOUT_MS,
  );

  passwordTest(
    "is asked about by the page only once its own run, which asked about another server's, has ended",
    async () => {
      const options = { password: PASSWORD, captureRelayBytes: true };
      const from = await startTarget(options);
      const to = await startTarget(options);
      const { id } = await movingExchange(from, to, null);
      await openPage(id);
      const since = Date.now();
      await runButton().click();
      await expect
        .element(keyDialog(), { timeout: 30_000 })
        .toBeInTheDocument();
      // The open question hides the page behind it from a role query.
      expect(
        [...app.container.querySelectorAll("button")].find((button) =>
          button.textContent.startsWith(CHECK_SERVER_KEY_LABEL),
        )?.disabled,
      ).toBe(true);
      await untilAnswerable();
      await keyDialog()
        .getByRole("button", { name: /^Trust/ })
        .click();
      await commands.waitForSharedDirectoryHello(from.id);
      expect(managedSftpHostKeyPins(await stored(id))).toEqual([
        from.hostKeyFingerprints.ed25519,
      ]);

      const settings = settingsOf(to);
      await userEvent.fill(settingsField("SFTP relay url"), settings.relayUrl);
      await userEvent.fill(settingsField("Port"), String(settings.port));
      await userEvent.fill(settingsField("Folder"), settings.path);
      await saveSettingsButton().click();
      await expect
        .element(page.getByText("Connection settings saved."))
        .toBeInTheDocument();
      await expect.element(page.getByText(CHECK_AFTER_RUN)).toBeInTheDocument();
      await expect.element(checkKeyButton()).toBeDisabled();

      await commands.dropRelayedSessions(from.id, true);
      expect((await recordedRun(id, since)).outcome).toBe("failed");
      await expect.element(checkKeyButton()).toBeEnabled();
      expect(keyDialog().query()).toBeNull();
      expect((await commands.relayForwardedBytes(to.id)).towardServer).toBe("");
      expect(managedSftpHostKeyPins(await stored(id))).toEqual([]);

      await checkKeyButton().click();
      await expect
        .element(keyDialog(), { timeout: 30_000 })
        .toBeInTheDocument();
      await untilAnswerable();
      await keyDialog()
        .getByRole("button", { name: /^Trust/ })
        .click();
      await expect.element(page.getByText(KEY_SAVED)).toBeInTheDocument();
      expect(managedSftpHostKeyPins(await stored(id))).toEqual([
        to.hostKeyFingerprints.ed25519,
      ]);
    },
    RUN_TEST_TIMEOUT_MS,
  );

  passwordTest(
    "is not stored on an exchange another tab moved to another server while the run asked",
    async () => {
      const options = { password: PASSWORD, captureRelayBytes: true };
      const from = await startTarget(options);
      const to = await startTarget(options);
      const { id } = await movingExchange(from, to, null);
      await openPage(id);
      await runButton().click();
      await expect
        .element(keyDialog(), { timeout: 30_000 })
        .toBeInTheDocument();
      await updateManagedExchangeLocalFields(id, {
        sftpSettings: settingsOf(to),
      });
      await untilAnswerable();
      await keyDialog()
        .getByRole("button", { name: /^Trust/ })
        .click();
      await commands.waitForSharedDirectoryHello(from.id);

      expect(managedSftpHostKeyPins(await stored(id))).toEqual([]);
      expect(await commands.relayForwardedBytes(to.id)).toEqual({
        towardServer: "",
        fromServer: "",
      });
    },
    RUN_TEST_TIMEOUT_MS,
  );

  describe("since the server presents another one", () => {
    const CHANGED_TITLE = "The SFTP server's fingerprint has changed";
    const replaceDialog = () =>
      page.getByRole("dialog", { name: HOST_KEY_REPLACE_TITLE });
    const failureAlert = () => page.getByLabelText(CHANGED_TITLE);
    /** The alert at a phone's width, whose text a fingerprint must not run
     * out of. */
    async function expectWrapsOnPhone(): Promise<void> {
      await page.viewport(390, 900);
      const { scrollWidth, clientWidth } = failureAlert().element();
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
      const { right } = failureText(CHECK_SERVER_KEY_LABEL)
        .element()
        .getBoundingClientRect();
      expect(right).toBeLessThanOrEqual(390);
      await page.viewport(1280, 900);
    }
    const failureText = (text: string) =>
      failureAlert().getByText(text, { exact: false });
    const fingerprintOf = ({ hostKeyFingerprints }: SshTarget): string => {
      const { ed25519 } = hostKeyFingerprints;
      if (ed25519 === undefined) throw new Error("no ed25519 host key");
      return ed25519;
    };

    /** An exchange whose saved password and key are `server`'s own, and a
     * second server that presents `changedKey` at the same address once
     * {@link present} has run. */
    async function changedServer() {
      const server = await startTarget({
        password: PASSWORD,
        captureRelayBytes: true,
      });
      const other = await startTarget({ password: PASSWORD });
      const { record, invitation } = await savedOver(server);
      await rememberManagedSftpCredential(record, { password: PASSWORD });
      return {
        server,
        id: record.id,
        invitation,
        savedKey: fingerprintOf(server),
        changedKey: fingerprintOf(other),
        present: (key: "saved" | "changed") =>
          commands.leadRelayTo(
            server.id,
            key === "saved" ? server.id : other.id,
          ),
      };
    }

    async function openReplaceDialog(shown: Array<string>): Promise<void> {
      await checkKeyButton().click();
      await expect
        .element(replaceDialog(), { timeout: 30_000 })
        .toBeInTheDocument();
      for (const text of shown)
        await expect
          .element(replaceDialog().getByText(text, { exact: true }))
          .toBeInTheDocument();
    }

    passwordTest(
      "stops a run at the page and one on the schedule before the sign-in, and runs once the page has replaced the saved one",
      async () => {
        const { server, id, invitation, savedKey, changedKey, present } =
          await changedServer();
        const before = await stored(id);
        await present("changed");
        await openPage(id);
        const since = Date.now();
        await runButton().click();
        const failed = {
          outcome: "failed",
          failureKind: "sftp-server-key-changed",
          changedServerKey: { saved: [savedKey], presented: changedKey },
        };
        const { at: _at, ...lastRun } = await recordedRun(id, since);
        expect(lastRun).toEqual(failed);
        await expectNoSignIn(server, 1);
        for (const text of [
          savedKey,
          changedKey,
          "nothing was sent",
          CHECK_SERVER_KEY_LABEL,
        ])
          await expect.element(failureText(text)).toBeInTheDocument();
        expect(page.getByRole("dialog").query()).toBeNull();
        expect(page.getByText(/could not verify your partner/).query()).toBe(
          null,
        );
        await expectWrapsOnPhone();

        const scheduledSince = Date.now();
        expect(await runOnSchedule(id)).toMatchObject([
          { id, attempts: 1, disposition: "failed" },
        ]);
        const scheduled = await stored(id);
        expect(scheduled.lastRun).toMatchObject(failed);
        expect(Date.parse(scheduled.lastRun?.at ?? "")).toBeGreaterThanOrEqual(
          scheduledSince,
        );
        expect(scheduled.schedule?.consecutiveMisses).toBe(0);
        expect(
          Date.parse(scheduled.schedule?.nextWindow ?? ""),
        ).toBeGreaterThan(Date.now());
        expect(scheduled.standingCondition).toEqual({ kind: "none" });
        await expectNoSignIn(server, 2);

        await openPage(id);
        await expect.element(failureAlert()).toBeInTheDocument();
        await expectWrapsOnPhone();
        await openReplaceDialog([savedKey, changedKey]);
        await untilAnswerable();
        await replaceDialog()
          .getByRole("button", { name: "Keep the saved fingerprint" })
          .click();
        await expect.element(replaceDialog()).not.toBeInTheDocument();
        await expect
          .element(page.getByText("The saved fingerprint was kept."))
          .toBeInTheDocument();
        expect(managedSftpHostKeyPins(await stored(id))).toEqual([savedKey]);

        await openReplaceDialog([savedKey, changedKey]);
        await untilAnswerable();
        await replaceDialog()
          .getByRole("button", { name: "Use the new fingerprint" })
          .click();
        await expect.element(page.getByText(KEY_SAVED)).toBeInTheDocument();
        await expect
          .element(page.getByText(/You have since changed this exchange's/))
          .toBeInTheDocument();
        await expect.element(failureAlert()).not.toBeInTheDocument();
        await expectNoSignIn(server, 4);
        const replaced = await stored(id);
        expect(managedSftpHostKeyPins(replaced)).toEqual([changedKey]);
        expect(replaced.schedule).toEqual(scheduled.schedule);
        expect(replaced.sharedSecret).toBe(before.sharedSecret);
        expect(await storedSignIn(id)).toEqual({
          method: "password",
          password: PASSWORD,
        });

        const cliId = await startPartner(server, invitation);
        await completeAtPage(id, cliId);
        await commands.rerunCliSftpParty(cliId);
        await completeOnSchedule(id, cliId);
        expect(managedSftpHostKeyPins(await stored(id))).toEqual([changedKey]);
      },
      3 * RUN_TEST_TIMEOUT_MS,
    );

    passwordTest(
      "keeps the saved one, and runs, once the server presents that again",
      async () => {
        const { server, id, invitation, savedKey, present } =
          await changedServer();
        await present("changed");
        await openPage(id);
        const since = Date.now();
        await runButton().click();
        expect((await recordedRun(id, since)).failureKind).toBe(
          "sftp-server-key-changed",
        );
        await present("saved");
        await checkKeyButton().click();
        await expect
          .element(
            page.getByText(
              `The fingerprint of ${server.serverHost} is the same as the saved one, so runs accept it.`,
            ),
            { timeout: 30_000 },
          )
          .toBeInTheDocument();
        expect(page.getByRole("dialog").query()).toBeNull();
        expect(managedSftpHostKeyPins(await stored(id))).toEqual([savedKey]);

        await completeAtPage(id, await startPartner(server, invitation));
        expect(managedSftpHostKeyPins(await stored(id))).toEqual([savedKey]);
      },
      2 * RUN_TEST_TIMEOUT_MS,
    );

    passwordTest(
      "replaces nothing where another tab changed the server while the page asked",
      async () => {
        const { id, savedKey, changedKey, present } = await changedServer();
        await present("changed");
        await openPage(id);
        await openReplaceDialog([savedKey, changedKey]);
        await updateManagedExchangeLocalFields(id, {
          sftpSettings: { host: "moved.example.org" },
        });
        const edited = await stored(id);
        await untilAnswerable();
        await replaceDialog()
          .getByRole("button", { name: "Use the new fingerprint" })
          .click();
        await expect
          .element(
            page.getByText("The connection settings changed during the check", {
              exact: true,
            }),
          )
          .toBeInTheDocument();
        expect(await stored(id)).toEqual(edited);
        expect(managedSftpHostKeyPins(edited)).toEqual([]);
        await expect
          .element(page.getByLabelText("SFTP server address"))
          .toHaveValue("moved.example.org");
      },
      RUN_TEST_TIMEOUT_MS,
    );

    passwordTest(
      "says that data may have been sent where a run met it as it connected again",
      async () => {
        const { server, id, savedKey, changedKey, present } =
          await changedServer();
        await openPage(id);
        const since = Date.now();
        await runButton().click();
        await commands.waitForSharedDirectoryHello(server.id);
        await present("changed");
        await commands.dropRelayedSessions(server.id);
        expect(await recordedRun(id, since)).toMatchObject({
          outcome: "failed",
          failureKind: "sftp-server-key-changed",
          changedServerKey: {
            saved: [savedKey],
            presented: changedKey,
            acceptedBefore: true,
          },
        });
        const MAY_HAVE_SENT = "the run may already have sent data";
        await expect.element(failureText(MAY_HAVE_SENT)).toBeInTheDocument();
        expect(failureText("nothing was sent").query()).toBeNull();
        const signIns = [...messagesSent.values()].map((types) =>
          types.includes(SSH_USERAUTH_REQUEST),
        );
        expect(signIns).toEqual([true, false]);
        await openPage(id);
        await expect.element(failureText(MAY_HAVE_SENT)).toBeInTheDocument();
      },
      RUN_TEST_TIMEOUT_MS,
    );
  });
});

describe("a saved SFTP exchange's Connection settings", () => {
  type SettingsProps = ComponentProps<typeof ManagedSftpConnectionSettings>;

  /** The section over a moved exchange whose new server's key is not trusted,
   * and what a test changes of it. */
  function settingsSection(overrides: Partial<SettingsProps> = {}) {
    return inOpenSection(
      "Connection settings",
      createElement(ManagedSftpConnectionSettings, {
        record: buildManagedExchangeRecord(offlineExchange()),
        signInSaved: false,
        browserKeySaved: false,
        checkingKey: false,
        runUnderWay: false,
        onSave: () => Promise.reject(new Error("no save is expected")),
        onCheckServerKey: () => Promise.resolve({ kind: "declined" as const }),
        ...overrides,
      }),
    );
  }

  test("asks nothing of a server saved as a run starts, until the run has ended", async () => {
    const before = buildManagedExchangeRecord(offlineExchange());
    const onCheckServerKey = vi.fn(() =>
      Promise.resolve({ kind: "declined" as const }),
    );
    let settle: (saved: ManagedExchangeRecord) => void = () => {};
    const onSave = vi.fn(
      () => new Promise<ManagedExchangeRecord>((resolve) => (settle = resolve)),
    );
    const show = (record: ManagedExchangeRecord, runUnderWay: boolean) =>
      app.render(
        settingsSection({ record, runUnderWay, onSave, onCheckServerKey }),
      );
    show(before, false);
    await userEvent.fill(
      page.getByLabelText("SFTP server address"),
      "moved.example.org",
    );
    await page
      .getByRole("button", { name: "Save connection settings" })
      .click();
    expect(onSave).toHaveBeenCalledOnce();
    show(before, true);
    await expect.element(checkKeyButton()).toBeDisabled();

    const after = applyManagedExchangeLocalEdits(before, {
      sftpSettings: { host: "moved.example.org" },
    });
    settle(after);
    show(after, true);
    await expect
      .element(page.getByText("Connection settings saved."))
      .toBeInTheDocument();
    await expect.element(page.getByText(CHECK_AFTER_RUN)).toBeInTheDocument();
    await expect.element(checkKeyButton()).toBeDisabled();
    expect(onCheckServerKey).not.toHaveBeenCalled();

    show(after, false);
    await expect.element(checkKeyButton()).toBeEnabled();
    expect(page.getByText(CHECK_AFTER_RUN).query()).toBeNull();
    await checkKeyButton().click();
    expect(onCheckServerKey).toHaveBeenCalledOnce();
  });

  test("says once what to do after a check that read no key", async () => {
    app.render(
      settingsSection({
        onCheckServerKey: () =>
          Promise.reject(new BrowserSshRelayClosedError(4001, "", false)),
      }),
    );
    await checkKeyButton().click();
    await expect
      .element(
        page.getByRole("status").filter({ hasText: "could not be read" }),
      )
      .toHaveTextContent(
        "The server's fingerprint could not be read. The SFTP relay could not reach the SFTP server. Nothing was changed. If the SFTP relay url or the server above is wrong, correct it and save. Then choose Check the server's fingerprint.",
      );
    expect(page.getByText(/You have not trusted/).query()).toBeNull();
  });

  /** A record whose server holds `count` saved fingerprints. */
  function recordWithPins(count: number): ManagedExchangeRecord {
    let record = buildManagedExchangeRecord(offlineExchange());
    for (const letter of ["A", "E"].slice(0, count))
      record =
        applyManagedExchangeHostKeyPin(record, `SHA256:${letter.repeat(43)}`, {
          host: "sftp.example.org",
        }) ?? record;
    expect(managedSftpHostKeyPins(record)).toHaveLength(count);
    return record;
  }

  test.each([
    [1, "the saved one, so runs accept it."],
    [2, "one of the saved ones, so runs accept it."],
  ])(
    "names the server a check found one of %i saved fingerprints at, and says runs accept it",
    async (saved, end) => {
      app.render(
        settingsSection({
          record: recordWithPins(saved),
          onCheckServerKey: () =>
            Promise.resolve({ kind: "same", host: "sftp.example.org", saved }),
        }),
      );
      await checkKeyButton().click();
      await expect
        .element(page.getByText(/^The fingerprint of/))
        .toHaveTextContent(
          `The fingerprint of sftp.example.org is the same as ${end}`,
        );
    },
  );

  test.each([
    [1, "The saved fingerprint was kept."],
    [2, "The saved fingerprints were kept."],
  ])(
    "says after a no that what was saved was kept, with %i saved",
    async (saved, text) => {
      app.render(settingsSection({ record: recordWithPins(saved) }));
      await checkKeyButton().click();
      await expect
        .element(page.getByRole("status").getByText(text))
        .toBeInTheDocument();
    },
  );

  test("says after a no that nothing was kept where none was saved", async () => {
    app.render(settingsSection());
    await checkKeyButton().click();
    await expect
      .element(page.getByText(/You have not trusted this server's fingerprint/))
      .toBeInTheDocument();
    expect(page.getByText(/(was|were) kept/).query()).toBeNull();
  });

  test("says that a new fingerprint was not saved, not that it was not read", async () => {
    app.render(
      settingsSection({
        record: recordWithPins(1),
        onCheckServerKey: () =>
          Promise.reject(new ManagedSftpServerKeyNotSavedError({})),
      }),
    );
    await checkKeyButton().click();
    await expect
      .element(page.getByRole("status").filter({ hasText: "was not saved" }))
      .toHaveTextContent(
        "The server's fingerprint was not saved. Nothing was changed. Try again.",
      );
    expect(page.getByRole("alert").query()).toBeNull();
  });

  test("says that the settings changed during a check, and what to do", async () => {
    app.render(
      settingsSection({
        onCheckServerKey: () => Promise.resolve({ kind: "changed" }),
      }),
    );
    await checkKeyButton().click();
    await expect
      .element(
        page
          .getByRole("status")
          .filter({ hasText: "changed during the check" }),
      )
      .toHaveTextContent(
        "The connection settings changed during the check. This exchange's server, SFTP relay or saved fingerprint was changed in another tab during the check. Look at the settings shown here, then check again.",
      );
    expect(page.getByRole("alert").query()).toBeNull();
  });

  test("says that a key Alcove made goes with the old username for good", async () => {
    app.render(settingsSection({ signInSaved: true, browserKeySaved: true }));
    await userEvent.fill(page.getByLabelText("Username"), "lakeside");
    await expect
      .element(
        page.getByText(
          "Saving another username removes the sign-in saved for the old one. Alcove made that key, and it cannot be recovered. Give the new one under SFTP sign-in.",
        ),
      )
      .toBeInTheDocument();
  });

  test("says that another username removes the saved sign-in, removes it, and the page asks for one", async () => {
    const record = await createManagedExchange(offlineExchange());
    await rememberManagedSftpCredential(record, { password: PASSWORD });
    await openPage(record.id);
    await expect
      .element(page.getByText(SAVED_SIGN_IN_TEXT.password))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(/tell your partner to change their copy\./))
      .toBeInTheDocument();

    await userEvent.fill(page.getByLabelText("Username"), "lakeside");
    await expect
      .element(page.getByText(/^Saving another username removes the sign-in/))
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: "Save connection settings" })
      .click();

    await expect
      .element(
        page.getByText(
          /^Connection settings saved\. Give the new username's key/,
        ),
      )
      .toBeInTheDocument();
    await expect.element(passwordField()).toBeInTheDocument();
    expect(await storedSignIn(record.id)).toBeUndefined();
    expect((await stored(record.id)).exchangeFile.connection).toMatchObject({
      server: { username: "lakeside" },
    });
  });

  test("saves a relay typed with a capital letter and :443 in the accepted form, and shows it", async () => {
    const record = await createManagedExchange(offlineExchange());
    await openPage(record.id);
    const field = page.getByLabelText("SFTP relay url");
    await userEvent.fill(field, "wss://New-Relay.example.org:443/sftp");
    await page
      .getByRole("button", { name: "Save connection settings" })
      .click();
    await expect
      .element(page.getByText("Connection settings saved."))
      .toBeInTheDocument();
    await expect.element(field).toHaveValue("wss://new-relay.example.org/sftp");
    expect((await stored(record.id)).sftpRelayUrl).toBe(
      "wss://new-relay.example.org/sftp",
    );
  });

  test("moves to the first field that cannot be saved, and saves nothing", async () => {
    const record = await createManagedExchange(offlineExchange());
    await openPage(record.id);
    await userEvent.fill(page.getByLabelText("SFTP relay url"), "relay");
    await userEvent.fill(page.getByLabelText("Port"), "0");
    await page
      .getByRole("button", { name: "Save connection settings" })
      .click();
    await expect.element(page.getByLabelText("SFTP relay url")).toHaveFocus();
    expect(await stored(record.id)).toEqual(record);
  });
});

describe("a saved SFTP exchange's folders", () => {
  const RETAIN = {
    retainFiles: true,
    locklessRendezvous: true,
    timestampInFilename: true,
  };
  const PARTNER_CHANGE = /^Your partner is not told about this change/;
  const SEND_STEPS =
    "Connection settings saved. Send your partner these steps:";
  const EARLIER_FILES =
    "This folder can hold files from earlier runs, and a run stops if it finds any. Enter an empty folder, or agree with your partner to have those files moved away first.";

  const separateButton = () =>
    page.getByRole("button", { name: "Use separate folders" });
  const oneButton = () => page.getByRole("button", { name: "Use one folder" });
  const oneFolder = () => page.getByLabelText("Folder", { exact: true });
  const theirFolder = () => page.getByLabelText(PARTNER_FOLDER_LABEL);
  const ownFolder = () => page.getByLabelText(OWN_FOLDER_LABEL);
  const partnerSteps = () =>
    page.getByRole("textbox", { name: "Steps for your partner" });

  async function saveSettings(): Promise<void> {
    await page
      .getByRole("button", { name: "Save connection settings" })
      .click();
    await expect
      .element(page.getByText("Connection settings saved."))
      .toBeInTheDocument();
    expect(page.getByText(PARTNER_CHANGE).query()).toBeNull();
  }

  /** At the page, change one folder to `theirs` and `ours`. */
  async function toSeparate(
    id: string,
    theirs: string,
    ours: string,
  ): Promise<void> {
    await openPage(id);
    await separateButton().click();
    await userEvent.fill(theirFolder(), theirs);
    await userEvent.fill(ownFolder(), ours);
    await expect
      .element(page.getByText(PARTNER_CHANGE))
      .toMatchTextContent(`reads from ${ours} and writes to ${theirs}`);
    await saveSettings();
    await expect.element(page.getByText(SEND_STEPS)).toBeVisible();
  }

  /** At the page, change two folders to `folder`. */
  async function toOne(id: string, folder: string): Promise<void> {
    await openPage(id);
    await oneButton().click();
    await userEvent.fill(oneFolder(), folder);
    await expect.element(page.getByText(PARTNER_CHANGE)).toBeVisible();
    await saveSettings();
    await expect.element(page.getByText(SEND_STEPS)).toBeVisible();
  }

  /** Run the command of the steps the page shows for the partner, in the
   * folder of the partner's alcove.yaml. */
  async function partnerFollowsSteps(cliId: number): Promise<void> {
    const steps = (partnerSteps().element() as HTMLTextAreaElement).value;
    const command = steps
      .split("\n")
      .find((line) => line.startsWith("alcove config set "));
    if (command === undefined) throw new Error("the steps hold no command");
    expect(command).not.toContain("'");
    await commands.runCliSftpPartyCommand(cliId, command.split(" ").slice(1));
  }

  /** Make the change to two folders in the partner's alcove.yaml, to folders
   * other than the page's. */
  const partnerToSeparate = (
    cliId: number,
    inbound: string,
    outbound: string,
  ) =>
    commands.runCliSftpPartyCommand(cliId, [
      "config",
      "set",
      "--unset",
      "connection.server.path",
      `connection.server.inbound_path=${inbound}`,
      `connection.server.outbound_path=${outbound}`,
      "connection.options.retain_files=true",
    ]);

  /** An exchange with a saved password in one shared folder, and folders for a
   * change of it. */
  async function oneFolderExchange(options?: FileSyncOptions) {
    const target = await startTarget({ password: PASSWORD });
    for (const name of ["to-us", "to-them", "next"])
      await commands.makeFolder(target.id, name);
    const { record, invitation } = await savedOver(target, { options });
    await rememberManagedSftpCredential(record, { password: PASSWORD });
    return {
      target,
      id: record.id,
      invitation,
      shared: target.remoteRoot,
      toUs: `${target.remoteRoot}/to-us`,
      toThem: `${target.remoteRoot}/to-them`,
      next: `${target.remoteRoot}/next`,
    };
  }

  const filesIn = async (target: SshTarget, folder: string) =>
    Object.keys(await commands.sharedDirectoryFiles(target.id)).filter((name) =>
      name.startsWith(`${folder}/`),
    );

  /** The page's saved connection, sign-in and schedule after a change to
   * `folders`, whose other settings are `before`'s. */
  async function expectOnlyFoldersChanged(
    before: ManagedExchangeRecord,
    folders: Record<string, string>,
    options: Record<string, boolean> | undefined,
  ): Promise<void> {
    const { connection } = before.exchangeFile;
    if (connection.channel !== "sftp") throw new Error("not over SFTP");
    const {
      path: _path,
      inboundPath: _inboundPath,
      outboundPath: _outboundPath,
      ...server
    } = connection.server;
    expect(await stored(before.id)).toEqual({
      ...before,
      exchangeFile: {
        ...before.exchangeFile,
        connection: {
          channel: "sftp",
          server: { ...server, ...folders },
          ...(options && { options }),
        },
      },
    });
    expect(await storedSignIn(before.id)).toEqual({
      method: "password",
      password: PASSWORD,
    });
  }

  passwordTest(
    "go from one to two and back at the page, and each run after that completes with a partner who made the change",
    async () => {
      const { target, id, invitation, toUs, toThem, next } =
        await oneFolderExchange();
      const cliId = await startPartner(target, invitation);
      await openPage(id);
      await completeAtPage(id, cliId);
      await updateManagedExchangeLocalFields(id, {
        schedule: {
          ...openWindow(),
          nextWindow: new Date(Date.now() + 86_400_000).toISOString(),
        },
      });

      let before = await stored(id);
      await toSeparate(id, toUs, toThem);
      await expectOnlyFoldersChanged(
        before,
        { inboundPath: toUs, outboundPath: toThem },
        RETAIN,
      );
      await partnerFollowsSteps(cliId);
      await commands.rerunCliSftpParty(cliId);
      await openPage(id);
      await completeAtPage(id, cliId);
      const kept = await filesIn(target, "to-us");
      expect(kept.length).toBeGreaterThan(0);
      expect((await filesIn(target, "to-them")).length).toBeGreaterThan(0);
      await commands.rerunCliSftpParty(cliId);
      await completeOnSchedule(id, cliId);
      expect(await filesIn(target, "to-us")).toEqual(
        expect.arrayContaining(kept),
      );

      before = await stored(id);
      await toOne(id, next);
      await expectOnlyFoldersChanged(before, { path: next }, undefined);
      await partnerFollowsSteps(cliId);
      await commands.rerunCliSftpParty(cliId);
      await openPage(id);
      await completeAtPage(id, cliId);
      expect(await filesIn(target, "next")).toEqual([]);
    },
    4 * RUN_TEST_TIMEOUT_MS,
  );

  passwordTest(
    "gone to from one with a fixed peer_id, take a second run once each side's id holds the date and time",
    async () => {
      const { target, id, invitation, toUs, toThem } = await oneFolderExchange({
        peerId: "site",
        timestampInFilename: true,
      });
      const cliId = await startPartner(target, invitation);
      await openPage(id);
      await completeAtPage(id, cliId);

      await openPage(id);
      await separateButton().click();
      await expect
        .element(
          page.getByText(
            "Saving also changes this exchange's peer_id from site to site-%Y%m%d%H%M%S, so that each run writes new file names.",
          ),
        )
        .toBeVisible();
      await toSeparate(id, toUs, toThem);
      expect((await stored(id)).exchangeFile.connection).toMatchObject({
        options: { ...RETAIN, peerId: "site-%Y%m%d%H%M%S" },
      });
      await partnerFollowsSteps(cliId);
      await commands.runCliSftpPartyCommand(cliId, [
        "config",
        "set",
        "connection.options.peer_id=county-%Y%m%d%H%M%S",
      ]);
      for (let run = 0; run < 2; run += 1) {
        await commands.rerunCliSftpParty(cliId);
        await openPage(id);
        await completeAtPage(id, cliId);
      }
    },
    4 * RUN_TEST_TIMEOUT_MS,
  );

  passwordTest(
    "changed while a run is under way, leave that run in the folder it started in",
    async () => {
      const { target, id, invitation, toUs, toThem } =
        await oneFolderExchange();
      await openPage(id);
      const since = Date.now();
      await runButton().click();
      await commands.waitForSharedDirectoryHello(target.id);
      await separateButton().click();
      await userEvent.fill(theirFolder(), toUs);
      await userEvent.fill(ownFolder(), toThem);
      await saveSettings();
      expect((await stored(id)).lastRun).toBeUndefined();

      const cliId = await startPartner(target, invitation);
      const { outcome } = await recordedRun(id, since);
      const partner = await commands.cliSftpPartyOutcome(cliId);
      expect(outcome, partner.output).toBe("succeeded");
      expect(partner, partner.output).toMatchObject({ exitCode: 0 });
      expect(await commands.sharedDirectoryFiles(target.id)).toEqual({});
      expect((await stored(id)).exchangeFile.connection).toMatchObject({
        server: { inboundPath: toUs, outboundPath: toThem },
        options: RETAIN,
      });
    },
    RUN_TEST_TIMEOUT_MS,
  );

  describe("changed by one party alone", () => {
    const WAIT_MS = 8_000;
    const PAGE_NO_PARTNER =
      "Your partner did not connect, so nothing was exchanged and none of " +
      "your records left this device. Agree on a time with your partner and " +
      "run it again. If your partner was running it too, you may use one " +
      "folder while your partner uses two, or the reverse: check Connection " +
      "settings on this page.";
    const CLI_NO_PARTNER =
      "Your partner did not arrive in the shared folder on the SFTP server within 8 seconds.\nCheck that you and your partner use the same server and folder: you may use one folder while your partner uses two, or the reverse. Then run again; --peer-timeout sets how long to wait.";

    /** Have each party wait {@link WAIT_MS} for the other. */
    async function shortenWaits(cliId: number): Promise<void> {
      await commands.runCliSftpPartyCommand(cliId, [
        "config",
        "set",
        `connection.options.peer_timeout_ms=${WAIT_MS}`,
      ]);
      waits.peerTimeoutMs = WAIT_MS;
    }

    /** Run both parties, each to its own end, and expect the page to say
     * `pageSays` and the command line `cliSays`. The page starts its run once
     * `partnerWaits` resolves. */
    async function expectTold(
      id: string,
      cliId: number,
      pageSays: string | RegExp,
      cliSays: string,
      partnerWaits: () => Promise<unknown> = () => Promise.resolve(),
    ): Promise<void> {
      await openPage(id);
      await commands.rerunCliSftpParty(cliId);
      await partnerWaits();
      const since = Date.now();
      await runButton().click();
      expect((await recordedRun(id, since)).outcome).not.toBe("succeeded");
      const { exitCode, output } = await commands.cliSftpPartyOutcome(cliId);
      expect(exitCode).not.toBe(0);
      expect(output).toContain(cliSays);
      await expect.poll(() => app.container.textContent).toMatch(pageSays);
    }

    /** Run the page while its file waits for the partner, whose command line
     * writes to the page's folder and reads another, and expect the command
     * line to take that file for the partner's, not for an earlier run's. */
    async function expectOwnFileNotCalledLeftover(
      target: SshTarget,
      id: string,
      cliId: number,
    ): Promise<void> {
      await commands.runCliSftpPartyCommand(cliId, [
        "config",
        "set",
        "connection.options.ignore_files_older_than_ms=60000",
      ]);
      waits.peerTimeoutMs = 3 * WAIT_MS;
      await openPage(id);
      const since = Date.now();
      await runButton().click();
      await commands.waitForSharedDirectoryHello(target.id);
      await commands.rerunCliSftpParty(cliId);
      const { exitCode, output } = await commands.cliSftpPartyOutcome(cliId);
      expect(
        await commands.waitForSharedDirectoryHello(target.id),
      ).toBeTruthy();
      expect(exitCode, output).toBe(64);
      expect(output).toMatch(
        /the folder this side writes to already holds a file, \d+ seconds? old\. Run again once it is more than 1 minute old\. It may be your partner's current file: you may use one folder while your partner uses two, or the reverse, so check with them\. Remove it only if no other session is using this path/,
      );
      expect(output).not.toContain("did not finish");
      expect((await recordedRun(id, since)).outcome).toBe("missed");
      waits.peerTimeoutMs = WAIT_MS;
    }

    passwordTest(
      "from one to two, stop the run on both sides",
      async () => {
        const { target, id, invitation, shared, toUs, toThem, next } =
          await oneFolderExchange();
        const cliId = await startPartner(target, invitation);
        await openPage(id);
        await completeAtPage(id, cliId);
        await shortenWaits(cliId);

        await toSeparate(id, toUs, toThem);
        await expectTold(id, cliId, PAGE_NO_PARTNER, CLI_NO_PARTNER);
        await toOne(id, shared);
        await toSeparate(id, shared, toThem);
        await expectTold(
          id,
          cliId,
          `This side keeps the exchange files after the exchange and your partner's run deletes them, so the exchange stopped before any of your data was sent. Your partner may use one folder while you use two. This exchange reads from the folder ${shared} and writes to the folder ${toThem}. Ask them to use two as well, or choose Use one folder under Connection settings on this page. Then run the exchange again.`,
          CLI_NO_PARTNER,
        );
        await toOne(id, shared);
        await partnerToSeparate(cliId, next, shared);
        await expectOwnFileNotCalledLeftover(target, id, cliId);
        await expectTold(
          id,
          cliId,
          `Your partner may use two folders while you use one. This exchange uses the folder ${shared}. Ask them to change back to one and not keep the files, or choose Use separate folders under Connection settings on this page. Then run the exchange again.`,
          CLI_NO_PARTNER,
          () => commands.waitForSharedDirectoryHello(target.id),
        );
      },
      3 * RUN_TEST_TIMEOUT_MS,
    );

    passwordTest(
      "from two to one, stop the run on both sides",
      async () => {
        const { target, id, invitation, toUs, toThem, next } =
          await oneFolderExchange();
        const cliId = await startPartner(target, invitation);
        await openPage(id);
        await completeAtPage(id, cliId);
        await toSeparate(id, toUs, toThem);
        await partnerFollowsSteps(cliId);
        await commands.rerunCliSftpParty(cliId);
        await openPage(id);
        await completeAtPage(id, cliId);
        await shortenWaits(cliId);

        await toOne(id, next);
        await expectTold(id, cliId, PAGE_NO_PARTNER, CLI_NO_PARTNER);
        await toSeparate(id, toUs, toThem);
        await toOne(id, toUs);
        await expectTold(
          id,
          cliId,
          /Files from another run are still in the folder .*\/to-us on the server/,
          CLI_NO_PARTNER,
        );
      },
      3 * RUN_TEST_TIMEOUT_MS,
    );
  });

  test("say what is wrong with two that cannot be saved, as the setup form does, and save nothing", async () => {
    const record = await createManagedExchange(offlineExchange());
    await openPage(record.id);
    const save = () =>
      page.getByRole("button", { name: "Save connection settings" }).click();
    await separateButton().click();
    await save();
    await expect
      .element(page.getByText(SPLIT_DIRECTORY_OUTBOUND_REQUIREMENT))
      .toBeVisible();
    await expect.element(ownFolder()).toHaveFocus();
    await userEvent.fill(ownFolder(), "/exchange/");
    await save();
    await expect
      .element(page.getByText(SPLIT_DIRECTORY_DISTINCT_REQUIREMENT))
      .toBeVisible();
    await userEvent.fill(ownFolder(), "/ours");
    await userEvent.fill(theirFolder(), "");
    await save();
    await expect
      .element(page.getByText(SPLIT_DIRECTORY_BOTH_HALVES_REQUIREMENT))
      .toBeVisible();
    await expect.element(theirFolder()).toHaveFocus();
    expect(await stored(record.id)).toEqual(record);

    await oneButton().click();
    expect(
      page.getByText(SPLIT_DIRECTORY_BOTH_HALVES_REQUIREMENT).query(),
    ).toBeNull();
    await userEvent.fill(oneFolder(), "/exchange");
    expect(page.getByText(PARTNER_CHANGE).query()).toBeNull();
  });

  test("switched and switched back at the page, are as they were, and the steps shown for the partner stay those of the last save", async () => {
    const record = await createManagedExchange(offlineExchange());
    await openPage(record.id);
    const changeNote = () => page.getByText(PARTNER_CHANGE);
    const spoken = () =>
      page
        .getByRole("status")
        .getByText(/^(Separate folders|One folder) chosen/);

    await separateButton().click();
    await expect
      .element(changeNote())
      .toMatchTextContent(
        "Your partner reads from the folder you write to, and writes to the folder you read from.",
      );
    await expect.element(spoken()).toMatchTextContent(/^Separate folders/);
    await oneButton().click();
    await expect.element(oneFolder()).toHaveValue("/exchange");
    expect(changeNote().query()).toBeNull();
    await expect.element(spoken()).not.toBeInTheDocument();
    expect(partnerSteps().query()).toBeNull();
    await toSeparate(record.id, "/theirs", "/ours");
    const steps = (partnerSteps().element() as HTMLTextAreaElement).value;
    expect(steps).toContain(
      "Folder your partner writes to (you read from it): /ours\nFolder you write to: /theirs\n",
    );
    await expect
      .element(page.getByRole("link", { name: /^How each of you changes/ }))
      .toHaveAttribute(
        "href",
        expect.stringMatching(/#changing-the-sftp-server-or-relay$/),
      );

    await oneButton().click();
    await expect.element(oneFolder()).toHaveValue("");
    await expect.element(spoken()).toMatchTextContent(/^One folder/);
    expect(page.getByText(EARLIER_FILES).query()).toBeNull();
    await userEvent.fill(oneFolder(), "/ours/");
    await expect.element(page.getByText(EARLIER_FILES)).toBeVisible();
    await userEvent.fill(oneFolder(), "/next");
    await expect.element(page.getByText(EARLIER_FILES)).not.toBeInTheDocument();
    await expect.element(partnerSteps()).toHaveValue(steps);
    await separateButton().click();
    await expect.element(theirFolder()).toHaveValue("/theirs");
    await expect.element(ownFolder()).toHaveValue("/ours");
    expect(changeNote().query()).toBeNull();

    await toOne(record.id, "/next");
    await expect
      .element(partnerSteps())
      .toHaveValue(expect.stringContaining("\nFolder: /next\n"));
  });

  /** The section over `record` alone, shown again as another tab changes it. */
  function showSettings(record: ManagedExchangeRecord): void {
    app.render(
      inOpenSection(
        "Connection settings",
        createElement(ManagedSftpConnectionSettings, {
          record,
          signInSaved: false,
          browserKeySaved: false,
          checkingKey: false,
          runUnderWay: false,
          onSave: () => Promise.reject(new Error("no save is expected")),
          onCheckServerKey: () =>
            Promise.resolve({ kind: "declined" as const }),
        }),
      ),
    );
  }

  test("switched, typed in, and switched again, keep what was typed", async () => {
    showSettings(buildManagedExchangeRecord(offlineExchange()));
    await separateButton().click();
    await oneButton().click();
    await userEvent.fill(oneFolder(), "/new");
    await separateButton().click();
    await expect.element(theirFolder()).toHaveValue("/new");
    await expect.element(ownFolder()).toHaveValue("");
  });

  test("bring back an unsaved folder after a second one was typed", async () => {
    showSettings(buildManagedExchangeRecord(offlineExchange()));
    await userEvent.fill(oneFolder(), "/new");
    await separateButton().click();
    await userEvent.fill(ownFolder(), "/ours");
    await oneButton().click();
    await expect.element(oneFolder()).toHaveValue("/new");
    await separateButton().click();
    await expect.element(theirFolder()).toHaveValue("/new");
    await expect.element(ownFolder()).toHaveValue("/ours");
  });

  test.each(["before", "after"])(
    "bring back nothing older than a folder another tab saved %s the switch back",
    async (when) => {
      const record = buildManagedExchangeRecord(offlineExchange());
      const moved = applyManagedExchangeLocalEdits(record, {
        sftpSettings: { path: "/moved" },
      });
      showSettings(record);
      await separateButton().click();
      if (when === "before") showSettings(moved);
      await oneButton().click();
      if (when === "after") showSettings(moved);
      await expect.element(oneFolder()).toHaveValue("/moved");
      await separateButton().click();
      await expect.element(theirFolder()).toHaveValue("/moved");
    },
  );

  test("keep a switch made while a save is under way", async () => {
    const record = buildManagedExchangeRecord(offlineExchange());
    let settle: (saved: ManagedExchangeRecord) => void = () => {};
    const show = (shown: ManagedExchangeRecord) =>
      app.render(
        inOpenSection(
          "Connection settings",
          createElement(ManagedSftpConnectionSettings, {
            record: shown,
            signInSaved: false,
            browserKeySaved: false,
            checkingKey: false,
            runUnderWay: false,
            onSave: () =>
              new Promise<ManagedExchangeRecord>(
                (resolve) => (settle = resolve),
              ),
            onCheckServerKey: () =>
              Promise.resolve({ kind: "declined" as const }),
          }),
        ),
      );
    show(record);
    await userEvent.fill(page.getByLabelText("Username"), "lakeside");
    await page
      .getByRole("button", { name: "Save connection settings" })
      .click();
    await separateButton().click();
    await userEvent.fill(ownFolder(), "/ours");
    const saved = applyManagedExchangeLocalEdits(record, {
      sftpSettings: { username: "lakeside" },
    });
    settle(saved);
    show(saved);
    await expect
      .element(page.getByText("Connection settings saved."))
      .toBeInTheDocument();
    await expect.element(ownFolder()).toHaveValue("/ours");
    await expect.element(page.getByText(PARTNER_CHANGE)).toBeVisible();
  });
});
