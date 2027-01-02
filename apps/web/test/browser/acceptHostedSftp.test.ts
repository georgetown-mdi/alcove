/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { commands, page, userEvent } from "vitest/browser";

import { createElement } from "react";

// Load Mantine's stylesheet so components render with their real geometry.
import "@mantine/core/styles.css";

import {
  AuthenticationError,
  markStatesItsOwnNextStep,
} from "@alcove/errors/errors";
import { CONSENT_FACTS } from "@alcove/consent/consentFacts";
import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { markFailureCause } from "@alcove/failure-causes/failureCause";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  KEYS_DOWNLOAD_LABEL,
  RECORD_DOWNLOAD_LABEL,
} from "@exchange/RunSurface";
import {
  readSftpRelaySetting,
  writeSftpRelaySetting,
} from "@psi/transport/sftpRelaySetting";
import { BrowserHostKeyFirstUseRefusedError } from "@psi/transport/browserSsh/browserHostKeyTrust";
import { BrowserSshRelayClosedError } from "@psi/transport/browserSsh/browserSshErrors";
import { HOST_KEY_CONFIRM_TITLE } from "@exchange/HostKeyConfirmDialog";
import { SFTP_PASSWORD_LABEL } from "@web/SftpSignInFields";
import { STEP_STATE_KEY } from "@exchange/stepHistory";
import { WebAcceptorScreen } from "@web/WebAcceptorScreen";

import { builtDisclosure } from "../utils/disclosureFixtures";

import {
  TEST_RUN_COMPLETION,
  lifecycleCall,
  lifecycleCalls,
} from "./moduleMocks";
import { acceptorTerms } from "./acceptFixtures";
import { createAppMount } from "./renderApp";
import { expectConsole } from "./expectedConsole";
import { failureArea } from "./failureArea";
import { signInWithKeyFile } from "./signInWithKeyFile";

import type * as SftpRunConnection from "@psi/transport/sftpRunConnection";
import type {
  InvitationToken,
  SFTPEndpoint,
} from "@alcove/exchange-file/invitation";
import type { ExchangeFailure } from "@psi/exchangeLifecycle";
import type { FileTransportClient } from "@alcove/file-sync/fileSyncConnection";

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

// The rendezvous dial runs only for a WebRTC accept; stubbed so nothing
// reaches a signaling server.
vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

// Stub the run lifecycle so a launch never runs by itself: each test drives
// the captured run's acquire and callbacks.
vi.mock("@psi/exchangeLifecycle", async (importOriginal) =>
  (await import("./moduleMocks")).exchangeLifecycleMock(importOriginal),
);

// The browser SFTP connection, which loads by dynamic import: the probe
// records each check of the server's key and presents a fixed key, and the
// open records what the run signs in with and stops there, so nothing dials.
const PRESENTED_KEY = {
  fingerprint: `SHA256:${"B".repeat(43)}`,
  keyType: "ssh-ed25519",
};
const sftpRunHarness = vi.hoisted(() => ({
  probedWith: [] as Array<unknown>,
  openedWith: [] as Array<Record<string, unknown>>,
}));
vi.mock("@psi/transport/sftpRunConnection", () => ({
  browserSftpHostKeyProbe: (endpoint: unknown) => () => {
    sftpRunHarness.probedWith.push(endpoint);
    return Promise.resolve({
      fingerprint: `SHA256:${"B".repeat(43)}`,
      keyType: "ssh-ed25519",
    });
  },
  openSftpRunConnection: (options: Record<string, unknown>) => {
    sftpRunHarness.openedWith.push(options);
    return Promise.reject(new Error("the test stops at the open"));
  },
}));

const INVITATION_RELAY = "wss://sftp-relay.riverbend.example.gov/sftp";
const OWN_RELAY = "wss://relay.lakeside.example.org/sftp";
const PASSWORD = "first-typed-password";
const RETYPED = "second-typed-password";

const ENDPOINT: SFTPEndpoint = {
  channel: "sftp",
  host: "sftp.riverbend.example.gov",
  path: "/exchanges/alcove",
  relayUrl: INVITATION_RELAY,
};

async function encodeSftpInvitation(
  endpoint: SFTPEndpoint = ENDPOINT,
  declarations: Pick<InvitationToken, "inviterRetainsFiles"> = {},
): Promise<string> {
  const token: InvitationToken = {
    version: endpoint.relayUrl === undefined ? "1" : "2",
    linkageTerms: acceptorTerms,
    sharedSecret: generateSharedSecret(),
    expires: new Date(Date.now() + 3600 * 1000).toISOString(),
    connectionEndpoint: endpoint,
    ...declarations,
  };
  return encodeInvitation(token);
}

const app = createAppMount();

afterEach(() => {
  app.unmount();
  writeSftpRelaySetting(undefined);
  lifecycleCalls.length = 0;
  sftpRunHarness.probedWith.length = 0;
  sftpRunHarness.openedWith.length = 0;
  window.location.hash = "";
});

