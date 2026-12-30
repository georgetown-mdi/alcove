import { expect, onTestFinished, vi } from "vitest";
import { page } from "vitest/browser";

import { createElement } from "react";

import { RecoveredExchangePanel } from "@console/RecoveredExchangePanel";
import { readAttachment } from "@psi/jobClient/consoleJobAttachment";

import { failureArea, failureBox } from "./failureArea";
import { alertStatus } from "./alertStatus";
import { expectConsole } from "./expectedConsole";

import type { AppMount } from "./renderApp";

/** The part of a screen's job API stub the steps below read and drive. */
interface ReattachedJobApi {
  captured: ReadonlyArray<{ url: string; method: string; body?: unknown }>;
  emitEvent: (event: object) => void;
  closeEvents: () => void;
}

const START_PAGE_LINK = "Go to start page";
const START_OWN = "Discard this run and start the one you set up here";
const START_AFTER_GONE = "Start the exchange you set up here";
const RUN_GONE_TEXT =
  "It was discarded, or the console restarted. It may have sent your data " +
  "to your partner, so check with them before you run it again.";

const requested = (api: ReattachedJobApi, url: string, method = "GET") =>
  api.captured.filter((r) => r.url === url && r.method === method);

/** The run a busy create is answered 409 for. `events` fails the first request
 * for its event stream: `lost`, with no answer, or `gone`, with a 404, after
 * which nothing holds the console. */
export interface ConflictingRun {
  jobId: string;
  status?: string;
  events?: "lost" | "gone";
}

/** Whether the run `conflict` names still holds the console: a start is
 * answered 409 until it is discarded, or gone. */
export function conflictHeld(
  conflict: ConflictingRun | undefined,
  captured: ReadonlyArray<{ url: string; method: string }>,
): conflict is ConflictingRun {
  return (
    conflict !== undefined &&
    !captured.some(
      (r) =>
        (r.method === "DELETE" && r.url === `/api/jobs/${conflict.jobId}`) ||
        (conflict.events === "gone" &&
          r.url === `/api/jobs/${conflict.jobId}/events`),
    )
  );
}

/** What the first request for the run's event stream meets where `conflict`
 * fails it, and undefined for every other request. */
export function failedEvents(
  conflict: ConflictingRun,
  url: string,
  captured: ReadonlyArray<{ url: string }>,
): Promise<Response> | undefined {
  if (
    conflict.events === undefined ||
    url !== `/api/jobs/${conflict.jobId}/events` ||
    captured.filter((r) => r.url === url).length > 1
  )
    return undefined;
  return conflict.events === "gone"
    ? Promise.resolve(new Response(null, { status: 404 }))
    : Promise.reject(new TypeError("Failed to fetch"));
}

/**
 * Fail `job-live`, the run a screen whose start answered 409 re-attached to,
 * with `event`, and assert the screen's whole account of it: the fixed text
 * and `controls`, with nothing of what the run said. In place of an event,
 * `lost` or `gone` says how the stub has failed the run's event stream.
 */
async function failReattachedRun(
  app: AppMount,
  api: ReattachedJobApi,
  event: { category: string; message: string } | "lost" | "gone",
  controls: ReadonlyArray<string>,
): Promise<void> {
  await vi.waitFor(() =>
    expect(requested(api, "/api/jobs/job-live/events")).toHaveLength(1),
  );
  if (typeof event === "object") {
    api.emitEvent({ v: 1, type: "error", ...event });
    api.closeEvents();
  }
  await expect
    .element(await failureArea())
    .toHaveTextContent(
      (event === "gone"
        ? "The console no longer has that exchange" + RUN_GONE_TEXT
        : event === "lost"
          ? "This page lost its connection to that exchange" +
            "It may still be running. The start page shows where it stands."
          : "That exchange has stopped" +
            "The start page shows why, and what to do next.") +
        controls.join(""),
    );
  expect(alertStatus(failureBox().element())).toBe("error");
  await expect
    .element(page.getByRole("heading", { level: 1 }))
    .toHaveTextContent("This console already held another exchange");
  expect(
    [...app.container.querySelectorAll("main button, main a[href]")].map(
      (control) => control.textContent,
    ),
  ).toEqual(controls);
  if (controls.includes(START_PAGE_LINK))
    await expect
      .element(page.getByRole("link", { name: START_PAGE_LINK }))
      .toHaveAttribute("href", "/");
}

/** The screen's own exchange started as `job-7`, with the request the screen
 * first made. */
async function expectOwnExchangeStarted(api: ReattachedJobApi): Promise<void> {
  await vi.waitFor(() =>
    expect(requested(api, "/api/jobs/job-7/events")).toHaveLength(1),
  );
  const starts = requested(api, "/api/jobs", "POST");
  expect(starts).toHaveLength(2);
  expect(starts[1].body).toEqual(starts[0].body);
}

