/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

// Load Mantine's stylesheet so components render with their real geometry.
import "@mantine/core/styles.css";

import {
  MANAGED_EXCHANGE_STORE_NAME,
  MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME,
  clearManagedExchanges,
  listManagedExchanges,
} from "@psi/managed/managedExchangeStore";
import {
  SAVED_WITHOUT_TURN_TOKEN,
  SAVED_WITH_TURN_TOKEN,
} from "@web/ManageExchangeOffer";
import {
  TURN_KEY_UNFINISHED_TEXT,
  TURN_PROVIDER_INTRO,
  TURN_PROVIDER_TOKEN_ONE_OFF,
  TURN_TOKEN_CLEARED_SINCE_CONTINUE,
  turnKeySummary,
} from "@web/TurnProviderFields";
import {
  TURN_PROVIDER_KEY_ID_LABEL,
  TURN_PROVIDER_TOKEN_LABEL,
} from "@psi/transport/providerTurn";
import { dialAsAcceptor, listenAsInviter } from "@psi/transport/rendezvous";
import {
  encodeManagedExchangeArtifact,
  serializeManagedExchangeArtifact,
} from "@psi/managed/managedExchangeArtifact";
import { RETRY_TURN_TOKEN_DESCRIPTION } from "@web/useRunSecretRetry";
import { decodeInvitation } from "@alcove/exchange-file/invitation";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { minimalPreparedExchange } from "@alcove/exchange/testing/minimalExchange";

import { CHANGE_CONNECTION_SETTINGS_LABEL } from "@exchange/webFailureRemedy";
import { CLOUDFLARE_RELAY_NOT_CHECKED } from "@exchange/exchangeRelayCheckModel";
import { WebInviterScreen as InviterScreen } from "@web/WebInviterScreen";
import { PENDING_INVITATION_STORAGE_KEY } from "@exchange/pendingInvitationKey";
import { WebAcceptorScreen } from "@web/WebAcceptorScreen";
import { composeManagedCronExport } from "@psi/managed/managedCronExport";
import { getManagedTurnProviderToken } from "@psi/managed/managedTurnProviderToken";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";
import { setDiagnosticSink } from "@alcove/untrusted-text/logger";
import { stagesFor } from "@exchange/exchangeRun";
import { useFinishedRunSecrets } from "@web/useFinishedRunSecrets";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { failureArea, failureBox } from "./failureArea";
import { lifecycleCall, lifecycleCalls } from "./moduleMocks";
import { openConnectionSettings, setOwnRelay } from "./connectionSettings";
import { encodeAcceptToken } from "./acceptFixtures";

import type * as BrowserRun from "@web/useBrowserRun";

// A one-off exchange's Cloudflare TURN key: the key id goes to the invitation's
// waiting record and the saved exchange, and the API token goes to Cloudflare
// and, where the exchange is saved, to the saved exchange's token store. Each
// run is recorded rather than run; its own acquire is called to reach the
// rendezvous, with Cloudflare's API stubbed.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

vi.mock("@psi/exchangeLifecycle", async (importOriginal) =>
  (await import("./moduleMocks")).exchangeLifecycleMock(importOriginal),
);

/** The token as the page last passed it to its own run's exchange, which alone
 * says whether its screen offers a save. */
const ownToken = vi.hoisted(() => ({ held: undefined as string | undefined }));
vi.mock("@web/useBrowserRun", async (importOriginal) => {
  const actual = await importOriginal<typeof BrowserRun>();
  return {
    ...actual,
    useBrowserRun: (secrets: Parameters<typeof actual.useBrowserRun>[0]) => {
      if (secrets.turnToken?.saveOffered !== undefined)
        ownToken.held = secrets.turnToken.token;
      return actual.useBrowserRun(secrets);
    },
  };
});

const KEY_ID = "0123456789abcdef0123456789abcdef";
const TOKEN = "first-turn-key-api-token-for-tests";
const RETYPED = "second-turn-key-api-token-for-tests";
const OTHER_RELAY = "turns:relay.example.org:443?transport=tcp";
const MINTED_URL = "turns:turn.cloudflare.com:443?transport=tcp";

