/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

// Load Mantine's stylesheet so components render with their real geometry.
import "@mantine/core/styles.css";

import {
  APPLY_TERMS_LABEL,
  REVIEW_APPLIED_TERMS_LABEL,
} from "@console/termsChangeRecoveryModel";
import {
  DISCARD_CONFIRM_BODY,
  EXCHANGE_FILES_KEPT_STEP,
} from "@console/RecoveredExchangePanel";
import {
  PENDING_RECORD_CONFIRM_BODY,
  UNTAKEN_RECORD_CONFIRM_BODY,
} from "@exchange/RunSurface";
import { ConsoleInviterScreen } from "@console/ConsoleInviterScreen";
import { DISCARD_KEEPS_EXCHANGE_FILES } from "@exchange/discardFolder";
import { FINISHING_RECORD_TEXT } from "@exchange/exchangeRun";
import { PARTNER_CERTIFICATE_REFUSAL_MESSAGES } from "@alcove/exchange/signingChecks";
import { TRUST_PRESENTED_FINGERPRINT_LABEL } from "@console/partnerCertificateRefusal";
import { dateTimeLabel } from "@psi/formatting";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { expectAnswerFocused } from "./failureArea";
import { expectConsole } from "./expectedConsole";
import { listenForStatus } from "./spokenStatus";

import type { JobHandoff } from "@alcove/console-job-api/jobHandoff";
import type { PartnerCertificateTrustEnding } from "@psi/jobClient/partnerCertificateTrustClient";
import type { RunConfiguration } from "@alcove/console-job-api/runConfiguration";

// The exchange screens touch the router boundary.
vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

// This suite exercises the CONSOLE build, where the recovery panel mounts.
vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../utils/clientConfigMock")).consoleClientConfigMock(
    importOriginal,
  ),
);

// The console disables the browser transport; nothing here drives it.
vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

const ATTACHMENT_KEY = "alcove-console-last-job";

interface CapturedRequest {
  url: string;
  method: string;
}

interface RecoveryStubOptions {
  jobId?: string;
  status?: string;
  /** A non-2xx code for the job's status GET (e.g. 404 for a deleted/orphaned id). */
  statusCode?: number;
  /** A non-2xx code for the inputs listing (404 = API disabled). */
  inputsStatus?: number;
  /** Whether `GET /api/jobs/slot` reports the single slot occupied by `jobId` --
   * the signal the recovery panel probes when this browser holds no attachment. */
  slotOccupied?: boolean;
  /** The recurring-run hand-off body served for this job's `GET /handoff`; absent
   * leaves that route 404, keeping the graduation disclosure intrinsically gated
   * away (the way every existing recovery test sees no affordance). */
  handoff?: object;
  /** The exchange record the job's status route reports. Absent leaves the body
   * reporting `recordAvailable: false`, which is what a run that owes no record
   * answers. */
  record?: {
    createdAt: string;
    outcome: string;
    certificateMismatchObserved?: boolean;
  };
  /** Whether the status route reports the record `not-settled`: the run's
   * terminal event has arrived and its child has not exited. */
  recordNotSettled?: boolean;
  /** The body `GET /api/jobs/:id/folder` answers with; absent leaves it 404, a
   * job with no folder on disk. */
  folder?: object;
  /** What the status body states of the run's `alcove.yaml` and side. */
  configuration?: RunConfiguration;
  /** How the run's event stream fails: `lost` answers no request, `drops`
   * closes every connection with no terminal event, and `gone` answers 404. */
  events?: "lost" | "drops" | "gone";
  /** The answer to a trust of the presented fingerprint; absent, `trusted`. */
  trustAnswer?: PartnerCertificateTrustEnding;
  /** The status an apply of the partner's terms answers; absent, `applied`. */
  applyAnswer?: string;
  /** The code every cancel of the job answers with; absent, the cancel ends
   * the job and answers 200. */
  cancelStatus?: number;
  /** The code the job's DELETE answers with; absent answers 204. */
  deleteStatus?: number;
  /** The `GET /api/jobs/config/values` body; absent leaves that route 404. */
  configShow?: object;
}

/** A folder body holding a result and a shared secret. */
function folderBody(live: boolean): object {
  return {
    live,
    results: true,
    record: false,
    terms: false,
    sharedSecret: true,
    receipt: false,
    log: false,
    input: false,
  };
}

/** A valid recurring-run hand-off body: enough for the finished render's collapsed
 * graduation disclosure to resolve and reveal its schedule snippets. */
/** The name the console's CLI gives a run's result inside the job folder. */
const CONSOLE_RESULT_NAME = "alcove-results-2026-07-08T14-32-00-000Z.csv";

const RECOVERY_HANDOFF = {
  mode: "exchange",
  channel: "sftp",
  usedKeyFile: true,
  credentialPasted: false,
  usedSigningIdentity: false,
  bindPaths: [],
  template: {
    kind: "workingFolder",
    argv: ["alcove", "exchange", "input.csv", "./"],
  },
} satisfies JobHandoff;

/** The same-origin job API stubbed at the global fetch boundary, tailored to the
 * recovery panel: the inputs/sftp/rendezvous the idle screen reads, plus the
 * status / events / cancel / delete routes the panel drives for one job id. */
function stubRecoveryApi(options: RecoveryStubOptions = {}): {
  captured: Array<CapturedRequest>;
  emit: (event: object) => void;
  close: () => void;
  /** Cut the event stream and answer the reconnection 404, as a console that
   * no longer has the job does. */
  forget: () => void;
} {
  const captured: Array<CapturedRequest> = [];
  const jobId = options.jobId ?? "job-live";
  let jobStatus = options.status ?? "running";
  let forgotten = false;
  let sse: ReadableStreamDefaultController<Uint8Array> | undefined;
  const encoder = new TextEncoder();
  const realFetch = window.fetch.bind(window);
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  vi.stubGlobal(
    "fetch",
    (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (!url.startsWith("/api/jobs")) return realFetch(input, init);
      const method = init?.method ?? "GET";
      captured.push({ url, method });
      if (url === "/api/jobs/inputs")
        return Promise.resolve(
          options.inputsStatus !== undefined
            ? new Response(null, { status: options.inputsStatus })
            : json({ configured: true, files: [] }),
        );
      if (url === "/api/jobs/config/values" && options.configShow !== undefined)
        return Promise.resolve(json(options.configShow));
      if (url === "/api/jobs/sftp")
        return Promise.resolve(json({ configured: false }));
      if (url === "/api/jobs/rendezvous")
        return Promise.resolve(json({ configured: false }));
      if (url === "/api/jobs/slot")
        return Promise.resolve(
          json(
            options.slotOccupied === true
              ? { occupied: true, id: jobId }
              : { occupied: false },
          ),
        );
      if (url === `/api/jobs/${jobId}`) {
        if (method === "DELETE")
          return Promise.resolve(
            new Response(null, { status: options.deleteStatus ?? 204 }),
          );
        if (options.statusCode !== undefined)
          return Promise.resolve(
            new Response(null, { status: options.statusCode }),
          );
        return Promise.resolve(
          json({
            status: jobStatus,
            ...options.configuration,
            ...(options.record !== undefined
              ? {
                  recordAvailable: true,
                  recordCreatedAt: options.record.createdAt,
                  recordOutcome: options.record.outcome,
                  recordCertificateMismatchObserved:
                    options.record.certificateMismatchObserved ?? false,
                }
              : options.recordNotSettled === true
                ? {
                    recordAvailable: false,
                    recordUnavailableReason: "not-settled",
                  }
                : { recordAvailable: false }),
          }),
        );
      }
      if (url === `/api/jobs/${jobId}/apply-terms`)
        return Promise.resolve(
          json({ status: options.applyAnswer ?? "applied" }),
        );
      if (url === `/api/jobs/${jobId}/trust-partner-certificate`)
        return Promise.resolve(
          json({ status: options.trustAnswer ?? "trusted" }),
        );
      if (url === `/api/jobs/${jobId}/folder`)
        return Promise.resolve(
          options.folder !== undefined
            ? json(options.folder)
            : new Response(null, { status: 404 }),
        );
      if (url === `/api/jobs/${jobId}/handoff`)
        return Promise.resolve(
          options.handoff !== undefined
            ? json(options.handoff)
            : new Response(null, { status: 404 }),
        );
      if (url === `/api/jobs/${jobId}/cancel`) {
        // A graceful cancel drives the job to terminal, which the discard poll
        // then observes before deleting.
        if (options.cancelStatus !== undefined)
          return Promise.resolve(
            new Response(null, { status: options.cancelStatus }),
          );
        jobStatus = "cancelled";
        return Promise.resolve(new Response(null, { status: 200 }));
      }
      if (url === `/api/jobs/${jobId}/events` && options.events === "lost")
        return Promise.reject(new TypeError("Failed to fetch"));
      const events = forgotten ? "gone" : options.events;
      if (url === `/api/jobs/${jobId}/events` && events !== undefined)
        return Promise.resolve(
          new Response(events === "gone" ? null : "", {
            status: events === "gone" ? 404 : 200,
          }),
        );
      if (url === `/api/jobs/${jobId}/events`)
        return Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                sse = controller;
              },
            }),
            { status: 200, headers: { "Content-Type": "text/event-stream" } },
          ),
        );
      return Promise.resolve(new Response(null, { status: 404 }));
    },
  );

  return {
    captured,
    emit: (event) =>
      sse?.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)),
    close: () => sse?.close(),
    forget: () => {
      forgotten = true;
      sse?.close();
    },
  };
}