/**
 * The re-attached run failed: its discard starts the exchange set up on the
 * screen, with the request the screen first made. The stub answers the start
 * after the discard with `job-7`.
 */
export async function expectReattachedRunDiscardedForOwnExchange(
  app: AppMount,
  api: ReattachedJobApi,
): Promise<void> {
  await failReattachedRun(
    app,
    api,
    { category: "security", message: "the key exchange failed" },
    [START_PAGE_LINK, START_OWN],
  );
  await page.getByRole("button", { name: START_OWN }).click();
  await expectOwnExchangeStarted(api);
  expect(requested(api, "/api/jobs/job-live", "DELETE")).toHaveLength(1);
}

/**
 * The console no longer has the re-attached run: the screen says that the run
 * may have sent data, offers its own exchange alone, and starting it deletes
 * nothing.
 */
export async function expectGoneRunLeavesOwnExchange(
  app: AppMount,
  api: ReattachedJobApi,
): Promise<void> {
  await failReattachedRun(app, api, "gone", [START_AFTER_GONE]);
  await page.getByRole("button", { name: START_AFTER_GONE }).click();
  await expectOwnExchangeStarted(api);
  expect(api.captured.filter((r) => r.method === "DELETE")).toEqual([]);
}

/** Failures the start page words after the operator leaves the screen for it.
 * A completed run has no discard on the screen. */
export const LEFT_FOR_START_PAGE = [
  {
    failure: "terms that differ from the partner's",
    event: {
      category: "config",
      message: "the terms changed",
      termsChange: {
        proposalWritten: true,
        received: { added: ["enrollment_date"], removed: [] },
        otherTerms: [],
      },
    },
    controls: [START_PAGE_LINK, START_OWN],
    advice: [/One of you applies the other's terms/, /enrollment_date/],
  },
  {
    failure: "an output it could not write after completing",
    event: { category: "output", message: "a local write failed" },
    controls: [START_PAGE_LINK],
    advice: ["Results unavailable", /do not run this exchange again/],
  },
] as const;

/**
 * The re-attached run failed and the operator leaves the screen by its link:
 * the run stays on the console, and the start page finds it and words it.
 */
export async function expectReattachedRunLeftForStartPage(
  app: AppMount,
  api: ReattachedJobApi,
  { event, controls, advice }: (typeof LEFT_FOR_START_PAGE)[number],
): Promise<void> {
  await failReattachedRun(app, api, event, controls);

  app.unmount();
  app.render(createElement(RecoveredExchangePanel));
  await vi.waitFor(() =>
    expect(requested(api, "/api/jobs/job-live/events")).toHaveLength(2),
  );
  api.emitEvent({ v: 1, type: "error", ...event });
  api.closeEvents();
  for (const text of advice)
    await expect.element(page.getByText(text)).toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "Discard" }))
    .toBeInTheDocument();
  expect(requested(api, "/api/jobs/job-live", "DELETE")).toHaveLength(0);
  expect(requested(api, "/api/jobs/job-live/cancel", "POST")).toHaveLength(0);
}

/** Fail every request for the event stream of `job-7`, the run the screen
 * starts itself, over the screen's own job API stub. */
export function loseOwnRunEvents(): void {
  expectConsole("error", "TypeError: Failed to fetch");
  const answer = window.fetch.bind(window);
  vi.stubGlobal(
    "fetch",
    (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
      String(input) === "/api/jobs/job-7/events"
        ? Promise.reject(new TypeError("Failed to fetch"))
        : answer(input, init),
  );
}

/**
 * The page lost the events of the run it started ({@link loseOwnRunEvents}):
 * the screen, headed `heading`, says that the run may still be going, offers
 * the start page alone, and has the console stop or discard nothing.
 */
export async function expectOwnRunLost(
  api: Pick<ReattachedJobApi, "captured">,
  heading: string,
): Promise<void> {
  const failure = await failureArea();
  await expect
    .element(failure)
    .toHaveTextContent(
      "This page lost its connection to this exchange" +
        "It may still be running. The start page shows where it stands." +
        START_PAGE_LINK,
    );
  await expect
    .element(page.getByRole("heading", { level: 1 }))
    .toHaveTextContent(heading);
  expect(
    [...failure.element().querySelectorAll("button, a")].map((control) =>
      control.getAttribute("href"),
    ),
  ).toEqual(["/"]);
  await expect
    .element(page.getByText("signed receipt"))
    .not.toBeInTheDocument();
  expect(
    api.captured.filter(
      ({ url, method }) => method === "DELETE" || url.endsWith("/cancel"),
    ),
  ).toEqual([]);
}

/** Move the page's clock on a year, past the end of any invitation. */
export function lapseInvitation(): void {
  onTestFinished(() => void vi.useRealTimers());
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 365 * 24 * 60 * 60 * 1000);
}