const CSV =
  "client_id,first_name,last_name,dob\n" +
  "1,Ann,Lee,01/02/1990\n2,Bo,Ray,03/04/1985\n";
const csvFile = () => new File([CSV], "clients.csv", { type: "text/csv" });

const app = createAppMount();

/** What each mint sent as its bearer, and the status the next one gets. */
const mint = { sent: [] as Array<string>, status: 201 };
/** Every line the page logged, at any level. */
const logged: Array<string> = [];

function rendered(args: ReadonlyArray<unknown>): string {
  return args
    .map((value) =>
      value instanceof Error
        ? `${value.message}\n${value.stack}\n${String(value.cause)}`
        : typeof value === "string"
          ? value
          : `${JSON.stringify(value)}`,
    )
    .join(" ");
}

beforeEach(() => {
  mint.sent.length = 0;
  mint.status = 201;
  logged.length = 0;
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith("https://rtc.live.cloudflare.com/"))
      return realFetch(input, init);
    mint.sent.push(new Headers(init?.headers).get("authorization") ?? "");
    const body = {
      iceServers: [
        { urls: [MINTED_URL], username: "minted-user", credential: "minted" },
      ],
    };
    return Promise.resolve(
      new Response(JSON.stringify(body), { status: mint.status }),
    );
  });
  for (const method of ["error", "warn", "info", "log", "debug"] as const)
    vi.spyOn(console, method).mockImplementation((...args: Array<unknown>) => {
      logged.push(rendered(args));
    });
  setDiagnosticSink((_method, _prefix, args) => logged.push(rendered(args)));
});

afterEach(async () => {
  app.unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
  setDiagnosticSink(undefined);
  lifecycleCalls.length = 0;
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.location.hash = "";
  await clearManagedExchanges();
});

const button = (name: string) =>
  page.getByRole("button", { name, exact: true });
const keyIdField = () =>
  page.getByLabelText(TURN_PROVIDER_KEY_ID_LABEL, { exact: true });
const tokenField = () =>
  page.getByLabelText(TURN_PROVIDER_TOKEN_LABEL, { exact: true });
const heading = () => page.getByRole("heading", { level: 1 });
const failureTokenField = async () =>
  (await failureArea()).getByLabelText(TURN_PROVIDER_TOKEN_LABEL, {
    exact: true,
  });
const RETYPE_STEP = "Enter the token again below, then choose Try again.";

/** Every value in every store but `except` of every IndexedDB database of this
 * origin. */
async function indexedDbText(except?: string): Promise<string> {
  const settled = <T>(request: IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error("the read failed"));
    });
  const values: Array<unknown> = [];
  for (const { name } of await indexedDB.databases()) {
    if (name === undefined) continue;
    const db = await settled(indexedDB.open(name));
    try {
      const stores = Array.from(db.objectStoreNames);
      if (stores.length === 0) continue;
      const read = db.transaction(stores, "readonly");
      for (const store of stores.filter((each) => each !== except))
        values.push(await settled(read.objectStore(store).getAll()));
    } finally {
      db.close();
    }
  }
  return JSON.stringify(values);
}

/** Everything this page wrote anywhere but the object store `except`: storage,
 * databases, address, log. */
async function writtenAnywhere(except?: string): Promise<string> {
  return [
    JSON.stringify({ ...window.sessionStorage }),
    JSON.stringify({ ...window.localStorage }),
    await indexedDbText(except),
    window.location.href,
    JSON.stringify(window.history.state),
    ...logged,
  ].join("\n");
}

async function expectTokenWrittenNowhere(except?: string) {
  const written = await writtenAnywhere(except);
  expect(written).not.toContain(TOKEN);
  expect(written).not.toContain(RETYPED);
}

async function setTurnKey(token = TOKEN) {
  await openConnectionSettings();
  await button("Set a Cloudflare TURN key").click();
  await expect.element(keyIdField()).toHaveFocus();
  await userEvent.fill(keyIdField(), KEY_ID);
  await userEvent.fill(tokenField(), token);
  await button("Done with the Cloudflare TURN key").click();
  await expect.element(page.getByText(turnKeySummary(KEY_ID))).toBeVisible();
}

