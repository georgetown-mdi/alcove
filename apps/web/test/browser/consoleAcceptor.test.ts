/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

// Load Mantine's stylesheet so components render with their real geometry.
import "@mantine/core/styles.css";

import {
  decodeInvitation,
  encodeInvitation,
  endpointRequiresRetainedFiles,
} from "@alcove/exchange-file/invitation";
import { NO_MATCH_ADVICE } from "@alcove/exchange/noMatchAdvice";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  ACCEPTED_INVITATION_ALLOWED_RELAYS_SCOPE,
  ALLOWED_RELAYS_FIELD_DESCRIPTION,
  ALLOWED_RELAYS_UNSET_SUMMARY,
  CONSOLE_ACCEPTED_INVITATION_ALLOWED_RELAYS_SCOPE,
  KEPT_BY_ALLOWED_RELAYS,
  LEFT_OUT_BY_ALLOWED_RELAYS,
  allowedRelaysSummary,
} from "@psi/transport/relayRestriction";
import {
  ACCEPT_FOLDERS_MISMATCH_TITLE,
  ACCEPT_UNSUPPORTED_TITLE,
  acceptFoldersMismatch,
  acceptUnsupported,
} from "@exchange/acceptorModel";
import {
  COMPLETED_RECORD_NOTICE,
  TERMINATED_RECORD_LEAD,
  UNDESCRIBABLE_RECORD_LEAD,
} from "@exchange/RecordDownload";
import {
  CONSOLE_ACCEPT_CHECK_BODY,
  CONSOLE_FRESH_INVITATION_BODY,
} from "@console/ConsoleAcceptorExchangeSection";
import {
  MAKING_SIGNING_KEY,
  PARTNER_SIGNS_RECEIPT_OFF_PROBLEM,
} from "@psi/browserSigning";
import {
  RECORD_DOWNLOAD_LABEL,
  SERVER_JOB_KEEP_OPEN_BODY,
  UNDESCRIBABLE_RECORD_CONFIRM_BODY,
  UNTAKEN_RECORD_CONFIRM_BODY,
  serverJobPeerWindowBody,
} from "@exchange/RunSurface";
import {
  RETAIN_MODE_BILATERAL_NOTICE,
  SPLIT_PAIR_RETAIN_LOCKED_REASON,
} from "@exchange/exchangeFilesModel";
import { ACCEPTED_INVITATION_STORAGE_KEY } from "@exchange/acceptedInvitation";
import { COORDINATION_SERVER_CHANGED_REFUSAL } from "@alcove/console-job-api/jobCreateRefusal";
import { ConsoleAcceptorScreen } from "@console/ConsoleAcceptorScreen";
import { ConsoleInviterScreen } from "@console/ConsoleInviterScreen";
import { DISCARD_KEEPS_EXCHANGE_FILES } from "@exchange/discardFolder";
import { INVITATION_REFERENCE_PATTERN } from "@alcove/console-job-api/invitationFile";
import { OFFER_NOT_TAKEN_TEXT } from "@exchange/partnerSignsOfferModel";
import { PARTNER_SIGNS } from "@alcove/consent/partnerSigns";
import { SHARED_SIGNING_KEY_TITLE } from "@console/sharedSigningKeyModel";
import { SPLIT_RENDEZVOUS_RETAIN_REQUIREMENT } from "@console/filedropRendezvousChoice";
import { heldInvitationFragment } from "@exchange/invitationFile";
import { sharedKeyFolderAdvisory } from "@psi/receiptsModel";

import {
  INVITATION_HELD_URL,
  heldInvitationAnswer,
  invitationReviewAnswer,
  isInvitationReviewUrl,
} from "@alcove/testkit/reviewedInvitation";

import { CONTROLS_ONLY_HEADER_PROFILE } from "../utils/unnamedColumnProfiles";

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
  failureArea,
  failureBox,
  failureControlNames,
  failureControls,
} from "./failureArea";
import { expectConsole } from "./expectedConsole";
import { openDisclosure } from "./collapsePanels";
import { runClickHandler } from "./heldButton";

import type {
  ConfigShowSetting,
  ReviewedKeptConfiguration,
} from "@alcove/cli-contract";
import type {
  ConnectionEndpoint,
  InvitationToken,
} from "@alcove/exchange-file/invitation";
import type { ConflictingRun } from "./reattachedRun";
import type { JobHandoff } from "@alcove/console-job-api/jobHandoff";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { RunConfiguration } from "@alcove/console-job-api/runConfiguration";
import type { SharedSigningKey } from "@psi/jobClient/signingIdentityClient";

// This suite exercises the CONSOLE acceptor seat: the accurate unsupported-shape
// gate, the shared-folder confirmation, and the server-job run surface (the
// keep-open callout through a stubbed filedrop accept), and the WebRTC accept the
// console runs through the invitation's coordination server. The dev server has no
// rendezvous mount configured, so a single-directory file-drop accept needs
// JOB_RENDEZVOUS_DIR and stops at review with an accurate state naming where the
// operator CAN run the exchange.
// The hosted acceptor journey stays pinned by acceptJourney.test.ts.

// The exchange screens and their recovery links touch the router boundary.
const router = vi.hoisted(() => ({ navigations: [] as Array<unknown> }));
vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock({
    onNavigate: (options) => router.navigations.push(options),
  }),
);

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../utils/clientConfigMock")).consoleClientConfigMock(
    importOriginal,
  ),
);

// The unsupported gate never dials.
vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

// The inviter-perspective terms the accepted invitation holds. The terms render at
// the review step for transparency even though the console cannot run the exchange.
const inviterTerms: LinkageTerms = {
  version: "1.0.0",
  identity: "County Health Department",
  date: "2026-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: false, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [
    { name: "firstName", type: "first_name" },
    { name: "lastName", type: "last_name" },
  ],
  linkageKeys: [
    { name: "first", elements: [{ field: "firstName" }] },
    { name: "last", elements: [{ field: "lastName" }] },
  ],
};

async function encodeToken(
  endpoint: ConnectionEndpoint,
  inviterSigningFingerprint?: string,
): Promise<string> {
  const token: InvitationToken = {
    version: "1",
    linkageTerms: inviterTerms,
    sharedSecret: generateSharedSecret(),
    expires: new Date(Date.now() + 3600 * 1000).toISOString(),
    connectionEndpoint: endpoint,
    ...(inviterSigningFingerprint !== undefined
      ? { inviterSigningFingerprint }
      : {}),
    // The library's mint requires the retain declaration beside an endpoint
    // whose shape puts every connection built from it in retain mode, and
    // refuses one beside a webrtc endpoint. Read which is which from the
    // library's own predicate rather than restating it per endpoint below, so
    // these tokens are minted the way a real inviter mints them.
    ...(endpointRequiresRetainedFiles(endpoint)
      ? { inviterRetainsFiles: true }
      : {}),
  };
  return encodeInvitation(token);
}

// A file-drop endpoint holding a real external locator -- the shipped shape of a
// CLI-minted shared-directory invitation. The console ignores this path and polls
// its own private per-job directory, so the run could never rendezvous; the gate must
// refuse it rather than assert a (mock-only) successful run.
const FILEDROP_ENDPOINT: ConnectionEndpoint = {
  channel: "filedrop",
  path: "/drops/alcove",
};
// The split shape of the same invitation: the inviting party's inbound and outbound
// folders. An accept runs over the mounts on THIS console rather than these paths,
// so a split accept needs the console mounted the same shape -- and the pair here
// is stated from the inviter's side, which is why neither path is shown to this seat.
const SPLIT_FILEDROP_ENDPOINT: ConnectionEndpoint = {
  channel: "filedrop",
  inboundPath: "/drops/alcove-in",
  outboundPath: "/drops/alcove-out",
};
const SFTP_ENDPOINT: ConnectionEndpoint = {
  channel: "sftp",
  host: "sftp.partner.example",
  port: 2022,
  path: "/drop",
};
const WEBRTC_ENDPOINT: ConnectionEndpoint = {
  channel: "webrtc",
  host: "127.0.0.1",
  port: 3000,
  path: "/api/",
};

const app = createAppMount();

const allowedField = () =>
  page.getByRole("textbox", { name: "Allowed relays" });
const setAllowedRelays = () =>
  page.getByRole("button", { name: "Set Allowed relays" });
const pageText = () => document.body.textContent;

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
  // The invitation decode is async, so its state update can land at unmount.
  await flushPendingUpdates();
  app.unmount();
  window.location.hash = "";
  // A server-job accept persists a strand-recovery record; clear it so the next
  // test's idle screen does not re-attach to a prior run's id.
  window.localStorage.clear();
  router.navigations.length = 0;
  vi.unstubAllGlobals();
});

/** Answer the accept page's review of its invitation as the console's CLI
 * would, leaving every other request to the page's own fetch. */
function stubInvitationReview(): void {
  const realFetch = window.fetch.bind(window);
  vi.stubGlobal(
    "fetch",
    (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      return isInvitationReviewUrl(url)
        ? invitationReviewAnswer(url, init?.body)
        : realFetch(input, init);
    },
  );
}

describe("console acceptor unsupported-shape gate", () => {
  test("a single-directory filedrop is blocked when no rendezvous mount is configured", async () => {
    stubInvitationReview();
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));

    // The terms still render (transparency), but with no rendezvous mount the accurate
    // block replaces the Continue action and names the env var to set.
    await expect
      .element(page.getByText("Invitation from County Health Department"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(ACCEPT_UNSUPPORTED_TITLE))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          acceptUnsupported(FILEDROP_ENDPOINT, { configured: false })!.message,
        ),
      )
      .toBeInTheDocument();
    expect(
      page
        .getByRole("button", { name: "Continue: consent & your file" })
        .query(),
    ).toBeNull();
  });

  test("a webrtc invitation with a query in its server path is blocked, asking for a new invitation", async () => {
    const endpoint: ConnectionEndpoint = {
      ...WEBRTC_ENDPOINT,
      path: "/api/?key=x",
    };
    stubInvitationReview();
    window.location.hash = await encodeToken(endpoint);
    app.render(createElement(ConsoleAcceptorScreen));

    await expect
      .element(page.getByText(ACCEPT_UNSUPPORTED_TITLE))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          acceptUnsupported(endpoint, { configured: false })!.message,
        ),
      )
      .toBeInTheDocument();
    expect(
      page
        .getByRole("button", { name: "Continue: consent & your file" })
        .query(),
    ).toBeNull();
  });
});

