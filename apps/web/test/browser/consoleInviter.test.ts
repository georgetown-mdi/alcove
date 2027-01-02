/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

// Load Mantine's stylesheet so components render with their real geometry.
import "@mantine/core/styles.css";

import {
  computeCertificateFingerprint,
  generateSigningIdentity,
} from "@alcove/signing/signingIdentity";
import { decodeInvitation } from "@alcove/exchange-file/invitation";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  NO_RECORD_CONFIRM_BODY,
  PENDING_RECORD_CONFIRM_BODY,
  SERVER_JOB_KEEP_OPEN_BODY,
  UNDESCRIBABLE_RECORD_CONFIRM_BODY,
  UNKNOWN_RECORD_CONFIRM_BODY,
  UNTAKEN_RECORD_CONFIRM_BODY,
} from "@exchange/RunSurface";
import {
  NO_RELAY_SUMMARY,
  ownRelaySummary,
  ownWebSocketRelayFieldDescription,
} from "@console/signalingServerModel";
import {
  RECORD_UNANSWERED_LEAD,
  TERMINATED_RECORD_KEYS_NOTICE,
  TERMINATED_RECORD_LEAD,
  UNDESCRIBABLE_RECORD_LEAD,
} from "@exchange/RecordDownload";
import {
  REOPEN_CONFIGURATION_HINT,
  REOPEN_CONFIGURATION_LABEL,
  START_OPENED_EXCHANGE_LABEL,
} from "@console/mountedConfiguration";
import {
  RETAIN_MODE_BILATERAL_NOTICE,
  SPLIT_PAIR_RETAIN_LOCKED_REASON,
  WRITE_WITHOUT_RENAMING_NOTICE,
} from "@exchange/exchangeFilesModel";
import {
  SHARED_FOLDER_EXPOSURE_NOTICE,
  SPLIT_RENDEZVOUS_RETAIN_REQUIREMENT,
  windowsSharedFolderExposureNotice,
} from "@console/filedropRendezvousChoice";
import {
  SWEEP_CONFIRMATION_LABEL,
  SWEEP_CONTROL_LABEL,
} from "@psi/runDiagnosticsModel";
import {
  readPendingInvitation,
  writePendingInvitation,
} from "@exchange/pendingInvitation";
import { COMMON_ID_NEEDS_KEY_MESSAGE } from "@psi/authoring/advancedInviteValidation";
import { ConsoleInviterScreen } from "@console/ConsoleInviterScreen";
import { DISCARD_KEEPS_EXCHANGE_FILES } from "@exchange/discardFolder";
import { INVITATION_REFUSED_REASON } from "@alcove/console-job-api/consoleInvitation";
import { KEPT_SHARED_FOLDER_UNMOUNTED } from "@exchange/keptConfigurationSettingsModel";
import { RECEIPT_MISSING_LEAD } from "@console/ReceiptDownload";
import { SHARED_SIGNING_KEY_TITLE } from "@console/sharedSigningKeyModel";
import { generateInvitation } from "@psi/invitation";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { isolatedColumnName } from "@components/ColumnName";
import { sharedKeyFolderAdvisory } from "@psi/receiptsModel";
import styles from "@styles/app.module.css";
import { unusedCommonIdNote } from "@alcove/standardization/standardization";

import {
  BLANK_HEADER_CELL_PROFILE,
  CONTROLS_ONLY_HEADER_PROFILE,
} from "../utils/unnamedColumnProfiles";
import {
  CERTIFICATE_REFUSED,
  expectChangedPartnerPin,
  expectTrustOverChangedFile,
  stubChangedPartnerPin,
} from "./changedPartnerPin";
import {
  LEFT_FOR_START_PAGE,
  conflictHeld,
  expectGoneRunLeavesOwnExchange,
  expectGoneRunStartedOver,
  expectLostRunLeftForStartPage,
  expectOwnRunGone,
  expectOwnRunLost,
  expectReattachedRunDiscardedForOwnExchange,
  expectReattachedRunLeftForStartPage,
  failedEvents,
  forgetOwnRun,
  lapseInvitation,
  loseOwnRunEvents,
} from "./reattachedRun";
import { clickSettled, openDisclosure } from "./collapsePanels";
import { createAppMount, flushPendingUpdates } from "./renderApp";
import { failureArea, failureBox, failureControlNames } from "./failureArea";
import { alertStatus } from "./alertStatus";
import { captureDownloads } from "./captureDownloads";
import { expectConsole } from "./expectedConsole";
import { expectSharedFolderPartnerNote } from "./sharedFolderPartnerNote";
import { listenForStatus } from "./spokenStatus";
import { mintedInvitationResponse } from "./consoleMint";
import { reachReviewCreate as reachSharedReviewCreate } from "./acceptFixtures";

import type { CapturedDownload } from "./captureDownloads";
import type { ConflictingRun } from "./reattachedRun";
import type { JobHandoff } from "@alcove/console-job-api/jobHandoff";
import type { SharedSigningKey } from "@psi/jobClient/signingIdentityClient";

// The exchange screens touch the router boundary.
vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

// This suite exercises the CONSOLE build; the hosted-profile behaviors stay pinned
// by exchange.test.ts, which runs on the real default profile.
vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../utils/clientConfigMock")).consoleClientConfigMock(
    importOriginal,
  ),
);

// Nothing here drives the browser transport (it is disabled on the console), so
// the rendezvous functions are never called.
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

const OPENED_CONFIGURATION = {
  configured: true,
  present: true,
  document: {
    channel: "sftp",
    server: { host: "sftp.corrected.example", username: "county" },
    linkageTerms: getDefaultLinkageTerms("Dana Okafor"),
  },
  carriedThrough: [],
  warnings: [],
};

interface CapturedRequest {
  url: string;
  method: string;
  body?: string;
}

interface StubOptions {
  /** The keys `POST /api/jobs/signing/shared` names; none when unset. */
  sharedKeys?: Array<SharedSigningKey>;
  listing?: unknown;
  profile?: unknown;
  profileStatus?: number;
  profileErrorCode?: string;
  sftp?: unknown;
  /** What `PUT /api/jobs/sftp` answers; unset, the connection in `sftp`. */
  sftpSet?: unknown;
  rendezvous?: unknown;
  /** When set, `GET /api/jobs/rendezvous` answers a 503. */
  rendezvousFails?: boolean;
  /** Withholds the `GET /api/jobs/rendezvous` answer until
   * `releaseRendezvous()`. */
  holdRendezvous?: boolean;
  /** The coordination server `GET /api/jobs/webrtc` reports until a `PUT`
   * answers `webrtcSet`, which it reports from then on; unset, none is set. */
  webrtc?: unknown;
  webrtcSet?: unknown;
  /** When set, `PUT /api/jobs/webrtc` is refused with a 400 holding this
   * error, and the server held is unchanged. */
  webrtcRefusal?: string;
  /** Withholds the `GET /api/jobs/webrtc` answer until `releaseWebrtc()`. */
  holdWebrtc?: boolean;
  /** The `GET /api/jobs/config/values` body; unset, the working folder holds no
   * alcove.yaml. */
  configShow?: unknown;
  /** The status that read answers with; a 200 or 400 holds `configShow`. */
  configShowStatus?: number;
  /** When set, `POST /api/jobs/invitation` is refused as an `alcove invite`
   * run over a kept alcove.yaml that exited non-zero, writing this. */
  invitationRefusal?: string;
  coverageStatus?: number;
  /** When true, the coverage sweep reports every field it is asked about as
   * producing no value in any row. */
  silentEmptyCoverage?: boolean;
  /** When set, `POST /api/jobs` returns a busy (409) holding this id (the slot is
   * occupied), and the id's status/events routes are served so the client can
   * re-attach to it. `holdProbe` withholds the FIRST status GET (the liveness
   * probe) until `resolveProbe()` is called, so a test can observe the reconnecting
   * interim before the recovery view lands. */
  conflict?: ConflictingRun & { holdProbe?: boolean };
  /** The body `GET /api/jobs/:id/handoff` serves (the recurring-run hand-off); a
   * 404 when unset, so the panel renders nothing. */
  handoff?: unknown;
  /** The receipt pair the job's status route reports. Unset, the status body
   * holds neither field, which is what a run that signed nothing answers. */
  receipt?: { requested: boolean; available: boolean };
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
  /** When true the job's status route answers 503 to every GET, which is what an
   * ask that establishes NOTHING looks like from the seat: the record ask
   * exhausts its bounded re-asks and resolves `unanswered`. DELETE is unaffected,
   * so a discard the seat commits is still observable. */
  statusFault?: boolean;
  /** When true the job's status route holds every GET open until `releaseStatus()`
   * is called, which is what an ask still IN FLIGHT looks like from the seat: the
   * record ask has neither answered nor given up. DELETE is unaffected, so a
   * discard the seat commits in that window is still observable. */
  holdStatus?: boolean;
  /** When true every `DELETE /api/jobs/job-7` is held open until
   * `releaseDeletes()`, so a test can act while a discard is still in flight. */
  holdDeletes?: boolean;
}

/** A coverage answer in which every field of the posted standardization
 * produces no value in either of the file's two rows. */
function silentEmptyRates(body: BodyInit | null | undefined) {
  const { standardization } = JSON.parse(String(body)) as {
    standardization: Array<{ output: string; input: string }>;
  };
  return standardization.map(({ output, input }) => ({
    output,
    input,
    total: 2,
    produced: 0,
    rate: 0,
  }));
}

/** The same-origin job API, stubbed at the global fetch boundary, a WebRTC
 * invitation mint answering a token for its request. Unmatched URLs fall
 * through to the real fetch so the runner's own traffic is untouched. */
function stubJobApi(options: StubOptions = {}): {
  captured: Array<CapturedRequest>;
  setListing: (listing: unknown) => void;
  setProfile: (profile: unknown) => void;
  setJobStatus: (status: string) => void;
  setWebrtc: (server: unknown) => void;
  setConfigShow: (body: unknown, status?: number) => void;
  /** What `GET /api/jobs/config`, the read that opens alcove.yaml, answers
   * from then on; before, the folder holds none. */
  setConfiguration: (body: unknown, status?: number) => void;
  /** Refuse every later `POST /api/jobs`, naming `reason`. */
  refuseCreates: (reason: string) => void;
  holdConfigShow: () => () => void;
  emitEvent: (event: object) => void;
  closeEvents: () => void;
  resolveProbe: () => void;
  releaseStatus: () => void;
  releaseDeletes: () => void;
  releaseWebrtc: () => void;
  releaseRendezvous: () => void;
} {
  const captured: Array<CapturedRequest> = [];
  let createRefusal: string | undefined;
  const encoder = new TextEncoder();
  let sse: ReadableStreamDefaultController<Uint8Array> | undefined;
  const realFetch = window.fetch.bind(window);
  // The gate the held liveness probe (conflict.holdProbe) awaits; the first
  // status GET blocks on it, later ones (record availability) resolve at once.
  let releaseProbe: (() => void) | undefined;
  const probeGate = new Promise<void>((resolve) => {
    releaseProbe = resolve;
  });
  let firstProbeHeld = false;
  let releaseRendezvous: (() => void) | undefined;
  const rendezvousGate = new Promise<void>((resolve) => {
    releaseRendezvous = resolve;
  });
  // The gate every held status GET (holdStatus) awaits, so a test can stand the
  // seat in the window where its record ask has been put and not yet answered.
  let releaseStatus: (() => void) | undefined;
  const statusGate = new Promise<void>((resolve) => {
    releaseStatus = resolve;
  });
  let listing: unknown = options.listing ?? {
    configured: true,
    files: [CLIENTS_FILE],
  };
  let profile: unknown = options.profile ?? CLIENTS_PROFILE;
  let webrtc: unknown = options.webrtc ?? { configured: false };
  let configShow: unknown = options.configShow ?? { present: false };
  let configShowStatus = options.configShowStatus ?? 200;
  let configShowHold: Promise<void> | undefined;
  let configuration = () => jsonResponse({ configured: true, present: false });
  // The run status the job's GET status endpoint reports (the discard poll reads
  // it); a test flips it to a terminal value to let a discard complete promptly.
  let jobStatus = "running";
  let releaseWebrtc: (() => void) | undefined;
  const webrtcGate = new Promise<void>((resolve) => {
    releaseWebrtc = resolve;
  });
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
        return Promise.resolve(jsonResponse(listing));
      if (url === "/api/jobs/inputs/samples") {
        listing = {
          configured: true,
          readable: true,
          files: [
            {
              name: "alcove-sample-inviter.csv",
              sizeBytes: 600,
              modifiedAt: 1_700_000_000_000,
            },
          ],
        };
        return Promise.resolve(
          jsonResponse({
            files: [{ name: "alcove-sample-inviter.csv", written: true }],
          }),
        );
      }
      if (url.startsWith("/api/jobs/inputs/profile"))
        return Promise.resolve(
          options.profileErrorCode !== undefined
            ? jsonResponse({ error: options.profileErrorCode }, 400)
            : options.profileStatus !== undefined
              ? new Response(null, { status: options.profileStatus })
              : jsonResponse(profile),
        );
      if (url.startsWith("/api/jobs/inputs/first-rows"))
        return Promise.resolve(jsonResponse(CLIENTS_FIRST_ROWS));
      if (url === "/api/jobs/inputs/coverage")
        return Promise.resolve(
          options.coverageStatus !== undefined
            ? new Response(null, { status: options.coverageStatus })
            : jsonResponse({
                rates:
                  options.silentEmptyCoverage === true
                    ? silentEmptyRates(init?.body)
                    : [],
              }),
        );
      if (url === "/api/jobs/sftp")
        return Promise.resolve(
          jsonResponse(
            (init?.method === "PUT" ? options.sftpSet : undefined) ??
              options.sftp ?? { configured: false },
          ),
        );
      if (url === "/api/jobs/rendezvous") {
        if (options.rendezvousFails === true)
          return Promise.resolve(new Response(null, { status: 503 }));
        const answer = (): Response =>
          jsonResponse(options.rendezvous ?? { configured: false });
        return options.holdRendezvous === true
          ? rendezvousGate.then(answer)
          : Promise.resolve(answer());
      }
      if (url === "/api/jobs/webrtc") {
        if (
          (init?.method ?? "GET") === "PUT" &&
          options.webrtcRefusal !== undefined
        )
          return Promise.resolve(
            jsonResponse({ error: options.webrtcRefusal }, 400),
          );
        if ((init?.method ?? "GET") === "PUT")
          webrtc = options.webrtcSet ?? { configured: false };
        if ((init?.method ?? "GET") === "DELETE")
          webrtc = { configured: false };
        if (options.holdWebrtc === true && (init?.method ?? "GET") === "GET")
          return webrtcGate.then(() => jsonResponse(webrtc));
        return Promise.resolve(jsonResponse(webrtc));
      }
      if (url === "/api/jobs/signing/shared")
        return Promise.resolve(
          jsonResponse({ sharedKeys: options.sharedKeys ?? [] }),
        );
      if (url === "/api/jobs/signing/fingerprint")
        return Promise.resolve(
          jsonResponse({
            status: "ok",
            fingerprint: "B".repeat(42) + "A",
            created: true,
            identityFileName: ".alcove-signing-identity.json",
            boundIdentity: "Dana Okafor",
          }),
        );
      if (url === "/api/jobs/config") return Promise.resolve(configuration());
      if (url === "/api/jobs/config/values") {
        const answer = () =>
          configShowStatus === 200 || configShowStatus === 400
            ? jsonResponse(configShow, configShowStatus)
            : new Response(null, { status: configShowStatus });
        return configShowHold !== undefined
          ? configShowHold.then(answer)
          : Promise.resolve(answer());
      }
      if (url === "/api/jobs/invitation" && init?.method === "POST") {
        if (options.invitationRefusal !== undefined)
          return Promise.resolve(
            jsonResponse(
              {
                reason: INVITATION_REFUSED_REASON,
                cliMessage: options.invitationRefusal,
                filesLeft: [],
                filesKept: ["alcove.yaml"],
              },
              400,
            ),
          );
        return mintedInvitationResponse(
          typeof init.body === "string" ? init.body : undefined,
          { sftp: options.sftp, rendezvous: options.rendezvous },
        );
      }
      if (url === "/api/jobs" && createRefusal !== undefined)
        return Promise.resolve(jsonResponse({ reason: createRefusal }, 400));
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
          const respond = () =>
            jsonResponse({
              status: options.conflict?.status ?? "running",
              recordAvailable: false,
              recordUnavailableReason: options.recordUnavailable ?? "no-record",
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
        if (options.statusFault === true)
          return Promise.resolve(new Response(null, { status: 503 }));
        const respond = () =>
          jsonResponse({
            status: jobStatus,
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
            ...(options.receipt !== undefined
              ? {
                  receiptRequested: options.receipt.requested,
                  receiptAvailable: options.receipt.available,
                }
              : {}),
          });
        if (options.holdStatus === true) return statusGate.then(respond);
        return Promise.resolve(respond());
      }
      if (url === "/api/jobs/job-7/cancel")
        return Promise.resolve(new Response(null, { status: 200 }));
      return Promise.resolve(new Response(null, { status: 404 }));
    },
  );

  return {
    captured,
    setListing: (next) => {
      listing = next;
    },
    setProfile: (next) => {
      profile = next;
    },
    setJobStatus: (next) => {
      jobStatus = next;
    },
    setWebrtc: (next) => {
      webrtc = next;
    },
    setConfigShow: (body, status = 200) => {
      configShow = body;
      configShowStatus = status;
    },
    setConfiguration: (body, status = 200) => {
      configuration = () => jsonResponse(body, status);
    },
    refuseCreates: (reason) => {
      createRefusal = reason;
    },
    holdConfigShow: () => {
      let release: () => void = () => undefined;
      configShowHold = new Promise<void>((resolve) => {
        release = resolve;
      });
      return () => {
        release();
        configShowHold = undefined;
      };
    },
    emitEvent: (event) =>
      sse?.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)),
    closeEvents: () => sse?.close(),
    resolveProbe: () => releaseProbe?.(),
    releaseStatus: () => releaseStatus?.(),
    releaseDeletes: () => releaseDeletes?.(),
    releaseWebrtc: () => releaseWebrtc?.(),
    releaseRendezvous: () => releaseRendezvous?.(),
  };
}