/** Name a key, with no token unless one is given, and allow a relay other than Cloudflare's, so
 * the run does not mint. */
async function setKeyLeftOut(token = "") {
  await openConnectionSettings();
  await button("Set a Cloudflare TURN key").click();
  await userEvent.fill(keyIdField(), KEY_ID);
  await userEvent.tab();
  await userEvent.tab();
  await expect
    .element(page.getByText("Enter the API token of this TURN key."))
    .toBeInTheDocument();
  if (token !== "") await userEvent.fill(tokenField(), token);
  await button("Set Allowed relays").click();
  await userEvent.fill(
    page.getByRole("textbox", { name: "Allowed relays" }),
    "relay.example.org",
  );
  await button("Done with the Cloudflare TURN key").click();
}

/** Go back `steps` in the browser's history, or forward where negative. */
async function goBack(steps: number) {
  const landed = new Promise<void>((resolve) => {
    window.addEventListener("popstate", () => resolve(), { once: true });
  });
  window.history.go(-steps);
  await landed;
}

/** Pass every invitation's expiry. */
function expireInvitations() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 365 * 24 * 60 * 60 * 1000);
}

async function uploadFile() {
  await userEvent.upload(page.getByLabelText("Your data file"), csvFile());
}

/** Walk the inviting seat to its review step. */
async function openInviterReview() {
  app.render(createElement(InviterScreen));
  await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
  await uploadFile();
  await expect
    .element(page.getByText("clients.csv", { exact: true }))
    .toBeInTheDocument();
  await button("Continue to matching & sharing").click();
  await button("Continue to review & create").click();
  await expect.element(button("Create invitation")).toBeInTheDocument();
}

async function createWithKey() {
  await openInviterReview();
  await setTurnKey();
  await button("Create invitation").click();
  await expect
    .element(heading())
    .toMatchTextContent("Your invitation is ready");
  await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
}

/** Walk the accepting seat to its review step. */
async function openAcceptorReview() {
  window.location.hash = await encodeAcceptToken({ expiresInMs: 3_600_000 });
  app.render(createElement(WebAcceptorScreen));
  await expect
    .element(button("Continue: consent & your file"))
    .toBeInTheDocument();
}

async function acceptToColumns() {
  await button("Continue: consent & your file").click();
  await userEvent.click(page.getByRole("checkbox"));
  await userEvent.fill(page.getByLabelText("Your name"), "Sam Alvarez");
  await uploadFile();
  await button("Accept and continue").click();
  await expect
    .element(page.getByRole("heading", { name: "Confirm your columns" }))
    .toBeInTheDocument();
}

async function acceptWithKey() {
  await openAcceptorReview();
  await setTurnKey();
  await acceptToColumns();
  await button("Start exchange").click();
  await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
}

/** Call the captured run's own acquire under `signal`, returning what it
 * ended with. */
async function acquire(
  index: number,
  signal = new AbortController().signal,
): Promise<unknown> {
  vi.mocked(listenAsInviter).mockRejectedValue(new Error("stopped there"));
  vi.mocked(dialAsAcceptor).mockRejectedValue(new Error("stopped there"));
  return lifecycleCall(index)
    .acquire({
      signal,
      onCloseOutcome: () => undefined,
      onStage: () => undefined,
      onStages: () => undefined,
      onPsiProgress: () => undefined,
      onRunNotice: (notice) => logged.push(notice),
      onExchangePath: () => {},
      onPartnerReached: () => {},
    })
    .catch((error: unknown) => error);
}

/** Run the captured run's acquire and report its failure to the screen. */
async function failRun(index: number, status: number) {
  mint.status = status;
  const error = await acquire(index);
  logged.push(rendered([error]));
  lifecycleCall(index).onError({ category: "exchange", error });
  await expect.element(failureBox()).toBeInTheDocument();
}

