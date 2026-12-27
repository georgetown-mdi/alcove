/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

// Load Mantine's stylesheet so components render with their real geometry.
import "@mantine/core/styles.css";

import {
  CHANGE_CONNECTION_SETTINGS_LABEL,
  NO_DIRECT_CONNECTION_TITLE,
} from "@exchange/webFailureRemedy";
import {
  recordRelaysLeftOut,
  withPeerRelaysLeftOut,
} from "@psi/transport/iceGathering";
import { WebAcceptorScreen as AcceptorScreen } from "@exchange/WebAcceptorScreen";
import { DEFAULT_RELAY_SWITCH_HELP } from "@exchange/ExchangeConnectionSettings";
import { DEFAULT_RELAY_SWITCH_LABEL } from "@psi/transport/defaultRelaySwitch";
import { dialAsAcceptor } from "@psi/transport/rendezvous";
import { markFailureCause } from "@alcove/failure-causes/failureCause";

import { createAppMount } from "./renderApp";
import { encodeAcceptToken } from "./acceptFixtures";

import { lifecycleCall, lifecycleCalls } from "./moduleMocks";

import type { DefaultRelayBuild } from "@utils/clientConfig";

// The acceptor's run that found no direct connection, tried again with this
// site's relay server turned on in its failure alert. Each run is recorded
// rather than run; its own acquire is called to reach the dial.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

vi.mock("@psi/exchangeLifecycle", async (importOriginal) =>
  (await import("./moduleMocks")).exchangeLifecycleMock(importOriginal),
);

const relayBuild = vi.hoisted(() => ({
  current: undefined as DefaultRelayBuild | undefined,
}));
vi.mock("@utils/clientConfig", async (importOriginal) => {
  const real = await (
    await import("../utils/clientConfigMock")
  ).clientConfigMock(importOriginal);
  return {
    ...real,
    defaultRelayBuild: () => relayBuild.current ?? real.defaultRelayBuild(),
  };
});

const SITE_TURN = "turns:relay.site.example:443?transport=tcp";
const SITE_REGISTRAR = "https://registrar.site.example";
const CSV =
  "client_id,first_name,last_name,dob\n" +
  "1,Ann,Lee,01/02/1990\n2,Bo,Ray,03/04/1985\n";

const app = createAppMount();

beforeEach(() => {
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(SITE_REGISTRAR)
      ? Promise.resolve(
          Response.json({ maxAgeDays: null, lapsesAt: null }, { status: 200 }),
        )
      : realFetch(input, init);
  });
  vi.mocked(dialAsAcceptor).mockRejectedValue(new Error("stopped there"));
});

afterEach(() => {
  app.unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.mocked(dialAsAcceptor).mockReset();
  lifecycleCalls.length = 0;
  relayBuild.current = undefined;
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.location.hash = "";
});

const button = (name: string) =>
  page.getByRole("button", { name, exact: true });
const relaySwitch = () =>
  page.getByRole("switch", { name: DEFAULT_RELAY_SWITCH_LABEL });

function offerSiteRelay() {
  relayBuild.current = {
    kind: "opt-in",
    relay: { turnUrl: SITE_TURN, registrarUrl: SITE_REGISTRAR },
  };
}

/** Accept an invitation and start its run. */
async function startExchange() {
  window.location.hash = await encodeAcceptToken({ expiresInMs: 3_600_000 });
  app.render(createElement(AcceptorScreen));
  await button("Continue: consent & your file").click();
  await userEvent.click(page.getByRole("checkbox"));
  await userEvent.fill(page.getByLabelText("Your name"), "Sam Alvarez");
  await userEvent.upload(
    page.elementLocator(
      document.querySelector('input[type="file"]') as HTMLElement,
    ),
    new File([CSV], "clients.csv", { type: "text/csv" }),
  );
  await button("Accept and continue").click();
  await button("Start exchange").click();
  await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
}

/** Call the captured run's own acquire, returning the rows it prepared and
 * what it dialed with. */
async function dialOf(index: number) {
  await lifecycleCall(index)
    .acquire({
      signal: new AbortController().signal,
      onCloseOutcome: () => undefined,
      onStage: () => undefined,
      onStages: () => undefined,
      onPsiProgress: () => undefined,
      onRunNotice: () => undefined,
      onExchangePath: () => {},
      onPartnerReached: () => {},
    })
    .catch(() => undefined);
  const dial = vi.mocked(dialAsAcceptor).mock.lastCall;
  if (dial === undefined) throw new Error("the run did not dial");
  const [sharedSecret, endpoint, options] = dial;
  return { sharedSecret, endpoint, options };
}

