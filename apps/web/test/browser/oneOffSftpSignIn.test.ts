/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

// Load Mantine's stylesheet so components render with their real geometry.
import "@mantine/core/styles.css";

import {
  KEEP_SFTP_SIGN_IN_LABEL,
  SAVED_WITHOUT_SFTP_SIGN_IN,
  SAVED_WITH_SFTP_SIGN_IN,
} from "@web/ManageExchangeOffer";
import {
  MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
  MANAGED_EXCHANGE_STORE_NAME,
  clearManagedExchanges,
  listManagedExchanges,
} from "@psi/managed/managedExchangeStore";
import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { minimalPreparedExchange } from "@alcove/exchange/testing/minimalExchange";

import {
  readSftpRelaySetting,
  writeSftpRelaySetting,
} from "@psi/transport/sftpRelaySetting";
import { BrowserSshPasswordRefusedError } from "@psi/transport/browserSsh/browserSshErrors";
import { SFTP_PASSWORD_LABEL } from "@web/SftpSignInFields";
import { WebAcceptorScreen } from "@web/WebAcceptorScreen";
import { WebInviterScreen } from "@web/WebInviterScreen";
import { stagesFor } from "@exchange/exchangeRun";

import { storedSignIn } from "../utils/sftpSignInFixtures";

import { failureArea, failureBox } from "./failureArea";
import { lifecycleCall, lifecycleCalls } from "./moduleMocks";
import { acceptorTerms } from "./acceptFixtures";
import { createAppMount } from "./renderApp";
import { expectConsole } from "./expectedConsole";
import { keptInBrowser } from "./keptInBrowser";

import type * as BrowserRun from "@web/useBrowserRun";
import type { HostedSftpRun } from "@exchange/hostedSftpRun";

// What a one-off SFTP run signed in with, from the run's end to the save of its
// exchange, on both seats: what the save stores, and what the page still holds
// in memory. Each run is recorded rather than run; its own acquire is called to
// sign in, with the connection stubbed.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

vi.mock("@psi/exchangeLifecycle", async (importOriginal) =>
  (await import("./moduleMocks")).exchangeLifecycleMock(importOriginal),
);

vi.mock("@psi/transport/sftpRunConnection", () => ({
  browserSftpHostKeyProbe: () => () =>
    Promise.reject(new Error("the fingerprint is typed, so none is asked")),
  openSftpRunConnection: () => Promise.resolve({}),
}));

/** The SFTP run as the page last passed it to its exchange. */
const held = vi.hoisted(() => ({
  run: undefined as HostedSftpRun | undefined,
}));
vi.mock("@web/useBrowserRun", async (importOriginal) => {
  const actual = await importOriginal<typeof BrowserRun>();
  return {
    ...actual,
    useBrowserRun: (secrets: Parameters<typeof actual.useBrowserRun>[0]) => {
      held.run = secrets.hostedSftp;
      return actual.useBrowserRun(secrets);
    },
  };
});

const PASSWORD = "typed-for-the-one-off-run";
const HOST = "sftp.riverbend.example.gov";
const RELAY = "wss://sftp-relay.riverbend.example.gov/sftp";
const FINGERPRINT = "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s";
const CSV = "first_name,last_name,dob\nAlice,Smith,01/02/1990\n";

const app = createAppMount();

afterEach(async () => {
  app.unmount();
  vi.restoreAllMocks();
  held.run = undefined;
  lifecycleCalls.length = 0;
  writeSftpRelaySetting(undefined);
  window.sessionStorage.clear();
  window.location.hash = "";
  await clearManagedExchanges();
});

const button = (name: string) =>
  page.getByRole("button", { name, exact: true });
const saveButton = () => button("Save as a recurring exchange");
const keepChoice = () =>
  page.getByRole("checkbox", { name: KEEP_SFTP_SIGN_IN_LABEL });
const savedWith = () => page.getByText(SAVED_WITH_SFTP_SIGN_IN);
const savedWithout = () => page.getByText(SAVED_WITHOUT_SFTP_SIGN_IN);

async function uploadFile() {
  await userEvent.upload(
    page.elementLocator(
      document.querySelector('input[type="file"]') as HTMLElement,
    ),
    new File([CSV], "clients.csv", { type: "text/csv" }),
  );
}

async function typeAccount() {
  await userEvent.fill(page.getByLabelText("Username"), "sam");
  await userEvent.fill(
    page.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true }),
    PASSWORD,
  );
  await userEvent.fill(page.getByLabelText("Server fingerprint"), FINGERPRINT);
}

async function startInviting() {
  writeSftpRelaySetting(RELAY);
  app.render(createElement(WebInviterScreen));
  await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
  await uploadFile();
  await expect
    .element(page.getByText("clients.csv", { exact: true }))
    .toBeInTheDocument();
  await button("Continue to matching & sharing").click();
  await button("Continue to review & create").click();
  await page.getByLabelText("Over SFTP, in this browser").click();
  await userEvent.fill(page.getByLabelText("SFTP server address"), HOST);
  await userEvent.fill(page.getByLabelText("Folder", { exact: true }), "/x");
  await typeAccount();
  await button("Create invitation").click();
}