/** Complete the captured run with a matched result. */
async function completeRun(index: number) {
  const run = lifecycleCall(index);
  run.onStages(
    stagesFor(
      minimalPreparedExchange({
        linkageTerms: getDefaultLinkageTerms("One-off TURN key"),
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
  await expect
    .element(button("Save as a recurring exchange"))
    .toBeInTheDocument();
}

const saveButton = () => button("Save as a recurring exchange");
const savedWithToken = () => page.getByText(SAVED_WITH_TURN_TOKEN);
const savedWithoutToken = () => page.getByText(SAVED_WITHOUT_TURN_TOKEN);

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

/** Save the completed run as recurring, and find the token beside the saved
 * exchange alone, in the store its own page saves one in. */
async function saveAndSearch() {
  await expect.element(savedWithToken()).toBeInTheDocument();
  await expectTokenWrittenNowhere();
  const saved = await save();
  await expect.element(savedWithToken()).toBeInTheDocument();

  expect(saved.ownRelay?.provider).toEqual({
    provider: "cloudflare",
    keyId: KEY_ID,
  });
  expect(await getManagedTurnProviderToken(saved.id)).toBe(TOKEN);
  const record = runnableManagedExchangeOrRefuse(saved);
  const exported = composeManagedCronExport(record);
  for (const text of [
    serializeManagedExchangeArtifact(encodeManagedExchangeArtifact(record)),
    exported.config.text,
    exported.key.text,
  ])
    expect(text).not.toContain(TOKEN);
  // The search below reads the store the record is in.
  expect(await indexedDbText(MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME)).toContain(
    KEY_ID,
  );
  await expectTokenWrittenNowhere(MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME);
  expect(document.body.innerHTML).not.toContain(TOKEN);
}

describe("an inviter's Cloudflare TURN key", () => {
  test("starts unset, states what it does and where the token goes, and holds the create until both are typed", async () => {
    await openInviterReview();
    await openConnectionSettings();
    await expect
      .element(page.getByText("No Cloudflare TURN key set."))
      .toBeVisible();
    await button("Set a Cloudflare TURN key").click();
    await expect.element(page.getByText(TURN_PROVIDER_INTRO)).toBeVisible();
    expect(TURN_PROVIDER_INTRO).toContain(
      "Cloudflare learns each party's network address.",
    );
    await expect
      .element(tokenField())
      .toHaveAccessibleDescription(TURN_PROVIDER_TOKEN_ONE_OFF);

    await userEvent.fill(keyIdField(), KEY_ID);
    await expect.element(button("Create invitation")).toBeDisabled();
    await expect
      .element(button("Done with the Cloudflare TURN key"))
      .toBeDisabled();
    await userEvent.fill(tokenField(), TOKEN);
    await expect.element(button("Create invitation")).toBeEnabled();

    await button("Done with the Cloudflare TURN key").click();
    await expect.element(page.getByText("No relay urls set.")).toBeVisible();
    await button("Remove Cloudflare TURN key").click();
    await expect.element(button("Set a Cloudflare TURN key")).toHaveFocus();
    await expect.element(page.getByText("No relay set.")).toBeVisible();
    await button("Set a Cloudflare TURN key").click();
    await expect.element(keyIdField()).toHaveValue("");
    await expect.element(tokenField()).toHaveValue("");
  });

  test("mints for the run, offers Allowed relays, and keeps the token out of the invitation and everything the page writes", async () => {
    await openInviterReview();
    await setTurnKey();
    await expect.element(button("Set Allowed relays")).toBeInTheDocument();
    await button("Create invitation").click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));

    await acquire(0);
    expect(mint.sent).toEqual([`Bearer ${TOKEN}`]);
    expect(
      vi.mocked(listenAsInviter).mock.lastCall?.[2]?.relay?.minted,
    ).toMatchObject([{ url: MINTED_URL }]);

    const kept =
      window.sessionStorage.getItem(PENDING_INVITATION_STORAGE_KEY) ?? "";
    expect(kept).toContain(KEY_ID);
    const { encoded } = JSON.parse(kept) as { encoded: string };
    const invitation = JSON.stringify(await decodeInvitation(encoded));
    expect(invitation).not.toContain(TOKEN);
    expect(invitation).not.toContain(KEY_ID);
    expect(document.body.innerHTML).not.toContain(TOKEN);
    await expectTokenWrittenNowhere();
  });

  test("saves the token with the recurring exchange, saying so before and after", async () => {
    await createWithKey();
    await acquire(0);
    await completeRun(0);
    await saveAndSearch();
  });

  test("a refused token is dropped, asked for again beside the retry, and the retry mints with the new one", async () => {
    await createWithKey();
    await failRun(0, 401);

    const alert = failureBox();
    await expect
      .element(alert)
      .toMatchTextContent("Cloudflare refused this exchange's TURN key");
    await expect
      .element(button("Start over with a fresh invitation"))
      .toBeInTheDocument();
    const retype = await failureTokenField();
    await expect.element(retype).toHaveValue("");
    await expect
      .element(retype)
      .toHaveAccessibleDescription(RETRY_TURN_TOKEN_DESCRIPTION);

    await button("Try again").click();
    await expect
      .element(page.getByText("Enter the API token of this TURN key."))
      .toBeInTheDocument();
    expect(lifecycleCalls).toHaveLength(1);

    await userEvent.fill(retype, RETYPED);
    await button("Try again").click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));
    mint.status = 201;
    await acquire(1);
    expect(mint.sent).toEqual([`Bearer ${TOKEN}`, `Bearer ${RETYPED}`]);
    await expectTokenWrittenNowhere();
  });

  test("a refused key on an expired invitation asks for no token", async () => {
    await createWithKey();
    expireInvitations();
    await failRun(0, 401);

    await expect
      .element(button("Start over with a fresh invitation"))
      .toBeInTheDocument();
    expect((await failureTokenField()).query()).toBeNull();
    expect(document.body.textContent).not.toContain("below");
  });

  test("a key the Allowed relays leave out is asked for no token, on the create, the retry, or after a reload", async () => {
    await openInviterReview();
    await setKeyLeftOut();
    await button("Create invitation").click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
    await failRun(0, 201);
    expect((await failureTokenField()).query()).toBeNull();
    await button("Try again").click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));

    app.unmount();
    lifecycleCalls.length = 0;
    app.render(createElement(InviterScreen));
    await expect.element(button("Choose file again")).toBeEnabled();
    expect(tokenField().query()).toBeNull();
    await userEvent.upload(
      page.getByLabelText("Choose clients.csv again"),
      csvFile(),
    );
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
    await failRun(0, 201);
    expect((await failureTokenField()).query()).toBeNull();
    expect(mint.sent).toEqual([]);
  });

  test("starting over after a missing key keeps the key id to correct, with no token", async () => {
    await createWithKey();
    await failRun(0, 404);
    expect(button("Try again").query()).toBeNull();

    await button("Start over with a fresh invitation").click();
    await expect.element(keyIdField()).toHaveValue(KEY_ID);
    await expect.element(tokenField()).toHaveValue("");
    await expect.element(button("Create invitation")).toBeDisabled();
  });
});