/** End the captured run as one whose networks let no direct connection open. */
async function failWithNoPath(index: number, defaultRelayOff: boolean) {
  const peer = {};
  recordRelaysLeftOut(peer, [], defaultRelayOff);
  const error = markFailureCause(
    withPeerRelaysLeftOut(
      peer,
      Object.assign(new Error("Negotiation of connection failed."), {
        type: "negotiation-failed",
      }),
    ),
    { kind: "no-direct-connection", relay: "none" },
  );
  lifecycleCall(index).onError({ category: "exchange", error });
  await expect
    .element(page.getByText(NO_DIRECT_CONNECTION_TITLE))
    .toBeInTheDocument();
}

function stored(): string {
  return JSON.stringify([
    { ...window.sessionStorage },
    { ...window.localStorage },
  ]);
}

describe("an acceptor's run that found no direct connection", () => {
  test("runs again with the site's relay turned on in the alert, on the same invitation, with nothing asked again or stored", async () => {
    offerSiteRelay();
    await startExchange();
    const first = await dialOf(0);
    expect(first.options?.defaultRelayOff).toBe(true);
    expect(JSON.stringify(first.options)).not.toContain(SITE_TURN);
    await failWithNoPath(0, true);

    await expect.element(relaySwitch()).not.toBeChecked();
    await expect
      .element(page.getByText("accept that one instead"))
      .toBeVisible();
    await expect
      .element(page.getByText(DEFAULT_RELAY_SWITCH_HELP))
      .toBeVisible();
    const before = stored();
    await userEvent.click(relaySwitch());
    expect(lifecycleCalls).toHaveLength(1);
    await button("Try again").click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));

    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange in progress");
    expect(stored()).toBe(before);
    const second = await dialOf(1);
    expect(second.sharedSecret).toBe(first.sharedSecret);
    expect(second.endpoint).toEqual(first.endpoint);
    expect(second.options?.defaultRelayOff).toBeUndefined();
    expect(JSON.stringify(second.options)).toContain(SITE_TURN);
  });

  test("runs again without the relay while its switch is left off", async () => {
    offerSiteRelay();
    await startExchange();
    await failWithNoPath(0, true);
    await button("Try again").click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));
    const second = await dialOf(1);
    expect(second.options?.defaultRelayOff).toBe(true);
    expect(JSON.stringify(second.options)).not.toContain(SITE_TURN);
  });

  test("starts the switch off again after another failure of a run that left the relay off", async () => {
    offerSiteRelay();
    await startExchange();
    await failWithNoPath(0, true);
    await userEvent.click(relaySwitch());
    lifecycleCall(0).onError({
      category: "exchange",
      error: new Error("dropped"),
    });
    await failWithNoPath(0, true);
    await expect.element(relaySwitch()).not.toBeChecked();
  });

  test("offers neither the switch nor the retry once the invitation has expired", async () => {
    offerSiteRelay();
    await startExchange();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 365 * 24 * 60 * 60 * 1000);
    await failWithNoPath(0, true);
    await expect
      .element(
        page.getByRole("link", { name: "Start over with a fresh invitation" }),
      )
      .toBeInTheDocument();
    expect(relaySwitch().query()).toBeNull();
    expect(button("Try again").query()).toBeNull();
    expect(document.body.textContent).not.toContain("ask your partner to");
  });

  test.each([true, false])(
    "a click on a retry the page still shows starts no run once the invitation has expired, with the relay turned on: %s",
    async (turnedOn) => {
      offerSiteRelay();
      await startExchange();
      await failWithNoPath(0, true);
      if (turnedOn) await userEvent.click(relaySwitch());
      const retry = button("Try again").element() as HTMLButtonElement;
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 365 * 24 * 60 * 60 * 1000);
      // Clicked in this same task: any re-render past the expiry removes it.
      retry.click();
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(lifecycleCalls).toHaveLength(1);
    },
  );

  test("on a site with no relay to switch on, goes back to the Connection settings with the name and file kept", async () => {
    await startExchange();
    await failWithNoPath(0, false);
    expect(relaySwitch().query()).toBeNull();
    await button(CHANGE_CONNECTION_SETTINGS_LABEL).click();
    await expect.element(button("Set a relay")).toBeInTheDocument();
    await button("Continue: consent & your file").click();
    await expect
      .element(page.getByLabelText("Your name"))
      .toHaveValue("Sam Alvarez");
    await button("Accept and continue").click();
    await button("Start exchange").click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));
  });
});