const app = createAppMount();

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

const RETRY_CASES = [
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
];

afterEach(async () => {
  // The picker and coverage boundaries are fetch-driven, so a resolution can
  // otherwise land exactly at unmount.
  await flushPendingUpdates();
  app.unmount();
  // A server-job run persists a strand-recovery record; clear it so the next
  // test's idle screen does not re-attach to a prior run's id.
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

const reachReviewCreate = () => reachSharedReviewCreate({ console: true });

/** Open the file-handling card on Review & create. Its accessible name holds the
 * collapsed summary, so match on the label rather than the whole name. */
async function openExchangeFiles() {
  await openDisclosure(/How files are handled/);
}

/** Click a checkbox on an open card and check that it changed to `on`. */
async function setCheckbox(label: string, on: boolean) {
  const box = page.getByLabelText(label);
  await box.click();
  if (on) await expect.element(box).toBeChecked();
  else await expect.element(box).not.toBeChecked();
}

/** Drive the retain-mode checkbox on the open file-handling card to `on`. */
async function setRetainMode(on: boolean) {
  await setCheckbox("Keep every exchange file", on);
}

/** Turn retain mode on the way an operator does: the file-handling card on
 * Review & create, before the invitation is minted. */
async function turnRetainModeOn() {
  await openExchangeFiles();
  await setRetainMode(true);
}

/** State the lockless rendezvous on its own, from the same card: the operator's
 * choice for a folder a sync tool keeps in step, with retain mode left off. */
async function turnLocklessRendezvousOn() {
  await openExchangeFiles();
  const lockless = page.getByLabelText("Lockless rendezvous");
  await userEvent.selectOptions(lockless, "on");
  await expect.element(lockless).toHaveValue("on");
}

/**
 * Wait until the failure recovery labelled `label` is the straight-through form.
 *
 * A settled failed run's recoveries confirm while their record ask is in flight
 * and advertise the dialog they open, so on a console that answers that it
 * holds no record this waits for that answer to land: a press before it would be a
 * press on the confirming form, and would remove nothing.
 */
async function awaitStraightThroughRecovery(label: string): Promise<void> {
  await expect
    .element(page.getByRole("button", { name: label }))
    .not.toHaveAttribute("data-asks-first");
}

describe("console inviter file picker states", () => {
  test("Help opens the instructions for starting the console", async () => {
    stubJobApi({ listing: { configured: true, files: [] } });
    app.render(createElement(ConsoleInviterScreen));
    const help = page.getByRole("link", { name: "Help (opens in a new tab)" });
    await expect
      .element(help)
      .toHaveAttribute("href", "https://alcoveproject.org/console-start");
    await expect.element(help).toHaveAttribute("target", "_blank");
  });

  test("an empty listing shows the no-usable-files state", async () => {
    stubJobApi({ listing: { configured: true, files: [] } });
    app.render(createElement(ConsoleInviterScreen));
    await expect
      .element(
        page.getByText("No usable files in your folder", {
          exact: true,
        }),
      )
      .toBeInTheDocument();
  });

  test("an unconfigured input folder names the mount point", async () => {
    stubJobApi({ listing: { configured: false, files: [] } });
    app.render(createElement(ConsoleInviterScreen));
    // An unconfigured input folder is a deployment-config gap, distinct from an
    // empty-but-mounted directory: name the mount point, do not tell the operator
    // to place a file in a directory that is not configured.
    await expect
      .element(page.getByText("No input folder configured", { exact: true }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("holding them at /input", { exact: false }))
      .toBeInTheDocument();
    expect(
      page.getByText("No usable files in your folder", { exact: true }).query(),
    ).toBeNull();
  });

  test.each([
    [
      "the working folder says runs' files are left out",
      false,
      "Place your input CSV in your folder, then refresh. Folders, " +
        "dot-prefixed files, and the result, record, receipt, and log files " +
        "that runs write are not listed. To use an earlier result as your " +
        "input, rename it.",
    ],
    [
      "a separate input folder says nothing of runs' files",
      true,
      "Place your input CSV in your input folder, then refresh. Folders and " +
        "dot-prefixed files are not listed.",
    ],
  ])("an empty listing of %s", async (_name, separate, text) => {
    stubJobApi({
      listing: {
        configured: true,
        files: [],
        separateFromWorkingFolder: separate,
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await expect
      .element(page.getByText(text, { exact: true }))
      .toBeInTheDocument();
  });

  test("a populated listing shows the file rows", async () => {
    stubJobApi({ listing: { configured: true, files: [CLIENTS_FILE] } });
    app.render(createElement(ConsoleInviterScreen));
    await expect.element(page.getByText("clients.csv")).toBeInTheDocument();
  });

  test("a file's Select button ends where Refresh does", async () => {
    await page.viewport(1280, 900);
    stubJobApi({ listing: { configured: true, files: [CLIENTS_FILE] } });
    app.render(createElement(ConsoleInviterScreen));
    const rightEdge = async (name: string) => {
      const button = page.getByRole("button", { name });
      await expect.element(button).toBeVisible();
      return button.element().getBoundingClientRect().right;
    };
    expect(await rightEdge("Select clients.csv")).toBeCloseTo(
      await rightEdge("Refresh"),
      0,
    );
  });

  test("a separate input folder is named the input folder, as on the verify page", async () => {
    stubJobApi({
      listing: {
        configured: true,
        files: [CLIENTS_FILE],
        separateFromWorkingFolder: true,
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await expect
      .element(page.getByText("Choose a file from your input folder"))
      .toBeInTheDocument();
    expect(
      page.getByText("Choose a file from your folder", { exact: true }).query(),
    ).toBeNull();
  });

  test("an unreadable mount is distinct from an empty directory", async () => {
    stubJobApi({
      listing: { configured: true, readable: false, files: [] },
    });
    app.render(createElement(ConsoleInviterScreen));
    // A mounted-but-unreadable directory tells the operator to check the mount, not
    // to place a file that may already be there (the empty-directory copy).
    await expect
      .element(page.getByText("Could not read your folder", { exact: true }))
      .toBeInTheDocument();
    expect(
      page.getByText("No usable files in your folder", { exact: true }).query(),
    ).toBeNull();
  });

  test("a profile fault names its reason instead of a generic message", async () => {
    stubJobApi({ profileErrorCode: "too_large" });
    app.render(createElement(ConsoleInviterScreen));
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    await page.getByRole("button", { name: "Select clients.csv" }).click();
    await expect
      .element(
        page.getByText("This file is too large to read", { exact: true }),
      )
      .toBeInTheDocument();
  });
});

describe("console inviter file selection", () => {
  test("selecting a file uses it, with its details and the first rows on request", async () => {
    const { captured } = stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    await page.getByRole("button", { name: "Select clients.csv" }).click();

    await expect
      .element(page.getByRole("heading", { level: 2, name: "Selected file" }))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("button", { name: "Continue to matching & sharing" }),
      )
      .toBeEnabled();
    // No value from the file shows, or is asked for, until the operator opens it.
    const firstRows = page.getByRole("button", { name: "Show the first rows" });
    await expect.element(firstRows).toHaveAttribute("aria-expanded", "false");
    expect(app.container.textContent).not.toContain("01/02/1990");
    const asked = () =>
      captured
        .map(({ url }) => url)
        .filter((url) => url.startsWith("/api/jobs/inputs/first-rows"));
    expect(asked()).toEqual([]);
    await firstRows.click();
    await expect
      .element(page.getByRole("cell", { name: "01/02/1990" }))
      .toBeInTheDocument();
    expect(asked()).toEqual([
      "/api/jobs/inputs/first-rows?name=clients.csv&delimiter=%2C",
    ]);
  });
});

describe("console inviter transports and sample data", () => {
  test("the Browser card is disabled and the sample seed is hidden", async () => {
    stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    // The in-place sample seed is gone; the download stays.
    await expect
      .element(
        page.getByRole("button", { name: "download the partner sample CSV" }),
      )
      .toBeInTheDocument();
    expect(
      page.getByRole("button", { name: "load it into this exchange" }).query(),
    ).toBeNull();

    await reachReviewCreate();
    const browser = page.getByLabelText("Live, in this browser");
    await expect.element(browser).toBeDisabled();
    // The disabled option states the console runs no exchange in the browser
    // (this phrasing is unique to the Browser option's description).
    await expect
      .element(
        page.getByText(
          "This console runs each exchange itself rather than in this browser",
        ),
      )
      .toBeInTheDocument();
  });

  test("with an authored connection the default transport is SFTP", async () => {
    stubJobApi({
      sftp: { configured: true, host: "sftp.example.gov", port: 2222 },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    // SFTP is selected by default and shows the run-here copy plus the single
    // connection's locator as static text (no picker).
    await expect.element(page.getByLabelText("Over SFTP")).toBeChecked();
    await expect
      .element(page.getByText("Runs through", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("sftp.example.gov:2222", { exact: false }))
      .toBeInTheDocument();
    // No remote picker: the operator selects nothing.
    expect(page.getByLabelText("SFTP server").query()).toBeNull();
  });

  test("the authored connection's host and paths are shown escaped", async () => {
    const host = "sftp.example\u202egov";
    const inboundPath = "/in\u200b";
    const outboundPath = "/out\u0007";
    stubJobApi({
      sftp: { configured: true, host, port: 2222, inboundPath, outboundPath },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    const label = sanitizeForDisplay(
      `${host}:2222 in ${inboundPath} out ${outboundPath}`,
    );
    await expect
      .element(page.getByText(label, { exact: true }))
      .toBeInTheDocument();
    for (const raw of ["\u202e", "\u200b", "\u0007"])
      expect(app.container.textContent).not.toContain(raw);
  });

  test("with a rendezvous mount and no sftp server the filedrop card runs here by default", async () => {
    stubJobApi({
      sftp: { configured: false },
      rendezvous: {
        configured: true,
        hasOwnSharedFolder: true,
        locator: "rendezvous-folder",
        folderName: "rendezvous-folder",
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await expect
      .element(page.getByLabelText("Over a shared folder"))
      .toBeChecked();
  });

  test("a shared folder that holds the working folder is named for what leaves", async () => {
    stubJobApi({
      sftp: { configured: false },
      rendezvous: {
        configured: true,
        hasOwnSharedFolder: true,
        locator: "work",
        folderName: "work",
        sharesDataRoot: true,
        sharesDataRootUncertain: false,
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    const notice = page
      .getByRole("group", { name: "How will this exchange run?" })
      .getByRole("note")
      .filter({ hasText: "The shared folder holds your own files" });
    await expect
      .element(notice.getByText(SHARED_FOLDER_EXPOSURE_NOTICE))
      .toBeInTheDocument();
    await expect
      .element(notice.getByText(':/rendezvous"', { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(
        notice.getByText("an invitation from it gives your partner", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(notice.getByText("work", { exact: true }))
      .toBeInTheDocument();
  });

  test("on Windows, that notice names the setting and shows no docker flags", async () => {
    stubJobApi({
      sftp: { configured: false },
      rendezvous: {
        configured: true,
        hasOwnSharedFolder: true,
        locator: "work",
        folderName: "work",
        sharesDataRoot: true,
        sharesDataRootUncertain: false,
        onWindows: true,
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    const notice = page.getByRole("note").filter({
      hasText: "The shared folder holds your own files",
    });
    await expect
      .element(notice.getByText(windowsSharedFolderExposureNotice(false)))
      .toBeInTheDocument();
    expect(notice.element().textContent).not.toMatch(
      /\/rendezvous|\/input|mount|docker/i,
    );
    await expect
      .element(
        page.getByText("against this console's shared folder", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
  });

  test("a shared folder with a mount of its own raises no notice", async () => {
    stubJobApi({
      sftp: { configured: false },
      rendezvous: {
        configured: true,
        hasOwnSharedFolder: true,
        locator: "agency-a-agency-b",
        folderName: "agency-a-agency-b",
        sharesDataRoot: false,
        sharesDataRootUncertain: false,
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await expect
      .element(page.getByLabelText("Over a shared folder"))
      .toBeChecked();
    expect(
      page.getByText("The shared folder holds your own files").query(),
    ).toBeNull();
  });

  test("with no rendezvous mount the filedrop card is disabled", async () => {
    stubJobApi({
      sftp: { configured: false },
      rendezvous: { configured: false },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await expect
      .element(
        page.getByLabelText(
          "Over a shared folder, run by the command-line tool",
        ),
      )
      .toBeDisabled();
  });
});

// The console signs with the CLI's identity file, through the receipts card the
// run here composes, and its browser does no exchange work: no browser signing
// identity is offered on any of its invite screens.
describe("console inviter browser signing identity", () => {
  /** The controls of a browser signing identity on the page, by name. */
  function browserIdentityControls(): Array<string> {
    const controls = {
      "Signed receipt": page.getByRole("button", { name: /^Signed receipt/ }),
      "Sign a receipt": page.getByRole("checkbox", { name: "Sign a receipt" }),
      "Load a signing key from a file": page.getByRole("button", {
        name: "Load a signing key from a file",
      }),
      "Load signing key file": page.getByRole("button", {
        name: "Load signing key file",
      }),
      "Signing keys": page.getByRole("heading", {
        name: "Signing keys",
      }),
    };
    return Object.entries(controls).flatMap(([name, control]) =>
      control.query() === null ? [] : [name],
    );
  }

  test("the review step offers the receipts card and no browser identity", async () => {
    stubJobApi({
      sftp: { configured: false },
      rendezvous: {
        configured: true,
        locator: "rendezvous-folder",
        folderName: "rendezvous-folder",
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await expect
      .element(
        page.getByRole("button", { name: /^Receipts and record keeping/ }),
      )
      .toBeInTheDocument();
    expect(browserIdentityControls()).toEqual([]);
  });

  test("an invitation this tab kept to sign is not offered back, nor its identity file asked for", async () => {
    const signing = await generateSigningIdentity("Dana Okafor");
    writePendingInvitation(
      await generateInvitation({
        allowedRelays: undefined,
        inviterName: "Dana Okafor",
        file: new File(
          ["first_name,last_name,dob\nAnn,Lee,1990-01-02\n"],
          "clients.csv",
          { type: "text/csv" },
        ),
        location: {
          origin: window.location.origin,
          signaling: {
            host: window.location.hostname,
            port: 443,
            path: "/api/",
            secure: true,
          },
        },
      }),
      {
        inviterName: "Dana Okafor",
        fileName: "clients.csv",
        signingFingerprint: await computeCertificateFingerprint(
          signing.certificate,
        ),
      },
    );
    onTestFinished(() => window.sessionStorage.clear());
    expect(await readPendingInvitation(new Date())).toBeDefined();

    stubJobApi({ listing: { configured: true, files: [CLIENTS_FILE] } });
    app.render(createElement(ConsoleInviterScreen));
    await expect
      .element(page.getByRole("button", { name: "Select clients.csv" }))
      .toBeInTheDocument();
    await flushPendingUpdates();
    expect(
      page
        .getByRole("heading", { name: "Your invitation is still open" })
        .query(),
    ).toBeNull();
    expect(browserIdentityControls()).toEqual([]);
  });
});

describe("console inviter signed receipt where the shared folder holds the working folder", () => {
  const ONE_FOLDER_CONSOLE: StubOptions = {
    sftp: { configured: true, host: "sftp.example.gov", port: 2222 },
    rendezvous: {
      configured: true,
      locator: "work",
      folderName: "work",
      sharesDataRoot: true,
      sharesDataRootUncertain: false,
      hasOwnSharedFolder: false,
    },
    webrtc: {
      configured: true,
      host: "signal.example.org",
      path: "/api/",
      secure: true,
      warnings: [],
    },
  };

  const keyRequests = (captured: Array<CapturedRequest>) =>
    captured.filter(({ url }) => url === "/api/jobs/signing/fingerprint");

  /** Choose `transport` on the review step, then the signed receipt. */
  async function chooseSignedReceipt(transport: string): Promise<void> {
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await page.getByLabelText(transport).click();
    await expect.element(page.getByLabelText(transport)).toBeChecked();
    await openDisclosure(/Receipts and record keeping/);
    await userEvent.selectOptions(
      page.getByLabelText("What this exchange produces"),
      "certificate",
    );
  }

  test.each(["Over SFTP", "Over WebRTC"])(
    "%s: the choice makes the key, and a change to a shared folder then warns",
    async (transport) => {
      const { captured } = stubJobApi(ONE_FOLDER_CONSOLE);
      await chooseSignedReceipt(transport);

      await expect
        .element(page.getByLabelText("Your signing key fingerprint"))
        .toBeInTheDocument();
      expect(keyRequests(captured)).toHaveLength(1);
      expect(page.getByText("Before you start this run").query()).toBeNull();

      await page.getByLabelText("Over a shared folder").click();
      await expect
        .element(
          page.getByText(
            sharedKeyFolderAdvisory("exchange", { onWindows: false }),
          ),
        )
        .toBeInTheDocument();
      await expect
        .element(page.getByLabelText("Your signing key fingerprint"))
        .toBeInTheDocument();
      expect(keyRequests(captured)).toHaveLength(1);
    },
  );

  test.each(["Over SFTP", "Over WebRTC"])(
    "%s, with a shared folder mounted: the choice warns, and only the button makes the key",
    async (transport) => {
      const { captured } = stubJobApi({
        ...ONE_FOLDER_CONSOLE,
        rendezvous: {
          configured: true,
          locator: "shared",
          folderName: "shared",
          sharesDataRoot: true,
          sharesDataRootUncertain: false,
          hasOwnSharedFolder: true,
        },
      });
      await chooseSignedReceipt(transport);

      await expect
        .element(
          page.getByText(
            sharedKeyFolderAdvisory("console", { onWindows: false }),
          ),
        )
        .toBeInTheDocument();
      await flushPendingUpdates();
      expect(keyRequests(captured)).toEqual([]);

      await page
        .getByRole("button", { name: "Create or show my fingerprint" })
        .click();
      await expect
        .element(page.getByLabelText("Your signing key fingerprint"))
        .toBeInTheDocument();
      expect(keyRequests(captured)).toHaveLength(1);
    },
  );

  test("a choice made before the report sends one request once it arrives", async () => {
    const api = stubJobApi({ ...ONE_FOLDER_CONSOLE, holdRendezvous: true });
    await chooseSignedReceipt("Over SFTP");
    await flushPendingUpdates();
    expect(keyRequests(api.captured)).toEqual([]);

    api.releaseRendezvous();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toBeInTheDocument();
    expect(keyRequests(api.captured)).toHaveLength(1);
  });

  test("where the report cannot be read, only the button makes the key", async () => {
    const { captured } = stubJobApi({
      ...ONE_FOLDER_CONSOLE,
      rendezvousFails: true,
    });
    await chooseSignedReceipt("Over SFTP");
    await vi.waitFor(() =>
      expect(
        captured.filter(({ url }) => url === "/api/jobs/rendezvous"),
      ).toHaveLength(3),
    );
    await flushPendingUpdates();
    await flushPendingUpdates();
    expect(keyRequests(captured)).toEqual([]);

    await page
      .getByRole("button", { name: "Create or show my fingerprint" })
      .click();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toBeInTheDocument();
    expect(keyRequests(captured)).toHaveLength(1);
  });

  test("a key already in the shared folder is warned of beside the create button, which stays available", async () => {
    const { captured } = stubJobApi({
      ...ONE_FOLDER_CONSOLE,
      sharedKeys: [{ place: "workingFolder" }],
    });
    await chooseSignedReceipt("Over SFTP");
    expect(page.getByText(SHARED_SIGNING_KEY_TITLE).query()).toBeNull();
    await page.getByLabelText("Over a shared folder").click();
    await expect
      .element(page.getByText(SHARED_SIGNING_KEY_TITLE))
      .toBeInTheDocument();
    expect(
      captured
        .filter(({ url }) => url === "/api/jobs/signing/shared")
        .map(({ body }) => JSON.parse(String(body)) as unknown),
    ).toContainEqual({ sharedFolders: "console" });
    await expect
      .element(page.getByRole("button", { name: "Create invitation" }))
      .toBeEnabled();
  });

  test("Over a shared folder: the choice warns, and only the button makes the key", async () => {
    const { captured } = stubJobApi(ONE_FOLDER_CONSOLE);
    await chooseSignedReceipt("Over a shared folder");

    await expect
      .element(
        page.getByText(
          sharedKeyFolderAdvisory("exchange", { onWindows: false }),
        ),
      )
      .toBeInTheDocument();
    await flushPendingUpdates();
    expect(keyRequests(captured)).toEqual([]);

    await page
      .getByRole("button", { name: "Create or show my fingerprint" })
      .click();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toBeInTheDocument();
    expect(keyRequests(captured)).toHaveLength(1);
  });
});

describe("console inviter file-handling gate", () => {
  const RUN_HERE_SFTP = {
    configured: true,
    host: "dr.example.gov",
    port: 2222,
    path: "/drops/alcove",
  };

  test("states the bilateral agreement as soon as retain mode goes on", async () => {
    stubJobApi({ sftp: RUN_HERE_SFTP });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openExchangeFiles();
    expect(app.container.textContent).not.toContain(
      RETAIN_MODE_BILATERAL_NOTICE,
    );

    await page.getByLabelText("Keep every exchange file").click();
    await expect
      .element(page.getByText("Both sides must set this", { exact: true }))
      .toBeInTheDocument();
    expect(app.container.textContent).toContain(RETAIN_MODE_BILATERAL_NOTICE);
    await expect
      .element(
        page.getByRole("button", { name: "Create invitation", exact: true }),
      )
      .toBeEnabled();
  });

  test("writing without renaming states its caveat, summarizes the closed card and reaches the run", async () => {
    const api = stubJobApi({ sftp: RUN_HERE_SFTP });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openExchangeFiles();
    expect(app.container.textContent).not.toContain(
      WRITE_WITHOUT_RENAMING_NOTICE,
    );

    await setCheckbox("Write files without renaming them", true);
    expect(app.container.textContent).toContain(WRITE_WITHOUT_RENAMING_NOTICE);
    // The choice is its own: retain mode stays off.
    await expect
      .element(page.getByLabelText("Keep every exchange file"))
      .not.toBeChecked();

    await page.getByRole("button", { name: /How files are handled/ }).click();
    await expect
      .element(page.getByText("Writing without renaming"))
      .toBeInTheDocument();

    await clickSettled(
      page.getByRole("button", { name: "Create invitation", exact: true }),
    );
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
    const intent = JSON.parse(post?.body ?? "{}") as {
      options?: Record<string, unknown>;
    };
    expect(intent.options?.writeWithoutRenaming).toBe(true);
    expect(intent.options?.retainFiles).toBeUndefined();
  });

  const SEPARATE_FOLDERS_SFTP = {
    configured: true,
    host: "dr.example.gov",
    port: 2222,
    inboundPath: "/from-partner",
    outboundPath: "/to-partner",
  };

  test("a connection over separate folders turns keeping every file on for the invitation and the run", async () => {
    const api = stubJobApi({ sftp: SEPARATE_FOLDERS_SFTP });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await expect.element(page.getByText("Ready to try")).toBeInTheDocument();
    await openExchangeFiles();
    const keep = page.getByLabelText("Keep every exchange file");
    await expect.element(keep).toBeChecked();
    await expect.element(keep).toBeDisabled();
    await expect
      .element(page.getByText(SPLIT_PAIR_RETAIN_LOCKED_REASON))
      .toBeInTheDocument();

    await page
      .getByRole("button", { name: "Create invitation", exact: true })
      .click();
    await page.getByRole("button", { name: "Show full invitation" }).click();
    const token = await decodeInvitation(
      (document.querySelector(`.${styles.revealArea}`) as HTMLTextAreaElement)
        .value,
    );
    expect(token.inviterRetainsFiles).toBe(true);
    expect(token.connectionEndpoint).toMatchObject({
      inboundPath: "/from-partner",
      outboundPath: "/to-partner",
    });
    await vi.waitFor(() => {
      const post = api.captured.find(
        (request) => request.url === "/api/jobs" && request.method === "POST",
      );
      expect(JSON.parse(post?.body ?? "{}")).toMatchObject({
        options: { retainFiles: true },
      });
    });
  });

  test.each([
    ["off", false],
    ["on", true],
  ])(
    "without separate folders keeping every file is %s, as the operator had it",
    async (_label, chosen) => {
      stubJobApi({
        sftp: { configured: false },
        sftpSet: SEPARATE_FOLDERS_SFTP,
      });
      app.render(createElement(ConsoleInviterScreen));
      await reachReviewCreate();
      await page.getByLabelText("Over SFTP").click();
      await openExchangeFiles();
      const keep = page.getByLabelText("Keep every exchange file");
      if (chosen) await setRetainMode(true);

      await page.getByRole("button", { name: "Set up connection" }).click();
      await userEvent.fill(
        page.getByLabelText("SFTP server address"),
        "dr.example.gov",
      );
      await userEvent.fill(page.getByLabelText("Username"), "linkage");
      await userEvent.fill(
        page.getByLabelText("Folder", { exact: true }),
        "/from-partner",
      );
      await page.getByRole("button", { name: "Use separate folders" }).click();
      await expect
        .element(page.getByLabelText("Folder your partner writes to"))
        .toHaveValue("/from-partner");
      await userEvent.fill(
        page.getByLabelText("Folder you write to"),
        "/to-partner",
      );
      await userEvent.fill(
        page.getByLabelText("Server fingerprint"),
        `SHA256:${"A".repeat(43)}`,
      );
      await userEvent.fill(
        page.getByLabelText("File reference"),
        "@/run/secrets/partner-key",
      );
      await page.getByRole("button", { name: "Save connection" }).click();
      await expect.element(page.getByText("Ready to try")).toBeInTheDocument();
      await expect.element(keep).toBeDisabled();
      await expect.element(keep).toBeChecked();

      await page.getByRole("button", { name: "Clear connection" }).click();
      await expect.element(keep).toBeEnabled();
      expect((keep.element() as HTMLInputElement).checked).toBe(chosen);
    },
  );

  test("an inadmissible draft blocks the mint and says why", async () => {
    stubJobApi({ sftp: RUN_HERE_SFTP });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await turnRetainModeOn();

    // Retain mode requires timestamped filenames; stating them off is a
    // combination the library refuses, caught before the terms are sealed.
    await userEvent.selectOptions(
      page.getByLabelText("Timestamped filenames"),
      "off",
    );
    await expect
      .element(
        page.getByText(
          /^"Keep every exchange file" needs timestamped filenames\./,
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("button", { name: "Create invitation", exact: true }),
      )
      .toBeDisabled();
    // Shown beside the action, and voiced for a screen reader at the button.
    await expect
      .element(
        page.getByText(
          /^Resolve the file-handling settings above to continue\. The problem: "Keep every exchange file" needs/,
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          /^Resolve the file-handling settings above before you can create\. The problem: "Keep every exchange file" needs/,
        ),
      )
      .toBeInTheDocument();
    // The terms are unsealed: the step still stands, with no invitation minted.
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Review & create");

    // Restoring the implied toggle clears the problem and the gate together.
    await userEvent.selectOptions(
      page.getByLabelText("Timestamped filenames"),
      "auto",
    );
    await expect
      .element(
        page.getByRole("button", { name: "Create invitation", exact: true }),
      )
      .toBeEnabled();
    await expect
      .element(page.getByText("Ready to create the invitation."))
      .toBeInTheDocument();
  });
});

describe("console inviter diagnostics gate", () => {
  const RUN_HERE_SFTP = {
    configured: true,
    host: "dr.example.gov",
    port: 2222,
    path: "/drops/alcove",
  };

  test("an unconfirmed sweep blocks the mint and names the card in both places", async () => {
    stubJobApi({ sftp: RUN_HERE_SFTP });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openDisclosure(/Diagnostics and recovery/);

    // A sweep deletes what a crashed run left behind, so it runs only on the
    // operator's word that nothing else is using the directory. Asking for one
    // without giving that word is a form problem, caught before the mint.
    await setCheckbox(SWEEP_CONTROL_LABEL, true);

    await expect
      .element(
        page.getByRole("button", { name: "Create invitation", exact: true }),
      )
      .toBeDisabled();
    // Shown beside the action, and voiced for a screen reader at the button.
    await expect
      .element(
        page.getByText(
          /^Resolve the diagnostics-and-recovery settings above to continue\. The problem: /,
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          /^Resolve the diagnostics-and-recovery settings above before you can create\. The problem: /,
        ),
      )
      .toBeInTheDocument();

    await setCheckbox(SWEEP_CONFIRMATION_LABEL, true);

    await expect
      .element(
        page.getByRole("button", { name: "Create invitation", exact: true }),
      )
      .toBeEnabled();
    await expect
      .element(page.getByText("Ready to create the invitation."))
      .toBeInTheDocument();
  });
});

describe("console inviter split-rendezvous retain gate", () => {
  /** A console mounted with two rendezvous folders, both of them named. */
  const SPLIT_RENDEZVOUS = {
    configured: true,
    hasOwnSharedFolder: true,
    split: true,
    locator: "from-partner",
    folderName: "from-partner",
    outboundLocator: "to-partner",
    outboundFolderName: "to-partner",
  };

  test("a split console blocks Create until retain mode is on", async () => {
    stubJobApi({ sftp: { configured: false }, rendezvous: SPLIT_RENDEZVOUS });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    // The two mounts make filedrop the default transport, and retain mode starts
    // off -- the state the console's provisioning and the operator's own choice
    // disagree in, which the create gate holds.
    await expect
      .element(page.getByLabelText("Over a shared folder"))
      .toBeChecked();
    await expect
      .element(
        page.getByRole("button", { name: "Create invitation", exact: true }),
      )
      .toBeDisabled();
    expect(app.container.textContent).toContain(
      SPLIT_RENDEZVOUS_RETAIN_REQUIREMENT,
    );

    await turnRetainModeOn();
    await expect
      .element(
        page.getByRole("button", { name: "Create invitation", exact: true }),
      )
      .toBeEnabled();
  });

  test("retain mode turned off after the transport was chosen holds the mint", async () => {
    // The ordering the gate exists for: the transport is settled on the chooser
    // and retain mode on a card below it, so the requirement can be satisfied and
    // then withdrawn. Nothing partner-facing may be minted after that -- neither
    // the endpoint nor the accept kit's disclosure -- for a rendezvous the run
    // would refuse.
    stubJobApi({ sftp: { configured: false }, rendezvous: SPLIT_RENDEZVOUS });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await turnRetainModeOn();
    await expect
      .element(
        page.getByRole("button", { name: "Create invitation", exact: true }),
      )
      .toBeEnabled();

    await setRetainMode(false);
    await expect
      .element(page.getByLabelText("Keep every exchange file"))
      .not.toBeChecked();
    await expect
      .element(
        page.getByRole("button", { name: "Create invitation", exact: true }),
      )
      .toBeDisabled();
    expect(app.container.textContent).toContain(
      SPLIT_RENDEZVOUS_RETAIN_REQUIREMENT,
    );
    // The terms stay unsealed: no invitation was minted.
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Review & create");
  });
});

describe("console inviter over WebRTC", () => {
  const TURN_FIELD = "Relay (TURN) servers, optional";
  const RELAY_INPUT_LABELS = [
    TURN_FIELD,
    "WebSocket relay url, optional",
    "Relay registrar address, optional",
    "Exchange id at the registrar",
  ];
  const relayInputsShown = () =>
    RELAY_INPUT_LABELS.filter(
      (label) => page.getByLabelText(label).query() !== null,
    );
  const setRelayButton = () =>
    page.getByRole("button", { name: "Set a relay", exact: true });
  const changeRelayButton = () =>
    page.getByRole("button", { name: "Change relay", exact: true });
  const removeRelayButton = () =>
    page.getByRole("button", { name: "Remove relay", exact: true });
  const relayDoneButton = () =>
    page.getByRole("button", { name: "Done", exact: true });

  test("starts with no address, fills the web app's only when asked, and mints for its server", async () => {
    const api = stubJobApi({
      webrtcSet: {
        configured: true,
        host: "signal.example.org",
        port: 8443,
        path: "/api/",
        secure: true,
        webAppOrigin: "https://psi.alcoveproject.org",
        warnings: [],
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();

    await page.getByLabelText("Over WebRTC").click();
    const field = page.getByLabelText("Coordination server or web app address");
    await expect.element(field).toHaveValue("");
    await expect
      .element(
        page.getByRole("button", { name: "Create invitation", exact: true }),
      )
      .toBeDisabled();
    await expect
      .element(
        page.getByText("Set the coordination server above to continue.").last(),
      )
      .toBeInTheDocument();

    await page
      .getByRole("button", { name: "Use the Alcove web app's server" })
      .click();
    await expect.element(field).toHaveValue("https://psi.alcoveproject.org");
    await page.getByRole("button", { name: "Set address and relay" }).click();
    await expect
      .element(page.getByText("wss://signal.example.org:8443/api/"))
      .toBeInTheDocument();
    const put = api.captured.find(
      (request) =>
        request.url === "/api/jobs/webrtc" && request.method === "PUT",
    );
    expect(JSON.parse(put?.body ?? "{}")).toEqual({
      address: "https://psi.alcoveproject.org",
    });
    // A WebRTC run handles no files, so the file-handling settings are not
    // offered.
    expect(
      page.getByRole("button", { name: /How files are handled/ }).query(),
    ).toBeNull();

    await page
      .getByRole("button", { name: "Create invitation", exact: true })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Your invitation is ready");
    await expect
      .element(page.getByText("Invitation as a link"))
      .toBeInTheDocument();

    await page.getByRole("button", { name: "Show full invitation" }).click();
    const encoded = (
      document.querySelector(`.${styles.revealArea}`) as HTMLTextAreaElement
    ).value;
    const token = await decodeInvitation(encoded);
    expect(token.connectionEndpoint).toStrictEqual({
      channel: "webrtc",
      host: "signal.example.org",
      port: 8443,
      path: "/api/",
    });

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
    expect(intent.channel).toBe("webrtc");
    expect(intent.side).toBe("inviter");
    expect(intent.sweepExchangeFiles).toBeUndefined();
    expect(intent.signalingServer).toStrictEqual({
      host: "signal.example.org",
      port: 8443,
      path: "/api/",
    });
  });

  test("keeps every relay input behind one line until the operator sets a relay, and the card names none unset", async () => {
    const websocket = "wss://wsrelay.example.org/relay";
    const api = stubJobApi({
      webrtcSet: {
        configured: true,
        host: "signal.example.org",
        path: "/api/",
        secure: true,
        warnings: [],
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();

    await page.getByLabelText("Over WebRTC").click();
    await expect
      .element(page.getByLabelText("Coordination server or web app address"))
      .toBeInTheDocument();
    await expect.element(page.getByText(NO_RELAY_SUMMARY)).toBeInTheDocument();
    await expect.element(setRelayButton()).toBeEnabled();
    expect(relayInputsShown()).toEqual([]);
    expect(changeRelayButton().query()).toBeNull();
    expect(removeRelayButton().query()).toBeNull();

    await setRelayButton().click();
    await expect.element(page.getByLabelText(TURN_FIELD)).toHaveFocus();
    expect(relayInputsShown()).toEqual(RELAY_INPUT_LABELS);
    expect(page.getByText(NO_RELAY_SUMMARY).query()).toBeNull();
    await relayDoneButton().click();
    await expect.element(setRelayButton()).toHaveFocus();
    expect(relayInputsShown()).toEqual([]);

    await setRelayButton().click();
    const websocketField = page.getByLabelText("WebSocket relay url, optional");
    await userEvent.fill(websocketField, "ws://wsrelay.example.org/relay");
    await relayDoneButton().click();
    await expect
      .element(websocketField)
      .toHaveAttribute("aria-invalid", "true");
    await expect
      .element(page.getByText(/^The WebSocket relay url must be a wss:\/\//))
      .toBeInTheDocument();

    await userEvent.fill(websocketField, websocket);
    await relayDoneButton().click();
    await expect
      .element(page.getByText(ownRelaySummary({ websocket })))
      .toBeInTheDocument();
    await expect.element(changeRelayButton()).toHaveFocus();
    expect(relayInputsShown()).toEqual([]);
    await changeRelayButton().click();
    await expect.element(websocketField).toHaveValue(websocket);
    await relayDoneButton().click();
    await removeRelayButton().click();
    await expect.element(setRelayButton()).toHaveFocus();
    await expect.element(page.getByText(NO_RELAY_SUMMARY)).toBeInTheDocument();

    await userEvent.fill(
      page.getByLabelText("Coordination server or web app address"),
      "wss://signal.example.org/api/",
    );
    await page.getByRole("button", { name: "Set address and relay" }).click();
    await expect
      .element(page.getByText("wss://signal.example.org/api/"))
      .toBeInTheDocument();
    const put = api.captured.find(
      (request) =>
        request.url === "/api/jobs/webrtc" && request.method === "PUT",
    );
    expect(JSON.parse(put?.body ?? "{}")).toEqual({
      address: "wss://signal.example.org/api/",
    });
    const cardText = app.container.textContent;
    expect(cardText).not.toContain(NO_RELAY_SUMMARY);
    expect(cardText).not.toContain("No relay is set");
    expect(cardText).not.toContain("Relays through");
    expect(cardText).not.toContain("Falls back to the WebSocket relay");
    expect(setRelayButton().query()).toBeNull();
  });

  test("names a held relay on the card, and on the form as one line until Change opens it", async () => {
    const ownRelay = {
      turn: ["turns:relay.example.org:443?transport=tcp"],
      websocket: "wss://wsrelay.example.org/relay",
      relayRegistrar: {
        url: "https://registrar.example.org",
        exchangeId: "q3-linkage-7f2c",
      },
    };
    stubJobApi({
      webrtc: {
        configured: true,
        host: "signal.example.org",
        path: "/api/",
        secure: true,
        ownRelay,
        warnings: [],
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();

    await page.getByLabelText("Over WebRTC").click();
    await expect
      .element(page.getByText(/^Relays through turns:relay\.example\.org/))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Enroll this exchange at your relay"))
      .toBeInTheDocument();

    await page.getByRole("button", { name: "Change address or relay" }).click();
    await expect
      .element(page.getByText(ownRelaySummary(ownRelay)))
      .toBeInTheDocument();
    await expect.element(removeRelayButton()).toBeInTheDocument();
    expect(relayInputsShown()).toEqual([]);
    expect(setRelayButton().query()).toBeNull();

    await changeRelayButton().click();
    await expect.element(page.getByLabelText(TURN_FIELD)).toHaveFocus();
    await expect
      .element(page.getByLabelText(TURN_FIELD))
      .toHaveValue(ownRelay.turn[0]);
    await expect
      .element(page.getByLabelText("WebSocket relay url, optional"))
      .toHaveValue(ownRelay.websocket);
    await expect
      .element(page.getByLabelText("Relay registrar address, optional"))
      .toHaveValue(ownRelay.relayRegistrar.url);
    await expect
      .element(page.getByLabelText("Exchange id at the registrar"))
      .toHaveValue(ownRelay.relayRegistrar.exchangeId);
  });

  test("sets a relay beside the server, states its enrollment before the run, and names it in the invitation", async () => {
    const ownRelay = {
      turn: ["turns:relay.example.org:443?transport=tcp"],
      relayRegistrar: {
        url: "https://registrar.example.org",
        exchangeId: "q3-linkage-7f2c",
      },
    };
    const api = stubJobApi({
      webrtcSet: {
        configured: true,
        host: "signal.example.org",
        path: "/api/",
        secure: true,
        ownRelay,
        warnings: [],
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();

    await page.getByLabelText("Over WebRTC").click();
    await userEvent.fill(
      page.getByLabelText("Coordination server or web app address"),
      "wss://signal.example.org/api/",
    );
    await setRelayButton().click();
    const turnField = page.getByLabelText(TURN_FIELD);
    await userEvent.fill(turnField, "turn:county:secret@relay.example.org");
    await page.getByRole("button", { name: "Set address and relay" }).click();
    await expect
      .element(page.getByText(/^Line 1: .*names a user before its host/))
      .toBeInTheDocument();
    expect(relayInputsShown()).toEqual(RELAY_INPUT_LABELS);
    expect(
      api.captured.some(
        (request) =>
          request.url === "/api/jobs/webrtc" && request.method === "PUT",
      ),
    ).toBe(false);

    await userEvent.fill(turnField, ownRelay.turn[0]);
    await userEvent.fill(
      page.getByLabelText("Relay registrar address, optional"),
      ownRelay.relayRegistrar.url,
    );
    await userEvent.fill(
      page.getByLabelText("Exchange id at the registrar"),
      ownRelay.relayRegistrar.exchangeId,
    );
    await page.getByRole("button", { name: "Set address and relay" }).click();
    await expect
      .element(page.getByText("Enroll this exchange at your relay").last())
      .toBeInTheDocument();
    await expect
      .element(page.getByText(/run alcove relay enroll in that folder/))
      .toBeInTheDocument();
    const put = api.captured.find(
      (request) =>
        request.url === "/api/jobs/webrtc" && request.method === "PUT",
    );
    expect(JSON.parse(put?.body ?? "{}")).toEqual({
      address: "wss://signal.example.org/api/",
      ownRelay,
    });

    await page
      .getByRole("button", { name: "Create invitation", exact: true })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Your invitation is ready");
    await page.getByRole("button", { name: "Show full invitation" }).click();
    const encoded = (
      document.querySelector(`.${styles.revealArea}`) as HTMLTextAreaElement
    ).value;
    const token = await decodeInvitation(encoded);
    expect(token.connectionEndpoint).toStrictEqual({
      channel: "webrtc",
      host: "signal.example.org",
      path: "/api/",
      relay: { turn: ownRelay.turn },
    });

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
    expect(intent.signalingServer).toStrictEqual({
      host: "signal.example.org",
      path: "/api/",
      relay: { turn: ownRelay.turn },
    });
  });

  test("sets a WebSocket relay beside the server, refuses one the library refuses on its own field, and names it in the invitation", async () => {
    const ownRelay = {
      turn: ["turns:relay.example.org:443?transport=tcp"],
      websocket: "wss://wsrelay.example.org/relay",
      relayRegistrar: {
        url: "https://registrar.example.org",
        exchangeId: "q3-linkage-7f2c",
      },
    };
    const invitedRelay = {
      turn: ownRelay.turn,
      websocket: ownRelay.websocket,
      websocketExchangeId: ownRelay.relayRegistrar.exchangeId,
    };
    const api = stubJobApi({
      webrtcSet: {
        configured: true,
        host: "signal.example.org",
        path: "/api/",
        secure: true,
        ownRelay,
        warnings: [],
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();

    await page.getByLabelText("Over WebRTC").click();
    await userEvent.fill(
      page.getByLabelText("Coordination server or web app address"),
      "wss://signal.example.org/api/",
    );
    await setRelayButton().click();
    const websocketField = page.getByLabelText("WebSocket relay url, optional");
    await expect
      .element(websocketField)
      .toHaveAccessibleDescription(
        ownWebSocketRelayFieldDescription("invitation"),
      );
    await userEvent.fill(page.getByLabelText(TURN_FIELD), ownRelay.turn[0]);
    await userEvent.fill(websocketField, "ws://wsrelay.example.org/relay");
    await page.getByRole("button", { name: "Set address and relay" }).click();
    await expect
      .element(websocketField)
      .toHaveAttribute("aria-invalid", "true");
    await expect
      .element(page.getByText(/^The WebSocket relay url must be a wss:\/\//))
      .toBeInTheDocument();
    await expect
      .element(page.getByLabelText(TURN_FIELD))
      .not.toHaveAttribute("aria-invalid", "true");
    expect(
      api.captured.some(
        (request) =>
          request.url === "/api/jobs/webrtc" && request.method === "PUT",
      ),
    ).toBe(false);

    await userEvent.fill(websocketField, ownRelay.websocket);
    await userEvent.fill(
      page.getByLabelText("Relay registrar address, optional"),
      ownRelay.relayRegistrar.url,
    );
    await userEvent.fill(
      page.getByLabelText("Exchange id at the registrar"),
      ownRelay.relayRegistrar.exchangeId,
    );
    await page.getByRole("button", { name: "Set address and relay" }).click();
    await expect
      .element(
        page.getByText(
          /^Relays through .* Falls back to the WebSocket relay wss:\/\/wsrelay\.example\.org\/relay when no other connection opens, and the invitation names it for your partner\. The relay key is registered at/,
        ),
      )
      .toBeInTheDocument();
    const put = api.captured.find(
      (request) =>
        request.url === "/api/jobs/webrtc" && request.method === "PUT",
    );
    expect(JSON.parse(put?.body ?? "{}")).toEqual({
      address: "wss://signal.example.org/api/",
      ownRelay,
    });

    await page.getByRole("button", { name: "Change address or relay" }).click();
    await expect
      .element(page.getByText(ownRelaySummary(ownRelay)))
      .toBeInTheDocument();
    await changeRelayButton().click();
    await expect.element(websocketField).toHaveValue(ownRelay.websocket);
    await page.getByRole("button", { name: "Cancel" }).click();

    await page
      .getByRole("button", { name: "Create invitation", exact: true })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Your invitation is ready");
    await page.getByRole("button", { name: "Show full invitation" }).click();
    const encoded = (
      document.querySelector(`.${styles.revealArea}`) as HTMLTextAreaElement
    ).value;
    const token = await decodeInvitation(encoded);
    expect(token.connectionEndpoint).toStrictEqual({
      channel: "webrtc",
      host: "signal.example.org",
      path: "/api/",
      relay: invitedRelay,
    });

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
    expect(intent.signalingServer).toStrictEqual({
      host: "signal.example.org",
      path: "/api/",
      relay: invitedRelay,
    });
  });

  test("change, cancel, then clear leaves an empty form", async () => {
    stubJobApi({
      webrtc: {
        configured: true,
        host: "signal.example.org",
        path: "/api/",
        secure: true,
        ownRelay: { turn: ["turns:relay.example.org:443?transport=tcp"] },
        warnings: [],
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();

    await page.getByLabelText("Over WebRTC").click();
    await page.getByRole("button", { name: "Change address or relay" }).click();
    await changeRelayButton().click();
    await expect
      .element(page.getByLabelText(TURN_FIELD))
      .toHaveValue("turns:relay.example.org:443?transport=tcp");
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Clear address and relay" }).click();
    await expect
      .element(page.getByLabelText("Coordination server or web app address"))
      .toHaveValue("");
    await expect.element(page.getByText(NO_RELAY_SUMMARY)).toBeInTheDocument();
    expect(relayInputsShown()).toEqual([]);
    await setRelayButton().click();
    await expect.element(page.getByLabelText(TURN_FIELD)).toHaveValue("");
  });

  test("opens the relay fields to show the console's refusal of the relay", async () => {
    const refusal =
      "The relay is refused: the relay names more than 8 turn urls. " +
      "Correct it and set it again.";
    stubJobApi({ webrtcRefusal: refusal });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();

    await page.getByLabelText("Over WebRTC").click();
    await userEvent.fill(
      page.getByLabelText("Coordination server or web app address"),
      "wss://signal.example.org/api/",
    );
    await setRelayButton().click();
    await userEvent.fill(
      page.getByLabelText(TURN_FIELD),
      "turns:relay.example.org:443?transport=tcp",
    );
    await relayDoneButton().click();
    await expect.element(changeRelayButton()).toBeInTheDocument();
    expect(relayInputsShown()).toEqual([]);
    await page.getByRole("button", { name: "Set address and relay" }).click();
    await expect.element(page.getByText(refusal)).toBeInTheDocument();
    await expect
      .element(page.getByLabelText(TURN_FIELD))
      .toHaveAttribute("aria-invalid", "true");
    await expect
      .element(page.getByLabelText("Coordination server or web app address"))
      .not.toHaveAttribute("aria-invalid", "true");
  });

  test("holds the create without asking for a server while the console has not answered", async () => {
    const api = stubJobApi({ holdWebrtc: true });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();

    await page.getByLabelText("Over WebRTC").click();
    await expect
      .element(
        page.getByRole("button", { name: "Create invitation", exact: true }),
      )
      .toBeDisabled();
    expect(app.container.textContent).toContain(
      "Checking the coordination server.",
    );
    expect(app.container.textContent).not.toContain(
      "Set the coordination server above to continue.",
    );

    api.releaseWebrtc();
    await expect
      .element(
        page.getByText("Set the coordination server above to continue.").last(),
      )
      .toBeInTheDocument();
  });

  test("creates no invitation when the coordination server changed since the page read it", async () => {
    const shown = {
      configured: true,
      host: "signal.example.org",
      path: "/api/",
      secure: true,
      warnings: [],
    };
    const api = stubJobApi({ webrtc: shown });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await page.getByLabelText("Over WebRTC").click();
    await expect
      .element(page.getByText("wss://signal.example.org/api/"))
      .toBeInTheDocument();

    // Another tab sets a different server.
    api.setWebrtc({ ...shown, host: "other.example.org" });
    await page
      .getByRole("button", { name: "Create invitation", exact: true })
      .click();
    await expect
      .element(
        page.getByText("The coordination server or relay changed").first(),
      )
      .toBeInTheDocument();
    // The review step shows the server the console now holds, and no run
    // started.
    await expect
      .element(page.getByText("wss://other.example.org/api/"))
      .toBeInTheDocument();
    expect(
      api.captured.some(
        (request) => request.url === "/api/jobs" && request.method === "POST",
      ),
    ).toBe(false);
  });
});

describe("console inviter mint and run", () => {
  test("seeds from the profile and runs a job whose intent holds inputFile, not inputCsv", async () => {
    expectConsole(
      "warn",
      "server job warning: the two parties pinned different host keys for this server",
      "server job warning: This exchange resolved to many-to-one matching.",
    );
    const api = stubJobApi({
      sftp: {
        configured: true,
        host: "dr.example.gov",
        port: 2222,
        path: "/drops/alcove",
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();

    // The ledger/answers seeded from the profile: the file and its row count.
    await expect
      .element(page.getByText("clients.csv - 2 rows"))
      .toBeInTheDocument();

    // SFTP is the default; create routes to the live run (share screen).
    await page
      .getByRole("button", { name: "Create invitation", exact: true })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Your invitation is ready");

    // A server-job run: the keep-open callout says that leaving leaves it
    // running and where it is stopped, never that a browser listens. The whole
    // sentence is asserted -- a substring would also
    // pass a false "leaving abandons the run" claim.
    await expect
      .element(
        page.getByText(
          "You can leave this page: the exchange keeps running. To stop it, " +
            "go to the start page.",
        ),
      )
      .toBeInTheDocument();
    expect(
      page.getByText("Your browser is listening for your partner").query(),
    ).toBeNull();

    // The minted code holds the authored connection's locator, never inline
    // content.
    await page.getByRole("button", { name: "Show full invitation" }).click();
    const encoded = (
      document.querySelector(`.${styles.revealArea}`) as HTMLTextAreaElement
    ).value;
    const token = await decodeInvitation(encoded);
    expect(token.connectionEndpoint).toEqual({
      channel: "sftp",
      host: "dr.example.gov",
      port: 2222,
      path: "/drops/alcove",
    });

    // The run POSTs an intent holding the mounted-file REFERENCE, not the content,
    // and no connection field (the console provisions the one server).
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
    expect(intent.channel).toBe("sftp");
    expect(intent.remote).toBeUndefined();
    expect(intent.inputCsv).toBeUndefined();
    expect(intent.inputFile).toEqual({ name: "clients.csv" });

    await vi.waitFor(() =>
      expect(
        api.captured.some(
          (request) => request.url === "/api/jobs/job-7/events",
        ),
      ).toBe(true),
    );
    // The wait names the partner, with the invitation still there to share.
    const statusPanel = page.getByRole("region", { name: "Status" });
    await expect.element(statusPanel).toMatchTextContent("Getting ready");
    api.emitEvent({ v: 1, type: "waitingForPartner" });
    await expect
      .element(statusPanel)
      .toMatchTextContent("Waiting for your partner");
    await expect
      .element(page.getByRole("heading", { name: "Share this invitation" }))
      .toBeInTheDocument();
    // Advancing past the wait flips the phase to the active run; the keep-open
    // callout persists through it.
    api.emitEvent({ v: 1, type: "stage", id: "confirming protocol" });
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange in progress");
    await expect
      .element(
        page.getByText(
          "You can leave this page: the exchange keeps running. To stop it, " +
            "go to the start page.",
        ),
      )
      .toBeInTheDocument();

    // The run-warnings region stands through the whole run, empty until a warning
    // arrives, so an arrival is a change to a region already being observed
    // rather than a freshly inserted node.
    const warningsRegion = page.getByTestId("run-warnings-announcement");
    await expect.element(warningsRegion).toBeInTheDocument();
    expect(warningsRegion.element().textContent).toBe("");

    // A relay warning (the host-key divergence notice the security review requires
    // the operator to see) appears in the run UI without ending the run.
    api.emitEvent({
      v: 1,
      type: "warning",
      message: "the two parties pinned different host keys for this server",
    });
    // The headline reads twice -- the region announces it, the visible Alert is
    // titled with it -- so the visible one is the last of the two.
    await expect
      .element(page.getByText("The exchange reported a warning").last())
      .toBeVisible();
    await expect
      .element(warningsRegion)
      .toMatchTextContent("The exchange reported a warning");
    // The region announces the headline alone; the Alert holding the message has
    // no live role that would voice it a second time.
    expect(
      page
        .getByText("the two parties pinned different host keys for this server")
        .element()
        .closest('[role="alert"], [role="status"]'),
    ).toBeNull();

    // A relayed line the CLI logs at information level shows as information,
    // and the warning count the region announces stays at one.
    api.emitEvent({
      v: 1,
      type: "warning",
      source: "resolvedCardinality",
      message: "This exchange resolved to many-to-one matching.",
    });
    const notice = page.getByText(
      "This exchange resolved to many-to-one matching.",
    );
    await expect.element(notice).toBeVisible();
    expect(alertStatus(notice.element())).toBe("info");
    expect(
      alertStatus(
        page
          .getByText(
            "the two parties pinned different host keys for this server",
          )
          .element(),
      ),
    ).toBe("warn");
    await expect
      .element(warningsRegion)
      .toMatchTextContent("The exchange reported a warning");

    // The result completes the run on the console's endpoint. Its one spoken
    // line has the warning in it, which its own region no longer says.
    const status = listenForStatus();
    api.emitEvent({ v: 1, type: "result", resultWritten: true });
    api.closeEvents();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange complete");
    await expect
      .poll(() => status.heard().join("\n"))
      .toMatch(/^Exchange complete.*The exchange reported a warning\.$/m);
    status.stop();
    expect(warningsRegion.element().textContent).toBe("");
  });

  test("a filedrop invitation holds the shared folder's name the console reported", async () => {
    stubJobApi({
      sftp: { configured: false },
      rendezvous: {
        configured: true,
        hasOwnSharedFolder: true,
        locator: "alcove",
        folderName: "alcove",
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    // Filedrop is the default (a rendezvous mount, no sftp server) and runs here.
    await expect
      .element(page.getByLabelText("Over a shared folder"))
      .toBeChecked();

    await page
      .getByRole("button", { name: "Create invitation", exact: true })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Your invitation is ready");
    await expectSharedFolderPartnerNote();

    await page.getByRole("button", { name: "Show full invitation" }).click();
    const encoded = (
      document.querySelector(`.${styles.revealArea}`) as HTMLTextAreaElement
    ).value;
    const token = await decodeInvitation(encoded);
    // The partner-bound token discloses only the shared folder's name; no path on
    // the console is representable in it -- the mount is never sent to the
    // browser to begin with.
    expect(token.connectionEndpoint).toEqual({
      channel: "filedrop",
      path: "alcove",
    });
  });

  test("the coverage sweep posts the mounted-file name only", async () => {
    const api = stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    await page.getByRole("button", { name: "Select clients.csv" }).click();
    await expect.element(page.getByText("Selected")).toBeInTheDocument();

    // The screen's coverage provider posts to the console sweep with the file's
    // name (the CLI reads it in place; no freshness pair, no inline content).
    await vi.waitFor(() => {
      expect(
        api.captured.some(
          (request) =>
            request.url === "/api/jobs/inputs/coverage" &&
            request.method === "POST",
        ),
      ).toBe(true);
    });
    const post = api.captured.find(
      (request) => request.url === "/api/jobs/inputs/coverage",
    );
    const body = JSON.parse(post?.body ?? "{}") as Record<string, unknown>;
    expect(body.name).toBe("clients.csv");
    expect(body.sizeBytes).toBeUndefined();
    expect(body.modifiedAt).toBeUndefined();
  });
});

/** The ledger's How it runs value, read from the row whose term names it. */
function ledgerHowItRuns(): string | null | undefined {
  const ledger = document.querySelector('aside[aria-label="This exchange"]');
  const row = Array.from(ledger?.querySelectorAll("dt") ?? []).find(
    (term) => term.childNodes[0].childNodes[0].textContent === "How it runs",
  );
  return row?.nextElementSibling?.textContent;
}

describe("console inviter names its transport in How it runs", () => {
  const CASES = [
    {
      transport: "an SFTP",
      api: {
        sftp: { configured: true, host: "sftp.example.gov", port: 2222 },
      },
      card: "Over SFTP",
      label: "SFTP",
      topBarNote: "SFTP",
    },
    {
      transport: "a shared-folder",
      api: {
        sftp: { configured: false },
        rendezvous: {
          configured: true,
          hasOwnSharedFolder: true,
          locator: "alcove",
          folderName: "alcove",
        },
      },
      card: "Over a shared folder",
      label: "Shared folder",
      topBarNote: "Shared folder",
    },
  ];

  for (const { transport, api, card, label, topBarNote } of CASES)
    test(`${transport} invitation states its transport from review through the ready page`, async () => {
      stubJobApi(api);
      app.render(createElement(ConsoleInviterScreen));
      await reachReviewCreate();
      // The default card, never picked: the row follows what the chooser shows.
      await expect.element(page.getByLabelText(card)).toBeChecked();
      expect(ledgerHowItRuns()).toBe(label);

      await page
        .getByRole("button", { name: "Create invitation", exact: true })
        .click();
      await expect
        .element(page.getByRole("heading", { level: 1 }))
        .toMatchTextContent("Your invitation is ready");
      expect(ledgerHowItRuns()).toBe(label);
      expect(document.querySelector(`.${styles.topBarNote}`)?.textContent).toBe(
        topBarNote,
      );
    });
});

describe("console inviter never renders the recurring-save offer", () => {
  // The offer's only inviter render site is gated on the browser transport
  // (WebInviterScreen: `transport === "browser"` on the share surface). A console build
  // disables the Browser card and never defaults to it, so the offer -- whose
  // "recurring exchanges" link targets the /saved route gated out of the console
  // build -- must never mount. Pin the mount precondition unreachable, and the panel
  // absent at the share surface and through completion -- the panel a hosted,
  // browser-transport build would show.
  test("the offer stays absent from the share surface through completion", async () => {
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();

    // The offer's mount precondition is unreachable: SFTP is the default and the
    // Browser card is disabled, so the transport is never browser.
    await expect.element(page.getByLabelText("Over SFTP")).toBeChecked();
    await expect
      .element(page.getByLabelText("Live, in this browser"))
      .toBeDisabled();

    await page
      .getByRole("button", { name: "Create invitation", exact: true })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Your invitation is ready");
    expect(page.getByText("Save as a recurring exchange").query()).toBeNull();

    await vi.waitFor(() =>
      expect(api.captured.some((r) => r.url === "/api/jobs/job-7/events")).toBe(
        true,
      ),
    );
    api.emitEvent({ v: 1, type: "stage", id: "confirming protocol" });
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange in progress");
    expect(page.getByText("Save as a recurring exchange").query()).toBeNull();

    api.emitEvent({ v: 1, type: "result", resultWritten: true });
    api.closeEvents();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange complete");
    expect(page.getByText("Save as a recurring exchange").query()).toBeNull();
  });
});

describe("console inviter run teardown and abandonment", () => {
  /** Reach a running server-job run: create the invitation (SFTP default), then
   * advance past the wait so the console is conducting the exchange. */
  async function reachRunningRun(
    api: ReturnType<typeof stubJobApi>,
  ): Promise<void> {
    await reachReviewCreate();
    await page
      .getByRole("button", { name: "Create invitation", exact: true })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Your invitation is ready");
    await vi.waitFor(() =>
      expect(api.captured.some((r) => r.url === "/api/jobs/job-7/events")).toBe(
        true,
      ),
    );
    api.emitEvent({ v: 1, type: "stage", id: "confirming protocol" });
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange in progress");
  }

  test("leaving the page does not cancel the console run", async () => {
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachRunningRun(api);

    // Unmount stands in for a navigation / reload / tab close. It must NOT POST a
    // cancel: the console keeps running the exchange and the recovery panel is
    // the way back. This is the whole point of the strand-recovery change.
    app.unmount();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.captured.some((r) => r.url === "/api/jobs/job-7/cancel")).toBe(
      false,
    );
  });

  test("a run saving its record says it is stopping, and offers the record here once stopped", async () => {
    expectConsole("error", "RelayedTerminalError: stopped");
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
      record: {
        createdAt: "2026-07-08T14:32:00.000Z",
        outcome: "receipt-swap-terminated",
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachRunningRun(api);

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
    expect(page.getByText(SERVER_JOB_KEEP_OPEN_BODY).query()).toBeNull();
    await expect
      .element(page.getByRole("link", { name: "start page", exact: true }))
      .toHaveAttribute("href", "/");

    api.setJobStatus("cancelled");
    api.emitEvent({
      v: 1,
      type: "error",
      category: "exchange",
      message: "stopped",
    });
    api.closeEvents();
    await expect
      .element(
        page.getByRole("link", {
          name: "Download record: alcove-record-2026-07-08T14-32-00-000Z.json",
        }),
      )
      .toBeVisible();
  });

  test("a run whose events this page lost says it may still be going, and keeps its invitation on screen", async () => {
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
    });
    loseOwnRunEvents();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await page
      .getByRole("button", { name: "Create invitation", exact: true })
      .click();
    await expectOwnRunLost(api, "Exchange may still be running");
    await expect
      .element(page.getByRole("heading", { name: "Share this invitation" }))
      .toBeInTheDocument();
  });

  test("a run the console no longer has says that it may have sent data, and deletes nothing to try again", async () => {
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
    });
    forgetOwnRun();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await page
      .getByRole("button", { name: "Create invitation", exact: true })
      .click();
    await expectOwnRunGone(api);
  });

  test("a run the console no longer has, its invitation lapsed, is started over with nothing deleted", async () => {
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
    });
    forgetOwnRun({ invitationLapses: true });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await page
      .getByRole("button", { name: "Create invitation", exact: true })
      .click();
    await expectGoneRunStartedOver(api, { role: "button" });
    await expect
      .element(
        page.getByRole("button", { name: "Create invitation", exact: true }),
      )
      .toBeInTheDocument();
  });

  test("a pin changed since a run of an invitation created here ends in opening the file, with no Try again", async () => {
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
    });
    stubChangedPartnerPin();
    app.render(createElement(ConsoleInviterScreen));
    await reachRunningRun(api);
    api.setJobStatus("failed");
    api.emitEvent(CERTIFICATE_REFUSED);
    api.closeEvents();
    await expectChangedPartnerPin("setUpHere", ["Go back to editing"]);
  });

  test("a trust over a file changed since a run of an invitation created here ends in opening the file, with no Try again", async () => {
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
    });
    stubChangedPartnerPin("trusted-file-changed");
    app.render(createElement(ConsoleInviterScreen));
    await reachRunningRun(api);
    api.setJobStatus("failed");
    api.emitEvent(CERTIFICATE_REFUSED);
    api.closeEvents();
    await expectTrustOverChangedFile(["Go back to editing"]);
  });

  test("start over from a failed run discards it, freeing the slot", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: could not verify the partner",
    );
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachRunningRun(api);

    // A failed partner check offers start-over; mark the job terminal
    // on the console so the discard DELETEs it at once.
    api.setJobStatus("failed");
    api.emitEvent({
      v: 1,
      type: "error",
      category: "security",
      message: "could not verify the partner",
      cause: { kind: "partner-not-verified" },
    });
    api.closeEvents();
    await expect
      .element(
        page.getByRole("button", {
          name: "Start over with a fresh invitation",
        }),
      )
      .toBeInTheDocument();

    await awaitStraightThroughRecovery("Start over with a fresh invitation");
    await page
      .getByRole("button", { name: "Start over with a fresh invitation" })
      .click();

    // Start over abandons the failed run: the terminal job is DELETEd (no cancel
    // needed for an already-terminal job), freeing the console's single slot.
    await vi.waitFor(() =>
      expect(
        api.captured.some(
          (r) => r.url === "/api/jobs/job-7" && r.method === "DELETE",
        ),
      ).toBe(true),
    );
  });

  test.each([
    { cause: { kind: "sftp-sign-in-refused", username: "county" } },
    { cause: { kind: "sftp-sign-in-unfinished", username: "county" } },
    { cause: { kind: "sftp-folder-missing", path: "/exchange" } },
    {
      cause: {
        kind: "sftp-host-key-changed",
        presented: `SHA256:${"A".repeat(43)}`,
      },
    },
    { cause: { kind: "sftp-host-key-not-pinned" } },
    {
      cause: {
        kind: "sftp-server-unreachable",
        host: "dr.example.gov",
        port: 2222,
        failure: "no-connection",
        code: "ECONNREFUSED",
      },
      retried: true,
    },
    {
      cause: { kind: "turn-key-refused", provider: "cloudflare", status: 404 },
      retried: true,
    },
  ])(
    "$cause.kind on a run set up here goes back to editing once alcove.yaml opens, and keeps the run until then",
    async ({ cause, retried = false }) => {
      expectConsole("error", "RelayedTerminalError: the server refused");
      const api = stubJobApi({
        sftp: { configured: true, host: "dr.example.gov", port: 2222 },
      });
      app.render(createElement(ConsoleInviterScreen));
      await reachRunningRun(api);
      api.setJobStatus("failed");
      api.emitEvent({
        v: 1,
        type: "error",
        category: "exchange",
        message: "the server refused",
        cause,
      });
      api.closeEvents();

      await expect.element(failureBox()).toBeInTheDocument();
      expect(failureBox().element().textContent).not.toContain("start page");
      expect(failureControlNames()).toEqual([
        REOPEN_CONFIGURATION_LABEL,
        ...(retried ? ["Try again"] : []),
      ]);
      const discarded = () =>
        api.captured.filter((r) => r.method === "DELETE").map((r) => r.url);
      const back = page.getByRole("button", {
        name: REOPEN_CONFIGURATION_LABEL,
      });
      await expect
        .element(page.getByText(REOPEN_CONFIGURATION_HINT))
        .toBeVisible();

      api.setConfiguration({ error: "Set metadata[0].type to ssn." }, 400);
      await back.click();
      await expect
        .element(page.getByText(/Set metadata\[0\]\.type to ssn\./))
        .toBeVisible();
      await expect.element(back).toBeEnabled();
      expect(discarded()).toEqual([]);

      api.setConfiguration(OPENED_CONFIGURATION);
      await back.click();
      await expect
        .element(page.getByRole("heading", { level: 1 }))
        .toMatchTextContent("Review & create");
      await expect
        .element(page.getByText("sftp.corrected.example", { exact: false }))
        .toBeInTheDocument();
      await expect
        .element(
          page.getByRole("button", { name: START_OPENED_EXCHANGE_LABEL }),
        )
        .toBeEnabled();
      expect(discarded()).toEqual(["/api/jobs/job-7"]);
      await page.getByRole("button", { name: /Your file/ }).click();
      await expect.element(page.getByText("Selected")).toBeInTheDocument();
      await expect
        .element(page.getByText("clients.csv", { exact: true }).first())
        .toBeInTheDocument();
    },
  );

  test.each([
    {
      cause: {
        kind: "sftp-server-unreachable",
        host: "dr.example.gov",
        port: 2222,
        failure: "no-connection",
        code: "ECONNREFUSED",
      },
      kept: "dr.example.gov port 2222",
    },
    {
      cause: { kind: "sftp-folder-missing", path: "/exchange" },
      kept: "Ask your partner or the server's administrator which folder to use.",
    },
  ])(
    "$cause.kind on a run set up here whose invitation expired offers both ways on",
    async ({ cause, kept }) => {
      expectConsole("error", "RelayedTerminalError: the server refused");
      const api = stubJobApi({
        sftp: { configured: true, host: "dr.example.gov", port: 2222 },
      });
      app.render(createElement(ConsoleInviterScreen));
      await reachRunningRun(api);
      lapseInvitation();
      api.setJobStatus("failed");
      api.emitEvent({
        v: 1,
        type: "error",
        category: "exchange",
        message: "the server refused",
        cause,
      });
      api.closeEvents();

      await expect.element(failureBox()).toMatchTextContent(kept);
      await expect
        .element(await failureArea())
        .toMatchTextContent(
          "Your invitation has expired. If your partner has not joined this " +
            "exchange yet, choose Start over with a fresh invitation and " +
            "send your partner the new invitation. Before you create the " +
            "new one, move ",
        );
      expect(failureControlNames()).toEqual([
        REOPEN_CONFIGURATION_LABEL,
        "Start over with a fresh invitation",
      ]);
      await page
        .getByRole("button", { name: "Start over with a fresh invitation" })
        .click();
      await expect
        .element(page.getByRole("heading", { level: 1 }))
        .toMatchTextContent("Review & create");
    },
  );

  test("alcove.yaml changed after a stop, then tried again, goes back to editing", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: temporary connection problem",
      "JobApiRequestError: POST /api/jobs failed with status 400",
    );
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachRunningRun(api);
    api.setJobStatus("failed");
    api.emitEvent({
      v: 1,
      type: "error",
      category: "exchange",
      message: "temporary connection problem",
    });
    api.closeEvents();
    await awaitStraightThroughRecovery("Try again");

    api.refuseCreates("working-folder-configuration-present");
    api.setConfiguration(OPENED_CONFIGURATION);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect
      .element(
        page.getByText(
          "The alcove.yaml or .alcove.key in your working folder is not as " +
            "this exchange left it, or the console restarted.",
        ),
      )
      .toBeVisible();
    expect(failureControlNames()).toEqual([REOPEN_CONFIGURATION_LABEL]);

    await page
      .getByRole("button", { name: REOPEN_CONFIGURATION_LABEL })
      .click();
    await expect
      .element(page.getByRole("button", { name: START_OPENED_EXCHANGE_LABEL }))
      .toBeEnabled();
    await expect
      .element(page.getByText("sftp.corrected.example", { exact: false }))
      .toBeInTheDocument();
  });

  test.each(RETRY_CASES)(
    "$failure offers Try again: $offersRetry",
    async ({ terminal, offersRetry }) => {
      expectConsole("error", `RelayedSelfExplainingError: ${terminal.message}`);
      const api = stubJobApi({
        sftp: { configured: true, host: "dr.example.gov", port: 2222 },
      });
      app.render(createElement(ConsoleInviterScreen));
      await reachRunningRun(api);
      api.setJobStatus("failed");
      api.emitEvent(terminal);
      api.closeEvents();

      const recovery = offersRetry
        ? "Try again"
        : "Start over with a fresh invitation";
      await expect
        .element(page.getByRole("button", { name: recovery }))
        .toBeInTheDocument();
      expect(
        page.getByRole("button", { name: "Try again" }).elements(),
      ).toHaveLength(offersRetry ? 1 : 0);
    },
  );

  test("try again DELETEs the failed job before re-creating so the recreate is not 409'd", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: temporary connection problem",
    );
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachRunningRun(api);

    // A retryable (exchange) failure offers Try again; mark the job terminal on the
    // console so the discard goes straight to DELETE (no cancel/poll wait).
    api.setJobStatus("failed");
    api.emitEvent({
      v: 1,
      type: "error",
      category: "exchange",
      message: "temporary connection problem",
    });
    api.closeEvents();
    await expect
      .element(page.getByRole("button", { name: "Try again" }))
      .toBeInTheDocument();

    await awaitStraightThroughRecovery("Try again");
    await page.getByRole("button", { name: "Try again" }).click();

    // The retry DELETEs the terminal job before POSTing the recreate: under
    // reject-until-DELETE a create that raced the still-occupied single slot 409s,
    // so the DELETE must land first.
    await vi.waitFor(() =>
      expect(
        api.captured.filter((r) => r.url === "/api/jobs" && r.method === "POST")
          .length,
      ).toBeGreaterThanOrEqual(2),
    );
    const deleteIndex = api.captured.findIndex(
      (r) => r.url === "/api/jobs/job-7" && r.method === "DELETE",
    );
    const secondPostIndex = api.captured
      .map((r, index) => ({ r, index }))
      .filter(({ r }) => r.url === "/api/jobs" && r.method === "POST")
      .map(({ index }) => index)[1];
    expect(deleteIndex).toBeGreaterThanOrEqual(0);
    expect(deleteIndex).toBeLessThan(secondPostIndex);
  });

  test("a retry whose discard settles after the screen is gone starts no run", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: temporary connection problem",
    );
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
      holdDeletes: true,
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachRunningRun(api);
    api.setJobStatus("failed");
    api.emitEvent({
      v: 1,
      type: "error",
      category: "exchange",
      message: "temporary connection problem",
    });
    api.closeEvents();
    await expect
      .element(page.getByRole("button", { name: "Try again" }))
      .toBeInTheDocument();
    await awaitStraightThroughRecovery("Try again");
    await page.getByRole("button", { name: "Try again" }).click();
    await vi.waitFor(() =>
      expect(
        api.captured.some(
          (r) => r.url === "/api/jobs/job-7" && r.method === "DELETE",
        ),
      ).toBe(true),
    );

    app.unmount();
    api.releaseDeletes();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      api.captured.filter((r) => r.url === "/api/jobs" && r.method === "POST"),
    ).toHaveLength(1);
  });
});

describe("console inviter picker accessibility", () => {
  test("the picker stages are real h2 headings", async () => {
    stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await expect
      .element(
        page.getByRole("heading", {
          level: 2,
          name: "Choose a file from your folder",
        }),
      )
      .toBeInTheDocument();
    await page.getByRole("button", { name: "Select clients.csv" }).click();
    await expect
      .element(page.getByRole("heading", { level: 2, name: "Selected file" }))
      .toBeInTheDocument();
  });

  test("a polite status region announces the loaded listing", async () => {
    stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await vi.waitFor(() => {
      // The file step mounts more than one polite region -- the load offer's is
      // above the file card -- so the listing's announcement is looked for
      // across them rather than in whichever renders first.
      const announced = Array.from(
        document.querySelectorAll('[role="status"][aria-live="polite"]'),
        (region) => region.textContent,
      );
      expect(announced.join(" ")).toContain("Loaded 1 file");
    });
  });

  test("selecting a file moves focus to its details", async () => {
    stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await page.getByRole("button", { name: "Select clients.csv" }).click();
    // A screen-reader user is not stranded on the row button that just
    // unmounted.
    await vi.waitFor(() => {
      expect(document.activeElement?.textContent).toBe("Selected file");
    });
  });

  test("each row's Select button names its file so the names do not collide", async () => {
    stubJobApi({
      listing: {
        configured: true,
        totalEntries: 2,
        truncated: false,
        files: [
          CLIENTS_FILE,
          {
            name: "roster.csv",
            sizeBytes: 8192,
            modifiedAt: 1_700_000_500_000,
          },
        ],
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await expect
      .element(page.getByRole("button", { name: "Select clients.csv" }))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Select roster.csv" }))
      .toBeInTheDocument();
  });
});

describe("console inviter picker re-profile", () => {
  test("re-profiling with unchanged columns keeps the draft; changed columns reset it", async () => {
    const api = stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    await page.getByRole("button", { name: "Select clients.csv" }).click();
    await expect.element(page.getByText("Selected")).toBeInTheDocument();

    const showFirstKey = async () => {
      await page
        .getByRole("button", { name: /^Matching keys/ })
        .first()
        .click();
      const key = page.getByRole("checkbox", { name: /^Key 1 - / });
      await expect.element(key).toBeVisible();
      return key;
    };
    await (await showFirstKey()).click();
    await page.getByRole("button", { name: "Your file" }).first().click();

    // Re-profile the same file with the same columns: the draft is preserved.
    await page.getByRole("button", { name: "Choose another file" }).click();
    await page.getByRole("button", { name: "Read again clients.csv" }).click();
    await expect
      .element(
        page.getByText("Your changes to the terms are kept.", { exact: false }),
      )
      .toBeInTheDocument();
    await expect.element(await showFirstKey()).not.toBeChecked();
    await page.getByRole("button", { name: "Your file" }).first().click();

    // The file's columns change under the same name: reseeded, with an explicit
    // notice that the customizations were reset.
    api.setProfile({
      ...CLIENTS_PROFILE,
      columns: ["client_id", "email"],
      columnSamples: [
        { column: "client_id", values: ["1", "2"] },
        { column: "email", values: ["a@x.gov", "b@x.gov"] },
      ],
    });
    await page.getByRole("button", { name: "Choose another file" }).click();
    await page.getByRole("button", { name: "Read again clients.csv" }).click();
    await expect
      .element(
        page.getByText(
          "The file's columns changed, so your customizations were reset",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
  });

  test("a profile with a blank header cell is refused without unmounting the screen", async () => {
    stubJobApi({
      profile: { ...CLIENTS_PROFILE, ...BLANK_HEADER_CELL_PROFILE },
    });
    app.render(createElement(ConsoleInviterScreen));
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    await page.getByRole("button", { name: "Select clients.csv" }).click();
    // The shared unnameable-column alert, not a screen crash from @alcove/linkage-terms's throwing
    // inferMetadata: the name field is still on screen.
    await expect
      .element(page.getByText("This file has an unnamed column"))
      .toBeInTheDocument();
    await expect.element(page.getByLabelText("Your name")).toBeInTheDocument();
    // The refusal discards the read, so no profiled columns are held and the
    // step cannot be left. That is what keeps the mint's own re-check -- which
    // has no parse on this path and so reports no sanitation of its own -- from
    // being the seat an operator meets an unnamed column at.
    await expect
      .element(
        page.getByRole("button", { name: "Continue to matching & sharing" }),
      )
      .toBeDisabled();
  });

  test("a profile reporting a sanitized header names the columns it changed", async () => {
    // The console never reads the file in the browser, so the positions the
    // server's parse stripped ride the profile; the seat states them where the
    // operator can act on them, and the notice never echoes the header.
    stubJobApi({
      profile: { ...CLIENTS_PROFILE, sanitizedColumnPositions: [2, 4] },
    });
    app.render(createElement(ConsoleInviterScreen));
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    await page.getByRole("button", { name: "Select clients.csv" }).click();
    await expect
      .element(
        page.getByText(
          "Invisible control characters removed from column names",
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Columns 2, 4", { exact: false }))
      .toBeInTheDocument();
    // The file is usable: this is a notice, not a refusal.
    await expect
      .element(page.getByRole("button", { name: "Continue" }))
      .toBeEnabled();
  });

  test("a header the strip emptied is refused by that cause, notice still shown", async () => {
    // The column whose name held nothing but control characters comes back
    // unnamed, so the file is refused -- but by the removal, not by the trailing
    // comma the generic copy offers, and the notice for what the read changed
    // stays on the screen beside it. The stubbed body is the one the console's
    // own parse returns for that header (unnamedColumnProfiles).
    stubJobApi({
      profile: { ...CLIENTS_PROFILE, ...CONTROLS_ONLY_HEADER_PROFILE },
    });
    app.render(createElement(ConsoleInviterScreen));
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    await page.getByRole("button", { name: "Select clients.csv" }).click();
    await expect
      .element(page.getByText("This file has an unnamed column"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("That name held nothing but", { exact: false }))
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
  });
});

describe("console inviter sample data", () => {
  test("adds the sample files to the folder, and the picker lists them", async () => {
    const api = stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await page
      .getByRole("button", { name: "Add sample files to my folder" })
      .click();
    await expect
      .element(page.getByText("are in your folder", { exact: false }))
      .toBeInTheDocument();
    expect(
      api.captured.some(
        (request) =>
          request.url === "/api/jobs/inputs/samples" &&
          request.method === "POST",
      ),
    ).toBe(true);
    await expect
      .element(page.getByText("alcove-sample-inviter.csv", { exact: true }))
      .toBeInTheDocument();
  });
});

describe("console inviter re-attaches on a busy create", () => {
  const REATTACH_HANDOFF = {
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

  test("a 409 at create re-attaches with recovery-style copy, not the busy alert", async () => {
    expectConsole(
      "error",
      "JobApiRequestError: POST /api/jobs failed with status 409",
    );
    // The slot is occupied: the create 409s holding the live occupant's id.
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
      conflict: { jobId: "job-live", status: "running" },
      handoff: REATTACH_HANDOFF,
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await page
      .getByRole("button", { name: "Create invitation", exact: true })
      .click();

    // The busy create re-attaches to the occupying exchange under recovery-style
    // copy instead of dead-ending on the "already running an exchange" alert.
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
        .getByText("This console already holds an exchange", { exact: false })
        .query(),
    ).toBeNull();

    // The one surface built for leave-and-return holds the keep-open
    // reassurance -- leaving does not stop the console's run.
    await expect
      .element(page.getByText(SERVER_JOB_KEEP_OPEN_BODY))
      .toBeInTheDocument();
    // A re-attached run must not re-offer sharing an invitation.
    expect(
      page.getByRole("heading", { name: "Share this invitation" }).query(),
    ).toBeNull();

    // The resolved id was probed live and its event stream re-attached to, and the
    // strand-recovery record now names it (a server-created orphan becomes
    // recoverable).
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

  async function reattach(run: Omit<ConflictingRun, "jobId">) {
    expectConsole(
      "error",
      "JobApiRequestError: POST /api/jobs failed with status 409",
    );
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
      conflict: { jobId: "job-live", ...run },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await page
      .getByRole("button", { name: "Create invitation", exact: true })
      .click();
    return api;
  }

  test("a re-attached run saving its record sends the operator to the start page for it", async () => {
    expectConsole(
      "error",
      "JobApiRequestError: POST /api/jobs failed with status 409",
    );
    const api = await reattach({ status: "running" });
    await expect
      .element(page.getByText(SERVER_JOB_KEEP_OPEN_BODY))
      .toBeVisible();
    await vi.waitFor(() =>
      expect(
        api.captured.some((r) => r.url === "/api/jobs/job-live/events"),
      ).toBe(true),
    );

    api.emitEvent({ v: 1, type: "finishingRecord" });

    await expect
      .element(
        page.getByText(
          "You can leave this page: the exchange is stopping. If it saves " +
            "an exchange record, you can download it on the start page once " +
            "it has stopped.",
        ),
      )
      .toBeVisible();
    expect(page.getByText(SERVER_JOB_KEEP_OPEN_BODY).query()).toBeNull();
  });

  test("a re-attached run that failed is discarded for the exchange set up here", async () => {
    await expectReattachedRunDiscardedForOwnExchange(
      app,
      await reattach({ status: "failed" }),
    );
  });

  test.each(LEFT_FOR_START_PAGE)(
    "a re-attached run stopped on $failure is left for the start page to explain",
    async (left) => {
      expectConsole("error", `RelayedTerminalError: ${left.event.message}`);
      await expectReattachedRunLeftForStartPage(
        app,
        await reattach({ status: "failed" }),
        left,
      );
    },
  );

  test("a re-attached run whose event stream is lost is left for the start page to show running", async () => {
    expectConsole("error", "TypeError: Failed to fetch");
    await expectLostRunLeftForStartPage(
      app,
      await reattach({ status: "running", events: "lost" }),
    );
  });

  test("a re-attached run the console no longer has leaves the exchange set up here to start", async () => {
    expectConsole("error", /^JobApiRequestError: .*404/);
    await expectGoneRunLeavesOwnExchange(
      app,
      await reattach({ status: "running", events: "gone" }),
    );
  });

  test("a busy create shows an announced reconnecting interim before the recovery view", async () => {
    expectConsole(
      "error",
      "JobApiRequestError: POST /api/jobs failed with status 409",
    );
    // Hold the liveness probe so the reconnecting interim is observable.
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
      conflict: { jobId: "job-live", status: "running", holdProbe: true },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await page
      .getByRole("button", { name: "Create invitation", exact: true })
      .click();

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
    await vi.waitFor(() => {
      const region = Array.from(
        document.querySelectorAll('[role="status"]'),
      ).find((el) =>
        el.textContent.includes(
          "Reconnecting to the exchange this console already holds",
        ),
      );
      expect(region).toBeDefined();
    });
    // No fresh-run share block flashes during the interim.
    expect(
      page.getByRole("heading", { name: "Share this invitation" }).query(),
    ).toBeNull();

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
});

describe("console inviter partner accept kit", () => {
  const ACCEPT_KIT_BUTTON = "Download instructions for your partner";
  const SHEET_PREFIX = "alcove-accept-instructions-";

  /** The instruction sheet the share step just wrote, once the capture has read
   * its blob back. */
  async function capturedSheet(
    downloads: ReturnType<typeof captureDownloads>,
  ): Promise<CapturedDownload> {
    await vi.waitFor(() => {
      const entry = downloads.captured.find((item) =>
        item.fileName.startsWith(SHEET_PREFIX),
      );
      expect(entry?.text.length).toBeGreaterThan(0);
    });
    return downloads.captured.find((item) =>
      item.fileName.startsWith(SHEET_PREFIX),
    ) as CapturedDownload;
  }

  test("an sftp share step writes a sheet holding the locator, no secret, no token", async () => {
    const downloads = captureDownloads();
    try {
      stubJobApi({
        sftp: {
          configured: true,
          host: "dr.example.gov",
          port: 2222,
          path: "/drops/alcove",
        },
      });
      app.render(createElement(ConsoleInviterScreen));
      await reachReviewCreate();
      await page
        .getByRole("button", { name: "Create invitation", exact: true })
        .click();
      await expect
        .element(page.getByRole("heading", { level: 1 }))
        .toMatchTextContent("Your invitation is ready");

      await page.getByRole("button", { name: ACCEPT_KIT_BUTTON }).click();
      const sheet = await capturedSheet(downloads);
      expect(sheet.fileName).toMatch(
        /^alcove-accept-instructions-\d{4}-\d{2}-\d{2}\.txt$/,
      );

      expect(app.container.textContent).not.toContain("not in the web app");

      // The sheet names the same rendezvous the token holds, and the field
      // the partner fills in themselves.
      expect(sheet.text).toContain("SFTP server:    dr.example.gov:2222");
      expect(sheet.text).toContain("Directory:      /drops/alcove");
      expect(sheet.text).toContain(
        "--server-username REPLACE_WITH_SSH_USERNAME",
      );

      // Retain mode was left off, so nothing of it reaches the sheet.
      expect(sheet.text).not.toContain("--retain-files");

      // What it must never hold: the minted secret or the token itself. The
      // partner saves their own copy in the file the accept command names.
      await page.getByRole("button", { name: "Show full invitation" }).click();
      const encoded = (
        document.querySelector(`.${styles.revealArea}`) as HTMLTextAreaElement
      ).value;
      const token = await decodeInvitation(encoded);
      expect(sheet.text).toContain('accept "@invitation.txt"');
      expect(sheet.text).not.toContain(encoded);
      expect(sheet.text).not.toContain(token.sharedSecret);
    } finally {
      downloads.restore();
    }
  });

  test("a retain-mode share step writes the transcript disclosure and the flag", async () => {
    const downloads = captureDownloads();
    try {
      stubJobApi({
        sftp: {
          configured: true,
          host: "dr.example.gov",
          port: 2222,
          path: "/drops/alcove",
        },
      });
      app.render(createElement(ConsoleInviterScreen));
      await reachReviewCreate();
      await turnRetainModeOn();
      await page
        .getByRole("button", { name: "Create invitation", exact: true })
        .click();
      await expect
        .element(page.getByRole("heading", { level: 1 }))
        .toMatchTextContent("Your invitation is ready");

      await page.getByRole("button", { name: ACCEPT_KIT_BUTTON }).click();
      const sheet = await capturedSheet(downloads);

      // The choice the operator made before the mint reaches the sheet the
      // partner reads: the partner's half of the bilateral agreement on their
      // command, named where they meet it.
      expect(sheet.text).toContain("exchange --retain-files --server-username");
      expect(sheet.text).toContain(
        "Keep --retain-files in the command: your partner keeps every",
      );
    } finally {
      downloads.restore();
    }
  });

  test("a lockless-rendezvous share step writes the flag without retain mode", async () => {
    const downloads = captureDownloads();
    try {
      stubJobApi({
        sftp: {
          configured: true,
          host: "dr.example.gov",
          port: 2222,
          path: "/drops/alcove",
        },
      });
      app.render(createElement(ConsoleInviterScreen));
      await reachReviewCreate();
      await turnLocklessRendezvousOn();
      await page
        .getByRole("button", { name: "Create invitation", exact: true })
        .click();
      await expect
        .element(page.getByRole("heading", { level: 1 }))
        .toMatchTextContent("Your invitation is ready");

      await page.getByRole("button", { name: ACCEPT_KIT_BUTTON }).click();
      const sheet = await capturedSheet(downloads);

      // The setting the run holds reaches the command the partner is told to
      // run, so following the sheet verbatim meets this exchange instead of
      // stopping at rendezvous on a mismatch.
      expect(sheet.text).toContain(
        "exchange --lockless-rendezvous --server-username",
      );
      // Retain mode was left off, so none of its material rides along.
      expect(sheet.text).not.toContain("--retain-files");
    } finally {
      downloads.restore();
    }
  });

  test("a filedrop share step writes the folder-routing sheet with the folder name only", async () => {
    const downloads = captureDownloads();
    try {
      stubJobApi({
        sftp: { configured: false },
        rendezvous: {
          configured: true,
          hasOwnSharedFolder: true,
          locator: "alcove",
          folderName: "alcove",
        },
      });
      app.render(createElement(ConsoleInviterScreen));
      await reachReviewCreate();
      await page
        .getByRole("button", { name: "Create invitation", exact: true })
        .click();
      await expect
        .element(page.getByRole("heading", { level: 1 }))
        .toMatchTextContent("Your invitation is ready");

      await page.getByRole("button", { name: ACCEPT_KIT_BUTTON }).click();
      const sheet = await capturedSheet(downloads);

      // Both routes: the direct docker commands for a folder Docker can open,
      // and the setup script for a network drive or DFS path.
      expect(sheet.text).toContain('accept "@invitation.txt"');
      expect(sheet.text).toContain("WINDOWS NETWORK DRIVE OR DFS PATH");
      expect(sheet.text).toContain("Setup-AlcoveFileDrop.ps1");
      expect(sheet.text).not.toContain("Start-Alcove.ps1");

      // The console's absolute rendezvous path stays off the sheet exactly as
      // it stays off the token: the shared folder's name is the whole locator.
      expect(sheet.text).toContain("Shared folder:  alcove");
      expect(sheet.text).not.toContain("/srv/exchanges");
    } finally {
      downloads.restore();
    }
  });

  test("a filedrop sheet omits the folder name the console could not report", async () => {
    const downloads = captureDownloads();
    try {
      // A console whose mount point was chosen for it and whose folder it cannot
      // name: the locator still mints, and the sheet asks for no name check.
      stubJobApi({
        sftp: { configured: false },
        rendezvous: {
          configured: true,
          hasOwnSharedFolder: true,
          locator: "rendezvous",
        },
      });
      app.render(createElement(ConsoleInviterScreen));
      await reachReviewCreate();
      await page
        .getByRole("button", { name: "Create invitation", exact: true })
        .click();
      await expect
        .element(page.getByRole("heading", { level: 1 }))
        .toMatchTextContent("Your invitation is ready");

      await page.getByRole("button", { name: ACCEPT_KIT_BUTTON }).click();
      const sheet = await capturedSheet(downloads);

      expect(sheet.text).not.toContain("Shared folder:");
      expect(sheet.text).not.toContain("your partner's name for it");
      expect(sheet.text).toContain('accept "@invitation.txt"');
    } finally {
      downloads.restore();
    }
  });
});

describe("console inviter recurring hand-off availability", () => {
  const SHARE_HANDOFF = {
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

  test("the hand-off is reachable from job creation, collapsed until the run completes", async () => {
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
      handoff: SHARE_HANDOFF,
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await page
      .getByRole("button", { name: "Create invitation", exact: true })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Your invitation is ready");

    // Still on the share screen, before any protocol stage: the hand-off the
    // console composed at job creation is already reachable, behind a
    // collapsed disclosure so the share step still leads.
    const toggle = page.getByRole("button", {
      name: /run this on a schedule/i,
    });
    await expect.element(toggle).toBeInTheDocument();
    expect(toggle.element().getAttribute("aria-expanded")).toBe("false");
    await toggle.click();
    await expect
      .element(page.getByText("0 2 * * * /usr/bin/docker", { exact: false }))
      .toBeVisible();

    // At completion it becomes the full panel under its own heading.
    await vi.waitFor(() =>
      expect(api.captured.some((r) => r.url === "/api/jobs/job-7/events")).toBe(
        true,
      ),
    );
    api.emitEvent({ v: 1, type: "result", resultWritten: true });
    api.closeEvents();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange complete");
    await expect
      .element(
        page.getByRole("heading", { name: "Run this exchange on a schedule" }),
      )
      .toBeInTheDocument();
  });
});

// The receipt is written once the signature swap completes, before the run's
// terminal and independently of the local writes that follow it, so the run whose
// result file was the persistence loss -- an `output` error terminal -- is
// precisely the run whose receipt may be the only third-party-verifiable artifact
// left. These pin the offer against that terminal, where a control hung off the
// completion outputs would render nothing at all.
describe("console inviter receipt on a failed run", () => {
  /** Create the invitation, reach the running run, then end it in the CLI's
   * error terminal for a lost result file. */
  async function runToOutputFailure(
    api: ReturnType<typeof stubJobApi>,
  ): Promise<void> {
    await reachReviewCreate();
    await page
      .getByRole("button", { name: "Create invitation", exact: true })
      .click();
    await vi.waitFor(() =>
      expect(api.captured.some((r) => r.url === "/api/jobs/job-7/events")).toBe(
        true,
      ),
    );
    api.emitEvent({ v: 1, type: "stage", id: "confirming protocol" });
    api.setJobStatus("failed");
    api.emitEvent({
      v: 1,
      type: "error",
      category: "output",
      message:
        "the exchange completed but the result file could not be written",
    });
    api.closeEvents();
    await expect
      .element(page.getByText("could not be written", { exact: false }))
      .toBeInTheDocument();
  }

  test("offers the receipt the console holds", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: the exchange completed but the result file could not be written",
    );
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
      receipt: { requested: true, available: true },
    });
    app.render(createElement(ConsoleInviterScreen));
    await runToOutputFailure(api);

    // No record built on this run, so the download name falls back to the job
    // id rather than the download being withheld for want of a stamp.
    await expect
      .element(
        page.getByRole("link", {
          name:
            "Download signed receipt (holds your partner's linkage terms): " +
            "alcove-receipt-job-7.json",
        }),
      )
      .toBeInTheDocument();
  });

  test("states a receipt the run asked for and the console does not hold", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: the exchange completed but the result file could not be written",
    );
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
      receipt: { requested: true, available: false },
    });
    app.render(createElement(ConsoleInviterScreen));
    await runToOutputFailure(api);

    await expect
      .element(page.getByText(RECEIPT_MISSING_LEAD))
      .toBeInTheDocument();
    expect(
      page.getByRole("link", { name: /Download signed receipt/ }).query(),
    ).toBeNull();
  });
});

// A run that disclosed and then terminated reaches this seat as a FAILURE, where
// the completion downloads render nothing at all -- so the record of that
// disclosure is offered only if something asks the console for it. These pin the
// offer against that terminal, and pin the recovery beside it against destroying
// the record without saying so.
describe("console inviter exchange record on a terminated run", () => {
  const CREATED_AT = "2026-07-08T14:32:00.000Z";
  const RECORD_STAMP = "2026-07-08T14-32-00-000Z";

  /** Create the invitation, reach the running run, then end it in a retryable
   * transport terminal -- the failure whose recovery is Try again, which discards
   * the run's folder on the console. */
  async function runToExchangeFailure(
    api: ReturnType<typeof stubJobApi>,
  ): Promise<void> {
    await reachReviewCreate();
    await page
      .getByRole("button", { name: "Create invitation", exact: true })
      .click();
    await vi.waitFor(() =>
      expect(api.captured.some((r) => r.url === "/api/jobs/job-7/events")).toBe(
        true,
      ),
    );
    api.emitEvent({ v: 1, type: "stage", id: "confirming protocol" });
    api.setJobStatus("failed");
    api.emitEvent({
      v: 1,
      type: "error",
      category: "exchange",
      message: "the exchange stopped before it finished",
    });
    api.closeEvents();
    await expect
      .element(page.getByRole("button", { name: "Try again" }))
      .toBeInTheDocument();
  }

  test("offers the record the console holds, stamped from its own createdAt", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: the exchange stopped before it finished",
    );
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
      record: { createdAt: CREATED_AT, outcome: "receipt-swap-terminated" },
    });
    app.render(createElement(ConsoleInviterScreen));
    await runToExchangeFailure(api);

    await expect
      .element(page.getByText(TERMINATED_RECORD_LEAD))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("link", {
          name: `Download record: alcove-record-${RECORD_STAMP}.json`,
        }),
      )
      .toBeInTheDocument();
    // The keys half is offered, and offered accurately: this run wrote no result
    // file to check the record against, and the keys are private all the same.
    await expect
      .element(
        page.getByRole("link", {
          name: `Download verification keys (keep private): alcove-record-${RECORD_STAMP}.keys.json`,
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText(TERMINATED_RECORD_KEYS_NOTICE))
      .toBeInTheDocument();
  });

  test("the retry confirms before it destroys the record, and cancelling keeps the run", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: the exchange stopped before it finished",
    );
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
      record: { createdAt: CREATED_AT, outcome: "receipt-swap-terminated" },
    });
    app.render(createElement(ConsoleInviterScreen));
    await runToExchangeFailure(api);
    // Wait for the ask to land, so the press below is the confirming form.
    await expect
      .element(page.getByText(TERMINATED_RECORD_LEAD))
      .toBeInTheDocument();

    await page.getByRole("button", { name: "Try again" }).click();
    await expect
      .element(page.getByText(UNTAKEN_RECORD_CONFIRM_BODY))
      .toBeInTheDocument();
    // Nothing has been removed while the operator is still deciding.
    expect(api.captured.some((r) => r.method === "DELETE")).toBe(false);

    await page.getByRole("button", { name: "Cancel" }).click();
    await flushPendingUpdates();
    expect(api.captured.some((r) => r.method === "DELETE")).toBe(false);
    await expect
      .element(page.getByRole("link", { name: /Download record/ }))
      .toBeInTheDocument();
  });

  test("an ask that never answered confirms too, without claiming a record", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: the exchange stopped before it finished",
    );
    // The console stopped answering about this run, so the seat cannot say
    // whether a record is standing -- and a run that got this far may well have
    // written one. The retry DELETEs the folder either way, so it confirms on
    // the silence, under copy that claims only what the silence supports.
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
      statusFault: true,
    });
    app.render(createElement(ConsoleInviterScreen));
    await runToExchangeFailure(api);
    // The ask paces its bounded re-asks over several seconds; this lead is the
    // seat saying it has given up on them, which is the state under test.
    await expect
      .element(page.getByText(RECORD_UNANSWERED_LEAD), { timeout: 20_000 })
      .toBeInTheDocument();

    await page.getByRole("button", { name: "Try again" }).click();
    await expect
      .element(page.getByText(UNKNOWN_RECORD_CONFIRM_BODY))
      .toBeInTheDocument();
    // The confirm does not assert a record exists, since nothing established
    // one -- and nothing is removed while the operator is deciding.
    expect(page.getByText(UNTAKEN_RECORD_CONFIRM_BODY).query()).toBeNull();
    expect(api.captured.some((r) => r.method === "DELETE")).toBe(false);

    await page.getByRole("button", { name: "Cancel" }).click();
    await flushPendingUpdates();
    expect(api.captured.some((r) => r.method === "DELETE")).toBe(false);
    await expect
      .element(page.getByText(RECORD_UNANSWERED_LEAD))
      .toBeInTheDocument();
  }, 30_000);

  test("the retry confirms while the record ask is still in flight", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: the exchange stopped before it finished",
    );
    // Between the failure alert appearing and the ask landing, the seat knows no
    // more than an exhausted ask does -- and on the failure this exists for, an
    // console that has stopped answering, that window is the whole of the ask's
    // bound. The retry DELETEs the folder throughout it, so it confirms, saying
    // that the asking is what has not finished.
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
      holdStatus: true,
    });
    app.render(createElement(ConsoleInviterScreen));
    await runToExchangeFailure(api);

    // The recovery is marked while it asks first, which is how this test presses
    // the confirming form without racing the ask it is holding open. A screen
    // reader is not told of a pop up.
    const retry = page.getByRole("button", { name: "Try again" });
    await expect.element(retry).toHaveAttribute("data-asks-first");
    await expect.element(retry).not.toHaveAttribute("aria-haspopup");
    await page.getByRole("button", { name: "Try again" }).click();
    await expect
      .element(page.getByText(PENDING_RECORD_CONFIRM_BODY))
      .toBeInTheDocument();
    // Neither settled account of the record is claimed: nothing has stopped
    // answering, and nothing said a record is standing.
    expect(page.getByText(UNKNOWN_RECORD_CONFIRM_BODY).query()).toBeNull();
    expect(page.getByText(UNTAKEN_RECORD_CONFIRM_BODY).query()).toBeNull();
    expect(api.captured.some((r) => r.method === "DELETE")).toBe(false);

    await page.getByRole("button", { name: "Cancel" }).click();
    await flushPendingUpdates();
    expect(api.captured.some((r) => r.method === "DELETE")).toBe(false);
    api.releaseStatus();
  });

  test("a record the console cannot read confirms, and links no download", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: the exchange stopped before it finished",
    );
    // A data root a differently-versioned Alcove wrote: a record file is in the
    // run's folder and the console cannot describe it, so it withholds both
    // halves of the pair. The seat must not read that denial as the absence of a
    // record -- the retry beside it removes the folder the file sits in.
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
      recordUnavailable: "undescribable-record",
    });
    app.render(createElement(ConsoleInviterScreen));
    await runToExchangeFailure(api);

    await expect
      .element(page.getByText(UNDESCRIBABLE_RECORD_LEAD))
      .toBeInTheDocument();
    // The routes answer 404 for a pair the console cannot read whole, so the
    // panel that follows the status body links neither half.
    expect(
      page.getByRole("link", { name: /Download record/ }).query(),
    ).toBeNull();
    expect(
      page.getByRole("link", { name: /Download verification keys/ }).query(),
    ).toBeNull();

    await page.getByRole("button", { name: "Try again" }).click();
    await expect
      .element(page.getByText(UNDESCRIBABLE_RECORD_CONFIRM_BODY))
      .toBeInTheDocument();
    // Not the copy that offers a download, since none is standing here.
    expect(page.getByText(UNTAKEN_RECORD_CONFIRM_BODY).query()).toBeNull();
    expect(api.captured.some((r) => r.method === "DELETE")).toBe(false);

    await page.getByRole("button", { name: "Cancel" }).click();
    await flushPendingUpdates();
    expect(api.captured.some((r) => r.method === "DELETE")).toBe(false);
    await expect
      .element(page.getByText(UNDESCRIBABLE_RECORD_LEAD))
      .toBeInTheDocument();
  });

  test("a confirm open when the ask arrives states the answer instead of vanishing", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: the exchange stopped before it finished",
    );
    // The ask is in flight for the first seconds of a settled failed run, so it
    // can answer while the operator is reading the confirm it opened. Unmounting
    // the dialog there would take the question off the screen mid-read and leave a
    // pressed recovery that did nothing.
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
      holdStatus: true,
    });
    app.render(createElement(ConsoleInviterScreen));
    await runToExchangeFailure(api);

    await expect
      .element(page.getByRole("button", { name: "Try again" }))
      .toHaveAttribute("data-asks-first");
    await page.getByRole("button", { name: "Try again" }).click();
    await expect
      .element(page.getByText(PENDING_RECORD_CONFIRM_BODY))
      .toBeInTheDocument();

    // The console answers: no record, which is the state that owes no confirm
    // at all on a fresh press.
    api.releaseStatus();
    await expect
      .element(page.getByText(NO_RECORD_CONFIRM_BODY))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(DISCARD_KEEPS_EXCHANGE_FILES))
      .toBeInTheDocument();
    expect(page.getByText(PENDING_RECORD_CONFIRM_BODY).query()).toBeNull();
    // The recovery is still the operator's to take or leave: the answer landing
    // does not commit the press they had not yet confirmed.
    expect(api.captured.some((r) => r.method === "DELETE")).toBe(false);

    await page.getByRole("button", { name: "Cancel" }).click();
    await flushPendingUpdates();
    expect(api.captured.some((r) => r.method === "DELETE")).toBe(false);
  });

  test("a run that failed before disclosing offers nothing and retries straight through", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: the exchange stopped before it finished",
    );
    // No record is owed and none was written, so the console reports none: the
    // panel renders nothing, and the recovery costs the operator nothing it has
    // not already seen, so it does not interrupt them.
    const api = stubJobApi({
      sftp: { configured: true, host: "dr.example.gov", port: 2222 },
    });
    app.render(createElement(ConsoleInviterScreen));
    await runToExchangeFailure(api);
    // Wait for the ask to have LANDED, not merely to have been sent: an ask still
    // in flight confirms, so a press before the answer would be exercising that
    // state rather than this one.
    await awaitStraightThroughRecovery("Try again");

    expect(page.getByText(TERMINATED_RECORD_LEAD).query()).toBeNull();
    expect(
      page.getByRole("link", { name: /Download record/ }).query(),
    ).toBeNull();

    await page.getByRole("button", { name: "Try again" }).click();
    expect(page.getByText(UNTAKEN_RECORD_CONFIRM_BODY).query()).toBeNull();
    await vi.waitFor(() =>
      expect(api.captured.some((r) => r.method === "DELETE")).toBe(true),
    );
  });
});

describe("console inviter names the files already in the working folder on step 1", () => {
  test("with a key file, says no invitation can be created, with the two ways on, and holds nothing back", async () => {
    stubJobApi({
      configShow: { present: false, filesKept: ["alcove.yaml", ".alcove.key"] },
    });
    app.render(createElement(ConsoleInviterScreen));
    const title = page.getByText(
      "Your working folder already has alcove.yaml and .alcove.key",
    );
    await expect.element(title).toBeInTheDocument();
    await expect
      .element(page.getByText(/choose Open configuration in my folder below/))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          /move alcove\.yaml and \.alcove\.key out of your working folder/,
        ),
      )
      .toBeInTheDocument();
    await reachReviewCreate();
    expect(title.query()).toBeNull();
  });

  test.each([
    { files: ["alcove.yaml"], named: "alcove.yaml" },
    {
      files: ["alcove.yaml", ".alcove.key"],
      named: "alcove.yaml and .alcove.key",
    },
  ])(
    "over $named where alcove.yaml cannot be read, says so and not that its terms are used",
    async ({ files, named }) => {
      stubJobApi({
        configShowStatus: 400,
        configShow: {
          error:
            "The console could not read the alcove.yaml in your working folder.",
          detail: "bad indentation",
          filesKept: files,
        },
      });
      app.render(createElement(ConsoleInviterScreen));
      await expect
        .element(page.getByText(`Your working folder already has ${named}`))
        .toBeInTheDocument();
      await expect
        .element(page.getByText(/The console could not read alcove\.yaml/))
        .toBeInTheDocument();
      expect(page.getByText(/uses that file's terms/).query()).toBeNull();
    },
  );

  test("with none there, says nothing of them", async () => {
    stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await expect
      .element(page.getByRole("button", { name: "Select clients.csv" }))
      .toBeInTheDocument();
    expect(
      page.getByText(/^Your working folder already has/).query(),
    ).toBeNull();
  });
});

describe("console inviter with its working folder standing in for a shared folder", () => {
  test("starts on SFTP and still offers the shared folder", async () => {
    stubJobApi({
      rendezvous: {
        configured: true,
        locator: "work",
        folderName: "work",
        sharesDataRoot: true,
        hasOwnSharedFolder: false,
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await expect.element(page.getByLabelText("Over SFTP")).toBeChecked();
    await expect
      .element(page.getByLabelText("Over a shared folder"))
      .toBeEnabled();
  });
});

describe("console inviter reads the working folder's alcove.yaml again on return", () => {
  const KEPT_LINE =
    "This invitation uses the terms, connection, and settings in the " +
    "alcove.yaml in your working folder, not the ones on these steps.";
  const KEPT_FILE = {
    present: true,
    settings: [{ key: "connection.channel", source: "file", value: "sftp" }],
  };
  const showReads = (api: ReturnType<typeof stubJobApi>) =>
    api.captured.filter((r) => r.url === "/api/jobs/config/values").length;

  test("the step shows a file added meanwhile, with Run available through the read", async () => {
    const api = stubJobApi({
      sftp: { configured: true, host: "sftp.example.gov", port: 2222 },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    expect(page.getByText(KEPT_LINE).query()).toBeNull();
    const create = page.getByRole("button", {
      name: "Create invitation",
      exact: true,
    });
    await expect.element(create).toBeEnabled();
    const readsBefore = showReads(api);

    api.setConfigShow(KEPT_FILE);
    const release = api.holdConfigShow();
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(showReads(api)).toBe(readsBefore + 1));
    await expect.element(create).toBeEnabled();
    expect(page.getByText(KEPT_LINE).query()).toBeNull();

    window.dispatchEvent(new Event("focus"));
    expect(showReads(api)).toBe(readsBefore + 1);

    release();
    await expect.element(page.getByText(KEPT_LINE)).toBeInTheDocument();
    await expect.element(create).toBeEnabled();
  });

  test("over a kept file the matching and sharing step shows the file's terms with no control that edits them", async () => {
    stubJobApi({
      configShow: {
        ...KEPT_FILE,
        settings: [
          ...KEPT_FILE.settings,
          {
            key: "linkage_terms.output",
            source: "file",
            value: "both",
          },
        ],
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    await page.getByRole("button", { name: "Select clients.csv" }).click();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Matching & sharing");
    await expect.element(page.getByText(KEPT_LINE)).toBeInTheDocument();
    await expect
      .element(page.getByText("linkage_terms.output"))
      .toBeInTheDocument();
    expect(
      page.getByLabelText("Who receives the matched results").query(),
    ).toBeNull();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Review & create");
  });

  test("a shared-folder file with no shared folder mounted withholds Run, saying why and what to do, and creates no invitation", async () => {
    const api = stubJobApi({
      configShow: {
        ...KEPT_FILE,
        settings: [
          { key: "connection.channel", source: "file", value: "filedrop" },
        ],
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await expect.element(page.getByText(KEPT_LINE)).toBeInTheDocument();
    await expect
      .element(page.getByText(KEPT_SHARED_FOLDER_UNMOUNTED).first())
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("button", { name: "Create invitation", exact: true }),
      )
      .toBeDisabled();
    expect(api.captured.some((r) => r.url === "/api/jobs/invitation")).toBe(
      false,
    );
  });

  test("problems on the steps a kept file replaces neither list nor hold Run, which creates the invitation over the file", async () => {
    const api = stubJobApi({ silentEmptyCoverage: true });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    const run = page.getByRole("button", {
      name: "Create invitation",
      exact: true,
    });
    const problems = () =>
      document.querySelector('section[aria-label="Problems"]');
    // The coverage sweep is debounced, so its problems arrive after the step.
    await expect.poll(problems).not.toBeNull();
    await expect.element(run).toBeDisabled();

    api.setConfigShow(KEPT_FILE);
    window.dispatchEvent(new Event("focus"));
    await expect.element(page.getByText(KEPT_LINE)).toBeInTheDocument();
    await expect.element(run).toBeEnabled();
    expect(problems()).toBeNull();
    await expect
      .element(page.getByText("Ready to create the invitation."))
      .toBeInTheDocument();

    await run.click();
    await vi.waitFor(() =>
      expect(
        api.captured.some(
          (r) => r.url === "/api/jobs/invitation" && r.method === "POST",
        ),
      ).toBe(true),
    );
  });

  // An input whose column names no default key reads.
  const UNCOVERED_PROFILE = {
    ...CLIENTS_PROFILE,
    columns: ["member_code", "enrollment_ref"],
    columnSamples: [
      { column: "member_code", values: ["1", "2"] },
      { column: "enrollment_ref", values: ["A", "B"] },
    ],
  };
  const mints = (api: ReturnType<typeof stubJobApi>) =>
    api.captured.filter((r) => r.url === "/api/jobs/invitation");
  const run = () =>
    page.getByRole("button", { name: "Create invitation", exact: true });
  async function reachRunOverUncoveredInput() {
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    await page.getByRole("button", { name: "Select clients.csv" }).click();
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
  }

  test("with no kept file an input no default key covers is stopped on the file step", async () => {
    stubJobApi({ profile: UNCOVERED_PROFILE });
    app.render(createElement(ConsoleInviterScreen));
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    await page.getByRole("button", { name: "Select clients.csv" }).click();
    await expect
      .element(page.getByText("This file cannot be matched"))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("button", { name: "Continue to matching & sharing" }),
      )
      .toBeDisabled();
  });

  test("with no kept file a Common ID no default key covers goes on, and the page says a key has to be added", async () => {
    stubJobApi({
      profile: {
        ...CLIENTS_PROFILE,
        columns: ["Medicaid ID", "last_name", "dob"],
        columnSamples: [
          { column: "Medicaid ID", values: ["1", "2"] },
          { column: "last_name", values: ["Lee", "Ray"] },
          { column: "dob", values: ["01/02/1990", "03/04/1985"] },
        ],
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    await page.getByRole("button", { name: "Select clients.csv" }).click();
    await expect
      .element(page.getByText(COMMON_ID_NEEDS_KEY_MESSAGE).first())
      .toBeInTheDocument();
    expect(page.getByText("This file cannot be matched").query()).toBeNull();
    expect(page.getByText("Using defaults").query()).toBeNull();
    const spoken = page
      .getByText(COMMON_ID_NEEDS_KEY_MESSAGE)
      .elements()
      .filter((element) => element.closest('[aria-live="polite"]') !== null);
    expect(spoken).toHaveLength(1);
    await page
      .getByRole("button", { name: "Continue to matching & sharing" })
      .click();
    await expect
      .element(page.getByRole("heading", { name: "Matching & sharing" }))
      .toBeInTheDocument();
    expect(page.getByText(/^No matching key uses/).query()).toBeNull();
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await expect
      .element(page.getByText(COMMON_ID_NEEDS_KEY_MESSAGE).first())
      .toBeInTheDocument();
    await expect.element(run()).toBeDisabled();
  });

  test("a Common ID beside built-in keys is named under its column as in no key", async () => {
    const columns = ["Medicaid ID", "first_name", "last_name", "dob"];
    stubJobApi({
      profile: {
        ...CLIENTS_PROFILE,
        columns,
        columnSamples: columns.map((column) => ({ column, values: ["1"] })),
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachRunOverUncoveredInput();
    expect(page.getByText(COMMON_ID_NEEDS_KEY_MESSAGE).query()).toBeNull();
    await page.getByRole("button", { name: /^Matching & sharing\b/ }).click();
    await expect
      .element(
        page.getByText(
          unusedCommonIdNote(
            "matching key",
            isolatedColumnName("Medicaid ID"),
            "expert authoring under Customize > Matching keys",
          ),
        ),
      )
      .toBeInTheDocument();
  });

  test("a kept file is not refused by the page over an input no default key covers, and Run sends the input and lifetime alone", async () => {
    const api = stubJobApi({
      profile: UNCOVERED_PROFILE,
      configShow: KEPT_FILE,
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachRunOverUncoveredInput();
    expect(page.getByText("This file cannot be matched").query()).toBeNull();
    await run().click();

    await expect
      .element(page.getByRole("heading", { name: "Share this invitation" }))
      .toBeInTheDocument();
    expect(mints(api).map((r) => JSON.parse(r.body ?? ""))).toEqual([
      {
        channel: "sftp",
        side: "inviter",
        inputFile: { name: "clients.csv" },
        lifetimeSeconds: 3600,
      },
    ]);
  });

  test("Back to the file step after creating over a kept file raises no refusal of the input", async () => {
    stubJobApi({ profile: UNCOVERED_PROFILE, configShow: KEPT_FILE });
    app.render(createElement(ConsoleInviterScreen));
    await reachRunOverUncoveredInput();
    await run().click();
    await expect
      .element(page.getByRole("heading", { name: "Share this invitation" }))
      .toBeInTheDocument();

    for (const title of [
      "Review & create",
      "Matching & sharing",
      "Your file",
    ]) {
      window.history.back();
      await expect
        .element(page.getByRole("heading", { level: 1 }))
        .toMatchTextContent(title);
    }

    expect(page.getByText("This file cannot be matched").query()).toBeNull();
    await expect
      .element(
        page.getByRole("button", { name: "Continue to matching & sharing" }),
      )
      .toBeEnabled();
  });

  test("Back to the matching and sharing step after creating over a kept file shows the file's terms, with no control that edits terms", async () => {
    stubJobApi({
      configShow: {
        ...KEPT_FILE,
        settings: [
          ...KEPT_FILE.settings,
          { key: "linkage_terms.output", source: "file", value: "both" },
        ],
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await run().click();
    await expect
      .element(page.getByRole("heading", { name: "Share this invitation" }))
      .toBeInTheDocument();
    const ledger = () => document.querySelector("aside")?.textContent;
    const ledgerAfterMint = ledger();
    expect(ledgerAfterMint).toContain("Terms finalized");

    for (const title of ["Review & create", "Matching & sharing"]) {
      window.history.back();
      await expect
        .element(page.getByRole("heading", { level: 1 }))
        .toMatchTextContent(title);
    }

    await expect.element(page.getByText(KEPT_LINE)).toBeInTheDocument();
    await expect
      .element(page.getByText("linkage_terms.output"))
      .toBeInTheDocument();
    expect(
      page.getByLabelText("Who receives the matched results").query(),
    ).toBeNull();
    expect(ledger()).toBe(ledgerAfterMint);
    await page
      .getByRole("button", { name: "Continue to review & create" })
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Review & create");
  });

  test("a kept file the CLI refuses shows the CLI's message under Run, which stays available", async () => {
    const api = stubJobApi({
      profile: UNCOVERED_PROFILE,
      configShow: KEPT_FILE,
      invitationRefusal: "this CSV has no column member_id",
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachRunOverUncoveredInput();
    await run().click();

    await expect
      .element(page.getByText(/This CSV has no column member_id\./).first())
      .toMatchTextContent(
        "Follow the CLI's message, then choose Create invitation again.",
      );
    await run().click();
    await vi.waitFor(() => expect(mints(api)).toHaveLength(2));
  });

  test("a read that does not answer keeps what the step shows", async () => {
    const api = stubJobApi({ configShow: KEPT_FILE });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await expect.element(page.getByText(KEPT_LINE)).toBeInTheDocument();
    const readsBefore = showReads(api);

    api.setConfigShow(null, 503);
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(showReads(api)).toBe(readsBefore + 1));
    await flushPendingUpdates();
    await expect.element(page.getByText(KEPT_LINE)).toBeInTheDocument();
  });
});