describe("a run left while it was still preparing", () => {
  const left = new Error("the run was left");

  test("sends the token nowhere, on the invitation it was created for", async () => {
    await createWithKey();
    expect(await acquire(0, AbortSignal.abort(left))).toBe(left);
    expect(mint.sent).toEqual([]);
  });

  test("sends the token nowhere, on an accepted one", async () => {
    await acceptWithKey();
    expect(await acquire(0, AbortSignal.abort(left))).toBe(left);
    expect(mint.sent).toEqual([]);
  });
});

describe("an invitation waited on again after a reload", () => {
  test("asks for the token of the key it names before the file, and mints with it", async () => {
    await createWithKey();
    app.unmount();
    lifecycleCalls.length = 0;

    app.render(createElement(InviterScreen));
    await expect
      .element(
        page.getByRole("heading", { name: "Your invitation is still open" }),
      )
      .toBeInTheDocument();
    await expect.element(page.getByText(KEY_ID)).toBeInTheDocument();
    await expect.element(tokenField()).toHaveValue("");
    await expect.element(button("Choose file again")).toBeDisabled();

    await userEvent.fill(tokenField(), RETYPED);
    await expect.element(button("Choose file again")).toBeEnabled();
    await userEvent.upload(
      page.getByLabelText("Choose clients.csv again"),
      csvFile(),
    );
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
    await acquire(0);
    expect(mint.sent).toEqual([`Bearer ${RETYPED}`]);
    await expectTokenWrittenNowhere();

    await failRun(0, 401);
    await expect.element(await failureTokenField()).toHaveValue("");
  });
});