function persistAttachment(
  jobId: string,
  seat: "inviter" | "acceptor" = "inviter",
  channel = "sftp",
): void {
  window.localStorage.setItem(
    ATTACHMENT_KEY,
    JSON.stringify({ v: 1, jobId, seat, channel }),
  );
}

const app = createAppMount();

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe("console inputs disabled state", () => {
  test("a 404 on the inputs listing shows the API-disabled picker state", async () => {
    stubRecoveryApi({ inputsStatus: 404 });
    app.render(createElement(ConsoleInviterScreen));
    // The distinct informational state, not the red transient fault: its title,
    // and the start command naming the variable that mounts the folder.
    await expect
      .element(
        page.getByText("This console was started without a folder", {
          exact: true,
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText("JOB_DATA_ROOT", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("link", {
          name: "Running the container (opens in a new tab)",
        }),
      )
      .toHaveAttribute(
        "href",
        "https://alcoveproject.org/docs/CONSOLE#running-the-container",
      );
    // The transient red fault must not be what shows for an intentional 404. The
    // ServerFilePicker notice title is the anchor: it belongs to the error branch
    // alone, where a fragment of the body would have to match a longer sentence.
    expect(
      page.getByText("Could not list your folder", { exact: true }).query(),
    ).toBeNull();
    // Nothing to recover, so no recovery panel.
    await vi.waitFor(() =>
      expect(
        page
          .getByText("An exchange started from this console", { exact: false })
          .query(),
      ).toBeNull(),
    );
  });
});

describe("console strand recovery panel", () => {
  test("renders for a live persisted id and discards it (cancel + DELETE) after a confirm, clearing the record", async () => {
    persistAttachment("job-live");
    const api = stubRecoveryApi({
      jobId: "job-live",
      status: "running",
      folder: folderBody(true),
    });
    app.render(createElement(ConsoleInviterScreen));

    await expect
      .element(
        page.getByText(
          "An exchange started from this console is still running",
        ),
      )
      .toBeInTheDocument();

    // Discard is irreversible and removes console-only data, so it confirms
    // first: the first click only opens the modal -- nothing is deleted yet.
    await page.getByRole("button", { name: "Discard" }).click();
    await expect
      .element(page.getByText("This cannot be undone", { exact: false }))
      .toBeInTheDocument();
    // The confirm names the folder's files, the shared secret included.
    await expect
      .element(
        page.getByRole("dialog").getByText(".alcove.key", { exact: true }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("dialog").getByText("alcove-results-<time>.csv"))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("dialog").getByText(DISCARD_KEEPS_EXCHANGE_FILES))
      .toBeInTheDocument();
    await expect
      .poll(() =>
        page.getByRole("dialog").element().contains(document.activeElement),
      )
      .toBe(true);
    const read = document.activeElement?.textContent;
    expect(read).toContain("This cannot be undone");
    expect(read?.endsWith(DISCARD_KEEPS_EXCHANGE_FILES)).toBe(true);
    expect(
      api.captured.some(
        (r) => r.url === "/api/jobs/job-live" && r.method === "DELETE",
      ),
    ).toBe(false);

    // Confirm the discard: the modal's own Discard, scoped to the dialog so the
    // panel's Discard behind the overlay is never the target. A running job is
    // cancelled first, then DELETEd -- the one disk-remover.
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Discard" })
      .click();
    await vi.waitFor(() => {
      expect(
        api.captured.some((r) => r.url === "/api/jobs/job-live/cancel"),
      ).toBe(true);
      expect(
        api.captured.some(
          (r) => r.url === "/api/jobs/job-live" && r.method === "DELETE",
        ),
      ).toBe(true);
    });
    // The recovery record is cleared, and the panel renders nothing.
    await vi.waitFor(() =>
      expect(window.localStorage.getItem(ATTACHMENT_KEY)).toBeNull(),
    );
    await vi.waitFor(() =>
      expect(
        page
          .getByText("An exchange started from this console", { exact: false })
          .query(),
      ).toBeNull(),
    );
  });

  test("after a reload during a run, says to move the exchange files out only once the run has ended", async () => {
    persistAttachment("job-live");
    const api = stubRecoveryApi({
      jobId: "job-live",
      status: "running",
      slotOccupied: true,
      configShow: { present: false, filesKept: ["alcove.yaml", ".alcove.key"] },
    });
    app.render(createElement(ConsoleInviterScreen));
    const title = page.getByText(
      "Your working folder already has alcove.yaml and .alcove.key",
    );
    await expect
      .element(
        page.getByText(
          "An exchange started from this console is still running",
        ),
      )
      .toBeInTheDocument();
    // The second ask of the slot follows an answer that the run is going.
    await vi.waitFor(() =>
      expect(
        api.captured.filter((r) => r.url === "/api/jobs/slot").length,
      ).toBeGreaterThan(1),
    );
    expect(title.query()).toBeNull();

    await page.getByRole("button", { name: "Stop this exchange" }).click();
    await vi.waitFor(() => expect(title.query()).not.toBeNull());
  });

  test("cancelling the discard confirm removes nothing and keeps the record", async () => {
    persistAttachment("job-live");
    const api = stubRecoveryApi({ jobId: "job-live", status: "running" });
    app.render(createElement(ConsoleInviterScreen));

    await expect
      .element(
        page.getByText(
          "An exchange started from this console is still running",
        ),
      )
      .toBeInTheDocument();

    await page.getByRole("button", { name: "Discard" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Cancel" })
      .click();

    // Dismissing the confirm is a no-op: no cancel, no DELETE, record intact, and
    // the panel is still there.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      api.captured.some((r) => r.url === "/api/jobs/job-live/cancel"),
    ).toBe(false);
    expect(
      api.captured.some(
        (r) => r.url === "/api/jobs/job-live" && r.method === "DELETE",
      ),
    ).toBe(false);
    expect(window.localStorage.getItem(ATTACHMENT_KEY)).not.toBeNull();
    await expect
      .element(
        page.getByText(
          "An exchange started from this console is still running",
        ),
      )
      .toBeInTheDocument();
  });

  test("a finished re-attach heads finished and renders the download rows", async () => {
    persistAttachment("job-done");
    const api = stubRecoveryApi({ jobId: "job-done", status: "succeeded" });
    app.render(createElement(ConsoleInviterScreen));

    // The probe reads succeeded, so the panel heads as finished immediately.
    await expect
      .element(
        page.getByText("An exchange started from this console has finished"),
      )
      .toBeInTheDocument();

    // The replay delivers the result frame; the console download row renders.
    await vi.waitFor(() =>
      expect(
        api.captured.some((r) => r.url === "/api/jobs/job-done/events"),
      ).toBe(true),
    );
    api.emit({
      v: 1,
      type: "result",
      resultWritten: true,
      resultPath: `/data/job/${CONSOLE_RESULT_NAME}`,
      relayedAt: "2026-10-05T15:04:00.000Z",
    });
    api.close();

    await expect
      .element(page.getByRole("heading", { level: 3, name: "Downloads" }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(CONSOLE_RESULT_NAME))
      .toBeInTheDocument();
    // The time the run finished, not the time this page read of it.
    await expect
      .element(
        page.getByText(
          `Finished ${dateTimeLabel(new Date("2026-10-05T15:04:00.000Z"))}`,
        ),
      )
      .toBeInTheDocument();
    expect(
      page
        .getByText("An exchange started from this console is still running")
        .query(),
    ).toBeNull();
  });

  test("a re-attach whose replay fails heads stopped and promises no downloads", async () => {
    expectConsole("error", "RelayedTerminalError: the partner never connected");
    // A run that was still going when the operator left (status running); the
    // replay then delivers a FAILURE terminal (e.g. a peer-timeout while away).
    persistAttachment("job-fail");
    const api = stubRecoveryApi({ jobId: "job-fail", status: "running" });
    app.render(createElement(ConsoleInviterScreen));

    await vi.waitFor(() =>
      expect(
        api.captured.some((r) => r.url === "/api/jobs/job-fail/events"),
      ).toBe(true),
    );
    api.emit({
      v: 1,
      type: "error",
      category: "exchange",
      message: "the partner never connected",
    });
    api.close();

    // The stopped render: heading and body must NOT promise downloads, and the
    // failure alert -- not a Downloads block -- is what the operator sees.
    await expect
      .element(page.getByText("An exchange started from this console stopped"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Exchange failed").first())
      .toBeInTheDocument();
    expect(
      page.getByText("Download its results below", { exact: false }).query(),
    ).toBeNull();
    expect(
      page
        .getByText("An exchange started from this console has finished")
        .query(),
    ).toBeNull();
    expect(
      page.getByRole("heading", { level: 3, name: "Downloads" }).query(),
    ).toBeNull();
  });

  test("a run of the opened alcove.yaml, found again after a reload, is sent to that file", async () => {
    expectConsole("error", "RelayedTerminalError: the folder is missing");
    persistAttachment("job-opened", "inviter", "filedrop");
    const api = stubRecoveryApi({
      jobId: "job-opened",
      status: "failed",
      configuration: { openedConfiguration: { keyStoreNamed: false } },
    });
    app.render(createElement(ConsoleInviterScreen));
    await vi.waitFor(() =>
      expect(
        api.captured.some((r) => r.url === "/api/jobs/job-opened/events"),
      ).toBe(true),
    );
    api.emit({
      v: 1,
      type: "error",
      category: "exchange",
      message: "the folder is missing",
      cause: { kind: "folder-missing", path: "/data/drop", code: "ENOENT" },
    });
    api.close();
    await expect
      .element(
        page
          .getByText(
            "correct its path in your working folder's alcove.yaml, then try again.",
          )
          .first(),
      )
      .toBeInTheDocument();
  });

  const STOPPED_LEAD =
    "This console stopped an exchange you started here before it finished, " +
    "so there are no results to download. The reason and what to do are " +
    "shown below. Where that says to try again, run it again or start over, " +
    "discard this run first, then start the exchange again from the start " +
    "page. Where it asks for a fresh invitation, create or accept one there " +
    "instead. Discarding removes this run's files from this console.";

  /** Find a failed run again on the start page, stopped with `event`. */
  async function recoverFailedRun(
    event: { category: string; message: string; [field: string]: unknown },
    configuration?: RunConfiguration,
    trustAnswer?: PartnerCertificateTrustEnding,
    applyAnswer?: string,
  ) {
    expectConsole(
      "error",
      `Relayed${event.recoveryHint === true ? "SelfExplaining" : "Terminal"}Error: ${event.message}`,
    );
    persistAttachment("job-fail");
    const api = stubRecoveryApi({
      jobId: "job-fail",
      status: "failed",
      configuration,
      trustAnswer,
      applyAnswer,
    });
    app.render(createElement(ConsoleInviterScreen));
    await vi.waitFor(() =>
      expect(
        api.captured.some((r) => r.url === "/api/jobs/job-fail/events"),
      ).toBe(true),
    );
    api.emit({ v: 1, type: "error", ...event });
    api.close();
    return api;
  }

  test.each([
    {
      run: "failed",
      category: "exchange",
      configuration: undefined,
      lead: STOPPED_LEAD,
    },
    {
      run: "accepted, and stopped on security",
      category: "security",
      configuration: { acceptedInvitation: true },
      lead: STOPPED_LEAD,
    },
    {
      run: "completed",
      category: "output",
      configuration: undefined,
      lead:
        "This console completed an exchange you started here. What happened " +
        "is shown below. Discarding it removes its files from this console.",
    },
  ] as const)(
    "leads a run that $run",
    async ({ category, configuration, lead }) => {
      await recoverFailedRun(
        { category, message: "it stopped" },
        configuration,
      );
      await expect
        .element(page.getByText(lead, { exact: true }))
        .toBeInTheDocument();
    },
  );

  test.each([
    { events: "lost", error: "TypeError: Failed to fetch" },
    {
      events: "drops",
      error: /^Error: the connection to the exchange event stream was lost/,
    },
  ] as const)(
    "a running exchange whose event stream is $events keeps running on the panel, which asks for a reload",
    async ({ events, error }) => {
      expectConsole("error", error);
      persistAttachment("job-live");
      stubRecoveryApi({
        jobId: "job-live",
        status: "running",
        events,
      });
      app.render(createElement(ConsoleInviterScreen));
      const panel = page.getByRole("region", { name: "Recovered exchange" });
      // The client reconnects for about eight seconds before it gives up.
      await expect
        .element(
          panel
            .getByText("This page lost its connection to this exchange")
            .first(),
          { timeout: 12_000 },
        )
        .toBeInTheDocument();
      await expect
        .element(
          panel
            .getByText(
              "What it shows may be out of date. Reload the page to see where " +
                "the exchange stands.",
            )
            .first(),
        )
        .toBeInTheDocument();
      await expect
        .element(
          panel.getByRole("heading", {
            name: "An exchange started from this console is still running",
          }),
        )
        .toBeInTheDocument();
      expect(panel.element().textContent).not.toMatch(/discard/);
      expect(
        panel.getByRole("button", { name: "Stop this exchange" }).query(),
      ).toBeNull();
    },
    20_000,
  );

  test("a run gone from the console once the panel shows it offers its folder", async () => {
    expectConsole("error", /^JobApiRequestError: .*404/);
    persistAttachment("job-live");
    const api = stubRecoveryApi({
      jobId: "job-live",
      status: "running",
      events: "gone",
      folder: folderBody(false),
    });
    app.render(createElement(ConsoleInviterScreen));
    await expect
      .element(page.getByRole("button", { name: "Keep folder" }))
      .toBeInTheDocument();
    expect(
      page.getByRole("region", { name: "Recovered exchange" }).query(),
    ).toBeNull();
    expect(api.captured.some((r) => r.method === "DELETE")).toBe(false);
  });

  test("a run gone from the console with no folder takes the panel away", async () => {
    expectConsole("error", /^JobApiRequestError: .*404/);
    persistAttachment("job-live");
    stubRecoveryApi({ jobId: "job-live", status: "running", events: "gone" });
    app.render(createElement(ConsoleInviterScreen));
    await vi.waitFor(() =>
      expect(window.localStorage.getItem(ATTACHMENT_KEY)).toBeNull(),
    );
    await vi.waitFor(() =>
      expect(
        page.getByRole("region", { name: "Recovered exchange" }).query(),
      ).toBeNull(),
    );
  });

  const TAKEN_DECLARED =
    'Your partner declares these columns for you to receive: "program".';
  const TAKEN_SENT = 'Your partner sent: "program".';
  const TAKEN_EVENT = {
    v: 1,
    type: "warning",
    source: "payloadReceiveTaken",
    message: TAKEN_DECLARED,
    finishedMessage: TAKEN_SENT,
  };
  const INFORMATION = "Your partner's certificate was pinned.";
  const INFORMATION_EVENT = {
    v: 1,
    type: "warning",
    source: "partnerCertificatePinned",
    message: INFORMATION,
  };

  /** A re-attached run whose stream has delivered `events`, the last of them a
   * line the panel shows as it arrives. */
  async function watchRun(
    events: Array<object>,
    options: RecoveryStubOptions = {},
  ) {
    persistAttachment("job-live");
    const api = stubRecoveryApi({
      jobId: "job-live",
      status: "running",
      ...options,
    });
    app.render(createElement(ConsoleInviterScreen));
    await vi.waitFor(() =>
      expect(
        api.captured.some((r) => r.url === "/api/jobs/job-live/events"),
      ).toBe(true),
    );
    for (const event of [...events, INFORMATION_EVENT]) api.emit(event);
    await expect.element(page.getByText(INFORMATION)).toBeInTheDocument();
    return api;
  }

  async function discardExchange() {
    await page.getByRole("button", { name: "Discard" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Discard" })
      .click();
    await expect
      .element(page.getByText("The exchange was discarded."))
      .toBeInTheDocument();
  }

  test("discarding a run that took columns keeps the notice of them on the page", async () => {
    await watchRun([TAKEN_EVENT]);
    expect(page.getByText(TAKEN_DECLARED).query()).toBeNull();

    await discardExchange();

    await expect
      .element(page.getByTestId("run-notices"))
      .toHaveTextContent(TAKEN_DECLARED);
    expect(page.getByText(INFORMATION).query()).toBeNull();
    await expect
      .element(page.getByText("The exchange was discarded."))
      .toBeVisible();
    expect(
      page.getByRole("region", { name: "Recovered exchange" }).query(),
    ).toBeNull();
  });

  test.each([
    {
      run: "finished",
      terminal: { v: 1, type: "result", resultWritten: false },
      shown: TAKEN_SENT,
    },
    {
      run: "failed",
      terminal: {
        v: 1,
        type: "error",
        category: "exchange",
        message: "it stopped",
      },
      shown: TAKEN_DECLARED,
    },
  ])(
    "discarding a $run run that took columns leaves no notice",
    async ({ run, terminal, shown }) => {
      if (run === "failed")
        expectConsole("error", "RelayedTerminalError: it stopped");
      const api = await watchRun([TAKEN_EVENT]);
      api.emit(terminal);
      api.close();
      await expect.element(page.getByText(shown)).toBeInTheDocument();

      await discardExchange();

      expect(page.getByTestId("run-notices").query()).toBeNull();
      expect(page.getByText(TAKEN_DECLARED).query()).toBeNull();
    },
  );

  test("discarding a quick exchange that took columns leaves no notice", async () => {
    await watchRun([TAKEN_EVENT], { configuration: { quickExchange: true } });
    await discardExchange();
    expect(page.getByTestId("run-notices").query()).toBeNull();
  });

  test("discarding a run that took no columns leaves no notice", async () => {
    await watchRun([]);
    await discardExchange();
    expect(page.getByTestId("run-notices").query()).toBeNull();
  });

  test.each([
    [
      "its folder left to keep",
      folderBody(false),
      "Files from an exchange before a restart",
    ],
    [
      "no folder",
      undefined,
      "The console no longer holds an exchange you started here.",
    ],
  ])(
    "a run that took columns, gone from the console with %s, keeps the notice",
    async (_name, folder, line) => {
      expectConsole("error", /^JobApiRequestError: .*404/);
      const api = await watchRun([TAKEN_EVENT], { folder });
      // The stream ends, and its reconnection is told the job is gone.
      api.forget();
      await expect.element(page.getByText(line)).toBeInTheDocument();
      await expect
        .element(page.getByTestId("run-notices"))
        .toHaveTextContent(TAKEN_DECLARED);
    },
  );

  const TERMS_CHANGE_FAILURE = {
    category: "config",
    message: "the terms changed",
    termsChange: {
      proposalWritten: true,
      received: { added: ["enrollment_date"], removed: [] },
      otherTerms: [],
    },
  };

  test("a terms change that stopped a run of the opened alcove.yaml is applied there", async () => {
    const api = await recoverFailedRun(TERMS_CHANGE_FAILURE, {
      openedConfiguration: { keyStoreNamed: false },
    });
    await expect.element(page.getByText(/enrollment_date/)).toBeInTheDocument();
    await page.getByRole("button", { name: APPLY_TERMS_LABEL }).click();
    await expect
      .element(
        page.getByText(
          "Your partner's terms were written to the alcove.yaml in your " +
            "working folder. Discard this run. If the configuration is not " +
            "open on this page, open it: choose Create an invitation on the " +
            'start page, then "Open configuration in my folder".',
        ),
      )
      .toBeInTheDocument();
    expect(
      api.captured.filter(
        (r) =>
          r.url === "/api/jobs/job-fail/apply-terms" && r.method === "POST",
      ),
    ).toHaveLength(1);
    for (const name of [APPLY_TERMS_LABEL, REVIEW_APPLIED_TERMS_LABEL])
      expect(page.getByRole("button", { name }).query()).toBeNull();
  });

  test("an apply the console did not confirm names the panel's Discard", async () => {
    await recoverFailedRun(
      TERMS_CHANGE_FAILURE,
      { openedConfiguration: { keyStoreNamed: false } },
      undefined,
      "error",
    );
    await page.getByRole("button", { name: APPLY_TERMS_LABEL }).click();
    await expect
      .element(
        page.getByText("Then choose Discard and open alcove.yaml again."),
      )
      .toBeInTheDocument();
    expect(
      page.getByRole("button", { name: "Discard", exact: true }).elements(),
    ).toHaveLength(1);
    expect(page.getByRole("button", { name: "Start over" }).query()).toBeNull();
  });

  test("a terms change that stopped any other run offers no apply", async () => {
    await recoverFailedRun(TERMS_CHANGE_FAILURE, { acceptedInvitation: true });
    await expect.element(page.getByText(/enrollment_date/)).toBeInTheDocument();
    expect(
      page.getByRole("button", { name: APPLY_TERMS_LABEL }).query(),
    ).toBeNull();
  });

  const TRUSTED_LEAD =
    "You trusted the presented fingerprint, and the alcove.yaml in your " +
    "working folder now pins it. ";
  const PIN_CHANGED_LEAD =
    "The pin on file in your working folder changed since this run, so the " +
    "fingerprint was not written. Check that signing.partner_fingerprint in " +
    "the alcove.yaml there is the fingerprint your partner gives you, then ";
  const RERUN = {
    trusted: "Discard this run, then run the exchange again.",
    changed: "discard this run and run the exchange again.",
  };
  const OPEN_THE_FILE = {
    trusted:
      "Discard this run on the start page, choose Create an invitation " +
      'there, and choose "Open configuration in my folder".',
    changed:
      "discard this run on the start page, choose Create an invitation " +
      'there, and choose "Open configuration in my folder".',
  };

  test.each<{
    run: string;
    configuration: RunConfiguration | undefined;
    steps: { trusted: string; changed: string };
  }>([
    {
      run: "the opened file",
      configuration: { openedConfiguration: { keyStoreNamed: false } },
      steps: RERUN,
    },
    {
      run: "an invitation created here",
      configuration: undefined,
      steps: OPEN_THE_FILE,
    },
    {
      run: "an invitation created over a kept file",
      configuration: { keptConfiguration: true },
      steps: OPEN_THE_FILE,
    },
    {
      run: "an invitation accepted here",
      configuration: { acceptedInvitation: true },
      steps: OPEN_THE_FILE,
    },
  ])(
    "a trust of a certificate refused by a run of $run says what each answer leaves to do",
    async ({ configuration, steps }) => {
      for (const [answer, step] of [
        ["trusted", TRUSTED_LEAD + steps.trusted],
        ["trusted-file-changed", TRUSTED_LEAD + steps.trusted],
        ["pin-changed", PIN_CHANGED_LEAD + steps.changed],
      ] as const) {
        const api = await recoverFailedRun(
          {
            category: "security",
            message: PARTNER_CERTIFICATE_REFUSAL_MESSAGES.divergent,
            recoveryHint: true,
            partnerCertificate: {
              pinned: `${"A".repeat(42)}A`,
              presented: `${"B".repeat(42)}E`,
            },
          },
          configuration,
          answer,
        );
        const control = page.getByRole("button", {
          name: TRUST_PRESENTED_FINGERPRINT_LABEL,
        });
        await control.click();
        await expectAnswerFocused(step);
        expect(control.query()).toBeNull();
        expect(api.captured.some((r) => r.method === "DELETE")).toBe(false);
        app.unmount();
      }
    },
  );

  test.each([
    { configuration: undefined, step: /create a new invitation/ },
    {
      configuration: { acceptedInvitation: true },
      step: /ask your partner for a new invitation/,
    },
  ] as const)(
    "words a stopped run from the side the job states: $configuration",
    async ({ configuration, step }) => {
      await recoverFailedRun(
        {
          category: "security",
          message: PARTNER_CERTIFICATE_REFUSAL_MESSAGES.unverified,
          recoveryHint: true,
          partnerCertificate: {
            pinned: `${"A".repeat(42)}A`,
            presented: `${"B".repeat(42)}E`,
          },
        },
        configuration,
      );
      await expect.element(page.getByText(step).first()).toBeInTheDocument();
    },
  );

  test("a transient status failure leaves the record intact for the next mount", async () => {
    // A non-404 fault on the status probe: unreachable, NOT a confirmed removal.
    persistAttachment("job-live");
    const api = stubRecoveryApi({ jobId: "job-live", statusCode: 503 });
    app.render(createElement(ConsoleInviterScreen));

    // Let the probe resolve. The blip must not delete the orphan nor clear the
    // record -- the next mount has to be able to recover a still-live exchange.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      api.captured.some(
        (r) => r.url === "/api/jobs/job-live" && r.method === "DELETE",
      ),
    ).toBe(false);
    expect(window.localStorage.getItem(ATTACHMENT_KEY)).not.toBeNull();
    await vi.waitFor(() =>
      expect(
        page
          .getByText("An exchange started from this console", { exact: false })
          .query(),
      ).toBeNull(),
    );
  });

  test("a 404 probe with no folder on disk clears the record, deletes nothing, and renders nothing", async () => {
    persistAttachment("job-gone", "acceptor", "filedrop");
    const api = stubRecoveryApi({ jobId: "job-gone", statusCode: 404 });
    app.render(createElement(ConsoleInviterScreen));

    await vi.waitFor(() =>
      expect(
        api.captured.some((r) => r.url === "/api/jobs/job-gone/folder"),
      ).toBe(true),
    );
    await vi.waitFor(() =>
      expect(window.localStorage.getItem(ATTACHMENT_KEY)).toBeNull(),
    );
    expect(
      api.captured.some(
        (r) => r.url === "/api/jobs/job-gone" && r.method === "DELETE",
      ),
    ).toBe(false);
    await vi.waitFor(() =>
      expect(
        page
          .getByText("An exchange started from this console", { exact: false })
          .query(),
      ).toBeNull(),
    );
  });

  test("a folder a restart left behind is offered to keep, and Keep deletes nothing", async () => {
    persistAttachment("job-gone");
    const api = stubRecoveryApi({
      jobId: "job-gone",
      statusCode: 404,
      folder: folderBody(false),
    });
    app.render(createElement(ConsoleInviterScreen));

    await expect
      .element(page.getByText("Files from an exchange before a restart"))
      .toBeInTheDocument();
    await expect.element(page.getByText("job-gone")).toBeInTheDocument();

    await page.getByRole("button", { name: "Keep folder" }).click();
    await vi.waitFor(() =>
      expect(window.localStorage.getItem(ATTACHMENT_KEY)).toBeNull(),
    );
    await vi.waitFor(() =>
      expect(
        page.getByText("Files from an exchange before a restart").query(),
      ).toBeNull(),
    );
    expect(
      api.captured.some(
        (r) => r.url === "/api/jobs/job-gone" && r.method === "DELETE",
      ),
    ).toBe(false);
  });

  test.each([
    { kept: ["alcove.yaml", ".alcove.key"], shown: true },
    { kept: [".alcove.key"], shown: false },
    { kept: ["alcove.yaml"], shown: false },
    { kept: [], shown: false },
  ])(
    "a folder a restart left behind says how to run the exchange again only where the working folder holds both files: $kept",
    async ({ kept, shown }) => {
      persistAttachment("job-gone");
      const api = stubRecoveryApi({
        jobId: "job-gone",
        statusCode: 404,
        folder: folderBody(false),
        configShow: { present: true, settings: [], filesKept: kept },
      });
      app.render(createElement(ConsoleInviterScreen));

      await expect
        .element(page.getByText("Files from an exchange before a restart"))
        .toBeInTheDocument();
      const step = page.getByText(EXCHANGE_FILES_KEPT_STEP);
      if (shown) await expect.element(step).toBeVisible();
      else {
        await vi.waitFor(() =>
          expect(
            api.captured.some(({ url }) => url === "/api/jobs/config/values"),
          ).toBe(true),
        );
        await flushPendingUpdates();
        expect(step.query()).toBeNull();
      }
    },
  );

  test("a folder an acceptance left behind says how to run the exchange again and nothing of an unused invitation", async () => {
    persistAttachment("job-gone", "acceptor");
    stubRecoveryApi({
      jobId: "job-gone",
      statusCode: 404,
      folder: folderBody(false),
      configShow: {
        present: true,
        settings: [],
        filesKept: ["alcove.yaml", ".alcove.key"],
      },
    });
    app.render(createElement(ConsoleInviterScreen));

    await expect
      .element(page.getByText("you can run it again", { exact: false }))
      .toBeVisible();
    expect(app.container.textContent).not.toContain("has not used yet");
  });

  test("discarding a left-behind folder confirms, naming the shared secret, then deletes it", async () => {
    persistAttachment("job-gone");
    const api = stubRecoveryApi({
      jobId: "job-gone",
      statusCode: 404,
      folder: folderBody(false),
    });
    app.render(createElement(ConsoleInviterScreen));

    await page.getByRole("button", { name: "Discard folder" }).click();
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByText(".alcove.key")).toBeInTheDocument();
    await expect
      .poll(() => document.activeElement?.textContent)
      .toMatch(/\.alcove\.key.*This cannot be undone\.$/);
    await expect
      .element(dialog.getByText("alcove-results-<time>.csv"))
      .toBeInTheDocument();
    expect(
      api.captured.some(
        (r) => r.url === "/api/jobs/job-gone" && r.method === "DELETE",
      ),
    ).toBe(false);

    await dialog.getByRole("button", { name: "Discard folder" }).click();
    await vi.waitFor(() =>
      expect(
        api.captured.some(
          (r) => r.url === "/api/jobs/job-gone" && r.method === "DELETE",
        ),
      ).toBe(true),
    );
    await vi.waitFor(() =>
      expect(window.localStorage.getItem(ATTACHMENT_KEY)).toBeNull(),
    );
  });

  test("a left-behind folder the console fails to delete says so and keeps the record", async () => {
    expectConsole(
      "error",
      "JobApiRequestError: DELETE /api/jobs/job-gone failed with status 500",
    );
    persistAttachment("job-gone");
    const api = stubRecoveryApi({
      jobId: "job-gone",
      statusCode: 404,
      folder: folderBody(false),
      deleteStatus: 500,
    });
    app.render(createElement(ConsoleInviterScreen));

    await page.getByRole("button", { name: "Discard folder" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Discard folder" })
      .click();
    await vi.waitFor(() =>
      expect(
        api.captured.some(
          (r) => r.url === "/api/jobs/job-gone" && r.method === "DELETE",
        ),
      ).toBe(true),
    );
    await expect
      .element(page.getByText("The folder was not deleted").first())
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("You can delete it yourself", { exact: false }).first(),
      )
      .toBeInTheDocument();
    expect(window.localStorage.getItem(ATTACHMENT_KEY)).not.toBeNull();
  });

  test("a left-behind folder already gone when the DELETE lands counts as discarded", async () => {
    persistAttachment("job-gone");
    const api = stubRecoveryApi({
      jobId: "job-gone",
      statusCode: 404,
      folder: folderBody(false),
      deleteStatus: 404,
    });
    app.render(createElement(ConsoleInviterScreen));

    await page.getByRole("button", { name: "Discard folder" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Discard folder" })
      .click();
    await vi.waitFor(() =>
      expect(
        api.captured.some(
          (r) => r.url === "/api/jobs/job-gone" && r.method === "DELETE",
        ),
      ).toBe(true),
    );
    await vi.waitFor(() =>
      expect(window.localStorage.getItem(ATTACHMENT_KEY)).toBeNull(),
    );
    await vi.waitFor(() =>
      expect(
        page.getByText("Files from an exchange before a restart").query(),
      ).toBeNull(),
    );
    expect(page.getByText("The folder was not deleted").query()).toBeNull();
  });

  test("a left-behind folder holding only the inline input is offered, and the confirm names it", async () => {
    persistAttachment("job-gone");
    stubRecoveryApi({
      jobId: "job-gone",
      statusCode: 404,
      folder: {
        live: false,
        results: false,
        record: false,
        terms: false,
        sharedSecret: false,
        receipt: false,
        log: false,
        input: true,
      },
    });
    app.render(createElement(ConsoleInviterScreen));

    await expect
      .element(page.getByText("Files from an exchange before a restart"))
      .toBeInTheDocument();
    await page.getByRole("button", { name: "Discard folder" }).click();
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByText("input.csv")).toBeInTheDocument();
    await expect
      .element(dialog.getByText("your input file", { exact: false }))
      .toBeInTheDocument();
  });

  test("a left-behind folder holding only the configuration offers nothing and clears the record", async () => {
    persistAttachment("job-gone");
    const api = stubRecoveryApi({
      jobId: "job-gone",
      statusCode: 404,
      folder: {
        live: false,
        results: false,
        record: false,
        terms: false,
        sharedSecret: false,
        receipt: false,
        log: false,
        input: false,
      },
    });
    app.render(createElement(ConsoleInviterScreen));

    await vi.waitFor(() =>
      expect(window.localStorage.getItem(ATTACHMENT_KEY)).toBeNull(),
    );
    expect(
      page.getByText("Files from an exchange before a restart").query(),
    ).toBeNull();
    expect(
      api.captured.some(
        (r) => r.url === "/api/jobs/job-gone" && r.method === "DELETE",
      ),
    ).toBe(false);
  });

  test("unmounting the panel does NOT cancel the running exchange", async () => {
    persistAttachment("job-live");
    const api = stubRecoveryApi({ jobId: "job-live", status: "running" });
    app.render(createElement(ConsoleInviterScreen));

    await expect
      .element(
        page.getByText(
          "An exchange started from this console is still running",
        ),
      )
      .toBeInTheDocument();

    // Unmount stands in for a navigation / tab close: it aborts the panel's own
    // stream consumption only, never POSTs a cancel. The run keeps going.
    app.unmount();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      api.captured.some((r) => r.url === "/api/jobs/job-live/cancel"),
    ).toBe(false);
  });

  test("Stop this exchange POSTs a cancel", async () => {
    persistAttachment("job-live");
    const api = stubRecoveryApi({ jobId: "job-live", status: "running" });
    app.render(createElement(ConsoleInviterScreen));

    await page.getByRole("button", { name: "Stop this exchange" }).click();

    await vi.waitFor(() =>
      expect(
        api.captured.some((r) => r.url === "/api/jobs/job-live/cancel"),
      ).toBe(true),
    );
  });

  test("a second press of Stop sends no second cancel", async () => {
    persistAttachment("job-live");
    const api = stubRecoveryApi({ jobId: "job-live", status: "running" });
    app.render(createElement(ConsoleInviterScreen));
    const stop = page.getByRole("button", { name: /Stop this exchange/ });
    await stop.click();
    await expect.element(stop).toHaveAttribute("aria-disabled", "true");
    (stop.element() as HTMLElement).click();

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      api.captured.filter((r) => r.url === "/api/jobs/job-live/cancel"),
    ).toHaveLength(1);
  });

  test("a stop the console did not take can be asked for again", async () => {
    persistAttachment("job-live");
    const api = stubRecoveryApi({
      jobId: "job-live",
      status: "running",
      cancelStatus: 500,
    });
    app.render(createElement(ConsoleInviterScreen));
    const stop = page.getByRole("button", { name: /Stop this exchange/ });
    const cancels = () =>
      api.captured.filter((r) => r.url === "/api/jobs/job-live/cancel").length;
    await stop.click();
    await vi.waitFor(() => expect(cancels()).toBe(1));
    await expect.element(stop).not.toHaveAttribute("aria-disabled", "true");
    await stop.click();
    await vi.waitFor(() => expect(cancels()).toBe(2));
  });

  test("a stopped run that is saving its record says so, and can still be discarded", async () => {
    persistAttachment("job-live");
    const api = stubRecoveryApi({ jobId: "job-live", status: "running" });
    app.render(createElement(ConsoleInviterScreen));
    const panel = page.getByRole("region", { name: "Recovered exchange" });
    await expect
      .element(panel.getByText(/Watch it finish, stop it/))
      .toBeVisible();

    api.emit({ v: 1, type: "stage", id: "stage 1 / 2" });
    api.emit({ v: 1, type: "finishingRecord" });

    // The heading's region speaks the heading and what is happening.
    await expect
      .element(
        panel.getByRole("heading", {
          name: `An exchange started from this console is stopping . ${FINISHING_RECORD_TEXT}`,
        }),
      )
      .toBeVisible();
    await expect
      .element(
        panel.getByText(
          "This console is stopping an exchange you started here. Wait for it to stop, or discard it and its files.",
        ),
      )
      .toBeVisible();
    await expect
      .element(panel.getByText("Stopping", { exact: true }))
      .toBeVisible();
    await expect
      .element(panel.getByText(FINISHING_RECORD_TEXT, { exact: true }))
      .toBeVisible();
    await expect
      .element(panel.getByRole("button", { name: /Stop this exchange/ }))
      .toBeDisabled();
    await expect
      .element(panel.getByRole("button", { name: "Discard" }))
      .toBeEnabled();

    api.emit({ v: 1, type: "error", category: "exchange", message: "stopped" });
    await expect
      .element(
        page.getByText("An exchange started from this console stopped", {
          exact: true,
        }),
      )
      .toBeVisible();
    expect(panel.getByText(FINISHING_RECORD_TEXT).query()).toBeNull();
  });

  test("the discard confirm of a run saving its record warns of losing it, and follows the run while open", async () => {
    persistAttachment("job-live");
    const api = stubRecoveryApi({
      jobId: "job-live",
      status: "running",
      record: {
        createdAt: "2026-07-08T14:32:00.000Z",
        outcome: "receipt-swap-terminated",
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByText(DISCARD_CONFIRM_BODY)).toBeVisible();

    api.emit({ v: 1, type: "stage", id: "stage 1 / 2" });
    api.emit({ v: 1, type: "finishingRecord" });

    await expect
      .element(
        page.getByRole("dialog", {
          name: "Discard this exchange before its record is saved?",
        }),
      )
      .toBeVisible();
    await expect
      .element(
        dialog.getByText(
          "This run is saving the exchange record of what it may have sent " +
            "to your partner. Discarding now can end the run before the " +
            "record is saved, and removes any part of it from this console. " +
            "To keep the record, wait for the exchange to stop, then " +
            "download it if it was saved. This cannot be undone.",
          { exact: true },
        ),
      )
      .toBeVisible();
    await expect
      .element(dialog.getByText(DISCARD_KEEPS_EXCHANGE_FILES))
      .toBeVisible();
    expect(dialog.getByText(DISCARD_CONFIRM_BODY).query()).toBeNull();
    await expect
      .element(dialog.getByRole("button", { name: "Discard" }))
      .toBeEnabled();

    api.emit({ v: 1, type: "error", category: "exchange", message: "stopped" });
    await expect
      .element(dialog.getByText(UNTAKEN_RECORD_CONFIRM_BODY))
      .toBeVisible();
    expect(dialog.getByText(DISCARD_CONFIRM_BODY).query()).toBeNull();
    expect(
      api.captured.some(
        (r) => r.url === "/api/jobs/job-live" && r.method === "DELETE",
      ),
    ).toBe(false);
  });

  const STOP_FAILED_TITLE = "The exchange was not stopped";

  /** A running exchange on the panel whose first Stop the console answered
   * with an error. */
  async function stopThatFails() {
    persistAttachment("job-live");
    const options: RecoveryStubOptions = {
      jobId: "job-live",
      status: "running",
      cancelStatus: 500,
    };
    const api = stubRecoveryApi(options);
    app.render(createElement(ConsoleInviterScreen));
    const panel = page.getByRole("region", { name: "Recovered exchange" });
    const stop = panel.getByRole("button", { name: /Stop this exchange/ });
    await stop.click();
    await expect
      .element(panel.getByText(STOP_FAILED_TITLE).first())
      .toBeVisible();
    const failureShown = () =>
      panel.getByText(STOP_FAILED_TITLE).elements().length > 0;
    return { api, options, panel, stop, failureShown };
  }

  test("a stop the console did not confirm is stated until Stop is chosen again", async () => {
    const { api, options, panel, stop, failureShown } = await stopThatFails();
    await expect
      .element(
        panel
          .getByText(
            "The console did not confirm the stop, so the exchange may still " +
              "be running and may still send data to your partner. Choose " +
              "Stop this exchange again.",
          )
          .first(),
      )
      .toBeVisible();

    options.cancelStatus = undefined;
    await stop.click();

    await expect.poll(failureShown).toBe(false);
    expect(
      api.captured.filter((r) => r.url === "/api/jobs/job-live/cancel"),
    ).toHaveLength(2);
  });

  test.each([
    { state: "has ended", event: "error" },
    { state: "is saving its record", event: "finishingRecord" },
  ])(
    "a stop that failed is not stated once the run $state",
    async ({ event }) => {
      const { api, failureShown } = await stopThatFails();

      api.emit({
        v: 1,
        type: event,
        category: "exchange",
        message: "stopped",
      });

      await expect.poll(failureShown).toBe(false);
    },
  );

  test("a stop that failed is not stated once the page loses the exchange", async () => {
    expectConsole(
      "error",
      /JobApiRequestError: .*cancel failed with status 500/,
      /^Error: the connection to the exchange event stream was lost/,
    );
    const { api, options, panel, failureShown } = await stopThatFails();

    options.events = "lost";
    api.close();

    // The client reconnects for about eight seconds before it gives up.
    await expect
      .element(
        panel
          .getByText("This page lost its connection to this exchange")
          .first(),
        { timeout: 12_000 },
      )
      .toBeInTheDocument();
    await expect.poll(failureShown).toBe(false);
  }, 20_000);

  const graduationToggle = () =>
    page.getByRole("button", { name: /run this on a schedule/i });

  test("a finished re-attach offers the collapsed graduation disclosure, revealed on click", async () => {
    persistAttachment("job-done");
    const api = stubRecoveryApi({
      jobId: "job-done",
      status: "succeeded",
      handoff: RECOVERY_HANDOFF,
    });
    app.render(createElement(ConsoleInviterScreen));

    await expect
      .element(
        page.getByText("An exchange started from this console has finished"),
      )
      .toBeInTheDocument();

    // Deliver the result frame so outputs are defined -- the steady state in which
    // the graduation disclosure accompanies the delivered results.
    await vi.waitFor(() =>
      expect(
        api.captured.some((r) => r.url === "/api/jobs/job-done/events"),
      ).toBe(true),
    );
    api.emit({ v: 1, type: "result", resultWritten: true });
    api.close();

    // Downloads and the graduation toggle coexist.
    await expect
      .element(page.getByRole("heading", { level: 3, name: "Downloads" }))
      .toBeInTheDocument();

    // The disclosure is present but starts collapsed -- aria-expanded is the
    // durable signal, and the schedule detail is not revealed yet.
    await expect.element(graduationToggle()).toBeInTheDocument();
    expect(graduationToggle().element().getAttribute("aria-expanded")).toBe(
      "false",
    );

    // Opening it reveals the hand-off body; the cron line is a stable marker that
    // survives either template kind.
    await graduationToggle().click();
    expect(graduationToggle().element().getAttribute("aria-expanded")).toBe(
      "true",
    );
    await expect
      .element(page.getByText("0 2 * * * /usr/bin/docker", { exact: false }))
      .toBeVisible();
  });

  test("the running render already offers the collapsed graduation disclosure", async () => {
    persistAttachment("job-live");
    stubRecoveryApi({
      jobId: "job-live",
      status: "running",
      handoff: RECOVERY_HANDOFF,
    });
    app.render(createElement(ConsoleInviterScreen));

    await expect
      .element(
        page.getByText(
          "An exchange started from this console is still running",
        ),
      )
      .toBeInTheDocument();

    // The hand-off is composed at job creation and served for the record's
    // lifetime, so it is reachable while the run is still in flight -- collapsed,
    // so a running exchange still leads.
    await expect.element(graduationToggle()).toBeInTheDocument();
    expect(graduationToggle().element().getAttribute("aria-expanded")).toBe(
      "false",
    );
    await graduationToggle().click();
    await expect
      .element(page.getByText("0 2 * * * /usr/bin/docker", { exact: false }))
      .toBeVisible();
  });

  test("the stopped render offers the record of a run that disclosed first", async () => {
    // The stopped lead says outright that there are no results to download, and
    // the panel's own Discard removes the folder. A run that got as far as
    // exchanging data still wrote its record of that disclosure, so this surface
    // is the last place it can be taken from.
    persistAttachment("job-fail");
    stubRecoveryApi({
      jobId: "job-fail",
      status: "failed",
      record: {
        createdAt: "2026-07-08T14:32:00.000Z",
        outcome: "receipt-swap-terminated",
      },
    });
    app.render(createElement(ConsoleInviterScreen));

    await expect
      .element(page.getByText("An exchange started from this console stopped"))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("link", {
          name: "Download record: alcove-record-2026-07-08T14-32-00-000Z.json",
        }),
      )
      .toBeInTheDocument();
  });

  test("the discard confirm names the record the panel is offering", async () => {
    // The generic confirm names the exchange and its results, and a stopped run
    // has no results -- so on a run that disclosed it would warn about nothing
    // while removing the one artifact that cannot be recreated.
    persistAttachment("job-fail");
    const api = stubRecoveryApi({
      jobId: "job-fail",
      status: "failed",
      record: {
        createdAt: "2026-07-08T14:32:00.000Z",
        outcome: "receipt-swap-terminated",
      },
    });
    app.render(createElement(ConsoleInviterScreen));

    // Press only once the ask has landed, so the confirm under test is the
    // record-aware one rather than a race with the generic copy.
    await expect
      .element(
        page.getByRole("link", {
          name: "Download record: alcove-record-2026-07-08T14-32-00-000Z.json",
        }),
      )
      .toBeInTheDocument();
    await page.getByRole("button", { name: "Discard" }).click();

    await expect
      .element(page.getByText(UNTAKEN_RECORD_CONFIRM_BODY))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(DISCARD_KEEPS_EXCHANGE_FILES))
      .toBeInTheDocument();
    expect(page.getByText(DISCARD_CONFIRM_BODY).query()).toBeNull();
    expect(
      api.captured.some(
        (r) => r.url === "/api/jobs/job-fail" && r.method === "DELETE",
      ),
    ).toBe(false);
  });

  test("a failed run whose child has not exited still confirms the discard as a pending record", async () => {
    // The run's error arrives before its child exits, and the record is
    // written near the end: until the console says the run has settled, the
    // discard confirm names a record that may be there.
    persistAttachment("job-fail");
    const api = stubRecoveryApi({
      jobId: "job-fail",
      status: "failed",
      recordNotSettled: true,
    });
    app.render(createElement(ConsoleInviterScreen));

    await expect
      .element(page.getByText("An exchange started from this console stopped"))
      .toBeInTheDocument();
    await expect
      .poll(() =>
        api.captured.some(
          (r) => r.url === "/api/jobs/job-fail" && r.method === "GET",
        ),
      )
      .toBe(true);
    await flushPendingUpdates();
    await page.getByRole("button", { name: "Discard" }).click();

    await expect
      .element(page.getByText(PENDING_RECORD_CONFIRM_BODY))
      .toBeInTheDocument();
    expect(page.getByText(DISCARD_CONFIRM_BODY).query()).toBeNull();
    expect(
      api.captured.some(
        (r) => r.url === "/api/jobs/job-fail" && r.method === "DELETE",
      ),
    ).toBe(false);
  });

  test("the stopped render offers no graduation disclosure", async () => {
    persistAttachment("job-fail");
    stubRecoveryApi({
      jobId: "job-fail",
      status: "failed",
      handoff: RECOVERY_HANDOFF,
    });
    app.render(createElement(ConsoleInviterScreen));

    await expect
      .element(page.getByText("An exchange started from this console stopped"))
      .toBeInTheDocument();

    // A stopped (failed/cancelled) run has nothing to graduate; no disclosure even
    // when a hand-off is available.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(graduationToggle().query()).toBeNull();
  });

  test("a finished run with no hand-off shows no dangling graduation toggle", async () => {
    persistAttachment("job-done");
    const api = stubRecoveryApi({ jobId: "job-done", status: "succeeded" });
    app.render(createElement(ConsoleInviterScreen));

    await expect
      .element(
        page.getByText("An exchange started from this console has finished"),
      )
      .toBeInTheDocument();

    // Deliver the result so outputs are defined -- the state in which the toggle
    // COULD show, so its absence here proves the intrinsic gate rather than a
    // not-yet-delivered result.
    await vi.waitFor(() =>
      expect(
        api.captured.some((r) => r.url === "/api/jobs/job-done/events"),
      ).toBe(true),
    );
    api.emit({ v: 1, type: "result", resultWritten: true });
    api.close();

    await expect
      .element(page.getByRole("heading", { level: 3, name: "Downloads" }))
      .toBeInTheDocument();

    // The hand-off route 404s: RecurringHandoff self-gates to null, so the
    // disclosure toggle never appears (no empty toggle over an unavailable body).
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(graduationToggle().query()).toBeNull();
  });
});

describe("console lobby occupancy probe (no stored attachment)", () => {
  test("an occupied slot renders the panel with the neutral copy and discards the probed id", async () => {
    // Empty localStorage: the slot-occupancy probe is the only signal that an
    // exchange is on the console.
    const api = stubRecoveryApi({
      jobId: "job-probe",
      status: "running",
      slotOccupied: true,
    });
    app.render(createElement(ConsoleInviterScreen));

    // The panel appears from the probe alone, with the neutral lead ("started
    // here") rather than the inaccurate "you started here" -- another browser may
    // have started it.
    await expect
      .element(
        page.getByText(
          "An exchange started from this console is still running",
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText("an exchange started here", { exact: false }))
      .toBeInTheDocument();
    expect(
      page.getByText("an exchange you started here", { exact: false }).query(),
    ).toBeNull();

    // The probe drove the id, and adoption persisted nothing -- state only.
    expect(api.captured.some((r) => r.url === "/api/jobs/slot")).toBe(true);
    expect(window.localStorage.getItem(ATTACHMENT_KEY)).toBeNull();

    // Discard rides the existing per-id path against the PROBED id: confirm, then
    // cancel + DELETE.
    await page.getByRole("button", { name: "Discard" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Discard" })
      .click();
    await vi.waitFor(() => {
      expect(
        api.captured.some((r) => r.url === "/api/jobs/job-probe/cancel"),
      ).toBe(true);
      expect(
        api.captured.some(
          (r) => r.url === "/api/jobs/job-probe" && r.method === "DELETE",
        ),
      ).toBe(true);
    });
    await vi.waitFor(() =>
      expect(
        page
          .getByText("An exchange started from this console", { exact: false })
          .query(),
      ).toBeNull(),
    );
  });

  test("the probed slot re-attaches (pick-up) and its result renders downloads", async () => {
    const api = stubRecoveryApi({
      jobId: "job-probe",
      status: "succeeded",
      slotOccupied: true,
    });
    app.render(createElement(ConsoleInviterScreen));

    await expect
      .element(
        page.getByText("An exchange started from this console has finished"),
      )
      .toBeInTheDocument();

    // The re-attach reads the PROBED id's event stream; its result frame renders
    // the console download row.
    await vi.waitFor(() =>
      expect(
        api.captured.some((r) => r.url === "/api/jobs/job-probe/events"),
      ).toBe(true),
    );
    api.emit({
      v: 1,
      type: "result",
      resultWritten: true,
      resultPath: `/data/job/${CONSOLE_RESULT_NAME}`,
    });
    api.close();

    await expect
      .element(page.getByRole("heading", { level: 3, name: "Downloads" }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(CONSOLE_RESULT_NAME))
      .toBeInTheDocument();
  });

  test("a probed slot that already stopped shows the stopped lead and only Discard", async () => {
    // The slot probe reports an occupant whose run already stopped
    // (failed/cancelled): the panel heads stopped from the initial status,
    // promises no downloads, and offers only Discard -- the persisted stopped
    // path, reached through the probe rather than a stored attachment.
    const api = stubRecoveryApi({
      jobId: "job-probe",
      status: "failed",
      slotOccupied: true,
    });
    app.render(createElement(ConsoleInviterScreen));

    await expect
      .element(page.getByText("An exchange started from this console stopped"))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("before it finished, so there are no results", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    // The neutral probe-adopted lead, not the "you started here" persisted copy.
    await expect
      .element(page.getByText("an exchange started here", { exact: false }))
      .toBeInTheDocument();
    expect(
      page.getByText("an exchange you started here", { exact: false }).query(),
    ).toBeNull();

    // The probe drove the id, and adoption persisted nothing.
    expect(api.captured.some((r) => r.url === "/api/jobs/slot")).toBe(true);
    expect(window.localStorage.getItem(ATTACHMENT_KEY)).toBeNull();

    // No result on a stopped run: no Downloads block, and no Stop -- only Discard.
    expect(
      page.getByText("Download its results below", { exact: false }).query(),
    ).toBeNull();
    expect(
      page.getByRole("heading", { level: 3, name: "Downloads" }).query(),
    ).toBeNull();
    expect(
      page.getByRole("button", { name: "Stop this exchange" }).query(),
    ).toBeNull();
    await expect
      .element(page.getByRole("button", { name: "Discard" }))
      .toBeInTheDocument();
  });

  test("a free slot with empty storage renders nothing", async () => {
    const api = stubRecoveryApi({ slotOccupied: false });
    app.render(createElement(ConsoleInviterScreen));

    // The probe ran and reported free, so nothing is recovered.
    await vi.waitFor(() =>
      expect(api.captured.some((r) => r.url === "/api/jobs/slot")).toBe(true),
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(
      page
        .getByText("An exchange started from this console", { exact: false })
        .query(),
    ).toBeNull();
    // Nothing to re-attach to, so no event stream was opened.
    expect(api.captured.some((r) => r.url.endsWith("/events"))).toBe(false);
  });
});

describe("console strand recovery panel run warnings", () => {
  // The rendezvous preflight's not-empty lead, and a listing naming a PARTNER-chosen
  // entry (the partner syncs its own files into the rendezvous mount). Both are
  // composed raw, and escaped once where they are displayed.
  const NOT_EMPTY_LEAD =
    "the rendezvous directory /mnt/rendezvous is not empty; an exchange " +
    "refuses to start on an earlier run's files. Turn on \"Clear leftover " +
    'exchange files" and re-run. Your own input and results are not what it ' +
    "refuses over.";
  const PARTNER_ENTRY = "q1\\cohorté.csv";
  const PARTNER_ENTRY_ESCAPED = "q1\\\\cohort\\xe9.csv";

  test("delivers a replayed warning to the operator who re-attached, escaped once", async () => {
    expectConsole(
      "warn",
      /^server job warning: the rendezvous directory \/mnt\/rendezvous is not empty; an /,
      `server job warning: the rendezvous directory holds ${PARTNER_ENTRY_ESCAPED}`,
    );
    // The SSE replay is full-history, so a warning raised at launch reaches a
    // browser that attaches afterwards -- including one that never saw the launch.
    persistAttachment("job-live", "acceptor", "filedrop");
    const api = stubRecoveryApi({ jobId: "job-live", status: "running" });
    app.render(createElement(ConsoleInviterScreen));

    await vi.waitFor(() =>
      expect(
        api.captured.some((r) => r.url === "/api/jobs/job-live/events"),
      ).toBe(true),
    );
    api.emit({ v: 1, type: "warning", message: NOT_EMPTY_LEAD });
    api.emit({
      v: 1,
      type: "warning",
      message: `the rendezvous directory holds ${PARTNER_ENTRY}`,
    });

    await expect
      .element(page.getByText("The exchange reported warnings"))
      .toBeInTheDocument();
    await expect.element(page.getByText(NOT_EMPTY_LEAD)).toBeInTheDocument();
    // Escaped once at this panel's sink, not again at the shared renderer: a second
    // pass would show the partner's one backslash as four.
    await expect
      .element(
        page.getByText(
          `the rendezvous directory holds ${PARTNER_ENTRY_ESCAPED}`,
        ),
      )
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain(PARTNER_ENTRY);
    expect(app.container.textContent).not.toContain("q1\\\\\\\\cohort");

    // The replayed terminal does not take the warning off screen.
    const status = listenForStatus();
    api.emit({ v: 1, type: "result", resultWritten: true });
    api.close();
    await expect
      .element(
        page.getByText("An exchange started from this console has finished"),
      )
      .toBeInTheDocument();
    await expect.element(page.getByText(NOT_EMPTY_LEAD)).toBeInTheDocument();
    // The one line spoken of the finished run has its warnings in it.
    await expect
      .poll(() => status.heard().join("\n"))
      .toMatch(/has finished\. The exchange reported 2 warnings\.$/m);
    status.stop();
  });

  test("states an event outside the schema as a run warning and keeps the run going", async () => {
    const NOTICE =
      'The console sent an event of type "invented", which this page does ' +
      "not read, so it was skipped. Reload the page to load the console's " +
      "current version.";
    expectConsole("warn", `server job warning: ${NOTICE}`);
    persistAttachment("job-live", "acceptor", "filedrop");
    const api = stubRecoveryApi({ jobId: "job-live", status: "running" });
    app.render(createElement(ConsoleInviterScreen));

    await vi.waitFor(() =>
      expect(
        api.captured.some((r) => r.url === "/api/jobs/job-live/events"),
      ).toBe(true),
    );
    api.emit({ v: 1, type: "invented" });

    await expect
      .element(page.getByTestId("run-warnings-announcement"))
      .toHaveTextContent("The exchange reported a warning");
    await expect.element(page.getByText(NOTICE)).toBeInTheDocument();

    api.emit({ v: 1, type: "result", resultWritten: true });
    api.close();
    await expect
      .element(
        page.getByText("An exchange started from this console has finished"),
      )
      .toBeInTheDocument();
    await expect.element(page.getByText(NOTICE)).toBeInTheDocument();
  });
});
