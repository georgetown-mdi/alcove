/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

// Load Mantine's stylesheet so components render with their real geometry.
import "@mantine/core/styles.css";

import {
  CONSENT_FACTS,
  DEDUPLICATE_ACCEPTOR_SIDE_NOTE,
  DEDUPLICATE_PARTNER_DECLARED_DISCLOSURE_STATEMENT,
  DEDUPLICATE_PARTNER_DECLARED_SIDE_NOTE,
  DEDUPLICATE_SHARED_RESULT_DISCLOSURE_STATEMENT,
} from "@alcove/consent/consentFacts";
import { CSV_DELIMITER_DETECT } from "@alcove/csv/csvDelimiter";

import {
  SINGLE_PASS_DISCLOSURE_TITLE,
  SINGLE_PASS_TERMS_STATEMENT,
} from "@psi/linkageStrategyChoice";
import { DEDUPLICATE_CONTROL_LABEL } from "@psi/deduplicateChoice";

import { CSV_DELIMITER_SINGLE_COLUMN_REMEDY } from "@components/csvDelimiterChoice";

import {
  ReattachNotice,
  UNDESCRIBABLE_RECORD_CONFIRM_BODY,
  UNTAKEN_RECORD_CONFIRM_BODY,
} from "@exchange/RunSurface";
import { ConsoleLobby } from "@console/ConsoleLobby";
import { ERROR_MESSAGE_CHAIN_FIELD } from "@alcove/console-job-api/relayErrorChain";

import {
  DIRECT_DEDUPLICATE_SIDE_NOTICE,
  DIRECT_LINKAGE_STRATEGY_AGREEMENT_NOTICE,
} from "@console/directExchangeModel";
import {
  RETAIN_MODE_BILATERAL_NOTICE,
  SPLIT_PAIR_RETAIN_LOCKED_REASON,
  WRITE_WITHOUT_RENAMING_NOTICE,
} from "@exchange/exchangeFilesModel";
import { DirectExchangeScreen } from "@console/DirectExchangeScreen";
import { SHARED_SIGNING_KEY_TITLE } from "@console/sharedSigningKeyModel";
import { SPLIT_DIRECTORY_OUTBOUND_REQUIREMENT } from "@psi/sftpServerFields";
import { SPLIT_RENDEZVOUS_RETAIN_REQUIREMENT } from "@console/filedropRendezvousChoice";
import { UNDESCRIBABLE_RECORD_LEAD } from "@exchange/RecordDownload";
import { quickExchangeStep } from "@alcove/failure-causes/termsDifference";
import { useDirectExchange } from "@console/useDirectExchange";

import { CONTROLS_ONLY_HEADER_PROFILE } from "../utils/unnamedColumnProfiles";

import {
  LEFT_FOR_START_PAGE,
  conflictHeld,
  expectGoneRunLeavesOwnExchange,
  expectOwnRunGone,
  expectOwnRunLost,
  expectReattachedRunDiscardedForOwnExchange,
  expectReattachedRunLeftForStartPage,
  failedEvents,
  forgetOwnRun,
  loseOwnRunEvents,
} from "./reattachedRun";
import { createAppMount, flushPendingUpdates } from "./renderApp";
import {
  expectCommittedText,
  openDisclosure,
  readyCollapse,
} from "./collapsePanels";
import { expectConsole } from "./expectedConsole";
import { failureArea } from "./failureArea";

import type { ConflictingRun } from "./reattachedRun";
import type { JobHandoff } from "@alcove/console-job-api/jobHandoff";
import type { SharedSigningKey } from "@psi/jobClient/signingIdentityClient";

// The exchange screens touch the router boundary.
vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

// This suite exercises the CONSOLE build (the direct-exchange flow is console-only).
vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../utils/clientConfigMock")).consoleClientConfigMock(
    importOriginal,
  ),
);

// The direct flow drives no browser transport, so the rendezvous functions are
// never called.
vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

const CLIENTS_FILE = {
  name: "clients.csv",
  sizeBytes: 4096,
  modifiedAt: 1_700_000_000_000,
};

const CLIENTS_PROFILE = {
  ...CLIENTS_FILE,
  rowCount: 2,
  columns: ["client_id", "first_name", "last_name", "dob", "program_code"],
  sanitizedColumnPositions: [],
  dateInputFormats: [],
  columnSamples: [
    { column: "client_id", values: ["1", "2"] },
    { column: "first_name", values: ["Ann", "Bo"] },
    { column: "last_name", values: ["Lee", "Ray"] },
    { column: "dob", values: ["01/02/1990", "03/04/1985"] },
    { column: "program_code", values: ["A", "B"] },
  ],
};

const CLIENTS_FIRST_ROWS = {
  columns: CLIENTS_PROFILE.columns,
  rows: [
    ["1", "Ann", "Lee", "01/02/1990", "A"],
    ["2", "Bo", "Ray", "03/04/1985", "B"],
  ],
};

/** The same file read by a delimiter that is not its own: the whole header comes
 * back as one column, the reading a file separated another way produces. */
const ONE_COLUMN_PROFILE = {
  ...CLIENTS_FILE,
  rowCount: 2,
  columns: [CLIENTS_PROFILE.columns.join("|")],
  sanitizedColumnPositions: [],
  dateInputFormats: [],
  columnSamples: [
    {
      column: CLIENTS_PROFILE.columns.join("|"),
      values: ["1|Ann|Lee|01/02/1990|A", "2|Bo|Ray|03/04/1985|B"],
    },
  ],
};

// A valid literal OpenSSH SHA256 fingerprint the host-key probe returns.
const PROBE_FINGERPRINT = `SHA256:${"B".repeat(42)}A`;

interface CapturedRequest {
  url: string;
  method: string;
  body?: string;
}

interface StubOptions {
  /** The keys `POST /api/jobs/signing/shared` names; none when unset. */
  sharedKeys?: Array<SharedSigningKey>;
  sftp?: unknown;
  rendezvous?: unknown;
  /** The body `GET /api/jobs/inputs/profile` serves. Defaults to
   * {@link CLIENTS_PROFILE}. */
  profile?: unknown;
  /** The body that route serves for the `delimiter` it was read by (absent for a
   * read that named none), for a file whose columns differ by choice. Takes
   * precedence over {@link StubOptions.profile}. */
  profileByDelimiter?: (delimiter: string | null) => unknown;
  /** The run status a `GET /api/jobs/job-7` reports. Defaults to `running`; a
   * terminal value (`failed`) lets a discard skip the cancel-and-poll wait and DELETE
   * at once, so a start-over test does not sit through the 15 s discard budget. */
  jobStatus?: string;
  /** The POST /api/jobs/sftp/probe response. Defaults to a 200 ok envelope
   * holding {@link PROBE_FINGERPRINT}. */
  probe?: { status?: number; body?: unknown };
  /** When set, `POST /api/jobs` returns a busy (409) holding this id (the slot is
   * occupied), and the id's status/events routes are served so the client can
   * re-attach to it. `holdProbe` withholds the FIRST status GET (the liveness probe)
   * until `resolveProbe()` is called, so a test can observe the reconnecting interim
   * before the recovery view lands; `probeStatus` sets the HTTP status that status
   * GET returns (a 404 makes the occupant read as gone, so the re-attach falls back
   * to the busy alert). */
  conflict?: ConflictingRun & { holdProbe?: boolean; probeStatus?: number };
  /** The body `GET /api/jobs/:id/handoff` serves (the recurring-run hand-off); a 404
   * when unset, so the panel renders nothing. */
  handoff?: unknown;
  /** The exchange record the job's status route reports. Unset, the body denies
   * availability under `recordUnavailable` below. */
  record?: {
    createdAt: string;
    outcome: string;
    certificateMismatchObserved?: boolean;
  };
  /** Why the status route says it is withholding the record pair, for a body that
   * denies availability. The default is the console's definitive denial, which
   * is what a run that owes no record answers. */
  recordUnavailable?: string;
  /** When true every `DELETE /api/jobs/job-7` is held open until
   * `releaseDeletes()`, so a test can act while a discard is still in flight. */
  holdDeletes?: boolean;
}

/** The same-origin job API, stubbed at the global fetch boundary. Unmatched URLs fall
 * through to the real fetch. */
function stubJobApi(options: StubOptions = {}): {
  captured: Array<CapturedRequest>;
  emitEvent: (event: object) => void;
  closeEvents: () => void;
  resolveProbe: () => void;
  releaseDeletes: () => void;
} {
  const captured: Array<CapturedRequest> = [];
  const encoder = new TextEncoder();
  let sse: ReadableStreamDefaultController<Uint8Array> | undefined;
  const realFetch = window.fetch.bind(window);
  // The gate the held liveness probe (conflict.holdProbe) awaits; the first status
  // GET blocks on it, later ones (record availability) resolve at once.
  let releaseProbe: (() => void) | undefined;
  const probeGate = new Promise<void>((resolve) => {
    releaseProbe = resolve;
  });
  let firstProbeHeld = false;
  let releaseDeletes: (() => void) | undefined;
  const deleteGate = new Promise<void>((resolve) => {
    releaseDeletes = resolve;
  });

  const jsonResponse = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  vi.stubGlobal(
    "fetch",
    (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (!url.startsWith("/api/jobs")) return realFetch(input, init);
      captured.push({
        url,
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      if (url === "/api/jobs/inputs")
        return Promise.resolve(
          jsonResponse({ configured: true, files: [CLIENTS_FILE] }),
        );
      if (url.startsWith("/api/jobs/inputs/profile")) {
        const read = new URL(url, window.location.origin).searchParams.get(
          "delimiter",
        );
        return Promise.resolve(
          jsonResponse(
            options.profileByDelimiter?.(read) ??
              options.profile ??
              CLIENTS_PROFILE,
          ),
        );
      }
      if (url.startsWith("/api/jobs/inputs/first-rows"))
        return Promise.resolve(jsonResponse(CLIENTS_FIRST_ROWS));
      if (url === "/api/jobs/sftp/probe") {
        const probe = options.probe ?? {
          status: 200,
          body: {
            status: "ok",
            fingerprint: PROBE_FINGERPRINT,
            keyType: "ssh-ed25519",
          },
        };
        return Promise.resolve(
          jsonResponse(probe.body ?? {}, probe.status ?? 200),
        );
      }
      if (url === "/api/jobs/sftp")
        return Promise.resolve(
          jsonResponse(options.sftp ?? { configured: false }),
        );
      if (url === "/api/jobs/signing/shared")
        return Promise.resolve(
          jsonResponse({ sharedKeys: options.sharedKeys ?? [] }),
        );
      if (url === "/api/jobs/rendezvous")
        return Promise.resolve(
          jsonResponse(options.rendezvous ?? { configured: false }),
        );
      if (url === "/api/jobs")
        return Promise.resolve(
          conflictHeld(options.conflict, captured)
            ? jsonResponse({ id: options.conflict.jobId }, 409)
            : jsonResponse({ id: "job-7" }, 201),
        );
      if (url.endsWith("/handoff"))
        return Promise.resolve(
          options.handoff !== undefined
            ? jsonResponse(options.handoff)
            : new Response(null, { status: 404 }),
        );
      if (options.conflict !== undefined) {
        const cid = options.conflict.jobId;
        const failed = failedEvents(options.conflict, url, captured);
        if (failed !== undefined) return failed;
        if (url === `/api/jobs/${cid}/events`)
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
        if (url === `/api/jobs/${cid}`) {
          if (options.conflict.probeStatus !== undefined)
            return Promise.resolve(
              new Response(null, { status: options.conflict.probeStatus }),
            );
          const respond = () =>
            jsonResponse({
              status: options.conflict?.status ?? "running",
              recordAvailable: false,
              recordUnavailableReason: "no-record",
            });
          if (options.conflict.holdProbe === true && !firstProbeHeld) {
            firstProbeHeld = true;
            return probeGate.then(respond);
          }
          return Promise.resolve(respond());
        }
      }
      if (url === "/api/jobs/job-7/events")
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
      if (url === "/api/jobs/job-7") {
        if ((init?.method ?? "GET") === "DELETE") {
          const deleted = () => new Response(null, { status: 204 });
          return options.holdDeletes === true
            ? deleteGate.then(deleted)
            : Promise.resolve(deleted());
        }
        return Promise.resolve(
          jsonResponse({
            status: options.jobStatus ?? "running",
            ...(options.record !== undefined
              ? {
                  recordAvailable: true,
                  recordCreatedAt: options.record.createdAt,
                  recordOutcome: options.record.outcome,
                  recordCertificateMismatchObserved:
                    options.record.certificateMismatchObserved ?? false,
                }
              : {
                  recordAvailable: false,
                  recordUnavailableReason:
                    options.recordUnavailable ?? "no-record",
                }),
          }),
        );
      }
      if (url === "/api/jobs/job-7/cancel")
        return Promise.resolve(new Response(null, { status: 202 }));
      return Promise.resolve(new Response(null, { status: 404 }));
    },
  );

  return {
    captured,
    emitEvent: (event) =>
      sse?.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)),
    closeEvents: () => sse?.close(),
    resolveProbe: () => releaseProbe?.(),
    releaseDeletes: () => releaseDeletes?.(),
  };
}