test("a token typed at the review is dropped once an older invitation is resumed", async () => {
  await openInviterReview();
  await button("Create invitation").click();
  await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
  app.unmount();
  lifecycleCalls.length = 0;

  await openInviterReview();
  await setTurnKey();
  await goBack(2);
  expect(ownToken.held).toBe(TOKEN);
  await userEvent.upload(
    page.getByLabelText("Choose clients.csv again"),
    csvFile(),
  );
  await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
  await vi.waitFor(() => expect(ownToken.held).toBe(""));
});

describe("an acceptor's Cloudflare TURN key", () => {
  test("holds Continue, saying why, until its token is typed", async () => {
    await openAcceptorReview();
    await openConnectionSettings();
    await button("Set a Cloudflare TURN key").click();
    await userEvent.fill(keyIdField(), KEY_ID);
    await expect
      .element(button("Continue: consent & your file"))
      .toBeDisabled();
    await expect
      .element(page.getByText(TURN_KEY_UNFINISHED_TEXT))
      .toBeInTheDocument();

    await userEvent.fill(tokenField(), TOKEN);
    await expect.element(button("Continue: consent & your file")).toBeEnabled();
  });

  test("says the relay check leaves Cloudflare's relay out", async () => {
    await openAcceptorReview();
    await setOwnRelay({ turn: [OTHER_RELAY] });
    await expect.element(button("Check relays")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(
      CLOUDFLARE_RELAY_NOT_CHECKED,
    );
    await setTurnKey();
    await expect
      .element(page.getByText(CLOUDFLARE_RELAY_NOT_CHECKED))
      .toBeInTheDocument();
  });

  test("mints for the run, saves the token with the recurring exchange, and writes it nowhere else", async () => {
    await acceptWithKey();
    await acquire(0);
    expect(mint.sent).toEqual([`Bearer ${TOKEN}`]);
    expect(JSON.stringify(vi.mocked(dialAsAcceptor).mock.lastCall)).toContain(
      MINTED_URL,
    );
    await expectTokenWrittenNowhere();
    await completeRun(0);
    await saveAndSearch();
  });

  test("a refused token is asked for again beside the retry", async () => {
    await acceptWithKey();
    await failRun(0, 403);
    const retype = await failureTokenField();
    await expect.element(retype).toHaveValue("");
    await userEvent.fill(retype, RETYPED);
    await button("Try again").click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));
    mint.status = 201;
    await acquire(1);
    expect(mint.sent).toEqual([`Bearer ${TOKEN}`, `Bearer ${RETYPED}`]);
    await expectTokenWrittenNowhere();
  });

  test("a deleted key goes back to the Connection settings, where another key is committed and run", async () => {
    await acceptWithKey();
    await failRun(0, 404);
    expect(button("Try again").query()).toBeNull();

    await button(CHANGE_CONNECTION_SETTINGS_LABEL).click();
    await expect.element(keyIdField()).toHaveValue(KEY_ID);
    await expect.element(tokenField()).toHaveValue("");
    const other = "fedcba9876543210fedcba9876543210";
    await userEvent.fill(keyIdField(), other);
    await userEvent.fill(tokenField(), RETYPED);
    await button("Continue: consent & your file").click();
    await button("Accept and continue").click();
    await button("Start exchange").click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));
    mint.status = 201;
    await acquire(1);
    expect(vi.mocked(globalThis.fetch).mock.lastCall?.[0]).toContain(other);
    expect(mint.sent.at(-1)).toBe(`Bearer ${RETYPED}`);
  });

  test("a key Cloudflare issued nothing for can be removed, and the exchange run without it", async () => {
    await acceptWithKey();
    await failRun(0, 500);
    await expect.element(button("Try again")).toBeInTheDocument();

    await button(CHANGE_CONNECTION_SETTINGS_LABEL).click();
    await userEvent.fill(keyIdField(), "");
    await button("Continue: consent & your file").click();
    await button("Accept and continue").click();
    await button("Start exchange").click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));
    await acquire(1);
    expect(mint.sent).toHaveLength(1);
  });

  test.each([401, 404, 500])(
    "a key that yielded nothing (%i) on an expired invitation leaves a fresh invitation alone",
    async (status) => {
      await acceptWithKey();
      expireInvitations();
      await failRun(0, status);

      await expect
        .element(
          page.getByRole("link", {
            name: "Start over with a fresh invitation",
          }),
        )
        .toBeInTheDocument();
      expect((await failureTokenField()).query()).toBeNull();
      expect(document.body.textContent).not.toContain("below");
      expect(document.body.textContent).not.toContain(
        CHANGE_CONNECTION_SETTINGS_LABEL,
      );
      expect(document.body.textContent).not.toMatch(/run the exchange again/i);
    },
  );

  test("a key the Allowed relays leave out is asked for no token, at Continue, Start or the retry", async () => {
    await openAcceptorReview();
    await setKeyLeftOut();
    await acceptToColumns();
    await button("Start exchange").click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
    await failRun(0, 201);
    expect((await failureTokenField()).query()).toBeNull();
    await button("Try again").click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));
    expect(mint.sent).toEqual([]);
  });

  test("leaving the run clears a token retyped beside the retry", async () => {
    await acceptWithKey();
    await failRun(0, 403);
    await expect.element(page.getByText(RETYPE_STEP)).toBeInTheDocument();
    await userEvent.fill(await failureTokenField(), RETYPED);
    await button(CHANGE_CONNECTION_SETTINGS_LABEL).click();
    await expect.element(keyIdField()).toHaveValue(KEY_ID);
    await expect.element(tokenField()).toHaveValue("");
  });

  test("a browser Back from a run under way keeps the token, and the next Start sends it again", async () => {
    await acceptWithKey();
    await acquire(0);
    await goBack(1);
    await button("Start exchange").click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));
    await acquire(1);
    expect(mint.sent).toEqual([`Bearer ${TOKEN}`, `Bearer ${TOKEN}`]);
    await expectTokenWrittenNowhere();
  });

  test("the review step of an ended run does not hold Continue for the token it cleared", async () => {
    await acceptWithKey();
    await failRun(0, 401);
    await goBack(3);
    await expect.element(page.getByText(turnKeySummary(KEY_ID))).toBeVisible();
    await expect.element(button("Continue: consent & your file")).toBeEnabled();
  });

  test("Start after the token was cleared goes back to ask for it rather than run without it", async () => {
    await acceptWithKey();
    await failRun(0, 401);
    await goBack(1);
    await button("Start exchange").click();

    await expect
      .element(page.getByText(TURN_TOKEN_CLEARED_SINCE_CONTINUE))
      .toBeInTheDocument();
    await userEvent.fill(tokenField(), RETYPED);
    await expect.element(button("Continue: consent & your file")).toBeEnabled();
    expect(lifecycleCalls).toHaveLength(1);
  });
});