describe("console acceptor of a webrtc invitation", () => {
  test("shows the coordination server it dials read-only and goes on to consent", async () => {
    stubServerJobAccept();
    window.location.hash = await encodeToken(WEBRTC_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));

    await expect
      .element(
        page.getByRole("heading", {
          level: 2,
          name: "How this console connects",
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText("wss://127.0.0.1:3000/api/"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("The run connects directly", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "the console writes alcove.yaml and .alcove.key into your working " +
            "folder, as alcove accept does, and runs alcove exchange on them. " +
            "It does not start if either file is already there.",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("replacing any server or web app address you set", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("To reach a test server on this machine over ws://", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    expect(page.getByText(ACCEPT_UNSUPPORTED_TITLE).query()).toBeNull();
    expect(page.getByRole("textbox", { name: /server/i }).query()).toBeNull();
    await expect
      .element(
        page.getByRole("button", { name: "Continue: consent & your file" }),
      )
      .toBeInTheDocument();
    // With no relay named the console's run uses none, so no list is offered.
    expect(setAllowedRelays().query()).toBeNull();
    expect(allowedField().query()).toBeNull();
  });

  test("offers no Allowed relays for a relay that names only STUN servers", async () => {
    stubServerJobAccept();
    window.location.hash = await encodeToken({
      ...WEBRTC_ENDPOINT,
      relay: { stun: ["stun:stun.example.org:3478"] },
    });
    app.render(createElement(ConsoleAcceptorScreen));
    await expect
      .element(
        page.getByText("The run uses the relay your partner named", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    expect(
      page.getByText("unless the Allowed relays", { exact: false }).query(),
    ).toBeNull();
    expect(setAllowedRelays().query()).toBeNull();
    expect(allowedField().query()).toBeNull();
  });

  test("dials over ws:// where the console already holds that server at ws://", async () => {
    stubServerJobAccept({
      signalingServer: {
        configured: true,
        host: "127.0.0.1",
        port: 3000,
        path: "/api/",
        secure: false,
        warnings: [],
      },
    });
    window.location.hash = await encodeToken(WEBRTC_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));

    await expect
      .element(page.getByText("ws://127.0.0.1:3000/api/"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("which is not encrypted", { exact: false }))
      .toBeInTheDocument();
    expect(
      page
        .getByText("To reach a test server on this machine over ws://", {
          exact: false,
        })
        .query(),
    ).toBeNull();
  });

  test("sets the console to the invitation's server and relay, then creates an acceptance of the invitation", async () => {
    const relay = { turn: ["turn:relay.example.org:3478"] };
    const api = stubServerJobAccept();
    const encoded = await encodeToken({ ...WEBRTC_ENDPOINT, relay });
    window.location.hash = encoded;
    app.render(createElement(ConsoleAcceptorScreen));
    await expect
      .element(page.getByText("The run uses the relay", { exact: false }))
      .toBeInTheDocument();
    await reachAcceptColumns();
    // A WebRTC run handles no exchange files, so their settings are not offered.
    expect(
      page.getByRole("button", { name: /How files are handled/ }).query(),
    ).toBeNull();
    await page.getByRole("button", { name: "Start exchange" }).click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange in progress");
    await expect
      .element(page.getByText(serverJobPeerWindowBody("webrtc")))
      .toBeInTheDocument();
    expect(page.getByText(serverJobPeerWindowBody("sftp")).query()).toBeNull();

    // The partner is connected, so nothing says this side waits for them.
    await vi.waitFor(() => expect(api.hasEventStream()).toBe(true));
    api.emitEvent({ v: 1, type: "waitingForPartner" });
    await expect
      .element(page.getByText(serverJobPeerWindowBody("webrtc")))
      .toBeInTheDocument();
    api.emitEvent({ v: 1, type: "stage", id: "confirming protocol" });
    await vi.waitFor(() =>
      expect(
        page.getByText(serverJobPeerWindowBody("webrtc")).query(),
      ).toBeNull(),
    );
    await expect
      .element(page.getByText(SERVER_JOB_KEEP_OPEN_BODY))
      .toBeInTheDocument();

    const put = api.captured.find(
      (request) =>
        request.url === "/api/jobs/webrtc" && request.method === "PUT",
    );
    expect(JSON.parse(String(put?.body))).toEqual({
      address: "wss://127.0.0.1:3000/api/",
      invitationRelay: relay,
    });
    const createIndex = api.captured.findIndex(
      (request) => request.url === "/api/jobs" && request.method === "POST",
    );
    expect(createIndex).toBeGreaterThan(api.captured.indexOf(put!));
    const intent = JSON.parse(
      String(api.captured[createIndex]?.body),
    ) as Record<string, unknown>;
    // The console's `alcove accept` reads the terms, the secret, and the
    // server off the invitation itself, so the create states none of them.
    expect(intent).toMatchObject({
      channel: "webrtc",
      side: "acceptor",
      invitationReference: expect.stringMatching(INVITATION_REFERENCE_PATTERN),
      identity: "Sam Alvarez",
      deduplicate: false,
      inputFile: { name: "cohort.csv" },
    });
    for (const absent of [
      "invitation",
      "linkageTerms",
      "sharedSecret",
      "signalingServer",
      "expectedPartnerDeduplicate",
      "options",
      "allowedRelays",
    ])
      expect(intent).not.toHaveProperty(absent);

    // The console keeps the rotated secret in the working folder, so the
    // recurring-save offer, whose /saved link is gated out of the console
    // build, never mounts.
    await vi.waitFor(() => expect(api.hasEventStream()).toBe(true));
    api.emitEvent({ v: 1, type: "result", resultWritten: true });
    api.closeEvents();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange complete");
    expect(page.getByText("Save as a recurring exchange").query()).toBeNull();
  });

  test("writes nothing to the console before consent commits beyond reading the mounted file", async () => {
    const api = stubServerJobAccept();
    window.location.hash = await encodeToken(WEBRTC_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    const setupRequests = () =>
      api.captured
        .filter(
          (request) =>
            request.method !== "GET" &&
            !request.url.startsWith("/api/jobs/inputs"),
        )
        .map((request) => `${request.method} ${request.url}`);

    await page
      .getByRole("button", { name: "Continue: consent & your file" })
      .click();
    await userEvent.fill(page.getByLabelText("Your name"), "Sam Alvarez");
    await page.getByRole("button", { name: "Select cohort.csv" }).click();
    await page.getByRole("checkbox").click();
    await expect
      .element(page.getByRole("button", { name: "Accept and continue" }))
      .toBeEnabled();
    // Consent given but not yet committed.
    expect(setupRequests()).toEqual([]);

    await page.getByRole("button", { name: "Accept and continue" }).click();
    await page.getByRole("button", { name: "Start exchange" }).click();
    // The same observation sees the setup once the launch starts it.
    await vi.waitFor(() =>
      expect(setupRequests()).toEqual([
        "PUT /api/jobs/webrtc",
        "POST /api/jobs",
      ]),
    );
  });

  test("the review's Allowed relays mark the invitation's TURN urls as typed, hold Continue on a refused line, and reach the run's create", async () => {
    const KEPT_URL = "turn:partner.example.net:3478";
    const LEFT_OUT_URL = "turns:other.example.net:443?transport=tcp";
    const api = stubServerJobAccept();
    window.location.hash = await encodeToken({
      ...WEBRTC_ENDPOINT,
      relay: { turn: [KEPT_URL, LEFT_OUT_URL] },
    });
    app.render(createElement(ConsoleAcceptorScreen));
    // One line to start, after the notice; its field, once opened, links to
    // the configuration key the console writes.
    await expect
      .element(page.getByText(ALLOWED_RELAYS_UNSET_SUMMARY))
      .toBeInTheDocument();
    const legend = page.getByText("How this console connects").element();
    expect(
      legend.compareDocumentPosition(setAllowedRelays().element()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(pageText()).not.toContain(KEPT_BY_ALLOWED_RELAYS);
    expect(pageText()).not.toContain(
      CONSOLE_ACCEPTED_INVITATION_ALLOWED_RELAYS_SCOPE,
    );
    await setAllowedRelays().click();
    await expect.element(allowedField()).toHaveValue("");
    await expect
      .element(allowedField())
      .toHaveAccessibleDescription(ALLOWED_RELAYS_FIELD_DESCRIPTION);
    await expect
      .element(
        page.getByRole("link", {
          name: "More about Allowed relays (opens in a new tab)",
        }),
      )
      .toHaveAttribute(
        "href",
        "https://alcoveproject.org/docs/EXCHANGE_REFERENCE#connectionallowed_relays",
      );

    await userEvent.fill(allowedField(), "turn:partner.example.net");
    await userEvent.tab();
    const refusal = page.getByText(/^Line 1: enter /);
    await expect.element(refusal).toBeInTheDocument();
    await page
      .getByRole("button", { name: "Continue: consent & your file" })
      .click();
    await expect.element(refusal).toBeInTheDocument();
    expect(
      page.getByRole("heading", { name: "Consent & your file" }).query(),
    ).toBeNull();

    await userEvent.fill(allowedField(), "Partner.Example.net");
    await expect
      .poll(pageText)
      .toContain(`TURN ${KEPT_URL} (${KEPT_BY_ALLOWED_RELAYS})`);
    expect(pageText()).toContain(
      `TURN ${LEFT_OUT_URL} (${LEFT_OUT_BY_ALLOWED_RELAYS})`,
    );
    expect(pageText()).toContain(
      CONSOLE_ACCEPTED_INVITATION_ALLOWED_RELAYS_SCOPE,
    );
    expect(pageText()).not.toContain(ACCEPTED_INVITATION_ALLOWED_RELAYS_SCOPE);

    await reachAcceptStart();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange in progress");
    const put = api.captured.find(
      (request) =>
        request.url === "/api/jobs/webrtc" && request.method === "PUT",
    );
    expect(JSON.parse(String(put?.body))).not.toHaveProperty("allowedRelays");
    const create = api.captured.find(
      (request) => request.url === "/api/jobs" && request.method === "POST",
    );
    expect(JSON.parse(String(create?.body))).toMatchObject({
      channel: "webrtc",
      side: "acceptor",
      allowedRelays: ["partner.example.net"],
    });

    // Back on the review step, the line shows the list the run took, fixed.
    const landed = new Promise<void>((resolve) => {
      window.addEventListener("popstate", () => resolve(), { once: true });
    });
    window.history.go(-3);
    await landed;
    await expect
      .element(page.getByText(allowedRelaysSummary(["partner.example.net"])))
      .toBeInTheDocument();
    expect(
      page.getByRole("button", { name: "Change Allowed relays" }).query(),
    ).toBeNull();
    expect(allowedField().query()).toBeNull();
  });

  test("the review offers Allowed relays for an invitation naming only a WebSocket relay, and a list leaving it out reaches the run's create", async () => {
    const WEBSOCKET_URL = "wss://ws.partner.example.net/relay";
    const api = stubServerJobAccept();
    const encoded = await encodeToken({
      ...WEBRTC_ENDPOINT,
      relay: { websocket: WEBSOCKET_URL },
    });
    window.location.hash = encoded;
    app.render(createElement(ConsoleAcceptorScreen));
    await expect
      .element(page.getByText(ALLOWED_RELAYS_UNSET_SUMMARY))
      .toBeInTheDocument();
    expect(allowedField().query()).toBeNull();
    expect(pageText()).toContain(
      "shown with the terms above, unless the Allowed relays below leave out its WebSocket relay.",
    );
    expect(pageText()).not.toContain("TURN servers");

    await setAllowedRelays().click();
    await userEvent.fill(allowedField(), "partner.example.net");
    await expect
      .poll(pageText)
      .toContain(
        `WebSocket relay ${WEBSOCKET_URL} (${LEFT_OUT_BY_ALLOWED_RELAYS})`,
      );

    await reachAcceptStart();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange in progress");
    const create = api.captured.find(
      (request) => request.url === "/api/jobs" && request.method === "POST",
    );
    expect(JSON.parse(String(create?.body))).toMatchObject({
      channel: "webrtc",
      side: "acceptor",
      invitationReference: expect.stringMatching(INVITATION_REFERENCE_PATTERN),
      allowedRelays: ["partner.example.net"],
    });
  });

  test("the review offers Allowed relays for an invitation naming a TURN server and a WebSocket relay, naming both in the notice", async () => {
    stubServerJobAccept();
    window.location.hash = await encodeToken({
      ...WEBRTC_ENDPOINT,
      relay: {
        turn: ["turn:partner.example.net:3478"],
        websocket: "wss://ws.partner.example.net/relay",
      },
    });
    app.render(createElement(ConsoleAcceptorScreen));
    await expect
      .element(page.getByText(ALLOWED_RELAYS_UNSET_SUMMARY))
      .toBeInTheDocument();
    await expect.element(setAllowedRelays()).toBeInTheDocument();
    expect(allowedField().query()).toBeNull();
    expect(pageText()).toContain(
      "unless the Allowed relays below leave out its TURN servers or its WebSocket relay.",
    );
  });

  test("stops before any run is created when the console refuses the server, asking for another invitation", async () => {
    expectConsole(
      "error",
      "AcceptedSignalingServerUnsetError: That address is refused. Type another.",
    );
    const api = stubServerJobAccept({
      signalingRefusal: "That address is refused. Type another.",
    });
    window.location.hash = await encodeToken(WEBRTC_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptStart();

    await expect
      .element(
        page.getByText(
          "This console cannot use the invitation's coordination server",
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "Ask your partner for an invitation through another coordination server.",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    expect(page.getByRole("button", { name: "Try again" }).query()).toBeNull();
    expect(
      api.captured.some(
        (request) => request.url === "/api/jobs" && request.method === "POST",
      ),
    ).toBe(false);
  });

  test("offers Try again when the server setting changed while it was being set, which sets it again", async () => {
    expectConsole("error", /^AcceptedSignalingServerUnsetError: /);
    const api = stubServerJobAccept({ signalingSupersededOnce: true });
    window.location.hash = await encodeToken(WEBRTC_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptStart();

    await expect
      .element(page.getByText("The coordination server could not be set"))
      .toBeInTheDocument();
    await page.getByRole("button", { name: "Try again" }).click();
    await vi.waitFor(() => expect(api.hasEventStream()).toBe(true));
    expect(
      api.captured.filter(
        (request) =>
          request.url === "/api/jobs/webrtc" && request.method === "PUT",
      ),
    ).toHaveLength(2);
  });

  test("an invitation the console's alcove accept refuses shows the CLI's reason and offers the columns and a fresh invitation", async () => {
    expectConsole(
      "error",
      "JobAcceptanceRefusedError: alcove accept refused the invitation",
    );
    stubServerJobAccept({
      createRefusalOnce: {
        reason: "acceptance-refused",
        cliMessage:
          "the CLI wrote on stderr: this CSV has no column of type \u001b[31mssn",
        filesKept: [],
      },
    });
    window.location.hash = await encodeToken(WEBRTC_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptStart();

    await expect
      .element(page.getByText("The invitation was not accepted"))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(sanitizeForDisplay("no column of type \u001b[31mssn"), {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    const alertText = failureBox().element().textContent;
    expect(alertText).not.toContain("\u001b");
    expect(alertText).not.toContain("If the reason is");
    expect(failureControlNames()).toEqual([
      "Back to your columns",
      "Start over with a fresh invitation",
    ]);
    expect(page.getByText(CONSOLE_FRESH_INVITATION_BODY).query()).toBeNull();
    expect(page.getByRole("button", { name: "Try again" }).query()).toBeNull();
    await page.getByRole("button", { name: "Back to your columns" }).click();
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeInTheDocument();
  });

  test("an invitation the console no longer has leads to the start page", async () => {
    expectConsole(
      "error",
      "JobApiRequestError: POST /api/jobs failed with status 400",
    );
    stubServerJobAccept({
      createRefusalOnce: { reason: "invitation-not-held" },
    });
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptStart();

    await expect
      .element(page.getByText("The console no longer has this invitation"))
      .toBeInTheDocument();
    expect(failureControlNames()).toEqual(["Go to start page"]);
    expect(failureControls()[0].getAttribute("href")).toBe("/quick");
  });

  test("offers Try again when the server changed between setting it and creating the run", async () => {
    expectConsole(
      "error",
      "JobApiRequestError: POST /api/jobs failed with status 400",
    );
    const api = stubServerJobAccept({
      createRefusalOnce: COORDINATION_SERVER_CHANGED_REFUSAL,
    });
    window.location.hash = await encodeToken(WEBRTC_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptStart();

    await expect
      .element(
        page.getByText(
          "changed in another tab while the exchange was starting",
          {
            exact: false,
          },
        ),
      )
      .toBeInTheDocument();
    await page.getByRole("button", { name: "Try again" }).click();
    await vi.waitFor(() => expect(api.hasEventStream()).toBe(true));
    expect(
      api.captured.filter(
        (request) =>
          request.url === "/api/jobs/webrtc" && request.method === "PUT",
      ),
    ).toHaveLength(2);
  });
});

describe("console acceptor once the invitation is accepted", () => {
  test("choices the accepted alcove.yaml did not take say why and lead back to the columns, and the next start sends the changed ones", async () => {
    expectConsole(
      "error",
      "JobAcceptanceChoicesRefusedError: the accepted exchange's choices were not saved",
    );
    const api = stubServerJobAccept({
      createRefusalOnce: {
        reason: "acceptance-choices-refused",
        detail: "retain_files cannot be \u001b[31mset",
      },
    });
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptStart();

    await expect
      .element(page.getByText("Your choices were not saved"))
      .toBeInTheDocument();
    const alertText = failureBox().element().textContent;
    expect(alertText).toContain(
      sanitizeForDisplay("retain_files cannot be \u001b[31mset"),
    );
    expect(alertText).not.toContain("\u001b");
    expect(failureControlNames()).toEqual(["Back to your columns"]);

    await page.getByRole("button", { name: "Back to your columns" }).click();
    await openDisclosure(/How files are handled/);
    await page.getByLabelText("Keep every exchange file").click();
    await page.getByRole("button", { name: "Start exchange" }).click();
    await vi.waitFor(() => expect(api.hasEventStream()).toBe(true));
    const [refused, retried] = api.captured
      .filter(
        (request) => request.url === "/api/jobs" && request.method === "POST",
      )
      .map(
        (request) =>
          JSON.parse(String(request.body)) as {
            invitationReference: string;
            options?: { retainFiles?: boolean };
          },
      );
    expect(refused.options?.retainFiles).not.toBe(true);
    expect(retried).toMatchObject({
      invitationReference: refused.invitationReference,
      options: { retainFiles: true },
    });
  });

  test("starting over after a run says the accepted invitation's files stay", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: the partner could not be verified",
    );
    const api = stubServerJobAccept({ jobStatus: "failed" });
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptStart();
    await vi.waitFor(() => expect(api.hasEventStream()).toBe(true));
    api.emitEvent({
      v: 1,
      type: "error",
      category: "security",
      message: "the partner could not be verified",
      cause: { kind: "partner-not-verified" },
    });
    api.closeEvents();

    await expect
      .element(
        page.getByRole("link", { name: "Start over with a fresh invitation" }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText(CONSOLE_FRESH_INVITATION_BODY))
      .toBeInTheDocument();
  });
});

// The name THIS console's own rendezvous report gives the mounted directory --
// the only value the console may show as the shared folder's name.
const APPLIANCE_FOLDER_NAME = "county-exchange";
// The two names a split-provisioned console reports for its own mounts: the
// inbound leg the partner writes into, and the outbound one this seat writes.
const APPLIANCE_INBOUND_NAME = "from-partner";
const APPLIANCE_OUTBOUND_NAME = "to-partner";

/** The split pair this console reports, named or (with `named` false) holding
 * locators only -- the mount points of folders the console cannot name. */
function splitRendezvousBody(named = true): Record<string, unknown> {
  return {
    configured: true,
    split: true,
    locator: named ? APPLIANCE_INBOUND_NAME : "inbound-mount",
    outboundLocator: named ? APPLIANCE_OUTBOUND_NAME : "outbound-mount",
    ...(named
      ? {
          folderName: APPLIANCE_INBOUND_NAME,
          outboundFolderName: APPLIANCE_OUTBOUND_NAME,
        }
      : {}),
  };
}

/** Serve the console's own rendezvous report (`body`) and an empty work directory,
 * which is all the review and consent steps read. Every other job URL 404s; anything
 * off the job API falls through to the real fetch. */
function stubRendezvousReport(body: unknown): void {
  const realFetch = window.fetch.bind(window);
  const jsonResponse = (payload: unknown) =>
    new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  vi.stubGlobal(
    "fetch",
    (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (isInvitationReviewUrl(url))
        return invitationReviewAnswer(url, init?.body);
      if (url === "/api/jobs/rendezvous")
        return Promise.resolve(jsonResponse(body));
      if (url === "/api/jobs/inputs")
        return Promise.resolve(jsonResponse({ configured: true, files: [] }));
      if (url.startsWith("/api/jobs"))
        return Promise.resolve(new Response(null, { status: 404 }));
      return realFetch(input, init);
    },
  );
}

// The console HERE reports a configured rendezvous mount, so a single-directory
// filedrop accept is runnable and reaches the consent step. `folderName` is reported
// only when this console can name its own mount, which is the branch the confirm
// alert turns on.
function stubRendezvousMounted(folderName?: string): void {
  stubRendezvousReport({
    configured: true,
    locator: folderName ?? "rendezvous-folder",
    ...(folderName === undefined ? {} : { folderName }),
  });
}

describe("console acceptor shared-folder confirmation", () => {
  test("names this console's own mounted folder, never the invitation's locator", async () => {
    stubRendezvousMounted(APPLIANCE_FOLDER_NAME);
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));

    // With a rendezvous mount configured the accept is runnable: the Continue action
    // replaces the unsupported block. Advancing reaches the consent step.
    await page
      .getByRole("button", { name: "Continue: consent & your file" })
      .click();

    await expect
      .element(page.getByText("Confirm the shared folder"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(APPLIANCE_FOLDER_NAME, { exact: false }))
      .toBeInTheDocument();
    // The invitation's locator is the inviting console's folder name only where that
    // console could name the folder, and its mount point's last segment where it could
    // not; this seat cannot tell the two apart, so it renders neither as a name. Held
    // as a check because a claim about what a surface never shows cannot be a comment.
    expect(page.getByText(FILEDROP_ENDPOINT.path!).query()).toBeNull();
  });

  test("asks for the same confirmation where this console cannot name its mount", async () => {
    stubRendezvousMounted();
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));

    await page
      .getByRole("button", { name: "Continue: consent & your file" })
      .click();

    await expect
      .element(page.getByText("Confirm the shared folder"))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("Check with your partner that you are both using", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    expect(page.getByText(FILEDROP_ENDPOINT.path!).query()).toBeNull();
  });

  test("a split accept confirms BOTH folders, naming which leg is read and which written", async () => {
    stubRendezvousReport(splitRendezvousBody());
    window.location.hash = await encodeToken(SPLIT_FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));

    await page
      .getByRole("button", { name: "Continue: consent & your file" })
      .click();

    // A split rendezvous has no single shared folder, so the singular confirmation
    // would ask the partner to agree on a folder that does not exist; both legs are
    // named, with the direction that tells the partner which of theirs is which.
    await expect
      .element(page.getByText("Confirm the shared folders"))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("reads your partner's files out of one and writes", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    const alertText = app.container.textContent;
    expect(alertText).toContain(`You read from ${APPLIANCE_INBOUND_NAME}`);
    expect(alertText).toContain(`write to ${APPLIANCE_OUTBOUND_NAME}`);
    expect(alertText).toContain("the other way round");
    // The invitation's own paths name the INVITER's folders, so this seat renders
    // neither -- the same rule the single-folder confirmation holds.
    expect(alertText).not.toContain("/drops/alcove-in");
    expect(alertText).not.toContain("/drops/alcove-out");
  });

  test("asks for the same two-folder confirmation where this console cannot name its mounts", async () => {
    stubRendezvousReport(splitRendezvousBody(false));
    window.location.hash = await encodeToken(SPLIT_FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));

    await page
      .getByRole("button", { name: "Continue: consent & your file" })
      .click();

    await expect
      .element(page.getByText("Confirm the shared folders"))
      .toBeInTheDocument();
    // Both names or neither: naming one folder of a two-folder rendezvous would
    // read as though the other did not exist.
    const alertText = app.container.textContent;
    expect(alertText).toContain("the other way round");
    expect(alertText).not.toContain("You read from");
    expect(alertText).not.toContain("inbound-mount");
    expect(alertText).not.toContain("outbound-mount");
  });

  test.each([
    {
      shape: "one named folder",
      endpoint: FILEDROP_ENDPOINT,
      body: {
        configured: true,
        locator: APPLIANCE_FOLDER_NAME,
        folderName: APPLIANCE_FOLDER_NAME,
      },
      sentence:
        `This exchange runs through ${APPLIANCE_FOLDER_NAME}, this console's ` +
        "shared folder. Check with your partner",
    },
    {
      shape: "one folder it cannot name",
      endpoint: FILEDROP_ENDPOINT,
      body: { configured: true, locator: "rendezvous-folder" },
      sentence:
        "This exchange runs through this console's shared folder. Check with " +
        "your partner",
    },
    {
      shape: "two folders",
      endpoint: SPLIT_FILEDROP_ENDPOINT,
      body: splitRendezvousBody(),
      sentence:
        "This exchange runs through this console's two shared folders: it " +
        "reads your partner's files",
    },
  ])(
    "on Windows, the confirmation of $shape does not call it mounted",
    async ({ endpoint, body, sentence }) => {
      stubRendezvousReport({ ...body, onWindows: true });
      window.location.hash = await encodeToken(endpoint);
      app.render(createElement(ConsoleAcceptorScreen));

      await page
        .getByRole("button", { name: "Continue: consent & your file" })
        .click();

      await expect
        .element(page.getByText(/^Confirm the shared folders?$/))
        .toBeInTheDocument();
      expect(app.container.textContent).toContain(sentence);
      expect(app.container.textContent).not.toMatch(
        /folders? mounted on this console/,
      );
    },
  );

  test.each([
    {
      shape: "a two-folder invitation against one mounted folder",
      endpoint: SPLIT_FILEDROP_ENDPOINT,
      body: { configured: true, locator: "rendezvous-folder" },
      split: false,
    },
    {
      shape: "a one-folder invitation against two mounted folders",
      endpoint: FILEDROP_ENDPOINT,
      body: splitRendezvousBody(),
      split: true,
    },
  ])(
    "$shape warns beside the confirmation and still goes on",
    async ({ endpoint, body, split }) => {
      stubRendezvousReport(body);
      window.location.hash = await encodeToken(endpoint);
      app.render(createElement(ConsoleAcceptorScreen));

      await page
        .getByRole("button", { name: "Continue: consent & your file" })
        .click();

      await expect
        .element(page.getByText(ACCEPT_FOLDERS_MISMATCH_TITLE))
        .toBeInTheDocument();
      await expect
        .element(
          page.getByText(
            acceptFoldersMismatch(
              endpoint,
              { configured: true, split },
              endpointRequiresRetainedFiles(endpoint),
            )!.message,
          ),
        )
        .toBeInTheDocument();
      expect(page.getByText(ACCEPT_UNSUPPORTED_TITLE).query()).toBeNull();
    },
  );
});

// A profiled mounted file whose columns satisfy the invitation's linkage fields
// (first_name/last_name), so the confirm-columns verdict clears and the accept can
// launch on the console.
const ACCEPT_FILE = {
  name: "cohort.csv",
  sizeBytes: 4096,
  modifiedAt: 1_700_000_000_000,
};

const ACCEPT_PROFILE = {
  ...ACCEPT_FILE,
  rowCount: 2,
  columns: ["first_name", "last_name"],
  sanitizedColumnPositions: [],
  dateInputFormats: [],
  columnSamples: [
    { column: "first_name", values: ["Ann", "Bo"] },
    { column: "last_name", values: ["Lee", "Ray"] },
  ],
};

const OWN_FINGERPRINT = "B".repeat(42) + "A";

interface AcceptStubOptions {
  /** The CLI's account of an `alcove.yaml` kept in the working folder, added
   * to each review of the invitation, as it is at that review; none is kept
   * when unset. */
  keptConfiguration?: () => ReviewedKeptConfiguration;
  /** Stands between the page and the held route's `answer`. */
  heldReview?: (answer: () => Promise<Response>) => Promise<Response>;
  /** The settings `GET /api/jobs/config/values` lists; a 404 when unset. */
  keptSettings?: Array<ConfigShowSetting>;
  /** The body `POST /api/jobs/signing/fingerprint` serves, or what gives it,
   * in place of a key just made. */
  fingerprint?: object | (() => object | Promise<object>);
  /** The body the `GET` there serves; `absent` when unset. */
  heldKey?: object;
  /** The keys `POST /api/jobs/signing/shared` names; none when unset. */
  sharedKeys?: Array<SharedSigningKey>;
  /** The files the secrets browse lists; a 404 when unset. */
  secretsFiles?: Array<string>;
  /** The body `GET /api/jobs/inputs/profile` serves. Defaults to
   * {@link ACCEPT_PROFILE}. */
  profile?: unknown;
  /** When set, `POST /api/jobs` returns a busy (409) holding this id (the slot is
   * occupied), and the id's status/events routes are served so the accept can
   * re-attach to it. `holdProbe` withholds the FIRST status GET (the liveness
   * probe) until `resolveProbe()` is called, so a test can observe the reconnecting
   * interim before the recovery view lands. */
  conflict?: ConflictingRun & { holdProbe?: boolean };
  /** The body `GET /api/jobs/:id/handoff` serves (the recurring-run hand-off); a
   * 404 when unset, so the panel renders nothing. */
  handoff?: unknown;
  /** The console's rendezvous report; a single named mount when unset. A split
   * pair here is the provisioning a split filedrop accept runs over. */
  rendezvous?: unknown;
  /** The run status the job's status route reports. A discard cancels and polls a
   * job it is told is still running, so a test whose recovery must reach the
   * DELETE promptly reports a terminal one. */
  jobStatus?: string;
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
  /** Whether the status route reports a signed receipt and a diagnostic log the
   * run asked for and the console holds. Unset, it says nothing of either. */
  receiptAndLog?: boolean;
  /** When true every `DELETE /api/jobs/job-7` is held open until
   * `releaseDeletes()`, so a test can act while a discard is still in flight. */
  holdDeletes?: boolean;
  /** The body `GET /api/jobs/webrtc` serves; none is set when unset. */
  signalingServer?: unknown;
  /** When set, `PUT /api/jobs/webrtc` is a 400 with this message; otherwise
   * it reports the invitation's server set. */
  signalingRefusal?: string;
  /** When true, the first `PUT /api/jobs/webrtc` is a 409, as when another
   * tab changed the server meanwhile; later ones set it. */
  signalingSupersededOnce?: boolean;
  /** When set, the first `POST /api/jobs` is a 400 refusal with this reason,
   * or this body; later ones create the run. */
  createRefusalOnce?: string | { reason: string; [key: string]: unknown };
  /** When set, the `POST /api/jobs` after one that created a run is a 400
   * refusal with this reason. */
  retryRefusal?: string;
  /** Answers `GET /api/jobs/config`, the read of `alcove.yaml`; a 404 when
   * unset. */
  openConfiguration?: () => Response | Promise<Response>;
  /** Which `alcove.yaml` the created run says it used. */
  ranOver?: RunConfiguration;
  /** When set, the first `POST /api/jobs` is held until `releaseCreate()`,
   * as while the console's `alcove accept` runs inside the create. */
  holdCreate?: boolean;
}

// The full same-origin job API a console server-job accept drives: a mounted
// rendezvous and work directory, the file profile, the coverage sweep, and the job
// POST plus event stream the console run reads. With `conflict` the POST returns a
// busy (409) so the accept re-attaches to the occupying exchange instead. Unmatched
// URLs fall through to the real fetch so the runner's own traffic is untouched.
// Each request is recorded with its body, so a test can read the intent a launch
// hands the console.
function stubServerJobAccept(options: AcceptStubOptions = {}): {
  captured: Array<{ url: string; method: string; body?: BodyInit | null }>;
  emitEvent: (event: object) => void;
  closeEvents: () => void;
  hasEventStream: () => boolean;
  resolveProbe: () => void;
  releaseDeletes: () => void;
  releaseCreate: () => void;
} {
  const captured: Array<{
    url: string;
    method: string;
    body?: BodyInit | null;
  }> = [];
  const realFetch = window.fetch.bind(window);
  const encoder = new TextEncoder();
  let sse: ReadableStreamDefaultController<Uint8Array> | undefined;
  // The gate the held liveness probe (conflict.holdProbe) awaits; the first status
  // GET blocks on it, later ones resolve at once.
  let releaseProbe: (() => void) | undefined;
  const probeGate = new Promise<void>((resolve) => {
    releaseProbe = resolve;
  });
  let firstProbeHeld = false;
  let signalingSupersededPending = options.signalingSupersededOnce === true;
  let createRefusalPending = options.createRefusalOnce;
  let runCreated = false;
  let releaseCreateGate: (() => void) | undefined;
  const createGate = new Promise<void>((resolve) => {
    releaseCreateGate = resolve;
  });
  let createHeld = options.holdCreate === true;
  let releaseDeletes: (() => void) | undefined;
  const deleteGate = new Promise<void>((resolve) => {
    releaseDeletes = resolve;
  });
  const jsonResponse = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  const eventStream = () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          sse = controller;
        },
      }),
      { status: 200, headers: { "Content-Type": "text/event-stream" } },
    );
  vi.stubGlobal(
    "fetch",
    (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (!url.startsWith("/api/jobs")) return realFetch(input, init);
      // The accept page's review of its invitation, answered uncaptured.
      if (isInvitationReviewUrl(url)) {
        const kept = options.keptConfiguration;
        const reviewed = async () => {
          const answer = await invitationReviewAnswer(url, init?.body);
          return kept === undefined
            ? answer
            : jsonResponse({
                ...((await answer.json()) as object),
                keptConfiguration: kept(),
              });
        };
        return url === INVITATION_HELD_URL && options.heldReview !== undefined
          ? options.heldReview(reviewed)
          : reviewed();
      }
      captured.push({ url, method: init?.method ?? "GET", body: init?.body });
      if (
        url.startsWith("/api/jobs/mounts/secrets/entries") &&
        options.secretsFiles !== undefined
      )
        return Promise.resolve(
          jsonResponse({
            configured: true,
            readable: true,
            entries: options.secretsFiles.map((file) => ({
              name: file,
              kind: "file",
            })),
          }),
        );
      if (url === "/api/jobs/rendezvous")
        return Promise.resolve(
          jsonResponse(
            options.rendezvous ?? {
              configured: true,
              locator: "rendezvous-folder",
            },
          ),
        );
      if (url === "/api/jobs/inputs")
        return Promise.resolve(
          jsonResponse({ configured: true, files: [ACCEPT_FILE] }),
        );
      if (url.startsWith("/api/jobs/inputs/profile"))
        return Promise.resolve(jsonResponse(options.profile ?? ACCEPT_PROFILE));
      if (url === "/api/jobs/inputs/coverage")
        return Promise.resolve(jsonResponse({ rates: [] }));
      if (
        url === "/api/jobs/config/values" &&
        options.keptSettings !== undefined
      )
        return Promise.resolve(
          jsonResponse({
            present: true,
            settings: options.keptSettings,
          }),
        );
      if (
        url === "/api/jobs/signing/fingerprint" &&
        (init?.method ?? "GET") === "GET"
      )
        return Promise.resolve(
          jsonResponse(options.heldKey ?? { status: "absent" }),
        );
      if (url === "/api/jobs/signing/shared")
        return Promise.resolve(
          jsonResponse({ sharedKeys: options.sharedKeys ?? [] }),
        );
      if (url === "/api/jobs/signing/fingerprint")
        return Promise.resolve(
          typeof options.fingerprint === "function"
            ? (options.fingerprint as () => object | Promise<object>)()
            : options.fingerprint,
        ).then((body) =>
          jsonResponse(
            body ?? {
              status: "ok",
              fingerprint: OWN_FINGERPRINT,
              created: true,
              identityFileName: ".alcove-signing-identity.json",
              boundIdentity: "Sam Alvarez",
            },
          ),
        );
      if (url === "/api/jobs/webrtc") {
        if ((init?.method ?? "GET") === "GET")
          return Promise.resolve(
            jsonResponse(options.signalingServer ?? { configured: false }),
          );
        if (signalingSupersededPending) {
          signalingSupersededPending = false;
          return Promise.resolve(jsonResponse({}, 409));
        }
        return Promise.resolve(
          options.signalingRefusal !== undefined
            ? jsonResponse({ error: options.signalingRefusal }, 400)
            : jsonResponse({
                configured: true,
                host: "127.0.0.1",
                port: 3000,
                path: "/api/",
                secure: true,
                warnings: [],
              }),
        );
      }
      if (
        url === "/api/jobs/config" &&
        (init?.method ?? "GET") === "GET" &&
        options.openConfiguration !== undefined
      )
        return Promise.resolve(options.openConfiguration());
      if (
        url === "/api/jobs/config" &&
        init?.method === "POST" &&
        options.openConfiguration !== undefined
      )
        return Promise.resolve(
          jsonResponse({ written: true, unchanged: true }),
        );
      if (url === "/api/jobs") {
        if (options.retryRefusal !== undefined && runCreated)
          return Promise.resolve(
            jsonResponse({ reason: options.retryRefusal }, 400),
          );
        runCreated = true;
        if (createRefusalPending !== undefined) {
          const refusal = createRefusalPending;
          createRefusalPending = undefined;
          return Promise.resolve(
            jsonResponse(
              typeof refusal === "string" ? { reason: refusal } : refusal,
              400,
            ),
          );
        }
        if (createHeld) {
          createHeld = false;
          return createGate.then(() =>
            jsonResponse({ id: "job-7", ...options.ranOver }, 201),
          );
        }
        return Promise.resolve(
          conflictHeld(options.conflict, captured)
            ? jsonResponse({ id: options.conflict.jobId }, 409)
            : jsonResponse({ id: "job-7", ...options.ranOver }, 201),
        );
      }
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
          return Promise.resolve(eventStream());
        if (url === `/api/jobs/${cid}`) {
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
        return Promise.resolve(eventStream());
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
            ...(options.receiptAndLog === true
              ? {
                  receiptRequested: true,
                  receiptAvailable: true,
                  logRequested: true,
                  logAvailable: true,
                }
              : {}),
          }),
        );
      }
      if (url === "/api/jobs/job-7/cancel")
        return Promise.resolve(new Response(null, { status: 200 }));
      return Promise.resolve(new Response(null, { status: 404 }));
    },
  );
  return {
    captured,
    emitEvent: (event) =>
      sse?.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)),
    closeEvents: () => sse?.close(),
    hasEventStream: () => sse !== undefined,
    resolveProbe: () => releaseProbe?.(),
    releaseDeletes: () => releaseDeletes?.(),
    releaseCreate: () => releaseCreateGate?.(),
  };
}

// From an already-mounted acceptor screen with a rendezvous mount: consent to the
// terms, then select the mounted file, landing on the confirm-columns
// step that holds the launch action.
async function reachAcceptColumns() {
  await page
    .getByRole("button", { name: "Continue: consent & your file" })
    .click();
  await userEvent.fill(page.getByLabelText("Your name"), "Sam Alvarez");
  await page.getByRole("checkbox").click();
  await page.getByRole("button", { name: "Select cohort.csv" }).click();
  await page.getByRole("button", { name: "Accept and continue" }).click();
  await expect
    .element(page.getByRole("heading", { name: "Confirm your columns" }))
    .toBeInTheDocument();
}

// The same walk, through the launch: "Start exchange" fires the console job
// create.
async function reachAcceptStart() {
  await reachAcceptColumns();
  await page.getByRole("button", { name: "Start exchange" }).click();
}

describe("console acceptor sanitized-header notice", () => {
  test("names the header positions the console's parse stripped", async () => {
    // The console reads the file on the server, so the positions ride the
    // profile the file step commits; the confirm-columns step states them, where
    // the names are read and marked. Positions only -- echoing the header would
    // put the removed characters back into the notice.
    stubServerJobAccept({
      profile: { ...ACCEPT_PROFILE, sanitizedColumnPositions: [2] },
    });
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptColumns();

    await expect
      .element(
        page.getByText(
          "An invisible control character was removed from a column name",
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Column 2", { exact: false }))
      .toBeInTheDocument();
    // A notice, not a refusal: the launch is still offered.
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeEnabled();
  });
});

describe("console acceptor unnamed-column refusal", () => {
  test("a header the strip emptied is refused by that cause, notice beside it", async () => {
    // The committed profile is the body the console's own parse returns for a
    // header whose middle column is only direction characters
    // (unnamedColumnProfiles). The file step refuses it and never reaches the
    // confirm-columns step, so the notice for what the read changed is stated
    // beside the refusal, which names the removal rather than a trailing comma.
    stubServerJobAccept({
      profile: { ...ACCEPT_PROFILE, ...CONTROLS_ONLY_HEADER_PROFILE },
    });
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await page
      .getByRole("button", { name: "Continue: consent & your file" })
      .click();
    await userEvent.fill(page.getByLabelText("Your name"), "Sam Alvarez");
    await page.getByRole("checkbox").click();
    await page.getByRole("button", { name: "Select cohort.csv" }).click();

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

// The console signs with the CLI's identity file, through the receipts card the
// run it conducts composes, and its browser does no exchange work.
describe("console acceptor browser signing identity", () => {
  test("the confirm-columns step offers the receipts card and no browser identity", async () => {
    stubServerJobAccept();
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptColumns();

    await expect
      .element(
        page.getByRole("button", { name: /^Receipts and record keeping/ }),
      )
      .toBeInTheDocument();
    for (const control of [
      page.getByRole("button", { name: /^Signed receipt/ }),
      page.getByRole("checkbox", { name: "Sign a receipt" }),
      page.getByRole("button", { name: "Load a signing key from a file" }),
    ])
      expect(control.query()).toBeNull();
  });
});

describe("console acceptor signed receipt where the shared folder holds the working folder", () => {
  /** Accept `endpoint`, then choose the signed receipt on the columns step.
   * `hasOwnSharedFolder` is whether that shared folder was mounted, rather than
   * the working folder standing in for one. */
  async function chooseSignedReceipt(
    endpoint: ConnectionEndpoint,
    hasOwnSharedFolder = false,
  ) {
    const api = stubServerJobAccept({
      rendezvous: {
        configured: true,
        locator: "work",
        folderName: "work",
        sharesDataRoot: true,
        sharesDataRootUncertain: false,
        hasOwnSharedFolder,
      },
    });
    window.location.hash = await encodeToken(endpoint);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptColumns();
    await openDisclosure(/Receipts and record keeping/);
    await userEvent.selectOptions(
      page.getByLabelText("What this exchange produces"),
      "certificate",
    );
    return () =>
      api.captured.filter(({ url }) => url === "/api/jobs/signing/fingerprint");
  }

  test.each([
    { channel: "sftp", endpoint: SFTP_ENDPOINT },
    { channel: "webrtc", endpoint: WEBRTC_ENDPOINT },
  ])(
    "over $channel with no shared folder mounted the choice makes the key, with no warning",
    async ({ endpoint }) => {
      const keyRequests = await chooseSignedReceipt(endpoint);

      await expect
        .element(page.getByLabelText("Your signing key fingerprint"))
        .toBeInTheDocument();
      expect(keyRequests()).toHaveLength(1);
      expect(page.getByText("Before you start this run").query()).toBeNull();
    },
  );

  test.each([
    {
      run: "filedrop",
      endpoint: FILEDROP_ENDPOINT,
      mounted: false,
      sharedBy: "exchange" as const,
    },
    {
      run: "sftp, shared folder mounted",
      endpoint: SFTP_ENDPOINT,
      mounted: true,
      sharedBy: "console" as const,
    },
    {
      run: "webrtc, shared folder mounted",
      endpoint: WEBRTC_ENDPOINT,
      mounted: true,
      sharedBy: "console" as const,
    },
  ])(
    "over $run, the choice warns, and only the button makes the key",
    async ({ endpoint, mounted, sharedBy }) => {
      const keyRequests = await chooseSignedReceipt(endpoint, mounted);

      await expect
        .element(
          page.getByText(
            sharedKeyFolderAdvisory(sharedBy, { onWindows: false }),
          ),
        )
        .toBeInTheDocument();
      await flushPendingUpdates();
      expect(keyRequests()).toEqual([]);

      await page
        .getByRole("button", { name: "Create or show my fingerprint" })
        .click();
      await expect
        .element(page.getByLabelText("Your signing key fingerprint"))
        .toBeInTheDocument();
      expect(keyRequests()).toHaveLength(1);
    },
  );
});

describe("console acceptor of an invitation from a partner who signs", () => {
  const PARTNER_FINGERPRINT = `${"P".repeat(42)}A`;
  /** A working folder apart from the console's shared folder. */
  const APART = {
    configured: true,
    locator: "rendezvous-folder",
    sharesDataRoot: false,
    hasOwnSharedFolder: true,
  };

  const yes = () =>
    page.getByRole("checkbox", { name: "Turn on signed receipts" });
  const next = () =>
    page.getByRole("button", { name: "Continue: consent & your file" });
  const start = () => page.getByRole("button", { name: "Start exchange" });

  async function openInvitation(
    options: AcceptStubOptions = {},
    endpoint: ConnectionEndpoint = WEBRTC_ENDPOINT,
  ) {
    const api = stubServerJobAccept({ rendezvous: APART, ...options });
    window.location.hash = await encodeToken(endpoint, PARTNER_FINGERPRINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await expect.element(next()).toBeInTheDocument();
    const requestsTo = (path: string) =>
      api.captured.filter(
        ({ url, method }) => url === path && method === "POST",
      );
    return {
      keyRequests: () => requestsTo("/api/jobs/signing/fingerprint"),
      creates: () => requestsTo("/api/jobs"),
    };
  }

  test.each([
    { shares: "apart from the shared folder", inShared: false },
    { shares: "in the shared folder", inShared: true },
  ])(
    "a key already there, $shares, is named with no tick, and the run signs with it",
    async ({ inShared }) => {
      const { keyRequests, creates } = await openInvitation(
        {
          heldKey: {
            status: "ok",
            fingerprint: OWN_FINGERPRINT,
            boundIdentity: "Sam Alvarez",
          },
          rendezvous: {
            ...APART,
            sharesDataRoot: inShared,
            sharesDataRootUncertain: false,
          },
        },
        inShared ? FILEDROP_ENDPOINT : WEBRTC_ENDPOINT,
      );
      await expect.element(page.getByText(PARTNER_SIGNS)).toBeInTheDocument();
      await expect.element(page.getByText(OWN_FINGERPRINT)).toBeInTheDocument();
      await expect
        .element(page.getByText('Signs as "Sam Alvarez"', { exact: false }))
        .toBeInTheDocument();
      expect(
        page.getByText("could read the key", { exact: false }).elements(),
      ).toHaveLength(inShared ? 1 : 0);
      expect(yes().query()).toBeNull();
      await expect.element(next()).toBeEnabled();

      await reachAcceptColumns();
      await expect.element(start()).toBeEnabled();
      expect(keyRequests()).toEqual([]);
      await start().click();
      await expect.poll(() => creates()).toHaveLength(1);
      expect(JSON.parse(String(creates()[0].body))).toMatchObject({
        signing: { mode: "certificate" },
      });
    },
  );

  const PICKED_KEY = "alcove-signing-identity.json";
  const PICKED_FINGERPRINT = "C".repeat(42) + "A";
  const PICKED_LINE =
    "You sign with the signing key file you picked in the settings on the " +
    "last step.";
  const PICKED_ANSWER = {
    status: "ok",
    fingerprint: PICKED_FINGERPRINT,
    created: false,
    identityFileName: PICKED_KEY,
    boundIdentity: "Sam Alvarez",
  };
  const DEFAULT_KEY = {
    status: "ok",
    fingerprint: OWN_FINGERPRINT,
    boundIdentity: "Sam Alvarez",
  };

  /** Pick the key file in the open receipts settings. */
  async function pickKeyFile() {
    await page
      .getByRole("button", { name: "Choose a file from the secrets folder" })
      .click();
    await page.getByRole("button", { name: `Use ${PICKED_KEY}` }).click();
  }

  /** Over a default key, go to the last step and pick another file there. */
  async function pickAnotherKey() {
    await reachAcceptColumns();
    await openDisclosure(/Receipts and record keeping/);
    await pickKeyFile();
  }

  async function backToReview() {
    const landed = new Promise<void>((resolve) => {
      window.addEventListener("popstate", () => resolve(), { once: true });
    });
    window.history.go(-2);
    await landed;
    await expect.element(next()).toBeInTheDocument();
  }

  test("a picked key still signs after the receipt is turned off and Continue turns it on", async () => {
    let answer: (() => void) | undefined;
    const answered = new Promise<object>((resolve) => {
      answer = () => resolve(PICKED_ANSWER);
    });
    const { keyRequests, creates } = await openInvitation({
      heldKey: DEFAULT_KEY,
      secretsFiles: [PICKED_KEY],
      fingerprint: () => answered,
    });
    await pickAnotherKey();
    await userEvent.selectOptions(
      page.getByLabelText("What this exchange produces"),
      "none",
    );
    await backToReview();
    await expect.element(page.getByText(PICKED_LINE)).toBeInTheDocument();
    expect(pageText()).not.toContain(OWN_FINGERPRINT);

    await next().click();
    await page.getByRole("button", { name: "Accept and continue" }).click();
    await expect.poll(() => keyRequests()).toHaveLength(1);
    expect(JSON.parse(String(keyRequests()[0].body))).toMatchObject({
      identityLocation: { mount: "secrets", subPath: [PICKED_KEY] },
    });
    expect(pageText()).not.toContain(OWN_FINGERPRINT);
    answer?.();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toHaveTextContent(PICKED_FINGERPRINT);

    await start().click();
    await expect.poll(() => creates()).toHaveLength(1);
    expect(JSON.parse(String(creates()[0].body))).toMatchObject({
      signing: {
        mode: "certificate",
        identityLocation: { mount: "secrets", subPath: [PICKED_KEY] },
      },
    });
  });

  test("the review names a picked key in place of the default one", async () => {
    await openInvitation(
      {
        heldKey: DEFAULT_KEY,
        secretsFiles: [PICKED_KEY],
        fingerprint: PICKED_ANSWER,
        rendezvous: {
          ...APART,
          sharesDataRoot: true,
          sharesDataRootUncertain: false,
        },
      },
      FILEDROP_ENDPOINT,
    );
    await pickAnotherKey();
    await page.getByRole("button", { name: "Show my fingerprint" }).click();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toHaveTextContent(PICKED_FINGERPRINT);
    await backToReview();

    await expect.element(page.getByText(PICKED_LINE)).toBeInTheDocument();
    await expect
      .element(page.getByText(PICKED_FINGERPRINT))
      .toBeInTheDocument();
    expect(pageText()).not.toContain(OWN_FINGERPRINT);
    expect(pageText()).not.toContain("could read the key");
  });

  test("Continue past a named default key asks for none, signing already on", async () => {
    const { keyRequests } = await openInvitation({
      heldKey: DEFAULT_KEY,
      secretsFiles: [PICKED_KEY],
    });
    await pickAnotherKey();
    await page.getByRole("button", { name: "Use your folder" }).click();
    await backToReview();
    await next().click();
    await page.getByRole("button", { name: "Accept and continue" }).click();

    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toHaveTextContent(OWN_FINGERPRINT);
    await flushPendingUpdates();
    expect(keyRequests()).toEqual([]);
  });

  test.each(["left on", "turned off"])(
    "with no default key and signing %s, the review names a picked one",
    async (signing) => {
      const { keyRequests, creates } = await openInvitation({
        secretsFiles: [PICKED_KEY],
        fingerprint: PICKED_ANSWER,
      });
      await yes().click();
      // With no key yet, the receipts settings arrive open.
      await reachAcceptColumns();
      await pickKeyFile();
      await page.getByRole("button", { name: "Show my fingerprint" }).click();
      await expect
        .element(page.getByLabelText("Your signing key fingerprint"))
        .toHaveTextContent(PICKED_FINGERPRINT);
      if (signing === "turned off")
        await userEvent.selectOptions(
          page.getByLabelText("What this exchange produces"),
          "none",
        );
      await backToReview();

      await expect.element(page.getByText(PICKED_LINE)).toBeInTheDocument();
      expect(pageText()).not.toContain("one is made");
      expect(yes().query()).toBeNull();
      await expect.element(next()).toBeEnabled();

      await next().click();
      await page.getByRole("button", { name: "Accept and continue" }).click();
      await expect.element(start()).toBeEnabled();
      await start().click();
      await expect.poll(() => creates()).toHaveLength(1);
      expect(JSON.parse(String(creates()[0].body))).toMatchObject({
        signing: {
          mode: "certificate",
          identityLocation: { mount: "secrets", subPath: [PICKED_KEY] },
        },
      });
      // Only the request before the pick could make a key.
      expect(
        keyRequests()
          .slice(1)
          .every(({ body }) => String(body).includes("identityLocation")),
      ).toBe(true);
    },
  );

  test.each(["absent", "unreadable"])(
    "with the key %s, yes gives a run that signs",
    async (status) => {
      const { keyRequests, creates } = await openInvitation({
        heldKey: { status },
        fingerprint: {
          status: "ok",
          fingerprint: OWN_FINGERPRINT,
          created: true,
          identityFileName: ".alcove-signing-identity.json",
          boundIdentity: "Sam Alvarez",
        },
      });
      await expect.element(page.getByText(PARTNER_SIGNS)).toBeInTheDocument();
      await expect
        .element(
          page.getByText("copy it there before you accept", { exact: false }),
        )
        .toBeInTheDocument();
      await yes().click();
      expect(keyRequests()).toEqual([]);

      await reachAcceptColumns();
      await expect
        .element(page.getByLabelText("Your signing key fingerprint"))
        .toHaveTextContent(OWN_FINGERPRINT);
      expect(keyRequests()).toHaveLength(1);
      expect(JSON.parse(String(keyRequests()[0].body))).toEqual({
        identity: "Sam Alvarez",
      });

      await start().click();
      await expect.poll(() => creates()).toHaveLength(1);
      expect(JSON.parse(String(creates()[0].body))).toMatchObject({
        signing: { mode: "certificate" },
      });
    },
  );

  test("no holds the accept at the review, with nothing asked of the console", async () => {
    const { keyRequests, creates } = await openInvitation();
    await expect.element(next()).toBeDisabled();
    await expect
      .element(page.getByText(OFFER_NOT_TAKEN_TEXT))
      .toBeInTheDocument();
    expect(keyRequests()).toEqual([]);
    expect(creates()).toEqual([]);
  });

  test("while the console makes the signing key, Start and its handler start nothing", async () => {
    let answer: (() => void) | undefined;
    const answered = new Promise<object>((resolve) => {
      answer = () => resolve({ ...DEFAULT_KEY, created: true });
    });
    const { keyRequests, creates } = await openInvitation({
      fingerprint: () => answered,
    });
    await yes().click();
    await reachAcceptColumns();
    await expect.poll(() => keyRequests()).toHaveLength(1);
    await expect
      .element(page.getByTestId("launch-blocked-reason"))
      .toHaveTextContent(MAKING_SIGNING_KEY);
    await expect.element(start()).toBeDisabled();
    runClickHandler(start());
    await flushPendingUpdates();
    await expect.element(start()).toBeInTheDocument();
    expect(creates()).toEqual([]);

    answer?.();
    await expect.element(start()).toBeEnabled();
    runClickHandler(start());
    await expect.poll(() => creates()).toHaveLength(1);
  });

  test("turning the receipt off again holds Start", async () => {
    await openInvitation();
    await yes().click();
    await reachAcceptColumns();
    await expect.element(start()).toBeEnabled();
    await userEvent.selectOptions(
      page.getByLabelText("What this exchange produces"),
      "none",
    );
    await expect.element(start()).toBeDisabled();
    await expect
      .element(page.getByTestId("launch-blocked-reason"))
      .toHaveTextContent(PARTNER_SIGNS_RECEIPT_OFF_PROBLEM);
  });

  test("where the shared folder holds the working folder, yes makes no key and only the button does", async () => {
    const { keyRequests } = await openInvitation(
      {
        rendezvous: {
          ...APART,
          sharesDataRoot: true,
          sharesDataRootUncertain: false,
        },
      },
      FILEDROP_ENDPOINT,
    );
    expect(
      page.getByText("copy it there", { exact: false }).query(),
    ).toBeNull();
    await yes().click();
    await reachAcceptColumns();
    await expect
      .element(
        page.getByText(
          sharedKeyFolderAdvisory("exchange", { onWindows: false }),
        ),
      )
      .toBeInTheDocument();
    await flushPendingUpdates();
    expect(keyRequests()).toEqual([]);
    await expect.element(start()).toBeDisabled();

    await page
      .getByRole("button", { name: "Create or show my fingerprint" })
      .click();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toBeInTheDocument();
    expect(keyRequests()).toHaveLength(1);
  });

  describe("over a kept alcove.yaml", () => {
    const KEPT: ReviewedKeptConfiguration = {
      secret: "stored",
      partnerPinWritten: PARTNER_FINGERPRINT,
      keptSettings: [],
      signing: { mode: "none" },
    };
    const NAMED: Array<ConfigShowSetting> = [
      {
        key: "linkage_terms.identity",
        source: "file",
        value: "Harbor Clinic",
      },
    ];
    const KEY_FILE = "/data/.alcove-signing-identity.json";
    const SIGNED_LINE = "a signed receipt both parties and an auditor";
    const turnOn = () =>
      page.getByRole("button", { name: "Turn on signed receipts" });
    const checkAgain = () => page.getByRole("button", { name: "Check again" });
    const says = (text: string) =>
      expect
        .element(page.getByText(text, { exact: false }).first())
        .toBeInTheDocument();
    const saysNothingOf = (text: string) =>
      expect(page.getByText(text, { exact: false }).query()).toBeNull();

    /** A working folder whose alcove.yaml does not sign, as the console's CLI
     * finds it at each review: `signing` and the key are what the test, or the
     * page's own request for a key, make them. */
    function workingFolder() {
      const folder = {
        mode: "none" as "none" | "certificate",
        key: false,
        reviews: 0,
      };
      return {
        folder,
        options: {
          keptSettings: NAMED,
          keptConfiguration: (): ReviewedKeptConfiguration => ({
            ...KEPT,
            signing: { mode: folder.mode },
            ...(folder.key && folder.mode === "none"
              ? {
                  setsCertificateSigning: {
                    identityFile: KEY_FILE,
                    fingerprint: OWN_FINGERPRINT,
                  },
                }
              : {}),
          }),
          fingerprint: () => {
            folder.key = true;
            return {
              status: "ok",
              fingerprint: OWN_FINGERPRINT,
              created: true,
              identityFileName: ".alcove-signing-identity.json",
              boundIdentity: "Harbor Clinic",
            };
          },
          heldReview: (answer: () => Promise<Response>) => {
            folder.reviews += 1;
            return answer();
          },
        } satisfies AcceptStubOptions,
      };
    }

    /** Open the accept page as the start page opens it, or a reload of the
     * page does: on the invitation the console holds. */
    async function openHeld(fragment: string) {
      app.unmount();
      window.location.hash = fragment;
      app.render(createElement(ConsoleAcceptorScreen));
      await expect.element(next()).toBeInTheDocument();
    }

    /** The fragment of an invitation the start page had reviewed. */
    async function heldFragment(): Promise<string> {
      const encoded = await encodeToken(WEBRTC_ENDPOINT, PARTNER_FINGERPRINT);
      const token = await decodeInvitation(encoded);
      return heldInvitationFragment(
        heldInvitationAnswer(token).invitationReference,
      );
    }

    test("says the exchange takes the invitation into that file, and names the file's own allowed relays", async () => {
      stubServerJobAccept({ rendezvous: APART, keptConfiguration: () => KEPT });
      await openHeld(
        await encodeToken({
          ...WEBRTC_ENDPOINT,
          relay: { turn: ["turn:relay.example.org:3478"] },
        }),
      );
      await says(
        "the console takes this invitation into the alcove.yaml in your " +
          "working folder, as alcove accept does, and runs alcove exchange on it.",
      );
      await says(
        "unless the allowed relays in your alcove.yaml leave out its TURN servers.",
      );
      saysNothingOf("It does not start if either file is already there");
      saysNothingOf("Allowed relays below");
    });

    test("names the file's own relay as the one the run uses, not the invitation's", async () => {
      stubServerJobAccept({
        rendezvous: APART,
        keptConfiguration: () => ({
          ...KEPT,
          runRelays: [
            {
              kind: "turn",
              namedBy: "configuration",
              url: "turn:relay.own.example:3478",
            },
          ],
        }),
        keptSettings: NAMED,
      });
      await openHeld(
        await encodeToken({
          ...WEBRTC_ENDPOINT,
          relay: { turn: ["turn:relay.example.org:3478"] },
        }),
      );
      const shown = () =>
        page.getByRole("group", { name: "How this console connects" }).element()
          .textContent;
      await expect
        .poll(shown)
        .toContain(
          "The run uses the TURN server in your alcove.yaml, " +
            "turn:relay.own.example:3478, not your partner's. Your partner's " +
            "computer may still use another relay.",
        );
      expect(shown()).not.toContain("the relay your partner named");
    });

    test("warns where that file keeps another coordination server than the invitation's", async () => {
      const own = "own.example.org:9000/peers";
      stubServerJobAccept({
        rendezvous: APART,
        keptConfiguration: () => ({
          ...KEPT,
          keptSettings: [
            {
              setting: "coordinationServer",
              invitation: "127.0.0.1:3000/api/",
              kept: own,
            },
          ],
        }),
      });
      await openHeld(await encodeToken(WEBRTC_ENDPOINT));
      const shown = () =>
        page.getByRole("group", { name: "How this console connects" }).element()
          .textContent;
      await expect
        .poll(shown)
        .toContain(
          `This console connects through ${own}, not through the one the ` +
            "invitation names, wss://127.0.0.1:3000/api/.",
        );
      expect(shown()).toContain(
        "Your alcove.yaml names another coordination server",
      );
      expect(shown()).toContain(
        "change the coordination server in your alcove.yaml, then open this " +
          "invitation again.",
      );
      expect(shown()).not.toContain("ws://");
      expect(shown()).toContain(
        "sets this console's coordination server to the one the invitation " +
          "names, replacing",
      );
    });

    test("with no key the accept stays shut, after a reload too", async () => {
      const { folder, options } = workingFolder();
      stubServerJobAccept({ rendezvous: APART, ...options });
      const fragment = await heldFragment();
      for (let load = 1; load <= 2; load += 1) {
        await openHeld(fragment);
        await expect.element(turnOn()).toBeInTheDocument();
        await expect.element(next()).toBeDisabled();
        await says("Receipts: none, only the ordinary unsigned record.");
        expect(folder.reviews).toBe(load);
      }
    });

    test("a key another open exchange would share is not made, and that exchange is named", async () => {
      const { options } = workingFolder();
      stubServerJobAccept({
        rendezvous: APART,
        ...options,
        fingerprint: { status: "openExchange" },
      });
      await openHeld(await heldFragment());
      await turnOn().click();
      await says(
        "Another exchange is still open on this console, and it shares the " +
          "folder the key goes in with your partner, who could read the key " +
          "and sign as you. Wait for that exchange to finish and discard it, " +
          "then open this invitation again.",
      );
      saysNothingOf("signing.mode=certificate");
      await expect.element(next()).toBeDisabled();
    });

    test("after the printed command and a reload, the accept goes on", async () => {
      const { folder, options } = workingFolder();
      stubServerJobAccept({
        rendezvous: APART,
        ...options,
        fingerprint: { status: "refused" },
      });
      const fragment = await heldFragment();
      await openHeld(fragment);
      await turnOn().click();
      await says("signing.mode=certificate");
      await expect.element(next()).toBeDisabled();

      folder.mode = "certificate";
      folder.key = true;
      await openHeld(fragment);
      await expect.element(next()).toBeEnabled();
      await says(SIGNED_LINE);
      saysNothingOf("Turn on signed receipts");
    });

    test.each([
      { from: "the start page", link: false },
      { from: "an invitation link", link: true },
    ])(
      "opened from $from, the button makes the key for the name the file states, and the accept goes on, after a reload too",
      async ({ link }) => {
        const { folder, options } = workingFolder();
        const api = stubServerJobAccept({ rendezvous: APART, ...options });
        const fragment = link
          ? await encodeToken(WEBRTC_ENDPOINT, PARTNER_FINGERPRINT)
          : await heldFragment();
        await openHeld(fragment);
        await expect.element(next()).toBeDisabled();
        const asked = folder.reviews;
        await turnOn().click();
        await says(OWN_FINGERPRINT);
        await expect.element(next()).toBeEnabled();
        expect(folder.reviews).toBe(asked + 1);
        expect(
          api.captured
            .filter(({ url }) => url === "/api/jobs/signing/fingerprint")
            .map(({ body }) => JSON.parse(String(body)) as unknown),
        ).toEqual([{ identity: "Harbor Clinic" }]);
        saysNothingOf("You have no signing key");
        saysNothingOf("Receipts: none");
        await says(KEY_FILE);
        await says(SIGNED_LINE);

        await openHeld(fragment);
        await expect.element(next()).toBeEnabled();
        await says(KEY_FILE);
        await says(SIGNED_LINE);
      },
    );

    test("over a file that exchanges over a shared folder, the button is beside the line to check the folder, and makes the key", async () => {
      const { folder, options } = workingFolder();
      stubServerJobAccept({
        rendezvous: APART,
        ...options,
        keptSettings: [
          { key: "connection.channel", source: "file", value: "filedrop" },
          ...NAMED,
        ],
      });
      await openHeld(await encodeToken(FILEDROP_ENDPOINT, PARTNER_FINGERPRINT));
      await says("Check first that this is not a folder you share");
      await expect.element(turnOn()).toBeInTheDocument();
      saysNothingOf("signing.mode=certificate");
      expect(folder.key).toBe(false);

      await turnOn().click();
      await says(OWN_FINGERPRINT);
      await says("Accepting turns signed receipts on in your alcove.yaml.");
      expect(folder.key).toBe(true);
    });

    test("says so and waits while the new review runs, and where it does not complete", async () => {
      const { options } = workingFolder();
      const answers: Array<(response?: Response) => void> = [];
      stubServerJobAccept({
        rendezvous: APART,
        ...options,
        heldReview: (answer) =>
          new Promise((resolve) => {
            answers.push((response) =>
              resolve(response === undefined ? answer() : response),
            );
          }),
      });
      await openHeld(await encodeToken(WEBRTC_ENDPOINT, PARTNER_FINGERPRINT));
      await turnOn().click();
      await says("The console is checking your alcove.yaml again.");
      await says("Receipts: not checked since your signing key was made.");
      await expect.element(next()).toBeDisabled();

      answers[0](new Response(null, { status: 500 }));
      await says("the console could not check your alcove.yaml again");
      await says("Receipts: not checked since your signing key was made.");
      await expect.element(next()).toBeDisabled();

      await checkAgain().click();
      await expect.poll(() => answers.length).toBe(2);
      answers[1]();
      await says(OWN_FINGERPRINT);
      await expect.element(next()).toBeEnabled();
    });

    test("a late answer about an earlier invitation is dropped", async () => {
      const { options } = workingFolder();
      let answerLate: ((response: Response) => void) | undefined;
      stubServerJobAccept({
        rendezvous: APART,
        ...options,
        heldReview: () =>
          new Promise((resolve) => {
            answerLate = resolve;
          }),
      });
      await openHeld(await encodeToken(WEBRTC_ENDPOINT, PARTNER_FINGERPRINT));
      await turnOn().click();
      await expect.poll(() => answerLate).toBeDefined();

      const newer = await encodeToken(WEBRTC_ENDPOINT);
      window.location.hash = newer;
      await expect.element(next()).toBeEnabled();
      answerLate?.(
        new Response(
          JSON.stringify({
            status: "refused",
            reason: "expired",
            cliMessage: "this invitation has expired",
          }),
        ),
      );
      await flushPendingUpdates();
      await expect.element(next()).toBeEnabled();
      saysNothingOf("Cannot accept this invitation");
      expect(sessionStorage.getItem(ACCEPTED_INVITATION_STORAGE_KEY)).toBe(
        newer,
      );
    });

    test("a key made after a newer invitation is opened asks for no review and leaves the newer one kept", async () => {
      const { folder, options } = workingFolder();
      let finishKey: (() => void) | undefined;
      stubServerJobAccept({
        rendezvous: APART,
        ...options,
        fingerprint: () =>
          new Promise<object>((resolve) => {
            finishKey = () => resolve(options.fingerprint());
          }),
        heldReview: () => {
          folder.reviews += 1;
          return Promise.resolve(
            new Response(
              JSON.stringify({
                status: "refused",
                reason: "expired",
                cliMessage: "this invitation has expired",
              }),
            ),
          );
        },
      });
      await openHeld(await encodeToken(WEBRTC_ENDPOINT, PARTNER_FINGERPRINT));
      await turnOn().click();
      await expect.poll(() => finishKey).toBeDefined();

      const newer = await encodeToken(WEBRTC_ENDPOINT);
      window.location.hash = newer;
      await expect.element(next()).toBeEnabled();
      finishKey?.();
      await flushPendingUpdates();
      expect(folder.key).toBe(true);
      expect(folder.reviews).toBe(0);
      expect(sessionStorage.getItem(ACCEPTED_INVITATION_STORAGE_KEY)).toBe(
        newer,
      );
      await expect.element(next()).toBeEnabled();
    });

    test("an invitation refused by the new review shows the refusal", async () => {
      const { options } = workingFolder();
      stubServerJobAccept({
        rendezvous: APART,
        ...options,
        heldReview: () =>
          Promise.resolve(
            new Response(
              JSON.stringify({
                status: "refused",
                reason: "expired",
                cliMessage: "this invitation has expired",
              }),
            ),
          ),
      });
      await openHeld(await encodeToken(WEBRTC_ENDPOINT, PARTNER_FINGERPRINT));
      await turnOn().click();
      await says("this invitation has expired");
      expect(next().query()).toBeNull();
    });

    test("a review that did not complete keeps the invitation for a reload", async () => {
      const { options } = workingFolder();
      stubServerJobAccept({
        rendezvous: APART,
        ...options,
        heldReview: () => Promise.resolve(new Response(null, { status: 500 })),
      });
      const fragment = await heldFragment();
      window.location.hash = fragment;
      app.render(createElement(ConsoleAcceptorScreen));
      await says("The console did not check the invitation.");
      expect(sessionStorage.getItem(ACCEPTED_INVITATION_STORAGE_KEY)).toBe(
        fragment,
      );
    });

    test("a request that gives no key shows the command and still holds the accept", async () => {
      await openInvitation({
        keptConfiguration: () => KEPT,
        keptSettings: NAMED,
        fingerprint: { status: "refused" },
      });
      await turnOn().click();
      await says("signing.mode=certificate");
      await expect.element(next()).toBeDisabled();
    });

    test("names the key accepting turns signing on with, with nothing to press", async () => {
      const { keyRequests } = await openInvitation({
        keptConfiguration: () => ({
          ...KEPT,
          setsCertificateSigning: {
            identityFile: KEY_FILE,
            fingerprint: OWN_FINGERPRINT,
          },
        }),
        keptSettings: NAMED,
      });
      await expect.element(page.getByText(PARTNER_SIGNS)).toBeInTheDocument();
      await says(OWN_FINGERPRINT);
      await says(KEY_FILE);
      expect(turnOn().query()).toBeNull();
      await expect.element(next()).toBeEnabled();
      expect(keyRequests()).toEqual([]);
    });

    test("says nothing where the file signs already", async () => {
      await openInvitation({
        keptConfiguration: () => ({
          ...KEPT,
          signing: { mode: "certificate" },
        }),
        keptSettings: NAMED,
      });
      await expect.element(next()).toBeEnabled();
      expect(page.getByText(PARTNER_SIGNS).query()).toBeNull();
    });
  });
});

describe("console acceptor with a signing key in the shared folder", () => {
  test("warns beside Start, which starts the exchange with no confirmation", async () => {
    const { captured } = stubServerJobAccept({
      sharedKeys: [{ place: "workingFolder" }],
    });
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptColumns();
    await expect
      .element(page.getByText(SHARED_SIGNING_KEY_TITLE))
      .toBeInTheDocument();
    expect(
      captured
        .filter(({ url }) => url === "/api/jobs/signing/shared")
        .map(({ body }) => JSON.parse(String(body)) as unknown),
    ).toContainEqual({ sharedFolders: "console" });
    const start = page.getByRole("button", { name: "Start exchange" });
    await expect.element(start).toBeEnabled();
    await start.click();
    await vi.waitFor(() =>
      expect(
        captured.some(
          ({ url, method }) => url === "/api/jobs" && method === "POST",
        ),
      ).toBe(true),
    );
  });

  test("asks nothing for an exchange over SFTP", async () => {
    const { captured } = stubServerJobAccept({
      sharedKeys: [{ place: "workingFolder" }],
    });
    window.location.hash = await encodeToken(SFTP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptColumns();
    await flushPendingUpdates();
    expect(page.getByText(SHARED_SIGNING_KEY_TITLE).query()).toBeNull();
    expect(
      captured.filter(({ url }) => url === "/api/jobs/signing/shared"),
    ).toEqual([]);
  });
});

describe("console acceptor file-handling gate", () => {
  /** Reach the confirm-columns step of a runnable console accept and open the
   * file-handling card the console run holds. */
  async function openExchangeFiles() {
    await reachAcceptColumns();
    // The disclosure's accessible name holds its collapsed summary, so match on
    // the label rather than the whole name.
    await openDisclosure(/How files are handled/);
  }

  test("states the bilateral agreement as soon as retain mode goes on", async () => {
    stubServerJobAccept();
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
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
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeEnabled();
  });

  test("an inadmissible draft blocks the launch and says why", async () => {
    stubServerJobAccept();
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await openExchangeFiles();

    // Retain mode requires the lockless rendezvous; turning that off is a
    // combination the library refuses, reported in the card's words before the
    // run.
    await page.getByLabelText("Keep every exchange file").click();
    await userEvent.selectOptions(
      page.getByLabelText("Lockless rendezvous"),
      "off",
    );
    await expect
      .element(
        page.getByText(
          /^"Keep every exchange file" needs acknowledgement files\./,
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeDisabled();
    // The disabled button's reason is spoken, not only shown.
    await expect
      .element(
        page.getByText(
          /^Resolve the file-handling settings above before you can start\. The problem: "Keep every exchange file" needs/,
        ),
      )
      .toBeInTheDocument();

    // Restoring the implied toggle clears the problem and the gate together.
    await userEvent.selectOptions(
      page.getByLabelText("Lockless rendezvous"),
      "auto",
    );
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeEnabled();
  });

  test("a split rendezvous shows retain mode on and locked, and the run keeps every file", async () => {
    const api = stubServerJobAccept({ rendezvous: splitRendezvousBody() });
    window.location.hash = await encodeToken(SPLIT_FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptColumns();

    // The console accepts over the split mounts with --retain-files, so the
    // card states it rather than asking for it, and nothing holds the launch.
    await expect
      .element(page.getByRole("button", { name: /Keeping every file/ }))
      .toBeInTheDocument();
    await openDisclosure(/How files are handled/);
    const retain = page.getByLabelText("Keep every exchange file");
    await expect.element(retain).toBeChecked();
    await expect.element(retain).toBeDisabled();
    await expect
      .element(page.getByText(SPLIT_PAIR_RETAIN_LOCKED_REASON))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain(
      SPLIT_RENDEZVOUS_RETAIN_REQUIREMENT,
    );
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeEnabled();

    await page.getByRole("button", { name: "Start exchange" }).click();
    await vi.waitFor(() =>
      expect(
        api.captured.some(
          (request) => request.url === "/api/jobs" && request.method === "POST",
        ),
      ).toBe(true),
    );
    const create = api.captured.find(
      (request) => request.url === "/api/jobs" && request.method === "POST",
    );
    const intent = JSON.parse(String(create?.body)) as {
      options?: Record<string, unknown>;
    };
    expect(intent.options).toMatchObject({
      retainFiles: true,
      timestampInFilename: true,
      locklessRendezvous: true,
    });
  });

  test("a single-folder rendezvous keeps retain mode the operator's choice", async () => {
    stubServerJobAccept();
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await openExchangeFiles();

    const retain = page.getByLabelText("Keep every exchange file");
    await expect.element(retain).not.toBeChecked();
    await expect.element(retain).toBeEnabled();
    expect(app.container.textContent).not.toContain(
      SPLIT_PAIR_RETAIN_LOCKED_REASON,
    );
    await retain.click();
    await expect.element(retain).toBeChecked();
  });
});

describe("console acceptor server-job keep-open callout", () => {
  test("holds the callout while the console runs the accept, then clears it once the run settles", async () => {
    const api = stubServerJobAccept();
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));

    // Review -> consent: the rendezvous mount makes the filedrop accept runnable.
    await page
      .getByRole("button", { name: "Continue: consent & your file" })
      .click();
    await userEvent.fill(page.getByLabelText("Your name"), "Sam Alvarez");
    await page.getByRole("checkbox").click();
    await page.getByRole("button", { name: "Select cohort.csv" }).click();
    await page.getByRole("button", { name: "Accept and continue" }).click();

    // Confirm columns -> start: the mounted file's columns satisfy the terms, so the
    // accept launches on the console.
    await expect
      .element(page.getByRole("heading", { name: "Confirm your columns" }))
      .toBeInTheDocument();
    await page.getByRole("button", { name: "Start exchange" }).click();

    // The console is running the accept: the keep-open callout names the run the tab
    // is holding, the same copy the inviter's server-job run shows.
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange in progress");
    await expect
      .element(page.getByText(SERVER_JOB_KEEP_OPEN_BODY))
      .toBeInTheDocument();

    // Settle the run from the console's event stream; the callout drops once results
    // exist -- there is no longer a live run for the tab to hold open.
    await vi.waitFor(() => expect(api.hasEventStream()).toBe(true));
    api.emitEvent({ v: 1, type: "result", resultWritten: true });
    api.closeEvents();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange complete");
    expect(page.getByText(SERVER_JOB_KEEP_OPEN_BODY).query()).toBeNull();
  });

  test("the callout of a run saving its record says it is stopping", async () => {
    const api = stubServerJobAccept();
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptStart();
    await expect
      .element(page.getByText(SERVER_JOB_KEEP_OPEN_BODY))
      .toBeVisible();

    await vi.waitFor(() => expect(api.hasEventStream()).toBe(true));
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
  });
});

describe("console acceptor WebRTC accept before the run exists", () => {
  test("tells the operator to stay while the create is pending, and shows the keep-open copy once it returns a job", async () => {
    const api = stubServerJobAccept({ holdCreate: true });
    window.location.hash = await encodeToken(WEBRTC_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptStart();

    await expect
      .element(page.getByText(CONSOLE_ACCEPT_CHECK_BODY))
      .toBeInTheDocument();
    expect(page.getByText(SERVER_JOB_KEEP_OPEN_BODY).query()).toBeNull();

    api.releaseCreate();
    await expect
      .element(page.getByText(SERVER_JOB_KEEP_OPEN_BODY))
      .toBeInTheDocument();
    expect(page.getByText(CONSOLE_ACCEPT_CHECK_BODY).query()).toBeNull();
  });
});

describe("console acceptor re-attaches on a busy create", () => {
  const REATTACH_HANDOFF = {
    mode: "exchange",
    channel: "filedrop",
    usedKeyFile: true,
    credentialPasted: false,
    usedSigningIdentity: false,
    bindPaths: [],
    template: {
      kind: "workingFolder",
      argv: ["alcove", "exchange", "input.csv", "./"],
    },
  } satisfies JobHandoff;

  test("a 409 at accept re-attaches with recovery copy and shows completion affordances", async () => {
    expectConsole(
      "error",
      "JobApiRequestError: POST /api/jobs failed with status 409",
    );
    // The slot is occupied: the accept's create 409s holding the live occupant's id.
    const api = stubServerJobAccept({
      conflict: { jobId: "job-live", status: "running" },
      handoff: REATTACH_HANDOFF,
    });
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptStart();

    // The busy create re-attaches to the occupying exchange under recovery-style
    // copy instead of a fresh-run screen.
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

    // The resolved id was probed live and its event stream re-attached to.
    await vi.waitFor(() =>
      expect(
        api.captured.some((r) => r.url === "/api/jobs/job-live/events"),
      ).toBe(true),
    );

    // The replay's terminal result heads the surface finished (recovery copy, not
    // the fresh-run "Exchange complete" title) yet still shows the completion
    // affordances: the results summary panel AND the recurring-run hand-off.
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
    // No fresh-run success heading leaks in: the only h1 is the recovery title, and
    // the "Exchange complete" summary is the panel's text, not the page heading.
    expect(
      page
        .getByRole("heading", { level: 1, name: "Exchange complete" })
        .query(),
    ).toBeNull();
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
    const api = stubServerJobAccept({
      conflict: { jobId: "job-live", status: "failed", events },
    });
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptStart();
    return api;
  }

  const RELAYED = "RelayedTerminalError: it ended";
  test.each<{
    ends: string;
    event?: Record<string, unknown>;
    events?: ConflictingRun["events"];
    error?: string | RegExp;
  }>([
    {
      ends: "stopped",
      event: { type: "error", category: "exchange" },
      error: RELAYED,
    },
    {
      ends: "completed with its output lost",
      event: { type: "error", category: "output" },
      error: RELAYED,
    },
    { ends: "completed", event: { type: "result", resultWritten: true } },
    { ends: "lost", events: "lost", error: "TypeError: Failed to fetch" },
    { ends: "gone", events: "gone", error: /^JobApiRequestError: .*404/ },
  ])(
    "a re-attached run that ends $ends leaves this screen's own invitation kept",
    async ({ event, events, error }) => {
      if (error !== undefined) expectConsole("error", error);
      const api = await reattach(events);
      const kept = sessionStorage.getItem(ACCEPTED_INVITATION_STORAGE_KEY);
      expect(kept).not.toBeNull();
      await vi.waitFor(() =>
        expect(
          api.captured.some((r) => r.url === "/api/jobs/job-live/events"),
        ).toBe(true),
      );
      if (event !== undefined) {
        api.emitEvent({ v: 1, message: "it ended", ...event });
        api.closeEvents();
      }
      await expect
        .element(
          error === undefined
            ? page.getByText("Exchange complete", { exact: false })
            : failureBox(),
        )
        .toBeInTheDocument();
      await flushPendingUpdates();
      expect(sessionStorage.getItem(ACCEPTED_INVITATION_STORAGE_KEY)).toBe(
        kept,
      );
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
    const api = stubServerJobAccept({
      conflict: { jobId: "job-live", status: "running", holdProbe: true },
    });
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptStart();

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
    // No fresh-run keep-open callout flashes during the interim.
    expect(page.getByText(SERVER_JOB_KEEP_OPEN_BODY).query()).toBeNull();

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

// The two messages the console's rendezvous preflight raises, in order, when the
// mount is not empty. The listing names entries the PARTNER chose: the partner syncs
// its own files into the rendezvous directory, which is exactly why the accepting
// seat -- the one launching into a mount the partner has been syncing into -- has to
// see them.
const NOT_EMPTY_LEAD =
  "the rendezvous directory /mnt/rendezvous is not empty; an exchange refuses " +
  "to start on an earlier run's files. Turn on \"Clear leftover exchange " +
  'files" and re-run. Your own input and results are not what it refuses over.';
// A partner-chosen entry name holding a literal backslash and a non-ASCII code
// point, composed RAW by the console for the console sink's single escape.
const PARTNER_ENTRY = "q1\\cohorté.csv";
const PARTNER_ENTRY_ESCAPED = "q1\\\\cohort\\xe9.csv";

describe("console acceptor run warnings", () => {
  test("puts the console's preflight warnings in front of the accepting operator", async () => {
    expectConsole(
      "warn",
      /^server job warning: the rendezvous directory \/mnt\/rendezvous is not empty; an /,
      `server job warning: the rendezvous directory holds ${PARTNER_ENTRY_ESCAPED}`,
    );
    const api = stubServerJobAccept();
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptStart();

    await vi.waitFor(() => expect(api.hasEventStream()).toBe(true));
    api.emitEvent({ v: 1, type: "warning", message: NOT_EMPTY_LEAD });
    api.emitEvent({
      v: 1,
      type: "warning",
      message: `the rendezvous directory holds ${PARTNER_ENTRY}`,
    });

    // Both stand together, in arrival order: the second never displaces the first.
    await expect
      .element(page.getByText("The exchange reported warnings"))
      .toBeInTheDocument();
    await expect.element(page.getByText(NOT_EMPTY_LEAD)).toBeInTheDocument();

    // The partner's entry name reaches the operator escaped EXACTLY ONCE -- the sink
    // escapes, the shared renderer does not. A second pass would double the
    // backslash, so the doubled form is what pins the single pass.
    await expect
      .element(
        page.getByText(
          `the rendezvous directory holds ${PARTNER_ENTRY_ESCAPED}`,
        ),
      )
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain(PARTNER_ENTRY);
    expect(app.container.textContent).not.toContain("q1\\\\\\\\cohort");

    // A warning is not a terminal: it survives the run finishing, so it cannot be
    // scrolled away by the completion panel arriving over it.
    api.emitEvent({ v: 1, type: "result", resultWritten: true });
    api.closeEvents();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange complete");
    await expect.element(page.getByText(NOT_EMPTY_LEAD)).toBeInTheDocument();
  });

  test("lists a record written after the result with the downloads", async () => {
    const api = stubServerJobAccept({
      jobStatus: "completed",
      record: { createdAt: "2026-07-08T14:32:00.000Z", outcome: "completed" },
    });
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptStart();
    await vi.waitFor(() => expect(api.hasEventStream()).toBe(true));
    // The frame names no record: the console had not written it yet.
    api.emitEvent({
      v: 1,
      type: "result",
      resultWritten: true,
      matchedRows: 0,
    });
    api.closeEvents();

    await expect
      .element(
        page.getByRole("link", {
          name: new RegExp(`^${RECORD_DOWNLOAD_LABEL}`),
        }),
      )
      .toBeInTheDocument();
    const downloads = [
      ...document.querySelectorAll<HTMLAnchorElement>("a[download]"),
    ].map((link) => link.getAttribute("aria-label")?.split(/[:(]/)[0].trim());
    expect(downloads).toEqual([
      "Download result",
      RECORD_DOWNLOAD_LABEL,
      "Download verification keys",
    ]);
    expect(page.getByText(COMPLETED_RECORD_NOTICE).query()).toBeNull();
    // The accepting side is told that nothing matched, and what to check.
    await expect
      .element(page.getByText(NO_MATCH_ADVICE, { exact: true }))
      .toBeVisible();
  });

  test("offers a finished run's receipt and log, and says leaving removes its files", async () => {
    const api = stubServerJobAccept({
      jobStatus: "completed",
      receiptAndLog: true,
    });
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptStart();
    await vi.waitFor(() => expect(api.hasEventStream()).toBe(true));
    api.emitEvent({ v: 1, type: "result", resultWritten: true });
    api.closeEvents();

    await expect
      .element(page.getByRole("link", { name: /^Download signed receipt/ }))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("link", { name: /^Download run log/ }))
      .toBeInTheDocument();

    await page.getByRole("button", { name: "Set up another exchange" }).click();
    await expect
      .element(page.getByRole("dialog", { name: "Start another exchange?" }))
      .toMatchTextContent("removes this one's results from this console");
  });

  test("keeps the warning up when the run it preceded then fails", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: the rendezvous directory is not empty",
    );
    expectConsole(
      "warn",
      /^server job warning: the rendezvous directory \/mnt\/rendezvous is not empty; an /,
    );
    const api = stubServerJobAccept();
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptStart();

    await vi.waitFor(() => expect(api.hasEventStream()).toBe(true));
    api.emitEvent({ v: 1, type: "warning", message: NOT_EMPTY_LEAD });
    await expect.element(page.getByText(NOT_EMPTY_LEAD)).toBeInTheDocument();

    // The entry guard refusing over what the preflight named is the whole story the
    // warning exists to explain, so the failure alert must not take it off screen.
    api.emitEvent({
      v: 1,
      type: "error",
      category: "exchange",
      message: "the rendezvous directory is not empty",
    });
    api.closeEvents();
    // The headline reads twice while the alert stands -- the polite region
    // announces it, the visible Alert is titled with it.
    await expect
      .element(page.getByText("The exchange reported a warning").last())
      .toBeVisible();
    await expect
      .element(page.getByTestId("run-warnings-announcement"))
      .toMatchTextContent("The exchange reported a warning");
    await expect.element(page.getByText(NOT_EMPTY_LEAD)).toBeInTheDocument();
    // The run failed before the partner connected.
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange stopped");
    expect(page.getByRole("region", { name: "Status" }).query()).toBeNull();
  });
});

// The acceptor seat's own recoveries, each of which DELETEs the run's folder on
// the console. The record ask that decides whether they confirm is this seat's
// own -- a different call site from the inviter's, with its own enabling gate --
// so its states are driven here rather than taken on trust from the inviter's.
describe("console acceptor recoveries against the run's exchange record", () => {
  const CREATED_AT = "2026-07-08T14:32:00.000Z";
  const RECORD_STAMP = "2026-07-08T14-32-00-000Z";

  /** Accept, reach the running run, then end it in a retryable transport
   * terminal -- the failure whose recovery is Try again, which discards the run's
   * folder on the console. */
  async function acceptToExchangeFailure(
    api: ReturnType<typeof stubServerJobAccept>,
  ): Promise<void> {
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptStart();
    await vi.waitFor(() => expect(api.hasEventStream()).toBe(true));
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

  test("a run whose events this page lost says it may still be going, and leaves the invitation kept", async () => {
    const api = stubServerJobAccept({ jobStatus: "running" });
    loseOwnRunEvents();
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptStart();
    await expectOwnRunLost(api, "Exchange may still be running");
    await flushPendingUpdates();
    expect(
      sessionStorage.getItem(ACCEPTED_INVITATION_STORAGE_KEY),
    ).not.toBeNull();
  });

  test("a run the console no longer has says that it may have sent data, and deletes nothing to try again", async () => {
    const api = stubServerJobAccept();
    forgetOwnRun();
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptStart();
    await expectOwnRunGone(api);
  });

  test("a run the console no longer has, its invitation lapsed, is left for a fresh one with nothing deleted", async () => {
    const api = stubServerJobAccept();
    forgetOwnRun({ invitationLapses: true });
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptStart();
    await expectGoneRunStartedOver(api, {
      role: "link",
      note: CONSOLE_FRESH_INVITATION_BODY,
    });
  });

  test("a partner that stopped over a column this side does not send is named with it, and leads back to the columns", async () => {
    expectConsole("error", "RelayedTerminalError: the CLI's report");
    const api = stubServerJobAccept({ jobStatus: "failed" });
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptStart();
    await vi.waitFor(() => expect(api.hasEventStream()).toBe(true));
    api.emitEvent({
      v: 1,
      type: "error",
      category: "exchange",
      exitCode: 76,
      message: "the CLI's report",
      termsChange: {
        proposalWritten: false,
        firstRun: true,
        sent: { added: [], removed: ["phone"] },
        otherTerms: [],
      },
    });
    api.closeEvents();
    await expect
      .element(
        page.getByRole("group", {
          name: "Your partner asked for a column you do not send",
        }),
      )
      .toBeInTheDocument();
    const alert = await failureArea();
    await expect
      .element(alert.getByText(/Your partner asked for "phone"/))
      .toBeInTheDocument();
    await expect
      .element(alert.getByRole("listitem").getByText("phone"))
      .toBeInTheDocument();
    await expect
      .element(alert.getByRole("button", { name: "Back to your columns" }))
      .toBeInTheDocument();
  });

  const jsonAnswer = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  /** The accepted alcove.yaml as the console opens it. */
  const OPENED_FILE = {
    configured: true,
    present: true,
    document: {
      channel: "filedrop",
      linkageTerms: { ...inviterTerms, identity: "Sam Alvarez" },
    },
    carriedThrough: [],
    warnings: [],
  };

  /** An alcove.yaml the operator left broken, until `mend`. */
  function editedFile() {
    let mended = false;
    return {
      read: () =>
        mended
          ? jsonAnswer(OPENED_FILE)
          : jsonAnswer({ error: "connection.path is not a path" }, 400),
      mend: () => {
        mended = true;
      },
    };
  }

  const deletes = (api: ReturnType<typeof stubServerJobAccept>) =>
    api.captured.filter(({ method }) => method === "DELETE");
  const backToEditing = () =>
    page.getByRole("button", { name: "Go back to editing" });

  /** From a stopped run over a broken `file`: the button keeps the run and
   * says why, and once the file is mended leaves it for the create screen's
   * review step, whose start sends the same input file. */
  async function expectEditedFileOpened(
    api: ReturnType<typeof stubServerJobAccept>,
    file: ReturnType<typeof editedFile>,
  ): Promise<void> {
    await backToEditing().click();
    await expect
      .element(page.getByText(/connection\.path is not a path/))
      .toBeInTheDocument();
    await expect.element(failureBox()).toBeInTheDocument();
    expect(router.navigations).toEqual([]);
    expect(deletes(api)).toEqual([]);

    file.mend();
    const [accepted] = createdRuns(api);
    await backToEditing().click();
    await expect.poll(() => router.navigations).toEqual([{ to: "/exchange" }]);
    expect(deletes(api).every(({ url }) => url === "/api/jobs/job-7")).toBe(
      true,
    );

    app.render(createElement(ConsoleInviterScreen));
    await expect
      .element(page.getByRole("heading", { level: 1, name: /Review/ }))
      .toHaveFocus();
    await page.getByRole("button", { name: "Start exchange" }).click();
    await vi.waitFor(() =>
      expect(createdRuns(api).length).toBeGreaterThanOrEqual(2),
    );
    expect(createdRuns(api).at(-1)).toMatchObject({
      inputFile: accepted.inputFile,
      mountedConfigurationOpened: true,
    });
  }

  const createdRuns = (api: ReturnType<typeof stubServerJobAccept>) =>
    api.captured
      .filter(({ url, method }) => url === "/api/jobs" && method === "POST")
      .map(({ body }) => JSON.parse(String(body)) as { inputFile?: unknown });

  /** Accept, start, and stop the run on `cause`. */
  async function stopOn(
    api: ReturnType<typeof stubServerJobAccept>,
    cause: object | undefined,
  ): Promise<void> {
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptStart();
    await vi.waitFor(() => expect(api.hasEventStream()).toBe(true));
    api.emitEvent({
      v: 1,
      type: "error",
      category: "exchange",
      message: "the server refused",
      ...(cause === undefined ? {} : { cause }),
    });
    api.closeEvents();
    await expect.element(failureBox()).toBeInTheDocument();
  }

  test("a pin changed since a run of an invitation accepted here opens the file in place of Try again", async () => {
    const file = editedFile();
    const api = stubServerJobAccept({
      jobStatus: "failed",
      openConfiguration: file.read,
    });
    stubChangedPartnerPin();
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptStart();
    await vi.waitFor(() => expect(api.hasEventStream()).toBe(true));
    api.emitEvent(CERTIFICATE_REFUSED);
    api.closeEvents();
    await expectChangedPartnerPin("setUpHere", ["Go back to editing"]);
    await expectEditedFileOpened(api, file);
  });

  test("a trust over a file changed since a run of an invitation accepted here opens the file in place of Try again", async () => {
    const file = editedFile();
    const api = stubServerJobAccept({
      jobStatus: "failed",
      openConfiguration: file.read,
    });
    stubChangedPartnerPin("trusted-file-changed");
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachAcceptStart();
    await vi.waitFor(() => expect(api.hasEventStream()).toBe(true));
    api.emitEvent(CERTIFICATE_REFUSED);
    api.closeEvents();
    await expectTrustOverChangedFile(["Go back to editing"]);
    await expectEditedFileOpened(api, file);
  });

  const OVER_KEPT_FILE = {
    jobStatus: "failed",
    ranOver: { keptConfiguration: true, acceptedInvitation: true },
  } as const;

  test.each([
    { kind: "sftp-sign-in-refused", username: "county" },
    { kind: "sftp-sign-in-unfinished", username: "county" },
    { kind: "sftp-folder-missing", path: "/exchange" },
    { kind: "sftp-host-key-changed", presented: `SHA256:${"A".repeat(43)}` },
    { kind: "sftp-host-key-not-pinned" },
    { kind: "coordination-key-refused" },
  ])(
    "$kind over a kept alcove.yaml opens the edited file in place of its other ways on",
    async (cause) => {
      expectConsole("error", "RelayedTerminalError: the server refused");
      const file = editedFile();
      const api = stubServerJobAccept({
        ...OVER_KEPT_FILE,
        openConfiguration: file.read,
      });
      await stopOn(api, cause);
      expect(failureBox().element().textContent).toMatch(
        /choose "Go back to editing"/i,
      );
      expect(failureControlNames()).toEqual(["Go back to editing"]);
      await expectEditedFileOpened(api, file);
    },
  );

  test.each([
    { kind: "turn-key-refused", provider: "cloudflare", status: 401 },
    { kind: "no-direct-connection", relay: "none" },
    { kind: "relay-key-not-registered", failure: "request-refused" },
    { kind: "folder-missing", path: "/exchange", code: "ENOENT" },
    {
      kind: "sftp-server-unreachable",
      host: "sftp.partner.example",
      port: 22,
      failure: "no-connection",
      code: "ECONNREFUSED",
    },
    { kind: "sftp-server-not-ssh", answer: "non-ssh", shape: "http" },
    {
      kind: "matching-column-blank",
      columns: [{ name: "first_name", type: "first_name" }],
    },
  ])(
    "$kind over a kept alcove.yaml opens the edited file beside Try again",
    async (cause) => {
      expectConsole("error", "RelayedTerminalError: the server refused");
      const file = editedFile();
      const api = stubServerJobAccept({
        ...OVER_KEPT_FILE,
        openConfiguration: file.read,
      });
      await stopOn(api, cause);
      expect(failureControlNames()).toEqual([
        "Go back to editing",
        "Try again",
      ]);
      await expectEditedFileOpened(api, file);
    },
  );

  test("while alcove.yaml is read, Try again is held, and a read that gets no answer keeps the run", async () => {
    expectConsole("error", "RelayedTerminalError: the server refused");
    let answerRead: ((answer: Response) => void) | undefined;
    const api = stubServerJobAccept({
      ...OVER_KEPT_FILE,
      openConfiguration: () =>
        new Promise((resolve) => {
          answerRead = resolve;
        }),
    });
    await stopOn(api, { kind: "no-direct-connection", relay: "none" });
    await backToEditing().click();
    const tryAgain = page.getByRole("button", { name: "Try again" });
    await expect.element(tryAgain).toBeDisabled();
    await vi.waitFor(() => expect(answerRead).toBeDefined());
    answerRead?.(new Response(null, { status: 502 }));
    await expect
      .element(page.getByText(/it could not read your working folder/))
      .toBeInTheDocument();
    await expect.element(tryAgain).toBeEnabled();
    expect(router.navigations).toEqual([]);
    expect(deletes(api)).toEqual([]);
  });

  test("a read answered once the screen is gone leaves the run", async () => {
    expectConsole("error", "RelayedTerminalError: the server refused");
    let answerRead: ((answer: Response) => void) | undefined;
    const api = stubServerJobAccept({
      ...OVER_KEPT_FILE,
      openConfiguration: () =>
        new Promise((resolve) => {
          answerRead = resolve;
        }),
    });
    await stopOn(api, { kind: "coordination-key-refused" });
    await backToEditing().click();
    await vi.waitFor(() => expect(answerRead).toBeDefined());
    app.unmount();
    answerRead?.(jsonAnswer(OPENED_FILE));
    await flushPendingUpdates();
    expect(router.navigations).toEqual([]);
    expect(deletes(api)).toEqual([]);
  });

  test("a run that left a record asks before the file is read, and says the read comes first", async () => {
    expectConsole("error", "RelayedTerminalError: the server refused");
    const file = editedFile();
    file.mend();
    const api = stubServerJobAccept({
      ...OVER_KEPT_FILE,
      openConfiguration: file.read,
      record: { createdAt: "2026-01-01T00:00:00Z", outcome: "terminated" },
    });
    await stopOn(api, { kind: "coordination-key-refused" });
    await expect
      .element(backToEditing())
      .toHaveAttribute("data-asks-first", "true");
    await backToEditing().click();
    const dialog = page.getByRole("dialog");
    await expect
      .element(dialog.getByText(/If it does not open, nothing is deleted/))
      .toBeInTheDocument();
    expect(api.captured.some(({ url }) => url === "/api/jobs/config")).toBe(
      false,
    );
    await dialog.getByRole("button", { name: "Go back to editing" }).click();
    await expect.poll(() => router.navigations).toEqual([{ to: "/exchange" }]);
    expect(deletes(api)).toHaveLength(1);
  });

  test("a retry over files edited since the run opens them, in the create screen's words", async () => {
    expectConsole("error", "RelayedTerminalError: the server refused");
    expectConsole(
      "error",
      "JobApiRequestError: POST /api/jobs failed with status 400",
    );
    const file = editedFile();
    const api = stubServerJobAccept({
      jobStatus: "failed",
      retryRefusal: "working-folder-configuration-present",
      openConfiguration: file.read,
    });
    await stopOn(api, undefined);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect
      .element(
        page.getByText("The files in your working folder may have changed"),
      )
      .toBeInTheDocument();
    expect(failureControlNames()).toEqual(["Go back to editing"]);
    file.mend();
    await backToEditing().click();
    await expect.poll(() => router.navigations).toEqual([{ to: "/exchange" }]);
  });

  test("a retry of an invitation the console let go of leads to the start page", async () => {
    expectConsole("error", "RelayedTerminalError: the server refused");
    expectConsole(
      "error",
      "JobApiRequestError: POST /api/jobs failed with status 400",
    );
    const api = stubServerJobAccept({
      jobStatus: "failed",
      retryRefusal: "invitation-not-held",
    });
    await stopOn(api, undefined);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect
      .element(page.getByText("The console no longer has this invitation"))
      .toBeInTheDocument();
    expect(failureControlNames()).toEqual(["Go to start page"]);
  });

  test.each([
    { kind: "sftp-sign-in-refused", username: "county" },
    { kind: "sftp-sign-in-unfinished", username: "county" },
    { kind: "sftp-folder-missing", path: "/exchange" },
    { kind: "sftp-host-key-changed", presented: `SHA256:${"A".repeat(43)}` },
  ])(
    "$kind over the alcove.yaml the accept wrote leads back to the columns, with the input file still chosen",
    async (cause) => {
      expectConsole("error", "RelayedTerminalError: the server refused");
      const api = stubServerJobAccept({ jobStatus: "failed" });
      window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
      app.render(createElement(ConsoleAcceptorScreen));
      await reachAcceptStart();
      await vi.waitFor(() => expect(api.hasEventStream()).toBe(true));
      api.emitEvent({
        v: 1,
        type: "error",
        category: "exchange",
        message: "the server refused",
        cause,
      });
      api.closeEvents();

      await expect.element(failureBox()).toBeInTheDocument();
      expect(failureControlNames()).toEqual(["Back to your columns"]);
      await page.getByRole("button", { name: "Back to your columns" }).click();
      await expect
        .element(page.getByRole("heading", { name: "Confirm your columns" }))
        .toBeInTheDocument();
      await page.getByRole("button", { name: "Start exchange" }).click();
      const inputs = () =>
        api.captured
          .filter((r) => r.url === "/api/jobs" && r.method === "POST")
          .map((r) => {
            const { inputFile } = JSON.parse(String(r.body)) as {
              inputFile?: unknown;
            };
            return inputFile;
          });
      await vi.waitFor(() => expect(inputs()).toHaveLength(2));
      expect(inputs()[0]).toBeDefined();
      expect(inputs()[1]).toEqual(inputs()[0]);
    },
  );

  test.each(RETRY_CASES)(
    "$failure offers Try again: $offersRetry",
    async ({ terminal, offersRetry }) => {
      expectConsole("error", `RelayedSelfExplainingError: ${terminal.message}`);
      const api = stubServerJobAccept({ jobStatus: "failed" });
      window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
      app.render(createElement(ConsoleAcceptorScreen));
      await reachAcceptStart();
      await vi.waitFor(() => expect(api.hasEventStream()).toBe(true));
      api.emitEvent(terminal);
      api.closeEvents();

      await expect
        .element(
          offersRetry
            ? page.getByRole("button", { name: "Try again" })
            : page.getByRole("link", {
                name: "Start over with a fresh invitation",
              }),
        )
        .toBeInTheDocument();
      expect(
        page.getByRole("button", { name: "Try again" }).elements(),
      ).toHaveLength(offersRetry ? 1 : 0);
    },
  );

  test("offers the record the console holds and confirms before destroying it", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: the exchange stopped before it finished",
    );
    const api = stubServerJobAccept({
      jobStatus: "failed",
      record: { createdAt: CREATED_AT, outcome: "receipt-swap-terminated" },
    });
    await acceptToExchangeFailure(api);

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

    await page.getByRole("button", { name: "Try again" }).click();
    await expect
      .element(page.getByText(UNTAKEN_RECORD_CONFIRM_BODY))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(DISCARD_KEEPS_EXCHANGE_FILES))
      .toBeInTheDocument();
    expect(api.captured.some((r) => r.method === "DELETE")).toBe(false);

    await page.getByRole("button", { name: "Cancel" }).click();
    await flushPendingUpdates();
    expect(api.captured.some((r) => r.method === "DELETE")).toBe(false);
  });

  test("states the certificate mismatch the record holds beside the outcome", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: the exchange stopped before it finished",
    );
    const api = stubServerJobAccept({
      jobStatus: "failed",
      record: {
        createdAt: CREATED_AT,
        outcome: "receipt-swap-terminated",
        certificateMismatchObserved: true,
      },
    });
    await acceptToExchangeFailure(api);

    // The marker qualifies the outcome rather than replacing it, so both lines
    // stand: what the run did, and what it found about the partner's certificate.
    await expect
      .element(page.getByText(TERMINATED_RECORD_LEAD))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("not the one this exchange holds for them", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
  });

  test("says nothing about a certificate the record states no mismatch for", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: the exchange stopped before it finished",
    );
    const api = stubServerJobAccept({
      jobStatus: "failed",
      record: { createdAt: CREATED_AT, outcome: "receipt-swap-terminated" },
    });
    await acceptToExchangeFailure(api);

    // Wait for the panel itself before reading the absence: a line missing
    // because the ask has not landed yet would pass this on any record.
    await expect
      .element(page.getByText(TERMINATED_RECORD_LEAD))
      .toBeInTheDocument();
    expect(
      page
        .getByText("not the one this exchange holds for them", {
          exact: false,
        })
        .query(),
    ).toBeNull();
  });

  test("a record the console cannot read confirms, and links no download", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: the exchange stopped before it finished",
    );
    const api = stubServerJobAccept({
      jobStatus: "failed",
      recordUnavailable: "undescribable-record",
    });
    await acceptToExchangeFailure(api);

    await expect
      .element(page.getByText(UNDESCRIBABLE_RECORD_LEAD))
      .toBeInTheDocument();
    expect(
      page.getByRole("link", { name: /Download record/ }).query(),
    ).toBeNull();

    await page.getByRole("button", { name: "Try again" }).click();
    await expect
      .element(page.getByText(UNDESCRIBABLE_RECORD_CONFIRM_BODY))
      .toBeInTheDocument();
    expect(page.getByText(UNTAKEN_RECORD_CONFIRM_BODY).query()).toBeNull();
    expect(api.captured.some((r) => r.method === "DELETE")).toBe(false);

    await page.getByRole("button", { name: "Cancel" }).click();
    await flushPendingUpdates();
    expect(api.captured.some((r) => r.method === "DELETE")).toBe(false);
  });

  test("the console's own no-record answer retries straight through", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: the exchange stopped before it finished",
    );
    const api = stubServerJobAccept({ jobStatus: "failed" });
    await acceptToExchangeFailure(api);

    // Wait for the ask to have LANDED, not merely to have been sent: a recovery
    // pressed while it is in flight confirms, which is a different state.
    await expect
      .element(page.getByRole("button", { name: "Try again" }))
      .not.toHaveAttribute("data-asks-first");
    expect(page.getByText(UNDESCRIBABLE_RECORD_LEAD).query()).toBeNull();

    await page.getByRole("button", { name: "Try again" }).click();
    expect(page.getByText(UNTAKEN_RECORD_CONFIRM_BODY).query()).toBeNull();
    await vi.waitFor(() =>
      expect(
        api.captured.some(
          (r) => r.url === "/api/jobs/job-7" && r.method === "DELETE",
        ),
      ).toBe(true),
    );
  });

  test("a retry whose discard settles after the screen is gone starts no run", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: the exchange stopped before it finished",
    );
    const api = stubServerJobAccept({ jobStatus: "failed", holdDeletes: true });
    await acceptToExchangeFailure(api);
    await expect
      .element(page.getByRole("button", { name: "Try again" }))
      .not.toHaveAttribute("data-asks-first");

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

describe("console acceptor's own deduplicate", () => {
  test("the console runs the value the consent gate committed", async () => {
    // This party's own side reaches the acceptance the console conducts the
    // exchange from, so the run presents the value that passed the consent
    // gate rather than the closed default an accept with no control derives.
    // The invitation's own declared side is the console's `alcove accept`'s
    // to read off the invitation, so the body states none.
    const api = stubServerJobAccept();
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await page.getByRole("button", { name: "Other details" }).click();
    await userEvent.click(
      page.getByRole("checkbox", {
        name: "Let several of my records match one of my partner's",
      }),
    );
    await reachAcceptStart();

    const create = api.captured.find(
      (request) => request.url === "/api/jobs" && request.method === "POST",
    );
    const intent = JSON.parse(String(create?.body)) as Record<string, unknown>;
    expect(intent.deduplicate).toBe(true);
    expect(intent.invitationReference).toMatch(INVITATION_REFERENCE_PATTERN);
    expect(intent).not.toHaveProperty("linkageTerms");
    expect(intent).not.toHaveProperty("expectedPartnerDeduplicate");
  });
});

describe("console acceptor's own delimiter", () => {
  test("the coverage sweep keeps the delimiter the file was accepted with", async () => {
    const api = stubServerJobAccept();
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await page
      .getByRole("button", { name: "Continue: consent & your file" })
      .click();
    await userEvent.fill(page.getByLabelText("Your name"), "Sam Alvarez");
    await page.getByRole("checkbox").click();
    const delimiterControl = page.getByRole("combobox", {
      name: "How your file separates fields",
    });
    expect(delimiterControl.query()).toBeNull();
    await page.getByRole("button", { name: "Select cohort.csv" }).click();
    await userEvent.selectOptions(delimiterControl, "\t");
    await page.getByRole("button", { name: "Accept and continue" }).click();
    await expect
      .element(page.getByRole("heading", { name: "Confirm your columns" }))
      .toBeInTheDocument();
    const coverageDelimiters = () =>
      api.captured
        .filter((request) => request.url === "/api/jobs/inputs/coverage")
        .map(
          (request) =>
            (JSON.parse(String(request.body)) as { csvDelimiter?: string })
              .csvDelimiter,
        );
    await vi.waitFor(() => expect(coverageDelimiters()).toContain("\t"));

    // Back at consent, a choice the rule refuses leaves the accepted file in
    // place, so the sweep must go on reading it by tab rather than by comma.
    window.history.back();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Consent & your file");
    await userEvent.selectOptions(delimiterControl, "other");
    window.history.forward();
    await expect
      .element(page.getByRole("heading", { name: "Confirm your columns" }))
      .toBeInTheDocument();
    // Past the sweep's 500 ms debounce, so a re-sweep a changed input
    // started would have been sent.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(coverageDelimiters().every((delimiter) => delimiter === "\t")).toBe(
      true,
    );
  });

  /** The accept screen at its file step, with `cohort.csv` chosen. */
  async function openCohortFile() {
    stubServerJobAccept();
    window.location.hash = await encodeToken(FILEDROP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await page
      .getByRole("button", { name: "Continue: consent & your file" })
      .click();
    await page.getByRole("button", { name: "Select cohort.csv" }).click();
    await expect
      .element(page.getByRole("heading", { name: "Selected file" }))
      .toBeInTheDocument();
    return page.getByRole("combobox", {
      name: "How your file separates fields",
    });
  }

  test("the separator sits between the chosen file's details and its button, and keeps the focus while the file is read again", async () => {
    const separator = await openCohortFile();
    const select = separator.element() as HTMLSelectElement;
    const follows = (earlier: Element, later: Element) =>
      (earlier.compareDocumentPosition(later) &
        Node.DOCUMENT_POSITION_FOLLOWING) !==
      0;
    const another = page.getByRole("button", { name: "Choose another file" });
    expect(
      follows(
        page.getByRole("table", { name: "About this file" }).element(),
        select,
      ),
    ).toBe(true);
    expect(follows(select, another.element())).toBe(true);
    select.focus();
    await userEvent.tab();
    await expect.element(another).toHaveFocus();

    select.focus();
    await separator.selectOptions(";");
    await expect.element(another).toBeVisible();
    expect(separator.element()).toBe(select);
    expect(document.activeElement).toBe(select);
  });

  test("the separator changed back to the comma with the list showing stays, with the focus", async () => {
    const separator = await openCohortFile();
    const select = separator.element() as HTMLSelectElement;
    await separator.selectOptions("\t");
    await page.getByRole("button", { name: "Choose another file" }).click();
    await expect
      .element(page.getByRole("button", { name: "Read again cohort.csv" }))
      .toBeInTheDocument();
    select.focus();

    await separator.selectOptions(",");
    await expect.element(separator).toHaveValue(",");
    expect(separator.element()).toBe(select);
    expect(document.activeElement).toBe(select);
  });
});