const CONFIGURED_SFTP = {
  configured: true,
  host: "sftp.example.gov",
  port: 2222,
};

const ATTACHMENT_KEY = "alcove-console-last-job";

/** Persist a console strand-recovery record so the recovery panel has a job to
 * offer on mount, the same shape `consoleRecovery.test.ts` writes. */
function persistAttachment(jobId: string): void {
  window.localStorage.setItem(
    ATTACHMENT_KEY,
    JSON.stringify({ v: 1, jobId, seat: "inviter", channel: "sftp" }),
  );
}

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

/** Reach the confirm step: select the mounted file, then continue past the agreed-server step (SFTP is configured
 * and selected by default). */
async function reachConfirm() {
  await page.getByRole("button", { name: "Select clients.csv" }).click();
  await page
    .getByRole("button", { name: "Continue to the agreed server" })
    .click();
  await expect
    .element(page.getByRole("heading", { level: 1, name: "The agreed server" }))
    .toBeInTheDocument();
  await page
    .getByRole("button", { name: "Continue to confirm and start" })
    .click();
  await expect
    .element(page.getByRole("heading", { level: 1, name: "Confirm and start" }))
    .toBeInTheDocument();
}

/** The trust affirmation that gates the start, named apart from the deduplicate
 * control the confirm step offers beside the linkage strategy. */
function trustAffirmation() {
  return page.getByRole("checkbox", {
    name: /I trust the server my partner and I agreed on/,
  });
}

/** The single-pass disclosure alert on the confirm step. */
function singlePassAlert() {
  return page
    .getByRole("status")
    .filter({ hasText: SINGLE_PASS_DISCLOSURE_TITLE });
}

/** This party's own side of the matching cardinality, on the same step. */
function deduplicateControl() {
  return page.getByRole("checkbox", { name: DEDUPLICATE_CONTROL_LABEL });
}

/** The mounted screen's text, polled so a line inside the terms preview's
 * collapsed "Other details" panel is asserted only once that panel commits. Poll
 * for text only that panel holds: a line also shown outside it, as the
 * duplicate-matching headline is, appears before the panel updates. */
function expectPanelText() {
  return expectCommittedText(app.container);
}

/** The terms preview's own text, apart from the confirm step's controls around
 * it: the deduplicate control describes the same cardinality in its own words, so
 * a pin on what the preview does not state is read from the preview alone. */
function inferredTermsText(): string {
  return page.getByRole("region", { name: "Inferred terms" }).element()
    .textContent;
}