describe.each([
  { seat: "an inviter's", start: createWithKey },
  { seat: "an acceptor's", start: acceptWithKey },
])("the token of $seat finished run", ({ start }) => {
  async function finish() {
    await start();
    await acquire(0);
    await completeRun(0);
    await expect.element(savedWithToken()).toBeInTheDocument();
  }

  test("is written nowhere where the person leaves without saving", async () => {
    await finish();
    await expectTokenWrittenNowhere();
    app.unmount();
    await expectTokenWrittenNowhere();
    expect(await listManagedExchanges()).toEqual([]);
  });

  test("is dropped by a browser Back, so a later save stores none and says so before and after", async () => {
    await finish();
    await goBack(1);
    await expect.element(saveButton()).not.toBeInTheDocument();
    await goBack(-1);
    await expect.element(saveButton()).toBeInTheDocument();
    await expect.element(savedWithoutToken()).toBeInTheDocument();
    expect(savedWithToken().query()).toBeNull();

    const saved = await save();
    await expect.element(savedWithoutToken()).toBeInTheDocument();
    expect(savedWithToken().query()).toBeNull();
    expect(await getManagedTurnProviderToken(saved.id)).toBeUndefined();
    await expectTokenWrittenNowhere();
  });

  test("is still said to be kept where the person saves it, leaves and returns", async () => {
    await finish();
    const saved = await save();
    await goBack(1);
    await expect.element(savedWithToken()).not.toBeInTheDocument();
    await goBack(-1);
    await expect.element(savedWithToken()).toBeInTheDocument();
    expect(savedWithoutToken().query()).toBeNull();
    expect(await getManagedTurnProviderToken(saved.id)).toBe(TOKEN);
  });

  test.each([
    { failing: MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME, method: "put" },
    { failing: MANAGED_EXCHANGE_STORE_NAME, method: "add" },
  ] as const)(
    "is not left behind by a save that fails writing $failing, and a second try stores it",
    async ({ failing, method }) => {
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
      await expectTokenWrittenNowhere();

      const saved = await save();
      expect(await getManagedTurnProviderToken(saved.id)).toBe(TOKEN);
    },
  );
});