/** Answer as a console restarted under `job-7`, the run the screen starts
 * itself, over the screen's own job API stub: 404 for the run until the screen
 * starts another, but for the folder it left, unless `folderLeft` is false. A
 * DELETE goes to that stub, which records it. With `invitationLapses`, a year
 * passes before the console answers for the run's events. */
export function forgetOwnRun({
  folderLeft = true,
  invitationLapses = false,
} = {}): void {
  expectConsole("error", /^JobApiRequestError: .*404/);
  if (invitationLapses) onTestFinished(() => void vi.useRealTimers());
  const answer = window.fetch.bind(window);
  let starts = 0;
  vi.stubGlobal(
    "fetch",
    (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (url === "/api/jobs" && init?.method === "POST") starts += 1;
      if (
        starts >= 2 ||
        init?.method === "DELETE" ||
        !url.startsWith("/api/jobs/job-7")
      )
        return answer(input, init);
      if (invitationLapses && url === "/api/jobs/job-7/events") {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(Date.now() + 365 * 24 * 60 * 60 * 1000);
      }
      return Promise.resolve(
        folderLeft && url === "/api/jobs/job-7/folder"
          ? new Response(
              JSON.stringify({
                live: false,
                results: false,
                record: true,
                sharedSecret: false,
                receipt: false,
                log: true,
                input: false,
              }),
              { headers: { "Content-Type": "application/json" } },
            )
          : new Response(null, { status: 404 }),
      );
    },
  );
}

/**
 * The console no longer has the run the screen started ({@link forgetOwnRun}):
 * the screen says so and that data may have been sent, names the folder the
 * run left, since another run leaves the start page nothing to find it by, and
 * offers the start page and then `wayOn` alone.
 */
async function expectGoneAlert(
  folderLeft: boolean,
  wayOn: string,
): Promise<void> {
  await expect
    .element(await failureArea())
    .toHaveTextContent(
      "The console no longer has this exchange" +
        RUN_GONE_TEXT +
        (folderLeft
          ? "Its files are still in the folder job-7 in the console's " +
            "working directory."
          : "The start page shows any files it left.") +
        START_PAGE_LINK +
        wayOn,
    );
  await expect
    .element(page.getByRole("link", { name: START_PAGE_LINK }))
    .toHaveAttribute("href", "/");
}

/** The run the screen started is gone ({@link expectGoneAlert}), and trying it
 * again asks nothing first and deletes nothing. */
export async function expectOwnRunGone(
  api: ReattachedJobApi,
  { folderLeft = true } = {},
): Promise<void> {
  await expectGoneAlert(folderLeft, "Try again");
  const retry = page.getByRole("button", { name: "Try again" });
  await expect.element(retry).not.toHaveAttribute("data-asks-first");
  await retry.click();
  await expectOwnExchangeStarted(api);
  expect(api.captured.filter((r) => r.method === "DELETE")).toEqual([]);
}

/**
 * The run the screen started is gone ({@link expectGoneAlert}) and its
 * invitation has lapsed: starting over, offered in place of trying again as
 * `role` with `note` before it, asks nothing first, deletes nothing, and leaves
 * the start page its record of the run.
 */
export async function expectGoneRunStartedOver(
  api: Pick<ReattachedJobApi, "captured">,
  { role, note = "" }: { role: "button" | "link"; note?: string },
): Promise<void> {
  const label = "Start over with a fresh invitation";
  await expectGoneAlert(true, note + label);
  const startOver = page.getByRole(role, { name: label });
  await expect.element(startOver).not.toHaveAttribute("data-asks-first");
  // The stubbed router's Link is a plain anchor, which would leave the test.
  window.addEventListener("click", (event) => event.preventDefault(), {
    capture: true,
    once: true,
  });
  await startOver.click();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(api.captured.filter((r) => r.method === "DELETE")).toEqual([]);
  expect(readAttachment()?.jobId).toBe("job-7");
}

/**
 * The re-attached run's event stream was lost with the run still going: the
 * screen offers no discard, and the start page shows the run as running.
 */
export async function expectLostRunLeftForStartPage(
  app: AppMount,
  api: ReattachedJobApi,
): Promise<void> {
  await failReattachedRun(app, api, "lost", [START_PAGE_LINK]);

  app.unmount();
  app.render(createElement(RecoveredExchangePanel));
  await expect
    .element(
      page.getByRole("heading", {
        level: 2,
        name: "An exchange started from this console is still running",
      }),
    )
    .toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "Stop this exchange" }))
    .toBeInTheDocument();
  expect(requested(api, "/api/jobs/job-live", "DELETE")).toHaveLength(0);
}