describe("direct exchange confirm and start", () => {
  test("the confirm step shows the file's first rows on request", async () => {
    stubJobApi({ sftp: CONFIGURED_SFTP });
    app.render(createElement(DirectExchangeScreen));
    await reachConfirm();
    const firstRows = page.getByRole("button", { name: "Show the first rows" });
    await expect.element(firstRows).toHaveAttribute("aria-expanded", "false");
    expect(app.container.textContent).not.toContain("01/02/1990");
    await firstRows.click();
    await expect
      .element(page.getByRole("cell", { name: "01/02/1990" }))
      .toBeInTheDocument();
  });

  test("previews the inferred terms, gates the start on the affirmation, and runs a zero-setup job", async () => {
    const api = stubJobApi({ sftp: CONFIGURED_SFTP });
    app.render(createElement(DirectExchangeScreen));
    await reachConfirm();

    // The browser-side terms preview renders under the direct-exchange framing: the
    // accurate heading and intro, NOT the invitation flow's false "Exchange proposal"
    // heading or its partner review-and-consent claim (there is no invitation here).
    await expect
      .element(page.getByRole("heading", { name: "Terms your file produces" }))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("no invitation for your partner to review", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain("Exchange proposal");
    expect(app.container.textContent).not.toContain("must review and consent");

    expect(app.container.textContent).not.toContain("Linkage rule set");

    // The two fixed symmetry notices frame the preview.
    await expect
      .element(
        page.getByText("Your partner runs the same step", { exact: false }),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "Record identifier: client_id, the first id column in your file.",
        ),
      )
      .toBeInTheDocument();
    // The disclosure record is shown positively.
    await expect
      .element(page.getByText("writes a disclosure record", { exact: false }))
      .toBeInTheDocument();

    // Run is gated behind the trust affirmation.
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeDisabled();

    await userEvent.fill(
      page.getByLabelText("Your identity (optional)"),
      "County Health",
    );
    await trustAffirmation().click();
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeEnabled();

    await page.getByRole("button", { name: "Start exchange" }).click();

    // The run POSTs a zero-setup intent: mode zeroSetup, the mounted-file REFERENCE,
    // the identity, no connection field, and none of the exchange mode's secret or
    // terms material.
    await vi.waitFor(() => {
      expect(
        api.captured.some(
          (request) => request.url === "/api/jobs" && request.method === "POST",
        ),
      ).toBe(true);
    });
    const post = api.captured.find(
      (request) => request.url === "/api/jobs" && request.method === "POST",
    );
    const intent = JSON.parse(post?.body ?? "{}") as Record<string, unknown>;
    expect(intent.mode).toBe("zeroSetup");
    expect(intent.channel).toBe("sftp");
    expect(intent.inputFile).toEqual({ name: "clients.csv" });
    expect(intent.inputCsv).toBeUndefined();
    expect(intent.identity).toBe("County Health");
    // The strategy is left at the CLI's own default, which a zero-setup run
    // selects by including no flag at all.
    expect(intent.linkageStrategy).toBeUndefined();
    expect(intent.sharedSecret).toBeUndefined();
    expect(intent.linkageTerms).toBeUndefined();
    expect(intent.remote).toBeUndefined();

    // The run advances through the console's event stream to completion.
    await vi.waitFor(() =>
      expect(api.captured.some((r) => r.url === "/api/jobs/job-7/events")).toBe(
        true,
      ),
    );
    api.emitEvent({ v: 1, type: "stage", id: "confirming protocol" });
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange in progress");
    api.emitEvent({ v: 1, type: "finishingRecord" });
    await expect
      .element(
        page.getByText(
          "You can leave this page: the exchange is stopping. If it saves " +
            "an exchange record, you can download it here or on the start " +
            "page once it has stopped.",
        ),
      )
      .toBeVisible();
    api.emitEvent({ v: 1, type: "result", resultWritten: true });
    api.closeEvents();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange complete");
  });

  test("a header the strip emptied is refused by that cause, notice beside it", async () => {
    // The committed profile is the body the console's own parse returns for a
    // header whose middle column is only direction characters
    // (unnamedColumnProfiles). The step will not run that read, so the confirm
    // screen that otherwise states the removal is never reached: the file step
    // states it beside the refusal, which names the removal rather than a
    // trailing comma.
    stubJobApi({
      sftp: CONFIGURED_SFTP,
      profile: { ...CLIENTS_PROFILE, ...CONTROLS_ONLY_HEADER_PROFILE },
    });
    app.render(createElement(DirectExchangeScreen));
    await page.getByRole("button", { name: "Select clients.csv" }).click();

    await expect
      .element(page.getByText("This file has an unnamed column").first())
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("That name held nothing but", { exact: false }).first(),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText("trailing comma", { exact: false }))
      .not.toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "An invisible control character was removed from a column name",
        ),
      )
      .toBeInTheDocument();
    // The quick exchange's terms come from the header, so no declared name.
    expect(app.container.textContent).not.toContain("metadata block");
    // A read the step refuses does not advance it.
    await expect
      .element(page.getByRole("heading", { level: 1, name: "Your file" }))
      .toBeInTheDocument();
  });

  test("profiles and runs by the operator's own field delimiter", async () => {
    // The mounted file is read on the console, so the choice has to reach both
    // the profile pass -- whose columns become this party's linkage terms -- and
    // the run itself, or the operator confirms columns the run does not produce.
    const api = stubJobApi({ sftp: CONFIGURED_SFTP });
    app.render(createElement(DirectExchangeScreen));

    await userEvent.selectOptions(
      page.getByLabelText("How your file separates fields"),
      "|",
    );
    await reachConfirm();
    await trustAffirmation().click();
    await page.getByRole("button", { name: "Start exchange" }).click();

    const profile = api.captured.find((request) =>
      request.url.startsWith("/api/jobs/inputs/profile"),
    );
    expect(profile?.url).toContain("delimiter=%7C");
    await vi.waitFor(() => {
      expect(
        api.captured.some(
          (request) => request.url === "/api/jobs" && request.method === "POST",
        ),
      ).toBe(true);
    });
    const post = api.captured.find(
      (request) => request.url === "/api/jobs" && request.method === "POST",
    );
    expect(
      (JSON.parse(post?.body ?? "{}") as Record<string, unknown>).csvDelimiter,
    ).toBe("|");
  });

  test("changing the delimiter under a committed file voids that commit", async () => {
    // Those columns were read by the previous choice, so the commit taken from
    // them goes, and the one the new choice reads is refused as it would be on
    // its first read.
    const api = stubJobApi({
      sftp: CONFIGURED_SFTP,
      profileByDelimiter: (read) =>
        read === "|"
          ? { ...CLIENTS_PROFILE, ...CONTROLS_ONLY_HEADER_PROFILE }
          : CLIENTS_PROFILE,
    });
    app.render(createElement(DirectExchangeScreen));
    await page.getByRole("button", { name: "Select clients.csv" }).click();
    await page
      .getByRole("button", { name: "Continue to the agreed server" })
      .click();
    await expect
      .element(
        page.getByRole("heading", { level: 1, name: "The agreed server" }),
      )
      .toBeInTheDocument();

    await page.getByRole("button", { name: "Back" }).click();
    await userEvent.selectOptions(
      page.getByLabelText("How your file separates fields"),
      "|",
    );

    await vi.waitFor(() =>
      expect(
        api.captured
          .map(({ url }) => url)
          .filter((url) => url.startsWith("/api/jobs/inputs/profile"))
          .at(-1),
      ).toContain("delimiter=%7C"),
    );
    await expect
      .element(page.getByText("This file has an unnamed column").first())
      .toBeInTheDocument();
    expect(
      page
        .getByRole("button", { name: "Continue to the agreed server" })
        .query(),
    ).toBeNull();
  });

  test("a delimiter the rule refuses holds the step", async () => {
    // A choice the rule refuses reads nothing, so the step cannot go on with
    // the file a previous choice read.
    stubJobApi({ sftp: CONFIGURED_SFTP });
    app.render(createElement(DirectExchangeScreen));
    await page.getByRole("button", { name: "Select clients.csv" }).click();
    await userEvent.selectOptions(
      page.getByLabelText("How your file separates fields"),
      "other",
    );
    await userEvent.fill(
      page.getByLabelText("Field separator character"),
      "||",
    );

    expect(
      page
        .getByRole("button", { name: "Continue to the agreed server" })
        .query(),
    ).toBeNull();
    await expect
      .element(page.getByRole("heading", { level: 1, name: "Your file" }))
      .toBeInTheDocument();
    expect(
      page.getByRole("button", { name: "Show the first rows" }).query(),
    ).toBeNull();

    // The listing's own actions are closed while the choice is refused.
    await page.getByRole("button", { name: "Choose another file" }).click();
    await expect
      .element(page.getByRole("button", { name: "Read again clients.csv" }))
      .toBeDisabled();

    // A delimiter the rule takes reads the file again, and the step goes on.
    await userEvent.fill(page.getByLabelText("Field separator character"), "|");
    await page
      .getByRole("button", { name: "Continue to the agreed server" })
      .click();
    await expect
      .element(
        page.getByRole("heading", { level: 1, name: "The agreed server" }),
      )
      .toBeInTheDocument();
  });

  test("a one-column read is refused on the step that holds the control", async () => {
    // The file is separated by pipes, so a comma read brings its whole header
    // back as one column. The remedy for that reading is the delimiter control,
    // so the step refuses the file where the control is rather than passing it
    // to the confirm preview, whose screen has no such control.
    const api = stubJobApi({
      sftp: CONFIGURED_SFTP,
      profileByDelimiter: (read) =>
        read === "|" ? CLIENTS_PROFILE : ONE_COLUMN_PROFILE,
    });
    app.render(createElement(DirectExchangeScreen));
    await page.getByRole("button", { name: "Select clients.csv" }).click();

    await expect
      .element(
        page
          .getByText(CSV_DELIMITER_SINGLE_COLUMN_REMEDY, { exact: false })
          .first(),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("heading", { level: 1, name: "Your file" }))
      .toBeInTheDocument();

    // The alert names this control, so setting the file's own separator re-reads
    // THAT file where the refusal was raised, rather than sending the operator
    // back through the file list to say the same thing again.
    await userEvent.selectOptions(
      page.getByLabelText("How your file separates fields"),
      "|",
    );
    await expect
      .element(
        page.getByText("client_id, first_name, last_name, dob, program_code"),
      )
      .toBeInTheDocument();
    // The refusal is read off the committed file, so it leaves with the read it
    // described -- on the change itself, before the operator clicks anything.
    expect(app.container.textContent).not.toContain(
      CSV_DELIMITER_SINGLE_COLUMN_REMEDY,
    );

    await page
      .getByRole("button", { name: "Continue to the agreed server" })
      .click();
    await expect
      .element(
        page.getByRole("heading", { level: 1, name: "The agreed server" }),
      )
      .toBeInTheDocument();

    // And the run reads the file by the choice the step settled on, so the
    // columns this party confirmed are the columns it runs.
    await page
      .getByRole("button", { name: "Continue to confirm and start" })
      .click();
    await trustAffirmation().click();
    await page.getByRole("button", { name: "Start exchange" }).click();
    await vi.waitFor(() => {
      expect(
        api.captured.some(
          (request) => request.url === "/api/jobs" && request.method === "POST",
        ),
      ).toBe(true);
    });
    const post = api.captured.find(
      (request) => request.url === "/api/jobs" && request.method === "POST",
    );
    expect(
      (JSON.parse(post?.body ?? "{}") as Record<string, unknown>).csvDelimiter,
    ).toBe("|");
  });

  test("a recovered job stays offered under a refused read, and clears once the file is accepted", async () => {
    // A refused read is still a stored file, so the recovery panel keys off the
    // refusal itself, not only an uncommitted file, to stay on screen through it.
    persistAttachment("job-7");
    stubJobApi({
      sftp: CONFIGURED_SFTP,
      profileByDelimiter: (read) =>
        read === "|" ? CLIENTS_PROFILE : ONE_COLUMN_PROFILE,
    });
    app.render(createElement(DirectExchangeScreen));
    await page.getByRole("button", { name: "Select clients.csv" }).click();

    await expect
      .element(
        page
          .getByText(CSV_DELIMITER_SINGLE_COLUMN_REMEDY, { exact: false })
          .first(),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "An exchange started from this console is still running",
        ),
      )
      .toBeInTheDocument();

    await userEvent.selectOptions(
      page.getByLabelText("How your file separates fields"),
      "|",
    );
    await expect
      .element(
        page.getByText("client_id, first_name, last_name, dob, program_code"),
      )
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: "Continue to the agreed server" })
      .click();
    await expect
      .element(
        page.getByRole("heading", { level: 1, name: "The agreed server" }),
      )
      .toBeInTheDocument();
    expect(
      page
        .getByText("An exchange started from this console is still running", {
          exact: false,
        })
        .query(),
    ).toBeNull();
  });

  test("a one-column detect read is refused, and a named separator answers it", async () => {
    // Detection reads the file itself, so a file it cannot split comes back as
    // the same single column a mis-set separator produces -- and the remedy is
    // the same control.
    stubJobApi({
      sftp: CONFIGURED_SFTP,
      profileByDelimiter: (read) =>
        read === "|" ? CLIENTS_PROFILE : ONE_COLUMN_PROFILE,
    });
    app.render(createElement(DirectExchangeScreen));
    await userEvent.selectOptions(
      page.getByLabelText("How your file separates fields"),
      CSV_DELIMITER_DETECT,
    );
    await page.getByRole("button", { name: "Select clients.csv" }).click();
    await expect
      .element(
        page
          .getByText(CSV_DELIMITER_SINGLE_COLUMN_REMEDY, { exact: false })
          .first(),
      )
      .toBeInTheDocument();

    await userEvent.selectOptions(
      page.getByLabelText("How your file separates fields"),
      "|",
    );
    await expect
      .element(
        page.getByText("client_id, first_name, last_name, dob, program_code"),
      )
      .toBeInTheDocument();
    // The reading that answered the refusal took it off the screen, so the
    // operator is not left acting on an alert they have already acted on.
    expect(app.container.textContent).not.toContain(
      CSV_DELIMITER_SINGLE_COLUMN_REMEDY,
    );

    await page
      .getByRole("button", { name: "Continue to the agreed server" })
      .click();
    await expect
      .element(
        page.getByRole("heading", { level: 1, name: "The agreed server" }),
      )
      .toBeInTheDocument();
  });

  test("names the header positions the console's parse stripped", async () => {
    // The console reads the file on the server, so the positions ride the
    // profile; this spine states them on the confirm screen, the last one before
    // the run, since the file step it came through does not outlive the choice.
    // Positions only -- echoing the header would put the removed characters back
    // into the notice.
    stubJobApi({
      sftp: CONFIGURED_SFTP,
      profile: { ...CLIENTS_PROFILE, sanitizedColumnPositions: [2, 5] },
    });
    app.render(createElement(DirectExchangeScreen));
    await reachConfirm();

    await expect
      .element(
        page.getByText(
          "Invisible control characters removed from column names",
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Columns 2, 5", { exact: false }))
      .toBeInTheDocument();
    // A notice, not a refusal: the run is still reachable behind its affirmation.
    await trustAffirmation().click();
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeEnabled();
  });

  test("a terms mismatch shows clearly through the job-error path", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: linkage terms do not match the partner's inferred terms",
    );
    const api = stubJobApi({ sftp: CONFIGURED_SFTP });
    app.render(createElement(DirectExchangeScreen));
    await reachConfirm();
    await trustAffirmation().click();
    await page.getByRole("button", { name: "Start exchange" }).click();

    await vi.waitFor(() =>
      expect(api.captured.some((r) => r.url === "/api/jobs/job-7/events")).toBe(
        true,
      ),
    );
    // The CLI aborts a two-party term divergence with a category-config error.
    api.emitEvent({
      v: 1,
      type: "error",
      category: "config",
      message: "linkage terms do not match the partner's inferred terms",
    });
    api.closeEvents();
    await expect
      .element(page.getByText("Could not prepare the exchange"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("linkage terms do not match", { exact: false }))
      .toBeInTheDocument();
  });

  test("a run the partner's terms stopped lists the terms and names this page's controls", async () => {
    expectConsole("error", "RelayedTerminalError: the CLI's report");
    const api = stubJobApi({ sftp: CONFIGURED_SFTP });
    app.render(createElement(DirectExchangeScreen));
    await reachConfirm();
    await trustAffirmation().click();
    await page.getByRole("button", { name: "Start exchange" }).click();

    await vi.waitFor(() =>
      expect(api.captured.some((r) => r.url === "/api/jobs/job-7/events")).toBe(
        true,
      ),
    );
    api.emitEvent({
      v: 1,
      type: "error",
      category: "exchange",
      exitCode: 76,
      message: "the CLI's report",
      [ERROR_MESSAGE_CHAIN_FIELD]: ["the CLI's report"],
      nextStep: quickExchangeStep({
        strategy: true,
        ownColumns: [{ label: "phone number", header: "phone" }],
        partnerColumns: [],
        other: false,
      }),
      termsChange: {
        proposalWritten: false,
        firstRun: true,
        otherTerms: [
          "your run uses all keys at once (single-pass), and your partner's " +
            "uses one key at a time (cascade)",
        ],
      },
    });
    api.closeEvents();
    await expect
      .element(
        page.getByRole("group", {
          name: "Your partner's linkage terms and yours differ",
        }),
      )
      .toBeInTheDocument();
    const alert = await failureArea();
    await expect
      .element(
        alert.getByText(
          /both choose it under "How keys are tried"\. Alcove found no phone number column in your partner's file\. Remove the column "phone" from your file\./,
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(
        alert.getByText(
          "Your run uses all keys at once (single-pass), and your partner's " +
            "uses one key at a time (cascade).",
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(alert.getByRole("button", { name: "Start over" }))
      .toBeInTheDocument();
    await expect
      .element(alert.getByText(/--linkage-strategy/))
      .not.toBeInTheDocument();
  });

  test("Start over after a terminal failure frees the slot and re-enables Run", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: linkage terms do not match the partner's inferred terms",
    );
    const api = stubJobApi({ sftp: CONFIGURED_SFTP, jobStatus: "failed" });
    app.render(createElement(DirectExchangeScreen));
    await reachConfirm();
    await trustAffirmation().click();
    await page.getByRole("button", { name: "Start exchange" }).click();

    await vi.waitFor(() =>
      expect(api.captured.some((r) => r.url === "/api/jobs/job-7/events")).toBe(
        true,
      ),
    );
    // A terms mismatch is a terminal, non-retryable (config) failure: the alert
    // offers Start over, not Try again.
    api.emitEvent({
      v: 1,
      type: "error",
      category: "config",
      message: "linkage terms do not match the partner's inferred terms",
    });
    api.closeEvents();
    await expect
      .element(page.getByRole("button", { name: "Start over" }))
      .toBeInTheDocument();

    // A settled failed run confirms this recovery until its record ask lands, and
    // advertises the dialog while it does. This console answers that it holds no
    // record, so the wait is for that answer -- pressing ahead of it would be
    // pressing the confirming form.
    await expect
      .element(page.getByRole("button", { name: "Start over" }))
      .not.toHaveAttribute("data-asks-first");
    await page.getByRole("button", { name: "Start over" }).click();

    // Start over returns to the file step AND discards the failed job, freeing the
    // console's single slot (a DELETE of the occupying job).
    await expect
      .element(page.getByRole("heading", { level: 1, name: "Your file" }))
      .toBeInTheDocument();
    await vi.waitFor(() =>
      expect(
        api.captured.some(
          (r) => r.url === "/api/jobs/job-7" && r.method === "DELETE",
        ),
      ).toBe(true),
    );

    const postsBefore = api.captured.filter(
      (r) => r.url === "/api/jobs" && r.method === "POST",
    ).length;
    await page.getByRole("button", { name: "Choose another file" }).click();
    await page.getByRole("button", { name: "Read again clients.csv" }).click();
    await page
      .getByRole("button", { name: "Continue to the agreed server" })
      .click();
    await page
      .getByRole("button", { name: "Continue to confirm and start" })
      .click();
    await expect
      .element(
        page.getByRole("heading", { level: 1, name: "Confirm and start" }),
      )
      .toBeInTheDocument();
    await trustAffirmation().click();
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeEnabled();
    await page.getByRole("button", { name: "Start exchange" }).click();
    await vi.waitFor(() =>
      expect(
        api.captured.filter((r) => r.url === "/api/jobs" && r.method === "POST")
          .length,
      ).toBe(postsBefore + 1),
    );
  });

  test("a no-show with a file of this side's name offers Start over beside Try again", async () => {
    const cliMessage =
      "Your partner did not arrive in the shared folder on the SFTP server " +
      "within 90 seconds, and a file with this side's name appeared in it.";
    expectConsole("error", `RelayedSelfExplainingError: ${cliMessage}`);
    const api = stubJobApi({ sftp: CONFIGURED_SFTP, jobStatus: "failed" });
    app.render(createElement(DirectExchangeScreen));
    await reachConfirm();
    await trustAffirmation().click();
    await page.getByRole("button", { name: "Start exchange" }).click();

    await vi.waitFor(() =>
      expect(api.captured.some((r) => r.url === "/api/jobs/job-7/events")).toBe(
        true,
      ),
    );
    api.emitEvent({
      v: 1,
      type: "error",
      category: "exchange",
      message: cliMessage,
      recoveryHint: true,
      exitCode: 69,
      cause: {
        kind: "partner-never-arrived",
        channel: "sftp",
        waitedMs: 90000,
        sharedName: true,
      },
    });
    api.closeEvents();
    await expect
      .element(page.getByText("Both sides may be using the same name"))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Try again" }))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Start over" }))
      .toBeInTheDocument();
  });

  test("a server that cannot be reached offers the connection's step beside Try again, and Edit connection there holds it", async () => {
    const cliMessage = "The SFTP server sftp.example.gov did not answer.";
    expectConsole("error", `RelayedSelfExplainingError: ${cliMessage}`);
    const api = stubJobApi({
      sftp: {
        ...CONFIGURED_SFTP,
        username: "linkage",
        hostKeyFingerprint: `SHA256:${"A".repeat(43)}`,
      },
      jobStatus: "failed",
    });
    app.render(createElement(DirectExchangeScreen));
    await reachConfirm();
    await trustAffirmation().click();
    await page.getByRole("button", { name: "Start exchange" }).click();
    await vi.waitFor(() =>
      expect(api.captured.some((r) => r.url === "/api/jobs/job-7/events")).toBe(
        true,
      ),
    );
    api.emitEvent({
      v: 1,
      type: "error",
      category: "exchange",
      message: cliMessage,
      recoveryHint: true,
      exitCode: 69,
      cause: {
        kind: "sftp-server-unreachable",
        host: "sftp.example.gov",
        port: 22,
        failure: "no-connection",
        code: "ECONNREFUSED",
      },
    });
    api.closeEvents();
    await expect
      .element(page.getByText("The SFTP server could not be reached"))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Try again" }))
      .toBeEnabled();
    // The run's record ask has landed, so Start over acts without asking first.
    await expect
      .element(page.getByRole("button", { name: "Start over" }))
      .not.toHaveAttribute("data-asks-first");
    await page.getByRole("button", { name: "Start over" }).click();
    await page
      .getByRole("button", { name: "Continue to the agreed server" })
      .click();
    await page.getByRole("button", { name: "Edit connection" }).click();
    await expect
      .element(page.getByLabelText("Username"))
      .toHaveValue("linkage");
  });

  test("an invalid identity names the fault at the field and blocks Run", async () => {
    stubJobApi({ sftp: CONFIGURED_SFTP });
    app.render(createElement(DirectExchangeScreen));
    await reachConfirm();
    // Affirm first, so the identity guard is the only thing gating Run.
    await trustAffirmation().click();
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeEnabled();

    // A leading-dash label is refused inline (the intent schema would 400 it, which
    // failureFor would misattribute to the file/SFTP destination) and Run is disabled.
    await userEvent.fill(
      page.getByLabelText("Your identity (optional)"),
      "-county",
    );
    await expect
      .element(page.getByText("Identity cannot begin with a dash"))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeDisabled();

    // Correcting it clears the error and re-enables Run.
    await userEvent.fill(
      page.getByLabelText("Your identity (optional)"),
      "county-health",
    );
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeEnabled();
    expect(app.container.textContent).not.toContain(
      "Identity cannot begin with a dash",
    );
  });

  test("single-pass discloses its tradeoff, reshapes the preview, and rides the run", async () => {
    const api = stubJobApi({ sftp: CONFIGURED_SFTP });
    app.render(createElement(DirectExchangeScreen));
    await reachConfirm();

    // The default is the CLI's, and it raises no disclosure of its own.
    await expect
      .element(page.getByRole("radio", { name: "One key at a time" }))
      .toBeChecked();
    expect(app.container.textContent).not.toContain(
      SINGLE_PASS_DISCLOSURE_TITLE,
    );
    // Both parties infer their own terms here, so the screen says the choice has
    // to be the same on both sides.
    expect(app.container.textContent).toContain(
      DIRECT_LINKAGE_STRATEGY_AGREEMENT_NOTICE,
    );

    await page.getByRole("radio", { name: "All keys at once" }).click();
    await expect
      .element(page.getByText(SINGLE_PASS_DISCLOSURE_TITLE))
      .toBeInTheDocument();
    expect(singlePassAlert().element().textContent).not.toContain(
      SINGLE_PASS_TERMS_STATEMENT,
    );
    expect(
      app.container.textContent.split(SINGLE_PASS_TERMS_STATEMENT).length,
    ).toBe(2);
    // The preview is the terms the run uses, so the terms panel exposes the
    // strategy too rather than showing the cascade the run does not use.
    expect(app.container.textContent).toContain(
      "This exchange tries all keys at once",
    );

    await trustAffirmation().click();
    await page.getByRole("button", { name: "Start exchange" }).click();
    await vi.waitFor(() => {
      expect(
        api.captured.some(
          (request) => request.url === "/api/jobs" && request.method === "POST",
        ),
      ).toBe(true);
    });
    const post = api.captured.find(
      (request) => request.url === "/api/jobs" && request.method === "POST",
    );
    const intent = JSON.parse(post?.body ?? "{}") as Record<string, unknown>;
    expect(intent.linkageStrategy).toBe("single-pass");
  });

  test("single-pass keeps the statement in its alert where the file's refusal replaces the preview", async () => {
    stubJobApi({
      sftp: CONFIGURED_SFTP,
      profile: {
        ...CLIENTS_PROFILE,
        columns: ["notes", "comment"],
        columnSamples: [
          { column: "notes", values: ["a", "b"] },
          { column: "comment", values: ["c", "d"] },
        ],
      },
    });
    app.render(createElement(DirectExchangeScreen));
    await reachConfirm();

    await page.getByRole("radio", { name: "All keys at once" }).click();
    await expect.element(singlePassAlert()).toBeInTheDocument();
    expect(singlePassAlert().element().textContent).toContain(
      SINGLE_PASS_TERMS_STATEMENT,
    );
    expect(
      app.container.textContent.split(SINGLE_PASS_TERMS_STATEMENT).length,
    ).toBe(2);
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeDisabled();
  });

  test("this party's deduplicate reshapes the preview and rides the run", async () => {
    const api = stubJobApi({ sftp: CONFIGURED_SFTP });
    app.render(createElement(DirectExchangeScreen));
    await reachConfirm();

    // The closed default, which is what a run with no flag at all applies. The
    // seat holds no invitation, so the sentence names the operator and its
    // partner rather than the two declared roles.
    await expect.element(deduplicateControl()).not.toBeChecked();
    expect(app.container.textContent).toContain(DIRECT_DEDUPLICATE_SIDE_NOTICE);
    // The grouping a candidate set makes needs both sides, and this party has
    // declared neither yet, so the sentence is not on screen.
    expect(app.container.textContent).not.toContain(
      CONSENT_FACTS.candidateSetChainsGrouping.note,
    );
    await expectPanelText().toContain(
      "No more than one of your records matches a single one of your partner's records.",
    );
    // One direction only: how many of the PARTNER's records may match a single
    // one of this party's follows that party's own declaration, made on its own
    // run, so the preview bounds this party's side and asserts nothing about it.
    expect(inferredTermsText()).not.toContain(
      "matches at most one of your partner's",
    );

    await deduplicateControl().click();
    // What the grouping discloses and the direction it runs in, both in the
    // roles this seat's reader holds: the partner declares its own side on its
    // own run, so nothing here asserts that side is never grouped.
    await expectPanelText().toContain(
      DEDUPLICATE_PARTNER_DECLARED_DISCLOSURE_STATEMENT,
    );
    // The preview is the terms the run presents, so the terms panel states this
    // party's own selection rather than the one-to-one match it does not run.
    expect((await readyCollapse("Other details")).textContent).toContain(
      "More than one of your records may match a single one of your partner's",
    );
    expect(app.container.textContent).toContain(
      DEDUPLICATE_PARTNER_DECLARED_SIDE_NOTE,
    );
    expect(app.container.textContent).not.toContain(
      DEDUPLICATE_SHARED_RESULT_DISCLOSURE_STATEMENT,
    );
    expect(app.container.textContent).not.toContain(
      DEDUPLICATE_ACCEPTOR_SIDE_NOTE,
    );
    // What the inferred keys group once the partner sets its own side too: the
    // built-in rule set declares a key matched in either order, which is a
    // candidate set, so this spine reaches the grouping with no key authoring
    // at all. Stated in the same words as the two CLI surfaces and the accept
    // screen, and only for the side this party has now declared.
    expect(app.container.textContent).toContain(
      CONSENT_FACTS.candidateSetChainsGrouping.note,
    );

    await trustAffirmation().click();
    await page.getByRole("button", { name: "Start exchange" }).click();
    await vi.waitFor(() => {
      expect(
        api.captured.some(
          (request) => request.url === "/api/jobs" && request.method === "POST",
        ),
      ).toBe(true);
    });
    const post = api.captured.find(
      (request) => request.url === "/api/jobs" && request.method === "POST",
    );
    const intent = JSON.parse(post?.body ?? "{}") as Record<string, unknown>;
    expect(intent.deduplicate).toBe(true);
  });

  test("no pair this step can author is named as one the run refuses", async () => {
    // The step states the combination the run would refuse if the partner
    // declared the term too. Every strategy this build ships pairs every
    // cardinality a `deduplicate` pair resolves to, so there is nothing to
    // state under either -- and Run is held by neither.
    stubJobApi({ sftp: CONFIGURED_SFTP });
    app.render(createElement(DirectExchangeScreen));
    await reachConfirm();
    await deduplicateControl().click();
    expect(app.container.textContent).not.toContain(
      "does not match a many-to-many cardinality",
    );

    await page.getByRole("radio", { name: "All keys at once" }).click();
    expect(app.container.textContent).not.toContain(
      "If your partner sets this too, the exchange stops",
    );
    expect(app.container.textContent).not.toContain(
      "does not match a many-to-many cardinality",
    );

    await trustAffirmation().click();
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeEnabled();
  });
});