async function startAccepting(ownRelay?: string) {
  window.location.hash = await encodeInvitation({
    version: "2",
    linkageTerms: acceptorTerms,
    sharedSecret: generateSharedSecret(),
    expires: new Date(Date.now() + 3_600_000).toISOString(),
    connectionEndpoint: {
      channel: "sftp",
      host: HOST,
      path: "/x",
      relayUrl: RELAY,
    },
  });
  app.render(createElement(WebAcceptorScreen));
  await button("Continue: consent & your file").click();
  await userEvent.click(page.getByRole("checkbox"));
  await userEvent.fill(page.getByLabelText("Your name"), "Sam Alvarez");
  await uploadFile();
  await button("Accept and continue").click();
  if (ownRelay !== undefined) {
    await page.getByRole("button", { name: "Use my own SFTP relay" }).click();
    await userEvent.fill(page.getByLabelText("SFTP relay url"), ownRelay);
    await button("Save").click();
  }
  await typeAccount();
  await button("Start exchange").click();
}

/** Sign the captured run, by default the page's first, in to the server. */
async function signIn(index = 0) {
  await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(index + 1));
  await lifecycleCall(index).acquire({
    signal: new AbortController().signal,
    onCloseOutcome: () => undefined,
    onStage: () => undefined,
    onStages: () => undefined,
    onPsiProgress: () => undefined,
    onRunNotice: () => undefined,
    onExchangePath: () => undefined,
    onPartnerReached: () => undefined,
  });
  await vi.waitFor(() =>
    expect(held.run?.signedInWith).toEqual({ password: PASSWORD }),
  );
}

/** Finish the captured run with a matched result. */
function finishRun(index = 0) {
  const run = lifecycleCall(index);
  run.onStages(
    stagesFor(
      minimalPreparedExchange({
        linkageTerms: getDefaultLinkageTerms("One-off SFTP sign-in"),
      }),
    ),
  );
  run.onResult(
    {
      kind: "matched",
      resultsUrl: URL.createObjectURL(new Blob(["a,b\n"])),
      matchedRecordCount: 2,
    },
    { rotatedSecret: generateSharedSecret() },
  );
}

/** Save the completed run as recurring. */
async function save() {
  await saveButton().click();
  await expect
    .element(page.getByText("Saved as a recurring exchange."))
    .toBeInTheDocument();
  const saved = await listManagedExchanges();
  expect(saved).toHaveLength(1);
  return saved[0];
}

/** The page holds nothing the run signed in with. */
async function expectHeldNoLonger() {
  await vi.waitFor(() => {
    expect(held.run).toBeDefined();
    expect(held.run?.signedInWith).toBeUndefined();
  });
  expect(held.run?.signIn).toEqual({ method: "password", password: "" });
}

/** Go back `steps` in the browser's history, or forward where negative. */
async function goBack(steps: number) {
  const landed = new Promise<void>((resolve) => {
    window.addEventListener("popstate", () => resolve(), { once: true });
  });
  window.history.go(-steps);
  await landed;
}