/** Open the invitation, consent, choose a file, and reach the columns step,
 * where the SFTP account is typed. */
async function reachColumns(
  endpoint?: SFTPEndpoint,
  declarations?: Pick<InvitationToken, "inviterRetainsFiles">,
) {
  window.location.hash = await encodeSftpInvitation(endpoint, declarations);
  app.render(createElement(WebAcceptorScreen));
  if (declarations?.inviterRetainsFiles === true)
    await expect
      .element(page.getByText(CONSENT_FACTS.retainedFiles.note).first())
      .toBeInTheDocument();
  await reachColumnsOfOpenInvitation();
}

/** Consent to the invitation the page shows and go on to its columns step. */
async function reachColumnsOfOpenInvitation() {
  await userEvent.click(
    page.getByRole("button", { name: "Continue: consent & your file" }),
  );
  await userEvent.click(page.getByRole("checkbox"));
  await userEvent.fill(page.getByLabelText("Your name"), "Sam Alvarez");
  const fileInput = document.querySelector('input[type="file"]');
  await userEvent.upload(
    page.elementLocator(fileInput as HTMLElement),
    new File(["first_name,last_name\nAlice,Smith\n"], "cohort.csv", {
      type: "text/csv",
    }),
  );
  await userEvent.click(
    page.getByRole("button", { name: "Accept and continue" }),
  );
  await expect
    .element(page.getByRole("heading", { name: "Confirm your columns" }))
    .toBeInTheDocument();
}

/** The list naming the partner's server. */
function partnerServerList(): HTMLElement {
  const list = page
    .getByText("From your partner's invitation:")
    .element().nextElementSibling;
  if (!(list instanceof HTMLElement)) throw new Error("no server block");
  return list;
}

/** That list as its text reads, a label and its value to a line. */
function partnerServer(): string {
  return [...partnerServerList().children]
    .map((row) =>
      [...row.children]
        .map((cell) => (cell as HTMLElement).innerText)
        .join(" "),
    )
    .join("\n");
}

const start = () => page.getByRole("button", { name: "Start exchange" });

const fromInvitation = () =>
  page.getByText(
    `SFTP relay: ${INVITATION_RELAY}, from your partner's invitation.`,
  );

const relayField = () => page.getByLabelText("SFTP relay url");

/** Enter this party's own relay in place of the invitation's. */
async function useOwnRelay() {
  await page.getByRole("button", { name: "Use my own SFTP relay" }).click();
  await userEvent.fill(relayField(), OWN_RELAY);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect
    .element(
      page.getByText(
        `SFTP relay: ${OWN_RELAY}, yours instead of the invitation's.`,
      ),
    )
    .toBeInTheDocument();
  expect(fromInvitation().query()).toBeNull();
}

/** What a person who entered their own relay is asked to check. */
const RELAY_CHECK = `You entered your own SFTP relay. Check that it leads to ${ENDPOINT.host}.`;

/** Type the account's password, on the card or beside a retry. */
const typePassword = (password = PASSWORD) =>
  userEvent.fill(
    page.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true }),
    password,
  );

/** Type the account and start the run, returning it. */
async function typeAccountAndStart(signIn = () => typePassword()) {
  await userEvent.fill(page.getByLabelText("Username"), "sam");
  await signIn();
  await start().click();
  await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
  return lifecycleCall(0);
}

const tryAgain = () => page.getByRole("button", { name: "Try again" });

/** Move through browser history and return the step the entry settled on. */
async function travel(direction: "back" | "forward"): Promise<unknown> {
  const landed = new Promise<void>((resolve) => {
    window.addEventListener("popstate", () => resolve(), { once: true });
  });
  window.history[direction]();
  await landed;
  return (window.history.state as Record<string, unknown>)[STEP_STATE_KEY];
}

/** Go back from the launched run to the card it was started on. */
async function backToColumns() {
  expect(await travel("back")).toBe("columns");
  await expect
    .element(page.getByRole("heading", { name: "Confirm your columns" }))
    .toBeInTheDocument();
}

/** Run the captured run's acquire up to its open, answering the key question
 * where one is asked, and return what the acquire ended with. */
async function acquire(
  index: number,
  answer?: "Trust this fingerprint" | "Do not trust it",
  asksToCheckRelay = false,
): Promise<unknown> {
  const acquired = lifecycleCall(index)
    .acquire({
      signal: new AbortController().signal,
      onCloseOutcome: () => {},
      onStage: () => {},
      onPsiProgress: () => {},
      onStages: () => {},
      onRunNotice: () => {},
      onExchangePath: () => {},
      onPartnerReached: () => {},
    })
    .catch((error: unknown) => error);
  if (answer !== undefined) {
    const dialog = page.getByRole("dialog", { name: HOST_KEY_CONFIRM_TITLE });
    await expect.element(dialog).toMatchTextContent(PRESENTED_KEY.fingerprint);
    await expect.element(dialog).toMatchTextContent(ENDPOINT.host);
    expect(dialog.getByText(RELAY_CHECK).query() !== null).toBe(
      asksToCheckRelay,
    );
    await page.getByRole("button", { name: answer }).click();
  }
  return acquired;
}