describe("a typed token the saved exchange would not use", () => {
  async function saveSayingNothing() {
    await completeRun(0);
    expect(savedWithToken().query()).toBeNull();
    expect(savedWithoutToken().query()).toBeNull();
    const saved = await save();
    expect(savedWithToken().query()).toBeNull();
    expect(savedWithoutToken().query()).toBeNull();
    expect(saved.ownRelay?.provider?.keyId).toBe(KEY_ID);
    await expectTokenWrittenNowhere();
  }

  test("is not saved from an invitation whose Allowed relays leave Cloudflare out", async () => {
    await openInviterReview();
    await setKeyLeftOut(TOKEN);
    await button("Create invitation").click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
    await saveSayingNothing();
  });

  test("is not saved from an accept whose Allowed relays leave Cloudflare out", async () => {
    await openAcceptorReview();
    await setKeyLeftOut(TOKEN);
    await acceptToColumns();
    await button("Start exchange").click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
    await saveSayingNothing();
  });
});

describe("the token and the SFTP sign-in as a run finishes", () => {
  const dropToken = vi.fn();
  const dropSignedInWith = vi.fn();
  function Finishing(props: {
    finished: boolean;
    rotatedSecret?: string;
    saveOffered?: boolean;
  }) {
    const { finished, rotatedSecret, saveOffered } = props;
    useFinishedRunSecrets(finished, rotatedSecret, {
      turnToken: {
        token: TOKEN,
        dropToken,
        ...(saveOffered !== undefined && { saveOffered }),
      },
      hostedSftp: {
        signedInWith: { password: "example-test-password" },
        dropSignedInWith,
        ...(saveOffered !== undefined && { saveOffered }),
      },
    });
    return createElement("p", null, "rendered");
  }
  const rotatedSecret = "rotated";

  test.each([
    ["kept before it finishes", { finished: false }, false],
    [
      "kept while its screen offers the save",
      { finished: true, rotatedSecret, saveOffered: true },
      false,
    ],
    [
      "dropped where no save is offered",
      { finished: true, rotatedSecret },
      true,
    ],
    [
      "dropped where another step is shown",
      { finished: true, rotatedSecret, saveOffered: false },
      true,
    ],
    [
      "dropped where the run left no secret to save",
      { finished: true, saveOffered: true },
      true,
    ],
  ] as const)("are %s", async (_outcome, props, dropped) => {
    dropToken.mockClear();
    dropSignedInWith.mockClear();
    app.render(createElement(Finishing, props));
    await expect.element(page.getByText("rendered")).toBeInTheDocument();
    await flushPendingUpdates();
    expect(dropToken.mock.calls.length > 0).toBe(dropped);
    expect(dropSignedInWith.mock.calls.length > 0).toBe(dropped);
  });
});