describe("console direct re-attaches on a busy create", () => {
  const REATTACH_HANDOFF = {
    mode: "zeroSetup",
    channel: "sftp",
    usedKeyFile: false,
    credentialPasted: false,
    usedSigningIdentity: false,
    bindPaths: [],
    template: {
      kind: "command",
      argv: ["alcove", "exchange", "clients.csv", "./"],
    },
  } satisfies JobHandoff;

  test("a 409 at run re-attaches with recovery copy, not the busy alert", async () => {
    expectConsole(
      "error",
      "JobApiRequestError: POST /api/jobs failed with status 409",
    );
    // The slot is occupied: the create 409s holding the live occupant's id.
    const api = stubJobApi({
      sftp: CONFIGURED_SFTP,
      conflict: { jobId: "job-live", status: "running" },
      handoff: REATTACH_HANDOFF,
    });
    app.render(createElement(DirectExchangeScreen));
    await reachConfirm();
    await trustAffirmation().click();
    await page.getByRole("button", { name: "Start exchange" }).click();

    // The busy create re-attaches to the occupying exchange under recovery-style
    // copy instead of dead-ending on the "already running an exchange" busy alert.
    await expect
      .element(
        page.getByRole("heading", {
          level: 1,
          name: "An exchange started from this console is still running",
        }),
      )
      .toBeInTheDocument();
    // The lead reads twice -- the polite region announces it, the visible notice
    // leads with it -- so the visible one is the last of the two.
    await expect
      .element(
        page
          .getByText("You are back on an exchange this console already holds.")
          .last(),
      )
      .toBeVisible();
    await expect
      .element(page.getByTestId("reattach-announcement"))
      .toMatchTextContent(
        "You are back on an exchange this console already holds.",
      );
    // Body text unique to the visible notice, absent from the hidden
    // announcement region, so this fails if the notice itself never mounts.
    await expect
      .element(
        page.getByText(
          "This exchange was already running here - from another tab or an earlier visit - so you are watching it rather than starting a new one.",
        ),
      )
      .toBeVisible();
    expect(
      page
        .getByText("This console is already running an exchange", {
          exact: false,
        })
        .query(),
    ).toBeNull();

    // The resolved id was probed live and its event stream re-attached to, and the
    // strand-recovery record now names it (a server-created orphan becomes
    // recoverable). Direct's symmetric run rides the inviter seat.
    await vi.waitFor(() =>
      expect(
        api.captured.some((r) => r.url === "/api/jobs/job-live/events"),
      ).toBe(true),
    );
    expect(
      JSON.parse(
        window.localStorage.getItem("alcove-console-last-job") ?? "null",
      ),
    ).toMatchObject({ jobId: "job-live", seat: "inviter" });

    // The replay's terminal result heads the surface finished (recovery copy, not
    // the fresh-run "Exchange complete" title) yet still shows the completion
    // affordances: the results summary panel AND the recurring-run hand-off, the
    // console's graduation payoff.
    api.emitEvent({ v: 1, type: "result", resultWritten: true });
    api.closeEvents();
    await expect
      .element(
        page.getByRole("heading", {
          level: 1,
          name: "An exchange started from this console has finished",
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Exchange complete", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("heading", { name: "Run this exchange on a schedule" }),
      )
      .toBeInTheDocument();
  });

  async function reattach(events?: ConflictingRun["events"]) {
    expectConsole(
      "error",
      "JobApiRequestError: POST /api/jobs failed with status 409",
    );
    const api = stubJobApi({
      sftp: CONFIGURED_SFTP,
      conflict: { jobId: "job-live", status: "failed", events },
    });
    app.render(createElement(DirectExchangeScreen));
    await reachConfirm();
    await trustAffirmation().click();
    await page.getByRole("button", { name: "Start exchange" }).click();
    return api;
  }

  test("a run whose events this page lost says it may still be going", async () => {
    const api = stubJobApi({ sftp: CONFIGURED_SFTP });
    loseOwnRunEvents();
    app.render(createElement(DirectExchangeScreen));
    await reachConfirm();
    await trustAffirmation().click();
    await page.getByRole("button", { name: "Start exchange" }).click();
    await expectOwnRunLost(api, "Exchange may still be running");
  });

  test.each([
    { left: "a folder", folderLeft: true },
    { left: "no folder", folderLeft: false },
  ])(
    "a run the console no longer has, which left $left, says that it may have sent data, and deletes nothing to try again",
    async ({ folderLeft }) => {
      const api = stubJobApi({ sftp: CONFIGURED_SFTP });
      forgetOwnRun({ folderLeft });
      app.render(createElement(DirectExchangeScreen));
      await reachConfirm();
      await trustAffirmation().click();
      await page.getByRole("button", { name: "Start exchange" }).click();
      await expectOwnRunGone(api, { folderLeft });
    },
  );

  test("a re-attached run that failed is discarded for the exchange set up here", async () => {
    await expectReattachedRunDiscardedForOwnExchange(app, await reattach());
  });

  test("a re-attached run the console no longer has says that it may have sent data, and leaves the exchange set up here to start", async () => {
    expectConsole("error", /^JobApiRequestError: .*404/);
    await expectGoneRunLeavesOwnExchange(app, await reattach("gone"));
  });

  test.each(LEFT_FOR_START_PAGE)(
    "a re-attached run stopped on $failure is left for the start page to explain",
    async (left) => {
      expectConsole("error", `RelayedTerminalError: ${left.event.message}`);
      await expectReattachedRunLeftForStartPage(app, await reattach(), left);
    },
  );

  test("a busy create shows an announced reconnecting interim before the recovery view", async () => {
    expectConsole(
      "error",
      "JobApiRequestError: POST /api/jobs failed with status 409",
    );
    // Hold the liveness probe so the reconnecting interim is observable.
    const api = stubJobApi({
      sftp: CONFIGURED_SFTP,
      conflict: { jobId: "job-live", status: "running", holdProbe: true },
    });
    app.render(createElement(DirectExchangeScreen));
    await reachConfirm();
    await trustAffirmation().click();
    await page.getByRole("button", { name: "Start exchange" }).click();

    // The moment the 409 is known -- before the probe settles -- the surface heads
    // reconnecting and announces it in a live region, killing the fresh-run flash.
    await expect
      .element(
        page.getByRole("heading", {
          level: 1,
          name: "Reconnecting to your exchange",
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByTestId("reattach-announcement"))
      .toMatchTextContent(
        "Reconnecting to the exchange this console already holds",
      );
    // The visible notice holds no live role of its own: the region announces,
    // and the notice's body stays in reading order.
    expect(
      page
        .getByText("This console already holds an exchange", { exact: false })
        .element()
        .closest('[role="status"], [role="alert"]'),
    ).toBeNull();
    // No fresh-run keep-open framing flashes during the interim.
    expect(page.getByText("Keep this tab open.").query()).toBeNull();

    // Releasing the probe resolves the interim into the full recovery view.
    api.resolveProbe();
    await expect
      .element(
        page.getByRole("heading", {
          level: 1,
          name: "An exchange started from this console is still running",
        }),
      )
      .toBeInTheDocument();
    await vi.waitFor(() =>
      expect(
        api.captured.some((r) => r.url === "/api/jobs/job-live/events"),
      ).toBe(true),
    );
  });

  test("falls back to the busy alert when the occupant is not live", async () => {
    expectConsole(
      "error",
      "JobApiRequestError: POST /api/jobs failed with status 409",
    );
    // The 409 names an occupant, but the liveness probe 404s (gone): no live
    // exchange to re-attach to, so the surface falls back to today's busy alert.
    stubJobApi({
      sftp: CONFIGURED_SFTP,
      conflict: { jobId: "job-live", probeStatus: 404 },
    });
    app.render(createElement(DirectExchangeScreen));
    await reachConfirm();
    await trustAffirmation().click();
    await page.getByRole("button", { name: "Start exchange" }).click();

    await expect
      .element(page.getByText("This console is already running an exchange"))
      .toBeInTheDocument();
    // No recovery framing: the fallback is the plain busy alert, not the re-attach
    // view.
    expect(
      page
        .getByText("You are back on an exchange this console already holds.")
        .query(),
    ).toBeNull();
  });
});

describe("direct exchange transport step", () => {
  test("with no rendezvous mount the shared-directory option is disabled", async () => {
    stubJobApi({ sftp: CONFIGURED_SFTP, rendezvous: { configured: false } });
    app.render(createElement(DirectExchangeScreen));
    await page.getByRole("button", { name: "Select clients.csv" }).click();
    await page
      .getByRole("button", { name: "Continue to the agreed server" })
      .click();
    await expect
      .element(
        page.getByRole("heading", { level: 1, name: "The agreed server" }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("radio", { name: "An SFTP server" }))
      .toBeChecked();
    await expect
      .element(page.getByLabelText("A shared folder", { exact: false }))
      .toBeDisabled();
  });

  test("names the shared directory the console reported a name for", async () => {
    stubJobApi({
      sftp: { configured: false },
      rendezvous: {
        configured: true,
        locator: "agency-a-agency-b",
        folderName: "agency-a-agency-b",
      },
    });
    app.render(createElement(DirectExchangeScreen));
    await page.getByRole("button", { name: "Select clients.csv" }).click();
    await page
      .getByRole("button", { name: "Continue to the agreed server" })
      .click();
    await page
      .getByRole("radio", { name: "A shared folder", exact: false })
      .click();
    await expect
      .element(page.getByText("agency-a-agency-b", { exact: false }))
      .toBeInTheDocument();
  });

  test("a shared directory that holds the working folder raises the notice", async () => {
    stubJobApi({
      sftp: { configured: false },
      rendezvous: {
        configured: true,
        locator: "work",
        folderName: "work",
        sharesDataRoot: true,
        sharesDataRootUncertain: false,
      },
    });
    app.render(createElement(DirectExchangeScreen));
    await page.getByRole("button", { name: "Select clients.csv" }).click();
    await page
      .getByRole("button", { name: "Continue to the agreed server" })
      .click();
    await page
      .getByRole("radio", { name: "A shared folder", exact: false })
      .click();
    await expect
      .element(page.getByText("The shared folder holds your own files").last())
      .toBeInTheDocument();
    // No invitation is minted here, so the notice states no partner-facing name.
    expect(
      page
        .getByText("an invitation from it gives your partner", { exact: false })
        .query(),
    ).toBeNull();
  });

  test("a signing key in the shared directory is warned of beside Start, which stays available", async () => {
    stubJobApi({
      sftp: { configured: false },
      rendezvous: { configured: true, locator: "work", sharesDataRoot: true },
      sharedKeys: [{ place: "workingFolder" }],
    });
    app.render(createElement(DirectExchangeScreen));
    await page.getByRole("button", { name: "Select clients.csv" }).click();
    await page
      .getByRole("button", { name: "Continue to the agreed server" })
      .click();
    await page
      .getByRole("radio", { name: "A shared folder", exact: false })
      .click();
    await page
      .getByRole("button", { name: "Continue to confirm and start" })
      .click();
    await expect
      .element(page.getByText(SHARED_SIGNING_KEY_TITLE))
      .toBeInTheDocument();
    await trustAffirmation().click();
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeEnabled();
  });

  test("names no shared directory where the console could not name one", async () => {
    // A fixed mount point is not the folder's name, so the line
    // says only that the exchange runs through the mounted directory.
    stubJobApi({
      sftp: { configured: false },
      rendezvous: { configured: true, locator: "rendezvous" },
    });
    app.render(createElement(DirectExchangeScreen));
    await page.getByRole("button", { name: "Select clients.csv" }).click();
    await page
      .getByRole("button", { name: "Continue to the agreed server" })
      .click();
    await page
      .getByRole("radio", { name: "A shared folder", exact: false })
      .click();
    await expect
      .element(page.getByText("Runs through the shared folder mounted on this"))
      .toBeInTheDocument();
    expect(page.getByText("rendezvous", { exact: true }).query()).toBeNull();
  });

  test("a split rendezvous holds Continue until retain mode is on", async () => {
    // The mounts and the retain choice are settled on separate cards of this one
    // step, so the precondition is re-asked at its exit rather than inside a card
    // the operator has already left.
    stubJobApi({
      sftp: { configured: false },
      rendezvous: {
        configured: true,
        split: true,
        locator: "from-partner",
        folderName: "from-partner",
        outboundLocator: "to-partner",
        outboundFolderName: "to-partner",
      },
    });
    app.render(createElement(DirectExchangeScreen));
    await page.getByRole("button", { name: "Select clients.csv" }).click();
    await page
      .getByRole("button", { name: "Continue to the agreed server" })
      .click();
    await page
      .getByRole("radio", { name: "A shared folder", exact: false })
      .click();
    await expect
      .element(
        page.getByRole("button", { name: "Continue to confirm and start" }),
      )
      .toBeDisabled();
    // Stated in full beside the cards, and the sentence at the button names which
    // of them to go back to.
    expect(app.container.textContent).toContain(
      SPLIT_RENDEZVOUS_RETAIN_REQUIREMENT,
    );
    await expect
      .element(
        page.getByText('Turn on "Keep every exchange file" above to continue.'),
      )
      .toBeInTheDocument();

    await openDisclosure(/How files are handled/);
    await page.getByLabelText("Keep every exchange file").click();
    await expect
      .element(
        page.getByRole("button", { name: "Continue to confirm and start" }),
      )
      .toBeEnabled();
  });
});

describe("direct exchange file-handling gate", () => {
  /** Reach the agreed-server step (SFTP is configured, so it is selected) and open
   * the file-handling card the way an operator does. */
  async function openExchangeFiles() {
    await page.getByRole("button", { name: "Select clients.csv" }).click();
    await page
      .getByRole("button", { name: "Continue to the agreed server" })
      .click();
    await expect
      .element(
        page.getByRole("heading", { level: 1, name: "The agreed server" }),
      )
      .toBeInTheDocument();
    // The disclosure's accessible name has its collapsed summary, so match on
    // the label rather than the whole name.
    await openDisclosure(/How files are handled/);
  }

  test("states the bilateral agreement as soon as retain mode goes on", async () => {
    stubJobApi({ sftp: CONFIGURED_SFTP });
    app.render(createElement(DirectExchangeScreen));
    await openExchangeFiles();
    expect(app.container.textContent).not.toContain(
      RETAIN_MODE_BILATERAL_NOTICE,
    );

    await page.getByLabelText("Keep every exchange file").click();

    // Stated while the operator can still act on it -- by telling their partner --
    // rather than after the two sides fail to meet.
    await expect
      .element(page.getByText("Both sides must set this", { exact: true }))
      .toBeInTheDocument();
    expect(app.container.textContent).toContain(RETAIN_MODE_BILATERAL_NOTICE);
    // Retain mode alone is admissible: the notice is not a blocked state.
    await expect
      .element(
        page.getByRole("button", { name: "Continue to confirm and start" }),
      )
      .toBeEnabled();
  });

  test("writing without renaming states its caveat and summarizes the closed card", async () => {
    stubJobApi({ sftp: CONFIGURED_SFTP });
    app.render(createElement(DirectExchangeScreen));
    await openExchangeFiles();
    expect(app.container.textContent).not.toContain(
      WRITE_WITHOUT_RENAMING_NOTICE,
    );

    await page.getByLabelText("Write files without renaming them").click();
    await expect
      .element(page.getByLabelText("Write files without renaming them"))
      .toBeChecked();
    expect(app.container.textContent).toContain(WRITE_WITHOUT_RENAMING_NOTICE);
    await expect
      .element(page.getByLabelText("Keep every exchange file"))
      .not.toBeChecked();

    await page.getByRole("button", { name: /How files are handled/ }).click();
    await expect
      .element(page.getByText("Writing without renaming"))
      .toBeInTheDocument();
  });

  test("an inadmissible draft blocks Continue and says why on the field", async () => {
    stubJobApi({ sftp: CONFIGURED_SFTP });
    app.render(createElement(DirectExchangeScreen));
    await openExchangeFiles();

    // A party name needs timestamped filenames, which the library requires and
    // the card reports on the field, once it is left.
    await userEvent.fill(page.getByLabelText("Name for this side"), "clinic-a");
    await userEvent.tab();
    await expect
      .element(page.getByLabelText("Name for this side"))
      .toHaveAccessibleDescription(
        /^"Name for this side" needs timestamped filenames\./,
      );
    await expect
      .element(
        page.getByRole("button", { name: "Continue to confirm and start" }),
      )
      .toBeDisabled();

    // Satisfying the library's dependency clears the problem and the gate
    // together.
    await userEvent.selectOptions(
      page.getByLabelText("Timestamped filenames"),
      "on",
    );
    await expect
      .element(
        page.getByRole("button", { name: "Continue to confirm and start" }),
      )
      .toBeEnabled();
    await expect
      .element(page.getByLabelText("Name for this side"))
      .not.toBeInvalid();
  });
});

/** Reach the agreed-server step with SFTP unconfigured, then open the authoring
 * form and fill host + username so the probe can run. */
async function openDirectServerForm() {
  await page.getByRole("button", { name: "Select clients.csv" }).click();
  await page
    .getByRole("button", { name: "Continue to the agreed server" })
    .click();
  await expect
    .element(page.getByRole("heading", { level: 1, name: "The agreed server" }))
    .toBeInTheDocument();
  await page.getByRole("button", { name: "Set up connection" }).click();
  await userEvent.fill(
    page.getByLabelText("SFTP server address"),
    "sftp.agreed.example",
  );
  await userEvent.fill(page.getByLabelText("Username"), "linkage");
}

describe("direct exchange remote directory", () => {
  test.each([
    ["a . segment", "/exchange/./in", "cannot use . or .. in this folder"],
    ["a .. segment", "exchange/../in", "cannot use . or .. in this folder"],
    ["the root /", "/", "cannot use / as this folder"],
  ])(
    "%s is refused at the field and saves nothing",
    async (_label, directory, message) => {
      const api = stubJobApi({ sftp: { configured: false } });
      app.render(createElement(DirectExchangeScreen));
      await openDirectServerForm();
      await userEvent.fill(
        page.getByLabelText("Folder", { exact: true }),
        directory,
      );
      await page.getByRole("button", { name: "Save connection" }).click();
      await expect
        .element(page.getByLabelText("Folder", { exact: true }))
        .toHaveAccessibleDescription(expect.stringContaining(message));
      expect(
        api.captured.some(
          (request) =>
            request.url === "/api/jobs/sftp" && request.method === "PUT",
        ),
      ).toBe(false);
    },
  );
});

test("a quick exchange's separate folders are not saved until the folder to write to is entered", async () => {
  const api = stubJobApi({ sftp: { configured: false } });
  app.render(createElement(DirectExchangeScreen));
  await openDirectServerForm();
  await userEvent.fill(
    page.getByLabelText("Folder", { exact: true }),
    "/exchange/in",
  );
  const missing = page.getByText(SPLIT_DIRECTORY_OUTBOUND_REQUIREMENT);
  await page.getByRole("button", { name: "Use separate folders" }).click();
  await page.getByRole("button", { name: "Save connection" }).click();
  await expect.element(missing).toBeVisible();
  expect(
    api.captured.some(
      (request) => request.url === "/api/jobs/sftp" && request.method === "PUT",
    ),
  ).toBe(false);

  await page.getByRole("button", { name: "Use one folder" }).click();
  await expect.element(missing).not.toBeInTheDocument();
});

describe("direct exchange saved connection a quick exchange refuses", () => {
  /** Select the mounted file and go on to the agreed-server step. */
  async function reachServerStep() {
    await page.getByRole("button", { name: "Select clients.csv" }).click();
    await page
      .getByRole("button", { name: "Continue to the agreed server" })
      .click();
    await expect
      .element(
        page.getByRole("heading", { level: 1, name: "The agreed server" }),
      )
      .toBeInTheDocument();
  }

  test.each([
    [
      "a dot-segment directory",
      { path: "/exchange/../in", zeroSetupRefusal: "sftp-url-directory" },
      "The saved SFTP connection's folder cannot be used",
      "A quick exchange's folder must be a folder under / with no . or .. parts. Choose Edit connection and enter a folder like /exchange/in.",
    ],
  ])(
    "%s shows job create's refusal and withholds Continue",
    async (_label, saved, title, message) => {
      stubJobApi({ sftp: { ...CONFIGURED_SFTP, ...saved } });
      app.render(createElement(DirectExchangeScreen));
      await reachServerStep();

      await expect
        .element(
          page.getByRole("status").filter({ hasText: `${title}. ${message}` }),
        )
        .toBeInTheDocument();
      await expect
        .element(page.getByText(title, { exact: true }))
        .toBeInTheDocument();
      await expect
        .element(page.getByText("Needs a change"))
        .toBeInTheDocument();
      expect(page.getByText("Ready to try").query()).toBeNull();
      expect(
        page
          .getByRole("button", { name: "Continue to confirm and start" })
          .query(),
      ).toBeNull();
      await expect
        .element(page.getByRole("button", { name: "Edit connection" }))
        .toBeInTheDocument();
    },
  );

  test("a connection over separate folders turns keeping every file on for the run", async () => {
    const api = stubJobApi({
      sftp: {
        ...CONFIGURED_SFTP,
        inboundPath: "/exchange/in",
        outboundPath: "/exchange/out",
      },
    });
    app.render(createElement(DirectExchangeScreen));
    await reachServerStep();

    await expect.element(page.getByText("Ready to try")).toBeInTheDocument();
    await openDisclosure(/How files are handled/);
    const keep = page.getByLabelText("Keep every exchange file");
    await expect.element(keep).toBeChecked();
    await expect.element(keep).toBeDisabled();
    await expect
      .element(page.getByText(SPLIT_PAIR_RETAIN_LOCKED_REASON))
      .toBeInTheDocument();

    await page
      .getByRole("button", { name: "Continue to confirm and start" })
      .click();
    await trustAffirmation().click();
    await page.getByRole("button", { name: "Start exchange" }).click();
    await vi.waitFor(() => {
      const post = api.captured.find(
        (request) => request.url === "/api/jobs" && request.method === "POST",
      );
      expect(JSON.parse(post?.body ?? "{}")).toMatchObject({
        options: { retainFiles: true },
      });
    });
  });

  test("a connection a quick exchange runs stays ready to try", async () => {
    stubJobApi({ sftp: { ...CONFIGURED_SFTP, path: "/exchange/in" } });
    app.render(createElement(DirectExchangeScreen));
    await reachServerStep();

    await expect.element(page.getByText("Ready to try")).toBeInTheDocument();
    expect(page.getByText("Needs a change").query()).toBeNull();
    await expect
      .element(
        page.getByRole("button", { name: "Continue to confirm and start" }),
      )
      .toBeEnabled();
  });
});

describe("direct exchange host-key probe (direct ceremony)", () => {
  test("the interstitial and out-of-band affirmation gate the fill", async () => {
    // SFTP unconfigured so the authoring form (with its probe) is reachable.
    stubJobApi({ sftp: { configured: false } });
    app.render(createElement(DirectExchangeScreen));
    await openDirectServerForm();

    await page
      .getByRole("button", { name: "Read fingerprint from server" })
      .click();
    await expect
      .element(page.getByText("The server presented this fingerprint"))
      .toBeInTheDocument();
    // The heavier Direct ceremony: an alert-weight interstitial naming the host key
    // as the only protection (a body phrase unique to the interstitial).
    await expect
      .element(
        page.getByText("no shared secret and no separate encryption", {
          exact: false,
        }),
      )
      .toBeInTheDocument();

    // Fill is gated behind the out-of-band affirmation checkbox.
    const useButton = page.getByRole("button", {
      name: "Use this fingerprint",
    });
    await expect.element(useButton).toBeDisabled();
    await page
      .getByRole("checkbox", {
        name: "I checked this fingerprint against a source other than this connection",
      })
      .click();
    await expect.element(useButton).toBeEnabled();
    await useButton.click();
    await expect
      .element(page.getByLabelText("Server fingerprint"))
      .toHaveValue(PROBE_FINGERPRINT);
  });
});

// The Direct seat's own recoveries, which DELETE the run's folder on the
// console. The record ask behind them is this seat's own call site, with its own
// enabling gate, so its states are driven here rather than inferred from the
// invitation seats'.
describe("direct-exchange recoveries against the run's exchange record", () => {
  const CREATED_AT = "2026-07-08T14:32:00.000Z";
  const RECORD_STAMP = "2026-07-08T14-32-00-000Z";

  /** Run the direct exchange and end it in a terms-mismatch (config) terminal --
   * a non-retryable failure whose recovery is Start over, which discards the run's
   * folder on the console. */
  async function runToConfigFailure(
    api: ReturnType<typeof stubJobApi>,
  ): Promise<void> {
    app.render(createElement(DirectExchangeScreen));
    await reachConfirm();
    await trustAffirmation().click();
    await page.getByRole("button", { name: "Start exchange" }).click();
    await vi.waitFor(() =>
      expect(api.captured.some((r) => r.url === "/api/jobs/job-7/events")).toBe(
        true,
      ),
    );
    api.emitEvent({
      v: 1,
      type: "error",
      category: "config",
      message: "linkage terms do not match the partner's inferred terms",
    });
    api.closeEvents();
    await expect
      .element(page.getByRole("button", { name: "Start over" }))
      .toBeInTheDocument();
  }

  test("offers the record the console holds and confirms before destroying it", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: linkage terms do not match the partner's inferred terms",
    );
    const api = stubJobApi({
      sftp: CONFIGURED_SFTP,
      jobStatus: "failed",
      record: { createdAt: CREATED_AT, outcome: "receipt-swap-terminated" },
    });
    await runToConfigFailure(api);

    await expect
      .element(
        page.getByRole("link", {
          name: `Download record: alcove-record-${RECORD_STAMP}.json`,
        }),
      )
      .toBeInTheDocument();

    await page.getByRole("button", { name: "Start over" }).click();
    await expect
      .element(page.getByText(UNTAKEN_RECORD_CONFIRM_BODY))
      .toBeInTheDocument();
    expect(api.captured.some((r) => r.method === "DELETE")).toBe(false);

    await page.getByRole("button", { name: "Cancel" }).click();
    await flushPendingUpdates();
    expect(api.captured.some((r) => r.method === "DELETE")).toBe(false);
  });

  test("a record the console cannot read confirms, and links no download", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: linkage terms do not match the partner's inferred terms",
    );
    const api = stubJobApi({
      sftp: CONFIGURED_SFTP,
      jobStatus: "failed",
      recordUnavailable: "undescribable-record",
    });
    await runToConfigFailure(api);

    await expect
      .element(page.getByText(UNDESCRIBABLE_RECORD_LEAD))
      .toBeInTheDocument();
    expect(
      page.getByRole("link", { name: /Download record/ }).query(),
    ).toBeNull();

    await page.getByRole("button", { name: "Start over" }).click();
    await expect
      .element(page.getByText(UNDESCRIBABLE_RECORD_CONFIRM_BODY))
      .toBeInTheDocument();
    expect(page.getByText(UNTAKEN_RECORD_CONFIRM_BODY).query()).toBeNull();
    expect(api.captured.some((r) => r.method === "DELETE")).toBe(false);

    await page.getByRole("button", { name: "Cancel" }).click();
    await flushPendingUpdates();
    expect(api.captured.some((r) => r.method === "DELETE")).toBe(false);
  });
});

describe("console lobby direct-exchange card", () => {
  test("offers a third card that links to the direct-exchange route", async () => {
    stubJobApi();
    app.render(createElement(ConsoleLobby));
    const link = page.getByRole("link", {
      name: "Start an exchange without an invitation",
    });
    await expect.element(link).toBeInTheDocument();
    await expect.element(link).toHaveAttribute("href", "/direct");
  });
});

describe("console lobby recurring-exchange surface", () => {
  test("offers no /saved recurring-exchange pointer", async () => {
    stubJobApi();
    app.render(createElement(ConsoleLobby));
    // The lobby is fully rendered once its heading is present; the recurring
    // pointer is not a console concept, so neither framing nor the /saved link
    // stands.
    await expect
      .element(
        page.getByRole("heading", {
          name: "Alcove - encrypted matching and sharing",
        }),
      )
      .toBeInTheDocument();
    expect(
      page.getByRole("link", { name: "Recurring exchanges" }).query(),
    ).toBeNull();
    expect(
      page
        .getByText("Saved an exchange to run again?", { exact: false })
        .query(),
    ).toBeNull();
    expect(
      page.getByText("Cleared this browser", { exact: false }).query(),
    ).toBeNull();
  });
});

describe("console lobby copy and sample data", () => {
  test("says what the console runs, not that the browser connects directly", async () => {
    stubJobApi();
    app.render(createElement(ConsoleLobby));
    await expect
      .element(
        page.getByText(
          "This console runs the exchange itself, over an SFTP server",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    expect(
      page.getByText("connects directly", { exact: false }).query(),
    ).toBeNull();
  });

  test("names the direct path as one with no invitation and frames the relay as peer-to-peer only", async () => {
    stubJobApi();
    app.render(createElement(ConsoleLobby));
    await expect
      .element(
        page.getByRole("heading", { name: "Skip the invitation", exact: true }),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "Use an agreed server or shared folder, and run it together with " +
            "your partner.",
          { exact: true },
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("If using peer-to-peer, some workplace networks", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    expect(page.getByRole("link", { name: "relay settings" }).query()).toBe(
      null,
    );
  });

  test("asks the console to write the samples, and offers the download when it cannot", async () => {
    const api = stubJobApi();
    app.render(createElement(ConsoleLobby));
    await page
      .getByRole("button", { name: "See how it works with example data" })
      .click();
    await expect
      .element(
        page.getByText("nowhere to write the sample files", { exact: false }),
      )
      .toBeInTheDocument();
    expect(
      api.captured.some(
        (request) =>
          request.url === "/api/jobs/inputs/samples" &&
          request.method === "POST",
      ),
    ).toBe(true);
    await expect
      .element(
        page.getByRole("button", { name: "download the partner sample CSV" }),
      )
      .toBeInTheDocument();
  });
});

describe("the re-attachment announcement", () => {
  test("the region is mounted empty and the same node takes each notice", async () => {
    app.render(
      createElement(ReattachNotice, {
        reattaching: false,
        reattachedRun: false,
        state: "running",
      }),
    );

    // Present through the ordinary fresh run, holding nothing: a region that
    // appears with its notice is a freshly inserted node rather than a change to
    // one an assistive technology is already observing.
    const region = page.getByTestId("reattach-announcement");
    await expect.element(region).toBeInTheDocument();
    expect(region.element().textContent).toBe("");
    const mounted = region.element();

    app.render(
      createElement(ReattachNotice, {
        reattaching: true,
        reattachedRun: false,
        state: "running",
      }),
    );
    await expect
      .element(region)
      .toMatchTextContent(
        "Reconnecting to the exchange this console already holds",
      );
    expect(region.element()).toBe(mounted);

    app.render(
      createElement(ReattachNotice, {
        reattaching: false,
        reattachedRun: true,
        state: "running",
      }),
    );
    await expect
      .element(region)
      .toMatchTextContent(
        "You are back on an exchange this console already holds.",
      );
    expect(region.element()).toBe(mounted);
  });
});

// A relayed internal fault and a tagged transport stall are both `exchange`
// terminals whose message states its own step; only the CLI's `internalFault`
// field separates them, and it alone decides whether a retry is offered.
const INTERNAL_FAULT_TERMINAL = {
  v: 1,
  type: "error",
  category: "exchange",
  message:
    "runKex: psk must be 32 bytes\nThis is a fault in Alcove itself: " +
    "report it with this message; retrying will not help.",
  recoveryHint: true,
  internalFault: true,
};

const TAGGED_STALL_TERMINAL = {
  v: 1,
  type: "error",
  category: "exchange",
  message:
    "the partner did not answer within 10m; confirm they started their " +
    "half and run the exchange again",
  recoveryHint: true,
};

describe("direct exchange retry on a relayed internal fault", () => {
  test.each([
    {
      failure: "a relayed internal fault",
      terminal: INTERNAL_FAULT_TERMINAL,
      offersRetry: false,
    },
    {
      failure: "a tagged transport stall",
      terminal: TAGGED_STALL_TERMINAL,
      offersRetry: true,
    },
  ])(
    "$failure offers Try again: $offersRetry",
    async ({ terminal, offersRetry }) => {
      expectConsole("error", `RelayedSelfExplainingError: ${terminal.message}`);
      const api = stubJobApi({ sftp: CONFIGURED_SFTP, jobStatus: "failed" });
      app.render(createElement(DirectExchangeScreen));
      await reachConfirm();
      await trustAffirmation().click();
      await page.getByRole("button", { name: "Start exchange" }).click();
      await vi.waitFor(() =>
        expect(
          api.captured.some((r) => r.url === "/api/jobs/job-7/events"),
        ).toBe(true),
      );
      api.emitEvent(terminal);
      api.closeEvents();

      const recovery = offersRetry ? "Try again" : "Start over";
      await expect
        .element(page.getByRole("button", { name: recovery }))
        .toBeInTheDocument();
      expect(
        page.getByRole("button", { name: "Try again" }).elements(),
      ).toHaveLength(offersRetry ? 1 : 0);
    },
  );

  /** Drives the hook alone, with a retry control rendered whatever the failure
   * says, so the hook's own guard is what a press meets. */
  function RetryHarness() {
    const { failure, start, tryAgain, reset, abandonRun } = useDirectExchange({
      channel: "sftp",
      inputSource: { kind: "workFile", name: "clients.csv" },
    });
    return createElement(
      "div",
      null,
      createElement("button", { type: "button", onClick: start }, "Run"),
      createElement(
        "button",
        { type: "button", onClick: tryAgain },
        "Retry regardless",
      ),
      createElement("button", { type: "button", onClick: reset }, "Reset"),
      createElement("button", { type: "button", onClick: abandonRun }, "Leave"),
      createElement("output", null, failure?.retry ?? "none"),
    );
  }

  test.each([
    { after: "nothing else", leaves: false, creates: 2 },
    { after: "a leave", leaves: true, creates: 1 },
  ])(
    "two presses while the failed job is being deleted, then $after, make $creates creates in all",
    async ({ leaves, creates }) => {
      expectConsole(
        "error",
        `RelayedSelfExplainingError: ${TAGGED_STALL_TERMINAL.message}`,
      );
      const api = stubJobApi({
        sftp: CONFIGURED_SFTP,
        jobStatus: "failed",
        holdDeletes: true,
      });
      const count = (method: string, url: string) =>
        api.captured.filter((r) => r.url === url && r.method === method).length;
      app.render(createElement(RetryHarness));
      await page.getByRole("button", { name: "Run" }).click();
      await vi.waitFor(() =>
        expect(count("GET", "/api/jobs/job-7/events")).toBe(1),
      );
      api.emitEvent(TAGGED_STALL_TERMINAL);
      api.closeEvents();
      await expect
        .element(page.getByRole("status"))
        .toHaveTextContent("offered");

      const retry = page.getByRole("button", { name: "Retry regardless" });
      await retry.click();
      await vi.waitFor(() =>
        expect(count("DELETE", "/api/jobs/job-7")).toBe(1),
      );
      await retry.click();
      await flushPendingUpdates();
      expect(count("POST", "/api/jobs")).toBe(1);

      if (leaves) await page.getByRole("button", { name: "Leave" }).click();
      api.releaseDeletes();
      await vi.waitFor(() => expect(count("POST", "/api/jobs")).toBe(creates));
      await flushPendingUpdates();
      await flushPendingUpdates();
      expect(count("POST", "/api/jobs")).toBe(creates);
      expect(count("DELETE", "/api/jobs/job-7")).toBe(1);
    },
  );

  test("a retry whose discard settles after a reset starts no run", async () => {
    expectConsole(
      "error",
      `RelayedSelfExplainingError: ${TAGGED_STALL_TERMINAL.message}`,
    );
    const api = stubJobApi({
      sftp: CONFIGURED_SFTP,
      jobStatus: "failed",
      holdDeletes: true,
    });
    app.render(createElement(RetryHarness));
    await page.getByRole("button", { name: "Run" }).click();
    await vi.waitFor(() =>
      expect(api.captured.some((r) => r.url === "/api/jobs/job-7/events")).toBe(
        true,
      ),
    );
    api.emitEvent(TAGGED_STALL_TERMINAL);
    api.closeEvents();
    await expect.element(page.getByRole("status")).toHaveTextContent("offered");

    await page.getByRole("button", { name: "Retry regardless" }).click();
    await vi.waitFor(() =>
      expect(
        api.captured.some(
          (r) => r.url === "/api/jobs/job-7" && r.method === "DELETE",
        ),
      ).toBe(true),
    );
    await page.getByRole("button", { name: "Reset" }).click();
    await expect.element(page.getByRole("status")).toHaveTextContent("none");
    api.releaseDeletes();
    await flushPendingUpdates();
    await flushPendingUpdates();

    expect(
      api.captured.filter((r) => r.url === "/api/jobs" && r.method === "POST"),
    ).toHaveLength(1);
    await expect.element(page.getByRole("status")).toHaveTextContent("none");
  });

  test.each([
    {
      failure: "a relayed internal fault",
      terminal: INTERNAL_FAULT_TERMINAL,
      retries: false,
    },
    {
      failure: "a tagged transport stall",
      terminal: TAGGED_STALL_TERMINAL,
      retries: true,
    },
  ])(
    "on $failure the hook's retry guard lets a retry run: $retries",
    async ({ terminal, retries }) => {
      expectConsole("error", `RelayedSelfExplainingError: ${terminal.message}`);
      const api = stubJobApi({ sftp: CONFIGURED_SFTP, jobStatus: "failed" });
      app.render(createElement(RetryHarness));
      await page.getByRole("button", { name: "Run" }).click();
      await vi.waitFor(() =>
        expect(
          api.captured.some((r) => r.url === "/api/jobs/job-7/events"),
        ).toBe(true),
      );
      api.emitEvent(terminal);
      api.closeEvents();
      await expect
        .element(page.getByRole("status"))
        .toHaveTextContent(retries ? "offered" : "withheld");

      await page.getByRole("button", { name: "Retry regardless" }).click();
      const posts = () =>
        api.captured.filter((r) => r.url === "/api/jobs" && r.method === "POST")
          .length;
      const deletes = () =>
        api.captured.filter(
          (r) => r.url === "/api/jobs/job-7" && r.method === "DELETE",
        ).length;
      if (retries) {
        await vi.waitFor(() => expect(posts()).toBe(2));
        expect(deletes()).toBe(1);
      } else {
        await flushPendingUpdates();
        await flushPendingUpdates();
        expect(posts()).toBe(1);
        expect(deletes()).toBe(0);
        await expect
          .element(page.getByRole("status"))
          .toHaveTextContent("withheld");
      }
    },
  );
});