/** Every string this origin keeps in storage, with the page's URL. */
function storedAndAddressed(): string {
  const stored = [localStorage, sessionStorage].flatMap((storage) =>
    Array.from({ length: storage.length }, (_, index) => {
      const key = storage.key(index) ?? "";
      return `${key}=${storage.getItem(key) ?? ""}`;
    }),
  );
  return [...stored, location.href].join("\n");
}

const keyFiles = await commands.sshKeyFileToolsAvailable();

describe("a hosted SFTP accept run in this tab", () => {
  test("holds the start until the account is typed, the server fixed from the invitation", async () => {
    await reachColumns();
    expect(partnerServer()).toBe(
      `SFTP server address: ${ENDPOINT.host}\nPort: 22\n` +
        "Folder: /exchanges/alcove",
    );
    for (const name of ["SFTP server address", "Port", "Folder"])
      expect(
        page.getByRole("textbox", { name, exact: true }).query(),
      ).toBeNull();
    await expect
      .element(
        page.getByText(
          `SFTP relay: ${INVITATION_RELAY}, from your partner's invitation.`,
        ),
      )
      .toBeInTheDocument();
    expect(page.getByText("No SFTP relay set.").query()).toBeNull();

    await expect.element(start()).toBeDisabled();
    await expect
      .element(page.getByTestId("launch-blocked-reason"))
      .toHaveTextContent("Enter the username above to start the exchange.");
    await userEvent.fill(page.getByLabelText("Username"), "sam");
    await expect
      .element(page.getByTestId("launch-blocked-reason"))
      .toHaveTextContent("Enter the password above to start the exchange.");
    await userEvent.fill(
      page.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true }),
      PASSWORD,
    );
    await expect.element(start()).toBeEnabled();
  });

  test("holds the start until a relay is set where the invitation names none", async () => {
    const { relayUrl: _, ...withoutRelay } = ENDPOINT;
    await reachColumns(withoutRelay);
    await expect
      .element(page.getByText("No SFTP relay set."))
      .toBeInTheDocument();
    await userEvent.fill(page.getByLabelText("Username"), "sam");
    await userEvent.fill(
      page.getByLabelText(SFTP_PASSWORD_LABEL, { exact: true }),
      PASSWORD,
    );
    await expect.element(start()).toBeDisabled();
    await expect
      .element(page.getByTestId("launch-blocked-reason"))
      .toHaveTextContent("Set the SFTP relay above to start the exchange.");

    await page.getByRole("button", { name: "Set SFTP relay" }).click();
    await userEvent.fill(relayField(), OWN_RELAY);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect
      .element(page.getByText(`SFTP relay: ${OWN_RELAY}, yours.`))
      .toBeInTheDocument();
    await expect.element(start()).toBeEnabled();
  });

  test("checks the key through the invitation's relay, keeps it on yes, and a retry on the loaded page uses it", async () => {
    expectConsole("error", /^Error: The SFTP session closed\.$/);
    await reachColumns();
    const first = await typeAccountAndStart();

    expect(await acquire(0, "Trust this fingerprint")).toEqual(
      new Error("the test stops at the open"),
    );
    expect(sftpRunHarness.probedWith).toEqual([
      { relayUrl: INVITATION_RELAY, password: PASSWORD },
    ]);
    expect(sftpRunHarness.openedWith).toHaveLength(1);
    expect(sftpRunHarness.openedWith[0]).toMatchObject({
      relayUrl: INVITATION_RELAY,
      password: PASSWORD,
      connection: {
        channel: "sftp",
        server: {
          host: ENDPOINT.host,
          path: "/exchanges/alcove",
          username: "sam",
          hostKeyFingerprint: PRESENTED_KEY.fingerprint,
        },
      },
    });

    first.onError({
      category: "exchange",
      error: new Error("The SFTP session closed."),
    });
    const retype = (await failureArea()).getByLabelText(SFTP_PASSWORD_LABEL, {
      exact: true,
    });
    await expect.element(retype).toHaveValue("");
    await userEvent.fill(retype, RETYPED);
    const marker = {};
    (window as unknown as { tryAgainMarker?: object }).tryAgainMarker = marker;
    await page.getByRole("button", { name: "Try again" }).click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));

    expect(await acquire(1)).toEqual(new Error("the test stops at the open"));
    expect(page.getByRole("dialog").query()).toBeNull();
    expect(sftpRunHarness.probedWith).toHaveLength(1);
    expect(sftpRunHarness.openedWith[1]).toMatchObject({
      relayUrl: INVITATION_RELAY,
      password: RETYPED,
      connection: {
        server: { hostKeyFingerprint: PRESENTED_KEY.fingerprint },
      },
    });
    expect(
      (window as unknown as { tryAgainMarker?: object }).tryAgainMarker,
    ).toBe(marker);
    delete (window as unknown as { tryAgainMarker?: object }).tryAgainMarker;

    const kept = storedAndAddressed();
    expect(kept).not.toContain(PASSWORD);
    expect(kept).not.toContain(RETYPED);
    expect(kept).not.toContain(PRESENTED_KEY.fingerprint);
  });

  const openKeyFile = async () =>
    signInWithKeyFile(
      (await commands.makeSshKeyFile({ kind: "ed25519" })).text,
    );
  for (const [name, signIn, again, credential] of [
    [
      "a password",
      () => typePassword(),
      () => typePassword(RETYPED),
      { password: RETYPED },
    ],
    ["a key file", openKeyFile, openKeyFile, { key: { kind: "ed25519" } }],
  ] as const)
    test.skipIf(name === "a key file" && !keyFiles)(
      `with ${name}, pins nothing and signs in nowhere on no, and asks again on the next run`,
      async () => {
        expectConsole("error", /^UsageError: /);
        await reachColumns();
        const first = await typeAccountAndStart(signIn);

        const refused = await acquire(0, "Do not trust it");
        expect(refused).toBeInstanceOf(BrowserHostKeyFirstUseRefusedError);
        expect(sftpRunHarness.openedWith).toHaveLength(0);

        first.onError({ category: "exchange", error: refused });
        await failureArea();
        await again();
        await page.getByRole("button", { name: "Try again" }).click();
        await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));
        expect(await acquire(1, "Trust this fingerprint")).toEqual(
          new Error("the test stops at the open"),
        );
        expect(sftpRunHarness.probedWith).toHaveLength(2);
        expect(sftpRunHarness.openedWith).toHaveLength(1);
        expect(sftpRunHarness.openedWith[0]).toMatchObject(credential);
      },
    );

  test("a typed fingerprint is compared at sign-in, with no question asked", async () => {
    await reachColumns();
    const typed = "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s";
    await userEvent.fill(page.getByLabelText("Server fingerprint"), typed);
    await typeAccountAndStart();

    expect(await acquire(0)).toEqual(new Error("the test stops at the open"));
    expect(page.getByRole("dialog").query()).toBeNull();
    expect(sftpRunHarness.probedWith).toHaveLength(0);
    expect(sftpRunHarness.openedWith[0]).toMatchObject({
      connection: { server: { hostKeyFingerprint: [typed] } },
    });
  });

  test("shows the invitation's server and folder escaped, and opens the run with them as named", async () => {
    const named: SFTPEndpoint = {
      ...ENDPOINT,
      host: "sftp.riverb\u0435nd.example.gov",
      path: "/exchanges/\u200Falcove\u061C\u00AD",
    };
    const shownHost = sanitizeForDisplay(named.host);
    const shownPath = sanitizeForDisplay(named.path ?? "");
    expect(shownHost).not.toBe(named.host);
    await reachColumns(named);

    expect(partnerServer()).toBe(
      `SFTP server address: ${shownHost}\nPort: 22\nFolder: ${shownPath}`,
    );
    for (const raw of ["\u0435", "\u200F", "\u061C", "\u00AD"])
      expect(document.body.textContent).not.toContain(raw);

    const typed = "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s";
    await userEvent.fill(page.getByLabelText("Server fingerprint"), typed);
    await typeAccountAndStart();
    await acquire(0);
    expect(sftpRunHarness.openedWith[0]).toMatchObject({
      connection: { server: { host: named.host, path: named.path } },
    });
  });

  test("shows the server and relay as text, never a link, each inside its card at 390 px", async () => {
    const width = window.innerWidth;
    await page.viewport(390, 900);
    try {
      const long = "a-long-folder-name-with-no-place-to-break".repeat(5);
      const named: SFTPEndpoint = {
        ...ENDPOINT,
        host: "sftp.riverb\u0435nd.example.gov",
        port: 2222,
        path: `/https://evil.example/<b>x</b>/${long}`,
        relayUrl: `${INVITATION_RELAY}/${long}`,
      };
      await reachColumns(named);
      expect(partnerServer()).toBe(
        "SFTP server address: sftp.riverb\\u0435nd.example.gov\n" +
          `Port: 2222\nFolder: ${named.path}`,
      );
      const block = partnerServerList();
      const relay = page.getByText(/^SFTP relay: /).element();
      for (const shown of [block, relay]) {
        expect(shown.querySelector("a, b")).toBeNull();
        expect(shown.closest("a")).toBeNull();
        expect(shown.scrollWidth).toBeLessThanOrEqual(shown.clientWidth);
      }
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
    } finally {
      await page.viewport(width, 900);
    }
  });

  test("keeps a folder's repeated and trailing spaces", async () => {
    await reachColumns({ ...ENDPOINT, path: "/exchanges/a  b " });
    expect(partnerServer()).toContain("Folder: /exchanges/a  b ");
  });

  for (const width of [1280, 390])
    test(`starts no line of a folder left of the values, at ${width} px`, async () => {
      const before = window.innerWidth;
      await page.viewport(width, 900);
      try {
        // Which count starts a line with the forged label depends on the width.
        for (let spaces = 20; spaces < 100; spaces += 20) {
          await reachColumns({
            ...ENDPOINT,
            path: `/drop${" ".repeat(spaces)}Server fingerprint: SHA256:${"A".repeat(43)}`,
          });
          const list = partnerServerList();
          const values = [...list.querySelectorAll("dd")];
          const column = values[0].getBoundingClientRect().left;
          for (const label of list.querySelectorAll("dt"))
            expect(label.getBoundingClientRect().right).toBeLessThan(column);
          const text = document.createRange();
          text.selectNodeContents(values[2]);
          const lines = [...text.getClientRects()];
          expect(new Set(lines.map(({ top }) => top)).size).toBeGreaterThan(1);
          for (const line of lines)
            expect(line.left).toBeGreaterThanOrEqual(column - 0.5);
          app.unmount();
        }
      } finally {
        await page.viewport(before, 900);
      }
    });

  test("names the account's home folder where the invitation names none", async () => {
    const { path: _, ...withoutPath } = ENDPOINT;
    await reachColumns(withoutPath);
    expect(partnerServer()).toContain("Folder: the account's home folder");
  });

  test("says it runs over SFTP in this browser in the side panel, as the inviter's does", async () => {
    await reachColumns();
    await expect
      .element(page.getByRole("complementary", { name: "This exchange" }))
      .toMatchTextContent("SFTP, in this browser");
  });

  test("the open relay field says it is for this exchange and where the relay must lead, the server escaped and inside the card at 390 px", async () => {
    const width = window.innerWidth;
    await page.viewport(390, 900);
    try {
      const host = `sftp.riverb\u0435nd-${"long".repeat(10)}.example.gov`;
      await reachColumns({ ...ENDPOINT, host, port: 2222 });
      const useMyOwn = page.getByRole("button", {
        name: "Use my own SFTP relay",
      });
      await expect.element(useMyOwn).toHaveTextContent("Use my own");
      await useMyOwn.click();
      await expect.element(relayField()).toHaveFocus();
      const says =
        "Used for this exchange only. The relay must lead to " +
        `${sanitizeForDisplay(host)}, port 2222. ` +
        "For example: wss://relay.example.org/sftp";
      await expect.element(relayField()).toHaveAccessibleDescription(says);
      const shown = page.getByText(says).element();
      expect(shown.scrollWidth).toBeLessThanOrEqual(shown.clientWidth);
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
    } finally {
      await page.viewport(width, 900);
    }
  });

  test("a relay entered here is dialed, a retry keeps it, and it is neither stored nor used for the next invitation", async () => {
    expectConsole("error", /^Error: The SFTP session closed\.$/);
    await reachColumns();
    await useOwnRelay();
    await page.getByRole("button", { name: "Remove SFTP relay" }).click();
    await expect.element(fromInvitation()).toBeInTheDocument();

    await useOwnRelay();
    const first = await typeAccountAndStart();
    await acquire(0, "Trust this fingerprint", true);
    first.onError({
      category: "exchange",
      error: new Error("The SFTP session closed."),
    });
    await failureArea();
    await typePassword(RETYPED);
    await page.getByRole("button", { name: "Try again" }).click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));
    await acquire(1);
    expect(sftpRunHarness.probedWith).toEqual([
      { relayUrl: OWN_RELAY, password: PASSWORD },
    ]);
    expect(sftpRunHarness.openedWith.map(({ relayUrl }) => relayUrl)).toEqual([
      OWN_RELAY,
      OWN_RELAY,
    ]);
    expect(readSftpRelaySetting()).toEqual({ kind: "none" });
    expect(storedAndAddressed()).not.toContain(OWN_RELAY);

    // Another link opened in the same tab, with the page still loaded.
    window.location.hash = await encodeSftpInvitation();
    await reachColumnsOfOpenInvitation();
    await expect.element(fromInvitation()).toBeInTheDocument();
    await userEvent.fill(page.getByLabelText("Username"), "sam");
    await typePassword();
    await start().click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(3));
    await acquire(2, "Trust this fingerprint");
    expect(sftpRunHarness.openedWith[2]).toMatchObject({
      relayUrl: INVITATION_RELAY,
    });
  });

  /** End the captured run as a lost connection, on the failure screen. */
  async function loseConnection(
    { onError }: { onError: (failure: ExchangeFailure) => void },
    record?: ExchangeFailure["record"],
  ) {
    onError({
      category: "exchange",
      error: new Error("The SFTP session closed."),
      ...(record !== undefined && { record }),
    });
    await failureArea();
  }

  const typedFingerprint = "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s";
  const edits: Array<{
    change: string;
    before?: () => Promise<void>;
    edit: () => Promise<void>;
    relayUrl?: string;
    server?: object;
  }> = [
    {
      change: "a relay of their own saved",
      edit: useOwnRelay,
      relayUrl: OWN_RELAY,
    },
    {
      change: "their own relay removed",
      before: useOwnRelay,
      edit: () =>
        page.getByRole("button", { name: "Remove SFTP relay" }).click(),
    },
    {
      change: "another username",
      edit: () => userEvent.fill(page.getByLabelText("Username"), "alex"),
      server: { username: "alex" },
    },
    {
      change: "a typed fingerprint",
      edit: () =>
        userEvent.fill(
          page.getByLabelText("Server fingerprint"),
          typedFingerprint,
        ),
      server: { hostKeyFingerprint: [typedFingerprint] },
    },
  ];
  for (const when of ["after the run failed", "while it was under way"])
    test.each(edits)(
      `Try again dials $change, made ${when}`,
      async ({
        before,
        edit,
        relayUrl = INVITATION_RELAY,
        server = { username: "sam" },
      }) => {
        expectConsole("error", /^Error: The SFTP session closed\.$/);
        await reachColumns();
        await before?.();
        const first = await typeAccountAndStart();
        if (when === "after the run failed") await loseConnection(first);

        await backToColumns();
        await edit();
        expect(await travel("forward")).toBe("launched");
        expect(lifecycleCalls).toHaveLength(1);
        if (when === "while it was under way") await loseConnection(first);

        await failureArea();
        await typePassword(RETYPED);
        await tryAgain().click();
        await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));
        expect(first.signal.aborted).toBe(true);
        // A typed fingerprint is compared at sign-in, with no question asked.
        await acquire(
          1,
          "hostKeyFingerprint" in server ? undefined : "Trust this fingerprint",
          relayUrl === OWN_RELAY,
        );
        expect(sftpRunHarness.openedWith).toHaveLength(1);
        expect(sftpRunHarness.openedWith[0]).toMatchObject({
          relayUrl,
          password: RETYPED,
          connection: { server },
        });
      },
    );

  test("a failed retry names the relay that the retry dialed", async () => {
    expectConsole("error", /^Error: The SFTP session closed\.$/);
    expectConsole("error", /^AuthenticationError: /);
    await reachColumns();
    await loseConnection(await typeAccountAndStart());
    await backToColumns();
    await useOwnRelay();
    await typePassword(RETYPED);
    expect(await travel("forward")).toBe("launched");
    await tryAgain().click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));
    lifecycleCall(1).onError({
      category: "security",
      error: markStatesItsOwnNextStep(
        markFailureCause(
          new AuthenticationError("The host key matches no pinned key."),
          {
            kind: "sftp-host-key-changed",
            presented: PRESENTED_KEY.fingerprint,
          },
        ),
      ),
    });
    await expect
      .element(await failureArea())
      .toMatchTextContent(PRESENTED_KEY.fingerprint);
    await expect.element(await failureArea()).toMatchTextContent(RELAY_CHECK);
  });

  test("a password typed again on the card after a failure keeps the run, and Try again signs in with it", async () => {
    expectConsole("error", /^Error: The SFTP session closed\.$/);
    await reachColumns();
    await loseConnection(await typeAccountAndStart());

    await backToColumns();
    await typePassword(RETYPED);
    expect(await travel("forward")).toBe("launched");
    await tryAgain().click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));
    await acquire(1, "Trust this fingerprint");
    expect(sftpRunHarness.openedWith[0]).toMatchObject({
      relayUrl: INVITATION_RELAY,
      password: RETYPED,
      connection: { server: { username: "sam" } },
    });
  });

  test("a change after a failure keeps the record the run left and its downloads", async () => {
    expectConsole("error", /^Error: The SFTP session closed\.$/);
    await reachColumns();
    await loseConnection(
      await typeAccountAndStart(),
      await builtDisclosure({ outcome: "receipt-swap-terminated" }),
    );
    const downloads = () =>
      [RECORD_DOWNLOAD_LABEL, KEYS_DOWNLOAD_LABEL].map((name) =>
        page.getByRole("link", { name }).element().getAttribute("href"),
      );
    const offered = downloads();

    await backToColumns();
    await userEvent.fill(page.getByLabelText("Username"), "alex");
    await useOwnRelay();
    await typePassword(RETYPED);
    expect(await travel("forward")).toBe("launched");
    await failureArea();
    expect(downloads()).toEqual(offered);
    for (const url of offered)
      expect((await (await fetch(url ?? "")).text()).length).toBeGreaterThan(0);
  });

  test.each([
    {
      missing: "a blank username",
      edit: () => userEvent.fill(page.getByLabelText("Username"), " "),
      says: "Enter the username above to start the exchange.",
    },
    {
      missing: "a fingerprint that does not read",
      edit: () =>
        userEvent.fill(page.getByLabelText("Server fingerprint"), "SHA256:no"),
      says: "Correct the server fingerprint above to start the exchange.",
    },
  ])(
    "after a failure, Try again over $missing goes back to the card and dials nothing",
    async ({ edit, says }) => {
      expectConsole("error", /^Error: The SFTP session closed\.$/);
      await reachColumns();
      await loseConnection(await typeAccountAndStart());

      await backToColumns();
      await edit();
      expect(await travel("forward")).toBe("launched");
      await typePassword(RETYPED);
      await tryAgain().click();
      await expect
        .element(page.getByTestId("launch-blocked-reason"))
        .toHaveTextContent(says);
      await expect.element(start()).toBeDisabled();
      expect(lifecycleCalls).toHaveLength(1);
      expect(sftpRunHarness.probedWith).toHaveLength(0);
    },
  );

  test("Try again over an unchanged card dials the same values and asks nothing of the server's key", async () => {
    expectConsole("error", /^Error: The SFTP session closed\.$/);
    await reachColumns();
    const first = await typeAccountAndStart();
    await acquire(0, "Trust this fingerprint");
    await loseConnection(first);

    await backToColumns();
    expect(await travel("forward")).toBe("launched");
    await typePassword();
    await tryAgain().click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));
    await acquire(1);
    expect(page.getByRole("dialog").query()).toBeNull();
    expect(sftpRunHarness.probedWith).toHaveLength(1);
    const [opened, retried] = sftpRunHarness.openedWith.map(
      ({ relayUrl, password, connection }) => ({
        relayUrl,
        password,
        server: (connection as { server: object }).server,
      }),
    );
    expect(retried).toEqual(opened);
  });

  test("a change made after a finished run keeps its results", async () => {
    await reachColumns();
    (await typeAccountAndStart()).onResult(
      {
        kind: "matched",
        resultsUrl: URL.createObjectURL(new Blob(["a,b\n"])),
        matchedRecordCount: 12,
      },
      TEST_RUN_COMPLETION,
    );
    const complete = () => page.getByRole("heading", { level: 1 });
    await expect.element(complete()).toMatchTextContent("Exchange complete");

    await backToColumns();
    await userEvent.fill(page.getByLabelText("Username"), "alex");
    expect(await travel("forward")).toBe("launched");
    await expect.element(complete()).toMatchTextContent("Exchange complete");
  });

  for (const width of [1280, 390])
    test(`keeps the invitation's relay named above the open field until Save, at ${width} px`, async () => {
      const before = window.innerWidth;
      await page.viewport(width, 900);
      try {
        await reachColumns();
        await userEvent.fill(page.getByLabelText("Username"), "sam");
        await typePassword();
        await page
          .getByRole("button", { name: "Use my own SFTP relay" })
          .click();
        await userEvent.fill(relayField(), OWN_RELAY);
        const named = fromInvitation().element();
        expect(named.getBoundingClientRect().bottom).toBeLessThanOrEqual(
          relayField().element().getBoundingClientRect().top,
        );
        expect(named.scrollWidth).toBeLessThanOrEqual(named.clientWidth);
        expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
        await expect.element(start()).toBeEnabled();

        await page.getByRole("button", { name: "Save", exact: true }).click();
        const own = page.getByText(
          `SFTP relay: ${OWN_RELAY}, yours instead of the invitation's.`,
        );
        await expect.element(own).toBeInTheDocument();
        expect(fromInvitation().query()).toBeNull();

        await page.getByRole("button", { name: "Change SFTP relay" }).click();
        await expect.element(relayField()).toHaveValue(OWN_RELAY);
        await expect.element(own).toBeInTheDocument();
      } finally {
        await page.viewport(before, 900);
      }
    });

  test("shows the accepted form of a relay typed with a capital letter and :443, and refuses one with a user name", async () => {
    await reachColumns();
    await page.getByRole("button", { name: "Use my own SFTP relay" }).click();
    const typed = OWN_RELAY.replace(
      /^wss:\/\/([^/]*)/,
      (_, host: string) => `wss://${host.toUpperCase()}:443`,
    );
    await userEvent.fill(relayField(), typed.replace("wss://", "wss://ana@"));
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect
      .element(page.getByRole("alert"))
      .toMatchTextContent("cannot have a user name");
    await userEvent.fill(relayField(), typed);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect
      .element(
        page.getByText(
          `SFTP relay: ${OWN_RELAY}, yours instead of the invitation's.`,
        ),
      )
      .toBeInTheDocument();
  });

  test("names no relay above the open field where the invitation names none", async () => {
    const { relayUrl: _, ...withoutRelay } = ENDPOINT;
    await reachColumns(withoutRelay);
    await page.getByRole("button", { name: "Set SFTP relay" }).click();
    await expect.element(relayField()).toHaveFocus();
    expect(
      page.getByText(/^(SFTP relay:|No SFTP relay set)/).query(),
    ).toBeNull();
  });

  test.each([
    { kept: "a relay", store: () => writeSftpRelaySetting(OWN_RELAY) },
    {
      kept: "an unreadable relay",
      store: () => localStorage.setItem("alcove-own-sftp-relay", "{not json"),
    },
  ])(
    "$kept this browser keeps for its own invitations changes nothing here",
    async ({ store }) => {
      store();
      const stored = storedAndAddressed().split("\n").slice(0, -1);
      await reachColumns();
      await expect.element(fromInvitation()).toBeInTheDocument();
      await typeAccountAndStart();
      await acquire(0, "Trust this fingerprint");
      expect(sftpRunHarness.probedWith).toEqual([
        { relayUrl: INVITATION_RELAY, password: PASSWORD },
      ]);
      expect(sftpRunHarness.openedWith[0]).toMatchObject({
        relayUrl: INVITATION_RELAY,
      });
      for (const entry of stored) expect(storedAndAddressed()).toContain(entry);
    },
  );

  test.each([
    { relay: "the invitation's relay", entered: false },
    { relay: "a relay entered here", entered: true },
  ])(
    "a changed fingerprint read through $relay names that relay to check: $entered",
    async ({ entered }) => {
      expectConsole("error", /^AuthenticationError: /);
      await reachColumns();
      if (entered) await useOwnRelay();
      (await typeAccountAndStart()).onError({
        category: "security",
        error: markStatesItsOwnNextStep(
          markFailureCause(
            new AuthenticationError("The host key matches no pinned key."),
            {
              kind: "sftp-host-key-changed",
              presented: PRESENTED_KEY.fingerprint,
            },
          ),
        ),
      });
      const shown = (await failureArea()).element().textContent;
      expect(shown).toContain(PRESENTED_KEY.fingerprint);
      expect(shown.includes(RELAY_CHECK)).toBe(entered);
    },
  );

  test("says once why the server's key could not be read", async () => {
    expectConsole("error", /^Error: could not read the server's host key/);
    const { browserSftpHostKeyProbe } = await vi.importActual<
      typeof SftpRunConnection
    >("@psi/transport/sftpRunConnection");
    const why = "The SFTP relay closed the connection (code 1006).";
    const error: unknown = await browserSftpHostKeyProbe({
      relayUrl: INVITATION_RELAY,
      transport: () =>
        ({
          connect: () =>
            Promise.reject(new BrowserSshRelayClosedError(1006, "", false)),
          end: () => Promise.resolve(),
        }) as unknown as FileTransportClient,
    })({
      channel: "sftp",
      server: { host: ENDPOINT.host, username: "sam" },
    }).catch((thrown: unknown) => thrown);

    await reachColumns();
    (await typeAccountAndStart()).onError({ category: "exchange", error });
    const shown = (await failureArea()).element().textContent;
    expect(shown).toContain(`could not read the server's host key: ${why}`);
    expect(shown.split(why)).toHaveLength(2);
  });

  test("runs an invitation whose inviter keeps the files in that file handling, stating it before consent", async () => {
    await reachColumns(ENDPOINT, { inviterRetainsFiles: true });
    await typeAccountAndStart();
    await acquire(0, "Trust this fingerprint");
    expect(sftpRunHarness.openedWith[0]).toMatchObject({
      connection: {
        server: { path: ENDPOINT.path },
        options: {
          retainFiles: true,
          locklessRendezvous: true,
          timestampInFilename: true,
        },
      },
    });
  });

  test("runs separate folders swapped to this side, each shown escaped", async () => {
    const partnerWrites = "/exchanges/\u200Fout";
    const partnerReads = "/exchanges/\u061Cin";
    const { path: _, ...withoutPath } = ENDPOINT;
    await reachColumns(
      {
        ...withoutPath,
        inboundPath: partnerReads,
        outboundPath: partnerWrites,
      },
      { inviterRetainsFiles: true },
    );
    expect(partnerServer()).toBe(
      `SFTP server address: ${ENDPOINT.host}\nPort: 22\n` +
        `Folder your partner writes to: ${sanitizeForDisplay(partnerWrites)}\n` +
        `Folder you write to: ${sanitizeForDisplay(partnerReads)}`,
    );

    await typeAccountAndStart();
    await acquire(0, "Trust this fingerprint");
    const { connection } = sftpRunHarness.openedWith[0] as {
      connection: { server: object; options: object };
    };
    expect(connection.server).toMatchObject({
      inboundPath: partnerWrites,
      outboundPath: partnerReads,
    });
    expect(connection.server).not.toHaveProperty("path");
    expect(connection.options).toMatchObject({
      retainFiles: true,
      locklessRendezvous: true,
      timestampInFilename: true,
    });
  });
});