describe.each([
  { seat: "an inviter's", start: startInviting },
  { seat: "an acceptor's", start: () => startAccepting() },
])("the SFTP sign-in of $seat finished run", ({ start }) => {
  async function finish() {
    await start();
    await signIn();
    finishRun();
    await expect.element(saveButton()).toBeInTheDocument();
  }

  test("is saved with the exchange by the box already ticked, and held no longer", async () => {
    await finish();
    await expect.element(keepChoice()).toBeChecked();
    expect(savedWithout().query()).toBeNull();
    expect(held.run?.signIn).toEqual({ method: "password", password: "" });
    expect(await keptInBrowser()).not.toContain(PASSWORD);

    const saved = await save();
    await expect.element(savedWith()).toBeInTheDocument();
    expect(await storedSignIn(saved.id)).toEqual({
      method: "password",
      password: PASSWORD,
    });
    expect(JSON.stringify(saved)).not.toContain(PASSWORD);
    await expectHeldNoLonger();
    await expect.element(savedWith()).toBeInTheDocument();
  });

  test("is stored nowhere with the box unticked, and held no longer", async () => {
    await finish();
    await keepChoice().click();
    await expect.element(savedWithout()).toBeInTheDocument();

    const saved = await save();
    await expect.element(savedWithout()).toBeInTheDocument();
    expect(savedWith().query()).toBeNull();
    expect(await storedSignIn(saved.id)).toBeUndefined();
    expect(await keptInBrowser()).not.toContain(PASSWORD);
    await expectHeldNoLonger();
  });

  test("is dropped by a browser Back, so a later save offers and stores none", async () => {
    await finish();
    await goBack(1);
    await expect.element(saveButton()).not.toBeInTheDocument();
    await expectHeldNoLonger();
    await goBack(-1);
    await expect.element(savedWithout()).toBeInTheDocument();
    expect(keepChoice().query()).toBeNull();

    const saved = await save();
    expect(await storedSignIn(saved.id)).toBeUndefined();
    expect(await keptInBrowser()).not.toContain(PASSWORD);
  });

  test.each([
    { failing: MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME, method: "put" },
    { failing: MANAGED_EXCHANGE_STORE_NAME, method: "add" },
  ] as const)(
    "is not left behind by a save that fails writing $failing, and a second try stores it",
    async ({ failing, method }) => {
      expectConsole("error", /^managed exchange deposit failed/);
      await finish();
      const write = IDBObjectStore.prototype[method];
      const failed = vi
        .spyOn(IDBObjectStore.prototype, method)
        .mockImplementation(function (this: IDBObjectStore, value, key) {
          if (this.name === failing)
            throw new DOMException("full", "QuotaExceededError");
          return write.call(this, value, key);
        });
      await saveButton().click();
      await expect
        .element(
          page.getByText("Could not save this recurring exchange").first(),
        )
        .toBeInTheDocument();
      failed.mockRestore();
      expect(await listManagedExchanges()).toEqual([]);
      expect(await keptInBrowser()).not.toContain(PASSWORD);

      const saved = await save();
      expect(await storedSignIn(saved.id)).toMatchObject({
        password: PASSWORD,
      });
    },
  );

  test("is dropped where this browser cannot store recurring exchanges", async () => {
    await start();
    await signIn();
    vi.spyOn(indexedDB, "open").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    finishRun();
    await expect
      .element(page.getByText(/This browser cannot store recurring exchanges/))
      .toBeInTheDocument();
    await expectHeldNoLonger();
  });

  test("takes another username after a refused sign-in, on the same invitation, for the retry and the save", async () => {
    expectConsole("error", /^BrowserSshPasswordRefusedError: /);
    await start();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
    lifecycleCall(0).onError({
      category: "exchange",
      error: new BrowserSshPasswordRefusedError("sam"),
    });
    const alert = await failureArea();
    const username = alert.getByRole("textbox", { name: "Username" });
    await expect.element(username).toHaveValue("sam");
    await expect.element(button("Change SFTP connection")).toBeInTheDocument();
    await userEvent.fill(
      alert.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true }),
      PASSWORD,
    );

    await userEvent.fill(username, " ");
    await button("Try again").click();
    await expect
      .element(alert.getByText("Enter the username for the SFTP account."))
      .toBeInTheDocument();
    expect(lifecycleCalls).toHaveLength(1);

    const before = await keptInBrowser();
    await userEvent.fill(username, " samira lee ");
    await expect.element(username).toHaveValue(" samira lee ");
    expect(await keptInBrowser()).toBe(before);
    await button("Try again").click();
    await signIn(1);
    expect(lifecycleCall(1).sharedSecret).toBe(lifecycleCall(0).sharedSecret);
    expect(held.run?.connection.server).toMatchObject({
      host: HOST,
      username: "samira lee",
    });
    const kept = await keptInBrowser();
    expect(kept.includes("samira lee")).toBe(before.includes("username"));
    expect(kept).not.toContain(PASSWORD);

    finishRun(1);
    await expect.element(saveButton()).toBeInTheDocument();
    expect((await save()).exchangeFile.connection).toMatchObject({
      server: { username: "samira lee" },
    });
  });

  test("is dropped at once where the run fails after it signed in", async () => {
    expectConsole("error", /The SFTP session closed\./);
    await start();
    await signIn();
    lifecycleCall(0).onError({
      category: "exchange",
      error: new Error("The SFTP session closed."),
    });
    await expect.element(failureBox()).toBeInTheDocument();
    await expectHeldNoLonger();
  });
});

test.each([
  { named: "the invitation's", ownRelay: undefined, dialed: RELAY },
  {
    named: "the one entered while accepting",
    ownRelay: "wss://relay.lakeside.example.org/sftp",
    dialed: "wss://relay.lakeside.example.org/sftp",
  },
])(
  "an accepted exchange is saved with the relay its run dialed, $named",
  async ({ ownRelay, dialed }) => {
    await startAccepting(ownRelay);
    expect(held.run?.relayUrl).toBe(dialed);
    await signIn();
    finishRun();
    expect((await save()).sftpRelayUrl).toBe(dialed);
    expect(readSftpRelaySetting()).toEqual({ kind: "none" });
  },
);

describe("the SFTP sign-in of an acceptor's run left by a browser Back", () => {
  async function leaveRun() {
    await startAccepting();
    await signIn();
    await goBack(1);
    await expect
      .element(page.getByRole("heading", { name: "Confirm your columns" }))
      .toBeInTheDocument();
  }

  test("is dropped as the run finishes, since its screen offers no save", async () => {
    await leaveRun();
    finishRun();
    await expectHeldNoLonger();
  });

  test("is dropped as another run starts", async () => {
    await leaveRun();
    await button("Start exchange").click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));
    await vi.waitFor(() => expect(held.run?.signedInWith).toBeUndefined());
  });
});
